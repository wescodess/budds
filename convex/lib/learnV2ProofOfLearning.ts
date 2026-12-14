import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  LearnAccessError,
  LearnInputValidationError,
} from '../../shared/learn-v2-errors'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import {
  LEARN_EXPLICIT_PREFERENCE_KEYS,
  LEARN_LEARNER_MODEL_LIMITS,
  type LearnExplicitPreferenceKey,
  type LearnKnowledgeDirection,
  type LearnKnowledgeUncertainty,
  type LearnSupportAvailability,
} from '../../shared/learn-v2-learner-model'
import {
  LEARN_V2_MASTERY_LADDER_LIMITS,
  type LearnMasteryLadderRung,
} from '../../shared/learn-v2-mastery-ladder'
import {
  ADAPTIVE_MISCONCEPTION_TAGS,
  conceptProofDetailPayloadSchema,
  freshConceptCheckResultPayloadSchema,
  howYoureLearningIndexResponsePayloadSchema,
  LEARN_PROOF_OF_LEARNING_LIMITS,
  LEARN_V2_PROOF_OF_LEARNING_VERSION,
  preferencesAndControlsViewPayloadSchema,
  supportObservationsViewPayloadSchema,
  type AdaptiveMisconceptionTag,
  type ConceptMappingControlSummaryV1,
  type ConceptProofDetailV1,
  type ConfidenceCalibrationLabelV1,
  type FreshConceptCheckResultV1,
  type HowYoureLearningIndexItemV1,
  type HowYoureLearningIndexResponseV1,
  type KnowledgeFreshnessBucketV1,
  type MappingSummaryStatusV1,
  type OpenCheckKindV1,
  type PreferenceControlEntryV1,
  type PreferencesAndControlsViewV1,
  type ProofAssistanceLabelV1,
  type ProofCheckKindV1,
  type ProofCheckVerdictLabelV1,
  type ProofOpenCheckNavigationV1,
  type ProofOpenDisputeItemV1,
  type ProofUnavailableReasonV1,
  type ProofVerdictIntactSummaryV1,
  type ProofWorkExcerptV1,
  type SupportObservationConceptItemV1,
  type SupportObservationsViewV1,
  type SupportSignalLevelV1,
  type SupportUnavailableReasonV1,
} from '../../shared/learn-v2-proof-of-learning'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { getLiveFolder } from './folderAncestry'
import { buildConceptTargetKey } from './learnConceptIdentity'
import { hasLearnV2Access } from './learnV2Access'
import {
  assertProofOfLearningDisclosureSafe,
  sanitizeProofOfLearningText,
} from './learnV2AssessmentDisclosure'
import { assertOwnerIdentityMatchInTx } from './learnV2LearnerModelIngestion'
import { resolveEffectivePreferencesInTx } from './learnV2LearnerModelPreferences'
import {
  isAuthorityFenceActive,
  readFencedLearnerModelProjectionInTx,
} from './learnV2LearnerModelReplay'
import { retainedResponsePayload } from './learnV2ResponsePrivacy'

type ReadCtx = QueryCtx | MutationCtx

const MAX_CONCEPTS_SCAN = 32
const MAX_CAPABILITIES_PER_CONCEPT = 8
const MAX_MAPPINGS_PER_TARGET = 16
const MAX_VOID_MAPPINGS_SCAN = 64
const MAX_OPEN_PHASE_OPPORTUNITIES_SCAN = 64
const MAX_OBJECTIVE_OPPORTUNITIES_SCAN = 32
const MAX_OBSERVATION_LINKS_SCAN = 32
const MAX_LADDER_DECISIONS_SCAN = 64
const MAX_LADDER_DEPS_SCAN = 64
const MAX_CONCEPT_DEPS_SCAN = 64
const MAX_OBJECTIVE_SOURCES_SCAN = 16
const MAX_EXPOSURES_SCAN = 128
const MAX_INSTRUCTIONAL_CASES_SCAN = 64
const MAX_CASE_EXPOSURES_SCAN = 8
const MAX_SUBMISSION_LINKS_SCAN = 16
const MAX_DISPUTES_SCAN = LEARN_PROOF_OF_LEARNING_LIMITS.maxOpenDisputes
const MAX_MAPPING_CONTROLS_SCAN = LEARN_PROOF_OF_LEARNING_LIMITS.maxConceptMappingSummaries

const ALLOWED_MISCONCEPTION_TAG_SET = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)

const SEALED_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'submitted_sealed',
  'scoring_pending',
  'scored_pass',
  'scored_fail',
  'retryable_failure',
  'reconciliation_required',
])

const OPEN_CHECK_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'preparing',
  'ready',
  'test_open',
])

const CONFIDENCE_CALIBRATION_DELTA_THRESHOLD = 0.15

/**
 * Module-load-pure capability gate (`#642` off-parity invariant).
 * Returns `false` with zero DB reads/writes while dark-merged.
 */
export function isProofOfLearningFeatureEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.proofOfLearningUi
}

function formatUtcDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10)
}

function computeFreshnessBucket(
  latestEvidenceAtUtcMs: number | null,
  asOfUtcMs: number,
): KnowledgeFreshnessBucketV1 {
  if (latestEvidenceAtUtcMs === null) return 'none'
  const ageMs = Math.max(0, asOfUtcMs - latestEvidenceAtUtcMs)
  if (ageMs >= LEARN_PROOF_OF_LEARNING_LIMITS.historicalStaleThresholdMs) {
    return 'over_90_days'
  }
  if (ageMs >= LEARN_PROOF_OF_LEARNING_LIMITS.staleThresholdMs) {
    return 'over_30_days'
  }
  return 'within_30_days'
}

function sanitizeRequiredText(raw: string, fallback: string, maxCodeUnits: number): string {
  return sanitizeProofOfLearningText(raw, maxCodeUnits) ?? fallback
}

function isSourceSnapshotLiveForOwner(
  snapshot: Doc<'learnSourceSnapshots'> | null,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
): boolean {
  if (!snapshot || snapshot.userId !== userId || snapshot.learningVoidId !== learningVoidId) return false
  if (snapshot.evidencePurgedAt !== undefined) return false
  if (snapshot.conflictStatus !== 'clear') return false
  if (snapshot.rightsStatus === 'prohibited') return false
  const effectiveStatus = snapshot.effectiveStatus ?? snapshot.status
  return snapshot.status === 'user_accepted' && effectiveStatus === 'user_accepted'
}

function isSourceSnapshotRemovedOrWithdrawn(
  snapshot: Doc<'learnSourceSnapshots'> | null,
  identity: Doc<'learnSourceIdentities'> | null,
  userId: string,
): boolean {
  if (!snapshot || snapshot.userId !== userId) return true
  if (snapshot.evidencePurgedAt !== undefined) return true
  const effectiveStatus = snapshot.effectiveStatus ?? snapshot.status
  if (effectiveStatus === 'unavailable' || snapshot.status === 'unavailable' || snapshot.status === 'rejected' || effectiveStatus === 'rejected') {
    return true
  }
  if (snapshot.rightsStatus === 'prohibited') return true
  if (!identity || identity.userId !== userId || identity.tombstonedAt !== undefined) return true
  return false
}

async function assertLiveProofOwnerInTx(
  ctx: ReadCtx,
  userId: string,
): Promise<Doc<'users'>> {
  await assertOwnerIdentityMatchInTx(ctx, userId)
  if (await hasAccountDeletionTombstone(ctx, userId)) {
    throw new LearnAccessError('Account deletion is in progress')
  }
  if (!(await hasLearnV2Access(ctx, userId))) {
    throw new LearnAccessError('Learn V2 access denied')
  }
  const owner = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!owner) {
    throw new LearnAccessError('Authenticated owner not found')
  }
  return owner
}

function emptyOpenCheckNavigation(): ProofOpenCheckNavigationV1 {
  return {
    isOpen: false,
    assessmentOpportunityId: null,
    learningVoidId: null,
    objectiveId: null,
    studySessionId: null,
    threadId: null,
    checkKind: null,
    dueAtUtcMs: null,
    closeAtUtcMs: null,
  }
}

function isOpportunityOpenUnsealed(
  opportunity: Doc<'learnAssessmentOpportunities'>,
  now: number,
): boolean {
  if (opportunity.invalidatedAt !== undefined) return false
  if (opportunity.phase === 'test_open') return true
  if (opportunity.submissionId !== undefined) return false
  if (!OPEN_CHECK_PHASES.has(opportunity.phase)) return false
  if (opportunity.deliveryGrantId !== undefined) return true
  if (opportunity.openAt <= now && now <= opportunity.closeAt) return true
  return false
}

function buildSafeOpenCheckNavigation(
  opportunity: Doc<'learnAssessmentOpportunities'>,
): ProofOpenCheckNavigationV1 {
  const studySessionId = opportunity.contextPins.kind === 'session'
    ? opportunity.contextPins.studySessionId
    : null
  const threadId = opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas
    ? opportunity.contextPins.canvas.threadId
    : null
  const checkKind: OpenCheckKindV1 = opportunity.purpose.kind
  return {
    isOpen: true,
    assessmentOpportunityId: opportunity._id,
    learningVoidId: opportunity.learningVoidId,
    objectiveId: opportunity.objectiveId,
    studySessionId,
    threadId,
    checkKind,
    dueAtUtcMs: opportunity.dueAt ?? null,
    closeAtUtcMs: opportunity.closeAt,
  }
}

type MappedObjectiveTarget = Readonly<{
  mapping: Doc<'learnConceptMappings'>
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  learningVoid: Doc<'learningVoids'>
  objective: Doc<'learnObjectives'>
}>

async function loadTargetMappingsInTx(
  ctx: ReadCtx,
  userId: string,
  conceptId: Id<'learnConcepts'>,
  capabilityId: Id<'learnConceptCapabilities'>,
  filterLearningVoidId?: Id<'learningVoids'>,
): Promise<{
  readonly approvedTargets: MappedObjectiveTarget[]
  readonly disputedTargets: MappedObjectiveTarget[]
  readonly shieldTargets: MappedObjectiveTarget[]
  readonly mappingsOverflow: boolean
  readonly primaryTarget: MappedObjectiveTarget | null
  readonly mappingStatus: MappingSummaryStatusV1
  readonly approvedMappingCount: number
  readonly disputedMappingCount: number
  readonly allMappings: Doc<'learnConceptMappings'>[]
}> {
  const [approvedRaw, disputedRaw, suggestedRaw, revokedRaw] = await Promise.all([
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q.eq('userId', userId).eq('conceptId', conceptId).eq('capabilityId', capabilityId).eq('state', 'approved'),
      )
      .take(MAX_MAPPINGS_PER_TARGET + 1),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q.eq('userId', userId).eq('conceptId', conceptId).eq('capabilityId', capabilityId).eq('state', 'disputed'),
      )
      .take(MAX_MAPPINGS_PER_TARGET + 1),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q.eq('userId', userId).eq('conceptId', conceptId).eq('capabilityId', capabilityId).eq('state', 'suggested'),
      )
      .take(MAX_MAPPINGS_PER_TARGET + 1),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q.eq('userId', userId).eq('conceptId', conceptId).eq('capabilityId', capabilityId).eq('state', 'revoked'),
      )
      .take(4),
  ])

  const mappingsOverflow = approvedRaw.length > MAX_MAPPINGS_PER_TARGET
    || disputedRaw.length > MAX_MAPPINGS_PER_TARGET
    || suggestedRaw.length > MAX_MAPPINGS_PER_TARGET

  const matchesVoid = (mapping: Doc<'learnConceptMappings'>) =>
    filterLearningVoidId === undefined || mapping.learningVoidId === filterLearningVoidId

  const approvedAll = approvedRaw.slice(0, MAX_MAPPINGS_PER_TARGET)
  const disputedAll = disputedRaw.slice(0, MAX_MAPPINGS_PER_TARGET)
  const suggestedAll = suggestedRaw.slice(0, MAX_MAPPINGS_PER_TARGET)

  const approved = approvedAll.filter(matchesVoid)
  const disputed = disputedAll.filter(matchesVoid)
  const suggested = suggestedAll.filter(matchesVoid)
  const revoked = revokedRaw.filter(matchesVoid)

  const resolvedTargetCache = new Map<string, MappedObjectiveTarget | null>()

  const resolveObjectiveTargets = async (mappings: readonly Doc<'learnConceptMappings'>[]) => {
    const out: MappedObjectiveTarget[] = []
    const seenObjectives = new Set<string>()
    for (const mapping of mappings) {
      if (!mapping.learningVoidId || !mapping.blueprintRevisionId || !mapping.objectiveId) continue
      const key = `${mapping.blueprintRevisionId}:${mapping.objectiveId}`
      if (seenObjectives.has(key)) continue
      seenObjectives.add(key)

      if (resolvedTargetCache.has(key)) {
        const cached = resolvedTargetCache.get(key)!
        if (cached) {
          out.push({ ...cached, mapping })
        }
        continue
      }

      const [learningVoid, blueprint, objective] = await Promise.all([
        ctx.db.get(mapping.learningVoidId),
        ctx.db.get(mapping.blueprintRevisionId),
        ctx.db.get(mapping.objectiveId),
      ])
      if (
        !learningVoid || learningVoid.userId !== userId
        || !blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id
        || !objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprint._id
      ) {
        resolvedTargetCache.set(key, null)
        continue
      }
      const liveFolder = await getLiveFolder(ctx, userId, learningVoid.folderId)
      if (!liveFolder) {
        resolvedTargetCache.set(key, null)
        continue
      }
      const resolved: MappedObjectiveTarget = {
        mapping,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        objectiveId: objective._id,
        learningVoid,
        objective,
      }
      resolvedTargetCache.set(key, resolved)
      out.push(resolved)
    }
    return out
  }

  // Open-check shield (#373) MUST inspect ALL non-rejected, non-revoked mappings
  // (`approved`, `disputed`, `suggested`) across ALL Voids for `(userId, conceptId, capabilityId)`.
  const shieldTargets = await resolveObjectiveTargets([
    ...approvedAll,
    ...disputedAll,
    ...suggestedAll,
  ])

  const approvedTargets = await resolveObjectiveTargets(approved)
  const disputedTargets = await resolveObjectiveTargets(disputed)
  let primaryTarget: MappedObjectiveTarget | null = approvedTargets[0] ?? disputedTargets[0] ?? null
  if (!primaryTarget) {
    const fallbackTargets = await resolveObjectiveTargets([...suggested, ...revoked])
    primaryTarget = fallbackTargets[0] ?? null
  }

  const mappingStatus: MappingSummaryStatusV1 = disputed.length > 0
    ? 'disputed'
    : approved.length > 0
      ? 'approved'
      : suggested.length > 0
        ? 'suggested'
        : revoked.length > 0
          ? 'revoked'
          : 'unmapped'

  return {
    approvedTargets,
    disputedTargets,
    shieldTargets,
    mappingsOverflow,
    primaryTarget,
    mappingStatus,
    approvedMappingCount: approved.length,
    disputedMappingCount: disputed.length,
    allMappings: [...approved, ...disputed, ...suggested, ...revoked],
  }
}

