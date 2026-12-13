import { makeFunctionReference } from 'convex/server'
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

const purgeContentCopiesRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeContentCopies')
const purgeSourceEvidenceRef = makeFunctionReference<'mutation'>('learnV2Retention:purgeSourceEvidence')

function grantsMatchPending(grants: readonly StoredRightsGrant[] | undefined, pending: ReadonlyMap<string, RightsSweep>) {
  if (!grants?.length) return false
  return grants.some((grant) => {
    const sweep = pending.get(grant.key)
    return !!sweep && grant.revision < sweep.revision
  })
}

function storedSnapshotRevisionForKey(snapshot: Snapshot, key: string): number {
  return snapshot.publicRightsKey === key ? (snapshot.publicRightsRevision ?? 0) : 0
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
            purgeClaims: true,
          })
        }
        await ctx.db.patch(support._id, { evidenceStatus: 'evidence_unavailable' })
      }
    }
    // Also discover dependent sessionContent where this snapshot was an uncited generation input.
    const genJobs = await ctx.db.query('learnJobs')
      .withIndex('by_userId_and_learningVoidId_and_type', q =>
        q.eq('userId', snapshot.userId).eq('learningVoidId', snapshot.learningVoidId).eq('type', 'session_content_generation'))
      .take(8)
    for (const genJob of genJobs) {
      if (!genJob.studySessionId || !genJob.dispatchSupportingSourceSnapshotIds?.includes(snapshot._id)) continue
      const contents = await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', snapshot.userId).eq('studySessionId', genJob.studySessionId!))
        .take(4)
      for (const content of contents) {
        if (!touchedContentIds.has(content._id)) {
          touchedContentIds.add(content._id)
          await ctx.scheduler.runAfter(0, purgeContentCopiesRef, {
            userId: snapshot.userId,
            sessionContentId: content._id,
            purgeClaims: true,
          })
        }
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

  const folderlessMatchesPending = async (source: Doc<'phaseGFolderlessSources'>) => {
    const url = source.canonicalUrl ?? source.publicLocator
    const pathKey = source.rightsKey ?? await sourceRightsKey(url)
    const reprKey = await sourceRepresentationRightsKey(url)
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
      if (snapshot.publicRightsKey !== 'purged' || snapshot.hasRedirectHops !== undefined) {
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
      else {
        const sweepFloor = queriedKey ? (pending.get(queriedKey)?.revision ?? 0) : 0
        const nextKey = snapshot.publicRightsKey ?? snapshot.publicAccess.fetched.key
        const baseRev = snapshot.publicRightsKey === nextKey
          ? (snapshot.publicRightsRevision ?? snapshot.publicAccess.fetched.revision)
          : snapshot.publicAccess.fetched.revision
        const nextRev = Math.max(baseRev, snapshot.publicRightsKey === queriedKey ? sweepFloor : 0)
        if (snapshot.publicRightsKey === undefined || (queriedKey !== undefined && snapshot.publicRightsKey === queriedKey && (snapshot.publicRightsRevision ?? 0) < sweepFloor)) {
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
      if (snapshot.publicRightsKey !== 'local') await ctx.db.patch(snapshot._id, { publicRightsKey: 'local' })
      return
    }
    const { matched, keys, submittedKey, fetchedKey, submittedReprKey, fetchedReprKey } = await unpinnedSnapshotMatchesPending(snapshot, identity)
    if (matched) {
      await invalidateSnapshotRow(snapshot)
      return
    }
    const sweepFloor = queriedKey ? (pending.get(queriedKey)?.revision ?? 0) : 0
    const nextKey = snapshot.publicRightsKey ?? fetchedReprKey ?? submittedReprKey ?? fetchedKey ?? submittedKey ?? 'local'
    const currentRev = storedSnapshotRevisionForKey(snapshot, nextKey)
    const nextRev = Math.max(currentRev, queriedKey !== undefined && nextKey === queriedKey ? sweepFloor : 0)
    if (snapshot.publicRightsKey === undefined || (queriedKey !== undefined && snapshot.publicRightsKey === queriedKey && currentRev < sweepFloor)) {
      await ctx.db.patch(snapshot._id, {
        publicRightsKey: nextKey,
        publicRightsRevision: nextRev,
        ...(keys.length > 1 ? { hasRedirectHops: true as const } : {}),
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
        for (const snapshot of rows) await visitSnapshot(snapshot, key)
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
          if (source.rightsStatus !== 'prohibited' && (await folderlessMatchesPending(source)).matched) {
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
            if ((await pinnedSnapshotMatchesPending(snapshot)).matched) {
              await invalidateSnapshotRow(snapshot)
            }
          }
          else {
            const identity = await ctx.db.get(snapshot.sourceIdentityId)
            if (!identity || identity.origin === 'folder_document') continue
            if ((await unpinnedSnapshotMatchesPending(snapshot, identity)).matched) {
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
