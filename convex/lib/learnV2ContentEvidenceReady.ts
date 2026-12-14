import { LEARN_RICH_CONTENT_VERSION, validateLearnRichContent, type LearnRichContentBody } from '../../shared/learn-rich-content'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../../shared/learn-v2-blueprint'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_OBSOLETE_GENERATED_KINDS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  hasExactServerIssuedLearnV2SurfaceIds,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
  type LearnV2ProseRange,
  type LearnV2T1Attribution,
  type LearnV2TeachingSurfaceV2,
} from '../../shared/learn-v2-session-content'
import { getLiveFolder } from './folderAncestry'
import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { readLearnAuthorityRows, requireLearnAuthorityReadRoom } from './learnV2AuthorityReads'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import {
  areContentManifestPublicSourcesLive,
  hasStoredDownstreamLessonProvenance,
  isDownstreamPublicSourceWithdrawn,
  isOwnerDownstreamAuditPending,
  isVoidDownstreamAuditPending,
} from './learnPhaseGDownstreamAuthority'
import { observedLearnOwner } from './learnV2Access'
import { hasStoredPublicSourceProvenance } from './learnPhaseGSourceAuthority'

const CARRY_EVIDENCE_BYTES = 512 * 1024
const OBSOLETE_V2_BLOCK_KINDS = new Set<string>(LEARN_V2_OBSOLETE_GENERATED_KINDS)

export function hasLearnV2VerificationPins(
  content: Pick<Doc<'sessionContent'>, 'contentVersion' | 'verificationReceipt' | 'surfaceManifestDigest' | 'verifierRequestDigest'>,
): boolean {
  return content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
    && (content.verificationReceipt !== undefined
      || content.surfaceManifestDigest !== undefined
      || content.verifierRequestDigest !== undefined)
}

export async function computeLearnV2SupportManifestDigest(
  content: Pick<Doc<'sessionContent'>, 'contentVersion' | 'verificationReceipt' | 'surfaceManifestDigest' | 'verifierRequestDigest'>,
  claims: ReadonlyArray<Doc<'sessionContentClaims'>>,
  supportExcerptPairs: ReadonlyArray<{ support: Doc<'learnClaimSupports'>, excerpt: Doc<'learnSourceExcerpts'> }>,
): Promise<string> {
  if (!hasLearnV2VerificationPins(content)) {
    return await privacyDigest(supportExcerptPairs.map(pair => pair.support))
  }
  return await privacyDigest({
    version: 'learn-v2.support-manifest.v2',
    surfaceManifestDigest: content.surfaceManifestDigest ?? null,
    claims: claims.map(claim => ({
      _id: claim._id,
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier ?? null,
      evidenceGroup: claim.evidenceGroup ?? null,
      targetObjectiveId: claim.targetObjectiveId ?? null,
    })),
    supports: supportExcerptPairs.map(({ support, excerpt }) => ({
      support,
      excerptId: excerpt._id,
      excerptLocator: excerpt.locator,
      excerptText: excerpt.excerpt ?? null,
    })),
  })
}

function computeVerifiedExcerptDigest(
  excerpt: Pick<Doc<'learnSourceExcerpts'>, '_id' | 'locator' | 'excerpt'>,
): string {
  return sha256LearnDigest({
    excerptId: excerpt._id,
    locator: excerpt.locator,
    excerpt: excerpt.excerpt ?? null,
  })
}

function parseJsonObjectSafe(raw: string | undefined): Record<string, unknown> | null {
  if (!raw?.trim()) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  }
  catch {
    return null
  }
}

function parseClaimOrdersJsonSafe(raw: string | undefined): number[] | null {
  if (!raw?.trim()) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'number' || !Number.isSafeInteger(item))) {
      return null
    }
    return parsed as number[]
  }
  catch {
    return null
  }
}

