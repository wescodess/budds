import { z } from 'zod'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import { LEARN_V2_ASSESSMENT_V2_VERSION, evaluateLearnV2AssessmentV2Pass, validateLearnV2AssessmentContractV2 } from '../../shared/learn-v2-blueprint'
import { LEARN_V2_MASTERY_THRESHOLD } from '../../shared/learn-v2-mastery'
import { LEARN_V2_PREREQUISITE_LIMITS, type LearnPrerequisiteReadinessInput } from '../../shared/learn-v2-prerequisites'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { documentHasCurrentRevision } from './learnV2BackingSource'
import { readLearnV2ContentEvidence } from './learnV2ContentEvidenceReady'
import { getMasteryLadderStateForScope, isPhaseEMasteryLadderEpochRef } from './learnV2MasteryLadder'
import { isQualifyingReadinessAttempt } from './learnV2MasteryScope'
import { canonicalPrivacyJson, privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import { getLearnMeasurementScorer, receiptFields } from './learnV2MeasurementScoring'
import { isLearnScoringReceiptCommittable } from '../../shared/learn-v2-measurement'
import { LearnInputValidationError, LearnScoringProtocolError } from '../../shared/learn-v2-errors'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  sealOpenWeightR5ScorerConfigurationForPair,
} from '../../server/utils/learn-open-weight-scorer'

type DatabaseCtx = QueryCtx | MutationCtx
type ScopedResponse = Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }>
type Proof = NonNullable<LearnPrerequisiteReadinessInput['records'][number]['proof']>

export function isV2ApplicationProof(objective: Doc<'learnObjectives'> | undefined, attempt: Doc<'masteryAttempts'>, response: ScopedResponse | null) {
  const contract = objective?.assessmentContract
  return (attempt.kind === 'independent_application' || attempt.kind === 'retained_transfer')
    && ((typeof contract === 'object' && contract.version === LEARN_V2_ASSESSMENT_V2_VERSION)
      || response?.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
      || attempt.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
      || (attempt.assessmentPins?.kind === 'session_application' && attempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION))
}

// Admission, brief projection and freshness consume the same scoped proof or no proof.
export async function readBoundV2ApplicationProof(
  ctx: DatabaseCtx,
  scope: { learningVoidId: Id<'learningVoids'>, expectedTeachingExecutionRef?: LearnTeachingExecutionRef },
  objective: Doc<'learnObjectives'> | undefined,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse | null,
  proofSource: Proof['proofSource'],
  options?: { ladderRecordRevision?: number },
): Promise<Proof | null> {
  const proofRevision = options?.ladderRecordRevision ?? attempt.masteryRecordRevision
  if (!objective || !response || !('assessmentOpportunityId' in response) || response.contextPins.kind !== 'session'
    || response.assessmentPins.kind !== 'session_application' || response.learningVoidId !== scope.learningVoidId
    || response.objectiveId !== objective._id || attempt.objectiveId !== objective._id || attempt.submissionId !== response._id
    || response.blueprintRevisionId !== objective.blueprintRevisionId || objective.userId !== attempt.userId
    || !sameStoredTeachingRef(attempt.teachingExecutionRef, scope.expectedTeachingExecutionRef)
    || response.currentEligibility !== 'eligible' || response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined
    || response.assistanceSnapshot.state !== 'unassisted' || !isQualifyingReadinessAttempt(attempt)
    || (attempt.kind !== 'independent_application' && attempt.kind !== 'retained_transfer')
    || !proofRevision || proofRevision < 1
    || attempt.contentRevisionPinsJson !== undefined || attempt.sourceSnapshotIdsJson !== undefined) return null
  const content = await ctx.db.get(response.contextPins.sessionContentId)
  if (!content || !await verifiedV2ApplicationPass(ctx, objective, attempt, response, content)) return null

  const { userId, learningVoidId, assessmentPins } = response
  const evidence = await readLearnV2ContentEvidence(ctx, userId, content, learningVoidId, assessmentPins.supportManifestDigest, true, assessmentPins.promptDigest, true)
  if (!evidence) return null
  const limit = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id)).take(limit + 1)
  if (!links.length || links.length > limit) return null
  const remaining = new Set(evidence.sourceIds)
  for (const link of links) {
    if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return null
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      if (!remaining.delete(dep.sourceSnapshotId) || dep.supportManifestDigest !== assessmentPins.supportManifestDigest) return null
      const source = await ctx.db.get(dep.sourceSnapshotId)
      if (!source || source.revision !== dep.sourceSnapshotRevision || (source.recordRevision ?? 1) !== dep.sourceRecordRevision) return null
    }
    else if (dep.kind === 'document') {
      const doc = await ctx.db.get(dep.documentId)
      if (!doc || doc.userId !== userId || doc.status !== 'success' || !documentHasCurrentRevision(doc, dep.sourceRevision)
        || !await getLiveFolder(ctx, userId, doc.folderId)) return null
    }
    else if (!await getLiveFolder(ctx, userId, dep.folderId)) return null
  }
  if (remaining.size) return null
  return {
    attemptId: attempt._id, objectiveId: objective._id, blueprintRevisionId: objective.blueprintRevisionId,
    kind: attempt.kind, masteryAwarding: true, assisted: false, serverScored: true,
    scorePercent: attempt.serverScorePercent!, passingScorePercent: LEARN_V2_MASTERY_THRESHOLD,
    rubricPinned: true, scorerPinned: true, acceptedT0: true, contentEvidenceReady: true, evidenceAvailability: 'available',
    claimCount: evidence.claimCount, maxSupportsPerClaim: evidence.maxSupportsPerClaim,
    sourceSnapshotIds: [...evidence.sourceIds].sort(), proofSource, proofRevision,
  }
}

