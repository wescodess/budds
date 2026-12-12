import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { deriveCanonicalRightsUrl, type SourceGrant } from '../../shared/learn-phase-g-discovery'
import { LEARN_PHASE_G_CAPABILITIES, LEARN_PHASE_G_STORAGE_VERSION } from '../../shared/learn-phase-g-capabilities'
import { privacyDigest } from './learnPrivacyDigest'

type ReadCtx = Pick<QueryCtx, 'db'>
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

// An owner fetch never admits a URL to the public cache or overrides a denial.
// Only the verified acquisition can bind new epochs, never acceptance or cloning.
export async function pinVerifiedPublicAccess(ctx: ReadCtx, submitted: string, fetched: string,
  hash: string, observation: number | undefined) {
  const contentKey = await sourceContentKey(hash)
  const pin = async (url: string) => {
    const entry = await readAuthority(ctx, url)
    if (!entry || !permits(entry, entry.revision, contentKey)
      || (entry.root?.observationVersion ?? 0) > (observation ?? 0)
      || (observation === undefined && entry.revision !== 0)) throw new Error('Source evidence unavailable')
    return { key: entry.key, revision: entry.revision }
  }
  const first = await pin(submitted)
  return { submitted: first, fetched: submitted === fetched ? first : await pin(fetched) }
}

type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>

// Folder files and locally authored evidence have no publisher. Legacy web
// fetches stored a locator before publicAccess existed. Never gate on flags.
export function hasPublicEvidence(snapshot: Snapshot, identity?: Identity | null) {
  return snapshot.publicAccess !== undefined || snapshot.fetchPolicyVersion !== undefined
    || snapshot.privateLocator?.startsWith('https:') || snapshot.publicLocator?.startsWith('https:')
    || !!(identity?.canonicalUrl || identity?.privateLocator?.startsWith('https:') || identity?.publicLocator?.startsWith('https:'))
}

export async function isPublicEvidenceWithdrawn(ctx: ReadCtx, snapshot: Snapshot, identity?: Identity | null) {
  // Older digest-bearing snapshots can carry the URL on the identity alone.
  if (identity === undefined && snapshot.contentHash && !hasPublicEvidence(snapshot)
    && snapshot.rightsStatus === 'permitted' && !snapshot.objectKey) {
    identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity) return true
  }
  return hasPublicEvidence(snapshot, identity) && await isPhaseGSnapshotWithdrawn(ctx, snapshot, identity, true)
}

export async function isPhaseGSnapshotWithdrawn(ctx: ReadCtx, snapshot: Snapshot,
  identity?: Identity | null, allowLegacyEvidence = false): Promise<boolean> {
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
    }
    return false
  }
  const pins = snapshot.publicAccess
  if (pins && (!source.canonicalUrl || !snapshot.privateLocator)) return true
  for (const [url, pin] of [[submitted, pins?.submitted], [fetched, pins?.fetched]] as const) {
    if (await isCanonicalSharedSourceWithdrawn(ctx, url, pin?.revision, snapshot.contentHash, pin?.key)) return true
    if (submitted === fetched && pins?.submitted.key === pins?.fetched.key
      && pins?.submitted.revision === pins?.fetched.revision) break
  }
  return false
}

export async function publicEvidenceAvailable(ctx: ReadCtx, userId: string,
  ids: readonly Id<'learnSourceSnapshots'>[], learningVoidId?: Id<'learningVoids'>) {
  if (ids.length > 64) return false
  for (const id of new Set(ids)) {
    const snapshot = await ctx.db.get(id)
    if (!snapshot || snapshot.userId !== userId || (learningVoidId && snapshot.learningVoidId !== learningVoidId)
      || await isPublicEvidenceWithdrawn(ctx, snapshot)) return false
  }
  return true
}

// Retain all web inputs, including inputs which the model didn't cite. V1
// and V2 publications before this field both wrote candidateDigest and a
// succeeded job in the same transaction. Reuse its exact dispatch set.
export async function sessionPublicEvidenceIds(ctx: ReadCtx, content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>): Promise<Id<'learnSourceSnapshots'>[] | null> {
  if (content.publicEvidenceIds !== undefined) {
    return content.publicEvidenceIds
  }
  if (blueprint.sourcePolicy === 'folder_only' || content.assessmentPurpose) return []
  if (!content.candidateDigest && !blueprint.generationSupportingSourceSnapshotIds && !blueprint.sourcePolicy) return []
  const jobs = await ctx.db.query('learnJobs').withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
    q.eq('userId', content.userId).eq('studySessionId', content.studySessionId)
      .eq('type', 'session_content_generation').eq('status', 'succeeded')).take(2)
  if (jobs.length > 1) return null
  const job = jobs[0]
  if (job && job.blueprintRevisionId !== blueprint._id) return null
  const ids = job?.dispatchSupportingSourceSnapshotIds ?? blueprint.generationSupportingSourceSnapshotIds
  if (ids?.length) return ids
  if (job || blueprint.sourcePolicy || !content.objectiveId) return null
  // Earlier lessons without a generation job or a Blueprint source policy
  // can still have a pinned objective. Check its entire supporting set.
  const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId',
    q => q.eq('userId', content.userId).eq('objectiveId', content.objectiveId!)).take(65)
  if (links.length > 64) return null
  const supporting = links.filter(link => link.coverage !== 'gap').map(link => link.sourceSnapshotId)
  return supporting.length ? supporting : null
}

export async function sessionPublicEvidenceAvailable(ctx: ReadCtx, content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>) {
  const ids = await sessionPublicEvidenceIds(ctx, content, blueprint)
  return ids !== null && publicEvidenceAvailable(ctx, content.userId, ids, blueprint.learningVoidId)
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
