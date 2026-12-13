import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import {
  hasPublicEvidence,
  hasStoredPublicSourceProvenance,
  isCanonicalSharedSourceWithdrawn,
  isPhaseGSnapshotWithdrawn,
  readRepresentationAuthority,
  sourceContentKey,
  sourceRepresentationRightsKey,
} from './learnPhaseGSourceAuthority'

type ReadCtx = Pick<QueryCtx, 'db'> | Pick<MutationCtx, 'db'>
type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>
type SessionContent = Doc<'sessionContent'>
type ClaimSupport = Doc<'learnClaimSupports'>

const MAX_PUBLIC_SOURCE_DEPENDENCIES = 64
const MAX_CONTENT_CLAIMS = 32
const MAX_SUPPORTS_PER_CLAIM = 8

/**
 * Pure row-level gate: returns true only when Phase G is active OR the snapshot
 * itself carries stored Phase G public-source provenance. Ordinary off-mode and
 * non-Phase-G snapshots short-circuit with zero DB reads.
 */
export function needsDownstreamPublicSourceCheck(snapshot: Snapshot): boolean {
  return HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(snapshot)
}

/**
 * Determines whether an accepted snapshot must be pinned in the sessionContent
 * web-dependency manifest so rollback reads stay fail-closed with zero overhead
 * on ordinary folder-only or pre-Phase-G lessons.
 */
export function isPublicWebSnapshotForManifest(
  snapshot: Snapshot,
  identity: Identity | null | undefined,
): boolean {
  if (identity?.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (hasStoredPublicSourceProvenance(snapshot)) {
    return true
  }
  return HAS_PHASE_G_CAPABILITIES && hasPublicEvidence(snapshot, identity)
}

function hasUrlQuery(url: string | undefined): boolean {
  if (!url) return false
  try {
    return new URL(url).search.length > 0
  }
  catch {
    return false
  }
}

/**
 * Single canonical read-only downstream authority predicate for an accepted
 * source snapshot. Delegates to `isPhaseGSnapshotWithdrawn` (submitted URL,
 * fetched/redirected URL, redirect hops, representation key, and content hash)
 * while preserving exact +0-range parity on off-mode and folder-document paths
 * and failing closed on incomplete web-source provenance.
 */
export async function isDownstreamPublicSourceWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
  options: { forceCanonicalCheck?: boolean } = {},
): Promise<boolean> {
  if (!options.forceCanonicalCheck && !needsDownstreamPublicSourceCheck(snapshot)) {
    return false
  }
  const resolvedIdentity = identity === undefined
    ? await ctx.db.get(snapshot.sourceIdentityId)
    : identity
  if (
    !resolvedIdentity
    || resolvedIdentity._id !== snapshot.sourceIdentityId
    || resolvedIdentity.userId !== snapshot.userId
    || resolvedIdentity.learningVoidId !== snapshot.learningVoidId
    || resolvedIdentity.tombstonedAt !== undefined
  ) {
    return true
  }
  if (resolvedIdentity.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (!snapshot.contentHash?.trim()) {
    return true
  }
  const hasExactLocatorProvenance = Boolean(
    resolvedIdentity.canonicalUrl
    || resolvedIdentity.privateLocator?.startsWith('https:')
    || snapshot.privateLocator?.startsWith('https:'),
  )
  if (!hasExactLocatorProvenance) {
    return true
  }
  if (HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(snapshot)) {
    return await isPhaseGSnapshotWithdrawn(ctx, snapshot, resolvedIdentity)
  }
  // Manifest-pinned legacy web snapshots evaluated after Phase G rollback still
  // check canonical submitted + fetched URLs, representation key, and content hash.
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (
    snapshot.rightsStatus !== 'permitted'
    || snapshot.evidencePurgedAt !== undefined
    || snapshot.status === 'unavailable'
    || snapshot.status === 'rejected'
    || eff === 'unavailable'
    || eff === 'rejected'
  ) {
    return true
  }
  const submitted = resolvedIdentity.canonicalUrl ?? resolvedIdentity.privateLocator ?? resolvedIdentity.publicLocator
  const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
  const contentKey = await sourceContentKey(snapshot.contentHash)
  for (const url of new Set([submitted, fetched])) {
    if (await isCanonicalSharedSourceWithdrawn(ctx, url, 0, hasUrlQuery(url) ? undefined : snapshot.contentHash)) {
      return true
    }
    const reprKey = await sourceRepresentationRightsKey(url)
    if (reprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, url, null)
      if (
        reprEntry
        && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== 0) || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Row-level gate for `sessionContent` reads/starts/assistance:
 * - Off-mode lessons without a web-dependency manifest short-circuit (+0 reads).
 * - Lessons with `publicSourceSnapshotIds` ALWAYS enforce live authority even
 *   after Phase G capability rollback (`true -> false`).
 * - While Phase G is active, unmarked pre-activation legacy lessons are also
 *   verified across all claim supports.
 */
export function isContentPublicSourceAuthorityRequired(
  content: Pick<SessionContent, 'publicSourceSnapshotIds'>,
): boolean {
  return HAS_PHASE_G_CAPABILITIES || content.publicSourceSnapshotIds !== undefined
}

async function verifyAcceptedSnapshotLive(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
  requirePublicManifestMember: boolean,
): Promise<{ ok: false } | { ok: true, isPublicWeb: boolean }> {
  const snapshot = await ctx.db.get(snapshotId)
  if (
    !snapshot
    || snapshot.userId !== userId
    || snapshot.learningVoidId !== learningVoidId
    || snapshot.status !== 'user_accepted'
    || (snapshot.effectiveStatus ?? snapshot.status) !== 'user_accepted'
    || snapshot.conflictStatus !== 'clear'
    || snapshot.evidencePurgedAt !== undefined
  ) {
    return { ok: false }
  }
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (
    !identity
    || identity._id !== snapshot.sourceIdentityId
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoidId
    || identity.tombstonedAt !== undefined
  ) {
    return { ok: false }
  }
  if (identity.origin === 'folder_document') {
    if (requirePublicManifestMember || snapshot.publicAccess !== undefined) {
      return { ok: false }
    }
    return { ok: true, isPublicWeb: false }
  }
  if (await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, { forceCanonicalCheck: requirePublicManifestMember })) {
    return { ok: false }
  }
  return { ok: true, isPublicWeb: isPublicWebSnapshotForManifest(snapshot, identity) }
}

/**
 * Verifies every snapshot in `content.publicSourceSnapshotIds` (complete
 * web-dependency manifest). Intended for callers that already validate all
 * claim-support snapshots individually in their own loop.
 */
export async function areContentManifestPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: Pick<SessionContent, 'userId' | 'publicSourceSnapshotIds'>,
  learningVoidId: Id<'learningVoids'>,
): Promise<boolean> {
  if (content.publicSourceSnapshotIds === undefined) {
    return true
  }
  if (content.userId !== userId) {
    return false
  }
  const manifestIds = content.publicSourceSnapshotIds
  if (manifestIds.length === 0 || manifestIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
    return false
  }
  const seen = new Set<string>()
  for (const snapshotId of manifestIds) {
    const key = String(snapshotId)
    if (seen.has(key)) continue
    seen.add(key)
    const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, true)
    if (!verified.ok) return false
  }
  return true
}