export function isPhaseEMasteryLadderReadinessActive(expectedTeachingExecutionRef?: LearnTeachingExecutionRef): boolean {
  return HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
    && isPhaseEMasteryLadderEpochRef(expectedTeachingExecutionRef)
}

export type PhaseELadderNonV2EvidenceInspector = (
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
) => Promise<{
  acceptedT0: boolean
  contentEvidenceReady: boolean
  evidenceAvailability: 'available' | 'unavailable' | 'purged' | 'tombstoned' | 'conflicting' | 'access_lost'
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}>

export type PhaseELadderAncestorReadinessResult =
  | { kind: 'missing' }
  | {
    kind: 'record'
    record: LearnPrerequisiteReadinessInput['records'][number]
    state: 'unseen' | 'learning' | 'needs_review' | 'independent' | 'retained'
    proofAvailability: 'available' | 'unavailable'
    proofRevision: number | null
    lastPerformanceAt: number | null
  }

async function defaultInspectLadderNonV2Evidence(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
): Promise<Awaited<ReturnType<PhaseELadderNonV2EvidenceInspector>>> {
  const unavailable = {
    acceptedT0: false,
    contentEvidenceReady: false,
    evidenceAvailability: 'unavailable' as const,
    claimCount: 0,
    maxSupportsPerClaim: 0,
    sourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
  }
  const limit = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
    .take(limit + 1)
  if (!links.length || links.length > limit) return unavailable

  const sourceIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const link of links) {
    if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return unavailable
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      const source = await ctx.db.get(dep.sourceSnapshotId)
      if (
        !source
        || source.userId !== userId
        || source.learningVoidId !== learningVoidId
        || source.evidencePurgedAt !== undefined
        || source.status !== 'user_accepted'
        || source.effectiveStatus !== 'user_accepted'
        || source.conflictStatus !== 'clear'
        || source.rightsStatus === 'prohibited'
        || source.revision !== dep.sourceSnapshotRevision
        || (source.recordRevision ?? 1) !== dep.sourceRecordRevision
        || !await sourceBodyAvailable(ctx, userId, source._id)
      ) {
        return unavailable
      }
      sourceIds.add(source._id)
    }
    else if (dep.kind === 'document') {
      const doc = await ctx.db.get(dep.documentId)
      if (!doc || doc.userId !== userId || doc.status !== 'success' || !documentHasCurrentRevision(doc, dep.sourceRevision)
        || !await getLiveFolder(ctx, userId, doc.folderId)) return unavailable
    }
    else if (!await getLiveFolder(ctx, userId, dep.folderId)) {
      return unavailable
    }
  }

  let claimCount = 0
  let maxSupportsPerClaim = 0
  if (response.contextPins.kind === 'session') {
    const content = await ctx.db.get(response.contextPins.sessionContentId)
    if (!content) return unavailable
    const evidence = await readLearnV2ContentEvidence(ctx, userId, content, learningVoidId, undefined, true)
    if (!evidence) return unavailable
    claimCount = evidence.claimCount
    maxSupportsPerClaim = evidence.maxSupportsPerClaim
    for (const id of evidence.sourceIds) sourceIds.add(id)
  }

  if (sourceIds.size === 0 || sourceIds.size > limit) return unavailable
  return {
    acceptedT0: true,
    contentEvidenceReady: true,
    evidenceAvailability: 'available',
    claimCount,
    maxSupportsPerClaim,
    sourceSnapshotIds: [...sourceIds].sort(),
  }
}

