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

const DEFAULT_RIGHTS_POLICY_VERSION = 'learn-v2.rights.v2'
const MAX_STORED_GRANTS = 12

// Per-transaction presence cache keyed on ctx.db. Stores the in-flight Promise
// synchronously so concurrent Promise.all callers (e.g. listSources over 8 URLs)
// share a single O(1) .take(1) compact range probe per transaction.
const retainedAuthorityCache = new WeakMap<object, Promise<boolean>>()

export type StoredRightsGrant = {
  key: string
  revision: number
  pathOnly?: true
}

export type RightsSweep = {
  id: Id<'phaseGSharedPublicSources'>
  revision: number
}

export type RightsSweepContinuation = {
  stage: 'shared_hops' | 'folderless_hops' | 'snapshot_hops'
  cursor: string | null
}

// The URL index has two disjoint namespaces. HTTPS keys are evictable cache
// entries. Digest keys are durable access records and never contain locators.
export async function sourceRightsKey(url: string | undefined) {
  const canonical = deriveCanonicalRightsUrl(url)
  return canonical ? privacyDigest(['phase-g.access.v1', canonical]) : null
}

export function hasRepresentationQuery(url: string | undefined): boolean {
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

export function markRetainedPublicSourceAuthorityPresent(ctx: ReadCtx) {
  retainedAuthorityCache.set(ctx.db, Promise.resolve(true))
}

export function invalidateRetainedPublicSourceAuthorityCache(ctx: ReadCtx) {
  retainedAuthorityCache.delete(ctx.db)
}

// Single O(1) presence probe memoized per transaction (ctx.db): on a fresh
// capability-off deployment with zero retained shared authority rows, this costs
// at most 1 compact range query per transaction, 0 docs read, 0 bytes read, and
// 0 writes — allowing rollback paths to enforce live authority whenever ANY
// retained authority exists without per-source off-mode read bloat.
export async function hasAnyRetainedPublicSourceAuthority(ctx: ReadCtx): Promise<boolean> {
  const cached = retainedAuthorityCache.get(ctx.db)
  if (cached) return await cached
  const pending = ctx.db.query('phaseGSharedPublicSources').take(1).then(
    rows => rows.length > 0,
    (error) => {
      if (retainedAuthorityCache.get(ctx.db) === pending) retainedAuthorityCache.delete(ctx.db)
      throw error
    },
  )
  retainedAuthorityCache.set(ctx.db, pending)
  return await pending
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

function hasStoredContentHash(row: Shared | null | undefined): boolean {
  return Boolean(row && row.contentHash.trim().length > 0)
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
  // Empty pathOnly barriers (contentHash === '') never carry representation content
  // or licence metadata and MUST NOT fabricate a rightsMetadataHash.
  const rightsMetadataHash = (rootHasContent ? root?.rightsMetadataHash : undefined)
    ?? (cacheHasContent && cache?.rightsStatus === 'permitted'
      ? await sourceRightsMetadataKey({
          rightsProvenance: cache.rightsProvenance,
          license: cache.license,
          licenseUrl: cache.licenseUrl,
        })
      : rootHasContent && root?.rightsStatus === 'permitted'
        && (root.rightsProvenance === 'link_license' || root.rightsProvenance === 'html_license')
        ? await sourceRightsMetadataKey({
            rightsProvenance: root.rightsProvenance,
            license: root.license,
            licenseUrl: root.licenseUrl,
          })
        : undefined)
  return {
    key, root, cache,
    revision: record?.rightsRevision ?? 0,
    denied: record?.rightsStatus === 'prohibited' || cache?.rightsStatus === 'prohibited',
    contentKey: rootHasContent ? root!.contentHash : (cacheHasContent ? await sourceContentKey(cache!.contentHash) : undefined),
    rightsMetadataHash,
  }
}

type Authority = NonNullable<Awaited<ReturnType<typeof readAuthority>>>

// True ONLY when a bare-path authority row carries positive evidence of legacy
// representation content (non-empty contentHash) rather than being an empty
// pathOnly barrier created for query-bearing siblings.
export function hasLegacyContentAuthority(entry: Authority | null | undefined): entry is Authority {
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
  const rightsMetadataHash = (rootHasContent ? root?.rightsMetadataHash : undefined)
    ?? (cacheHasContent && cache?.rightsStatus === 'permitted'
      ? await sourceRightsMetadataKey({
          rightsProvenance: cache.rightsProvenance,
          license: cache.license,
          licenseUrl: cache.licenseUrl,
        })
      : rootHasContent && root?.rightsStatus === 'permitted'
        && (root.rightsProvenance === 'link_license' || root.rightsProvenance === 'html_license')
        ? await sourceRightsMetadataKey({
            rightsProvenance: root.rightsProvenance,
            license: root.license,
            licenseUrl: root.licenseUrl,
          })
        : undefined)
  return {
    key,
    root,
    cache,
    revision: root?.rightsRevision ?? 0,
    denied: root?.rightsStatus === 'prohibited' || cache?.rightsStatus === 'prohibited',
    contentKey: rootHasContent ? root!.contentHash : (cacheHasContent ? await sourceContentKey(cache!.contentHash) : undefined),
    rightsMetadataHash,
  }
}

export async function writePathBarrierAuthority(
  ctx: MutationCtx,
  entry: Authority,
  observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'],
  now: number,
) {
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key, publicLocator: '', title: '', attribution: '',
    rightsStatus: 'permitted' as const,
    rightsProvenance, rightsRevision: entry.revision, observationVersion,
    rightsWithdrawnAt: entry.root?.rightsWithdrawnAt,
    sweepPending: entry.root?.sweepPending,
    contentHash: '', contentType: 'text/html' as const,
    verifiedExcerpt: '', topicTokens: [], searchText: '', verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
  if (entry.cache && entry.denied) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  markRetainedPublicSourceAuthorityPresent(ctx)
  return { id, key: entry.key, revision: entry.revision, pathOnly: true as const }
}

export async function writeAuthority(
  ctx: MutationCtx,
  entry: Authority,
  observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'],
  now: number,
  contentKey?: string,
  rightsMetadataHash?: string,
  minRevision = 0,
) {
  const denied = !contentKey
  const contentChanged = !denied && Boolean(entry.contentKey && entry.contentKey !== contentKey)
  const metadataChanged = !denied && Boolean(entry.rightsMetadataHash && rightsMetadataHash && entry.rightsMetadataHash !== rightsMetadataHash)
  const baseRevision = Math.max(entry.revision, minRevision)
  const revision = baseRevision + Number(denied || contentChanged || metadataChanged)
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key, publicLocator: '', title: '', attribution: '',
    rightsStatus: denied ? 'prohibited' as const : 'permitted' as const,
    rightsProvenance, rightsRevision: revision, observationVersion,
    ...(denied || !rightsMetadataHash ? {} : { rightsMetadataHash }),
    rightsWithdrawnAt: denied ? now : entry.root?.rightsWithdrawnAt,
    sweepPending: entry.root?.sweepPending || revision > entry.revision || undefined,
    contentHash: contentKey ?? '', contentType: 'text/html' as const,
    verifiedExcerpt: '', topicTokens: [], searchText: '', verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
  const cacheEvicted = Boolean(entry.cache && (denied || entry.contentKey !== contentKey || metadataChanged || entry.denied))
  if (cacheEvicted && entry.cache) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  markRetainedPublicSourceAuthorityPresent(ctx)
  return { id, key: entry.key, revision, cacheEvicted }
}

function permits(entry: Authority | null, revision = 0, contentKey?: string): entry is Authority {
  return !!entry && !entry.denied && entry.revision === revision
    && (!entry.contentKey || contentKey === undefined || entry.contentKey === contentKey)
}

export async function isRightsGrantWithdrawn(ctx: ReadCtx, grant: StoredRightsGrant, contentKey?: string) {
  const root = await sharedRow(ctx, grant.key)
  if (!root) return grant.revision !== 0
  return root.rightsStatus !== 'permitted'
    || (root.rightsRevision ?? 0) !== grant.revision
    || (!grant.pathOnly && contentKey !== undefined && !!root.contentHash && root.contentHash !== contentKey)
}

export async function isCanonicalSharedSourceWithdrawn(ctx: ReadCtx, url: string | undefined,
  revision = 0, contentHash?: string, rightsKey?: string) {
  const entry = await readAuthority(ctx, url)
  return !permits(entry, revision, contentHash === undefined ? undefined : await sourceContentKey(contentHash))
    || (rightsKey !== undefined && rightsKey !== entry.key)
}

function permitsPath(entry: Authority | null, maxRevision = 0): entry is Authority {
  return !!entry && !entry.denied && entry.revision <= maxRevision
}

export async function isFolderlessSourceWithdrawn(ctx: ReadCtx, source: Doc<'phaseGFolderlessSources'>) {
  if (source.rightsStatus !== 'permitted') return true
  const url = source.canonicalUrl ?? source.publicLocator
  const hasQuery = hasRepresentationQuery(url)
  const primary = await readAuthority(ctx, url)
  const contentKey = await sourceContentKey(source.verifiedContentHash)
  if (!primary || primary.denied || (source.rightsKey !== undefined && source.rightsKey !== primary.key)) return true
  const sourceRev = source.rightsRevision ?? 0
  if (source.rightsGrants?.length) {
    if (source.rightsGrants.length > MAX_STORED_GRANTS) return true
    const expectedReprKey = await sourceRepresentationRightsKey(url)
    let checkedRepr = false
    for (const grant of source.rightsGrants) {
      if (grant.key === expectedReprKey) checkedRepr = true
      if (grant.key === primary.key) {
        if (!primary.root) {
          if (grant.revision !== 0) return true
        }
        else if (primary.root.rightsStatus !== 'permitted'
          || (primary.root.rightsRevision ?? 0) !== grant.revision
          || (!grant.pathOnly && !!primary.root.contentHash && primary.root.contentHash !== contentKey)) {
          return true
        }
        continue
      }
      if (await isRightsGrantWithdrawn(ctx, grant, grant.pathOnly ? undefined : contentKey)) return true
    }
    if (!checkedRepr && expectedReprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, url, hasQuery ? null : primary.cache)
      if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== sourceRev) || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) {
        return true
      }
    }
    return false
  }
  const reprEntry = await readRepresentationAuthority(ctx, url, hasQuery ? null : primary.cache)
  if (reprEntry?.root) {
    if (!permitsPath(primary, sourceRev)) return true
    return reprEntry.denied || reprEntry.revision !== sourceRev || (Boolean(reprEntry.contentKey) && reprEntry.contentKey !== contentKey)
  }
  if (!permits(primary, sourceRev, hasQuery ? undefined : contentKey)) return true
  if (reprEntry && (reprEntry.denied || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) return true
  return false
}

