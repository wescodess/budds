import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { deriveCanonicalRepresentationUrl, deriveCanonicalRightsUrl, type SourceGrant } from '../../shared/learn-phase-g-discovery'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_STORAGE_VERSION,
} from '../../shared/learn-phase-g-capabilities'
import { privacyDigest } from './learnPrivacyDigest'

type ReadCtx = Pick<QueryCtx, 'db'>
type Shared = Doc<'phaseGSharedPublicSources'>
type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>

const DEFAULT_RIGHTS_POLICY_VERSION = 'learn-v2.rights.v2'
const MAX_STORED_GRANTS = 12
const AMBIGUOUS_EVIDENCE_SCAN_LIMIT = 128
const IDENTITY_SNAPSHOT_SCAN_LIMIT = 64
export const PHASE_G_INLINE_BACKFILL_LIMIT = 16
export const PHASE_G_BACKFILL_BATCH_SIZE = 32
export const PHASE_G_RIGHTS_SWEEP_FORMAT_VERSION = 2 as const
export const PHASE_G_PERMIT_BRIDGE_USER_ID = '__learn_phase_g_permit_bridge__'
export const PHASE_G_PERMIT_BRIDGE_KEY_HASH = 'phase-g:publisher-permit-bridge'

export function isPhaseGMetaKey(canonicalUrl: string): boolean {
  return canonicalUrl.startsWith('meta:')
}

export function deriveOriginRange(rawUrl: string | undefined): { prefix: string, upperBound: string } | null {
  if (!rawUrl) return null
  const canonical = deriveCanonicalRightsUrl(rawUrl)
  if (!canonical) return null
  const origin = new URL(canonical).origin
  return {
    prefix: `${origin}/`,
    // '/' is ASCII 0x2F; '0' is ASCII 0x30, yielding an exact origin-prefix range.
    upperBound: `${origin}0`,
  }
}

export function originRangeFromPrefix(prefix: string): { prefix: string, upperBound: string } | null {
  try {
    const parsed = new URL(prefix)
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password
      || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
      return null
    }
    return {
      prefix: `${parsed.origin}/`,
      upperBound: `${parsed.origin}0`,
    }
  }
  catch {
    return null
  }
}

export function deriveOriginPrefixes(urls: ReadonlyArray<string | undefined>, limit = 8): string[] {
  const prefixes = new Set<string>()
  for (const url of urls) {
    const range = deriveOriginRange(url)
    if (range) {
      prefixes.add(range.prefix)
      if (prefixes.size >= limit) break
    }
  }
  return [...prefixes].sort()
}

export type StoredRightsGrant = {
  key: string
  revision: number
  pathOnly?: true
}

/**
 * True ONLY when a grant list spans more than one distinct URL (actual redirect
 * chain: >1 distinct path key or >1 distinct representation key), NOT merely
 * because a single non-redirected URL carries both a pathOnly grant and a
 * representation (`repr:`) grant.
 */
export function hasRedirectHopGrants(grants: readonly StoredRightsGrant[] | undefined): boolean {
  if (!grants?.length) return false
  const pathKeys = new Set<string>()
  const reprKeys = new Set<string>()
  for (const grant of grants) {
    if (grant.key.startsWith('repr:')) reprKeys.add(grant.key)
    else pathKeys.add(grant.key)
  }
  return pathKeys.size > 1 || reprKeys.size > 1
}

export type LiveRightsGrant = StoredRightsGrant & {
  id: Id<'phaseGSharedPublicSources'>
}

export type RightsSweep = {
  id: Id<'phaseGSharedPublicSources'>
  revision: number
  pathKey?: string
  contentKey?: string
  rightsMetadataHash?: string
  denied?: true
}

export type RightsSweepContinuation = {
  sweepFormatVersion?: typeof PHASE_G_RIGHTS_SWEEP_FORMAT_VERSION
  stage: 'unkeyed_snapshots' | 'unkeyed_identities' | 'shared_hops' | 'shared_hops_v2' | 'shared_redirect_hops' | 'folderless_hops' | 'snapshot_rights_keys' | 'snapshot_hops'
  cursor: string | null
  originIndex?: number
  keyIndex?: number
  snapshotMinRevision?: number
  snapshotMinCreationTime?: number
  snapshotIdentityDigest?: string
}

// The URL index has two disjoint namespaces. HTTPS keys are evictable cache
// entries. Digest keys are durable access records and never contain locators.
export async function sourceRightsKey(url: string | undefined) {
  const canonical = deriveCanonicalRightsUrl(url)
  return canonical ? privacyDigest(['phase-g.access.v1', canonical]) : null
}

function hasRepresentationQuery(url: string | undefined): boolean {
  const repr = deriveCanonicalRepresentationUrl(url)
  const path = deriveCanonicalRightsUrl(url)
  return Boolean(repr && path && repr !== path)
}

// Opaque representation digest including normalized query parameters so
// distinct resources such as /view, /view?article=1, and /view?article=2 never
// collide on content/licence corrections while NEVER persisting raw query strings.
export async function sourceRepresentationRightsKey(url: string | undefined) {
  const repr = deriveCanonicalRepresentationUrl(url)
  if (!repr) return null
  return `repr:${await privacyDigest(['phase-g.repr.v1', repr])}`
}

export function sourceContentKey(hash: string) {
  return privacyDigest(['phase-g.content.v1', hash.trim().toLowerCase().replace(/^sha256:/u, '')])
}

export function sourceRightsMetadataKey(metadata: {
  rightsProvenance?: string
  license?: string
  licenseUrl?: string
  rightsPolicyVersion?: string
}) {
  const provenance = metadata.rightsProvenance?.trim().toLowerCase() || ''
  const license = metadata.license?.trim().toUpperCase() || ''
  const rawLicenseUrl = metadata.licenseUrl?.trim() || ''
  const licenseUrl = (rawLicenseUrl ? deriveCanonicalRightsUrl(rawLicenseUrl) : null) ?? rawLicenseUrl
  const policyVersion = metadata.rightsPolicyVersion?.trim() || DEFAULT_RIGHTS_POLICY_VERSION
  return privacyDigest(['phase-g.rights-meta.v1', provenance, license, licenseUrl, policyVersion])
}

const transactionSharedRows = new WeakMap<ReadCtx['db'], Map<string, Promise<Shared | null>>>()

export function invalidatePhaseGSharedRowCache(ctx: ReadCtx) {
  transactionSharedRows.delete(ctx.db)
}

function sharedRow(ctx: ReadCtx, key: string): Promise<Shared | null> {
  let cache = transactionSharedRows.get(ctx.db)
  if (!cache) {
    cache = new Map()
    transactionSharedRows.set(ctx.db, cache)
  }
  let row = cache.get(key)
  if (!row) {
    row = ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', key)).unique()
      .catch((error) => {
        cache!.delete(key)
        throw error
      })
    cache.set(key, row)
  }
  return row
}

const SNAPSHOT_RIGHTS_SENTINEL_KEYS = new Set(['local', 'purged', 'denied'])

export function extractSnapshotRightsKeys(
  publicAccess: Snapshot['publicAccess'] | undefined,
  primaryRightsKey?: string,
  extraKeys?: readonly (string | null | undefined)[],
): string[] {
  const keys = new Set<string>()
  const add = (key: string | null | undefined) => {
    if (!key || SNAPSHOT_RIGHTS_SENTINEL_KEYS.has(key)) return
    keys.add(key)
  }
  if (publicAccess) {
    add(publicAccess.submitted.key)
    add(publicAccess.fetched.key)
    for (const hop of publicAccess.hops ?? []) add(hop.key)
  }
  add(primaryRightsKey)
  for (const key of extraKeys ?? []) add(key)
  return [...keys]
}

export function hasSnapshotRightsKeys(
  snapshot: Pick<Snapshot, 'publicAccess' | 'publicRightsKey'>,
): boolean {
  return extractSnapshotRightsKeys(snapshot.publicAccess, snapshot.publicRightsKey).length > 0
}

export async function syncSnapshotRightsKeys(
  ctx: MutationCtx,
  args: {
    userId: string
    sourceSnapshotId: Id<'learnSourceSnapshots'>
    publicAccess?: Snapshot['publicAccess']
    primaryRightsKey?: string
    extraKeys?: readonly (string | null | undefined)[]
    rightsStatus: 'permitted' | 'prohibited' | 'unknown'
    now: number
    alreadyMarkedIndexed?: boolean
  },
) {
  const desired = new Set(extractSnapshotRightsKeys(args.publicAccess, args.primaryRightsKey, args.extraKeys))
  const existing = await ctx.db.query('phaseGSnapshotRightsKeys')
    .withIndex('by_sourceSnapshotId', q => q.eq('sourceSnapshotId', args.sourceSnapshotId))
    .take(32)
  const kept = new Set<string>()
  for (const row of existing) {
    if (!desired.has(row.rightsKey) || kept.has(row.rightsKey)) {
      await ctx.db.delete(row._id)
      continue
    }
    kept.add(row.rightsKey)
    if (row.rightsStatus !== args.rightsStatus || row.userId !== args.userId) {
      await ctx.db.patch(row._id, {
        rightsStatus: args.rightsStatus,
        userId: args.userId,
      })
    }
  }
  for (const rightsKey of desired) {
    if (kept.has(rightsKey)) continue
    await ctx.db.insert('phaseGSnapshotRightsKeys', {
      userId: args.userId,
      sourceSnapshotId: args.sourceSnapshotId,
      rightsKey,
      rightsStatus: args.rightsStatus,
      createdAt: args.now,
    })
  }
  if (!args.alreadyMarkedIndexed) {
    const snapshot = await ctx.db.get(args.sourceSnapshotId)
    if (snapshot && snapshot.rightsKeysIndexed !== true) {
      await ctx.db.patch(snapshot._id, { rightsKeysIndexed: true as const })
    }
  }
}

export async function deleteSnapshotRightsKeys(
  ctx: MutationCtx,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
) {
  while (true) {
    const batch = await ctx.db.query('phaseGSnapshotRightsKeys')
      .withIndex('by_sourceSnapshotId', q => q.eq('sourceSnapshotId', sourceSnapshotId))
      .take(32)
    if (batch.length === 0) break
    for (const row of batch) await ctx.db.delete(row._id)
    if (batch.length < 32) break
  }
}

export async function backfillSharedPublicSourceRow(
  ctx: MutationCtx,
  row: Shared,
): Promise<'backfilled_cache' | 'marked_authority' | 'marked_meta' | 'skipped'> {
  if (row.normalizedPathKey !== undefined) return 'skipped'
  if (isPhaseGMetaKey(row.canonicalUrl)) {
    await ctx.db.patch(row._id, { normalizedPathKey: 'meta' })
    invalidatePhaseGSharedRowCache(ctx)
    return 'marked_meta'
  }
  if (row.canonicalUrl.startsWith('sha256:') || row.canonicalUrl.startsWith('repr:')) {
    await ctx.db.patch(row._id, { normalizedPathKey: 'authority' })
    invalidatePhaseGSharedRowCache(ctx)
    return 'marked_authority'
  }
  const pathKey = await sourceRightsKey(row.canonicalUrl)
  await ctx.db.patch(row._id, { normalizedPathKey: pathKey ?? 'invalid' })
  invalidatePhaseGSharedRowCache(ctx)
  return 'backfilled_cache'
}

