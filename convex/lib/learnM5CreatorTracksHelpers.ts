import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority, type Authority } from './learnPhaseGSourceAuthority'
import { privacyDigest } from './learnPrivacyDigest'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import type { LearnM5CreatorTrackOwnerCollection } from './learnV2PersonalExportCollections'
import { LearnAccessError } from '../learnM2DailyLoop'
import { isSafeMicroLabText } from '../../shared/learn-m4-microlabs'
import {
  CREATOR_TRACK_LIMITS,
  CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  assertCreatorTrackStandard20Clean,
  buildWithdrawnCanonicalUrlIndex,
  canonicalizeCreatorTrackJson,
  creatorTrackDraftSchema,
  creatorTrackForkLineageSchema,
  creatorTrackManifestSchema,
  detectCreatorTrackStandard20Violation,
  evaluateForkTreeWithdrawalCascade,
  evaluateTrackAndForkRights,
  isCanonicalSourceUrlWithdrawn,
  isLearnM5OpenTrackSchemaEnabled,
  isLearnM5PaidCreatorCommerceEnabled,
  isLearnM5TrackForkAndPublishEnabled,
  normalizeCanonicalSourceUrl,
  projectPublicCreatorTrack,
  sha256CreatorTrackHex,
  validatePublishedCreatorTrackRevision,
  verifyCreatorTrackSourceRights,
  type BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  type CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDiscipline,
  type CreatorTrackDraft,
  type CreatorTrackEnrollmentResult,
  type CreatorTrackForkLineage,
  type CreatorTrackManifest,
  type CreatorTrackPurchaseEntitlement,
  type CreatorTrackPurchaseStatus,
  type CreatorTrackRightsVerificationResult,
  type PublicCreatorTrackProjection,
  type PublishedCreatorTrackRevision,
  type TrackAndForkRightsEvaluation,
} from '../../shared/learn-m5-creator-tracks'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'

export { LearnAccessError }
export { drainLearnM5CreatorTracksForAccountDeletion } from './learnM5CreatorTracksDeletion'

export type ReadCtx = QueryCtx | MutationCtx

export const M5_CREATOR_TRACK_BOUNDED_LIMITS = Object.freeze({
  maxCatalogRevisionsScan: 64,
  maxAncestorsPerChain: CREATOR_TRACK_LIMITS.maxForkDepth,
  maxForkTreeScan: 64,
  maxDraftsPerOwner: 32,
  maxEnrollmentsPerOwner: 64,
  maxEntitlementsPerOwner: 64,
  maxAssessmentsPerTrack: 16,
  maxHeldOutItemsPerPackage: 32,
  maxIdentitiesPerUrl: 16,
  maxSnapshotsPerIdentity: 16,
  maxTrackRevisionsPerTrack: 64,
  maxProductsPerOwner: 32,
  maxSettlementsPerEntitlement: 16,
} as const)

export const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/u
export const STABLE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,95}$/u
const HTTP_URL_IN_TEXT_RE = /\bhttps?:\/\/[^\s"'<>)\]]+/giu
const FORBIDDEN_OER_CONTRADICTION_RE = /\b(?:cc[\s-]*by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|non[\s-]?commercial|cc[\s-]*by[\s-]*nd|no[\s-]?derivatives|cc[\s-]*by[\s-]*sa|share[\s-]?alike|gfdl|gnu\s+free\s+documentation\s+license|all\s+rights\s+reserved|openstax|mit\s+ocw|cs50[px]?|no[\s-]*ai|no[\s-]*llm|ai[\s-]+training[\s-]+prohibited)\b/iu
const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u

export interface CreatorTrackSourceAuthorityPin {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number | null
  readonly representationRightsRevision: number | null
}

export interface LiveCreatorTrackUrlAuthority {
  readonly canonicalUrl: string
  readonly pathAuth: Authority | null
  readonly reprAuth: Authority | null
  readonly pathRightsRevision: number
  readonly representationRightsRevision: number
  readonly denied: boolean
  readonly hasLivePermittedOerAdmission: boolean
}

export interface CreatorTrackHeldOutAssessmentItem {
  readonly itemId: string
  readonly prompt: string
  readonly expectedAnswer: string
  readonly rubricCriteria: readonly string[]
}

export interface CreatorTrackIdentityDto {
  readonly displayName: string
  readonly handle: string
  readonly workspaceRef: string
}

// ============================================================================
// Explicit Endpoint Return DTO Types (keeps `convex/_generated/api.d.ts` lean)
// ============================================================================

export interface CreatorTracksDisabledResult {
  readonly ok: false
  readonly enabled: false
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly reason: 'm5_creator_tracks_disabled'
}

export interface CreatorTracksCommerceDisabledResult {
  readonly ok: false
  readonly enabled: false
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly reason: 'm5_paid_creator_commerce_disabled'
}

export interface SuppressedTrackNoticeDto {
  readonly suppressed: true
  readonly trackId: string
  readonly withdrawnSourceCount: number
  readonly inheritedWithdrawalTriggered: boolean
  readonly suppressionTitle: typeof CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE
  readonly suppressionNotice: string
}

export interface DraftWithdrawalStateDto {
  readonly withdrawn: boolean
  readonly totalCount: number
  readonly inheritedTriggered: boolean
  readonly suppressionNotice: string | null
}

export interface OwnerEnrollmentSummaryDto {
  readonly enrollmentId: string
  readonly trackId: string
  readonly revisionId: string
  readonly revisionNumber: number
  readonly pricingModel: 'free' | 'paid'
  readonly status: 'active' | 'paused_withdrawn' | 'unenrolled'
  readonly availability: 'available' | 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable'
  readonly enrolledAtMs: number
}

export interface CreatorTrackStudioState {
  readonly enabled: true
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly schemaVersion: typeof BUDDS_CREATOR_TRACK_SCHEMA_VERSION
  readonly capabilities: {
    readonly openTrackSchema: boolean
    readonly trackForkAndPublish: boolean
    readonly paidCreatorCommerce: boolean
  }
  readonly creatorIdentity: CreatorTrackIdentityDto
  readonly withdrawalAuthority: CanonicalWithdrawalAuthority
  readonly publishedRevisions: PublishedCreatorTrackRevision[]
  readonly catalogProjections: PublicCreatorTrackProjection[]
  readonly suppressedSelectedTrack: SuppressedTrackNoticeDto | null
  readonly activeDraft: CreatorTrackDraft | null
  readonly activeDraftRights: CreatorTrackRightsVerificationResult | null
  readonly activeDraftWithdrawal: DraftWithdrawalStateDto | null
  readonly enrolledTrackIds: string[]
  readonly enrollments: OwnerEnrollmentSummaryDto[]
  readonly purchaseEntitlements: Record<string, CreatorTrackPurchaseEntitlement>
  readonly billingServiceAvailable: boolean
  readonly evaluatedAtMs: number
}

export type CreatorTrackStudioStateResult = CreatorTrackStudioState | null

export interface ListPublishedCreatorTracksResultData {
  readonly enabled: true
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly schemaVersion: typeof BUDDS_CREATOR_TRACK_SCHEMA_VERSION
  readonly withdrawalAuthorityStatus: CanonicalWithdrawalAuthority['status']
  readonly tracks: PublicCreatorTrackProjection[]
  readonly evaluatedAtMs: number
}

export type ListPublishedCreatorTracksResult = ListPublishedCreatorTracksResultData | null

export interface GetPublishedCreatorTrackResultData {
  readonly enabled: true
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly schemaVersion: typeof BUDDS_CREATOR_TRACK_SCHEMA_VERSION
  readonly found: boolean
  readonly projection: PublicCreatorTrackProjection | null
  readonly exportJson: string | null
  readonly evaluatedAtMs: number
}

export type GetPublishedCreatorTrackResult = GetPublishedCreatorTrackResultData | null

export type SaveCreatorTrackDraftResult =
  | CreatorTracksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable' | 'draft_cap_exceeded' | 'standard_20_violation'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly draftDocId: Id<'learnM5CreatorTrackDrafts'>
    readonly draft: CreatorTrackDraft
    readonly rightsVerification: CreatorTrackRightsVerificationResult
    readonly revision: number
  }