function parseLadderRubricSnapshotJson(raw: string): { version: string, passingScorePercent: number } | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (record.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
      const validated = validateLearnV2AssessmentContractV2(record, 'readiness')
      return { version: validated.version, passingScorePercent: validated.passingScorePercent }
    }
    if (record.version === 'learn-v2.assessment.v1' && record.passingScorePercent === LEARN_V2_MASTERY_THRESHOLD) {
      return { version: 'learn-v2.assessment.v1', passingScorePercent: LEARN_V2_MASTERY_THRESHOLD }
    }
    return null
  }
  catch {
    return null
  }
}

/**
 * Single authoritative Phase E mastery ladder prerequisite readiness verifier
 * shared by admission (`readSessionPrerequisiteReadiness`), Learner Brief
 * (`readBriefPrerequisiteSummaryForOwner`), and independent application opening
 * (`openIndependentApplicationForOwner`). Never falls back to single-attempt
 * `masteryRecords` when Phase E mastery ladder is active.
 */
export async function readPhaseEMasteryLadderAncestorProof(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
  },
  ancestorId: Id<'learnObjectives'>,
  objective: Doc<'learnObjectives'> | undefined,
  inspectNonV2Evidence?: PhaseELadderNonV2EvidenceInspector,
): Promise<PhaseELadderAncestorReadinessResult> {
  const scopeState = await getMasteryLadderStateForScope(ctx, userId, args.blueprintRevisionId, ancestorId)
  const ladderRecord = scopeState.record
  if (!ladderRecord || ladderRecord.blueprintRevisionId !== args.blueprintRevisionId) {
    return { kind: 'missing' }
  }

  const mappedState = ladderRecord.rung === 'practising'
    ? 'learning' as const
    : ladderRecord.rung
  const fallbackPerformanceAt = ladderRecord.lastVerifiedResultAtUtcMs ?? ladderRecord.practisingAtUtcMs ?? null

  if (
    !ladderRecord.liveReadiness
    || ladderRecord.evidenceAvailability !== 'available'
    || (ladderRecord.rung !== 'independent' && ladderRecord.rung !== 'retained')
    || !sameStoredTeachingRef(ladderRecord.teachingEpochPin, args.expectedTeachingExecutionRef)
    || ladderRecord.independentBasis.length < 3
  ) {
    return {
      kind: 'record',
      record: {
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: ladderRecord.recordRevision,
        state: mappedState,
        readinessAttemptId: null,
        lastAttemptId: null,
        reviewDue: false,
        proof: null,
      },
      state: mappedState,
      proofAvailability: 'unavailable',
      proofRevision: null,
      lastPerformanceAt: fallbackPerformanceAt,
    }
  }

  const verifiedSourceSnapshotIds = new Set<string>()
  const verifiedSourceExcerptIds = new Set<string>()

  const isSubmissionInvalidated = async (submissionId: Id<'learnResponses'>): Promise<boolean> => {
    const rows = await ctx.db.query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('submissionId', submissionId).gt('invalidatedAt', 0))
      .take(1)
    return rows.length > 0
  }

  const isCaseInvalidated = async (caseId: Id<'learnAssessmentCases'>): Promise<boolean> => {
    const rows = await ctx.db.query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_caseId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('caseId', caseId).gt('invalidatedAt', 0))
      .take(1)
    return rows.length > 0
  }

  const isSourceSnapshotInvalidated = async (sourceSnapshotId: Id<'learnSourceSnapshots'>): Promise<boolean> => {
    const key = String(sourceSnapshotId)
    if (verifiedSourceSnapshotIds.has(key)) return false
    const rows = await ctx.db.query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshotId).gt('invalidatedAt', 0))
      .take(1)
    if (rows.length > 0) return true
    verifiedSourceSnapshotIds.add(key)
    return false
  }

  const isSourceExcerptInvalidated = async (sourceExcerptId: Id<'learnSourceExcerpts'>): Promise<boolean> => {
    const key = String(sourceExcerptId)
    if (verifiedSourceExcerptIds.has(key)) return false
    const rows = await ctx.db.query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceExcerptId', sourceExcerptId).gt('invalidatedAt', 0))
      .take(1)
    if (rows.length > 0) return true
    verifiedSourceExcerptIds.add(key)
    return false
  }

  const hasInvalidatedSessionExcerpts = async (
    attempt: Doc<'masteryAttempts'>,
    rawResponse: ScopedResponse,
  ): Promise<boolean> => {
    const excerptIds = new Set<Id<'learnSourceExcerpts'>>()
    if (attempt.contentRevisionPinsJson !== undefined) {
      try {
        const parsed: unknown = JSON.parse(attempt.contentRevisionPinsJson)
        if (Array.isArray(parsed)) {
          for (const rawPin of parsed) {
            if (rawPin && typeof rawPin === 'object' && 'sourceExcerptId' in rawPin && typeof rawPin.sourceExcerptId === 'string') {
              const normalized = ctx.db.normalizeId('learnSourceExcerpts', rawPin.sourceExcerptId)
              if (normalized) excerptIds.add(normalized)
            }
          }
        }
      }
      catch {
        return true
      }
    }
    else if (rawResponse.contextPins.kind === 'session') {
      const { sessionContentId } = rawResponse.contextPins
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', sessionContentId))
        .take(LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1)
      if (claims.length > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof) return true
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q =>
            q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
          .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim + 1)
        if (supports.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim) return true
        for (const support of supports) {
          excerptIds.add(support.sourceExcerptId)
        }
      }
    }
    for (const excerptId of excerptIds) {
      if (await isSourceExcerptInvalidated(excerptId)) return true
    }
    return false
  }

  const fallbackInspector: PhaseELadderNonV2EvidenceInspector = inspectNonV2Evidence
    ?? ((attempt, response) => defaultInspectLadderNonV2Evidence(ctx, userId, args.learningVoidId, attempt, response))
  const effectiveLadderRevision = Math.max(1, ladderRecord.recordRevision)

  const verifyBasis = async (basis: Doc<'learnMasteryLadderRecords'>['independentBasis']) => {
    if (basis.length < 3 || basis.length > 6) return null
    const seenCases = new Set<string>()
    const combinedSources = new Set<Id<'learnSourceSnapshots'>>()
    let maxClaims = 0
    let maxSupports = 0
    let lastAttempt: Doc<'masteryAttempts'> | null = null
    let lastResponse: ScopedResponse | null = null

    for (const entry of basis) {
      if (seenCases.has(String(entry.caseId))) return null
      seenCases.add(String(entry.caseId))

      const [submissionInvalidated, caseInvalidated, attempt, rawResponse] = await Promise.all([
        isSubmissionInvalidated(entry.submissionId),
        isCaseInvalidated(entry.caseId),
        ctx.db.get(entry.attemptId),
        ctx.db.get(entry.submissionId),
      ])
      if (submissionInvalidated || caseInvalidated) return null
      if (
        !attempt
        || attempt.userId !== userId
        || attempt.blueprintRevisionId !== args.blueprintRevisionId
        || attempt.objectiveId !== ancestorId
        || attempt.submissionId !== entry.submissionId
        || !sameStoredTeachingRef(attempt.teachingExecutionRef, args.expectedTeachingExecutionRef)
      ) {
        return null
      }
      if (
        !rawResponse
        || rawResponse.userId !== userId
        || rawResponse.scopeKind !== 'v2'
        || rawResponse.learningVoidId !== args.learningVoidId
        || rawResponse.blueprintRevisionId !== args.blueprintRevisionId
        || rawResponse.objectiveId !== ancestorId
        || rawResponse.evidenceStatus !== 'available'
        || rawResponse.invalidatedAt !== undefined
        || rawResponse.currentEligibility !== 'eligible'
        || rawResponse.assistanceSnapshot.state !== 'unassisted'
        || attempt.usedHint === true
        || attempt.usedReveal === true
      ) {
        return null
      }
      if ('assessmentPins' in rawResponse) {
        if (rawResponse.assessmentPins.kind === 'session_application' && rawResponse.assessmentPins.caseId !== entry.caseId) {
          return null
        }
        if (rawResponse.assessmentPins.kind === 'measurement' && rawResponse.assessmentPins.itemPins.caseId !== entry.caseId) {
          return null
        }
      }

      // Historical ladder entries stored a rubric on the attempt and used v1 lesson content.
      // A missing execution alone must never downgrade a sealed v2 application to that path.
      const historicalLadder = attempt.rubricSnapshot !== undefined && !attempt.scoringExecutionId
        && attempt.sessionContentId && rawResponse.contextPins.kind === 'session'
        && rawResponse.contextPins.sessionContentId === attempt.sessionContentId
        && (await ctx.db.get(attempt.sessionContentId))?.contentVersion === 'learn-v2.session-content.v1'
      const evidence = !historicalLadder && isV2ApplicationProof(objective, attempt, rawResponse)
        ? await readBoundV2ApplicationProof(ctx, args, objective, attempt, rawResponse, 'readiness_pointer', {
            ladderRecordRevision: effectiveLadderRevision,
          })
        : await fallbackInspector(attempt, rawResponse)
      if (
        !evidence
        || !evidence.acceptedT0
        || !evidence.contentEvidenceReady
        || evidence.evidenceAvailability !== 'available'
        || evidence.sourceSnapshotIds.length === 0
      ) {
        return null
      }
      for (const sourceId of evidence.sourceSnapshotIds) {
        if (await isSourceSnapshotInvalidated(sourceId)) return null
      }
      if (await hasInvalidatedSessionExcerpts(attempt, rawResponse)) {
        return null
      }
      maxClaims = Math.max(maxClaims, evidence.claimCount)
      maxSupports = Math.max(maxSupports, evidence.maxSupportsPerClaim)
      for (const sourceId of evidence.sourceSnapshotIds) combinedSources.add(sourceId)
      lastAttempt = attempt
      lastResponse = rawResponse
    }

    if (!lastAttempt || !lastResponse) return null
    return {
      attempt: lastAttempt,
      response: lastResponse,
      sourceSnapshotIds: [...combinedSources].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
      claimCount: maxClaims,
      maxSupportsPerClaim: maxSupports,
    }
  }

  const verifiedIndependent = await verifyBasis(ladderRecord.independentBasis)
  if (!verifiedIndependent) {
    const lastEntryAttemptId = ladderRecord.independentBasis[ladderRecord.independentBasis.length - 1]!.attemptId
    return {
      kind: 'record',
      record: {
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: effectiveLadderRevision,
        state: ladderRecord.rung,
        readinessAttemptId: lastEntryAttemptId,
        lastAttemptId: lastEntryAttemptId,
        reviewDue: false,
        proof: null,
      },
      state: ladderRecord.rung,
      proofAvailability: 'unavailable',
      proofRevision: null,
      lastPerformanceAt: fallbackPerformanceAt,
    }
  }

  const verifiedRetained = ladderRecord.rung === 'retained'
    ? await verifyBasis(ladderRecord.retainedBasis)
    : null
  const effectiveState: 'independent' | 'retained' = verifiedRetained ? 'retained' : 'independent'
  const chosen = verifiedRetained ?? verifiedIndependent
  const proofAttempt = chosen.attempt
  const scopedResponse = chosen.response

  const serverScored = typeof proofAttempt.serverScorePercent === 'number'
    && Number.isFinite(proofAttempt.serverScorePercent)
  const scorePercent = serverScored
    ? Math.max(0, Math.min(100, Math.floor(proofAttempt.serverScorePercent!)))
    : 0
  const scorerPinned = typeof proofAttempt.scorerVersion === 'string' && proofAttempt.scorerVersion.trim().length > 0

  let rubricPinned = false
  let passingScorePercent: number = LEARN_V2_MASTERY_THRESHOLD
  if (proofAttempt.rubricSnapshot !== undefined) {
    const parsedRubric = parseLadderRubricSnapshotJson(proofAttempt.rubricSnapshot)
    if (
      parsedRubric
      && (proofAttempt.rubricVersion === undefined || proofAttempt.rubricVersion === parsedRubric.version)
    ) {
      rubricPinned = true
      passingScorePercent = parsedRubric.passingScorePercent
    }
  }
  else if (
    (scopedResponse.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
      || scopedResponse.assessmentContractVersion === 'learn-v2.assessment.v1')
    && typeof scopedResponse.assessmentContractDigest === 'string'
    && scopedResponse.assessmentContractDigest.trim().length > 0
    && proofAttempt.assessmentPins !== undefined
  ) {
    rubricPinned = true
    passingScorePercent = LEARN_V2_MASTERY_THRESHOLD
  }

  const attemptKind = proofAttempt.kind === 'retained_transfer'
    ? 'retained_transfer' as const
    : 'independent_application' as const

  const proof: Proof = {
    attemptId: proofAttempt._id,
    blueprintRevisionId: proofAttempt.blueprintRevisionId ?? args.blueprintRevisionId,
    objectiveId: proofAttempt.objectiveId,
    kind: attemptKind,
    scorePercent,
    passingScorePercent,
    assisted: false,
    serverScored,
    rubricPinned,
    scorerPinned,
    acceptedT0: true,
    contentEvidenceReady: true,
    evidenceAvailability: 'available',
    claimCount: chosen.claimCount,
    maxSupportsPerClaim: chosen.maxSupportsPerClaim,
    sourceSnapshotIds: chosen.sourceSnapshotIds,
    proofSource: 'readiness_pointer',
    proofRevision: effectiveLadderRevision,
    masteryAwarding: true,
  }

  return {
    kind: 'record',
    record: {
      objectiveId: ancestorId,
      blueprintRevisionId: args.blueprintRevisionId,
      recordRevision: effectiveLadderRevision,
      state: effectiveState,
      readinessAttemptId: proofAttempt._id,
      lastAttemptId: proofAttempt._id,
      reviewDue: false,
      proof,
    },
    state: effectiveState,
    proofAvailability: 'available',
    proofRevision: effectiveLadderRevision,
    lastPerformanceAt: proofAttempt.attemptedAt ?? fallbackPerformanceAt,
  }
}