// Enabled-mode handoff: stamps any active ordinary fetch leases acquired BEFORE
// Phase G enablement with the negative rollback-provenance sentinel so if Phase
// G enables and rolls back before those leases commit, commitFetchResult still
// pins every visited hop into publicAccess and phaseGSnapshotRightsKeys.
export async function stampActivePreEnablementFetchLeases(
  ctx: MutationCtx,
  now = Date.now(),
): Promise<number> {
  if (!HAS_PHASE_G_CAPABILITIES) return 0
  const cutoff = Math.min(now, Date.now())
  const activeLeases = await ctx.db.query('learnSourceFetchLeases')
    .withIndex('by_expiresAt', q => q.gt('expiresAt', cutoff))
    .take(32)
  const unversioned = activeLeases.filter(
    lease => lease.observationVersion === undefined && lease.permitBridge !== true,
  )
  if (!unversioned.length) return 0
  const obs = await latestObservation(ctx)
  const sentinel = -(obs + 1)
  for (const lease of unversioned) {
    await ctx.db.patch(lease._id, { observationVersion: sentinel })
  }
  return unversioned.length
}

// O(1) void- and owner-level rollback guard: stamps `phaseGDownstreamAuditPending: true`
// onto both the Learning Void and its owner `users` row whenever Phase G source
// migration or a carried-fetch withdrawal touches a web snapshot in that void,
// so interrupted downstream migrations stay fail-closed across rollback (even on
// surfaces that only hold the already-loaded `observedLearnOwner`) with zero
// extra reads on ordinary all-off voids (`phaseGDownstreamAuditPending === undefined`).
export async function markLearningVoidDownstreamAuditPending(
  ctx: MutationCtx,
  learningVoidId: Id<'learningVoids'>,
): Promise<boolean> {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid) {
    return false
  }
  let stamped = false
  if (learningVoid.phaseGDownstreamAuditPending !== true) {
    await ctx.db.patch(learningVoid._id, { phaseGDownstreamAuditPending: true as const })
    stamped = true
  }
  const owner = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', learningVoid.userId))
    .unique()
  if (owner && owner.phaseGDownstreamAuditPending !== true) {
    await ctx.db.patch(owner._id, { phaseGDownstreamAuditPending: true as const })
    stamped = true
  }
  return stamped
}

// Pre-activation migration helper: stamps normalized canonical provenance onto a
// single unkeyed permitted snapshot (and tracks its live excerpts) so Phase G
// rollback suppresses every pre-existing web snapshot immediately pre-drain with
// zero runtime barrier table and exact +0 off-mode ordinary parity.
export async function backfillSnapshotProvenanceRow(
  ctx: MutationCtx,
  snapshot: Snapshot,
  loadedIdentity?: Identity | null,
): Promise<'backfilled_web' | 'marked_non_web' | 'marked_purged' | 'skipped'> {
  if (snapshot.rightsKeysIndexed === true && (snapshot.publicRightsKey !== undefined || snapshot.publicAccess !== undefined)) {
    return 'skipped'
  }
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (snapshot.evidencePurgedAt !== undefined
    || snapshot.status === 'rejected' || snapshot.status === 'unavailable'
    || eff === 'rejected' || eff === 'unavailable') {
    if (hasSnapshotRightsKeys(snapshot)) {
      await deleteSnapshotRightsKeys(ctx, snapshot._id)
    }
    await ctx.db.patch(snapshot._id, {
      publicRightsKey: 'purged',
      rightsKeysIndexed: true as const,
      ...(snapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
    })
    return 'marked_purged'
  }
  if (snapshot.publicAccess !== undefined || snapshot.publicRightsKey !== undefined) {
    if (!hasSnapshotRightsKeys(snapshot)) {
      await ctx.db.patch(snapshot._id, { rightsKeysIndexed: true as const })
      return snapshot.publicRightsKey === 'purged' ? 'marked_purged' : 'marked_non_web'
    }
    const identity = loadedIdentity !== undefined ? loadedIdentity : await ctx.db.get(snapshot.sourceIdentityId)
    const submittedUrl = identity ? (identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator) : undefined
    const fetchedUrl = snapshot.privateLocator ?? snapshot.publicLocator ?? submittedUrl
    const [submittedPathKey, fetchedPathKey, submittedReprKey, fetchedReprKey] = await Promise.all([
      sourceRightsKey(submittedUrl),
      sourceRightsKey(fetchedUrl),
      sourceRepresentationRightsKey(submittedUrl),
      sourceRepresentationRightsKey(fetchedUrl),
    ])
    let upgradedPublicAccess = snapshot.publicAccess
    let publicAccessChanged = false
    if (upgradedPublicAccess) {
      const hopsMap = new Map<string, StoredRightsGrant>()
      for (const hop of upgradedPublicAccess.hops ?? [upgradedPublicAccess.submitted, upgradedPublicAccess.fetched]) {
        hopsMap.set(hop.key, hop)
      }
      if (!hopsMap.has(upgradedPublicAccess.submitted.key)) {
        hopsMap.set(upgradedPublicAccess.submitted.key, upgradedPublicAccess.submitted)
        publicAccessChanged = true
      }
      if (!hopsMap.has(upgradedPublicAccess.fetched.key)) {
        hopsMap.set(upgradedPublicAccess.fetched.key, upgradedPublicAccess.fetched)
        publicAccessChanged = true
      }
      if (fetchedReprKey && !hopsMap.has(fetchedReprKey)) {
        hopsMap.set(fetchedReprKey, { key: fetchedReprKey, revision: upgradedPublicAccess.fetched.revision })
        publicAccessChanged = true
      }
      if (submittedReprKey && !hopsMap.has(submittedReprKey)) {
        hopsMap.set(submittedReprKey, { key: submittedReprKey, revision: upgradedPublicAccess.submitted.revision })
        publicAccessChanged = true
      }
      if (publicAccessChanged) {
        upgradedPublicAccess = {
          ...upgradedPublicAccess,
          hops: [...hopsMap.values()],
        }
      }
    }
    await ctx.db.patch(snapshot._id, {
      ...(publicAccessChanged && upgradedPublicAccess ? { publicAccess: upgradedPublicAccess } : {}),
      rightsKeysIndexed: true as const,
    })
    await syncSnapshotRightsKeys(ctx, {
      userId: snapshot.userId,
      sourceSnapshotId: snapshot._id,
      publicAccess: upgradedPublicAccess,
      primaryRightsKey: snapshot.publicRightsKey,
      extraKeys: [submittedPathKey, fetchedPathKey, submittedReprKey, fetchedReprKey],
      rightsStatus: snapshot.rightsStatus ?? 'permitted',
      now: snapshot.updatedAt ?? snapshot.createdAt,
      alreadyMarkedIndexed: true,
    })
    const excerpts = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', snapshot.userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined))
      .take(4)
    for (const excerpt of excerpts) {
      if (excerpt.rightsStatus === 'permitted' && excerpt.publicRightsTracked !== true) {
        await ctx.db.patch(excerpt._id, { publicRightsTracked: true as const })
      }
    }
    await markLearningVoidDownstreamAuditPending(ctx, snapshot.learningVoidId)
    return 'backfilled_web'
  }
  if (snapshot.status === 'candidate' && !snapshot.contentHash) {
    await ctx.db.patch(snapshot._id, { publicRightsKey: 'local', rightsKeysIndexed: true as const })
    return 'marked_non_web'
  }
  const identity = loadedIdentity !== undefined ? loadedIdentity : await ctx.db.get(snapshot.sourceIdentityId)
  if (!identity || identity.tombstonedAt !== undefined) {
    await ctx.db.patch(snapshot._id, {
      publicRightsKey: 'purged',
      rightsKeysIndexed: true as const,
      ...(snapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
    })
    return 'marked_purged'
  }
  if (identity.origin === 'folder_document' || !hasSnapshotPublicWebEvidence(snapshot, identity)) {
    await ctx.db.patch(snapshot._id, { publicRightsKey: 'local', rightsKeysIndexed: true as const })
    return 'marked_non_web'
  }
  const submittedUrl = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
  const fetchedUrl = snapshot.privateLocator ?? snapshot.publicLocator ?? submittedUrl
  const [submittedPathKey, fetchedPathKey, submittedReprKey, fetchedReprKey] = await Promise.all([
    sourceRightsKey(submittedUrl),
    sourceRightsKey(fetchedUrl),
    sourceRepresentationRightsKey(submittedUrl),
    sourceRepresentationRightsKey(fetchedUrl),
  ])
  if (!fetchedPathKey || !fetchedReprKey) {
    await ctx.db.patch(snapshot._id, { publicRightsKey: 'local', rightsKeysIndexed: true as const })
    return 'marked_non_web'
  }
  const submittedGrant: StoredRightsGrant = {
    key: submittedPathKey ?? fetchedPathKey,
    revision: 0,
    pathOnly: true,
  }
  const fetchedGrant: StoredRightsGrant = {
    key: fetchedPathKey,
    revision: 0,
    pathOnly: true,
  }
  const hopsMap = new Map<string, StoredRightsGrant>()
  hopsMap.set(submittedGrant.key, submittedGrant)
  hopsMap.set(fetchedGrant.key, fetchedGrant)
  hopsMap.set(fetchedReprKey, { key: fetchedReprKey, revision: 0 })
  if (submittedReprKey && !hopsMap.has(submittedReprKey)) {
    hopsMap.set(submittedReprKey, { key: submittedReprKey, revision: 0 })
  }
  const needsHopIndex = Boolean(
    (submittedPathKey && submittedPathKey !== fetchedPathKey)
    || (submittedReprKey && submittedReprKey !== fetchedReprKey)
    || hasRepresentationQuery(submittedUrl)
    || hasRepresentationQuery(fetchedUrl),
  )
  const publicAccess = {
    submitted: submittedGrant,
    fetched: fetchedGrant,
    hops: [...hopsMap.values()],
    backfilled: true as const,
  }
  await ctx.db.patch(snapshot._id, {
    publicAccess,
    publicRightsKey: fetchedReprKey,
    publicRightsRevision: 0,
    rightsKeysIndexed: true as const,
    ...(needsHopIndex ? { hasRedirectHops: true as const } : {}),
  })
  await syncSnapshotRightsKeys(ctx, {
    userId: snapshot.userId,
    sourceSnapshotId: snapshot._id,
    publicAccess,
    primaryRightsKey: fetchedReprKey,
    rightsStatus: 'permitted',
    now: snapshot.updatedAt ?? snapshot.createdAt,
    alreadyMarkedIndexed: true,
  })
  const excerpts = await ctx.db.query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
      q.eq('userId', snapshot.userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined))
    .take(4)
  for (const excerpt of excerpts) {
    if (excerpt.rightsStatus === 'permitted' && excerpt.publicRightsTracked !== true) {
      await ctx.db.patch(excerpt._id, { publicRightsTracked: true as const })
    }
  }
  await markLearningVoidDownstreamAuditPending(ctx, snapshot.learningVoidId)
  return 'backfilled_web'
}

// Read-only bounded probe used by enabled-mode Phase G query gates to fail closed
// whenever more than PHASE_G_INLINE_BACKFILL_LIMIT unindexed permitted snapshots
// or unnormalized permitted shared-cache rows remain.
export async function hasPendingPhaseGProvenanceBackfillOverflow(ctx: ReadCtx): Promise<boolean> {
  const [snapProbe, sharedProbe] = await Promise.all([
    ctx.db.query('learnSourceSnapshots')
      .withIndex('by_rightsKeysIndexed_and_rightsStatus', q =>
        q.eq('rightsKeysIndexed', undefined).eq('rightsStatus', 'permitted'))
      .take(PHASE_G_INLINE_BACKFILL_LIMIT + 1),
    ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', undefined).eq('rightsStatus', 'permitted'))
      .take(PHASE_G_INLINE_BACKFILL_LIMIT + 1),
  ])
  return snapProbe.length + sharedProbe.length > PHASE_G_INLINE_BACKFILL_LIMIT
}

// Enabled-mode Phase G admission gate: transparently backfills 1..16 unindexed
// permitted snapshots (both legacy unkeyed and prior-format already-keyed rows
// missing phaseGSnapshotRightsKeys) and unnormalized shared-cache rows
// in-transaction, stamps any active pre-enablement ordinary fetch leases, and
// fails closed when >16 legacy rows remain so no live Phase G discovery or fetch
// lease can run while legacy web snapshots or encoded cache rows are unindexed.
export async function ensurePhaseGProvenanceBackfilled(
  ctx: MutationCtx,
): Promise<{ ok: true, backfilled: number } | { ok: false, reason: 'provenance_backfill_required' }> {
  const [snapProbe, sharedProbe] = await Promise.all([
    ctx.db.query('learnSourceSnapshots')
      .withIndex('by_rightsKeysIndexed_and_rightsStatus', q =>
        q.eq('rightsKeysIndexed', undefined).eq('rightsStatus', 'permitted'))
      .take(PHASE_G_INLINE_BACKFILL_LIMIT + 1),
    ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', undefined).eq('rightsStatus', 'permitted'))
      .take(PHASE_G_INLINE_BACKFILL_LIMIT + 1),
  ])
  if (snapProbe.length + sharedProbe.length > PHASE_G_INLINE_BACKFILL_LIMIT) {
    return { ok: false, reason: 'provenance_backfill_required' }
  }
  let backfilled = 0
  for (const snapshot of snapProbe) {
    const outcome = await backfillSnapshotProvenanceRow(ctx, snapshot)
    if (outcome === 'backfilled_web') backfilled++
  }
  for (const shared of sharedProbe) {
    const outcome = await backfillSharedPublicSourceRow(ctx, shared)
    if (outcome === 'backfilled_cache') backfilled++
  }
  if (HAS_PHASE_G_CAPABILITIES) {
    await stampActivePreEnablementFetchLeases(ctx)
  }
  return { ok: true, backfilled }
}

export async function runPhaseGProvenanceBackfillBatch(
  ctx: MutationCtx,
  batchSize = PHASE_G_BACKFILL_BATCH_SIZE,
) {
  const clamped = Math.max(1, Math.min(64, Math.floor(batchSize)))
  const snapProbe = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_rightsKeysIndexed_and_rightsStatus', q =>
      q.eq('rightsKeysIndexed', undefined).eq('rightsStatus', 'permitted'))
    .take(clamped + 1)
  const snapPage = snapProbe.slice(0, clamped)
  let backfilledWeb = 0
  let markedNonWeb = 0
  let markedPurged = 0
  for (const snapshot of snapPage) {
    const outcome = await backfillSnapshotProvenanceRow(ctx, snapshot)
    if (outcome === 'backfilled_web') backfilledWeb++
    else if (outcome === 'marked_non_web') markedNonWeb++
    else if (outcome === 'marked_purged') markedPurged++
  }
  const sharedBudget = clamped - snapPage.length
  let sharedProcessed = 0
  let moreShared: boolean
  if (sharedBudget > 0) {
    const sharedProbe = await ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', undefined).eq('rightsStatus', 'permitted'))
      .take(sharedBudget + 1)
    const sharedPage = sharedProbe.slice(0, sharedBudget)
    for (const shared of sharedPage) {
      const outcome = await backfillSharedPublicSourceRow(ctx, shared)
      if (outcome === 'backfilled_cache') backfilledWeb++
    }
    sharedProcessed = sharedPage.length
    moreShared = sharedProbe.length > sharedBudget
  }
  else {
    moreShared = (await ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', undefined).eq('rightsStatus', 'permitted'))
      .first()) !== null
  }
  if (HAS_PHASE_G_CAPABILITIES) {
    await stampActivePreEnablementFetchLeases(ctx)
  }
  return {
    processed: snapPage.length + sharedProcessed,
    backfilledWeb,
    markedNonWeb,
    markedPurged,
    hasMore: snapProbe.length > clamped || moreShared,
  }
}