export async function readLiveFolderlessSourceGrants(
  ctx: ReadCtx,
  source: Doc<'phaseGFolderlessSources'>,
): Promise<SourceGrant[] | null> {
  if (source.rightsStatus !== 'permitted') return null
  const url = source.canonicalUrl ?? source.publicLocator
  const hasQuery = hasRepresentationQuery(url)
  const primary = await readAuthority(ctx, url)
  const contentKey = await sourceContentKey(source.verifiedContentHash)
  if (!primary || primary.denied || (source.rightsKey !== undefined && source.rightsKey !== primary.key)) {
    return null
  }
  const sourceRev = source.rightsRevision ?? 0
  if (source.rightsGrants?.length) {
    if (source.rightsGrants.length > MAX_STORED_GRANTS) return null
    const ordered = [
      ...source.rightsGrants.filter(grant => grant.key === primary.key),
      ...source.rightsGrants.filter(grant => grant.key !== primary.key),
    ]
    const expectedReprKey = await sourceRepresentationRightsKey(url)
    let checkedRepr = false
    const grants: SourceGrant[] = []
    let missingRoot = false
    for (const storedGrant of ordered) {
      if (storedGrant.key === expectedReprKey) checkedRepr = true
      const root = storedGrant.key === primary.key ? primary.root : await sharedRow(ctx, storedGrant.key)
      if (!root) {
        if (storedGrant.revision !== 0) return null
        missingRoot = true
        continue
      }
      if (root.rightsStatus !== 'permitted'
        || (root.rightsRevision ?? 0) !== storedGrant.revision
        || (!storedGrant.pathOnly && !!root.contentHash && root.contentHash !== contentKey)) {
        return null
      }
      grants.push({
        id: root._id,
        key: storedGrant.key,
        revision: storedGrant.revision,
        ...(storedGrant.pathOnly ? { pathOnly: true as const } : {}),
      })
    }
    if (!checkedRepr && expectedReprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, url, hasQuery ? null : primary.cache)
      if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== sourceRev) || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) {
        return null
      }
    }
    if (missingRoot) return []
    if (grants[0]?.key !== primary.key) {
      if (!primary.root) return []
      grants.unshift({
        id: primary.root._id,
        key: primary.key,
        revision: primary.revision,
        pathOnly: true as const,
      })
    }
    return grants
  }
  const reprEntry = await readRepresentationAuthority(ctx, url, hasQuery ? null : primary.cache)
  if (reprEntry?.root) {
    if (!permitsPath(primary, sourceRev) || reprEntry.denied || reprEntry.revision !== sourceRev
      || (reprEntry.contentKey && reprEntry.contentKey !== contentKey)) {
      return null
    }
    if (!primary.root) return []
    return [
      { id: primary.root._id, key: primary.key, revision: primary.revision, pathOnly: true as const },
      { id: reprEntry.root._id, key: reprEntry.key, revision: reprEntry.revision },
    ]
  }
  if (!permits(primary, sourceRev, hasQuery ? undefined : contentKey)) return null
  if (reprEntry && (reprEntry.denied || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) return null
  return primary.root
    ? [{ id: primary.root._id, key: primary.key, revision: primary.revision, ...(hasQuery ? { pathOnly: true as const } : {}) }]
    : []
}

