import { z } from 'zod'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  evaluateLearnV2AssessmentV2Pass,
  validateLearnV2AssessmentContractV2,
  type LearnV2AssessmentContractV2,
} from '../../shared/learn-v2-blueprint'
import { LEARN_V2_MASTERY_THRESHOLD } from '../../shared/learn-v2-mastery'
import { LEARN_V2_MASTERY_LADDER_LIMITS } from '../../shared/learn-v2-mastery-ladder'
import { LEARN_MEASUREMENT_STORAGE_LIMITS as storageLimits } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnMeasurementItemPinsSchema, learnPrivateScoringPayloadSchema } from '../../shared/learn-v2-measurement'
import { LEARN_V2_PREREQUISITE_LIMITS, type LearnPrerequisiteReadinessInput } from '../../shared/learn-v2-prerequisites'
import { learnResponsePayloadSchema } from '../../shared/learn-v2-responses'
import type { BaselineMasteryScoringInput } from '../../server/utils/learn-v2-mastery-scorer'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './learnV2BackingSource'
import { readLearnV2ContentEvidence } from './learnV2ContentEvidenceReady'
import { getMasteryLadderStateForScope, isPhaseEMasteryLadderEpochRef } from './learnV2MasteryLadder'
import { isQualifyingReadinessAttempt } from './learnV2MasteryScope'
import { measurementItemReason } from './learnV2MeasurementChecks'
import { readMeasurementClaims, readMeasurementSupports } from './learnV2MeasurementEvidenceReads'
import { measurementLearnerResponse } from './learnV2MeasurementItemContract'
import { canonicalPrivacyJson, privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import { verifyCommittedLearnScoringReceipt } from './learnV2MeasurementScoring'
import { LearnInputValidationError, LearnScoringProtocolError } from '../../shared/learn-v2-errors'
import {
  OPEN_WEIGHT_R5_SCORER_VERSION,
  evaluateEssentialMasteryPass,
  toEssentialCriteriaSpecs,
} from '../../server/utils/learn-open-weight-scorer'

type DatabaseCtx = QueryCtx | MutationCtx
type ScopedResponse = Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }>
type Proof = NonNullable<LearnPrerequisiteReadinessInput['records'][number]['proof']>

export function isV2ApplicationProof(objective: Doc<'learnObjectives'> | undefined, attempt: Doc<'masteryAttempts'>, response: ScopedResponse | null) {
  const contract = objective?.assessmentContract
  const isSessionApplication = attempt.kind === 'independent_application'
    || attempt.kind === 'retained_transfer'
    || (response !== null && 'assessmentPins' in response && response.assessmentPins.kind === 'session_application')
    || attempt.assessmentPins?.kind === 'session_application'
  return isSessionApplication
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

const ladderContentRevisionPinSchema = z.strictObject({
  claimId: z.string().min(1),
  supportId: z.string().min(1),
  sourceExcerptId: z.string().min(1),
  sourceSnapshotId: z.string().min(1),
  sourceRevisionNumber: z.number().int().min(1),
  sourceRecordRevision: z.number().int().min(1),
  sourceRevision: z.string().nullable(),
  excerptLocator: z.string(),
  verifierVersion: z.string().min(1),
})

const MAX_LADDER_CONTENT_REVISION_PINS = LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
  * LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim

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

async function isLiveAcceptedSourceForLadder(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
): Promise<{ ok: true, source: Doc<'learnSourceSnapshots'>, identity: Doc<'learnSourceIdentities'> } | { ok: false }> {
  const source = await ctx.db.get(sourceSnapshotId)
  if (
    !source
    || source.userId !== userId
    || source.learningVoidId !== learningVoidId
    || source.evidencePurgedAt !== undefined
    || source.status !== 'user_accepted'
    || (source.effectiveStatus ?? source.status) !== 'user_accepted'
    || source.conflictStatus !== 'clear'
    || source.rightsStatus === 'prohibited'
  ) {
    return { ok: false }
  }
  const identity = await ctx.db.get(source.sourceIdentityId)
  if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId || identity.tombstonedAt !== undefined) {
    return { ok: false }
  }
  if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity)) {
    return { ok: false }
  }
  if (identity.origin === 'folder_document' || identity.folderDocumentId) {
    if (!identity.folderDocumentId) return { ok: false }
    const doc = await ctx.db.get(identity.folderDocumentId)
    if (
      !doc
      || doc.userId !== userId
      || doc.status !== 'success'
      || !documentMatchesSnapshot(doc, source)
      || !await getLiveFolder(ctx, userId, doc.folderId)
    ) {
      return { ok: false }
    }
  }
  if (!await sourceBodyAvailable(ctx, userId, source._id)) {
    return { ok: false }
  }
  return { ok: true, source, identity }
}

function isExcerptLiveForLadderSource(
  excerpt: Doc<'learnSourceExcerpts'>,
  source: Doc<'learnSourceSnapshots'>,
  identity: Doc<'learnSourceIdentities'>,
): boolean {
  if (excerpt.evidencePurgedAt !== undefined) return false
  const storedEvidence = source.rightsStatus === 'permitted'
    && excerpt.rightsStatus === 'permitted'
    && Boolean(excerpt.excerpt?.trim())
  const folderLocator = identity.origin === 'folder_document'
    && Boolean(identity.folderDocumentId)
    && source.rightsStatus !== 'prohibited'
    && excerpt.rightsStatus !== 'prohibited'
    && typeof source.contentHash === 'string'
    && Boolean(source.contentHash.trim())
    && typeof source.sourceRevision === 'string'
    && Boolean(source.sourceRevision.trim())
  return storedEvidence || folderLocator
}

function sameSnapshotIdSet(
  left: ReadonlySet<Id<'learnSourceSnapshots'>>,
  right: ReadonlySet<Id<'learnSourceSnapshots'>>,
): boolean {
  if (left.size !== right.size) return false
  for (const id of left) {
    if (!right.has(id)) return false
  }
  return true
}

function readSealedSupportManifestDigest(
  assessmentPins: Doc<'masteryAttempts'>['assessmentPins'] | Extract<Doc<'learnResponses'>, { assessmentPins: unknown }>['assessmentPins'] | undefined,
): string | undefined {
  if (!assessmentPins) return undefined
  return assessmentPins.kind === 'measurement'
    ? assessmentPins.itemPins.supportManifestDigest
    : assessmentPins.supportManifestDigest
}