export type ForkPublishedCreatorTrackResult =
  | CreatorTracksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'parent_not_found' | 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable' | 'rights_unverified_hold' | 'fork_depth_exceeded' | 'draft_cap_exceeded' | 'track_id_conflict'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly draftDocId: Id<'learnM5CreatorTrackDrafts'>
    readonly parentTrackId: string
    readonly parentRevisionId: string
    readonly draft: CreatorTrackDraft
  }

export type PublishCreatorTrackDraftResult =
  | CreatorTracksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'draft_not_found' | 'rights_unverified_hold' | 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable' | 'standard_20_violation' | 'parent_revision_missing' | 'revision_cap_exceeded'
    readonly detail: string
    readonly heldOutSourceAliases?: readonly string[]
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly revisionDocId: Id<'learnM5CreatorTrackRevisions'>
    readonly revision: PublishedCreatorTrackRevision
    readonly projection: PublicCreatorTrackProjection
  }

export type UpsertPrivateTrackAssessmentPackageResult =
  | CreatorTracksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'track_not_owned' | 'assessment_cap_exceeded'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly assessmentDocId: Id<'learnM5CreatorTrackAssessments'>
    readonly assessmentPackageId: string
    readonly trackId: string
    readonly revisionNumber: number
    readonly status: 'draft' | 'authorized' | 'revoked'
    readonly heldOutItemCount: number
    readonly rubricCommitHash: string
    readonly authorizedAtMs: number | null
  }

export interface OwnerTrackAssessmentPackageDto {
  readonly enabled: true
  readonly policyVersion: typeof LEARN_M5_CREATOR_TRACK_POLICY_VERSION
  readonly assessmentPackageId: string
  readonly trackId: string
  readonly revisionNumber: number
  readonly status: 'draft' | 'authorized' | 'revoked'
  readonly heldOutItemCount: number
  readonly items: readonly CreatorTrackHeldOutAssessmentItem[]
  readonly rubricCommitHash: string
  readonly authorizedAtMs: number | null
  readonly updatedAt: number
}

export type GetOwnerTrackAssessmentPackageResult = OwnerTrackAssessmentPackageDto | null

export type EnrollInPublishedTrackResult =
  | CreatorTracksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'track_not_found' | 'enrollment_cap_exceeded' | CreatorTrackEnrollmentResult['reason']
    readonly enrollment: CreatorTrackEnrollmentResult | null
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly enrollmentDocId: Id<'learnM5CreatorTrackEnrollments'>
    readonly enrollmentId: string
    readonly trackId: string
    readonly revisionId: string
    readonly revisionNumber: number
    readonly enrollment: CreatorTrackEnrollmentResult
    readonly idempotentReplay: boolean
  }

export type ConfigureCreatorTrackProductResult =
  | CreatorTracksDisabledResult
  | CreatorTracksCommerceDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'track_not_owned' | 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable' | 'product_cap_exceeded'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly productDocId: Id<'learnM5CreatorTrackProducts'>
    readonly productId: string
    readonly trackId: string
    readonly currency: 'USD'
    readonly priceCents: number
    readonly status: 'active' | 'paused' | 'archived'
  }

export type RecordCreatorTrackPurchaseEntitlementResult =
  | CreatorTracksDisabledResult
  | CreatorTracksCommerceDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'product_not_found' | 'product_inactive' | 'track_not_paid' | 'source_withdrawn_suppressed' | 'withdrawal_authority_unavailable' | 'entitlement_cap_exceeded'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly entitlementDocId: Id<'learnM5CreatorTrackEntitlements'>
    readonly entitlement: CreatorTrackPurchaseEntitlement
    readonly settlementId: string | null
    readonly idempotentReplay: boolean
  }

export type TransitionCreatorTrackEntitlementResult =
  | CreatorTracksDisabledResult
  | CreatorTracksCommerceDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason: 'entitlement_not_found' | 'invalid_state_transition' | 'settlement_cap_exceeded'
    readonly detail: string
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly entitlement: CreatorTrackPurchaseEntitlement
    readonly settlementId: string | null
    readonly idempotentReplay: boolean
  }

export type CreatorTrackOwnerDoc =
  | Doc<'learnM5CreatorTrackDrafts'>
  | Doc<'learnM5CreatorTrackEnrollments'>
  | Doc<'learnM5CreatorTrackProducts'>
  | Doc<'learnM5CreatorTrackEntitlements'>
  | Doc<'learnM5CreatorTrackSettlements'>

export interface CreatorTrackOwnerExportRow {
  readonly _id: string
  readonly _creationTime: number
  readonly collection: LearnM5CreatorTrackOwnerCollection
  readonly trackId: string
  readonly availability: 'available' | 'source_withdrawn_suppressed'
  readonly contentRedactedForAssessment?: true
  readonly createdAt: number
  readonly updatedAt: number
  readonly [key: string]: unknown
}

// ============================================================================
// Pure Utility & Validation Helpers
// ============================================================================

export const creatorTracksDisabled = (): CreatorTracksDisabledResult => ({
  ok: false,
  enabled: false,
  policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  reason: 'm5_creator_tracks_disabled',
})

export const creatorTracksCommerceDisabled = (): CreatorTracksCommerceDisabledResult => ({
  ok: false,
  enabled: false,
  policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  reason: 'm5_paid_creator_commerce_disabled',
})

export const cmpUpdatedDesc = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string): number =>
  (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)

