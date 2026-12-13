import { makeFunctionReference, type PaginationResult } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_PHASE_G_CLEANUP_BATCH_SIZE } from '../../shared/learn-phase-g-capabilities'
import {
  hasPublicEvidence,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  type RightsSweep,
  type RightsSweepContinuation,
  type StoredRightsGrant,
} from './learnPhaseGSourceAuthority'
import { sanitizePublicSourceLocator } from './learnV2SourceSanitization'

type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>

// Use string function references so write-path invalidation never creates a
// static import edge from shared authority helpers into convex/learnV2Retention.ts.
const purgeContentCopiesRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeContentCopies')
const purgeSourceEvidenceRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeSourceEvidence')

function grantsMatchPending(grants: readonly StoredRightsGrant[] | undefined, pending: ReadonlyMap<string, RightsSweep>) {
  if (!grants?.length) return false
  return grants.some((grant) => {
    const sweep = pending.get(grant.key)
    return !!sweep && grant.revision < sweep.revision
  })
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
      ...(snapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
      recordRevision: nextRecordRevision,
      updatedAt: now,
    })
    const excerpts = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', snapshot.userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined))
      .take(2)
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
    await ctx.scheduler.runAfter(0, purgeSourceEvidenceRef, {
      userId: snapshot.userId,
      sourceIdentityId: snapshot.sourceIdentityId,
      sourceSnapshotId: snapshot._id,
      reason: 'policy_denied',
      publisherWithdrawal: true,
    })
    invalidatedOwnerSources++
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
    const matched = !pathKey
      || (!hasStoredPathGrant && Boolean(pathSweep) && rev < pathSweep!.revision)
      || (!hasStoredReprGrant && Boolean(reprSweep) && rev < reprSweep!.revision)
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
    if (grantsMatchPending(hops, pending)) return { matched: true, hops }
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
        if (reprSweep && storedSnapshotRevisionForKey(snapshot, reprKey) < reprSweep.revision) {
          return { matched: true, hops }
        }
      }
    }
    return { matched: false, hops }
  }

  const unpinnedSnapshotMatchesPending = async (snapshot: Snapshot, identity: Identity) => {
    const { submittedKey, fetchedKey, submittedReprKey, fetchedReprKey } = await legacySnapshotKeys(snapshot, identity)
    const keys = [...new Set([submittedKey, fetchedKey, submittedReprKey, fetchedReprKey].filter((k): k is string => Boolean(k)))]
    const matched = keys.some((k) => {
      const sweep = pending.get(k)
      // Compare each swept key against its OWN stored grant revision (never
      // compare a representation revision against an independent path sweep).
      return Boolean(sweep && storedSnapshotRevisionForKey(snapshot, k) < sweep.revision)
    })
    return { matched, keys, submittedKey, fetchedKey, submittedReprKey, fetchedReprKey }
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
            ...(hops.length > 1 ? { hasRedirectHops: true as const } : {}),
          })
        }
      }
      return
    }
    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity || identity.origin === 'folder_document' || !hasPublicEvidence(snapshot, identity)) {
      return
    }
    const { matched, keys } = await unpinnedSnapshotMatchesPending(snapshot, identity)
    if (matched) {
      await invalidateSnapshotRow(snapshot)
      return
    }
    // Never write Phase G metadata onto unrelated ordinary snapshots (`publicRightsKey === undefined`).
    if (snapshot.publicRightsKey !== undefined && queriedKey !== undefined && snapshot.publicRightsKey === queriedKey) {
      const sweepFloor = pending.get(queriedKey)?.revision ?? 0
      const currentRev = storedSnapshotRevisionForKey(snapshot, snapshot.publicRightsKey)
      if (currentRev < sweepFloor) {
        await ctx.db.patch(snapshot._id, {
          publicRightsRevision: sweepFloor,
          ...(keys.length > 1 ? { hasRedirectHops: true as const } : {}),
        })
      }
    }
  }

  if (pending.size === 0) {
    return { invalidatedOwnerSources: 0, hasMore: false, nextContinuation: undefined }
  }

  if (!options.continuation) {
    if (options.tokenIdentifier && options.folderlessVoidId && remaining > 0) {
      const active = await ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q =>
          q.eq('userId', options.tokenIdentifier!).eq('folderlessVoidId', options.folderlessVoidId!))
        .take(remaining)
      for (const source of active) await visitFolderless(source)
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

    for (const key of pending.keys()) {
      if (!remaining) break
      const rows = await ctx.db.query('learnSourceSnapshots')
        .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
          q.eq('publicRightsKey', key).eq('rightsStatus', 'permitted').lt('publicRightsRevision', pending.get(key)!.revision))
        .take(remaining)
      for (const snapshot of rows) await visitSnapshot(snapshot, key)
    }
  }

  // Drain unkeyed legacy snapshots (without ever patching unrelated ordinary rows)
  // and multi-hop redirect records whose primary key may be a later hop.
  // At most one .paginate() call executes per Convex mutation; small sets drain synchronously via .take().
  const paginationState = { usedPagination: false }
  const stages: Array<RightsSweepContinuation['stage']> = ['unkeyed_snapshots', 'shared_hops', 'folderless_hops', 'snapshot_hops']
  const startIdx = options.continuation ? stages.indexOf(options.continuation.stage) : 0
  const enteredPhase4 = Boolean(options.continuation) || remaining > 0

  for (let idx = Math.max(0, startIdx); enteredPhase4 && idx < stages.length; idx++) {
    const stage = stages[idx]!
    const cursor = options.continuation && idx === startIdx ? options.continuation.cursor : null
    if (!remaining) {
      nextContinuation = { stage, cursor }
      break
    }

    if (stage === 'unkeyed_snapshots') {
      const batch = await readHopBatch(
        () => ctx.db.query('learnSourceSnapshots')
          .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
            q.eq('publicRightsKey', undefined).eq('rightsStatus', 'permitted')),
        cursor, remaining, paginationState,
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
    else if (stage === 'shared_hops') {
      const batch = await readHopBatch(
        () => ctx.db.query('phaseGSharedPublicSources')
          .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted')),
        cursor, remaining, paginationState,
      )
      if (batch.deferred) {
        nextContinuation = { stage, cursor: batch.cursor }
        break
      }
      for (const row of batch.page) {
        remaining = Math.max(0, remaining - 1)
        if (grantsMatchPending(row.rightsGrants, pending)) await ctx.db.delete(row._id)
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
        cursor, remaining, paginationState,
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
    else {
      const batch = await readHopBatch(
        () => ctx.db.query('learnSourceSnapshots')
          .withIndex('by_hasRedirectHops_and_rightsStatus_and_evidencePurgedAt', q =>
            q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted').eq('evidencePurgedAt', undefined)),
        cursor, remaining, paginationState,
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

  const hasMore = enteredPhase4 ? nextContinuation !== undefined : !remaining
  return {
    invalidatedOwnerSources,
    hasMore,
    nextContinuation,
  }
}
