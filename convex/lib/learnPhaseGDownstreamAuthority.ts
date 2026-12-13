import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { deriveCanonicalRepresentationUrl, deriveCanonicalRightsUrl } from '../../shared/learn-phase-g-discovery'
import {
  backfillSnapshotProvenanceRow,
  hasPublicEvidence,
  hasRedirectHopGrants,
  hasStoredPublicSourceProvenance,
  isCanonicalSharedSourceWithdrawn,
  isPhaseGSnapshotWithdrawn,
  readRepresentationAuthority,
  sourceContentKey,
  sourceRepresentationRightsKey,
} from './learnPhaseGSourceAuthority'
import { EQUAL_GROUPS_SOURCE } from './learnV2EqualGroupsPack'

type ReadCtx = Pick<QueryCtx, 'db'> | Pick<MutationCtx, 'db'>
type Snapshot = Doc<'learnSourceSnapshots'>
type Identity = Doc<'learnSourceIdentities'>
type SessionContent = Doc<'sessionContent'>
type BlueprintRevision = Doc<'learnBlueprintRevisions'>
type ClaimSupport = Doc<'learnClaimSupports'>
type PlanCommandReceipt = Doc<'learnPlanCommandReceipts'>
type LearnJob = Doc<'learnJobs'>

export type SessionContentForAuthority = Pick<
  SessionContent,
  | '_id'
  | 'userId'
  | 'studySessionId'
  | 'studyPlanRevisionId'
  | 'blueprintRevisionId'
  | 'objectiveId'
  | 'publicSourceSnapshotIds'
  | 'publicSourceAuditStatus'
  | 'briefSnapshotId'
  | 'inputDigest'
  | 'candidateDigest'
  | 'providerRequestId'
  | 'contentVersion'
  | 'assessmentPurpose'
  | 'assessmentOpportunityId'
  | 'assessmentRubricSnapshot'
>

const MAX_PUBLIC_SOURCE_DEPENDENCIES = 64
const MAX_CONTENT_CLAIMS = 32
const MAX_SUPPORTS_PER_CLAIM = 8
const MAX_SUCCEEDED_GENERATION_JOBS = 16
const SESSION_CONTENT_JOB_TYPE = 'session_content_generation'
const MIGRATABLE_JOB_STATUSES = ['queued', 'leased', 'running', 'blocked', 'failed'] as const
const PUBLIC_SOURCE_JOB_TYPES = new Set<string>([
  'blueprint_generation',
  'session_content_generation',
  'mastery_scoring',
])

export const PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT = 16
export const PHASE_G_DOWNSTREAM_BACKFILL_BATCH_SIZE = 16
export const PHASE_G_DOWNSTREAM_BACKFILL_MAX_RANGE_OPS = 1_200
export const PHASE_G_DOWNSTREAM_INLINE_MAX_RANGE_OPS = 800

type WorkBudget = { used: number, limit: number }

function chargeWork(budget: WorkBudget | undefined, ops = 1): void {
  if (budget) budget.used += ops
}

/**
 * Pure row-level gate: returns true only when Phase G is active OR the snapshot
 * itself carries stored Phase G / backfilled public-source provenance.
 */
export function needsDownstreamPublicSourceCheck(snapshot: Snapshot): boolean {
  return HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(snapshot)
}

/**
 * Pure row-level gate identifying whether a `sessionContent` row carries stored
 * Phase G public-source provenance (either an explicit web manifest or an audit
 * classification requiring live verification / fail-closed refusal after rollback).
 */
export function hasStoredDownstreamLessonProvenance(
  content: Pick<SessionContent, 'publicSourceSnapshotIds' | 'publicSourceAuditStatus'>,
): boolean {
  return content.publicSourceSnapshotIds !== undefined
    || content.publicSourceAuditStatus === 'web_tracked'
    || content.publicSourceAuditStatus === 'incomplete_lineage'
}

/**
 * Pure row-level check for unmarked public-web snapshot provenance.
 * Used during enabled-mode manifest construction and provenance backfill; NEVER
 * used as an off-mode read trigger when `!HAS_PHASE_G_CAPABILITIES`.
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

function hasPilotFixtureSnapshotShape(
  snapshot: Snapshot,
  identity: Identity | null | undefined,
): boolean {
  if (!identity) return false
  return snapshot.sourceRevision === EQUAL_GROUPS_SOURCE.revision
    && snapshot.publicAccess === undefined
    && snapshot.fetchPolicyVersion === undefined
    && snapshot.privateLocator === undefined
    && snapshot.publicLocator === undefined
    && snapshot.hasRedirectHops === undefined
    && identity.origin === EQUAL_GROUPS_SOURCE.origin
    && identity.externalKey === EQUAL_GROUPS_SOURCE.externalKey
    && identity.canonicalUrl === undefined
    && identity.privateLocator === undefined
    && identity.publicLocator === undefined
    && identity.folderDocumentId === undefined
}

/**
 * Verifies a server-issued pilot Equal Groups fixture snapshot through its
 * authoritative pilot space and tombstone record (NEVER via `generatorVersion`
 * metadata). Zero extra DB reads for ordinary web or folder snapshots.
 */
