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
const IDENTITY_SNAPSHOT_SAMPLE_LIMIT = 4
export const UNKEYED_ROLLBACK_BARRIER_PREFIX = 'meta:unkeyed_barrier:'
const LEGACY_UNKEYED_ROLLBACK_BARRIER_KEY = 'meta:unkeyed_rollback_barrier'

export function isUnkeyedRollbackBarrierKey(canonicalUrl: string): boolean {
  return canonicalUrl.startsWith(UNKEYED_ROLLBACK_BARRIER_PREFIX)
    || canonicalUrl === LEGACY_UNKEYED_ROLLBACK_BARRIER_KEY
}

export type UnkeyedRollbackBarrierMemo = Map<string, Promise<boolean>>

export function createUnkeyedRollbackBarrierMemo(): UnkeyedRollbackBarrierMemo {
  return new Map()
}

export async function deriveBarrierOriginHash(rawUrl: string | undefined): Promise<string | null> {
  if (!rawUrl) return null
  let origin: string | null = null
  const range = deriveOriginRange(rawUrl)
  if (range) {
    origin = range.prefix.slice(0, -1).toLowerCase()
  }
  else {
    const fromPrefix = originRangeFromPrefix(rawUrl)
    if (fromPrefix) {
      origin = fromPrefix.prefix.slice(0, -1).toLowerCase()
    }
    else {
      try {
        const parsed = new URL(rawUrl)
        if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password) {
          origin = parsed.origin.toLowerCase()
        }
      }
      catch {
        return null
      }
    }
  }
  if (!origin) return null
  const digest = await privacyDigest(['phase-g.unkeyed-barrier-origin.v1', origin])
  return digest.slice('sha256:'.length)
}

