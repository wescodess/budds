import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_OBSOLETE_GENERATED_KINDS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
} from '../../shared/learn-v2-session-content'
import { getLiveFolder } from './folderAncestry'
import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { readLearnAuthorityRows, requireLearnAuthorityReadRoom } from './learnV2AuthorityReads'

const CARRY_EVIDENCE_BYTES = 512 * 1024
const OBSOLETE_V2_BLOCK_KINDS = new Set<string>(LEARN_V2_OBSOLETE_GENERATED_KINDS)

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
) {
  if (content.userId !== userId || content.status !== 'published'
    || hasStoredPilotScope(content) && await isRetiringPilot(ctx, { learningVoidId }, userId)) return null
  const isV2 = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  let expectedEntailmentPairCount: number | null = null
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
    const learningVoid = await ctx.db.get(learningVoidId)
    if (
      !learningVoid
      || learningVoid.userId !== userId
      || learningVoid.status === 'archived'
      || !await getLiveFolder(ctx, userId, learningVoid.folderId)
    ) {
      return null
    }

    const hasVerificationPins = content.verificationReceipt !== undefined
      || content.surfaceManifestDigest !== undefined
      || content.verifierRequestDigest !== undefined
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
  const manifest: Doc<'learnClaimSupports'>[] = []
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
    if (supportManifestDigest !== undefined) manifest.push(...supports)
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
      if ((bound || isV2) && !sourceIds.has(source._id) && !await sourceBodyAvailable(ctx, userId, source._id)) return null
      sourceIds.add(source._id)
      if (sourceIds.size > 64) return null
    }
  }
  if (expectedEntailmentPairCount !== null && totalSupports !== expectedEntailmentPairCount) return null
  if (!sourceIds.size || (supportManifestDigest !== undefined && await privacyDigest(manifest) !== supportManifestDigest)) return null
  return { sourceIds, claimCount: claims.length, maxSupportsPerClaim }
}

export async function readLearnV2ContentEvidenceSources(...args: Parameters<typeof readLearnV2ContentEvidence>) {
  return (await readLearnV2ContentEvidence(...args))?.sourceIds ?? null
}

export async function isLearnV2ContentEvidenceReady(...args: Parameters<typeof readLearnV2ContentEvidenceSources>) {
  return await readLearnV2ContentEvidenceSources(...args) !== null
}
