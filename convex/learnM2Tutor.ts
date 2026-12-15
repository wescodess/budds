import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { assertStoredOrdinaryScope, hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { LEARN_DELAYED_DELIVERY_VERSION, patchLearnSession, readLearnSessionFromOriginal } from './lib/learnV2SessionStates'
import { verifyPreApplicationFormativeTasks } from './lib/learnV2ApplicationAuthority'
import { privacyDigest } from './lib/learnPrivacyDigest'
import { getLiveFolder } from './lib/folderAncestry'
import {
  isDownstreamPublicSourceWithdrawn,
  verifySessionContentPublicSourcesLive,
} from './lib/learnPhaseGDownstreamAuthority'
import { LearnAccessError, markOwnerHasM2DailyLoopRecords } from './learnM2DailyLoop'
import {
  consumeOrAssertHostedTutorTurnInTx,
  evaluateAuthoritativeHarnessLaneInTx,
  resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx,
} from './learnM3Billing'
import { isNonZeroSha256Hex } from '../shared/learn-m3-starter-tracks'
import { M3_HARNESS_BOUNDED_LIMITS } from './learnM3HarnessFoundation'
import { isLearnM3ByokVaultEnabled } from '../shared/learn-m3-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import {
  LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
  LEARN_M2_TUTOR_POLICY_VERSION,
} from '../shared/learn-m2-capabilities'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION } from '../shared/learn-v2-assistance'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  PROVENANCE_TIER_LABELS,
  T2_REQUIRED_LABEL,
  validateT2TeachingBlock,
} from '../shared/learn-phase-g-discovery'
import {
  assertSafeTutorText,
  detectLearnStandard20Leak,
  evaluateFreshIndependentProblemEligibility,
  evaluateProgressiveHintTransition,
  hintTierNumberToCode,
  isLearnM2TutorEnabled,
  M2_TUTOR_LIMITS,
  m2DisclosedHintTierValidator,
  m2ProvenanceTierValidator,
  m2T2TeachingUseValidator,
  m2TutorActionValidator,
  nextUnlockableHintTier,
  normalizeStepKey,
  SERVER_FRESH_PROBLEM_TOKEN_PREFIX,
  validateM2TutorMermaidDiagram,
  validateReviseBeforeAnswerDraft,
  type M2CurrentHintTier,
  type M2TutorStepStateDto,
  type M2TutorTurnAllowlistDto,
} from '../shared/learn-m2-tutor'

type ReadCtx = QueryCtx | MutationCtx

const MAX_ASSESSMENT_OPPORTUNITIES_SCAN = 8
const MAX_SESSION_RESPONSES_SCAN = 16
const MAX_EVIDENCE_LINKS_SCAN = 64
const MAX_CONTENT_BLOCKS_SCAN = 16
const MAX_CONTENT_CLAIMS_SCAN = 16
const MAX_SUPPORTS_PER_CLAIM_SCAN = 4
const MAX_BRIEF_DEPS_SCAN = 64
const MAX_EXCERPTS_PER_SOURCE = 2
const MAX_EXCERPT_CHARS = 800
const MAX_SAFE_HIGHLIGHTS = 4
const MAX_HIGHLIGHT_CHARS = 480

const LOCKED_ASSESSMENT_PURPOSES = new Set<string>([
  'retained_transfer',
  'measurement_cold',
  'measurement_delayed',
])

const HELD_OUT_BLOCK_KINDS = new Set<string>([
  'assessment_prompt',
  'independent_application',
  'independent_application_prompt',
  'rubric',
  'answer_key',
  'grading_guide',
])

const SAFE_TEACHING_BLOCK_KINDS = new Set<string>([
  'concept_explanation',
  'explanation',
  'core_concept',
  'example',
  'worked_example',
  'summary',
  'overview',
  'mental_model',
])

function disabledTutorResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
    reason: 'm2_in_session_tutor_disabled' as const,
  }
}

export type LiveSourceCleanResult =
  | {
    clean: true
    snapshot: Doc<'learnSourceSnapshots'>
    identity: Doc<'learnSourceIdentities'>
    provenanceTier: 'T0' | 'T1'
  }
  | {
    clean: false
    reason: string
  }

/**
 * Single live canonical source verification check for M2 tutor boundaries (G-01).
 * Always enforces live canonical rights-withdrawal (`forceCanonicalCheck: true`)
 * via Budds' unified `isDownstreamPublicSourceWithdrawn` engine regardless of
 * global capability flags.
 */
export async function isSourceSnapshotCleanLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
  learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null,
): Promise<LiveSourceCleanResult> {
  const snapshot = await ctx.db.get(snapshotId)
  if (!snapshot || snapshot.userId !== userId || snapshot.learningVoidId !== learningVoidId || hasStoredPilotScope(snapshot)) {
    return { clean: false, reason: 'snapshot_not_owned' }
  }
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (
    snapshot.rightsStatus !== 'permitted'
    || snapshot.evidencePurgedAt !== undefined
    || snapshot.conflictStatus === 'unresolved'
    || snapshot.status === 'candidate'
    || snapshot.status === 'rejected'
    || snapshot.status === 'unavailable'
    || eff === 'candidate'
    || eff === 'rejected'
    || eff === 'unavailable'
  ) {
    return { clean: false, reason: 'snapshot_unavailable_or_withdrawn' }
  }
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (
    !identity
    || identity._id !== snapshot.sourceIdentityId
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoidId
    || hasStoredPilotScope(identity)
    || identity.tombstonedAt !== undefined
  ) {
    return { clean: false, reason: 'identity_missing_or_tombstoned' }
  }
  if (identity.origin === 'folder_document') {
    if (snapshot.publicAccess !== undefined) {
      return { clean: false, reason: 'folder_provenance_mismatch' }
    }
    if (snapshot.folderId !== undefined && !(await getLiveFolder(ctx, userId, snapshot.folderId))) {
      return { clean: false, reason: 'folder_deleted' }
    }
    if (identity.folderDocumentId !== undefined) {
      const doc = await ctx.db.get(identity.folderDocumentId)
      if (!doc || doc.userId !== userId || doc.status !== 'success' || hasStoredPilotScope(doc)) {
        return { clean: false, reason: 'document_unavailable' }
      }
      if (!(await getLiveFolder(ctx, userId, doc.folderId))) {
        return { clean: false, reason: 'document_folder_deleted' }
      }
    }
    const tier: 'T0' | 'T1' = snapshot.status === 'user_accepted'
      && eff === 'user_accepted'
      && (snapshot.conflictStatus === 'clear' || snapshot.conflictStatus === undefined)
      ? 'T0'
      : 'T1'
    return { clean: true, snapshot, identity, provenanceTier: tier }
  }

  const withdrawn = await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, {
    forceCanonicalCheck: true,
    learningVoid,
  })
  if (withdrawn) {
    return { clean: false, reason: 'canonically_withdrawn' }
  }
  const isStarterTrackSource = identity.origin === 'open_database'
    && identity.externalKey.startsWith('starter-track:')
  const normalizedDigest = snapshot.contentHash?.trim().toLowerCase().replace(/^sha256:/u, '') ?? ''
  const hasVerifiedStarterAuthority = !isStarterTrackSource || (
    isNonZeroSha256Hex(normalizedDigest)
    && snapshot.publicAccess !== undefined
    && !snapshot.publicAccess.backfilled
  )
  const tier: 'T0' | 'T1' = snapshot.status === 'user_accepted'
    && eff === 'user_accepted'
    && (snapshot.conflictStatus === 'clear' || snapshot.conflictStatus === undefined)
    && hasVerifiedStarterAuthority
    ? 'T0'
    : 'T1'
  return { clean: true, snapshot, identity, provenanceTier: tier }
}

/**
 * Checks bounded owner-scoped `learnResponseEvidenceLinks` for a single
 * submission against live canonical source authority, failing closed on
 * missing/wrong-owner submissions, overflow (> MAX_EVIDENCE_LINKS_SCAN),
 * invalidated/unavailable links, revision drift, deleted folders/documents,
 * or canonical public-source withdrawal regardless of capability flags.
 */
async function inspectSubmissionEvidenceLinksLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  submissionId: Id<'learnResponses'>,
  options: {
    learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null
    sourceCleanCache?: Map<string, LiveSourceCleanResult>
    verifySubmissionRow?: boolean
  } = {},
): Promise<{ withdrawn: boolean, withdrawnSnapshotIds: Id<'learnSourceSnapshots'>[] }> {
  if (options.verifySubmissionRow !== false) {
    const submissionRow = await ctx.db.get(submissionId)
    if (
      !submissionRow
      || submissionRow.userId !== userId
      || !('learningVoidId' in submissionRow)
      || submissionRow.learningVoidId !== learningVoidId
      || hasStoredPilotScope(submissionRow)
    ) {
      return { withdrawn: true, withdrawnSnapshotIds: [] }
    }
  }

  const links = await ctx.db
    .query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', submissionId))
    .take(MAX_EVIDENCE_LINKS_SCAN + 1)
  if (links.length > MAX_EVIDENCE_LINKS_SCAN) {
    return { withdrawn: true, withdrawnSnapshotIds: [] }
  }

  let withdrawn = false
  const withdrawnSnapshotIds: Id<'learnSourceSnapshots'>[] = []

  for (const link of links) {
    if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) {
      withdrawn = true
      if (link.dependency.kind === 'snapshot') {
        withdrawnSnapshotIds.push(link.dependency.sourceSnapshotId)
      }
      continue
    }
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      const cacheKey = `${learningVoidId}:${dep.sourceSnapshotId}`
      let check = options.sourceCleanCache?.get(cacheKey)
      if (!check) {
        check = await isSourceSnapshotCleanLiveInTx(
          ctx,
          userId,
          learningVoidId,
          dep.sourceSnapshotId,
          options.learningVoid,
        )
        options.sourceCleanCache?.set(cacheKey, check)
      }
      if (
        !check.clean
        || check.snapshot.revision !== dep.sourceSnapshotRevision
        || (check.snapshot.recordRevision ?? 1) !== dep.sourceRecordRevision
      ) {
        withdrawn = true
        withdrawnSnapshotIds.push(dep.sourceSnapshotId)
      }
    }
    else if (dep.kind === 'document') {
      const doc = await ctx.db.get(dep.documentId)
      if (
        !doc
        || doc.userId !== userId
        || doc.status !== 'success'
        || hasStoredPilotScope(doc)
        || !(await getLiveFolder(ctx, userId, doc.folderId))
      ) {
        withdrawn = true
      }
    }
    else if (dep.kind === 'folder') {
      if (!(await getLiveFolder(ctx, userId, dep.folderId))) {
        withdrawn = true
      }
    }
  }

  return { withdrawn, withdrawnSnapshotIds }
}

/**
 * Checks whether any source snapshot pinned/cited by a stored tutor turn OR
 * any `learnResponseEvidenceLinks` backing its stored `submissionId` has been
 * canonically withdrawn, invalidated, or overflowed. Used identically for live
 * turn history redaction AND capability-off rollback owner export (G-01).
 */
export async function isTutorTurnSourceWithdrawnInTx(
  ctx: ReadCtx,
  userId: string,
  row: Pick<
    Doc<'learnSessionTutorTurns'>,
    'learningVoidId' | 'citedSourceSnapshotIds' | 'pinnedSourceSnapshotIds' | 'submissionId' | 'inheritedSubmissionIds'
  >,
  cache?: Map<string, boolean>,
): Promise<boolean> {
  const uniqueIds = new Set<Id<'learnSourceSnapshots'>>([
    ...row.citedSourceSnapshotIds,
    ...row.pinnedSourceSnapshotIds,
  ])
  for (const snapshotId of uniqueIds) {
    const cacheKey = `snapshot:${row.learningVoidId}:${snapshotId}`
    const cached = cache?.get(cacheKey)
    if (cached !== undefined) {
      if (cached) return true
      continue
    }
    const result = await isSourceSnapshotCleanLiveInTx(ctx, userId, row.learningVoidId, snapshotId)
    const withdrawn = !result.clean
    cache?.set(cacheKey, withdrawn)
    if (withdrawn) return true
  }

  const submissionIds = new Set<Id<'learnResponses'>>()
  if (row.submissionId !== undefined) submissionIds.add(row.submissionId)
  for (const inheritedId of row.inheritedSubmissionIds ?? []) {
    submissionIds.add(inheritedId)
  }
  if (submissionIds.size > MAX_SESSION_RESPONSES_SCAN) {
    return true
  }
  for (const submissionId of submissionIds) {
    const submissionCacheKey = `submission:${row.learningVoidId}:${submissionId}`
    const cachedSubmission = cache?.get(submissionCacheKey)
    if (cachedSubmission !== undefined) {
      if (cachedSubmission) return true
      continue
    }
    const evidenceCheck = await inspectSubmissionEvidenceLinksLiveInTx(
      ctx,
      userId,
      row.learningVoidId,
      submissionId,
    )
    cache?.set(submissionCacheKey, evidenceCheck.withdrawn)
    if (evidenceCheck.withdrawn) return true
  }

  return false
}