// Exact symmetric rights-metadata check against an authoritative Phase G observation:
// - Phase G / lease-admitted snapshots persist `publicAccess.rightsMetadataHash`
//   and compare exact hashes across all 4 transitions (CC0->CC0, PDM->PDM,
//   CC0->PDM, PDM->CC0).
// - Conservative symmetric revalidation policy (Learn Standard #2, #483 §3):
//   legacy pre-Phase-G ordinary snapshots do not store license identity (#642
//   Condition 4 off-mode write parity), so CC0 vs. PDM is indistinguishable
//   from stored fields alone. Rather than assuming CC0 over PDM, any snapshot
//   lacking `publicAccess.rightsMetadataHash` fails closed (requires
//   revalidation) once an authoritative Phase G observation establishes a
//   `rightsMetadataHash`, while unobserved ordinary snapshots remain permitted.
export function ordinarySnapshotMatchesObservedRightsMetadata(
  snapshot: Snapshot,
  observedRightsMetadataHash: string | undefined,
): boolean {
  if (!observedRightsMetadataHash) return true
  const storedHash = snapshot.publicAccess?.rightsMetadataHash
  if (storedHash !== undefined) {
    return storedHash === observedRightsMetadataHash
  }
  return false
}

function hasStoredContentHash(row: Shared | null | undefined): boolean {
  return Boolean(row && row.contentHash.trim().length > 0)
}

async function resolveRightsMetadataHash(root: Shared | null, cache: Shared | null) {
  const rootHasContent = hasStoredContentHash(root)
  const cacheHasContent = hasStoredContentHash(cache)
  if (rootHasContent && root?.rightsMetadataHash) return root.rightsMetadataHash
  if (cacheHasContent && cache?.rightsStatus === 'permitted') {
    return await sourceRightsMetadataKey({
      rightsProvenance: cache.rightsProvenance,
      license: cache.license,
      licenseUrl: cache.licenseUrl,
    })
  }
  if (rootHasContent && root?.rightsStatus === 'permitted'
    && (root.rightsProvenance === 'link_license' || root.rightsProvenance === 'html_license')) {
    return await sourceRightsMetadataKey({
      rightsProvenance: root.rightsProvenance,
      license: root.license,
      licenseUrl: root.licenseUrl,
    })
  }
  return undefined
}

// A dispatch cannot know its redirect targets yet. Snapshot a monotonic
// observation sequence, then compare only the URLs actually visited.
export async function latestObservation(ctx: ReadCtx) {
  return (await ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first())?.observationVersion ?? 0
}

export async function readAuthority(ctx: ReadCtx, url: string | undefined) {
  const canonical = deriveCanonicalRightsUrl(url)
  const key = await sourceRightsKey(canonical ?? undefined)
  if (!canonical || !key) return null
  const [root, cache] = await Promise.all([sharedRow(ctx, key), sharedRow(ctx, canonical)])
  const record = root ?? cache // pre-index records carry their own withdrawal barrier
  const rootHasContent = hasStoredContentHash(root)
  const cacheHasContent = hasStoredContentHash(cache)
  return {
    key,
    root,
    cache,
    revision: record?.rightsRevision ?? 0,
    denied: record?.rightsStatus === 'prohibited' || cache?.rightsStatus === 'prohibited',
    contentKey: rootHasContent ? root!.contentHash : (cacheHasContent ? await sourceContentKey(cache!.contentHash) : undefined),
    rightsMetadataHash: await resolveRightsMetadataHash(root, cache),
  }
}

export type Authority = NonNullable<Awaited<ReturnType<typeof readAuthority>>>

// True ONLY when a bare-path authority row carries positive evidence of legacy
// representation content (non-empty contentHash) rather than being an empty
// pathOnly barrier created for query-bearing siblings.
function hasLegacyContentAuthority(entry: Authority | null | undefined): entry is Authority {
  return Boolean(entry && (hasStoredContentHash(entry.root) || hasStoredContentHash(entry.cache)))
}

export async function readRepresentationAuthority(
  ctx: ReadCtx,
  url: string | undefined,
  bareCache?: Shared | null,
): Promise<Authority | null> {
  const repr = deriveCanonicalRepresentationUrl(url)
  const path = deriveCanonicalRightsUrl(url)
  const key = await sourceRepresentationRightsKey(repr ?? undefined)
  if (!repr || !path || !key) return null
  const isBarePath = repr === path
  const [root, cache] = await Promise.all([
    sharedRow(ctx, key),
    isBarePath
      ? (bareCache !== undefined ? Promise.resolve(bareCache) : sharedRow(ctx, path))
      : Promise.resolve(null),
  ])
  const rootHasContent = hasStoredContentHash(root)
  const cacheHasContent = hasStoredContentHash(cache)
  return {
    key,
    root,
    cache,
    revision: root?.rightsRevision ?? 0,
    denied: root?.rightsStatus === 'prohibited' || cache?.rightsStatus === 'prohibited',
    contentKey: rootHasContent ? root!.contentHash : (cacheHasContent ? await sourceContentKey(cache!.contentHash) : undefined),
    rightsMetadataHash: await resolveRightsMetadataHash(root, cache),
  }
}

async function writePathBarrierAuthority(
  ctx: MutationCtx,
  entry: Authority,
  observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'],
  now: number,
) {
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key,
    normalizedPathKey: 'authority',
    publicLocator: '',
    title: '',
    attribution: '',
    rightsStatus: 'permitted' as const,
    rightsProvenance,
    rightsRevision: entry.revision,
    observationVersion,
    ...(entry.root?.rightsGrants?.length ? { rightsGrants: entry.root.rightsGrants } : {}),
    rightsWithdrawnAt: entry.root?.rightsWithdrawnAt,
    sweepPending: entry.root?.sweepPending,
    contentHash: '',
    contentType: 'text/html' as const,
    verifiedExcerpt: '',
    topicTokens: [],
    searchText: '',
    verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
  if (entry.cache && entry.denied) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  invalidatePhaseGSharedRowCache(ctx)
  return { id, key: entry.key, revision: entry.revision, pathOnly: true as const }
}

