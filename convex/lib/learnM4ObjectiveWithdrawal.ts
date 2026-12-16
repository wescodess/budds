import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { getLiveFolder } from './folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority } from './learnPhaseGSourceAuthority'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { deriveCanonicalRightsUrl } from '../../shared/learn-phase-g-discovery'

type ReadCtx = QueryCtx | MutationCtx
export type VoidAuditRef = Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>

export const M4_OBJECTIVE_WITHDRAWAL_LIMITS = Object.freeze({
  maxBasisSubmissions: 16,
  maxBasisAttempts: 16,
  maxEvidenceLinksPerSubmission: 64,
  maxLadderDependencies: 32,
  maxPinnedAttemptSnapshots: 64,
  maxExcerptsPerSnapshot: 32,
  maxSessionContentPublicSnapshots: 64,
  maxSessionContentClaims: 32,
  maxSupportsPerClaim: 8,
  maxMeasurementSupportsPerItem: 64,
} as const)

export interface LiveVerificationStatus {
  readonly ok: boolean
  readonly overflow: boolean
}

export interface LiveWithdrawalCheckCache {
  readonly snapshots: Map<string, LiveVerificationStatus>
  readonly excerpts: Map<string, LiveVerificationStatus>
  readonly sessionContents: Map<string, LiveVerificationStatus>
  readonly submissions: Map<string, LiveVerificationStatus>
  readonly attempts: Map<string, LiveVerificationStatus>
  readonly measurementItems: Map<string, LiveVerificationStatus>
  readonly urls: Map<string, boolean>
}

export function createLiveWithdrawalCheckCache(): LiveWithdrawalCheckCache {
  return {
    snapshots: new Map(),
    excerpts: new Map(),
    sessionContents: new Map(),
    submissions: new Map(),
    attempts: new Map(),
    measurementItems: new Map(),
    urls: new Map(),
  }
}

export interface ObjectiveLadderWithdrawalResult {
  readonly ladder: Doc<'learnMasteryLadderRecords'> | null
  readonly duplicateLadder: boolean
  readonly scopeMismatch: boolean
  readonly withdrawn: boolean
  readonly overflow: boolean
}

const OK: LiveVerificationStatus = Object.freeze({ ok: true, overflow: false })
const WITHDRAWN: LiveVerificationStatus = Object.freeze({ ok: false, overflow: false })
const OVERFLOW: LiveVerificationStatus = Object.freeze({ ok: false, overflow: true })

export function isSnapshotStatusWithdrawn(snap: Doc<'learnSourceSnapshots'>): boolean {
  const eff = snap.effectiveStatus ?? snap.status
  return snap.evidencePurgedAt !== undefined
    || snap.rightsStatus === 'prohibited'
    || snap.status === 'unavailable'
    || snap.status === 'rejected'
    || eff === 'unavailable'
    || eff === 'rejected'
}

export function parsePinnedSourceSnapshotIds(
  ctx: ReadCtx,
  rawJson: string | undefined,
): Id<'learnSourceSnapshots'>[] | null {
  if (rawJson === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxPinnedAttemptSnapshots) {
    return null
  }
  const seen = new Set<string>()
  const ids: Id<'learnSourceSnapshots'>[] = []
  for (const item of parsed) {
    const normalized = typeof item === 'string' ? ctx.db.normalizeId('learnSourceSnapshots', item) : null
    if (!normalized) return null
    if (!seen.has(String(normalized))) {
      seen.add(String(normalized))
      ids.push(normalized)
    }
  }
  return ids
}

async function isPublicHttpsUrlDeniedInTx(
  ctx: ReadCtx,
  rawUrl: string | undefined,
  cache: LiveWithdrawalCheckCache,
): Promise<boolean> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false
  if (deriveCanonicalRightsUrl(rawUrl) === null) return false
  const trimmed = rawUrl.trim()
  const cached = cache.urls.get(trimmed)
  if (cached !== undefined) return cached
  const pathAuth = await readAuthority(ctx, trimmed)
  const reprAuth = await readRepresentationAuthority(ctx, trimmed, pathAuth?.cache ?? null)
  const denied = !pathAuth || !reprAuth || pathAuth.denied || reprAuth.denied
  cache.urls.set(trimmed, denied)
  return denied
}