async function inspectLadderNonV2Evidence(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
  expectedTeachingExecutionRef?: LearnTeachingExecutionRef,
): Promise<{
  acceptedT0: boolean
  contentEvidenceReady: boolean
  evidenceAvailability: 'available' | 'unavailable'
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}> {
  const unavailable = {
    acceptedT0: false,
    contentEvidenceReady: false,
    evidenceAvailability: 'unavailable' as const,
    claimCount: 0,
    maxSupportsPerClaim: 0,
    sourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
  }
  const limit = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
  let claimCount = 0
  let maxSupportsPerClaim = 0
  const combinedSourceIds = new Set<Id<'learnSourceSnapshots'>>()

  // 1. Verify exact contentRevisionPinsJson when present.
  const pinSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  if (attempt.contentRevisionPinsJson !== undefined) {
    let rawPins: unknown
    try {
      rawPins = JSON.parse(attempt.contentRevisionPinsJson)
    }
    catch {
      return unavailable
    }
    if (!Array.isArray(rawPins) || rawPins.length === 0 || rawPins.length > MAX_LADDER_CONTENT_REVISION_PINS) {
      return unavailable
    }
    const parsedPins: Array<z.infer<typeof ladderContentRevisionPinSchema>> = []
    const supportsByClaim = new Map<string, Set<string>>()
    for (const rawPin of rawPins) {
      const checked = ladderContentRevisionPinSchema.safeParse(rawPin)
      if (!checked.success) return unavailable
      parsedPins.push(checked.data)
      const set = supportsByClaim.get(checked.data.claimId) ?? new Set<string>()
      set.add(checked.data.supportId)
      supportsByClaim.set(checked.data.claimId, set)
    }
    claimCount = Math.max(claimCount, supportsByClaim.size)
    for (const set of supportsByClaim.values()) {
      maxSupportsPerClaim = Math.max(maxSupportsPerClaim, set.size)
    }
    if (
      claimCount > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
      || maxSupportsPerClaim > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim
    ) {
      return unavailable
    }
    let pinnedContent: Doc<'sessionContent'> | null = null
    if (attempt.sessionContentId !== undefined) {
      pinnedContent = await ctx.db.get(attempt.sessionContentId)
      if (
        !pinnedContent
        || pinnedContent.userId !== userId
        || pinnedContent.status !== 'published'
        || !sameStoredTeachingRef(pinnedContent.teachingExecutionRef, expectedTeachingExecutionRef)
        || (pinnedContent.blueprintRevisionId !== undefined && pinnedContent.blueprintRevisionId !== blueprintRevisionId)
        || (pinnedContent.objectiveId !== undefined && pinnedContent.objectiveId !== objectiveId)
        || (attempt.contentRevision !== undefined && pinnedContent.revision !== attempt.contentRevision)
      ) {
        return unavailable
      }
    }
    for (const pin of parsedPins) {
      const claimId = ctx.db.normalizeId('sessionContentClaims', pin.claimId)
      const supportId = ctx.db.normalizeId('learnClaimSupports', pin.supportId)
      const excerptId = ctx.db.normalizeId('learnSourceExcerpts', pin.sourceExcerptId)
      const sourceId = ctx.db.normalizeId('learnSourceSnapshots', pin.sourceSnapshotId)
      if (!claimId || !supportId || !excerptId || !sourceId) return unavailable
      const [claim, support, excerpt, live] = await Promise.all([
        ctx.db.get(claimId),
        ctx.db.get(supportId),
        ctx.db.get(excerptId),
        isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, sourceId),
      ])
      if (
        !claim || claim.userId !== userId || (pinnedContent && claim.sessionContentId !== pinnedContent._id)
        || !support || support.userId !== userId || support.sessionContentClaimId !== claim._id
        || support.sourceExcerptId !== excerptId
        || (support.sourceSnapshotId !== undefined && support.sourceSnapshotId !== sourceId)
        || support.entailment !== 'entailed' || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available' || support.verifierVersion !== pin.verifierVersion
        || (support.confidence ?? 0) < 0.8
        || !excerpt || excerpt.userId !== userId || excerpt.sourceSnapshotId !== sourceId
        || excerpt.locator !== pin.excerptLocator
        || !live.ok
        || live.source.revision !== pin.sourceRevisionNumber
        || (live.source.recordRevision ?? 1) !== pin.sourceRecordRevision
        || (live.source.sourceRevision ?? null) !== pin.sourceRevision
        || !isExcerptLiveForLadderSource(excerpt, live.source, live.identity)
      ) {
        return unavailable
      }
      pinSourceIds.add(sourceId)
      combinedSourceIds.add(sourceId)
      if (combinedSourceIds.size > limit) return unavailable
    }
  }

  const responseManifestDigest = 'assessmentPins' in response
    ? readSealedSupportManifestDigest(response.assessmentPins)
    : undefined
  const attemptManifestDigest = readSealedSupportManifestDigest(attempt.assessmentPins)
  if ('assessmentPins' in response) {
    if (
      attempt.assessmentPins === undefined
      || canonicalPrivacyJson(attempt.assessmentPins) !== canonicalPrivacyJson(response.assessmentPins)
      || responseManifestDigest === undefined
      || attemptManifestDigest === undefined
      || !responseManifestDigest.trim()
      || responseManifestDigest !== attemptManifestDigest
    ) {
      return unavailable
    }
  }
  else if (
    attemptManifestDigest !== undefined
    && !attemptManifestDigest.trim()
  ) {
    return unavailable
  }
  const expectedSupportManifestDigest = responseManifestDigest ?? attemptManifestDigest

  // 2. Verify canonical submission evidence links.
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
    .take(limit + 1)
  if (!links.length || links.length > limit) return unavailable

  const linkSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  const linkManifestDigests = new Set<string>()
  for (const link of links) {
    if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return unavailable
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      if (
        !dep.supportManifestDigest.trim()
        || (expectedSupportManifestDigest !== undefined && dep.supportManifestDigest !== expectedSupportManifestDigest)
      ) {
        return unavailable
      }
      linkManifestDigests.add(dep.supportManifestDigest)
      if (linkManifestDigests.size > 1) return unavailable
      const live = await isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, dep.sourceSnapshotId)
      if (
        !live.ok
        || live.source.revision !== dep.sourceSnapshotRevision
        || (live.source.recordRevision ?? 1) !== dep.sourceRecordRevision
      ) {
        return unavailable
      }
      linkSnapshotIds.add(live.source._id)
      combinedSourceIds.add(live.source._id)
      if (combinedSourceIds.size > limit) return unavailable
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
  if (linkSnapshotIds.size === 0) return unavailable
  if (attempt.contentRevisionPinsJson !== undefined && !sameSnapshotIdSet(linkSnapshotIds, pinSourceIds)) {
    return unavailable
  }

  // 3. Verify pinned sessionContent scope, revision, and live content evidence.
  const sessionContentId = attempt.sessionContentId
    ?? (response.contextPins.kind === 'session' ? response.contextPins.sessionContentId : undefined)
  if (
    attempt.sessionContentId !== undefined
    && response.contextPins.kind === 'session'
    && attempt.sessionContentId !== response.contextPins.sessionContentId
  ) {
    return unavailable
  }
  if (
    attempt.contentRevision !== undefined
    && response.contextPins.kind === 'session'
    && attempt.contentRevision !== response.contextPins.contentRevision
  ) {
    return unavailable
  }
  if (
    attempt.studySessionId !== undefined
    && response.contextPins.kind === 'session'
    && attempt.studySessionId !== response.contextPins.studySessionId
  ) {
    return unavailable
  }
  const responsePromptDigest = 'assessmentPins' in response && response.assessmentPins.kind !== 'measurement'
    ? response.assessmentPins.promptDigest
    : undefined
  const attemptPromptDigest = attempt.assessmentPins && attempt.assessmentPins.kind !== 'measurement'
    ? attempt.assessmentPins.promptDigest
    : undefined
  if (
    responsePromptDigest !== undefined
    && attemptPromptDigest !== undefined
    && responsePromptDigest !== attemptPromptDigest
  ) {
    return unavailable
  }
  const expectedPromptDigest = responsePromptDigest ?? attemptPromptDigest
  if (expectedPromptDigest !== undefined && !expectedPromptDigest.trim()) {
    return unavailable
  }
  if ('assessmentPins' in response && response.assessmentPins.kind === 'session_application' && sessionContentId === undefined) {
    return unavailable
  }

  let contentSourceIds: Set<Id<'learnSourceSnapshots'>> | null = null
  if (sessionContentId !== undefined) {
    const content = await ctx.db.get(sessionContentId)
    const expectedContentRevision = attempt.contentRevision
      ?? (response.contextPins.kind === 'session' ? response.contextPins.contentRevision : undefined)
    if (
      !content
      || content.userId !== userId
      || content.status !== 'published'
      || !sameStoredTeachingRef(content.teachingExecutionRef, expectedTeachingExecutionRef)
      || (content.blueprintRevisionId !== undefined && content.blueprintRevisionId !== blueprintRevisionId)
      || (content.objectiveId !== undefined && content.objectiveId !== objectiveId)
      || (expectedContentRevision !== undefined && content.revision !== expectedContentRevision)
      || (response.contextPins.kind === 'session' && content.studySessionId !== response.contextPins.studySessionId)
      || (response.contextPins.kind === 'session' && content.studyPlanRevisionId !== undefined && content.studyPlanRevisionId !== response.contextPins.studyPlanRevisionId)
      || (response.contextPins.kind === 'session' && content.inputDigest !== undefined && content.inputDigest !== response.contextPins.contentInputDigest)
      || (response.contextPins.kind === 'session' && content.generatorVersion !== undefined && content.generatorVersion !== response.contextPins.generatorVersion)
    ) {
      return unavailable
    }
    const isMeasurementPinned = ('assessmentPins' in response && response.assessmentPins.kind === 'measurement')
      || attempt.assessmentPins?.kind === 'measurement'
    if (isMeasurementPinned) return unavailable
    const contentManifestDigest = expectedSupportManifestDigest ?? [...linkManifestDigests][0]
    const evidence = await readLearnV2ContentEvidence(
      ctx,
      userId,
      content,
      learningVoidId,
      contentManifestDigest,
      true,
      expectedPromptDigest,
    )
    if (!evidence) return unavailable
    if (expectedPromptDigest !== undefined) {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
        .take(17)
      const prompts = blocks.filter(row => (row.kind === 'independent_application' || row.kind === 'transfer_challenge') && row.content)
      if (blocks.length > 16 || prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== expectedPromptDigest) {
        return unavailable
      }
    }
    claimCount = Math.max(claimCount, evidence.claimCount)
    maxSupportsPerClaim = Math.max(maxSupportsPerClaim, evidence.maxSupportsPerClaim)
    contentSourceIds = new Set<Id<'learnSourceSnapshots'>>()
    for (const id of evidence.sourceIds) {
      const live = await isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, id)
      if (!live.ok) return unavailable
      contentSourceIds.add(id)
      combinedSourceIds.add(id)
    }
    if (combinedSourceIds.size > limit) return unavailable
    if (!sameSnapshotIdSet(contentSourceIds, linkSnapshotIds)) return unavailable
    if (attempt.contentRevisionPinsJson !== undefined && !sameSnapshotIdSet(contentSourceIds, pinSourceIds)) {
      return unavailable
    }
  }

  // 4. Verify attempt.sourceSnapshotIdsJson pins against live accepted sources and link/pin/content sets.
  if (attempt.sourceSnapshotIdsJson !== undefined) {
    let parsedRaw: unknown
    try {
      parsedRaw = JSON.parse(attempt.sourceSnapshotIdsJson)
    }
    catch {
      return unavailable
    }
    if (!Array.isArray(parsedRaw) || parsedRaw.length === 0 || parsedRaw.length > limit) {
      return unavailable
    }
    const jsonSourceIds = new Set<Id<'learnSourceSnapshots'>>()
    for (const entry of parsedRaw) {
      if (typeof entry !== 'string') return unavailable
      const normalized = ctx.db.normalizeId('learnSourceSnapshots', entry)
      if (!normalized) return unavailable
      const live = await isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, normalized)
      if (!live.ok) return unavailable
      jsonSourceIds.add(normalized)
      combinedSourceIds.add(normalized)
    }
    if (attempt.contentRevisionPinsJson !== undefined && !sameSnapshotIdSet(jsonSourceIds, pinSourceIds)) {
      return unavailable
    }
    if (!sameSnapshotIdSet(jsonSourceIds, linkSnapshotIds)) {
      return unavailable
    }
    if (contentSourceIds !== null && !sameSnapshotIdSet(jsonSourceIds, contentSourceIds)) {
      return unavailable
    }
  }

  if (combinedSourceIds.size === 0 || combinedSourceIds.size > limit) return unavailable
  return {
    acceptedT0: true,
    contentEvidenceReady: true,
    evidenceAvailability: 'available',
    claimCount,
    maxSupportsPerClaim,
    sourceSnapshotIds: [...combinedSourceIds].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
  }
}