type OpenPhaseOpportunitiesScan = Readonly<{
  readonly opportunities: Doc<'learnAssessmentOpportunities'>[]
  readonly overflow: boolean
}>

/**
 * Loads ONLY the 3 open/unsealed opportunity phases (`preparing`, `ready`, `test_open`)
 * via `by_userId_and_phase` so terminal historical opportunities (`scored_pass`,
 * `scored_fail`, `cancelled`, `abandoned`, `invalid`) never consume scan budget or
 * falsely trip the Open-Check Shield on mature Learning Voids.
 */
async function loadOpenPhaseOpportunitiesInTx(
  ctx: ReadCtx,
  userId: string,
): Promise<OpenPhaseOpportunitiesScan> {
  const [testOpen, ready, preparing] = await Promise.all([
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_phase', q =>
        q.eq('userId', userId).eq('phase', 'test_open'),
      )
      .take(MAX_OPEN_PHASE_OPPORTUNITIES_SCAN + 1),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_phase', q =>
        q.eq('userId', userId).eq('phase', 'ready'),
      )
      .take(MAX_OPEN_PHASE_OPPORTUNITIES_SCAN + 1),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_phase', q =>
        q.eq('userId', userId).eq('phase', 'preparing'),
      )
      .take(MAX_OPEN_PHASE_OPPORTUNITIES_SCAN + 1),
  ])

  const overflow = testOpen.length > MAX_OPEN_PHASE_OPPORTUNITIES_SCAN
    || ready.length > MAX_OPEN_PHASE_OPPORTUNITIES_SCAN
    || preparing.length > MAX_OPEN_PHASE_OPPORTUNITIES_SCAN

  return {
    opportunities: [
      ...testOpen.slice(0, MAX_OPEN_PHASE_OPPORTUNITIES_SCAN),
      ...ready.slice(0, MAX_OPEN_PHASE_OPPORTUNITIES_SCAN),
      ...preparing.slice(0, MAX_OPEN_PHASE_OPPORTUNITIES_SCAN),
    ],
    overflow,
  }
}

async function evaluateOpenCheckShieldInTx(
  ctx: ReadCtx,
  userId: string,
  mappingInfo: {
    readonly shieldTargets: readonly MappedObjectiveTarget[]
    readonly primaryTarget: MappedObjectiveTarget | null
    readonly mappingsOverflow: boolean
  },
  now: number,
  preloadedOpenPhaseScan?: OpenPhaseOpportunitiesScan,
): Promise<{
  readonly openCheck: ProofOpenCheckNavigationV1
  readonly overflow: boolean
}> {
  if (mappingInfo.mappingsOverflow) {
    // Fail-closed (#373): cannot prove no open check exists when concept mapping scan overflows.
    const fallback = mappingInfo.primaryTarget ?? mappingInfo.shieldTargets[0] ?? null
    return {
      openCheck: {
        isOpen: true,
        assessmentOpportunityId: null,
        learningVoidId: fallback?.learningVoidId ?? null,
        objectiveId: fallback?.objectiveId ?? null,
        studySessionId: null,
        threadId: null,
        checkKind: null,
        dueAtUtcMs: null,
        closeAtUtcMs: null,
      },
      overflow: true,
    }
  }
  return await detectOpenCheckForObjectivesInTx(
    ctx,
    userId,
    mappingInfo.shieldTargets,
    now,
    preloadedOpenPhaseScan,
  )
}

async function detectOpenCheckForObjectivesInTx(
  ctx: ReadCtx,
  userId: string,
  targets: readonly MappedObjectiveTarget[],
  now: number,
  preloadedOpenPhaseScan?: OpenPhaseOpportunitiesScan,
): Promise<{
  readonly openCheck: ProofOpenCheckNavigationV1
  readonly overflow: boolean
}> {
  if (targets.length === 0) {
    return {
      openCheck: emptyOpenCheckNavigation(),
      overflow: false,
    }
  }

  const objectiveIdSet = new Set(targets.map(target => String(target.objectiveId)))
  const openScan = preloadedOpenPhaseScan ?? await loadOpenPhaseOpportunitiesInTx(ctx, userId)

  for (const opportunity of openScan.opportunities) {
    if (!objectiveIdSet.has(String(opportunity.objectiveId))) continue
    if (isOpportunityOpenUnsealed(opportunity, now)) {
      return {
        openCheck: buildSafeOpenCheckNavigation(opportunity),
        overflow: openScan.overflow,
      }
    }
  }

  if (openScan.overflow) {
    // Fail-closed (#373): cannot prove no open check exists when an open phase overflows scan bound.
    const fallback = targets[0]!
    return {
      openCheck: {
        isOpen: true,
        assessmentOpportunityId: null,
        learningVoidId: fallback.learningVoidId,
        objectiveId: fallback.objectiveId,
        studySessionId: null,
        threadId: null,
        checkKind: null,
        dueAtUtcMs: null,
        closeAtUtcMs: null,
      },
      overflow: true,
    }
  }

  return {
    openCheck: emptyOpenCheckNavigation(),
    overflow: false,
  }
}

async function inspectSourceLineageInTx(
  ctx: ReadCtx,
  userId: string,
  conceptId: Id<'learnConcepts'>,
  targets: readonly MappedObjectiveTarget[],
  ladderRecord: Doc<'learnMasteryLadderRecords'> | null,
): Promise<{
  readonly hasT0Source: boolean
  readonly sourceRemoved: boolean
  readonly t2Only: boolean
  readonly sourceRemovedAtUtcMs: number | null
}> {
  let hasLiveT0 = false
  let sawRemovedT0 = false
  let latestRemovedAt: number | null = null

  const recordRemovedAt = (ts: number | undefined) => {
    if (ts === undefined) return
    if (latestRemovedAt === null || ts > latestRemovedAt) {
      latestRemovedAt = ts
    }
  }

  for (const target of targets) {
    const links = await ctx.db
      .query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
        q.eq('userId', userId).eq('objectiveId', target.objectiveId),
      )
      .take(MAX_OBJECTIVE_SOURCES_SCAN + 1)

    if (links.length > MAX_OBJECTIVE_SOURCES_SCAN) {
      // Fail-closed: cannot prove source lineage intact beyond scan cap.
      return {
        hasT0Source: false,
        sourceRemoved: true,
        t2Only: false,
        sourceRemovedAtUtcMs: null,
      }
    }

    for (const link of links) {
      if (link.coverage === 'gap') continue
      const snapshot = await ctx.db.get(link.sourceSnapshotId)
      const identity = snapshot?.sourceIdentityId
        ? await ctx.db.get(snapshot.sourceIdentityId)
        : null
      const withdrawn = snapshot !== null
        && snapshot.rightsStatus === 'permitted'
        && await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity)
      if (
        !withdrawn
        && isSourceSnapshotLiveForOwner(snapshot, userId, target.learningVoidId)
        && identity !== null
        && identity.userId === userId
        && identity.tombstonedAt === undefined
      ) {
        hasLiveT0 = true
      } else if (withdrawn || isSourceSnapshotRemovedOrWithdrawn(snapshot, identity, userId)) {
        sawRemovedT0 = true
        recordRemovedAt(snapshot?.evidencePurgedAt ?? identity?.tombstonedAt ?? snapshot?.rejectedAt ?? snapshot?.updatedAt)
      }
    }
  }

  // Also check concept & mastery ladder source dependencies for invalidated/withdrawn T0 sources.
  const [conceptDeps, ladderDeps] = await Promise.all([
    ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_conceptId', q => q.eq('userId', userId).eq('conceptId', conceptId))
      .take(MAX_CONCEPT_DEPS_SCAN + 1),
    ladderRecord
      ? ctx.db
          .query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_ladderRecordId', q =>
            q.eq('userId', userId).eq('ladderRecordId', ladderRecord._id),
          )
          .take(MAX_LADDER_DEPS_SCAN + 1)
      : Promise.resolve([] as Doc<'learnMasteryLadderDependencies'>[]),
  ])

  if (conceptDeps.length > MAX_CONCEPT_DEPS_SCAN || ladderDeps.length > MAX_LADDER_DEPS_SCAN) {
    // Fail-closed: cannot prove source lineage intact beyond dependency scan cap.
    return {
      hasT0Source: false,
      sourceRemoved: true,
      t2Only: false,
      sourceRemovedAtUtcMs: null,
    }
  }

  for (const dep of conceptDeps) {
    if (dep.dependencyKind !== 'source_snapshot' && dep.dependencyKind !== 'source_excerpt') continue
    if (dep.invalidatedAt !== undefined) {
      sawRemovedT0 = true
      recordRemovedAt(dep.invalidatedAt)
      continue
    }
    if (dep.sourceSnapshotId && dep.learningVoidId) {
      const snap = await ctx.db.get(dep.sourceSnapshotId)
      const identity = snap?.sourceIdentityId ? await ctx.db.get(snap.sourceIdentityId) : null
      const withdrawn = snap !== null
        && snap.rightsStatus === 'permitted'
        && await isDownstreamPublicSourceWithdrawn(ctx, snap, identity)
      if (withdrawn || isSourceSnapshotRemovedOrWithdrawn(snap, identity, userId)) {
        sawRemovedT0 = true
        recordRemovedAt(snap?.evidencePurgedAt ?? identity?.tombstonedAt ?? snap?.updatedAt)
      }
    }
  }

  for (const dep of ladderDeps) {
    if (dep.dependencyKind !== 'source_snapshot' && dep.dependencyKind !== 'source_excerpt') continue
    if (dep.invalidatedAt !== undefined) {
      sawRemovedT0 = true
      recordRemovedAt(dep.invalidatedAt)
      continue
    }
    if (dep.sourceSnapshotId) {
      const snap = await ctx.db.get(dep.sourceSnapshotId)
      const identity = snap?.sourceIdentityId ? await ctx.db.get(snap.sourceIdentityId) : null
      const withdrawn = snap !== null
        && snap.rightsStatus === 'permitted'
        && await isDownstreamPublicSourceWithdrawn(ctx, snap, identity)
      if (withdrawn || isSourceSnapshotRemovedOrWithdrawn(snap, identity, userId)) {
        sawRemovedT0 = true
        recordRemovedAt(snap?.evidencePurgedAt ?? identity?.tombstonedAt ?? snap?.updatedAt)
      }
    }
  }

  const sourceRemoved = sawRemovedT0 && !hasLiveT0
  const t2Only = !hasLiveT0 && !sawRemovedT0

  return {
    hasT0Source: hasLiveT0,
    sourceRemoved,
    t2Only,
    sourceRemovedAtUtcMs: sourceRemoved ? latestRemovedAt : null,
  }
}