export const singleOrThrow = <T>(rows: readonly T[], label: string): T | null => {
  if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`)
  return rows[0] ?? null
}

export function assertValidStableId(value: string, label: string): string {
  if (typeof value !== 'string' || !STABLE_ID_RE.test(value) || !isSafeMicroLabText(value)) {
    throw new LearnInputValidationError(`${label} must be a valid stable identifier`)
  }
  return value
}

export function assertValidSlug(value: string, label: string): string {
  if (typeof value !== 'string' || value.length < 2 || value.length > 64 || !STABLE_SLUG_RE.test(value) || !isSafeMicroLabText(value)) {
    throw new LearnInputValidationError(`${label} must be a valid kebab-case slug`)
  }
  return value
}

export function assertValidIdempotencyKey(value: string, label = 'idempotencyKey'): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_RE.test(value) || !isSafeMicroLabText(value)) {
    throw new LearnInputValidationError(`${label} must be a valid deterministic idempotency key`)
  }
  return value
}

export function hasOerContradictionText(text: string): boolean {
  return FORBIDDEN_OER_CONTRADICTION_RE.test(text.replace(/\p{Cf}/gu, ''))
}

export function normalizeUniqueCanonicalUrls(urls: readonly (string | null | undefined)[]): string[] {
  const seen = new Map<string, string>()
  for (const raw of urls) {
    if (!raw || typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      const upgraded = /^http:\/\//iu.test(trimmed) ? `https://${trimmed.slice(7)}` : trimmed
      const normalized = normalizeCanonicalSourceUrl(upgraded)
      const key = normalized.toLowerCase()
      if (!seen.has(key)) seen.set(key, normalized)
    }
    catch {
      // Ignore unparseable non-URL strings during text extraction
    }
  }
  return [...seen.values()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function extractUrlsFromText(text: string | null | undefined): string[] {
  if (!text) return []
  const cleaned = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const out: string[] = []
  for (const match of cleaned.matchAll(HTTP_URL_IN_TEXT_RE)) {
    const cleanedUrl = match[0].replace(/[.,;:!?]+$/u, '')
    if (cleanedUrl) out.push(cleanedUrl)
  }
  return out
}

export function extractAllManifestUrls(manifest: CreatorTrackManifest): string[] {
  const raw: (string | null | undefined)[] = [
    ...extractUrlsFromText(manifest.title),
    ...extractUrlsFromText(manifest.subtitle),
    ...extractUrlsFromText(manifest.summary),
    ...extractUrlsFromText(manifest.creatorDisplayName),
    ...manifest.learningOutcomes.flatMap(extractUrlsFromText),
    ...manifest.milestones.flatMap(ms => [...extractUrlsFromText(ms.title), ...extractUrlsFromText(ms.description)]),
    ...manifest.objectives.flatMap(obj => [...extractUrlsFromText(obj.title), ...extractUrlsFromText(obj.capability)]),
    ...manifest.instructionalMaterials.flatMap(mat => [
      ...extractUrlsFromText(mat.title),
      ...extractUrlsFromText(mat.summary),
      ...extractUrlsFromText(mat.mediaDescription),
    ]),
    ...manifest.sources.flatMap(s => [
      s.canonicalUrl,
      ...extractUrlsFromText(s.title),
      ...extractUrlsFromText(s.creator),
      ...extractUrlsFromText(s.attribution),
      ...extractUrlsFromText(s.origin === 'oer_t0' ? s.publisher : s.originalWorkAuthorization.authorAttestation),
    ]),
    ...manifest.attributionChain.flatMap(a => [
      ...a.sourceCanonicalUrls,
      ...extractUrlsFromText(a.creatorDisplayName),
      ...extractUrlsFromText(a.attributionText),
    ]),
  ]
  return normalizeUniqueCanonicalUrls(raw)
}

export function extractAllForkLineageUrls(forkLineage: CreatorTrackForkLineage | null): string[] {
  if (!forkLineage) return []
  return normalizeUniqueCanonicalUrls([
    ...forkLineage.inheritedSourceDependencies.flatMap(d => [d.canonicalUrl, ...extractUrlsFromText(d.attribution)]),
    ...forkLineage.inheritedTextReferenceUrls,
    ...forkLineage.inheritedAttributionChain.flatMap(a => [
      ...a.sourceCanonicalUrls,
      ...extractUrlsFromText(a.creatorDisplayName),
      ...extractUrlsFromText(a.attributionText),
    ]),
  ])
}

// ============================================================================
// Owner Row & Server-Derived Identity Helpers
// ============================================================================

export async function resolveCreatorOwnerRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = singleOrThrow(
    await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).take(2),
    'owner user',
  )
  if (!ownerRow) throw new LearnAccessError('Owner user record is required for Creator Tracks access')
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new LearnAccessError('Account deletion is active or completed')
  }
  return ownerRow
}

export async function markOwnerHasM5CreatorTrackRecords(ctx: MutationCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
  if (ownerRow.hasM5CreatorTrackRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM5CreatorTrackRecords: true })
  }
  return ownerRow
}

export async function deriveCreatorIdentityFromUserRow(ownerRow: Doc<'users'>): Promise<CreatorTrackIdentityDto> {
  const digest = (await privacyDigest(['m5-creator-track-identity:v1', ownerRow.tokenIdentifier])).replace(/^sha256:/u, '')
  const workspaceRef = `ws-ct-${digest.slice(0, 20)}`
  const rawName = (ownerRow.name ?? '').trim()
  const safeName = rawName.length >= 2 && rawName.length <= 80 && isSafeMicroLabText(rawName) && !EMAIL_RE.test(rawName)
    ? rawName
    : 'Budds Creator'
  const slugBase = safeName
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 24)
  const suffix = digest.slice(0, 8)
  const handleCandidate = slugBase.length >= 2 ? `${slugBase}-${suffix}` : `creator-${suffix}`
  const handle = handleCandidate.slice(0, 40).replace(/-+$/u, '')
  return {
    displayName: safeName,
    handle,
    workspaceRef,
  }
}

export function buildDraftFromRow(row: Doc<'learnM5CreatorTrackDrafts'>): CreatorTrackDraft {
  let rawManifest: unknown
  let rawLineage: unknown
  try {
    rawManifest = JSON.parse(row.manifestJson)
    rawLineage = row.forkLineageJson !== null ? JSON.parse(row.forkLineageJson) : null
  }
  catch {
    throw new LearnInputValidationError('Stored creator track draft JSON is malformed')
  }
  const parsed = creatorTrackDraftSchema.safeParse({
    status: 'draft',
    draftId: row.draftId,
    trackId: row.trackId,
    ownerWorkspaceRef: row.ownerWorkspaceRef,
    privateAuthorNotes: row.privateAuthorNotes,
    basePublishedRevisionNumber: row.basePublishedRevisionNumber,
    forkLineage: rawLineage,
    manifest: rawManifest,
    updatedAtMs: row.updatedAt,
  })
  if (!parsed.success) {
    throw new LearnInputValidationError(`Stored creator track draft failed validation: ${parsed.error.issues[0]?.message ?? 'invalid'}`)
  }
  return parsed.data
}

export function buildRevisionFromRow(
  row: Doc<'learnM5CreatorTrackRevisions'>,
  heldOutTexts?: readonly string[],
): PublishedCreatorTrackRevision {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(row.revisionJson)
  }
  catch {
    throw new LearnInputValidationError('Stored published creator track revision JSON is malformed')
  }
  const rev = validatePublishedCreatorTrackRevision(
    parsedJson,
    heldOutTexts && heldOutTexts.length > 0 ? { heldOutTexts } : undefined,
  )
  if (rev.status !== row.status || rev.canonicalDigest !== row.canonicalDigest || rev.trackId !== row.trackId || rev.revisionId !== row.revisionId) {
    throw new LearnInputValidationError('Stored published creator track revision metadata mismatch')
  }
  return rev
}

// ============================================================================
// Live Canonical Source Admission & Withdrawal Engine (G-01, G-02, G-08)
// ============================================================================