export function unkeyedBarrierRowKey(
  originHash: string,
  sweepId: Id<'phaseGSharedPublicSources'> | string,
): string {
  return `${UNKEYED_ROLLBACK_BARRIER_PREFIX}${originHash}:${String(sweepId)}`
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

export type LiveRightsGrant = StoredRightsGrant & {
  id: Id<'phaseGSharedPublicSources'>
}

export type RightsSweep = {
  id: Id<'phaseGSharedPublicSources'>
  revision: number
  contentKey?: string
  rightsMetadataHash?: string
  denied?: true
}

export type RightsSweepContinuation = {
  stage: 'unkeyed_snapshots' | 'unkeyed_identities' | 'shared_hops' | 'shared_hops_v2' | 'shared_redirect_hops' | 'folderless_hops' | 'snapshot_hops'
  cursor: string | null
  originIndex?: number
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

function sharedRow(ctx: ReadCtx, key: string) {
  return ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', key)).unique()
}

export function hasActiveUnkeyedRollbackBarrierForOriginHash(
  ctx: ReadCtx,
  originHash: string,
  memo?: UnkeyedRollbackBarrierMemo,
): Promise<boolean> {
  const cached = memo?.get(originHash)
  if (cached) return cached
  const prefix = `${UNKEYED_ROLLBACK_BARRIER_PREFIX}${originHash}:`
  // ':' is ASCII 0x3A; ';' is ASCII 0x3B, yielding an exact per-origin barrier range.
  const upperBound = `${UNKEYED_ROLLBACK_BARRIER_PREFIX}${originHash};`
  const promise = ctx.db.query('phaseGSharedPublicSources')
    .withIndex('by_canonicalUrl', q => q.gte('canonicalUrl', prefix).lt('canonicalUrl', upperBound))
    .first()
    .then(row => row !== null)
  memo?.set(originHash, promise)
  return promise
}

export async function hasActiveUnkeyedRollbackBarrierForUrls(
  ctx: ReadCtx,
  urls: ReadonlyArray<string | undefined>,
  memo?: UnkeyedRollbackBarrierMemo,
): Promise<boolean> {
  const originHashes = new Set<string>()
  for (const url of urls) {
    if (!url || !url.startsWith('https:')) continue
    const hash = await deriveBarrierOriginHash(url)
    if (hash) originHashes.add(hash)
  }
  for (const originHash of originHashes) {
    if (await hasActiveUnkeyedRollbackBarrierForOriginHash(ctx, originHash, memo)) {
      return true
    }
  }
  return false
}

export async function hasActiveUnkeyedRollbackBarrierForSnapshot(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
  memo?: UnkeyedRollbackBarrierMemo,
): Promise<boolean> {
  // Derive origin strictly from snapshot locators without loading identity;
  // when identity is already loaded (e.g. listSourceReview), include its
  // canonicalUrl origin as well with zero extra document reads.
  return await hasActiveUnkeyedRollbackBarrierForUrls(
    ctx,
    [snapshot.privateLocator, snapshot.publicLocator, identity?.canonicalUrl],
    memo,
  )
}

export async function collectBarrierOriginHashes(
  ctx: ReadCtx,
  args: {
    observedUrls?: ReadonlyArray<string | undefined>
    originPrefixes?: ReadonlyArray<string | undefined>
    extraOriginHashes?: ReadonlyArray<string>
    discoverRedirected?: boolean
  },
): Promise<string[]> {
  const hashes = new Set<string>()
  for (const h of args.extraOriginHashes ?? []) {
    if (/^[a-f0-9]{64}$/u.test(h)) hashes.add(h)
  }
  const addUrlOrigin = async (url: string | undefined) => {
    const hash = await deriveBarrierOriginHash(url)
    if (hash) hashes.add(hash)
  }
  const normalizedPrefixes = new Set<string>()
  for (const prefix of args.originPrefixes ?? []) {
    const range = prefix ? originRangeFromPrefix(prefix) : null
    if (range) {
      normalizedPrefixes.add(range.prefix)
      await addUrlOrigin(range.prefix)
    }
    else if (prefix) {
      await addUrlOrigin(prefix)
    }
  }
  const exactUrls = new Set<string>()
  for (const raw of (args.observedUrls ?? []).slice(0, 16)) {
    if (!raw) continue
    await addUrlOrigin(raw)
    const range = deriveOriginRange(raw)
    if (range) normalizedPrefixes.add(range.prefix)
    const repr = deriveCanonicalRepresentationUrl(raw)
    if (repr) exactUrls.add(repr)
    const path = deriveCanonicalRightsUrl(raw)
    if (path) {
      exactUrls.add(path)
      if (!path.endsWith('/')) exactUrls.add(`${path}/`)
    }
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password) {
        parsed.hash = ''
        exactUrls.add(parsed.toString())
      }
    }
    catch {
      // ignore malformed URL
    }
  }

  if (args.discoverRedirected) {
    const seenIdentities = new Set<string>()
    const identities: Identity[] = []
    const collectIdentity = (identity: Identity) => {
      const idStr = String(identity._id)
      if (seenIdentities.has(idStr) || identities.length >= 16) return
      seenIdentities.add(idStr)
      if (identity.origin === 'folder_document' || identity.tombstonedAt !== undefined) return
      identities.push(identity)
    }
    for (const exactUrl of exactUrls) {
      if (identities.length >= 16) break
      const byExact = await ctx.db.query('learnSourceIdentities')
        .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', exactUrl))
        .take(8)
      for (const identity of byExact) collectIdentity(identity)
    }
    for (const prefix of [...normalizedPrefixes].slice(0, 8)) {
      if (identities.length >= 16) break
      const range = originRangeFromPrefix(prefix)
      if (!range) continue
      const byOrigin = await ctx.db.query('learnSourceIdentities')
        .withIndex('by_canonicalUrl', q => q.gte('canonicalUrl', range.prefix).lt('canonicalUrl', range.upperBound))
        .take(8)
      for (const identity of byOrigin) collectIdentity(identity)
    }
    for (const identity of identities) {
      const [newestSnaps, oldestSnaps] = await Promise.all([
        ctx.db.query('learnSourceSnapshots')
          .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
            q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id))
          .order('desc')
          .take(4),
        ctx.db.query('learnSourceSnapshots')
          .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
            q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id))
          .order('asc')
          .take(4),
      ])
      for (const snap of [...newestSnaps, ...oldestSnaps]) {
        if (snap.rightsStatus !== 'permitted' || snap.evidencePurgedAt !== undefined) continue
        if (snap.privateLocator?.startsWith('https:')) await addUrlOrigin(snap.privateLocator)
        if (snap.publicLocator?.startsWith('https:')) await addUrlOrigin(snap.publicLocator)
      }
    }
  }

  return [...hashes].sort()
}