async function requireOwnedTutorSessionScope(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  requestedObjectiveId?: Id<'learnObjectives'>,
) {
  const rawSession = await ctx.db.get(studySessionId)
  if (!rawSession || rawSession.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(rawSession)
  const session = await readLearnSessionFromOriginal(ctx, rawSession)
  if (!session || session.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(session)

  const planRev = await ctx.db.get(session.studyPlanRevisionId)
  if (!planRev || planRev.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(planRev)

  const learningVoid = await ctx.db.get(planRev.learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(learningVoid)

  const targetObjectiveId = requestedObjectiveId ?? session.primaryObjectiveId
  const objective = await ctx.db.get(targetObjectiveId)
  if (!objective || objective.userId !== userId) {
    throw new Error('Objective not found')
  }
  assertStoredOrdinaryScope(objective)

  const blueprintRev = await ctx.db.get(objective.blueprintRevisionId)
  if (!blueprintRev || blueprintRev.userId !== userId || blueprintRev.learningVoidId !== learningVoid._id) {
    throw new Error('Objective does not belong to this study session')
  }
  assertStoredOrdinaryScope(blueprintRev)
  if (planRev.blueprintRevisionId !== undefined && objective.blueprintRevisionId !== planRev.blueprintRevisionId) {
    throw new Error('Objective does not belong to the active session blueprint')
  }

  // Load latest active sessionContent (if any) via bounded descending indexed lookup.
  const latestContent = session.startedSessionContentId
    ? await ctx.db.get(session.startedSessionContentId)
    : await ctx.db
      .query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', userId).eq('studySessionId', session._id))
      .order('desc')
      .first()
  const content = latestContent
    && latestContent.userId === userId
    && latestContent.studySessionId === session._id
    && !hasStoredPilotScope(latestContent)
    ? latestContent
    : null

  return {
    session,
    planRev,
    learningVoid,
    objective,
    blueprintRev,
    content,
  }
}

async function isSessionSealedAssessmentLocked(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'> | null,
  preloadedOppState?: Awaited<ReturnType<typeof loadSessionOpportunitiesBounded>>,
): Promise<boolean> {
  if (
    session.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION
    || session.canvasColdCheckId !== undefined
    || (session.assessmentPurpose !== undefined && LOCKED_ASSESSMENT_PURPOSES.has(session.assessmentPurpose))
    || (content?.assessmentPurpose !== undefined && LOCKED_ASSESSMENT_PURPOSES.has(content.assessmentPurpose))
  ) {
    return true
  }

  const oppState = preloadedOppState ?? await loadSessionOpportunitiesBounded(ctx, userId, session)
  if (oppState.overflow) {
    return true
  }

  for (const opp of oppState.opportunities) {
    if (opp.userId !== userId || hasStoredPilotScope(opp)) return true
    if (opp.pilotLearnerCancelledAt !== undefined || opp.phase === 'cancelled') continue
    if (!opp.submissionId && LOCKED_ASSESSMENT_PURPOSES.has(opp.purpose.kind)) {
      return true
    }
    if (!opp.submissionId && opp.purpose.kind === 'calibration' && opp.phase === 'test_open') {
      return true
    }
  }
  return false
}

async function loadSessionOpportunitiesBounded(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
): Promise<{
  overflow: boolean
  opportunities: Doc<'learnAssessmentOpportunities'>[]
  openIndependentOpportunities: Doc<'learnAssessmentOpportunities'>[]
  sealedIndependentOpportunities: Doc<'learnAssessmentOpportunities'>[]
}> {
  const opportunities = new Map<Id<'learnAssessmentOpportunities'>, Doc<'learnAssessmentOpportunities'>>()
  if (session.assessmentOpportunityId !== undefined) {
    const direct = await ctx.db.get(session.assessmentOpportunityId)
    if (!direct || direct.userId !== userId || hasStoredPilotScope(direct)) {
      return {
        overflow: true,
        opportunities: [],
        openIndependentOpportunities: [],
        sealedIndependentOpportunities: [],
      }
    }
    opportunities.set(direct._id, direct)
  }

  const bySession = await ctx.db
    .query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(MAX_ASSESSMENT_OPPORTUNITIES_SCAN + 1)
  if (bySession.length > MAX_ASSESSMENT_OPPORTUNITIES_SCAN) {
    return {
      overflow: true,
      opportunities: [],
      openIndependentOpportunities: [],
      sealedIndependentOpportunities: [],
    }
  }
  for (const row of bySession) {
    if (row.userId !== userId || hasStoredPilotScope(row)) {
      return {
        overflow: true,
        opportunities: [],
        openIndependentOpportunities: [],
        sealedIndependentOpportunities: [],
      }
    }
    opportunities.set(row._id, row)
  }

  const list = [...opportunities.values()]
  const openIndependentOpportunities = list.filter(opp =>
    opp.purpose.kind === 'independent_application'
    && opp.submissionId === undefined
    && opp.invalidatedAt === undefined
    && opp.pilotLearnerCancelledAt === undefined
    && (opp.phase === 'preparing' || opp.phase === 'ready' || opp.phase === 'test_open'),
  )
  const sealedIndependentOpportunities = list.filter(opp =>
    opp.purpose.kind === 'independent_application'
    && (opp.submissionId !== undefined || opp.phase === 'scored_pass' || opp.phase === 'scored_fail'),
  )
  return {
    overflow: false,
    opportunities: list,
    openIndependentOpportunities,
    sealedIndependentOpportunities,
  }
}

async function loadActiveSafeBrief(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
  learningVoidId: Id<'learningVoids'>,
): Promise<Doc<'learnLearnerBriefSnapshots'> | null> {
  const candidate = session.activeBriefSnapshotId
    ? await ctx.db.get(session.activeBriefSnapshotId)
    : await ctx.db
      .query('learnLearnerBriefSnapshots')
      .withIndex('by_userId_and_studySessionId', q =>
        q.eq('userId', userId).eq('studySessionId', session._id))
      .order('desc')
      .first()
  if (
    !candidate
    || candidate.userId !== userId
    || candidate.learningVoidId !== learningVoidId
    || candidate.studySessionId !== session._id
    || candidate.status === 'invalidated'
    || candidate.invalidatedAt !== undefined
  ) {
    return null
  }
  return candidate
}

async function verifySessionSubmissionEvidenceLinksLive(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  learningVoid: Doc<'learningVoids'>,
  session: Doc<'studySessions'>,
  activeBrief: Doc<'learnLearnerBriefSnapshots'> | null,
  explicitSubmissionId?: Id<'learnResponses'>,
  sourceCleanCache?: Map<string, LiveSourceCleanResult>,
): Promise<{
  anyWithdrawn: boolean
  withdrawnSnapshotIds: Set<Id<'learnSourceSnapshots'>>
  checkedSubmissionCount: number
}> {
  const submissionIds = new Set<Id<'learnResponses'>>()
  if (explicitSubmissionId !== undefined) {
    const explicitRow = await ctx.db.get(explicitSubmissionId)
    if (
      !explicitRow
      || explicitRow.userId !== userId
      || !('learningVoidId' in explicitRow)
      || explicitRow.learningVoidId !== learningVoidId
      || hasStoredPilotScope(explicitRow)
    ) {
      throw new Error('Submission not found')
    }
    submissionIds.add(explicitRow._id)
  }

  let anyWithdrawn = false
  const withdrawnSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()

  const sessionResponses = await ctx.db
    .query('learnResponses')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(MAX_SESSION_RESPONSES_SCAN + 1)
  if (sessionResponses.length > MAX_SESSION_RESPONSES_SCAN) {
    // Bounded-scan overflow sentinel (G-08): uninspected session responses must fail closed.
    anyWithdrawn = true
  }
  for (const response of sessionResponses.slice(0, MAX_SESSION_RESPONSES_SCAN)) {
    if (
      response.userId === userId
      && 'learningVoidId' in response
      && response.learningVoidId === learningVoidId
      && !hasStoredPilotScope(response)
    ) {
      submissionIds.add(response._id)
    }
  }

  if (session.basisAttemptId !== undefined) {
    const attempt = await ctx.db.get(session.basisAttemptId)
    if (attempt && attempt.userId === userId && attempt.submissionId !== undefined && !hasStoredPilotScope(attempt)) {
      submissionIds.add(attempt.submissionId)
    }
  }
  if (activeBrief?.basisSubmissionId !== undefined) {
    submissionIds.add(activeBrief.basisSubmissionId)
  }
  for (const obsId of activeBrief?.selectedPins.observationSubmissionIds ?? []) {
    submissionIds.add(obsId)
  }

  for (const submissionId of submissionIds) {
    const result = await inspectSubmissionEvidenceLinksLiveInTx(
      ctx,
      userId,
      learningVoidId,
      submissionId,
      {
        learningVoid,
        sourceCleanCache,
        verifySubmissionRow: true,
      },
    )
    if (result.withdrawn) {
      anyWithdrawn = true
    }
    for (const snapshotId of result.withdrawnSnapshotIds) {
      withdrawnSnapshotIds.add(snapshotId)
    }
  }

  return {
    anyWithdrawn,
    withdrawnSnapshotIds,
    checkedSubmissionCount: submissionIds.size,
  }
}

async function collectSessionPinnedSourceCandidates(
  ctx: ReadCtx,
  userId: string,
  objectiveId: Id<'learnObjectives'>,
  content: Doc<'sessionContent'> | null,
  activeBrief: Doc<'learnLearnerBriefSnapshots'> | null,
): Promise<Id<'learnSourceSnapshots'>[]> {
  const collected: Id<'learnSourceSnapshots'>[] = []
  const seen = new Set<string>()
  const add = (id: Id<'learnSourceSnapshots'> | undefined) => {
    if (!id) return
    const key = String(id)
    if (seen.has(key) || collected.length >= M2_TUTOR_LIMITS.maxPinnedSources) return
    seen.add(key)
    collected.push(id)
  }

  for (const id of content?.publicSourceSnapshotIds ?? []) {
    add(id)
  }
  for (const pin of activeBrief?.selectedPins.sourceSnapshotPins ?? []) {
    add(pin.sourceSnapshotId)
  }

  if (collected.length < M2_TUTOR_LIMITS.maxPinnedSources) {
    const objSources = await ctx.db
      .query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
        q.eq('userId', userId).eq('objectiveId', objectiveId))
      .take(M2_TUTOR_LIMITS.maxPinnedSources)
    for (const row of objSources) {
      if (hasStoredPilotScope(row) || row.coverage === 'gap') continue
      add(row.sourceSnapshotId)
    }
  }

  if (content && collected.length < M2_TUTOR_LIMITS.maxPinnedSources) {
    const claims = await ctx.db
      .query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_CONTENT_CLAIMS_SCAN)
    for (const claim of claims) {
      if (hasStoredPilotScope(claim)) continue
      const supports = await ctx.db
        .query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
        .take(MAX_SUPPORTS_PER_CLAIM_SCAN)
      for (const support of supports) {
        if (hasStoredPilotScope(support) || support.entailment !== 'entailed' || support.conflictStatus !== 'clear') continue
        add(support.sourceSnapshotId)
      }
      if (collected.length >= M2_TUTOR_LIMITS.maxPinnedSources) break
    }
  }

  return collected
}

async function verifySessionContentHighlightsAuthorityLive(
  ctx: ReadCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  blueprintRev: Doc<'learnBlueprintRevisions'>,
  content: Doc<'sessionContent'> | null,
  sourceCleanCache: Map<string, LiveSourceCleanResult>,
): Promise<{ ok: true, backingSourceSnapshotIds: Id<'learnSourceSnapshots'>[] } | { ok: false }> {
  if (!content || content.userId !== userId || hasStoredPilotScope(content)) {
    return { ok: false }
  }

  // 1. Canonical complete sessionContent dependency/manifest check with live canonical authority.
  const publicAuthority = await verifySessionContentPublicSourcesLive(
    ctx,
    userId,
    content,
    learningVoid._id,
    {
      blueprint: blueprintRev,
      learningVoid,
      forceCanonicalCheck: true,
    },
  )
  if (!publicAuthority.ok) {
    return { ok: false }
  }

  // 2. Collect all backing source snapshots across manifest, claim supports, and frozen brief deps
  //    with +1 overflow sentinels and verify every one via live source/folder/document liveness.
  const backingIds = new Map<string, Id<'learnSourceSnapshots'>>()
  const addBacking = (id: Id<'learnSourceSnapshots'>): boolean => {
    const key = String(id)
    if (!backingIds.has(key)) {
      if (backingIds.size >= M2_TUTOR_LIMITS.maxPinnedSources) return false
      backingIds.set(key, id)
    }
    return true
  }

  for (const id of content.publicSourceSnapshotIds ?? []) {
    if (!addBacking(id)) return { ok: false }
  }
  for (const id of publicAuthority.publicSourceSnapshotIds) {
    if (!addBacking(id)) return { ok: false }
  }

  const claims = await ctx.db
    .query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(MAX_CONTENT_CLAIMS_SCAN + 1)
  if (claims.length > MAX_CONTENT_CLAIMS_SCAN) {
    return { ok: false }
  }
  for (const claim of claims) {
    if (hasStoredPilotScope(claim)) return { ok: false }
    const supports = await ctx.db
      .query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(MAX_SUPPORTS_PER_CLAIM_SCAN + 1)
    if (supports.length > MAX_SUPPORTS_PER_CLAIM_SCAN) {
      return { ok: false }
    }
    for (const support of supports) {
      if (hasStoredPilotScope(support) || support.evidenceStatus === 'evidence_unavailable') {
        return { ok: false }
      }
      const snapshotId = support.sourceSnapshotId
        ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
      if (!snapshotId || !addBacking(snapshotId)) {
        return { ok: false }
      }
    }
  }

  if (content.briefSnapshotId !== undefined) {
    const brief = await ctx.db.get(content.briefSnapshotId)
    if (
      !brief
      || brief.userId !== userId
      || brief.learningVoidId !== learningVoid._id
      || brief.studySessionId !== content.studySessionId
      || brief.status === 'invalidated'
      || brief.invalidatedAt !== undefined
    ) {
      return { ok: false }
    }
    for (const pin of brief.selectedPins.sourceSnapshotPins) {
      if (!addBacking(pin.sourceSnapshotId)) return { ok: false }
    }
    const briefDeps = await ctx.db
      .query('learnLearnerBriefDependencies')
      .withIndex('by_userId_and_briefSnapshotId', q =>
        q.eq('userId', userId).eq('briefSnapshotId', brief._id))
      .take(MAX_BRIEF_DEPS_SCAN + 1)
    if (briefDeps.length > MAX_BRIEF_DEPS_SCAN) {
      return { ok: false }
    }
    for (const dep of briefDeps) {
      if (dep.sourceSnapshotId !== undefined && !addBacking(dep.sourceSnapshotId)) {
        return { ok: false }
      }
    }
  }

  for (const snapshotId of backingIds.values()) {
    const cacheKey = `${learningVoid._id}:${snapshotId}`
    let check = sourceCleanCache.get(cacheKey)
    if (!check) {
      check = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid._id, snapshotId, learningVoid)
      sourceCleanCache.set(cacheKey, check)
    }
    if (!check.clean) {
      return { ok: false }
    }
  }

  return {
    ok: true,
    backingSourceSnapshotIds: [...backingIds.values()],
  }
}

async function extractSessionBlockTexts(
  ctx: ReadCtx,
  userId: string,
  content: Doc<'sessionContent'> | null,
): Promise<{ safeHighlights: string[], heldOutPrompts: string[], truncated: boolean }> {
  if (!content) return { safeHighlights: [], heldOutPrompts: [], truncated: false }
  const blocks = await ctx.db
    .query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(MAX_CONTENT_BLOCKS_SCAN + 1)
  const truncated = blocks.length > MAX_CONTENT_BLOCKS_SCAN

  const safeHighlights: string[] = []
  const heldOutPrompts: string[] = []
  for (const block of blocks.slice(0, MAX_CONTENT_BLOCKS_SCAN)) {
    if (hasStoredPilotScope(block)) continue
    const text = block.content?.trim()
    if (!text) continue
    const isHeldOut = HELD_OUT_BLOCK_KINDS.has(block.kind)
      || block.caseRole === 'independent_application_b'
      || (block.releaseBoundary !== undefined && block.releaseBoundary !== 'immediate')
      || block.surfaceRole === 'independent_application_prompt'
      || block.surfaceRole === 'retrieval_guide'
      || block.surfaceRole === 'prediction_guide'
      || block.surfaceRole === 'practice_guide'
      || block.surfaceRole === 'teach_back_guide'
    if (isHeldOut) {
      heldOutPrompts.push(text)
      continue
    }
    if (SAFE_TEACHING_BLOCK_KINDS.has(block.kind) && safeHighlights.length < MAX_SAFE_HIGHLIGHTS) {
      safeHighlights.push(text.slice(0, MAX_HIGHLIGHT_CHARS))
    }
  }
  return { safeHighlights, heldOutPrompts, truncated }
}

function projectTutorTurnDto(
  row: Doc<'learnSessionTutorTurns'>,
  options: { sourceWithdrawnRedacted?: boolean } = {},
): M2TutorTurnAllowlistDto {
  const withdrawn = options.sourceWithdrawnRedacted === true
  return {
    turnId: String(row._id),
    studySessionId: String(row.studySessionId),
    learningVoidId: String(row.learningVoidId),
    objectiveId: String(row.objectiveId),
    stepKey: row.stepKey,
    attemptCycle: row.attemptCycle,
    turnSequence: row.turnSequence,
    action: row.action,
    hintTierDisclosed: row.hintTierDisclosed ?? null,
    hintTierCode: row.hintTierCode ?? null,
    currentHintTierAfter: row.currentHintTierAfter,
    assistedAttemptContaminated: row.assistedAttemptContaminated,
    provenanceTier: row.provenanceTier,
    provenanceLabel: row.provenanceLabel,
    t2TeachingUse: row.t2TeachingUse ?? null,
    awardsMastery: false,
    learnerPrompt: row.learnerPrompt ?? null,
    tutorResponse: withdrawn ? '[Redacted: source withdrawn]' : row.tutorResponse,
    mermaidSource: withdrawn ? null : (row.mermaidSource ?? null),
    mermaidDescription: withdrawn ? null : (row.mermaidDescription ?? null),
    citedSourceSnapshotIds: withdrawn ? [] : row.citedSourceSnapshotIds.map(id => String(id)),
    freshProblemHandoffToken: row.freshProblemHandoffToken ?? null,
    sourceWithdrawnRedacted: withdrawn,
    createdAt: row.createdAt,
  }
}

function buildStepStateDto(input: {
  stepKey: string
  latestStepTurn: Doc<'learnSessionTutorTurns'> | null
  sealedAssessmentLocked: boolean
  applicationAlreadyOpen?: boolean
}): M2TutorStepStateDto {
  const attemptCycle = input.latestStepTurn?.attemptCycle ?? 1
  const currentHintTier: M2CurrentHintTier = input.latestStepTurn?.currentHintTierAfter ?? 0
  const assistedAttemptContaminated = input.latestStepTurn?.assistedAttemptContaminated ?? false
  const nextTier = nextUnlockableHintTier(currentHintTier)
  const applicationAlreadyOpen = input.applicationAlreadyOpen === true
  return {
    stepKey: input.stepKey,
    attemptCycle,
    currentHintTier,
    nextHintTier: nextTier,
    nextHintTierCode: nextTier ? hintTierNumberToCode(nextTier) : null,
    assistedAttemptContaminated,
    freshProblemEligible: !input.sealedAssessmentLocked && !applicationAlreadyOpen && assistedAttemptContaminated,
    sealedAssessmentLocked: input.sealedAssessmentLocked,
    lastTurnSequence: input.latestStepTurn?.turnSequence ?? 0,
  }
}

/**
 * Owner personal-export allowlist projection for `learnSessionTutorTurns`.
 * Survives capability rollback without Learn V2 entitlement gating, redacting
 * free-text content while an open assessment is active or if cited sources
 * were canonically withdrawn.
 */
export function projectSessionTutorTurnForOwnerExport(
  row: Doc<'learnSessionTutorTurns'>,
  options: { openAssessmentActive?: boolean, sourceWithdrawn?: boolean } = {},
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const sourceWithdrawn = options.sourceWithdrawn === true
  const redactLearnerPrompt = openAssessmentActive
  const redactTutorPayload = openAssessmentActive || sourceWithdrawn
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    studySessionId: row.studySessionId,
    learningVoidId: row.learningVoidId,
    objectiveId: row.objectiveId,
    stepKey: row.stepKey,
    attemptCycle: row.attemptCycle,
    turnSequence: row.turnSequence,
    action: row.action,
    ...(row.hintTierDisclosed !== undefined ? { hintTierDisclosed: row.hintTierDisclosed } : {}),
    ...(row.hintTierCode !== undefined ? { hintTierCode: row.hintTierCode } : {}),
    currentHintTierAfter: row.currentHintTierAfter,
    assistedAttemptContaminated: row.assistedAttemptContaminated,
    provenanceTier: row.provenanceTier,
    provenanceLabel: row.provenanceLabel,
    ...(row.t2TeachingUse !== undefined ? { t2TeachingUse: row.t2TeachingUse } : {}),
    awardsMastery: row.awardsMastery,
    ...(!redactLearnerPrompt && row.learnerPrompt !== undefined ? { learnerPrompt: row.learnerPrompt } : {}),
    ...(!redactTutorPayload ? { tutorResponse: row.tutorResponse } : {}),
    ...(!redactTutorPayload && row.mermaidSource !== undefined ? { mermaidSource: row.mermaidSource } : {}),
    ...(!redactTutorPayload && row.mermaidDescription !== undefined ? { mermaidDescription: row.mermaidDescription } : {}),
    ...(!sourceWithdrawn ? { citedSourceSnapshotIds: row.citedSourceSnapshotIds } : {}),
    ...(openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}),
    ...(sourceWithdrawn ? { sourceWithdrawnRedacted: true as const } : {}),
    ...(row.freshProblemHandoffToken !== undefined ? { freshProblemHandoffToken: row.freshProblemHandoffToken } : {}),
    createdAt: row.createdAt,
  }
}