function hasLivePermittedSharedAuthority(auth: Authority | null): boolean {
  if (!auth || auth.denied) return false
  const rows = [auth.root, auth.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
  if (rows.length === 0) return false
  for (const r of rows) {
    if (r.rightsStatus !== 'permitted' || r.rightsWithdrawnAt !== undefined) return false
    if (r.rightsProvenance !== 'link_license' && r.rightsProvenance !== 'html_license') return false
    if (r.license && hasOerContradictionText(r.license)) return false
    if (r.attribution && hasOerContradictionText(r.attribution)) return false
  }
  return true
}

function hasAnySharedWithdrawalOrRestriction(auth: Authority | null): boolean {
  if (!auth) return false
  if (auth.denied) return true
  const rows = [auth.root, auth.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
  for (const r of rows) {
    if (r.rightsStatus === 'prohibited' || r.rightsWithdrawnAt !== undefined) return true
    if (r.rightsProvenance === 'noarchive' || r.rightsProvenance === 'robots_denied') return true
  }
  return false
}

export async function evaluateCanonicalUrlsLiveInTx(
  ctx: ReadCtx,
  urlsInput: readonly (string | null | undefined)[],
): Promise<{
  readonly overflow: boolean
  readonly overflowReason: string | null
  readonly authorityByUrl: Map<string, LiveCreatorTrackUrlAuthority>
  readonly withdrawnUrls: Set<string>
}> {
  const uniqueUrls = normalizeUniqueCanonicalUrls(urlsInput)
  const authorityByUrl = new Map<string, LiveCreatorTrackUrlAuthority>()
  const withdrawnUrls = new Set<string>()

  for (const url of uniqueUrls) {
    const pathAuth = await readAuthority(ctx, url)
    const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    const sharedDenied = !pathAuth || !reprAuth || hasAnySharedWithdrawalOrRestriction(pathAuth) || hasAnySharedWithdrawalOrRestriction(reprAuth)
    const pathPermitted = hasLivePermittedSharedAuthority(pathAuth)
    const reprPermitted = hasLivePermittedSharedAuthority(reprAuth)
    const reprRows = [reprAuth?.root, reprAuth?.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
    const reprHasInvalidProvenance = reprRows.some(r => r.rightsStatus !== 'permitted' || r.rightsWithdrawnAt !== undefined || (r.rightsProvenance !== 'link_license' && r.rightsProvenance !== 'html_license'))
    let snapshotWithdrawn = false

    // Bounded N+1 live snapshot check using unified `isDownstreamPublicSourceWithdrawn(..., { forceCanonicalCheck: true })`.
    const identities = await ctx.db
      .query('learnSourceIdentities')
      .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', url))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxIdentitiesPerUrl + 1)
    if (identities.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxIdentitiesPerUrl) {
      return {
        overflow: true,
        overflowReason: 'source_identities_scan_overflow',
        authorityByUrl,
        withdrawnUrls,
      }
    }
    for (const identity of identities) {
      if (identity.origin === 'folder_document' || hasStoredPilotScope(identity)) continue
      const snapshots = await ctx.db
        .query('learnSourceSnapshots')
        .withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
          q.eq('userId', identity.userId).eq('sourceIdentityId', identity._id))
        .order('desc')
        .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxSnapshotsPerIdentity + 1)
      if (snapshots.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxSnapshotsPerIdentity) {
        return {
          overflow: true,
          overflowReason: 'source_snapshots_scan_overflow',
          authorityByUrl,
          withdrawnUrls,
        }
      }
      for (const snap of snapshots) {
        if (hasStoredPilotScope(snap)) continue
        if (snap.rightsStatus === 'prohibited' || snap.evidencePurgedAt !== undefined) {
          snapshotWithdrawn = true
          break
        }
        if (
          identity.tombstonedAt === undefined
          && (snap.status === 'user_accepted' || snap.effectiveStatus === 'user_accepted' || snap.publicAccess !== undefined)
          && await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true })
        ) {
          snapshotWithdrawn = true
          break
        }
      }
      if (snapshotWithdrawn) break
    }

    const denied = sharedDenied || snapshotWithdrawn
    const hasLivePermittedOerAdmission = !denied && !reprHasInvalidProvenance && (pathPermitted || reprPermitted)
    const entry: LiveCreatorTrackUrlAuthority = {
      canonicalUrl: url,
      pathAuth,
      reprAuth,
      pathRightsRevision: pathAuth?.revision ?? 0,
      representationRightsRevision: reprAuth?.revision ?? 0,
      denied,
      hasLivePermittedOerAdmission,
    }
    authorityByUrl.set(url, entry)
    if (denied) withdrawnUrls.add(url)
  }

  return {
    overflow: false,
    overflowReason: null,
    authorityByUrl,
    withdrawnUrls,
  }
}

export function evaluateSourceAuthorityPinsDrift(
  pins: readonly CreatorTrackSourceAuthorityPin[] | undefined,
  authorityByUrl: ReadonlyMap<string, LiveCreatorTrackUrlAuthority>,
): string[] {
  const drifted: string[] = []
  if (!pins) return drifted
  for (const pin of pins) {
    const norm = normalizeCanonicalSourceUrl(pin.canonicalUrl)
    const live = authorityByUrl.get(norm)
    if (
      !live
      || live.denied
      || pin.pathRightsRevision === null
      || pin.representationRightsRevision === null
      || live.pathRightsRevision !== pin.pathRightsRevision
      || live.representationRightsRevision !== pin.representationRightsRevision
    ) {
      drifted.push(norm)
    }
  }
  return drifted
}

export function buildSourceAuthorityPinsFromLive(
  urls: readonly string[],
  authorityByUrl: ReadonlyMap<string, LiveCreatorTrackUrlAuthority>,
): CreatorTrackSourceAuthorityPin[] {
  return normalizeUniqueCanonicalUrls(urls).map((url) => {
    const live = authorityByUrl.get(url)
    if (!live || live.denied) {
      throw new LearnAccessError(`Cannot pin denied or withdrawn canonical source authority for ${url}`)
    }
    return {
      canonicalUrl: url,
      pathRightsRevision: live.pathRightsRevision,
      representationRightsRevision: live.representationRightsRevision,
    }
  })
}

export function verifyManifestLiveT0Admission(
  manifest: CreatorTrackManifest,
  authorityByUrl: ReadonlyMap<string, LiveCreatorTrackUrlAuthority>,
  withdrawnUrls: ReadonlySet<string>,
): CreatorTrackRightsVerificationResult {
  const base = verifyCreatorTrackSourceRights(manifest)
  const admitted: string[] = []
  const heldOut = new Set<string>(base.heldOutSourceAliases)
  const reasons: string[] = [...base.reasons]
  const withdrawnIdx = buildWithdrawnCanonicalUrlIndex(withdrawnUrls)

  for (const source of manifest.sources) {
    if (heldOut.has(source.sourceAlias)) continue
    if (source.origin === 'oer_t0') {
      const norm = normalizeCanonicalSourceUrl(source.canonicalUrl)
      const live = authorityByUrl.get(norm)
      if (!live || live.denied || isCanonicalSourceUrlWithdrawn(norm, withdrawnIdx)) {
        heldOut.add(source.sourceAlias)
        reasons.push(`Source "${source.sourceAlias}" is canonically withdrawn or denied`)
        continue
      }
      if (!live.hasLivePermittedOerAdmission) {
        heldOut.add(source.sourceAlias)
        reasons.push(`Source "${source.sourceAlias}" lacks live canonical T0 OER rights admission and is held out of T0`)
        continue
      }
      admitted.push(source.sourceAlias)
    }
    else {
      if (source.canonicalUrl !== null) {
        const norm = normalizeCanonicalSourceUrl(source.canonicalUrl)
        const live = authorityByUrl.get(norm)
        if (!live || live.denied || isCanonicalSourceUrlWithdrawn(norm, withdrawnIdx)) {
          heldOut.add(source.sourceAlias)
          reasons.push(`Original work source "${source.sourceAlias}" canonical URL is withdrawn or denied`)
          continue
        }
      }
      admitted.push(source.sourceAlias)
    }
  }

  return Object.freeze({
    t0Eligible: heldOut.size === 0 && reasons.length === 0 && admitted.length > 0,
    admittedT0SourceAliases: Object.freeze(admitted),
    heldOutSourceAliases: Object.freeze([...heldOut]),
    reasons: Object.freeze(reasons),
  })
}

// ============================================================================
// Learn Standard #20 Held-Out Assessment Scanning (Server-Only)
// ============================================================================

