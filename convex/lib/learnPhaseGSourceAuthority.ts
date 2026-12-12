import { makeFunctionReference } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { deriveCanonicalRightsUrl, type SourceGrant } from '../../shared/learn-phase-g-discovery'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CLEANUP_BATCH_SIZE,
  LEARN_PHASE_G_STORAGE_VERSION,
} from '../../shared/learn-phase-g-capabilities'
import { privacyDigest } from './learnPrivacyDigest'
import { sanitizePublicSourceLocator } from './learnV2SourceSanitization'

type ReadCtx = Pick<QueryCtx, 'db'>
type Shared = Doc<'phaseGSharedPublicSources'>

const DEFAULT_RIGHTS_POLICY_VERSION = 'learn-v2.rights.v2'
const purgeContentCopiesRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeContentCopies')
const purgeSourceEvidenceRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeSourceEvidence')

export type StoredRightsGrant = {
  key: string
  revision: number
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
  const rightsMetadataHash = root?.rightsMetadataHash
    ?? (cache && cache.rightsStatus === 'permitted'
      ? await sourceRightsMetadataKey({
          rightsProvenance: cache.rightsProvenance,
          license: cache.license,
          licenseUrl: cache.licenseUrl,
        })
      : root && root.rightsStatus === 'permitted'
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
    contentKey: root?.contentHash || (cache?.contentHash ? await sourceContentKey(cache.contentHash) : undefined),
    rightsMetadataHash,
  }
}

type Authority = NonNullable<Awaited<ReturnType<typeof readAuthority>>>

export async function writeAuthority(
  ctx: MutationCtx,
  entry: Authority,
  observationVersion: number,
  rightsProvenance: Shared['rightsProvenance'],
  now: number,
  contentKey?: string,
  rightsMetadataHash?: string,
) {
  const denied = !contentKey
  const contentChanged = !denied && Boolean(entry.contentKey && entry.contentKey !== contentKey)
  const metadataChanged = !denied && Boolean(entry.rightsMetadataHash && rightsMetadataHash && entry.rightsMetadataHash !== rightsMetadataHash)
  const revision = entry.revision + Number(denied || contentChanged || metadataChanged)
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
  if (entry.cache && (denied || entry.contentKey !== contentKey || metadataChanged || entry.denied)) await ctx.db.delete(entry.cache._id)
  if (entry.root) await ctx.db.replace(entry.root._id, row)
  const id = entry.root?._id ?? await ctx.db.insert('phaseGSharedPublicSources', row)
  return { id, key: entry.key, revision }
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
    || (contentKey !== undefined && !!root.contentHash && root.contentHash !== contentKey)
}

export async function isCanonicalSharedSourceWithdrawn(ctx: ReadCtx, url: string | undefined,
  revision = 0, contentHash?: string, rightsKey?: string) {
  const entry = await readAuthority(ctx, url)
  return !permits(entry, revision, contentHash === undefined ? undefined : await sourceContentKey(contentHash))
    || (rightsKey !== undefined && rightsKey !== entry.key)
}

export async function isFolderlessSourceWithdrawn(ctx: ReadCtx, source: Doc<'phaseGFolderlessSources'>) {
  if (source.rightsStatus !== 'permitted') return true
  if (await isCanonicalSharedSourceWithdrawn(ctx, source.canonicalUrl ?? source.publicLocator,
    source.rightsRevision, source.verifiedContentHash, source.rightsKey)) return true
  if (!source.rightsGrants) return false
  if (source.rightsGrants.length > 6) return true
  const contentKey = await sourceContentKey(source.verifiedContentHash)
  const primaryKey = source.rightsKey ?? await sourceRightsKey(source.canonicalUrl ?? source.publicLocator)
  for (const grant of source.rightsGrants) {
    if (grant.key === primaryKey && grant.revision === (source.rightsRevision ?? 0)) continue
    if (await isRightsGrantWithdrawn(ctx, grant, contentKey)) return true
  }
  return false
}

