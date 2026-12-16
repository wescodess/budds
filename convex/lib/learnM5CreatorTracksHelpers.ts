import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority, type Authority } from './learnPhaseGSourceAuthority'
import { privacyDigest } from './learnPrivacyDigest'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import type { LearnM5CreatorTrackOwnerCollection } from './learnV2PersonalExportCollections'
import { LearnAccessError } from '../learnM2DailyLoop'
import { deriveCanonicalRepresentationUrl, deriveCanonicalRightsUrl } from '../../shared/learn-phase-g-discovery'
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
  readonly status: 'active' | 'paused_withdrawn' | 'unenrolled' | 'expired' | 'revoked'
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
    readonly reason:
      | 'paid_commerce_confirmation_required'
      | 'product_not_found'
      | 'product_inactive'
      | 'product_creator_mismatch'
      | 'track_not_paid'
      | 'source_withdrawn_suppressed'
      | 'withdrawal_authority_unavailable'
    readonly detail: string
  }

export type ConfirmCreatorTrackPurchaseEntitlementInternalResult =
  | CreatorTracksDisabledResult
  | CreatorTracksCommerceDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason:
      | 'product_not_found'
      | 'product_inactive'
      | 'product_creator_mismatch'
      | 'amount_currency_mismatch'
      | 'track_not_paid'
      | 'source_withdrawn_suppressed'
      | 'withdrawal_authority_unavailable'
      | 'entitlement_cap_exceeded'
      | 'active_entitlement_conflict'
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
    readonly reason:
      | 'entitlement_not_found'
      | 'invalid_state_transition'
      | 'settlement_cap_exceeded'
      | 'idempotency_key_conflict'
      | 'active_entitlement_conflict'
      | 'entitlement_cap_exceeded'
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

export function normalizeCreatorTrackCanonicalUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  const upgraded = /^http:\/\//iu.test(trimmed) ? `https://${trimmed.slice(7)}` : trimmed
  return normalizeCanonicalSourceUrl(upgraded)
}