export function parseHeldOutAssessmentItems(rawJson: string): readonly CreatorTrackHeldOutAssessmentItem[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    throw new LearnInputValidationError('Held-out assessment package JSON is malformed')
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxHeldOutItemsPerPackage) {
    throw new LearnInputValidationError(`Held-out assessment items must contain 1..${M5_CREATOR_TRACK_BOUNDED_LIMITS.maxHeldOutItemsPerPackage} items`)
  }
  const items: CreatorTrackHeldOutAssessmentItem[] = []
  const seenIds = new Set<string>()
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new LearnInputValidationError('Held-out assessment item must be an object')
    }
    const rec = entry as Record<string, unknown>
    const itemId = assertValidStableId(String(rec.itemId ?? ''), 'assessment itemId')
    if (seenIds.has(itemId)) throw new LearnInputValidationError(`Duplicate assessment itemId "${itemId}"`)
    seenIds.add(itemId)
    const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : ''
    const expectedAnswer = typeof rec.expectedAnswer === 'string' ? rec.expectedAnswer.trim() : ''
    if (prompt.length < 4 || prompt.length > 2_000 || !isSafeMicroLabText(prompt)) {
      throw new LearnInputValidationError(`Invalid assessment prompt for item "${itemId}"`)
    }
    if (expectedAnswer.length < 1 || expectedAnswer.length > 2_000 || !isSafeMicroLabText(expectedAnswer)) {
      throw new LearnInputValidationError(`Invalid assessment expectedAnswer for item "${itemId}"`)
    }
    if (!Array.isArray(rec.rubricCriteria) || rec.rubricCriteria.length === 0 || rec.rubricCriteria.length > 12) {
      throw new LearnInputValidationError(`Assessment item "${itemId}" requires 1..12 rubricCriteria`)
    }
    const rubricCriteria: string[] = []
    for (const c of rec.rubricCriteria) {
      if (typeof c !== 'string' || c.trim().length < 3 || c.trim().length > 500 || !isSafeMicroLabText(c.trim())) {
        throw new LearnInputValidationError(`Invalid rubric criterion in item "${itemId}"`)
      }
      rubricCriteria.push(c.trim())
    }
    items.push({ itemId, prompt, expectedAnswer, rubricCriteria })
  }
  return items
}