export async function readLiveSharedCacheGrants(ctx: ReadCtx, row: Shared): Promise<SourceGrant[] | null> {
  const primary = await readAuthority(ctx, row.canonicalUrl)
  const contentKey = await sourceContentKey(row.contentHash)
  if (!permits(primary, row.rightsRevision, contentKey)) return null
  if (row.rightsGrants?.length) {
    if (row.rightsGrants.length > 6 || row.rightsGrants[0]?.key !== primary.key) return null
    const grants: SourceGrant[] = []
    for (const storedGrant of row.rightsGrants) {
      const root = storedGrant.key === primary.key ? primary.root : await sharedRow(ctx, storedGrant.key)
      if (!root || root.rightsStatus !== 'permitted' || (root.rightsRevision ?? 0) !== storedGrant.revision
        || (root.contentHash && root.contentHash !== contentKey)) return null
      grants.push({ id: root._id, key: storedGrant.key, revision: storedGrant.revision })
    }
    return grants
  }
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
  const canonicalSubmitted = deriveCanonicalRightsUrl(args.submitted)
  const canonicalFetched = deriveCanonicalRightsUrl(args.fetched)
  if (!canonicalSubmitted || !canonicalFetched) throw new Error('Source evidence unavailable')
  const urlList = [...new Set([
    canonicalSubmitted,
    canonicalFetched,
    ...(args.observedUrls ?? []).map(deriveCanonicalRightsUrl).filter((url): url is string => url !== null),
  ])]
  if (urlList.length > 6) throw new Error('Source evidence unavailable')

  const contentKey = await sourceContentKey(args.hash)
  const rightsMetadataHash = await sourceRightsMetadataKey({
    rightsProvenance: args.rightsProvenance,
    license: args.license,
    licenseUrl: args.licenseUrl,
    rightsPolicyVersion: args.rightsPolicyVersion,
  })
  const entries = new Map<string, Authority>()
  let needsWrite = false
  for (const url of urlList) {
    const entry = await readAuthority(ctx, url)
    if (!entry || entry.denied) throw new Error('Source evidence unavailable')
    const contentMatches = !entry.contentKey || entry.contentKey === contentKey
    const metadataMatches = !entry.rightsMetadataHash || entry.rightsMetadataHash === rightsMetadataHash
    const unchangedEpoch0 = entry.revision === 0 && contentMatches && metadataMatches
    if (args.observation === undefined) {
      if (entry.revision !== 0 || !contentMatches || !metadataMatches) throw new Error('Source evidence unavailable')
    }
    else if ((entry.root?.observationVersion ?? 0) > args.observation && !unchangedEpoch0) {
      throw new Error('Source evidence unavailable')
    }
    if (!entry.root || entry.contentKey !== contentKey || entry.rightsMetadataHash !== rightsMetadataHash) {
      needsWrite = true
    }
    entries.set(url, entry)
  }

  const nextObservation = needsWrite ? await latestObservation(ctx) + 1 : 0
  const hopGrants = new Map<string, StoredRightsGrant>()
  const corrections: RightsSweep[] = []
  for (const [url, entry] of entries) {
    if (!entry.root || entry.contentKey !== contentKey || entry.rightsMetadataHash !== rightsMetadataHash) {
      const grant = await writeAuthority(ctx, entry, nextObservation, args.rightsProvenance, args.now, contentKey, rightsMetadataHash)
      hopGrants.set(url, { key: grant.key, revision: grant.revision })
      if (grant.revision > entry.revision) corrections.push({ id: grant.id, revision: grant.revision })
    }
    else {
      hopGrants.set(url, { key: entry.key, revision: entry.revision })
    }
  }
  const hops = [...hopGrants.values()]
  return {
    publicAccess: {
      submitted: hopGrants.get(canonicalSubmitted)!,
      fetched: hopGrants.get(canonicalFetched)!,
      hops,
    },
    corrections,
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
  const urlList = [...new Set(args.urls.map(deriveCanonicalRightsUrl).filter((url): url is string => url !== null))].slice(0, 6)
  const sweeps: RightsSweep[] = []
  if (!urlList.length) return { sweeps }
  const observation = await latestObservation(ctx) + 1
  for (const url of urlList) {
    const entry = await readAuthority(ctx, url)
    if (!entry) continue
    const grant = await writeAuthority(ctx, entry, observation, args.reason, args.now)
    sweeps.push({ id: grant.id, revision: grant.revision })
  }
  return { sweeps }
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
  if (pins?.hops) {
    if (pins.hops.length > 6) return true
    const contentKey = await sourceContentKey(snapshot.contentHash)
    for (const hop of pins.hops) {
      if ((hop.key === pins.submitted.key && hop.revision === pins.submitted.revision)
        || (hop.key === pins.fetched.key && hop.revision === pins.fetched.revision)) continue
      if (await isRightsGrantWithdrawn(ctx, hop, contentKey)) return true
    }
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
export async function sessionPublicEvidenceIds(
  ctx: ReadCtx,
  content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
  allowLegacyLookup = false,
): Promise<Id<'learnSourceSnapshots'>[] | null> {
  if (content.publicEvidenceIds !== undefined) {
    return content.publicEvidenceIds
  }
  if (!HAS_PHASE_G_CAPABILITIES && !allowLegacyLookup) return []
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

export async function sessionPublicEvidenceAvailable(
  ctx: ReadCtx,
  content: Doc<'sessionContent'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
  allowLegacyLookup = false,
) {
  if (content.publicEvidenceIds === undefined && !HAS_PHASE_G_CAPABILITIES && !allowLegacyLookup) return true
  const ids = await sessionPublicEvidenceIds(ctx, content, blueprint, allowLegacyLookup)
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

function grantsMatchPending(grants: readonly StoredRightsGrant[] | undefined, pending: ReadonlyMap<string, RightsSweep>) {
  if (!grants?.length) return false
  return grants.some((grant) => {
    const sweep = pending.get(grant.key)
    return !!sweep && grant.revision < sweep.revision
  })
}

export async function invalidateOwnerEvidenceForSweeps(
  ctx: MutationCtx,
  pending: ReadonlyMap<string, RightsSweep>,
  now: number,
  options: {
    tokenIdentifier?: string
    folderlessVoidId?: Id<'phaseGFolderlessVoids'>
    continuation?: RightsSweepContinuation
    batchSize?: number
  } = {},
) {
  let invalidatedOwnerSources = 0
  let remaining = options.batchSize ?? LEARN_PHASE_G_CLEANUP_BATCH_SIZE
  const affectedVoids = new Map<Id<'phaseGFolderlessVoids'>, string>()
  let nextContinuation: RightsSweepContinuation | undefined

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
    const nextRecordRevision = (snapshot.recordRevision ?? 1) + 1
    await ctx.db.patch(snapshot._id, {
      status: ['user_accepted', 'rejected'].includes(snapshot.status) ? snapshot.status : 'unavailable',
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      unavailableReason: snapshot.unavailableReason ?? 'policy_denied',
      privateLocator: undefined,
      publicLocator: sanitizePublicSourceLocator(snapshot.publicLocator),
      recordRevision: nextRecordRevision,
      updatedAt: now,
    })
    const excerpts = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', snapshot.userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined))
      .take(2)
    const touchedContentIds = new Set<Id<'sessionContent'>>()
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
          touchedContentIds.add(claim.sessionContentId)
          await ctx.db.patch(claim._id, { claim: '[purged]' })
          await ctx.scheduler.runAfter(0, purgeContentCopiesRef, {
            userId: snapshot.userId,
            sessionContentId: claim.sessionContentId,
          })
        }
        await ctx.db.patch(support._id, { evidenceStatus: 'evidence_unavailable' })
      }
    }
    for (const sessionContentId of touchedContentIds) {
      const content = await ctx.db.get(sessionContentId)
      if (content && content.userId === snapshot.userId) {
        if (!content.publicEvidenceIds?.some(id => id === snapshot._id)) {
          await ctx.db.patch(content._id, {
            publicEvidenceIds: [...(content.publicEvidenceIds ?? []), snapshot._id],
          })
        }
        const scoringJobs = await ctx.db.query('learnJobs')
          .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
            q.eq('userId', snapshot.userId).eq('studySessionId', content.studySessionId)
              .eq('type', 'mastery_scoring').eq('status', 'leased'))
          .take(2)
        for (const job of scoringJobs) {
          if (job.hasPublicEvidence !== true) {
            await ctx.db.patch(job._id, { hasPublicEvidence: true })
          }
        }
      }
    }
    await ctx.scheduler.runAfter(0, purgeSourceEvidenceRef, {
      userId: snapshot.userId,
      sourceIdentityId: snapshot.sourceIdentityId,
      sourceSnapshotId: snapshot._id,
      reason: 'policy_denied',
    })
    invalidatedOwnerSources++
  }

  const visitFolderless = async (source: Doc<'phaseGFolderlessSources'>) => {
    remaining--
    if (source.rightsStatus === 'prohibited') return
    const key = source.rightsKey ?? await sourceRightsKey(source.canonicalUrl ?? source.publicLocator)
    const sweep = key && pending.get(key)
    if (!key || (sweep && (source.rightsRevision ?? 0) < sweep.revision) || grantsMatchPending(source.rightsGrants, pending)) {
      await invalidateFolderlessRow(source)
    }
    else if (!source.rightsKey) {
      await ctx.db.patch(source._id, { rightsKey: key })
    }
  }

  const visitSnapshot = async (snapshot: Snapshot) => {
    remaining--
    if (snapshot.rightsStatus !== 'permitted') return
    if (snapshot.evidencePurgedAt !== undefined) {
      if (snapshot.publicRightsKey === undefined) await ctx.db.patch(snapshot._id, { publicRightsKey: 'purged' })
      return
    }
    if (snapshot.publicAccess) {
      const hops = snapshot.publicAccess.hops ?? [snapshot.publicAccess.submitted, snapshot.publicAccess.fetched]
      if (grantsMatchPending(hops, pending)) {
        await invalidateSnapshotRow(snapshot)
      }
      else if (snapshot.publicRightsKey === undefined) {
        await ctx.db.patch(snapshot._id, {
          publicRightsKey: snapshot.publicAccess.fetched.key,
          publicRightsRevision: snapshot.publicAccess.fetched.revision,
          ...(hops.length > 1 ? { hasRedirectHops: true as const } : {}),
        })
      }
      return
    }
    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) {
      if (snapshot.publicRightsKey === undefined) await ctx.db.patch(snapshot._id, { publicRightsKey: 'local' })
      return
    }
    const submitted = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
    const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
    const [submittedKey, fetchedKey] = await Promise.all([sourceRightsKey(submitted), sourceRightsKey(fetched)])
    const submittedSweep = submittedKey && pending.get(submittedKey)
    const fetchedSweep = fetchedKey && pending.get(fetchedKey)
    const revision = snapshot.publicRightsRevision ?? 0
    if ((submittedSweep && revision < submittedSweep.revision) || (fetchedSweep && revision < fetchedSweep.revision)) {
      await invalidateSnapshotRow(snapshot)
      return
    }
    if (snapshot.publicRightsKey === undefined) {
      await ctx.db.patch(snapshot._id, {
        publicRightsKey: fetchedKey ?? submittedKey ?? 'local',
        publicRightsRevision: revision,
        ...(submittedKey && fetchedKey && submittedKey !== fetchedKey ? { hasRedirectHops: true as const } : {}),
      })
    }
  }

  if (pending.size > 0) {
    if (!options.continuation) {
      if (options.tokenIdentifier && options.folderlessVoidId && remaining > 0) {
        const active = await ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_userId_and_folderlessVoidId', q =>
            q.eq('userId', options.tokenIdentifier!).eq('folderlessVoidId', options.folderlessVoidId!))
          .take(remaining)
        for (const source of active) await visitFolderless(source)
      }

      // Migrate legacy live folderless rows out of the unkeyed range exactly once.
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

      // Drain direct and legacy-unkeyed owner snapshots matching the swept rights keys.
      for (const key of [undefined, ...pending.keys()]) {
        if (!remaining) break
        const rows = await ctx.db.query('learnSourceSnapshots')
          .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', (q) => {
            const live = q.eq('publicRightsKey', key).eq('rightsStatus', 'permitted')
            return key ? live.lt('publicRightsRevision', pending.get(key)!.revision) : live
          }).take(remaining)
        for (const snapshot of rows) await visitSnapshot(snapshot)
      }
    }

    // Drain multi-hop redirect records whose primary key may be a later hop (e.g. C when A or B is withdrawn).
    // Only enter Phase 4 once Phases 1-3 finished with remaining budget; otherwise let the next batch finish Phases 1-3 first.
    // At most one .paginate() call may execute per Convex mutation; small sets (<= remaining) drain synchronously via .take().
    let usedPagination = false
    const stages: Array<RightsSweepContinuation['stage']> = ['shared_hops', 'folderless_hops', 'snapshot_hops']
    const startIdx = options.continuation ? stages.indexOf(options.continuation.stage) : 0
    const enteredPhase4 = Boolean(options.continuation) || remaining > 0
    for (let idx = Math.max(0, startIdx); enteredPhase4 && idx < stages.length; idx++) {
      const stage = stages[idx]!
      const cursor = options.continuation && idx === startIdx ? options.continuation.cursor : null
      if (!remaining) {
        nextContinuation = { stage, cursor }
        break
      }

      if (stage === 'shared_hops') {
        const query = () => ctx.db.query('phaseGSharedPublicSources')
          .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted'))
        let page: Doc<'phaseGSharedPublicSources'>[]
        let done = true
        let continueCursor: string | null = null
        if (cursor === null) {
          const probe = await query().take(remaining + 1)
          if (probe.length <= remaining) {
            page = probe
          }
          else if (!usedPagination) {
            usedPagination = true
            const paginated = await query().paginate({ cursor: null, numItems: remaining })
            page = paginated.page
            done = paginated.isDone
            continueCursor = paginated.continueCursor
          }
          else {
            nextContinuation = { stage, cursor: null }
            break
          }
        }
        else if (!usedPagination) {
          usedPagination = true
          const paginated = await query().paginate({ cursor, numItems: remaining })
          page = paginated.page
          done = paginated.isDone
          continueCursor = paginated.continueCursor
        }
        else {
          nextContinuation = { stage, cursor }
          break
        }
        for (const row of page) {
          remaining = Math.max(0, remaining - 1)
          if (grantsMatchPending(row.rightsGrants, pending)) await ctx.db.delete(row._id)
        }
        if (!done) {
          nextContinuation = { stage, cursor: continueCursor }
          break
        }
      }
      else if (stage === 'folderless_hops') {
        const query = () => ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted'))
        let page: Doc<'phaseGFolderlessSources'>[]
        let done = true
        let continueCursor: string | null = null
        if (cursor === null) {
          const probe = await query().take(remaining + 1)
          if (probe.length <= remaining) {
            page = probe
          }
          else if (!usedPagination) {
            usedPagination = true
            const paginated = await query().paginate({ cursor: null, numItems: remaining })
            page = paginated.page
            done = paginated.isDone
            continueCursor = paginated.continueCursor
          }
          else {
            nextContinuation = { stage, cursor: null }
            break
          }
        }
        else if (!usedPagination) {
          usedPagination = true
          const paginated = await query().paginate({ cursor, numItems: remaining })
          page = paginated.page
          done = paginated.isDone
          continueCursor = paginated.continueCursor
        }
        else {
          nextContinuation = { stage, cursor }
          break
        }
        for (const source of page) {
          remaining = Math.max(0, remaining - 1)
          if (source.rightsStatus !== 'prohibited' && grantsMatchPending(source.rightsGrants, pending)) {
            await invalidateFolderlessRow(source)
          }
        }
        if (!done) {
          nextContinuation = { stage, cursor: continueCursor }
          break
        }
      }
      else {
        const query = () => ctx.db.query('learnSourceSnapshots')
          .withIndex('by_hasRedirectHops_and_rightsStatus_and_evidencePurgedAt', q =>
            q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted').eq('evidencePurgedAt', undefined))
        let page: Snapshot[]
        let done = true
        let continueCursor: string | null = null
        if (cursor === null) {
          const probe = await query().take(remaining + 1)
          if (probe.length <= remaining) {
            page = probe
          }
          else if (!usedPagination) {
            usedPagination = true
            const paginated = await query().paginate({ cursor: null, numItems: remaining })
            page = paginated.page
            done = paginated.isDone
            continueCursor = paginated.continueCursor
          }
          else {
            nextContinuation = { stage, cursor: null }
            break
          }
        }
        else if (!usedPagination) {
          usedPagination = true
          const paginated = await query().paginate({ cursor, numItems: remaining })
          page = paginated.page
          done = paginated.isDone
          continueCursor = paginated.continueCursor
        }
        else {
          nextContinuation = { stage, cursor }
          break
        }
        for (const snapshot of page) {
          remaining = Math.max(0, remaining - 1)
          if (snapshot.rightsStatus !== 'permitted' || snapshot.evidencePurgedAt !== undefined) continue
          if (snapshot.publicAccess) {
            const hops = snapshot.publicAccess.hops ?? [snapshot.publicAccess.submitted, snapshot.publicAccess.fetched]
            if (grantsMatchPending(hops, pending)) await invalidateSnapshotRow(snapshot)
          }
          else {
            const identity = await ctx.db.get(snapshot.sourceIdentityId)
            if (!identity || identity.origin === 'folder_document') continue
            const submitted = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
            const fetched = snapshot.privateLocator ?? snapshot.publicLocator ?? submitted
            const [submittedKey, fetchedKey] = await Promise.all([sourceRightsKey(submitted), sourceRightsKey(fetched)])
            const rev = snapshot.publicRightsRevision ?? 0
            const sSweep = submittedKey && pending.get(submittedKey)
            const fSweep = fetchedKey && pending.get(fetchedKey)
            if ((sSweep && rev < sSweep.revision) || (fSweep && rev < fSweep.revision)) {
              await invalidateSnapshotRow(snapshot)
            }
          }
        }
        if (!done) {
          nextContinuation = { stage, cursor: continueCursor }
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

    const hasMore = enteredPhase4 ? nextContinuation !== undefined : !remaining
    return {
      invalidatedOwnerSources,
      hasMore,
      nextContinuation,
    }
  }

  return {
    invalidatedOwnerSources: 0,
    hasMore: false,
    nextContinuation: undefined,
  }
}