export async function activateUnkeyedRollbackBarrier(
  ctx: MutationCtx,
  sweeps: ReadonlyArray<{ id: Id<'phaseGSharedPublicSources'>, revision: number }>,
  originHashes: readonly string[],
  now: number,
): Promise<void> {
  const cleanOriginHashes = [...new Set(originHashes.filter(h => /^[a-f0-9]{64}$/u.test(h)))]
  if (!sweeps.length || !cleanOriginHashes.length) return
  for (const sweep of sweeps) {
    const authorityRow = await ctx.db.get(sweep.id)
    const recordedHashes = new Map<string, number>()
    for (const entry of authorityRow?.rightsGrants ?? []) {
      if (/^[a-f0-9]{64}$/u.test(entry.key)) {
        recordedHashes.set(entry.key, entry.revision)
      }
    }
    for (const originHash of cleanOriginHashes) {
      const barrierKey = unkeyedBarrierRowKey(originHash, sweep.id)
      const existing = await sharedRow(ctx, barrierKey)
      const nextRevision = Math.max(existing?.rightsRevision ?? 0, sweep.revision)
      if (existing) {
        if ((existing.rightsRevision ?? 0) < nextRevision) {
          await ctx.db.patch(existing._id, { rightsRevision: nextRevision, verifiedAt: now })
        }
      }
      else {
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          canonicalUrl: barrierKey,
          publicLocator: '',
          title: '',
          attribution: '',
          rightsStatus: 'prohibited' as const,
          rightsProvenance: 'noarchive' as const,
          rightsRevision: nextRevision,
          contentHash: '',
          contentType: 'text/html' as const,
          verifiedExcerpt: '',
          topicTokens: [],
          searchText: '',
          verifiedAt: now,
          expiresAt: Number.MAX_SAFE_INTEGER,
        })
      }
      const prevRecorded = recordedHashes.get(originHash)
      recordedHashes.set(originHash, prevRecorded === undefined ? nextRevision : Math.max(prevRecorded, nextRevision))
    }
    if (authorityRow) {
      const nextGrants: StoredRightsGrant[] = [...recordedHashes.entries()].map(([key, revision]) => ({ key, revision }))
      await ctx.db.patch(authorityRow._id, { rightsGrants: nextGrants })
    }
  }
}