export async function collectTrackHeldOutTextsInTx(
  ctx: ReadCtx,
  trackIds: readonly string[],
): Promise<{ readonly overflow: boolean, readonly heldOutTexts: readonly string[] }> {
  const uniqueTrackIds = [...new Set(trackIds.filter(Boolean))]
  const texts: string[] = []
  for (const trackId of uniqueTrackIds) {
    const packages = await ctx.db
      .query('learnM5CreatorTrackAssessments')
      .withIndex('by_trackId', q => q.eq('trackId', trackId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack + 1)
    if (packages.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack) {
      return { overflow: true, heldOutTexts: [] }
    }
    for (const pkg of packages) {
      try {
        const items = parseHeldOutAssessmentItems(pkg.heldOutPromptsJson)
        for (const item of items) {
          texts.push(item.prompt, item.expectedAnswer, ...item.rubricCriteria)
        }
      }
      catch {
        // Fail closed if stored held-out package is corrupted
        return { overflow: true, heldOutTexts: [] }
      }
    }
  }
  return { overflow: false, heldOutTexts: texts }
}

// ============================================================================
// Bounded Ancestor Chain & Live Revision Evaluation
// ============================================================================

export async function loadBoundedAncestorRevisionRowsInTx(
  ctx: ReadCtx,
  revisionRow: Doc<'learnM5CreatorTrackRevisions'>,
): Promise<{
  readonly overflow: boolean
  readonly overflowReason: string | null
  readonly ancestorRows: Doc<'learnM5CreatorTrackRevisions'>[]
  readonly missingRequiredParent: boolean
}> {
  if (revisionRow.ancestorTrackIds.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAncestorsPerChain) {
    return { overflow: true, overflowReason: 'fork_depth_overflow', ancestorRows: [], missingRequiredParent: false }
  }
  const byTrackId = new Map<string, Doc<'learnM5CreatorTrackRevisions'>>()
  let missingRequiredParent = false

  if (revisionRow.parentRevisionId !== null) {
    const parentRows = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_revisionId', q => q.eq('revisionId', revisionRow.parentRevisionId!))
      .take(2)
    if (parentRows.length !== 1) {
      missingRequiredParent = true
    }
    else {
      byTrackId.set(parentRows[0]!.trackId, parentRows[0]!)
    }
  }

  for (const ancestorTrackId of revisionRow.ancestorTrackIds) {
    if (ancestorTrackId === revisionRow.trackId) {
      return { overflow: true, overflowReason: 'fork_cycle_detected', ancestorRows: [], missingRequiredParent: false }
    }
    if (byTrackId.has(ancestorTrackId)) continue
    const latest = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', ancestorTrackId))
      .order('desc')
      .take(1)
    if (latest[0]) byTrackId.set(ancestorTrackId, latest[0])
    else missingRequiredParent = true
  }

  return {
    overflow: false,
    overflowReason: null,
    ancestorRows: [...byTrackId.values()],
    missingRequiredParent,
  }
}

export interface EvaluatedRevisionLive {
  readonly row: Doc<'learnM5CreatorTrackRevisions'>
  readonly revision: PublishedCreatorTrackRevision | null
  readonly evaluation: TrackAndForkRightsEvaluation | null
  readonly projection: PublicCreatorTrackProjection | null
  readonly available: boolean
  readonly suppressed: boolean
  readonly unavailableOverflow: boolean
  readonly withdrawnCount: number
  readonly inheritedWithdrawalTriggered: boolean
}

export async function evaluateRevisionRowsLiveInTx(
  ctx: ReadCtx,
  revisionRows: readonly Doc<'learnM5CreatorTrackRevisions'>[],
): Promise<{
  readonly overflow: boolean
  readonly overflowReason: string | null
  readonly authorityByUrl: Map<string, LiveCreatorTrackUrlAuthority>
  readonly evaluatedByTrackId: Map<string, EvaluatedRevisionLive>
}> {
  const allRowsByKey = new Map<string, Doc<'learnM5CreatorTrackRevisions'>>()
  const missingParentTrackIds = new Set<string>()
  const allTrackIds = new Set<string>()
  const allUrls: string[] = []

  for (const row of revisionRows) {
    allRowsByKey.set(row.revisionId, row)
    allTrackIds.add(row.trackId)
    for (const tid of row.ancestorTrackIds) allTrackIds.add(tid)
    allUrls.push(...row.dependencyCanonicalUrls)
    for (const pin of row.sourceAuthorityPins) allUrls.push(pin.canonicalUrl)
    const ancRes = await loadBoundedAncestorRevisionRowsInTx(ctx, row)
    if (ancRes.overflow) {
      return { overflow: true, overflowReason: ancRes.overflowReason, authorityByUrl: new Map(), evaluatedByTrackId: new Map() }
    }
    if (ancRes.missingRequiredParent) missingParentTrackIds.add(row.trackId)
    for (const anc of ancRes.ancestorRows) {
      allRowsByKey.set(anc.revisionId, anc)
      allTrackIds.add(anc.trackId)
      allUrls.push(...anc.dependencyCanonicalUrls)
      for (const pin of anc.sourceAuthorityPins) allUrls.push(pin.canonicalUrl)
    }
  }

  const heldOut = await collectTrackHeldOutTextsInTx(ctx, [...allTrackIds])
  if (heldOut.overflow) {
    return { overflow: true, overflowReason: 'standard_20_assessment_scan_overflow', authorityByUrl: new Map(), evaluatedByTrackId: new Map() }
  }

  // Parse all revisions and collect every embedded URL too so no URL hidden in text escapes withdrawal checks.
  const parsedByRevisionId = new Map<string, PublishedCreatorTrackRevision>()
  const corruptedRevisionIds = new Set<string>()
  for (const row of allRowsByKey.values()) {
    try {
      const rev = buildRevisionFromRow(row, heldOut.heldOutTexts)
      parsedByRevisionId.set(row.revisionId, rev)
      allUrls.push(...extractAllManifestUrls(rev.manifest), ...extractAllForkLineageUrls(rev.forkLineage))
    }
    catch {
      corruptedRevisionIds.add(row.revisionId)
    }
  }

  const liveUrls = await evaluateCanonicalUrlsLiveInTx(ctx, allUrls)
  if (liveUrls.overflow) {
    return { overflow: true, overflowReason: liveUrls.overflowReason, authorityByUrl: liveUrls.authorityByUrl, evaluatedByTrackId: new Map() }
  }

  // Aggregate withdrawn URLs including per-row pin drift & missing OER live admission.
  const globalWithdrawnUrls = new Set<string>(liveUrls.withdrawnUrls)
  const perRowForcedSuppressed = new Set<string>()
  for (const row of allRowsByKey.values()) {
    if (row.status === 'suppressed' || missingParentTrackIds.has(row.trackId)) {
      perRowForcedSuppressed.add(row.trackId)
    }
    const drifted = evaluateSourceAuthorityPinsDrift(row.sourceAuthorityPins, liveUrls.authorityByUrl)
    for (const url of drifted) globalWithdrawnUrls.add(url)
    const rev = parsedByRevisionId.get(row.revisionId)
    if (rev) {
      for (const src of rev.manifest.sources) {
        if (src.origin === 'oer_t0') {
          const norm = normalizeCanonicalSourceUrl(src.canonicalUrl)
          const live = liveUrls.authorityByUrl.get(norm)
          if (!live || live.denied || !live.hasLivePermittedOerAdmission) {
            globalWithdrawnUrls.add(norm)
          }
        }
      }
      for (const dep of rev.sourceDependencies) {
        if (dep.origin === 'oer_t0') {
          const norm = normalizeCanonicalSourceUrl(dep.canonicalUrl)
          const live = liveUrls.authorityByUrl.get(norm)
          if (!live || live.denied || !live.hasLivePermittedOerAdmission) {
            globalWithdrawnUrls.add(norm)
          }
        }
      }
    }
  }

  const authority: CanonicalWithdrawalAuthority = {
    status: 'complete',
    withdrawnCanonicalUrls: [...globalWithdrawnUrls],
  }

  // Build deduplicated fork-tree revision set (latest/target per trackId) for cascade evaluation.
  const revByTrackIdForCascade = new Map<string, PublishedCreatorTrackRevision>()
  for (const row of allRowsByKey.values()) {
    const rev = parsedByRevisionId.get(row.revisionId)
    if (!rev) continue
    // Prefer explicitly requested target rows over ancestor defaults if same trackId
    if (!revByTrackIdForCascade.has(row.trackId) || revisionRows.some(r => r.revisionId === row.revisionId)) {
      revByTrackIdForCascade.set(row.trackId, rev)
    }
  }

  const scanOptions = heldOut.heldOutTexts.length > 0 ? { heldOutTexts: heldOut.heldOutTexts } : undefined
  let cascadeMap: ReadonlyMap<string, TrackAndForkRightsEvaluation>
  try {
    cascadeMap = evaluateForkTreeWithdrawalCascade([...revByTrackIdForCascade.values()], authority, {
      maxNodes: M5_CREATOR_TRACK_BOUNDED_LIMITS.maxForkTreeScan + M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAncestorsPerChain,
      scanOptions,
    })
  }
  catch {
    return { overflow: true, overflowReason: 'fork_tree_cascade_invalid', authorityByUrl: liveUrls.authorityByUrl, evaluatedByTrackId: new Map() }
  }

  // Also propagate any forced suppression (e.g. missing parent revision or corrupted ancestor) to descendants.
  const suppressedTrackIds = new Set<string>(perRowForcedSuppressed)
  for (const [tid, ev] of cascadeMap.entries()) {
    if (ev.availability === 'source_withdrawn_suppressed') suppressedTrackIds.add(tid)
  }
  for (const row of allRowsByKey.values()) {
    if (corruptedRevisionIds.has(row.revisionId)) suppressedTrackIds.add(row.trackId)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const row of allRowsByKey.values()) {
      if (suppressedTrackIds.has(row.trackId)) continue
      if (
        (row.parentTrackId !== null && suppressedTrackIds.has(row.parentTrackId))
        || row.ancestorTrackIds.some(id => suppressedTrackIds.has(id))
      ) {
        suppressedTrackIds.add(row.trackId)
        changed = true
      }
    }
  }

  const evaluatedByTrackId = new Map<string, EvaluatedRevisionLive>()
  for (const row of revisionRows) {
    const rev = parsedByRevisionId.get(row.revisionId) ?? null
    if (!rev) {
      evaluatedByTrackId.set(row.trackId, {
        row,
        revision: null,
        evaluation: null,
        projection: null,
        available: false,
        suppressed: true,
        unavailableOverflow: false,
        withdrawnCount: 1,
        inheritedWithdrawalTriggered: row.forkDepth > 0,
      })
      continue
    }
    const baseEval = cascadeMap.get(row.trackId) ?? evaluateTrackAndForkRights(rev, authority, scanOptions)
    const forcedSuppressed = suppressedTrackIds.has(row.trackId)
    const isSuppressed = forcedSuppressed || baseEval.availability === 'source_withdrawn_suppressed'
    const inheritedTriggered = baseEval.inheritedWithdrawalTriggered
      || (row.parentTrackId !== null && suppressedTrackIds.has(row.parentTrackId))
      || row.ancestorTrackIds.some(id => suppressedTrackIds.has(id))

    const effectiveRev: PublishedCreatorTrackRevision = isSuppressed && rev.status !== 'suppressed'
      ? { ...rev, status: 'suppressed', suppressedReason: 'source_withdrawn' }
      : rev
    const rawProjection = projectPublicCreatorTrack(effectiveRev, { withdrawalAuthority: authority, scanOptions })
    const projection: PublicCreatorTrackProjection = isSuppressed && inheritedTriggered && !rawProjection.inheritedWithdrawalTriggered
      ? Object.freeze({
          ...rawProjection,
          inheritedWithdrawalTriggered: true,
          suppressedSourceCount: Math.max(1, rawProjection.suppressedSourceCount, baseEval.totalWithdrawnCount),
        })
      : rawProjection

    const finalSuppressed = isSuppressed || projection.availability === 'source_withdrawn_suppressed'
    const available = !finalSuppressed && projection.availability === 'available'
    evaluatedByTrackId.set(row.trackId, {
      row,
      revision: available ? rev : null,
      evaluation: baseEval,
      projection,
      available,
      suppressed: finalSuppressed,
      unavailableOverflow: projection.availability === 'withdrawal_authority_unavailable',
      withdrawnCount: finalSuppressed ? Math.max(1, baseEval.totalWithdrawnCount, projection.suppressedSourceCount) : 0,
      inheritedWithdrawalTriggered: inheritedTriggered,
    })
  }

  return {
    overflow: false,
    overflowReason: null,
    authorityByUrl: liveUrls.authorityByUrl,
    evaluatedByTrackId,
  }
}

