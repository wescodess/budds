import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { deriveCanonicalRepresentationUrl, deriveCanonicalRightsUrl } from '../../shared/learn-phase-g-discovery'
import {
  hasPublicEvidence,
  hasStoredPublicSourceProvenance,
  isCanonicalSharedSourceWithdrawn,
  isPhaseGSnapshotWithdrawn,
  readRepresentationAuthority,
  sourceContentKey,
  sourceRepresentationRightsKey,
} from './learnPhaseGSourceAuthority'

type ReadCtx = Pick<QueryCtx, 'db'> | Pick<MutationCtx, 'db'>
type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>
type SessionContent = Doc<'sessionContent'>
type BlueprintRevision = Doc<'learnBlueprintRevisions'>
type ClaimSupport = Doc<'learnClaimSupports'>

export type DownstreamAuthorityMemo = {
  hasPhaseGAuthority?: boolean
}

export type SessionContentForAuthority = Pick<
  SessionContent,
  | '_id'
  | 'userId'
  | 'studySessionId'
  | 'studyPlanRevisionId'
  | 'blueprintRevisionId'
  | 'objectiveId'
  | 'publicSourceSnapshotIds'
  | 'briefSnapshotId'
  | 'inputDigest'
  | 'candidateDigest'
  | 'providerRequestId'
  | 'contentVersion'
  | 'generatorVersion'
>

const MAX_PUBLIC_SOURCE_DEPENDENCIES = 64
const MAX_CONTENT_CLAIMS = 32
const MAX_SUPPORTS_PER_CLAIM = 8
const MAX_SUCCEEDED_GENERATION_JOBS = 16
const SESSION_CONTENT_JOB_TYPE = 'session_content_generation'

/**
 * Pure row-level gate: returns true only when Phase G is active OR the snapshot
 * itself carries stored Phase G public-source provenance.
 */
export function needsDownstreamPublicSourceCheck(snapshot: Snapshot): boolean {
  return HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(snapshot)
}

/**
 * Pure row-level check for unmarked public-web snapshot provenance.
 * Strictly returns false for `folder_document` snapshots and synthetic local
 * off-mode fixtures so ordinary `folder_only` / off-mode paths stay at exact +0
 * ranges, docs, and bytes.
 */
export function hasUnmarkedPublicWebSnapshotProvenance(
  snapshot: Snapshot,
  identity?: Identity | null,
): boolean {
  if (identity?.origin === 'folder_document') {
    return false
  }
  if (hasStoredPublicSourceProvenance(snapshot)) {
    return true
  }
  if (
    snapshot.fetchPolicyVersion !== undefined
    || snapshot.trustClassification === 'untrusted_source_data'
    || snapshot.fetchedAt !== undefined
    || snapshot.hasRedirectHops === true
    || snapshot.privateLocator?.startsWith('https:')
    || snapshot.publicLocator?.startsWith('https:')
  ) {
    return true
  }
  if (identity) {
    return Boolean(
      identity.canonicalUrl
      || identity.privateLocator?.startsWith('https:')
      || identity.publicLocator?.startsWith('https:'),
    )
  }
  // Real web snapshots carry contentHash without folder `sourceRevision`
  // (uploaded folder documents always record `sourceRevision` with `contentHash`).
  return Boolean(snapshot.contentHash?.trim()) && snapshot.sourceRevision === undefined
}

/**
 * Pure row-level gate identifying whether a `sessionContent` row could depend
 * on public-web sources even when Phase G flags are off (`!HAS_PHASE_G_CAPABILITIES`).
 * Returns false on `folder_only` blueprints and ordinary off-mode fixtures without
 * `publicSourceSnapshotIds`, keeping `folder_only` and ordinary off-mode paths at +0 reads.
 */
export function hasPotentialUnmarkedWebContent(
  content: Pick<SessionContent, 'publicSourceSnapshotIds' | 'candidateDigest' | 'contentVersion' | 'generatorVersion'>,
  blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null,
): boolean {
  if (content.publicSourceSnapshotIds !== undefined) {
    return true
  }
  if (
    content.generatorVersion === 'learn-v2.validated-item.v1'
    || content.generatorVersion === 'learn-v2.equal-groups.renderer.v1'
  ) {
    return false
  }
  if (blueprint?.sourcePolicy === 'folder_only') {
    return false
  }
  if (blueprint?.sourcePolicy === 'folder_plus_web' || blueprint?.sourcePolicy === 'web_only') {
    return true
  }
  return content.candidateDigest !== undefined
    || content.contentVersion === 'learn-v2.session-content.v2'
}

