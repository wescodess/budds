import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { deriveCanonicalRightsUrl, type SourceGrant } from '../../shared/learn-phase-g-discovery'
import { LEARN_PHASE_G_CAPABILITIES, LEARN_PHASE_G_STORAGE_VERSION } from '../../shared/learn-phase-g-capabilities'
import { privacyDigest } from './learnV2ResponsePrivacy'

type ReadCtx = QueryCtx | MutationCtx
type Shared = Doc<'phaseGSharedPublicSources'>

// The URL index has two disjoint namespaces. HTTPS keys are evictable cache
// entries. Digest keys are durable access records and never contain locators.
export async function sourceRightsKey(url: string | undefined) {
  const canonical = deriveCanonicalRightsUrl(url)
  return canonical ? privacyDigest(['phase-g.access.v1', canonical]) : null
}

export function sourceContentKey(hash: string) {
  return privacyDigest(['phase-g.content.v1', hash.trim().toLowerCase().replace(/^sha256:/u, '')])
}

function sharedRow(ctx: ReadCtx, key: string) {
  return ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', key)).unique()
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
  return {
    key, root, cache,
    revision: record?.rightsRevision ?? 0,
    denied: record?.rightsStatus === 'prohibited' || cache?.rightsStatus === 'prohibited',
    contentKey: root?.contentHash || (cache?.contentHash ? await sourceContentKey(cache.contentHash) : undefined),
  }
}

type Authority = NonNullable<Awaited<ReturnType<typeof readAuthority>>>

export async function writeAuthority(ctx: MutationCtx, entry: Authority, observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'], now: number, contentKey?: string) {
  const denied = !contentKey
  const revision = entry.revision + Number(denied || Boolean(entry.contentKey && entry.contentKey !== contentKey))
  const row = {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: entry.key, publicLocator: '', title: '', attribution: '',
    rightsStatus: denied ? 'prohibited' as const : 'permitted' as const,
    rightsProvenance, rightsRevision: revision, observationVersion,
    rightsWithdrawnAt: denied ? now : entry.root?.rightsWithdrawnAt,
    sweepPending: entry.root?.sweepPending || revision > entry.revision || undefined,
    contentHash: contentKey ?? '', contentType: 'text/html' as const,
    verifiedExcerpt: '', topicTokens: [], searchText: '', verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
  if (entry.cache && (denied || entry.contentKey !== contentKey || entry.denied)) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  return { id, key: entry.key, revision }
}

function permits(entry: Authority | null, revision = 0, contentKey?: string): entry is Authority {
  return !!entry && !entry.denied && entry.revision === revision
    && (!entry.contentKey || contentKey === undefined || entry.contentKey === contentKey)
}

export async function isCanonicalSharedSourceWithdrawn(ctx: ReadCtx, url: string | undefined,
  revision = 0, contentHash?: string, rightsKey?: string) {
  const entry = await readAuthority(ctx, url)
  return !permits(entry, revision, contentHash === undefined ? undefined : await sourceContentKey(contentHash))
    || (rightsKey !== undefined && rightsKey !== entry.key)
}

export async function isFolderlessSourceWithdrawn(ctx: ReadCtx, source: Doc<'phaseGFolderlessSources'>) {
  return source.rightsStatus !== 'permitted'
    || await isCanonicalSharedSourceWithdrawn(ctx, source.canonicalUrl ?? source.publicLocator,
      source.rightsRevision, source.verifiedContentHash, source.rightsKey)
}

// This guard is additive to ownership, acceptance and entailment. Legacy
// snapshots have no regrant pin, so they can only use the original epoch.
export async function isPhaseGSnapshotWithdrawn(ctx: ReadCtx, snapshot: Doc<'learnSourceSnapshots'>,
  identity?: Doc<'learnSourceIdentities'> | null): Promise<boolean> {
  const source = identity === undefined ? await ctx.db.get(snapshot.sourceIdentityId) : identity
  if (!source || source._id !== snapshot.sourceIdentityId || source.userId !== snapshot.userId
    || source.learningVoidId !== snapshot.learningVoidId || source.tombstonedAt !== undefined) return true
  if (source.origin === 'folder_document') return false
  if (snapshot.rightsStatus !== 'permitted' || !snapshot.contentHash) return true
  const submitted = source.canonicalUrl ?? source.privateLocator ?? source.publicLocator
  const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
  for (const url of new Set([submitted, fetched])) {
    if (await isCanonicalSharedSourceWithdrawn(ctx, url, 0, snapshot.contentHash)) return true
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
  grants?: SourceGrant[]
  cachePin?: string
}, now: number) {
  const entry = await readAuthority(ctx, pin.canonicalUrl)
  const contentKey = pin.verifiedContentHash && await sourceContentKey(pin.verifiedContentHash)
  if (!permits(entry, pin.rightsRevision, contentKey) || (entry.contentKey && !contentKey)) return false
  if (pin.grants) {
    if (pin.grants.length > 6 || pin.grants[0]?.key !== entry.key) return false
    for (const grant of pin.grants) {
      const root = entry.key === grant.key ? entry.root : await sharedRow(ctx, grant.key)
      if (!root || root._id !== grant.id || root.rightsStatus !== 'permitted'
        || root.rightsRevision !== grant.revision || root.contentHash !== contentKey) return false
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
