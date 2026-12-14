import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import {
  projectAdaptiveClaimIntegrity,
  type AdaptiveClaimIntegrityProjection,
  type AdaptiveEvidenceIntegrityState,
} from '../../shared/adaptive-claim-adapter'
import type { LearnTeachingSurfaceRole } from '../../shared/learn-v2-formative'
import { getLiveFolder } from './folderAncestry'
import { documentMatchesSnapshot } from './learnV2BackingSource'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import {
  hasStoredDownstreamLessonProvenance,
  isContentPublicSourceAuthorityRequired,
  isDownstreamPublicSourceWithdrawn,
  isOwnerDownstreamAuditPending,
  isVoidDownstreamAuditPending,
  verifySessionContentPublicSourcesLive,
} from './learnPhaseGDownstreamAuthority'
import { observedLearnOwner } from './learnV2Access'
import { hasStoredPublicSourceProvenance } from './learnPhaseGSourceAuthority'

const MAX_ACTIVITY_EVIDENCE_REFERENCES = 16
const MAX_PHASE_D_SESSION_CLAIMS_READ = 32
const MAX_SUPPORTS_PER_CLAIM_READ = 8
const INTEGRITY_PRIORITY: readonly AdaptiveEvidenceIntegrityState[] = [
  'deleted',
  'unavailable',
  'conflicting',
  'stale',
  'insufficient',
  'accepted',
]

type EvidenceReference = Doc<'learningThreadActivities'>['evidenceReferences'][number]
type EvidenceReferenceIds = Pick<EvidenceReference, 'claimId' | 'supportId' | 'sourceSnapshotId'>

export type LoadedAdaptiveClaimGraph = Array<{
  claim: Doc<'sessionContentClaims'> | null
  support: Doc<'learnClaimSupports'> | null
  snapshot: Doc<'learnSourceSnapshots'> | null
  excerpt: Doc<'learnSourceExcerpts'> | null
  identity: Doc<'learnSourceIdentities'> | null
}>

export type LoadedAdaptiveClaimProjection = {
  claims: AdaptiveClaimIntegrityProjection[]
  integrityState: AdaptiveEvidenceIntegrityState
}

function aggregateIntegrity(states: AdaptiveEvidenceIntegrityState[]): AdaptiveEvidenceIntegrityState {
  return INTEGRITY_PRIORITY.find(state => states.includes(state)) ?? 'insufficient'
}

export async function loadAdaptiveClaimGraph(
  ctx: Pick<QueryCtx, 'db'>,
  references: EvidenceReferenceIds[],
): Promise<LoadedAdaptiveClaimGraph> {
  if (references.length < 1 || references.length > MAX_ACTIVITY_EVIDENCE_REFERENCES) {
    throw new Error('Factual activity requires between 1 and 16 evidence references')
  }
  return await Promise.all(references.map(async (reference) => {
    const [claim, support, snapshot] = await Promise.all([
      ctx.db.get(reference.claimId),
      ctx.db.get(reference.supportId),
      ctx.db.get(reference.sourceSnapshotId),
    ])
    const excerpt = support ? await ctx.db.get(support.sourceExcerptId) : null
    const identity = snapshot ? await ctx.db.get(snapshot.sourceIdentityId) : null
    return { claim, support, snapshot, excerpt, identity }
  }))
}

