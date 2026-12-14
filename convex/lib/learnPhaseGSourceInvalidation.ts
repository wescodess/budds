import { makeFunctionReference, type PaginationResult } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_PHASE_G_CLEANUP_BATCH_SIZE } from '../../shared/learn-phase-g-capabilities'
import { deriveCanonicalRepresentationUrl, deriveCanonicalRightsUrl } from '../../shared/learn-phase-g-discovery'
import {
  backfillSnapshotProvenanceRow,
  deleteSnapshotRightsKeys,
  deriveOriginPrefixes,
  hasPublicEvidence,
  hasRedirectHopGrants,
  hasSnapshotRightsKeys,
  invalidatePhaseGSharedRowCache,
  isPhaseGMetaKey,
  markLearningVoidDownstreamAuditPending,
  ordinarySnapshotMatchesObservedRightsMetadata,
  originRangeFromPrefix,
  PHASE_G_RIGHTS_SWEEP_FORMAT_VERSION,
  sourceContentKey,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  sourceRightsMetadataKey,
  type RightsSweep,
  type RightsSweepContinuation,
  type StoredRightsGrant,
} from './learnPhaseGSourceAuthority'
import {
  PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS,
  protectWithdrawnSnapshotDownstreamRows,
  type WorkBudget,
} from './learnPhaseGDownstreamAuthority'
import { privacyDigest } from './learnPrivacyDigest'
import { sanitizePublicSourceLocator } from './learnV2SourceSanitization'

type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>

// Use string function references so write-path invalidation never creates a
// static import edge from shared authority helpers into convex/learnV2Retention.ts.
const purgeContentCopiesRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeContentCopies')
const purgeSourceEvidenceRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeSourceEvidence')
const purgeLegacySourceCopiesRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeLegacySourceCopies')

async function identityContinuationDigest(id: Id<'learnSourceIdentities'>): Promise<string> {
  const digest = await privacyDigest(['phase-g.identity-cursor.v1', String(id)])
  return digest.slice('sha256:'.length, 'sha256:'.length + 24)
}

function findMatchingGrantKey(grants: readonly StoredRightsGrant[] | undefined, pending: ReadonlyMap<string, RightsSweep>) {
  if (!grants?.length) return undefined
  for (const grant of grants) {
    const sweep = pending.get(grant.key)
    if (sweep && grant.revision < sweep.revision) return grant.key
  }
  return undefined
}

function grantsMatchPending(grants: readonly StoredRightsGrant[] | undefined, pending: ReadonlyMap<string, RightsSweep>) {
  return findMatchingGrantKey(grants, pending) !== undefined
}

function normalizeExactLocatorUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return null
    parsed.hash = ''
    return parsed.toString()
  }
  catch {
    return null
  }
}

export function storedSnapshotRevisionForKey(snapshot: Snapshot, key: string): number {
  return snapshot.publicRightsKey === key ? (snapshot.publicRightsRevision ?? 0) : 0
}

type HopQuery<T> = {
  take: (n: number) => Promise<T[]>
  paginate: (opts: { cursor: string | null, numItems: number }) => Promise<PaginationResult<T>>
}

async function readHopBatch<T>(
  query: () => HopQuery<T>,
  cursor: string | null,
  remaining: number,
  state: { usedPagination: boolean },
): Promise<{ deferred: true, cursor: string | null } | { deferred: false, page: T[], done: boolean, continueCursor: string | null }> {
  if (cursor === null) {
    const probe = await query().take(remaining + 1)
    if (probe.length <= remaining) return { deferred: false, page: probe, done: true, continueCursor: null }
  }
  if (state.usedPagination) return { deferred: true, cursor }
  state.usedPagination = true
  const paginated = await query().paginate({ cursor, numItems: remaining })
  return { deferred: false, page: paginated.page, done: paginated.isDone, continueCursor: paginated.continueCursor }
}