async function isVerifiedPilotFixtureSnapshot(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity: Identity | null | undefined,
  budget?: WorkBudget,
): Promise<boolean> {
  if (!hasPilotFixtureSnapshotShape(snapshot, identity) || !identity) {
    return false
  }
  if (identity.userId !== snapshot.userId || identity.learningVoidId !== snapshot.learningVoidId) {
    return false
  }
  chargeWork(budget)
  const learningVoid = await ctx.db.get(snapshot.learningVoidId)
  if (!learningVoid || learningVoid.userId !== snapshot.userId || learningVoid.pilotScoped !== true) {
    return false
  }
  chargeWork(budget)
  const marker = await ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_learningVoidId', q => q.eq('learningVoidId', snapshot.learningVoidId))
    .unique()
  return Boolean(marker && marker.userId === snapshot.userId && marker.learningVoidId === snapshot.learningVoidId)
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
  const canonicalSubmitted = deriveCanonicalRightsUrl(submittedRaw)
  const canonicalFetched = deriveCanonicalRightsUrl(fetchedRaw)
  const reprSubmitted = deriveCanonicalRepresentationUrl(submittedRaw)
  const reprFetched = deriveCanonicalRepresentationUrl(fetchedRaw)
  if (!canonicalSubmitted || !canonicalFetched || !reprSubmitted || !reprFetched) {
    return { ok: false }
  }
  // Accept an exact root-page HTTPS URL (`https://example.com` or `https://example.com/`)
  // ONLY when stored submitted and fetched evidence establishes that the root page was the
  // exact non-redirected page (normalized submitted === fetched and no genuine redirect hops).
  // Legacy non-redirected snapshots stamped with `hasRedirectHops: true` solely because a
  // single URL carried both pathOnly + representation grants (`submitted.key === fetched.key`
  // and `!hasRedirectHopGrants(hops)`) are accepted while genuinely redirected homepages and
  // unpinned `hasRedirectHops: true` snapshots remain fail-closed.
  const hasGenuineRedirectHops = snapshot.hasRedirectHops === true
    && !(snapshot.publicAccess?.hops?.length
      && !snapshot.publicAccess.backfilled
      && snapshot.publicAccess.submitted.key === snapshot.publicAccess.fetched.key
      && !hasRedirectHopGrants(snapshot.publicAccess.hops))
  if (isOriginOnlyUrl(fetchedParsed)) {
    const exactNonRedirectedRoot = !hasGenuineRedirectHops
      && isOriginOnlyUrl(submittedParsed)
      && reprSubmitted === reprFetched
    if (!exactNonRedirectedRoot) {
      return { ok: false }
    }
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
 * source snapshot. Short-circuits immediately with exact +0 DB reads whenever
 * `!HAS_PHASE_G_CAPABILITIES` and neither row-level provenance nor an explicit
 * manifest/tracked-job `forceCanonicalCheck` is present.
 */
export async function isDownstreamPublicSourceWithdrawn(
  ctx: ReadCtx,
  snapshot: Snapshot,
  identity?: Identity | null,
  options: { forceCanonicalCheck?: boolean } = {},
): Promise<boolean> {
  if (identity?.origin === 'folder_document') {
    return snapshot.publicAccess !== undefined
  }
  if (!options.forceCanonicalCheck && !needsDownstreamPublicSourceCheck(snapshot)) {
    return false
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
  if (await isVerifiedPilotFixtureSnapshot(ctx, snapshot, resolvedIdentity)) {
    return false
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
  // Manifest-pinned or tracked-job unkeyed snapshots evaluated after Phase G
  // rollback still verify canonical submitted + fetched URLs, representation
  // authority, and content hash against live shared records.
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
 * Pure row-level gate for `sessionContent` reads/starts/assistance:
 * - Lessons with stored Phase G provenance (`publicSourceSnapshotIds`,
 *   `web_tracked`, or `incomplete_lineage`) ALWAYS enforce live authority even
 *   after Phase G capability rollback (`true -> false`).
 * - When `!HAS_PHASE_G_CAPABILITIES` and no stored provenance exists on the row,
 *   short-circuits immediately with exact +0 ranges, +0 docs, +0 bytes, +0 writes.
 * - While Phase G is enabled, positively proved `folder_only` rows short-circuit;
 *   all other rows (including unmarked legacy V1 lessons with neither
 *   `candidateDigest` nor `blueprint.sourcePolicy`) require live verification.
 */
export function isContentPublicSourceAuthorityRequired(
  content: Pick<SessionContent, 'publicSourceSnapshotIds' | 'publicSourceAuditStatus'>,
  blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null,
): boolean {
  if (hasStoredDownstreamLessonProvenance(content)) {
    return true
  }
  if (!HAS_PHASE_G_CAPABILITIES) {
    return false
  }
  if (content.publicSourceAuditStatus === 'folder_only') {
    return false
  }
  if (blueprint?.sourcePolicy === 'folder_only') {
    return false
  }
  return true
}

async function verifyAcceptedSnapshotLive(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
  requirePublicManifestMember: boolean,
  forceCanonicalForWeb: boolean,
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
  if (await isVerifiedPilotFixtureSnapshot(ctx, snapshot, identity)) {
    if (requirePublicManifestMember || snapshot.publicAccess !== undefined) {
      return { ok: false }
    }
    return { ok: true, isPublicWeb: false }
  }
  if (await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, {
    forceCanonicalCheck: requirePublicManifestMember || forceCanonicalForWeb,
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
 * Single authoritative predicate shared by live verification and provenance
 * migration: returns `true` ONLY when positive proof exists that the complete
 * original generation input set contained exclusively local folder documents
 * (no uncited web inputs could have been present).
 *
 * Folder-only citations alone (`lineageKind === 'missing_lineage'`) NEVER
 * establish `folder_only` when `blueprintSourcePolicy !== 'folder_only'`,
 * because an uncited web input may have contributed to generation without
 * appearing in `learnClaimSupports`.
 */
export function hasCompleteFolderOnlyInputProof(input: {
  blueprintSourcePolicy?: BlueprintRevision['sourcePolicy']
  lineageKind: LegacyLineageResult['kind']
  webSnapshotCount: number
  verifiedSnapshotCount: number
  allPositiveFolderDocuments: boolean
}): boolean {
  if (input.webSnapshotCount > 0) return false
  if (input.blueprintSourcePolicy === 'folder_only') return true
  return (
    input.lineageKind === 'established'
    && input.verifiedSnapshotCount > 0
    && input.allPositiveFolderDocuments
  )
}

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
  budget?: WorkBudget,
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
    chargeWork(budget)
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
    chargeWork(budget)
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
      chargeWork(budget)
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

  // Server-issued measurement opportunity delivery shells (never carrying a
  // teaching rubric) reconstruct dependencies directly from the authoritative
  // opportunity's validated measurement supports — NEVER from `generatorVersion`.
  if (content.assessmentOpportunityId !== undefined && content.assessmentRubricSnapshot === undefined) {
    chargeWork(budget)
    const opportunity = await ctx.db.get(content.assessmentOpportunityId)
    if (
      !opportunity
      || opportunity.userId !== userId
      || opportunity.learningVoidId !== learningVoidId
      || (content.objectiveId !== undefined && opportunity.objectiveId !== content.objectiveId)
      || opportunity.assessmentPins.kind !== 'measurement'
    ) {
      return { kind: 'incomplete' }
    }
    const measurementItemId = opportunity.assessmentPins.itemPins.itemId
    chargeWork(budget)
    const itemSupports = await ctx.db.query('learnMeasurementSupports')
      .withIndex('by_userId_and_itemId', q =>
        q.eq('userId', userId).eq('itemId', measurementItemId))
      .take(MAX_PUBLIC_SOURCE_DEPENDENCIES + 1)
    if (itemSupports.length === 0 || itemSupports.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      return { kind: 'incomplete' }
    }
    for (const support of itemSupports) {
      if (!addId(support.sourceSnapshotId)) return { kind: 'incomplete' }
    }
    return { kind: 'established', snapshotIds: [...collected.values()] }
  }

  chargeWork(budget)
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
    // Server-issued canvas cold-check preparation shells (no rubric, no
    // generation job) bind source dependencies through their authored
    // `learningThreadActivities.evidenceReferences`.
    if (content.assessmentPurpose === 'measurement_cold' && content.assessmentRubricSnapshot === undefined) {
      chargeWork(budget)
      const activities = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_sessionContentId_and_updatedAt', q =>
          q.eq('userId', userId).eq('sessionContentId', content._id))
        .take(4)
      for (const activity of activities) {
        if (activity.learningVoidId !== learningVoidId) return { kind: 'incomplete' }
        for (const ref of activity.evidenceReferences) {
          if (!addId(ref.sourceSnapshotId)) return { kind: 'incomplete' }
        }
      }
      if (collected.size > 0) {
        return { kind: 'established', snapshotIds: [...collected.values()] }
      }
    }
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
 * OR — for unmarked legacy lessons while Phase G is active — reconstructs and
 * verifies the complete originating generation dependency manifest (failing
 * closed if legacy web lineage cannot be established or lacks positive
 * `folder_only` proof). Short-circuits with exact +0 DB reads when off-mode
 * without stored provenance or positively `folder_only`.
 */
export async function areContentManifestPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: SessionContentForAuthority,
  learningVoidId: Id<'learningVoids'>,
  options: {
    blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null
  } = {},
): Promise<boolean> {
  if (content.publicSourceAuditStatus === 'incomplete_lineage') {
    return false
  }
  if (!isContentPublicSourceAuthorityRequired(content, options.blueprint)) {
    return true
  }
  if (content.userId !== userId) {
    return false
  }
  if (content.publicSourceSnapshotIds === undefined) {
    if (content.publicSourceAuditStatus === 'web_tracked') {
      return false
    }
    const lineage = await reconstructLegacyContentGenerationDependencies(ctx, userId, content, learningVoidId)
    if (lineage.kind === 'incomplete') {
      return false
    }
    if (lineage.kind === 'missing_lineage') {
      return (await verifySessionContentPublicSourcesLive(ctx, userId, content, learningVoidId, {
        blueprint: options.blueprint,
      })).ok
    }
    const seen = new Set<string>()
    let webCount = 0
    for (const snapshotId of lineage.snapshotIds) {
      const key = String(snapshotId)
      if (seen.has(key)) continue
      seen.add(key)
      const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, false, true)
      if (!verified.ok) return false
      if (verified.isPublicWeb) webCount++
    }
    if (seen.size === 0) {
      const effectiveBlueprint = options.blueprint !== undefined
        ? options.blueprint
        : (content.blueprintRevisionId ? await ctx.db.get(content.blueprintRevisionId) : null)
      return hasCompleteFolderOnlyInputProof({
        blueprintSourcePolicy: effectiveBlueprint?.sourcePolicy,
        lineageKind: lineage.kind,
        webSnapshotCount: webCount,
        verifiedSnapshotCount: seen.size,
        allPositiveFolderDocuments: false,
      })
    }
    return true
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
    const verified = await verifyAcceptedSnapshotLive(ctx, userId, learningVoidId, snapshotId, true, true)
    if (!verified.ok) return false
  }
  return true
}

/**
 * Full live public-source authority verification for a `sessionContent` record:
 * checks the complete web-dependency manifest (`publicSourceSnapshotIds`) OR
 * reconstructs the complete originating generation dependency set for unmarked
 * pre-activation lessons while Phase G is active (failing closed without
 * positive `folder_only` proof), AND verifies every snapshot referenced by
 * `sessionContentClaims` -> `learnClaimSupports`.
 */
export async function verifySessionContentPublicSourcesLive(
  ctx: ReadCtx,
  userId: string,
  content: SessionContentForAuthority,
  learningVoidId: Id<'learningVoids'>,
  options: {
    preloadedSupports?: readonly ClaimSupport[]
    blueprint?: Pick<BlueprintRevision, 'sourcePolicy'> | null
    forceCanonicalCheck?: boolean
  } = {},
): Promise<{ ok: true, publicSourceSnapshotIds: Id<'learnSourceSnapshots'>[] } | { ok: false }> {
  if (content.publicSourceAuditStatus === 'incomplete_lineage') {
    return { ok: false }
  }
  if (!options.forceCanonicalCheck && !isContentPublicSourceAuthorityRequired(content, options.blueprint)) {
    return { ok: true, publicSourceSnapshotIds: [] }
  }
  if (content.userId !== userId) {
    return { ok: false }
  }
  if (content.publicSourceSnapshotIds === undefined) {
    if (content.publicSourceAuditStatus === 'web_tracked') {
      return { ok: false }
    }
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

  // Share the single authoritative positive-proof predicate with provenance
  // migration: when generation lineage is missing (`missing_lineage`), citations
  // alone NEVER prove uncited web inputs were absent unless explicit
  // `blueprint.sourcePolicy === 'folder_only'` holds.
  if (legacyLineage !== null) {
    const effectiveBlueprint = options.blueprint !== undefined
      ? options.blueprint
      : (content.blueprintRevisionId ? await ctx.db.get(content.blueprintRevisionId) : null)
    const folderOnlyProved = hasCompleteFolderOnlyInputProof({
      blueprintSourcePolicy: effectiveBlueprint?.sourcePolicy,
      lineageKind: legacyLineage.kind,
      webSnapshotCount: verifiedPublicIds.length,
      verifiedSnapshotCount: checkedIds.size,
      allPositiveFolderDocuments: checkedIds.size > 0 && verifiedPublicIds.length === 0,
    })
    if (legacyLineage.kind === 'missing_lineage' && !folderOnlyProved) {
      return { ok: false }
    }
    if (verifiedPublicIds.length === 0 && !folderOnlyProved) {
      return { ok: false }
    }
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

export async function classifyMeasurementItemPublicSources(
  ctx: ReadCtx,
  userId: string,
  itemId: Id<'learnMeasurementItems'>,
  preloadedSnapshotIds?: ReadonlySet<Id<'learnSourceSnapshots'>>,
): Promise<
  | { publicSourceSnapshotIds: Id<'learnSourceSnapshots'>[], publicSourceAuditStatus: 'web_tracked' }
  | { publicSourceAuditStatus: 'folder_only' }
  | { publicSourceAuditStatus: 'incomplete_lineage' }
> {
  let ids: Id<'learnSourceSnapshots'>[]
  if (preloadedSnapshotIds && preloadedSnapshotIds.size > 0) {
    if (preloadedSnapshotIds.size > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      return { publicSourceAuditStatus: 'incomplete_lineage' }
    }
    ids = [...preloadedSnapshotIds]
  }
  else {
    const supports = await ctx.db.query('learnMeasurementSupports')
      .withIndex('by_userId_and_itemId', q => q.eq('userId', userId).eq('itemId', itemId))
      .take(MAX_PUBLIC_SOURCE_DEPENDENCIES + 1)
    if (supports.length === 0 || supports.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      return { publicSourceAuditStatus: 'incomplete_lineage' }
    }
    ids = supports.map(row => row.sourceSnapshotId)
  }
  const pairs: Array<{ snapshot: Snapshot, identity: Identity }> = []
  const seen = new Set<string>()
  for (const snapshotId of ids) {
    const key = String(snapshotId)
    if (seen.has(key)) continue
    seen.add(key)
    const snapshot = await ctx.db.get(snapshotId)
    if (!snapshot || snapshot.userId !== userId) {
      return { publicSourceAuditStatus: 'incomplete_lineage' }
    }
    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (!identity || identity.userId !== userId) {
      return { publicSourceAuditStatus: 'incomplete_lineage' }
    }
    pairs.push({ snapshot, identity })
  }
  const webIds = buildPublicSourceManifestIds(pairs, { includeUnmarkedWeb: true })
  if (webIds.length > 0) {
    return { publicSourceSnapshotIds: webIds, publicSourceAuditStatus: 'web_tracked' }
  }
  for (const { snapshot, identity } of pairs) {
    if (identity.origin === 'folder_document') continue
    if (await isVerifiedPilotFixtureSnapshot(ctx, snapshot, identity)) continue
    return { publicSourceAuditStatus: 'incomplete_lineage' }
  }
  return { publicSourceAuditStatus: 'folder_only' }
}

async function backfillValidWebSnapshotProvenanceIfNeeded(
  ctx: MutationCtx,
  snapshot: Snapshot,
  identity: Identity,
  budget?: WorkBudget,
): Promise<void> {
  if (hasStoredPublicSourceProvenance(snapshot)) return
  if (identity.origin === 'folder_document') return
  // Never synthesize `publicAccess.hops` on broken/incomplete snapshots;
  // keeping them unkeyed while pinning them in `publicSourceSnapshotIds` ensures
  // `resolveCompletePublicWebLocators` continues to fail closed on them.
  if (!resolveCompletePublicWebLocators(snapshot, identity).ok) return
  chargeWork(budget, 2)
  await backfillSnapshotProvenanceRow(ctx, snapshot)
}

/**
 * Pre-activation enabled-mode migration helper: audits a single unmarked
 * published `sessionContent` row (including unmarked legacy V1 lessons that have
 * neither `candidateDigest` nor `blueprint.sourcePolicy`) and persists either:
 * - `publicSourceAuditStatus: 'web_tracked'` + complete sorted `publicSourceSnapshotIds`
 * - `publicSourceAuditStatus: 'folder_only'` ONLY with positive `folder_only` proof
 * - `publicSourceAuditStatus: 'incomplete_lineage'` when lineage is missing/corrupt
 * Also backfills valid unkeyed web snapshots referenced by the lesson so rollback
 * suppresses every downstream surface pre-drain with exact +0 off-mode parity.
 */
export async function backfillDownstreamSessionContentRow(
  ctx: MutationCtx,
  content: SessionContent,
  budget?: WorkBudget,
): Promise<'backfilled_web' | 'marked_folder_only' | 'marked_incomplete' | 'skipped'> {
  if (content.publicSourceAuditStatus !== undefined) {
    return 'skipped'
  }
  if (content.publicSourceSnapshotIds !== undefined) {
    if (
      content.publicSourceSnapshotIds.length === 0
      || content.publicSourceSnapshotIds.length > MAX_PUBLIC_SOURCE_DEPENDENCIES
    ) {
      await ctx.db.patch(content._id, { publicSourceAuditStatus: 'incomplete_lineage' })
      return 'marked_incomplete'
    }
    for (const snapshotId of content.publicSourceSnapshotIds) {
      chargeWork(budget)
      const snapshot = await ctx.db.get(snapshotId)
      let identity: Identity | null = null
      if (snapshot) {
        chargeWork(budget)
        identity = await ctx.db.get(snapshot.sourceIdentityId)
      }
      if (snapshot && identity) {
        await backfillValidWebSnapshotProvenanceIfNeeded(ctx, snapshot, identity, budget)
      }
    }
    await ctx.db.patch(content._id, { publicSourceAuditStatus: 'web_tracked' })
    return 'backfilled_web'
  }

  let blueprint: BlueprintRevision | null = null
  if (content.blueprintRevisionId) {
    chargeWork(budget)
    blueprint = await ctx.db.get(content.blueprintRevisionId)
  }
  let learningVoidId = blueprint?.learningVoidId ?? content.pilotSpaceId
  if (!blueprint || !learningVoidId) {
    let planId = content.studyPlanRevisionId
    if (!planId) {
      chargeWork(budget)
      planId = (await ctx.db.get(content.studySessionId))?.studyPlanRevisionId
    }
    let plan: Doc<'studyPlanRevisions'> | null = null
    if (planId) {
      chargeWork(budget)
      plan = await ctx.db.get(planId)
    }
    if (!learningVoidId && plan) {
      learningVoidId = plan.learningVoidId
    }
    if (!blueprint && plan?.blueprintRevisionId) {
      chargeWork(budget)
      blueprint = await ctx.db.get(plan.blueprintRevisionId)
      if (!learningVoidId && blueprint) {
        learningVoidId = blueprint.learningVoidId
      }
    }
  }

  if (blueprint?.sourcePolicy === 'folder_only') {
    await ctx.db.patch(content._id, { publicSourceAuditStatus: 'folder_only' })
    return 'marked_folder_only'
  }
  if (!learningVoidId) {
    await ctx.db.patch(content._id, { publicSourceAuditStatus: 'incomplete_lineage' })
    return 'marked_incomplete'
  }

  const lineage = await reconstructLegacyContentGenerationDependencies(
    ctx,
    content.userId,
    content,
    learningVoidId,
    budget,
  )

  const collected = new Map<string, Id<'learnSourceSnapshots'>>()
  let overflow = false
  const addCollected = (snapshotId: Id<'learnSourceSnapshots'>) => {
    const key = String(snapshotId)
    if (!collected.has(key)) {
      if (collected.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) {
        overflow = true
        return
      }
      collected.set(key, snapshotId)
    }
  }
  if (lineage.kind === 'established') {
    for (const snapshotId of lineage.snapshotIds) {
      addCollected(snapshotId)
    }
  }

  chargeWork(budget)
  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', content.userId).eq('sessionContentId', content._id))
    .take(MAX_CONTENT_CLAIMS + 1)
  if (claims.length > MAX_CONTENT_CLAIMS) {
    overflow = true
  }
  let missingSupportSnapshot = false
  const excerptSnapshotCache = new Map<string, Id<'learnSourceSnapshots'> | undefined>()
  for (const claim of claims.slice(0, MAX_CONTENT_CLAIMS)) {
    chargeWork(budget)
    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', content.userId).eq('sessionContentClaimId', claim._id))
      .take(MAX_SUPPORTS_PER_CLAIM + 1)
    if (supports.length > MAX_SUPPORTS_PER_CLAIM) {
      overflow = true
      continue
    }
    for (const support of supports) {
      let snapshotId = support.sourceSnapshotId
      if (snapshotId === undefined) {
        const excerptKey = String(support.sourceExcerptId)
        if (excerptSnapshotCache.has(excerptKey)) {
          snapshotId = excerptSnapshotCache.get(excerptKey)
        }
        else {
          chargeWork(budget)
          snapshotId = (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
          excerptSnapshotCache.set(excerptKey, snapshotId)
        }
      }
      if (!snapshotId) {
        missingSupportSnapshot = true
        continue
      }
      addCollected(snapshotId)
    }
  }

  const webSnapshotIds = new Map<string, Id<'learnSourceSnapshots'>>()
  let hasInvalidReference = false
  let allPositiveFolderDocuments = collected.size > 0
  for (const snapshotId of collected.values()) {
    chargeWork(budget)
    const snapshot = await ctx.db.get(snapshotId)
    let identity: Identity | null = null
    if (snapshot) {
      chargeWork(budget)
      identity = await ctx.db.get(snapshot.sourceIdentityId)
    }
    if (
      !snapshot
      || !identity
      || snapshot.userId !== content.userId
      || snapshot.learningVoidId !== learningVoidId
      || identity._id !== snapshot.sourceIdentityId
      || identity.userId !== content.userId
      || identity.learningVoidId !== learningVoidId
    ) {
      hasInvalidReference = true
      allPositiveFolderDocuments = false
      continue
    }
    if (
      (identity.origin === 'folder_document' && snapshot.publicAccess === undefined)
      || await isVerifiedPilotFixtureSnapshot(ctx, snapshot, identity, budget)
    ) {
      continue
    }
    allPositiveFolderDocuments = false
    webSnapshotIds.set(String(snapshot._id), snapshot._id)
    await backfillValidWebSnapshotProvenanceIfNeeded(ctx, snapshot, identity, budget)
  }

  const sortedWebIds = [...webSnapshotIds.values()].sort((a, b) => String(a).localeCompare(String(b)))
  const folderOnlyProved = hasCompleteFolderOnlyInputProof({
    blueprintSourcePolicy: blueprint?.sourcePolicy,
    lineageKind: lineage.kind,
    webSnapshotCount: sortedWebIds.length,
    verifiedSnapshotCount: collected.size,
    allPositiveFolderDocuments,
  })
  if (
    lineage.kind === 'incomplete'
    || overflow
    || missingSupportSnapshot
    || hasInvalidReference
    || (lineage.kind === 'missing_lineage' && !folderOnlyProved)
  ) {
    await ctx.db.patch(content._id, {
      publicSourceAuditStatus: 'incomplete_lineage',
      ...(sortedWebIds.length > 0 ? { publicSourceSnapshotIds: sortedWebIds } : {}),
    })
    return 'marked_incomplete'
  }

  if (sortedWebIds.length > 0) {
    await ctx.db.patch(content._id, {
      publicSourceAuditStatus: 'web_tracked',
      publicSourceSnapshotIds: sortedWebIds,
    })
    return 'backfilled_web'
  }

  if (folderOnlyProved) {
    await ctx.db.patch(content._id, { publicSourceAuditStatus: 'folder_only' })
    return 'marked_folder_only'
  }

  await ctx.db.patch(content._id, { publicSourceAuditStatus: 'incomplete_lineage' })
  return 'marked_incomplete'
}

/**
 * Stamps `publicSourceAuditStatus` onto an unmarked `startStudySession`
 * `learnPlanCommandReceipts` row so pre-upgrade base-written start receipts for
 * web lessons refuse same-key replay after Phase G rollback while ordinary
 * off-mode and migrated `folder_only` replays stay at exact +0 reads.
 */
export async function backfillDownstreamStartReceiptRow(
  ctx: MutationCtx,
  receipt: PlanCommandReceipt,
  budget?: WorkBudget,
): Promise<'web_tracked' | 'not_web' | 'skipped'> {
  if (receipt.publicSourceAuditStatus !== undefined) {
    return 'skipped'
  }
  let parsed: { status?: unknown, sessionContentId?: unknown } | null
  try {
    parsed = JSON.parse(receipt.response) as { status?: unknown, sessionContentId?: unknown }
  }
  catch {
    parsed = null
  }
  if (!parsed || parsed.status !== 'in_progress' || typeof parsed.sessionContentId !== 'string') {
    await ctx.db.patch(receipt._id, { publicSourceAuditStatus: 'not_web' })
    return 'not_web'
  }
  const normalizedContentId = ctx.db.normalizeId('sessionContent', parsed.sessionContentId)
  if (!normalizedContentId) {
    await ctx.db.patch(receipt._id, { publicSourceAuditStatus: 'web_tracked' })
    return 'web_tracked'
  }
  chargeWork(budget)
  let content = await ctx.db.get(normalizedContentId)
  if (content && content.status === 'published' && content.publicSourceAuditStatus === undefined) {
    await backfillDownstreamSessionContentRow(ctx, content, budget)
    chargeWork(budget)
    content = await ctx.db.get(normalizedContentId)
  }
  if (content && content.publicSourceAuditStatus === 'folder_only' && content.publicSourceSnapshotIds === undefined) {
    await ctx.db.patch(receipt._id, { publicSourceAuditStatus: 'not_web' })
    return 'not_web'
  }
  await ctx.db.patch(receipt._id, { publicSourceAuditStatus: 'web_tracked' })
  return 'web_tracked'
}

/**
 * Stamps `publicSourceAuditStatus` onto an unmarked active or retryable
 * (`queued` / `leased` / `running` / `blocked` / `failed`) `learnJobs` row and
 * backfills valid unkeyed web snapshots pinned on generation jobs so rollback
 * dispatch/retry/commit checkpoints stay fail-closed while ordinary off-mode
 * dispatch and retry paths remain at exact +0 reads.
 */
export async function backfillDownstreamJobRow(
  ctx: MutationCtx,
  job: LearnJob,
  budget?: WorkBudget,
): Promise<'web_tracked' | 'not_web' | 'skipped'> {
  if (job.publicSourceAuditStatus !== undefined) {
    return 'skipped'
  }
  if (!PUBLIC_SOURCE_JOB_TYPES.has(job.type)) {
    await ctx.db.patch(job._id, { publicSourceAuditStatus: 'not_web' })
    return 'not_web'
  }

  let blueprint: BlueprintRevision | null = null
  if (job.blueprintRevisionId) {
    chargeWork(budget)
    blueprint = await ctx.db.get(job.blueprintRevisionId)
  }

  if (job.type === 'blueprint_generation') {
    if (blueprint?.sourcePolicy === 'folder_only') {
      await ctx.db.patch(job._id, { publicSourceAuditStatus: 'not_web' })
      return 'not_web'
    }
    await ctx.db.patch(job._id, { publicSourceAuditStatus: 'web_tracked' })
    return 'web_tracked'
  }

  if (job.type === 'mastery_scoring') {
    let session: Doc<'studySessions'> | null = null
    if (job.studySessionId) {
      chargeWork(budget)
      session = await ctx.db.get(job.studySessionId)
    }
    let content: SessionContent | null = null
    if (session?.startedSessionContentId) {
      chargeWork(budget)
      content = await ctx.db.get(session.startedSessionContentId)
    }
    if (content && content.status === 'published' && content.publicSourceAuditStatus === undefined) {
      await backfillDownstreamSessionContentRow(ctx, content, budget)
      chargeWork(budget)
      content = await ctx.db.get(content._id)
    }
    if (
      (content && content.publicSourceAuditStatus === 'folder_only' && content.publicSourceSnapshotIds === undefined)
      || (!content && blueprint?.sourcePolicy === 'folder_only')
    ) {
      await ctx.db.patch(job._id, { publicSourceAuditStatus: 'not_web' })
      return 'not_web'
    }
    await ctx.db.patch(job._id, { publicSourceAuditStatus: 'web_tracked' })
    return 'web_tracked'
  }

  // session_content_generation
  const jobSnapshotIds = new Map<string, Id<'learnSourceSnapshots'>>()
  let jobOverflow = false
  for (const snapshotId of job.dispatchSupportingSourceSnapshotIds ?? []) {
    if (jobSnapshotIds.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) {
      jobOverflow = true
      break
    }
    jobSnapshotIds.set(String(snapshotId), snapshotId)
  }
  if (job.briefSnapshotId !== undefined) {
    chargeWork(budget)
    const brief = await ctx.db.get(job.briefSnapshotId)
    if (!brief || brief.userId !== job.userId || brief.learningVoidId !== job.learningVoidId) {
      jobOverflow = true
    }
    else {
      for (const pin of brief.selectedPins.sourceSnapshotPins) {
        if (jobSnapshotIds.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) {
          jobOverflow = true
          break
        }
        jobSnapshotIds.set(String(pin.sourceSnapshotId), pin.sourceSnapshotId)
      }
      chargeWork(budget)
      const briefDeps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q =>
          q.eq('userId', job.userId).eq('briefSnapshotId', brief._id))
        .take(MAX_PUBLIC_SOURCE_DEPENDENCIES + 1)
      if (briefDeps.length > MAX_PUBLIC_SOURCE_DEPENDENCIES) {
        jobOverflow = true
      }
      for (const dep of briefDeps.slice(0, MAX_PUBLIC_SOURCE_DEPENDENCIES)) {
        if (dep.sourceSnapshotId !== undefined) {
          if (jobSnapshotIds.size >= MAX_PUBLIC_SOURCE_DEPENDENCIES) {
            jobOverflow = true
            break
          }
          jobSnapshotIds.set(String(dep.sourceSnapshotId), dep.sourceSnapshotId)
        }
      }
    }
  }
  const dispatchIds = [...jobSnapshotIds.values()]
  let sawWeb = false
  let allFolder = !jobOverflow && dispatchIds.length > 0
  for (const snapshotId of dispatchIds) {
    chargeWork(budget)
    const snapshot = await ctx.db.get(snapshotId)
    let identity: Identity | null = null
    if (snapshot) {
      chargeWork(budget)
      identity = await ctx.db.get(snapshot.sourceIdentityId)
    }
    if (!snapshot || !identity) {
      allFolder = false
      continue
    }
    if (
      (identity.origin === 'folder_document' && snapshot.publicAccess === undefined)
      || await isVerifiedPilotFixtureSnapshot(ctx, snapshot, identity, budget)
    ) {
      continue
    }
    allFolder = false
    sawWeb = true
    await backfillValidWebSnapshotProvenanceIfNeeded(ctx, snapshot, identity, budget)
  }
  if (!sawWeb && !jobOverflow && (blueprint?.sourcePolicy === 'folder_only' || allFolder)) {
    await ctx.db.patch(job._id, { publicSourceAuditStatus: 'not_web' })
    return 'not_web'
  }
  await ctx.db.patch(job._id, { publicSourceAuditStatus: 'web_tracked' })
  return 'web_tracked'
}

async function probeUnmarkedMigratableJobs(
  ctx: ReadCtx,
  limit: number,
): Promise<{ rows: LearnJob[], hasMore: boolean }> {
  const rows: LearnJob[] = []
  let hasMore = false
  for (const status of MIGRATABLE_JOB_STATUSES) {
    const remaining = limit - rows.length
    if (remaining <= 0) {
      const extra = await ctx.db.query('learnJobs')
        .withIndex('by_status_and_publicSourceAuditStatus', q =>
          q.eq('status', status).eq('publicSourceAuditStatus', undefined))
        .first()
      if (extra !== null) {
        hasMore = true
        break
      }
      continue
    }
    const page = await ctx.db.query('learnJobs')
      .withIndex('by_status_and_publicSourceAuditStatus', q =>
        q.eq('status', status).eq('publicSourceAuditStatus', undefined))
      .take(remaining + 1)
    if (page.length > remaining) {
      hasMore = true
    }
    rows.push(...page.slice(0, remaining))
  }
  return { rows, hasMore }
}

async function hasAnyRemainingUnmarkedDownstreamRow(ctx: ReadCtx): Promise<boolean> {
  const content = await ctx.db.query('sessionContent')
    .withIndex('by_status_and_publicSourceAuditStatus', q =>
      q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
    .first()
  if (content !== null) return true
  const receipt = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_command_and_publicSourceAuditStatus', q =>
      q.eq('command', 'startStudySession').eq('publicSourceAuditStatus', undefined))
    .first()
  if (receipt !== null) return true
  for (const status of MIGRATABLE_JOB_STATUSES) {
    const job = await ctx.db.query('learnJobs')
      .withIndex('by_status_and_publicSourceAuditStatus', q =>
        q.eq('status', status).eq('publicSourceAuditStatus', undefined))
      .first()
    if (job !== null) return true
  }
  return false
}

/**
 * Read-only bounded probe used by enabled-mode Phase G query gates to fail
 * closed whenever more than `PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT` unmarked
 * published lessons, start receipts, or active/retryable jobs remain. Always
 * returns `false` with exact 0 DB reads when `!HAS_PHASE_G_CAPABILITIES`.
 */
export async function hasPendingPhaseGDownstreamBackfillOverflow(ctx: ReadCtx): Promise<boolean> {
  if (!HAS_PHASE_G_CAPABILITIES) return false
  const contentProbe = await ctx.db.query('sessionContent')
    .withIndex('by_status_and_publicSourceAuditStatus', q =>
      q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
    .take(PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT + 1)
  if (contentProbe.length > PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT) return true

  const receiptProbe = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_command_and_publicSourceAuditStatus', q =>
      q.eq('command', 'startStudySession').eq('publicSourceAuditStatus', undefined))
    .take(PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT + 1)
  if (receiptProbe.length > PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT) return true

  const jobProbe = await probeUnmarkedMigratableJobs(ctx, PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT)
  return jobProbe.hasMore
}

/**
 * Enabled-mode Phase G downstream readiness gate: transparently backfills up to
 * `<= 16` unmarked published lessons, start receipts, and active/retryable jobs
 * inline in-transaction, and fails closed if `> 16` remain until
 * `backfillPhaseGDownstreamLessonProvenance` drains. Zero cost when Phase G is off.
 */
export async function ensurePhaseGDownstreamLessonProvenanceBackfilled(
  ctx: MutationCtx,
): Promise<
  | { ok: true, backfilledContent: number, backfilledReceipts: number, backfilledJobs: number }
  | { ok: false, reason: 'downstream_provenance_backfill_required' }
> {
  if (!HAS_PHASE_G_CAPABILITIES) {
    return { ok: true, backfilledContent: 0, backfilledReceipts: 0, backfilledJobs: 0 }
  }
  const contentProbe = await ctx.db.query('sessionContent')
    .withIndex('by_status_and_publicSourceAuditStatus', q =>
      q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
    .take(PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT + 1)
  if (contentProbe.length > PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT) {
    return { ok: false, reason: 'downstream_provenance_backfill_required' }
  }
  const receiptProbe = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_command_and_publicSourceAuditStatus', q =>
      q.eq('command', 'startStudySession').eq('publicSourceAuditStatus', undefined))
    .take(PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT + 1)
  if (receiptProbe.length > PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT) {
    return { ok: false, reason: 'downstream_provenance_backfill_required' }
  }
  const jobProbe = await probeUnmarkedMigratableJobs(ctx, PHASE_G_DOWNSTREAM_INLINE_BACKFILL_LIMIT)
  if (jobProbe.hasMore) {
    return { ok: false, reason: 'downstream_provenance_backfill_required' }
  }

  const budget: WorkBudget = { used: 2 + MIGRATABLE_JOB_STATUSES.length, limit: PHASE_G_DOWNSTREAM_INLINE_MAX_RANGE_OPS }
  let backfilledContent = 0
  for (const content of contentProbe) {
    if (budget.used >= budget.limit) {
      return { ok: false, reason: 'downstream_provenance_backfill_required' }
    }
    const outcome = await backfillDownstreamSessionContentRow(ctx, content, budget)
    if (outcome !== 'skipped') backfilledContent++
  }
  let backfilledReceipts = 0
  for (const receipt of receiptProbe) {
    if (budget.used >= budget.limit) {
      return { ok: false, reason: 'downstream_provenance_backfill_required' }
    }
    const outcome = await backfillDownstreamStartReceiptRow(ctx, receipt, budget)
    if (outcome !== 'skipped') backfilledReceipts++
  }
  let backfilledJobs = 0
  for (const job of jobProbe.rows) {
    if (budget.used >= budget.limit) {
      return { ok: false, reason: 'downstream_provenance_backfill_required' }
    }
    const outcome = await backfillDownstreamJobRow(ctx, job, budget)
    if (outcome !== 'skipped') backfilledJobs++
  }
  return { ok: true, backfilledContent, backfilledReceipts, backfilledJobs }
}

/**
 * Executes a single bounded batch of downstream lesson, start-receipt, and
 * active/retryable-job provenance backfill. Enforces BOTH row batch cap AND a
 * deterministic per-transaction DB query/range work budget (always guaranteeing
 * at least 1 row of progress per step) so dense lessons never approach Convex's
 * 4,096 index-range limit. Idempotent across repeated calls.
 */
export async function runPhaseGDownstreamLessonProvenanceBackfillBatch(
  ctx: MutationCtx,
  batchSize = PHASE_G_DOWNSTREAM_BACKFILL_BATCH_SIZE,
) {
  const clamped = Math.max(1, Math.min(32, Math.floor(batchSize)))
  const budget: WorkBudget = { used: 0, limit: PHASE_G_DOWNSTREAM_BACKFILL_MAX_RANGE_OPS }
  let remaining = clamped
  let processed = 0
  let backfilledWebContent = 0
  let markedFolderOnlyContent = 0
  let markedIncompleteContent = 0
  let backfilledReceipts = 0
  let backfilledJobs = 0
  let hasMore = false
  let stoppedForBudget = false

  if (remaining > 0) {
    chargeWork(budget)
    const contentProbe = await ctx.db.query('sessionContent')
      .withIndex('by_status_and_publicSourceAuditStatus', q =>
        q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
      .take(remaining + 1)
    if (contentProbe.length > remaining) hasMore = true
    const contentPage = contentProbe.slice(0, remaining)
    for (const content of contentPage) {
      if (processed > 0 && budget.used >= budget.limit) {
        hasMore = true
        stoppedForBudget = true
        break
      }
      const outcome = await backfillDownstreamSessionContentRow(ctx, content, budget)
      if (outcome === 'backfilled_web') backfilledWebContent++
      else if (outcome === 'marked_folder_only') markedFolderOnlyContent++
      else if (outcome === 'marked_incomplete') markedIncompleteContent++
      processed++
      remaining--
    }
  }

  if (!stoppedForBudget && remaining > 0) {
    if (processed > 0 && budget.used >= budget.limit) {
      stoppedForBudget = true
    }
    else {
      chargeWork(budget)
      const receiptProbe = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_command_and_publicSourceAuditStatus', q =>
          q.eq('command', 'startStudySession').eq('publicSourceAuditStatus', undefined))
        .take(remaining + 1)
      if (receiptProbe.length > remaining) hasMore = true
      const receiptPage = receiptProbe.slice(0, remaining)
      for (const receipt of receiptPage) {
        if (processed > 0 && budget.used >= budget.limit) {
          hasMore = true
          stoppedForBudget = true
          break
        }
        const outcome = await backfillDownstreamStartReceiptRow(ctx, receipt, budget)
        if (outcome !== 'skipped') backfilledReceipts++
        processed++
        remaining--
      }
    }
  }

  if (!stoppedForBudget && remaining > 0) {
    if (processed > 0 && budget.used >= budget.limit) {
      stoppedForBudget = true
    }
    else {
      chargeWork(budget, MIGRATABLE_JOB_STATUSES.length)
      const jobProbe = await probeUnmarkedMigratableJobs(ctx, remaining)
      if (jobProbe.hasMore) hasMore = true
      for (const job of jobProbe.rows) {
        if (processed > 0 && budget.used >= budget.limit) {
          hasMore = true
          stoppedForBudget = true
          break
        }
        const outcome = await backfillDownstreamJobRow(ctx, job, budget)
        if (outcome !== 'skipped') backfilledJobs++
        processed++
        remaining--
      }
    }
  }

  if (!hasMore && (remaining === 0 || stoppedForBudget)) {
    hasMore = await hasAnyRemainingUnmarkedDownstreamRow(ctx)
  }

  return {
    processed,
    backfilledWebContent,
    markedFolderOnlyContent,
    markedIncompleteContent,
    backfilledReceipts,
    backfilledJobs,
    hasMore,
  }
}