export async function loadAdaptiveClaimProjection(
  ctx: Pick<QueryCtx, 'db'>,
  input: {
    userId: string
    historical: boolean
    sessionContentId: Id<'sessionContent'>
    sessionContentRevision: number
    evidenceReferences: EvidenceReference[]
    learningVoidId?: Id<'learningVoids'>
    learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null
    owner?: Pick<Doc<'users'>, 'phaseGDownstreamAuditPending'> | null
    blueprint?: (Pick<Doc<'learnBlueprintRevisions'>, 'sourcePolicy'> & Partial<Pick<Doc<'learnBlueprintRevisions'>, 'learningVoidId'>>) | null
    preloadedSessionContent?: Doc<'sessionContent'> | null
  },
): Promise<LoadedAdaptiveClaimProjection> {
  const sessionContent = input.preloadedSessionContent !== undefined
    ? input.preloadedSessionContent
    : await ctx.db.get(input.sessionContentId)
  const graph = await loadAdaptiveClaimGraph(ctx, input.evidenceReferences)
  let resolvedLearningVoid = input.learningVoid
  const resolvedOwner = input.owner !== undefined
    ? input.owner
    : ('meta' in ctx && ctx.meta !== undefined ? observedLearnOwner(ctx as QueryCtx, input.userId) : undefined)
  const ownerAuditPending = isOwnerDownstreamAuditPending(resolvedOwner)
  let preloadedBlueprintForAudit: Doc<'learnBlueprintRevisions'> | null | undefined
  if (
    resolvedLearningVoid === undefined
    && !HAS_PHASE_G_CAPABILITIES
    && sessionContent
    && !hasStoredDownstreamLessonProvenance(sessionContent)
    && sessionContent.publicSourceAuditStatus !== 'folder_only'
    && (
      ownerAuditPending
      || graph.some(entry => entry.snapshot !== null && (entry.snapshot.rightsKeysIndexed === true || hasStoredPublicSourceProvenance(entry.snapshot)))
    )
  ) {
    let voidIdForAudit = input.learningVoidId
      ?? graph.find(entry => entry.snapshot)?.snapshot?.learningVoidId
      ?? input.blueprint?.learningVoidId
    if (!voidIdForAudit && sessionContent.blueprintRevisionId) {
      preloadedBlueprintForAudit = await ctx.db.get(sessionContent.blueprintRevisionId)
      voidIdForAudit = preloadedBlueprintForAudit?.learningVoidId
    }
    if (voidIdForAudit) {
      resolvedLearningVoid = await ctx.db.get(voidIdForAudit)
    }
  }
  let manifestWithdrawn = false
  if (
    ownerAuditPending
    && !HAS_PHASE_G_CAPABILITIES
    && sessionContent
    && !hasStoredDownstreamLessonProvenance(sessionContent)
    && sessionContent.publicSourceAuditStatus !== 'folder_only'
    && !resolvedLearningVoid
  ) {
    manifestWithdrawn = true
  }
  else if (sessionContent && isContentPublicSourceAuthorityRequired(sessionContent, input.blueprint ?? preloadedBlueprintForAudit, resolvedLearningVoid)) {
    const resolvedBlueprint = input.blueprint !== undefined
      ? input.blueprint
      : preloadedBlueprintForAudit !== undefined
        ? preloadedBlueprintForAudit
        : (HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(resolvedLearningVoid))
            && !hasStoredDownstreamLessonProvenance(sessionContent)
            && sessionContent.publicSourceAuditStatus !== 'folder_only'
            && sessionContent.blueprintRevisionId
          ? await ctx.db.get(sessionContent.blueprintRevisionId)
          : null
    if (isContentPublicSourceAuthorityRequired(sessionContent, resolvedBlueprint, resolvedLearningVoid)) {
      const resolvedVoidId = input.learningVoidId
        ?? graph.find(entry => entry.snapshot)?.snapshot?.learningVoidId
        ?? resolvedBlueprint?.learningVoidId
        ?? (sessionContent.blueprintRevisionId
          ? (await ctx.db.get(sessionContent.blueprintRevisionId))?.learningVoidId
          : undefined)
      if (!resolvedVoidId) {
        manifestWithdrawn = true
      }
      else {
        const livePublic = await verifySessionContentPublicSourcesLive(
          ctx,
          input.userId,
          sessionContent,
          resolvedVoidId,
          { blueprint: resolvedBlueprint, learningVoid: resolvedLearningVoid },
        )
        if (!livePublic.ok) {
          manifestWithdrawn = true
        }
      }
    }
  }
  const claims = await Promise.all(input.evidenceReferences.map(async (pinned, index) => {
    const { claim, support, snapshot, excerpt, identity } = graph[index]!
    const projected = projectAdaptiveClaimIntegrity({
      ownerId: input.userId,
      historical: input.historical,
      sessionContentId: String(input.sessionContentId),
      sessionContentRevision: input.sessionContentRevision,
      pinned: {
        claimId: String(pinned.claimId),
        supportId: String(pinned.supportId),
        sourceSnapshotId: String(pinned.sourceSnapshotId),
        sourceSnapshotRevision: pinned.sourceSnapshotRevision,
        sourceRecordRevision: pinned.sourceRecordRevision,
        sourceEffectiveStatus: pinned.sourceEffectiveStatus,
        verifierVersion: pinned.verifierVersion,
        integrityState: pinned.integrityState,
      },
      records: {
        sessionContent: sessionContent
          ? { id: String(sessionContent._id), userId: sessionContent.userId, revision: sessionContent.revision, status: sessionContent.status }
          : null,
        // V2 currently has no authoritative epistemic classifier. Do not infer
        // fact/synthesis/inference from the claim text or entailment result.
        claim: claim
          ? { id: String(claim._id), userId: claim.userId, sessionContentId: String(claim.sessionContentId), claim: claim.claim, verifierVersion: claim.verifierVersion }
          : null,
        support: support
          ? { id: String(support._id), userId: support.userId, sessionContentClaimId: String(support.sessionContentClaimId), sourceExcerptId: String(support.sourceExcerptId), sourceSnapshotId: support.sourceSnapshotId ? String(support.sourceSnapshotId) : undefined, entailment: support.entailment, verifierVersion: support.verifierVersion, conflictStatus: support.conflictStatus, evidenceStatus: support.evidenceStatus }
          : null,
        sourceSnapshot: snapshot
          ? { id: String(snapshot._id), userId: snapshot.userId, sourceIdentityId: String(snapshot.sourceIdentityId), revision: snapshot.revision, recordRevision: snapshot.recordRevision, status: snapshot.status, effectiveStatus: snapshot.effectiveStatus, rightsStatus: snapshot.rightsStatus, conflictStatus: snapshot.conflictStatus, evidencePurgedAt: snapshot.evidencePurgedAt }
          : null,
        sourceExcerpt: excerpt
          ? { id: String(excerpt._id), userId: excerpt.userId, sourceSnapshotId: String(excerpt.sourceSnapshotId), locator: excerpt.locator, rightsStatus: excerpt.rightsStatus, evidencePurgedAt: excerpt.evidencePurgedAt }
          : null,
        sourceIdentity: identity
          ? { id: String(identity._id), userId: identity.userId, origin: identity.origin, tombstonedAt: identity.tombstonedAt }
          : null,
      },
    })
    if (snapshot !== null && await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, { learningVoid: resolvedLearningVoid })) {
      return {
        ...projected,
        claimText: null,
        claimStatus: 'unknown' as const,
        integrityState: projected.integrityState === 'accepted' ? 'unavailable' as const : projected.integrityState,
        source: { ...projected.source, locator: null },
      }
    }
    return projected
  }))

  if (manifestWithdrawn) {
    const hasSpecificFailure = claims.some(claim => claim.integrityState !== 'accepted')
    const redactedClaims = claims.map(claim => ({
      ...claim,
      claimText: null,
      claimStatus: 'unknown' as const,
      integrityState: hasSpecificFailure ? claim.integrityState : 'unavailable' as const,
      source: { ...claim.source, locator: null },
    }))
    return { claims: redactedClaims, integrityState: aggregateIntegrity(redactedClaims.map(claim => claim.integrityState)) }
  }

  return { claims, integrityState: aggregateIntegrity(claims.map(claim => claim.integrityState)) }
}