export async function readLiveSharedCacheGrants(ctx: ReadCtx, row: Shared): Promise<SourceGrant[] | null> {
  if (!HAS_PHASE_G_CAPABILITIES && !(await hasAnyRetainedPublicSourceAuthority(ctx))) {
    return null
  }
  const primary = await readAuthority(ctx, row.canonicalUrl)
  const contentKey = await sourceContentKey(row.contentHash)
  if (!primary || primary.denied) return null
  if (row.rightsGrants?.length) {
    if (row.rightsGrants.length > MAX_STORED_GRANTS || row.rightsGrants[0]?.key !== primary.key) return null
    const expectedReprKey = await sourceRepresentationRightsKey(row.canonicalUrl)
    let checkedRepr = false
    const grants: SourceGrant[] = []
    for (const storedGrant of row.rightsGrants) {
      if (storedGrant.key === expectedReprKey) checkedRepr = true
      const root = storedGrant.key === primary.key ? primary.root : await sharedRow(ctx, storedGrant.key)
      if (!root || root.rightsStatus !== 'permitted' || (root.rightsRevision ?? 0) !== storedGrant.revision
        || (!storedGrant.pathOnly && root.contentHash && root.contentHash !== contentKey)) return null
      grants.push({
        id: root._id,
        key: storedGrant.key,
        revision: storedGrant.revision,
        ...(storedGrant.pathOnly ? { pathOnly: true as const } : {}),
      })
    }
    if (!checkedRepr && expectedReprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, row.canonicalUrl, primary.cache)
      if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== (row.rightsRevision ?? 0)) || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) {
        return null
      }
    }
    return grants
  }
  const rowRev = row.rightsRevision ?? 0
  const reprEntry = await readRepresentationAuthority(ctx, row.canonicalUrl, primary.cache)
  if (reprEntry?.root) {
    if (!permitsPath(primary, rowRev) || reprEntry.denied || reprEntry.revision !== rowRev
      || (reprEntry.contentKey && reprEntry.contentKey !== contentKey)) {
      return null
    }
    return primary.root
      ? [
          { id: primary.root._id, key: primary.key, revision: primary.revision, pathOnly: true as const },
          { id: reprEntry.root._id, key: reprEntry.key, revision: reprEntry.revision },
        ]
      : []
  }
  if (!permits(primary, rowRev, contentKey)) return null
  return primary.root ? [{ id: primary.root._id, key: primary.key, revision: primary.revision }] : []
}