export async function reconcileUnkeyedRollbackBarrier(
  ctx: MutationCtx,
  completedSweeps: ReadonlyArray<{ id: Id<'phaseGSharedPublicSources'>, revision: number }>,
  originHashes: readonly string[] = [],
): Promise<void> {
  const cleanExtraHashes = originHashes.filter(h => /^[a-f0-9]{64}$/u.test(h))
  const maxCompletedBySweep = new Map<string, { id: Id<'phaseGSharedPublicSources'>, revision: number }>()
  for (const sweep of completedSweeps) {
    const key = String(sweep.id)
    const prev = maxCompletedBySweep.get(key)
    if (!prev || sweep.revision > prev.revision) {
      maxCompletedBySweep.set(key, { id: sweep.id, revision: sweep.revision })
    }
  }
  for (const sweep of maxCompletedBySweep.values()) {
    const authorityRow = await ctx.db.get(sweep.id)
    // Never clear barrier rows while this sweep is still pending or re-armed at a newer revision.
    if (authorityRow?.sweepPending && (authorityRow.rightsRevision ?? 0) >= sweep.revision) {
      continue
    }
    const candidateHashes = new Set<string>(cleanExtraHashes)
    for (const entry of authorityRow?.rightsGrants ?? []) {
      if (/^[a-f0-9]{64}$/u.test(entry.key)) {
        candidateHashes.add(entry.key)
      }
    }
    const remainingGrants: StoredRightsGrant[] = []
    for (const originHash of candidateHashes) {
      const barrierKey = unkeyedBarrierRowKey(originHash, sweep.id)
      const barrier = await sharedRow(ctx, barrierKey)
      if (!barrier) continue
      if ((barrier.rightsRevision ?? 0) <= sweep.revision) {
        await ctx.db.delete(barrier._id)
      }
      else {
        remainingGrants.push({ key: originHash, revision: barrier.rightsRevision ?? 0 })
      }
    }
    if (authorityRow?.rightsGrants?.length) {
      await ctx.db.patch(authorityRow._id, {
        rightsGrants: remainingGrants.length ? remainingGrants : undefined,
      })
    }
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
  return { id, key: entry.key, revision: entry.revision, pathOnly: true as const }
}

async function hasLegacyEvidenceToSweep(
  ctx: ReadCtx,
  pathKey: string,
  reprUrl: string,
  pathUrl: string,
): Promise<boolean> {
  const [unkeyedFolderless, keyedFolderless] = await Promise.all([
    ctx.db.query('phaseGFolderlessSources')
      .withIndex('by_rightsKey_and_rightsStatus_and_rightsRevision', q =>
        q.eq('rightsKey', undefined).eq('rightsStatus', 'permitted'))
      .first(),
    ctx.db.query('phaseGFolderlessSources')
      .withIndex('by_rightsKey_and_rightsStatus_and_rightsRevision', q =>
        q.eq('rightsKey', pathKey).eq('rightsStatus', 'permitted'))
      .first(),
  ])
  if (unkeyedFolderless !== null || keyedFolderless !== null) return true

  const range = deriveOriginRange(reprUrl)
  if (!range) return false

  const [originSnapshots, originShared, originIdentities] = await Promise.all([
    ctx.db.query('learnSourceSnapshots')
      .withIndex('by_rightsStatus_and_privateLocator', q =>
        q.eq('rightsStatus', 'permitted').gte('privateLocator', range.prefix).lt('privateLocator', range.upperBound))
      .take(8),
    ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_canonicalUrl', q =>
        q.gte('canonicalUrl', range.prefix).lt('canonicalUrl', range.upperBound))
      .take(8),
    ctx.db.query('learnSourceIdentities')
      .withIndex('by_canonicalUrl', q =>
        q.gte('canonicalUrl', range.prefix).lt('canonicalUrl', range.upperBound))
      .take(4),
  ])
  if (originSnapshots.length === 8
    || originSnapshots.some(s => s.evidencePurgedAt === undefined && (s.publicRightsKey === undefined || s.publicRightsKey === pathKey))) {
    return true
  }
  if (originShared.length === 8
    || originShared.some(row => row.rightsStatus === 'permitted' && (!row.rightsGrants?.length || deriveCanonicalRightsUrl(row.canonicalUrl) === pathUrl))) {
    return true
  }
  for (const identity of originIdentities) {
    if (identity.origin === 'folder_document' || identity.tombstonedAt !== undefined) continue
    const snaps = await ctx.db.query('learnSourceSnapshots')
      .withIndex('by_userId_and_sourceIdentityId_and_evidencePurgedAt', q =>
        q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id).eq('evidencePurgedAt', undefined))
      .take(IDENTITY_SNAPSHOT_SAMPLE_LIMIT)
    // Treat hitting the bounded sample limit as incomplete so 4+ earlier candidate
    // revisions can never hide a redirected permitted snapshot behind them.
    if (snaps.length >= IDENTITY_SNAPSHOT_SAMPLE_LIMIT
      || snaps.some(s => s.rightsStatus === 'permitted' && (s.publicRightsKey === undefined || s.publicRightsKey === pathKey || !s.publicAccess?.hops?.some(h => h.key.startsWith('repr:'))))) {
      return true
    }
  }
  return originIdentities.length === 4
}