export async function verifySourceSnapshotLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  snapshotId: Id<'learnSourceSnapshots'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<LiveVerificationStatus> {
  const key = String(snapshotId)
  const cached = cache.snapshots.get(key)
  if (cached !== undefined) return cached

  const snap = await ctx.db.get(snapshotId)
  if (
    !snap
    || snap.userId !== userId
    || snap.learningVoidId !== learningVoid._id
    || hasStoredPilotScope(snap)
    || isSnapshotStatusWithdrawn(snap)
  ) {
    cache.snapshots.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  const identity = await ctx.db.get(snap.sourceIdentityId)
  if (
    !identity
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoid._id
    || hasStoredPilotScope(identity)
    || identity.tombstonedAt !== undefined
  ) {
    cache.snapshots.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  if (identity.origin === 'folder_document') {
    if (snap.folderId !== undefined && !(await getLiveFolder(ctx, userId, snap.folderId))) {
      cache.snapshots.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    if (identity.folderDocumentId !== undefined) {
      const doc = await ctx.db.get(identity.folderDocumentId)
      if (!doc || doc.userId !== userId || hasStoredPilotScope(doc) || !(await getLiveFolder(ctx, userId, doc.folderId))) {
        cache.snapshots.set(key, WITHDRAWN)
        return WITHDRAWN
      }
    }
  }

  if (await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) {
    cache.snapshots.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  const candidateUrls = [
    identity.canonicalUrl,
    identity.publicLocator,
    identity.privateLocator,
    snap.publicLocator,
    snap.privateLocator,
  ]
  for (const url of candidateUrls) {
    if (await isPublicHttpsUrlDeniedInTx(ctx, url, cache)) {
      cache.snapshots.set(key, WITHDRAWN)
      return WITHDRAWN
    }
  }

  const excerpts = await ctx.db
    .query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', snapshotId))
    .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxExcerptsPerSnapshot + 1)
  if (excerpts.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxExcerptsPerSnapshot) {
    cache.snapshots.set(key, OVERFLOW)
    return OVERFLOW
  }
  for (const excerpt of excerpts) {
    if (
      hasStoredPilotScope(excerpt)
      || excerpt.evidencePurgedAt !== undefined
      || excerpt.rightsStatus === 'prohibited'
    ) {
      cache.snapshots.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    if (
      await isPublicHttpsUrlDeniedInTx(ctx, excerpt.privateLocator, cache)
      || await isPublicHttpsUrlDeniedInTx(ctx, excerpt.locator, cache)
    ) {
      cache.snapshots.set(key, WITHDRAWN)
      return WITHDRAWN
    }
  }

  cache.snapshots.set(key, OK)
  return OK
}

export async function verifySourceExcerptLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  excerptId: Id<'learnSourceExcerpts'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<LiveVerificationStatus> {
  const key = String(excerptId)
  const cached = cache.excerpts.get(key)
  if (cached !== undefined) return cached

  const excerpt = await ctx.db.get(excerptId)
  if (
    !excerpt
    || excerpt.userId !== userId
    || hasStoredPilotScope(excerpt)
    || excerpt.evidencePurgedAt !== undefined
    || excerpt.rightsStatus === 'prohibited'
  ) {
    cache.excerpts.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  if (
    await isPublicHttpsUrlDeniedInTx(ctx, excerpt.privateLocator, cache)
    || await isPublicHttpsUrlDeniedInTx(ctx, excerpt.locator, cache)
  ) {
    cache.excerpts.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, excerpt.sourceSnapshotId, cache)
  cache.excerpts.set(key, snapStatus)
  return snapStatus
}

export async function verifySessionContentLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  sessionContentId: Id<'sessionContent'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<LiveVerificationStatus> {
  const key = String(sessionContentId)
  const cached = cache.sessionContents.get(key)
  if (cached !== undefined) return cached

  const content = await ctx.db.get(sessionContentId)
  if (!content || content.userId !== userId || hasStoredPilotScope(content)) {
    cache.sessionContents.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  if (content.publicSourceSnapshotIds !== undefined) {
    if (content.publicSourceSnapshotIds.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxSessionContentPublicSnapshots) {
      cache.sessionContents.set(key, OVERFLOW)
      return OVERFLOW
    }
    for (const snapId of content.publicSourceSnapshotIds) {
      const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, snapId, cache)
      if (!snapStatus.ok) {
        cache.sessionContents.set(key, snapStatus)
        return snapStatus
      }
    }
  }

  const claims = await ctx.db
    .query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', sessionContentId))
    .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxSessionContentClaims + 1)
  if (claims.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxSessionContentClaims) {
    cache.sessionContents.set(key, OVERFLOW)
    return OVERFLOW
  }

  for (const claim of claims) {
    const supports = await ctx.db
      .query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxSupportsPerClaim + 1)
    if (supports.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxSupportsPerClaim) {
      cache.sessionContents.set(key, OVERFLOW)
      return OVERFLOW
    }
    for (const support of supports) {
      if (support.evidenceStatus === 'evidence_unavailable') {
        cache.sessionContents.set(key, WITHDRAWN)
        return WITHDRAWN
      }
      const excerptStatus = await verifySourceExcerptLiveInTx(ctx, userId, learningVoid, support.sourceExcerptId, cache)
      if (!excerptStatus.ok) {
        cache.sessionContents.set(key, excerptStatus)
        return excerptStatus
      }
      if (support.sourceSnapshotId !== undefined) {
        const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, support.sourceSnapshotId, cache)
        if (!snapStatus.ok) {
          cache.sessionContents.set(key, snapStatus)
          return snapStatus
        }
      }
    }
  }

  cache.sessionContents.set(key, OK)
  return OK
}

export async function verifyMeasurementItemLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  itemId: Id<'learnMeasurementItems'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
  options?: { readonly requireMatchingVoid?: boolean },
): Promise<LiveVerificationStatus> {
  const requireMatchingVoid = options?.requireMatchingVoid === true
  const key = `${String(itemId)}:${requireMatchingVoid ? String(learningVoid._id) : '*'}`
  const cached = cache.measurementItems.get(key)
  if (cached !== undefined) return cached

  const item = await ctx.db.get(itemId)
  if (
    !item
    || item.userId !== userId
    || (requireMatchingVoid && item.learningVoidId !== learningVoid._id)
    || hasStoredPilotScope(item)
    || item.evidenceStatus !== 'available'
    || item.invalidatedAt !== undefined
  ) {
    cache.measurementItems.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  let itemVoid: VoidAuditRef = learningVoid
  if (item.learningVoidId !== learningVoid._id) {
    const loadedVoid = await ctx.db.get(item.learningVoidId)
    if (!loadedVoid || loadedVoid.userId !== userId || hasStoredPilotScope(loadedVoid)) {
      cache.measurementItems.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    itemVoid = loadedVoid
  }

  const supports = await ctx.db
    .query('learnMeasurementSupports')
    .withIndex('by_userId_and_itemId', q => q.eq('userId', userId).eq('itemId', itemId))
    .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxMeasurementSupportsPerItem + 1)
  if (supports.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxMeasurementSupportsPerItem) {
    cache.measurementItems.set(key, OVERFLOW)
    return OVERFLOW
  }

  for (const support of supports) {
    if (support.invalidatedAt !== undefined || support.evidenceStatus !== 'available') {
      cache.measurementItems.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    const excerptStatus = await verifySourceExcerptLiveInTx(ctx, userId, itemVoid, support.sourceExcerptId, cache)
    if (!excerptStatus.ok) {
      cache.measurementItems.set(key, excerptStatus)
      return excerptStatus
    }
    const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, itemVoid, support.sourceSnapshotId, cache)
    if (!snapStatus.ok) {
      cache.measurementItems.set(key, snapStatus)
      return snapStatus
    }
  }

  cache.measurementItems.set(key, OK)
  return OK
}

export async function verifySubmissionEvidenceLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  submissionId: Id<'learnResponses'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
  options?: { readonly ignoreSelfInvalidation?: boolean },
): Promise<LiveVerificationStatus> {
  const ignoreSelfInvalidation = options?.ignoreSelfInvalidation === true
  const key = `${String(submissionId)}:${ignoreSelfInvalidation ? 'deps' : 'full'}`
  const cached = cache.submissions.get(key)
  if (cached !== undefined) return cached

  const response = await ctx.db.get(submissionId)
  if (response) {
    if (
      response.userId !== userId
      || hasStoredPilotScope(response)
      || (!ignoreSelfInvalidation && (response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined))
      || ('learningVoidId' in response && response.learningVoidId !== learningVoid._id)
    ) {
      cache.submissions.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    if ('contextPins' in response && response.contextPins.kind === 'session') {
      const contentStatus = await verifySessionContentLiveInTx(
        ctx,
        userId,
        learningVoid,
        response.contextPins.sessionContentId,
        cache,
      )
      if (!contentStatus.ok) {
        cache.submissions.set(key, contentStatus)
        return contentStatus
      }
    }
    if ('assessmentPins' in response && response.assessmentPins.kind === 'measurement') {
      const itemStatus = await verifyMeasurementItemLiveInTx(
        ctx,
        userId,
        learningVoid,
        response.assessmentPins.itemPins.itemId,
        cache,
      )
      if (!itemStatus.ok) {
        cache.submissions.set(key, itemStatus)
        return itemStatus
      }
    }
  }

  const links = await ctx.db
    .query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submissionId))
    .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxEvidenceLinksPerSubmission + 1)
  if (links.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxEvidenceLinksPerSubmission) {
    cache.submissions.set(key, OVERFLOW)
    return OVERFLOW
  }

  for (const link of links) {
    if (link.userId !== userId) continue
    if (link.invalidatedAt !== undefined || link.evidenceStatus !== 'available') {
      cache.submissions.set(key, WITHDRAWN)
      return WITHDRAWN
    }
    if (link.dependency.kind === 'snapshot') {
      const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, link.dependency.sourceSnapshotId, cache)
      if (!snapStatus.ok) {
        cache.submissions.set(key, snapStatus)
        return snapStatus
      }
    }
    else if (link.dependency.kind === 'folder') {
      if (!(await getLiveFolder(ctx, userId, link.dependency.folderId))) {
        cache.submissions.set(key, WITHDRAWN)
        return WITHDRAWN
      }
    }
    else if (link.dependency.kind === 'document') {
      const doc = await ctx.db.get(link.dependency.documentId)
      if (!doc || doc.userId !== userId || hasStoredPilotScope(doc) || !(await getLiveFolder(ctx, userId, doc.folderId))) {
        cache.submissions.set(key, WITHDRAWN)
        return WITHDRAWN
      }
    }
  }

  cache.submissions.set(key, OK)
  return OK
}