// An owner fetch never admits a URL to the public cache or overrides a denial.
// Only the verified acquisition can bind new epochs, never acceptance or cloning.
export async function commitVerifiedPublicAccess(
  ctx: MutationCtx,
  args: {
    submitted: string
    fetched: string
    observedUrls?: readonly string[]
    hash: string
    observation: number | undefined
    rightsProvenance: 'link_license' | 'html_license'
    license?: string
    licenseUrl?: string
    rightsPolicyVersion?: string
    now: number
  },
) {
  const reprSubmitted = deriveCanonicalRepresentationUrl(args.submitted)
  const reprFetched = deriveCanonicalRepresentationUrl(args.fetched)
  const canonicalSubmitted = deriveCanonicalRightsUrl(args.submitted)
  const canonicalFetched = deriveCanonicalRightsUrl(args.fetched)
  if (!reprSubmitted || !reprFetched || !canonicalSubmitted || !canonicalFetched) throw new Error('Source evidence unavailable')
  const reprUrlList = [...new Set([
    reprSubmitted,
    reprFetched,
    ...(args.observedUrls ?? []).map(deriveCanonicalRepresentationUrl).filter((url): url is string => url !== null),
  ])]
  if (reprUrlList.length > 6) throw new Error('Source evidence unavailable')

  const contentKey = await sourceContentKey(args.hash)
  const rightsMetadataHash = await sourceRightsMetadataKey({
    rightsProvenance: args.rightsProvenance,
    license: args.license,
    licenseUrl: args.licenseUrl,
    rightsPolicyVersion: args.rightsPolicyVersion,
  })
  const pathPlans = new Map<string, { entry: Authority, needsPathBarrierWrite: boolean }>()
  const reprPlans = new Map<string, { entry: Authority, pathRevision: number, needsWrite: boolean }>()
  let needsWrite = false

  for (const reprUrl of reprUrlList) {
    const pathUrl = deriveCanonicalRightsUrl(reprUrl)
    if (!pathUrl) throw new Error('Source evidence unavailable')
    const isBarePath = reprUrl === pathUrl
    let pathPlan = pathPlans.get(pathUrl)
    if (!pathPlan) {
      const entry = await readAuthority(ctx, pathUrl)
      if (!entry || entry.denied) throw new Error('Source evidence unavailable')
      const unchangedPathEpoch0 = entry.revision === 0 && !entry.denied
      if (args.observation === undefined) {
        if (entry.revision !== 0) throw new Error('Source evidence unavailable')
      }
      else if ((entry.root?.observationVersion ?? 0) > args.observation && !unchangedPathEpoch0) {
        throw new Error('Source evidence unavailable')
      }
      const needsPathBarrierWrite = !entry.root
      if (needsPathBarrierWrite) needsWrite = true
      pathPlan = { entry, needsPathBarrierWrite }
      pathPlans.set(pathUrl, pathPlan)
    }
    const pathEntry = pathPlan.entry
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, isBarePath ? pathEntry.cache : null)
    if (!reprEntry || reprEntry.denied) throw new Error('Source evidence unavailable')
    // Backward compatibility: ONLY if a legacy bare-path root carries positive
    // content evidence (non-empty contentHash) without a repr: row yet, honour
    // its content/metadata baseline so corrections advance cleanly.
    const hasLegacyBare = !reprEntry.root && isBarePath && hasLegacyContentAuthority(pathEntry)
    const legacyBareContentKey = hasLegacyBare ? pathEntry.contentKey : undefined
    const legacyBareMetaHash = hasLegacyBare ? pathEntry.rightsMetadataHash : undefined
    const effectiveReprEntry: Authority = legacyBareContentKey || legacyBareMetaHash
      ? {
          ...reprEntry,
          contentKey: reprEntry.contentKey ?? legacyBareContentKey,
          rightsMetadataHash: reprEntry.rightsMetadataHash ?? legacyBareMetaHash,
        }
      : reprEntry
    const contentMatches = !effectiveReprEntry.contentKey || effectiveReprEntry.contentKey === contentKey
    const metadataMatches = !effectiveReprEntry.rightsMetadataHash || effectiveReprEntry.rightsMetadataHash === rightsMetadataHash
    const unchangedReprEpoch0 = effectiveReprEntry.revision === 0 && pathEntry.revision === 0 && contentMatches && metadataMatches
    if (args.observation === undefined) {
      if (effectiveReprEntry.revision !== 0 || !contentMatches || !metadataMatches) throw new Error('Source evidence unavailable')
    }
    else if ((effectiveReprEntry.root?.observationVersion ?? 0) > args.observation && !unchangedReprEpoch0) {
      throw new Error('Source evidence unavailable')
    }
    const needsReprWrite = !effectiveReprEntry.root
      || effectiveReprEntry.contentKey !== contentKey
      || effectiveReprEntry.rightsMetadataHash !== rightsMetadataHash
      || effectiveReprEntry.revision < pathEntry.revision
    if (needsReprWrite) needsWrite = true
    reprPlans.set(reprUrl, { entry: effectiveReprEntry, pathRevision: pathEntry.revision, needsWrite: needsReprWrite })
  }

  const nextObservation = needsWrite ? await latestObservation(ctx) + 1 : 0
  const pathGrants = new Map<string, StoredRightsGrant>()
  const reprGrants = new Map<string, StoredRightsGrant>()
  const corrections: RightsSweep[] = []

  for (const [pathUrl, plan] of pathPlans) {
    if (plan.needsPathBarrierWrite) {
      const grant = await writePathBarrierAuthority(ctx, plan.entry, nextObservation, args.rightsProvenance, args.now)
      pathGrants.set(pathUrl, { key: grant.key, revision: grant.revision, pathOnly: true })
    }
    else {
      pathGrants.set(pathUrl, { key: plan.entry.key, revision: plan.entry.revision, pathOnly: true })
    }
  }

  for (const [reprUrl, plan] of reprPlans) {
    if (plan.needsWrite) {
      const grant = await writeAuthority(
        ctx,
        plan.entry,
        nextObservation,
        args.rightsProvenance,
        args.now,
        contentKey,
        rightsMetadataHash,
        plan.pathRevision,
      )
      reprGrants.set(reprUrl, { key: grant.key, revision: grant.revision })
      if (grant.revision > plan.entry.revision) corrections.push({ id: grant.id, revision: grant.revision })
    }
    else {
      reprGrants.set(reprUrl, { key: plan.entry.key, revision: plan.entry.revision })
    }
  }

  const hopsMap = new Map<string, StoredRightsGrant>()
  for (const grant of pathGrants.values()) hopsMap.set(grant.key, grant)
  for (const grant of reprGrants.values()) hopsMap.set(grant.key, grant)
  const hops = [...hopsMap.values()]
  const submittedGrant = pathGrants.get(canonicalSubmitted)!
  const fetchedPathGrant = pathGrants.get(canonicalFetched)!
  const fetchedReprGrant = reprGrants.get(reprFetched)!
  return {
    publicAccess: {
      submitted: submittedGrant,
      fetched: fetchedPathGrant,
      hops,
    },
    primaryRightsKey: fetchedReprGrant.key,
    primaryRightsRevision: fetchedReprGrant.revision,
    corrections,
  }
}