/**
 * Per-handler compact probe (NEVER WeakMap<ctx.db>) checking whether Phase G
 * has recorded any canonical authority/withdrawal row in `phaseGSharedPublicSources`.
 * Uses the existing `by_canonicalUrl` index so ordinary off-mode deployments
 * with zero Phase G history execute at most 1 empty index range, 0 docs, 0 bytes
 * on unmarked web paths and 0 ranges on `folder_only` paths.
 */
export async function hasRecordedPhaseGCanonicalAuthority(
  ctx: ReadCtx,
  memo?: DownstreamAuthorityMemo,
): Promise<boolean> {
  if (HAS_PHASE_G_CAPABILITIES) return true
  if (memo?.hasPhaseGAuthority !== undefined) {
    return memo.hasPhaseGAuthority
  }
  const existing = await ctx.db
    .query('phaseGSharedPublicSources')
    .withIndex('by_canonicalUrl')
    .first()
  const hasAuthority = existing !== null
  if (memo) {
    memo.hasPhaseGAuthority = hasAuthority
  }
  return hasAuthority
}

/**
 * Determines whether an accepted snapshot must be pinned in the sessionContent
 * web-dependency manifest so rollback reads stay fail-closed with zero overhead
 * on ordinary folder-only or pre-Phase-G lessons.
 */
export function isPublicWebSnapshotForManifest(
  snapshot: Snapshot,
  identity: Identity | null | undefined,
  options: { includeUnmarkedWeb?: boolean } = {},
): boolean {
  if (identity?.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (hasStoredPublicSourceProvenance(snapshot)) {
    return true
  }
  return (HAS_PHASE_G_CAPABILITIES || options.includeUnmarkedWeb === true)
    && (hasPublicEvidence(snapshot, identity) || hasUnmarkedPublicWebSnapshotProvenance(snapshot, identity))
}

function hasRepresentationQuery(url: string | undefined): boolean {
  const repr = deriveCanonicalRepresentationUrl(url)
  const path = deriveCanonicalRightsUrl(url)
  return Boolean(repr && path && repr !== path)
}

function parseExactHttpsUrl(raw: string | undefined): URL | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return null
    }
    return parsed
  }
  catch {
    return null
  }
}

function isOriginOnlyUrl(url: URL): boolean {
  return (url.pathname === '' || url.pathname === '/') && url.search === ''
}

function resolveCompletePublicWebLocators(
  snapshot: Snapshot,
  identity: Identity,
): { ok: true, submitted: string, fetched: string } | { ok: false } {
  const submittedRaw = identity.canonicalUrl ?? identity.privateLocator
  const submittedParsed = parseExactHttpsUrl(submittedRaw)
  const fetchedRaw = snapshot.privateLocator
  const fetchedParsed = parseExactHttpsUrl(fetchedRaw)
  if (!submittedRaw || !submittedParsed || !fetchedRaw || !fetchedParsed) {
    return { ok: false }
  }
  if (!deriveCanonicalRightsUrl(submittedRaw) || !deriveCanonicalRightsUrl(fetchedRaw)) {
    return { ok: false }
  }
  // An origin-only fetched locator (`https://example.com` or `https://example.com/`)
  // cannot identify the exact fetched page after a redirect or locator sanitization.
  if (isOriginOnlyUrl(fetchedParsed)) {
    return { ok: false }
  }
  const publicParsed = parseExactHttpsUrl(snapshot.publicLocator)
  if (publicParsed && publicParsed.origin !== fetchedParsed.origin) {
    return { ok: false }
  }
  // Redirected snapshots must carry pinned hop grants so intermediate hops can be verified.
  if (snapshot.hasRedirectHops === true && !snapshot.publicAccess?.hops?.length) {
    return { ok: false }
  }
  return {
    ok: true,
    submitted: submittedRaw.trim(),
    fetched: fetchedRaw.trim(),
  }
}

/**
 * Single canonical read-only downstream authority predicate for an accepted
 * source snapshot. Delegates to `isPhaseGSnapshotWithdrawn` (submitted URL,
 * fetched/redirected URL, redirect hops, representation key, and content hash)
 * while preserving exact +0-range parity on `folder_only` and ordinary off-mode
 * paths, enforcing live rollback checks whenever Phase G has recorded canonical
 * authority, and failing closed on missing/origin-only fetched locators or
 * incomplete web-source provenance.
 */
export async function isDownstreamPublicSourceWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
  options: { forceCanonicalCheck?: boolean, memo?: DownstreamAuthorityMemo } = {},
): Promise<boolean> {
  if (identity?.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (!options.forceCanonicalCheck && !needsDownstreamPublicSourceCheck(snapshot)) {
    if (!hasUnmarkedPublicWebSnapshotProvenance(snapshot, identity)) {
      return false
    }
    if (!await hasRecordedPhaseGCanonicalAuthority(ctx, options.memo)) {
      return false
    }
  }
  const resolvedIdentity = identity === undefined
    ? await ctx.db.get(snapshot.sourceIdentityId)
    : identity
  if (
    !resolvedIdentity
    || resolvedIdentity._id !== snapshot.sourceIdentityId
    || resolvedIdentity.userId !== snapshot.userId
    || resolvedIdentity.learningVoidId !== snapshot.learningVoidId
    || resolvedIdentity.tombstonedAt !== undefined
  ) {
    return true
  }
  if (resolvedIdentity.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (!snapshot.contentHash?.trim()) {
    return true
  }
  const locators = resolveCompletePublicWebLocators(snapshot, resolvedIdentity)
  if (!locators.ok) {
    return true
  }
  if (HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(snapshot)) {
    return await isPhaseGSnapshotWithdrawn(ctx, snapshot, resolvedIdentity)
  }
  // Manifest-pinned or unmarked pre-activation web snapshots evaluated after
  // Phase G rollback still verify canonical submitted + fetched URLs,
  // representation authority, and content hash against live shared records.
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (
    snapshot.rightsStatus !== 'permitted'
    || snapshot.evidencePurgedAt !== undefined
    || snapshot.status === 'unavailable'
    || snapshot.status === 'rejected'
    || eff === 'unavailable'
    || eff === 'rejected'
  ) {
    return true
  }
  const contentKey = await sourceContentKey(snapshot.contentHash)
  for (const url of new Set([locators.submitted, locators.fetched])) {
    if (await isCanonicalSharedSourceWithdrawn(ctx, url, 0, hasRepresentationQuery(url) ? undefined : snapshot.contentHash)) {
      return true
    }
    const reprKey = await sourceRepresentationRightsKey(url)
    if (reprKey) {
      const reprEntry = await readRepresentationAuthority(ctx, url, null)
      if (
        reprEntry
        && (reprEntry.denied || (reprEntry.root && reprEntry.revision !== 0) || (reprEntry.contentKey && reprEntry.contentKey !== contentKey))
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Row-level gate for `sessionContent` reads/starts/assistance:
 * - While Phase G is active, ALL lessons are verified.
 * - Lessons with `publicSourceSnapshotIds` ALWAYS enforce live authority even
 *   after Phase G capability rollback (`true -> false`).
 * - Unmarked pre-activation web lessons (`hasPotentialUnmarkedWebContent`) are
 *   gated through `verifySessionContentPublicSourcesLive` (which runs at most
 *   one compact `by_canonicalUrl` probe per handler and short-circuits when
 *   zero Phase G authority rows exist).
 * - `folder_only` blueprints and ordinary off-mode fixtures short-circuit with
 *   exact +0 reads.
 */
export function isContentPublicSourceAuthorityRequired(
  content: Pick<SessionContent, 'publicSourceSnapshotIds' | 'candidateDigest' | 'contentVersion' | 'generatorVersion'>,
  blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null,
): boolean {
  return HAS_PHASE_G_CAPABILITIES || hasPotentialUnmarkedWebContent(content, blueprint)
}

async function verifyAcceptedSnapshotLive(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
  requirePublicManifestMember: boolean,
  forceCanonicalForWeb: boolean,
  memo?: DownstreamAuthorityMemo,
): Promise<{ ok: false } | { ok: true, isPublicWeb: boolean }> {
  const snapshot = await ctx.db.get(snapshotId)
  if (
    !snapshot
    || snapshot.userId !== userId
    || snapshot.learningVoidId !== learningVoidId
    || snapshot.status !== 'user_accepted'
    || (snapshot.effectiveStatus ?? snapshot.status) !== 'user_accepted'
    || snapshot.conflictStatus !== 'clear'
    || snapshot.evidencePurgedAt !== undefined
  ) {
    return { ok: false }
  }
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (
    !identity
    || identity._id !== snapshot.sourceIdentityId
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoidId
    || identity.tombstonedAt !== undefined
  ) {
    return { ok: false }
  }
  if (identity.origin === 'folder_document') {
    if (requirePublicManifestMember || snapshot.publicAccess !== undefined) {
      return { ok: false }
    }
    return { ok: true, isPublicWeb: false }
  }
  if (await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, {
    forceCanonicalCheck: requirePublicManifestMember || forceCanonicalForWeb,
    memo,
  })) {
    return { ok: false }
  }
  return {
    ok: true,
    isPublicWeb: isPublicWebSnapshotForManifest(snapshot, identity, {
      includeUnmarkedWeb: requirePublicManifestMember || forceCanonicalForWeb,
    }),
  }
}

type LegacyLineageResult =
  | { kind: 'established', snapshotIds: Id<'learnSourceSnapshots'>[] }
  | { kind: 'missing_lineage' }
  | { kind: 'incomplete' }

/**
 * Reconstructs the complete revision-bound generation and verification source
 * dependency set for an unmarked legacy `sessionContent` record from its
 * originating frozen Learner Brief (`briefSnapshotId`) and/or `succeeded`
 * `session_content_generation` `learnJobs` record, capturing uncited generation
 * dependencies (`S2`) that are absent from `learnClaimSupports`.
 */
async function reconstructLegacyContentGenerationDependencies(
  ctx: ReadCtx,
  userId: string,
  content: SessionContentForAuthority,
  learningVoidId: Id<'learningVoids'>,
): Promise<LegacyLineageResult> {
  const collected = new Map<string, Id<'learnSourceSnapshots'>>()
  const addId = (id: Id<'learnSourceSnapshots'>): boolean => {
    const key = String(id)
    if (!collected.has(key)) {
      if (collected.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) return false
      collected.set(key, id)
    }
    return true
  }

  if (content.briefSnapshotId !== undefined) {
    const brief = await ctx.db.get(content.briefSnapshotId)
    if (
      !brief
      || brief.userId !== userId
      || brief.learningVoidId !== learningVoidId
      || brief.studySessionId !== content.studySessionId
      || (brief.sessionContentId !== undefined && brief.sessionContentId !== content._id)
      || (content.inputDigest !== undefined && brief.executionInputDigest !== content.inputDigest)
    ) {
      return { kind: 'incomplete' }
    }
    for (const pin of brief.selectedPins.sourceSnapshotPins) {
      if (!addId(pin.sourceSnapshotId)) return { kind: 'incomplete' }
    }
    const briefDeps = await ctx.db.query('learnLearnerBriefDependencies')
      .withIndex('by_userId_and_briefSnapshotId', q =>
        q.eq('userId', userId).eq('briefSnapshotId', brief._id))
      .take(MAX_PUBLIC_SOURCE_DEPENDENCIES + 1)
    if (briefDeps.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      return { kind: 'incomplete' }
    }
    for (const dep of briefDeps) {
      if (dep.sourceSnapshotId !== undefined && !addId(dep.sourceSnapshotId)) {
        return { kind: 'incomplete' }
      }
    }
    if (brief.generationJobId !== undefined) {
      const job = await ctx.db.get(brief.generationJobId)
      if (
        !job
        || job.userId !== userId
        || job.learningVoidId !== learningVoidId
        || job.studySessionId !== content.studySessionId
        || job.type !== SESSION_CONTENT_JOB_TYPE
        || job.status !== 'succeeded'
      ) {
        return { kind: 'incomplete' }
      }
      for (const sourceId of job.dispatchSupportingSourceSnapshotIds ?? []) {
        if (!addId(sourceId)) return { kind: 'incomplete' }
      }
    }
    return { kind: 'established', snapshotIds: [...collected.values()] }
  }

  const succeededJobs = await ctx.db.query('learnJobs')
    .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
      q
        .eq('userId', userId)
        .eq('studySessionId', content.studySessionId)
        .eq('type', SESSION_CONTENT_JOB_TYPE)
        .eq('status', 'succeeded'))
    .take(MAX_SUCCEEDED_GENERATION_JOBS + 1)
  if (succeededJobs.length > MAX_SUCCEEDED_GENERATION_JOBS) {
    return { kind: 'incomplete' }
  }

  const matchingJobs = succeededJobs.filter((job) => {
    if (job.learningVoidId !== learningVoidId) return false
    if (content.studyPlanRevisionId !== undefined && job.studyPlanRevisionId !== content.studyPlanRevisionId) return false
    if (content.blueprintRevisionId !== undefined && job.blueprintRevisionId !== content.blueprintRevisionId) return false
    if (content.inputDigest !== undefined && job.inputDigest !== content.inputDigest) return false
    if (
      content.providerRequestId !== undefined
      && job.providerResponseId !== undefined
      && job.providerResponseId !== content.providerRequestId
    ) {
      return false
    }
    return true
  })

  if (matchingJobs.length === 0) {
    return { kind: 'missing_lineage' }
  }

  for (const job of matchingJobs) {
    const dispatchIds = job.dispatchSupportingSourceSnapshotIds
    if (!dispatchIds || dispatchIds.length === 0 || dispatchIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      return { kind: 'incomplete' }
    }
    for (const sourceId of dispatchIds) {
      if (!addId(sourceId)) return { kind: 'incomplete' }
    }
  }

  return { kind: 'established', snapshotIds: [...collected.values()] }
}

/**
 * Verifies every public-web dependency in `content.publicSourceSnapshotIds`,
 * OR — for unmarked legacy lessons while Phase G is active or canonical Phase G
 * authority has been recorded — reconstructs and verifies the complete
 * originating generation dependency manifest (failing closed if legacy web
 * lineage cannot be established).
 */
export async function areContentManifestPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: SessionContentForAuthority,
  learningVoidId: Id<'learningVoids'>,
  options: {
    blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null
    memo?: DownstreamAuthorityMemo
  } = {},
): Promise<boolean> {
  const memo = options.memo ?? {}
  if (content.publicSourceSnapshotIds === undefined) {
    if (!HAS_PHASE_G_CAPABILITIES) {
      if (!hasPotentialUnmarkedWebContent(content, options.blueprint)) {
        return true
      }
      if (!await hasRecordedPhaseGCanonicalAuthority(ctx, memo)) {
        return true
      }
    }
    if (content.userId !== userId) {
      return false
    }
    const lineage = await reconstructLegacyContentGenerationDependencies(ctx, userId, content, learningVoidId)
    if (lineage.kind === 'incomplete') {
      return false
    }
    if (lineage.kind === 'missing_lineage') {
      return (await verifySessionContentPublicSourcesLive(ctx, userId, content, learningVoidId, {
        blueprint: options.blueprint,
        memo,
      })).ok
    }
    const seen = new Set<string>()
    for (const snapshotId of lineage.snapshotIds) {
      const key = String(snapshotId)
      if (seen.has(key)) continue
      seen.add(key)
      const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, false, true, memo)
      if (!verified.ok) return false
    }
    return true
  }
  if (content.userId !== userId) {
    return false
  }
  const manifestIds = content.publicSourceSnapshotIds
  if (manifestIds.length === 0 || manifestIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
    return false
  }
  const seen = new Set<string>()
  for (const snapshotId of manifestIds) {
    const key = String(snapshotId)
    if (seen.has(key)) continue
    seen.add(key)
    const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, true, true, memo)
    if (!verified.ok) return false
  }
  return true
}

/**
 * Full live public-source authority verification for a `sessionContent` record:
 * checks the complete web-dependency manifest (`publicSourceSnapshotIds`) OR
 * reconstructs the complete originating generation dependency set for unmarked
 * pre-activation lessons (failing closed when legacy web lineage cannot be
 * established), AND verifies every snapshot referenced by `sessionContentClaims`
 * -> `learnClaimSupports` (covering both active Phase G and post-rollback reads).
 */
export async function verifySessionContentPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: SessionContentForAuthority,
  learningVoidId: Id<'learningVoids'>,
  options: {
    preloadedSupports?: readonly ClaimSupport[]
    blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null
    memo?: DownstreamAuthorityMemo
  } = {},
): Promise<{ ok: true, publicSourceSnapshotIds: Id<'learnSourceSnapshots'>[] } | { ok: false }> {
  const memo = options.memo ?? {}
  if (content.publicSourceSnapshotIds === undefined && !HAS_PHASE_G_CAPABILITIES) {
    if (!hasPotentialUnmarkedWebContent(content, options.blueprint)) {
      return { ok: true, publicSourceSnapshotIds: [] }
    }
    if (!await hasRecordedPhaseGCanonicalAuthority(ctx, memo)) {
      return { ok: true, publicSourceSnapshotIds: [] }
    }
  }
  if (content.userId !== userId) {
    return { ok: false }
  }
  const checkedIds = new Set<string>()
  const verifiedPublicIds: Id<'learnSourceSnapshots'>[] = []

  const checkOne = async (
    snapshotId: Id<'learnSourceSnapshots'>,
    requirePublicManifestMember: boolean,
  ): Promise<boolean> => {
    const key = String(snapshotId)
    if (checkedIds.has(key)) return true
    if (checkedIds.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) return false
    checkedIds.add(key)
    const verified = await verifyAcceptedSnapshotLive(
      ctx,
      userId,
      learningVoidId,
      snapshotId,
      requirePublicManifestMember,
      true,
      memo,
    )
    if (!verified.ok) return false
    if (verified.isPublicWeb) verifiedPublicIds.push(snapshotId)
    return true
  }

  let legacyLineage: LegacyLineageResult | null = null
  if (content.publicSourceSnapshotIds !== undefined) {
    if (
      content.publicSourceSnapshotIds.length === 0
      || content.publicSourceSnapshotIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES
    ) {
      return { ok: false }
    }
    for (const snapshotId of content.publicSourceSnapshotIds) {
      if (!await checkOne(snapshotId, true)) return { ok: false }
    }
  }
  else {
    legacyLineage = await reconstructLegacyContentGenerationDependencies(ctx, userId, content, learningVoidId)
    if (legacyLineage.kind === 'incomplete') {
      return { ok: false }
    }
    if (legacyLineage.kind === 'established') {
      for (const snapshotId of legacyLineage.snapshotIds) {
        if (!await checkOne(snapshotId, false)) return { ok: false }
      }
    }
  }

  if (options.preloadedSupports !== undefined) {
    for (const support of options.preloadedSupports) {
      if (support.userId !== userId || support.evidenceStatus === 'evidence_unavailable') {
        return { ok: false }
      }
      const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
      if (!snapshotId || !await checkOne(snapshotId, false)) return { ok: false }
    }
  }
  else {
    const claims = await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_CONTENT_CLAIMS + 1)
    if (claims.length > MAX_CONTENT_CLAIMS) return { ok: false }
    for (const claim of claims) {
      if (claim.userId !== userId || claim.sessionContentId !== content._id) return { ok: false }
      const isT0 = claim.provenanceTier === undefined || claim.provenanceTier === 'T0_accepted_evidence'
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
        .take(MAX_SUPPORTS_PER_CLAIM + 1)
      if (supports.length > MAX_SUPPORTS_PER_CLAIM) return { ok: false }
      if (isT0 && supports.length === 0) return { ok: false }
      for (const support of supports) {
        if (
          support.userId !== userId
          || support.sessionContentClaimId !== claim._id
          || support.evidenceStatus === 'evidence_unavailable'
        ) {
          return { ok: false }
        }
        const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
        if (!snapshotId || !await checkOne(snapshotId, false)) return { ok: false }
      }
    }
  }

  // Fail closed when an unmarked legacy lesson involves public web sources (or a
  // web-capable blueprint policy) and its complete generation lineage cannot be established.
  if (
    legacyLineage?.kind === 'missing_lineage'
    && (
      verifiedPublicIds.length > 0
      || options.blueprint?.sourcePolicy === 'folder_plus_web'
      || options.blueprint?.sourcePolicy === 'web_only'
    )
  ) {
    return { ok: false }
  }

  verifiedPublicIds.sort((a, b) => String(a).localeCompare(String(b)))
  return { ok: true, publicSourceSnapshotIds: verifiedPublicIds }
}

/**
 * Helper for publication transitions: collects the deduplicated, deterministically
 * sorted complete web-dependency manifest from all supporting source snapshots
 * that contributed to a published `sessionContent` record.
 */
export function buildPublicSourceManifestIds(
  entries: ReadonlyArray<{ snapshot: Snapshot, identity: Identity | null | undefined }>,
  options: { includeUnmarkedWeb?: boolean } = {},
): Id<'learnSourceSnapshots'>[] {
  const unique = new Map<string, Id<'learnSourceSnapshots'>>()
  for (const { snapshot, identity } of entries) {
    if (isPublicWebSnapshotForManifest(snapshot, identity, options)) {
      unique.set(String(snapshot._id), snapshot._id)
    }
  }
  return [...unique.values()].sort((a, b) => String(a).localeCompare(String(b)))
}