async function snapshotNeedsAmbiguousOrMismatchSweep(
  snapshot: Snapshot,
  reprUrl: string,
  pathKey: string,
  reprKey: string,
  contentKey: string,
  rightsMetadataHash: string,
  identity?: Identity | null,
): Promise<boolean> {
  if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) return false
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (snapshot.status === 'candidate' || snapshot.status === 'rejected' || snapshot.status === 'unavailable'
    || eff === 'rejected' || eff === 'unavailable') {
    return false
  }
  const isKeyedToTarget = snapshot.publicRightsKey === reprKey
    || snapshot.publicRightsKey === pathKey
    || Boolean(snapshot.publicAccess?.hops?.some(h => h.key === reprKey || (!h.pathOnly && h.key === pathKey)))
    || Boolean(snapshot.publicAccess && !snapshot.publicAccess.hops && (
      (!snapshot.publicAccess.submitted.pathOnly && snapshot.publicAccess.submitted.key === pathKey)
      || (!snapshot.publicAccess.fetched.pathOnly && snapshot.publicAccess.fetched.key === pathKey)
    ))
  const identityUrl = identity ? (identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator) : undefined
  const locatorMatches = Boolean(
    (snapshot.privateLocator && deriveCanonicalRepresentationUrl(snapshot.privateLocator) === reprUrl)
    || (identityUrl && deriveCanonicalRepresentationUrl(identityUrl) === reprUrl),
  )
  if (!isKeyedToTarget && !locatorMatches) return false
  if (snapshot.publicRightsKey === undefined) return true
  if (snapshot.publicAccess?.rightsMetadataHash === undefined) {
    return true
  }
  if (snapshot.publicAccess.rightsMetadataHash !== rightsMetadataHash) return true
  if (!snapshot.contentHash) return true
  return (await sourceContentKey(snapshot.contentHash)) !== contentKey
}

async function hasAmbiguousLegacyEvidenceToSweep(
  ctx: ReadCtx,
  pathKey: string,
  reprKey: string,
  reprUrl: string,
  pathUrl: string,
  contentKey: string,
  rightsMetadataHash: string,
): Promise<boolean> {
  const queryBearing = hasRepresentationQuery(reprUrl)
  const [
    unkeyedFolderless,
    keyedFolderless,
    keyedReprSnaps,
    keyedPathSnaps,
    unkeyedSnaps,
    snapshotRightsKeyRows,
    normalizedSharedRows,
    unnormalizedSharedRows,
  ] = await Promise.all([
    ctx.db.query('phaseGFolderlessSources')
      .withIndex('by_rightsKey_and_rightsStatus_and_rightsRevision', q =>
        q.eq('rightsKey', undefined).eq('rightsStatus', 'permitted'))
      .take(IDENTITY_SNAPSHOT_SCAN_LIMIT),
    ctx.db.query('phaseGFolderlessSources')
      .withIndex('by_rightsKey_and_rightsStatus_and_rightsRevision', q =>
        q.eq('rightsKey', pathKey).eq('rightsStatus', 'permitted'))
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
    ctx.db.query('learnSourceSnapshots')
      .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
        q.eq('publicRightsKey', reprKey).eq('rightsStatus', 'permitted'))
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
    pathKey !== reprKey
      ? ctx.db.query('learnSourceSnapshots')
          .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
            q.eq('publicRightsKey', pathKey).eq('rightsStatus', 'permitted'))
          .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT)
      : Promise.resolve([]),
    ctx.db.query('learnSourceSnapshots')
      .withIndex('by_rightsKeysIndexed_and_rightsStatus', q =>
        q.eq('rightsKeysIndexed', undefined).eq('rightsStatus', 'permitted'))
      .order('desc')
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
    ctx.db.query('phaseGSnapshotRightsKeys')
      .withIndex('by_rightsKey_and_rightsStatus', q =>
        q.eq('rightsKey', reprKey).eq('rightsStatus', 'permitted'))
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
    ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', pathKey).eq('rightsStatus', 'permitted'))
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
    ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_normalizedPathKey_and_rightsStatus', q =>
        q.eq('normalizedPathKey', undefined).eq('rightsStatus', 'permitted'))
      .take(AMBIGUOUS_EVIDENCE_SCAN_LIMIT),
  ])

  for (const row of unkeyedFolderless) {
    const url = row.canonicalUrl ?? row.publicLocator
    if (deriveCanonicalRepresentationUrl(url) === reprUrl || (!queryBearing && deriveCanonicalRightsUrl(url) === pathUrl)) {
      return true
    }
  }
  if (unkeyedFolderless.length === IDENTITY_SNAPSHOT_SCAN_LIMIT) return true

  for (const row of keyedFolderless) {
    const rowUrl = row.canonicalUrl ?? row.publicLocator
    const rowReprKey = row.representationKey
      ?? row.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
      ?? await sourceRepresentationRightsKey(rowUrl)
    if (rowReprKey && rowReprKey !== reprKey) continue
    if (await sourceContentKey(row.verifiedContentHash) !== contentKey) return true
    if ((row.rightsRevision ?? 0) === 0 && !row.rightsGrants?.length) {
      const rowMeta = await sourceRightsMetadataKey({
        rightsProvenance: row.rightsProvenance,
        license: row.license,
        licenseUrl: row.licenseUrl,
      })
      if (rowMeta !== rightsMetadataHash) return true
    }
  }
  if (keyedFolderless.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT) return true

  const checkedSnapshotIds = new Set<string>()
  for (const snap of [...keyedReprSnaps, ...keyedPathSnaps]) {
    checkedSnapshotIds.add(String(snap._id))
    if (await snapshotNeedsAmbiguousOrMismatchSweep(snap, reprUrl, pathKey, reprKey, contentKey, rightsMetadataHash)) {
      return true
    }
  }
  if (keyedReprSnaps.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT || keyedPathSnaps.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT) {
    return true
  }

  const identityCache = new Map<string, Identity | null>()
  const loadIdentity = async (id: Id<'learnSourceIdentities'>) => {
    const key = String(id)
    if (!identityCache.has(key)) {
      identityCache.set(key, await ctx.db.get(id))
    }
    return identityCache.get(key) ?? null
  }

  // Exact indexed lookup across all normalized hop keys (submitted, intermediate
  // redirect hops, and fetched representations) without percent-prefix scans.
  for (const keyRow of snapshotRightsKeyRows) {
    const snapIdStr = String(keyRow.sourceSnapshotId)
    if (checkedSnapshotIds.has(snapIdStr)) continue
    checkedSnapshotIds.add(snapIdStr)
    const snap = await ctx.db.get(keyRow.sourceSnapshotId)
    if (!snap) continue
    if (await snapshotNeedsAmbiguousOrMismatchSweep(snap, reprUrl, pathKey, reprKey, contentKey, rightsMetadataHash)) {
      return true
    }
    if (!snap.publicAccess) {
      const identity = await loadIdentity(snap.sourceIdentityId)
      if (identity && identity.origin !== 'folder_document' && identity.tombstonedAt === undefined
        && await snapshotNeedsAmbiguousOrMismatchSweep(snap, reprUrl, pathKey, reprKey, contentKey, rightsMetadataHash, identity)) {
        return true
      }
    }
  }
  if (snapshotRightsKeyRows.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT) return true

  for (const snap of unkeyedSnaps) {
    const eff = snap.effectiveStatus ?? snap.status
    if (snap.evidencePurgedAt !== undefined
      || snap.status === 'candidate' || snap.status === 'rejected' || snap.status === 'unavailable'
      || eff === 'rejected' || eff === 'unavailable') {
      continue
    }
    if (await snapshotNeedsAmbiguousOrMismatchSweep(snap, reprUrl, pathKey, reprKey, contentKey, rightsMetadataHash)) {
      return true
    }
    const identity = await loadIdentity(snap.sourceIdentityId)
    if (identity && identity.origin !== 'folder_document' && identity.tombstonedAt === undefined
      && await snapshotNeedsAmbiguousOrMismatchSweep(snap, reprUrl, pathKey, reprKey, contentKey, rightsMetadataHash, identity)) {
      return true
    }
  }
  if (unkeyedSnaps.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT) return true

  // Exact normalized path key lookup on phaseGSharedPublicSources (plus
  // unnormalized legacy cache rows before backfill completes): catches every
  // mid-segment and deep percent-encoded alias (/ma%6Eual, /a/b/c/d/%6Danual)
  // while matching 0 unrelated same-origin neighbors at arbitrary cardinality.
  for (const batch of [normalizedSharedRows, unnormalizedSharedRows]) {
    for (const row of batch) {
      if (row.rightsStatus !== 'permitted' || isPhaseGMetaKey(row.canonicalUrl)
        || row.canonicalUrl.startsWith('sha256:') || row.canonicalUrl.startsWith('repr:')) {
        continue
      }
      if (queryBearing) {
        if (deriveCanonicalRepresentationUrl(row.canonicalUrl) !== reprUrl) continue
        if (row.canonicalUrl !== reprUrl) return true
      }
      else {
        if (deriveCanonicalRightsUrl(row.canonicalUrl) !== pathUrl) continue
        if (row.canonicalUrl !== pathUrl) return true
      }
      if (row.contentHash.trim() && await sourceContentKey(row.contentHash) !== contentKey) return true
      const rowMeta = row.rightsMetadataHash ?? await sourceRightsMetadataKey({
        rightsProvenance: row.rightsProvenance,
        license: row.license,
        licenseUrl: row.licenseUrl,
      })
      if (rowMeta !== rightsMetadataHash) return true
    }
    if (batch.length === AMBIGUOUS_EVIDENCE_SCAN_LIMIT) return true
  }
  return false
}

export async function loadPendingRightsSweeps(
  ctx: ReadCtx,
  sweeps: ReadonlyArray<{ id: Id<'phaseGSharedPublicSources'>, revision: number }> | undefined,
): Promise<Map<string, RightsSweep>> {
  const pending = new Map<string, RightsSweep>()
  for (const sweep of sweeps?.slice(0, 32) ?? []) {
    const row = await ctx.db.get(sweep.id)
    if (row?.sweepPending && (row.rightsRevision ?? 0) === sweep.revision) {
      const resolvedPathKey = row.authorityPathKey
        ?? (!row.canonicalUrl.startsWith('repr:') && row.canonicalUrl.startsWith('sha256:') ? row.canonicalUrl : undefined)
      pending.set(row.canonicalUrl, {
        id: sweep.id,
        revision: sweep.revision,
        ...(resolvedPathKey ? { pathKey: resolvedPathKey } : {}),
        ...(row.rightsStatus === 'prohibited' ? { denied: true as const } : {}),
        ...(row.contentHash.trim() ? { contentKey: row.contentHash } : {}),
        ...(row.rightsMetadataHash ? { rightsMetadataHash: row.rightsMetadataHash } : {}),
      })
    }
  }
  return pending
}