// Post-rollback correction & local dependency-pinning check for leases acquired
// AFTER capability rollback. Never creates new shared rows or shared grants in
// phaseGSharedPublicSources; checks existing retained authority rows for all
// observed URLs, fails closed if any observed path/repr is denied, advances
// rightsRevision + returns sweeps when content or licence metadata changed on
// an existing retained content authority row, and ALWAYS returns owner-local
// opaque dependency pins (publicAccess + verified current representation
// revision) so intermediate hops and corrected revisions stay strictly bound.
export async function applyRetainedPublicAccessCorrections(
  ctx: MutationCtx,
  args: {
    submitted: string
    fetched: string
    observedUrls?: readonly string[]
    hash: string
    rightsProvenance: 'link_license' | 'html_license'
    license?: string
    licenseUrl?: string
    rightsPolicyVersion?: string
    now: number
  },
): Promise<{
  corrections: RightsSweep[]
  publicAccess?: {
    submitted: StoredRightsGrant
    fetched: StoredRightsGrant
    hops: StoredRightsGrant[]
  }
  primaryRightsKey?: string
  primaryRightsRevision?: number
}> {
  const reprSubmitted = deriveCanonicalRepresentationUrl(args.submitted)
  const reprFetched = deriveCanonicalRepresentationUrl(args.fetched)
  const canonicalSubmitted = deriveCanonicalRightsUrl(args.submitted)
  const canonicalFetched = deriveCanonicalRightsUrl(args.fetched)
  if (!reprSubmitted || !reprFetched || !canonicalSubmitted || !canonicalFetched) {
    throw new Error('Source evidence unavailable')
  }
  const reprUrlList = [...new Set([
    reprSubmitted,
    reprFetched,
    ...(args.observedUrls ?? []).map(deriveCanonicalRepresentationUrl).filter((url): url is string => url !== null),
  ])]
  if (reprUrlList.length > 6) throw new Error('Source evidence unavailable')

  const contentKey = await sourceContentKey(args.hash)
  const rightsMetadataHash = await sourceRightsMetadataKey({
    rightsProvenance: args.rightsProvenance,
    license: args.license,
    licenseUrl: args.licenseUrl,
    rightsPolicyVersion: args.rightsPolicyVersion,
  })

  const pathEntries = new Map<string, Authority>()
  const reprEntries = new Map<string, Authority>()
  const legacyBarePathUrls = new Set<string>()
  const pendingWrites: Array<{ key: string, entry: Authority }> = []
  const seenWriteKeys = new Set<string>()

  for (const reprUrl of reprUrlList) {
    const pathUrl = deriveCanonicalRightsUrl(reprUrl)
    if (!pathUrl) throw new Error('Source evidence unavailable')
    let pathEntry = pathEntries.get(pathUrl)
    if (!pathEntry) {
      const entry = await readAuthority(ctx, pathUrl)
      if (!entry || entry.denied) throw new Error('Source evidence unavailable')
      pathEntry = entry
      pathEntries.set(pathUrl, entry)
    }
    const isBarePath = reprUrl === pathUrl
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, isBarePath ? (pathEntry.cache ?? null) : null)
    if (!reprEntry || reprEntry.denied) throw new Error('Source evidence unavailable')
    reprEntries.set(reprUrl, reprEntry)

    if (reprEntry.root) {
      const contentChanged = Boolean(reprEntry.contentKey && reprEntry.contentKey !== contentKey)
      const metadataChanged = Boolean(reprEntry.rightsMetadataHash && reprEntry.rightsMetadataHash !== rightsMetadataHash)
      if ((contentChanged || metadataChanged) && !seenWriteKeys.has(reprEntry.key)) {
        seenWriteKeys.add(reprEntry.key)
        pendingWrites.push({ key: reprEntry.key, entry: reprEntry })
      }
    }
    else if (isBarePath && hasLegacyContentAuthority(pathEntry)) {
      // Backward compatibility ONLY for legacy bare-path content authority rows
      // created before repr: split. Empty pathOnly barriers (contentHash === '')
      // are never mistaken for bare-path content authority.
      legacyBarePathUrls.add(pathUrl)
      const contentChanged = Boolean(pathEntry.contentKey && pathEntry.contentKey !== contentKey)
      const metadataChanged = Boolean(pathEntry.rightsMetadataHash && pathEntry.rightsMetadataHash !== rightsMetadataHash)
      if ((contentChanged || metadataChanged) && !seenWriteKeys.has(pathEntry.key)) {
        seenWriteKeys.add(pathEntry.key)
        pendingWrites.push({ key: pathEntry.key, entry: pathEntry })
      }
    }
  }

  const corrections: RightsSweep[] = []
  const updatedRevisions = new Map<string, number>()
  if (pendingWrites.length) {
    const observation = await latestObservation(ctx) + 1
    for (const { key, entry } of pendingWrites) {
      const grant = await writeAuthority(ctx, entry, observation, args.rightsProvenance, args.now, contentKey, rightsMetadataHash)
      updatedRevisions.set(key, grant.revision)
      if (grant.revision > entry.revision) {
        corrections.push({ id: grant.id, revision: grant.revision })
      }
    }
  }

  // Construct owner-local opaque dependency pins without minting new shared rows.
  const pathGrants = new Map<string, StoredRightsGrant>()
  for (const [pathUrl, entry] of pathEntries) {
    const revision = updatedRevisions.get(entry.key) ?? entry.revision
    const isLegacyContent = legacyBarePathUrls.has(pathUrl)
    pathGrants.set(
      pathUrl,
      isLegacyContent
        ? { key: entry.key, revision }
        : { key: entry.key, revision, pathOnly: true },
    )
  }

  const reprGrants = new Map<string, StoredRightsGrant>()
  for (const [reprUrl, entry] of reprEntries) {
    const pathUrl = deriveCanonicalRightsUrl(reprUrl)!
    if (entry.root || (reprUrl === reprFetched && !legacyBarePathUrls.has(pathUrl))) {
      const revision = updatedRevisions.get(entry.key) ?? entry.revision
      reprGrants.set(reprUrl, { key: entry.key, revision })
    }
  }

  const hopsMap = new Map<string, StoredRightsGrant>()
  for (const grant of pathGrants.values()) hopsMap.set(grant.key, grant)
  for (const grant of reprGrants.values()) hopsMap.set(grant.key, grant)
  const hops = [...hopsMap.values()]
  const submittedGrant = pathGrants.get(canonicalSubmitted)!
  const fetchedPathGrant = pathGrants.get(canonicalFetched)!
  const fetchedReprGrant = reprGrants.get(reprFetched)
  const primaryGrant = fetchedReprGrant ?? fetchedPathGrant

  return {
    corrections,
    publicAccess: {
      submitted: submittedGrant,
      fetched: fetchedPathGrant,
      hops,
    },
    primaryRightsKey: primaryGrant.key,
    primaryRightsRevision: primaryGrant.revision,
  }
}