async function loadOpenDisputesForTargetInTx(
  ctx: ReadCtx,
  userId: string,
  targetKey: string,
  conceptTitle: string,
): Promise<{
  readonly items: ProofOpenDisputeItemV1[]
  readonly hasKnowledgeDispute: boolean
  readonly hasSupportDispute: boolean
}> {
  const [targetEventsRaw, globalEventsRaw] = await Promise.all([
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', targetKey),
      )
      .take(MAX_DISPUTES_SCAN + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
      )
      .take(MAX_DISPUTES_SCAN + 1),
  ])

  const matchedEvents: Doc<'learnLearnerModelEvents'>[] = [
    ...targetEventsRaw.slice(0, MAX_DISPUTES_SCAN),
  ]

  for (const event of globalEventsRaw.slice(0, MAX_DISPUTES_SCAN)) {
    if (!event.disputedSubmissionId) continue
    const linksRaw = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', event.disputedSubmissionId!),
      )
      .take(MAX_SUBMISSION_LINKS_SCAN + 1)
    const matchesTarget = linksRaw.length > MAX_SUBMISSION_LINKS_SCAN
      || linksRaw.some(link =>
        link.targetKey === targetKey
        && link.status !== 'invalidated'
        && link.status !== 'withdrawn',
      )
    if (matchesTarget) {
      matchedEvents.push(event)
    }
  }

  let hasKnowledgeDispute = targetEventsRaw.length > MAX_DISPUTES_SCAN
    || globalEventsRaw.length > MAX_DISPUTES_SCAN
    || matchedEvents.length > MAX_DISPUTES_SCAN
  let hasSupportDispute = hasKnowledgeDispute

  for (const event of matchedEvents) {
    const layer = event.disputeLayer ?? 'both'
    if (layer === 'knowledge' || layer === 'both') hasKnowledgeDispute = true
    if (layer === 'support' || layer === 'both') hasSupportDispute = true
  }

  const items: ProofOpenDisputeItemV1[] = matchedEvents
    .slice(0, MAX_DISPUTES_SCAN)
    .map((event) => {
      const layer = event.disputeLayer ?? 'both'
      return {
        disputeEventId: event._id,
        targetKey: event.targetKey ?? targetKey,
        conceptTitle,
        disputeLayer: layer,
        reasonCode: event.reasonCode,
        disputedSubmissionId: event.disputedSubmissionId ?? null,
        createdAtUtcMs: event.createdAt,
        utcDate: formatUtcDate(event.createdAt),
      }
    })

  return { items, hasKnowledgeDispute, hasSupportDispute }
}

async function resolveLadderRecordForTargetsInTx(
  ctx: ReadCtx,
  userId: string,
  targets: readonly MappedObjectiveTarget[],
): Promise<Doc<'learnMasteryLadderRecords'> | null> {
  let chosen: Doc<'learnMasteryLadderRecords'> | null = null
  for (const target of targets) {
    const record = await ctx.db
      .query('learnMasteryLadderRecords')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId)
          .eq('blueprintRevisionId', target.blueprintRevisionId)
          .eq('objectiveId', target.objectiveId),
      )
      .first()
    if (!record || record.userId !== userId) continue
    if (!chosen || record.updatedAt > chosen.updatedAt) {
      chosen = record
    }
  }
  return chosen
}

function formatResponsePayloadExcerpt(
  payload: NonNullable<Awaited<ReturnType<typeof retainedResponsePayload>>>,
): string | null {
  let rawText: string
  switch (payload.kind) {
    case 'text':
      rawText = payload.text
      break
    case 'keyed':
      rawText = payload.keys.join(', ')
      break
    case 'numeric':
      rawText = `${payload.value} ${payload.unit}`.trim()
      break
    case 'ordered':
      rawText = payload.entries.join(' -> ')
      break
    case 'source_comparison':
      rawText = payload.comparison
      break
  }
  return sanitizeProofOfLearningText(rawText, LEARN_PROOF_OF_LEARNING_LIMITS.maxExcerptCodeUnits)
}

function deriveQualitativeVerdict(
  opportunity: Doc<'learnAssessmentOpportunities'>,
  attempt: Doc<'masteryAttempts'> | null,
  passingSubmissionIds: ReadonlySet<string>,
): ProofCheckVerdictLabelV1 {
  if (opportunity.phase === 'scored_pass') return 'passed'
  if (opportunity.phase === 'scored_fail') return 'did_not_meet_criteria'
  if (passingSubmissionIds.has(String(opportunity.submissionId ?? ''))) return 'passed'
  if (attempt) {
    if (attempt.serverScorePercent !== undefined) {
      return attempt.serverScorePercent >= LEARN_V2_MASTERY_LADDER_LIMITS.passingScorePercent
        && attempt.allEssentialCriteriaMet !== false
        ? 'passed'
        : 'did_not_meet_criteria'
    }
    return 'recorded'
  }
  if (opportunity.purpose.kind === 'calibration') return 'recorded'
  return 'sealed_pending'
}

type VerifiedSealedSubmissionMeta = Readonly<{
  response: Doc<'learnResponses'> & { scopeKind: 'v2', objectiveId: Id<'learnObjectives'> }
  submissionId: Id<'learnResponses'>
  acceptedAtUtcMs: number
  utcDate: string
  checkKind: ProofCheckKindV1
  assistanceLabel: ProofAssistanceLabelV1
  verdict: ProofCheckVerdictLabelV1
  preliminaryBodyStatus: 'available' | 'purged' | 'unavailable'
}>

type VerifiedSealedSubmissionEntry = Readonly<{
  submissionId: Id<'learnResponses'>
  acceptedAtUtcMs: number
  utcDate: string
  checkKind: ProofCheckKindV1
  assistanceLabel: ProofAssistanceLabelV1
  verdict: ProofCheckVerdictLabelV1
  bodyStatus: 'available' | 'purged' | 'unavailable'
  promptSummary: string | null
  responseExcerpt: string | null
}>

/**
 * Stage 1 (metadata-only): verifies owner, sealed phase, held-out isolation (#373),
 * and delivery-grant provenance WITHOUT hydrating response bodies (`retainedResponsePayload`).
 */
async function collectVerifiedSealedMetadataInTx(
  ctx: ReadCtx,
  userId: string,
  targetKey: string,
  approvedTargets: readonly MappedObjectiveTarget[],
  ladderRecord: Doc<'learnMasteryLadderRecords'> | null,
): Promise<VerifiedSealedSubmissionMeta[]> {
  if (approvedTargets.length === 0) {
    return []
  }

  const approvedOpportunityTargetKeys = new Set(
    approvedTargets.map(
      target => `${String(target.learningVoidId)}:${String(target.blueprintRevisionId)}:${String(target.objectiveId)}`,
    ),
  )

  const candidateSubmissionIds = new Set<Id<'learnResponses'>>()
  const heldOutSubmissionIds = new Set<string>()
  const passingSubmissionIds = new Set<string>()

  if (ladderRecord) {
    if (ladderRecord.practisingEvidenceSubmissionId) {
      candidateSubmissionIds.add(ladderRecord.practisingEvidenceSubmissionId)
    }
    for (const proof of [...ladderRecord.independentBasis, ...ladderRecord.retainedBasis]) {
      candidateSubmissionIds.add(proof.submissionId)
      passingSubmissionIds.add(String(proof.submissionId))
    }
    const decisions = await ctx.db
      .query('learnMasteryLadderDecisions')
      .withIndex('by_userId_and_ladderRecordId_and_sequence', q =>
        q.eq('userId', userId).eq('ladderRecordId', ladderRecord._id),
      )
      .take(MAX_LADDER_DECISIONS_SCAN + 1)
    for (const decision of decisions.slice(0, MAX_LADDER_DECISIONS_SCAN)) {
      if (decision.submissionId) candidateSubmissionIds.add(decision.submissionId)
    }
  }

  const [oldestLinks, newestLinks] = await Promise.all([
    ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_targetKey_and_acceptedAt', q =>
        q.eq('userId', userId).eq('targetKey', targetKey),
      )
      .order('asc')
      .take(MAX_OBSERVATION_LINKS_SCAN + 1),
    ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_targetKey_and_acceptedAt', q =>
        q.eq('userId', userId).eq('targetKey', targetKey),
      )
      .order('desc')
      .take(MAX_OBSERVATION_LINKS_SCAN + 1),
  ])

  for (const link of [
    ...oldestLinks.slice(0, MAX_OBSERVATION_LINKS_SCAN),
    ...newestLinks.slice(0, MAX_OBSERVATION_LINKS_SCAN),
  ]) {
    if (link.heldOutMeasurement) {
      heldOutSubmissionIds.add(String(link.submissionId))
      continue
    }
    if (link.status !== 'admitted' || link.invalidatedAt !== undefined) continue
    candidateSubmissionIds.add(link.submissionId)
    if (link.passed === true) passingSubmissionIds.add(String(link.submissionId))
  }

  // Query bounded per-objective opportunities newest-first via
  // `by_userId_and_objectiveId_and_firstSlotEpoch_and_openAt` (never Void-wide scans).
  const uniqueApprovedObjectiveIds = [...new Set(approvedTargets.map(target => target.objectiveId))]
  const objectiveOpportunityBatches = await Promise.all(
    uniqueApprovedObjectiveIds.map(async (objectiveId) => {
      const newest = await ctx.db
        .query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_objectiveId_and_firstSlotEpoch_and_openAt', q =>
          q.eq('userId', userId).eq('objectiveId', objectiveId),
        )
        .order('desc')
        .take(MAX_OBJECTIVE_OPPORTUNITIES_SCAN)
      if (newest.length < MAX_OBJECTIVE_OPPORTUNITIES_SCAN) {
        return newest
      }
      // If an objective has more than MAX_OBJECTIVE_OPPORTUNITIES_SCAN opportunities, also
      // read a tiny oldest slice so the earliest cold check remains discoverable.
      const oldest = await ctx.db
        .query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_objectiveId_and_firstSlotEpoch_and_openAt', q =>
          q.eq('userId', userId).eq('objectiveId', objectiveId),
        )
        .order('asc')
        .take(8)
      return [...newest, ...oldest]
    }),
  )

  for (const batch of objectiveOpportunityBatches) {
    for (const opp of batch) {
      if (!opp.submissionId) continue
      if (
        opp.assessmentPins.kind === 'measurement'
        || opp.purpose.kind === 'measurement_cold'
        || opp.purpose.kind === 'measurement_delayed'
      ) {
        heldOutSubmissionIds.add(String(opp.submissionId))
        continue
      }
      const oppTargetKey = `${String(opp.learningVoidId)}:${String(opp.blueprintRevisionId)}:${String(opp.objectiveId)}`
      if (!approvedOpportunityTargetKeys.has(oppTargetKey)) continue
      candidateSubmissionIds.add(opp.submissionId)
    }
  }

  const verified: VerifiedSealedSubmissionMeta[] = []
  for (const submissionId of candidateSubmissionIds) {
    if (heldOutSubmissionIds.has(String(submissionId))) continue
    const response = await ctx.db.get(submissionId)
    if (!response || response.userId !== userId || response.scopeKind !== 'v2') continue
    if (!('assessmentOpportunityId' in response) || !response.assessmentOpportunityId) continue
    if (response.invalidatedAt !== undefined || response.evidenceStatus !== 'available') continue
    // Defense-in-depth (#373): reject measurement-pinned responses directly on the response row.
    if (response.assessmentPins.kind === 'measurement') continue

    const opportunity = await ctx.db.get(response.assessmentOpportunityId)
    if (
      !opportunity
      || opportunity.userId !== userId
      || opportunity.submissionId !== response._id
      || opportunity.invalidatedAt !== undefined
      || opportunity.evidenceStatus !== 'available'
      || !SEALED_OPPORTUNITY_PHASES.has(opportunity.phase)
    ) {
      continue
    }

    // Strict approved-target & scope alignment: neither observation links, fallback ladder
    // records, nor scanned opportunities may surface non-approved or out-of-scope Void work.
    if (
      opportunity.learningVoidId !== response.learningVoidId
      || opportunity.blueprintRevisionId !== response.blueprintRevisionId
      || opportunity.objectiveId !== response.objectiveId
    ) {
      continue
    }
    const opportunityTargetKey = `${String(opportunity.learningVoidId)}:${String(opportunity.blueprintRevisionId)}:${String(opportunity.objectiveId)}`
    if (!approvedOpportunityTargetKeys.has(opportunityTargetKey)) {
      continue
    }

    // Strict held-out / measurement isolation (#373): NEVER surface held-out measurement forms.
    if (
      opportunity.assessmentPins.kind === 'measurement'
      || opportunity.purpose.kind === 'measurement_cold'
      || opportunity.purpose.kind === 'measurement_delayed'
    ) {
      continue
    }

    const caseId = opportunity.assessmentPins.kind === 'session_application' || opportunity.assessmentPins.kind === 'calibration'
      ? opportunity.assessmentPins.caseId
      : null
    if (caseId) {
      const caseRow = await ctx.db.get(caseId)
      if (
        !caseRow
        || caseRow.userId !== userId
        || caseRow.usageClass !== 'instructional'
        || caseRow.reservedAt !== undefined
      ) {
        continue
      }
    }

    // Strict delivery grant verification (#373): must have an existing granted/acknowledged exposure.
    if (!response.deliveryGrantId || opportunity.deliveryGrantId !== response.deliveryGrantId) {
      continue
    }
    const grant = await ctx.db.get(response.deliveryGrantId)
    if (
      !grant
      || grant.userId !== userId
      || grant.assessmentOpportunityId !== opportunity._id
      || (grant.status !== 'granted' && grant.status !== 'acknowledged')
    ) {
      continue
    }

    const attempt = opportunity.authoritativeAttemptId
      ? await ctx.db.get(opportunity.authoritativeAttemptId)
      : null
    const ownedAttempt = attempt && attempt.userId === userId && attempt.submissionId === response._id
      ? attempt
      : null

    const verdict = deriveQualitativeVerdict(opportunity, ownedAttempt, passingSubmissionIds)
    const assistanceLabel: ProofAssistanceLabelV1 = response.assistanceSnapshot.state === 'unassisted'
      && (ownedAttempt === null || (ownedAttempt.usedHint !== true && ownedAttempt.usedReveal !== true))
      ? 'unassisted'
      : response.assistanceSnapshot.state === 'assisted'
        || ownedAttempt?.usedHint === true
        || ownedAttempt?.usedReveal === true
        ? 'assisted'
        : 'unknown'

    const preliminaryBodyStatus: 'available' | 'purged' | 'unavailable' = response.bodyAvailability === 'purged'
      ? 'purged'
      : response.bodyAvailability === 'available'
        ? 'available'
        : 'unavailable'

    verified.push({
      response,
      submissionId: response._id,
      acceptedAtUtcMs: response.acceptedAt,
      utcDate: formatUtcDate(response.acceptedAt),
      checkKind: opportunity.purpose.kind,
      assistanceLabel,
      verdict,
      preliminaryBodyStatus,
    })
  }

  verified.sort((left, right) =>
    left.acceptedAtUtcMs - right.acceptedAtUtcMs
    || (String(left.submissionId) < String(right.submissionId) ? -1 : 1),
  )

  return verified
}