export async function evaluateDraftLiveInTx(
  ctx: ReadCtx,
  draftRow: Doc<'learnM5CreatorTrackDrafts'>,
): Promise<{
  readonly overflow: boolean
  readonly overflowReason: string | null
  readonly draft: CreatorTrackDraft | null
  readonly rights: CreatorTrackRightsVerificationResult | null
  readonly withdrawal: DraftWithdrawalStateDto
  readonly authorityByUrl: Map<string, LiveCreatorTrackUrlAuthority>
  readonly withdrawnUrls: Set<string>
}> {
  let draft: CreatorTrackDraft
  try {
    draft = buildDraftFromRow(draftRow)
  }
  catch {
    return {
      overflow: false,
      overflowReason: null,
      draft: null,
      rights: null,
      withdrawal: { withdrawn: true, totalCount: 1, inheritedTriggered: false, suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE },
      authorityByUrl: new Map(),
      withdrawnUrls: new Set(),
    }
  }

  const directUrls = normalizeUniqueCanonicalUrls([...draftRow.directSourceCanonicalUrls, ...extractAllManifestUrls(draft.manifest)])
  const inheritedUrls = normalizeUniqueCanonicalUrls([...draftRow.inheritedSourceCanonicalUrls, ...extractAllForkLineageUrls(draft.forkLineage)])
  const ancestorTrackIds = [...new Set([...draftRow.ancestorTrackIds, ...(draft.forkLineage?.ancestorTrackIds ?? [])])]

  // Check ancestors if this draft is a fork.
  const ancestorRows: Doc<'learnM5CreatorTrackRevisions'>[] = []
  let missingAncestor = false
  if (draft.forkLineage) {
    if (draftRow.parentRevisionDocId) {
      const parentDoc = await ctx.db.get(draftRow.parentRevisionDocId)
      if (!parentDoc) missingAncestor = true
      else ancestorRows.push(parentDoc)
    }
    for (const tid of ancestorTrackIds) {
      if (ancestorRows.some(r => r.trackId === tid)) continue
      const latest = await ctx.db
        .query('learnM5CreatorTrackRevisions')
        .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', tid))
        .order('desc')
        .take(1)
      if (latest[0]) ancestorRows.push(latest[0])
      else missingAncestor = true
    }
  }

  let ancestorSuppressed = missingAncestor
  const ancestorUrls: string[] = []
  if (ancestorRows.length > 0) {
    const ancEval = await evaluateRevisionRowsLiveInTx(ctx, ancestorRows)
    if (ancEval.overflow) {
      return {
        overflow: true,
        overflowReason: ancEval.overflowReason,
        draft: null,
        rights: null,
        withdrawal: { withdrawn: true, totalCount: 1, inheritedTriggered: true, suppressionNotice: CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE },
        authorityByUrl: ancEval.authorityByUrl,
        withdrawnUrls: new Set(),
      }
    }
    for (const ev of ancEval.evaluatedByTrackId.values()) {
      if (!ev.available || ev.suppressed) ancestorSuppressed = true
      ancestorUrls.push(...ev.row.dependencyCanonicalUrls)
    }
  }

  const liveUrls = await evaluateCanonicalUrlsLiveInTx(ctx, [...directUrls, ...inheritedUrls, ...ancestorUrls])
  if (liveUrls.overflow) {
    return {
      overflow: true,
      overflowReason: liveUrls.overflowReason,
      draft: null,
      rights: null,
      withdrawal: { withdrawn: true, totalCount: 1, inheritedTriggered: false, suppressionNotice: CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE },
      authorityByUrl: liveUrls.authorityByUrl,
      withdrawnUrls: liveUrls.withdrawnUrls,
    }
  }

  const driftedPins = evaluateSourceAuthorityPinsDrift(draftRow.sourceAuthorityPins, liveUrls.authorityByUrl)
  for (const url of driftedPins) liveUrls.withdrawnUrls.add(url)

  const idx = buildWithdrawnCanonicalUrlIndex(liveUrls.withdrawnUrls)
  const directHits = directUrls.filter(u => isCanonicalSourceUrlWithdrawn(u, idx))
  const inheritedHits = inheritedUrls.filter(u => isCanonicalSourceUrlWithdrawn(u, idx))
  const totalCount = new Set([...directHits, ...inheritedHits]).size + (ancestorSuppressed && inheritedHits.length === 0 ? 1 : 0)
  const withdrawn = totalCount > 0 || ancestorSuppressed
  const inheritedTriggered = inheritedHits.length > 0 || ancestorSuppressed

  const rights = verifyManifestLiveT0Admission(draft.manifest, liveUrls.authorityByUrl, liveUrls.withdrawnUrls)
  return {
    overflow: false,
    overflowReason: null,
    draft,
    rights,
    withdrawal: {
      withdrawn,
      totalCount,
      inheritedTriggered,
      suppressionNotice: withdrawn ? CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE : null,
    },
    authorityByUrl: liveUrls.authorityByUrl,
    withdrawnUrls: liveUrls.withdrawnUrls,
  }
}

// ============================================================================
// Commerce State Machine Helpers
// ============================================================================

const ALLOWED_ENTITLEMENT_TRANSITIONS: Readonly<Record<CreatorTrackPurchaseStatus, ReadonlySet<CreatorTrackPurchaseStatus>>> = Object.freeze({
  pending: new Set<CreatorTrackPurchaseStatus>(['active', 'cancelled']),
  active: new Set<CreatorTrackPurchaseStatus>(['refunded', 'revoked', 'disputed', 'cancelled']),
  disputed: new Set<CreatorTrackPurchaseStatus>(['active', 'refunded', 'revoked']),
  // Terminal states NEVER resurrect back to active!
  refunded: new Set<CreatorTrackPurchaseStatus>([]),
  revoked: new Set<CreatorTrackPurchaseStatus>([]),
  cancelled: new Set<CreatorTrackPurchaseStatus>([]),
})

export function isEntitlementTransitionAllowed(from: CreatorTrackPurchaseStatus, to: CreatorTrackPurchaseStatus): boolean {
  return ALLOWED_ENTITLEMENT_TRANSITIONS[from]?.has(to) ?? false
}

export function computeCreatorSettlementSplit(grossCents: number): {
  readonly grossCents: number
  readonly platformFeeCents: number
  readonly creatorNetCents: number
} {
  const platformFeeCents = Math.round(grossCents * 0.15)
  return {
    grossCents,
    platformFeeCents,
    creatorNetCents: grossCents - platformFeeCents,
  }
}

export function toEntitlementDto(row: Doc<'learnM5CreatorTrackEntitlements'>): CreatorTrackPurchaseEntitlement {
  return {
    entitlementId: row.entitlementId,
    trackId: row.trackId,
    serverConfirmed: row.serverConfirmed,
    status: row.status,
    confirmedAtMs: row.confirmedAtMs,
    refundedAtMs: row.refundedAtMs,
    expiresAtMs: row.expiresAtMs,
  }
}

// ============================================================================
// Owner Data Export Helpers (Always Active — Incl. Capability Rollback)
// ============================================================================