export async function withdrawObservedPublicAccess(
  ctx: MutationCtx,
  args: {
    urls: readonly string[]
    reason: 'noarchive' | 'robots_denied' | 'rights_unknown'
    now: number
  },
) {
  const pathUrlList = [...new Set(args.urls.map(deriveCanonicalRightsUrl).filter((url): url is string => url !== null))].slice(0, 6)
  const reprUrlList = [...new Set(
    args.urls
      .map(deriveCanonicalRepresentationUrl)
      .filter((url): url is string => url !== null),
  )].slice(0, 6)
  const sweeps: RightsSweep[] = []
  if (!pathUrlList.length && !reprUrlList.length) return { sweeps }
  const observation = await latestObservation(ctx) + 1
  for (const url of pathUrlList) {
    const entry = await readAuthority(ctx, url)
    if (!entry) continue
    const grant = await writeAuthority(ctx, entry, observation, args.reason, args.now)
    sweeps.push({ id: grant.id, revision: grant.revision })
  }
  for (const reprUrl of reprUrlList) {
    const reprEntry = await readRepresentationAuthority(ctx, reprUrl, null)
    if (!reprEntry?.root) continue
    const grant = await writeAuthority(ctx, reprEntry, observation, args.reason, args.now)
    sweeps.push({ id: grant.id, revision: grant.revision })
  }
  return { sweeps }
}

type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>

// Row-level provenance carried on snapshots acquired/migrated under Phase G.
export function hasStoredPublicSourceProvenance(snapshot: Snapshot): boolean {
  return snapshot.publicAccess !== undefined
    || (snapshot.publicRightsKey !== undefined && snapshot.publicRightsKey !== 'local')
}

// Digest-bearing legacy snapshots whose URL exists only on learnSourceIdentities.
export function isIdentityOnlyLegacyPublicSnapshot(snapshot: Snapshot): boolean {
  return Boolean(
    snapshot.contentHash
    && !hasPublicEvidence(snapshot)
    && snapshot.rightsStatus === 'permitted'
    && !snapshot.objectKey,
  )
}

// Folder files and locally authored evidence have no publisher. Legacy web
// fetches stored a locator before publicAccess existed. Never gate on flags.
export function hasPublicEvidence(snapshot: Snapshot, identity?: Identity | null) {
  return snapshot.publicAccess !== undefined || snapshot.fetchPolicyVersion !== undefined
    || snapshot.privateLocator?.startsWith('https:') || snapshot.publicLocator?.startsWith('https:')
    || !!(identity?.canonicalUrl || identity?.privateLocator?.startsWith('https:') || identity?.publicLocator?.startsWith('https:'))
}

export async function isPublicEvidenceWithdrawn(ctx: ReadCtx, snapshot: Snapshot, identity?: Identity | null) {
  if (!HAS_PHASE_G_CAPABILITIES && !hasStoredPublicSourceProvenance(snapshot)) {
    if (!hasPublicEvidence(snapshot, identity) && !isIdentityOnlyLegacyPublicSnapshot(snapshot)) {
      return false
    }
    if (!(await hasAnyRetainedPublicSourceAuthority(ctx))) {
      return snapshot.rightsStatus === 'prohibited' || snapshot.evidencePurgedAt !== undefined
    }
  }
  // Older digest-bearing snapshots can carry the URL on the identity alone.
  if (identity === undefined && isIdentityOnlyLegacyPublicSnapshot(snapshot)) {
    identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity) return true
  }
  return hasPublicEvidence(snapshot, identity) && await isPhaseGSnapshotWithdrawn(ctx, snapshot, identity, true)
}