// ============================================================================
// 1. getSessionTutorContext (query)
// ============================================================================

export const getSessionTutorContext = query({
  args: {
    studySessionId: v.id('studySessions'),
    stepKey: v.optional(v.string()),
    submissionId: v.optional(v.id('learnResponses')),
    recentTurnsLimit: v.optional(v.number()),
    includeGroundingExcerpts: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2TutorEnabled()) return disabledTutorResponse()
    const userId = await requireLearnV2QueryAccess(ctx)

    // Cheap pre-DB validation before DB reads (G-02).
    const stepKey = normalizeStepKey(args.stepKey)
    const recentLimit = args.recentTurnsLimit === undefined
      ? M2_TUTOR_LIMITS.maxRecentTurnsDefault
      : Math.max(1, Math.min(M2_TUTOR_LIMITS.maxRecentTurnsCap, Math.floor(args.recentTurnsLimit)))
    const includeGroundingExcerpts = args.includeGroundingExcerpts === true

    const { session, learningVoid, objective, blueprintRev, content } = await requireOwnedTutorSessionScope(
      ctx,
      userId,
      args.studySessionId,
    )

    const [oppState, activeBrief, recentTurnsRaw] = await Promise.all([
      loadSessionOpportunitiesBounded(ctx, userId, session),
      loadActiveSafeBrief(ctx, userId, session, learningVoid._id),
      ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_stepKey_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id).eq('stepKey', stepKey))
        .order('desc')
        .take(recentLimit + 1),
    ])
    const sealedAssessmentLocked = await isSessionSealedAssessmentLocked(ctx, userId, session, content, oppState)
    const applicationAlreadyOpen = oppState.overflow || oppState.openIndependentOpportunities.length > 0
    const latestStepTurn = recentTurnsRaw[0] ?? null

    const sourceCleanCache = new Map<string, LiveSourceCleanResult>()
    const evidenceCheck = await verifySessionSubmissionEvidenceLinksLive(
      ctx,
      userId,
      learningVoid._id,
      learningVoid,
      session,
      activeBrief,
      args.submissionId,
      sourceCleanCache,
    )

    const lessonAuthority = includeGroundingExcerpts && !sealedAssessmentLocked && content !== null
      ? await verifySessionContentHighlightsAuthorityLive(
          ctx,
          userId,
          learningVoid,
          blueprintRev,
          content,
          sourceCleanCache,
        )
      : { ok: false as const }

    const rawCandidateSnapshotIds = await collectSessionPinnedSourceCandidates(
      ctx,
      userId,
      objective._id,
      content,
      activeBrief,
    )
    // Prioritize verified lesson backing sources so every source backing a projected
    // highlight is preserved in `pinnedSourceSnapshotIds` for downstream persistence & withdrawal.
    const candidateSnapshotIds: Id<'learnSourceSnapshots'>[] = []
    const seenCandidates = new Set<string>()
    for (const id of [
      ...(lessonAuthority.ok ? lessonAuthority.backingSourceSnapshotIds : []),
      ...rawCandidateSnapshotIds,
    ]) {
      const key = String(id)
      if (seenCandidates.has(key) || candidateSnapshotIds.length >= M2_TUTOR_LIMITS.maxPinnedSources) continue
      seenCandidates.add(key)
      candidateSnapshotIds.push(id)
    }

    const pinnedSources: Array<{
      sourceSnapshotId: Id<'learnSourceSnapshots'>
      title: string
      origin: Doc<'learnSourceIdentities'>['origin']
      provenanceTier: 'T0' | 'T1'
      publicLocator: string | null
      verifiedExcerpts?: Array<{ excerptId: Id<'learnSourceExcerpts'>, locator: string, excerpt: string }>
    }> = []
    let omittedWithdrawnSourceCount = 0

    for (const snapshotId of candidateSnapshotIds) {
      if (evidenceCheck.withdrawnSnapshotIds.has(snapshotId)) {
        omittedWithdrawnSourceCount += 1
        continue
      }
      const cacheKey = `${learningVoid._id}:${snapshotId}`
      let check = sourceCleanCache.get(cacheKey)
      if (!check) {
        check = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid._id, snapshotId, learningVoid)
        sourceCleanCache.set(cacheKey, check)
      }
      if (!check.clean) {
        omittedWithdrawnSourceCount += 1
        continue
      }

      let verifiedExcerpts: Array<{ excerptId: Id<'learnSourceExcerpts'>, locator: string, excerpt: string }> | undefined
      if (includeGroundingExcerpts) {
        const excerptRows = await ctx.db
          .query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
            q.eq('userId', userId).eq('sourceSnapshotId', snapshotId).eq('evidencePurgedAt', undefined))
          .take(MAX_EXCERPTS_PER_SOURCE * 2)
        verifiedExcerpts = []
        for (const row of excerptRows) {
          if (hasStoredPilotScope(row) || row.rightsStatus !== 'permitted') continue
          const text = row.excerpt?.trim()
          if (!text) continue
          verifiedExcerpts.push({
            excerptId: row._id,
            locator: row.locator,
            excerpt: text.slice(0, MAX_EXCERPT_CHARS),
          })
          if (verifiedExcerpts.length >= MAX_EXCERPTS_PER_SOURCE) break
        }
      }

      pinnedSources.push({
        sourceSnapshotId: check.snapshot._id,
        title: check.identity.title ?? check.snapshot.filename ?? 'Verified Source',
        origin: check.identity.origin,
        provenanceTier: check.provenanceTier,
        publicLocator: check.snapshot.publicLocator ?? check.identity.publicLocator ?? null,
        ...(includeGroundingExcerpts ? { verifiedExcerpts: verifiedExcerpts ?? [] } : {}),
      })
    }

    const truncated = recentTurnsRaw.length > recentLimit
    const boundedTurnsDesc = recentTurnsRaw.slice(0, recentLimit)
    const turnWithdrawnCache = new Map<string, boolean>()
    const recentTurns: M2TutorTurnAllowlistDto[] = []
    for (const row of [...boundedTurnsDesc].reverse()) {
      const sourceWithdrawnRedacted = await isTutorTurnSourceWithdrawnInTx(ctx, userId, row, turnWithdrawnCache)
      recentTurns.push(projectTutorTurnDto(row, { sourceWithdrawnRedacted }))
    }

    // Extract safe non-held-out teaching highlights ONLY after verifying complete
    // live lesson source authority (manifest, claim supports, brief dependencies)
    // and confirming every backing source is preserved in `pinnedSourceSnapshotIds`.
    const pinnedIdSet = new Set(pinnedSources.map(s => String(s.sourceSnapshotId)))
    const allLessonDepsPreserved = lessonAuthority.ok
      && lessonAuthority.backingSourceSnapshotIds.every(id => pinnedIdSet.has(String(id)))

    let safeLessonHighlights: string[] = []
    if (includeGroundingExcerpts && !sealedAssessmentLocked && allLessonDepsPreserved) {
      const blocks = await extractSessionBlockTexts(ctx, userId, content)
      if (!blocks.truncated) {
        const rubrics = [objective.assessmentContract, content?.assessmentRubricSnapshot]
        safeLessonHighlights = blocks.safeHighlights.filter(text =>
          !detectLearnStandard20Leak({
            texts: [{ label: 'lesson:highlight', text }],
            rubrics,
            heldOutPrompts: blocks.heldOutPrompts,
          }).leaked,
        )
      }
    }

    // Strict Learn Standard #20 allowlisted Learner Brief summary — zero rubrics, zero hidden guides, zero digests.
    const learnerBrief = activeBrief
      ? {
          briefSnapshotId: activeBrief._id,
          purpose: activeBrief.purpose,
          followUpReason: activeBrief.followUpReason,
          workload: activeBrief.workload,
          effectiveScheduledMinutes: activeBrief.effectiveScheduledMinutes,
          retrievalStatus: activeBrief.retrievalStatus,
          remediationRepairStrategy: activeBrief.remediationRepairStrategy ?? null,
          staleContext: activeBrief.staleContext,
          hasModelContext: activeBrief.modelContextVersion !== undefined,
        }
      : null

    const state = buildStepStateDto({
      stepKey,
      latestStepTurn,
      sealedAssessmentLocked,
      applicationAlreadyOpen,
    })

    return {
      enabled: true as const,
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      studySessionId: session._id,
      learningVoidId: learningVoid._id,
      subjectTitle: learningVoid.title,
      stepKey,
      // Strict Learn Standard #20 objective allowlist — NEVER reads or returns assessmentContract.
      objective: {
        objectiveId: objective._id,
        title: objective.title,
        capability: objective.capability ?? objective.title,
        depth: objective.depth ?? 'working',
      },
      state,
      sealedAssessmentLocked,
      assistedAttemptContaminated: state.assistedAttemptContaminated,
      freshProblemEligible: state.freshProblemEligible,
      pinnedSources,
      pinnedSourceSnapshotIds: pinnedSources.map(s => s.sourceSnapshotId),
      omittedWithdrawnSourceCount,
      submissionEvidenceWithdrawn: evidenceCheck.anyWithdrawn,
      learnerBrief,
      ...(includeGroundingExcerpts ? { safeLessonHighlights } : {}),
      recentTurns,
      truncated,
    }
  },
})