export async function loadPendingRightsSweeps(
  ctx: ReadCtx,
  sweeps: ReadonlyArray<{ id: Id<'phaseGSharedPublicSources'>, revision: number }> | undefined,
): Promise<Map<string, RightsSweep>> {
  const pending = new Map<string, RightsSweep>()
  for (const sweep of sweeps?.slice(0, 32) ?? []) {
    const row = await ctx.db.get(sweep.id)
    if (row?.sweepPending && row.rightsRevision === sweep.revision) {
      pending.set(row.canonicalUrl, {
        id: sweep.id,
        revision: sweep.revision,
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
) {
  const denied = !contentKey
  const contentChanged = !denied && Boolean(entry.contentKey && entry.contentKey !== contentKey)
  const metadataChanged = !denied && Boolean(entry.rightsMetadataHash && rightsMetadataHash && entry.rightsMetadataHash !== rightsMetadataHash)
  const baseRevision = Math.max(entry.revision, minRevision)
  const revision = baseRevision + Number(denied || contentChanged || metadataChanged)
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key,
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
  const reprPlans = new Map<string, { entry: Authority, pathKey: string, pathUrl: string, pathRevision: number, needsWrite: boolean, firstObservation: boolean, skipped: boolean }>()
  const correctionsOnlyWrites: Array<{ key: string, entry: Authority, pathKey: string, reprUrl: string, pathUrl: string, minRevision: number, firstObservation: boolean }> = []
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
      const firstObservation = !effectiveReprEntry.root && !effectiveReprEntry.cache && !effectiveReprEntry.contentKey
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
        firstObservation,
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
        firstObservation: false,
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
        const sweepFirstObservation = plan.firstObservation && await hasLegacyEvidenceToSweep(ctx, plan.pathKey, reprUrl, plan.pathUrl)
        const written = await writeAuthority(
          ctx, plan.entry, nextObservation, args.rightsProvenance, args.now,
          contentKey, rightsMetadataHash, plan.pathRevision, sweepFirstObservation,
        )
        reprGrants.set(reprUrl, { key: written.key, revision: written.revision })
        grants.push({ id: written.id, key: written.key, revision: written.revision })
        if (reprUrl === reprFetched) targetCacheEvicted = written.cacheEvicted
        if (written.revision > plan.entry.revision || sweepFirstObservation) {
          corrections.push({ id: written.id, revision: written.revision })
        }
      }
      else {
        reprGrants.set(reprUrl, { key: plan.entry.key, revision: plan.entry.revision })
        grants.push({ id: plan.entry.root!._id, key: plan.entry.key, revision: plan.entry.revision })
      }
    }
  }
  else {
    const updatedRevisions = new Map<string, number>()
    for (const { key, entry, pathKey, reprUrl, pathUrl, minRevision, firstObservation } of correctionsOnlyWrites) {
      const sweepFirstObservation = firstObservation && await hasLegacyEvidenceToSweep(ctx, pathKey, reprUrl, pathUrl)
      const written = await writeAuthority(
        ctx, entry, nextObservation, args.rightsProvenance, args.now,
        contentKey, rightsMetadataHash, minRevision, sweepFirstObservation,
      )
      updatedRevisions.set(key, written.revision)
      if (written.revision > entry.revision || sweepFirstObservation) {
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
    targetPathEntry: pathPlans.get(canonicalFetched)!.entry,
    targetReprEntry: reprPlans.get(reprFetched)!.entry,
    targetCacheEvicted,
    contentKey,
    rightsMetadataHash,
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
    const sweep = { id: grant.id, revision: grant.revision, denied: true as const }
    sweeps.push({ id: grant.id, revision: grant.revision })
    byKey.set(grant.key, sweep)
    invalidatedShared++
  }
  for (const reprUrl of reprUrlList) {
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, null)
    if (!reprEntry?.root) continue
    const grant = await writeAuthority(ctx, reprEntry, observation, args.reason, args.now)
    const sweep = { id: grant.id, revision: grant.revision, denied: true as const }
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
) {
  const root = await sharedRow(ctx, grant.key)
  if (!root) return true
  return root.rightsStatus !== 'permitted'
    || (root.rightsRevision ?? 0) !== grant.revision
    || (!grant.pathOnly && contentKey !== undefined && !!root.contentHash && root.contentHash !== contentKey)
    || (!grant.pathOnly && rightsMetadataHash !== undefined && !!root.rightsMetadataHash && root.rightsMetadataHash !== rightsMetadataHash)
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
  if (isUnkeyedRollbackBarrierKey(row.canonicalUrl)) return null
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

// Live normalized canonical authority check for unkeyed ordinary public-web
// snapshots during rollback (including >72 matches, percent-encoded paths, and
// identical-byte license/rights-metadata corrections).
export async function isUnkeyedPublicSnapshotWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
): Promise<boolean> {
  if (snapshot.rightsStatus === 'prohibited') return true
  if (!hasSnapshotPublicWebEvidence(snapshot, identity)) return false
  const source = identity === undefined ? await ctx.db.get(snapshot.sourceIdentityId) : identity
  if (!source || source.origin === 'folder_document') return false
  const submitted = source.canonicalUrl ?? source.privateLocator ?? source.publicLocator
  const fetched = snapshot.privateLocator ?? submitted ?? snapshot.publicLocator
  const urls = [...new Set([submitted, fetched].filter((url): url is string => Boolean(url)))]
  if (urls.length === 0) return false
  const contentKey = snapshot.contentHash ? await sourceContentKey(snapshot.contentHash) : undefined
  for (const url of urls) {
    const pathOnly = hasRepresentationQuery(url)
    const entry = await readAuthority(ctx, url)
    if (entry && (entry.denied || entry.revision !== 0
      || (!pathOnly && entry.contentKey && (!contentKey || entry.contentKey !== contentKey))
      || (!pathOnly && entry.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, entry.rightsMetadataHash)))) {
      return true
    }
    const reprEntry = await readRepresentationAuthority(ctx, url, pathOnly ? null : (entry?.cache ?? null))
    if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== 0)
      || (reprEntry.contentKey && (!contentKey || reprEntry.contentKey !== contentKey))
      || (reprEntry.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, reprEntry.rightsMetadataHash)))) {
      return true
    }
  }
  return false
}