export async function isCreatorTrackRowSourceWithdrawnForExportInTx(
  ctx: QueryCtx,
  userId: string,
  collection: LearnM5CreatorTrackOwnerCollection,
  row: CreatorTrackOwnerDoc,
): Promise<boolean> {
  if (row.userId !== userId) return true
  if (collection === 'learnM5CreatorTrackDrafts') {
    const draftRes = await evaluateDraftLiveInTx(ctx, row as Doc<'learnM5CreatorTrackDrafts'>)
    return draftRes.overflow || draftRes.withdrawal.withdrawn
  }
  if (collection === 'learnM5CreatorTrackEnrollments') {
    const enr = row as Doc<'learnM5CreatorTrackEnrollments'>
    const revRow = await ctx.db.get(enr.revisionDocId)
    if (!revRow || revRow.trackId !== enr.trackId) return true
    const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [revRow])
    if (evalRes.overflow) return true
    const item = evalRes.evaluatedByTrackId.get(revRow.trackId)
    return !item || !item.available || item.suppressed
  }
  // Products, entitlements, and settlements check latest published revision of `trackId` if published.
  const latestRev = await ctx.db
    .query('learnM5CreatorTrackRevisions')
    .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', row.trackId))
    .order('desc')
    .take(1)
  if (!latestRev[0]) return false
  const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [latestRev[0]])
  if (evalRes.overflow) return true
  const item = evalRes.evaluatedByTrackId.get(row.trackId)
  return !item || !item.available || item.suppressed
}

export function projectLearnM5CreatorTrackRowForOwnerExport(
  collection: LearnM5CreatorTrackOwnerCollection,
  row: CreatorTrackOwnerDoc,
  opts: { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean },
): CreatorTrackOwnerExportRow {
  const base = {
    _id: String(row._id),
    _creationTime: row._creationTime,
    collection,
    trackId: row.trackId,
    availability: opts.sourceWithdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const),
    ...(opts.openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
  const redact = opts.sourceWithdrawn || opts.openAssessmentActive
  if (collection === 'learnM5CreatorTrackDrafts') {
    const r = row as Doc<'learnM5CreatorTrackDrafts'>
    let safeTitle: string | null = null
    if (!redact) {
      try {
        const parsed = creatorTrackManifestSchema.safeParse(JSON.parse(r.manifestJson))
        if (parsed.success && detectCreatorTrackStandard20Violation(parsed.data).length === 0) {
          safeTitle = parsed.data.title
        }
      }
      catch {
        safeTitle = null
      }
    }
    return {
      ...base,
      draftId: r.draftId,
      basePublishedRevisionNumber: r.basePublishedRevisionNumber,
      title: safeTitle,
      isFork: r.forkLineageJson !== null,
      ancestorCount: r.ancestorTrackIds.length,
      revision: r.revision,
    }
  }
  if (collection === 'learnM5CreatorTrackEnrollments') {
    const r = row as Doc<'learnM5CreatorTrackEnrollments'>
    return {
      ...base,
      enrollmentId: r.enrollmentId,
      revisionId: redact ? null : r.revisionId,
      revisionNumber: r.revisionNumber,
      pricingModel: r.pricingModel,
      status: opts.sourceWithdrawn ? 'paused_withdrawn' : r.status,
      enrolledAtMs: r.enrolledAtMs,
    }
  }
  if (collection === 'learnM5CreatorTrackProducts') {
    const r = row as Doc<'learnM5CreatorTrackProducts'>
    return {
      ...base,
      productId: r.productId,
      currency: r.currency,
      priceCents: r.priceCents,
      status: r.status,
    }
  }
  if (collection === 'learnM5CreatorTrackEntitlements') {
    const r = row as Doc<'learnM5CreatorTrackEntitlements'>
    return {
      ...base,
      entitlementId: r.entitlementId,
      productId: r.productId,
      status: r.status,
      serverConfirmed: r.serverConfirmed,
      currency: r.currency,
      priceCents: r.priceCents,
      confirmedAtMs: r.confirmedAtMs,
      refundedAtMs: r.refundedAtMs,
      expiresAtMs: r.expiresAtMs,
      revision: r.revision,
    }
  }
  const r = row as Doc<'learnM5CreatorTrackSettlements'>
  return {
    ...base,
    settlementId: r.settlementId,
    entitlementId: r.entitlementId,
    productId: r.productId,
    entryKind: r.entryKind,
    grossCents: r.grossCents,
    platformFeeCents: r.platformFeeCents,
    creatorNetCents: r.creatorNetCents,
    currency: r.currency,
    status: r.status,
    recordedAtMs: r.recordedAtMs,
  }
}

export function buildCapabilitiesSnapshot(): {
  readonly openTrackSchema: boolean
  readonly trackForkAndPublish: boolean
  readonly paidCreatorCommerce: boolean
} {
  return {
    openTrackSchema: isLearnM5OpenTrackSchemaEnabled(),
    trackForkAndPublish: isLearnM5TrackForkAndPublishEnabled(),
    paidCreatorCommerce: isLearnM5PaidCreatorCommerceEnabled(),
  }
}

export function validateExistingForkLineagePreserved(
  existingLineageJson: string,
  nextManifest: CreatorTrackManifest,
): { readonly ok: true, readonly lineage: CreatorTrackForkLineage } | { readonly ok: false, readonly detail: string } {
  const parsedLineage = creatorTrackForkLineageSchema.safeParse(JSON.parse(existingLineageJson))
  if (!parsedLineage.success) {
    return { ok: false, detail: 'Stored fork lineage could not be validated.' }
  }
  const lineage = parsedLineage.data
  const nextAttrById = new Map(nextManifest.attributionChain.map(a => [a.entryId, a]))
  for (const expected of lineage.inheritedAttributionChain) {
    const actual = nextAttrById.get(expected.entryId)
    if (!actual) {
      return { ok: false, detail: `Fork draft cannot remove immutable inherited attribution entry "${expected.entryId}".` }
    }
    if (canonicalizeCreatorTrackJson(actual) !== canonicalizeCreatorTrackJson(expected)) {
      return { ok: false, detail: `Fork draft cannot mutate immutable inherited attribution entry "${expected.entryId}".` }
    }
  }
  return { ok: true, lineage }
}

export function computeAssessmentRubricCommitHash(
  assessmentPackageId: string,
  trackId: string,
  revisionNumber: number,
  items: readonly CreatorTrackHeldOutAssessmentItem[],
): string {
  return sha256CreatorTrackHex(
    `budds.track.v1:assessment:${canonicalizeCreatorTrackJson({
      assessmentPackageId,
      trackId,
      revisionNumber,
      items,
    })}`,
  )
}

export function matchesCatalogSearchQuery(
  projection: PublicCreatorTrackProjection,
  rawQuery: string | undefined,
): boolean {
  if (!rawQuery || !rawQuery.trim()) return true
  if (projection.availability !== 'available') return false
  const needle = rawQuery.trim().toLowerCase()
  const haystack = [
    projection.title,
    projection.subtitle ?? '',
    projection.summary ?? '',
    projection.creatorDisplayName ?? '',
    projection.creatorHandle ?? '',
    projection.slug,
    ...projection.tags,
  ].join(' ').toLowerCase()
  return haystack.includes(needle)
}

export function assertPublicProjectionClean(
  projection: PublicCreatorTrackProjection,
  heldOutTexts?: readonly string[],
): PublicCreatorTrackProjection {
  assertCreatorTrackStandard20Clean(
    projection,
    'Public creator track projection',
    heldOutTexts && heldOutTexts.length > 0 ? { heldOutTexts } : undefined,
  )
  return projection
}

export function isValidDisciplineValue(value: unknown): value is CreatorTrackDiscipline {
  return typeof value === 'string' && [
    'computer_science',
    'software_engineering',
    'data_and_math',
    'economics',
    'communication_and_reasoning',
    'natural_sciences',
    'humanities_and_design',
  ].includes(value)
}