export async function invalidateOwnerEvidenceForSweeps(
  ctx: MutationCtx,
  pending: ReadonlyMap<string, RightsSweep>,
  now: number,
  options: {
    tokenIdentifier?: string
    folderlessVoidId?: Id<'phaseGFolderlessVoids'>
    observedUrls?: readonly string[]
    originPrefixes?: readonly string[]
    continuation?: RightsSweepContinuation
    batchSize?: number
  } = {},
) {
  let invalidatedOwnerSources = 0
  let remaining = options.batchSize ?? LEARN_PHASE_G_CLEANUP_BATCH_SIZE
  const affectedVoids = new Map<Id<'phaseGFolderlessVoids'>, string>()
  let nextContinuation: RightsSweepContinuation | undefined
  const downstreamWorkBudget: WorkBudget = { used: 0, limit: PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS }
  const stampedAuditPendingVoidKeys = new Set<string>()
  const fullyProtectedVoidKeys = new Set<string>()
  const scheduledDownstreamVoidKeys = new Set<string>()
  const ensureVoidAuditPending = async (voidKey: string, learningVoidId: Id<'learningVoids'>) => {
    if (stampedAuditPendingVoidKeys.has(voidKey)) return
    stampedAuditPendingVoidKeys.add(voidKey)
    await markLearningVoidDownstreamAuditPending(ctx, learningVoidId)
  }

  const invalidateFolderlessRow = async (source: Doc<'phaseGFolderlessSources'>) => {
    await ctx.db.patch(source._id, {
      rightsStatus: 'prohibited',
      verifiedExcerpt: '',
      tier: 'T1',
      promotedAt: undefined,
      hasEntailmentVerifiedT0Block: false,
      verifiedTeachingBlockId: undefined,
      verifiedBlockAt: undefined,
      revision: source.revision + 1,
      updatedAt: now,
    })
    affectedVoids.set(source.folderlessVoidId, source.userId)
    invalidatedOwnerSources++
  }

  const invalidateSnapshotRow = async (snapshot: Snapshot) => {
    const wasUnkeyed = snapshot.publicAccess === undefined && snapshot.publicRightsKey === undefined
    const nextRecordRevision = (snapshot.recordRevision ?? 1) + 1
    await ctx.db.patch(snapshot._id, {
      status: ['user_accepted', 'rejected'].includes(snapshot.status) ? snapshot.status : 'unavailable',
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      publicRightsKey: 'denied',
      unavailableReason: snapshot.unavailableReason ?? 'policy_denied',
      privateLocator: undefined,
      publicLocator: sanitizePublicSourceLocator(snapshot.publicLocator),
      ...(snapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
      recordRevision: nextRecordRevision,
      updatedAt: now,
    })
    if (hasSnapshotRightsKeys(snapshot)) {
      await deleteSnapshotRightsKeys(ctx, snapshot._id)
    }
    const excerpts = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', snapshot.userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined))
      .take(2)
    const affectedContentIds: Id<'sessionContent'>[] = []
    for (const excerpt of excerpts) {
      await ctx.db.patch(excerpt._id, {
        locator: sanitizePublicSourceLocator(excerpt.locator) ?? 'source-unavailable',
        privateLocator: undefined,
        excerpt: undefined,
        rightsStatus: 'prohibited',
      })
      const availableSupports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sourceExcerptId_and_evidenceStatus', q =>
          q.eq('userId', snapshot.userId).eq('sourceExcerptId', excerpt._id).eq('evidenceStatus', 'evidence_available'))
        .take(8)
      const legacySupports = availableSupports.length < 8
        ? await ctx.db.query('learnClaimSupports')
            .withIndex('by_userId_and_sourceExcerptId_and_evidenceStatus', q =>
              q.eq('userId', snapshot.userId).eq('sourceExcerptId', excerpt._id).eq('evidenceStatus', undefined))
            .take(8 - availableSupports.length)
        : []
      for (const support of [...availableSupports, ...legacySupports]) {
        const claim = await ctx.db.get(support.sessionContentClaimId)
        if (claim?.userId === snapshot.userId) {
          affectedContentIds.push(claim.sessionContentId)
          await ctx.db.patch(claim._id, { claim: '[purged]' })
          await ctx.scheduler.runAfter(0, purgeContentCopiesRef, {
            userId: snapshot.userId,
            sessionContentId: claim.sessionContentId,
            purgeClaims: true,
          })
        }
        await ctx.db.patch(support._id, { evidenceStatus: 'evidence_unavailable' })
      }
    }
    // Establish durable row-level rollback protection for affected unmarked
    // legacy lessons, startStudySession receipts, and active/retryable jobs in
    // this Learning Void synchronously before rollback can leave downstream
    // migration incomplete (covering cited + uncited inputs, immediate +
    // deferred withdrawals, and rollback continuations).
    const voidKey = `${snapshot.userId}:${String(snapshot.learningVoidId)}`
    if (wasUnkeyed) {
      await ensureVoidAuditPending(voidKey, snapshot.learningVoidId)
    }
    if (!fullyProtectedVoidKeys.has(voidKey) || affectedContentIds.length > 0) {
      const protectedDownstream = await protectWithdrawnSnapshotDownstreamRows(ctx, {
        userId: snapshot.userId,
        learningVoidId: snapshot.learningVoidId,
        sourceSnapshotId: snapshot._id,
        ...(affectedContentIds.length > 0 ? { extraContentIds: affectedContentIds } : {}),
      }, downstreamWorkBudget)
      if (protectedDownstream.hasMore) {
        await ensureVoidAuditPending(voidKey, snapshot.learningVoidId)
        if (!scheduledDownstreamVoidKeys.has(voidKey)) {
          scheduledDownstreamVoidKeys.add(voidKey)
          await ctx.scheduler.runAfter(0, purgeLegacySourceCopiesRef, {
            userId: snapshot.userId,
            sourceSnapshotId: snapshot._id,
            phase: 'downstream_receipts',
            purgeClaims: true,
          })
        }
      }
      else {
        fullyProtectedVoidKeys.add(voidKey)
      }
    }
    await ctx.scheduler.runAfter(0, purgeSourceEvidenceRef, {
      userId: snapshot.userId,
      sourceIdentityId: snapshot.sourceIdentityId,
      sourceSnapshotId: snapshot._id,
      reason: 'policy_denied',
      publisherWithdrawal: true,
    })
    invalidatedOwnerSources++
  }

  const reprSweepMismatchesSnapshot = (
    sweep: RightsSweep | undefined,
    snapshot: Snapshot,
    snapContentKey: string | undefined,
  ) => {
    if (!sweep || sweep.denied) return false
    if (sweep.contentKey && (!snapContentKey || snapContentKey !== sweep.contentKey)) return true
    if (sweep.rightsMetadataHash) {
      const hasStoredRightsMetadataHash = snapshot.publicAccess?.rightsMetadataHash !== undefined
      const isBackfilledAmbiguous = snapshot.publicAccess?.backfilled === true
      const hasPinnedReprHop = Boolean(snapshot.publicAccess?.hops?.some(h => h.key.startsWith('repr:')))
      if ((hasStoredRightsMetadataHash || isBackfilledAmbiguous || !hasPinnedReprHop)
        && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, sweep.rightsMetadataHash)) {
        return true
      }
    }
    return false
  }

  const sharedCacheRowMatchesPending = async (row: Doc<'phaseGSharedPublicSources'>) => {
    if (grantsMatchPending(row.rightsGrants, pending)) return true
    const [pathKey, reprKey] = await Promise.all([
      sourceRightsKey(row.canonicalUrl),
      sourceRepresentationRightsKey(row.canonicalUrl),
    ])
    const rev = row.rightsRevision ?? 0
    const pathSweep = pathKey ? pending.get(pathKey) : undefined
    const reprSweep = reprKey ? pending.get(reprKey) : undefined
    const hasStoredPathGrant = Boolean(pathKey && row.rightsGrants?.some(g => g.key === pathKey))
    const hasStoredReprGrant = Boolean(reprKey && row.rightsGrants?.some(g => g.key === reprKey))
    if (!hasStoredPathGrant && pathSweep && rev < pathSweep.revision) return true
    if (!hasStoredReprGrant && reprSweep && rev < reprSweep.revision) return true
    if (reprSweep && !reprSweep.denied) {
      if (rev <= reprSweep.revision && row.canonicalUrl !== deriveCanonicalRightsUrl(row.canonicalUrl)) {
        return true
      }
      if (reprSweep.contentKey && row.contentHash.trim() && await sourceContentKey(row.contentHash) !== reprSweep.contentKey) {
        return true
      }
      if (rev === 0 && !row.rightsGrants?.length && reprSweep.rightsMetadataHash) {
        const rowMeta = await sourceRightsMetadataKey({
          rightsProvenance: row.rightsProvenance,
          license: row.license,
          licenseUrl: row.licenseUrl,
        })
        if (rowMeta !== reprSweep.rightsMetadataHash) return true
      }
    }
    return false
  }

  const folderlessMatchesPending = async (source: Doc<'phaseGFolderlessSources'>) => {
    const url = source.canonicalUrl ?? source.publicLocator
    const pathKey = source.rightsKey ?? await sourceRightsKey(url)
    const reprKey = source.representationKey
      ?? source.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
      ?? await sourceRepresentationRightsKey(url)
    const rev = source.rightsRevision ?? 0
    const pathSweep = pathKey ? pending.get(pathKey) : undefined
    const reprSweep = reprKey ? pending.get(reprKey) : undefined
    const hasStoredPathGrant = Boolean(pathKey && source.rightsGrants?.some(g => g.key === pathKey))
    const hasStoredReprGrant = Boolean(reprKey && source.rightsGrants?.some(g => g.key === reprKey))
    let reprContentOrMetaMismatch = false
    if (reprSweep && !reprSweep.denied) {
      if (reprSweep.contentKey && await sourceContentKey(source.verifiedContentHash) !== reprSweep.contentKey) {
        reprContentOrMetaMismatch = true
      }
      else if (rev === 0 && !source.rightsGrants?.length && reprSweep.rightsMetadataHash) {
        const sourceMeta = await sourceRightsMetadataKey({
          rightsProvenance: source.rightsProvenance,
          license: source.license,
          licenseUrl: source.licenseUrl,
        })
        if (sourceMeta !== reprSweep.rightsMetadataHash) reprContentOrMetaMismatch = true
      }
    }
    const matched = !pathKey
      || (!hasStoredPathGrant && Boolean(pathSweep) && rev < pathSweep!.revision)
      || (!hasStoredReprGrant && Boolean(reprSweep) && rev < reprSweep!.revision)
      || reprContentOrMetaMismatch
      || grantsMatchPending(source.rightsGrants, pending)
    return { matched, pathKey }
  }

  const visitFolderless = async (source: Doc<'phaseGFolderlessSources'>) => {
    remaining--
    if (source.rightsStatus === 'prohibited') return
    const { matched, pathKey } = await folderlessMatchesPending(source)
    if (matched) {
      await invalidateFolderlessRow(source)
    }
    else if (!source.rightsKey || !source.hasRedirectHops) {
      await ctx.db.patch(source._id, {
        ...(source.rightsKey ? {} : { rightsKey: pathKey! }),
        ...(source.hasRedirectHops ? {} : { hasRedirectHops: true as const }),
      })
    }
  }

  const legacySnapshotKeys = async (snapshot: Snapshot, identity: Identity) => {
    const submitted = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
    const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
    const [submittedKey, fetchedKey, submittedReprKey, fetchedReprKey] = await Promise.all([
      sourceRightsKey(submitted),
      sourceRightsKey(fetched),
      sourceRepresentationRightsKey(submitted),
      sourceRepresentationRightsKey(fetched),
    ])
    return { submittedKey, fetchedKey, submittedReprKey, fetchedReprKey }
  }

  const pinnedSnapshotMatchesPending = async (snapshot: Snapshot) => {
    const pins = snapshot.publicAccess!
    const hops = pins.hops ?? [pins.submitted, pins.fetched]
    const matchedHopKey = findMatchingGrantKey(hops, pending)
    if (matchedHopKey) return { matched: true, matchedKey: matchedHopKey, hops }
    const snapContentKey = snapshot.contentHash ? await sourceContentKey(snapshot.contentHash) : undefined
    for (const hop of hops) {
      if (hop.key.startsWith('repr:') && reprSweepMismatchesSnapshot(pending.get(hop.key), snapshot, snapContentKey)) {
        return { matched: true, matchedKey: hop.key, hops }
      }
    }
    if (!hops.some(h => h.key.startsWith('repr:'))) {
      const identity = await ctx.db.get(snapshot.sourceIdentityId)
      const submittedUrl = identity?.canonicalUrl ?? identity?.privateLocator ?? identity?.publicLocator
      const fetchedUrl = snapshot.privateLocator ?? snapshot.publicLocator ?? submittedUrl
      const reprKeys = [...new Set((await Promise.all([
        sourceRepresentationRightsKey(submittedUrl),
        sourceRepresentationRightsKey(fetchedUrl),
      ])).filter((k): k is string => Boolean(k)))]
      for (const reprKey of reprKeys) {
        const reprSweep = pending.get(reprKey)
        if (reprSweep && (storedSnapshotRevisionForKey(snapshot, reprKey) < reprSweep.revision
          || reprSweepMismatchesSnapshot(reprSweep, snapshot, snapContentKey))) {
          return { matched: true, matchedKey: reprKey, hops }
        }
      }
    }
    return { matched: false, matchedKey: undefined, hops }
  }

  const unpinnedSnapshotMatchesPending = async (snapshot: Snapshot, identity: Identity) => {
    const { submittedKey, fetchedKey, submittedReprKey, fetchedReprKey } = await legacySnapshotKeys(snapshot, identity)
    const keys = [...new Set([submittedKey, fetchedKey, submittedReprKey, fetchedReprKey].filter((k): k is string => Boolean(k)))]
    let snapContentKey: string | undefined
    let contentKeyComputed = false
    let matchedKey: string | undefined
    for (const k of keys) {
      const sweep = pending.get(k)
      if (!sweep) continue
      // Compare each swept key against its OWN stored grant revision (never
      // compare a representation revision against an independent path sweep).
      if (storedSnapshotRevisionForKey(snapshot, k) < sweep.revision) {
        matchedKey = k
        break
      }
      if (k.startsWith('repr:')) {
        if (!contentKeyComputed) {
          snapContentKey = snapshot.contentHash ? await sourceContentKey(snapshot.contentHash) : undefined
          contentKeyComputed = true
        }
        if (reprSweepMismatchesSnapshot(sweep, snapshot, snapContentKey)) {
          matchedKey = k
          break
        }
      }
    }
    return { matched: matchedKey !== undefined, matchedKey, keys, submittedKey, fetchedKey, submittedReprKey, fetchedReprKey }
  }

  const visitSnapshot = async (snapshot: Snapshot, queriedKey?: string) => {
    remaining--
    if (snapshot.rightsStatus !== 'permitted') return
    if (snapshot.evidencePurgedAt !== undefined) {
      if (snapshot.publicRightsKey !== undefined && (snapshot.publicRightsKey !== 'purged' || snapshot.hasRedirectHops !== undefined)) {
        await ctx.db.patch(snapshot._id, {
          publicRightsKey: 'purged',
          ...(snapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
        })
      }
      return
    }
    if (snapshot.publicAccess) {
      const { matched, hops } = await pinnedSnapshotMatchesPending(snapshot)
      if (matched) {
        await invalidateSnapshotRow(snapshot)
      }
      else if (snapshot.publicRightsKey !== undefined) {
        const sweepFloor = queriedKey ? (pending.get(queriedKey)?.revision ?? 0) : 0
        const nextKey = snapshot.publicRightsKey
        const baseRev = snapshot.publicRightsRevision ?? snapshot.publicAccess.fetched.revision
        const nextRev = Math.max(baseRev, snapshot.publicRightsKey === queriedKey ? sweepFloor : 0)
        if (queriedKey !== undefined && snapshot.publicRightsKey === queriedKey && (snapshot.publicRightsRevision ?? 0) < sweepFloor) {
          await ctx.db.patch(snapshot._id, {
            publicRightsKey: nextKey,
            publicRightsRevision: nextRev,
            ...(hasRedirectHopGrants(hops) ? { hasRedirectHops: true as const } : {}),
          })
        }
      }
      return
    }
    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) {
      return
    }
    const { matched, submittedKey, fetchedKey, submittedReprKey, fetchedReprKey } = await unpinnedSnapshotMatchesPending(snapshot, identity)
    if (matched) {
      await invalidateSnapshotRow(snapshot)
      return
    }
    // Never write Phase G metadata onto unrelated ordinary snapshots (`publicRightsKey === undefined`).
    if (snapshot.publicRightsKey !== undefined && queriedKey !== undefined && snapshot.publicRightsKey === queriedKey) {
      const sweepFloor = pending.get(queriedKey)?.revision ?? 0
      const currentRev = storedSnapshotRevisionForKey(snapshot, snapshot.publicRightsKey)
      const isRedirected = Boolean(
        (submittedKey && fetchedKey && submittedKey !== fetchedKey)
        || (submittedReprKey && fetchedReprKey && submittedReprKey !== fetchedReprKey),
      )
      if (currentRev < sweepFloor) {
        await ctx.db.patch(snapshot._id, {
          publicRightsRevision: sweepFloor,
          ...(isRedirected ? { hasRedirectHops: true as const } : {}),
        })
      }
    }
  }

  if (pending.size === 0) {
    return { invalidatedOwnerSources: 0, hasMore: false, nextContinuation: undefined, downstreamWorkUsed: 0 }
  }

  if (!options.continuation) {
    if (options.tokenIdentifier && options.folderlessVoidId && remaining > 0) {
      const active = await ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q =>
          q.eq('userId', options.tokenIdentifier!).eq('folderlessVoidId', options.folderlessVoidId!))
        .take(remaining)
      for (const source of active) await visitFolderless(source)
    }

    // Synchronously suppress rollback-created unkeyed permitted snapshots
    // (`publicRightsKey === undefined`) matching `pending` (direct URL,
    // percent-encoded `/%6Danual`, query variants, and redirected submitted URLs)
    // before already-keyed matches can exhaust `remaining`, while leaving
    // unrelated ordinary snapshots 100% untouched (`Δ 0/0/0/0/0` off-mode parity).
    const seenTargetedSnapshotIds = new Set<string>()
    const identityCache = new Map<string, Identity | null>()
    const loadCachedIdentity = async (id: Id<'learnSourceIdentities'>) => {
      const key = String(id)
      if (!identityCache.has(key)) {
        identityCache.set(key, await ctx.db.get(id))
      }
      return identityCache.get(key) ?? null
    }
    const UNKEYED_SYNC_SCAN_LIMIT = 128
    const MAX_INLINE_UNKEYED_PROVENANCE_STAMPS = 64
    const unkeyedDesc = await ctx.db.query('learnSourceSnapshots')
      .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
        q.eq('publicRightsKey', undefined).eq('rightsStatus', 'permitted'))
      .order('desc')
      .take(UNKEYED_SYNC_SCAN_LIMIT)
    let unkeyedToScan = unkeyedDesc
    if (unkeyedDesc.length === UNKEYED_SYNC_SCAN_LIMIT) {
      const seenScanIds = new Set(unkeyedDesc.map(row => String(row._id)))
      const unkeyedAsc = await ctx.db.query('learnSourceSnapshots')
        .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
          q.eq('publicRightsKey', undefined).eq('rightsStatus', 'permitted'))
        .order('asc')
        .take(UNKEYED_SYNC_SCAN_LIMIT)
      unkeyedToScan = [...unkeyedDesc, ...unkeyedAsc.filter(row => !seenScanIds.has(String(row._id)))]
    }
    let stampedUnkeyedCount = 0
    for (const snapshot of unkeyedToScan) {
      if (snapshot.evidencePurgedAt !== undefined || snapshot.publicAccess !== undefined) continue
      if (snapshot.status === 'candidate' && !snapshot.contentHash) continue
      const identity = await loadCachedIdentity(snapshot.sourceIdentityId)
      if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) continue
      const { matched } = await unpinnedSnapshotMatchesPending(snapshot, identity)
      if (!matched) continue
      seenTargetedSnapshotIds.add(String(snapshot._id))
      if (remaining > 0) {
        remaining--
        await invalidateSnapshotRow(snapshot)
      }
      else if (stampedUnkeyedCount < MAX_INLINE_UNKEYED_PROVENANCE_STAMPS) {
        await backfillSnapshotProvenanceRow(ctx, snapshot, identity)
        stampedUnkeyedCount++
      }
    }

    // Targeted O(1) snapshot invalidation for observed URLs so matching unkeyed
    // snapshots behind pages of unrelated rows fail closed immediately in
    // transaction 1 without adding any reads to ordinary off-mode getSource/listSources.
    if (options.observedUrls?.length) {
      const exactUrls = new Set<string>()
      const pathUrls = new Set<string>()
      for (const raw of options.observedUrls.slice(0, 16)) {
        const exact = normalizeExactLocatorUrl(raw)
        if (exact) exactUrls.add(exact)
        const repr = deriveCanonicalRepresentationUrl(raw)
        if (repr) exactUrls.add(repr)
        const path = deriveCanonicalRightsUrl(raw)
        if (path) {
          pathUrls.add(path)
          exactUrls.add(path)
          if (!path.endsWith('/')) exactUrls.add(`${path}/`)
        }
      }
      const seenTargetedIdentityIds = new Set<string>()
      const targetedTakeLimit = () => Math.max(remaining, Math.max(0, MAX_INLINE_UNKEYED_PROVENANCE_STAMPS - stampedUnkeyedCount))

      const handleTargetedSnapshot = async (snapshot: Snapshot, identityArg?: Identity | null) => {
        if (!remaining && (snapshot.publicAccess !== undefined || stampedUnkeyedCount >= MAX_INLINE_UNKEYED_PROVENANCE_STAMPS)) return
        const snapshotIdStr = String(snapshot._id)
        if (seenTargetedSnapshotIds.has(snapshotIdStr)) return
        seenTargetedSnapshotIds.add(snapshotIdStr)
        if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) return
        let matched: boolean
        let resolvedIdentity: Identity | null | undefined = identityArg
        if (snapshot.publicAccess) {
          const pinned = await pinnedSnapshotMatchesPending(snapshot)
          matched = pinned.matched
        }
        else {
          resolvedIdentity = identityArg !== undefined ? identityArg : await ctx.db.get(snapshot.sourceIdentityId)
          if (!resolvedIdentity || resolvedIdentity.origin === 'folder_document' || !hasPublicEvidence(snapshot, resolvedIdentity)) return
          const unpinned = await unpinnedSnapshotMatchesPending(snapshot, resolvedIdentity)
          matched = unpinned.matched
        }
        if (!matched) return
        if (remaining > 0) {
          remaining--
          await invalidateSnapshotRow(snapshot)
        }
        else if (snapshot.publicAccess === undefined && stampedUnkeyedCount < MAX_INLINE_UNKEYED_PROVENANCE_STAMPS) {
          await backfillSnapshotProvenanceRow(ctx, snapshot, resolvedIdentity)
          stampedUnkeyedCount++
        }
      }

      const handleTargetedIdentity = async (identity: Identity) => {
        const identityIdStr = String(identity._id)
        if (seenTargetedIdentityIds.has(identityIdStr)) return
        seenTargetedIdentityIds.add(identityIdStr)
        if (identity.origin === 'folder_document' || identity.tombstonedAt !== undefined) return
        const limit = targetedTakeLimit()
        if (!limit) return
        const snapshots = await ctx.db.query('learnSourceSnapshots')
          .withIndex('by_userId_and_sourceIdentityId_and_evidencePurgedAt', q =>
            q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id).eq('evidencePurgedAt', undefined))
          .take(limit)
        for (const snapshot of snapshots) {
          if (!targetedTakeLimit()) break
          await handleTargetedSnapshot(snapshot, identity)
        }
      }

      for (const exactUrl of exactUrls) {
        const snapLimit = targetedTakeLimit()
        if (!snapLimit) break
        const byLocator = await ctx.db.query('learnSourceSnapshots')
          .withIndex('by_rightsStatus_and_privateLocator', q =>
            q.eq('rightsStatus', 'permitted').eq('privateLocator', exactUrl))
          .take(snapLimit)
        for (const snapshot of byLocator) {
          if (!targetedTakeLimit()) break
          await handleTargetedSnapshot(snapshot)
        }
        const idLimit = targetedTakeLimit()
        if (!idLimit) break
        const byCanonical = await ctx.db.query('learnSourceIdentities')
          .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', exactUrl))
          .take(idLimit)
        for (const identity of byCanonical) {
          if (!targetedTakeLimit()) break
          await handleTargetedIdentity(identity)
        }
      }

      for (const pathUrl of pathUrls) {
        const queryPrefixes = pathUrl.endsWith('/') ? [`${pathUrl}?`] : [`${pathUrl}?`, `${pathUrl}/?`]
        for (const prefix of queryPrefixes) {
          const upperBound = `${prefix.slice(0, -1)}@`
          const snapLimit = targetedTakeLimit()
          if (!snapLimit) break
          const byLocator = await ctx.db.query('learnSourceSnapshots')
            .withIndex('by_rightsStatus_and_privateLocator', q =>
              q.eq('rightsStatus', 'permitted').gte('privateLocator', prefix).lt('privateLocator', upperBound))
            .take(snapLimit)
          for (const snapshot of byLocator) {
            if (!targetedTakeLimit()) break
            await handleTargetedSnapshot(snapshot)
          }
          const idLimit = targetedTakeLimit()
          if (!idLimit) break
          const byCanonical = await ctx.db.query('learnSourceIdentities')
            .withIndex('by_canonicalUrl', q => q.gte('canonicalUrl', prefix).lt('canonicalUrl', upperBound))
            .take(idLimit)
          for (const identity of byCanonical) {
            if (!targetedTakeLimit()) break
            await handleTargetedIdentity(identity)
          }
        }
      }
    }

    for (const key of [undefined, ...pending.keys()]) {
      for (const status of ['permitted', 'unknown'] as const) {
        if (!remaining) break
        const rows = await ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_rightsKey_and_rightsStatus_and_rightsRevision', (q) => {
            const live = q.eq('rightsKey', key).eq('rightsStatus', status)
            return key ? live.lt('rightsRevision', pending.get(key)!.revision) : live
          }).take(remaining)
        for (const source of rows) await visitFolderless(source)
      }
    }

    // Exact O(1) normalized-path cleanup for legacy/encoded shared cache rows
    // (including mid-segment /ma%6Eual and deep /a/b/c/d/%6Danual aliases).
    const normalizedPathKeys = new Set<string>()
    for (const [key, sweep] of pending) {
      if (sweep.pathKey) normalizedPathKeys.add(sweep.pathKey)
      else if (key.startsWith('sha256:')) normalizedPathKeys.add(key)
    }
    for (const raw of options.observedUrls?.slice(0, 16) ?? []) {
      const pathKey = await sourceRightsKey(raw)
      if (pathKey) normalizedPathKeys.add(pathKey)
    }
    for (const pathKey of normalizedPathKeys) {
      if (!remaining) break
      const rows = await ctx.db.query('phaseGSharedPublicSources')
        .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
          q.eq('normalizedPathKey', pathKey).eq('rightsStatus', 'permitted'))
        .take(remaining)
      for (const row of rows) {
        if (!remaining) break
        if (isPhaseGMetaKey(row.canonicalUrl) || row.canonicalUrl.startsWith('sha256:') || row.canonicalUrl.startsWith('repr:')) continue
        if (await sharedCacheRowMatchesPending(row)) {
          remaining--
          await ctx.db.delete(row._id)
          invalidatePhaseGSharedRowCache(ctx)
        }
      }
    }

    for (const key of pending.keys()) {
      if (!remaining) break
      const rows = await ctx.db.query('learnSourceSnapshots')
        .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
          q.eq('publicRightsKey', key).eq('rightsStatus', 'permitted').lt('publicRightsRevision', pending.get(key)!.revision))
        .take(remaining)
      for (const snapshot of rows) {
        seenTargetedSnapshotIds.add(String(snapshot._id))
        await visitSnapshot(snapshot, key)
      }
    }

    // Exact indexed hop-key cleanup via phaseGSnapshotRightsKeys: catches
    // direct, submitted, intermediate-hop, and final-hop matches (including
    // revision-0 license mismatches and 3-hop redirects) in O(1).
    for (const key of pending.keys()) {
      if (!remaining) break
      const keyRows = await ctx.db.query('phaseGSnapshotRightsKeys')
        .withIndex('by_rightsKey_and_rightsStatus', q =>
          q.eq('rightsKey', key).eq('rightsStatus', 'permitted'))
        .take(remaining)
      for (const keyRow of keyRows) {
        if (!remaining) break
        const snapIdStr = String(keyRow.sourceSnapshotId)
        if (seenTargetedSnapshotIds.has(snapIdStr)) continue
        seenTargetedSnapshotIds.add(snapIdStr)
        const snapshot = await ctx.db.get(keyRow.sourceSnapshotId)
        if (!snapshot || snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) {
          await ctx.db.delete(keyRow._id)
          continue
        }
        await visitSnapshot(snapshot, key)
      }
    }
  }

  // Drain unkeyed legacy snapshots (origin-scoped when originPrefixes/observedUrls
  // are known, without touching unrelated origins) and multi-hop redirect records
  // whose primary key may be a later hop. At most one .paginate() call executes
  // per Convex mutation; small sets drain synchronously via .take().
  const explicitOriginPrefixes = options.originPrefixes?.length
    ? [...new Set(options.originPrefixes.map(p => originRangeFromPrefix(p)?.prefix).filter((p): p is string => Boolean(p)))].sort()
    : undefined
  const scopedOriginPrefixes = explicitOriginPrefixes?.length
    ? explicitOriginPrefixes
    : options.observedUrls?.length
      ? deriveOriginPrefixes(options.observedUrls)
      : undefined
  const paginationState = { usedPagination: false }
  const stages: Array<Exclude<RightsSweepContinuation['stage'], 'shared_hops'>> = [
    'unkeyed_snapshots',
    'unkeyed_identities',
    'shared_hops_v2',
    'shared_redirect_hops',
    'folderless_hops',
    'snapshot_rights_keys',
    'snapshot_hops',
  ]
  const pendingKeys = [...pending.keys()].sort()
  // Legacy unversioned `0618dda5` continuations either queued `stage: 'shared_hops'`
  // (using a `by_hasRedirectHops_and_rightsStatus` cursor that Convex rejects on
  // `by_canonicalUrl`) OR had already advanced past `shared_hops` into
  // `folderless_hops` / `snapshot_hops` without scanning legacy `/%6Danual`
  // shared-cache rows. Restart any unversioned later-stage continuation ONCE at
  // `shared_hops_v2` with `cursor: null`, while stamping `sweepFormatVersion: 2`
  // on every continuation emitted by head so bounded progress never loops.
  const normalizedContinuation = options.continuation
    ? (
        options.continuation.stage === 'shared_hops'
        || (
          options.continuation.sweepFormatVersion !== PHASE_G_RIGHTS_SWEEP_FORMAT_VERSION
          && options.continuation.stage !== 'unkeyed_snapshots'
          && options.continuation.stage !== 'unkeyed_identities'
        )
      )
      ? {
          stage: 'shared_hops_v2' as const,
          cursor: null,
          originIndex: 0,
          keyIndex: 0,
          snapshotMinRevision: undefined,
          snapshotMinCreationTime: undefined,
          snapshotIdentityDigest: undefined,
        }
      : {
          stage: options.continuation.stage,
          cursor: options.continuation.cursor,
          originIndex: Math.max(0, options.continuation.originIndex ?? 0),
          keyIndex: Math.max(0, options.continuation.keyIndex ?? 0),
          snapshotMinRevision: options.continuation.snapshotMinRevision,
          snapshotMinCreationTime: options.continuation.snapshotMinCreationTime,
          snapshotIdentityDigest: options.continuation.snapshotIdentityDigest,
        }
    : undefined
  const startIdx = normalizedContinuation ? stages.indexOf(normalizedContinuation.stage) : 0
  const enteredPhase4 = Boolean(normalizedContinuation) || remaining > 0

  for (let idx = Math.max(0, startIdx); enteredPhase4 && idx < stages.length; idx++) {
    const stage = stages[idx]!
    const stageCursor = normalizedContinuation && idx === startIdx ? normalizedContinuation.cursor : null
    const startOriginIdx = normalizedContinuation && idx === startIdx ? normalizedContinuation.originIndex : 0
    const startKeyIdx = normalizedContinuation && idx === startIdx ? normalizedContinuation.keyIndex : 0
    let resumeMinRevision = normalizedContinuation && idx === startIdx ? normalizedContinuation.snapshotMinRevision : undefined
    let resumeMinCreationTime = normalizedContinuation && idx === startIdx ? normalizedContinuation.snapshotMinCreationTime : undefined
    let resumeIdentityDigest = normalizedContinuation && idx === startIdx ? normalizedContinuation.snapshotIdentityDigest : undefined
    if (!remaining) {
      nextContinuation = {
        stage,
        cursor: stageCursor,
        ...(startOriginIdx > 0 ? { originIndex: startOriginIdx } : {}),
        ...(startKeyIdx > 0 ? { keyIndex: startKeyIdx } : {}),
        ...(resumeMinRevision !== undefined ? { snapshotMinRevision: resumeMinRevision } : {}),
        ...(resumeMinCreationTime !== undefined ? { snapshotMinCreationTime: resumeMinCreationTime } : {}),
        ...(resumeIdentityDigest ? { snapshotIdentityDigest: resumeIdentityDigest } : {}),
      }
      break
    }

    if (stage === 'unkeyed_snapshots') {
      if (scopedOriginPrefixes?.length) {
        let originCursor = stageCursor
        for (let originIdx = startOriginIdx; originIdx < scopedOriginPrefixes.length; originIdx++) {
          if (!remaining) {
            nextContinuation = { stage, cursor: originCursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          const range = originRangeFromPrefix(scopedOriginPrefixes[originIdx]!)!
          const batch = await readHopBatch(
            () => ctx.db.query('learnSourceSnapshots')
              .withIndex('by_rightsStatus_and_privateLocator', q =>
                q.eq('rightsStatus', 'permitted').gte('privateLocator', range.prefix).lt('privateLocator', range.upperBound)),
            originCursor, remaining, paginationState,
          )
          if (batch.deferred) {
            nextContinuation = { stage, cursor: batch.cursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          for (const snapshot of batch.page) {
            remaining = Math.max(0, remaining - 1)
            if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) continue
            if (snapshot.publicAccess) {
              if ((await pinnedSnapshotMatchesPending(snapshot)).matched) await invalidateSnapshotRow(snapshot)
              continue
            }
            const identity = await ctx.db.get(snapshot.sourceIdentityId)
            if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) continue
            if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) {
              await invalidateSnapshotRow(snapshot)
            }
          }
          if (!batch.done) {
            nextContinuation = { stage, cursor: batch.continueCursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          originCursor = null
        }
        if (nextContinuation) break
      }
      else {
        const batch = await readHopBatch(
          () => ctx.db.query('learnSourceSnapshots')
            .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
              q.eq('publicRightsKey', undefined).eq('rightsStatus', 'permitted')),
          stageCursor, remaining, paginationState,
        )
        if (batch.deferred) {
          nextContinuation = { stage, cursor: batch.cursor }
          break
        }
        for (const snapshot of batch.page) {
          remaining = Math.max(0, remaining - 1)
          if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) continue
          if (snapshot.publicAccess) {
            if ((await pinnedSnapshotMatchesPending(snapshot)).matched) await invalidateSnapshotRow(snapshot)
            continue
          }
          const identity = await ctx.db.get(snapshot.sourceIdentityId)
          if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) continue
          if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) {
            await invalidateSnapshotRow(snapshot)
          }
        }
        if (!batch.done) {
          nextContinuation = { stage, cursor: batch.continueCursor }
          break
        }
      }
    }
    else if (stage === 'unkeyed_identities') {
      if (scopedOriginPrefixes?.length) {
        const IDENTITY_BATCH_SIZE = 4
        let originCursor = stageCursor
        for (let originIdx = startOriginIdx; originIdx < scopedOriginPrefixes.length; originIdx++) {
          if (!remaining) {
            nextContinuation = {
              stage,
              cursor: originCursor,
              ...(originIdx > 0 ? { originIndex: originIdx } : {}),
              ...(resumeMinRevision !== undefined ? { snapshotMinRevision: resumeMinRevision } : {}),
              ...(resumeMinCreationTime !== undefined ? { snapshotMinCreationTime: resumeMinCreationTime } : {}),
              ...(resumeIdentityDigest ? { snapshotIdentityDigest: resumeIdentityDigest } : {}),
            }
            break
          }
          const range = originRangeFromPrefix(scopedOriginPrefixes[originIdx]!)!
          const batch = await readHopBatch(
            () => ctx.db.query('learnSourceIdentities')
              .withIndex('by_canonicalUrl', q =>
                q.gte('canonicalUrl', range.prefix).lt('canonicalUrl', range.upperBound)),
            originCursor, IDENTITY_BATCH_SIZE, paginationState,
          )
          if (batch.deferred) {
            nextContinuation = {
              stage,
              cursor: batch.cursor,
              ...(originIdx > 0 ? { originIndex: originIdx } : {}),
              ...(resumeMinRevision !== undefined ? { snapshotMinRevision: resumeMinRevision } : {}),
              ...(resumeMinCreationTime !== undefined ? { snapshotMinCreationTime: resumeMinCreationTime } : {}),
              ...(resumeIdentityDigest ? { snapshotIdentityDigest: resumeIdentityDigest } : {}),
            }
            break
          }
          let startIdentityIdx = 0
          if (resumeIdentityDigest) {
            const pageDigests = await Promise.all(batch.page.map(id => identityContinuationDigest(id._id)))
            const matchedIdx = pageDigests.indexOf(resumeIdentityDigest)
            if (matchedIdx >= 0) {
              startIdentityIdx = matchedIdx
            }
            else {
              // The previously paused identity was removed or shifted out of this page;
              // scan the current page from the start without applying its revision offset.
              resumeIdentityDigest = undefined
              resumeMinRevision = undefined
              resumeMinCreationTime = undefined
            }
          }
          let pausedMidBatch = false
          for (let i = startIdentityIdx; i < batch.page.length; i++) {
            const identity = batch.page[i]!
            if (!remaining) {
              nextContinuation = {
                stage,
                cursor: originCursor,
                ...(originIdx > 0 ? { originIndex: originIdx } : {}),
                snapshotMinRevision: -1,
                snapshotIdentityDigest: await identityContinuationDigest(identity._id),
              }
              pausedMidBatch = true
              break
            }
            const isResumedIdentity = Boolean(resumeIdentityDigest) && i === startIdentityIdx
            const effectiveMinRev = isResumedIdentity && resumeMinRevision !== undefined && resumeMinRevision >= 0
              ? resumeMinRevision
              : undefined
            const effectiveMinCt = isResumedIdentity ? resumeMinCreationTime : undefined
            resumeIdentityDigest = undefined
            resumeMinRevision = undefined
            resumeMinCreationTime = undefined

            if (identity.origin === 'folder_document' || identity.tombstonedAt !== undefined) {
              remaining = Math.max(0, remaining - 1)
              continue
            }

            const snapLimit = Math.max(1, Math.min(remaining, LEARN_PHASE_G_CLEANUP_BATCH_SIZE))
            let probe: Snapshot[]
            if (effectiveMinRev === undefined) {
              probe = await ctx.db.query('learnSourceSnapshots')
                .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
                  q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id))
                .take(snapLimit + 1)
            }
            else if (effectiveMinCt !== undefined) {
              const sameRev = await ctx.db.query('learnSourceSnapshots')
                .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
                  q.eq('userId', identity.userId)
                    .eq('sourceIdentityId', identity._id)
                    .eq('revision', effectiveMinRev)
                    .gt('_creationTime', effectiveMinCt))
                .take(snapLimit + 1)
              if (sameRev.length > snapLimit) {
                probe = sameRev
              }
              else {
                const laterRev = await ctx.db.query('learnSourceSnapshots')
                  .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
                    q.eq('userId', identity.userId)
                      .eq('sourceIdentityId', identity._id)
                      .gt('revision', effectiveMinRev))
                  .take((snapLimit + 1) - sameRev.length)
                probe = [...sameRev, ...laterRev]
              }
            }
            else {
              probe = await ctx.db.query('learnSourceSnapshots')
                .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
                  q.eq('userId', identity.userId)
                    .eq('sourceIdentityId', identity._id)
                    .gt('revision', effectiveMinRev))
                .take(snapLimit + 1)
            }

            const hasMoreForIdentity = probe.length > snapLimit
            const snaps = hasMoreForIdentity ? probe.slice(0, snapLimit) : probe
            if (snaps.length === 0) {
              remaining = Math.max(0, remaining - 1)
            }
            for (const snapshot of snaps) {
              remaining = Math.max(0, remaining - 1)
              if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) continue
              if (snapshot.publicAccess) {
                if ((await pinnedSnapshotMatchesPending(snapshot)).matched) {
                  await invalidateSnapshotRow(snapshot)
                }
                continue
              }
              if (!hasPublicEvidence(snapshot, identity)) continue
              if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) {
                await invalidateSnapshotRow(snapshot)
              }
            }

            if (hasMoreForIdentity) {
              const lastSnap = snaps[snaps.length - 1]!
              const peekSnap = probe[snapLimit]!
              nextContinuation = {
                stage,
                cursor: originCursor,
                ...(originIdx > 0 ? { originIndex: originIdx } : {}),
                snapshotMinRevision: lastSnap.revision,
                ...(peekSnap.revision === lastSnap.revision ? { snapshotMinCreationTime: lastSnap._creationTime } : {}),
                snapshotIdentityDigest: await identityContinuationDigest(identity._id),
              }
              pausedMidBatch = true
              break
            }
          }
          if (pausedMidBatch) break
          if (!batch.done) {
            nextContinuation = { stage, cursor: batch.continueCursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          originCursor = null
        }
        if (nextContinuation) break
      }
    }
    else if (stage === 'shared_hops_v2') {
      if (scopedOriginPrefixes?.length) {
        let originCursor = stageCursor
        for (let originIdx = startOriginIdx; originIdx < scopedOriginPrefixes.length; originIdx++) {
          if (!remaining) {
            nextContinuation = { stage, cursor: originCursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          const range = originRangeFromPrefix(scopedOriginPrefixes[originIdx]!)!
          const batch = await readHopBatch(
            () => ctx.db.query('phaseGSharedPublicSources')
              .withIndex('by_canonicalUrl', q =>
                q.gte('canonicalUrl', range.prefix).lt('canonicalUrl', range.upperBound)),
            originCursor, remaining, paginationState,
          )
          if (batch.deferred) {
            nextContinuation = { stage, cursor: batch.cursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          for (const row of batch.page) {
            remaining = Math.max(0, remaining - 1)
            if (row.rightsStatus !== 'permitted') continue
            if (await sharedCacheRowMatchesPending(row)) { await ctx.db.delete(row._id); invalidatePhaseGSharedRowCache(ctx) }
          }
          if (!batch.done) {
            nextContinuation = { stage, cursor: batch.continueCursor, ...(originIdx > 0 ? { originIndex: originIdx } : {}) }
            break
          }
          originCursor = null
        }
        if (nextContinuation) break
      }
      else {
        const batch = await readHopBatch(
          () => ctx.db.query('phaseGSharedPublicSources')
            .withIndex('by_canonicalUrl', q => q.gte('canonicalUrl', 'https://').lt('canonicalUrl', 'https:/0')),
          stageCursor, remaining, paginationState,
        )
        if (batch.deferred) {
          nextContinuation = { stage, cursor: batch.cursor }
          break
        }
        for (const row of batch.page) {
          remaining = Math.max(0, remaining - 1)
          if (row.rightsStatus !== 'permitted') continue
          if (await sharedCacheRowMatchesPending(row)) { await ctx.db.delete(row._id); invalidatePhaseGSharedRowCache(ctx) }
        }
        if (!batch.done) {
          nextContinuation = { stage, cursor: batch.continueCursor }
          break
        }
      }
    }
    else if (stage === 'shared_redirect_hops') {
      const batch = await readHopBatch(
        () => ctx.db.query('phaseGSharedPublicSources')
          .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted')),
        stageCursor, remaining, paginationState,
      )
      if (batch.deferred) {
        nextContinuation = { stage, cursor: batch.cursor }
        break
      }
      for (const row of batch.page) {
        remaining = Math.max(0, remaining - 1)
        if (row.rightsStatus !== 'permitted') continue
        if (await sharedCacheRowMatchesPending(row)) { await ctx.db.delete(row._id); invalidatePhaseGSharedRowCache(ctx) }
      }
      if (!batch.done) {
        nextContinuation = { stage, cursor: batch.continueCursor }
        break
      }
    }
    else if (stage === 'folderless_hops') {
      const batch = await readHopBatch(
        () => ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted')),
        stageCursor, remaining, paginationState,
      )
      if (batch.deferred) {
        nextContinuation = { stage, cursor: batch.cursor }
        break
      }
      for (const source of batch.page) {
        remaining = Math.max(0, remaining - 1)
        if (source.rightsStatus !== 'prohibited' && (await folderlessMatchesPending(source)).matched) {
          await invalidateFolderlessRow(source)
        }
      }
      if (!batch.done) {
        nextContinuation = { stage, cursor: batch.continueCursor }
        break
      }
    }
    else if (stage === 'snapshot_rights_keys') {
      let keyCursor = stageCursor
      for (let keyIdx = startKeyIdx; keyIdx < pendingKeys.length; keyIdx++) {
        if (!remaining) {
          nextContinuation = { stage, cursor: keyCursor, ...(keyIdx > 0 ? { keyIndex: keyIdx } : {}) }
          break
        }
        const key = pendingKeys[keyIdx]!
        const batch = await readHopBatch(
          () => ctx.db.query('phaseGSnapshotRightsKeys')
            .withIndex('by_rightsKey_and_rightsStatus', q => q.eq('rightsKey', key).eq('rightsStatus', 'permitted')),
          keyCursor, remaining, paginationState,
        )
        if (batch.deferred) {
          nextContinuation = { stage, cursor: batch.cursor, ...(keyIdx > 0 ? { keyIndex: keyIdx } : {}) }
          break
        }
        for (const keyRow of batch.page) {
          remaining = Math.max(0, remaining - 1)
          const snapshot = await ctx.db.get(keyRow.sourceSnapshotId)
          if (!snapshot || snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) {
            await ctx.db.delete(keyRow._id)
            continue
          }
          if (snapshot.publicAccess) {
            if ((await pinnedSnapshotMatchesPending(snapshot)).matched) await invalidateSnapshotRow(snapshot)
          }
          else {
            const identity = await ctx.db.get(snapshot.sourceIdentityId)
            if (!identity || identity.origin === 'folder_document') continue
            if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) await invalidateSnapshotRow(snapshot)
          }
        }
        if (!batch.done) {
          nextContinuation = { stage, cursor: batch.continueCursor, ...(keyIdx > 0 ? { keyIndex: keyIdx } : {}) }
          break
        }
        keyCursor = null
      }
      if (nextContinuation) break
    }
    else {
      const batch = await readHopBatch(
        () => ctx.db.query('learnSourceSnapshots')
          .withIndex('by_hasRedirectHops_and_rightsStatus_and_evidencePurgedAt', q =>
            q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted').eq('evidencePurgedAt', undefined)),
        stageCursor, remaining, paginationState,
      )
      if (batch.deferred) {
        nextContinuation = { stage, cursor: batch.cursor }
        break
      }
      for (const snapshot of batch.page) {
        remaining = Math.max(0, remaining - 1)
        if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) continue
        if (snapshot.publicAccess) {
          if ((await pinnedSnapshotMatchesPending(snapshot)).matched) await invalidateSnapshotRow(snapshot)
        }
        else {
          const identity = await ctx.db.get(snapshot.sourceIdentityId)
          if (!identity || identity.origin === 'folder_document') continue
          if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) await invalidateSnapshotRow(snapshot)
        }
      }
      if (!batch.done) {
        nextContinuation = { stage, cursor: batch.continueCursor }
        break
      }
    }
  }

  for (const [voidId, ownerId] of affectedVoids) {
    const voidRow = await ctx.db.get(voidId)
    if (voidRow && voidRow.userId === ownerId && voidRow.status === 'active') {
      await ctx.db.patch(voidRow._id, {
        revision: voidRow.revision + 1,
        updatedAt: now,
      })
    }
  }

  const versionedNextContinuation: RightsSweepContinuation | undefined = nextContinuation
    ? { sweepFormatVersion: PHASE_G_RIGHTS_SWEEP_FORMAT_VERSION, ...nextContinuation }
    : undefined
  const hasMore = enteredPhase4 ? versionedNextContinuation !== undefined : !remaining
  return {
    invalidatedOwnerSources,
    hasMore,
    nextContinuation: versionedNextContinuation,
    downstreamWorkUsed: downstreamWorkBudget.used,
  }
}