async function writeAuthority(
  ctx: MutationCtx,
  entry: Authority,
  observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'],
  now: number,
  contentKey?: string,
  rightsMetadataHash?: string,
  minRevision = 0,
  sweepOnFirstObservation = false,
  authorityPathKey?: string,
) {
  const denied = !contentKey
  const contentChanged = !denied && Boolean(entry.contentKey && entry.contentKey !== contentKey)
  const metadataChanged = !denied && Boolean(entry.rightsMetadataHash && rightsMetadataHash && entry.rightsMetadataHash !== rightsMetadataHash)
  const baseRevision = Math.max(entry.revision, minRevision)
  const revision = baseRevision + Number(denied || contentChanged || metadataChanged)
  const resolvedAuthorityPathKey = authorityPathKey ?? entry.root?.authorityPathKey
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key,
    normalizedPathKey: 'authority',
    ...(resolvedAuthorityPathKey ? { authorityPathKey: resolvedAuthorityPathKey } : {}),
    publicLocator: '',
    title: '',
    attribution: '',
    rightsStatus: denied ? 'prohibited' as const : 'permitted' as const,
    rightsProvenance,
    rightsRevision: revision,
    observationVersion,
    ...(denied || !rightsMetadataHash ? {} : { rightsMetadataHash }),
    ...(entry.root?.rightsGrants?.length ? { rightsGrants: entry.root.rightsGrants } : {}),
    rightsWithdrawnAt: denied ? now : entry.root?.rightsWithdrawnAt,
    sweepPending: entry.root?.sweepPending || revision > entry.revision || sweepOnFirstObservation || undefined,
    contentHash: contentKey ?? '',
    contentType: 'text/html' as const,
    verifiedExcerpt: '',
    topicTokens: [],
    searchText: '',
    verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
  const cacheEvicted = Boolean(entry.cache && (denied || entry.contentKey !== contentKey || metadataChanged || entry.denied))
  if (cacheEvicted && entry.cache) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  invalidatePhaseGSharedRowCache(ctx)
  return { id, key: entry.key, revision, cacheEvicted }
}

// Unified canonical authority commit engine shared across discovery, owner fetch,
// and mid-flight rollback (`mode: 'corrections_only'`). Enforces uniform pre-I/O
// observation versioning, path-vs-representation isolation, and positive legacy
// content evidence without duplicating a shadow rollback authority path.
export async function commitVerifiedPublicAccess(
  ctx: MutationCtx,
  args: {
    submitted?: string
    fetched: string
    observedUrls?: readonly string[]
    hash: string
    observation?: number
    expectedRightsRevision?: number
    rightsProvenance: 'link_license' | 'html_license'
    license?: string
    licenseUrl?: string
    rightsPolicyVersion?: string
    now: number
    mode: 'admit' | 'corrections_only'
    allowRegrantFromDenied?: boolean
    failOnDenied?: boolean
  },
): Promise<
  | { kind: 'rejected' | 'withdrawn' }
  | {
      kind: 'ok'
      grants: LiveRightsGrant[]
      corrections: RightsSweep[]
      publicAccess: {
        submitted: StoredRightsGrant
        fetched: StoredRightsGrant
        hops: StoredRightsGrant[]
        rightsMetadataHash: string
      }
      primaryRightsKey: string
      primaryRightsRevision: number
      hasRedirectHops: boolean
      targetPathEntry: Authority
      targetReprEntry: Authority
      targetCacheEvicted: boolean
      contentKey: string
      rightsMetadataHash: string
    }
> {
  const reprFetched = deriveCanonicalRepresentationUrl(args.fetched)
  const canonicalFetched = deriveCanonicalRightsUrl(args.fetched)
  const reprSubmitted = args.submitted !== undefined ? deriveCanonicalRepresentationUrl(args.submitted) : reprFetched
  const canonicalSubmitted = args.submitted !== undefined ? deriveCanonicalRightsUrl(args.submitted) : canonicalFetched
  if (!reprFetched || !canonicalFetched || !reprSubmitted || !canonicalSubmitted || !args.hash.trim()) {
    return { kind: 'rejected' }
  }
  // Keep `reprFetched` first so `grants[0]` is always the fetched path grant.
  const reprUrlList = [...new Set([
    reprFetched,
    reprSubmitted,
    ...(args.observedUrls ?? []).map(deriveCanonicalRepresentationUrl).filter((url): url is string => url !== null),
  ])]
  if (reprUrlList.length > 6) return { kind: 'rejected' }

  const latestObs = args.observation !== undefined ? await latestObservation(ctx) : undefined
  if (args.observation !== undefined
    && (!Number.isSafeInteger(args.observation) || args.observation < 0 || args.observation > latestObs!)) {
    return { kind: 'rejected' }
  }

  const contentKey = await sourceContentKey(args.hash)
  const rightsMetadataHash = await sourceRightsMetadataKey({
    rightsProvenance: args.rightsProvenance,
    license: args.license,
    licenseUrl: args.licenseUrl,
    rightsPolicyVersion: args.rightsPolicyVersion,
  })

  const admit = args.mode === 'admit'
  const allowRegrant = admit && args.allowRegrantFromDenied === true
  const failOnDenied = admit || args.failOnDenied !== false

  const pathPlans = new Map<string, { entry: Authority, needsBarrierWrite: boolean, legacyContent: boolean, skipped: boolean }>()
  const reprPlans = new Map<string, { entry: Authority, pathKey: string, pathUrl: string, pathRevision: number, needsWrite: boolean, skipped: boolean }>()
  const correctionsOnlyWrites: Array<{ key: string, entry: Authority, pathKey: string, reprUrl: string, pathUrl: string, minRevision: number, firstObservation: boolean }> = []
  const correctionsOnlyAmbiguousChecks: Array<{ entry: Authority, reprEntry: Authority, pathKey: string, reprUrl: string, pathUrl: string, minRevision: number, hasLegacyBare: boolean }> = []
  const seenCorrectionKeys = new Set<string>()
  let needsWrite = false

  for (const reprUrl of reprUrlList) {
    const pathUrl = deriveCanonicalRightsUrl(reprUrl)
    if (!pathUrl) return { kind: 'rejected' }
    const isBarePath = reprUrl === pathUrl

    let pathPlan = pathPlans.get(pathUrl)
    if (!pathPlan) {
      const entry = await readAuthority(ctx, pathUrl)
      if (!entry) return { kind: 'withdrawn' }
      const unchangedPathEpoch0 = entry.revision === 0 && !entry.denied
      const pathObsStale = args.observation !== undefined
        && (entry.root?.observationVersion ?? 0) > args.observation
        && !unchangedPathEpoch0
      const pathDeniedBlocked = entry.denied && !allowRegrant
      const pathBlocked = pathDeniedBlocked || pathObsStale
      if (pathBlocked && failOnDenied) return { kind: 'withdrawn' }
      const needsBarrierWrite = admit && (!entry.root || entry.denied)
      if (needsBarrierWrite) needsWrite = true
      pathPlan = { entry, needsBarrierWrite, legacyContent: false, skipped: pathBlocked }
      pathPlans.set(pathUrl, pathPlan)
    }

    const pathEntry = pathPlan.entry
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, isBarePath ? (pathEntry.cache ?? null) : null)
    if (!reprEntry) return { kind: 'withdrawn' }

    const hasLegacyBare = !reprEntry.root && isBarePath && hasLegacyContentAuthority(pathEntry)
    const effectiveReprEntry: Authority = hasLegacyBare
      ? {
          ...reprEntry,
          contentKey: reprEntry.contentKey ?? pathEntry.contentKey,
          rightsMetadataHash: reprEntry.rightsMetadataHash ?? pathEntry.rightsMetadataHash,
        }
      : reprEntry

    const contentMatches = !effectiveReprEntry.contentKey || effectiveReprEntry.contentKey === contentKey
    const metadataMatches = !effectiveReprEntry.rightsMetadataHash || effectiveReprEntry.rightsMetadataHash === rightsMetadataHash
    const unchangedReprEpoch0 = effectiveReprEntry.revision === 0 && pathEntry.revision === 0
      && !effectiveReprEntry.denied && contentMatches && metadataMatches

    let reprBlocked = (effectiveReprEntry.denied && !allowRegrant) || pathPlan.skipped
    if (args.observation !== undefined) {
      if ((effectiveReprEntry.root?.observationVersion ?? 0) > args.observation && !unchangedReprEpoch0) {
        reprBlocked = true
      }
    }
    else if (admit) {
      const expected = args.expectedRightsRevision ?? 0
      if (allowRegrant) {
        const currentRev = effectiveReprEntry.root ? Math.max(effectiveReprEntry.revision, pathEntry.revision) : pathEntry.revision
        if (currentRev !== expected) reprBlocked = true
      }
      else if (pathEntry.revision !== expected || effectiveReprEntry.revision !== expected || !contentMatches || !metadataMatches) {
        reprBlocked = true
      }
    }

    if (reprBlocked && failOnDenied) return { kind: 'withdrawn' }

    if (admit) {
      const needsReprWrite = !effectiveReprEntry.root
        || effectiveReprEntry.denied
        || effectiveReprEntry.contentKey !== contentKey
        || effectiveReprEntry.rightsMetadataHash !== rightsMetadataHash
        || effectiveReprEntry.revision < pathEntry.revision
      if (needsReprWrite) needsWrite = true
      reprPlans.set(reprUrl, {
        entry: effectiveReprEntry,
        pathKey: pathEntry.key,
        pathUrl,
        pathRevision: pathEntry.revision,
        needsWrite: needsReprWrite,
        skipped: false,
      })
    }
    else {
      if (hasLegacyBare) pathPlan.legacyContent = true
      const hasExistingAuthority = Boolean(reprEntry.root || hasLegacyBare)
      if (!hasExistingAuthority && failOnDenied) return { kind: 'withdrawn' }
      reprPlans.set(reprUrl, {
        entry: effectiveReprEntry,
        pathKey: pathEntry.key,
        pathUrl,
        pathRevision: pathEntry.revision,
        needsWrite: false,
        skipped: reprBlocked,
      })
      if (!reprBlocked) {
        const target = reprEntry.root ? reprEntry : (hasLegacyBare ? pathEntry : null)
        if (target && (target.root || target.cache) && !target.denied) {
          const targetStale = args.observation !== undefined && (target.root?.observationVersion ?? 0) > args.observation
          const contentChanged = Boolean(target.contentKey && target.contentKey !== contentKey)
          const metadataChanged = Boolean(target.rightsMetadataHash && target.rightsMetadataHash !== rightsMetadataHash)
          if (!targetStale && (contentChanged || metadataChanged) && !seenCorrectionKeys.has(target.key)) {
            seenCorrectionKeys.add(target.key)
            correctionsOnlyWrites.push({ key: target.key, entry: target, pathKey: pathEntry.key, reprUrl, pathUrl, minRevision: 0, firstObservation: false })
            needsWrite = true
          }
          else if ((!targetStale || unchangedReprEpoch0) && !seenCorrectionKeys.has(effectiveReprEntry.key)) {
            correctionsOnlyAmbiguousChecks.push({
              entry: target,
              reprEntry: effectiveReprEntry,
              pathKey: pathEntry.key,
              reprUrl,
              pathUrl,
              minRevision: pathEntry.revision,
              hasLegacyBare,
            })
          }
        }
        else if (!target && !effectiveReprEntry.denied && !seenCorrectionKeys.has(effectiveReprEntry.key)) {
          seenCorrectionKeys.add(effectiveReprEntry.key)
          correctionsOnlyWrites.push({
            key: effectiveReprEntry.key,
            entry: effectiveReprEntry,
            pathKey: pathEntry.key,
            reprUrl,
            pathUrl,
            minRevision: pathEntry.revision,
            firstObservation: true,
          })
          needsWrite = true
        }
      }
    }
  }

  const nextObservation = needsWrite ? (latestObs ?? await latestObservation(ctx)) + 1 : 0
  const pathGrants = new Map<string, StoredRightsGrant>()
  const reprGrants = new Map<string, StoredRightsGrant>()
  const grants: LiveRightsGrant[] = []
  const corrections: RightsSweep[] = []
  let targetCacheEvicted = false

  if (admit) {
    for (const [pathUrl, plan] of pathPlans) {
      if (plan.needsBarrierWrite) {
        const written = await writePathBarrierAuthority(ctx, plan.entry, nextObservation, args.rightsProvenance, args.now)
        pathGrants.set(pathUrl, { key: written.key, revision: written.revision, pathOnly: true })
        grants.push(written)
      }
      else {
        pathGrants.set(pathUrl, { key: plan.entry.key, revision: plan.entry.revision, pathOnly: true })
        grants.push({ id: plan.entry.root!._id, key: plan.entry.key, revision: plan.entry.revision, pathOnly: true })
      }
    }
    for (const [reprUrl, plan] of reprPlans) {
      if (plan.needsWrite) {
        const willBumpRevision = Boolean(
          plan.entry.denied
          || (plan.entry.contentKey && plan.entry.contentKey !== contentKey)
          || (plan.entry.rightsMetadataHash && plan.entry.rightsMetadataHash !== rightsMetadataHash)
          || plan.pathRevision > plan.entry.revision,
        )
        // Check ambiguous/unkeyed legacy evidence whenever an observation writes
        // canonical authority without bumping revision (first observation OR
        // existing matching legacy cache row without a repr root yet).
        const sweepAmbiguousLegacy = !willBumpRevision
          && await hasAmbiguousLegacyEvidenceToSweep(ctx, plan.pathKey, plan.entry.key, reprUrl, plan.pathUrl, contentKey, rightsMetadataHash)
        const written = await writeAuthority(
          ctx, plan.entry, nextObservation, args.rightsProvenance, args.now,
          contentKey, rightsMetadataHash, plan.pathRevision, sweepAmbiguousLegacy, plan.pathKey,
        )
        reprGrants.set(reprUrl, { key: written.key, revision: written.revision })
        grants.push({ id: written.id, key: written.key, revision: written.revision })
        if (reprUrl === reprFetched) targetCacheEvicted = written.cacheEvicted
        if (written.revision > plan.entry.revision || sweepAmbiguousLegacy) {
          corrections.push({ id: written.id, revision: written.revision })
        }
      }
      else {
        // R3a A1: Even when canonical authority already matches contentHash +
        // rightsMetadataHash (no authority write needed), trigger bounded
        // revalidation cleanup if ambiguous legacy snapshots or stale legacy
        // cache rows exist (e.g. created during rollback or pre-Phase-G).
        const sweepAmbiguousLegacy = await hasAmbiguousLegacyEvidenceToSweep(
          ctx, plan.pathKey, plan.entry.key, reprUrl, plan.pathUrl, contentKey, rightsMetadataHash,
        )
        if (sweepAmbiguousLegacy && plan.entry.root) {
          if (!plan.entry.root.sweepPending) {
            await ctx.db.patch(plan.entry.root._id, { sweepPending: true })
            invalidatePhaseGSharedRowCache(ctx)
          }
          corrections.push({ id: plan.entry.root._id, revision: plan.entry.revision })
        }
        reprGrants.set(reprUrl, { key: plan.entry.key, revision: plan.entry.revision })
        grants.push({ id: plan.entry.root!._id, key: plan.entry.key, revision: plan.entry.revision })
      }
    }
  }
  else {
    const updatedRevisions = new Map<string, number>()
    let rollbackObservation = nextObservation
    const ensureRollbackObservation = async () => {
      if (rollbackObservation === 0) {
        rollbackObservation = (latestObs ?? await latestObservation(ctx)) + 1
      }
      return rollbackObservation
    }
    for (const { key, entry, pathKey, reprUrl, pathUrl, minRevision, firstObservation } of correctionsOnlyWrites) {
      const sweepAmbiguousLegacy = firstObservation
        && await hasAmbiguousLegacyEvidenceToSweep(ctx, pathKey, entry.key, reprUrl, pathUrl, contentKey, rightsMetadataHash)
      const written = await writeAuthority(
        ctx, entry, await ensureRollbackObservation(), args.rightsProvenance, args.now,
        contentKey, rightsMetadataHash, minRevision, sweepAmbiguousLegacy, pathKey,
      )
      updatedRevisions.set(key, written.revision)
      if (written.revision > entry.revision || sweepAmbiguousLegacy) {
        corrections.push({ id: written.id, revision: written.revision })
      }
    }
    for (const check of correctionsOnlyAmbiguousChecks) {
      const sweepAmbiguousLegacy = await hasAmbiguousLegacyEvidenceToSweep(
        ctx, check.pathKey, check.reprEntry.key, check.reprUrl, check.pathUrl, contentKey, rightsMetadataHash,
      )
      if (!sweepAmbiguousLegacy) continue
      if (check.reprEntry.root) {
        if (!check.reprEntry.root.sweepPending || check.reprEntry.root.rightsMetadataHash !== rightsMetadataHash) {
          await ctx.db.patch(check.reprEntry.root._id, {
            sweepPending: true,
            ...(check.reprEntry.root.rightsMetadataHash !== rightsMetadataHash ? { rightsMetadataHash } : {}),
          })
          invalidatePhaseGSharedRowCache(ctx)
        }
        corrections.push({ id: check.reprEntry.root._id, revision: check.reprEntry.revision })
      }
      else if (check.hasLegacyBare) {
        const written = await writeAuthority(
          ctx, check.reprEntry, await ensureRollbackObservation(), args.rightsProvenance, args.now,
          contentKey, rightsMetadataHash, check.minRevision, true, check.pathKey,
        )
        updatedRevisions.set(check.reprEntry.key, written.revision)
        corrections.push({ id: written.id, revision: written.revision })
      }
    }
    for (const [pathUrl, plan] of pathPlans) {
      const revision = updatedRevisions.get(plan.entry.key) ?? plan.entry.revision
      pathGrants.set(
        pathUrl,
        plan.legacyContent ? { key: plan.entry.key, revision } : { key: plan.entry.key, revision, pathOnly: true },
      )
    }
    for (const [reprUrl, plan] of reprPlans) {
      const pathUrl = deriveCanonicalRightsUrl(reprUrl)!
      if (plan.entry.root || (reprUrl === reprFetched && !pathPlans.get(pathUrl)?.legacyContent)) {
        const revision = updatedRevisions.get(plan.entry.key) ?? plan.entry.revision
        reprGrants.set(reprUrl, { key: plan.entry.key, revision })
      }
    }
  }

  const hopsMap = new Map<string, StoredRightsGrant>()
  for (const grant of pathGrants.values()) hopsMap.set(grant.key, grant)
  for (const grant of reprGrants.values()) hopsMap.set(grant.key, grant)
  const submittedGrant = pathGrants.get(canonicalSubmitted)!
  const fetchedPathGrant = pathGrants.get(canonicalFetched)!
  const primaryGrant = reprGrants.get(reprFetched) ?? fetchedPathGrant

  return {
    kind: 'ok',
    grants,
    corrections,
    publicAccess: {
      submitted: submittedGrant,
      fetched: fetchedPathGrant,
      hops: [...hopsMap.values()],
      rightsMetadataHash,
    },
    primaryRightsKey: primaryGrant.key,
    primaryRightsRevision: primaryGrant.revision,
    hasRedirectHops: reprUrlList.length > 1,
    targetPathEntry: pathPlans.get(canonicalFetched)!.entry,
    targetReprEntry: reprPlans.get(reprFetched)!.entry,
    targetCacheEvicted,
    contentKey,
    rightsMetadataHash,
  }
}