export async function verifyLegacyAttemptLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  attemptId: Id<'masteryAttempts'>,
  cache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<LiveVerificationStatus> {
  const key = String(attemptId)
  const cached = cache.attempts.get(key)
  if (cached !== undefined) return cached

  const attempt = await ctx.db.get(attemptId)
  if (!attempt) {
    cache.attempts.set(key, OK)
    return OK
  }
  if (attempt.userId !== userId || hasStoredPilotScope(attempt)) {
    cache.attempts.set(key, WITHDRAWN)
    return WITHDRAWN
  }

  const pinnedIds = parsePinnedSourceSnapshotIds(ctx, attempt.sourceSnapshotIdsJson)
  if (!pinnedIds) {
    cache.attempts.set(key, OVERFLOW)
    return OVERFLOW
  }
  for (const snapshotId of pinnedIds) {
    const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, snapshotId, cache)
    if (!snapStatus.ok) {
      cache.attempts.set(key, snapStatus)
      return snapStatus
    }
  }

  if (attempt.sessionContentId !== undefined) {
    const contentStatus = await verifySessionContentLiveInTx(ctx, userId, learningVoid, attempt.sessionContentId, cache)
    if (!contentStatus.ok) {
      cache.attempts.set(key, contentStatus)
      return contentStatus
    }
  }

  if (attempt.submissionId !== undefined) {
    const subStatus = await verifySubmissionEvidenceLiveInTx(ctx, userId, learningVoid, attempt.submissionId, cache)
    if (!subStatus.ok) {
      cache.attempts.set(key, subStatus)
      return subStatus
    }
  }

  cache.attempts.set(key, OK)
  return OK
}