async function inspectLadderMeasurementEvidence(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
  isSourceExcerptInvalidated: (sourceExcerptId: Id<'learnSourceExcerpts'>) => Promise<boolean>,
  expectedTeachingExecutionRef?: LearnTeachingExecutionRef,
): Promise<{
  acceptedT0: boolean
  contentEvidenceReady: boolean
  evidenceAvailability: 'available' | 'unavailable'
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}> {
  const unavailable = {
    acceptedT0: false,
    contentEvidenceReady: false,
    evidenceAvailability: 'unavailable' as const,
    claimCount: 0,
    maxSupportsPerClaim: 0,
    sourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
  }
  if (
    !('assessmentOpportunityId' in response)
    || response.assessmentPins.kind !== 'measurement'
    || attempt.assessmentPins?.kind !== 'measurement'
    || canonicalPrivacyJson(attempt.assessmentPins) !== canonicalPrivacyJson(response.assessmentPins)
  ) {
    return unavailable
  }
  let itemPins: ReturnType<typeof learnMeasurementItemPinsSchema.parse>
  try {
    itemPins = learnMeasurementItemPinsSchema.parse(response.assessmentPins.itemPins)
  }
  catch {
    return unavailable
  }
  const [item, family, spec] = await Promise.all([
    ctx.db.get(itemPins.itemId),
    ctx.db.get(itemPins.familyId),
    ctx.db.get(itemPins.scoringSpecId),
  ])
  if (
    !item
    || !family
    || !spec
    || [item, family, spec].some(row =>
      row.learningVoidId !== learningVoidId
      || row.blueprintRevisionId !== blueprintRevisionId
      || row.objectiveId !== objectiveId
      || row.blueprintRecordRevision !== response.blueprintRecordRevision
      || row.assessmentContractVersion !== response.assessmentContractVersion
      || row.assessmentContractDigest !== response.assessmentContractDigest
      || row.depth !== response.depth)
  ) {
    return unavailable
  }
  const measurementSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  const reason = await measurementItemReason(
    ctx,
    userId,
    itemPins,
    {
      _id: response.assessmentOpportunityId,
      userId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      blueprintRecordRevision: response.blueprintRecordRevision,
      assessmentContractVersion: response.assessmentContractVersion,
      assessmentContractDigest: response.assessmentContractDigest,
      depth: response.depth,
      contextPins: response.contextPins,
      submissionId: response._id,
    },
    response.scoringBinding,
    {
      checkContents: true,
      checkDeliverySettings: false,
      sourceSnapshotIds: measurementSourceIds,
    },
  )
  const limit = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
  if (reason !== null || measurementSourceIds.size === 0 || measurementSourceIds.size > limit) {
    return unavailable
  }
  for (const sourceId of measurementSourceIds) {
    const live = await isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, sourceId)
    if (!live.ok) return unavailable
  }

  const claims = await readMeasurementClaims(ctx, userId, item._id, storageLimits.maxClaims)
  if (
    !claims.length
    || claims.length > storageLimits.maxClaims
    || claims.length > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
  ) {
    return unavailable
  }
  let maxSupportsPerClaim = 0
  for (const claim of claims) {
    const supports = await readMeasurementSupports(ctx, userId, claim._id, storageLimits.maxSupportsPerClaim)
    if (
      !supports.length
      || supports.length > storageLimits.maxSupportsPerClaim
      || supports.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim
    ) {
      return unavailable
    }
    maxSupportsPerClaim = Math.max(maxSupportsPerClaim, supports.length)
    for (const support of supports) {
      if (await isSourceExcerptInvalidated(support.sourceExcerptId)) {
        return unavailable
      }
    }
  }

  // Verify canonical submission evidence links match the live measurement support manifest & sources.
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
    .take(limit + 1)
  if (!links.length || links.length > limit) return unavailable
  const linkSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const link of links) {
    if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return unavailable
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      if (dep.supportManifestDigest !== itemPins.supportManifestDigest) return unavailable
      const live = await isLiveAcceptedSourceForLadder(ctx, userId, learningVoidId, dep.sourceSnapshotId)
      if (
        !live.ok
        || live.source.revision !== dep.sourceSnapshotRevision
        || (live.source.recordRevision ?? 1) !== dep.sourceRecordRevision
      ) {
        return unavailable
      }
      linkSnapshotIds.add(live.source._id)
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
  if (!sameSnapshotIdSet(linkSnapshotIds, measurementSourceIds)) return unavailable

  // Verify session scope pins when the measurement submission carries session context pins.
  if (
    attempt.sessionContentId !== undefined
    && response.contextPins.kind === 'session'
    && attempt.sessionContentId !== response.contextPins.sessionContentId
  ) {
    return unavailable
  }
  if (
    attempt.contentRevision !== undefined
    && response.contextPins.kind === 'session'
    && attempt.contentRevision !== response.contextPins.contentRevision
  ) {
    return unavailable
  }
  if (
    attempt.studySessionId !== undefined
    && response.contextPins.kind === 'session'
    && attempt.studySessionId !== response.contextPins.studySessionId
  ) {
    return unavailable
  }
  const sessionContentId = attempt.sessionContentId
    ?? (response.contextPins.kind === 'session' ? response.contextPins.sessionContentId : undefined)
  if (sessionContentId !== undefined) {
    const content = await ctx.db.get(sessionContentId)
    const expectedContentRevision = attempt.contentRevision
      ?? (response.contextPins.kind === 'session' ? response.contextPins.contentRevision : undefined)
    if (
      !content
      || content.userId !== userId
      || content.status !== 'published'
      || !sameStoredTeachingRef(content.teachingExecutionRef, expectedTeachingExecutionRef)
      || (content.blueprintRevisionId !== undefined && content.blueprintRevisionId !== blueprintRevisionId)
      || (content.objectiveId !== undefined && content.objectiveId !== objectiveId)
      || (expectedContentRevision !== undefined && content.revision !== expectedContentRevision)
      || (response.contextPins.kind === 'session' && content.studySessionId !== response.contextPins.studySessionId)
      || (response.contextPins.kind === 'session' && content.studyPlanRevisionId !== undefined && content.studyPlanRevisionId !== response.contextPins.studyPlanRevisionId)
      || (response.contextPins.kind === 'session' && content.inputDigest !== undefined && content.inputDigest !== response.contextPins.contentInputDigest)
      || (response.contextPins.kind === 'session' && content.generatorVersion !== undefined && content.generatorVersion !== response.contextPins.generatorVersion)
    ) {
      return unavailable
    }
  }

  // Verify attempt.sourceSnapshotIdsJson when present.
  if (attempt.sourceSnapshotIdsJson !== undefined) {
    let parsedRaw: unknown
    try {
      parsedRaw = JSON.parse(attempt.sourceSnapshotIdsJson)
    }
    catch {
      return unavailable
    }
    if (!Array.isArray(parsedRaw) || parsedRaw.length === 0 || parsedRaw.length > limit) {
      return unavailable
    }
    const jsonSourceIds = new Set<Id<'learnSourceSnapshots'>>()
    for (const entry of parsedRaw) {
      if (typeof entry !== 'string') return unavailable
      const normalized = ctx.db.normalizeId('learnSourceSnapshots', entry)
      if (!normalized) return unavailable
      jsonSourceIds.add(normalized)
    }
    if (!sameSnapshotIdSet(jsonSourceIds, measurementSourceIds)) {
      return unavailable
    }
  }

  return {
    acceptedT0: true,
    contentEvidenceReady: true,
    evidenceAvailability: 'available',
    claimCount: claims.length,
    maxSupportsPerClaim,
    sourceSnapshotIds: [...measurementSourceIds].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
  }
}