// Read-only rollback-transition provenance pinner used ONLY when Phase G is
// rolled back (`HAS_PHASE_G_CAPABILITIES === false`) while an active Phase G
// fetch lease (`observationVersion >= 0`) is still in flight. Fails closed if
// any visited hop is already `prohibited` and pins normalized `publicAccess`
// against existing `rightsRevision ?? 0` WITHOUT inserting any new
// `phaseGSharedPublicSources` rows, so arbitrary-cardinality rollback fetches
// immediately enforce live suppression pre-drain with zero numerical caps.
export async function pinRollbackTransitionPublicAccess(
  ctx: ReadCtx,
  args: {
    submitted: string
    fetched: string
    observedUrls?: readonly string[]
    hash: string
    rightsProvenance: 'link_license' | 'html_license'
    license?: string
    licenseUrl?: string
    rightsPolicyVersion?: string
  },
): Promise<
  | { kind: 'rejected' | 'withdrawn' }
  | {
      kind: 'ok'
      publicAccess: {
        submitted: StoredRightsGrant
        fetched: StoredRightsGrant
        hops: StoredRightsGrant[]
        rightsMetadataHash: string
        backfilled: true
      }
      primaryRightsKey: string
      primaryRightsRevision: number
      hasRedirectHops: boolean
    }
> {
  const reprFetched = deriveCanonicalRepresentationUrl(args.fetched)
  const canonicalFetched = deriveCanonicalRightsUrl(args.fetched)
  const reprSubmitted = deriveCanonicalRepresentationUrl(args.submitted)
  const canonicalSubmitted = deriveCanonicalRightsUrl(args.submitted)
  if (!reprFetched || !canonicalFetched || !reprSubmitted || !canonicalSubmitted || !args.hash.trim()) {
    return { kind: 'rejected' }
  }
  const reprUrlList = [...new Set([
    reprFetched,
    reprSubmitted,
    ...(args.observedUrls ?? []).map(deriveCanonicalRepresentationUrl).filter((url): url is string => url !== null),
  ])]
  if (reprUrlList.length > 6) return { kind: 'rejected' }

  const rightsMetadataHash = await sourceRightsMetadataKey({
    rightsProvenance: args.rightsProvenance,
    license: args.license,
    licenseUrl: args.licenseUrl,
    rightsPolicyVersion: args.rightsPolicyVersion,
  })

  const pathEntries = new Map<string, Authority>()
  const pathGrants = new Map<string, StoredRightsGrant>()
  const reprGrants = new Map<string, StoredRightsGrant>()

  for (const reprUrl of reprUrlList) {
    const pathUrl = deriveCanonicalRightsUrl(reprUrl)
    if (!pathUrl) return { kind: 'rejected' }
    const isBarePath = reprUrl === pathUrl

    let pathEntry = pathEntries.get(pathUrl)
    if (!pathEntry) {
      const loaded = await readAuthority(ctx, pathUrl)
      if (!loaded || loaded.denied) return { kind: 'withdrawn' }
      pathEntry = loaded
      pathEntries.set(pathUrl, pathEntry)
      pathGrants.set(pathUrl, { key: pathEntry.key, revision: pathEntry.revision, pathOnly: true })
    }

    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, isBarePath ? (pathEntry.cache ?? null) : null)
    if (!reprEntry || reprEntry.denied) return { kind: 'withdrawn' }
    reprGrants.set(reprUrl, { key: reprEntry.key, revision: reprEntry.revision })
  }

  const hopsMap = new Map<string, StoredRightsGrant>()
  for (const grant of pathGrants.values()) hopsMap.set(grant.key, grant)
  for (const grant of reprGrants.values()) hopsMap.set(grant.key, grant)
  const submittedGrant = pathGrants.get(canonicalSubmitted)!
  const fetchedPathGrant = pathGrants.get(canonicalFetched)!
  const primaryGrant = reprGrants.get(reprFetched) ?? fetchedPathGrant

  return {
    kind: 'ok',
    publicAccess: {
      submitted: submittedGrant,
      fetched: fetchedPathGrant,
      hops: [...hopsMap.values()],
      rightsMetadataHash,
      backfilled: true as const,
    },
    primaryRightsKey: primaryGrant.key,
    primaryRightsRevision: primaryGrant.revision,
    hasRedirectHops: reprUrlList.length > 1,
  }
}