// Mirrors the complete published-content readiness boundary used by Today and
// shared V2 scoring. A Canvas may display fewer claims, but it cannot admit a
// session whose other claims or supports would fail the V2 scorer later.
export async function readLearnV2ContentEvidence(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  content: Doc<'sessionContent'>,
  learningVoidId: Id<'learningVoids'>,
  supportManifestDigest?: string,
  bound = supportManifestDigest !== undefined,
  promptDigest?: string,
  requireVerificationPins = false,
  blueprint?: Pick<Doc<'learnBlueprintRevisions'>, 'sourcePolicy'> | null,
  learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null,
) {
  if (content.userId !== userId || content.status !== 'published'
    || hasStoredPilotScope(content) && await isRetiringPilot(ctx, { learningVoidId }, userId)) return null
  let resolvedLearningVoid = learningVoid
  let preloadedOwnerAuditVoid: Doc<'learningVoids'> | null | undefined
  if (
    resolvedLearningVoid === undefined
    && !HAS_PHASE_G_CAPABILITIES
    && !hasStoredDownstreamLessonProvenance(content)
    && content.publicSourceAuditStatus !== 'folder_only'
    && isOwnerDownstreamAuditPending(observedLearnOwner(ctx, userId))
  ) {
    preloadedOwnerAuditVoid = await ctx.db.get(learningVoidId)
    resolvedLearningVoid = preloadedOwnerAuditVoid
  }
  const manifestBlueprint = blueprint !== undefined
    ? blueprint
    : content.blueprintRevisionId
        && (HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(resolvedLearningVoid))
        && !hasStoredDownstreamLessonProvenance(content)
        && content.publicSourceAuditStatus !== 'folder_only'
      ? await ctx.db.get(content.blueprintRevisionId)
      : null
  if (
    !await areContentManifestPublicSourcesLive(ctx, userId, content, learningVoidId, {
      blueprint: manifestBlueprint,
      learningVoid: resolvedLearningVoid,
    })
  ) {
    return null
  }
  const isV2 = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  let expectedEntailmentPairCount: number | null = null
  const hasVerificationPins = isV2 && hasLearnV2VerificationPins(content)
  let verifyFullManifest = false
  let briefSnapshot: Doc<'learnLearnerBriefSnapshots'> | null = null
  let pinnedSourceByExcerptId: Map<string, Doc<'learnLearnerBriefSnapshots'>['selectedPins']['sourceSnapshotPins'][number]> | null = null
  const reconstructedSurfaces: LearnV2TeachingSurfaceV2[] = []
  if (isV2) {
    if (
      (content.teachingAvailability !== undefined && content.teachingAvailability !== 't0_backed')
      || (content.assessmentEligibility !== undefined && content.assessmentEligibility !== 'eligible_t0')
      || (content.proseCoverageVersion !== undefined && content.proseCoverageVersion !== LEARN_V2_PROSE_COVERAGE_VERSION)
      || (content.richContentVersion !== undefined && content.richContentVersion !== LEARN_RICH_CONTENT_VERSION)
    ) {
      return null
    }

    if (bound) await requireLearnAuthorityReadRoom(ctx, 4)
    const loadedVoid = preloadedOwnerAuditVoid !== undefined
      ? preloadedOwnerAuditVoid
      : await ctx.db.get(learningVoidId)
    if (
      !loadedVoid
      || loadedVoid.userId !== userId
      || loadedVoid.status === 'archived'
      || !await getLiveFolder(ctx, userId, loadedVoid.folderId)
    ) {
      return null
    }
    if (resolvedLearningVoid === undefined) {
      resolvedLearningVoid = loadedVoid
      if (
        !HAS_PHASE_G_CAPABILITIES
        && isVoidDownstreamAuditPending(resolvedLearningVoid)
        && !hasStoredDownstreamLessonProvenance(content)
        && content.publicSourceAuditStatus !== 'folder_only'
      ) {
        const v2Blueprint = blueprint !== undefined
          ? blueprint
          : (content.blueprintRevisionId ? await ctx.db.get(content.blueprintRevisionId) : null)
        if (
          !await areContentManifestPublicSourcesLive(ctx, userId, content, learningVoidId, {
            blueprint: v2Blueprint,
            learningVoid: resolvedLearningVoid,
          })
        ) {
          return null
        }
      }
    }

    if (requireVerificationPins && !hasVerificationPins) return null
    if (hasVerificationPins) {
      if (
        content.teachingAvailability !== 't0_backed'
        || content.assessmentEligibility !== 'eligible_t0'
        || content.proseCoverageVersion !== LEARN_V2_PROSE_COVERAGE_VERSION
        || content.richContentVersion !== LEARN_RICH_CONTENT_VERSION
        || !content.surfaceManifestDigest?.trim()
        || !content.verifierRequestDigest?.trim()
        || !content.verificationReceipt
      ) {
        return null
      }
      const receipt = content.verificationReceipt
      if (
        receipt.version !== LEARN_V2_PROSE_COVERAGE_VERSION
        || receipt.verifierVersion !== LEARN_V2_PROSE_COVERAGE_VERSION
        || !receipt.verifierModel.trim()
        || !receipt.verifierResponseId.trim()
        || receipt.verifierRequestDigest !== content.verifierRequestDigest
        || !Number.isSafeInteger(receipt.surfaceVerdictCount)
        || receipt.surfaceVerdictCount < 1
        || receipt.surfaceVerdictCount > 16
        || !Number.isSafeInteger(receipt.entailmentPairCount)
        || receipt.entailmentPairCount < 1
        || (content.retrievalApplicability === 'selected' && receipt.retrievalTargetVerified !== true)
      ) {
        return null
      }
      const expectedReceiptDigest = sha256LearnDigest({
        version: receipt.version,
        verifierVersion: receipt.verifierVersion,
        verifierModel: receipt.verifierModel,
        verifierRequestDigest: receipt.verifierRequestDigest,
        verifierResponseId: receipt.verifierResponseId,
        verifiedAt: receipt.verifiedAt,
        entailmentPairCount: receipt.entailmentPairCount,
        surfaceVerdictCount: receipt.surfaceVerdictCount,
        retrievalTargetVerified: receipt.retrievalTargetVerified,
        remediationChangeVerified: receipt.remediationChangeVerified,
        surfaceManifestDigest: content.surfaceManifestDigest,
      })
      if (receipt.receiptDigest !== expectedReceiptDigest) return null
      expectedEntailmentPairCount = receipt.entailmentPairCount

      const blocksRange = ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
      const blocks = bound ? await readLearnAuthorityRows(ctx, blocksRange, 16, CARRY_EVIDENCE_BYTES) : await blocksRange.take(17)
      if (!blocks?.length || blocks.length > 16 || blocks.length !== receipt.surfaceVerdictCount) return null
      if (promptDigest !== undefined) {
        const prompts = blocks.filter(block => block.kind === 'independent_application' || block.kind === 'transfer_challenge')
        if (prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== promptDigest) return null
      }
      verifyFullManifest = requireVerificationPins || content.candidateDigest !== undefined
      const practicePromptBlock = blocks.find(block => block.surfaceRole === 'practice_prompt')
      const practicePromptCanonicalDigest = practicePromptBlock?.canonicalTextDigest?.trim() || null
      for (const block of blocks) {
        if (
          block.userId !== userId
          || block.sessionContentId !== content._id
          || OBSOLETE_V2_BLOCK_KINDS.has(block.kind)
          || !block.content?.trim()
          || !block.richBodyJson?.trim()
          || !block.canonicalTextDigest?.trim()
          || sha256LearnDigest(block.content) !== block.canonicalTextDigest
          || block.provenanceTier !== 'T0_accepted_evidence'
        ) {
          return null
        }
        const parsedBodyRaw = parseJsonObjectSafe(block.richBodyJson)
        if (!parsedBodyRaw) return null
        const validatedRich = validateLearnRichContent(parsedBodyRaw)
        if (!validatedRich.ok) return null
        const parsedBinding = block.bindingManifestJson !== undefined
          ? parseJsonObjectSafe(block.bindingManifestJson)
          : null
        if (block.bindingManifestJson !== undefined && !parsedBinding) return null
        const comparisonGuide = parsedBinding?.comparisonGuide !== undefined
          ? (parsedBinding.comparisonGuide as LearnV2ComparisonGuideMetadata)
          : null
        let expectedCanonicalText: string
        try {
          expectedCanonicalText = canonicalLearnV2SurfaceText(parsedBodyRaw as LearnRichContentBody, comparisonGuide)
        }
        catch {
          return null
        }
        if (expectedCanonicalText !== block.content) return null
        if (block.surfaceRole && Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, block.surfaceRole)) {
          if (!hasExactServerIssuedLearnV2SurfaceIds({
            role: block.surfaceRole,
            surfaceId: block.surfaceId,
            caseAlias: block.caseAlias,
            canonicalTextDigest: block.canonicalTextDigest,
            practicePromptCanonicalTextDigest: practicePromptCanonicalDigest,
          })) {
            return null
          }
        }
        if (parsedBinding && Array.isArray(parsedBinding.ranges)) {
          verifyFullManifest = true
        }
        if (verifyFullManifest) {
          const role = block.surfaceRole
          if (
            !block.surfaceId?.trim()
            || !role
            || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, role)
            || !block.surfacePath?.trim()
            || !block.targetObjectiveId
            || !block.caseRole
            || !block.releaseBoundary
            || !parsedBinding
            || !Array.isArray(parsedBinding.ranges)
            || !hasExactServerIssuedLearnV2SurfaceIds({
              role,
              surfaceId: block.surfaceId,
              caseAlias: block.caseAlias,
              canonicalTextDigest: block.canonicalTextDigest,
              practicePromptCanonicalTextDigest: practicePromptCanonicalDigest,
            })
          ) {
            return null
          }
          const claimOrders = parseClaimOrdersJsonSafe(block.claimOrdersJson)
          if (!claimOrders) return null
          const fadedPractice = block.fadedPracticeJson !== undefined
            ? (parseJsonObjectSafe(block.fadedPracticeJson) as LearnV2FadedPracticeMetadata | null)
            : null
          if (block.fadedPracticeJson !== undefined && !fadedPractice) return null
          const t1Attribution = parsedBinding.t1Attribution !== undefined
            ? (parsedBinding.t1Attribution as LearnV2T1Attribution)
            : null
          const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
          reconstructedSurfaces.push({
            surfaceId: block.surfaceId,
            role,
            path: block.surfacePath,
            targetObjectiveId: String(block.targetObjectiveId),
            evidenceGroup: descriptor.evidenceGroup,
            caseRole: block.caseRole,
            caseAlias: block.caseAlias ?? null,
            releaseBoundary: block.releaseBoundary,
            provenanceTier: block.provenanceTier,
            provenanceLabel: 'source_checked',
            t1Attribution,
            body: parsedBodyRaw as LearnRichContentBody,
            canonicalText: block.content,
            canonicalTextDigest: block.canonicalTextDigest,
            ranges: parsedBinding.ranges as LearnV2ProseRange[],
            claimOrders,
            comparisonGuide,
            fadedPractice,
          })
        }
      }
      if (verifyFullManifest) {
        if (
          reconstructedSurfaces.length !== blocks.length
          || computeSurfaceManifestDigest(reconstructedSurfaces) !== content.surfaceManifestDigest
        ) {
          return null
        }
        if (content.briefSnapshotId !== undefined) {
          if (bound) await requireLearnAuthorityReadRoom(ctx, 2)
          const loadedBrief = await ctx.db.get(content.briefSnapshotId)
          if (
            !loadedBrief
            || loadedBrief.userId !== userId
            || loadedBrief.learningVoidId !== learningVoidId
            || loadedBrief.blueprintRevisionId !== content.blueprintRevisionId
            || loadedBrief.studySessionId !== content.studySessionId
            || loadedBrief.sessionContentId !== content._id
          ) {
            return null
          }
          briefSnapshot = loadedBrief
          pinnedSourceByExcerptId = new Map(
            loadedBrief.selectedPins.sourceSnapshotPins.map(pin => [String(pin.excerptId), pin]),
          )
        }
        else if (requireVerificationPins && content.assessmentPurpose !== 'retained_transfer') {
          return null
        }
      }
    }
    else if (promptDigest !== undefined) {
      const blocksRange = ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
      const blocks = bound ? await readLearnAuthorityRows(ctx, blocksRange, 16, CARRY_EVIDENCE_BYTES) : await blocksRange.take(17)
      if (!blocks?.length || blocks.length > 16) return null
      const prompts = blocks.filter(block => (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && Boolean(block.content?.trim()))
      if (prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== promptDigest) return null
    }
  }
  else if (promptDigest !== undefined) {
    const blocksRange = ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
    const blocks = bound ? await readLearnAuthorityRows(ctx, blocksRange, 16, CARRY_EVIDENCE_BYTES) : await blocksRange.take(17)
    if (!blocks?.length || blocks.length > 16) return null
    const prompts = blocks.filter(block => (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && Boolean(block.content?.trim()))
    if (prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== promptDigest) return null
  }
  const claimsRange = ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
  const claims = bound ? await readLearnAuthorityRows(ctx, claimsRange, 32, CARRY_EVIDENCE_BYTES) : await claimsRange.take(33)
  if (!claims?.length || claims.length > 32) return null
  const sourceIds = new Set<Id<'learnSourceSnapshots'>>()
  const manifestPairs: Array<{ support: Doc<'learnClaimSupports'>, excerpt: Doc<'learnSourceExcerpts'> }> = []
  const reconstructedClaims: Array<{
    order: number
    claim: string
    provenanceTier: 'T0_accepted_evidence'
    evidenceGroup: 'primary' | 'retrieval'
    targetObjectiveId: string
    supportSourceSnapshotIds: string[]
    t1Attribution: null
  }> = []
  let totalSupports = 0
  let maxSupportsPerClaim = 0
  for (const claim of claims) {
    if (claim.userId !== userId || claim.sessionContentId !== content._id) return null
    if (isV2 && claim.provenanceTier !== undefined && claim.provenanceTier !== 'T0_accepted_evidence') return null
    const supportsRange = ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
    const supports = bound ? await readLearnAuthorityRows(ctx, supportsRange, 8, CARRY_EVIDENCE_BYTES) : await supportsRange.take(9)
    if (!supports?.length || supports.length > 8) return null
    totalSupports += supports.length
    maxSupportsPerClaim = Math.max(maxSupportsPerClaim, supports.length)
    const claimSourceSnapshotIds: string[] = []
    for (const support of supports) {
      if (bound) await requireLearnAuthorityReadRoom(ctx, 8)
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      const source = sourceId && await ctx.db.get(sourceId)
      if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined
        || !source || source.userId !== userId || source.learningVoidId !== learningVoidId
        || excerpt.sourceSnapshotId !== source._id || support.sourceSnapshotId !== undefined && support.sourceSnapshotId !== source._id
        || source.evidencePurgedAt !== undefined || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted' || source.conflictStatus !== 'clear'
        || support.userId !== userId || support.sessionContentClaimId !== claim._id
        || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available' || !support.verifierVersion?.trim() || (support.confidence ?? 0) < 0.8) return null
      const identity = await ctx.db.get(source.sourceIdentityId)
      if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId || identity.tombstonedAt !== undefined) return null
      const storedEvidence = source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted' && !!excerpt.excerpt?.trim()
      const folderLocator = identity.origin === 'folder_document' && !!identity.folderDocumentId
        && source.rightsStatus !== 'prohibited' && excerpt.rightsStatus !== 'prohibited'
        && typeof source.contentHash === 'string' && !!source.contentHash.trim()
        && typeof source.sourceRevision === 'string' && !!source.sourceRevision.trim()
      if (!storedEvidence && !folderLocator) return null
      if (
        !HAS_PHASE_G_CAPABILITIES
        && resolvedLearningVoid === undefined
        && !hasStoredDownstreamLessonProvenance(content)
        && content.publicSourceAuditStatus !== 'folder_only'
        && (source.rightsKeysIndexed === true || hasStoredPublicSourceProvenance(source))
      ) {
        resolvedLearningVoid = await ctx.db.get(learningVoidId)
        if (isVoidDownstreamAuditPending(resolvedLearningVoid)) {
          const lazyBlueprint = blueprint !== undefined
            ? blueprint
            : (content.blueprintRevisionId ? await ctx.db.get(content.blueprintRevisionId) : null)
          if (
            !await areContentManifestPublicSourcesLive(ctx, userId, content, learningVoidId, {
              blueprint: lazyBlueprint,
              learningVoid: resolvedLearningVoid,
            })
          ) {
            return null
          }
        }
      }
      if (!sourceIds.has(source._id) && await isDownstreamPublicSourceWithdrawn(ctx, source, identity, { learningVoid: resolvedLearningVoid })) return null
      if (pinnedSourceByExcerptId !== null) {
        const pin = pinnedSourceByExcerptId.get(String(excerpt._id))
        const enforceSourceRevisionPin = supportManifestDigest !== undefined || requireVerificationPins
        if (
          !pin
          || pin.sourceSnapshotId !== source._id
          || (enforceSourceRevisionPin && (
            pin.sourceSnapshotRevision !== source.revision
            || pin.sourceRecordRevision !== (source.recordRevision ?? 1)
          ))
          || computeVerifiedExcerptDigest(excerpt) !== pin.excerptDigest
        ) {
          return null
        }
      }
      if ((bound || isV2) && !sourceIds.has(source._id) && !await sourceBodyAvailable(ctx, userId, source._id)) return null
      sourceIds.add(source._id)
      claimSourceSnapshotIds.push(String(source._id))
      if (supportManifestDigest !== undefined) manifestPairs.push({ support, excerpt })
      if (sourceIds.size > 64) return null
    }
    if (verifyFullManifest && briefSnapshot) {
      if (
        claim.provenanceTier !== 'T0_accepted_evidence'
        || !claim.evidenceGroup
        || !claim.targetObjectiveId
      ) {
        return null
      }
      reconstructedClaims.push({
        order: claim.order,
        claim: claim.claim,
        provenanceTier: 'T0_accepted_evidence',
        evidenceGroup: claim.evidenceGroup,
        targetObjectiveId: String(claim.targetObjectiveId),
        supportSourceSnapshotIds: claimSourceSnapshotIds,
        t1Attribution: null,
      })
    }
  }
  if (
    verifyFullManifest
    && content.candidateDigest !== undefined
    && briefSnapshot
  ) {
    if (!content.generatorVersion?.trim() || !content.objectiveId) return null
    let retrievalState:
      | { status: 'selected', targetObjectiveId: string, priorDeliveryExposureId: string }
      | { status: 'not_applicable_no_prior_teaching', briefMarker: 'no_prior_target' | 'entry_recall' }
      | { status: 'retrieval_target_unknown' }
    if (briefSnapshot.retrievalStatus === 'selected') {
      if (!briefSnapshot.retrievalObjectiveId || !briefSnapshot.retrievalPriorExposureId) return null
      retrievalState = {
        status: 'selected',
        targetObjectiveId: String(briefSnapshot.retrievalObjectiveId),
        priorDeliveryExposureId: String(briefSnapshot.retrievalPriorExposureId),
      }
    }
    else if (briefSnapshot.retrievalStatus === 'not_applicable_no_prior_teaching') {
      if (!briefSnapshot.retrievalMarker) return null
      retrievalState = {
        status: 'not_applicable_no_prior_teaching',
        briefMarker: briefSnapshot.retrievalMarker,
      }
    }
    else {
      retrievalState = { status: 'retrieval_target_unknown' }
    }
    let remediationManifest: Record<string, unknown> | null = null
    if (briefSnapshot.purpose === 'remediation') {
      const parsedRemediation = parseJsonObjectSafe(content.remediationManifestJson)
      if (!parsedRemediation) return null
      if (
        !briefSnapshot.basisAttemptId
        || parsedRemediation.basisAttemptId !== String(briefSnapshot.basisAttemptId)
        || (briefSnapshot.remediationRepairStrategy !== undefined
          && parsedRemediation.repairStrategy !== briefSnapshot.remediationRepairStrategy)
      ) {
        return null
      }
      remediationManifest = parsedRemediation
    }
    else if (content.remediationManifestJson !== undefined) {
      return null
    }
    const parsedRubric = parseJsonObjectSafe(content.assessmentRubricSnapshot)
    if (!parsedRubric) return null
    const candidateAssessmentRubric = parsedRubric.version === LEARN_V2_ASSESSMENT_V2_VERSION
      ? null
      : parsedRubric
    const reconstructedCandidate = {
      version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      generatorVersion: content.generatorVersion,
      purpose: briefSnapshot.purpose,
      workload: briefSnapshot.workload,
      primaryObjectiveId: String(content.objectiveId),
      retrievalState,
      teachingAvailability: content.teachingAvailability,
      assessmentEligibility: content.assessmentEligibility,
      assessmentRubric: candidateAssessmentRubric,
      surfaces: reconstructedSurfaces,
      claims: reconstructedClaims,
      remediationManifest,
      surfaceManifestDigest: content.surfaceManifestDigest,
    }
    if (sha256LearnDigest(reconstructedCandidate) !== content.candidateDigest) {
      return null
    }
  }
  if (expectedEntailmentPairCount !== null && totalSupports !== expectedEntailmentPairCount) return null
  if (!sourceIds.size) return null
  if (supportManifestDigest !== undefined) {
    const computedDigest = await computeLearnV2SupportManifestDigest(content, claims, manifestPairs)
    if (computedDigest !== supportManifestDigest) return null
  }
  return { sourceIds, claimCount: claims.length, maxSupportsPerClaim }
}

export async function readLearnV2ContentEvidenceSources(...args: Parameters<typeof readLearnV2ContentEvidence>) {
  return (await readLearnV2ContentEvidence(...args))?.sourceIds ?? null
}

export async function isLearnV2ContentEvidenceReady(...args: Parameters<typeof readLearnV2ContentEvidenceSources>) {
  return await readLearnV2ContentEvidenceSources(...args) !== null
}