/**
 * Stage 2: hydrates `retainedResponsePayload` and owner-verified `promptSummary`
 * strictly for the selected cold/later pair (`<= 2` calls).
 */
async function hydrateProofWorkEntryInTx(
  ctx: ReadCtx,
  userId: string,
  meta: VerifiedSealedSubmissionMeta,
  objectiveTitleById: ReadonlyMap<string, string>,
): Promise<VerifiedSealedSubmissionEntry> {
  let bodyStatus: 'available' | 'purged' | 'unavailable'
  let responseExcerpt: string | null = null
  if (meta.response.bodyAvailability === 'purged') {
    bodyStatus = 'purged'
  } else {
    const payload = await retainedResponsePayload(ctx, userId, meta.response)
    if (payload) {
      const excerpt = formatResponsePayloadExcerpt(payload)
      if (excerpt) {
        bodyStatus = 'available'
        responseExcerpt = excerpt
      } else {
        bodyStatus = 'unavailable'
      }
    } else {
      bodyStatus = 'unavailable'
    }
  }

  let objTitle = objectiveTitleById.get(String(meta.response.objectiveId)) ?? null
  if (objTitle === null) {
    const objDoc = await ctx.db.get(meta.response.objectiveId)
    objTitle = objDoc && objDoc.userId === userId ? objDoc.title : null
  }
  const promptSummary = objTitle
    ? sanitizeProofOfLearningText(objTitle, LEARN_PROOF_OF_LEARNING_LIMITS.maxPromptSummaryCodeUnits)
    : null

  return {
    submissionId: meta.submissionId,
    acceptedAtUtcMs: meta.acceptedAtUtcMs,
    utcDate: meta.utcDate,
    checkKind: meta.checkKind,
    assistanceLabel: meta.assistanceLabel,
    verdict: meta.verdict,
    bodyStatus,
    promptSummary,
    responseExcerpt,
  }
}

function toProofWorkExcerpt(
  role: 'cold' | 'later',
  entry: VerifiedSealedSubmissionEntry,
): ProofWorkExcerptV1 {
  return {
    role,
    submissionId: entry.submissionId,
    acceptedAtUtcMs: entry.acceptedAtUtcMs,
    utcDate: entry.utcDate,
    checkKind: entry.checkKind,
    assistanceLabel: entry.assistanceLabel,
    verdict: entry.verdict,
    bodyStatus: entry.bodyStatus,
    promptSummary: entry.promptSummary,
    responseExcerpt: entry.bodyStatus === 'available' ? entry.responseExcerpt : null,
    sealed: true,
    deliveryGrantVerified: true,
  }
}

function selectColdAndLaterEntries<T extends {
  readonly submissionId: Id<'learnResponses'>
  readonly acceptedAtUtcMs: number
  readonly assistanceLabel: ProofAssistanceLabelV1
}>(
  entries: readonly T[],
): {
  readonly cold: T | null
  readonly later: T | null
} {
  if (entries.length === 0) return { cold: null, later: null }
  const cold = entries[0]!
  // Later comparison prefers the latest distinct unassisted check after the cold work.
  let later: T | null = null
  for (let idx = entries.length - 1; idx >= 1; idx--) {
    const candidate = entries[idx]!
    if (candidate.submissionId === cold.submissionId) continue
    if (candidate.acceptedAtUtcMs <= cold.acceptedAtUtcMs) continue
    if (candidate.assistanceLabel === 'unassisted') {
      later = candidate
      break
    }
  }
  return { cold, later }
}

function deriveConfidenceCalibrationLabel(
  projection: Doc<'learnLearnerModelProjections'> | null,
  withheld: boolean,
): ConfidenceCalibrationLabelV1 {
  if (withheld) return 'withheld'
  if (
    !projection
    || projection.supportConfidencePairCount < LEARN_LEARNER_MODEL_LIMITS.confidenceCalibrationMinPairs
    || projection.supportConfidenceMeanError === undefined
  ) {
    return 'insufficient_evidence'
  }
  if (projection.supportConfidenceMeanError >= CONFIDENCE_CALIBRATION_DELTA_THRESHOLD) {
    return 'tends_higher'
  }
  if (projection.supportConfidenceMeanError <= -CONFIDENCE_CALIBRATION_DELTA_THRESHOLD) {
    return 'tends_lower'
  }
  return 'broadly_aligned'
}

function filterCanonicalMisconceptionTags(
  tags: readonly string[],
): AdaptiveMisconceptionTag[] {
  const result: AdaptiveMisconceptionTag[] = []
  const seen = new Set<string>()
  for (const tag of tags) {
    if (!ALLOWED_MISCONCEPTION_TAG_SET.has(tag) || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag as AdaptiveMisconceptionTag)
    if (result.length >= LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions) break
  }
  return result
}

function computeNextRetainedWindowUtcMs(
  ladderRecord: Doc<'learnMasteryLadderRecords'> | null,
): number | null {
  if (!ladderRecord || !ladderRecord.liveReadiness) return null
  if (ladderRecord.rung !== 'independent' && ladderRecord.rung !== 'retained') return null
  if (ladderRecord.retainedBasis.length === 0 && ladderRecord.independentAttainedAtUtcMs !== undefined) {
    return ladderRecord.independentAttainedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
  }
  if (ladderRecord.retainedBasis.length === 1) {
    return ladderRecord.retainedBasis[0]!.acceptedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
  }
  if (ladderRecord.retainedBasis.length === 2) {
    const first = ladderRecord.retainedBasis[0]!.acceptedAtUtcMs
    const second = ladderRecord.retainedBasis[1]!.acceptedAtUtcMs
    return Math.max(
      second + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs,
      first + LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs,
    )
  }
  return null
}

// ============================================================================
// 1. getConceptProofDetailInTx
// ============================================================================

export type GetConceptProofDetailInput = Readonly<{
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  learningVoidId?: Id<'learningVoids'>
  now?: number
}>

type ConceptProofComputationOptions = Readonly<{
  includeExcerpts: boolean
  skipOwnerAndScopeChecks?: boolean
  preloadedModelState?: Doc<'learnLearnerModelState'> | null
  preloadedOpenPhaseScan?: OpenPhaseOpportunitiesScan
}>