// Sealed session attempts carry pins, not a copy of the rubric. Verify the committed
// receipt against its original binding, independently of today's routing switches.
async function verifiedV2ApplicationPass(
  ctx: DatabaseCtx,
  objective: Doc<'learnObjectives'> | undefined,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
  content: Doc<'sessionContent'>,
): Promise<boolean> {
  const contract = objective?.assessmentContract
  if (!contract || typeof contract === 'string' || contract.version !== LEARN_V2_ASSESSMENT_V2_VERSION
    || !('assessmentOpportunityId' in response) || response.contextPins.kind !== 'session'
    || response.assessmentPins.kind !== 'session_application' || response.scoringBinding.kind !== 'model'
    || response.assessmentPins.rubricVersion !== contract.version || response.assessmentContractVersion !== contract.version
    || response.assessmentPins.rubricDigest !== response.assessmentContractDigest
    || response.assessmentContractDigest !== await privacyDigest(contract)
    || !attempt.scoringExecutionId || attempt.assessmentOpportunityId !== response.assessmentOpportunityId
    || attempt.allEssentialCriteriaMet !== true || attempt.scorerVersion !== response.scoringBinding.scorerVersion
    || attempt.acceptedAt !== response.acceptedAt || attempt.requestFingerprint !== response.payloadDigest
    || attempt.rubricSnapshot !== undefined || (attempt.rubricVersion !== undefined && attempt.rubricVersion !== contract.version)
    || canonicalPrivacyJson(attempt.assistanceSnapshot) !== canonicalPrivacyJson(response.assistanceSnapshot)
    || canonicalPrivacyJson(attempt.validitySnapshot) !== canonicalPrivacyJson(response.validitySnapshot)) return false

  const pins = response.contextPins
  const [opportunity, execution] = await Promise.all([
    ctx.db.get(response.assessmentOpportunityId), ctx.db.get(attempt.scoringExecutionId),
  ])
  if (!opportunity || !execution || content.contentVersion !== 'learn-v2.session-content.v2'
    || content.studySessionId !== pins.studySessionId || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content._id !== attempt.sessionContentId || content.studySessionId !== attempt.studySessionId
    || content.studyPlanRevisionId !== attempt.studyPlanRevisionId || content.revision !== pins.contentRevision
    || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion
    || content.status !== 'published' || !content.assessmentRubricSnapshot || opportunity.phase !== 'scored_pass' || opportunity.purpose.kind !== attempt.kind
    || opportunity.scoringJobId !== execution.jobId || execution.committedAt !== attempt.scoreCommittedAt
    || execution.committedAt === undefined || execution.responseDigest !== response.payloadDigest
    || execution.assessmentOpportunityId !== opportunity._id || execution.verdict?.scorePercent !== attempt.serverScorePercent
    || canonicalPrivacyJson(opportunity.contextPins) !== canonicalPrivacyJson(pins)) return false

  const job = await ctx.db.get(execution.jobId)
  if (!job || job.status !== 'succeeded' || job.type !== 'sealed_response_scoring'
    || job.assessmentOpportunityId !== opportunity._id || job.submissionId !== response._id
    || job.learningVoidId !== response.learningVoidId || job.requestFingerprint !== response.payloadDigest) return false
  for (const row of [content, opportunity, response, execution, job]) {
    if (row.userId !== attempt.userId || row.blueprintRevisionId !== attempt.blueprintRevisionId
      || !sameStoredTeachingRef(row.teachingExecutionRef, attempt.teachingExecutionRef)) return false
  }
  if (content.objectiveId !== attempt.objectiveId) return false
  for (const row of [opportunity, execution]) {
    if (row.authoritativeAttemptId !== attempt._id || row.submissionId !== response._id
      || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
      || row.objectiveId !== attempt.objectiveId || row.learningVoidId !== response.learningVoidId
      || row.blueprintRecordRevision !== response.blueprintRecordRevision || row.depth !== response.depth
      || row.assessmentContractVersion !== contract.version || row.assessmentContractDigest !== response.assessmentContractDigest) return false
  }
  const binding = response.scoringBinding
  if ([attempt, opportunity, execution].some(row => canonicalPrivacyJson(row.assessmentPins) !== canonicalPrivacyJson(response.assessmentPins))
    || [attempt, opportunity, execution, job].some(row => canonicalPrivacyJson(row.scoringBinding) !== canonicalPrivacyJson(binding))) return false

  try {
    const rubric = validateLearnV2AssessmentContractV2(JSON.parse(content.assessmentRubricSnapshot), 'readiness')
    if (canonicalPrivacyJson(rubric) !== canonicalPrivacyJson(contract)) return false
    const { authoritativeAttemptId: _attempt, committedAt: _committed, ...receipt } = receiptFields(execution)
    if (!receipt.verdict || !attempt.criterionResultsJson || receipt.observedIdentity.status !== 'verified'
      || attempt.requestedScorerModel !== binding.requestedModel || attempt.returnedScorerModel !== receipt.observedIdentity.returnedScorerModel
      || receipt.verdict.verdictDigest !== await privacyDigest({
        criterionResults: receipt.verdict.criterionResults, misconceptionTags: receipt.verdict.misconceptionTags,
      })
      || canonicalPrivacyJson(JSON.parse(attempt.criterionResultsJson)) !== canonicalPrivacyJson(receipt.verdict.criterionResults)
      || !evaluateLearnV2AssessmentV2Pass({
        contract: rubric, scorePercent: receipt.verdict.scorePercent, criterionResults: receipt.verdict.criterionResults,
      }).passed) return false

    if (binding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
      if (job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH || job.scorerVersion !== binding.scorerVersion
        || !job.providerModel || !job.providerGuardModel || execution.scorerEpoch !== job.scorerEpoch
        || execution.scorerPrimaryModel !== job.providerModel || execution.scorerGuardModel !== job.providerGuardModel
        || attempt.scorerEpoch !== job.scorerEpoch || attempt.scorerModel !== job.providerModel
        || attempt.scorerGuardModel !== job.providerGuardModel || execution.allEssentialCriteriaMet !== true
        || !execution.guardResponseId?.trim() || attempt.guardResponseId !== execution.guardResponseId
        || job.guardResponseId !== execution.guardResponseId || job.providerResponseId !== receipt.observedIdentity.generationId
        || execution.guardResponseId === receipt.observedIdentity.generationId
        || attempt.scorerTieBreakerModel !== execution.scorerTieBreakerModel
        || attempt.tieBreakerResponseId !== execution.tieBreakerResponseId || job.tieBreakerResponseId !== execution.tieBreakerResponseId) return false
      if ((execution.scorerTieBreakerModel !== undefined || execution.tieBreakerResponseId !== undefined)
        && (!execution.tieBreakerResponseId?.trim() || !execution.scorerTieBreakerModel
          || execution.scorerTieBreakerModel !== job.providerTieBreakerModel
          || execution.tieBreakerResponseId === execution.guardResponseId
          || execution.tieBreakerResponseId === receipt.observedIdentity.generationId)) return false
      const sealed = await sealOpenWeightR5ScorerConfigurationForPair({
        epoch: job.scorerEpoch, scorerVersion: binding.scorerVersion, primaryModel: job.providerModel,
        guardModel: job.providerGuardModel, tieBreakerModel: job.providerTieBreakerModel ?? null,
      })
      return !!sealed && canonicalPrivacyJson(sealed.binding) === canonicalPrivacyJson(binding)
        && canonicalPrivacyJson(sealed.frozenConfiguration) === canonicalPrivacyJson(receipt.frozenConfiguration)
        && isLearnScoringReceiptCommittable(receipt, sealed.identityPolicy)
    }
    const { registry } = await getLearnMeasurementScorer(binding)
    await registry.verifySaved({ binding, frozenConfiguration: receipt.frozenConfiguration })
    return isLearnScoringReceiptCommittable(receipt, registry.identityPolicy)
  }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError
      || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
}