/**
 * Single authoritative, bounded, owner-scoped ladder/excerpt/legacy-attempt/sessionContent
 * withdrawal resolver shared by Phase F Planner, Multimodal Studio, and rollback dataExport.
 * Always enforces `forceCanonicalCheck: true` and `.take(N + 1)` fail-closed overflow
 * regardless of global capability flags.
 */
export async function inspectObjectiveLadderWithdrawalInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  options?: {
    readonly ladderCache?: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>
    readonly checkCache?: LiveWithdrawalCheckCache
  },
): Promise<ObjectiveLadderWithdrawalResult> {
  const cacheKey = `${String(blueprintRevisionId)}:${String(objectiveId)}`
  let ladderRows = options?.ladderCache?.get(cacheKey)
  if (ladderRows === undefined) {
    ladderRows = await ctx.db
      .query('learnMasteryLadderRecords')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('objectiveId', objectiveId))
      .take(2)
    options?.ladderCache?.set(cacheKey, ladderRows)
  }
  const rows = ladderRows ?? []
  if (rows.length > 1) {
    return { ladder: null, duplicateLadder: true, scopeMismatch: false, withdrawn: false, overflow: false }
  }
  const ladder = rows[0] ?? null
  if (!ladder) {
    return { ladder: null, duplicateLadder: false, scopeMismatch: false, withdrawn: false, overflow: false }
  }
  if (ladder.learningVoidId !== learningVoid._id) {
    return { ladder, duplicateLadder: false, scopeMismatch: true, withdrawn: false, overflow: false }
  }

  const checkCache = options?.checkCache ?? createLiveWithdrawalCheckCache()
  const submissionIdSet = new Set<Id<'learnResponses'>>()
  const attemptIdSet = new Set<Id<'masteryAttempts'>>()

  if (ladder.practisingEvidenceSubmissionId !== undefined) {
    submissionIdSet.add(ladder.practisingEvidenceSubmissionId)
  }
  for (const ref of [...ladder.independentBasis, ...ladder.retainedBasis]) {
    submissionIdSet.add(ref.submissionId)
    attemptIdSet.add(ref.attemptId)
  }

  const deps = await ctx.db
    .query('learnMasteryLadderDependencies')
    .withIndex('by_userId_and_ladderRecordId', q => q.eq('userId', userId).eq('ladderRecordId', ladder._id))
    .take(M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxLadderDependencies + 1)
  if (deps.length > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxLadderDependencies) {
    return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: true }
  }

  for (const dep of deps) {
    if (dep.invalidatedAt !== undefined) {
      return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: false }
    }
    if (dep.sourceSnapshotId !== undefined) {
      const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, dep.sourceSnapshotId, checkCache)
      if (!snapStatus.ok) {
        return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: snapStatus.overflow }
      }
    }
    if (dep.sourceExcerptId !== undefined) {
      const excerptStatus = await verifySourceExcerptLiveInTx(ctx, userId, learningVoid, dep.sourceExcerptId, checkCache)
      if (!excerptStatus.ok) {
        return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: excerptStatus.overflow }
      }
    }
    if (dep.submissionId !== undefined) submissionIdSet.add(dep.submissionId)
    if (dep.attemptId !== undefined) attemptIdSet.add(dep.attemptId)
  }

  if (submissionIdSet.size > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxBasisSubmissions) {
    return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: true }
  }
  for (const submissionId of submissionIdSet) {
    const subStatus = await verifySubmissionEvidenceLiveInTx(ctx, userId, learningVoid, submissionId, checkCache)
    if (!subStatus.ok) {
      return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: subStatus.overflow }
    }
  }

  if (attemptIdSet.size > M4_OBJECTIVE_WITHDRAWAL_LIMITS.maxBasisAttempts) {
    return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: true }
  }
  for (const attemptId of attemptIdSet) {
    const attStatus = await verifyLegacyAttemptLiveInTx(ctx, userId, learningVoid, attemptId, checkCache)
    if (!attStatus.ok) {
      return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: true, overflow: attStatus.overflow }
    }
  }

  return { ladder, duplicateLadder: false, scopeMismatch: false, withdrawn: false, overflow: false }
}