async function computeConceptProofDetailCoreInTx(
  ctx: QueryCtx,
  userId: string,
  input: GetConceptProofDetailInput,
  options: ConceptProofComputationOptions,
): Promise<ConceptProofDetailV1> {
  if (!options.skipOwnerAndScopeChecks) {
    await assertLiveProofOwnerInTx(ctx, userId)
  }
  const now = input.now ?? Date.now()

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner')
  }
  if (!options.skipOwnerAndScopeChecks && input.learningVoidId) {
    const learningVoid = await ctx.db.get(input.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
  }

  const targetKey = buildConceptTargetKey(concept._id, capability._id)
  const conceptTitle = sanitizeRequiredText(concept.label, 'Untitled concept', 300)
  const capabilityTitle = sanitizeRequiredText(capability.operation, 'Capability', 300)

  const [modelState, mappingInfo, disputeInfo, fencedRead] = await Promise.all([
    options.preloadedModelState !== undefined
      ? Promise.resolve(options.preloadedModelState)
      : ctx.db
          .query('learnLearnerModelState')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .first(),
    loadTargetMappingsInTx(ctx, userId, concept._id, capability._id, input.learningVoidId),
    loadOpenDisputesForTargetInTx(ctx, userId, targetKey, conceptTitle),
    readFencedLearnerModelProjectionInTx(ctx, userId, { targetKey, now }),
  ])

  // Authoritative mastery ladder rung & evidence dates MUST come strictly from
  // approved mappings (never `suggested` or `revoked` mappings).
  // Source lineage inspects approved targets (or disputed targets so `source_removed`
  // remains visible on disputed mappings), never `suggested` or `revoked` mappings.
  const lineageTargets = mappingInfo.approvedTargets.length > 0
    ? mappingInfo.approvedTargets
    : mappingInfo.disputedTargets

  // Open-check shield (#373) runs across ALL non-rejected, non-revoked mappings
  // (`approved`, `disputed`, `suggested`) across ALL Voids, failing closed on overflow.
  const [ladderRecord, openCheckScan] = await Promise.all([
    resolveLadderRecordForTargetsInTx(ctx, userId, mappingInfo.approvedTargets),
    evaluateOpenCheckShieldInTx(
      ctx,
      userId,
      mappingInfo,
      now,
      options.preloadedOpenPhaseScan,
    ),
  ])

  const sourceLineage = await inspectSourceLineageInTx(
    ctx,
    userId,
    concept._id,
    lineageTargets,
    ladderRecord,
  )

  const modelPaused = modelState !== null && !modelState.enabled
  const hasOpenKnowledgeDispute = disputeInfo.hasKnowledgeDispute || mappingInfo.disputedMappingCount > 0
  const hasOpenCheck = openCheckScan.openCheck.isOpen

  // Compute qualitative Knowledge estimate strictly without numeric means/dispersions/percentages.
  // Never read raw `fencedRead.projection` timestamps while an authority fence is active.
  let knowledgeUncertainty: LearnKnowledgeUncertainty = 'unknown'
  let knowledgeDirection: LearnKnowledgeDirection = 'none'
  let latestKnowledgeEvidenceAtUtcMs: number | null = null

  if (fencedRead.status === 'available' || fencedRead.status === 'unknown') {
    knowledgeUncertainty = fencedRead.knowledge.uncertainty
    knowledgeDirection = fencedRead.knowledge.direction
    latestKnowledgeEvidenceAtUtcMs = fencedRead.knowledge.latestAcceptedAtUtcMs
  } else if (fencedRead.status === 'unavailable' && fencedRead.reasonCode === 'state_missing') {
    knowledgeUncertainty = 'unknown'
    knowledgeDirection = 'none'
    latestKnowledgeEvidenceAtUtcMs = null
  } else if (fencedRead.status === 'unavailable' || fencedRead.status === 'disabled') {
    knowledgeUncertainty = 'unavailable'
    knowledgeDirection = 'none'
    latestKnowledgeEvidenceAtUtcMs = null
  }

  // Latest verified check timestamp across Knowledge estimate and Mastery Ladder.
  const latestEvidenceAtUtcMs = latestKnowledgeEvidenceAtUtcMs !== null && ladderRecord?.lastVerifiedResultAtUtcMs !== undefined
    ? Math.max(latestKnowledgeEvidenceAtUtcMs, ladderRecord.lastVerifiedResultAtUtcMs)
    : (latestKnowledgeEvidenceAtUtcMs ?? ladderRecord?.lastVerifiedResultAtUtcMs ?? null)

  const freshnessBucket = computeFreshnessBucket(latestEvidenceAtUtcMs, now)
  const isStaleByAge = latestEvidenceAtUtcMs !== null
    && now - latestEvidenceAtUtcMs >= LEARN_PROOF_OF_LEARNING_LIMITS.staleThresholdMs

  if (hasOpenCheck || hasOpenKnowledgeDispute || modelPaused || sourceLineage.sourceRemoved) {
    knowledgeUncertainty = 'unavailable'
    knowledgeDirection = 'none'
  } else if (sourceLineage.t2Only) {
    knowledgeUncertainty = 'unknown'
    knowledgeDirection = 'none'
  } else if (isStaleByAge && knowledgeUncertainty !== 'unknown' && knowledgeUncertainty !== 'unavailable') {
    knowledgeUncertainty = 'stale'
    knowledgeDirection = 'none'
  } else if (knowledgeUncertainty !== 'ready') {
    knowledgeDirection = 'none'
  }

  // Open-check shield (#373): NEVER read/emit cold or later excerpts or verdicts while a check is open.
  let proofAvailability: 'available' | 'unavailable' = 'unavailable'
  let unavailableReason: ProofUnavailableReasonV1 | null = null
  const secondaryReasons: ProofUnavailableReasonV1[] = []
  let coldWork: ProofWorkExcerptV1 | null = null
  let laterWork: ProofWorkExcerptV1 | null = null
  let verdictIntactSummary: ProofVerdictIntactSummaryV1 | null = null

  const pushSecondary = (reason: ProofUnavailableReasonV1) => {
    if (reason !== unavailableReason && !secondaryReasons.includes(reason)) {
      secondaryReasons.push(reason)
    }
  }

  if (hasOpenCheck) {
    unavailableReason = 'open_check'
    coldWork = null
    laterWork = null
    verdictIntactSummary = null
  } else {
    // Stage 1: metadata-only verification across approved-target candidate submissions (zero body reads).
    const sealedMeta = await collectVerifiedSealedMetadataInTx(
      ctx,
      userId,
      targetKey,
      mappingInfo.approvedTargets,
      ladderRecord,
    )
    const selectedMeta = selectColdAndLaterEntries(sealedMeta)

    // Stage 2: hydrate `retainedResponsePayload` ONLY for the selected cold & later pair (<= 2 calls),
    // and skip body hydration completely when computing index summaries (`includeExcerpts === false`).
    let cold: VerifiedSealedSubmissionEntry | null = null
    let later: VerifiedSealedSubmissionEntry | null = null
    if (options.includeExcerpts) {
      const objectiveTitleById = new Map<string, string>(
        mappingInfo.approvedTargets.map(target => [String(target.objectiveId), target.objective.title]),
      )
      const [hydratedCold, hydratedLater] = await Promise.all([
        selectedMeta.cold
          ? hydrateProofWorkEntryInTx(ctx, userId, selectedMeta.cold, objectiveTitleById)
          : Promise.resolve(null),
        selectedMeta.later
          ? hydrateProofWorkEntryInTx(ctx, userId, selectedMeta.later, objectiveTitleById)
          : Promise.resolve(null),
      ])
      cold = hydratedCold
      later = hydratedLater
    }

    const coldAcceptedAt = selectedMeta.cold?.acceptedAtUtcMs ?? null
    const laterAcceptedAt = selectedMeta.later?.acceptedAtUtcMs ?? null
    const latestEntryAt = laterAcceptedAt ?? coldAcceptedAt ?? latestEvidenceAtUtcMs
    const entryStale = (latestEntryAt !== null && now - latestEntryAt >= LEARN_PROOF_OF_LEARNING_LIMITS.staleThresholdMs)
      || isStaleByAge
      || knowledgeUncertainty === 'stale'

    const coldBodyStatus = cold?.bodyStatus ?? selectedMeta.cold?.preliminaryBodyStatus ?? null
    const laterBodyStatus = later?.bodyStatus ?? selectedMeta.later?.preliminaryBodyStatus ?? null
    const anyBodyPurged = coldBodyStatus === 'purged' || laterBodyStatus === 'purged'

    if (selectedMeta.cold || selectedMeta.later) {
      verdictIntactSummary = {
        coldVerdict: selectedMeta.cold?.verdict ?? null,
        coldAcceptedAtUtcMs: selectedMeta.cold?.acceptedAtUtcMs ?? null,
        coldUtcDate: selectedMeta.cold?.utcDate ?? null,
        laterVerdict: selectedMeta.later?.verdict ?? null,
        laterAcceptedAtUtcMs: selectedMeta.later?.acceptedAtUtcMs ?? null,
        laterUtcDate: selectedMeta.later?.utcDate ?? null,
      }
    }

    if (hasOpenKnowledgeDispute) {
      unavailableReason = 'open_dispute'
      if (modelPaused) pushSecondary('model_paused')
      if (sourceLineage.sourceRemoved) pushSecondary('source_removed')
      if (anyBodyPurged) pushSecondary('body_purged_verdict_intact')
      if (entryStale) pushSecondary('stale')
    } else if (sourceLineage.sourceRemoved) {
      unavailableReason = 'source_removed'
      if (modelPaused) pushSecondary('model_paused')
      if (anyBodyPurged) pushSecondary('body_purged_verdict_intact')
    } else if (sourceLineage.t2Only) {
      unavailableReason = 'no_t0_source'
      if (modelPaused) pushSecondary('model_paused')
    } else if (modelPaused) {
      unavailableReason = 'model_paused'
      if (anyBodyPurged) pushSecondary('body_purged_verdict_intact')
      if (entryStale) pushSecondary('stale')
      if (!selectedMeta.cold || !selectedMeta.later) pushSecondary('sparse_unpaired')
    } else if (anyBodyPurged) {
      unavailableReason = 'body_purged_verdict_intact'
      if (cold) coldWork = toProofWorkExcerpt('cold', cold)
      if (later) laterWork = toProofWorkExcerpt('later', later)
      if (!selectedMeta.cold || !selectedMeta.later) pushSecondary('sparse_unpaired')
      if (entryStale) pushSecondary('stale')
    } else if (!selectedMeta.cold || !selectedMeta.later) {
      unavailableReason = 'sparse_unpaired'
      if (cold && cold.bodyStatus === 'available') {
        coldWork = toProofWorkExcerpt('cold', cold)
      }
      if (entryStale) pushSecondary('stale')
    } else if (coldBodyStatus !== 'available' || laterBodyStatus !== 'available') {
      unavailableReason = 'sparse_unpaired'
      if (cold) coldWork = toProofWorkExcerpt('cold', cold)
      if (later) laterWork = toProofWorkExcerpt('later', later)
      if (entryStale) pushSecondary('stale')
    } else if (entryStale) {
      unavailableReason = 'stale'
      if (cold) coldWork = toProofWorkExcerpt('cold', cold)
      if (later) laterWork = toProofWorkExcerpt('later', later)
    } else {
      proofAvailability = 'available'
      unavailableReason = null
      if (cold) coldWork = toProofWorkExcerpt('cold', cold)
      if (later) laterWork = toProofWorkExcerpt('later', later)
    }
  }

  const independentPassDatesUtcMs = (ladderRecord?.independentBasis ?? [])
    .slice(0, LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates)
    .map(item => item.acceptedAtUtcMs)
  const retainedPassDatesUtcMs = (ladderRecord?.retainedBasis ?? [])
    .slice(0, LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates)
    .map(item => item.acceptedAtUtcMs)
  const nextRetainedWindowAtUtcMs = computeNextRetainedWindowUtcMs(ladderRecord)

  const primary = mappingInfo.primaryTarget
  const detail: ConceptProofDetailV1 = {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    targetKey,
    concept: {
      conceptId: concept._id,
      title: conceptTitle,
      canonicalDefinition: sanitizeRequiredText(concept.canonicalDefinition, conceptTitle, 1_000),
      status: concept.status,
      currentRevision: concept.currentRevision,
    },
    capability: {
      capabilityId: capability._id,
      title: capabilityTitle,
      coverageSummary: sanitizeRequiredText(capability.coverageSummary, capabilityTitle, 500),
      depth: capability.depth,
      transferDemand: capability.transferDemand,
      permittedSupport: capability.permittedSupport,
    },
    mapping: {
      status: mappingInfo.mappingStatus,
      approvedMappingCount: mappingInfo.approvedMappingCount,
      disputedMappingCount: mappingInfo.disputedMappingCount,
      primaryMappingId: primary?.mapping._id ?? null,
      primaryMappingRevision: primary?.mapping.mappingRevision ?? null,
      learningVoidId: primary?.learningVoidId ?? null,
      voidTitle: primary ? sanitizeRequiredText(primary.learningVoid.title, 'Learning Void', 300) : null,
      objectiveId: primary?.objectiveId ?? null,
      objectiveTitle: primary ? sanitizeRequiredText(primary.objective.title, 'Objective', 300) : null,
    },
    sourceLineage: {
      hasT0Source: sourceLineage.hasT0Source,
      sourceRemoved: sourceLineage.sourceRemoved,
      t2Only: sourceLineage.t2Only,
      sourceRemovedAtUtcMs: sourceLineage.sourceRemovedAtUtcMs,
      sourceRemovedUtcDate: sourceLineage.sourceRemovedAtUtcMs !== null
        ? formatUtcDate(sourceLineage.sourceRemovedAtUtcMs)
        : null,
    },
    masteryLadder: {
      rung: ladderRecord?.rung ?? 'unseen',
      liveReadiness: ladderRecord?.liveReadiness ?? false,
      availability: ladderRecord?.evidenceAvailability ?? 'available',
      practisingAtUtcMs: ladderRecord?.practisingAtUtcMs ?? null,
      practisingUtcDate: ladderRecord?.practisingAtUtcMs !== undefined
        ? formatUtcDate(ladderRecord.practisingAtUtcMs)
        : null,
      independentPassDatesUtcMs,
      independentPassUtcDates: independentPassDatesUtcMs.map(formatUtcDate),
      independentAttainedAtUtcMs: ladderRecord?.independentAttainedAtUtcMs ?? null,
      independentAttainedUtcDate: ladderRecord?.independentAttainedAtUtcMs !== undefined
        ? formatUtcDate(ladderRecord.independentAttainedAtUtcMs)
        : null,
      retainedPassDatesUtcMs,
      retainedPassUtcDates: retainedPassDatesUtcMs.map(formatUtcDate),
      retainedAttainedAtUtcMs: ladderRecord?.retainedAttainedAtUtcMs ?? null,
      retainedAttainedUtcDate: ladderRecord?.retainedAttainedAtUtcMs !== undefined
        ? formatUtcDate(ladderRecord.retainedAttainedAtUtcMs)
        : null,
      lastVerifiedResultAtUtcMs: ladderRecord?.lastVerifiedResultAtUtcMs ?? null,
      lastVerifiedResultUtcDate: ladderRecord?.lastVerifiedResultAtUtcMs !== undefined
        ? formatUtcDate(ladderRecord.lastVerifiedResultAtUtcMs)
        : null,
      revokedAtUtcMs: ladderRecord?.revokedAtUtcMs ?? null,
      revokedUtcDate: ladderRecord?.revokedAtUtcMs !== undefined
        ? formatUtcDate(ladderRecord.revokedAtUtcMs)
        : null,
      nextRetainedWindowAtUtcMs,
      nextRetainedWindowUtcDate: nextRetainedWindowAtUtcMs !== null
        ? formatUtcDate(nextRetainedWindowAtUtcMs)
        : null,
    },
    knowledgeEstimate: {
      uncertainty: knowledgeUncertainty,
      direction: knowledgeDirection,
      freshnessBucket,
      latestEvidenceAtUtcMs,
      latestEvidenceUtcDate: latestEvidenceAtUtcMs !== null ? formatUtcDate(latestEvidenceAtUtcMs) : null,
      withheldByOpenDispute: hasOpenKnowledgeDispute,
      withheldByModelPaused: modelPaused,
      withheldByOpenCheck: hasOpenCheck,
    },
    openCheck: openCheckScan.openCheck,
    proofComparison: {
      availability: proofAvailability,
      unavailableReason,
      secondaryReasons,
      coldWork,
      laterWork,
      verdictIntactSummary,
    },
    openDisputes: disputeInfo.items,
    modelStateRevision: modelState?.stateRevision ?? 0,
    asOfUtcMs: now,
  }

  if (!options.includeExcerpts) {
    return detail
  }

  return assertProofOfLearningDisclosureSafe(detail, conceptProofDetailPayloadSchema, {
    forbiddenOwnerIds: [userId],
  })
}

export async function getConceptProofDetailInTx(
  ctx: QueryCtx,
  userId: string,
  input: GetConceptProofDetailInput,
): Promise<ConceptProofDetailV1> {
  return await computeConceptProofDetailCoreInTx(ctx, userId, input, {
    includeExcerpts: true,
  })
}

// ============================================================================
// 2. getHowYoureLearningIndexInTx
// ============================================================================

export type GetHowYoureLearningIndexInput = Readonly<{
  learningVoidId?: Id<'learningVoids'>
  limit?: number
  now?: number
}>