export async function withdrawObservedPublicAccess(
  ctx: MutationCtx,
  args: {
    urls: readonly string[]
    reason: 'noarchive' | 'robots_denied' | 'rights_unknown'
    now: number
    maxUrls?: number
  },
) {
  const limit = args.maxUrls ?? 6
  const slice = args.urls.slice(0, limit)
  const pathUrlList = [...new Set(slice.map(deriveCanonicalRightsUrl).filter((url): url is string => url !== null))]
  const reprUrlList = [...new Set(slice.map(deriveCanonicalRepresentationUrl).filter((url): url is string => url !== null))]
  const sweeps: RightsSweep[] = []
  const byKey = new Map<string, RightsSweep>()
  let invalidatedShared = 0
  if (!pathUrlList.length && !reprUrlList.length) return { sweeps, byKey, invalidatedShared }
  const observation = await latestObservation(ctx) + 1
  for (const url of pathUrlList) {
    const entry = await readAuthority(ctx, url)
    if (!entry) continue
    const grant = await writeAuthority(ctx, entry, observation, args.reason, args.now)
    const sweep = { id: grant.id, revision: grant.revision, pathKey: grant.key, denied: true as const }
    sweeps.push({ id: grant.id, revision: grant.revision })
    byKey.set(grant.key, sweep)
    invalidatedShared++
  }
  for (const reprUrl of reprUrlList) {
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, null)
    if (!reprEntry?.root) continue
    const pathKey = await sourceRightsKey(reprUrl)
    const grant = await writeAuthority(ctx, reprEntry, observation, args.reason, args.now, undefined, undefined, 0, false, pathKey ?? undefined)
    const sweep = { id: grant.id, revision: grant.revision, ...(pathKey ? { pathKey } : {}), denied: true as const }
    sweeps.push({ id: grant.id, revision: grant.revision })
    byKey.set(grant.key, sweep)
  }
  return { sweeps, byKey, invalidatedShared }
}

function permits(entry: Authority | null, revision = 0, contentKey?: string): entry is Authority {
  return !!entry && !entry.denied && entry.revision === revision
    && (!entry.contentKey || contentKey === undefined || entry.contentKey === contentKey)
}

function permitsPath(entry: Authority | null, maxRevision = 0): entry is Authority {
  return !!entry && !entry.denied && entry.revision <= maxRevision
}

export async function isRightsGrantWithdrawn(
  ctx: ReadCtx,
  grant: StoredRightsGrant,
  contentKey?: string,
  rightsMetadataHash?: string,
  options?: { allowMissingRoot?: boolean, requireRightsMetadataMatch?: boolean },
) {
  const root = await sharedRow(ctx, grant.key)
  if (!root) return !(options?.allowMissingRoot && grant.revision === 0)
  return root.rightsStatus !== 'permitted'
    || (root.rightsRevision ?? 0) !== grant.revision
    || (!grant.pathOnly && contentKey !== undefined && !!root.contentHash && root.contentHash !== contentKey)
    || (!grant.pathOnly && !!root.rightsMetadataHash && (
      rightsMetadataHash !== undefined
        ? root.rightsMetadataHash !== rightsMetadataHash
        : Boolean(options?.requireRightsMetadataMatch)
    ))
}

export async function isCanonicalSharedSourceWithdrawn(
  ctx: ReadCtx,
  url: string | undefined,
  revision = 0,
  contentHash?: string,
  rightsKey?: string,
  requireRoot = false,
  rightsMetadataHash?: string,
) {
  const entry = await readAuthority(ctx, url)
  if (requireRoot && !entry?.root) return true
  return !permits(entry, revision, contentHash === undefined ? undefined : await sourceContentKey(contentHash))
    || (rightsKey !== undefined && rightsKey !== entry.key)
    || (rightsMetadataHash !== undefined && !!entry.rightsMetadataHash && entry.rightsMetadataHash !== rightsMetadataHash)
}

async function evaluateSourceGrants(
  ctx: ReadCtx,
  args: {
    url: string | undefined
    primary: Authority
    revision: number
    contentKey: string | undefined
    rightsMetadataHash?: string
    expectedReprKey?: string
    grants?: ReadonlyArray<StoredRightsGrant & { id?: string }>
    allowMissingRoot: boolean
    requirePrimaryFirst: boolean
    requireGrantId: boolean
    requireContentKey: boolean
  },
): Promise<SourceGrant[] | null> {
  const { url, primary, revision, contentKey, rightsMetadataHash } = args
  const derivedReprKey = await sourceRepresentationRightsKey(url)
  const expectedReprKey = args.expectedReprKey ?? derivedReprKey
  const hasQuery = hasRepresentationQuery(url)
    || Boolean(args.expectedReprKey && derivedReprKey && args.expectedReprKey !== derivedReprKey)
  const badContent = (storedHash: string | undefined) =>
    Boolean(storedHash && (args.requireContentKey ? (!contentKey || storedHash !== contentKey) : (contentKey !== undefined && storedHash !== contentKey)))
  const badMetadata = (storedHash: string | undefined) =>
    Boolean(rightsMetadataHash && storedHash && storedHash !== rightsMetadataHash)
  const readExpectedRepr = async (): Promise<Authority | null> => {
    if (!expectedReprKey) return null
    if (expectedReprKey === derivedReprKey) {
      return await readRepresentationAuthority(ctx, url, hasQuery ? null : primary.cache)
    }
    const root = await sharedRow(ctx, expectedReprKey)
    const rootHasContent = hasStoredContentHash(root)
    return {
      key: expectedReprKey,
      root,
      cache: null,
      revision: root?.rightsRevision ?? 0,
      denied: root?.rightsStatus === 'prohibited',
      contentKey: rootHasContent ? root!.contentHash : undefined,
      rightsMetadataHash: await resolveRightsMetadataHash(root, null),
    }
  }

  if (args.grants?.length) {
    if (args.grants.length > MAX_STORED_GRANTS) return null
    if (args.requirePrimaryFirst && args.grants[0]?.key !== primary.key) return null
    const ordered = args.requirePrimaryFirst
      ? args.grants
      : [...args.grants.filter(g => g.key === primary.key), ...args.grants.filter(g => g.key !== primary.key)]
    let checkedRepr = false
    let missingRoot = false
    const live: SourceGrant[] = []
    for (const grant of ordered) {
      if (grant.key === expectedReprKey) checkedRepr = true
      const root = grant.key === primary.key ? primary.root : await sharedRow(ctx, grant.key)
      if (!root) {
        if (!args.allowMissingRoot || grant.revision !== 0) return null
        missingRoot = true
        continue
      }
      if ((args.requireGrantId && root._id !== grant.id)
        || root.rightsStatus !== 'permitted'
        || (root.rightsRevision ?? 0) !== grant.revision
        || (!grant.pathOnly && (args.requireContentKey ? (!contentKey || root.contentHash !== contentKey) : badContent(root.contentHash)))) {
        return null
      }
      live.push({
        id: root._id,
        key: grant.key,
        revision: grant.revision,
        ...(grant.pathOnly ? { pathOnly: true as const } : {}),
      })
    }
    if (!checkedRepr && expectedReprKey) {
      const reprEntry = await readExpectedRepr()
      if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== revision) || badContent(reprEntry.contentKey) || badMetadata(reprEntry.rightsMetadataHash))) {
        return null
      }
    }
    if (missingRoot) return []
    if (live[0]?.key !== primary.key) {
      if (!primary.root) return []
      live.unshift({ id: primary.root._id, key: primary.key, revision: primary.revision, pathOnly: true })
    }
    return live
  }

  const reprEntry = await readExpectedRepr()
  if (reprEntry?.root) {
    if (!permitsPath(primary, revision)
      || reprEntry.denied
      || reprEntry.revision !== revision
      || badContent(reprEntry.contentKey)
      || badMetadata(reprEntry.rightsMetadataHash)) {
      return null
    }
    return primary.root
      ? [
          { id: primary.root._id, key: primary.key, revision: primary.revision, pathOnly: true },
          { id: reprEntry.root._id, key: reprEntry.key, revision: reprEntry.revision },
        ]
      : []
  }
  if (!permits(primary, revision, hasQuery ? undefined : contentKey)
    || (!hasQuery && badMetadata(primary.rightsMetadataHash))
    || (args.requireContentKey && !hasQuery && primary.contentKey && !contentKey)) {
    return null
  }
  if (reprEntry && (reprEntry.denied || badContent(reprEntry.contentKey) || badMetadata(reprEntry.rightsMetadataHash))) return null
  return primary.root
    ? [{ id: primary.root._id, key: primary.key, revision: primary.revision, ...(hasQuery ? { pathOnly: true as const } : {}) }]
    : []
}

export async function isFolderlessSourceWithdrawn(ctx: ReadCtx, source: Doc<'phaseGFolderlessSources'>) {
  return (await readLiveFolderlessSourceGrants(ctx, source)) === null
}

export async function readLiveFolderlessSourceGrants(
  ctx: ReadCtx,
  source: Doc<'phaseGFolderlessSources'>,
): Promise<SourceGrant[] | null> {
  if (source.rightsStatus !== 'permitted') return null
  const url = source.canonicalUrl ?? source.publicLocator
  const primary = await readAuthority(ctx, url)
  if (!primary || primary.denied || (source.rightsKey !== undefined && source.rightsKey !== primary.key)) {
    return null
  }
  const revision = source.rightsRevision ?? 0
  const expectedReprKey = source.representationKey
    ?? source.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
  const rightsMetadataHash = revision === 0 && !source.rightsGrants?.length
    ? await sourceRightsMetadataKey({
        rightsProvenance: source.rightsProvenance,
        license: source.license,
        licenseUrl: source.licenseUrl,
      })
    : undefined
  return await evaluateSourceGrants(ctx, {
    url,
    primary,
    revision,
    contentKey: await sourceContentKey(source.verifiedContentHash),
    ...(rightsMetadataHash ? { rightsMetadataHash } : {}),
    ...(expectedReprKey ? { expectedReprKey } : {}),
    grants: source.rightsGrants,
    allowMissingRoot: true,
    requirePrimaryFirst: false,
    requireGrantId: false,
    requireContentKey: false,
  })
}