export async function isPhaseGSnapshotWithdrawn(ctx: ReadCtx, snapshot: Snapshot,
  identity?: Identity | null, allowLegacyEvidence = false): Promise<boolean> {
  if (!HAS_PHASE_G_CAPABILITIES && allowLegacyEvidence && !hasStoredPublicSourceProvenance(snapshot)
    && !(await hasAnyRetainedPublicSourceAuthority(ctx))) {
    return snapshot.rightsStatus === 'prohibited' || snapshot.evidencePurgedAt !== undefined
  }
  const source = identity === undefined ? await ctx.db.get(snapshot.sourceIdentityId) : identity
  if (!source || source._id !== snapshot.sourceIdentityId || source.userId !== snapshot.userId
    || source.learningVoidId !== snapshot.learningVoidId || source.tombstonedAt !== undefined) return true
  if (source.origin === 'folder_document') return !!snapshot.publicAccess
  if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) return true
  const legacy = allowLegacyEvidence && !snapshot.publicAccess && !snapshot.fetchPolicyVersion
  const locator = legacy && !snapshot.privateLocator?.startsWith('https:') ? snapshot.publicLocator
    : snapshot.privateLocator ?? snapshot.publicLocator
  const submitted = source.canonicalUrl ?? source.privateLocator ?? source.publicLocator ?? (legacy ? locator : undefined)
  const fetched = locator ?? submitted
  if (!snapshot.contentHash) {
    // Pre-fetch-policy teaching records can have a URL but no digest. Never
    // infer a content match, grant a new epoch or admit these to discovery.
    if (!legacy) return true
    for (const url of new Set([submitted, fetched])) {
      const entry = await readAuthority(ctx, url)
      if (!permits(entry) || entry.contentKey) return true
      const reprEntry = await readRepresentationAuthority(ctx, url, hasRepresentationQuery(url) ? null : entry.cache)
      if (reprEntry && (reprEntry.denied || reprEntry.revision !== 0 || reprEntry.contentKey)) return true
    }
    return false
  }
  const pins = snapshot.publicAccess
  if (pins && (!source.canonicalUrl || !snapshot.privateLocator)) return true
  const contentKey = await sourceContentKey(snapshot.contentHash)
  for (const [url, pin] of [[submitted, pins?.submitted], [fetched, pins?.fetched]] as const) {
    const pathOnly = pin ? Boolean(pin.pathOnly) : hasRepresentationQuery(url)
    if (await isCanonicalSharedSourceWithdrawn(ctx, url, pin?.revision, pathOnly ? undefined : snapshot.contentHash, pin?.key)) return true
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
      if (await isRightsGrantWithdrawn(ctx, hop, hop.pathOnly ? undefined : contentKey)) return true
    }
  }
  // Check opaque repr:<sha256> representation authority for unpinned/legacy
  // snapshots (both bare and query-bearing) and pre-repr pinned snapshots so
  // content/licence corrections invalidate them immediately without persisting
  // raw query strings in shared records.
  for (const url of new Set([submitted, fetched])) {
    const reprKey = await sourceRepresentationRightsKey(url)
    if (!reprKey || checkedReprKeys.has(reprKey)) continue
    checkedReprKeys.add(reprKey)
    const reprEntry = await readRepresentationAuthority(ctx, url, null)
    const expectedReprRev = !pins && snapshot.publicRightsKey === reprKey ? (snapshot.publicRightsRevision ?? 0) : 0
    if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== expectedReprRev)
      || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))) {
      return true
    }
  }
  return false
}

export async function publicEvidenceAvailable(
  ctx: ReadCtx,
  userId: string,
  ids: readonly Id<'learnSourceSnapshots'>[],
  learningVoidId?: Id<'learningVoids'>,
  options: { enforceLocalState?: boolean } = {},
) {
  if (ids.length > 64) return false
  if (ids.length === 0) return true
  if (!HAS_PHASE_G_CAPABILITIES && !options.enforceLocalState && !(await hasAnyRetainedPublicSourceAuthority(ctx))) {
    return true
  }
  for (const id of new Set(ids)) {
    const snapshot = await ctx.db.get(id)
    if (!snapshot || snapshot.userId !== userId || (learningVoidId && snapshot.learningVoidId !== learningVoidId)
      || await isPublicEvidenceWithdrawn(ctx, snapshot)) return false
  }
  return true
}

async function deriveCompleteSessionSourceIds(
  ctx: ReadCtx,
  content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
  requireManifest: boolean,
): Promise<Id<'learnSourceSnapshots'>[] | null> {
  const jobs = await ctx.db.query('learnJobs').withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
    q.eq('userId', content.userId).eq('studySessionId', content.studySessionId)
      .eq('type', 'session_content_generation').eq('status', 'succeeded')).take(2)
  if (jobs.length > 1) return null
  const job = jobs[0]
  if (job && job.blueprintRevisionId !== blueprint._id) return null
  const ids = job?.dispatchSupportingSourceSnapshotIds ?? blueprint.generationSupportingSourceSnapshotIds
  if (ids?.length) return ids
  if (content.objectiveId) {
    // Earlier lessons without a generation job or a Blueprint source policy
    // can still have a pinned objective. Check its entire supporting set.
    const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId',
      q => q.eq('userId', content.userId).eq('objectiveId', content.objectiveId!)).take(65)
    if (links.length > 64) return null
    const supporting = links.filter(link => link.coverage !== 'gap').map(link => link.sourceSnapshotId)
    if (supporting.length) return supporting
  }
  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', content.userId).eq('sessionContentId', content._id))
    .take(33)
  if (claims.length > 32) return null
  const supportIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const claim of claims) {
    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', content.userId).eq('sessionContentClaimId', claim._id))
      .take(9)
    if (supports.length > 8) return null
    for (const support of supports) {
      const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
      if (!snapshotId) return null
      supportIds.add(snapshotId)
    }
  }
  if (supportIds.size > 0) return [...supportIds]
  if (requireManifest || job || blueprint.sourcePolicy) return null
  return []
}