export async function getHowYoureLearningIndexInTx(
  ctx: QueryCtx,
  userId: string,
  input: GetHowYoureLearningIndexInput = {},
): Promise<HowYoureLearningIndexResponseV1> {
  await assertLiveProofOwnerInTx(ctx, userId)
  const now = input.now ?? Date.now()
  const limit = input.limit ?? LEARN_PROOF_OF_LEARNING_LIMITS.defaultIndexItems
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEARN_PROOF_OF_LEARNING_LIMITS.maxIndexItems) {
    throw new LearnInputValidationError(
      `limit must be an integer between 1 and ${LEARN_PROOF_OF_LEARNING_LIMITS.maxIndexItems}`,
    )
  }

  if (input.learningVoidId) {
    const learningVoid = await ctx.db.get(input.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
    const liveFolder = await getLiveFolder(ctx, userId, learningVoid.folderId)
    if (!liveFolder) {
      throw new LearnAccessError('Learning Void folder is not active')
    }
  }

  const [modelState, openDisputeProbe, openPhaseScan] = await Promise.all([
    ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first(),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open'),
      )
      .take(1),
    loadOpenPhaseOpportunitiesInTx(ctx, userId),
  ])

  const targetPairs: Array<{
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
  }> = []
  const seenTargets = new Set<string>()
  let hasMore = false

  if (input.learningVoidId) {
    const voidMappingsRaw = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', input.learningVoidId),
      )
      .take(MAX_VOID_MAPPINGS_SCAN + 1)

    if (voidMappingsRaw.length > MAX_VOID_MAPPINGS_SCAN) {
      hasMore = true
    }

    for (const mapping of voidMappingsRaw.slice(0, MAX_VOID_MAPPINGS_SCAN)) {
      if (mapping.state === 'rejected' || mapping.state === 'revoked') continue
      const key = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)
      if (seenTargets.has(key)) continue
      seenTargets.add(key)
      if (targetPairs.length >= limit) {
        hasMore = true
        break
      }
      targetPairs.push({
        conceptId: mapping.conceptId,
        capabilityId: mapping.capabilityId,
      })
    }
  } else {
    const conceptsRaw = await ctx.db
      .query('learnConcepts')
      .withIndex('by_userId_and_status_and_updatedAt', q =>
        q.eq('userId', userId).eq('status', 'active'),
      )
      .order('desc')
      .take(MAX_CONCEPTS_SCAN + 1)

    if (conceptsRaw.length > MAX_CONCEPTS_SCAN) {
      hasMore = true
    }

    for (const concept of conceptsRaw.slice(0, MAX_CONCEPTS_SCAN)) {
      const capabilitiesRaw = await ctx.db
        .query('learnConceptCapabilities')
        .withIndex('by_userId_and_conceptId_and_demandDigest', q =>
          q.eq('userId', userId).eq('conceptId', concept._id),
        )
        .take(MAX_CAPABILITIES_PER_CONCEPT + 1)

      if (capabilitiesRaw.length > MAX_CAPABILITIES_PER_CONCEPT) {
        hasMore = true
      }

      for (const capability of capabilitiesRaw.slice(0, MAX_CAPABILITIES_PER_CONCEPT)) {
        const key = buildConceptTargetKey(concept._id, capability._id)
        if (seenTargets.has(key)) continue
        seenTargets.add(key)
        if (targetPairs.length >= limit) {
          hasMore = true
          break
        }
        targetPairs.push({
          conceptId: concept._id,
          capabilityId: capability._id,
        })
      }
      if (targetPairs.length >= limit && hasMore) break
    }
  }

  const items: HowYoureLearningIndexItemV1[] = []
  for (const pair of targetPairs) {
    const detail = await computeConceptProofDetailCoreInTx(
      ctx,
      userId,
      {
        conceptId: pair.conceptId,
        capabilityId: pair.capabilityId,
        learningVoidId: input.learningVoidId,
        now,
      },
      {
        includeExcerpts: false,
        skipOwnerAndScopeChecks: true,
        preloadedModelState: modelState,
        preloadedOpenPhaseScan: openPhaseScan,
      },
    )
    const isStale = detail.proofComparison.unavailableReason === 'stale'
      || detail.proofComparison.secondaryReasons.includes('stale')
      || detail.knowledgeEstimate.uncertainty === 'stale'
    const bodyPurgedVerdictIntact = detail.proofComparison.unavailableReason === 'body_purged_verdict_intact'
      || detail.proofComparison.secondaryReasons.includes('body_purged_verdict_intact')

    items.push({
      targetKey: detail.targetKey,
      conceptId: detail.concept.conceptId,
      title: detail.concept.title,
      capabilityId: detail.capability.capabilityId,
      capabilityTitle: detail.capability.title,
      ladderRung: detail.masteryLadder.rung,
      knowledgeUncertainty: detail.knowledgeEstimate.uncertainty,
      lastEvidenceAtUtcMs: detail.knowledgeEstimate.latestEvidenceAtUtcMs,
      lastEvidenceUtcDate: detail.knowledgeEstimate.latestEvidenceUtcDate,
      badges: {
        hasOpenCheck: detail.openCheck.isOpen,
        hasOpenDispute: detail.openDisputes.length > 0 || detail.mapping.disputedMappingCount > 0,
        proofUnavailableReason: detail.proofComparison.unavailableReason,
        sourceRemoved: detail.sourceLineage.sourceRemoved,
        t2Only: detail.sourceLineage.t2Only,
        bodyPurgedVerdictIntact,
        isStale,
      },
      voidContext: detail.mapping.learningVoidId && detail.mapping.voidTitle
        ? {
            learningVoidId: detail.mapping.learningVoidId,
            voidTitle: detail.mapping.voidTitle,
            objectiveId: detail.mapping.objectiveId,
            objectiveTitle: detail.mapping.objectiveTitle,
          }
        : null,
    })
  }

  const response: HowYoureLearningIndexResponseV1 = {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    modelEnabled: modelState?.enabled ?? true,
    hasOpenDisputes: openDisputeProbe.length > 0 || items.some(item => item.badges.hasOpenDispute),
    items,
    hasMore,
    asOfUtcMs: now,
  }

  return assertProofOfLearningDisclosureSafe(response, howYoureLearningIndexResponsePayloadSchema, {
    forbiddenOwnerIds: [userId],
  })
}

// ============================================================================
// 3. getSupportObservationsViewInTx
// ============================================================================

export type GetSupportObservationsViewInput = Readonly<{
  conceptId?: Id<'learnConcepts'>
  capabilityId?: Id<'learnConceptCapabilities'>
  limit?: number
  now?: number
}>

export async function getSupportObservationsViewInTx(
  ctx: QueryCtx,
  userId: string,
  input: GetSupportObservationsViewInput = {},
): Promise<SupportObservationsViewV1> {
  await assertLiveProofOwnerInTx(ctx, userId)
  const now = input.now ?? Date.now()

  if (input.capabilityId !== undefined && input.conceptId === undefined) {
    throw new LearnInputValidationError('capabilityId requires conceptId')
  }

  const limit = input.limit ?? LEARN_PROOF_OF_LEARNING_LIMITS.defaultIndexItems
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEARN_PROOF_OF_LEARNING_LIMITS.maxSupportConceptItems) {
    throw new LearnInputValidationError(
      `limit must be an integer between 1 and ${LEARN_PROOF_OF_LEARNING_LIMITS.maxSupportConceptItems}`,
    )
  }

  let scopedTargetKey: string | null = null
  if (input.conceptId) {
    const concept = await ctx.db.get(input.conceptId)
    if (!concept || concept.userId !== userId) {
      throw new LearnAccessError('Concept not found for authenticated owner')
    }
    if (input.capabilityId) {
      const capability = await ctx.db.get(input.capabilityId)
      if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
        throw new LearnAccessError('Capability contract not found for authenticated owner')
      }
      scopedTargetKey = buildConceptTargetKey(concept._id, capability._id)
    }
  }

  const [modelState, openDisputesRaw, openPhaseScan] = await Promise.all([
    ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first(),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open'),
      )
      .take(MAX_DISPUTES_SCAN + 1),
    loadOpenPhaseOpportunitiesInTx(ctx, userId),
  ])

  let rawProjections: Doc<'learnLearnerModelProjections'>[]
  let hasMoreItems = false
  if (scopedTargetKey) {
    rawProjections = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_targetKey', q =>
        q.eq('userId', userId).eq('targetKey', scopedTargetKey!),
      )
      .take(1)
  } else if (input.conceptId) {
    const fetched = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_conceptId_and_capabilityId', q =>
        q.eq('userId', userId).eq('conceptId', input.conceptId!),
      )
      .take(limit + 1)
    hasMoreItems = fetched.length > limit
    rawProjections = fetched.slice(0, limit)
  } else {
    const fetched = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(limit + 1)
    hasMoreItems = fetched.length > limit
    rawProjections = fetched.slice(0, limit)
  }

  const targetsToInspect: Array<{
    targetKey: string
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
  }> = rawProjections.map(row => ({
    targetKey: row.targetKey,
    conceptId: row.conceptId,
    capabilityId: row.capabilityId,
  }))

  if (targetsToInspect.length === 0 && scopedTargetKey && input.conceptId && input.capabilityId) {
    targetsToInspect.push({
      targetKey: scopedTargetKey,
      conceptId: input.conceptId,
      capabilityId: input.capabilityId,
    })
  }

  const modelEnabled = modelState?.enabled ?? true
  const authorityFenceActive = modelState ? isAuthorityFenceActive(modelState) : false

  const conceptTitleCache = new Map<string, string>()
  const getConceptTitle = async (conceptId: Id<'learnConcepts'>): Promise<string | null> => {
    const key = String(conceptId)
    if (conceptTitleCache.has(key)) return conceptTitleCache.get(key)!
    const concept = await ctx.db.get(conceptId)
    if (!concept || concept.userId !== userId) return null
    const title = sanitizeRequiredText(concept.label, 'Untitled concept', 300)
    conceptTitleCache.set(key, title)
    return title
  }

  const items: SupportObservationConceptItemV1[] = []
  for (const target of targetsToInspect) {
    const [concept, capability] = await Promise.all([
      ctx.db.get(target.conceptId),
      ctx.db.get(target.capabilityId),
    ])
    if (!concept || concept.userId !== userId || !capability || capability.userId !== userId || capability.conceptId !== concept._id) {
      continue
    }

    const conceptTitle = sanitizeRequiredText(concept.label, 'Untitled concept', 300)
    conceptTitleCache.set(String(concept._id), conceptTitle)
    const capabilityTitle = sanitizeRequiredText(capability.operation, 'Capability', 300)

    const [mappingInfo, disputeInfo, fencedRead] = await Promise.all([
      loadTargetMappingsInTx(ctx, userId, concept._id, capability._id),
      loadOpenDisputesForTargetInTx(ctx, userId, target.targetKey, conceptTitle),
      readFencedLearnerModelProjectionInTx(ctx, userId, { targetKey: target.targetKey, now }),
    ])

    const openCheckScan = await evaluateOpenCheckShieldInTx(ctx, userId, mappingInfo, now, openPhaseScan)

    const hasSupportDispute = disputeInfo.hasSupportDispute || mappingInfo.disputedMappingCount > 0
    const voidTitle = mappingInfo.primaryTarget
      ? sanitizeRequiredText(mappingInfo.primaryTarget.learningVoid.title, 'Learning Void', 300)
      : null

    let availability: LearnSupportAvailability = 'unknown'
    let unavailableReason: SupportUnavailableReasonV1 | null = null
    let helpDependence: SupportSignalLevelV1 = 'insufficient_evidence'
    let errorPatternSignal: SupportSignalLevelV1 = 'insufficient_evidence'
    let recurringMisconceptionTags: AdaptiveMisconceptionTag[] = []
    let confidenceCalibration: ConfidenceCalibrationLabelV1 = 'insufficient_evidence'
    let observationCount = 0
    let confidenceCheckCount = 0

    if (!modelEnabled) {
      availability = 'unavailable'
      unavailableReason = 'model_paused'
      helpDependence = 'withheld'
      errorPatternSignal = 'withheld'
      confidenceCalibration = 'withheld'
    } else if (openCheckScan.openCheck.isOpen) {
      availability = 'unavailable'
      unavailableReason = 'open_check'
      helpDependence = 'withheld'
      errorPatternSignal = 'withheld'
      confidenceCalibration = 'withheld'
    } else if (hasSupportDispute) {
      availability = 'unavailable'
      unavailableReason = 'open_dispute'
      helpDependence = 'withheld'
      errorPatternSignal = 'withheld'
      confidenceCalibration = 'withheld'
    } else if (fencedRead.status === 'unavailable' && fencedRead.reasonCode === 'state_missing' && !authorityFenceActive) {
      availability = 'unknown'
      unavailableReason = null
      helpDependence = 'insufficient_evidence'
      errorPatternSignal = 'insufficient_evidence'
      confidenceCalibration = 'insufficient_evidence'
    } else if (authorityFenceActive || fencedRead.status === 'unavailable') {
      availability = 'unavailable'
      unavailableReason = 'authority_fence'
      helpDependence = 'withheld'
      errorPatternSignal = 'withheld'
      confidenceCalibration = 'withheld'
    } else if (fencedRead.status === 'disabled') {
      availability = 'unavailable'
      unavailableReason = 'feature_disabled'
      helpDependence = 'withheld'
      errorPatternSignal = 'withheld'
      confidenceCalibration = 'withheld'
    } else if (fencedRead.status === 'available') {
      const s = fencedRead.support
      availability = s.availability
      if (availability === 'unavailable') {
        unavailableReason = 'open_dispute'
        helpDependence = 'withheld'
        errorPatternSignal = 'withheld'
        confidenceCalibration = 'withheld'
      } else {
        observationCount = s.observationCount
        confidenceCheckCount = s.confidencePairCount
        helpDependence = s.helpObservationCount < LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
          ? 'insufficient_evidence'
          : s.helpSignalActionable
            ? 'elevated'
            : 'typical'
        errorPatternSignal = s.errorObservationCount < LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
          ? 'insufficient_evidence'
          : s.errorSignalActionable
            ? 'elevated'
            : 'typical'
        recurringMisconceptionTags = filterCanonicalMisconceptionTags(s.recurringMisconceptionTags)
        confidenceCalibration = deriveConfidenceCalibrationLabel(fencedRead.projection, false)
      }
    }

    items.push({
      targetKey: target.targetKey,
      conceptId: concept._id,
      conceptTitle,
      capabilityId: capability._id,
      capabilityTitle,
      voidTitle,
      availability,
      unavailableReason,
      helpDependence,
      errorPatternSignal,
      recurringMisconceptionTags,
      confidenceCalibration,
      observationCount,
      confidenceCheckCount,
      hasOpenDispute: hasSupportDispute,
      asOfUtcMs: now,
    })
  }

  const hasMoreOpenDisputes = openDisputesRaw.length > MAX_DISPUTES_SCAN
  const openDisputes: ProofOpenDisputeItemV1[] = []
  for (const event of openDisputesRaw.slice(0, MAX_DISPUTES_SCAN)) {
    const layer = event.disputeLayer ?? 'both'
    if (layer !== 'support' && layer !== 'both') continue
    let conceptTitle: string | null = null
    if (event.targetKey) {
      const match = /^concept:([^:]+):capability:/u.exec(event.targetKey)
      if (match) {
        const normalizedId = ctx.db.normalizeId('learnConcepts', match[1]!)
        if (normalizedId) {
          conceptTitle = await getConceptTitle(normalizedId)
        }
      }
    }
    openDisputes.push({
      disputeEventId: event._id,
      targetKey: event.targetKey ?? null,
      conceptTitle,
      disputeLayer: layer,
      reasonCode: event.reasonCode,
      disputedSubmissionId: event.disputedSubmissionId ?? null,
      createdAtUtcMs: event.createdAt,
      utcDate: formatUtcDate(event.createdAt),
    })
  }

  let overallAvailability: LearnSupportAvailability
  let overallUnavailableReason: SupportUnavailableReasonV1 | null = null
  if (!modelEnabled) {
    overallAvailability = 'unavailable'
    overallUnavailableReason = 'model_paused'
  } else if (authorityFenceActive) {
    overallAvailability = 'unavailable'
    overallUnavailableReason = 'authority_fence'
  } else if (items.length === 0) {
    overallAvailability = 'unknown'
  } else if (items.some(item => item.availability === 'ready')) {
    overallAvailability = 'ready'
  } else if (items.some(item => item.availability === 'sparse')) {
    overallAvailability = 'sparse'
  } else if (items.every(item => item.availability === 'unavailable')) {
    overallAvailability = 'unavailable'
    overallUnavailableReason = items[0]!.unavailableReason
  } else {
    overallAvailability = 'unknown'
  }

  const response: SupportObservationsViewV1 = {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    modelEnabled,
    availability: overallAvailability,
    unavailableReason: overallUnavailableReason,
    supportResetEpoch: modelState?.supportResetEpoch ?? 0,
    stateRevision: modelState?.stateRevision ?? 0,
    observationWindowDays: LEARN_LEARNER_MODEL_LIMITS.supportWindowDays,
    maxObservationsPerConcept: LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations,
    items,
    hasMoreItems,
    openDisputes,
    hasMoreOpenDisputes,
    asOfUtcMs: now,
  }

  return assertProofOfLearningDisclosureSafe(response, supportObservationsViewPayloadSchema, {
    forbiddenOwnerIds: [userId],
  })
}