// Single per-origin barrier-gated snapshot withdrawal check for personal export.
export async function isSnapshotWithdrawnForExport(
  ctx: ReadCtx,
  snapshot: Snapshot,
  unkeyedBarrier?: UnkeyedRollbackBarrierMemo,
): Promise<boolean> {
  if (snapshot.status === 'candidate') return false
  if (!HAS_PHASE_G_CAPABILITIES && !hasStoredPublicSourceProvenance(snapshot)) {
    if (snapshot.rightsStatus !== 'permitted' || !hasSnapshotPublicWebEvidence(snapshot)) return false
    if (!(await hasActiveUnkeyedRollbackBarrierForSnapshot(ctx, snapshot, undefined, unkeyedBarrier))) return false
    return await isUnkeyedPublicSnapshotWithdrawn(ctx, snapshot)
  }
  if (snapshot.rightsStatus === 'prohibited') return true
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
  if (pins && (!source.canonicalUrl || !snapshot.privateLocator)) return true
  const submitted = source.canonicalUrl ?? source.privateLocator ?? source.publicLocator
  const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
  const contentKey = await sourceContentKey(snapshot.contentHash)

  for (const [url, pin] of [[submitted, pins?.submitted], [fetched, pins?.fetched]] as const) {
    const pathOnly = pin ? Boolean(pin.pathOnly) : hasRepresentationQuery(url)
    if (await isCanonicalSharedSourceWithdrawn(
      ctx,
      url,
      pin?.revision,
      pathOnly ? undefined : snapshot.contentHash,
      pin?.key,
      Boolean(pin),
      pathOnly ? undefined : pins?.rightsMetadataHash,
    )) return true
    if (submitted === fetched && pins?.submitted.key === pins?.fetched.key
      && pins?.submitted.revision === pins?.fetched.revision
      && pins?.submitted.pathOnly === pins?.fetched.pathOnly) break
  }

  const checkedReprKeys = new Set<string>()
  if (pins?.hops) {
    if (pins.hops.length > MAX_STORED_GRANTS) return true
    for (const hop of pins.hops) {
      if (hop.key.startsWith('repr:')) checkedReprKeys.add(hop.key)
      if ((hop.key === pins.submitted.key && hop.revision === pins.submitted.revision && hop.pathOnly === pins.submitted.pathOnly)
        || (hop.key === pins.fetched.key && hop.revision === pins.fetched.revision && hop.pathOnly === pins.fetched.pathOnly)) continue
      if (await isRightsGrantWithdrawn(ctx, hop, hop.pathOnly ? undefined : contentKey, hop.pathOnly ? undefined : pins.rightsMetadataHash)) return true
    }
  }

  for (const url of new Set([submitted, fetched])) {
    const reprKey = await sourceRepresentationRightsKey(url)
    if (!reprKey || checkedReprKeys.has(reprKey)) continue
    checkedReprKeys.add(reprKey)
    const reprEntry = await readRepresentationAuthority(ctx, url)
    const expectedReprRev = !pins && snapshot.publicRightsKey === reprKey ? (snapshot.publicRightsRevision ?? 0) : 0
    if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== expectedReprRev)
      || (reprEntry.contentKey && reprEntry.contentKey !== contentKey)
      || (reprEntry.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, reprEntry.rightsMetadataHash)))) {
      return true
    }
    if (!pins && !hasRepresentationQuery(url) && !reprEntry?.root) {
      const pathEntry = await readAuthority(ctx, url)
      if (pathEntry?.rightsMetadataHash && !ordinarySnapshotMatchesObservedRightsMetadata(snapshot, pathEntry.rightsMetadataHash)) {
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