// ============================================================================
// 2. recordTutorInteraction (mutation)
// ============================================================================

export const recordTutorInteraction = mutation({
  args: {
    studySessionId: v.id('studySessions'),
    objectiveId: v.optional(v.id('learnObjectives')),
    stepKey: v.optional(v.string()),
    action: m2TutorActionValidator,
    requestedHintTier: v.optional(m2DisclosedHintTierValidator),
    expectedAttemptCycle: v.optional(v.number()),
    provenanceTier: m2ProvenanceTierValidator,
    t2TeachingUse: v.optional(m2T2TeachingUseValidator),
    learnerPrompt: v.optional(v.string()),
    tutorResponse: v.string(),
    mermaidSource: v.optional(v.string()),
    mermaidDescription: v.optional(v.string()),
    revisionCheckpoints: v.optional(v.array(v.string())),
    pinnedSourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    citedSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    submissionId: v.optional(v.id('learnResponses')),
    historicalTurnIds: v.optional(v.array(v.id('learnSessionTutorTurns'))),
    billingLane: v.optional(v.union(v.literal('web_open_weight'), v.literal('byok_openrouter'))),
    hostedTurnReservationKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2TutorEnabled()) return disabledTutorResponse()
    const userId = await requireLearnV2MutationAccess(ctx)

    // Cheap pre-DB validation before any DB reads or writes (G-02).
    const stepKey = normalizeStepKey(args.stepKey)
    if (args.action === 'fresh_independent_problem') {
      throw new Error('Use requestFreshIndependentProblem to start a fresh independent problem cycle')
    }
    if (args.action === 'progressive_hint' && args.requestedHintTier === undefined) {
      throw new Error('requestedHintTier is required for progressive_hint')
    }
    if (args.action !== 'progressive_hint' && args.requestedHintTier !== undefined) {
      throw new Error('requestedHintTier is only allowed for progressive_hint')
    }
    if (args.expectedAttemptCycle !== undefined && (!Number.isSafeInteger(args.expectedAttemptCycle) || args.expectedAttemptCycle < 1)) {
      throw new Error('expectedAttemptCycle must be a positive integer')
    }
    if (args.pinnedSourceSnapshotIds.length > M2_TUTOR_LIMITS.maxPinnedSources) {
      throw new Error(`Pinned source count must not exceed ${M2_TUTOR_LIMITS.maxPinnedSources}`)
    }
    if (args.historicalTurnIds !== undefined && args.historicalTurnIds.length > 6) {
      throw new Error('Historical tutor turn count must not exceed 6')
    }

    const tutorResponse = assertSafeTutorText(args.tutorResponse, 'Tutor response', M2_TUTOR_LIMITS.maxTutorResponseChars)
    let validatedRevisionCheckpoints: string[] | undefined
    if (args.revisionCheckpoints !== undefined) {
      if (args.action !== 'revise_before_answer' && args.revisionCheckpoints.length > 0) {
        throw new Error('revisionCheckpoints are only allowed for revise_before_answer')
      }
      if (args.revisionCheckpoints.length > M2_TUTOR_LIMITS.maxRevisionCheckpoints) {
        throw new Error(`Revision checkpoint count must not exceed ${M2_TUTOR_LIMITS.maxRevisionCheckpoints}`)
      }
      validatedRevisionCheckpoints = args.revisionCheckpoints.map(item =>
        assertSafeTutorText(item, 'Revision checkpoint', M2_TUTOR_LIMITS.maxRevisionCheckpointChars),
      )
    }
    let learnerPrompt: string | undefined
    if (args.action === 'revise_before_answer') {
      if (args.learnerPrompt === undefined) {
        throw new Error('Learner draft is required for revise_before_answer')
      }
      learnerPrompt = validateReviseBeforeAnswerDraft(args.learnerPrompt)
    }
    else if (args.learnerPrompt !== undefined && args.learnerPrompt.trim().length > 0) {
      learnerPrompt = assertSafeTutorText(args.learnerPrompt, 'Learner prompt', M2_TUTOR_LIMITS.maxLearnerPromptChars)
    }

    const dedupedPinned: Id<'learnSourceSnapshots'>[] = []
    const pinnedSet = new Set<string>()
    for (const id of args.pinnedSourceSnapshotIds) {
      const key = String(id)
      if (!pinnedSet.has(key)) {
        pinnedSet.add(key)
        dedupedPinned.push(id)
      }
    }
    const dedupedCited: Id<'learnSourceSnapshots'>[] = []
    const citedSet = new Set<string>()
    for (const id of args.citedSourceSnapshotIds ?? []) {
      const key = String(id)
      if (!pinnedSet.has(key)) {
        throw new Error('Cited source snapshot must be included in pinnedSourceSnapshotIds')
      }
      if (!citedSet.has(key)) {
        citedSet.add(key)
        dedupedCited.push(id)
      }
    }

    if ((args.provenanceTier === 'T0' || args.provenanceTier === 'T1') && dedupedPinned.length === 0) {
      throw new Error(`Provenance tier ${args.provenanceTier} requires at least one verified pinned source snapshot`)
    }
    let resolvedT2Use = args.t2TeachingUse
    if (args.provenanceTier === 'T2') {
      resolvedT2Use = args.t2TeachingUse ?? 'analogy'
      const t2Check = validateT2TeachingBlock({
        tier: 'T2',
        useKind: resolvedT2Use,
        label: T2_REQUIRED_LABEL,
        awardsMastery: false,
        countsAsEvidence: false,
      })
      if (!t2Check.ok) {
        throw new Error(t2Check.reason)
      }
    }

    let validatedMermaidSource: string | undefined
    let validatedMermaidDescription: string | undefined
    if (args.action === 'show_diagram' || args.mermaidSource !== undefined) {
      const diagramCheck = validateM2TutorMermaidDiagram({
        source: args.mermaidSource,
        description: args.mermaidDescription,
        provenanceTier: args.provenanceTier,
        t2TeachingUse: resolvedT2Use,
      })
      if (!diagramCheck.ok) {
        throw new Error(`Invalid Mermaid diagram (${diagramCheck.code}): ${diagramCheck.message}`)
      }
      validatedMermaidSource = diagramCheck.source
      validatedMermaidDescription = diagramCheck.description
    }

    // Ownership, scope, and Learn Standard #20 sealed-assessment refusal.
    const { session, learningVoid, objective, content } = await requireOwnedTutorSessionScope(
      ctx,
      userId,
      args.studySessionId,
      args.objectiveId,
    )

    const oppState = await loadSessionOpportunitiesBounded(ctx, userId, session)
    if (await isSessionSealedAssessmentLocked(ctx, userId, session, content, oppState)) {
      throw new LearnAccessError('Tutor assistance is unavailable during a locked or held-out assessment')
    }

    // Verify whether this turn is a server-confirmed active BYOK turn (zero hosted quota)
    // vs. a hosted turn (which must consume a pre-reserved or authoritative hosted turn slot).
    let verifiedByokTurn = false
    if (isLearnM3BillingEnabled() && args.billingLane === 'byok_openrouter' && isLearnM3ByokVaultEnabled()) {
      const { owner } = await resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(ctx, userId)
      const laneDecision = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, 'byok_openrouter')
      if (laneDecision.allowed) {
        const [prefRows, credRows] = await Promise.all([
          ctx.db
            .query('learnM3HarnessPreferences')
            .withIndex('by_user', q => q.eq('userId', owner._id))
            .take(2),
          ctx.db
            .query('learnM3HarnessCredentials')
            .withIndex('by_user', q => q.eq('userId', owner._id))
            .take(M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials + 1),
        ])
        if (
          prefRows.length === 1
          && prefRows[0]!.activeLane === 'byok_openrouter'
          && credRows.length <= M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials
          && credRows.some(row => row.status === 'active')
        ) {
          verifiedByokTurn = true
        }
      }
    }

    // Learn Standard #20 boundary check against real server-stored rubrics and held-out block prompts
    // covering EVERY returned/persisted learner-visible text fragment (reply, Mermaid, revisionCheckpoints, and combined payload).
    const blockTexts = await extractSessionBlockTexts(ctx, userId, content)
    const allReturnedFragments = [
      tutorResponse,
      ...(validatedMermaidSource ? [validatedMermaidSource] : []),
      ...(validatedMermaidDescription ? [validatedMermaidDescription] : []),
      ...(validatedRevisionCheckpoints ?? []),
    ]
    const leakCheck = detectLearnStandard20Leak({
      texts: [
        { label: 'tutor:response', text: tutorResponse },
        ...(validatedMermaidSource ? [{ label: 'tutor:mermaidSource', text: validatedMermaidSource }] : []),
        ...(validatedMermaidDescription ? [{ label: 'tutor:mermaidDescription', text: validatedMermaidDescription }] : []),
        ...(validatedRevisionCheckpoints ?? []).map((item, idx) => ({ label: `tutor:checkpoint_${idx}`, text: item })),
        ...(validatedRevisionCheckpoints && validatedRevisionCheckpoints.length > 1
          ? [{ label: 'tutor:checkpoints_combined', text: validatedRevisionCheckpoints.join(' ') }]
          : []),
        ...(allReturnedFragments.length > 1
          ? [{ label: 'tutor:combined_payload', text: allReturnedFragments.join(' ') }]
          : []),
      ],
      rubrics: [objective.assessmentContract, content?.assessmentRubricSnapshot],
      heldOutPrompts: blockTexts.heldOutPrompts,
    })
    if (blockTexts.truncated || leakCheck.leaked) {
      throw new LearnAccessError('Tutor response blocked by Learn Standard #20 isolation policy')
    }

    // Live canonical withdrawal verification on ALL pinned source snapshots AND submission-linked evidence links (G-01).
    const sourceCleanCache = new Map<string, LiveSourceCleanResult>()
    let hasVerifiedT0Pinned = false
    for (const snapshotId of dedupedPinned) {
      const check = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid._id, snapshotId, learningVoid)
      sourceCleanCache.set(`${learningVoid._id}:${snapshotId}`, check)
      if (!check.clean) {
        throw new LearnAccessError('Pinned source snapshot is withdrawn or unavailable')
      }
      if (check.provenanceTier === 'T0') {
        hasVerifiedT0Pinned = true
      }
    }
    if (args.provenanceTier === 'T0' && !hasVerifiedT0Pinned) {
      throw new Error('Provenance tier T0 requires at least one verified accepted T0 source snapshot')
    }

    const activeBrief = await loadActiveSafeBrief(ctx, userId, session, learningVoid._id)
    const evidenceCheck = await verifySessionSubmissionEvidenceLinksLive(
      ctx,
      userId,
      learningVoid._id,
      learningVoid,
      session,
      activeBrief,
      args.submissionId,
      sourceCleanCache,
    )
    if (evidenceCheck.anyWithdrawn) {
      throw new LearnAccessError('Submission-linked source evidence has been withdrawn')
    }

    // Exact indexed bounded lookups for step history window (matching generation context) and session sequence (G-08).
    const [recentStepTurnsDesc, latestSessionTurn] = await Promise.all([
      ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_stepKey_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id).eq('stepKey', stepKey))
        .order('desc')
        .take(6),
      ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id))
        .order('desc')
        .first(),
    ])
    const latestStepTurn = recentStepTurnsDesc[0] ?? null

    // Preserve and revalidate bounded server-derived source & submission dependencies
    // from historical replies supplied to generation (fail closed on overflow or withdrawal).
    const dependencyTurns: Doc<'learnSessionTutorTurns'>[] = []
    if (args.historicalTurnIds !== undefined) {
      const seenTurnIds = new Set<string>()
      for (const turnId of args.historicalTurnIds) {
        const key = String(turnId)
        if (seenTurnIds.has(key)) continue
        seenTurnIds.add(key)
        const prior = await ctx.db.get(turnId)
        if (
          !prior
          || prior.userId !== userId
          || prior.studySessionId !== session._id
          || prior.stepKey !== stepKey
          || hasStoredPilotScope(prior)
        ) {
          throw new LearnAccessError('Referenced historical tutor turn is unavailable')
        }
        dependencyTurns.push(prior)
      }
    }
    else {
      const priorWithdrawnCache = new Map<string, boolean>()
      for (const prior of recentStepTurnsDesc) {
        const alreadyWithdrawn = await isTutorTurnSourceWithdrawnInTx(ctx, userId, prior, priorWithdrawnCache)
        if (!alreadyWithdrawn) {
          dependencyTurns.push(prior)
        }
      }
    }

    const effectivePinnedSet = new Set<Id<'learnSourceSnapshots'>>(dedupedPinned)
    const inheritedSubmissionSet = new Set<Id<'learnResponses'>>()
    for (const prior of dependencyTurns) {
      for (const snapId of prior.pinnedSourceSnapshotIds) effectivePinnedSet.add(snapId)
      for (const snapId of prior.citedSourceSnapshotIds) effectivePinnedSet.add(snapId)
      if (prior.submissionId !== undefined && prior.submissionId !== args.submissionId) {
        inheritedSubmissionSet.add(prior.submissionId)
      }
      for (const subId of prior.inheritedSubmissionIds ?? []) {
        if (subId !== args.submissionId) inheritedSubmissionSet.add(subId)
      }
    }
    if (
      effectivePinnedSet.size > M2_TUTOR_LIMITS.maxPinnedSources
      || inheritedSubmissionSet.size + (args.submissionId !== undefined ? 1 : 0) > MAX_SESSION_RESPONSES_SCAN
    ) {
      throw new LearnAccessError('Tutor historical source dependency coverage exceeded bounded limit')
    }
    const effectivePinned = [...effectivePinnedSet]
    for (const snapshotId of effectivePinned) {
      const cacheKey = `${learningVoid._id}:${snapshotId}`
      let check = sourceCleanCache.get(cacheKey)
      if (!check) {
        check = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid._id, snapshotId, learningVoid)
        sourceCleanCache.set(cacheKey, check)
      }
      if (!check.clean) {
        throw new LearnAccessError('Historical tutor source snapshot is withdrawn or unavailable')
      }
    }
    const inheritedSubmissionIds = [...inheritedSubmissionSet]
    for (const inheritedSubId of inheritedSubmissionIds) {
      const subCheck = await inspectSubmissionEvidenceLinksLiveInTx(
        ctx,
        userId,
        learningVoid._id,
        inheritedSubId,
        { learningVoid, sourceCleanCache },
      )
      if (subCheck.withdrawn) {
        throw new LearnAccessError('Historical tutor submission evidence has been withdrawn')
      }
    }

    const currentCycle = latestStepTurn?.attemptCycle ?? 1
    const currentHintTier: M2CurrentHintTier = latestStepTurn?.currentHintTierAfter ?? 0
    const priorContaminated = latestStepTurn?.assistedAttemptContaminated ?? false

    if (args.expectedAttemptCycle !== undefined && args.expectedAttemptCycle !== currentCycle) {
      throw new Error('Stale tutor attempt cycle')
    }

    let hintTierDisclosed: 1 | 2 | 3 | 4 | undefined
    let hintTierCode: 'H1_question' | 'H2_strategy' | 'H3_partial_example' | 'H4_worked_solution' | undefined
    let nextHintTier: M2CurrentHintTier = currentHintTier
    let nextContaminated = priorContaminated

    if (args.action === 'progressive_hint') {
      const transition = evaluateProgressiveHintTransition(currentHintTier, args.requestedHintTier!)
      if (!transition.ok) {
        throw new Error(transition.message)
      }
      hintTierDisclosed = transition.disclosedTier
      hintTierCode = transition.disclosedCode
      nextHintTier = transition.nextCurrentTier
      nextContaminated = true
    }

    const now = Date.now()
    const nextTurnSequence = (latestSessionTurn?.turnSequence ?? 0) + 1

    // Authoritatively finalize pre-reserved hosted turn (or enforce + record for direct Convex callers)
    // BEFORE writing any tutor/assistance rows so quota exhaustion fails cleanly with zero partial writes.
    if (isLearnM3BillingEnabled() && !verifiedByokTurn) {
      await consumeOrAssertHostedTutorTurnInTx(ctx, userId, {
        reservationKey: args.hostedTurnReservationKey,
        fallbackReservationKey: `direct-tutor:${String(session._id)}:${nextTurnSequence}`,
        nowMs: now,
      })
    }

    // Fail-closed pre-bootstrap owner marker stamp (G-05).
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    // Bind progressive-hint disclosure (H1–H4) atomically to assessment authority so no active
    // independent application or legacy attempt can be classified as unassisted after tutor help.
    if (args.action === 'progressive_hint' && hintTierDisclosed !== undefined) {
      if (oppState.overflow) {
        throw new LearnAccessError('Session assessment opportunity scan exceeded bounded limit')
      }
      const nextAssistanceRevision = (session.assistanceRevision ?? 0) + 1
      const supportKind = hintTierDisclosed === 4 ? 'answer_reveal' as const : 'progressive_hint' as const

      if (oppState.openIndependentOpportunities.length > 0) {
        for (const opp of oppState.openIndependentOpportunities) {
          const opportunityCaseId = opp.assessmentPins.kind === 'measurement'
            ? opp.assessmentPins.itemPins.caseId
            : opp.assessmentPins.caseId
          const canvasPins = opp.contextPins.kind === 'session' ? opp.contextPins.canvas : undefined
          const projectionDigest = await privacyDigest({
            kind: 'm2_tutor_progressive_hint',
            studySessionId: session._id,
            assessmentOpportunityId: opp._id,
            stepKey,
            attemptCycle: currentCycle,
            turnSequence: nextTurnSequence,
            hintTierDisclosed,
          })
          const receiptHash = await privacyDigest({
            kind: 'm2_tutor_opportunity_assistance_receipt',
            userId,
            studySessionId: session._id,
            assessmentOpportunityId: opp._id,
            turnSequence: nextTurnSequence,
            hintTierDisclosed,
          })
          await ctx.db.insert('learnAssessmentExposures', {
            userId,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            createdAt: now,
            serverTime: now,
            learningVoidId: opp.learningVoidId,
            blueprintRevisionId: opp.blueprintRevisionId,
            objectiveId: opp.objectiveId,
            studySessionId: session._id,
            assessmentOpportunityId: opp._id,
            ...(canvasPins ? { threadId: canvasPins.threadId, activityId: canvasPins.activityId } : {}),
            caseId: opportunityCaseId,
            purpose: 'teaching',
            status: 'granted',
            projectionDigest,
            deliveryReceiptHash: receiptHash,
            policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
            provenanceVersion: `learn-v2.opportunity-assistance.${supportKind}.r${nextAssistanceRevision}.v1`,
            ...(opp.teachingExecutionRef ? { teachingExecutionRef: opp.teachingExecutionRef } : {}),
          })
        }
        await patchLearnSession(ctx, session, {
          assistanceRevision: nextAssistanceRevision,
        })
      }
      else if (session.formativeStageState === undefined) {
        await patchLearnSession(ctx, session, {
          assistanceRevision: nextAssistanceRevision,
          ...(hintTierDisclosed === 4
            ? { answerRevealedAt: session.answerRevealedAt ?? now }
            : { substantiveHintUsedAt: session.substantiveHintUsedAt ?? now }),
        })
      }
      else {
        await patchLearnSession(ctx, session, {
          assistanceRevision: nextAssistanceRevision,
        })
      }
    }

    const insertedId = await ctx.db.insert('learnSessionTutorTurns', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      studySessionId: session._id,
      learningVoidId: learningVoid._id,
      objectiveId: objective._id,
      stepKey,
      attemptCycle: currentCycle,
      turnSequence: nextTurnSequence,
      action: args.action,
      ...(hintTierDisclosed !== undefined ? { hintTierDisclosed } : {}),
      ...(hintTierCode !== undefined ? { hintTierCode } : {}),
      currentHintTierAfter: nextHintTier,
      assistedAttemptContaminated: nextContaminated,
      provenanceTier: args.provenanceTier,
      provenanceLabel: PROVENANCE_TIER_LABELS[args.provenanceTier],
      ...(args.provenanceTier === 'T2' && resolvedT2Use ? { t2TeachingUse: resolvedT2Use } : {}),
      awardsMastery: false,
      ...(learnerPrompt !== undefined ? { learnerPrompt } : {}),
      tutorResponse,
      ...(validatedMermaidSource !== undefined ? { mermaidSource: validatedMermaidSource } : {}),
      ...(validatedMermaidDescription !== undefined ? { mermaidDescription: validatedMermaidDescription } : {}),
      citedSourceSnapshotIds: dedupedCited,
      pinnedSourceSnapshotIds: effectivePinned,
      ...(args.submissionId !== undefined ? { submissionId: args.submissionId } : {}),
      ...(inheritedSubmissionIds.length > 0 ? { inheritedSubmissionIds } : {}),
      createdAt: now,
    })

    const inserted = (await ctx.db.get(insertedId))!
    const state = buildStepStateDto({
      stepKey,
      latestStepTurn: inserted,
      sealedAssessmentLocked: false,
      applicationAlreadyOpen: oppState.overflow || oppState.openIndependentOpportunities.length > 0,
    })

    return {
      enabled: true as const,
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      turn: projectTutorTurnDto(inserted),
      state,
      ...(validatedRevisionCheckpoints && validatedRevisionCheckpoints.length > 0
        ? { revisionCheckpoints: validatedRevisionCheckpoints }
        : {}),
    }
  },
})