function parseLadderRubricSnapshotJson(raw: string):
  | { version: typeof LEARN_V2_ASSESSMENT_V2_VERSION, passingScorePercent: number, contract: LearnV2AssessmentContractV2 }
  | { version: 'learn-v2.assessment.v1', passingScorePercent: number, contract: null }
  | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (record.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
      const validated = validateLearnV2AssessmentContractV2(record, 'readiness')
      if (canonicalPrivacyJson(record) !== canonicalPrivacyJson(validated)) return null
      return { version: validated.version, passingScorePercent: validated.passingScorePercent, contract: validated }
    }
    if (record.version === 'learn-v2.assessment.v1' && record.passingScorePercent === LEARN_V2_MASTERY_THRESHOLD) {
      return { version: 'learn-v2.assessment.v1', passingScorePercent: LEARN_V2_MASTERY_THRESHOLD, contract: null }
    }
    return null
  }
  catch {
    return null
  }
}

function parseLadderCriterionResultsJson(raw: string): Array<{ key: string, awarded: boolean }> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const rows: Array<{ key: string, awarded: boolean }> = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const record = item as Record<string, unknown>
      if (typeof record.key !== 'string' || typeof record.awarded !== 'boolean') return null
      rows.push({ key: record.key, awarded: record.awarded })
    }
    return rows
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

  const effectiveLadderRevision = Math.max(1, ladderRecord.recordRevision)
  const [learningVoid, blueprint] = await Promise.all([
    ctx.db.get(args.learningVoidId),
    ctx.db.get(args.blueprintRevisionId),
  ])
  if (
    !learningVoid
    || !blueprint
    || !objective
    || learningVoid.userId !== userId
    || blueprint.userId !== userId
    || objective.userId !== userId
    || learningVoid.status === 'archived'
    || learningVoid.activeBlueprintRevisionId !== blueprint._id
    || blueprint.learningVoidId !== learningVoid._id
    || objective.blueprintRevisionId !== blueprint._id
    || !sameStoredTeachingRef(learningVoid.teachingExecutionRef, args.expectedTeachingExecutionRef)
    || !sameStoredTeachingRef(blueprint.teachingExecutionRef, args.expectedTeachingExecutionRef)
  ) {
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

  const verifyBasis = async (
    basis: Doc<'learnMasteryLadderRecords'>['independentBasis'],
    requiredStage: 'independent' | 'retained',
    independentAttainedAt?: number,
  ) => {
    if (basis.length < 3 || basis.length > 6) return null
    const seenCases = new Set<string>()
    const seenSubmissions = new Set<string>()
    const seenAttempts = new Set<string>()
    const combinedSources = new Set<Id<'learnSourceSnapshots'>>()
    let maxClaims = 0
    let maxSupports = 0
    let prevEntry: Doc<'learnMasteryLadderRecords'>['independentBasis'][number] | null = null
    let lastAttempt: Doc<'masteryAttempts'> | null = null
    let lastResponse: ScopedResponse | null = null
    let lastPassingScorePercent: number = LEARN_V2_MASTERY_THRESHOLD

    for (const entry of basis) {
      if (
        !Number.isFinite(entry.acceptedAtUtcMs)
        || !Number.isFinite(entry.scoreCommittedAtUtcMs)
        || !Number.isSafeInteger(entry.sequence)
        || entry.scoreCommittedAtUtcMs < entry.acceptedAtUtcMs
      ) {
        return null
      }
      if (
        prevEntry !== null
        && (entry.acceptedAtUtcMs < prevEntry.acceptedAtUtcMs
          || (entry.acceptedAtUtcMs === prevEntry.acceptedAtUtcMs && entry.sequence <= prevEntry.sequence))
      ) {
        return null
      }
      if (
        seenCases.has(String(entry.caseId))
        || seenSubmissions.has(String(entry.submissionId))
        || seenAttempts.has(String(entry.attemptId))
      ) {
        return null
      }
      seenCases.add(String(entry.caseId))
      seenSubmissions.add(String(entry.submissionId))
      seenAttempts.add(String(entry.attemptId))
      prevEntry = entry

      const [submissionInvalidated, caseInvalidated, caseRow, attempt, rawResponse] = await Promise.all([
        isSubmissionInvalidated(entry.submissionId),
        isCaseInvalidated(entry.caseId),
        ctx.db.get(entry.caseId),
        ctx.db.get(entry.attemptId),
        ctx.db.get(entry.submissionId),
      ])
      if (submissionInvalidated || caseInvalidated) return null
      if (!caseRow || caseRow.userId !== userId) {
        return null
      }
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
        (attempt.kind !== 'independent_application' && attempt.kind !== 'retained_transfer')
        || (requiredStage === 'retained' && attempt.kind !== 'retained_transfer')
        || !isQualifyingReadinessAttempt(attempt)
        || typeof attempt.scorerVersion !== 'string'
        || !attempt.scorerVersion.trim()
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
        || rawResponse.blueprintRecordRevision !== blueprint.recordRevision
        || (objective.depth !== undefined && rawResponse.depth !== objective.depth)
        || !sameStoredTeachingRef(rawResponse.teachingExecutionRef, args.expectedTeachingExecutionRef)
        || rawResponse.evidenceStatus !== 'available'
        || rawResponse.invalidatedAt !== undefined
        || rawResponse.bodyAvailability === 'purged'
        || rawResponse.currentEligibility !== 'eligible'
        || rawResponse.assistanceSnapshot.state !== 'unassisted'
        || rawResponse.validitySnapshot.status !== 'valid'
        || rawResponse.validitySnapshot.masteryEligible !== true
        || rawResponse.acceptedAt !== entry.acceptedAtUtcMs
        || (attempt.acceptedAt !== undefined && attempt.acceptedAt !== rawResponse.acceptedAt)
        || (attempt.scoreCommittedAt !== undefined
          ? attempt.scoreCommittedAt !== entry.scoreCommittedAtUtcMs
          : entry.scoreCommittedAtUtcMs !== rawResponse.acceptedAt)
        || attempt.requestFingerprint !== rawResponse.payloadDigest
        || (attempt.assistanceSnapshot !== undefined
          && canonicalPrivacyJson(attempt.assistanceSnapshot) !== canonicalPrivacyJson(rawResponse.assistanceSnapshot))
        || (attempt.validitySnapshot !== undefined
          && canonicalPrivacyJson(attempt.validitySnapshot) !== canonicalPrivacyJson(rawResponse.validitySnapshot))
        || attempt.usedHint === true
        || attempt.usedReveal === true
      ) {
        return null
      }
      if (attempt.assessmentOpportunityId !== undefined && !('assessmentOpportunityId' in rawResponse)) {
        return null
      }
      const responseOpportunity = 'assessmentOpportunityId' in rawResponse
        ? await ctx.db.get(rawResponse.assessmentOpportunityId)
        : null
      if ('assessmentOpportunityId' in rawResponse) {
        if (
          !responseOpportunity
          || responseOpportunity.userId !== userId
          || (attempt.assessmentOpportunityId !== undefined
            && attempt.assessmentOpportunityId !== responseOpportunity._id)
          || responseOpportunity.evidenceStatus !== 'available'
          || responseOpportunity.invalidatedAt !== undefined
          || responseOpportunity.phase !== 'scored_pass'
          || (responseOpportunity.purpose.kind !== 'independent_application'
            && responseOpportunity.purpose.kind !== 'retained_transfer')
          || (requiredStage === 'retained' && responseOpportunity.purpose.kind !== 'retained_transfer')
          || responseOpportunity.submissionId !== rawResponse._id
          || responseOpportunity.authoritativeAttemptId !== attempt._id
          || responseOpportunity.learningVoidId !== args.learningVoidId
          || responseOpportunity.blueprintRevisionId !== args.blueprintRevisionId
          || responseOpportunity.objectiveId !== ancestorId
          || responseOpportunity.blueprintRecordRevision !== rawResponse.blueprintRecordRevision
          || responseOpportunity.depth !== rawResponse.depth
          || responseOpportunity.assessmentContractVersion !== rawResponse.assessmentContractVersion
          || responseOpportunity.assessmentContractDigest !== rawResponse.assessmentContractDigest
          || canonicalPrivacyJson(responseOpportunity.assessmentPins) !== canonicalPrivacyJson(rawResponse.assessmentPins)
          || canonicalPrivacyJson(responseOpportunity.scoringBinding) !== canonicalPrivacyJson(rawResponse.scoringBinding)
          || canonicalPrivacyJson(responseOpportunity.contextPins) !== canonicalPrivacyJson(rawResponse.contextPins)
          || !sameStoredTeachingRef(responseOpportunity.teachingExecutionRef, args.expectedTeachingExecutionRef)
        ) {
          return null
        }
      }
      if ('assessmentPins' in rawResponse) {
        if (rawResponse.assessmentPins.kind === 'session_application') {
          if (
            rawResponse.assessmentPins.caseId !== entry.caseId
            || caseRow.usageClass === 'measurement_reserved'
            || caseRow.reservedAt !== undefined
          ) {
            return null
          }
        }
        else if (rawResponse.assessmentPins.kind === 'measurement') {
          if (rawResponse.assessmentPins.itemPins.caseId !== entry.caseId) {
            return null
          }
        }
        else {
          return null
        }
      }
      if (attempt.assessmentPins !== undefined) {
        if (attempt.assessmentPins.kind === 'session_application' && attempt.assessmentPins.caseId !== entry.caseId) {
          return null
        }
        if (attempt.assessmentPins.kind === 'measurement' && attempt.assessmentPins.itemPins.caseId !== entry.caseId) {
          return null
        }
        if (attempt.assessmentPins.kind === 'calibration') {
          return null
        }
      }

      // Every basis entry must have a pinned rubric and meet its passing threshold
      // (including exact essential-criterion reevaluation for pinned v2 rubrics).
      let entryPassingScorePercent: number = LEARN_V2_MASTERY_THRESHOLD
      let entryRubricPinned = false
      let entryV2Contract: LearnV2AssessmentContractV2 | null = null
      if (attempt.rubricSnapshot !== undefined) {
        const parsedRubric = parseLadderRubricSnapshotJson(attempt.rubricSnapshot)
        if (
          parsedRubric
          && (attempt.rubricVersion === undefined || attempt.rubricVersion === parsedRubric.version)
        ) {
          if (parsedRubric.contract !== null) {
            const snapshotDigest = await privacyDigest(parsedRubric.contract)
            const responseRubricDigest = 'assessmentPins' in rawResponse && rawResponse.assessmentPins.kind === 'session_application'
              ? rawResponse.assessmentPins.rubricDigest
              : undefined
            const attemptRubricDigest = attempt.assessmentPins?.kind === 'session_application'
              ? attempt.assessmentPins.rubricDigest
              : undefined
            const expectedRubricDigest = responseRubricDigest ?? rawResponse.assessmentContractDigest
            const responseRubricVersion = 'assessmentPins' in rawResponse && rawResponse.assessmentPins.kind === 'session_application'
              ? rawResponse.assessmentPins.rubricVersion
              : undefined
            const attemptRubricVersion = attempt.assessmentPins?.kind === 'session_application'
              ? attempt.assessmentPins.rubricVersion
              : undefined
            if (
              !expectedRubricDigest?.trim()
              || snapshotDigest !== expectedRubricDigest
              || (responseRubricDigest !== undefined && responseRubricDigest !== rawResponse.assessmentContractDigest)
              || (attemptRubricDigest !== undefined && attemptRubricDigest !== snapshotDigest)
              || rawResponse.assessmentContractVersion !== parsedRubric.version
              || (responseRubricVersion !== undefined && responseRubricVersion !== parsedRubric.version)
              || (attemptRubricVersion !== undefined && attemptRubricVersion !== parsedRubric.version)
            ) {
              return null
            }
          }
          entryRubricPinned = true
          entryPassingScorePercent = parsedRubric.passingScorePercent
          entryV2Contract = parsedRubric.contract
        }
      }
      else if (
        (rawResponse.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
          || rawResponse.assessmentContractVersion === 'learn-v2.assessment.v1')
        && typeof rawResponse.assessmentContractDigest === 'string'
        && rawResponse.assessmentContractDigest.trim().length > 0
        && attempt.assessmentPins !== undefined
      ) {
        entryRubricPinned = true
        entryPassingScorePercent = LEARN_V2_MASTERY_THRESHOLD
        if (rawResponse.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) {
          const objContract = objective?.assessmentContract
          if (objContract && typeof objContract !== 'string' && objContract.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
            try {
              const validated = validateLearnV2AssessmentContractV2(objContract, 'readiness')
              if (await privacyDigest(validated) === rawResponse.assessmentContractDigest) {
                entryV2Contract = validated
                entryPassingScorePercent = validated.passingScorePercent
              }
            }
            catch {
              return null
            }
          }
        }
      }
      if (
        !entryRubricPinned
        || typeof attempt.serverScorePercent !== 'number'
        || !Number.isFinite(attempt.serverScorePercent)
        || attempt.serverScorePercent < entryPassingScorePercent
        || attempt.allEssentialCriteriaMet === false
      ) {
        return null
      }
      if (
        'scoringBinding' in rawResponse
        && attempt.scoringBinding !== undefined
        && canonicalPrivacyJson(attempt.scoringBinding) !== canonicalPrivacyJson(rawResponse.scoringBinding)
      ) {
        return null
      }
      if (
        'assessmentPins' in rawResponse
        && (
          attempt.assessmentPins === undefined
          || canonicalPrivacyJson(attempt.assessmentPins) !== canonicalPrivacyJson(rawResponse.assessmentPins)
        )
      ) {
        return null
      }
      const hasDeterministicBinding = ('scoringBinding' in rawResponse && rawResponse.scoringBinding.kind === 'deterministic')
        || attempt.scoringBinding?.kind === 'deterministic'
      const isMeasurementEntry = ('assessmentPins' in rawResponse && rawResponse.assessmentPins.kind === 'measurement')
        || attempt.assessmentPins?.kind === 'measurement'

      let verifiedDeterministicReceipt = false
      if (hasDeterministicBinding || isMeasurementEntry) {
        if (
          !('assessmentOpportunityId' in rawResponse)
          || rawResponse.assessmentPins.kind !== 'measurement'
          || attempt.assessmentPins?.kind !== 'measurement'
          || canonicalPrivacyJson(attempt.assessmentPins) !== canonicalPrivacyJson(rawResponse.assessmentPins)
          || !attempt.scoringBinding
          || canonicalPrivacyJson(attempt.scoringBinding) !== canonicalPrivacyJson(rawResponse.scoringBinding)
          || attempt.rubricSnapshot !== undefined
          || attempt.scoringExecutionId === undefined
          || attempt.assessmentOpportunityId !== rawResponse.assessmentOpportunityId
          || attempt.requestFingerprint !== rawResponse.payloadDigest
        ) {
          return null
        }
        if (hasDeterministicBinding && rawResponse.scoringBinding.kind !== 'deterministic') {
          return null
        }
        const opportunity = responseOpportunity
        const [execution, spec, body] = await Promise.all([
          ctx.db.get(attempt.scoringExecutionId),
          ctx.db.get(rawResponse.assessmentPins.itemPins.scoringSpecId),
          ctx.db.query('learnResponseBodies')
            .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', rawResponse._id))
            .unique(),
        ])
        const job = execution ? await ctx.db.get(execution.jobId) : null
        if (
          !opportunity
          || !execution
          || !job
          || !spec
          || opportunity.userId !== userId
          || opportunity.phase !== 'scored_pass'
          || !sameStoredTeachingRef(opportunity.teachingExecutionRef, args.expectedTeachingExecutionRef)
          || !sameStoredTeachingRef(execution.teachingExecutionRef, args.expectedTeachingExecutionRef)
          || !sameStoredTeachingRef(job.teachingExecutionRef, args.expectedTeachingExecutionRef)
          || spec.userId !== userId
          || spec.learningVoidId !== args.learningVoidId
          || spec.blueprintRevisionId !== args.blueprintRevisionId
          || spec.objectiveId !== ancestorId
          || spec.blueprintRecordRevision !== rawResponse.blueprintRecordRevision
          || spec.assessmentContractVersion !== rawResponse.assessmentContractVersion
          || spec.assessmentContractDigest !== rawResponse.assessmentContractDigest
          || spec.depth !== rawResponse.depth
          || spec.evidenceStatus !== 'available'
          || spec.invalidatedAt !== undefined
          || spec.itemId !== rawResponse.assessmentPins.itemPins.itemId
          || spec.revision !== rawResponse.assessmentPins.itemPins.scoringSpecRevision
          || spec.digest !== rawResponse.assessmentPins.itemPins.scoringSpecDigest
          || await privacyDigest({
            payload: spec.payload,
            referenceSolution: spec.referenceSolution,
            derivation: spec.derivation,
            scoringBinding: spec.scoringBinding,
          }) !== rawResponse.assessmentPins.itemPins.scoringSpecDigest
        ) {
          return null
        }
        let parsedSpec: ReturnType<typeof learnPrivateScoringPayloadSchema.parse>
        let parsedBodyPayload: ReturnType<typeof learnResponsePayloadSchema.parse> | null = null
        try {
          parsedSpec = learnPrivateScoringPayloadSchema.parse(spec.payload)
          if (body !== null) {
            if (
              body.payloadDigest !== rawResponse.payloadDigest
              || await privacyDigest(body.payload) !== rawResponse.payloadDigest
            ) {
              return null
            }
            parsedBodyPayload = learnResponsePayloadSchema.parse(body.payload)
          }
        }
        catch {
          return null
        }
        if (rawResponse.scoringBinding.kind === 'deterministic') {
          const verifiedDeterministic = await verifyCommittedLearnScoringReceipt({
            attempt,
            execution,
            job,
            binding: rawResponse.scoringBinding,
            response: rawResponse,
            opportunity,
            deterministic: {
              scoringSpec: parsedSpec,
              payload: parsedBodyPayload,
              responseDigest: rawResponse.payloadDigest,
            },
          })
          if (!verifiedDeterministic) return null
          verifiedDeterministicReceipt = true
        }
        else {
          const verifiedMeasurementModel = await verifyCommittedLearnScoringReceipt({
            attempt,
            execution,
            job,
            binding: rawResponse.scoringBinding,
            response: rawResponse,
            opportunity,
            modelRequest: {
              scoringSpec: parsedSpec,
              rubricSnapshot: entryV2Contract ? JSON.stringify(entryV2Contract) : undefined,
            },
          })
          if (!verifiedMeasurementModel) return null
        }
      }

      const expectsV2EssentialCheck = !verifiedDeterministicReceipt && (
        entryV2Contract !== null
        || attempt.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || rawResponse.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || ('assessmentPins' in rawResponse && rawResponse.assessmentPins.kind === 'session_application'
          && rawResponse.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
        || (attempt.assessmentPins?.kind === 'session_application'
          && attempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
      )
      if (expectsV2EssentialCheck) {
        if (!entryV2Contract || typeof attempt.criterionResultsJson !== 'string') return null
        const parsedCriterionResults = parseLadderCriterionResultsJson(attempt.criterionResultsJson)
        if (!parsedCriterionResults) return null
        try {
          const specs = toEssentialCriteriaSpecs(entryV2Contract)
          if (!specs.some(spec => spec.essential === true)) return null
          const essentialEval = evaluateEssentialMasteryPass(specs, parsedCriterionResults, entryPassingScorePercent)
          if (
            !essentialEval.passed
            || !essentialEval.allEssentialCriteriaMet
            || essentialEval.scorePercent !== attempt.serverScorePercent
            || (attempt.allEssentialCriteriaMet !== undefined
              && attempt.allEssentialCriteriaMet !== essentialEval.allEssentialCriteriaMet)
          ) {
            return null
          }
        }
        catch {
          return null
        }
      }

      // Historical ladder entries stored a rubric on the attempt and used v1 lesson content.
      // A missing execution alone must never downgrade a sealed v2 application to that path.
      const historicalLadder = attempt.rubricSnapshot !== undefined && !attempt.scoringExecutionId
        && attempt.sessionContentId !== undefined && rawResponse.contextPins.kind === 'session'
        && rawResponse.contextPins.sessionContentId === attempt.sessionContentId
        && (await ctx.db.get(attempt.sessionContentId))?.contentVersion === 'learn-v2.session-content.v1'
      if (!isMeasurementEntry && (historicalLadder || !isV2ApplicationProof(objective, attempt, rawResponse))) {
        const body = await ctx.db.query('learnResponseBodies')
          .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', rawResponse._id))
          .unique()
        if (body !== null && (body.payloadDigest !== rawResponse.payloadDigest || await privacyDigest(body.payload) !== rawResponse.payloadDigest)) {
          return null
        }
      }
      const evidence = isMeasurementEntry
        ? await inspectLadderMeasurementEvidence(
            ctx,
            userId,
            args.learningVoidId,
            args.blueprintRevisionId,
            ancestorId,
            attempt,
            rawResponse,
            isSourceExcerptInvalidated,
            args.expectedTeachingExecutionRef,
          )
        : !historicalLadder && isV2ApplicationProof(objective, attempt, rawResponse)
            ? await readBoundV2ApplicationProof(ctx, args, objective, attempt, rawResponse, 'readiness_pointer', {
                ladderRecordRevision: effectiveLadderRevision,
              })
            : await inspectLadderNonV2Evidence(
                ctx,
                userId,
                args.learningVoidId,
                args.blueprintRevisionId,
                ancestorId,
                attempt,
                rawResponse,
                args.expectedTeachingExecutionRef,
              )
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
      lastPassingScorePercent = entryPassingScorePercent
    }

    if (!lastAttempt || !lastResponse) return null
    if (requiredStage === 'independent') {
      if (basis[2]!.acceptedAtUtcMs - basis[1]!.acceptedAtUtcMs < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs) {
        return null
      }
      if (
        ladderRecord.independentAttainedAtUtcMs !== undefined
        && ladderRecord.independentAttainedAtUtcMs !== basis[basis.length - 1]!.acceptedAtUtcMs
      ) {
        return null
      }
    }
    else {
      if (
        independentAttainedAt === undefined
        || basis[0]!.acceptedAtUtcMs - independentAttainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        || basis[1]!.acceptedAtUtcMs - basis[0]!.acceptedAtUtcMs < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        || basis[2]!.acceptedAtUtcMs - basis[1]!.acceptedAtUtcMs < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        || basis[2]!.acceptedAtUtcMs - basis[0]!.acceptedAtUtcMs < LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs
        || (ladderRecord.retainedAttainedAtUtcMs !== undefined
          && ladderRecord.retainedAttainedAtUtcMs !== basis[basis.length - 1]!.acceptedAtUtcMs)
      ) {
        return null
      }
    }
    return {
      attempt: lastAttempt,
      response: lastResponse,
      passingScorePercent: lastPassingScorePercent,
      sourceSnapshotIds: [...combinedSources].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
      claimCount: maxClaims,
      maxSupportsPerClaim: maxSupports,
    }
  }

  const verifiedIndependent = await verifyBasis(ladderRecord.independentBasis, 'independent')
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
    ? await verifyBasis(
        ladderRecord.retainedBasis,
        'retained',
        ladderRecord.independentBasis[ladderRecord.independentBasis.length - 1]!.acceptedAtUtcMs,
      )
    : null
  const effectiveState: 'independent' | 'retained' = verifiedRetained ? 'retained' : 'independent'
  const chosen = verifiedRetained ?? verifiedIndependent
  const proofAttempt = chosen.attempt

  const scorePercent = Math.max(0, Math.min(100, Math.floor(proofAttempt.serverScorePercent!)))
  const passingScorePercent = chosen.passingScorePercent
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
    serverScored: true,
    rubricPinned: true,
    scorerPinned: true,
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
    if (!execution.verdict || !attempt.criterionResultsJson
      || (binding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION && execution.allEssentialCriteriaMet !== true)
      || canonicalPrivacyJson(JSON.parse(attempt.criterionResultsJson)) !== canonicalPrivacyJson(execution.verdict.criterionResults)
      || !evaluateLearnV2AssessmentV2Pass({
        contract: rubric, scorePercent: execution.verdict.scorePercent, criterionResults: execution.verdict.criterionResults,
      }).passed) return false

    let scoringInput: BaselineMasteryScoringInput | undefined
    const body = await ctx.db.query('learnResponseBodies')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', response.userId).eq('submissionId', response._id))
      .unique()
    if (body !== null) {
      if (
        body.payloadDigest !== response.payloadDigest
        || await privacyDigest(body.payload) !== response.payloadDigest
      ) {
        return false
      }
      const parsedBody = learnResponsePayloadSchema.parse(body.payload)
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', response.userId).eq('sessionContentId', content._id))
        .take(17)
      const prompts = blocks.filter(row => (row.kind === 'independent_application' || row.kind === 'transfer_challenge') && row.content)
      if (blocks.length > 16 || prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== response.assessmentPins.promptDigest) {
        return false
      }
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', response.userId).eq('sessionContentId', content._id))
        .take(storageLimits.maxClaims + 1)
      if (!claims.length || claims.length > storageLimits.maxClaims) return false
      const evidence: BaselineMasteryScoringInput['evidence'] = []
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', response.userId).eq('sessionContentClaimId', claim._id))
          .take(storageLimits.maxSupportsPerClaim + 1)
        if (!supports.length || supports.length > storageLimits.maxSupportsPerClaim) return false
        for (const support of supports) {
          const excerpt = await ctx.db.get(support.sourceExcerptId)
          if (
            support.entailment !== 'entailed'
            || support.conflictStatus !== 'clear'
            || support.evidenceStatus !== 'evidence_available'
            || !excerpt?.excerpt
            || excerpt.userId !== response.userId
            || excerpt.evidencePurgedAt !== undefined
          ) {
            return false
          }
          evidence.push({ alias: `S${evidence.length + 1}`, claim: claim.claim, excerpt: excerpt.excerpt })
        }
      }
      scoringInput = {
        rubric,
        challenge: prompts[0]!.content!,
        evidence,
        learnerResponse: measurementLearnerResponse(parsedBody),
      }
    }

    return await verifyCommittedLearnScoringReceipt({
      attempt,
      execution,
      job,
      binding,
      response,
      opportunity,
      modelRequest: {
        scoringInput,
        rubricSnapshot: content.assessmentRubricSnapshot,
      },
    })
  }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError
      || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
}