// Retain all web inputs, including inputs which the model didn't cite. V1
// and V2 publications before this field both wrote candidateDigest and a
// succeeded job in the same transaction. Reuse its exact dispatch set and
// reconcile any partial stored publicEvidenceIds against the complete set.
export async function sessionPublicEvidenceIds(
  ctx: ReadCtx,
  content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
  allowLegacyLookup = false,
  requireManifest = false,
): Promise<Id<'learnSourceSnapshots'>[] | null> {
  const enforceReconciliation = HAS_PHASE_G_CAPABILITIES || await hasAnyRetainedPublicSourceAuthority(ctx)
  if (content.publicEvidenceIds !== undefined) {
    if (!enforceReconciliation) {
      return content.publicEvidenceIds
    }
    const reconciled = await deriveCompleteSessionSourceIds(
      ctx,
      content,
      blueprint,
      requireManifest || Boolean(content.candidateDigest || blueprint.sourcePolicy),
    )
    if (reconciled === null) return null
    const combined = [...new Set([...content.publicEvidenceIds, ...reconciled])]
    if (combined.length > 64) return null
    return combined
  }
  if (!HAS_PHASE_G_CAPABILITIES && !allowLegacyLookup && !requireManifest) return []
  if (!requireManifest && (blueprint.sourcePolicy === 'folder_only' || content.assessmentPurpose)) return []
  if (!requireManifest && !allowLegacyLookup && !content.candidateDigest && !blueprint.generationSupportingSourceSnapshotIds && !blueprint.sourcePolicy) return []
  return await deriveCompleteSessionSourceIds(ctx, content, blueprint, requireManifest)
}

export async function sessionPublicEvidenceAvailable(
  ctx: ReadCtx,
  content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
  allowLegacyLookup = false,
  requireManifest = false,
) {
  if (content.publicEvidenceIds === undefined) {
    if (!requireManifest && (blueprint.sourcePolicy === 'folder_only' || content.assessmentPurpose)) return true
    if (!requireManifest && !allowLegacyLookup && !content.candidateDigest && !blueprint.generationSupportingSourceSnapshotIds && !blueprint.sourcePolicy) return true
    if (!HAS_PHASE_G_CAPABILITIES && !requireManifest && !(await hasAnyRetainedPublicSourceAuthority(ctx))) {
      return true
    }
  }
  const enforceReconciliation = HAS_PHASE_G_CAPABILITIES || await hasAnyRetainedPublicSourceAuthority(ctx)
  const ids = await sessionPublicEvidenceIds(
    ctx,
    content,
    blueprint,
    allowLegacyLookup || enforceReconciliation,
    requireManifest,
  )
  return ids !== null && await publicEvidenceAvailable(
    ctx,
    content.userId,
    ids,
    blueprint.learningVoidId,
    { enforceLocalState: content.publicEvidenceIds !== undefined || requireManifest },
  )
}

export function cacheRevision(row: Shared) {
  return privacyDigest(['phase-g.cache.v1', row])
}

export async function canDeliverSource(ctx: ReadCtx, pin: {
  canonicalUrl: string
  rightsRevision?: number
  verifiedContentHash?: string
  grants?: SourceGrant[]
  cachePin?: string
}, now: number) {
  const entry = await readAuthority(ctx, pin.canonicalUrl)
  if (!entry || entry.denied) return false
  const hasQuery = hasRepresentationQuery(pin.canonicalUrl)
  const contentKey = pin.verifiedContentHash && await sourceContentKey(pin.verifiedContentHash)
  const pinRev = pin.rightsRevision ?? 0
  if (pin.grants) {
    if (pin.grants.length > MAX_STORED_GRANTS || pin.grants[0]?.key !== entry.key) return false
    const expectedReprKey = await sourceRepresentationRightsKey(pin.canonicalUrl)
    let checkedRepr = false
    for (const grant of pin.grants) {
      if (grant.key === expectedReprKey) checkedRepr = true
      const root = entry.key === grant.key ? entry.root : await sharedRow(ctx, grant.key)
      if (!root || root._id !== grant.id || root.rightsStatus !== 'permitted'
        || root.rightsRevision !== grant.revision
        || (!grant.pathOnly && (!contentKey || root.contentHash !== contentKey))) return false
    }
    if (!checkedRepr && expectedReprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, pin.canonicalUrl, hasQuery ? null : entry.cache)
      if (reprEntry && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== pinRev)
        || (reprEntry.contentKey && (!contentKey || reprEntry.contentKey !== contentKey)))) {
        return false
      }
    }
  }
  else {
    const reprEntry = await readRepresentationAuthority(ctx, pin.canonicalUrl, hasQuery ? null : entry.cache)
    if (reprEntry?.root) {
      if (!permitsPath(entry, pinRev) || reprEntry.denied || reprEntry.revision !== pinRev
        || (reprEntry.contentKey && (!contentKey || reprEntry.contentKey !== contentKey))) {
        return false
      }
    }
    else {
      if (!permits(entry, pin.rightsRevision, hasQuery ? undefined : contentKey) || (!hasQuery && entry.contentKey && !contentKey)) return false
      if (reprEntry && (reprEntry.denied || (reprEntry.contentKey && (!contentKey || reprEntry.contentKey !== contentKey)))) {
        return false
      }
    }
  }
  if (pin.cachePin !== undefined) {
    const cache = entry.cache
    return LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache && !!cache && cache.expiresAt > now
      && cache.rightsRevision === pin.rightsRevision && cache.contentHash === pin.verifiedContentHash
      && await cacheRevision(cache) === pin.cachePin
  }
  return true
}