export function normalizeUniqueCanonicalUrls(urls: readonly (string | null | undefined)[]): string[] {
  const seen = new Map<string, string>()
  for (const raw of urls) {
    if (!raw || typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      const normalized = normalizeCreatorTrackCanonicalUrl(trimmed)
      if (!seen.has(normalized)) seen.set(normalized, normalized)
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

export async function resolveActiveCreatorUserRowInTx(ctx: ReadCtx, creatorUserId: string): Promise<Doc<'users'> | null> {
  const creatorRow = singleOrThrow(
    await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', creatorUserId)).take(2),
    'creator user',
  )
  if (!creatorRow) return null
  if (await hasAccountDeletionTombstone(ctx, creatorRow.tokenIdentifier)) return null
  return creatorRow
}

export async function ensureOwnerRowMarkedHasM5CreatorTrackRecords(
  ctx: MutationCtx,
  ownerRow: Doc<'users'>,
): Promise<Doc<'users'>> {
  if (ownerRow.hasM5CreatorTrackRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM5CreatorTrackRecords: true })
  }
  return ownerRow
}

export async function markOwnerHasM5CreatorTrackRecords(ctx: MutationCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
  return await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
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

function hasLivePermittedSharedAuthorityWithContent(auth: Authority | null): boolean {
  if (!auth || auth.denied) return false
  if (typeof auth.contentKey !== 'string' || auth.contentKey.trim().length === 0) return false
  const rows = [auth.root, auth.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
  if (rows.length === 0) return false
  let hasContentBackedPermittedRow = false
  for (const r of rows) {
    if (r.rightsStatus !== 'permitted') return false
    if (r.rightsProvenance !== 'link_license' && r.rightsProvenance !== 'html_license') return false
    if (r.license && hasOerContradictionText(r.license)) return false
    if (r.attribution && hasOerContradictionText(r.attribution)) return false
    if (r.contentHash.trim().length > 0) hasContentBackedPermittedRow = true
  }
  return hasContentBackedPermittedRow
}

function hasAnySharedWithdrawalOrRestriction(auth: Authority | null): boolean {
  if (!auth) return false
  if (auth.denied) return true
  const rows = [auth.root, auth.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
  for (const r of rows) {
    if (r.rightsStatus === 'prohibited') return true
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
    const pathUrl = deriveCanonicalRightsUrl(url)
    const reprUrl = deriveCanonicalRepresentationUrl(url)
    const isQueryBearing = Boolean(pathUrl && reprUrl && reprUrl !== pathUrl)
    const pathAuth = await readAuthority(ctx, url)
    const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    const sharedDenied = !pathUrl || !reprUrl || !pathAuth || !reprAuth || hasAnySharedWithdrawalOrRestriction(pathAuth) || hasAnySharedWithdrawalOrRestriction(reprAuth)
    const pathPermitted = hasLivePermittedSharedAuthorityWithContent(pathAuth)
    const reprPermitted = hasLivePermittedSharedAuthorityWithContent(reprAuth)
    const reprRows = [reprAuth?.root, reprAuth?.cache].filter((r): r is Doc<'phaseGSharedPublicSources'> => r !== null && r !== undefined)
    const reprHasInvalidProvenance = reprRows.some(r => r.rightsStatus !== 'permitted' || (r.rightsProvenance !== 'link_license' && r.rightsProvenance !== 'html_license'))
    let snapshotWithdrawn = false

    // Bounded N+1 live snapshot check across all distinct canonical forms (exact URL, bare-path rights URL,
    // and representation URL) using unified `isDownstreamPublicSourceWithdrawn(..., { forceCanonicalCheck: true })`.
    const snapshotCheckUrls = [...new Set([url, pathUrl, reprUrl].filter((candidate): candidate is string => Boolean(candidate)))]
    for (const checkUrl of snapshotCheckUrls) {
      const identities = await ctx.db
        .query('learnSourceIdentities')
        .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', checkUrl))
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
      if (snapshotWithdrawn) break
    }

    const denied = sharedDenied || snapshotWithdrawn
    const hasLivePermittedOerAdmission = !denied
      && !reprHasInvalidProvenance
      && (isQueryBearing ? reprPermitted : (pathPermitted || reprPermitted))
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
    const norm = normalizeCreatorTrackCanonicalUrl(pin.canonicalUrl)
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
      const norm = normalizeCreatorTrackCanonicalUrl(source.canonicalUrl)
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
        const norm = normalizeCreatorTrackCanonicalUrl(source.canonicalUrl)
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

export interface TrackHeldOutScanTarget {
  readonly ownerUserId: string
  readonly trackId: string
}

export const makeTrackHeldOutTargetKey = (ownerUserId: string, trackId: string): string =>
  `${ownerUserId}\u0000${trackId}`

export async function collectTrackHeldOutTextsInTx(
  ctx: ReadCtx,
  targets: readonly TrackHeldOutScanTarget[],
): Promise<{
  readonly overflow: boolean
  readonly heldOutTexts: readonly string[]
  readonly heldOutTextsByTargetKey: ReadonlyMap<string, readonly string[]>
}> {
  const uniqueTargets = new Map<string, TrackHeldOutScanTarget>()
  for (const target of targets) {
    if (!target.ownerUserId || !target.trackId) continue
    const key = makeTrackHeldOutTargetKey(target.ownerUserId, target.trackId)
    if (!uniqueTargets.has(key)) uniqueTargets.set(key, target)
  }

  const allTexts: string[] = []
  const heldOutTextsByTargetKey = new Map<string, readonly string[]>()
  for (const [key, target] of uniqueTargets.entries()) {
    const packages = await ctx.db
      .query('learnM5CreatorTrackAssessments')
      .withIndex('by_userId_and_trackId', q => q.eq('userId', target.ownerUserId).eq('trackId', target.trackId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack + 1)
    if (packages.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack) {
      return { overflow: true, heldOutTexts: [], heldOutTextsByTargetKey: new Map() }
    }
    const targetTexts: string[] = []
    for (const pkg of packages) {
      try {
        const items = parseHeldOutAssessmentItems(pkg.heldOutPromptsJson)
        for (const item of items) {
          targetTexts.push(item.prompt, item.expectedAnswer, ...item.rubricCriteria)
        }
      }
      catch {
        // Fail closed if stored held-out package is corrupted
        return { overflow: true, heldOutTexts: [], heldOutTextsByTargetKey: new Map() }
      }
    }
    heldOutTextsByTargetKey.set(key, targetTexts)
    allTexts.push(...targetTexts)
  }
  return { overflow: false, heldOutTexts: allTexts, heldOutTextsByTargetKey }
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
  const byRevisionId = new Map<string, Doc<'learnM5CreatorTrackRevisions'>>()
  const coveredTrackIds = new Set<string>()
  const visitedTrackIds = new Set<string>([revisionRow.trackId])
  const visitedRevisionIds = new Set<string>([revisionRow.revisionId])
  let missingRequiredParent = false

  // Walk the exact pinned parentRevisionId chain first so forks stay bound to the exact parent revision they forked from.
  let cursorParentRevId = revisionRow.parentRevisionId
  let hops = 0
  while (cursorParentRevId !== null) {
    hops += 1
    if (hops > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAncestorsPerChain) {
      return { overflow: true, overflowReason: 'fork_depth_overflow', ancestorRows: [], missingRequiredParent: false }
    }
    if (visitedRevisionIds.has(cursorParentRevId)) {
      return { overflow: true, overflowReason: 'fork_cycle_detected', ancestorRows: [], missingRequiredParent: false }
    }
    visitedRevisionIds.add(cursorParentRevId)
    const parentRows = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_revisionId', q => q.eq('revisionId', cursorParentRevId!))
      .take(2)
    if (parentRows.length !== 1) {
      missingRequiredParent = true
      break
    }
    const parentDoc = parentRows[0]!
    if (visitedTrackIds.has(parentDoc.trackId)) {
      return { overflow: true, overflowReason: 'fork_cycle_detected', ancestorRows: [], missingRequiredParent: false }
    }
    visitedTrackIds.add(parentDoc.trackId)
    byRevisionId.set(parentDoc.revisionId, parentDoc)
    coveredTrackIds.add(parentDoc.trackId)
    cursorParentRevId = parentDoc.parentRevisionId
  }

  for (const ancestorTrackId of revisionRow.ancestorTrackIds) {
    if (ancestorTrackId === revisionRow.trackId) {
      return { overflow: true, overflowReason: 'fork_cycle_detected', ancestorRows: [], missingRequiredParent: false }
    }
    if (coveredTrackIds.has(ancestorTrackId)) continue
    const latest = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', ancestorTrackId))
      .order('desc')
      .take(1)
    if (latest[0]) {
      byRevisionId.set(latest[0].revisionId, latest[0])
      coveredTrackIds.add(ancestorTrackId)
    }
    else {
      missingRequiredParent = true
    }
  }

  return {
    overflow: false,
    overflowReason: null,
    ancestorRows: [...byRevisionId.values()],
    missingRequiredParent,
  }
}

export interface EvaluatedRevisionLive {
  readonly row: Doc<'learnM5CreatorTrackRevisions'>
  readonly revision: PublishedCreatorTrackRevision | null
  readonly evaluation: TrackAndForkRightsEvaluation | null
  readonly projection: PublicCreatorTrackProjection | null
  readonly scopedHeldOutTexts: readonly string[]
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
  readonly evaluatedByRevisionId: Map<string, EvaluatedRevisionLive>
  readonly evaluatedByTrackId: Map<string, EvaluatedRevisionLive>
}> {
  const emptyOverflow = (
    overflowReason: string | null,
    authorityByUrl: Map<string, LiveCreatorTrackUrlAuthority> = new Map(),
  ) => ({
    overflow: true as const,
    overflowReason,
    authorityByUrl,
    evaluatedByRevisionId: new Map<string, EvaluatedRevisionLive>(),
    evaluatedByTrackId: new Map<string, EvaluatedRevisionLive>(),
  })

  const allRowsByRevisionId = new Map<string, Doc<'learnM5CreatorTrackRevisions'>>()
  const directAncestorsByRevisionId = new Map<string, Doc<'learnM5CreatorTrackRevisions'>[]>()
  const missingParentRevisionIds = new Set<string>()
  const allUrls: string[] = []

  for (const row of revisionRows) {
    allRowsByRevisionId.set(row.revisionId, row)
    allUrls.push(...row.dependencyCanonicalUrls)
    for (const pin of row.sourceAuthorityPins) allUrls.push(pin.canonicalUrl)
    const ancRes = await loadBoundedAncestorRevisionRowsInTx(ctx, row)
    if (ancRes.overflow) {
      return emptyOverflow(ancRes.overflowReason)
    }
    directAncestorsByRevisionId.set(row.revisionId, ancRes.ancestorRows)
    if (ancRes.missingRequiredParent) missingParentRevisionIds.add(row.revisionId)
    for (const anc of ancRes.ancestorRows) {
      allRowsByRevisionId.set(anc.revisionId, anc)
      allUrls.push(...anc.dependencyCanonicalUrls)
      for (const pin of anc.sourceAuthorityPins) allUrls.push(pin.canonicalUrl)
      if (!directAncestorsByRevisionId.has(anc.revisionId)) {
        const ancOwnAncestors = ancRes.ancestorRows.filter(candidate =>
          candidate.revisionId !== anc.revisionId
          && (candidate.revisionId === anc.parentRevisionId || anc.ancestorTrackIds.includes(candidate.trackId)),
        )
        directAncestorsByRevisionId.set(anc.revisionId, ancOwnAncestors)
      }
    }
  }

  const maxEvalNodes = M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan
    + M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEnrollmentsPerOwner
    + M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAncestorsPerChain
    + 16
  if (allRowsByRevisionId.size > maxEvalNodes) {
    return emptyOverflow('fork_tree_cascade_invalid')
  }

  // Scope Learn Standard #20 assessment scans strictly by each revision's (authorUserId, trackId).
  const heldOut = await collectTrackHeldOutTextsInTx(
    ctx,
    [...allRowsByRevisionId.values()].map(r => ({ ownerUserId: r.authorUserId, trackId: r.trackId })),
  )
  if (heldOut.overflow) {
    return emptyOverflow('standard_20_assessment_scan_overflow')
  }

  const scopedHeldOutByRevisionId = new Map<string, readonly string[]>()
  const getScopedHeldOutTexts = (row: Doc<'learnM5CreatorTrackRevisions'>): readonly string[] => {
    const cached = scopedHeldOutByRevisionId.get(row.revisionId)
    if (cached) return cached
    const seenKeys = new Set<string>()
    const texts: string[] = []
    const appendFor = (targetRow: Doc<'learnM5CreatorTrackRevisions'>): void => {
      const k = makeTrackHeldOutTargetKey(targetRow.authorUserId, targetRow.trackId)
      if (seenKeys.has(k)) return
      seenKeys.add(k)
      const list = heldOut.heldOutTextsByTargetKey.get(k)
      if (list) texts.push(...list)
    }
    appendFor(row)
    for (const anc of directAncestorsByRevisionId.get(row.revisionId) ?? []) {
      appendFor(anc)
    }
    scopedHeldOutByRevisionId.set(row.revisionId, texts)
    return texts
  }

  // Parse all revisions using owner-scoped held-out texts and collect embedded URLs so no hidden URL escapes withdrawal checks.
  const parsedByRevisionId = new Map<string, PublishedCreatorTrackRevision>()
  const corruptedRevisionIds = new Set<string>()
  for (const row of allRowsByRevisionId.values()) {
    try {
      const rev = buildRevisionFromRow(row, getScopedHeldOutTexts(row))
      parsedByRevisionId.set(row.revisionId, rev)
      allUrls.push(...extractAllManifestUrls(rev.manifest), ...extractAllForkLineageUrls(rev.forkLineage))
    }
    catch {
      corruptedRevisionIds.add(row.revisionId)
    }
  }

  const liveUrls = await evaluateCanonicalUrlsLiveInTx(ctx, allUrls)
  if (liveUrls.overflow) {
    return emptyOverflow(liveUrls.overflowReason, liveUrls.authorityByUrl)
  }

  // Keep globalWithdrawnUrls strictly to globally denied/withdrawn canonical URLs.
  // Isolate per-row pin drift & missing OER live admission to per-revision suppression (propagated ONLY to that revision's forks).
  const globalWithdrawnUrls = new Set<string>(liveUrls.withdrawnUrls)
  const perRowForcedSuppressed = new Set<string>()
  const perRowExtraWithdrawnUrls = new Map<string, Set<string>>()
  const addPerRowWithdrawnUrl = (revisionId: string, url: string): void => {
    let bucket = perRowExtraWithdrawnUrls.get(revisionId)
    if (!bucket) {
      bucket = new Set<string>()
      perRowExtraWithdrawnUrls.set(revisionId, bucket)
    }
    bucket.add(url)
  }

  for (const row of allRowsByRevisionId.values()) {
    if (row.status === 'suppressed' || missingParentRevisionIds.has(row.revisionId) || corruptedRevisionIds.has(row.revisionId)) {
      perRowForcedSuppressed.add(row.revisionId)
    }
    const drifted = evaluateSourceAuthorityPinsDrift(row.sourceAuthorityPins, liveUrls.authorityByUrl)
    if (drifted.length > 0) {
      perRowForcedSuppressed.add(row.revisionId)
      for (const url of drifted) addPerRowWithdrawnUrl(row.revisionId, url)
    }
    const rev = parsedByRevisionId.get(row.revisionId)
    if (rev) {
      for (const src of rev.manifest.sources) {
        if (src.origin === 'oer_t0') {
          const norm = normalizeCreatorTrackCanonicalUrl(src.canonicalUrl)
          const live = liveUrls.authorityByUrl.get(norm)
          if (!live || live.denied || !live.hasLivePermittedOerAdmission) {
            perRowForcedSuppressed.add(row.revisionId)
            addPerRowWithdrawnUrl(row.revisionId, norm)
          }
        }
      }
      for (const dep of rev.sourceDependencies) {
        if (dep.origin === 'oer_t0') {
          const norm = normalizeCreatorTrackCanonicalUrl(dep.canonicalUrl)
          const live = liveUrls.authorityByUrl.get(norm)
          if (!live || live.denied || !live.hasLivePermittedOerAdmission) {
            perRowForcedSuppressed.add(row.revisionId)
            addPerRowWithdrawnUrl(row.revisionId, norm)
          }
        }
      }
    }
  }

  // Evaluate each revision independently with its own authority (global withdrawals + its own drifted/unadmitted URLs).
  const baseEvalByRevisionId = new Map<string, TrackAndForkRightsEvaluation>()
  const rowAuthorityByRevisionId = new Map<string, CanonicalWithdrawalAuthority>()
  const suppressedRevisionIds = new Set<string>(perRowForcedSuppressed)
  const inheritedSuppressionByRevisionId = new Set<string>()

  for (const row of allRowsByRevisionId.values()) {
    const rev = parsedByRevisionId.get(row.revisionId)
    const extra = perRowExtraWithdrawnUrls.get(row.revisionId)
    const rowWithdrawn = extra && extra.size > 0
      ? [...new Set<string>([...globalWithdrawnUrls, ...extra])]
      : [...globalWithdrawnUrls]
    const rowAuthority: CanonicalWithdrawalAuthority = {
      status: 'complete',
      withdrawnCanonicalUrls: rowWithdrawn,
    }
    rowAuthorityByRevisionId.set(row.revisionId, rowAuthority)
    if (!rev) {
      suppressedRevisionIds.add(row.revisionId)
      continue
    }
    const rowHeldOut = getScopedHeldOutTexts(row)
    const rowScanOptions = rowHeldOut.length > 0 ? { heldOutTexts: rowHeldOut } : undefined
    const baseEval = evaluateTrackAndForkRights(rev, rowAuthority, rowScanOptions)
    baseEvalByRevisionId.set(row.revisionId, baseEval)
    if (baseEval.availability === 'source_withdrawn_suppressed') {
      suppressedRevisionIds.add(row.revisionId)
    }
  }

  // Propagate suppression strictly along exact ancestor revision edges (never across unrelated tracks or clean newer revisions).
  let changed = true
  while (changed) {
    changed = false
    for (const row of allRowsByRevisionId.values()) {
      const ancs = directAncestorsByRevisionId.get(row.revisionId) ?? []
      const hasSuppressedAncestor =
        (row.parentRevisionId !== null && suppressedRevisionIds.has(row.parentRevisionId))
        || ancs.some(anc => suppressedRevisionIds.has(anc.revisionId))
      if (hasSuppressedAncestor) {
        inheritedSuppressionByRevisionId.add(row.revisionId)
        if (!suppressedRevisionIds.has(row.revisionId)) {
          suppressedRevisionIds.add(row.revisionId)
          changed = true
        }
      }
    }
  }

  const evaluatedByRevisionId = new Map<string, EvaluatedRevisionLive>()
  const evaluatedByTrackId = new Map<string, EvaluatedRevisionLive>()
  for (const row of revisionRows) {
    const rowHeldOut = getScopedHeldOutTexts(row)
    const rev = parsedByRevisionId.get(row.revisionId) ?? null
    let result: EvaluatedRevisionLive
    if (!rev) {
      result = {
        row,
        revision: null,
        evaluation: null,
        projection: null,
        scopedHeldOutTexts: rowHeldOut,
        available: false,
        suppressed: true,
        unavailableOverflow: false,
        withdrawnCount: 1,
        inheritedWithdrawalTriggered: row.forkDepth > 0,
      }
    }
    else {
      const rowAuthority = rowAuthorityByRevisionId.get(row.revisionId) ?? { status: 'complete', withdrawnCanonicalUrls: [...globalWithdrawnUrls] }
      const rowScanOptions = rowHeldOut.length > 0 ? { heldOutTexts: rowHeldOut } : undefined
      const baseEval = baseEvalByRevisionId.get(row.revisionId) ?? evaluateTrackAndForkRights(rev, rowAuthority, rowScanOptions)
      const isSuppressed = suppressedRevisionIds.has(row.revisionId) || baseEval.availability === 'source_withdrawn_suppressed'
      const inheritedTriggered = baseEval.inheritedWithdrawalTriggered || inheritedSuppressionByRevisionId.has(row.revisionId)

      const effectiveRev: PublishedCreatorTrackRevision = isSuppressed && rev.status !== 'suppressed'
        ? { ...rev, status: 'suppressed', suppressedReason: 'source_withdrawn' }
        : rev
      const rawProjection = projectPublicCreatorTrack(effectiveRev, { withdrawalAuthority: rowAuthority, scanOptions: rowScanOptions })
      const projection: PublicCreatorTrackProjection = isSuppressed && inheritedTriggered && !rawProjection.inheritedWithdrawalTriggered
        ? Object.freeze({
            ...rawProjection,
            inheritedWithdrawalTriggered: true,
            suppressedSourceCount: Math.max(1, rawProjection.suppressedSourceCount, baseEval.totalWithdrawnCount),
          })
        : rawProjection

      const finalSuppressed = isSuppressed || projection.availability === 'source_withdrawn_suppressed'
      const available = !finalSuppressed && projection.availability === 'available'
      result = {
        row,
        revision: available ? rev : null,
        evaluation: baseEval,
        projection,
        scopedHeldOutTexts: rowHeldOut,
        available,
        suppressed: finalSuppressed,
        unavailableOverflow: projection.availability === 'withdrawal_authority_unavailable',
        withdrawnCount: finalSuppressed ? Math.max(1, baseEval.totalWithdrawnCount, projection.suppressedSourceCount) : 0,
        inheritedWithdrawalTriggered: inheritedTriggered,
      }
    }
    evaluatedByRevisionId.set(row.revisionId, result)
    if (!evaluatedByTrackId.has(row.trackId) || row.isLatest) {
      evaluatedByTrackId.set(row.trackId, result)
    }
  }

  return {
    overflow: false,
    overflowReason: null,
    authorityByUrl: liveUrls.authorityByUrl,
    evaluatedByRevisionId,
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
    else {
      const parentByRev = await ctx.db
        .query('learnM5CreatorTrackRevisions')
        .withIndex('by_revisionId', q => q.eq('revisionId', draft.forkLineage!.parentRevisionId))
        .take(2)
      if (parentByRev.length === 1) ancestorRows.push(parentByRev[0]!)
      else missingAncestor = true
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
    for (const ev of ancEval.evaluatedByRevisionId.values()) {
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

export interface EffectiveTrackEntitlementResolution {
  readonly bestEntitlement: Doc<'learnM5CreatorTrackEntitlements'> | null
  readonly activeEntitlement: Doc<'learnM5CreatorTrackEntitlements'> | null
  readonly effectiveStatus: 'active' | 'expired' | 'revoked' | 'pending' | 'missing'
}

export function isEntitlementCurrentlyValidActive(
  row: Pick<Doc<'learnM5CreatorTrackEntitlements'>, 'serverConfirmed' | 'status' | 'refundedAtMs' | 'expiresAtMs'>,
  nowMs: number,
): boolean {
  return row.serverConfirmed === true
    && row.status === 'active'
    && row.refundedAtMs === null
    && (row.expiresAtMs === null || row.expiresAtMs > nowMs)
}

export function isEntitlementExpired(
  row: Pick<Doc<'learnM5CreatorTrackEntitlements'>, 'serverConfirmed' | 'status' | 'refundedAtMs' | 'expiresAtMs'>,
  nowMs: number,
): boolean {
  return row.serverConfirmed === true
    && row.status === 'active'
    && row.refundedAtMs === null
    && row.expiresAtMs !== null
    && row.expiresAtMs <= nowMs
}

export function compareEntitlementPriority(
  a: Doc<'learnM5CreatorTrackEntitlements'>,
  b: Doc<'learnM5CreatorTrackEntitlements'>,
  nowMs: number,
): number {
  const aValid = isEntitlementCurrentlyValidActive(a, nowMs) ? 0 : 1
  const bValid = isEntitlementCurrentlyValidActive(b, nowMs) ? 0 : 1
  if (aValid !== bValid) return aValid - bValid
  return cmpUpdatedDesc(a, b, a.entitlementId, b.entitlementId)
}

export function resolveEffectiveTrackEntitlement(
  entitlements: readonly Doc<'learnM5CreatorTrackEntitlements'>[],
  nowMs: number,
): EffectiveTrackEntitlementResolution {
  if (entitlements.length === 0) {
    return { bestEntitlement: null, activeEntitlement: null, effectiveStatus: 'missing' }
  }
  const sorted = [...entitlements].sort((a, b) => compareEntitlementPriority(a, b, nowMs))
  const best = sorted[0]!
  if (isEntitlementCurrentlyValidActive(best, nowMs)) {
    return { bestEntitlement: best, activeEntitlement: best, effectiveStatus: 'active' }
  }
  if (isEntitlementExpired(best, nowMs)) {
    return { bestEntitlement: best, activeEntitlement: null, effectiveStatus: 'expired' }
  }
  if (best.status === 'pending') {
    return { bestEntitlement: best, activeEntitlement: null, effectiveStatus: 'pending' }
  }
  return { bestEntitlement: best, activeEntitlement: null, effectiveStatus: 'revoked' }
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
    const item = evalRes.evaluatedByRevisionId.get(revRow.revisionId)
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
  const item = evalRes.evaluatedByRevisionId.get(latestRev[0].revisionId)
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

export type AuthoritativeTrackForkLineageResult =
  | { readonly ok: false, readonly overflow: true, readonly reason: string }
  | {
    readonly ok: true
    readonly overflow: false
    readonly priorRevs: Doc<'learnM5CreatorTrackRevisions'>[]
    readonly ownerTrackDrafts: Doc<'learnM5CreatorTrackDrafts'>[]
    readonly lineage: CreatorTrackForkLineage | null
    readonly lineageJson: string | null
    readonly parentRevisionDocId: Id<'learnM5CreatorTrackRevisions'> | undefined
    readonly inheritedSourceCanonicalUrls: string[]
    readonly ancestorTrackIds: string[]
  }

export async function resolveAuthoritativeTrackForkLineageInTx(
  ctx: ReadCtx,
  userId: string,
  trackId: string,
  targetDraft?: Doc<'learnM5CreatorTrackDrafts'> | null,
): Promise<AuthoritativeTrackForkLineageResult> {
  const [priorRevs, ownerTrackDrafts] = await Promise.all([
    ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', trackId))
      .order('desc')
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxTrackRevisionsPerTrack + 1),
    ctx.db
      .query('learnM5CreatorTrackDrafts')
      .withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', trackId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner + 1),
  ])

  if (priorRevs.some(r => r.authorUserId !== userId)) {
    throw new LearnAccessError('Track ID belongs to another creator')
  }
  if (priorRevs.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxTrackRevisionsPerTrack) {
    return { ok: false, overflow: true, reason: 'track_revisions_scan_overflow' }
  }
  if (ownerTrackDrafts.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner) {
    return { ok: false, overflow: true, reason: 'owner_track_drafts_scan_overflow' }
  }

  let authoritativeLineage: CreatorTrackForkLineage | null = null
  let authoritativeLineageJson: string | null = null
  let parentRevisionDocId: Id<'learnM5CreatorTrackRevisions'> | undefined
  const inheritedUrlsPool: string[] = []
  const ancestorTrackIdsPool: string[] = []

  const bindCandidateLineage = (candidate: CreatorTrackForkLineage, sourceLabel: string): void => {
    if (candidate.ancestorTrackIds.includes(trackId)) {
      throw new LearnInputValidationError(`Fork lineage cycle detected in ${sourceLabel} for track "${trackId}"`)
    }
    const canonicalJson = canonicalizeCreatorTrackJson(candidate)
    if (authoritativeLineage === null) {
      authoritativeLineage = candidate
      authoritativeLineageJson = canonicalJson
    }
    else if (authoritativeLineageJson !== canonicalJson) {
      throw new LearnInputValidationError(`Conflicting fork lineage detected across ${sourceLabel} for track "${trackId}"`)
    }
    inheritedUrlsPool.push(...extractAllForkLineageUrls(candidate))
    ancestorTrackIdsPool.push(...candidate.ancestorTrackIds)
  }

  for (const revRow of priorRevs) {
    let rawRev: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(revRow.revisionJson) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rawRev = parsed as Record<string, unknown>
      }
    }
    catch {
      throw new LearnInputValidationError(`Stored prior revision "${revRow.revisionId}" JSON is malformed`)
    }
    const rowDeclaresFork = revRow.parentRevisionId !== null
      || revRow.parentTrackId !== null
      || revRow.forkDepth > 0
      || revRow.ancestorTrackIds.length > 0
      || (rawRev !== null && rawRev.forkLineage !== null && rawRev.forkLineage !== undefined)
    if (rowDeclaresFork) {
      const parsedLineage = creatorTrackForkLineageSchema.safeParse(rawRev?.forkLineage)
      if (!parsedLineage.success) {
        throw new LearnInputValidationError(`Stored prior revision "${revRow.revisionId}" fork lineage could not be validated`)
      }
      const lin = parsedLineage.data
      if (
        lin.parentRevisionId !== revRow.parentRevisionId
        || lin.parentTrackId !== revRow.parentTrackId
        || lin.depth !== revRow.forkDepth
      ) {
        throw new LearnInputValidationError(`Stored prior revision "${revRow.revisionId}" fork lineage metadata mismatch`)
      }
      bindCandidateLineage(lin, 'published revisions')
      if (rawRev && Array.isArray(rawRev.sourceDependencies)) {
        for (const dep of rawRev.sourceDependencies) {
          if (dep && typeof dep === 'object' && 'inheritedFromTrackId' in dep && dep.inheritedFromTrackId !== null && 'canonicalUrl' in dep && typeof dep.canonicalUrl === 'string') {
            inheritedUrlsPool.push(dep.canonicalUrl)
          }
        }
      }
    }
  }

  const allDrafts = new Map<string, Doc<'learnM5CreatorTrackDrafts'>>()
  for (const d of ownerTrackDrafts) allDrafts.set(String(d._id), d)
  if (targetDraft && targetDraft.trackId === trackId && targetDraft.userId === userId) {
    allDrafts.set(String(targetDraft._id), targetDraft)
  }

  for (const draft of allDrafts.values()) {
    inheritedUrlsPool.push(...draft.inheritedSourceCanonicalUrls)
    ancestorTrackIdsPool.push(...draft.ancestorTrackIds)
    const draftHasForkMetadata = draft.forkLineageJson !== null
      || draft.parentRevisionDocId !== undefined
      || draft.ancestorTrackIds.length > 0
      || draft.inheritedSourceCanonicalUrls.length > 0
    if (!draftHasForkMetadata) continue
    if (draft.forkLineageJson === null) {
      if (authoritativeLineage === null) {
        throw new LearnInputValidationError(`Track draft "${draft.draftId}" carries inherited fork metadata without valid forkLineage`)
      }
      continue
    }
    let parsedRaw: unknown
    try {
      parsedRaw = JSON.parse(draft.forkLineageJson)
    }
    catch {
      throw new LearnInputValidationError(`Stored draft "${draft.draftId}" fork lineage JSON is malformed`)
    }
    const parsedLineage = creatorTrackForkLineageSchema.safeParse(parsedRaw)
    if (!parsedLineage.success) {
      throw new LearnInputValidationError(`Stored draft "${draft.draftId}" fork lineage could not be validated`)
    }
    bindCandidateLineage(parsedLineage.data, 'track drafts')
    if (draft.parentRevisionDocId !== undefined) {
      if (parentRevisionDocId === undefined) parentRevisionDocId = draft.parentRevisionDocId
      else if (parentRevisionDocId !== draft.parentRevisionDocId) {
        throw new LearnInputValidationError(`Conflicting parentRevisionDocId across drafts for track "${trackId}"`)
      }
    }
  }

  if (authoritativeLineage !== null) {
    const resolvedLineage: CreatorTrackForkLineage = authoritativeLineage
    if (parentRevisionDocId !== undefined) {
      const parentDoc = await ctx.db.get(parentRevisionDocId)
      if (parentDoc && (parentDoc.revisionId !== resolvedLineage.parentRevisionId || parentDoc.trackId !== resolvedLineage.parentTrackId)) {
        throw new LearnInputValidationError(`Parent revision document mismatch for track "${trackId}"`)
      }
    }
    else {
      const parentByRev = singleOrThrow(
        await ctx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_revisionId', q => q.eq('revisionId', resolvedLineage.parentRevisionId))
          .take(2),
        'parent track revision',
      )
      if (parentByRev) {
        if (parentByRev.trackId !== resolvedLineage.parentTrackId) {
          throw new LearnInputValidationError(`Parent revision track mismatch for track "${trackId}"`)
        }
        parentRevisionDocId = parentByRev._id
      }
    }
  }

  return {
    ok: true,
    overflow: false,
    priorRevs,
    ownerTrackDrafts,
    lineage: authoritativeLineage,
    lineageJson: authoritativeLineageJson,
    parentRevisionDocId,
    inheritedSourceCanonicalUrls: normalizeUniqueCanonicalUrls(inheritedUrlsPool),
    ancestorTrackIds: authoritativeLineage !== null
      ? [...(authoritativeLineage as CreatorTrackForkLineage).ancestorTrackIds]
      : [...new Set(ancestorTrackIdsPool)],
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