export type PhaseDAdaptiveClaimIntegrityProjection = AdaptiveClaimIntegrityProjection & {
  order: number
  provenanceTier: 'T0_accepted_evidence' | 'T1_fetched_attributed' | 'T2_illustrative_synthesis'
  evidenceGroup: 'primary' | 'retrieval'
  targetObjectiveId: Id<'learnObjectives'>
  surfaceRoles: LearnTeachingSurfaceRole[]
}

export type LoadedPhaseDAdaptiveClaimProjection = {
  claims: PhaseDAdaptiveClaimIntegrityProjection[]
  integrityState: AdaptiveEvidenceIntegrityState
}

/**
 * Projects public evidence claims strictly for the `releasedClaimOrders` of a
 * Phase D v2 session, preserving per-surface provenance (`order`,
 * `provenanceTier`, `evidenceGroup`, `targetObjectiveId`, `surfaceRoles`) and
 * enforcing bounded reads plus live backing-source / folder-document verification.
 */
export async function loadPhaseDAdaptiveClaimProjection(
  ctx: Pick<QueryCtx, 'db'>,
  input: {
    userId: string
    historical: boolean
    learningVoidId: Id<'learningVoids'>
    sessionContentId: Id<'sessionContent'>
    sessionContentRevision: number
    primaryObjectiveId: Id<'learnObjectives'>
    releasedClaimOrders: readonly number[]
    surfaceRolesByOrder: ReadonlyMap<number, LearnTeachingSurfaceRole[]>
    blueprint?: Pick<Doc<'learnBlueprintRevisions'>, 'sourcePolicy'> | null
    learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null
    owner?: Pick<Doc<'users'>, 'phaseGDownstreamAuditPending'> | null
    preloadedSessionContent?: Doc<'sessionContent'> | null
  },
): Promise<LoadedPhaseDAdaptiveClaimProjection> {
  if (input.releasedClaimOrders.length === 0) {
    return { claims: [], integrityState: 'unavailable' }
  }

  const sessionContent = input.preloadedSessionContent !== undefined
    ? input.preloadedSessionContent
    : await ctx.db.get(input.sessionContentId)
  if (
    !sessionContent
    || sessionContent.userId !== input.userId
    || sessionContent.status !== 'published'
    || sessionContent.revision !== input.sessionContentRevision
  ) {
    return { claims: [], integrityState: 'unavailable' }
  }
  const resolvedOwner = input.owner !== undefined
    ? input.owner
    : ('meta' in ctx && ctx.meta !== undefined ? observedLearnOwner(ctx as QueryCtx, input.userId) : undefined)
  let resolvedLearningVoid = input.learningVoid
  if (
    resolvedLearningVoid === undefined
    && !HAS_PHASE_G_CAPABILITIES
    && !hasStoredDownstreamLessonProvenance(sessionContent)
    && sessionContent.publicSourceAuditStatus !== 'folder_only'
    && isOwnerDownstreamAuditPending(resolvedOwner)
  ) {
    resolvedLearningVoid = await ctx.db.get(input.learningVoidId)
  }
  if (
    isContentPublicSourceAuthorityRequired(sessionContent, input.blueprint, resolvedLearningVoid)
    && !(await verifySessionContentPublicSourcesLive(ctx, input.userId, sessionContent, input.learningVoidId, {
      blueprint: input.blueprint,
      learningVoid: resolvedLearningVoid,
    })).ok
  ) {
    return { claims: [], integrityState: 'unavailable' }
  }

  const allClaims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', input.userId).eq('sessionContentId', input.sessionContentId))
    .take(MAX_PHASE_D_SESSION_CLAIMS_READ + 1)
  if (allClaims.length > MAX_PHASE_D_SESSION_CLAIMS_READ) {
    return { claims: [], integrityState: 'unavailable' }
  }

  const claimByOrder = new Map<number, Doc<'sessionContentClaims'>>()
  for (const row of allClaims) {
    claimByOrder.set(row.order, row)
  }

  const uniqueOrders = [...new Set(input.releasedClaimOrders)].sort((a, b) => a - b)
  const projected: PhaseDAdaptiveClaimIntegrityProjection[] = []

  for (const order of uniqueOrders) {
    const claim = claimByOrder.get(order)
    const surfaceRoles = [...(input.surfaceRolesByOrder.get(order) ?? [])]
    if (!claim || claim.userId !== input.userId) {
      return { claims: [], integrityState: 'unavailable' }
    }
    const provenanceTier = claim.provenanceTier ?? 'T0_accepted_evidence'
    const evidenceGroup = claim.evidenceGroup ?? 'primary'
    const targetObjectiveId = claim.targetObjectiveId ?? input.primaryObjectiveId

    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', input.userId).eq('sessionContentClaimId', claim._id))
      .take(MAX_SUPPORTS_PER_CLAIM_READ + 1)
    if (supports.length > MAX_SUPPORTS_PER_CLAIM_READ) {
      return { claims: [], integrityState: 'unavailable' }
    }

    if (provenanceTier !== 'T0_accepted_evidence' && supports.length === 0) {
      projected.push({
        claimId: String(claim._id),
        claimText: claim.claim,
        claimStatus: 'unknown',
        integrityState: 'accepted',
        source: {
          origin: null,
          locator: null,
          sourceSnapshotId: '',
          sourceSnapshotRevision: 0,
          sourceRecordRevision: 0,
        },
        order: claim.order,
        provenanceTier,
        evidenceGroup,
        targetObjectiveId,
        surfaceRoles,
      })
      continue
    }

    if (supports.length === 0) {
      return { claims: [], integrityState: 'insufficient' }
    }

    let bestProjection: AdaptiveClaimIntegrityProjection | null = null
    for (const support of supports) {
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      const snapshotId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      const snapshot = snapshotId ? await ctx.db.get(snapshotId) : null
      const identity = snapshot ? await ctx.db.get(snapshot.sourceIdentityId) : null

      let folderDocumentMissing = false
      if (identity?.folderDocumentId) {
        const document = await ctx.db.get(identity.folderDocumentId)
        const folder = document ? await getLiveFolder(ctx as QueryCtx, input.userId, document.folderId) : null
        if (
          !document
          || document.userId !== input.userId
          || document.status !== 'success'
          || !folder
          || !snapshot
          || !documentMatchesSnapshot(document, snapshot)
        ) {
          folderDocumentMissing = true
        }
      }

      const candidate = projectAdaptiveClaimIntegrity({
        ownerId: input.userId,
        historical: input.historical,
        sessionContentId: String(input.sessionContentId),
        sessionContentRevision: input.sessionContentRevision,
        pinned: {
          claimId: String(claim._id),
          supportId: String(support._id),
          sourceSnapshotId: snapshotId ? String(snapshotId) : '',
          sourceSnapshotRevision: snapshot?.revision ?? 0,
          sourceRecordRevision: snapshot?.recordRevision ?? 1,
          sourceEffectiveStatus: 'user_accepted',
          verifierVersion: support.verifierVersion ?? claim.verifierVersion ?? '',
          integrityState: 'accepted',
        },
        records: {
          sessionContent: {
            id: String(sessionContent._id),
            userId: sessionContent.userId,
            revision: sessionContent.revision,
            status: sessionContent.status,
          },
          claim: {
            id: String(claim._id),
            userId: claim.userId,
            sessionContentId: String(claim.sessionContentId),
            claim: claim.claim,
            verifierVersion: claim.verifierVersion,
          },
          support: {
            id: String(support._id),
            userId: support.userId,
            sessionContentClaimId: String(support.sessionContentClaimId),
            sourceExcerptId: String(support.sourceExcerptId),
            sourceSnapshotId: support.sourceSnapshotId ? String(support.sourceSnapshotId) : undefined,
            entailment: support.entailment,
            verifierVersion: support.verifierVersion,
            conflictStatus: support.conflictStatus,
            evidenceStatus: support.evidenceStatus,
          },
          sourceSnapshot: snapshot && snapshot.learningVoidId === input.learningVoidId
            ? {
                id: String(snapshot._id),
                userId: snapshot.userId,
                sourceIdentityId: String(snapshot.sourceIdentityId),
                revision: snapshot.revision,
                recordRevision: snapshot.recordRevision,
                status: snapshot.status,
                effectiveStatus: snapshot.effectiveStatus,
                rightsStatus: snapshot.rightsStatus,
                conflictStatus: snapshot.conflictStatus,
                evidencePurgedAt: snapshot.evidencePurgedAt,
              }
            : null,
          sourceExcerpt: excerpt
            ? {
                id: String(excerpt._id),
                userId: excerpt.userId,
                sourceSnapshotId: String(excerpt.sourceSnapshotId),
                locator: excerpt.locator,
                rightsStatus: excerpt.rightsStatus,
                evidencePurgedAt: excerpt.evidencePurgedAt,
              }
            : null,
          sourceIdentity: identity && identity.learningVoidId === input.learningVoidId
            ? {
                id: String(identity._id),
                userId: identity.userId,
                origin: identity.origin,
                tombstonedAt: identity.tombstonedAt,
              }
            : null,
        },
      })

      const publicSourceWithdrawn = snapshot !== null && await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, { learningVoid: resolvedLearningVoid })
      const normalized = folderDocumentMissing
        ? {
            ...candidate,
            claimText: null,
            claimStatus: 'unknown' as const,
            integrityState: 'deleted' as const,
            source: { ...candidate.source, locator: null },
          }
        : publicSourceWithdrawn
          ? {
              ...candidate,
              claimText: null,
              claimStatus: 'unknown' as const,
              integrityState: 'unavailable' as const,
              source: { ...candidate.source, locator: null },
            }
          : candidate

      if (publicSourceWithdrawn) {
        bestProjection = normalized
        break
      }
      if (normalized.integrityState === 'accepted') {
        bestProjection = normalized
        if (!HAS_PHASE_G_CAPABILITIES && !hasStoredDownstreamLessonProvenance(sessionContent) && !isVoidDownstreamAuditPending(resolvedLearningVoid)) {
          break
        }
        continue
      }
      bestProjection ??= normalized
    }

    if (!bestProjection) {
      return { claims: [], integrityState: 'insufficient' }
    }
    projected.push({
      ...bestProjection,
      order: claim.order,
      provenanceTier,
      evidenceGroup,
      targetObjectiveId,
      surfaceRoles,
    })
  }

  return {
    claims: projected,
    integrityState: aggregateIntegrity(projected.map(claim => claim.integrityState)),
  }
}