/**
 * Full live public-source authority verification for a `sessionContent` record:
 * checks both the complete web-dependency manifest (`publicSourceSnapshotIds`)
 * AND every snapshot referenced by `sessionContentClaims` -> `learnClaimSupports`
 * (covering unmarked pre-activation legacy lessons and rollback reads).
 */
export async function verifySessionContentPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: Pick<SessionContent, '_id' | 'userId' | 'publicSourceSnapshotIds'>,
  learningVoidId: Id<'learningVoids'>,
  options: {
    preloadedSupports?: readonly ClaimSupport[]
  } = {},
): Promise<{ ok: true, publicSourceSnapshotIds: Id<'learnSourceSnapshots'>[] } | { ok: false }> {
  if (!isContentPublicSourceAuthorityRequired(content)) {
    return { ok: true, publicSourceSnapshotIds: [] }
  }
  if (content.userId !== userId) {
    return { ok: false }
  }
  const checkedIds = new Set<string>()
  const verifiedPublicIds: Id<'learnSourceSnapshots'>[] = []

  const checkOne = async (
    snapshotId: Id<'learnSourceSnapshots'>,
    requirePublicManifestMember: boolean,
  ): Promise<boolean> => {
    const key = String(snapshotId)
    if (checkedIds.has(key)) return true
    if (checkedIds.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) return false
    checkedIds.add(key)
    const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, requirePublicManifestMember)
    if (!verified.ok) return false
    if (verified.isPublicWeb) verifiedPublicIds.push(snapshotId)
    return true
  }

  if (content.publicSourceSnapshotIds !== undefined) {
    if (
      content.publicSourceSnapshotIds.length === 0
      || content.publicSourceSnapshotIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES
    ) {
      return { ok: false }
    }
    for (const snapshotId of content.publicSourceSnapshotIds) {
      if (!await checkOne(snapshotId, true)) return { ok: false }
    }
  }

  if (options.preloadedSupports !== undefined) {
    for (const support of options.preloadedSupports) {
      if (support.userId !== userId || support.evidenceStatus === 'evidence_unavailable') {
        return { ok: false }
      }
      const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
      if (!snapshotId || !await checkOne(snapshotId, false)) return { ok: false }
    }
  }
  else {
    const claims = await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_CONTENT_CLAIMS + 1)
    if (claims.length > MAX_CONTENT_CLAIMS) return { ok: false }
    for (const claim of claims) {
      if (claim.userId !== userId || claim.sessionContentId !== content._id) return { ok: false }
      const isT0 = claim.provenanceTier === undefined || claim.provenanceTier === 'T0_accepted_evidence'
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
        .take(MAX_SUPPORTS_PER_CLAIM + 1)
      if (supports.length > MAX_SUPPORTS_PER_CLAIM) return { ok: false }
      if (isT0 && supports.length === 0) return { ok: false }
      for (const support of supports) {
        if (
          support.userId !== userId
          || support.sessionContentClaimId !== claim._id
          || support.evidenceStatus === 'evidence_unavailable'
        ) {
          return { ok: false }
        }
        const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
        if (!snapshotId || !await checkOne(snapshotId, false)) return { ok: false }
      }
    }
  }

  verifiedPublicIds.sort((a, b) => String(a).localeCompare(String(b)))
  return { ok: true, publicSourceSnapshotIds: verifiedPublicIds }
}

/**
 * Helper for publication transitions: collects the deduplicated, deterministically
 * sorted complete web-dependency manifest from all supporting source snapshots
 * that contributed to a published `sessionContent` record.
 */
export function buildPublicSourceManifestIds(
  entries: ReadonlyArray<{ snapshot: Snapshot, identity: Identity | null | undefined }>,
): Id<'learnSourceSnapshots'>[] {
  const unique = new Map<string, Id<'learnSourceSnapshots'>>()
  for (const { snapshot, identity } of entries) {
    if (isPublicWebSnapshotForManifest(snapshot, identity)) {
      unique.set(String(snapshot._id), snapshot._id)
    }
  }
  return [...unique.values()].sort((a, b) => String(a).localeCompare(String(b)))
}
