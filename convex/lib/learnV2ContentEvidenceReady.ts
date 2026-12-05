import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { readLearnAuthorityRows, requireLearnAuthorityReadRoom } from './learnV2AuthorityReads'

const CARRY_EVIDENCE_BYTES = 512 * 1024

// Mirrors the complete published-content readiness boundary used by Today and
// shared V2 scoring. A Canvas may display fewer claims, but it cannot admit a
// session whose other claims or supports would fail the V2 scorer later.
export async function readLearnV2ContentEvidenceSources(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  content: Doc<'sessionContent'>,
  learningVoidId: Id<'learningVoids'>,
  supportManifestDigest?: string,
  bound = supportManifestDigest !== undefined,
): Promise<Set<Id<'learnSourceSnapshots'>> | null> {
  if (content.userId !== userId || content.status !== 'published'
    || hasStoredPilotScope(content) && await isRetiringPilot(ctx, { learningVoidId }, userId)) return null
  const claimsRange = ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
  const claims = bound ? await readLearnAuthorityRows(ctx, claimsRange, 32, CARRY_EVIDENCE_BYTES) : await claimsRange.take(33)
  if (!claims?.length || claims.length > 32) return null
  const sourceIds = new Set<Id<'learnSourceSnapshots'>>()
  const manifest: Doc<'learnClaimSupports'>[] = []
  for (const claim of claims) {
    if (claim.userId !== userId || claim.sessionContentId !== content._id) return null
    const supportsRange = ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
    const supports = bound ? await readLearnAuthorityRows(ctx, supportsRange, 8, CARRY_EVIDENCE_BYTES) : await supportsRange.take(9)
    if (!supports?.length || supports.length > 8) return null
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
        && typeof source.contentHash === 'string' && !!source.contentHash.trim()
        && typeof source.sourceRevision === 'string' && !!source.sourceRevision.trim()
      if (!storedEvidence && !folderLocator) return null
      if (bound && !sourceIds.has(source._id) && !await sourceBodyAvailable(ctx, userId, source._id)) return null
      sourceIds.add(source._id)
      if (sourceIds.size > 64) return null
    }
  }
  return sourceIds.size > 0 && (supportManifestDigest === undefined || await privacyDigest(manifest) === supportManifestDigest) ? sourceIds : null
}

export async function isLearnV2ContentEvidenceReady(...args: Parameters<typeof readLearnV2ContentEvidenceSources>) {
  return await readLearnV2ContentEvidenceSources(...args) !== null
}