// ============================================================================
// 4. getPreferencesAndControlsViewInTx
// ============================================================================

export type GetPreferencesAndControlsViewInput = Readonly<{
  learningVoidId?: Id<'learningVoids'>
  threadId?: Id<'learningThreads'>
  now?: number
}>

export async function getPreferencesAndControlsViewInTx(
  ctx: QueryCtx,
  userId: string,
  input: GetPreferencesAndControlsViewInput = {},
): Promise<PreferencesAndControlsViewV1> {
  await assertLiveProofOwnerInTx(ctx, userId)
  const now = input.now ?? Date.now()

  // Validate explicit scope ownership up front (even if `learnerModel` flag is off).
  let verifiedVoidId: Id<'learningVoids'> | null = null
  if (input.learningVoidId) {
    const learningVoid = await ctx.db.get(input.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
    verifiedVoidId = learningVoid._id
  }
  let verifiedThreadId: Id<'learningThreads'> | null = null
  if (input.threadId) {
    const thread = await ctx.db.get(input.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined) {
      throw new LearnAccessError('Learning thread not found for authenticated owner')
    }
    if (verifiedVoidId && thread.learningVoidId && thread.learningVoidId !== verifiedVoidId) {
      throw new LearnAccessError('Learning thread does not belong to the scoped Learning Void')
    }
    verifiedThreadId = thread._id
  }

  const [modelState, prefRows, openDisputesRaw, resolvedPrefs, mappingsRaw] = await Promise.all([
    ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first(),
    ctx.db
      .query('learnLearnerModelPreferences')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(LEARN_EXPLICIT_PREFERENCE_KEYS.length + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open'),
      )
      .take(MAX_DISPUTES_SCAN + 1),
    resolveEffectivePreferencesInTx(ctx, userId, {
      learningVoidId: verifiedVoidId ?? undefined,
      threadId: verifiedThreadId ?? undefined,
    }),
    verifiedVoidId
      ? ctx.db
          .query('learnConceptMappings')
          .withIndex('by_userId_and_learningVoidId', q =>
            q.eq('userId', userId).eq('learningVoidId', verifiedVoidId),
          )
          .take(MAX_MAPPING_CONTROLS_SCAN + 1)
      : ctx.db
          .query('learnConceptMappings')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(MAX_MAPPING_CONTROLS_SCAN + 1),
  ])

  if (prefRows.length > LEARN_EXPLICIT_PREFERENCE_KEYS.length) {
    throw new LearnInputValidationError('Owner explicit preference inventory exceeded canonical key bound')
  }

  const ownerPrefByKey = new Map<LearnExplicitPreferenceKey, Doc<'learnLearnerModelPreferences'>>(
    prefRows.map(row => [row.key, row]),
  )
  const resolvedByKey = new Map(
    resolvedPrefs.status === 'ok'
      ? resolvedPrefs.entries.map(entry => [entry.key, entry] as const)
      : [],
  )

  const preferences: PreferenceControlEntryV1[] = LEARN_EXPLICIT_PREFERENCE_KEYS.map((key) => {
    const ownerRow = ownerPrefByKey.get(key) ?? null
    const resolved = resolvedByKey.get(key) ?? null
    const ownerState = ownerRow ? ownerRow.state : 'unset'
    return {
      key,
      ownerState,
      ownerRevision: ownerRow?.revision ?? 0,
      effectiveSource: resolved
        ? resolved.source
        : ownerRow?.state === 'active'
          ? 'owner_profile'
          : 'none',
      cataloguePreferenceId: (key === 'representation' || key === 'practice_style')
        ? (ownerRow?.cataloguePreferenceId ?? null)
        : null,
      paceValue: key === 'pace' ? (ownerRow?.paceValue ?? null) : null,
      exampleInterests: key === 'example_interests' && ownerRow?.exampleInterests
        ? [...ownerRow.exampleInterests]
        : [],
      threadOverrideValue: resolved?.threadValue
        ? sanitizeProofOfLearningText(resolved.threadValue, 128)
        : null,
      threadOverrideState: resolved?.threadState ?? 'unset',
      threadOverrideRevision: resolved?.threadRevision ?? null,
      canEdit: true,
      canDisable: ownerState === 'active',
      canClear: ownerState !== 'unset',
      updatedAtUtcMs: ownerRow?.updatedAt ?? null,
    }
  })

  const conceptTitleCache = new Map<string, string>()
  const capabilityTitleCache = new Map<string, string>()
  const voidTitleCache = new Map<string, string>()
  const objectiveTitleCache = new Map<string, string>()

  const resolveConceptTitle = async (id: Id<'learnConcepts'>): Promise<string | null> => {
    const key = String(id)
    if (conceptTitleCache.has(key)) return conceptTitleCache.get(key)!
    const row = await ctx.db.get(id)
    if (!row || row.userId !== userId) return null
    const title = sanitizeRequiredText(row.label, 'Untitled concept', 300)
    conceptTitleCache.set(key, title)
    return title
  }
  const resolveCapabilityTitle = async (id: Id<'learnConceptCapabilities'>): Promise<string | null> => {
    const key = String(id)
    if (capabilityTitleCache.has(key)) return capabilityTitleCache.get(key)!
    const row = await ctx.db.get(id)
    if (!row || row.userId !== userId) return null
    const title = sanitizeRequiredText(row.operation, 'Capability', 300)
    capabilityTitleCache.set(key, title)
    return title
  }
  const resolveVoidTitle = async (id: Id<'learningVoids'>): Promise<string | null> => {
    const key = String(id)
    if (voidTitleCache.has(key)) return voidTitleCache.get(key)!
    const row = await ctx.db.get(id)
    if (!row || row.userId !== userId) return null
    const title = sanitizeRequiredText(row.title, 'Learning Void', 300)
    voidTitleCache.set(key, title)
    return title
  }
  const resolveObjectiveTitle = async (id: Id<'learnObjectives'>): Promise<string | null> => {
    const key = String(id)
    if (objectiveTitleCache.has(key)) return objectiveTitleCache.get(key)!
    const row = await ctx.db.get(id)
    if (!row || row.userId !== userId) return null
    const title = sanitizeRequiredText(row.title, 'Objective', 300)
    objectiveTitleCache.set(key, title)
    return title
  }

  const hasMoreOpenDisputes = openDisputesRaw.length > MAX_DISPUTES_SCAN
  const openDisputeItems: ProofOpenDisputeItemV1[] = []
  for (const event of openDisputesRaw.slice(0, MAX_DISPUTES_SCAN)) {
    let conceptTitle: string | null = null
    if (event.targetKey) {
      const match = /^concept:([^:]+):capability:/u.exec(event.targetKey)
      if (match) {
        const conceptId = ctx.db.normalizeId('learnConcepts', match[1]!)
        if (conceptId) conceptTitle = await resolveConceptTitle(conceptId)
      }
    }
    openDisputeItems.push({
      disputeEventId: event._id,
      targetKey: event.targetKey ?? null,
      conceptTitle,
      disputeLayer: event.disputeLayer ?? 'both',
      reasonCode: event.reasonCode,
      disputedSubmissionId: event.disputedSubmissionId ?? null,
      createdAtUtcMs: event.createdAt,
      utcDate: formatUtcDate(event.createdAt),
    })
  }

  const hasMoreMappings = mappingsRaw.length > MAX_MAPPING_CONTROLS_SCAN
  const mappingItems: ConceptMappingControlSummaryV1[] = []
  let approvedCount = 0
  let suggestedCount = 0
  let disputedCount = 0

  for (const mapping of mappingsRaw.slice(0, MAX_MAPPING_CONTROLS_SCAN)) {
    const [conceptTitle, capabilityTitle] = await Promise.all([
      resolveConceptTitle(mapping.conceptId),
      resolveCapabilityTitle(mapping.capabilityId),
    ])
    if (!conceptTitle || !capabilityTitle) continue
    if (mapping.state === 'approved') approvedCount++
    else if (mapping.state === 'suggested') suggestedCount++
    else if (mapping.state === 'disputed') disputedCount++

    const [voidTitle, objectiveTitle] = await Promise.all([
      mapping.learningVoidId ? resolveVoidTitle(mapping.learningVoidId) : Promise.resolve(null),
      mapping.objectiveId ? resolveObjectiveTitle(mapping.objectiveId) : Promise.resolve(null),
    ])

    mappingItems.push({
      mappingId: mapping._id,
      conceptId: mapping.conceptId,
      conceptTitle,
      capabilityId: mapping.capabilityId,
      capabilityTitle,
      subjectKind: mapping.subjectKind,
      relation: mapping.relation,
      state: mapping.state,
      mappingRevision: mapping.mappingRevision,
      learningVoidId: mapping.learningVoidId ?? null,
      voidTitle,
      objectiveId: mapping.objectiveId ?? null,
      objectiveTitle,
      updatedAtUtcMs: mapping.updatedAt,
      utcDate: formatUtcDate(mapping.updatedAt),
    })
  }

  const response: PreferencesAndControlsViewV1 = {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    modelControlState: {
      materialized: modelState !== null,
      enabled: modelState?.enabled ?? true,
      stateRevision: modelState?.stateRevision ?? 0,
      useEpoch: modelState?.useEpoch ?? 1,
      knowledgeResetEpoch: modelState?.knowledgeResetEpoch ?? 0,
      supportResetEpoch: modelState?.supportResetEpoch ?? 0,
      authorityFenceActive: modelState ? isAuthorityFenceActive(modelState) : false,
      disabledAtUtcMs: modelState?.disabledAtUtcMs ?? null,
      disabledUtcDate: modelState?.disabledAtUtcMs !== undefined
        ? formatUtcDate(modelState.disabledAtUtcMs)
        : null,
      reenabledAtUtcMs: modelState?.reenabledAtUtcMs ?? null,
      reenabledUtcDate: modelState?.reenabledAtUtcMs !== undefined
        ? formatUtcDate(modelState.reenabledAtUtcMs)
        : null,
    },
    scope: {
      learningVoidId: verifiedVoidId,
      threadId: verifiedThreadId,
    },
    preferences,
    openDisputes: {
      count: openDisputeItems.length,
      hasMore: hasMoreOpenDisputes,
      items: openDisputeItems,
    },
    conceptMappings: {
      approvedCount,
      suggestedCount,
      disputedCount,
      hasMore: hasMoreMappings,
      items: mappingItems,
    },
    asOfUtcMs: now,
  }

  return assertProofOfLearningDisclosureSafe(response, preferencesAndControlsViewPayloadSchema, {
    forbiddenOwnerIds: [userId],
  })
}

// ============================================================================
// 5. requestFreshConceptCheckInTx
// ============================================================================

export type RequestFreshConceptCheckInput = Readonly<{
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  learningVoidId?: Id<'learningVoids'>
  now?: number
}>

async function isCaseValidationPassingForTargetInTx(
  ctx: ReadCtx,
  userId: string,
  caseRow: Doc<'learnAssessmentCases'>,
  learningVoidId: Id<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<boolean> {
  if (caseRow.identityValidationId !== undefined) {
    const val = await ctx.db.get(caseRow.identityValidationId)
    if (
      val
      && val.userId === userId
      && val.decision === 'pass'
      && val.evidenceStatus === 'available'
      && val.invalidatedAt === undefined
      && val.learningVoidId === learningVoidId
      && val.objectiveId === objectiveId
    ) {
      return true
    }
  }
  if (caseRow.artifactIdentityValidationId !== undefined) {
    const val = await ctx.db.get(caseRow.artifactIdentityValidationId)
    if (
      val
      && val.userId === userId
      && val.decision === 'pass'
      && val.evidenceStatus === 'available'
      && val.invalidatedAt === undefined
    ) {
      const lineage = await ctx.db.get(val.lineageId)
      if (
        lineage
        && lineage.userId === userId
        && lineage.evidenceStatus === 'available'
        && lineage.invalidatedAt === undefined
        && (lineage.pilotSpaceId === undefined || lineage.pilotSpaceId === learningVoidId)
      ) {
        return true
      }
    }
  }
  return false
}

async function hasUnseenValidatedInstructionalCaseInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<boolean> {
  // Strictly scan instructional cases newest-first (never touch `measurement_reserved` cases
  // so Phase C measurement reserves and assignments are never bypassed or leaked).
  // Prefer void-scoped `by_userId_and_pilotSpaceId_and_usageClass`, falling back to global
  // `by_userId_and_usageClass` (newest-first) for unscoped instructional cases.
  const voidScopedCases = await ctx.db
    .query('learnAssessmentCases')
    .withIndex('by_userId_and_pilotSpaceId_and_usageClass', q =>
      q.eq('userId', userId).eq('pilotSpaceId', learningVoidId).eq('usageClass', 'instructional'),
    )
    .order('desc')
    .take(MAX_INSTRUCTIONAL_CASES_SCAN)

  const seenCaseIds = new Set<string>()
  const inspectCandidateBatch = async (
    batch: readonly Doc<'learnAssessmentCases'>[],
  ): Promise<boolean> => {
    for (const caseRow of batch) {
      const key = String(caseRow._id)
      if (seenCaseIds.has(key)) continue
      seenCaseIds.add(key)

      if (caseRow.userId !== userId) continue
      if (caseRow.reservedAt !== undefined) continue
      if (caseRow.identityValidationId === undefined && caseRow.artifactIdentityValidationId === undefined) continue
      if (caseRow.pilotSpaceId !== undefined && caseRow.pilotSpaceId !== learningVoidId) continue

      const validationPassed = await isCaseValidationPassingForTargetInTx(
        ctx,
        userId,
        caseRow,
        learningVoidId,
        objectiveId,
      )
      if (!validationPassed) continue

      const [exposures, decisions, invalidatedDeps, measurementItems] = await Promise.all([
        ctx.db
          .query('learnAssessmentExposures')
          .withIndex('by_userId_and_caseId_and_serverTime', q =>
            q.eq('userId', userId).eq('caseId', caseRow._id),
          )
          .take(MAX_CASE_EXPOSURES_SCAN + 1),
        ctx.db
          .query('learnMasteryLadderDecisions')
          .withIndex('by_userId_and_caseId', q =>
            q.eq('userId', userId).eq('caseId', caseRow._id),
          )
          .take(1),
        ctx.db
          .query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_caseId_and_invalidatedAt', q =>
            q.eq('userId', userId).eq('caseId', caseRow._id).gt('invalidatedAt', 0),
          )
          .take(1),
        ctx.db
          .query('learnMeasurementItems')
          .withIndex('by_userId_and_caseId', q =>
            q.eq('userId', userId).eq('caseId', caseRow._id),
          )
          .take(1),
      ])

      if (exposures.length > MAX_CASE_EXPOSURES_SCAN) continue
      if (exposures.some(exp => exp.status !== 'requested_denied')) continue
      if (decisions.length > 0) continue
      if (invalidatedDeps.length > 0) continue
      if (measurementItems.length > 0) continue

      return true
    }
    return false
  }

  if (await inspectCandidateBatch(voidScopedCases)) {
    return true
  }

  const globalInstructionalCases = await ctx.db
    .query('learnAssessmentCases')
    .withIndex('by_userId_and_usageClass', q =>
      q.eq('userId', userId).eq('usageClass', 'instructional'),
    )
    .order('desc')
    .take(MAX_INSTRUCTIONAL_CASES_SCAN)

  return await inspectCandidateBatch(globalInstructionalCases)
}

/**
 * Evaluates eligibility for a fresh optional unassisted check on a concept-capability:
 * - Enforces approved exact mapping, active open-check guard, T0 source lineage,
 *   E7's 24h post-teaching/help UTC gap (`earliestEligibleAtUtcMs`), and unseen
 *   validated instructional case inventory.
 * - NEVER alters mastery ladder state, NEVER grants manual mastery, and NEVER
 *   touches or bypasses Phase C measurement assignments/reserves.
 */
export async function requestFreshConceptCheckInTx(
  ctx: MutationCtx,
  userId: string,
  input: RequestFreshConceptCheckInput,
): Promise<FreshConceptCheckResultV1> {
  await assertLiveProofOwnerInTx(ctx, userId)
  const now = input.now ?? Date.now()

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner')
  }
  if (input.learningVoidId) {
    const learningVoid = await ctx.db.get(input.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
  }

  const unavailable = (
    reasonCode: Extract<FreshConceptCheckResultV1, { status: 'unavailable' }>['reasonCode'],
    extra: {
      earliestEligibleAtUtcMs?: number | null
      openCheck?: ProofOpenCheckNavigationV1 | null
    } = {},
  ): FreshConceptCheckResultV1 => {
    const earliest = extra.earliestEligibleAtUtcMs ?? null
    const payload: FreshConceptCheckResultV1 = {
      version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
      status: 'unavailable',
      conceptId: concept._id,
      capabilityId: capability._id,
      reasonCode,
      earliestEligibleAtUtcMs: earliest,
      earliestEligibleUtcDate: earliest !== null ? formatUtcDate(earliest) : null,
      openCheck: extra.openCheck ?? null,
      asOfUtcMs: now,
    }
    return assertProofOfLearningDisclosureSafe(payload, freshConceptCheckResultPayloadSchema, {
      forbiddenOwnerIds: [userId],
    })
  }

  if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder || !LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
    return unavailable('feature_disabled')
  }

  const mappingInfo = await loadTargetMappingsInTx(
    ctx,
    userId,
    concept._id,
    capability._id,
    input.learningVoidId,
  )

  // 1. Open-check guard (#373): reject if ANY open/unsealed check exists across ALL
  // non-rejected, non-revoked mappings (`approved`, `disputed`, `suggested`) in ANY Void,
  // or if mapping scan overflows (fail closed).
  const openCheckScan = await evaluateOpenCheckShieldInTx(ctx, userId, mappingInfo, now)
  if (openCheckScan.openCheck.isOpen) {
    return unavailable('open_check_exists', { openCheck: openCheckScan.openCheck })
  }

  const approvedExactTargets = mappingInfo.approvedTargets.filter(
    target => target.mapping.relation === 'exact' && target.mapping.subjectKind === 'blueprint_objective',
  )
  if (mappingInfo.disputedMappingCount > 0 || approvedExactTargets.length === 0) {
    return unavailable('capability_not_approved')
  }

  const primaryTarget = approvedExactTargets[0]!

  const ladderRecord = await resolveLadderRecordForTargetsInTx(ctx, userId, [primaryTarget])

  // 2. T0 source lineage guard.
  const sourceLineage = await inspectSourceLineageInTx(
    ctx,
    userId,
    concept._id,
    [primaryTarget],
    ladderRecord,
  )
  if (sourceLineage.sourceRemoved) {
    return unavailable('source_removed')
  }
  if (!sourceLineage.hasT0Source) {
    return unavailable('no_t0_source')
  }

  // 3. E7 24h post-teaching/practice/help UTC gap guard (fail-closed on overflow or unknown exposures).
  let latestTeachingOrHelpAt: number | undefined = ladderRecord?.lastTeachingOrHelpAtUtcMs
  const exposures = await ctx.db
    .query('learnAssessmentExposures')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', primaryTarget.learningVoidId),
    )
    .order('desc')
    .take(MAX_EXPOSURES_SCAN + 1)

  if (exposures.length > MAX_EXPOSURES_SCAN) {
    return unavailable('no_unseen_inventory')
  }

  for (const exposure of exposures) {
    if (exposure.objectiveId !== primaryTarget.objectiveId) continue
    if (exposure.serverTime > now) continue
    if (exposure.status === 'unknown' || exposure.status === 'possible') {
      return unavailable('no_unseen_inventory')
    }
    if (!['granted', 'acknowledged', 'known'].includes(exposure.status)) continue
    const isTeachingOrHelp = exposure.purpose === 'teaching'
      || exposure.purpose === 'feedback'
      || (exposure.purpose === 'practice' && (exposure.assessmentOpportunityId === undefined || exposure.practiceHelp !== undefined))
    if (!isTeachingOrHelp) continue
    latestTeachingOrHelpAt = latestTeachingOrHelpAt === undefined
      ? exposure.serverTime
      : Math.max(latestTeachingOrHelpAt, exposure.serverTime)
  }

  let earliestRequiredAtUtcMs: number | null = null
  if (
    latestTeachingOrHelpAt !== undefined
    && now - latestTeachingOrHelpAt < LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
  ) {
    earliestRequiredAtUtcMs = latestTeachingOrHelpAt + LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
  }

  // Also align with E7's Independent 3rd-pass 24h spacing rule so E12 never hands off
  // a check that E7's delivery gate would immediately deny with `independent_delay_not_met`.
  const isRetainedStage = ladderRecord !== null
    && (ladderRecord.rung === 'independent' || ladderRecord.rung === 'retained')
    && ladderRecord.liveReadiness === true
  if (ladderRecord !== null && !isRetainedStage && ladderRecord.independentBasis.length === 2) {
    const secondPassAt = ladderRecord.independentBasis[1]!.acceptedAtUtcMs
    if (now - secondPassAt < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs) {
      const independentEligibleAt = secondPassAt + LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs
      earliestRequiredAtUtcMs = earliestRequiredAtUtcMs === null
        ? independentEligibleAt
        : Math.max(earliestRequiredAtUtcMs, independentEligibleAt)
    }
  }

  if (earliestRequiredAtUtcMs !== null) {
    return unavailable('teaching_gap_not_met', { earliestEligibleAtUtcMs: earliestRequiredAtUtcMs })
  }

  // 4. Unseen validated instructional case inventory check (isolated from Phase C reserves).
  const hasUnseenCase = await hasUnseenValidatedInstructionalCaseInTx(
    ctx,
    userId,
    primaryTarget.learningVoidId,
    primaryTarget.objectiveId,
  )
  if (!hasUnseenCase) {
    return unavailable('no_unseen_inventory')
  }

  const ladderRung: LearnMasteryLadderRung = ladderRecord?.rung ?? 'unseen'
  // Only emit `retained_transfer` when E7's retained spacing window (7d/7d/30d) AND
  // E7's `learnAssessmentCatalogs` prospective completeness gate are both satisfied.
  const nextRetainedWindowAtUtcMs = computeNextRetainedWindowUtcMs(ladderRecord)
  const retainedWindowSatisfied = isRetainedStage
    && ladderRecord.independentAttainedAtUtcMs !== undefined
    && (nextRetainedWindowAtUtcMs === null || now >= nextRetainedWindowAtUtcMs)
  let nextCheckKind: 'independent_application' | 'retained_transfer' = 'independent_application'
  if (retainedWindowSatisfied) {
    const catalog = await ctx.db
      .query('learnAssessmentCatalogs')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .unique()
    const catalogHistoryComplete = catalog !== null
      && catalog.historyCompleteness === 'prospective_complete'
      && Boolean(catalog.historyCoverageWatermark)
    if (!catalogHistoryComplete) {
      return unavailable('no_unseen_inventory')
    }
    nextCheckKind = 'retained_transfer'
  }

  const eligible: FreshConceptCheckResultV1 = {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'eligible',
    conceptId: concept._id,
    capabilityId: capability._id,
    handoff: {
      learningVoidId: primaryTarget.learningVoidId,
      blueprintRevisionId: primaryTarget.blueprintRevisionId,
      objectiveId: primaryTarget.objectiveId,
      ladderRung,
      nextCheckKind,
    },
    asOfUtcMs: now,
  }

  return assertProofOfLearningDisclosureSafe(eligible, freshConceptCheckResultPayloadSchema, {
    forbiddenOwnerIds: [userId],
  })
}