// ============================================================================
// 3. requestFreshIndependentProblem (mutation)
// ============================================================================

export const requestFreshIndependentProblem = mutation({
  args: {
    studySessionId: v.id('studySessions'),
    objectiveId: v.optional(v.id('learnObjectives')),
    stepKey: v.optional(v.string()),
    pinnedSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2TutorEnabled()) return disabledTutorResponse()
    const userId = await requireLearnV2MutationAccess(ctx)

    // Cheap pre-DB validation (G-02).
    const stepKey = normalizeStepKey(args.stepKey)
    if (args.pinnedSourceSnapshotIds && args.pinnedSourceSnapshotIds.length > M2_TUTOR_LIMITS.maxPinnedSources) {
      throw new Error(`Pinned source count must not exceed ${M2_TUTOR_LIMITS.maxPinnedSources}`)
    }

    const { session, learningVoid, objective, content } = await requireOwnedTutorSessionScope(
      ctx,
      userId,
      args.studySessionId,
      args.objectiveId,
    )

    const oppState = await loadSessionOpportunitiesBounded(ctx, userId, session)
    const sealedAssessmentLocked = await isSessionSealedAssessmentLocked(ctx, userId, session, content, oppState)

    // Exact indexed O(1) lookups for latest step turn & latest session turn sequence (G-08).
    const [latestStepTurn, latestSessionTurn, activeBrief] = await Promise.all([
      ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_stepKey_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id).eq('stepKey', stepKey))
        .order('desc')
        .first(),
      ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id))
        .order('desc')
        .first(),
      loadActiveSafeBrief(ctx, userId, session, learningVoid._id),
    ])

    const currentCycle = latestStepTurn?.attemptCycle ?? 1
    const assistedAttemptContaminated = latestStepTurn?.assistedAttemptContaminated ?? false

    const eligibility = evaluateFreshIndependentProblemEligibility({
      assistedAttemptContaminated,
      currentAttemptCycle: currentCycle,
      isSealedAssessmentLocked: sealedAssessmentLocked,
    })
    if (!eligibility.ok) {
      if (eligibility.code === 'sealed_assessment_locked') {
        throw new LearnAccessError(eligibility.message)
      }
      throw new Error(eligibility.message)
    }

    // Never advance tutor attemptCycle or clear contamination while a contaminated independent
    // application remains open/unreplaced, already sealed, or blocked on unfinished formative work.
    if (oppState.overflow) {
      throw new LearnAccessError('Session assessment opportunity scan exceeded bounded limit')
    }
    if (oppState.openIndependentOpportunities.length > 0) {
      throw new Error('Active independent application must be replaced or closed before starting a fresh independent problem cycle (application_already_open)')
    }
    if (oppState.sealedIndependentOpportunities.length > 0 || session.formativeStageState?.sealed) {
      throw new LearnAccessError('Independent application is already sealed for this session (application_already_sealed)')
    }
    if (session.formativeStageState !== undefined) {
      if (!content) {
        throw new Error('Complete required formative practice before opening a fresh independent problem (teaching_not_closed)')
      }
      const blocks = await ctx.db
        .query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', content._id))
        .take(MAX_CONTENT_BLOCKS_SCAN + 1)
      if (!blocks.length || blocks.length > MAX_CONTENT_BLOCKS_SCAN) {
        throw new Error('Complete required formative practice before opening a fresh independent problem (teaching_not_closed)')
      }
      const formativeCheck = await verifyPreApplicationFormativeTasks(ctx, userId, session, content, blocks)
      if (!formativeCheck.ok) {
        if (formativeCheck.reasonCodes.includes('application_already_sealed')) {
          throw new LearnAccessError('Independent application is already sealed for this session (application_already_sealed)')
        }
        throw new Error('Complete required formative practice before opening a fresh independent problem (teaching_not_closed)')
      }
    }

    // Live canonical withdrawal verification on pinned sources and submission evidence links (G-01).
    const pinnedCandidates = args.pinnedSourceSnapshotIds !== undefined
      ? [...new Set(args.pinnedSourceSnapshotIds)]
      : await collectSessionPinnedSourceCandidates(ctx, userId, objective._id, content, activeBrief)

    const sourceCleanCache = new Map<string, LiveSourceCleanResult>()
    let hasVerifiedT0 = false
    for (const snapshotId of pinnedCandidates) {
      const check = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid._id, snapshotId, learningVoid)
      sourceCleanCache.set(`${learningVoid._id}:${snapshotId}`, check)
      if (!check.clean) {
        throw new LearnAccessError('Pinned source snapshot is withdrawn or unavailable')
      }
      if (check.provenanceTier === 'T0') {
        hasVerifiedT0 = true
      }
    }

    const evidenceCheck = await verifySessionSubmissionEvidenceLinksLive(
      ctx,
      userId,
      learningVoid._id,
      learningVoid,
      session,
      activeBrief,
      undefined,
      sourceCleanCache,
    )
    if (evidenceCheck.anyWithdrawn) {
      throw new LearnAccessError('Submission-linked source evidence has been withdrawn')
    }

    // Fail-closed pre-bootstrap owner marker stamp (G-05).
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    const now = Date.now()
    const nextTurnSequence = (latestSessionTurn?.turnSequence ?? 0) + 1
    // Server-issued opaque fresh-problem handoff token (G-03).
    const handoffToken = `${SERVER_FRESH_PROBLEM_TOKEN_PREFIX}${crypto.randomUUID()}`
    const provenanceTier = hasVerifiedT0
      ? 'T0' as const
      : (pinnedCandidates.length > 0 ? 'T1' as const : 'T2' as const)

    const insertedId = await ctx.db.insert('learnSessionTutorTurns', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      studySessionId: session._id,
      learningVoidId: learningVoid._id,
      objectiveId: objective._id,
      stepKey,
      attemptCycle: eligibility.nextAttemptCycle,
      turnSequence: nextTurnSequence,
      action: 'fresh_independent_problem',
      currentHintTierAfter: 0,
      assistedAttemptContaminated: false,
      provenanceTier,
      provenanceLabel: PROVENANCE_TIER_LABELS[provenanceTier],
      ...(provenanceTier === 'T2' ? { t2TeachingUse: 'practice_prompt' as const } : {}),
      awardsMastery: false,
      tutorResponse: 'Fresh independent problem cycle started. Hints reset to tier 0 for this unassisted retry.',
      citedSourceSnapshotIds: [],
      pinnedSourceSnapshotIds: pinnedCandidates,
      freshProblemHandoffToken: handoffToken,
      createdAt: now,
    })

    const inserted = (await ctx.db.get(insertedId))!
    const state = buildStepStateDto({
      stepKey,
      latestStepTurn: inserted,
      sealedAssessmentLocked: false,
      applicationAlreadyOpen: false,
    })

    return {
      enabled: true as const,
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      handoffToken,
      previousAttemptCycle: eligibility.previousAttemptCycle,
      attemptCycle: eligibility.nextAttemptCycle,
      currentHintTier: 0 as const,
      assistedAttemptContaminated: false as const,
      freshProblemEligible: false as const,
      turn: projectTutorTurnDto(inserted),
      state,
    }
  },
})