export async function readLiveSharedCacheGrants(ctx: ReadCtx, row: Shared): Promise<SourceGrant[] | null> {
  if (!HAS_PHASE_G_CAPABILITIES) return null
  if (isPhaseGMetaKey(row.canonicalUrl)) return null
  const canonical = deriveCanonicalRightsUrl(row.canonicalUrl)
  if (!canonical) return null
  const primary = await readAuthority(ctx, canonical)
  if (!primary || primary.denied) return null
  // Reject non-canonical legacy rows (e.g. /%6Danual) once a canonicalized cache row exists.
  if (primary.cache && primary.cache._id !== row._id) return null
  const revision = row.rightsRevision ?? 0
  const rightsMetadataHash = row.rightsMetadataHash ?? (
    revision === 0 && !row.rightsGrants?.length
      ? await sourceRightsMetadataKey({
          rightsProvenance: row.rightsProvenance,
          license: row.license,
          licenseUrl: row.licenseUrl,
        })
      : undefined
  )
  return await evaluateSourceGrants(ctx, {
    url: canonical,
    primary,
    revision,
    contentKey: await sourceContentKey(row.contentHash),
    ...(rightsMetadataHash ? { rightsMetadataHash } : {}),
    grants: row.rightsGrants,
    allowMissingRoot: false,
    requirePrimaryFirst: true,
    requireGrantId: false,
    requireContentKey: false,
  })
}

// Row-level provenance carried on snapshots acquired/migrated under Phase G.
export function hasStoredPublicSourceProvenance(snapshot: Snapshot): boolean {
  return snapshot.publicAccess !== undefined
    || (snapshot.publicRightsKey !== undefined && snapshot.publicRightsKey !== 'local')
}

export function hasPublicEvidence(snapshot: Snapshot, identity?: Identity | null): boolean {
  return snapshot.publicAccess !== undefined || snapshot.fetchPolicyVersion !== undefined
    || Boolean(snapshot.privateLocator?.startsWith('https:') || snapshot.publicLocator?.startsWith('https:'))
    || Boolean(identity?.canonicalUrl || identity?.privateLocator?.startsWith('https:') || identity?.publicLocator?.startsWith('https:'))
}

// Row-level public-web check using only already-loaded snapshot/identity fields so
// folder-only and non-web ordinary parity rows incur zero extra DB reads.
export function hasSnapshotPublicWebEvidence(snapshot: Snapshot, identity?: Identity | null): boolean {
  if (snapshot.publicAccess !== undefined) return true
  if (identity?.origin === 'folder_document') return false
  if (snapshot.folderManifestId !== undefined || snapshot.objectKey !== undefined || snapshot.folderId !== undefined) return false
  return snapshot.fetchPolicyVersion !== undefined
    || Boolean(snapshot.privateLocator?.startsWith('https:') || snapshot.publicLocator?.startsWith('https:'))
    || Boolean(identity && (identity.canonicalUrl || identity.privateLocator?.startsWith('https:') || identity.publicLocator?.startsWith('https:')))
}

/**
 * Checks whether a provenance-tracked `candidate` public snapshot (such as a
 * pending-live-ingestion starter-track source) has been canonically withdrawn
 * via path- or representation-level prohibition.
 * Short-circuits with ZERO DB reads on ordinary untracked candidates.
 */
export async function isTrackedCandidateSnapshotWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
): Promise<boolean> {
  if (snapshot.status !== 'candidate' || !hasStoredPublicSourceProvenance(snapshot)) {
    return false
  }
  if (snapshot.rightsStatus === 'prohibited' || snapshot.publicRightsKey === 'denied') {
    return true
  }
  const url = snapshot.privateLocator ?? snapshot.publicLocator
  if (!url) return true
  const pathAuthority = await readAuthority(ctx, url)
  const reprAuthority = await readRepresentationAuthority(ctx, url, pathAuthority?.cache ?? null)
  return !pathAuthority || pathAuthority.denied || !reprAuthority || reprAuthority.denied
}

// Row-level provenance-gated snapshot withdrawal check for personal export.
// Short-circuits immediately with 0 DB reads when Phase G is off and the row
// carries no stored Phase G / backfilled provenance.
export async function isSnapshotWithdrawnForExport(
  ctx: ReadCtx,
  snapshot: Snapshot,
): Promise<boolean> {
  if (snapshot.status === 'candidate') return await isTrackedCandidateSnapshotWithdrawn(ctx, snapshot)
  if (!HAS_PHASE_G_CAPABILITIES && !hasStoredPublicSourceProvenance(snapshot)) return false
  if (snapshot.rightsStatus === 'prohibited' || snapshot.publicRightsKey === 'denied') return true
  if (!hasPublicEvidence(snapshot)) return false
  return await isPhaseGSnapshotWithdrawn(ctx, snapshot)
}

// Single canonical snapshot withdrawal predicate. Checks explicit local snapshot
// status and identity tombstones BEFORE any shared-authority fast path, and
// short-circuits with zero shared-table reads for non-Phase-G snapshots when
// capabilities are off.
export async function isPhaseGSnapshotWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
): Promise<boolean> {
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined
    || snapshot.status === 'unavailable' || snapshot.status === 'rejected'
    || eff === 'unavailable' || eff === 'rejected') {
    return true
  }
  const source = identity === undefined ? await ctx.db.get(snapshot.sourceIdentityId) : identity
  if (!source || source._id !== snapshot.sourceIdentityId || source.userId !== snapshot.userId
    || source.learningVoidId !== snapshot.learningVoidId || source.tombstonedAt !== undefined) {
    return true
  }
  if (source.origin === 'folder_document') return !!snapshot.publicAccess
  if (!HAS_PHASE_G_CAPABILITIES && !hasStoredPublicSourceProvenance(snapshot)) return false
  if (!snapshot.contentHash) return true

  const pins = snapshot.publicAccess
  if (pins && !pins.backfilled && (!source.canonicalUrl || !snapshot.privateLocator)) return true
  const submitted = source.canonicalUrl ?? source.privateLocator ?? source.publicLocator
  const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
  const contentKey = await sourceContentKey(snapshot.contentHash)

  const pathEntries = new Map<string, Authority | null>()
  const loadPathEntry = async (url: string | undefined): Promise<Authority | null> => {
    if (!url) return null
    if (pathEntries.has(url)) return pathEntries.get(url) ?? null
    const loaded = await readAuthority(ctx, url)
    pathEntries.set(url, loaded)
    return loaded
  }

  for (const [url, pin] of [[submitted, pins?.submitted], [fetched, pins?.fetched]] as const) {
    const pathOnly = pin ? Boolean(pin.pathOnly) : hasRepresentationQuery(url)
    const entry = await loadPathEntry(url)
    const requireRoot = Boolean(pin) && !pins?.backfilled
    if ((requireRoot && !entry?.root)
      || !permits(entry, pin?.revision ?? 0, pathOnly ? undefined : contentKey)
      || (pin?.key !== undefined && pin.key !== entry.key)
      || (!pathOnly && pins?.rightsMetadataHash !== undefined && !!entry.rightsMetadataHash && entry.rightsMetadataHash !== pins.rightsMetadataHash)) {
      return true
    }
    if (submitted === fetched && pins?.submitted.key === pins?.fetched.key
      && pins?.submitted.revision === pins?.fetched.revision
      && pins?.submitted.pathOnly === pins?.fetched.pathOnly) break
  }

  const checkedReprKeys = new Set<string>()
  if (pins?.hops) {
    if (pins.hops.length > MAX_STORED_GRANTS) return true
    for (const hop of pins.hops) {
      if (hop.key.startsWith('repr:') && !pins.backfilled) checkedReprKeys.add(hop.key)
      if ((hop.key === pins.submitted.key && hop.revision === pins.submitted.revision && hop.pathOnly === pins.submitted.pathOnly)
        || (hop.key === pins.fetched.key && hop.revision === pins.fetched.revision && hop.pathOnly === pins.fetched.pathOnly)) continue
      if (await isRightsGrantWithdrawn(
        ctx,
        hop,
        hop.pathOnly ? undefined : contentKey,
        hop.pathOnly ? undefined : pins.rightsMetadataHash,
        { allowMissingRoot: Boolean(pins.backfilled), requireRightsMetadataMatch: Boolean(pins.backfilled) },
      )) return true
    }
  }

  for (const url of new Set([submitted, fetched])) {
    const reprKey = await sourceRepresentationRightsKey(url)
    if (!reprKey || checkedReprKeys.has(reprKey)) continue
    checkedReprKeys.add(reprKey)
    const pathEntry = url ? pathEntries.get(url) : undefined
    const bareCache = pathEntry !== undefined ? (pathEntry?.cache ?? null) : undefined
    const reprEntry = await readRepresentationAuthority(ctx, url, bareCache)
    const matchingReprHop = pins?.hops?.find(h => h.key === reprKey)
    const expectedReprRev = matchingReprHop
      ? matchingReprHop.revision
      : ((!pins || pins.backfilled) && snapshot.publicRightsKey === reprKey ? (snapshot.publicRightsRevision ?? 0) : 0)
    if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== expectedReprRev)
      || (reprEntry.contentKey && reprEntry.contentKey !== contentKey)
      || (reprEntry.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, reprEntry.rightsMetadataHash)))) {
      return true
    }
    if ((!pins || pins.backfilled) && !hasRepresentationQuery(url) && !reprEntry?.root) {
      const bareEntry = await loadPathEntry(url)
      if (bareEntry && ((bareEntry.contentKey && bareEntry.contentKey !== contentKey)
        || (bareEntry.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, bareEntry.rightsMetadataHash)))) {
        return true
      }
    }
  }
  return false
}

export function cacheRevision(row: Shared) {
  return privacyDigest(['phase-g.cache.v1', row])
}

export async function canDeliverSource(ctx: ReadCtx, pin: {
  canonicalUrl: string
  rightsRevision?: number
  verifiedContentHash?: string
  expectedReprKey?: string
  grants?: SourceGrant[]
  cachePin?: string
}, now: number) {
  const entry = await readAuthority(ctx, pin.canonicalUrl)
  if (!entry || entry.denied) return false
  if (pin.grants && pin.grants.length === 0) return false
  const contentKey = pin.verifiedContentHash && await sourceContentKey(pin.verifiedContentHash)
  const verified = await evaluateSourceGrants(ctx, {
    url: pin.canonicalUrl,
    primary: entry,
    revision: pin.rightsRevision ?? 0,
    contentKey: contentKey || undefined,
    ...(pin.expectedReprKey ? { expectedReprKey: pin.expectedReprKey } : {}),
    grants: pin.grants,
    allowMissingRoot: false,
    requirePrimaryFirst: true,
    requireGrantId: true,
    requireContentKey: true,
  })
  if (!verified) return false
  if (pin.cachePin !== undefined) {
    const cache = entry.cache
    return LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache && !!cache && cache.expiresAt > now
      && cache.rightsRevision === pin.rightsRevision && cache.contentHash === pin.verifiedContentHash
      && await cacheRevision(cache) === pin.cachePin
  }
  return true
}
