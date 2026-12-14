import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  pilotInternalMutation,
  pilotInternalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import {
  assertInternalPilotGenerationAllowed,
  assertStoredOrdinaryScope,
  assertUnloadedPilotRoots,
  hasObservedPilotAuthority,
  observePilotAuthority,
  pilotMarker,
} from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import {
  cacheRevision, canDeliverSource, commitVerifiedPublicAccess, deriveOriginPrefixes, ensurePhaseGProvenanceBackfilled, hasPendingPhaseGProvenanceBackfillOverflow, invalidatePhaseGSharedRowCache, isCanonicalSharedSourceWithdrawn, isFolderlessSourceWithdrawn, isPhaseGMetaKey, isPhaseGSnapshotWithdrawn, latestObservation,
  loadPendingRightsSweeps, originRangeFromPrefix, PHASE_G_BACKFILL_BATCH_SIZE, PHASE_G_PERMIT_BRIDGE_KEY_HASH, PHASE_G_PERMIT_BRIDGE_USER_ID, readAuthority, readLiveFolderlessSourceGrants, readLiveSharedCacheGrants, type RightsSweep, runPhaseGProvenanceBackfillBatch, sourceRepresentationRightsKey, sourceRightsKey, stampActivePreEnablementFetchLeases, type StoredRightsGrant, withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import { invalidateOwnerEvidenceForSweeps } from './lib/learnPhaseGSourceInvalidation'
import {
  ensurePhaseGDownstreamLessonProvenanceBackfilled,
  hasPendingPhaseGDownstreamBackfillOverflow,
  PHASE_G_DOWNSTREAM_INLINE_MAX_RANGE_OPS,
} from './lib/learnPhaseGDownstreamAuthority'
import { getLiveFolder } from './lib/folderAncestry'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { hasLearnV2Access, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { documentMatchesSnapshot } from './lib/learnV2BackingSource'
import { isLiveLearnPlanWork } from './lib/learnV2PlanPins'
import { admitScopedLearnHelpForOwner } from './lib/learnV2HelpAdmission'
import {
  helpAdmissionKey,
  LEARN_HELP_ADMISSION_VERSION,
  LEARN_HELP_LIMITS,
  LEARN_HELP_OPEN_PHASES,
} from './lib/learnV2HelpContract'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { admitLearnV2PublicQuery } from '../server/utils/learn-v2-public-query'
import {
  EXA_QUALIFIED_WORST_CASE_MICRO_USD,
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CLEANUP_BATCH_SIZE,
  LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  LEARN_PHASE_G_LEDGER_POLICY_VERSION,
  LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
  LEARN_PHASE_G_STORAGE_VERSION,
} from '../shared/learn-phase-g-capabilities'
import {
  ALLOWED_T2_TEACHING_USES,
  canonicalizeDiscoveryUrl,
  canonicalizeSharedPublicSourceUrl,
  deriveCanonicalRepresentationUrl,
  deriveCanonicalRightsUrl,
  extractObjectiveGapTerms,
  matchesObjectiveGapRelevance,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
  T2_REQUIRED_LABEL,
  type DiscoveryCandidate,
  type ObjectiveGapSpec,
} from '../shared/learn-phase-g-discovery'

export const PHASE_G_MONTHLY_BUDGET_MICRO_USD = LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD
export const PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD = LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
export { EXA_QUALIFIED_WORST_CASE_MICRO_USD, isCanonicalSharedSourceWithdrawn, isFolderlessSourceWithdrawn }
export const PHASE_G_DELETED_OWNER = '__learn_phase_g_deleted_owner__'
export const PHASE_G_RESERVATION_TTL_MS = 5 * 60 * 1000
export const PHASE_G_DISPATCH_LEASE_MS = 30 * 1000
export const PHASE_G_QUERY_FINGERPRINT_TTL_MS = 24 * 60 * 60 * 1000
export const PHASE_G_SHARED_SOURCE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const PHASE_G_COOLDOWN_REVIEW_CEILING_MS = 60 * 60 * 1000
export const PHASE_G_ROLLOVER_BOUNDARY_WINDOW_MS = 15 * 60 * 1000
export const PHASE_G_DEFAULT_EARLY_ALERT_RATIO = 0.5
export const PHASE_G_DEFAULT_NEAR_CAP_ALERT_RATIO = 0.8
export const PHASE_G_MAX_EXCLUSIVE_INTERVAL_MS = 24 * 60 * 60 * 1000
export const PHASE_G_DEFAULT_PROVIDER_MAX_REQUESTS = 10_000
export const PHASE_G_DEFAULT_PROVIDER_MAX_SPEND_MICRO_USD = PHASE_G_MONTHLY_BUDGET_MICRO_USD
export const PHASE_G_PAID_OWNER_DAILY_LIMIT = 4
export const PHASE_G_PAID_VOID_LIFETIME_LIMIT = 2
export const PHASE_G_PUBLISHER_FETCH_RUN_BUDGET = PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN
export const PHASE_G_WIKIMEDIA_MAX_CONCURRENT = 3
export const PHASE_G_WIKIMEDIA_MAX_RPM = 200
export const PHASE_G_CROSSREF_MAX_CONCURRENT = 3
export const PHASE_G_CROSSREF_MAX_RPS = 3

const EXPIRY_CLEANUP_BATCH = 32
const MAX_EXPIRY_CRON_CONTINUATION_DEPTH = 10
const PHASE_G_MAX_PROVIDER_WINDOW_MONTHS = 13

async function resolvePermitBridgeAnchors(
  ctx: MutationCtx,
  now: number,
): Promise<{ learningVoidId: Id<'learningVoids'>, sourceSnapshotId: Id<'learnSourceSnapshots'> }> {
  // Allocate genuine Convex table IDs and delete the temporary rows in the same
  // atomic transaction so zero persistent rows remain in any ordinary table or
  // phaseGSharedPublicSources while keeping learnSourceFetchLeases strictly additive.
  const tempFolderId = await ctx.db.insert('folders', {
    userId: PHASE_G_PERMIT_BRIDGE_USER_ID,
    name: 'permit-bridge-anchor',
    documentCount: 0,
  })
  const tempVoidId = await ctx.db.insert('learningVoids', {
    userId: PHASE_G_PERMIT_BRIDGE_USER_ID,
    folderId: tempFolderId,
    title: 'permit-bridge-anchor',
    status: 'archived',
    revision: 1,
    createdAt: now,
    updatedAt: now,
  })
  const tempIdentityId = await ctx.db.insert('learnSourceIdentities', {
    userId: PHASE_G_PERMIT_BRIDGE_USER_ID,
    learningVoidId: tempVoidId,
    origin: 'user_url',
    externalKey: PHASE_G_PERMIT_BRIDGE_KEY_HASH,
  })
  const tempSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
    userId: PHASE_G_PERMIT_BRIDGE_USER_ID,
    sourceIdentityId: tempIdentityId,
    learningVoidId: tempVoidId,
    revision: 1,
    status: 'rejected',
    createdAt: now,
  })
  await ctx.db.delete(tempSnapshotId)
  await ctx.db.delete(tempIdentityId)
  await ctx.db.delete(tempVoidId)
  await ctx.db.delete(tempFolderId)
  return { learningVoidId: tempVoidId, sourceSnapshotId: tempSnapshotId }
}

function isLiveDispatchedPublisherPermit(
  reservation: Doc<'phaseGSearchReservations'> | null | undefined,
  now: number,
): reservation is Doc<'phaseGSearchReservations'> {
  return Boolean(
    reservation
    && reservation.provider === 'publisher_safe_fetch'
    && reservation.status === 'dispatched'
    && reservation.dispatchState === 'dispatched'
    && reservation.expiresAt > now,
  )
}

async function upsertPublisherPermitBridge(
  ctx: MutationCtx,
  args: { now: number, expiresAt: number },
) {
  const obs = await latestObservation(ctx)
  const existing = await ctx.db
    .query('learnSourceFetchLeases')
    .withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', PHASE_G_PERMIT_BRIDGE_USER_ID).eq('idempotencyKeyHash', PHASE_G_PERMIT_BRIDGE_KEY_HASH))
    .unique()
  if (existing) {
    let nextExpiresAt = existing.expiresAt > args.now && existing.expiresAt < Number.MAX_SAFE_INTEGER
      ? Math.max(existing.expiresAt, args.expiresAt)
      : args.expiresAt
    if (existing.expiresAt === Number.MAX_SAFE_INTEGER) {
      const latestLive = await ctx.db
        .query('phaseGSearchReservations')
        .withIndex('by_provider_and_status_and_dispatchState_and_expiresAt', q => q
          .eq('provider', 'publisher_safe_fetch')
          .eq('status', 'dispatched')
          .eq('dispatchState', 'dispatched')
          .gt('expiresAt', args.now))
        .order('desc')
        .first()
      nextExpiresAt = Math.max(args.expiresAt, latestLive?.expiresAt ?? args.expiresAt)
    }
    await ctx.db.patch(existing._id, {
      permitBridge: true as const,
      observationVersion: Math.max(existing.observationVersion ?? obs, obs),
      expiresAt: nextExpiresAt,
    })
    return
  }
  const anchors = await resolvePermitBridgeAnchors(ctx, args.now)
  await ctx.db.insert('learnSourceFetchLeases', {
    permitBridge: true as const,
    observationVersion: obs,
    userId: PHASE_G_PERMIT_BRIDGE_USER_ID,
    learningVoidId: anchors.learningVoidId,
    sourceSnapshotId: anchors.sourceSnapshotId,
    idempotencyKeyHash: PHASE_G_PERMIT_BRIDGE_KEY_HASH,
    requestFingerprint: PHASE_G_PERMIT_BRIDGE_KEY_HASH,
    leaseToken: PHASE_G_PERMIT_BRIDGE_KEY_HASH,
    expiresAt: args.expiresAt,
    createdAt: args.now,
  })
}

async function refreshPublisherPermitBridge(
  ctx: MutationCtx,
  excludeReservationId?: Id<'phaseGSearchReservations'>,
  now = Date.now(),
) {
  const bridge = await ctx.db
    .query('learnSourceFetchLeases')
    .withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', PHASE_G_PERMIT_BRIDGE_USER_ID).eq('idempotencyKeyHash', PHASE_G_PERMIT_BRIDGE_KEY_HASH))
    .unique()
  if (!bridge) return
  const latestLive = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_provider_and_status_and_dispatchState_and_expiresAt', q => q
      .eq('provider', 'publisher_safe_fetch')
      .eq('status', 'dispatched')
      .eq('dispatchState', 'dispatched')
      .gt('expiresAt', now))
    .order('desc')
    .take(2)
  const nextLive = latestLive.find(row => row._id !== excludeReservationId)
  if (!nextLive) {
    await ctx.db.delete(bridge._id)
  }
  else if (bridge.expiresAt !== nextLive.expiresAt) {
    await ctx.db.patch(bridge._id, { expiresAt: nextLive.expiresAt })
  }
}
const MAX_CARRYOVER_SCAN = 256
const FAIR_USE_SCAN_CAP = 32
const EXISTING_ACCEPTED_SCAN_LIMIT = 12
const OPEN_ASSESSMENT_SCAN_CAP = 16
const OPEN_ASSESSMENT_FUTURE_PHASE_SCAN_CAP = LEARN_HELP_LIMITS.openOpportunities + 64 + 1
const MAX_VALID_UTC_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
const OBJECTIVES_SCAN_LIMIT = 24
const SHARED_SOURCE_SCAN_LIMIT = 32
const MAX_FOLDERLESS_SOURCES_PER_VOID = 12
const EXCLUSIVE_INTERVAL_SCAN_CAP = 16
const EDITABLE_BLUEPRINT_STATUSES = new Set(['draft', 'source_review', 'map_review'])
const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/u
const HMAC_FINGERPRINT_PATTERN = /^hmac-sha256:[a-f0-9]{64}$/u
const UTC_MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u
const WINDOW_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/u
const ACCOUNT_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u
const PROFILE_VERSION_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u
const CREDENTIAL_REF_PATTERN = /^[A-Za-z0-9._:-]{1,96}$/u
const RECIPIENT_PATTERN = /^[A-Za-z0-9._@:/+-]{2,128}$/u
const OUTCOME_CODE_PATTERN = /^[a-z0-9_]{1,64}$/u
const LEGACY_SEARCH_PROVIDER = 'tavily_free'
const VERIFIED_NO_CHARGE_HTTP_STATUSES = new Set([400, 401, 402, 403])

const DEFAULT_PROVIDER_CREDENTIAL_REF: Readonly<Record<PhaseGProvider, string>> = Object.freeze({
  curated_oer_catalog: 'keyless',
  shared_public_source: 'keyless',
  nominated_url: 'keyless',
  citation_hop: 'keyless',
  open_database_wikimedia: 'keyless',
  open_database_crossref: 'keyless',
  free_web_search: 'keyless',
  web_exa_lite: 'env:EXA_API_KEY',
  publisher_safe_fetch: 'keyless',
})

const DEFAULT_PROVIDER_ENDPOINT_ORIGIN: Readonly<Record<PhaseGProvider, string>> = Object.freeze({
  curated_oer_catalog: 'https://budds.internal',
  shared_public_source: 'https://budds.internal',
  nominated_url: 'https://public-publisher',
  citation_hop: 'https://public-publisher',
  open_database_wikimedia: 'https://en.wikipedia.org',
  open_database_crossref: 'https://api.crossref.org',
  free_web_search: 'https://public-search',
  web_exa_lite: 'https://api.exa.ai',
  publisher_safe_fetch: 'https://public-publisher',
})

export const phaseGProviderValidator = v.union(
  v.literal('curated_oer_catalog'),
  v.literal('shared_public_source'),
  v.literal('nominated_url'),
  v.literal('citation_hop'),
  v.literal('open_database_wikimedia'),
  v.literal('open_database_crossref'),
  v.literal('free_web_search'),
  v.literal('web_exa_lite'),
  v.literal('publisher_safe_fetch'),
)

export const phaseGLaneCounterValidator = v.union(
  v.literal('existing_accepted'),
  v.literal('shared_public_source'),
  v.literal('curated_oer_catalog'),
  v.literal('nominated_url'),
  v.literal('citation_hop'),
  v.literal('open_database_wikimedia'),
  v.literal('open_database_crossref'),
  v.literal('free_web_search'),
  v.literal('web_exa_lite'),
  v.literal('publisher_safe_fetch'),
  v.literal('exhausted_t2_fallback'),
)

export const phaseGTeachingScopeValidator = v.union(
  v.object({
    kind: v.literal('blueprint'),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    objectiveId: v.optional(v.id('learnObjectives')),
  }),
  v.object({
    kind: v.literal('folderless_first_lesson'),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    expectedVoidRevision: v.number(),
  }),
)

export const acceptedSnapshotPinValidator = v.object({
  sourceSnapshotId: v.id('learnSourceSnapshots'),
  expectedRevision: v.number(),
  expectedRecordRevision: v.optional(v.number()),
  expectedContentHash: v.optional(v.string()),
})

export type PhaseGProvider =
  | 'curated_oer_catalog'
  | 'shared_public_source'
  | 'nominated_url'
  | 'citation_hop'
  | 'open_database_wikimedia'
  | 'open_database_crossref'
  | 'free_web_search'
  | 'web_exa_lite'
  | 'publisher_safe_fetch'

export type PhaseGLaneCounterKind =
  | 'existing_accepted'
  | PhaseGProvider
  | 'exhausted_t2_fallback'

export type PhaseGTeachingScope =
  | {
      kind: 'blueprint'
      learningVoidId: Id<'learningVoids'>
      blueprintRevisionId: Id<'learnBlueprintRevisions'>
      expectedVoidRevision: number
      expectedBlueprintRecordRevision: number
      objectiveId?: Id<'learnObjectives'>
    }
  | {
      kind: 'folderless_first_lesson'
      folderlessVoidId: Id<'phaseGFolderlessVoids'>
      expectedVoidRevision: number
    }

export type AcceptedSnapshotPin = {
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  expectedRevision: number
  expectedRecordRevision?: number
  expectedContentHash?: string
}

export const PHASE_G_PROVIDER_MAX_CHARGE_MICRO_USD: Readonly<Record<PhaseGProvider, number>> = Object.freeze({
  curated_oer_catalog: 0,
  shared_public_source: 0,
  nominated_url: 0,
  citation_hop: 0,
  open_database_wikimedia: 0,
  open_database_crossref: 0,
  free_web_search: 0,
  web_exa_lite: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  publisher_safe_fetch: 0,
})

function isLedgerEnabled(): boolean {
  return HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.sharedReservationLedger
}

export function isProviderLaneEnabled(provider: PhaseGProvider): boolean {
  if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) return false
  switch (provider) {
    case 'curated_oer_catalog':
      return LEARN_PHASE_G_CAPABILITIES.curatedOerCatalog
    case 'shared_public_source':
      return LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache
    case 'nominated_url':
      return LEARN_PHASE_G_CAPABILITIES.nominatedUrlDiscovery
    case 'citation_hop':
      return LEARN_PHASE_G_CAPABILITIES.citationHopDiscovery
    case 'open_database_wikimedia':
      return LEARN_PHASE_G_CAPABILITIES.openDatabaseWikimedia
    case 'open_database_crossref':
      return LEARN_PHASE_G_CAPABILITIES.openDatabaseCrossref
    case 'free_web_search':
      return LEARN_PHASE_G_CAPABILITIES.freeWebSearch
    case 'web_exa_lite':
      return LEARN_PHASE_G_CAPABILITIES.paidOverflowExaLite
    case 'publisher_safe_fetch':
      return LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall
  }
}

function isV2PhaseGReservation(reservation: Doc<'phaseGSearchReservations'>): boolean {
  return reservation.providerProfileId !== undefined
    || reservation.providerProfileVersion !== undefined
    || reservation.providerProfileRevision !== undefined
    || reservation.providerCredentialRef !== undefined
    || reservation.providerEndpointOrigin !== undefined
    || reservation.teachingScopeKind !== undefined
    || reservation.plausibleChargeMonthKeys !== undefined
    || reservation.billingAttributionStatus !== undefined
}

function t2FallbackEnvelope(reason: string) {
  return {
    policyVersion: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
    allowLabelledT2Teaching: true as const,
    fallbackTier: 'T2' as const,
    fallbackLabel: T2_REQUIRED_LABEL,
    canAwardMastery: false as const,
    allowedT2Uses: [...ALLOWED_T2_TEACHING_USES],
    reason,
  }
}

function blockedHelpEnvelope(reason: string) {
  return {
    policyVersion: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
    allowLabelledT2Teaching: false as const,
    fallbackTier: 'T2' as const,
    fallbackLabel: T2_REQUIRED_LABEL,
    canAwardMastery: false as const,
    allowedT2Uses: [] as const,
    reason,
  }
}

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

/**
 * A9: Deterministic opaque learner source handle (`cand:...`) derived solely
 * from canonical publisher URL and verified content hash — zero provider names
 * or internal ordinals.
 */
export async function computeOpaquePublicSourceId(
  canonicalUrl: string,
  verifiedContentHash: string,
): Promise<string> {
  const digest = await sha256(`phase-g-source.v1|${canonicalUrl}|${verifiedContentHash.trim().toLowerCase()}`)
  return `cand:${digest.slice(7, 23)}`
}

/**
 * A4: Consistent live owner-pilot scope guard shared across ALL folderless
 * Void paths (`learnPhaseGEmptyKb`, `prepareDiscoveryContext`, reservation,
 * dispatch, and atomic delivery).
 */
export async function assertOrdinaryOwnerScope(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
): Promise<void> {
  if (hasObservedPilotAuthority(ctx, tokenIdentifier)) {
    throw new ConvexError({ code: PILOT_GENERATION_OFF })
  }
  const ownerRow = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
  if (ownerRow) {
    observePilotAuthority(ctx, ownerRow)
    if (
      ownerRow.hasPilotAuthority === true
      || ownerRow.hasRetiringPilot === true
      || ownerRow.pilotLearningVoidId !== undefined
    ) {
      throw new ConvexError({ code: PILOT_GENERATION_OFF })
    }
  }
}

function readPhaseGFingerprintKey(): string {
  const key = (
    process.env.PHASE_G_FINGERPRINT_KEY
    ?? process.env.NUXT_BETTER_AUTH_SECRET
    ?? process.env.BETTER_AUTH_SECRET
    ?? ''
  ).trim()
  if (key.length < 16) {
    throw new Error('Phase G fingerprint key is unconfigured')
  }
  return key
}

export async function computeKeyedQueryFingerprint(args: {
  tokenIdentifier: string
  scopeKey: string
  provider: PhaseGProvider
  normalizedQuery: string
}): Promise<string> {
  const secret = readPhaseGFingerprintKey()
  const encoder = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const payload = `phase-g-query-fp.v1|${args.tokenIdentifier}|${args.scopeKey}|${args.provider}|${args.normalizedQuery.normalize('NFKC').toLowerCase().trim()}`
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(payload)))
  return `hmac-sha256:${[...sig].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function assertHash(value: string, label: string): void {
  if (!HASH_PATTERN.test(value)) throw new Error(`Invalid ${label}`)
}

function assertKeyedQueryFingerprint(value: string): void {
  if (!HMAC_FINGERPRINT_PATTERN.test(value)) throw new Error('Invalid keyed query fingerprint')
}

function derivePublicSearchQueryFromTopicParts(parts: readonly (string | undefined)[]): {
  query: string
  gapTerms: string[]
} {
  const cleanedParts = parts
    .map(part => (typeof part === 'string' ? part.normalize('NFKC').replace(/\s+/gu, ' ').trim() : ''))
    .filter(part => part.length > 0)
  const rawCombined = cleanedParts.join(' ').slice(0, 200).trim()
  if (!rawCombined) {
    throw new Error('Authorized objective or Void topic is empty')
  }
  // M8 / ADR-0011: Strictly fail closed when the privacy screen rejects a
  // learner-editable folderless title/focus or Void fallback — NEVER lowercase
  // and retry to bypass person-name or restricted-payload screening.
  const screened = admitLearnV2PublicQuery(rawCombined)
  const gapTerms = extractObjectiveGapTerms([screened])
  const candidateQuery = gapTerms.length > 0 ? gapTerms.slice(0, 12).join(' ') : screened
  const finalQuery = candidateQuery.length >= 3
    ? admitLearnV2PublicQuery(candidateQuery)
    : admitLearnV2PublicQuery(screened)
  return {
    query: finalQuery,
    gapTerms: gapTerms.length > 0 ? gapTerms : extractObjectiveGapTerms([finalQuery]),
  }
}

function assertSafeNonNegativeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label}`)
}

function assertPositiveRevision(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${label}`)
}

function assertUtcMonthKey(monthKey: string): void {
  if (!UTC_MONTH_PATTERN.test(monthKey)) throw new Error('Invalid UTC product month key')
}

function resolveNowMs(nowMs: number | undefined): number {
  if (nowMs === undefined) return Date.now()
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error('Invalid timestamp')
  }
  return nowMs
}

export function utcMonthKeyFromTimestamp(timestampMs: number): string {
  if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) {
    throw new Error('Invalid timestamp')
  }
  return new Date(timestampMs).toISOString().slice(0, 7)
}

export function utcDayKeyFromTimestamp(timestampMs: number): string {
  if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) {
    throw new Error('Invalid timestamp')
  }
  return new Date(timestampMs).toISOString().slice(0, 10)
}

export function utcMonthStartMs(monthKey: string): number {
  assertUtcMonthKey(monthKey)
  const [year, month] = monthKey.split('-').map(Number)
  return Date.UTC(year!, month! - 1, 1, 0, 0, 0, 0)
}

export function utcMonthEndMs(monthKey: string): number {
  assertUtcMonthKey(monthKey)
  const [year, month] = monthKey.split('-').map(Number)
  return Date.UTC(year!, month!, 1, 0, 0, 0, 0)
}

export function nextUtcMonthKey(monthKey: string): string {
  return utcMonthKeyFromTimestamp(utcMonthEndMs(monthKey))
}

function countSpannedUtcMonths(windowStartsAt: number, windowEndsAt: number, cap: number): number {
  let monthKey = utcMonthKeyFromTimestamp(windowStartsAt)
  let count = 1
  while (count <= cap) {
    const next = nextUtcMonthKey(monthKey)
    if (utcMonthStartMs(next) >= windowEndsAt) break
    count++
    monthKey = next
  }
  return count
}

/**
 * M6 / ADR-0014: Computes every UTC product spend month that could plausibly
 * receive the provider charge for a reservation, independent of whether
 * `providerWindowEndsAt` aligns with or crosses the UTC month boundary.
 */
function computePlausibleChargeMonthKeys(args: {
  productMonthKey: string
  providerWindowEndsAt: number
  dispatchedAt?: number
  settledAt?: number
  existing?: readonly string[]
}): { plausibleChargeMonthKeys: string[], rolloverCarryoverUntilMonthKey: string } {
  const months = new Set<string>([args.productMonthKey])
  for (const existingMonth of args.existing ?? []) {
    if (UTC_MONTH_PATTERN.test(existingMonth) && existingMonth >= args.productMonthKey) {
      months.add(existingMonth)
    }
  }
  let cursorMonth = args.productMonthKey
  for (let step = 1; step < PHASE_G_MAX_PROVIDER_WINDOW_MONTHS; step++) {
    const next = nextUtcMonthKey(cursorMonth)
    if (utcMonthStartMs(next) < args.providerWindowEndsAt) {
      months.add(next)
      cursorMonth = next
    }
    else {
      break
    }
  }
  const monthEnd = utcMonthEndMs(args.productMonthKey)
  const nextMonth = nextUtcMonthKey(args.productMonthKey)
  if (args.dispatchedAt !== undefined) {
    const dispatchMonth = utcMonthKeyFromTimestamp(args.dispatchedAt)
    if (dispatchMonth >= args.productMonthKey) months.add(dispatchMonth)
    if (args.dispatchedAt >= monthEnd - PHASE_G_ROLLOVER_BOUNDARY_WINDOW_MS) {
      months.add(nextMonth)
    }
  }
  if (args.settledAt !== undefined) {
    const settleMonth = utcMonthKeyFromTimestamp(args.settledAt)
    if (settleMonth >= args.productMonthKey) months.add(settleMonth)
    if (args.settledAt >= monthEnd - PHASE_G_ROLLOVER_BOUNDARY_WINDOW_MS) {
      months.add(nextMonth)
    }
  }
  const sorted = [...months].sort()
  return {
    plausibleChargeMonthKeys: sorted,
    rolloverCarryoverUntilMonthKey: sorted[sorted.length - 1]!,
  }
}

function isBudgetPeriodCorrupt(period: Doc<'phaseGSearchBudgetPeriods'>): boolean {
  return (
    period.storageVersion !== LEARN_PHASE_G_STORAGE_VERSION
    || !UTC_MONTH_PATTERN.test(period.productMonthKey)
    || !Number.isSafeInteger(period.ceilingMicroUsd)
    || period.ceilingMicroUsd <= 0
    || !Number.isSafeInteger(period.reservedMicroUsd)
    || period.reservedMicroUsd < 0
    || !Number.isSafeInteger(period.consumedMicroUsd)
    || period.consumedMicroUsd < 0
    || !Number.isSafeInteger(period.unresolvedHoldCount)
    || period.unresolvedHoldCount < 0
    || period.reservedMicroUsd + period.consumedMicroUsd > period.ceilingMicroUsd
    || !Number.isSafeInteger(period.revision)
    || period.revision < 1
  )
}

function isProviderWindowCorrupt(windowDoc: Doc<'phaseGSearchProviderWindows'>): boolean {
  return (
    windowDoc.storageVersion !== LEARN_PHASE_G_STORAGE_VERSION
    || !WINDOW_KEY_PATTERN.test(windowDoc.providerWindowKey)
    || !ACCOUNT_KEY_PATTERN.test(windowDoc.providerAccountKey)
    || !Number.isSafeInteger(windowDoc.maxRequests)
    || windowDoc.maxRequests <= 0
    || !Number.isSafeInteger(windowDoc.maxSpendMicroUsd)
    || windowDoc.maxSpendMicroUsd < 0
    || !Number.isSafeInteger(windowDoc.reservedRequests)
    || windowDoc.reservedRequests < 0
    || !Number.isSafeInteger(windowDoc.consumedRequests)
    || windowDoc.consumedRequests < 0
    || windowDoc.reservedRequests + windowDoc.consumedRequests > windowDoc.maxRequests
    || !Number.isSafeInteger(windowDoc.reservedMicroUsd)
    || windowDoc.reservedMicroUsd < 0
    || !Number.isSafeInteger(windowDoc.consumedMicroUsd)
    || windowDoc.consumedMicroUsd < 0
    || windowDoc.reservedMicroUsd + windowDoc.consumedMicroUsd > windowDoc.maxSpendMicroUsd
    || !Number.isSafeInteger(windowDoc.unresolvedHoldCount)
    || windowDoc.unresolvedHoldCount < 0
    || !Number.isSafeInteger(windowDoc.revision)
    || windowDoc.revision < 1
  )
}

async function getOrCreateBudgetPeriod(
  ctx: MutationCtx,
  productMonthKey: string,
  now: number,
): Promise<Doc<'phaseGSearchBudgetPeriods'>> {
  assertUtcMonthKey(productMonthKey)
  const existing = await ctx.db
    .query('phaseGSearchBudgetPeriods')
    .withIndex('by_productMonthKey', q => q.eq('productMonthKey', productMonthKey))
    .unique()
  if (existing) return existing

  const id = await ctx.db.insert('phaseGSearchBudgetPeriods', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    productMonthKey,
    ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
    reservedMicroUsd: 0,
    consumedMicroUsd: 0,
    unresolvedHoldCount: 0,
    ledgerStatus: 'active',
    revision: 1,
    createdAt: now,
    updatedAt: now,
  })
  const created = await ctx.db.get(id)
  if (!created) throw new Error('Phase G budget period unavailable')
  return created
}

async function getOrCreateProviderWindow(
  ctx: MutationCtx,
  args: {
    provider: PhaseGProvider
    providerAccountKey: string
    providerWindowKey: string
    windowStartsAt: number
    windowEndsAt: number
    maxRequests: number
    maxSpendMicroUsd: number
    profileId?: Id<'phaseGProviderProfiles'>
    profileVersion?: string
    costHeadroomMicroUsd?: number
  },
  now: number,
): Promise<Doc<'phaseGSearchProviderWindows'>> {
  const existing = await ctx.db
    .query('phaseGSearchProviderWindows')
    .withIndex('by_provider_and_providerAccountKey_and_providerWindowKey', q => q
      .eq('provider', args.provider)
      .eq('providerAccountKey', args.providerAccountKey)
      .eq('providerWindowKey', args.providerWindowKey))
    .unique()
  if (existing) return existing

  const id = await ctx.db.insert('phaseGSearchProviderWindows', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    provider: args.provider,
    providerAccountKey: args.providerAccountKey,
    providerWindowKey: args.providerWindowKey,
    windowStartsAt: args.windowStartsAt,
    windowEndsAt: args.windowEndsAt,
    maxRequests: args.maxRequests,
    maxSpendMicroUsd: args.maxSpendMicroUsd,
    reservedRequests: 0,
    consumedRequests: 0,
    reservedMicroUsd: 0,
    consumedMicroUsd: 0,
    unresolvedHoldCount: 0,
    status: 'active',
    ...(args.profileId !== undefined ? { profileId: args.profileId } : {}),
    ...(args.profileVersion !== undefined ? { profileVersion: args.profileVersion } : {}),
    ...(args.costHeadroomMicroUsd !== undefined ? { costHeadroomMicroUsd: args.costHeadroomMicroUsd } : {}),
    revision: 1,
    createdAt: now,
    updatedAt: now,
  })
  const created = await ctx.db.get(id)
  if (!created) throw new Error('Phase G provider window unavailable')
  return created
}

async function getProviderAccountState(
  ctx: QueryCtx | MutationCtx,
  provider: PhaseGProvider,
  providerAccountKey: string,
): Promise<Doc<'phaseGProviderAccountStates'> | null> {
  return await ctx.db
    .query('phaseGProviderAccountStates')
    .withIndex('by_provider_and_providerAccountKey', q => q
      .eq('provider', provider)
      .eq('providerAccountKey', providerAccountKey))
    .unique()
}

async function getOrCreateProviderAccountState(
  ctx: MutationCtx,
  provider: PhaseGProvider,
  providerAccountKey: string,
  now: number,
): Promise<Doc<'phaseGProviderAccountStates'>> {
  const existing = await getProviderAccountState(ctx, provider, providerAccountKey)
  if (existing) return existing
  const id = await ctx.db.insert('phaseGProviderAccountStates', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    provider,
    providerAccountKey,
    status: 'active',
    revision: 1,
    createdAt: now,
    updatedAt: now,
  })
  const created = await ctx.db.get(id)
  if (!created) throw new Error('Phase G provider account state unavailable')
  return created
}

async function releaseAccountDispatchLease(
  ctx: MutationCtx,
  reservation: Doc<'phaseGSearchReservations'>,
  now: number,
): Promise<void> {
  const lease = await ctx.db
    .query('phaseGProviderDispatchLeases')
    .withIndex('by_reservationId', q => q.eq('reservationId', String(reservation._id)))
    .unique()
  if (lease) {
    await ctx.db.delete(lease._id)
  }
  const accountState = await getProviderAccountState(ctx, reservation.provider, reservation.providerAccountKey)
  if (accountState && accountState.activeDispatchReservationId === String(reservation._id)) {
    await ctx.db.patch(accountState._id, {
      activeDispatchReservationId: undefined,
      activeDispatchLeaseExpiresAt: undefined,
      revision: accountState.revision + 1,
      updatedAt: now,
    })
  }
}

async function incrementLaneCounter(
  ctx: MutationCtx,
  productMonthKey: string,
  lane: PhaseGLaneCounterKind,
  delta: {
    attemptCount?: number
    hitCount?: number
    zeroResultCount?: number
    errorCount?: number
    deniedCount?: number
    totalChargedMicroUsd?: number
  },
  now: number,
): Promise<void> {
  const existing = await ctx.db
    .query('phaseGSearchLaneCounters')
    .withIndex('by_productMonthKey_and_lane', q => q
      .eq('productMonthKey', productMonthKey)
      .eq('lane', lane))
    .unique()

  if (existing) {
    await ctx.db.patch(existing._id, {
      attemptCount: Math.max(0, existing.attemptCount + (delta.attemptCount ?? 0)),
      hitCount: Math.max(0, existing.hitCount + (delta.hitCount ?? 0)),
      zeroResultCount: Math.max(0, existing.zeroResultCount + (delta.zeroResultCount ?? 0)),
      errorCount: Math.max(0, existing.errorCount + (delta.errorCount ?? 0)),
      deniedCount: Math.max(0, existing.deniedCount + (delta.deniedCount ?? 0)),
      totalChargedMicroUsd: Math.max(0, existing.totalChargedMicroUsd + (delta.totalChargedMicroUsd ?? 0)),
      updatedAt: now,
    })
    return
  }

  await ctx.db.insert('phaseGSearchLaneCounters', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    productMonthKey,
    lane,
    attemptCount: Math.max(0, delta.attemptCount ?? 0),
    hitCount: Math.max(0, delta.hitCount ?? 0),
    zeroResultCount: Math.max(0, delta.zeroResultCount ?? 0),
    errorCount: Math.max(0, delta.errorCount ?? 0),
    deniedCount: Math.max(0, delta.deniedCount ?? 0),
    totalChargedMicroUsd: Math.max(0, delta.totalChargedMicroUsd ?? 0),
    updatedAt: now,
  })
}

async function emitDeduplicatedAlert(
  ctx: MutationCtx,
  args: {
    dedupeKey: string
    productMonthKey: string
    provider?: PhaseGProvider
    providerAccountKey?: string
    severity: 'early' | 'near_cap' | 'hard_stop' | 'anomaly'
    alertCode: string
    exposureMicroUsd?: number
    ceilingMicroUsd?: number
    recipients?: readonly string[]
    now: number
  },
): Promise<void> {
  const recipients = args.recipients && args.recipients.length > 0 ? [...args.recipients] : undefined
  const existing = await ctx.db
    .query('phaseGSearchAlerts')
    .withIndex('by_dedupeKey', q => q.eq('dedupeKey', args.dedupeKey))
    .unique()
  if (existing) {
    await ctx.db.patch(existing._id, {
      occurrenceCount: existing.occurrenceCount + 1,
      lastEmittedAt: args.now,
      ...(args.exposureMicroUsd !== undefined ? { exposureMicroUsd: args.exposureMicroUsd } : {}),
      ...(args.ceilingMicroUsd !== undefined ? { ceilingMicroUsd: args.ceilingMicroUsd } : {}),
      ...(recipients ? { recipients } : {}),
    })
    return
  }
  await ctx.db.insert('phaseGSearchAlerts', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    dedupeKey: args.dedupeKey,
    productMonthKey: args.productMonthKey,
    ...(args.provider ? { provider: args.provider } : {}),
    ...(args.providerAccountKey ? { providerAccountKey: args.providerAccountKey } : {}),
    severity: args.severity,
    alertCode: args.alertCode,
    ...(args.exposureMicroUsd !== undefined ? { exposureMicroUsd: args.exposureMicroUsd } : {}),
    ...(args.ceilingMicroUsd !== undefined ? { ceilingMicroUsd: args.ceilingMicroUsd } : {}),
    ...(recipients ? { recipients } : {}),
    occurrenceCount: 1,
    firstEmittedAt: args.now,
    lastEmittedAt: args.now,
  })
}

async function emitBudgetThresholdAlerts(
  ctx: MutationCtx,
  args: {
    productMonthKey: string
    provider: PhaseGProvider
    providerAccountKey: string
    exposureMicroUsd: number
    ceilingMicroUsd: number
    earlyAlertThresholdRatio?: number
    nearCapAlertThresholdRatio?: number
    alertRecipients?: readonly string[]
    now: number
  },
): Promise<void> {
  if (args.ceilingMicroUsd <= 0) return
  const earlyThreshold = args.earlyAlertThresholdRatio ?? PHASE_G_DEFAULT_EARLY_ALERT_RATIO
  const nearCapThreshold = args.nearCapAlertThresholdRatio ?? PHASE_G_DEFAULT_NEAR_CAP_ALERT_RATIO
  const ratio = args.exposureMicroUsd / args.ceilingMicroUsd
  if (ratio >= 1) {
    await emitDeduplicatedAlert(ctx, {
      dedupeKey: `${args.productMonthKey}:budget:hard_stop`,
      productMonthKey: args.productMonthKey,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey,
      severity: 'hard_stop',
      alertCode: 'monthly_budget_hard_stop',
      exposureMicroUsd: args.exposureMicroUsd,
      ceilingMicroUsd: args.ceilingMicroUsd,
      recipients: args.alertRecipients,
      now: args.now,
    })
  }
  else if (ratio >= nearCapThreshold) {
    await emitDeduplicatedAlert(ctx, {
      dedupeKey: `${args.productMonthKey}:budget:near_cap`,
      productMonthKey: args.productMonthKey,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey,
      severity: 'near_cap',
      alertCode: 'monthly_budget_near_cap',
      exposureMicroUsd: args.exposureMicroUsd,
      ceilingMicroUsd: args.ceilingMicroUsd,
      recipients: args.alertRecipients,
      now: args.now,
    })
  }
  else if (ratio >= earlyThreshold) {
    await emitDeduplicatedAlert(ctx, {
      dedupeKey: `${args.productMonthKey}:budget:early`,
      productMonthKey: args.productMonthKey,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey,
      severity: 'early',
      alertCode: 'monthly_budget_early_threshold',
      exposureMicroUsd: args.exposureMicroUsd,
      ceilingMicroUsd: args.ceilingMicroUsd,
      recipients: args.alertRecipients,
      now: args.now,
    })
  }
}

type ResolvedProviderProfile = {
  profileId: Id<'phaseGProviderProfiles'>
  profileRevision: number
  provider: PhaseGProvider
  providerAccountKey: string
  profileVersion: string
  credentialRef: string
  endpointOrigin: string
  billingMode: 'free' | 'paid'
  windowStartsAt: number
  windowEndsAt: number
  providerWindowKey: string
  maxRequestsPerWindow: number
  maxSpendMicroUsdPerWindow: number
  maxChargeMicroUsdPerRequest: number
  costHeadroomMicroUsd: number
  maxConcurrentDispatches: number
  rateLimitRequests: number
  rateLimitWindowMs: number
  requireDispatchLease: boolean
  verifiedNoChargeHttpStatuses: number[]
}

function normalizeEndpointOrigin(provider: PhaseGProvider, rawOrigin: string | undefined): string {
  const value = rawOrigin?.trim() || DEFAULT_PROVIDER_ENDPOINT_ORIGIN[provider]
  if (
    value === 'https://public-publisher'
    || value === 'https://public-search'
    || value === 'https://budds.internal'
  ) {
    return value
  }
  const canonical = canonicalizeDiscoveryUrl(value)
  if (!canonical) {
    throw new Error('Invalid provider endpoint origin')
  }
  return new URL(canonical).origin
}

function normalizeCredentialRef(provider: PhaseGProvider, rawRef: string | undefined): string {
  const value = rawRef?.trim() || DEFAULT_PROVIDER_CREDENTIAL_REF[provider]
  if (!CREDENTIAL_REF_PATTERN.test(value)) {
    throw new Error('Invalid provider credential reference')
  }
  return value
}

function effectiveConcurrencyCap(provider: PhaseGProvider, requested: number): number {
  const safe = Math.max(1, Math.floor(requested))
  if (provider === 'open_database_wikimedia') return Math.min(safe, PHASE_G_WIKIMEDIA_MAX_CONCURRENT)
  if (provider === 'open_database_crossref') return Math.min(safe, PHASE_G_CROSSREF_MAX_CONCURRENT)
  if (provider === 'web_exa_lite') return 1
  return Math.min(safe, 8)
}

function effectiveRateCap(
  provider: PhaseGProvider,
  rateLimitRequests: number,
  rateLimitWindowMs: number,
): { requests: number, windowMs: number } {
  const safeRequests = Math.max(1, Math.floor(rateLimitRequests))
  const safeWindowMs = Math.max(1_000, Math.floor(rateLimitWindowMs))
  if (provider === 'open_database_wikimedia') {
    const scaledLimit = Math.max(1, Math.floor((PHASE_G_WIKIMEDIA_MAX_RPM * safeWindowMs) / 60_000))
    return { requests: Math.min(safeRequests, scaledLimit), windowMs: safeWindowMs }
  }
  if (provider === 'open_database_crossref') {
    const scaledLimit = Math.max(1, Math.floor((PHASE_G_CROSSREF_MAX_RPS * safeWindowMs) / 1_000))
    return { requests: Math.min(safeRequests, scaledLimit), windowMs: safeWindowMs }
  }
  return { requests: safeRequests, windowMs: safeWindowMs }
}

export function isProfileCorrupt(profile: Doc<'phaseGProviderProfiles'>): boolean {
  const paidProvider = profile.provider === 'web_exa_lite'
  if (
    profile.storageVersion !== LEARN_PHASE_G_STORAGE_VERSION
    || !ACCOUNT_KEY_PATTERN.test(profile.providerAccountKey)
    || !PROFILE_VERSION_PATTERN.test(profile.profileVersion)
    || !WINDOW_KEY_PATTERN.test(profile.providerWindowKey)
    || !Number.isSafeInteger(profile.windowStartsAt)
    || !Number.isSafeInteger(profile.windowEndsAt)
    || profile.windowStartsAt <= 0
    || profile.windowEndsAt <= profile.windowStartsAt
    || profile.windowStartsAt > MAX_VALID_UTC_TIMESTAMP_MS
    || profile.windowEndsAt > MAX_VALID_UTC_TIMESTAMP_MS
    || !Number.isSafeInteger(profile.maxRequestsPerWindow)
    || profile.maxRequestsPerWindow < 1
    || !Number.isSafeInteger(profile.maxSpendMicroUsdPerWindow)
    || profile.maxSpendMicroUsdPerWindow < 0
    || !Number.isSafeInteger(profile.maxChargeMicroUsdPerRequest)
    || profile.maxChargeMicroUsdPerRequest < 0
    || !Number.isSafeInteger(profile.costHeadroomMicroUsd)
    || profile.costHeadroomMicroUsd < 0
    || profile.costHeadroomMicroUsd > profile.maxSpendMicroUsdPerWindow
    || !Number.isSafeInteger(profile.maxConcurrentDispatches)
    || profile.maxConcurrentDispatches < 1
    || !Number.isSafeInteger(profile.rateLimitRequests)
    || profile.rateLimitRequests < 1
    || !Number.isSafeInteger(profile.rateLimitWindowMs)
    || profile.rateLimitWindowMs < 1_000
  ) {
    return true
  }
  try {
    if (countSpannedUtcMonths(profile.windowStartsAt, profile.windowEndsAt, PHASE_G_MAX_PROVIDER_WINDOW_MONTHS) > PHASE_G_MAX_PROVIDER_WINDOW_MONTHS) {
      return true
    }
  }
  catch {
    return true
  }
  if (paidProvider) {
    if (
      profile.billingMode !== 'paid'
      || profile.maxChargeMicroUsdPerRequest < EXA_QUALIFIED_WORST_CASE_MICRO_USD
      || profile.maxChargeMicroUsdPerRequest > PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
      || !profile.requireDispatchLease
    ) {
      return true
    }
  }
  else {
    if (
      profile.billingMode !== 'free'
      || profile.maxChargeMicroUsdPerRequest !== 0
      || profile.maxSpendMicroUsdPerWindow !== 0
    ) {
      return true
    }
  }
  if (profile.credentialRef !== undefined && !CREDENTIAL_REF_PATTERN.test(profile.credentialRef)) {
    return true
  }
  if (profile.endpointOrigin !== undefined) {
    try {
      normalizeEndpointOrigin(profile.provider, profile.endpointOrigin)
    }
    catch {
      return true
    }
  }
  if (profile.verifiedNoChargeHttpStatuses) {
    if (!profile.verifiedNoChargeHttpStatuses.every(code => Number.isSafeInteger(code) && VERIFIED_NO_CHARGE_HTTP_STATUSES.has(code))) {
      return true
    }
  }
  return false
}

function toResolvedProviderProfile(selected: Doc<'phaseGProviderProfiles'>): ResolvedProviderProfile {
  const rate = effectiveRateCap(selected.provider, selected.rateLimitRequests, selected.rateLimitWindowMs)
  return {
    profileId: selected._id,
    profileRevision: selected.revision,
    provider: selected.provider,
    providerAccountKey: selected.providerAccountKey,
    profileVersion: selected.profileVersion,
    credentialRef: selected.credentialRef ?? DEFAULT_PROVIDER_CREDENTIAL_REF[selected.provider],
    endpointOrigin: selected.endpointOrigin ?? DEFAULT_PROVIDER_ENDPOINT_ORIGIN[selected.provider],
    billingMode: selected.billingMode,
    windowStartsAt: selected.windowStartsAt,
    windowEndsAt: selected.windowEndsAt,
    providerWindowKey: selected.providerWindowKey,
    maxRequestsPerWindow: selected.maxRequestsPerWindow,
    maxSpendMicroUsdPerWindow: selected.maxSpendMicroUsdPerWindow,
    maxChargeMicroUsdPerRequest: selected.maxChargeMicroUsdPerRequest,
    costHeadroomMicroUsd: selected.costHeadroomMicroUsd,
    maxConcurrentDispatches: effectiveConcurrencyCap(selected.provider, selected.maxConcurrentDispatches),
    rateLimitRequests: rate.requests,
    rateLimitWindowMs: rate.windowMs,
    requireDispatchLease: selected.provider === 'web_exa_lite' ? true : selected.requireDispatchLease,
    verifiedNoChargeHttpStatuses: [...(selected.verifiedNoChargeHttpStatuses ?? [])],
  }
}

async function resolveApprovedProviderProfile(
  ctx: QueryCtx | MutationCtx,
  args: {
    provider: PhaseGProvider
    providerAccountKey?: string
    profileVersion?: string
    now: number
    productMonthKey: string
  },
): Promise<{ ok: true, profile: ResolvedProviderProfile } | { ok: false, reason: string }> {
  // A12: Use indexed windowEndsAt > now predicate BEFORE .take(16) so expired historical
  // profiles can never hide the active approved profile.
  // M9: No implicit fallback for publisher_safe_fetch — every provider requires an explicit
  // owner-approved profile row.
  const candidates = await ctx.db
    .query('phaseGProviderProfiles')
    .withIndex('by_provider_and_approvalStatus_and_enabled_and_windowEndsAt', q => q
      .eq('provider', args.provider)
      .eq('approvalStatus', 'approved')
      .eq('enabled', true)
      .gt('windowEndsAt', args.now))
    .take(16)

  const filtered = candidates.filter(profile =>
    (args.providerAccountKey === undefined || profile.providerAccountKey === args.providerAccountKey)
    && (args.profileVersion === undefined || profile.profileVersion === args.profileVersion))

  if (filtered.length === 0) {
    return { ok: false, reason: 'provider_profile_unapproved' }
  }

  const active = filtered
    .filter(profile => !isProfileCorrupt(profile) && args.now >= profile.windowStartsAt && args.now < profile.windowEndsAt)
    .sort((a, b) => (b.updatedAt - a.updatedAt) || (b.revision - a.revision))

  const selected = active[0]
  if (!selected) {
    const anyCorrupt = filtered.some(isProfileCorrupt)
    return { ok: false, reason: anyCorrupt ? 'provider_profile_corrupt' : 'provider_profile_window_inactive' }
  }

  return {
    ok: true,
    profile: toResolvedProviderProfile(selected),
  }
}

async function hasActiveKillSwitch(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  const killed = await ctx.db
    .query('phaseGSearchBudgetPeriods')
    .withIndex('by_ledgerStatus_and_productMonthKey', q => q.eq('ledgerStatus', 'kill_switched'))
    .first()
  return killed !== null
}

async function hasProviderReviewRequiredWindow(
  ctx: QueryCtx | MutationCtx,
  provider: PhaseGProvider,
): Promise<boolean> {
  const [flaggedWindow, flaggedAccount] = await Promise.all([
    ctx.db
      .query('phaseGSearchProviderWindows')
      .withIndex('by_provider_and_status', q => q
        .eq('provider', provider)
        .eq('status', 'review_required'))
      .first(),
    ctx.db
      .query('phaseGProviderAccountStates')
      .withIndex('by_provider_and_status', q => q
        .eq('provider', provider)
        .eq('status', 'review_required'))
      .first(),
  ])
  return flaggedWindow !== null || flaggedAccount !== null
}

/**
 * Bounded live-assessment predicate (#830 / ADR-0007 / A12 / F5):
 * Checks live `test_open`, `preparing`/`ready` opportunities with `openAt <= now < closeAt`,
 * and active `todayAdmission === 'open'` opportunities using indexed predicates
 * BEFORE `.take(...)` so 16 closed or cancelled assessments can never hide a live open assessment.
 */
export function isLiveOpenAssessmentTest(
  row: Doc<'learnAssessmentOpportunities'>,
  now: number,
): boolean {
  if (!isLiveLearnPlanWork(row)) return false
  if (row.submissionId !== undefined) return false
  if (row.pilotLearnerCancelledAt !== undefined || row.pilotDeliveryDeniedAt !== undefined) return false
  if (row.todayWindowOutcome !== undefined) return false
  if (row.todayAdmission === 'closed') return false
  if (Number.isFinite(row.closeAt) && now >= row.closeAt) return false
  if (row.phase === 'test_open') return true
  if (row.todayAdmission === 'open') {
    return row.phase === 'preparing' || row.phase === 'ready'
  }
  if (row.phase === 'preparing' || row.phase === 'ready') {
    return !Number.isFinite(row.openAt) || row.openAt <= now
  }
  return false
}

export async function hasOpenAssessmentTest(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  now: number,
): Promise<boolean> {
  const [phaseBatches, todayOpenRows] = await Promise.all([
    Promise.all(
      LEARN_HELP_OPEN_PHASES.map(async (phase) => {
        const scanCap = phase === 'test_open'
          ? OPEN_ASSESSMENT_SCAN_CAP
          : OPEN_ASSESSMENT_FUTURE_PHASE_SCAN_CAP
        const rows = await ctx.db
          .query('learnAssessmentOpportunities')
          .withIndex('by_userId_phase_pilotLearnerCancelledAt_closeAt', q => q
            .eq('userId', tokenIdentifier)
            .eq('phase', phase)
            .eq('pilotLearnerCancelledAt', undefined)
            .gt('closeAt', now))
          .take(scanCap)
        return { rows, scanCap }
      }),
    ),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q => q
        .eq('userId', tokenIdentifier)
        .eq('todayAdmission', 'open')
        .gt('closeAt', now))
      .take(OPEN_ASSESSMENT_SCAN_CAP),
  ])
  if (todayOpenRows.length >= OPEN_ASSESSMENT_SCAN_CAP) return true
  if (todayOpenRows.some(row => isLiveOpenAssessmentTest(row, now))) return true
  for (const { rows, scanCap } of phaseBatches) {
    if (rows.length >= scanCap) return true
    if (rows.some(row => isLiveOpenAssessmentTest(row, now))) return true
  }
  return false
}

async function requireCurrentPhaseGBlueprint(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  expectedVoidRevision: number,
  expectedBlueprintRecordRevision: number,
) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || learningVoid.status === 'archived') {
    throw new Error('Learning Void not found')
  }
  assertStoredOrdinaryScope(learningVoid)
  const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder) throw new Error('Learning Void not found')
  assertStoredOrdinaryScope(folder)
  if (
    await pilotMarker(ctx, { learningVoidId: learningVoid._id })
    || await pilotMarker(ctx, { folderId: folder._id })
  ) {
    throw new ConvexError({ code: PILOT_GENERATION_OFF })
  }
  if (learningVoid.revision !== expectedVoidRevision) throw new Error('Learning Void revision conflict')

  const revision = await ctx.db.get(blueprintRevisionId)
  if (
    !revision
    || revision.userId !== userId
    || revision.learningVoidId !== learningVoidId
    || revision.recordRevision !== expectedBlueprintRecordRevision
    || !EDITABLE_BLUEPRINT_STATUSES.has(revision.status)
  ) {
    throw new Error('Blueprint revision conflict')
  }
  assertStoredOrdinaryScope(revision)
  const newest = await ctx.db
    .query('learnBlueprintRevisions')
    .withIndex('by_userId_and_blueprintId_and_revision', q => q
      .eq('userId', userId)
      .eq('blueprintId', revision.blueprintId))
    .order('desc')
    .first()
  if (!newest || newest._id !== revision._id) throw new Error('Blueprint revision conflict')
  // #482 Item 1: folder_only is a hard server authority boundary.
  if (revision.sourcePolicy === 'folder_only') {
    throw new Error('Web research is disabled by this source policy')
  }
  return { learningVoid, revision, folder }
}

async function requireCurrentFolderlessVoid(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folderlessVoidId: Id<'phaseGFolderlessVoids'>,
  expectedVoidRevision: number,
) {
  const folderlessVoid = await ctx.db.get(folderlessVoidId)
  if (!folderlessVoid || folderlessVoid.userId !== userId || folderlessVoid.status !== 'active') {
    throw new Error('Folderless Void not found')
  }
  if (folderlessVoid.revision !== expectedVoidRevision) {
    throw new Error('Folderless Void revision conflict')
  }
  return folderlessVoid
}

function normalizeTeachingScopeArgs(args: {
  teachingScope?: PhaseGTeachingScope
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  expectedVoidRevision?: number
  expectedBlueprintRecordRevision?: number
  objectiveId?: Id<'learnObjectives'>
}): PhaseGTeachingScope {
  if (args.teachingScope) {
    if (args.teachingScope.kind === 'blueprint') {
      assertPositiveRevision(args.teachingScope.expectedVoidRevision, 'Learning Void revision')
      assertPositiveRevision(args.teachingScope.expectedBlueprintRecordRevision, 'Blueprint record revision')
    }
    else {
      assertPositiveRevision(args.teachingScope.expectedVoidRevision, 'Folderless Void revision')
    }
    return args.teachingScope
  }
  if (
    !args.learningVoidId
    || !args.blueprintRevisionId
    || args.expectedVoidRevision === undefined
    || args.expectedBlueprintRecordRevision === undefined
  ) {
    throw new Error('Learning Void and Blueprint scope pins are required')
  }
  assertPositiveRevision(args.expectedVoidRevision, 'Learning Void revision')
  assertPositiveRevision(args.expectedBlueprintRecordRevision, 'Blueprint record revision')
  return {
    kind: 'blueprint',
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    expectedVoidRevision: args.expectedVoidRevision,
    expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
    ...(args.objectiveId ? { objectiveId: args.objectiveId } : {}),
  }
}

async function hasLegacySearchQuotaReviewCircuit(
  ctx: QueryCtx | MutationCtx,
  productMonthKey: string,
): Promise<boolean> {
  const flagged = await ctx.db
    .query('searchQuotaBuckets')
    .withIndex('by_provider_and_reconciliationStatus_and_periodKey', q => q
      .eq('provider', LEGACY_SEARCH_PROVIDER)
      .eq('reconciliationStatus', 'review_required')
      .eq('periodKey', productMonthKey))
    .first()
  return flagged !== null
}

async function readLegacySearchQuotaUsage(
  ctx: QueryCtx | MutationCtx,
  args: {
    tokenIdentifier: string
    voidScopeKey: string
    productDayKey: string
  },
): Promise<{ ownerDayLegacyCredits: number, voidLifetimeLegacyCredits: number }> {
  const ownerScope = await sha256(`owner:${args.tokenIdentifier}`)
  const [ownerBucket, voidBucket] = await Promise.all([
    ctx.db
      .query('searchQuotaBuckets')
      .withIndex('by_provider_and_scopeKind_and_scopeKey_and_periodKey', q => q
        .eq('provider', LEGACY_SEARCH_PROVIDER)
        .eq('scopeKind', 'user_day')
        .eq('scopeKey', ownerScope)
        .eq('periodKey', args.productDayKey))
      .unique(),
    ctx.db
      .query('searchQuotaBuckets')
      .withIndex('by_provider_and_scopeKind_and_scopeKey_and_periodKey', q => q
        .eq('provider', LEGACY_SEARCH_PROVIDER)
        .eq('scopeKind', 'learning_void_broad')
        .eq('scopeKey', args.voidScopeKey)
        .eq('periodKey', 'lifetime'))
      .unique(),
  ])
  return {
    ownerDayLegacyCredits: ownerBucket ? ownerBucket.reservedCredits + ownerBucket.consumedCredits : 0,
    voidLifetimeLegacyCredits: voidBucket ? voidBucket.reservedCredits + voidBucket.consumedCredits : 0,
  }
}

async function checkPaidFairUseLimits(
  ctx: QueryCtx | MutationCtx,
  args: {
    tokenIdentifier: string
    provider: PhaseGProvider
    voidScopeKey: string
    productDayKey: string
  },
): Promise<{ allowed: true } | { allowed: false, reason: 'owner_fair_use_limit_reached' | 'void_fair_use_limit_reached' }> {
  const [ownerDayRows, voidLifetimeRows, legacyUsage] = await Promise.all([
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_userId_and_provider_and_productDayKey', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('provider', args.provider)
        .eq('productDayKey', args.productDayKey))
      .take(FAIR_USE_SCAN_CAP),
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_userId_and_voidScopeKey_and_provider', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('voidScopeKey', args.voidScopeKey)
        .eq('provider', args.provider))
      .take(FAIR_USE_SCAN_CAP),
    readLegacySearchQuotaUsage(ctx, args),
  ])

  const ownerDayActiveCount = ownerDayRows.filter(row => row.status !== 'released_undispatched').length + legacyUsage.ownerDayLegacyCredits
  if (ownerDayRows.length >= FAIR_USE_SCAN_CAP || ownerDayActiveCount >= PHASE_G_PAID_OWNER_DAILY_LIMIT) {
    return { allowed: false, reason: 'owner_fair_use_limit_reached' }
  }

  const voidActiveCount = voidLifetimeRows.filter(row => row.status !== 'released_undispatched').length + legacyUsage.voidLifetimeLegacyCredits
  if (voidLifetimeRows.length >= FAIR_USE_SCAN_CAP || voidActiveCount >= PHASE_G_PAID_VOID_LIFETIME_LIMIT) {
    return { allowed: false, reason: 'void_fair_use_limit_reached' }
  }

  return { allowed: true }
}

/**
 * Computes unresolved carryover exposure (in micro-USD) from prior UTC spend
 * months whose pinned provider accounting window still overlaps or touches
 * `productMonthKey` (ADR-0014: period rollover preserves unresolved exposure in
 * each period that can still be charged).
 * Includes BOTH:
 * 1. Open unresolved holds (`reconciliationRequired: true` with `heldMicroUsd > 0`)
 * 2. Successful paid settlements spanning a UTC month rollover whose Exa
 *    `costDollars` estimate has not yet been confirmed by verified billing
 *    attribution (`billingAttributionStatus: 'estimated_pending_rollover_reconciliation'`).
 */
async function computePriorMonthCarryoverExposure(
  ctx: QueryCtx | MutationCtx,
  productMonthKey: string,
): Promise<{
  carryoverMicroUsd: number
  carryoverCount: number
  rolloverSettlementCount: number
  saturated: boolean
  priorPeriodPaused: boolean
}> {
  const monthStart = utcMonthStartMs(productMonthKey)
  // M6: Query BOTH plausibleChargeMonthKeys-indexed rollover bounds (independent of
  // providerWindowEndsAt!) AND legacy providerWindowEndsAt bounds for pre-M6 rows.
  const [openHoldsByWindow, openHoldsByMonth, pendingRolloverByWindow, pendingRolloverByMonth] = await Promise.all([
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_reconciliationRequired_and_providerWindowEndsAt', q => q
        .eq('reconciliationRequired', true)
        .gte('providerWindowEndsAt', monthStart))
      .take(MAX_CARRYOVER_SCAN),
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_reconciliationRequired_and_rolloverCarryoverUntilMonthKey', q => q
        .eq('reconciliationRequired', true)
        .gte('rolloverCarryoverUntilMonthKey', productMonthKey))
      .take(MAX_CARRYOVER_SCAN),
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_billingAttributionStatus_and_providerWindowEndsAt', q => q
        .eq('billingAttributionStatus', 'estimated_pending_rollover_reconciliation')
        .gte('providerWindowEndsAt', monthStart))
      .take(MAX_CARRYOVER_SCAN),
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_billingAttributionStatus_and_rolloverCarryoverUntilMonthKey', q => q
        .eq('billingAttributionStatus', 'estimated_pending_rollover_reconciliation')
        .gte('rolloverCarryoverUntilMonthKey', productMonthKey))
      .take(MAX_CARRYOVER_SCAN),
  ])

  if (
    openHoldsByWindow.length >= MAX_CARRYOVER_SCAN
    || openHoldsByMonth.length >= MAX_CARRYOVER_SCAN
    || pendingRolloverByWindow.length >= MAX_CARRYOVER_SCAN
    || pendingRolloverByMonth.length >= MAX_CARRYOVER_SCAN
  ) {
    return {
      carryoverMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      carryoverCount: openHoldsByWindow.length + openHoldsByMonth.length + pendingRolloverByWindow.length + pendingRolloverByMonth.length,
      rolloverSettlementCount: pendingRolloverByWindow.length + pendingRolloverByMonth.length,
      saturated: true,
      priorPeriodPaused: false,
    }
  }

  const openHolds = [...openHoldsByMonth, ...openHoldsByWindow]
  const pendingRolloverSettlements = [...pendingRolloverByMonth, ...pendingRolloverByWindow]

  const isPlausibleForMonth = (row: Doc<'phaseGSearchReservations'>): boolean => {
    if (row.productMonthKey >= productMonthKey) return false
    if (row.plausibleChargeMonthKeys && row.plausibleChargeMonthKeys.length > 0) {
      return row.plausibleChargeMonthKeys.includes(productMonthKey)
    }
    return row.providerWindowEndsAt >= monthStart
  }

  let carryoverMicroUsd = 0
  let carryoverCount = 0
  let rolloverSettlementCount = 0
  const seenIds = new Set<string>()
  const priorPeriodIds = new Set<Id<'phaseGSearchBudgetPeriods'>>()

  for (const row of openHolds) {
    if (seenIds.has(String(row._id))) continue
    if (isPlausibleForMonth(row) && row.maxChargeMicroUsd > 0 && row.heldMicroUsd > 0) {
      seenIds.add(String(row._id))
      carryoverMicroUsd += row.heldMicroUsd
      carryoverCount++
      priorPeriodIds.add(row.budgetPeriodId)
    }
  }

  for (const row of pendingRolloverSettlements) {
    if (seenIds.has(String(row._id))) continue
    const carryoverAmount = row.rolloverCarryoverMicroUsd ?? row.settledMicroUsd
    if (isPlausibleForMonth(row) && row.maxChargeMicroUsd > 0 && carryoverAmount > 0) {
      seenIds.add(String(row._id))
      carryoverMicroUsd += carryoverAmount
      carryoverCount++
      rolloverSettlementCount++
      priorPeriodIds.add(row.budgetPeriodId)
    }
  }

  let priorPeriodPaused = false
  for (const periodId of priorPeriodIds) {
    const priorPeriod = await ctx.db.get(periodId)
    if (!priorPeriod || isBudgetPeriodCorrupt(priorPeriod) || priorPeriod.ledgerStatus !== 'active') {
      priorPeriodPaused = true
      break
    }
  }
  return { carryoverMicroUsd, carryoverCount, rolloverSettlementCount, saturated: false, priorPeriodPaused }
}

function reservationSummary(row: Doc<'phaseGSearchReservations'>, legacyReplay = false) {
  return {
    reservationId: row._id,
    status: row.status,
    dispatchState: row.dispatchState,
    reconciliationRequired: row.reconciliationRequired,
    ...(row.billingAttributionStatus !== undefined ? { billingAttributionStatus: row.billingAttributionStatus } : {}),
    ...(row.rolloverCarryoverMicroUsd !== undefined ? { rolloverCarryoverMicroUsd: row.rolloverCarryoverMicroUsd } : {}),
    ...(row.plausibleChargeMonthKeys !== undefined ? { plausibleChargeMonthKeys: row.plausibleChargeMonthKeys } : {}),
    productMonthKey: row.productMonthKey,
    providerWindowKey: row.providerWindowKey,
    ...(!legacyReplay ? { providerAccountKey: row.providerAccountKey } : {}),
    ...(row.providerProfileVersion !== undefined ? { providerProfileVersion: row.providerProfileVersion } : {}),
    ...(row.providerProfileRevision !== undefined ? { providerProfileRevision: row.providerProfileRevision } : {}),
    ...(row.providerCredentialRef !== undefined ? { providerCredentialRef: row.providerCredentialRef } : {}),
    ...(row.providerEndpointOrigin !== undefined ? { providerEndpointOrigin: row.providerEndpointOrigin } : {}),
    maxChargeMicroUsd: row.maxChargeMicroUsd,
    heldMicroUsd: row.heldMicroUsd,
    settledMicroUsd: row.settledMicroUsd,
    revision: row.revision,
    outcomeCode: row.outcomeCode,
    createdAt: row.createdAt,
    dispatchedAt: row.dispatchedAt,
    settledAt: row.settledAt,
  }
}

function ownsSettlementRight(row: Doc<'phaseGSearchReservations'>, tokenIdentifier: string): boolean {
  return row.userId === tokenIdentifier
    || (row.userId === PHASE_G_DELETED_OWNER && row.ownerDeletedAt !== undefined)
}

function toNeutralLearnerActivityState(
  status: Doc<'phaseGSearchReservations'>['status'],
): 'in_progress' | 'completed' | 'cancelled' | 'unavailable' {
  if (status === 'reserved' || status === 'dispatched') return 'in_progress'
  if (status === 'settled_charged' || status === 'settled_no_charge') return 'completed'
  if (status === 'released_undispatched') return 'cancelled'
  return 'unavailable'
}

/**
 * Redacted owner-export & owner-status projection (#482 / A9):
 * Strictly excludes provider names, provider account keys, provider windows,
 * provider request IDs, budget period IDs, dollar ceilings/balances, permit
 * hashes, idempotency keys, request fingerprints, query fingerprints, query
 * digests, AND internal billing/reconciliation dispositions (`settled_charged`,
 * `ambiguous_hold`, `reconciliationRequired`).
 */
export function projectPhaseGReservationForOwnerExport(row: Doc<'phaseGSearchReservations'>) {
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    activityState: toNeutralLearnerActivityState(row.status),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.dispatchedAt !== undefined ? { dispatchedAt: row.dispatchedAt } : {}),
    ...(row.settledAt !== undefined ? { settledAt: row.settledAt } : {}),
  }
}

async function releaseUndispatchedHold(
  ctx: MutationCtx,
  reservation: Doc<'phaseGSearchReservations'>,
  now: number,
): Promise<void> {
  const [budgetPeriod, providerWindow] = await Promise.all([
    ctx.db.get(reservation.budgetPeriodId),
    ctx.db.get(reservation.providerWindowId),
  ])
  if (!budgetPeriod || !providerWindow) throw new Error('Phase G ledger unavailable')
  if (budgetPeriod.reservedMicroUsd < reservation.heldMicroUsd
    || providerWindow.reservedMicroUsd < reservation.heldMicroUsd
    || providerWindow.reservedRequests < 1) {
    throw new Error('Phase G ledger integrity error')
  }
  await ctx.db.patch(budgetPeriod._id, {
    reservedMicroUsd: budgetPeriod.reservedMicroUsd - reservation.heldMicroUsd,
    revision: budgetPeriod.revision + 1,
    updatedAt: now,
  })
  await ctx.db.patch(providerWindow._id, {
    reservedRequests: providerWindow.reservedRequests - 1,
    reservedMicroUsd: providerWindow.reservedMicroUsd - reservation.heldMicroUsd,
    ...(providerWindow.activeDispatchReservationId === String(reservation._id)
      ? { activeDispatchReservationId: undefined, activeDispatchLeaseExpiresAt: undefined }
      : {}),
    revision: providerWindow.revision + 1,
    updatedAt: now,
  })
  if (isV2PhaseGReservation(reservation)) {
    await releaseAccountDispatchLease(ctx, reservation, now)
  }
}

/**
 * Account deletion handler (#482 / #830):
 * - Releases unused/undispatched reservations and deletes them.
 * - Deletes terminal settled reservations whose billing attribution is finalized.
 * - Preserves unresolved billing holds (`dispatched` / `ambiguous_hold`) AND
 *   month-boundary settlements pending rollover reconciliation while stripping
 *   owner links, void scope keys, idempotency hashes, request fingerprints,
 *   keyed query fingerprints, and query digests.
 */
export async function preparePhaseGReservationForAccountDeletion(
  ctx: MutationCtx,
  reservation: Doc<'phaseGSearchReservations'>,
  now: number,
): Promise<'deleted_released' | 'deleted_terminal' | 'anonymized_hold'> {
  if (reservation.status === 'reserved' && reservation.dispatchState !== 'dispatched' && reservation.permitUsedAt === undefined) {
    await releaseUndispatchedHold(ctx, reservation, now)
    await ctx.db.delete(reservation._id)
    return 'deleted_released'
  }

  const pendingRolloverAttribution = reservation.status === 'settled_charged'
    && (reservation.reconciliationRequired
      || reservation.billingAttributionStatus === 'estimated_pending_rollover_reconciliation')

  if (
    !pendingRolloverAttribution
    && (reservation.status === 'settled_charged'
      || reservation.status === 'settled_no_charge'
      || reservation.status === 'released_undispatched')
  ) {
    await ctx.db.delete(reservation._id)
    return 'deleted_terminal'
  }

  // Unresolved billing hold or pending rollover billing attribution: strip all
  // owner links & request identifiers while preserving aggregate accounting.
  await ctx.db.patch(reservation._id, {
    userId: PHASE_G_DELETED_OWNER,
    learningVoidId: undefined,
    blueprintRevisionId: undefined,
    folderlessVoidId: undefined,
    voidScopeKey: undefined,
    discoveryRunKey: undefined,
    idempotencyKeyHash: undefined,
    requestFingerprint: undefined,
    queryDigest: undefined,
    queryFingerprint: undefined,
    queryFingerprintExpiresAt: undefined,
    ownerDeletedAt: now,
    updatedAt: now,
    revision: reservation.revision + 1,
  })
  return 'anonymized_hold'
}

/**
 * M3: Account deletion drain for `phaseGSearchReservations` ONLY (exact 1 compact
 * index range matching base when `owner.hasPhaseGSearchRecords === true`).
 */
export async function drainPhaseGReservationsForAccountDeletion(
  ctx: MutationCtx,
  userId: string,
  now: number,
  batchSize = LEARN_PHASE_G_CLEANUP_BATCH_SIZE,
): Promise<number> {
  const limit = Math.max(1, Math.min(32, Math.floor(batchSize)))
  const rows = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(limit)
  for (const row of rows) {
    await preparePhaseGReservationForAccountDeletion(ctx, row, now)
  }
  return rows.length
}

/**
 * M3: Separate account deletion drain for owner-scoped folderless Voids & sources.
 * Called ONLY when `owner.hasPhaseGFolderlessRecords === true` (survives rollback
 * when `HAS_PHASE_G_CAPABILITIES === false` without adding any index ranges for
 * owners who only have search reservations).
 */
export async function drainPhaseGFolderlessForAccountDeletion(
  ctx: MutationCtx,
  userId: string,
  batchSize = LEARN_PHASE_G_CLEANUP_BATCH_SIZE,
): Promise<number> {
  const limit = Math.max(1, Math.min(32, Math.floor(batchSize)))
  let deleted = 0
  const sources = await ctx.db
    .query('phaseGFolderlessSources')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(limit)
  for (const source of sources) {
    await ctx.db.delete(source._id)
    deleted += 1
    if (deleted >= limit) return deleted
  }
  const voids = await ctx.db
    .query('phaseGFolderlessVoids')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(limit - deleted)
  for (const voidRow of voids) {
    await ctx.db.delete(voidRow._id)
    deleted += 1
    if (deleted >= limit) return deleted
  }
  return deleted
}

async function verifyAcceptedSnapshotPins(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  learningVoidId: Id<'learningVoids'>,
  pins: readonly AcceptedSnapshotPin[],
): Promise<boolean> {
  for (const pin of pins) {
    const snapshot = await ctx.db.get(pin.sourceSnapshotId)
    if (
      !snapshot
      || snapshot.userId !== tokenIdentifier
      || snapshot.learningVoidId !== learningVoidId
      || snapshot.status !== 'user_accepted'
      || (snapshot.effectiveStatus ?? snapshot.status) !== 'user_accepted'
      || snapshot.evidencePurgedAt !== undefined
      || snapshot.conflictStatus === 'unresolved'
      || snapshot.rightsStatus === 'prohibited'
      || snapshot.revision !== pin.expectedRevision
      || (pin.expectedRecordRevision !== undefined && snapshot.recordRevision !== pin.expectedRecordRevision)
      || (pin.expectedContentHash !== undefined && snapshot.contentHash !== pin.expectedContentHash)
    ) {
      return false
    }
    const sourceIdentity = await ctx.db.get(snapshot.sourceIdentityId)
    if (
      !sourceIdentity
      || sourceIdentity.userId !== tokenIdentifier
      || sourceIdentity.learningVoidId !== learningVoidId
      || sourceIdentity.tombstonedAt !== undefined
    ) {
      return false
    }
    if (sourceIdentity.origin !== 'folder_document'
      && await isPhaseGSnapshotWithdrawn(ctx, snapshot, sourceIdentity)) {
      return false
    }
    if (sourceIdentity.origin === 'folder_document') {
      if (!sourceIdentity.folderDocumentId) return false
      const doc = await ctx.db.get(sourceIdentity.folderDocumentId)
      const docFolder = doc ? await getLiveFolder(ctx, tokenIdentifier, doc.folderId) : null
      if (!doc || doc.userId !== tokenIdentifier || doc.status !== 'success' || !docFolder || !documentMatchesSnapshot(doc, snapshot)) {
        return false
      }
    }
  }
  return true
}

/**
 * Operator control for versioned, owner-approved provider account profiles (#830 / #482).
 * Enforces separate free/paid bounds, Wikimedia (<= 3 concurrent, <= 200 RPM),
 * Crossref (<= 3 concurrent, <= 3 req/s), and paid Exa Lite dispatch lease + headroom.
 */
export const upsertApprovedProviderProfile = internalMutation({
  args: {
    provider: phaseGProviderValidator,
    providerAccountKey: v.string(),
    profileVersion: v.string(),
    approvalStatus: v.union(v.literal('pending'), v.literal('approved'), v.literal('revoked')),
    approvedBy: v.optional(v.string()),
    billingMode: v.union(v.literal('free'), v.literal('paid')),
    windowKind: v.union(v.literal('utc_month'), v.literal('rolling_days'), v.literal('billing_cycle')),
    windowStartsAt: v.number(),
    windowEndsAt: v.number(),
    providerWindowKey: v.string(),
    maxRequestsPerWindow: v.number(),
    maxSpendMicroUsdPerWindow: v.number(),
    maxChargeMicroUsdPerRequest: v.number(),
    costHeadroomMicroUsd: v.number(),
    maxConcurrentDispatches: v.number(),
    rateLimitRequests: v.number(),
    rateLimitWindowMs: v.number(),
    requireDispatchLease: v.boolean(),
    verifiedNoChargeHttpStatuses: v.optional(v.array(v.number())),
    credentialRef: v.optional(v.string()),
    endpointOrigin: v.optional(v.string()),
    supersedeActive: v.optional(v.boolean()),
    enabled: v.boolean(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return { kind: 'disabled' as const }
    }
    const providerAccountKey = args.providerAccountKey.trim()
    const profileVersion = args.profileVersion.trim()
    const providerWindowKey = args.providerWindowKey.trim()
    if (
      !ACCOUNT_KEY_PATTERN.test(providerAccountKey)
      || !PROFILE_VERSION_PATTERN.test(profileVersion)
      || !WINDOW_KEY_PATTERN.test(providerWindowKey)
    ) {
      throw new Error('Invalid provider profile coordinates')
    }
    const credentialRef = normalizeCredentialRef(args.provider, args.credentialRef)
    const endpointOrigin = normalizeEndpointOrigin(args.provider, args.endpointOrigin)
    if (
      !Number.isSafeInteger(args.windowStartsAt)
      || !Number.isSafeInteger(args.windowEndsAt)
      || args.windowStartsAt <= 0
      || args.windowEndsAt <= args.windowStartsAt
    ) {
      throw new Error('Invalid provider profile window bounds')
    }
    if (countSpannedUtcMonths(args.windowStartsAt, args.windowEndsAt, PHASE_G_MAX_PROVIDER_WINDOW_MONTHS) > PHASE_G_MAX_PROVIDER_WINDOW_MONTHS) {
      throw new Error(`Provider profile window cannot span more than ${PHASE_G_MAX_PROVIDER_WINDOW_MONTHS} UTC months`)
    }
    assertSafeNonNegativeInt(args.maxRequestsPerWindow, 'maxRequestsPerWindow')
    assertSafeNonNegativeInt(args.maxSpendMicroUsdPerWindow, 'maxSpendMicroUsdPerWindow')
    assertSafeNonNegativeInt(args.maxChargeMicroUsdPerRequest, 'maxChargeMicroUsdPerRequest')
    assertSafeNonNegativeInt(args.costHeadroomMicroUsd, 'costHeadroomMicroUsd')
    assertSafeNonNegativeInt(args.maxConcurrentDispatches, 'maxConcurrentDispatches')
    assertSafeNonNegativeInt(args.rateLimitRequests, 'rateLimitRequests')
    assertSafeNonNegativeInt(args.rateLimitWindowMs, 'rateLimitWindowMs')
    if (args.maxRequestsPerWindow < 1 || args.maxConcurrentDispatches < 1 || args.rateLimitRequests < 1 || args.rateLimitWindowMs < 1_000) {
      throw new Error('Invalid provider profile limits')
    }
    if (args.costHeadroomMicroUsd > args.maxSpendMicroUsdPerWindow) {
      throw new Error('Provider cost headroom exceeds window spend ceiling')
    }

    const paidProvider = args.provider === 'web_exa_lite'
    if (paidProvider) {
      // M5: Reject any paid Exa profile below adapter worst-case (EXA_QUALIFIED_WORST_CASE_MICRO_USD = 4000).
      if (
        args.billingMode !== 'paid'
        || args.maxChargeMicroUsdPerRequest < EXA_QUALIFIED_WORST_CASE_MICRO_USD
        || args.maxChargeMicroUsdPerRequest > PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
      ) {
        throw new Error(`Paid Exa provider profile must declare paid billing mode with maxChargeMicroUsdPerRequest >= ${EXA_QUALIFIED_WORST_CASE_MICRO_USD} and <= ${PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD}`)
      }
      if (!args.requireDispatchLease) {
        throw new Error('Paid provider profile must require exclusive dispatch lease serialization')
      }
    }
    else {
      if (args.billingMode !== 'free' || args.maxChargeMicroUsdPerRequest !== 0 || args.maxSpendMicroUsdPerWindow !== 0) {
        throw new Error('Free provider profile must declare zero charge and free billing mode')
      }
    }
    if (args.provider === 'open_database_wikimedia') {
      if (args.maxConcurrentDispatches > PHASE_G_WIKIMEDIA_MAX_CONCURRENT) {
        throw new Error('Wikimedia concurrency exceeds hard limit of 3')
      }
      if ((args.rateLimitRequests * 60_000) / args.rateLimitWindowMs > PHASE_G_WIKIMEDIA_MAX_RPM) {
        throw new Error('Wikimedia rate limit exceeds 200 RPM')
      }
    }
    if (args.provider === 'open_database_crossref') {
      if (args.maxConcurrentDispatches > PHASE_G_CROSSREF_MAX_CONCURRENT) {
        throw new Error('Crossref concurrency exceeds hard limit of 3')
      }
      if ((args.rateLimitRequests * 1_000) / args.rateLimitWindowMs > PHASE_G_CROSSREF_MAX_RPS) {
        throw new Error('Crossref rate limit exceeds 3 requests per second')
      }
    }
    const normalizedNoChargeStatuses = args.verifiedNoChargeHttpStatuses
      ? [...new Set(args.verifiedNoChargeHttpStatuses)].sort((a, b) => a - b)
      : undefined
    if (normalizedNoChargeStatuses) {
      for (const code of normalizedNoChargeStatuses) {
        if (!Number.isSafeInteger(code) || !VERIFIED_NO_CHARGE_HTTP_STATUSES.has(code)) {
          throw new Error('Invalid verified no-charge HTTP status')
        }
      }
    }

    const now = resolveNowMs(args.nowMs)
    const existing = await ctx.db
      .query('phaseGProviderProfiles')
      .withIndex('by_provider_and_providerAccountKey_and_profileVersion', q => q
        .eq('provider', args.provider)
        .eq('providerAccountKey', providerAccountKey)
        .eq('profileVersion', profileVersion))
      .unique()

    // M9: Approved provider profile revisions are IMMUTABLE. Pricing, limits,
    // window, endpoint, or credential changes MUST increment profileVersion.
    if (existing && existing.approvalStatus === 'approved') {
      const existingCredentialRef = existing.credentialRef ?? DEFAULT_PROVIDER_CREDENTIAL_REF[existing.provider]
      const existingEndpointOrigin = existing.endpointOrigin ?? DEFAULT_PROVIDER_ENDPOINT_ORIGIN[existing.provider]
      const existingStatuses = [...(existing.verifiedNoChargeHttpStatuses ?? [])].sort((a, b) => a - b)
      const incomingStatuses = normalizedNoChargeStatuses ?? []
      const termsChanged = existing.billingMode !== args.billingMode
        || existing.windowKind !== args.windowKind
        || existing.windowStartsAt !== args.windowStartsAt
        || existing.windowEndsAt !== args.windowEndsAt
        || existing.providerWindowKey !== providerWindowKey
        || existing.maxRequestsPerWindow !== args.maxRequestsPerWindow
        || existing.maxSpendMicroUsdPerWindow !== args.maxSpendMicroUsdPerWindow
        || existing.maxChargeMicroUsdPerRequest !== args.maxChargeMicroUsdPerRequest
        || existing.costHeadroomMicroUsd !== args.costHeadroomMicroUsd
        || existing.maxConcurrentDispatches !== args.maxConcurrentDispatches
        || existing.rateLimitRequests !== args.rateLimitRequests
        || existing.rateLimitWindowMs !== args.rateLimitWindowMs
        || existing.requireDispatchLease !== args.requireDispatchLease
        || existingCredentialRef !== credentialRef
        || existingEndpointOrigin !== endpointOrigin
        || JSON.stringify(existingStatuses) !== JSON.stringify(incomingStatuses)
      if (termsChanged) {
        throw new Error('Approved provider profile version is immutable; create a new profileVersion to change terms')
      }
      if (args.approvalStatus === 'pending') {
        throw new Error('Approved provider profile cannot be reverted to pending')
      }
    }

    const payload = {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: args.provider,
      providerAccountKey,
      profileVersion,
      approvalStatus: args.approvalStatus,
      ...(args.approvedBy ? { approvedBy: args.approvedBy.trim().slice(0, 128) } : {}),
      ...(args.approvalStatus === 'approved' ? { approvedAt: existing?.approvedAt ?? now } : {}),
      billingMode: args.billingMode,
      windowKind: args.windowKind,
      windowStartsAt: args.windowStartsAt,
      windowEndsAt: args.windowEndsAt,
      providerWindowKey,
      maxRequestsPerWindow: args.maxRequestsPerWindow,
      maxSpendMicroUsdPerWindow: args.maxSpendMicroUsdPerWindow,
      maxChargeMicroUsdPerRequest: args.maxChargeMicroUsdPerRequest,
      costHeadroomMicroUsd: args.costHeadroomMicroUsd,
      maxConcurrentDispatches: args.maxConcurrentDispatches,
      rateLimitRequests: args.rateLimitRequests,
      rateLimitWindowMs: args.rateLimitWindowMs,
      requireDispatchLease: args.requireDispatchLease,
      ...(normalizedNoChargeStatuses ? { verifiedNoChargeHttpStatuses: normalizedNoChargeStatuses } : {}),
      credentialRef,
      endpointOrigin,
      enabled: args.enabled,
      updatedAt: now,
    }

    const activatingApproved = args.approvalStatus === 'approved' && args.enabled
    let activeOthers: Doc<'phaseGProviderProfiles'>[] = []
    if (activatingApproved) {
      const existingActives = await ctx.db
        .query('phaseGProviderProfiles')
        .withIndex('by_provider_and_approvalStatus_and_enabled_and_windowEndsAt', q => q
          .eq('provider', args.provider)
          .eq('approvalStatus', 'approved')
          .eq('enabled', true)
          .gt('windowEndsAt', args.windowStartsAt))
        .take(16)
      // M9: Enforce at most one active approved profile per (provider, lane) for any
      // overlapping window [windowStartsAt, windowEndsAt), while allowing pre-approved
      // non-overlapping future windows to coexist cleanly.
      activeOthers = existingActives.filter(row =>
        (!existing || row._id !== existing._id)
        && row.windowStartsAt < args.windowEndsAt
        && args.windowStartsAt < row.windowEndsAt)
      if (activeOthers.length > 0 && args.supersedeActive === false) {
        throw new Error('Another active approved profile already exists for this provider lane')
      }
    }

    let profileId: Id<'phaseGProviderProfiles'>
    let revision: number
    let kind: 'created' | 'updated'

    if (existing) {
      revision = existing.revision + 1
      await ctx.db.patch(existing._id, {
        ...payload,
        revision,
      })
      profileId = existing._id
      kind = 'updated'
    }
    else {
      revision = 1
      profileId = await ctx.db.insert('phaseGProviderProfiles', {
        ...payload,
        revision: 1,
        createdAt: now,
      })
      kind = 'created'
    }

    // M9: Enforce at most one active approved profile per (provider, lane) by
    // superseding any prior active approved profile when activating a new one.
    for (const prior of activeOthers) {
      await ctx.db.patch(prior._id, {
        enabled: false,
        supersededByProfileId: profileId,
        revision: prior.revision + 1,
        updatedAt: now,
      })
    }

    return {
      kind,
      profileId,
      revision,
      supersededCount: activeOthers.length,
    }
  },
})

/**
 * Stores Budds' own verified public publisher fetch in the shared public source
 * cache (ADR-0011, M4, A5, A12).
 * - Rejects query-bearing, auth-bearing, or non-HTTPS URLs.
 * - Accepts ONLY independently verified publisher metadata/excerpts (never query-derived text).
 * - Replaces existing rows cleanly so stale optional fields never survive updates.
 */
export const storeVerifiedSharedPublicSource = internalMutation({
  args: {
    canonicalUrl: v.string(),
    submittedUrl: v.optional(v.string()),
    publicLocator: v.string(),
    title: v.string(),
    publisher: v.optional(v.string()),
    attribution: v.string(),
    license: v.optional(v.string()),
    licenseUrl: v.optional(v.string()),
    rightsProvenance: v.union(v.literal('link_license'), v.literal('html_license')),
    rightsPolicyVersion: v.optional(v.string()),
    contentHash: v.string(),
    contentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
    verifiedExcerpt: v.string(),
    doi: v.optional(v.string()),
    citationUrls: v.optional(v.array(v.string())),
    expectedRightsRevision: v.optional(v.number()),
    publisherReservationId: v.optional(v.id('phaseGSearchReservations')),
    fetchLeaseId: v.optional(v.id('learnSourceFetchLeases')),
    fetchLeaseToken: v.optional(v.string()),
    tokenIdentifier: v.optional(v.string()),
    fetch: v.optional(v.object({ observationVersion: v.number(), urls: v.array(v.string()) })),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const fetchLeaseSupplied = args.fetchLeaseId !== undefined || args.fetchLeaseToken !== undefined
    if (!HAS_PHASE_G_CAPABILITIES && !fetchLeaseSupplied && !args.publisherReservationId) {
      return { kind: 'disabled' as const }
    }
    const now = resolveNowMs(args.nowMs)
    const sanitizedLicenseUrl = args.licenseUrl ? canonicalizeSharedPublicSourceUrl(args.licenseUrl) : null

    const drainCorrectionSweeps = async (sweeps: readonly RightsSweep[], observedUrls: readonly string[]) => {
      const pending = await loadPendingRightsSweeps(ctx, sweeps)
      if (!pending.size) return
      const originPrefixes = deriveOriginPrefixes(observedUrls)
      const drained = await invalidateOwnerEvidenceForSweeps(ctx, pending, now, {
        observedUrls,
        ...(originPrefixes.length ? { originPrefixes } : {}),
      })
      const sweepRefs = [...pending.values()].map(({ id, revision }) => ({ id, revision }))
      for (const { id } of pending.values()) {
        await ctx.db.patch(id, { sweepPending: drained.hasMore || undefined })
      }
      if (drained.hasMore) {
        await ctx.scheduler.runAfter(0, internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          sweeps: sweepRefs,
          ...(originPrefixes.length ? { originPrefixes } : {}),
          ...(drained.nextContinuation ? { continuation: drained.nextContinuation } : {}),
        })
      }
    }

    // Authenticated owner-fetch observation/correction path (e.g. when a concurrent
    // candidate removal refuses commitFetchResult). Validates the fetch lease strictly
    // in every mode, commits through the unified canonical authority engine using the
    // server-side lease observationVersion, sweeps superseded owner evidence, and never
    // inserts owner-fetched URLs into the shared discovery cache.
    if (fetchLeaseSupplied) {
      const fetchLease = args.fetchLeaseId ? await ctx.db.get(args.fetchLeaseId) : null
      const validFetchLease = Boolean(
        fetchLease
        && !fetchLease.permitBridge
        && args.tokenIdentifier
        && args.fetchLeaseToken
        && fetchLease.userId === args.tokenIdentifier
        && fetchLease.leaseToken === args.fetchLeaseToken
        && fetchLease.expiresAt > now,
      )
      if (!validFetchLease || !fetchLease) {
        return { kind: 'rejected' as const }
      }
      const fullPhaseGLease = fetchLease.observationVersion !== undefined && fetchLease.observationVersion >= 0
      if (!HAS_PHASE_G_CAPABILITIES && !fullPhaseGLease) {
        return { kind: 'disabled' as const }
      }
      if (!args.contentHash.trim()) {
        return { kind: 'rejected' as const }
      }
      if (HAS_PHASE_G_CAPABILITIES) {
        const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
        if (!backfillReady.ok) {
          return { kind: 'rejected' as const, reason: backfillReady.reason }
        }
        const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
        if (!downstreamBackfillReady.ok) {
          return { kind: 'rejected' as const, reason: downstreamBackfillReady.reason }
        }
      }
      const observedUrls = [args.canonicalUrl, ...(args.submittedUrl ? [args.submittedUrl] : []), ...(args.fetch?.urls ?? [])]
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: args.submittedUrl ?? args.fetch?.urls[0] ?? args.canonicalUrl,
        fetched: args.canonicalUrl,
        observedUrls: args.fetch?.urls,
        hash: args.contentHash,
        observation: fullPhaseGLease ? fetchLease.observationVersion : undefined,
        rightsProvenance: args.rightsProvenance,
        license: args.license,
        licenseUrl: sanitizedLicenseUrl ?? args.licenseUrl,
        rightsPolicyVersion: args.rightsPolicyVersion,
        now,
        mode: (HAS_PHASE_G_CAPABILITIES || fullPhaseGLease) ? 'admit' : 'corrections_only',
        allowRegrantFromDenied: false,
        failOnDenied: HAS_PHASE_G_CAPABILITIES || fullPhaseGLease,
      })
      if (committed.kind !== 'ok') return { kind: committed.kind }
      if (committed.corrections.length) {
        await drainCorrectionSweeps(committed.corrections, observedUrls)
      }
      return { kind: 'observed' as const }
    }

    // Mid-flight rollback: use the unified canonical authority engine in
    // corrections_only mode against a live dispatched publisher reservation
    // so content/licence changes still advance rightsRevision without minting new rows.
    if (!HAS_PHASE_G_CAPABILITIES) {
      const dispatch = args.publisherReservationId ? await ctx.db.get(args.publisherReservationId) : null
      if (!args.fetch || !isLiveDispatchedPublisherPermit(dispatch, now)
        || !args.tokenIdentifier || !ownsSettlementRight(dispatch, args.tokenIdentifier)) {
        return { kind: 'disabled' as const }
      }
      const committed = await commitVerifiedPublicAccess(ctx, {
        fetched: args.canonicalUrl,
        observedUrls: args.fetch.urls,
        hash: args.contentHash,
        observation: args.fetch.observationVersion,
        rightsProvenance: args.rightsProvenance,
        license: args.license,
        licenseUrl: sanitizedLicenseUrl ?? args.licenseUrl,
        rightsPolicyVersion: args.rightsPolicyVersion,
        now,
        mode: 'corrections_only',
        allowRegrantFromDenied: false,
        failOnDenied: false,
      })
      if (committed.kind === 'ok' && committed.corrections.length) {
        await drainCorrectionSweeps(committed.corrections, [args.canonicalUrl, ...args.fetch.urls])
      }
      return { kind: 'disabled' as const }
    }

    const canonicalUrl = canonicalizeSharedPublicSourceUrl(args.canonicalUrl)
    const publicLocator = canonicalizeSharedPublicSourceUrl(args.publicLocator)
    const title = args.title.normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, 300)
    const verifiedExcerpt = args.verifiedExcerpt.trim().slice(0, 2_000)
    if (!args.contentHash.trim() || (!args.fetch && (!title || !verifiedExcerpt || !canonicalUrl || !publicLocator))) {
      return { kind: 'rejected' as const }
    }

    const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
    if (!backfillReady.ok) {
      return { kind: 'rejected' as const, reason: backfillReady.reason }
    }
    const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
    if (!downstreamBackfillReady.ok) {
      return { kind: 'rejected' as const, reason: downstreamBackfillReady.reason }
    }

    const committed = await commitVerifiedPublicAccess(ctx, {
      fetched: args.canonicalUrl,
      observedUrls: args.fetch?.urls,
      hash: args.contentHash,
      observation: args.fetch?.observationVersion,
      expectedRightsRevision: args.expectedRightsRevision,
      rightsProvenance: args.rightsProvenance,
      license: args.license,
      licenseUrl: sanitizedLicenseUrl ?? args.licenseUrl,
      rightsPolicyVersion: args.rightsPolicyVersion,
      now,
      mode: 'admit',
      allowRegrantFromDenied: true,
    })
    if (committed.kind !== 'ok') return { kind: committed.kind }
    if (committed.corrections.length) {
      const correctionUrls = [args.canonicalUrl, ...(args.fetch?.urls ?? [])]
      const originPrefixes = deriveOriginPrefixes(correctionUrls)
      await ctx.scheduler.runAfter(0, internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        sweeps: committed.corrections,
        ...(originPrefixes.length ? { originPrefixes } : {}),
      })
    }
    // Excerptless replacements (e.g. permitted PDFs) still record canonical authority
    // revisions and schedule cleanup above, but are never admitted as candidates or cached.
    if (!verifiedExcerpt || !title) {
      return { kind: 'observed' as const }
    }

    const rightsRevision = committed.primaryRightsRevision
    const entry = committed.targetPathEntry
    const targetReprPlan = committed.targetReprEntry
    const existing = !committed.targetCacheEvicted && entry.cache && !entry.denied && !targetReprPlan.denied
      && targetReprPlan.contentKey === committed.contentKey
      && (!targetReprPlan.rightsMetadataHash || targetReprPlan.rightsMetadataHash === committed.rightsMetadataHash)
      ? entry.cache
      : null
    const kind = entry.root || entry.cache || targetReprPlan.root ? 'updated' as const : 'stored' as const
    const representationKey = committed.targetReprEntry.key
    if (!LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache || !canonicalUrl || !publicLocator) {
      return { kind, sourceId: committed.grants[0]!.id, rightsRevision, representationKey, grants: committed.grants }
    }
    const topicTokens = extractObjectiveGapTerms([title, verifiedExcerpt]).slice(0, 32)
    const searchText = [title, ...topicTokens].join(' ').slice(0, 1_500)
    const sanitizedCitations = (args.citationUrls ?? [])
      .map(url => canonicalizeSharedPublicSourceUrl(url))
      .filter((url): url is string => url !== null)
      .slice(0, 8)
    const storedGrants: StoredRightsGrant[] = committed.grants.map(({ key, revision, pathOnly }) => ({
      key,
      revision,
      ...(pathOnly ? { pathOnly } : {}),
    }))

    const doc = {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      canonicalUrl,
      normalizedPathKey: committed.targetPathEntry.key,
      publicLocator,
      title,
      ...(args.publisher?.trim() ? { publisher: args.publisher.trim().slice(0, 160) } : {}),
      attribution: args.attribution.trim().slice(0, 240) || new URL(canonicalUrl).hostname,
      ...(args.license?.trim() ? { license: args.license.trim().slice(0, 80) } : {}),
      ...(sanitizedLicenseUrl ? { licenseUrl: sanitizedLicenseUrl } : {}),
      rightsStatus: 'permitted' as const,
      rightsProvenance: args.rightsProvenance,
      rightsRevision,
      rightsMetadataHash: committed.rightsMetadataHash,
      rightsGrants: storedGrants,
      ...(committed.hasRedirectHops ? { hasRedirectHops: true as const } : {}),
      ...(existing?.rightsWithdrawnAt !== undefined ? { rightsWithdrawnAt: existing.rightsWithdrawnAt } : {}),
      contentHash: args.contentHash.trim().slice(0, 128),
      contentType: args.contentType,
      verifiedExcerpt,
      topicTokens,
      searchText,
      ...(args.doi?.trim() ? { doi: args.doi.trim().slice(0, 128) } : {}),
      ...(sanitizedCitations.length > 0 ? { citationUrls: sanitizedCitations } : {}),
      verifiedAt: now,
      expiresAt: now + PHASE_G_SHARED_SOURCE_TTL_MS,
    }

    if (existing) await ctx.db.replace(existing._id, doc)
    const sourceId = existing?._id ?? await ctx.db.insert('phaseGSharedPublicSources', doc)
    invalidatePhaseGSharedRowCache(ctx)
    return { kind, sourceId, rightsRevision, representationKey, grants: committed.grants }
  },
})

type InvalidateSharedPublicSourceRightsResult =
  | {
    kind: 'disabled'
    invalidatedShared: 0
    invalidatedOwnerSources: 0
  }
  | {
    kind: 'rejected'
    invalidatedShared: 0
    invalidatedOwnerSources: 0
  }
  | {
    kind: 'invalidated'
    invalidatedShared: number
    invalidatedOwnerSources: number
    continuationScheduled?: boolean
  }

// Withdrawal and corrections linearize at the root. A continuation can only
// drain an older epoch and never needs a learner ID, URL or dependency payload.
export const invalidateSharedPublicSourceRights = internalMutation({
  args: {
    urls: v.optional(v.array(v.string())),
    sweeps: v.optional(v.array(v.object({ id: v.id('phaseGSharedPublicSources'), revision: v.number() }))),
    originPrefixes: v.optional(v.array(v.string())),
    continuation: v.optional(v.object({
      sweepFormatVersion: v.optional(v.literal(2)),
      stage: v.union(
        v.literal('unkeyed_snapshots'),
        v.literal('unkeyed_identities'),
        v.literal('shared_hops'),
        v.literal('shared_hops_v2'),
        v.literal('shared_redirect_hops'),
        v.literal('folderless_hops'),
        v.literal('snapshot_rights_keys'),
        v.literal('snapshot_hops'),
      ),
      cursor: v.union(v.string(), v.null()),
      originIndex: v.optional(v.number()),
      keyIndex: v.optional(v.number()),
      snapshotMinRevision: v.optional(v.number()),
      snapshotMinCreationTime: v.optional(v.number()),
      snapshotIdentityDigest: v.optional(v.string()),
    })),
    publisherReservationId: v.optional(v.id('phaseGSearchReservations')),
    fetchLeaseId: v.optional(v.id('learnSourceFetchLeases')),
    fetchLeaseToken: v.optional(v.string()),
    tokenIdentifier: v.optional(v.string()),
    folderlessVoidId: v.optional(v.id('phaseGFolderlessVoids')),
    reason: v.optional(v.union(
      v.literal('rights_prohibited'),
      v.literal('robots_denied'),
      v.literal('rights_unknown'),
    )),
    continuationDepth: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<InvalidateSharedPublicSourceRightsResult> => {
    const fetchLeaseSupplied = args.fetchLeaseId !== undefined || args.fetchLeaseToken !== undefined
    if (!HAS_PHASE_G_CAPABILITIES && !fetchLeaseSupplied && !args.publisherReservationId && !args.sweeps?.length) {
      return { kind: 'disabled' as const, invalidatedShared: 0, invalidatedOwnerSources: 0 }
    }
    const now = resolveNowMs(args.nowMs)
    const fetchLease = args.fetchLeaseId ? await ctx.db.get(args.fetchLeaseId) : null
    const validFetchLease = Boolean(
      fetchLease
      && !fetchLease.permitBridge
      && args.tokenIdentifier
      && args.fetchLeaseToken
      && fetchLease.userId === args.tokenIdentifier
      && fetchLease.leaseToken === args.fetchLeaseToken
      && fetchLease.expiresAt > now,
    )
    if (fetchLeaseSupplied && !validFetchLease) {
      return { kind: 'rejected' as const, invalidatedShared: 0, invalidatedOwnerSources: 0 }
    }
    const dispatch = args.publisherReservationId ? await ctx.db.get(args.publisherReservationId) : null
    const validPublisherDispatch = Boolean(
      isLiveDispatchedPublisherPermit(dispatch, now)
      && args.tokenIdentifier
      && ownsSettlementRight(dispatch, args.tokenIdentifier),
    )
    if (args.publisherReservationId !== undefined && !validPublisherDispatch) {
      return { kind: 'rejected' as const, invalidatedShared: 0, invalidatedOwnerSources: 0 }
    }
    const canWithdrawUrls = HAS_PHASE_G_CAPABILITIES
      || validPublisherDispatch
      || Boolean(validFetchLease && fetchLease?.observationVersion !== undefined && fetchLease.observationVersion >= 0)
    if (!canWithdrawUrls && !args.sweeps?.length) {
      return { kind: 'disabled' as const, invalidatedShared: 0, invalidatedOwnerSources: 0 }
    }
    if (HAS_PHASE_G_CAPABILITIES) {
      await stampActivePreEnablementFetchLeases(ctx, now)
    }
    const pending = await loadPendingRightsSweeps(ctx, args.sweeps)
    const reason = args.reason === 'robots_denied' ? 'robots_denied'
      : args.reason === 'rights_unknown' ? 'rights_unknown' : 'noarchive'
    const withdrawn = canWithdrawUrls && args.urls?.length
      ? await withdrawObservedPublicAccess(ctx, {
          urls: args.urls,
          reason,
          now,
          maxUrls: args.continuationDepth ? 16 : 8,
        })
      : { byKey: new Map<string, RightsSweep>(), invalidatedShared: 0 }
    for (const [key, sweep] of withdrawn.byKey) pending.set(key, sweep)
    if (validFetchLease && fetchLease && withdrawn.invalidatedShared > 0) {
      await ctx.db.patch(fetchLease._id, { withdrawalRecordedAt: now })
    }

    const normalizedOriginPrefixes = [
      ...new Set([
        ...(args.originPrefixes ?? []).slice(0, 8).map(p => originRangeFromPrefix(p)?.prefix).filter((p): p is string => Boolean(p)),
        ...(canWithdrawUrls && args.urls?.length ? deriveOriginPrefixes(args.urls, 8) : []),
      ]),
    ].sort().slice(0, 8)

    const drained = await invalidateOwnerEvidenceForSweeps(ctx, pending, now, {
      tokenIdentifier: args.tokenIdentifier,
      folderlessVoidId: args.folderlessVoidId,
      observedUrls: canWithdrawUrls ? args.urls : undefined,
      ...(normalizedOriginPrefixes.length ? { originPrefixes: normalizedOriginPrefixes } : {}),
      continuation: args.continuation,
    })
    const sweepRefs = [...pending.values()].map(({ id, revision }) => ({ id, revision }))
    for (const { id } of pending.values()) await ctx.db.patch(id, { sweepPending: drained.hasMore || undefined })

    let continuationScheduled = false
    if (drained.hasMore) {
      await ctx.scheduler.runAfter(0, internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        sweeps: sweepRefs,
        ...(normalizedOriginPrefixes.length ? { originPrefixes: normalizedOriginPrefixes } : {}),
        ...(drained.nextContinuation ? { continuation: drained.nextContinuation } : {}),
      })
      continuationScheduled = true
    }

    if (HAS_PHASE_G_CAPABILITIES && (withdrawn.invalidatedShared > 0 || (args.sweeps?.length ?? 0) > 0)) {
      await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx, {
        maxRangeOps: Math.max(0, PHASE_G_DOWNSTREAM_INLINE_MAX_RANGE_OPS - drained.downstreamWorkUsed),
      })
    }

    return {
      kind: 'invalidated' as const,
      invalidatedShared: withdrawn.invalidatedShared,
      invalidatedOwnerSources: drained.invalidatedOwnerSources,
      ...(continuationScheduled ? { continuationScheduled: true } : {}),
    }
  },
})

type BackfillPhaseGSourceProvenanceResult =
  | {
    ok: false
    enabled: false
    reason: 'phase_g_disabled'
  }
  | {
    ok: true
    enabled: true
    processed: number
    backfilledWeb: number
    markedNonWeb: number
    markedPurged: number
    hasMore: boolean
    continuationScheduled?: boolean
  }

const MAX_BACKFILL_CONTINUATION_DEPTH = 64

/**
 * Bounded, idempotent pre-activation provenance migration for Phase G.
 * - When Phase G is OFF: fails closed immediately with 0 DB reads, 0 writes,
 *   and 0 scheduled jobs (`#642` Dark-Merge Bar & Learn Standard #1).
 * - When Phase G is ON: stamps normalized canonical provenance (`publicAccess`
 *   with `backfilled: true`, `publicRightsKey`, `publicRightsRevision: 0`,
 *   `hasRedirectHops` when redirected, and `learnSourceExcerpts.publicRightsTracked`)
 *   onto pre-existing unkeyed permitted web snapshots in bounded batches so
 *   rollback suppresses all legacy snapshots pre-drain with zero runtime barrier
 *   table and exact +0 off-mode ordinary read parity.
 */
export const backfillPhaseGSourceProvenance = internalMutation({
  args: {
    batchSize: v.optional(v.number()),
    scheduleContinuation: v.optional(v.boolean()),
    continuationDepth: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<BackfillPhaseGSourceProvenanceResult> => {
    if (!HAS_PHASE_G_CAPABILITIES) {
      return { ok: false as const, enabled: false as const, reason: 'phase_g_disabled' as const }
    }
    const batchSize = typeof args.batchSize === 'number' && Number.isSafeInteger(args.batchSize)
      ? args.batchSize
      : PHASE_G_BACKFILL_BATCH_SIZE
    const result = await runPhaseGProvenanceBackfillBatch(ctx, batchSize)
    const depth = typeof args.continuationDepth === 'number' && Number.isSafeInteger(args.continuationDepth) && args.continuationDepth >= 0
      ? args.continuationDepth
      : 0
    let continuationScheduled = false
    if (result.hasMore && args.scheduleContinuation !== false && depth < MAX_BACKFILL_CONTINUATION_DEPTH) {
      await ctx.scheduler.runAfter(0, internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
        batchSize,
        scheduleContinuation: true,
        continuationDepth: depth + 1,
      })
      continuationScheduled = true
    }
    return {
      ok: true as const,
      enabled: true as const,
      ...result,
      ...(continuationScheduled ? { continuationScheduled: true } : {}),
    }
  },
})

/**
 * Pre-flight authority, server-derived objective query, gap threshold, and
 * accepted-source context read for the Phase G discovery action (#482, #830).
 * Supports both V2 Blueprint scopes and folderless first-lesson Void scopes.
 */
export const prepareDiscoveryContext = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    teachingScope: v.optional(phaseGTeachingScopeValidator),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    objectiveId: v.optional(v.id('learnObjectives')),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // M1: Exact 5-key pinned-base disabled envelope (matching d57f7910) with 0 DB reads.
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return {
        enabled: false as const,
        admitted: false as const,
        reason: 'phase_g_disabled' as const,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
      }
    }

    const scope = normalizeTeachingScopeArgs(args)
    if (scope.kind === 'blueprint') {
      await assertUnloadedPilotRoots(
        ctx,
        args.tokenIdentifier,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
          ...(scope.objectiveId ? [{ table: 'learnObjectives' as const, id: scope.objectiveId }] : []),
        ],
      )
      await assertInternalPilotGenerationAllowed(
        ctx,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
          ...(scope.objectiveId ? [{ table: 'learnObjectives' as const, id: scope.objectiveId }] : []),
        ],
        args.tokenIdentifier,
      )
    }
    else {
      // A4: Consistent live owner-pilot scope guard across all folderless paths.
      await assertOrdinaryOwnerScope(ctx, args.tokenIdentifier)
    }

    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      throw new Error('Learn V2 access denied')
    }

    const now = resolveNowMs(args.nowMs)

    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      return {
        enabled: true as const,
        admitted: false as const,
        reason: 'assessment_help_denied' as const,
        derivedSearchQuery: '',
        gapTerms: [] as string[],
        gapSpecs: [] as ObjectiveGapSpec[],
        coverageThreshold: 3,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
        existingAcceptedExcludeRepresentationKeys: [] as string[],
        acceptedSnapshotPins: [] as AcceptedSnapshotPin[],
        sharedPublicCandidates: [] as DiscoveryCandidate[],
      }
    }

    if (await hasPendingPhaseGProvenanceBackfillOverflow(ctx)) {
      return {
        enabled: true as const,
        admitted: false as const,
        reason: 'provenance_backfill_required' as const,
        derivedSearchQuery: '',
        gapTerms: [] as string[],
        gapSpecs: [] as ObjectiveGapSpec[],
        coverageThreshold: 3,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
        existingAcceptedExcludeRepresentationKeys: [] as string[],
        acceptedSnapshotPins: [] as AcceptedSnapshotPin[],
        sharedPublicCandidates: [] as DiscoveryCandidate[],
      }
    }
    if (await hasPendingPhaseGDownstreamBackfillOverflow(ctx)) {
      return {
        enabled: true as const,
        admitted: false as const,
        reason: 'downstream_provenance_backfill_required' as const,
        derivedSearchQuery: '',
        gapTerms: [] as string[],
        gapSpecs: [] as ObjectiveGapSpec[],
        coverageThreshold: 3,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
        existingAcceptedExcludeRepresentationKeys: [] as string[],
        acceptedSnapshotPins: [] as AcceptedSnapshotPin[],
        sharedPublicCandidates: [] as DiscoveryCandidate[],
      }
    }

    const productMonthKey = utcMonthKeyFromTimestamp(now)
    let ledgerUnavailableReason: string | undefined
    try {
      const [killSwitched, budgetPeriod] = await Promise.all([
        hasActiveKillSwitch(ctx),
        ctx.db
          .query('phaseGSearchBudgetPeriods')
          .withIndex('by_productMonthKey', q => q.eq('productMonthKey', productMonthKey))
          .unique(),
      ])
      if (killSwitched) {
        ledgerUnavailableReason = 'kill_switch_active'
      }
      else if (budgetPeriod && isBudgetPeriodCorrupt(budgetPeriod)) {
        ledgerUnavailableReason = 'ledger_integrity_error'
      }
      else if (budgetPeriod && budgetPeriod.ledgerStatus !== 'active') {
        ledgerUnavailableReason = budgetPeriod.ledgerStatus === 'kill_switched'
          ? 'kill_switch_active'
          : 'ledger_paused'
      }
    }
    catch {
      ledgerUnavailableReason = 'dispatch_ledger_unavailable'
    }

    let derivedSearchQuery: string
    let gapTerms: string[]
    let gapSpecs: ObjectiveGapSpec[] = []
    let coverageThreshold: number
    let orientationTopicContext: { topicTitle: string, focus?: string, familiarity?: string } | undefined
    const existingAcceptedCandidates: DiscoveryCandidate[] = []
    const existingAcceptedExcludeUrls: string[] = []
    const existingAcceptedExcludeRepresentationKeys: string[] = []
    const acceptedSnapshotPins: AcceptedSnapshotPin[] = []

    if (scope.kind === 'folderless_first_lesson') {
      const folderlessVoid = await requireCurrentFolderlessVoid(
        ctx,
        args.tokenIdentifier,
        scope.folderlessVoidId,
        scope.expectedVoidRevision,
      )
      // M8: Fail closed directly when learner-editable folderless title/focus fails
      // the privacy screen (never lowercase and retry).
      const derived = derivePublicSearchQueryFromTopicParts([folderlessVoid.title, folderlessVoid.focus])
      derivedSearchQuery = derived.query
      gapTerms = derived.gapTerms
      coverageThreshold = 3
      orientationTopicContext = {
        topicTitle: folderlessVoid.title,
        ...(folderlessVoid.focus.trim() ? { focus: folderlessVoid.focus } : {}),
        familiarity: folderlessVoid.familiarity,
      }

      const folderlessSources = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('folderlessVoidId', scope.folderlessVoidId))
        .take(EXISTING_ACCEPTED_SCAN_LIMIT)

      for (const source of folderlessSources) {
        if (source.tier !== 'T0' || source.rightsStatus === 'prohibited' || !source.verifiedExcerpt.trim()) continue
        const rawUrl = source.canonicalUrl ?? source.publicLocator
        const canonical = deriveCanonicalRightsUrl(rawUrl)
        if (!canonical) continue
        const safePublicLocator = deriveCanonicalRightsUrl(source.publicLocator) ?? canonical
        const liveGrants = await readLiveFolderlessSourceGrants(ctx, source)
        if (!liveGrants) continue
        const bareReprKey = await sourceRepresentationRightsKey(canonical)
        const reprKey = source.representationKey
          ?? source.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
          ?? await sourceRepresentationRightsKey(rawUrl)
          ?? bareReprKey
        const resolvedPublicSourceId = source.publicSourceId ?? await computeOpaquePublicSourceId(canonical, source.verifiedContentHash)
        const candidate: DiscoveryCandidate = {
          id: `accepted:folderless:${String(source._id)}`,
          folderlessSourceId: String(source._id),
          publicSourceId: resolvedPublicSourceId,
          sourceRevision: source.revision,
          ...(reprKey ? { representationKey: reprKey } : {}),
          ...(liveGrants.length ? { grants: liveGrants } : {}),
          title: source.title,
          verifiedTitle: source.title,
          url: canonical,
          publicLocator: safePublicLocator,
          sourceKind: 'web',
          snippet: source.verifiedExcerpt,
          lane: 'existing_accepted',
          provenanceTier: 'T0',
          rightsStatus: source.rightsStatus,
          rightsRevision: source.rightsRevision,
          ...(source.license ? { license: source.license } : {}),
          ...(source.licenseUrl ? { licenseUrl: source.licenseUrl } : {}),
          attribution: source.attribution,
          ...(source.publisher ? { publisher: source.publisher } : {}),
          costMicroUsd: 0,
          publisherFetchVerified: true,
          verifiedContentHash: source.verifiedContentHash,
          verifiedContentType: source.verifiedContentType,
          verifiedExcerpt: source.verifiedExcerpt,
          ...(source.rightsProvenance ? { verifiedRightsProvenance: source.rightsProvenance } : {}),
        }
        if (!matchesObjectiveGapRelevance(candidate, gapTerms)) continue
        if (reprKey) existingAcceptedExcludeRepresentationKeys.push(reprKey)
        if (!reprKey || reprKey === bareReprKey) {
          existingAcceptedExcludeUrls.push(canonical)
        }
        existingAcceptedCandidates.push(candidate)
      }
    }
    else {
      const { learningVoid, revision } = await requireCurrentPhaseGBlueprint(
        ctx,
        args.tokenIdentifier,
        scope.learningVoidId,
        scope.blueprintRevisionId,
        scope.expectedVoidRevision,
        scope.expectedBlueprintRecordRevision,
      )

      const objectives = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('blueprintRevisionId', scope.blueprintRevisionId))
        .take(OBJECTIVES_SCAN_LIMIT)

      let targetObjectives = objectives
      if (scope.objectiveId) {
        const matched = objectives.find(obj => obj._id === scope.objectiveId)
        if (!matched) {
          throw new Error('Objective not found in current Blueprint revision')
        }
        targetObjectives = [matched]
      }
      const gapObjectives = targetObjectives.filter(obj => obj.coverage !== 'strong')

      // A6: When target objectives exist and ALL are already strongly covered,
      // return coverageThreshold: 0 so discovery stops immediately with zero egress!
      if (targetObjectives.length > 0 && gapObjectives.length === 0) {
        return {
          enabled: true as const,
          admitted: true as const,
          ...(ledgerUnavailableReason ? { ledgerUnavailableReason } : {}),
          derivedSearchQuery: '',
          gapTerms: [] as string[],
          gapSpecs: [] as ObjectiveGapSpec[],
          coverageThreshold: 0,
          existingAcceptedCandidates: [] as DiscoveryCandidate[],
          existingAcceptedExcludeUrls: [] as string[],
          existingAcceptedExcludeRepresentationKeys: [] as string[],
          acceptedSnapshotPins: [] as AcceptedSnapshotPin[],
          sharedPublicCandidates: [] as DiscoveryCandidate[],
        }
      }

      const activeObjectives = gapObjectives.length > 0 ? gapObjectives : targetObjectives

      const topicParts: Array<string | undefined> = activeObjectives.length > 0
        ? activeObjectives.slice(0, 3).flatMap(obj => [obj.title, obj.capability, obj.gapReason])
        : [learningVoid.title, revision.desiredOutcome]

      // M8: Fail closed directly when objective or Void fallback fails privacy screening.
      const derived = derivePublicSearchQueryFromTopicParts(topicParts)
      derivedSearchQuery = derived.query
      gapTerms = derived.gapTerms
      orientationTopicContext = {
        topicTitle: activeObjectives[0]?.title?.trim() || learningVoid.title,
        ...(activeObjectives[0]?.capability?.trim()
          ? { focus: activeObjectives[0].capability.trim() }
          : (revision.desiredOutcome?.trim() ? { focus: revision.desiredOutcome.trim() } : {})),
      }

      // A6: Track uncovered objective/version gap IDs so coverage is gap-specific.
      if (gapObjectives.length > 0) {
        gapSpecs = gapObjectives.slice(0, 8).map(obj => ({
          gapId: `${String(obj._id)}:bp${revision.revision}:r${revision.recordRevision}`,
          objectiveId: String(obj._id),
          terms: extractObjectiveGapTerms([obj.title, obj.capability, obj.gapReason]),
        }))
        coverageThreshold = Math.max(1, Math.min(8, gapSpecs.length))
      }
      else {
        coverageThreshold = 3
      }

      // Load objective-to-source coverage links for the active gap objectives.
      const relevantSnapshotObjectives = new Map<string, string[]>()
      for (const objective of activeObjectives.slice(0, 8)) {
        const links = await ctx.db
          .query('learnObjectiveSources')
          .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q
            .eq('userId', args.tokenIdentifier)
            .eq('objectiveId', objective._id))
          .take(EXISTING_ACCEPTED_SCAN_LIMIT)
        for (const link of links) {
          if (link.coverage === 'strong' || link.coverage === 'partial') {
            const key = String(link.sourceSnapshotId)
            const list = relevantSnapshotObjectives.get(key) ?? []
            list.push(String(objective._id))
            relevantSnapshotObjectives.set(key, list)
          }
        }
      }

      const acceptedSnapshots = await ctx.db
        .query('learnSourceSnapshots')
        .withIndex('by_userId_and_voidId_and_effective_and_status_and_purgedAt', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('learningVoidId', scope.learningVoidId)
          .eq('effectiveStatus', 'user_accepted')
          .eq('status', 'user_accepted')
          .eq('evidencePurgedAt', undefined))
        .take(EXISTING_ACCEPTED_SCAN_LIMIT)

      const combinedAcceptedSnapshots = [...acceptedSnapshots]
      if (combinedAcceptedSnapshots.length < EXISTING_ACCEPTED_SCAN_LIMIT) {
        const legacyAccepted = await ctx.db
          .query('learnSourceSnapshots')
          .withIndex('by_userId_and_voidId_and_effective_and_status_and_purgedAt', q => q
            .eq('userId', args.tokenIdentifier)
            .eq('learningVoidId', scope.learningVoidId)
            .eq('effectiveStatus', undefined)
            .eq('status', 'user_accepted')
            .eq('evidencePurgedAt', undefined))
          .take(EXISTING_ACCEPTED_SCAN_LIMIT - combinedAcceptedSnapshots.length)
        const seenIds = new Set(combinedAcceptedSnapshots.map(row => String(row._id)))
        for (const row of legacyAccepted) {
          if (!seenIds.has(String(row._id))) {
            seenIds.add(String(row._id))
            combinedAcceptedSnapshots.push(row)
          }
        }
      }

      const latestSnapshotByIdentity = new Map<string, Doc<'learnSourceSnapshots'>>()
      for (const snapshot of combinedAcceptedSnapshots) {
        if (
          snapshot.evidencePurgedAt !== undefined
          || snapshot.conflictStatus === 'unresolved'
          || snapshot.rightsStatus === 'prohibited'
        ) {
          continue
        }
        const identityKey = String(snapshot.sourceIdentityId)
        const existing = latestSnapshotByIdentity.get(identityKey)
        if (
          !existing
          || snapshot.revision > existing.revision
          || (snapshot.revision === existing.revision && (snapshot.recordRevision ?? 0) > (existing.recordRevision ?? 0))
          || (snapshot.revision === existing.revision
            && (snapshot.recordRevision ?? 0) === (existing.recordRevision ?? 0)
            && snapshot._creationTime > existing._creationTime)
        ) {
          latestSnapshotByIdentity.set(identityKey, snapshot)
        }
      }

      for (const snapshot of latestSnapshotByIdentity.values()) {
        const sourceIdentity = await ctx.db.get(snapshot.sourceIdentityId)
        if (
          !sourceIdentity
          || sourceIdentity.userId !== args.tokenIdentifier
          || sourceIdentity.learningVoidId !== scope.learningVoidId
          || sourceIdentity.tombstonedAt !== undefined
        ) {
          continue
        }

        const linkedObjectiveIds = relevantSnapshotObjectives.get(String(snapshot._id))
        const excerptRow = await ctx.db
          .query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q
            .eq('userId', args.tokenIdentifier)
            .eq('sourceSnapshotId', snapshot._id)
            .eq('evidencePurgedAt', undefined))
          .first()
        const retainedExcerpt = excerptRow?.rightsStatus === 'permitted' && excerptRow.excerpt?.trim()
          ? excerptRow.excerpt.trim()
          : undefined

        if (sourceIdentity.origin === 'folder_document') {
          if (!sourceIdentity.folderDocumentId) continue
          const doc = await ctx.db.get(sourceIdentity.folderDocumentId)
          const docFolder = doc ? await getLiveFolder(ctx, args.tokenIdentifier, doc.folderId) : null
          if (!doc || doc.userId !== args.tokenIdentifier || doc.status !== 'success' || !docFolder || !documentMatchesSnapshot(doc, snapshot)) {
            continue
          }
          const title = snapshot.filename?.trim() || doc.filename?.trim() || sourceIdentity.title?.trim() || 'Folder document'
          const folderCandidate: DiscoveryCandidate = {
            id: `accepted:folder:${String(snapshot.sourceIdentityId)}`,
            title,
            url: `folder-doc:${String(doc._id)}`,
            sourceKind: 'folder_document',
            sourceSnapshotId: String(snapshot._id),
            ...(linkedObjectiveIds ? { objectiveIds: linkedObjectiveIds } : {}),
            snippet: retainedExcerpt ?? title,
            lane: 'existing_accepted',
            provenanceTier: 'T0',
            rightsStatus: snapshot.rightsStatus ?? 'permitted',
            attribution: 'Accepted folder document',
            publisher: 'Folder Library',
            costMicroUsd: 0,
            publisherFetchVerified: true,
            ...(snapshot.contentHash ? { verifiedContentHash: snapshot.contentHash } : {}),
            ...(snapshot.contentType ? { verifiedContentType: snapshot.contentType } : {}),
            ...(retainedExcerpt ? { verifiedExcerpt: retainedExcerpt } : {}),
            ...(snapshot.rightsProvenance ? { verifiedRightsProvenance: snapshot.rightsProvenance } : {}),
          }
          if (!matchesObjectiveGapRelevance(folderCandidate, gapTerms)) {
            continue
          }
          existingAcceptedCandidates.push(folderCandidate)
          acceptedSnapshotPins.push({
            sourceSnapshotId: snapshot._id,
            expectedRevision: snapshot.revision,
            ...(snapshot.recordRevision !== undefined ? { expectedRecordRevision: snapshot.recordRevision } : {}),
            ...(snapshot.contentHash !== undefined ? { expectedContentHash: snapshot.contentHash } : {}),
          })
          continue
        }

        const rawPublicLocator = snapshot.publicLocator ?? sourceIdentity.publicLocator ?? sourceIdentity.canonicalUrl
        const canonicalPublic = rawPublicLocator ? canonicalizeDiscoveryUrl(rawPublicLocator) : null
        if (!canonicalPublic || await isPhaseGSnapshotWithdrawn(ctx, snapshot, sourceIdentity)) continue
        const parsedPublic = new URL(canonicalPublic)
        const originOnlyUrl = `${parsedPublic.origin}/`
        if (sourceIdentity.canonicalUrl) {
          const canonicalFull = canonicalizeDiscoveryUrl(sourceIdentity.canonicalUrl)
          if (canonicalFull) existingAcceptedExcludeUrls.push(canonicalFull)
        }
        const snapReprKey = await sourceRepresentationRightsKey(sourceIdentity.canonicalUrl ?? snapshot.privateLocator ?? canonicalPublic)
        if (snapReprKey) existingAcceptedExcludeRepresentationKeys.push(snapReprKey)
        const hostname = parsedPublic.hostname
        const title = snapshot.filename?.trim() || sourceIdentity.title?.trim() || hostname
        const webCandidate: DiscoveryCandidate = {
          id: `accepted:${String(snapshot.sourceIdentityId)}`,
          ...(snapReprKey ? { representationKey: snapReprKey } : {}),
          title,
          url: originOnlyUrl,
          sourceKind: 'web',
          sourceSnapshotId: String(snapshot._id),
          ...(linkedObjectiveIds ? { objectiveIds: linkedObjectiveIds } : {}),
          snippet: retainedExcerpt ?? title,
          lane: 'existing_accepted',
          provenanceTier: 'T0',
          rightsStatus: snapshot.rightsStatus ?? 'unknown',
          attribution: hostname,
          publisher: hostname,
          costMicroUsd: 0,
          publisherFetchVerified: true,
          ...(snapshot.contentHash ? { verifiedContentHash: snapshot.contentHash } : {}),
          ...(snapshot.contentType ? { verifiedContentType: snapshot.contentType } : {}),
          ...(retainedExcerpt ? { verifiedExcerpt: retainedExcerpt } : {}),
          ...(snapshot.rightsProvenance ? { verifiedRightsProvenance: snapshot.rightsProvenance } : {}),
        }
        if (!matchesObjectiveGapRelevance(webCandidate, gapTerms)) {
          continue
        }
        existingAcceptedCandidates.push(webCandidate)
        acceptedSnapshotPins.push({
          sourceSnapshotId: snapshot._id,
          expectedRevision: snapshot.revision,
          ...(snapshot.recordRevision !== undefined ? { expectedRecordRevision: snapshot.recordRevision } : {}),
          ...(snapshot.contentHash !== undefined ? { expectedContentHash: snapshot.contentHash } : {}),
        })
      }
    }

    // ADR-0011 / A12: Shared public source cache lookup using search index BEFORE .take(...)
    // so 32 unrelated cached rows can never hide a relevant cached source.
    const sharedPublicCandidates: DiscoveryCandidate[] = []
    if (LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache && !ledgerUnavailableReason && gapTerms.length > 0) {
      const searchQueryText = gapTerms.slice(0, 12).join(' ')
      const indexedRows = await ctx.db
        .query('phaseGSharedPublicSources')
        .withSearchIndex('search_shared_public_sources', q => q
          .search('searchText', searchQueryText)
          .eq('rightsStatus', 'permitted'))
        .take(SHARED_SOURCE_SCAN_LIMIT)
      // Fallback for legacy pre-A12 rows without searchText (only if search returned < SHARED_SOURCE_SCAN_LIMIT).
      // Use by_rightsStatus_and_expiresAt so canonical prohibited tombstones never starve permitted cache rows.
      const cachedRows = [...indexedRows]
      if (cachedRows.length < SHARED_SOURCE_SCAN_LIMIT) {
        const seenSharedIds = new Set(cachedRows.map(row => String(row._id)))
        const recentRows = await ctx.db
          .query('phaseGSharedPublicSources')
          .withIndex('by_rightsStatus_and_expiresAt', q => q
            .eq('rightsStatus', 'permitted')
            .gt('expiresAt', now).lt('expiresAt', Number.MAX_SAFE_INTEGER))
          .take(SHARED_SOURCE_SCAN_LIMIT - cachedRows.length)
        for (const row of recentRows) {
          if (!seenSharedIds.has(String(row._id))) {
            seenSharedIds.add(String(row._id))
            cachedRows.push(row)
          }
        }
      }
      const sharedCandidateIndexByReprKey = new Map<string, { index: number, canonical: boolean }>()
      for (const row of cachedRows) {
        if (isPhaseGMetaKey(row.canonicalUrl) || row.rightsStatus !== 'permitted' || row.expiresAt <= now || !row.verifiedExcerpt.trim()) continue
        const liveGrants = await readLiveSharedCacheGrants(ctx, row)
        if (!liveGrants) continue
        const rightsProvenance = row.rightsProvenance === 'link_license' || row.rightsProvenance === 'html_license'
          ? row.rightsProvenance
          : 'none'
        const normalizedCanonical = deriveCanonicalRightsUrl(row.canonicalUrl)
        const sharedReprKey = await sourceRepresentationRightsKey(row.canonicalUrl)
        const isCanonicalRow = normalizedCanonical !== null && row.canonicalUrl === normalizedCanonical
        const candidate: DiscoveryCandidate = {
          id: `shared:${String(row._id)}`,
          ...(sharedReprKey ? { representationKey: sharedReprKey } : {}),
          cachePin: await cacheRevision(row),
          ...(liveGrants.length ? { grants: liveGrants } : {}),
          title: row.title,
          verifiedTitle: row.title,
          url: row.canonicalUrl,
          publicLocator: row.publicLocator,
          sourceKind: 'web',
          snippet: row.verifiedExcerpt,
          lane: 'shared_public_source',
          provenanceTier: 'T1',
          rightsStatus: 'permitted',
          ...(row.license ? { license: row.license } : {}),
          ...(row.licenseUrl ? { licenseUrl: row.licenseUrl } : {}),
          attribution: row.attribution,
          ...(row.publisher ? { publisher: row.publisher } : {}),
          ...(row.doi ? { doi: row.doi } : {}),
          ...(row.citationUrls ? { citationUrls: row.citationUrls } : {}),
          costMicroUsd: 0,
          publisherFetchVerified: true,
          verifiedContentHash: row.contentHash,
          rightsRevision: row.rightsRevision,
          verifiedContentType: row.contentType,
          verifiedExcerpt: row.verifiedExcerpt,
          verifiedRightsProvenance: rightsProvenance,
        }
        if (matchesObjectiveGapRelevance(candidate, gapTerms)) {
          if (sharedReprKey) {
            const existingSlot = sharedCandidateIndexByReprKey.get(sharedReprKey)
            if (existingSlot) {
              if (isCanonicalRow && !existingSlot.canonical) {
                sharedPublicCandidates[existingSlot.index] = candidate
                existingSlot.canonical = true
              }
              continue
            }
            sharedCandidateIndexByReprKey.set(sharedReprKey, { index: sharedPublicCandidates.length, canonical: isCanonicalRow })
          }
          sharedPublicCandidates.push(candidate)
        }
      }
    }

    return {
      enabled: true as const,
      admitted: true as const,
      ...(ledgerUnavailableReason ? { ledgerUnavailableReason } : {}),
      derivedSearchQuery,
      gapTerms,
      gapSpecs,
      coverageThreshold,
      ...(orientationTopicContext ? { orientationTopicContext } : {}),
      existingAcceptedCandidates,
      existingAcceptedExcludeUrls,
      existingAcceptedExcludeRepresentationKeys,
      acceptedSnapshotPins,
      sharedPublicCandidates,
    }
  },
})

/**
 * Pre-delivery authority re-check query (preserved for read-only verification).
 */
export const verifyDiscoveryDeliveryAuthority = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    teachingScope: v.optional(phaseGTeachingScopeValidator),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    acceptedSnapshotPins: v.optional(v.array(acceptedSnapshotPinValidator)),
    deadlineAt: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return { admitted: false as const, reason: 'phase_g_disabled' as const }
    }
    const scope = normalizeTeachingScopeArgs(args)
    if (scope.kind === 'blueprint') {
      await assertUnloadedPilotRoots(
        ctx,
        args.tokenIdentifier,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
      )
      await assertInternalPilotGenerationAllowed(
        ctx,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
        args.tokenIdentifier,
      )
    }
    else {
      await assertOrdinaryOwnerScope(ctx, args.tokenIdentifier)
    }
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return { admitted: false as const, reason: 'account_deletion_active' as const }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return { admitted: false as const, reason: 'learn_v2_access_denied' as const }
    }
    try {
      if (scope.kind === 'blueprint') {
        await requireCurrentPhaseGBlueprint(
          ctx,
          args.tokenIdentifier,
          scope.learningVoidId,
          scope.blueprintRevisionId,
          scope.expectedVoidRevision,
          scope.expectedBlueprintRecordRevision,
        )
      }
      else {
        await requireCurrentFolderlessVoid(
          ctx,
          args.tokenIdentifier,
          scope.folderlessVoidId,
          scope.expectedVoidRevision,
        )
      }
    }
    catch (error) {
      if (error instanceof ConvexError) throw error
      const message = error instanceof Error ? error.message : ''
      return {
        admitted: false as const,
        reason: message.includes('source policy')
          ? 'source_policy_folder_only' as const
          : 'scope_changed_before_delivery' as const,
      }
    }
    const now = resolveNowMs(args.nowMs)
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      return { admitted: false as const, reason: 'assessment_help_denied' as const }
    }
    if (await hasPendingPhaseGProvenanceBackfillOverflow(ctx)) {
      return { admitted: false as const, reason: 'provenance_backfill_required' as const }
    }
    if (await hasPendingPhaseGDownstreamBackfillOverflow(ctx)) {
      return { admitted: false as const, reason: 'downstream_provenance_backfill_required' as const }
    }
    if (scope.kind === 'blueprint' && args.acceptedSnapshotPins && args.acceptedSnapshotPins.length > 0) {
      const pinsValid = await verifyAcceptedSnapshotPins(ctx, args.tokenIdentifier, scope.learningVoidId, args.acceptedSnapshotPins)
      if (!pinsValid) {
        return { admitted: false as const, reason: 'accepted_source_revoked_before_delivery' as const }
      }
    }
    if (args.deadlineAt !== undefined && now >= args.deadlineAt) {
      return { admitted: false as const, reason: 'run_deadline_exceeded' as const }
    }
    return { admitted: true as const }
  },
})

const candidateAuthorityFields = {
  canonicalUrl: v.string(),
  representationKey: v.optional(v.string()),
  rightsRevision: v.optional(v.number()),
  cachePin: v.optional(v.string()),
  grants: v.optional(v.array(v.object({ key: v.string(), revision: v.number(), id: v.string(), pathOnly: v.optional(v.literal(true)) }))),
}

/**
 * Atomic delivery revalidation & `deliverHelp` commitment (#830 / ADR-0007 / ADR-0009):
 * Re-verifies live entitlement, account-deletion tombstone, teaching scope,
 * `sourcePolicy !== 'folder_only'`, live open-assessment state, server-only
 * accepted-snapshot revision pins, and deadline in the SAME Convex mutation
 * transaction that commits `deliverHelp` exposure/intervening-learning state.
 */
export const commitDiscoveryDeliveryAuthority = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    teachingScope: phaseGTeachingScopeValidator,
    idempotencyKey: v.string(),
    acceptedSnapshotPins: v.array(acceptedSnapshotPinValidator),
    candidatePins: v.optional(v.array(v.object({
      ...candidateAuthorityFields,
      verifiedContentHash: v.optional(v.string()),
      folderlessSourceId: v.optional(v.id('phaseGFolderlessSources')),
    }))),
    deliverHelp: v.boolean(),
    folderlessDelivery: v.optional(v.object({
      stage: v.union(
        v.literal('empty'),
        v.literal('discovery'),
        v.literal('lesson'),
        v.literal('not-measurable'),
        v.literal('recovery'),
      ),
      candidates: v.array(v.object({
        ...candidateAuthorityFields,
        publicLocator: v.string(),
        title: v.string(),
        attribution: v.string(),
        publisher: v.optional(v.string()),
        license: v.optional(v.string()),
        licenseUrl: v.optional(v.string()),
        rightsStatus: v.union(v.literal('permitted'), v.literal('unknown')),
        rightsProvenance: v.optional(v.union(v.literal('link_license'), v.literal('html_license'), v.literal('none'))),
        verifiedContentHash: v.string(),
        verifiedContentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
        verifiedExcerpt: v.string(),
      })),
    })),
    deadlineAt: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return { admitted: false as const, reason: 'phase_g_disabled' as const }
    }
    const scope = normalizeTeachingScopeArgs({ teachingScope: args.teachingScope })
    if (scope.kind === 'blueprint') {
      await assertUnloadedPilotRoots(
        ctx,
        args.tokenIdentifier,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
      )
      await assertInternalPilotGenerationAllowed(
        ctx,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
        args.tokenIdentifier,
      )
    }
    else {
      // A4: Enforce consistent live owner-pilot guard on atomic folderless delivery.
      await assertOrdinaryOwnerScope(ctx, args.tokenIdentifier)
    }
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return { admitted: false as const, reason: 'account_deletion_active' as const }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return { admitted: false as const, reason: 'learn_v2_access_denied' as const }
    }
    let folderlessVoid: Doc<'phaseGFolderlessVoids'> | null = null
    try {
      if (scope.kind === 'blueprint') {
        await requireCurrentPhaseGBlueprint(
          ctx,
          args.tokenIdentifier,
          scope.learningVoidId,
          scope.blueprintRevisionId,
          scope.expectedVoidRevision,
          scope.expectedBlueprintRecordRevision,
        )
      }
      else {
        folderlessVoid = await requireCurrentFolderlessVoid(
          ctx,
          args.tokenIdentifier,
          scope.folderlessVoidId,
          scope.expectedVoidRevision,
        )
      }
    }
    catch (error) {
      if (error instanceof ConvexError) throw error
      const message = error instanceof Error ? error.message : ''
      return {
        admitted: false as const,
        reason: message.includes('source policy')
          ? 'source_policy_folder_only' as const
          : 'scope_changed_before_delivery' as const,
      }
    }
    const now = resolveNowMs(args.nowMs)
    // Revalidate BOTH source & downstream provenance migration gates before
    // help admission or folderless candidate persistence so carried discovery
    // deliveries cannot bypass incomplete pre-activation migration (#855 / #817).
    const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
    if (!backfillReady.ok) {
      return { admitted: false as const, reason: backfillReady.reason }
    }
    const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
    if (!downstreamBackfillReady.ok) {
      return { admitted: false as const, reason: downstreamBackfillReady.reason }
    }
    if (scope.kind === 'blueprint' && args.acceptedSnapshotPins.length > 0) {
      const pinsValid = await verifyAcceptedSnapshotPins(ctx, args.tokenIdentifier, scope.learningVoidId, args.acceptedSnapshotPins)
      if (!pinsValid) {
        return { admitted: false as const, reason: 'accepted_source_revoked_before_delivery' as const }
      }
    }
    const openAssessment = await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)
    if (args.deadlineAt !== undefined && now >= args.deadlineAt) {
      if (openAssessment) {
        if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
          const helpAdmission = await admitScopedLearnHelpForOwner(
            ctx,
            args.tokenIdentifier,
            {
              version: LEARN_HELP_ADMISSION_VERSION,
              kind: 'search',
              scope: scope.kind === 'blueprint'
                ? { references: [{ kind: 'learning_void', id: scope.learningVoidId }] }
                : null,
              idempotencyKey: await helpAdmissionKey('action:search', args.idempotencyKey),
            },
            false,
          )
          if (helpAdmission.status === 'denied') {
            return { admitted: false as const, reason: helpAdmission.reasonCode }
          }
        }
        return { admitted: false as const, reason: 'assessment_help_denied' as const }
      }
      return { admitted: false as const, reason: 'run_deadline_exceeded' as const }
    }

    // Decide what the caller may actually return before committing practice
    // exposure. A denied assessment still journals the attempted request.
    const suppressedCanonicalUrlsSet = new Set<string>()
    const suppressedRepresentationKeysSet = new Set<string>()
    const suppressedFolderlessSourceIdsSet = new Set<string>()
    const pins = [...(args.candidatePins ?? []), ...(args.folderlessDelivery?.candidates ?? [])]
    const liveEntries: Array<{ url: string, reprKey?: string, folderlessSourceId?: string }> = []
    for (const pin of pins) {
      const url = deriveCanonicalRepresentationUrl(pin.canonicalUrl)
      if (!url) continue
      const derivedUrlReprKey = await sourceRepresentationRightsKey(url)
      let ownerSourceWithdrawn = false
      let expectedReprKey: string | undefined
      let folderlessSourceId: string | undefined
      if ('folderlessSourceId' in pin && pin.folderlessSourceId) {
        folderlessSourceId = String(pin.folderlessSourceId)
        const ownerSource = scope.kind === 'folderless_first_lesson' && folderlessVoid
          ? await ctx.db.get(pin.folderlessSourceId)
          : null
        expectedReprKey = ownerSource?.representationKey
          ?? ownerSource?.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
          ?? pin.representationKey
          ?? pin.grants?.find(g => g.key.startsWith('repr:'))?.key
          ?? (ownerSource ? await sourceRepresentationRightsKey(ownerSource.canonicalUrl ?? ownerSource.publicLocator) : null)
          ?? derivedUrlReprKey
          ?? undefined
        ownerSourceWithdrawn = !ownerSource
          || ownerSource.userId !== args.tokenIdentifier
          || ownerSource.folderlessVoidId !== folderlessVoid?._id
          || ownerSource.tier !== 'T0'
          || ownerSource.rightsStatus !== 'permitted'
          || (pin.verifiedContentHash !== undefined && ownerSource.verifiedContentHash !== pin.verifiedContentHash)
          || await isFolderlessSourceWithdrawn(ctx, ownerSource)
      }
      else {
        expectedReprKey = pin.representationKey ?? derivedUrlReprKey ?? undefined
      }
      if (ownerSourceWithdrawn || ('rightsStatus' in pin && pin.rightsStatus !== 'permitted')
        || !await canDeliverSource(ctx, { ...pin, ...(expectedReprKey ? { expectedReprKey } : {}) }, now)) {
        if (folderlessSourceId) suppressedFolderlessSourceIdsSet.add(folderlessSourceId)
        if (expectedReprKey) suppressedRepresentationKeysSet.add(expectedReprKey)
        // Preserve query-stripped canonical URL suppression ONLY when the pin actually
        // targets that exact representation (never let one query sibling poison bare /path or another sibling).
        if (!expectedReprKey || !derivedUrlReprKey || expectedReprKey === derivedUrlReprKey) {
          suppressedCanonicalUrlsSet.add(url)
        }
      }
      else {
        liveEntries.push({
          url,
          ...(expectedReprKey ? { reprKey: expectedReprKey } : {}),
          ...(folderlessSourceId ? { folderlessSourceId } : {}),
        })
      }
    }
    const hasSurvivor = (scope.kind === 'blueprint' && args.acceptedSnapshotPins.length > 0)
      || liveEntries.some(entry =>
        !(entry.folderlessSourceId && suppressedFolderlessSourceIdsSet.has(entry.folderlessSourceId))
        && !(entry.reprKey && suppressedRepresentationKeysSet.has(entry.reprKey))
        && (entry.reprKey ? true : !suppressedCanonicalUrlsSet.has(entry.url)))

    if (args.deliverHelp && LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const helpAdmission = await admitScopedLearnHelpForOwner(
        ctx,
        args.tokenIdentifier,
        {
          version: LEARN_HELP_ADMISSION_VERSION,
          kind: 'search',
          scope: scope.kind === 'blueprint'
            ? { references: [{ kind: 'learning_void', id: scope.learningVoidId }] }
            : null,
          idempotencyKey: await helpAdmissionKey('action:search', args.idempotencyKey),
        },
        !openAssessment && hasSurvivor,
      )
      if (helpAdmission.status === 'denied') {
        return { admitted: false as const, reason: helpAdmission.reasonCode }
      }
    }

    if (openAssessment) {
      return { admitted: false as const, reason: 'assessment_help_denied' as const }
    }

    // A4 + A9 + A13: Atomically persist verified T1 folderless candidates inside
    // the SAME delivery authority transaction, deduplicated by canonical URL +
    // verified content hash, bound to intentRevision, with stable opaque `cand:...` IDs.
    const persistedFolderlessSources: Array<{
      canonicalUrl: string
      representationKey: string
      publicSourceId: string
      sourceId: Id<'phaseGFolderlessSources'>
      revision: number
    }> = []
    let folderlessVoidRevision: number | undefined

    if (scope.kind === 'folderless_first_lesson' && folderlessVoid && args.folderlessDelivery) {
      const currentIntentRevision = folderlessVoid.intentRevision ?? 1
      const existingSources = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('folderlessVoidId', folderlessVoid!._id))
        .take(MAX_FOLDERLESS_SOURCES_PER_VOID)

      const existingByDedupKey = new Map<string, Doc<'phaseGFolderlessSources'>>()
      const seenHashes = new Set<string>()
      let hasActiveSource = false
      for (const row of existingSources) {
        const rowIdentity = row.representationKey
          ?? row.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
          ?? await sourceRepresentationRightsKey(row.canonicalUrl ?? row.publicLocator)
        const rowCanonicallyWithdrawn = await isFolderlessSourceWithdrawn(ctx, row)
        const rowHash = row.verifiedContentHash.trim().toLowerCase()
        if (rowIdentity && rowHash) {
          existingByDedupKey.set(`${rowIdentity}|${rowHash}`, row)
        }
        const isActiveNonProhibited = !rowCanonicallyWithdrawn
          && (row.intentRevision === undefined || row.intentRevision === currentIntentRevision || row.tier === 'T0')
        if (rowHash && isActiveNonProhibited) {
          seenHashes.add(rowHash)
          hasActiveSource = true
        }
      }

      let recorded = 0
      let refreshed = 0
      const emittedSourceIds = new Set<string>()
      const recordEmitted = (entry: {
        canonicalUrl: string
        representationKey: string
        publicSourceId: string
        sourceId: Id<'phaseGFolderlessSources'>
        revision: number
      }) => {
        const key = String(entry.sourceId)
        if (emittedSourceIds.has(key)) return
        emittedSourceIds.add(key)
        persistedFolderlessSources.push(entry)
      }
      for (const candidate of args.folderlessDelivery.candidates) {
        const canonical = canonicalizeDiscoveryUrl(candidate.canonicalUrl)
        const sanitizedCanonical = canonical ? deriveCanonicalRightsUrl(canonical) : null
        const publicLoc = deriveCanonicalRightsUrl(candidate.publicLocator) ?? sanitizedCanonical
        const contentHash = candidate.verifiedContentHash.trim()
        const excerpt = candidate.verifiedExcerpt.trim()
        if (!canonical || !sanitizedCanonical || !publicLoc || !contentHash || !excerpt) continue

        // Refuse/suppress any candidate whose canonical representation is withdrawn.
        const sharedReprUrl = deriveCanonicalRepresentationUrl(canonical)
        const reprKey = await sourceRepresentationRightsKey(canonical)
        if (!sharedReprUrl || !reprKey || candidate.rightsStatus !== 'permitted'
          || suppressedRepresentationKeysSet.has(reprKey)
          || suppressedCanonicalUrlsSet.has(sharedReprUrl)) {
          continue
        }

        const rightsKey = await sourceRightsKey(canonical) ?? undefined
        const storedGrants: StoredRightsGrant[] | undefined = candidate.grants?.length
          ? candidate.grants.slice(0, 12).map(({ key, revision, pathOnly }) => ({
              key,
              revision,
              ...(pathOnly ? { pathOnly } : {}),
            }))
          : undefined
        const grantsMatchExisting = (existingGrants: readonly StoredRightsGrant[] | undefined) => {
          const left = existingGrants ?? []
          const right = storedGrants ?? []
          return left.length === right.length && left.every((grant, idx) =>
            grant.key === right[idx]?.key
            && grant.revision === right[idx]?.revision
            && Boolean(grant.pathOnly) === Boolean(right[idx]?.pathOnly))
        }
        const normalizedCandidateLicense = candidate.license?.trim() ? candidate.license.trim().slice(0, 80) : undefined
        const dedupKey = `${reprKey}|${contentHash.toLowerCase()}`
        const existingMatch = existingByDedupKey.get(dedupKey)
        if (existingMatch) {
          const publicSourceId = existingMatch.publicSourceId ?? await computeOpaquePublicSourceId(canonical, contentHash)
          const needsRefresh = existingMatch.rightsStatus !== 'permitted'
            || (existingMatch.rightsRevision ?? 0) !== (candidate.rightsRevision ?? 0)
            || !grantsMatchExisting(existingMatch.rightsGrants)
            || existingMatch.license !== normalizedCandidateLicense
            || existingMatch.canonicalUrl !== sanitizedCanonical
            || existingMatch.publicLocator !== publicLoc
            || existingMatch.representationKey !== reprKey
            || (existingMatch.tier !== 'T0'
              && existingMatch.intentRevision !== undefined
              && existingMatch.intentRevision !== currentIntentRevision)
          if (needsRefresh) {
            const displayHost = new URL(sanitizedCanonical).hostname
            const nextRevision = existingMatch.revision + 1
            const refreshedTitle = candidate.title.trim().slice(0, 300) || displayHost
            const refreshedAttribution = candidate.attribution.trim().slice(0, 240) || displayHost
            const refreshedPublisher = candidate.publisher?.trim() ? candidate.publisher.trim().slice(0, 160) : undefined
            const refreshedLicense = normalizedCandidateLicense
            const refreshedLicenseUrl = candidate.licenseUrl
              ? (canonicalizeDiscoveryUrl(candidate.licenseUrl) ?? undefined)
              : undefined
            const refreshedExcerpt = excerpt.slice(0, 2_000)
            const replacement = {
              publicSourceId,
              canonicalUrl: sanitizedCanonical,
              representationKey: reprKey,
              rightsRevision: candidate.rightsRevision,
              rightsKey,
              rightsGrants: storedGrants,
              hasRedirectHops: (storedGrants && storedGrants.length > 1) || Boolean(rightsKey) ? true as const : undefined,
              intentRevision: currentIntentRevision,
              displayHost,
              title: refreshedTitle,
              publicLocator: publicLoc,
              attribution: refreshedAttribution,
              publisher: refreshedPublisher,
              license: refreshedLicense,
              licenseUrl: refreshedLicenseUrl,
              rightsStatus: candidate.rightsStatus,
              rightsProvenance: candidate.rightsProvenance,
              verifiedContentType: candidate.verifiedContentType,
              verifiedExcerpt: refreshedExcerpt,
              tier: 'T1' as const,
              promotedAt: undefined,
              hasEntailmentVerifiedT0Block: false,
              verifiedTeachingBlockId: undefined,
              verifiedBlockAt: undefined,
              revision: nextRevision,
              updatedAt: now,
            }
            await ctx.db.patch(existingMatch._id, replacement)
            existingByDedupKey.set(dedupKey, { ...existingMatch, ...replacement })
            seenHashes.add(contentHash.toLowerCase())
            hasActiveSource = true
            refreshed++
            recordEmitted({
              canonicalUrl: canonical,
              representationKey: reprKey,
              publicSourceId,
              sourceId: existingMatch._id,
              revision: nextRevision,
            })
            continue
          }
          if (!existingMatch.publicSourceId) {
            await ctx.db.patch(existingMatch._id, { publicSourceId, updatedAt: now })
          }
          hasActiveSource = true
          recordEmitted({
            canonicalUrl: canonical,
            representationKey: reprKey,
            publicSourceId,
            sourceId: existingMatch._id,
            revision: existingMatch.revision,
          })
          continue
        }
        if (existingSources.length + recorded >= MAX_FOLDERLESS_SOURCES_PER_VOID) continue
        if (seenHashes.has(contentHash.toLowerCase())) continue

        const publicSourceId = await computeOpaquePublicSourceId(canonical, contentHash)
        const displayHost = new URL(sanitizedCanonical).hostname
        const sourceId = await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: args.tokenIdentifier,
          folderlessVoidId: folderlessVoid._id,
          sourceKey: publicSourceId,
          publicSourceId,
          canonicalUrl: sanitizedCanonical,
          representationKey: reprKey,
          rightsRevision: candidate.rightsRevision,
          rightsKey,
          ...(storedGrants ? { rightsGrants: storedGrants } : {}),
          ...((storedGrants && storedGrants.length > 1) || rightsKey ? { hasRedirectHops: true as const } : {}),
          intentRevision: currentIntentRevision,
          tier: 'T1',
          originalTier: 'T1',
          title: candidate.title.trim().slice(0, 300) || displayHost,
          displayHost,
          publicLocator: publicLoc,
          attribution: candidate.attribution.trim().slice(0, 240) || displayHost,
          ...(candidate.publisher?.trim() ? { publisher: candidate.publisher.trim().slice(0, 160) } : {}),
          ...(candidate.license?.trim() ? { license: candidate.license.trim().slice(0, 80) } : {}),
          ...(candidate.licenseUrl && canonicalizeDiscoveryUrl(candidate.licenseUrl)
            ? { licenseUrl: canonicalizeDiscoveryUrl(candidate.licenseUrl)! }
            : {}),
          rightsStatus: candidate.rightsStatus,
          ...(candidate.rightsProvenance ? { rightsProvenance: candidate.rightsProvenance } : {}),
          verifiedContentHash: contentHash.slice(0, 128),
          verifiedContentType: candidate.verifiedContentType,
          verifiedExcerpt: excerpt.slice(0, 2_000),
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        seenHashes.add(contentHash.toLowerCase())
        hasActiveSource = true
        recorded++
        recordEmitted({
          canonicalUrl: canonical,
          representationKey: reprKey,
          publicSourceId,
          sourceId,
          revision: 1,
        })
      }

      if (recorded > 0 || refreshed > 0) {
        const ownerRow = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.tokenIdentifier))
          .unique()
        if (ownerRow && ownerRow.hasPhaseGFolderlessRecords !== true) {
          await ctx.db.patch(ownerRow._id, { hasPhaseGFolderlessRecords: true })
        }
      }

      const resolvedStage = args.folderlessDelivery.stage === 'lesson' && !hasActiveSource
        ? 'not-measurable' as const
        : args.folderlessDelivery.stage

      folderlessVoidRevision = folderlessVoid.revision
      if (
        recorded > 0
        || refreshed > 0
        || folderlessVoid.stage !== resolvedStage
        || folderlessVoid.lastDiscoveryIntentRevision !== currentIntentRevision
      ) {
        folderlessVoidRevision = folderlessVoid.revision + 1
        await ctx.db.patch(folderlessVoid._id, {
          stage: resolvedStage,
          lastDiscoveryIntentRevision: currentIntentRevision,
          revision: folderlessVoidRevision,
          updatedAt: now,
        })
      }
    }

    const suppressedCanonicalUrls = [...suppressedCanonicalUrlsSet]
    const suppressedRepresentationKeys = [...suppressedRepresentationKeysSet]
    const suppressedFolderlessSourceIds = [...suppressedFolderlessSourceIdsSet]
    return {
      admitted: true as const,
      ...(folderlessVoidRevision !== undefined ? { folderlessVoidRevision } : {}),
      ...(persistedFolderlessSources.length > 0 ? { persistedFolderlessSources } : {}),
      ...(suppressedCanonicalUrls.length > 0 ? { suppressedCanonicalUrls } : {}),
      ...(suppressedRepresentationKeys.length > 0 ? { suppressedRepresentationKeys } : {}),
      ...(suppressedFolderlessSourceIds.length > 0 ? { suppressedFolderlessSourceIds } : {}),
    }
  },
})

/**
 * Single-transaction reservation & sealed single-use dispatch permit (ADR-0014):
 * Requires a versioned, owner-approved provider account profile, commits both
 * the provider accounting window allowance AND the shared USD 25/mo UTC spend
 * month ceiling (with headroom, rollover carryover, and legacy quota checks)
 * before emitting a single-use permit for egress.
 */
export const reserveAndSealDispatchPermit = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    teachingScope: v.optional(phaseGTeachingScopeValidator),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    voidScopeKey: v.optional(v.string()),
    discoveryRunKey: v.optional(v.string()),
    provider: phaseGProviderValidator,
    providerAccountKey: v.optional(v.string()),
    providerProfileVersion: v.optional(v.string()),
    // M1: Retained optional legacy base args for exact off-mode wire compatibility.
    providerWindowKey: v.optional(v.string()),
    providerWindowStartsAt: v.optional(v.number()),
    providerWindowEndsAt: v.optional(v.number()),
    providerMaxRequests: v.optional(v.number()),
    providerMaxSpendMicroUsd: v.optional(v.number()),
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    queryFingerprint: v.optional(v.string()),
    queryDigest: v.optional(v.string()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('phase_g_disabled'),
      }
    }
    // Enforce live lane capability switch at reservation time so mid-flight
    // rollback of paidOverflowExaLite (or any lane) immediately blocks new holds.
    if (!isProviderLaneEnabled(args.provider)) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_lane_disabled'),
      }
    }

    const scope = normalizeTeachingScopeArgs(args)
    if (scope.kind === 'blueprint') {
      await assertUnloadedPilotRoots(
        ctx,
        args.tokenIdentifier,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
      )
      await assertInternalPilotGenerationAllowed(
        ctx,
        [
          { table: 'learningVoids', id: scope.learningVoidId },
          { table: 'learnBlueprintRevisions', id: scope.blueprintRevisionId },
        ],
        args.tokenIdentifier,
      )
    }
    else {
      // A4: Consistent live owner-pilot guard on folderless reservations.
      await assertOrdinaryOwnerScope(ctx, args.tokenIdentifier)
    }

    assertHash(args.idempotencyKeyHash, 'idempotency key hash')
    assertHash(args.requestFingerprint, 'request fingerprint')
    if (args.queryFingerprint !== undefined) {
      assertKeyedQueryFingerprint(args.queryFingerprint)
    }
    else if (args.queryDigest !== undefined) {
      assertHash(args.queryDigest, 'query digest')
    }
    else {
      throw new Error('Invalid keyed query fingerprint')
    }
    if (args.discoveryRunKey !== undefined) {
      assertHash(args.discoveryRunKey, 'discovery run key')
    }

    // #482 Items 1 & 2: enforce live account-deletion tombstone and Learn V2
    // entitlement authority before reading or reserving any search capacity.
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      throw new Error('Learn V2 access denied')
    }

    const existing = await ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_userId_and_idempotencyKeyHash', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('idempotencyKeyHash', args.idempotencyKeyHash))
      .unique()
    if (existing) {
      if (existing.requestFingerprint !== args.requestFingerprint) {
        throw new Error('Idempotency key was used for a different discovery request')
      }
      return {
        kind: 'replayed' as const,
        ...reservationSummary(existing),
        allowLabelledT2Teaching: existing.status === 'ambiguous_hold' || existing.status === 'released_undispatched',
      }
    }

    // #482 Item 1: enforce live Learning Void / editable Blueprint / folder_only
    // OR live folderless first-lesson Void authority.
    if (scope.kind === 'blueprint') {
      await requireCurrentPhaseGBlueprint(
        ctx,
        args.tokenIdentifier,
        scope.learningVoidId,
        scope.blueprintRevisionId,
        scope.expectedVoidRevision,
        scope.expectedBlueprintRecordRevision,
      )
    }
    else {
      await requireCurrentFolderlessVoid(
        ctx,
        args.tokenIdentifier,
        scope.folderlessVoidId,
        scope.expectedVoidRevision,
      )
    }

    const now = resolveNowMs(args.nowMs)
    const productMonthKey = utcMonthKeyFromTimestamp(now)
    const productDayKey = utcDayKeyFromTimestamp(now)

    // #482 Item 2 / #830: deny discovery while a live assessment opportunity is open.
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...blockedHelpEnvelope('assessment_help_denied'),
      }
    }

    const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
    if (!backfillReady.ok) {
      return {
        kind: 'denied' as const,
        ...blockedHelpEnvelope(backfillReady.reason),
      }
    }
    const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
    if (!downstreamBackfillReady.ok) {
      return {
        kind: 'denied' as const,
        ...blockedHelpEnvelope(downstreamBackfillReady.reason),
      }
    }

    // #830 Req 2: Require versioned, owner-approved provider account profile.
    const profileResolution = await resolveApprovedProviderProfile(ctx, {
      provider: args.provider,
      providerAccountKey: args.providerAccountKey?.trim(),
      profileVersion: args.providerProfileVersion?.trim(),
      now,
      productMonthKey,
    })
    if (!profileResolution.ok) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope(profileResolution.reason),
      }
    }
    const profile = profileResolution.profile

    const voidScopeKey = scope.kind === 'blueprint'
      ? await sha256(`void:${String(scope.learningVoidId)}`)
      : await sha256(`folderless:${String(scope.folderlessVoidId)}`)

    // #830 Req 3: Transactional run budget for per-publisher-fetch $0 permits.
    if (args.provider === 'publisher_safe_fetch') {
      if (!args.discoveryRunKey) {
        throw new Error('Publisher safe-fetch permit requires a discovery run key')
      }
      const runRows = await ctx.db
        .query('phaseGSearchReservations')
        .withIndex('by_userId_and_discoveryRunKey_and_provider', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('discoveryRunKey', args.discoveryRunKey)
          .eq('provider', 'publisher_safe_fetch'))
        .take(PHASE_G_PUBLISHER_FETCH_RUN_BUDGET + 1)
      const activeRunFetches = runRows.filter(row => row.status !== 'released_undispatched').length
      if (runRows.length > PHASE_G_PUBLISHER_FETCH_RUN_BUDGET || activeRunFetches >= PHASE_G_PUBLISHER_FETCH_RUN_BUDGET) {
        await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('publisher_fetch_budget_exhausted'),
        }
      }
    }

    const maxChargeMicroUsd = profile.maxChargeMicroUsdPerRequest
    // M5: Reject any paid Exa profile below adapter worst-case at reserve time too.
    if (args.provider === 'web_exa_lite' && maxChargeMicroUsd < EXA_QUALIFIED_WORST_CASE_MICRO_USD) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_profile_underfunded'),
      }
    }

    // #482 Item 4 & 5: global kill switch and provider anomaly review circuits
    // persist across UTC month rollovers until explicitly cleared by an operator.
    if (await hasActiveKillSwitch(ctx)) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('kill_switch_active'),
      }
    }
    if (await hasProviderReviewRequiredWindow(ctx, args.provider)) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_review_required'),
      }
    }

    // A1: Account-scoped cooldown & status checks survive window transitions.
    const accountState = await getProviderAccountState(ctx, args.provider, profile.providerAccountKey)
    if (accountState && accountState.status !== 'active') {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_review_required'),
      }
    }
    if (accountState?.cooldownUntil !== undefined && now < accountState.cooldownUntil) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_cooldown_active'),
      }
    }

    // #830 Req 2: unify legacy searchQuotaBuckets circuit and fair-use accounting.
    if (maxChargeMicroUsd > 0) {
      if (await hasLegacySearchQuotaReviewCircuit(ctx, productMonthKey)) {
        await emitDeduplicatedAlert(ctx, {
          dedupeKey: `${productMonthKey}:legacy_quota_review:${args.provider}`,
          productMonthKey,
          provider: args.provider,
          providerAccountKey: profile.providerAccountKey,
          severity: 'anomaly',
          alertCode: 'legacy_search_review_required',
          now,
        })
        await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('legacy_search_review_required'),
        }
      }
      const fairUse = await checkPaidFairUseLimits(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        provider: args.provider,
        voidScopeKey,
        productDayKey,
      })
      if (!fairUse.allowed) {
        await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope(fairUse.reason),
        }
      }
    }

    // Fail closed if any global kill-switch / pause is active for this UTC month.
    const budgetPeriod = await getOrCreateBudgetPeriod(ctx, productMonthKey, now)
    if (isBudgetPeriodCorrupt(budgetPeriod)) {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${productMonthKey}:ledger_integrity_error`,
        productMonthKey,
        provider: args.provider,
        severity: 'anomaly',
        alertCode: 'ledger_integrity_error',
        now,
      })
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('ledger_integrity_error'),
      }
    }
    if (budgetPeriod.ledgerStatus !== 'active') {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope(budgetPeriod.ledgerStatus === 'kill_switched' ? 'kill_switch_active' : 'ledger_paused'),
      }
    }

    const providerWindow = await getOrCreateProviderWindow(ctx, {
      provider: args.provider,
      providerAccountKey: profile.providerAccountKey,
      providerWindowKey: profile.providerWindowKey,
      windowStartsAt: profile.windowStartsAt,
      windowEndsAt: profile.windowEndsAt,
      maxRequests: profile.maxRequestsPerWindow,
      maxSpendMicroUsd: profile.maxSpendMicroUsdPerWindow,
      ...(profile.profileId !== undefined ? { profileId: profile.profileId } : {}),
      profileVersion: profile.profileVersion,
      costHeadroomMicroUsd: profile.costHeadroomMicroUsd,
    }, now)
    if (isProviderWindowCorrupt(providerWindow)) {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${productMonthKey}:window_integrity:${args.provider}:${profile.providerAccountKey}`,
        productMonthKey,
        provider: args.provider,
        providerAccountKey: profile.providerAccountKey,
        severity: 'anomaly',
        alertCode: 'provider_window_integrity_error',
        now,
      })
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_window_integrity_error'),
      }
    }
    if (now < providerWindow.windowStartsAt || now >= providerWindow.windowEndsAt) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_window_inactive'),
      }
    }
    if (providerWindow.status !== 'active') {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope(providerWindow.status === 'review_required' ? 'provider_review_required' : 'provider_window_paused'),
      }
    }
    if (providerWindow.cooldownUntil !== undefined && now < providerWindow.cooldownUntil) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_cooldown_active'),
      }
    }

    // Check provider accounting window request & spend ceilings (including profile cost headroom).
    const effectiveWindowSpendCeiling = Math.max(0, Math.min(providerWindow.maxSpendMicroUsd, profile.maxSpendMicroUsdPerWindow) - profile.costHeadroomMicroUsd)
    const effectiveWindowRequestCeiling = Math.min(providerWindow.maxRequests, profile.maxRequestsPerWindow)
    if (
      providerWindow.reservedRequests + providerWindow.consumedRequests + 1 > effectiveWindowRequestCeiling
      || (maxChargeMicroUsd > 0 && providerWindow.reservedMicroUsd + providerWindow.consumedMicroUsd + maxChargeMicroUsd > effectiveWindowSpendCeiling)
    ) {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${productMonthKey}:provider_hard_stop:${args.provider}:${profile.providerAccountKey}:${profile.providerWindowKey}`,
        productMonthKey,
        provider: args.provider,
        providerAccountKey: profile.providerAccountKey,
        severity: 'hard_stop',
        alertCode: 'provider_window_exhausted',
        exposureMicroUsd: providerWindow.reservedMicroUsd + providerWindow.consumedMicroUsd + maxChargeMicroUsd,
        ceilingMicroUsd: effectiveWindowSpendCeiling,
        now,
      })
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_window_exhausted'),
      }
    }

    // For paid/possibly-paid lanes, enforce the shared USD 25/mo UTC ceiling
    // (minus profile cost headroom) including unresolved holds AND unverified
    // month-boundary rollover carryover settlements.
    if (maxChargeMicroUsd > 0) {
      const carryover = await computePriorMonthCarryoverExposure(ctx, productMonthKey)
      if (carryover.saturated) {
        await emitDeduplicatedAlert(ctx, {
          dedupeKey: `${productMonthKey}:carryover_saturated`,
          productMonthKey,
          provider: args.provider,
          providerAccountKey: profile.providerAccountKey,
          severity: 'anomaly',
          alertCode: 'ledger_carryover_limit_reached',
          now,
        })
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('ledger_carryover_limit_reached'),
        }
      }
      if (carryover.priorPeriodPaused) {
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('ledger_paused'),
        }
      }
      const effectiveMonthlyCeiling = Math.max(0, budgetPeriod.ceilingMicroUsd - profile.costHeadroomMicroUsd)
      const projectedMonthExposure = budgetPeriod.reservedMicroUsd
        + budgetPeriod.consumedMicroUsd
        + carryover.carryoverMicroUsd
        + maxChargeMicroUsd
      if (projectedMonthExposure > effectiveMonthlyCeiling) {
        await emitBudgetThresholdAlerts(ctx, {
          productMonthKey,
          provider: args.provider,
          providerAccountKey: profile.providerAccountKey,
          exposureMicroUsd: projectedMonthExposure,
          ceilingMicroUsd: effectiveMonthlyCeiling,
          earlyAlertThresholdRatio: budgetPeriod.earlyAlertThresholdRatio,
          nearCapAlertThresholdRatio: budgetPeriod.nearCapAlertThresholdRatio,
          alertRecipients: budgetPeriod.alertRecipients,
          now,
        })
        await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('monthly_budget_exhausted'),
        }
      }
      await emitBudgetThresholdAlerts(ctx, {
        productMonthKey,
        provider: args.provider,
        providerAccountKey: profile.providerAccountKey,
        exposureMicroUsd: projectedMonthExposure,
        ceilingMicroUsd: effectiveMonthlyCeiling,
        earlyAlertThresholdRatio: budgetPeriod.earlyAlertThresholdRatio,
        nearCapAlertThresholdRatio: budgetPeriod.nearCapAlertThresholdRatio,
        alertRecipients: budgetPeriod.alertRecipients,
        now,
      })
    }

    // Atomically commit both the product UTC spend month hold and the provider
    // accounting window allowance, then seal a single-use dispatch permit.
    await ctx.db.patch(budgetPeriod._id, {
      reservedMicroUsd: budgetPeriod.reservedMicroUsd + maxChargeMicroUsd,
      revision: budgetPeriod.revision + 1,
      updatedAt: now,
    })
    await ctx.db.patch(providerWindow._id, {
      reservedRequests: providerWindow.reservedRequests + 1,
      reservedMicroUsd: providerWindow.reservedMicroUsd + maxChargeMicroUsd,
      profileId: profile.profileId,
      profileVersion: profile.profileVersion,
      costHeadroomMicroUsd: profile.costHeadroomMicroUsd,
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })

    const initialPlausibleMonths = computePlausibleChargeMonthKeys({
      productMonthKey,
      providerWindowEndsAt: providerWindow.windowEndsAt,
    })
    const permitToken = crypto.randomUUID()
    const permitNonceHash = await sha256(permitToken)
    const reservationId = await ctx.db.insert('phaseGSearchReservations', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      userId: args.tokenIdentifier,
      teachingScopeKind: scope.kind,
      ...(scope.kind === 'blueprint'
        ? {
            learningVoidId: scope.learningVoidId,
            blueprintRevisionId: scope.blueprintRevisionId,
            expectedVoidRevision: scope.expectedVoidRevision,
            expectedBlueprintRecordRevision: scope.expectedBlueprintRecordRevision,
          }
        : {
            folderlessVoidId: scope.folderlessVoidId,
            expectedVoidRevision: scope.expectedVoidRevision,
          }),
      voidScopeKey,
      ...(args.discoveryRunKey ? { discoveryRunKey: args.discoveryRunKey } : {}),
      productDayKey,
      lane: args.provider,
      provider: args.provider,
      providerAccountKey: profile.providerAccountKey,
      providerProfileId: profile.profileId,
      providerProfileVersion: profile.profileVersion,
      providerProfileRevision: profile.profileRevision,
      providerCredentialRef: profile.credentialRef,
      providerEndpointOrigin: profile.endpointOrigin,
      budgetPeriodId: budgetPeriod._id,
      providerWindowId: providerWindow._id,
      productMonthKey,
      providerWindowKey: profile.providerWindowKey,
      providerWindowEndsAt: providerWindow.windowEndsAt,
      plausibleChargeMonthKeys: initialPlausibleMonths.plausibleChargeMonthKeys,
      rolloverCarryoverUntilMonthKey: initialPlausibleMonths.rolloverCarryoverUntilMonthKey,
      maxChargeMicroUsd,
      heldMicroUsd: maxChargeMicroUsd,
      settledMicroUsd: 0,
      billingAttributionStatus: 'not_applicable',
      rolloverCarryoverMicroUsd: 0,
      status: 'reserved',
      dispatchState: 'permit_sealed',
      reconciliationRequired: false,
      permitNonceHash,
      idempotencyKeyHash: args.idempotencyKeyHash,
      requestFingerprint: args.requestFingerprint,
      ...(args.queryDigest ? { queryDigest: args.queryDigest } : {}),
      ...(args.queryFingerprint
        ? {
            queryFingerprint: args.queryFingerprint,
            queryFingerprintExpiresAt: now + PHASE_G_QUERY_FINGERPRINT_TTL_MS,
          }
        : {}),
      revision: 1,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + PHASE_G_RESERVATION_TTL_MS,
    })

    const ownerRow = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.tokenIdentifier))
      .unique()
    if (ownerRow && ownerRow.hasPhaseGSearchRecords !== true) {
      await ctx.db.patch(ownerRow._id, { hasPhaseGSearchRecords: true })
    }

    await incrementLaneCounter(ctx, productMonthKey, args.provider, { attemptCount: 1 }, now)

    return {
      kind: 'admitted' as const,
      policyVersion: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
      reservationId,
      permitToken,
      revision: 1,
      productMonthKey,
      providerAccountKey: profile.providerAccountKey,
      providerWindowKey: profile.providerWindowKey,
      providerProfileVersion: profile.profileVersion,
      providerProfileRevision: profile.profileRevision,
      providerCredentialRef: profile.credentialRef,
      providerEndpointOrigin: profile.endpointOrigin,
      verifiedNoChargeHttpStatuses: profile.verifiedNoChargeHttpStatuses,
      requireDispatchLease: profile.requireDispatchLease,
      maxChargeMicroUsd,
      heldMicroUsd: maxChargeMicroUsd,
      expiresAt: now + PHASE_G_RESERVATION_TTL_MS,
    }
  },
})

/**
 * Consumes a single-use sealed dispatch permit immediately before external
 * provider egress. Re-verifies live scope, approved provider profile, rate/
 * concurrency/cooldown limits, and paid Exa Lite exclusive dispatch lease.
 */
export const markPermitDispatched = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    reservationId: v.id('phaseGSearchReservations'),
    permitToken: v.string(),
    expectedRevision: v.number(),
    publisherUrl: v.optional(v.string()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('phase_g_disabled'),
      }
    }

    await assertInternalPilotGenerationAllowed(
      ctx,
      [{ table: 'phaseGSearchReservations', id: args.reservationId }],
      args.tokenIdentifier,
    )

    assertPositiveRevision(args.expectedRevision, 'expected revision')
    const reservation = await ctx.db.get(args.reservationId)
    if (!reservation || reservation.userId !== args.tokenIdentifier) {
      throw new Error('Phase G reservation not found')
    }
    if (await sha256(args.permitToken) !== reservation.permitNonceHash) {
      throw new Error('Invalid dispatch permit token')
    }

    if (reservation.dispatchState === 'dispatched' || reservation.permitUsedAt !== undefined) {
      return {
        kind: 'already_dispatched' as const,
        ...reservationSummary(reservation),
      }
    }
    if (reservation.status !== 'reserved') {
      return {
        kind: 'terminal' as const,
        ...reservationSummary(reservation),
      }
    }
    if (reservation.revision !== args.expectedRevision) {
      throw new Error('Phase G reservation revision conflict')
    }

    if (reservation.learningVoidId || reservation.blueprintRevisionId) {
      await assertUnloadedPilotRoots(
        ctx,
        args.tokenIdentifier,
        [
          ...(reservation.learningVoidId ? [{ table: 'learningVoids' as const, id: reservation.learningVoidId }] : []),
          ...(reservation.blueprintRevisionId ? [{ table: 'learnBlueprintRevisions' as const, id: reservation.blueprintRevisionId }] : []),
        ],
      )
    }

    const now = resolveNowMs(args.nowMs)

    const releaseBeforeDispatch = async (reason: string, allowT2 = false) => {
      await releaseUndispatchedHold(ctx, reservation, now)
      await ctx.db.patch(reservation._id, {
        status: 'released_undispatched',
        heldMicroUsd: 0,
        reconciliationRequired: false,
        productDayKey: undefined,
        voidScopeKey: undefined,
        outcomeCode: reason,
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      return {
        kind: 'denied' as const,
        ...(allowT2 ? t2FallbackEnvelope(reason) : blockedHelpEnvelope(reason)),
        reservationId: reservation._id,
        revision: reservation.revision + 1,
      }
    }

    if (!isProviderLaneEnabled(reservation.provider)) {
      return await releaseBeforeDispatch('provider_lane_disabled', true)
    }
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return await releaseBeforeDispatch('account_deletion_active')
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return await releaseBeforeDispatch('learn_v2_access_denied')
    }
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      return await releaseBeforeDispatch('assessment_help_denied')
    }

    const scopeKind = reservation.teachingScopeKind ?? 'blueprint'
    if (scopeKind === 'folderless_first_lesson') {
      // A4: Enforce consistent live owner-pilot guard right before dispatch.
      await assertOrdinaryOwnerScope(ctx, args.tokenIdentifier)
      if (!reservation.folderlessVoidId || reservation.expectedVoidRevision === undefined) {
        return await releaseBeforeDispatch('scope_changed_before_dispatch')
      }
      try {
        await requireCurrentFolderlessVoid(
          ctx,
          args.tokenIdentifier,
          reservation.folderlessVoidId,
          reservation.expectedVoidRevision,
        )
      }
      catch {
        return await releaseBeforeDispatch('scope_changed_before_dispatch')
      }
    }
    else {
      if (
        !reservation.learningVoidId
        || !reservation.blueprintRevisionId
        || reservation.expectedVoidRevision === undefined
        || reservation.expectedBlueprintRecordRevision === undefined
      ) {
        return await releaseBeforeDispatch('scope_changed_before_dispatch')
      }
      try {
        await requireCurrentPhaseGBlueprint(
          ctx,
          args.tokenIdentifier,
          reservation.learningVoidId,
          reservation.blueprintRevisionId,
          reservation.expectedVoidRevision,
          reservation.expectedBlueprintRecordRevision,
        )
      }
      catch (error) {
        if (error instanceof ConvexError) throw error
        return await releaseBeforeDispatch('scope_changed_before_dispatch')
      }
    }

    if (now >= reservation.expiresAt) {
      await releaseUndispatchedHold(ctx, reservation, now)
      await ctx.db.patch(reservation._id, {
        status: 'released_undispatched',
        heldMicroUsd: 0,
        reconciliationRequired: false,
        productDayKey: undefined,
        voidScopeKey: undefined,
        outcomeCode: 'permit_expired_before_dispatch',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      return {
        kind: 'expired' as const,
        ...t2FallbackEnvelope('permit_expired_before_dispatch'),
        reservationId: reservation._id,
        revision: reservation.revision + 1,
      }
    }

    // #482 Item 4 & ADR-0014: release and reject any undispatched permit once
    // the pinned UTC month, paid UTC day, or provider accounting window rolls over.
    if (
      utcMonthKeyFromTimestamp(now) !== reservation.productMonthKey
      || (reservation.maxChargeMicroUsd > 0 && reservation.productDayKey && utcDayKeyFromTimestamp(now) !== reservation.productDayKey)
      || now >= reservation.providerWindowEndsAt
    ) {
      await releaseUndispatchedHold(ctx, reservation, now)
      await ctx.db.patch(reservation._id, {
        status: 'released_undispatched',
        heldMicroUsd: 0,
        reconciliationRequired: false,
        productDayKey: undefined,
        voidScopeKey: undefined,
        outcomeCode: 'period_rolled_over',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      return {
        kind: 'period_stale' as const,
        ...t2FallbackEnvelope('period_rolled_over'),
        reservationId: reservation._id,
        revision: reservation.revision + 1,
      }
    }

    // Revalidate pre-activation provenance migration readiness immediately before
    // consuming a carried dispatch permit (e.g. sealed before rollback, resumed
    // after re-enablement with newly created unkeyed snapshots or lessons).
    const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
    if (!backfillReady.ok) {
      return await releaseBeforeDispatch(backfillReady.reason)
    }
    const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
    if (!downstreamBackfillReady.ok) {
      return await releaseBeforeDispatch(downstreamBackfillReady.reason)
    }

    // #830 Req 2 & M9: Re-verify the EXACT pinned approved provider profile revision,
    // account, credentialRef, endpointOrigin, and price are still active at dispatch.
    if (!reservation.providerProfileId) {
      return await releaseBeforeDispatch('provider_profile_unapproved', true)
    }
    const storedProfile = await ctx.db.get(reservation.providerProfileId)
    if (
      !storedProfile
      || storedProfile.approvalStatus !== 'approved'
      || !storedProfile.enabled
      || isProfileCorrupt(storedProfile)
      || now < storedProfile.windowStartsAt
      || now >= storedProfile.windowEndsAt
      || storedProfile.provider !== reservation.provider
      || storedProfile.providerAccountKey !== reservation.providerAccountKey
      || (reservation.providerProfileVersion !== undefined && storedProfile.profileVersion !== reservation.providerProfileVersion)
      || (reservation.providerProfileRevision !== undefined && storedProfile.revision !== reservation.providerProfileRevision)
      || storedProfile.maxChargeMicroUsdPerRequest !== reservation.maxChargeMicroUsd
    ) {
      return await releaseBeforeDispatch('provider_profile_revoked', true)
    }
    const profile = toResolvedProviderProfile(storedProfile)
    if (
      (reservation.providerCredentialRef !== undefined && profile.credentialRef !== reservation.providerCredentialRef)
      || (reservation.providerEndpointOrigin !== undefined && profile.endpointOrigin !== reservation.providerEndpointOrigin)
    ) {
      return await releaseBeforeDispatch('provider_profile_revoked', true)
    }

    const [budgetPeriod, providerWindow, killSwitched, providerReviewRequired, accountState] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
      hasActiveKillSwitch(ctx),
      hasProviderReviewRequiredWindow(ctx, reservation.provider),
      getOrCreateProviderAccountState(ctx, reservation.provider, reservation.providerAccountKey, now),
    ])
    if (
      !budgetPeriod
      || !providerWindow
      || isBudgetPeriodCorrupt(budgetPeriod)
      || isProviderWindowCorrupt(providerWindow)
    ) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('ledger_integrity_error'),
      }
    }
    if (killSwitched || providerReviewRequired || accountState.status !== 'active') {
      const reason = killSwitched ? 'kill_switch_active' : 'provider_review_required'
      return await releaseBeforeDispatch(reason, true)
    }
    // #482 Item 4 & ADR-0014: release and reject any undispatched permit once
    // the pinned UTC month, paid UTC day, or provider accounting window rolls over.
    if (
      utcMonthKeyFromTimestamp(now) !== reservation.productMonthKey
      || (reservation.maxChargeMicroUsd > 0 && reservation.productDayKey && utcDayKeyFromTimestamp(now) !== reservation.productDayKey)
      || now < providerWindow.windowStartsAt
      || now >= reservation.providerWindowEndsAt
    ) {
      await releaseUndispatchedHold(ctx, reservation, now)
      await ctx.db.patch(reservation._id, {
        status: 'released_undispatched',
        heldMicroUsd: 0,
        reconciliationRequired: false,
        productDayKey: undefined,
        voidScopeKey: undefined,
        outcomeCode: 'period_rolled_over',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      return {
        kind: 'period_stale' as const,
        ...t2FallbackEnvelope('period_rolled_over'),
        reservationId: reservation._id,
        revision: reservation.revision + 1,
      }
    }
    if (budgetPeriod.ledgerStatus !== 'active' || providerWindow.status !== 'active') {
      const reason = budgetPeriod.ledgerStatus === 'kill_switched'
        ? 'kill_switch_active'
        : budgetPeriod.ledgerStatus !== 'active'
          ? 'ledger_paused'
          : providerWindow.status === 'review_required'
            ? 'provider_review_required'
            : 'provider_window_paused'
      return await releaseBeforeDispatch(reason, true)
    }
    if (
      (accountState.cooldownUntil !== undefined && now < accountState.cooldownUntil)
      || (providerWindow.cooldownUntil !== undefined && now < providerWindow.cooldownUntil)
    ) {
      return await releaseBeforeDispatch('provider_cooldown_active', true)
    }

    // Re-check per-run publisher fetch budget right before egress.
    if (reservation.provider === 'publisher_safe_fetch' && reservation.discoveryRunKey) {
      const runRows = await ctx.db
        .query('phaseGSearchReservations')
        .withIndex('by_userId_and_discoveryRunKey_and_provider', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('discoveryRunKey', reservation.discoveryRunKey)
          .eq('provider', 'publisher_safe_fetch'))
        .take(PHASE_G_PUBLISHER_FETCH_RUN_BUDGET + 2)
      const otherActive = runRows.filter(row => row._id !== reservation._id && row.status !== 'released_undispatched').length
      if (otherActive >= PHASE_G_PUBLISHER_FETCH_RUN_BUDGET) {
        return await releaseBeforeDispatch('publisher_fetch_budget_exhausted', true)
      }
    }

    if (reservation.maxChargeMicroUsd > 0) {
      const carryover = await computePriorMonthCarryoverExposure(ctx, reservation.productMonthKey)
      if (carryover.saturated || carryover.priorPeriodPaused) {
        const reason = carryover.saturated ? 'ledger_carryover_limit_reached' : 'ledger_paused'
        return await releaseBeforeDispatch(reason, true)
      }
    }

    // A1: Account-scoped exclusive dispatch lease serialization (survives window transitions).
    if (
      profile.requireDispatchLease
      && accountState.activeDispatchReservationId
      && accountState.activeDispatchReservationId !== String(reservation._id)
      && (accountState.activeDispatchLeaseExpiresAt ?? 0) > now
    ) {
      return await releaseBeforeDispatch('dispatch_lease_busy', true)
    }

    // A1: Indexed live concurrency leases scoped to (provider, providerAccountKey) with
    // expiresAt > now so expired rows never hide active leases and window changes never drop them.
    const liveLeases = await ctx.db
      .query('phaseGProviderDispatchLeases')
      .withIndex('by_provider_and_providerAccountKey_and_expiresAt', q => q
        .eq('provider', reservation.provider)
        .eq('providerAccountKey', reservation.providerAccountKey)
        .gt('expiresAt', now))
      .take(profile.maxConcurrentDispatches + 1)
    const activeConcurrentCount = liveLeases.filter(lease => lease.reservationId !== String(reservation._id)).length
    if (activeConcurrentCount >= profile.maxConcurrentDispatches) {
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.provider, { deniedCount: 1 }, now)
      return await releaseBeforeDispatch('provider_concurrency_limit_reached', true)
    }

    // A1: Enforce BOTH profile rate limit AND fixed native short-window caps
    // (e.g. Crossref <= 3 req/sec rolling ceiling even when profile uses a 60s window).
    const rateChecks: Array<{ windowMs: number, maxRequests: number }> = [
      { windowMs: profile.rateLimitWindowMs, maxRequests: profile.rateLimitRequests },
    ]
    if (reservation.provider === 'open_database_crossref') {
      rateChecks.push({ windowMs: 1_000, maxRequests: PHASE_G_CROSSREF_MAX_RPS })
    }
    else if (reservation.provider === 'open_database_wikimedia') {
      rateChecks.push({ windowMs: 60_000, maxRequests: PHASE_G_WIKIMEDIA_MAX_RPM })
    }

    for (const check of rateChecks) {
      const recentRateEvents = await ctx.db
        .query('phaseGSearchRateEvents')
        .withIndex('by_provider_and_providerAccountKey_and_dispatchedAt', q => q
          .eq('provider', reservation.provider)
          .eq('providerAccountKey', reservation.providerAccountKey)
          .gte('dispatchedAt', now - check.windowMs))
        .take(check.maxRequests)
      if (recentRateEvents.length >= check.maxRequests) {
        await emitDeduplicatedAlert(ctx, {
          dedupeKey: `${reservation.productMonthKey}:rate_limit:${reservation.provider}:${reservation.providerAccountKey}`,
          productMonthKey: reservation.productMonthKey,
          provider: reservation.provider,
          providerAccountKey: reservation.providerAccountKey,
          severity: 'anomaly',
          alertCode: 'provider_rate_limited',
          recipients: budgetPeriod.alertRecipients,
          now,
        })
        await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.provider, { deniedCount: 1 }, now)
        return await releaseBeforeDispatch('provider_rate_limited', true)
      }
    }

    // Record short-window rate event + account-scoped live lease.
    await ctx.db.insert('phaseGSearchRateEvents', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: reservation.provider,
      providerAccountKey: reservation.providerAccountKey,
      reservationId: String(reservation._id),
      dispatchedAt: now,
      expiresAt: now + Math.max(profile.rateLimitWindowMs, 60_000),
    })

    await ctx.db.insert('phaseGProviderDispatchLeases', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: reservation.provider,
      providerAccountKey: reservation.providerAccountKey,
      reservationId: String(reservation._id),
      acquiredAt: now,
      expiresAt: now + PHASE_G_DISPATCH_LEASE_MS,
    })

    await ctx.db.patch(accountState._id, {
      ...(profile.requireDispatchLease
        ? {
            activeDispatchReservationId: String(reservation._id),
            activeDispatchLeaseExpiresAt: now + PHASE_G_DISPATCH_LEASE_MS,
          }
        : {}),
      revision: accountState.revision + 1,
      updatedAt: now,
    })

    await ctx.db.patch(providerWindow._id, {
      activeDispatchCount: activeConcurrentCount + 1,
      ...(profile.requireDispatchLease
        ? {
            activeDispatchReservationId: String(reservation._id),
            activeDispatchLeaseExpiresAt: now + PHASE_G_DISPATCH_LEASE_MS,
          }
        : {}),
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })

    // M6: Persist plausibleChargeMonthKeys at dispatch (independent of providerWindowEndsAt).
    const dispatchPlausibleMonths = computePlausibleChargeMonthKeys({
      productMonthKey: reservation.productMonthKey,
      providerWindowEndsAt: reservation.providerWindowEndsAt,
      dispatchedAt: now,
      existing: reservation.plausibleChargeMonthKeys,
    })

    await ctx.db.patch(reservation._id, {
      status: 'dispatched',
      dispatchState: 'dispatched',
      reconciliationRequired: reservation.maxChargeMicroUsd > 0,
      plausibleChargeMonthKeys: dispatchPlausibleMonths.plausibleChargeMonthKeys,
      rolloverCarryoverUntilMonthKey: dispatchPlausibleMonths.rolloverCarryoverUntilMonthKey,
      permitUsedAt: now,
      dispatchedAt: now,
      updatedAt: now,
      revision: reservation.revision + 1,
    })

    if (reservation.provider === 'publisher_safe_fetch') {
      await upsertPublisherPermitBridge(ctx, { now, expiresAt: reservation.expiresAt })
    }

    return {
      kind: 'dispatched' as const,
      ...(reservation.provider === 'publisher_safe_fetch' && args.publisherUrl
        ? { observationVersion: await latestObservation(ctx) }
        : {}),
      reservationId: reservation._id,
      revision: reservation.revision + 1,
      dispatchedAt: now,
      heldMicroUsd: reservation.heldMicroUsd,
      maxChargeMicroUsd: reservation.maxChargeMicroUsd,
      providerAccountKey: profile.providerAccountKey,
      providerProfileVersion: profile.profileVersion,
      providerProfileRevision: profile.profileRevision,
      providerCredentialRef: profile.credentialRef,
      providerEndpointOrigin: profile.endpointOrigin,
      verifiedNoChargeHttpStatuses: profile.verifiedNoChargeHttpStatuses,
    }
  },
})

/**
 * Strictly idempotent settlement after provider dispatch (or lost dispatch ack).
 * - `charged`: moves heldMicroUsd -> actualChargeMicroUsd consumed, refunds surplus.
 * - `definitive_no_charge`: releases heldMicroUsd back to both periods without charging.
 * - `ambiguous_timeout` / `malformed_reply`: RETAINS FULL maxChargeMicroUsd hold until reconciled!
 */
export const settleReservation = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    reservationId: v.id('phaseGSearchReservations'),
    permitToken: v.string(),
    settlementIdempotencyKey: v.string(),
    outcome: v.union(
      v.literal('charged'),
      v.literal('definitive_no_charge'),
      v.literal('ambiguous_timeout'),
      v.literal('malformed_reply'),
    ),
    actualChargeMicroUsd: v.optional(v.number()),
    estimatedChargeMicroUsd: v.optional(v.number()),
    providerRequestId: v.optional(v.string()),
    resultCount: v.optional(v.number()),
    outcomeCode: v.optional(v.string()),
    retryAfterMs: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // #482 Item 7 & Learn Standard #2: already-started reservations remain
    // settleable under their original rules even if Phase G is rolled back;
    // when off, preserve the exact dev lookup path with zero extra pilot reads.
    if (isLedgerEnabled()) {
      await assertInternalPilotGenerationAllowed(
        ctx,
        [{ table: 'phaseGSearchReservations', id: args.reservationId }],
        args.tokenIdentifier,
      )
    }
    if (!args.settlementIdempotencyKey.trim() || args.settlementIdempotencyKey.length > 128) {
      throw new Error('Invalid settlement idempotency key')
    }
    if (args.outcomeCode !== undefined && !OUTCOME_CODE_PATTERN.test(args.outcomeCode)) {
      throw new Error('Invalid outcome code')
    }
    if (args.providerRequestId !== undefined && args.providerRequestId.length > 256) {
      throw new Error('Invalid provider request ID')
    }
    if (args.estimatedChargeMicroUsd !== undefined) {
      assertSafeNonNegativeInt(args.estimatedChargeMicroUsd, 'estimated charge micro-USD')
    }

    const reservation = await ctx.db.get(args.reservationId)
    if (!reservation || !ownsSettlementRight(reservation, args.tokenIdentifier)) {
      throw new Error('Phase G reservation not found')
    }
    if (await sha256(args.permitToken) !== reservation.permitNonceHash) {
      throw new Error('Invalid dispatch permit token')
    }

    const isV2Reservation = isV2PhaseGReservation(reservation)
    const settlementKeyHash = await sha256(`settle:${args.settlementIdempotencyKey}`)
    // M2: Versioned settlement receipt digest; recognize exact pinned-base (v1)
    // legacy replays cleanly during rollback while storing v2 for all new receipts.
    const legacyOutcomeDigest = await sha256(JSON.stringify({
      outcome: args.outcome,
      actualChargeMicroUsd: args.actualChargeMicroUsd ?? null,
      outcomeCode: args.outcomeCode ?? null,
    }))
    const v2OutcomeDigest = await sha256(JSON.stringify({
      v: 2,
      outcome: args.outcome,
      actualChargeMicroUsd: args.actualChargeMicroUsd ?? null,
      estimatedChargeMicroUsd: args.estimatedChargeMicroUsd ?? null,
      outcomeCode: args.outcomeCode ?? null,
    }))

    // Exact idempotency replay check (v2 or pinned-base v1 rollback replay).
    if (reservation.settlementIdempotencyKeyHash === settlementKeyHash) {
      const legacyReplay = reservation.settlementReceiptVersion !== 2
        && args.estimatedChargeMicroUsd === undefined
        && reservation.settlementOutcomeDigest === legacyOutcomeDigest
      if (!legacyReplay && reservation.settlementOutcomeDigest !== v2OutcomeDigest) {
        throw new Error('Settlement idempotency key was used for a different outcome')
      }
      return {
        kind: 'replayed' as const,
        ...reservationSummary(reservation, legacyReplay),
        ...(reservation.status === 'ambiguous_hold' ? t2FallbackEnvelope(reservation.outcomeCode ?? 'ambiguous_hold') : {}),
      }
    }

    // Already settled in a terminal state: idempotently return current state
    // with zero double-charging or double-release.
    if (
      reservation.status === 'settled_charged'
      || reservation.status === 'settled_no_charge'
      || reservation.status === 'released_undispatched'
    ) {
      return {
        kind: 'already_settled' as const,
        ...reservationSummary(reservation, !isV2Reservation),
      }
    }

    if (!isV2Reservation && args.estimatedChargeMicroUsd !== undefined) {
      throw new Error('Estimated charge is not supported for legacy Phase G reservations')
    }

    // ADR-0014: Once in `ambiguous_hold`, a subsequent settlement call with a
    // different key cannot release the hold or overwrite the idempotency record.
    // Only `reconcileAmbiguousHold` with verified billing evidence may resolve it.
    if (reservation.status === 'ambiguous_hold') {
      return {
        kind: 'already_held_for_reconciliation' as const,
        ...t2FallbackEnvelope(reservation.outcomeCode ?? 'ambiguous_hold'),
        ...reservationSummary(reservation, !isV2Reservation),
      }
    }

    const now = resolveNowMs(args.nowMs)
    const [budgetPeriod, providerWindow] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
    ])
    if (!budgetPeriod || !providerWindow) throw new Error('Phase G ledger unavailable')

    // The persisted dispatch determines which accounting machinery exists,
    // even if the feature switches changed before the provider replied.
    const receipt = {
      settlementIdempotencyKeyHash: settlementKeyHash,
      settlementOutcomeDigest: isV2Reservation ? v2OutcomeDigest : legacyOutcomeDigest,
      ...(isV2Reservation ? { settlementReceiptVersion: 2 } : {}),
    }
    // A1: Release account-scoped live concurrency & exclusive dispatch lease ONLY for v2 reservations.
    if (isV2Reservation) {
      await releaseAccountDispatchLease(ctx, reservation, now)
    }

    // A1: Honor FULL Retry-After duration on account scope (survives window rollover)
    // AND pause lane for operator review if Retry-After exceeds safety ceiling (1h).
    const fullRetryAfterMs = isV2Reservation && typeof args.retryAfterMs === 'number' && Number.isFinite(args.retryAfterMs) && args.retryAfterMs > 0
      ? Math.max(1_000, Math.floor(args.retryAfterMs))
      : undefined
    const exceedsCooldownSafetyCeiling = fullRetryAfterMs !== undefined && fullRetryAfterMs > PHASE_G_COOLDOWN_REVIEW_CEILING_MS
    const cooldownPatch = fullRetryAfterMs !== undefined
      ? {
          cooldownUntil: Math.max(providerWindow.cooldownUntil ?? 0, now + fullRetryAfterMs),
          cooldownReason: args.outcomeCode ?? 'provider_rate_limited',
          ...(exceedsCooldownSafetyCeiling ? { status: 'review_required' as const } : {}),
        }
      : {}
    const releaseDispatchLeasePatch = !isV2Reservation ? {} : {
      ...(providerWindow.activeDispatchReservationId === String(reservation._id)
        ? { activeDispatchReservationId: undefined, activeDispatchLeaseExpiresAt: undefined }
        : {}),
      ...(providerWindow.activeDispatchCount !== undefined
        ? { activeDispatchCount: Math.max(0, providerWindow.activeDispatchCount - 1) }
        : {}),
    }

    if (fullRetryAfterMs !== undefined) {
      const accountState = await getOrCreateProviderAccountState(ctx, reservation.provider, reservation.providerAccountKey, now)
      await ctx.db.patch(accountState._id, {
        cooldownUntil: Math.max(accountState.cooldownUntil ?? 0, now + fullRetryAfterMs),
        cooldownReason: args.outcomeCode ?? 'provider_rate_limited',
        ...(exceedsCooldownSafetyCeiling ? { status: 'review_required' as const } : {}),
        revision: accountState.revision + 1,
        updatedAt: now,
      })
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${reservation.productMonthKey}:cooldown:${reservation.provider}:${reservation.providerAccountKey}${exceedsCooldownSafetyCeiling ? ':review' : ''}`,
        productMonthKey: reservation.productMonthKey,
        provider: reservation.provider,
        providerAccountKey: reservation.providerAccountKey,
        severity: 'anomaly',
        alertCode: exceedsCooldownSafetyCeiling ? 'provider_cooldown_review_required' : 'provider_cooldown_triggered',
        recipients: budgetPeriod.alertRecipients,
        now,
      })
    }

    // M6: Compute plausibleChargeMonthKeys across dispatch/settlement & UTC boundary.
    const months = isV2Reservation
      ? computePlausibleChargeMonthKeys({
          productMonthKey: reservation.productMonthKey,
          providerWindowEndsAt: reservation.providerWindowEndsAt,
          dispatchedAt: reservation.dispatchedAt ?? now,
          settledAt: now,
          existing: reservation.plausibleChargeMonthKeys,
        })
      : undefined
    const noChargeReceipt = {
      ...receipt,
      ...(months ? { ...months, billingAttributionStatus: 'not_applicable' as const, rolloverCarryoverMicroUsd: 0 } : {}),
    }

    // Handle ambiguous_timeout / malformed_reply:
    // - Paid lanes (maxChargeMicroUsd > 0): retain FULL heldMicroUsd until reconciled
    //   and pause provider window on price/charge mismatch (`provider_charge_exceeded`).
    // - Zero-dollar lanes (maxChargeMicroUsd === 0): consume request rate capacity
    //   and close without setting `reconciliationRequired: true` so $0 timeouts
    //   cannot saturate paid carryover scanning.
    if (args.outcome === 'ambiguous_timeout' || args.outcome === 'malformed_reply') {
      const code = args.outcomeCode ?? args.outcome
      if (reservation.maxChargeMicroUsd === 0) {
        if (providerWindow.reservedRequests < 1) {
          throw new Error('Phase G ledger integrity error')
        }
        await ctx.db.patch(providerWindow._id, {
          reservedRequests: providerWindow.reservedRequests - 1,
          consumedRequests: providerWindow.consumedRequests + 1,
          ...releaseDispatchLeasePatch,
          ...cooldownPatch,
          revision: providerWindow.revision + 1,
          updatedAt: now,
        })
        await ctx.db.patch(reservation._id, {
          status: 'settled_no_charge',
          dispatchState: 'dispatched',
          permitUsedAt: reservation.permitUsedAt ?? now,
          dispatchedAt: reservation.dispatchedAt ?? now,
          heldMicroUsd: 0,
          settledMicroUsd: 0,
          reconciliationRequired: false,
          ...noChargeReceipt,
          outcomeCode: code,
          settledAt: now,
          updatedAt: now,
          revision: reservation.revision + 1,
        })
        await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, { errorCount: 1 }, now)
        if (isV2Reservation && reservation.provider === 'publisher_safe_fetch') {
          await refreshPublisherPermitBridge(ctx, reservation._id, now)
        }
        return {
          kind: 'settled' as const,
          ...t2FallbackEnvelope(code),
          reservationId: reservation._id,
          status: 'settled_no_charge' as const,
          heldMicroUsd: 0,
          settledMicroUsd: 0,
          reconciliationRequired: false,
          revision: reservation.revision + 1,
          settledAt: now,
        }
      }

      await ctx.db.patch(budgetPeriod._id, {
        unresolvedHoldCount: budgetPeriod.unresolvedHoldCount + 1,
        revision: budgetPeriod.revision + 1,
        updatedAt: now,
      })
      await ctx.db.patch(providerWindow._id, {
        unresolvedHoldCount: providerWindow.unresolvedHoldCount + 1,
        ...(code === 'provider_charge_exceeded' ? { status: 'review_required' as const } : {}),
        ...releaseDispatchLeasePatch,
        ...cooldownPatch,
        revision: providerWindow.revision + 1,
        updatedAt: now,
      })
      if (isV2Reservation) {
        if (code === 'provider_charge_exceeded') {
          const accountState = await getOrCreateProviderAccountState(ctx, reservation.provider, reservation.providerAccountKey, now)
          await ctx.db.patch(accountState._id, {
            status: 'review_required',
            revision: accountState.revision + 1,
            updatedAt: now,
          })
        }
        await emitDeduplicatedAlert(ctx, {
          dedupeKey: `${reservation.productMonthKey}:anomaly:${reservation.provider}:${code}`,
          productMonthKey: reservation.productMonthKey,
          provider: reservation.provider,
          providerAccountKey: reservation.providerAccountKey,
          severity: 'anomaly',
          alertCode: code,
          exposureMicroUsd: budgetPeriod.reservedMicroUsd + budgetPeriod.consumedMicroUsd,
          ceilingMicroUsd: budgetPeriod.ceilingMicroUsd,
          recipients: budgetPeriod.alertRecipients,
          now,
        })
      }
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, { errorCount: 1 }, now)

      // Note: if `markPermitDispatched` ack was lost before timeout, seal
      // `dispatchState: 'dispatched'` and `permitUsedAt` so expiry can never
      // release this ambiguous hold.
      await ctx.db.patch(reservation._id, {
        status: 'ambiguous_hold',
        dispatchState: 'dispatched',
        permitUsedAt: reservation.permitUsedAt ?? now,
        dispatchedAt: reservation.dispatchedAt ?? now,
        reconciliationRequired: true,
        heldMicroUsd: reservation.maxChargeMicroUsd,
        ...receipt,
        ...months,
        outcomeCode: code,
        updatedAt: now,
        revision: reservation.revision + 1,
      })

      if (isV2Reservation && reservation.provider === 'publisher_safe_fetch') {
        await refreshPublisherPermitBridge(ctx, reservation._id, now)
      }

      return {
        kind: 'held_for_reconciliation' as const,
        ...t2FallbackEnvelope(code),
        reservationId: reservation._id,
        status: 'ambiguous_hold' as const,
        heldMicroUsd: reservation.maxChargeMicroUsd,
        reconciliationRequired: true,
        revision: reservation.revision + 1,
      }
    }

    if (args.outcome === 'definitive_no_charge') {
      if (
        budgetPeriod.reservedMicroUsd < reservation.heldMicroUsd
        || providerWindow.reservedMicroUsd < reservation.heldMicroUsd
        || providerWindow.reservedRequests < 1
      ) {
        throw new Error('Phase G ledger integrity error')
      }
      await ctx.db.patch(budgetPeriod._id, {
        reservedMicroUsd: budgetPeriod.reservedMicroUsd - reservation.heldMicroUsd,
        revision: budgetPeriod.revision + 1,
        updatedAt: now,
      })
      // #482 Item 5: keep throughput/request units distinct from dollar usage so
      // a proved zero-dollar dispatched response never returns wire rate capacity.
      await ctx.db.patch(providerWindow._id, {
        reservedRequests: providerWindow.reservedRequests - 1,
        consumedRequests: providerWindow.consumedRequests + 1,
        reservedMicroUsd: providerWindow.reservedMicroUsd - reservation.heldMicroUsd,
        ...releaseDispatchLeasePatch,
        ...cooldownPatch,
        revision: providerWindow.revision + 1,
        updatedAt: now,
      })
      await ctx.db.patch(reservation._id, {
        status: 'settled_no_charge',
        dispatchState: 'dispatched',
        permitUsedAt: reservation.permitUsedAt ?? now,
        dispatchedAt: reservation.dispatchedAt ?? now,
        heldMicroUsd: 0,
        settledMicroUsd: 0,
        reconciliationRequired: false,
        ...noChargeReceipt,
        outcomeCode: args.outcomeCode ?? 'definitive_no_charge',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, { errorCount: 1 }, now)
      if (isV2Reservation && reservation.provider === 'publisher_safe_fetch') {
        await refreshPublisherPermitBridge(ctx, reservation._id, now)
      }
      return {
        kind: 'settled' as const,
        reservationId: reservation._id,
        status: 'settled_no_charge' as const,
        heldMicroUsd: 0,
        settledMicroUsd: 0,
        reconciliationRequired: false,
        revision: reservation.revision + 1,
        settledAt: now,
      }
    }

    // Outcome === 'charged' (includes $0 successful open-database calls with maxChargeMicroUsd = 0).
    // #482 Item 3 & M6: Conservatively debit the full `maxChargeMicroUsd` AND if
    // dispatch/settlement spans or approaches a UTC month boundary (independent of
    // providerWindowEndsAt!), mark `estimated_pending_rollover_reconciliation` with
    // explicit `plausibleChargeMonthKeys` so carryover exposure never disappears!
    const reportedCharge = args.actualChargeMicroUsd ?? reservation.maxChargeMicroUsd
    assertSafeNonNegativeInt(reportedCharge, 'actual charge micro-USD')
    if (reportedCharge > reservation.maxChargeMicroUsd) {
      throw new Error('Actual charge exceeds reserved maximum charge')
    }
    const estimatedChargeMicroUsd = args.estimatedChargeMicroUsd ?? reportedCharge
    const debitedCharge = reservation.maxChargeMicroUsd > 0
      ? reservation.maxChargeMicroUsd
      : 0
    if (
      budgetPeriod.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedRequests < 1
    ) {
      throw new Error('Phase G ledger integrity error')
    }

    const effectiveDispatchedAt = reservation.dispatchedAt ?? now
    const reservationMonthEnd = utcMonthEndMs(reservation.productMonthKey)
    const dispatchMonthKey = utcMonthKeyFromTimestamp(effectiveDispatchedAt)
    const settleMonthKey = utcMonthKeyFromTimestamp(now)
    const crossesOrNearUtcMonthBoundary = dispatchMonthKey !== reservation.productMonthKey
      || settleMonthKey !== reservation.productMonthKey
      || dispatchMonthKey !== settleMonthKey
      || effectiveDispatchedAt >= reservationMonthEnd - PHASE_G_ROLLOVER_BOUNDARY_WINDOW_MS
      || now >= reservationMonthEnd - PHASE_G_ROLLOVER_BOUNDARY_WINDOW_MS
    const spansUtcMonthRollover = debitedCharge > 0
      && crossesOrNearUtcMonthBoundary
      && (months?.plausibleChargeMonthKeys.length ?? 0) > 1
    const billingAttributionStatus = spansUtcMonthRollover
      ? 'estimated_pending_rollover_reconciliation' as const
      : 'not_applicable' as const
    const rolloverCarryoverMicroUsd = spansUtcMonthRollover ? debitedCharge : 0

    await ctx.db.patch(budgetPeriod._id, {
      reservedMicroUsd: budgetPeriod.reservedMicroUsd - reservation.heldMicroUsd,
      consumedMicroUsd: budgetPeriod.consumedMicroUsd + debitedCharge,
      revision: budgetPeriod.revision + 1,
      updatedAt: now,
    })
    await ctx.db.patch(providerWindow._id, {
      reservedRequests: providerWindow.reservedRequests - 1,
      consumedRequests: providerWindow.consumedRequests + 1,
      reservedMicroUsd: providerWindow.reservedMicroUsd - reservation.heldMicroUsd,
      consumedMicroUsd: providerWindow.consumedMicroUsd + debitedCharge,
      ...releaseDispatchLeasePatch,
      ...cooldownPatch,
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })

    const finalStatus = debitedCharge > 0 ? 'settled_charged' as const : 'settled_no_charge' as const
    const providerRequestIdHash = args.providerRequestId ? await sha256(isV2Reservation ? args.providerRequestId.trim() : args.providerRequestId) : undefined
    await ctx.db.patch(reservation._id, {
      status: finalStatus,
      dispatchState: 'dispatched',
      permitUsedAt: reservation.permitUsedAt ?? now,
      dispatchedAt: reservation.dispatchedAt ?? now,
      heldMicroUsd: 0,
      settledMicroUsd: debitedCharge,
      ...(months ? { ...months, estimatedChargeMicroUsd, billingAttributionStatus, rolloverCarryoverMicroUsd } : {}),
      reconciliationRequired: spansUtcMonthRollover,
      ...(providerRequestIdHash ? { providerRequestIdHash } : {}),
      ...receipt,
      outcomeCode: args.outcomeCode ?? (debitedCharge > 0 ? 'settled_charged' : 'settled_zero_cost'),
      settledAt: now,
      updatedAt: now,
      revision: reservation.revision + 1,
    })

    const results = args.resultCount ?? 0
    await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, {
      hitCount: results > 0 ? 1 : 0,
      zeroResultCount: results === 0 ? 1 : 0,
      totalChargedMicroUsd: debitedCharge,
    }, now)

    if (isV2Reservation && reservation.provider === 'publisher_safe_fetch') {
      await refreshPublisherPermitBridge(ctx, reservation._id, now)
    }

    return {
      kind: 'settled' as const,
      reservationId: reservation._id,
      status: finalStatus,
      ...(months ? { billingAttributionStatus, rolloverCarryoverMicroUsd, plausibleChargeMonthKeys: months.plausibleChargeMonthKeys } : {}),
      heldMicroUsd: 0,
      settledMicroUsd: debitedCharge,
      reconciliationRequired: spansUtcMonthRollover,
      revision: reservation.revision + 1,
      settledAt: now,
    }
  },
})

/**
 * Reconciles an open `ambiguous_hold`, `dispatched`, or month-boundary
 * `estimated_pending_rollover_reconciliation` reservation against unique,
 * single-use verified billing evidence (`phaseGSearchBillingEvidenceReceipts`)
 * strictly bound to the target reservation via `providerRequestId` OR an
 * exclusive account interval `[observedIntervalStartAt, observedIntervalEndAt]`
 * with zero overlapping unattributed dispatches (ADR-0014, M2, M6, M7, A14).
 */
export const reconcileAmbiguousHold = pilotInternalMutation({
  args: {
    reservationId: v.id('phaseGSearchReservations'),
    reconciliationIdempotencyKey: v.string(),
    // M2: Optional in validator ONLY for exact pinned-base legacy receipt replay;
    // strictly required for all brand-new reconciliations (M7).
    billingEvidenceId: v.optional(v.string()),
    provider: phaseGProviderValidator,
    providerAccountKey: v.optional(v.string()),
    providerWindowKey: v.string(),
    productMonthKey: v.string(),
    billedProductMonthKey: v.optional(v.string()),
    confirmedChargeMicroUsd: v.number(),
    evidenceSource: v.string(),
    // M7: Explicit reservation binding (providerRequestId OR exclusive account interval).
    providerRequestId: v.optional(v.string()),
    observedIntervalStartAt: v.optional(v.number()),
    observedIntervalEndAt: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // #482 Item 7 & Learn Standard #2: stored ambiguous holds and rollover
    // settlements remain reconcilable across rollbacks and after owner deletion;
    // enforce pilot guard only when enabled.
    if (isLedgerEnabled()) {
      await assertInternalPilotGenerationAllowed(
        ctx,
        [{ table: 'phaseGSearchReservations', id: args.reservationId }],
      )
    }
    if (!args.reconciliationIdempotencyKey.trim() || args.reconciliationIdempotencyKey.length > 128) {
      throw new Error('Invalid reconciliation idempotency key')
    }
    if (!args.evidenceSource.trim() || args.evidenceSource.length > 128) {
      throw new Error('Invalid reconciliation evidence source')
    }
    assertSafeNonNegativeInt(args.confirmedChargeMicroUsd, 'confirmed charge micro-USD')
    if (args.billedProductMonthKey !== undefined) {
      assertUtcMonthKey(args.billedProductMonthKey)
    }

    const reservation = await ctx.db.get(args.reservationId)
    if (!reservation) throw new Error('Phase G reservation not found')

    const reconciliationKeyHash = await sha256(`reconcile:${args.reconciliationIdempotencyKey}`)
    const normalizedBillingEvidenceId = args.billingEvidenceId?.trim() ?? ''
    const normalizedProviderAccountKey = args.providerAccountKey?.trim() ?? ''
    const normalizedProviderRequestId = args.providerRequestId?.trim() || undefined

    // M2: Versioned reconciliation receipt digests (v1 pinned-base + v2).
    const legacyEvidenceDigest = await sha256(JSON.stringify({
      provider: args.provider,
      providerWindowKey: args.providerWindowKey,
      productMonthKey: args.productMonthKey,
      billedProductMonthKey: args.billedProductMonthKey ?? args.productMonthKey,
      confirmedChargeMicroUsd: args.confirmedChargeMicroUsd,
      evidenceSource: args.evidenceSource,
    }))
    const v2EvidenceDigest = await sha256(JSON.stringify({
      v: 2,
      billingEvidenceId: normalizedBillingEvidenceId,
      provider: args.provider,
      providerAccountKey: normalizedProviderAccountKey,
      providerWindowKey: args.providerWindowKey,
      productMonthKey: args.productMonthKey,
      billedProductMonthKey: args.billedProductMonthKey ?? args.productMonthKey,
      confirmedChargeMicroUsd: args.confirmedChargeMicroUsd,
      evidenceSource: args.evidenceSource,
      providerRequestId: normalizedProviderRequestId ?? null,
      observedIntervalStartAt: args.observedIntervalStartAt ?? null,
      observedIntervalEndAt: args.observedIntervalEndAt ?? null,
    }))

    if (reservation.reconciliationKeyHash === reconciliationKeyHash) {
      const matchesReplay = reservation.reconciliationReceiptVersion === 2
        ? reservation.reconciliationEvidenceDigest === v2EvidenceDigest
        : (
            args.billingEvidenceId === undefined
            && args.providerAccountKey === undefined
            && args.providerRequestId === undefined
            && args.observedIntervalStartAt === undefined
            && args.observedIntervalEndAt === undefined
            && reservation.reconciliationEvidenceDigest === legacyEvidenceDigest
          )
          || reservation.reconciliationEvidenceDigest === v2EvidenceDigest
      if (!matchesReplay) {
        throw new Error('Reconciliation idempotency key was used for different evidence')
      }
      return { kind: 'replayed' as const, ...reservationSummary(reservation, !isV2PhaseGReservation(reservation)) }
    }

    const isV2Reservation = isV2PhaseGReservation(reservation)
    const isPendingRolloverSettlement = reservation.status === 'settled_charged'
      && reservation.billingAttributionStatus === 'estimated_pending_rollover_reconciliation'

    // Legacy d57f7910 parity: already-settled legacy reservations return `already_settled`
    // without requiring newer v2 billing-evidence arguments.
    if (
      !isV2Reservation
      && !isPendingRolloverSettlement
      && (reservation.status === 'settled_charged'
        || reservation.status === 'settled_no_charge'
        || reservation.status === 'released_undispatched')
    ) {
      return { kind: 'already_settled' as const, ...reservationSummary(reservation, true) }
    }

    // M7: Brand-new reconciliations STRICTLY require billingEvidenceId & explicit providerAccountKey.
    if (!normalizedBillingEvidenceId || normalizedBillingEvidenceId.length > 128) {
      throw new Error('Invalid verified billing evidence ID')
    }
    if (!normalizedProviderAccountKey || !ACCOUNT_KEY_PATTERN.test(normalizedProviderAccountKey)) {
      throw new Error('Reconciliation requires explicit providerAccountKey')
    }

    if (
      !isPendingRolloverSettlement
      && (reservation.status === 'settled_charged'
        || reservation.status === 'settled_no_charge'
        || reservation.status === 'released_undispatched')
    ) {
      return { kind: 'already_settled' as const, ...reservationSummary(reservation, false) }
    }

    if (!isPendingRolloverSettlement && reservation.status !== 'ambiguous_hold' && reservation.status !== 'dispatched') {
      throw new Error('Only dispatched, ambiguous, or rollover-pending reservations can be reconciled')
    }

    // ADR-0014 & M7: evidence MUST match original dispatch's provider, explicit
    // providerAccountKey (never defaulted!), accounting window, and product UTC spend month.
    if (
      args.provider !== reservation.provider
      || normalizedProviderAccountKey !== reservation.providerAccountKey
      || args.providerWindowKey !== reservation.providerWindowKey
      || args.productMonthKey !== reservation.productMonthKey
    ) {
      throw new Error('Reconciliation evidence does not match original provider or accounting window')
    }
    if (args.confirmedChargeMicroUsd > reservation.maxChargeMicroUsd) {
      throw new Error('Confirmed charge exceeds reserved maximum charge')
    }

    const wasDispatched = reservation.dispatchState === 'dispatched'
      || reservation.dispatchedAt !== undefined
      || reservation.permitUsedAt !== undefined
    const wasExpiryQuarantined = reservation.status === 'ambiguous_hold'
      && reservation.quarantinedByExpiry === true

    // M7: Require binding of first-use billing evidence to the target reservation via
    // EITHER matching providerRequestId OR an independently verified exclusive account
    // interval [observedIntervalStartAt, observedIntervalEndAt] enclosing dispatchedAt
    // with zero overlapping unattributed dispatches on (provider, providerAccountKey).
    let bindingKind: 'provider_request_id' | 'exclusive_interval'
    let boundProviderRequestIdHash: string | undefined
    if (normalizedProviderRequestId !== undefined) {
      if (normalizedProviderRequestId.length > 256) {
        throw new Error('Invalid provider request ID')
      }
      if (!reservation.providerRequestIdHash) {
        throw new Error('Target reservation has no recorded providerRequestId; exclusive account interval binding is required')
      }
      const candidateHash = await sha256(normalizedProviderRequestId)
      if (candidateHash !== reservation.providerRequestIdHash) {
        throw new Error('Billing evidence providerRequestId does not match target reservation')
      }
      bindingKind = 'provider_request_id'
      boundProviderRequestIdHash = candidateHash
    }
    else {
      if (
        args.observedIntervalStartAt === undefined
        || args.observedIntervalEndAt === undefined
        || !Number.isSafeInteger(args.observedIntervalStartAt)
        || !Number.isSafeInteger(args.observedIntervalEndAt)
        || args.observedIntervalStartAt <= 0
        || args.observedIntervalEndAt < args.observedIntervalStartAt
        || args.observedIntervalEndAt - args.observedIntervalStartAt > PHASE_G_MAX_EXCLUSIVE_INTERVAL_MS
      ) {
        throw new Error('Reconciliation requires binding to reservation providerRequestId or a valid exclusive account interval')
      }
      const targetTimestamp = reservation.dispatchedAt
        ?? reservation.permitUsedAt
        ?? (wasExpiryQuarantined && !wasDispatched && args.confirmedChargeMicroUsd === 0 ? reservation.createdAt : undefined)
      if (targetTimestamp === undefined) {
        throw new Error('Target reservation lacks dispatch timestamp for interval binding')
      }
      if (targetTimestamp < args.observedIntervalStartAt || targetTimestamp > args.observedIntervalEndAt) {
        throw new Error('Observed billing interval does not enclose target reservation dispatch timestamp')
      }
      const overlappingDispatches = await ctx.db
        .query('phaseGSearchReservations')
        .withIndex('by_provider_and_providerAccountKey_and_dispatchedAt', q => q
          .eq('provider', reservation.provider)
          .eq('providerAccountKey', reservation.providerAccountKey)
          .gte('dispatchedAt', args.observedIntervalStartAt!)
          .lte('dispatchedAt', args.observedIntervalEndAt!))
        .take(EXCLUSIVE_INTERVAL_SCAN_CAP)
      if (overlappingDispatches.length >= EXCLUSIVE_INTERVAL_SCAN_CAP) {
        throw new Error('Observed billing interval contains too many overlapping dispatches for exclusive attribution')
      }
      const conflictingOther = overlappingDispatches.find(other =>
        other._id !== reservation._id
        && other.billingAttributionStatus !== 'verified'
        && other.status !== 'released_undispatched')
      if (conflictingOther) {
        throw new Error('Observed billing interval overlaps another unattributed dispatch on this provider account')
      }
      bindingKind = 'exclusive_interval'
    }

    // #830 Req 1 & M7: Single-use verified billing evidence enforcement.
    const evidenceIdHash = await sha256(`billing-evidence:${normalizedBillingEvidenceId}`)
    const existingEvidenceReceipt = await ctx.db
      .query('phaseGSearchBillingEvidenceReceipts')
      .withIndex('by_evidenceIdHash', q => q.eq('evidenceIdHash', evidenceIdHash))
      .unique()
    if (existingEvidenceReceipt) {
      if (
        existingEvidenceReceipt.reservationId === String(reservation._id)
        && existingEvidenceReceipt.reconciliationKeyHash === reconciliationKeyHash
        && existingEvidenceReceipt.provider === reservation.provider
        && existingEvidenceReceipt.providerAccountKey === reservation.providerAccountKey
      ) {
        return { kind: 'replayed' as const, ...reservationSummary(reservation) }
      }
      throw new Error('Billing evidence ID has already been consumed by another reconciliation')
    }

    const now = resolveNowMs(args.nowMs)
    const [budgetPeriod, providerWindow] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
    ])
    if (!budgetPeriod || !providerWindow) throw new Error('Phase G ledger unavailable')

    // M6: Allow billedProductMonthKey to attribute to any plausible month persisted on
    // the reservation OR overlapping the pinned provider accounting window.
    const billedMonthKey = args.billedProductMonthKey ?? reservation.productMonthKey
    if (billedMonthKey < reservation.productMonthKey) {
      throw new Error('Billed product month cannot precede reservation product month')
    }
    if (billedMonthKey !== reservation.productMonthKey) {
      if (reservation.plausibleChargeMonthKeys && reservation.plausibleChargeMonthKeys.length > 0) {
        const inPlausibleMonths = reservation.plausibleChargeMonthKeys.includes(billedMonthKey)
        if (!inPlausibleMonths) {
          throw new Error('Billed product month does not match plausible charge months or pinned provider accounting window')
        }
      }
      else {
        const billedMonthStart = utcMonthStartMs(billedMonthKey)
        const billedMonthEnd = utcMonthEndMs(billedMonthKey)
        const overlapsWindow = providerWindow.windowStartsAt < billedMonthEnd
          && providerWindow.windowEndsAt > billedMonthStart
        if (!overlapsWindow) {
          throw new Error('Billed product month does not match plausible charge months or pinned provider accounting window')
        }
      }
    }

    // A1: Release account-scoped dispatch lease on reconciliation too.
    await releaseAccountDispatchLease(ctx, reservation, now)

    const releaseDispatchLeasePatch = {
      ...(providerWindow.activeDispatchReservationId === String(reservation._id)
        ? { activeDispatchReservationId: undefined, activeDispatchLeaseExpiresAt: undefined }
        : {}),
      ...(reservation.status === 'dispatched' && providerWindow.activeDispatchCount !== undefined
        ? { activeDispatchCount: Math.max(0, providerWindow.activeDispatchCount - 1) }
        : {}),
    }

    // Atomically record single-use billing evidence consumption in the same transaction.
    const billingEvidenceReceiptId = await ctx.db.insert('phaseGSearchBillingEvidenceReceipts', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: reservation.provider,
      providerAccountKey: reservation.providerAccountKey,
      evidenceIdHash,
      reservationId: String(reservation._id),
      reconciliationKeyHash,
      productMonthKey: reservation.productMonthKey,
      billedProductMonthKey: billedMonthKey,
      confirmedChargeMicroUsd: args.confirmedChargeMicroUsd,
      bindingKind,
      ...(boundProviderRequestIdHash ? { providerRequestIdHash: boundProviderRequestIdHash } : {}),
      ...(args.observedIntervalStartAt !== undefined ? { observedIntervalStartAt: args.observedIntervalStartAt } : {}),
      ...(args.observedIntervalEndAt !== undefined ? { observedIntervalEndAt: args.observedIntervalEndAt } : {}),
      consumedAt: now,
    })

    if (isPendingRolloverSettlement) {
      const priorDebited = reservation.settledMicroUsd
      if (budgetPeriod.consumedMicroUsd < priorDebited || providerWindow.consumedMicroUsd < priorDebited) {
        throw new Error('Phase G ledger integrity error')
      }
      if (billedMonthKey === reservation.productMonthKey) {
        await ctx.db.patch(budgetPeriod._id, {
          consumedMicroUsd: budgetPeriod.consumedMicroUsd - priorDebited + args.confirmedChargeMicroUsd,
          revision: budgetPeriod.revision + 1,
          updatedAt: now,
        })
        // A14: Atomically reconcile provisional lane spend total when confirmed charge differs.
        if (args.confirmedChargeMicroUsd !== priorDebited) {
          await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, {
            totalChargedMicroUsd: args.confirmedChargeMicroUsd - priorDebited,
          }, now)
        }
      }
      else {
        await ctx.db.patch(budgetPeriod._id, {
          consumedMicroUsd: budgetPeriod.consumedMicroUsd - priorDebited,
          revision: budgetPeriod.revision + 1,
          updatedAt: now,
        })
        // A14: Atomically move lane spend from provisional month to confirmed billed month.
        if (priorDebited > 0) {
          await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, {
            totalChargedMicroUsd: -priorDebited,
          }, now)
        }
        if (args.confirmedChargeMicroUsd > 0) {
          const billedPeriod = await getOrCreateBudgetPeriod(ctx, billedMonthKey, now)
          if (
            isBudgetPeriodCorrupt(billedPeriod)
            || billedPeriod.reservedMicroUsd + billedPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd > billedPeriod.ceilingMicroUsd
          ) {
            throw new Error('Billed product month ceiling exceeded; manual ledger reconciliation required')
          }
          await ctx.db.patch(billedPeriod._id, {
            consumedMicroUsd: billedPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd,
            revision: billedPeriod.revision + 1,
            updatedAt: now,
          })
          await incrementLaneCounter(ctx, billedMonthKey, reservation.lane, {
            totalChargedMicroUsd: args.confirmedChargeMicroUsd,
          }, now)
        }
      }
      await ctx.db.patch(providerWindow._id, {
        consumedMicroUsd: providerWindow.consumedMicroUsd - priorDebited + args.confirmedChargeMicroUsd,
        ...releaseDispatchLeasePatch,
        revision: providerWindow.revision + 1,
        updatedAt: now,
      })

      const finalStatus = args.confirmedChargeMicroUsd > 0 ? 'settled_charged' as const : 'settled_no_charge' as const
      await ctx.db.patch(reservation._id, {
        status: finalStatus,
        heldMicroUsd: 0,
        settledMicroUsd: args.confirmedChargeMicroUsd,
        billingAttributionStatus: 'verified',
        rolloverCarryoverMicroUsd: 0,
        billedProductMonthKey: billedMonthKey,
        billingEvidenceReceiptId,
        reconciliationRequired: false,
        reconciliationKeyHash,
        reconciliationEvidenceDigest: v2EvidenceDigest,
        reconciliationReceiptVersion: 2,
        outcomeCode: args.confirmedChargeMicroUsd > 0 ? 'reconciled_rollover_charged' : 'reconciled_rollover_no_charge',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })

      return {
        kind: 'reconciled' as const,
        reservationId: reservation._id,
        status: finalStatus,
        billingAttributionStatus: 'verified' as const,
        billedProductMonthKey: billedMonthKey,
        billingEvidenceReceiptId,
        heldMicroUsd: 0,
        settledMicroUsd: args.confirmedChargeMicroUsd,
        reconciliationRequired: false,
        revision: reservation.revision + 1,
        settledAt: now,
      }
    }

    if (
      budgetPeriod.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedRequests < 1
    ) {
      throw new Error('Phase G ledger integrity error')
    }

    const decrementsUnresolved = reservation.status === 'ambiguous_hold' && !wasExpiryQuarantined
    const charged = args.confirmedChargeMicroUsd > 0
    const releaseUndispatched = wasExpiryQuarantined && !wasDispatched && !charged

    if (billedMonthKey === reservation.productMonthKey) {
      await ctx.db.patch(budgetPeriod._id, {
        reservedMicroUsd: budgetPeriod.reservedMicroUsd - reservation.heldMicroUsd,
        consumedMicroUsd: budgetPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd,
        unresolvedHoldCount: decrementsUnresolved ? Math.max(0, budgetPeriod.unresolvedHoldCount - 1) : budgetPeriod.unresolvedHoldCount,
        revision: budgetPeriod.revision + 1,
        updatedAt: now,
      })
    }
    else {
      await ctx.db.patch(budgetPeriod._id, {
        reservedMicroUsd: budgetPeriod.reservedMicroUsd - reservation.heldMicroUsd,
        unresolvedHoldCount: decrementsUnresolved ? Math.max(0, budgetPeriod.unresolvedHoldCount - 1) : budgetPeriod.unresolvedHoldCount,
        revision: budgetPeriod.revision + 1,
        updatedAt: now,
      })
      if (charged) {
        const billedPeriod = await getOrCreateBudgetPeriod(ctx, billedMonthKey, now)
        if (
          isBudgetPeriodCorrupt(billedPeriod)
          || billedPeriod.reservedMicroUsd + billedPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd > billedPeriod.ceilingMicroUsd
        ) {
          throw new Error('Billed product month ceiling exceeded; manual ledger reconciliation required')
        }
        await ctx.db.patch(billedPeriod._id, {
          consumedMicroUsd: billedPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd,
          revision: billedPeriod.revision + 1,
          updatedAt: now,
        })
      }
    }
    // #482 Item 5 / ADR-0014: increment consumedRequests on reconciled dispatched calls,
    // while releasing quarantined undispatched holds without inflating consumedRequests
    // or decrementing unrelated unresolved holds.
    await ctx.db.patch(providerWindow._id, {
      reservedRequests: providerWindow.reservedRequests - 1,
      consumedRequests: releaseUndispatched ? providerWindow.consumedRequests : providerWindow.consumedRequests + 1,
      reservedMicroUsd: providerWindow.reservedMicroUsd - reservation.heldMicroUsd,
      consumedMicroUsd: providerWindow.consumedMicroUsd + args.confirmedChargeMicroUsd,
      unresolvedHoldCount: decrementsUnresolved ? Math.max(0, providerWindow.unresolvedHoldCount - 1) : providerWindow.unresolvedHoldCount,
      ...releaseDispatchLeasePatch,
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })

    const finalStatus = releaseUndispatched
      ? 'released_undispatched' as const
      : charged
        ? 'settled_charged' as const
        : 'settled_no_charge' as const
    await ctx.db.patch(reservation._id, {
      status: finalStatus,
      heldMicroUsd: 0,
      settledMicroUsd: args.confirmedChargeMicroUsd,
      billingAttributionStatus: 'verified',
      rolloverCarryoverMicroUsd: 0,
      billedProductMonthKey: billedMonthKey,
      billingEvidenceReceiptId,
      reconciliationRequired: false,
      reconciliationKeyHash,
      reconciliationEvidenceDigest: v2EvidenceDigest,
      reconciliationReceiptVersion: 2,
      ...(releaseUndispatched && reservation.productDayKey !== undefined ? { productDayKey: undefined, voidScopeKey: undefined } : {}),
      outcomeCode: releaseUndispatched
        ? 'reconciled_released_undispatched'
        : charged
          ? 'reconciled_charged'
          : 'reconciled_no_charge',
      settledAt: now,
      updatedAt: now,
      revision: reservation.revision + 1,
    })

    if (charged) {
      await incrementLaneCounter(ctx, billedMonthKey, reservation.lane, {
        totalChargedMicroUsd: args.confirmedChargeMicroUsd,
      }, now)
    }

    if (wasDispatched && reservation.provider === 'publisher_safe_fetch') {
      await refreshPublisherPermitBridge(ctx, reservation._id, now)
    }

    return {
      kind: 'reconciled' as const,
      reservationId: reservation._id,
      status: finalStatus,
      billingAttributionStatus: 'verified' as const,
      billedProductMonthKey: billedMonthKey,
      billingEvidenceReceiptId,
      heldMicroUsd: 0,
      settledMicroUsd: args.confirmedChargeMicroUsd,
      reconciliationRequired: false,
      revision: reservation.revision + 1,
      settledAt: now,
    }
  },
})

/**
 * Cancels an UNDISPATCHED reservation and releases its hold.
 * Strictly refuses to release any dispatched or ambiguous reservation (ADR-0014).
 */
export const cancelUndispatchedReservation = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    reservationId: v.id('phaseGSearchReservations'),
    permitToken: v.string(),
    reasonCode: v.optional(v.string()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (isLedgerEnabled()) {
      await assertInternalPilotGenerationAllowed(
        ctx,
        [{ table: 'phaseGSearchReservations', id: args.reservationId }],
        args.tokenIdentifier,
      )
    }
    const reservation = await ctx.db.get(args.reservationId)
    if (!reservation || reservation.userId !== args.tokenIdentifier) {
      throw new Error('Phase G reservation not found')
    }
    if (await sha256(args.permitToken) !== reservation.permitNonceHash) {
      throw new Error('Invalid dispatch permit token')
    }
    if (reservation.status === 'released_undispatched') {
      return { kind: 'already_released' as const, ...reservationSummary(reservation, !isV2PhaseGReservation(reservation)) }
    }
    if (
      reservation.status !== 'reserved'
      || reservation.dispatchState === 'dispatched'
      || reservation.permitUsedAt !== undefined
    ) {
      throw new Error('Dispatched or ambiguous reservation cannot be cancelled')
    }

    const reasonCode = args.reasonCode ?? 'cancelled_before_dispatch'
    if (!OUTCOME_CODE_PATTERN.test(reasonCode)) throw new Error('Invalid reason code')

    const now = resolveNowMs(args.nowMs)
    await releaseUndispatchedHold(ctx, reservation, now)
    await ctx.db.patch(reservation._id, {
      status: 'released_undispatched',
      heldMicroUsd: 0,
      reconciliationRequired: false,
      ...(reservation.productDayKey !== undefined ? { productDayKey: undefined, voidScopeKey: undefined } : {}),
      outcomeCode: reasonCode,
      settledAt: now,
      updatedAt: now,
      revision: reservation.revision + 1,
    })

    return {
      kind: 'released' as const,
      reservationId: reservation._id,
      status: 'released_undispatched' as const,
      heldMicroUsd: 0,
      revision: reservation.revision + 1,
      settledAt: now,
    }
  },
})

async function runExpireUndispatchedReservations(
  ctx: MutationCtx,
  nowMs?: number,
) {
  const now = resolveNowMs(nowMs)
  const expired = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_status_and_dispatchState_and_expiresAt', (q) => {
      const base = q
        .eq('status', 'reserved')
        .eq('dispatchState', 'permit_sealed')
      return isLedgerEnabled() ? base.lte('expiresAt', now) : base.lt('expiresAt', now)
    })
    .take(EXPIRY_CLEANUP_BATCH)

  let released = 0
  for (const row of expired) {
    if (row.permitUsedAt !== undefined) {
      await ctx.db.patch(row._id, {
        status: 'ambiguous_hold',
        reconciliationRequired: true,
        quarantinedByExpiry: true,
        outcomeCode: 'expiry_permit_already_used',
        updatedAt: now,
        revision: row.revision + 1,
      })
      continue
    }
    const [budgetPeriod, providerWindow] = await Promise.all([
      ctx.db.get(row.budgetPeriodId),
      ctx.db.get(row.providerWindowId),
    ])
    if (
      !budgetPeriod
      || !providerWindow
      || isBudgetPeriodCorrupt(budgetPeriod)
      || isProviderWindowCorrupt(providerWindow)
      || budgetPeriod.reservedMicroUsd < row.heldMicroUsd
      || providerWindow.reservedMicroUsd < row.heldMicroUsd
      || providerWindow.reservedRequests < 1
    ) {
      // Move corrupt/inconsistent expired holds out of the reserved expiry
      // index into explicit reconciliation so healthy holds behind them are
      // never starved while held funds remain conservatively preserved.
      await ctx.db.patch(row._id, {
        status: 'ambiguous_hold',
        reconciliationRequired: true,
        quarantinedByExpiry: true,
        outcomeCode: 'expiry_ledger_integrity_error',
        updatedAt: now,
        revision: row.revision + 1,
      })
      continue
    }
    await ctx.db.patch(budgetPeriod._id, {
      reservedMicroUsd: budgetPeriod.reservedMicroUsd - row.heldMicroUsd,
      revision: budgetPeriod.revision + 1,
      updatedAt: now,
    })
    await ctx.db.patch(providerWindow._id, {
      reservedRequests: providerWindow.reservedRequests - 1,
      reservedMicroUsd: providerWindow.reservedMicroUsd - row.heldMicroUsd,
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })
    await ctx.db.patch(row._id, {
      status: 'released_undispatched',
      heldMicroUsd: 0,
      reconciliationRequired: false,
      ...(row.productDayKey !== undefined ? { productDayKey: undefined, voidScopeKey: undefined } : {}),
      outcomeCode: 'expired_before_dispatch',
      settledAt: now,
      updatedAt: now,
      revision: row.revision + 1,
    })
    released++
  }

  // A11: Rollback-safe bounded retention sweep — drains expired fingerprints,
  // rate events, live dispatch leases, and expired shared public source excerpts
  // even after capability rollback when invoked via `expireUndispatchedReservations`,
  // while `expireUndispatchedReservationsCron` short-circuits with 0 DB reads when off!
  let purgedFingerprints = 0
  let purgedRateEvents = 0
  let purgedSharedSources = 0
  let purgedDispatchLeases = 0

  const expiredFingerprints = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_queryFingerprintExpiresAt', q => q.gt('queryFingerprintExpiresAt', 0).lte('queryFingerprintExpiresAt', now))
    .take(EXPIRY_CLEANUP_BATCH)
  for (const row of expiredFingerprints) {
    await ctx.db.patch(row._id, {
      queryFingerprint: undefined,
      queryFingerprintExpiresAt: undefined,
      updatedAt: now,
    })
    purgedFingerprints++
  }

  const expiredRateEvents = await ctx.db
    .query('phaseGSearchRateEvents')
    .withIndex('by_expiresAt', q => q.lte('expiresAt', now))
    .take(EXPIRY_CLEANUP_BATCH)
  for (const event of expiredRateEvents) {
    await ctx.db.delete(event._id)
    purgedRateEvents++
  }

  const expiredSharedSources = await ctx.db
    .query('phaseGSharedPublicSources')
    .withIndex('by_expiresAt', q => q.lte('expiresAt', now))
    .take(EXPIRY_CLEANUP_BATCH)
  for (const source of expiredSharedSources) {
    // Never delete canonical rights-withdrawal tombstones or internal metadata rows during cache TTL cleanup.
    if (isPhaseGMetaKey(source.canonicalUrl)) continue
    if (source.rightsStatus === 'prohibited') continue
    if (source.observationVersion !== undefined) continue
    if (source.rightsRevision && !(await readAuthority(ctx, source.canonicalUrl))?.root) {
      // Expire the cached material, retaining only the withdrawal barrier.
      const hostname = new URL(source.canonicalUrl).hostname
      const normalizedPathKey = source.normalizedPathKey ?? (await sourceRightsKey(source.canonicalUrl) ?? 'invalid')
      await ctx.db.replace(source._id, {
        storageVersion: source.storageVersion, canonicalUrl: source.canonicalUrl, normalizedPathKey,
        publicLocator: new URL(source.canonicalUrl).origin + '/', title: hostname, attribution: hostname,
        rightsStatus: source.rightsStatus, rightsProvenance: source.rightsProvenance,
        rightsRevision: source.rightsRevision, rightsWithdrawnAt: source.rightsWithdrawnAt,
        verifiedExcerpt: '', topicTokens: [], searchText: '', contentHash: '', contentType: source.contentType,
        verifiedAt: source.verifiedAt, expiresAt: MAX_VALID_UTC_TIMESTAMP_MS,
      })
    }
    else {
      await ctx.db.delete(source._id)
    }
    invalidatePhaseGSharedRowCache(ctx)
    purgedSharedSources++
  }

  const expiredDispatchLeases = await ctx.db
    .query('phaseGProviderDispatchLeases')
    .withIndex('by_expiresAt', q => q.lte('expiresAt', now))
    .take(EXPIRY_CLEANUP_BATCH)
  for (const lease of expiredDispatchLeases) {
    await ctx.db.delete(lease._id)
    purgedDispatchLeases++
  }

  await refreshPublisherPermitBridge(ctx, undefined, now)

  const hasMore = expired.length === EXPIRY_CLEANUP_BATCH
    || expiredFingerprints.length === EXPIRY_CLEANUP_BATCH
    || expiredRateEvents.length === EXPIRY_CLEANUP_BATCH
    || expiredSharedSources.length === EXPIRY_CLEANUP_BATCH
    || expiredDispatchLeases.length === EXPIRY_CLEANUP_BATCH

  const hasExtraRetention = purgedFingerprints > 0 || purgedRateEvents > 0 || purgedSharedSources > 0 || purgedDispatchLeases > 0
  return {
    released,
    ...(isLedgerEnabled() || hasExtraRetention
      ? { purgedFingerprints, purgedRateEvents, purgedSharedSources, purgedDispatchLeases }
      : {}),
    hasMore,
  }
}

/**
 * Bounded sweep releasing ONLY expired UNDISPATCHED reservations (`status === 'reserved'`
 * and `dispatchState === 'permit_sealed'`). Never touches `dispatched` or `ambiguous_hold` rows.
 * Preserves rollback authority to expire already-stored undispatched holds even when Phase G is off.
 */
export const expireUndispatchedReservations = internalMutation({
  args: {
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => await runExpireUndispatchedReservations(ctx, args.nowMs),
})

type ExpireUndispatchedResult = {
  released: number
  purgedFingerprints?: number
  purgedRateEvents?: number
  purgedSharedSources?: number
  purgedDispatchLeases?: number
  hasMore: boolean
  continuationScheduled?: boolean
}

/**
 * Scheduled cron wrapper for expiring undispatched Phase G reservations.
 * Short-circuits with 0 DB reads when Phase G is disabled (Learn Standard #1 / #642 Condition 2).
 */
export const expireUndispatchedReservationsCron = internalMutation({
  args: {
    nowMs: v.optional(v.number()),
    continuationDepth: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ExpireUndispatchedResult> => {
    if (!isLedgerEnabled()) {
      return { released: 0, hasMore: false }
    }
    const result = await runExpireUndispatchedReservations(ctx, args.nowMs)
    const depth = typeof args.continuationDepth === 'number' && Number.isSafeInteger(args.continuationDepth) && args.continuationDepth >= 0
      ? args.continuationDepth
      : 0
    if (result.hasMore && depth < MAX_EXPIRY_CRON_CONTINUATION_DEPTH) {
      await ctx.scheduler.runAfter(0, internal.learnPhaseGSearch.expireUndispatchedReservationsCron, {
        ...(args.nowMs !== undefined ? { nowMs: args.nowMs } : {}),
        continuationDepth: depth + 1,
      })
      return {
        ...result,
        continuationScheduled: true,
      }
    }
    return result
  },
})

/**
 * Operator / kill-switch control for a product UTC spend month budget period.
 * Pausing or kill-switching fails closed for ALL lanes including $0 routes.
 */
export const setBudgetPeriodStatus = internalMutation({
  args: {
    productMonthKey: v.string(),
    ledgerStatus: v.union(v.literal('active'), v.literal('paused'), v.literal('kill_switched')),
    pauseReason: v.optional(v.string()),
    // A14: Configurable operating alert thresholds & recipients (instead of hardcoded 50%/80%).
    earlyAlertThresholdRatio: v.optional(v.number()),
    nearCapAlertThresholdRatio: v.optional(v.number()),
    alertRecipients: v.optional(v.array(v.string())),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return { kind: 'disabled' as const }
    }
    assertUtcMonthKey(args.productMonthKey)
    const now = resolveNowMs(args.nowMs)
    const period = await getOrCreateBudgetPeriod(ctx, args.productMonthKey, now)

    const nextEarly = args.earlyAlertThresholdRatio ?? period.earlyAlertThresholdRatio ?? PHASE_G_DEFAULT_EARLY_ALERT_RATIO
    const nextNearCap = args.nearCapAlertThresholdRatio ?? period.nearCapAlertThresholdRatio ?? PHASE_G_DEFAULT_NEAR_CAP_ALERT_RATIO
    if (
      !Number.isFinite(nextEarly)
      || !Number.isFinite(nextNearCap)
      || nextEarly <= 0
      || nextNearCap >= 1
      || nextEarly >= nextNearCap
    ) {
      throw new Error('Invalid alert threshold ratios: require 0 < early < nearCap < 1')
    }

    let normalizedRecipients: string[] | undefined
    if (args.alertRecipients !== undefined) {
      if (args.alertRecipients.length > 16) {
        throw new Error('Too many alert recipients')
      }
      normalizedRecipients = []
      const seen = new Set<string>()
      for (const raw of args.alertRecipients) {
        const cleaned = raw.trim()
        if (!RECIPIENT_PATTERN.test(cleaned)) {
          throw new Error('Invalid alert recipient identifier')
        }
        if (!seen.has(cleaned)) {
          seen.add(cleaned)
          normalizedRecipients.push(cleaned)
        }
      }
    }

    await ctx.db.patch(period._id, {
      ledgerStatus: args.ledgerStatus,
      pauseReason: args.ledgerStatus === 'active' ? undefined : (args.pauseReason ?? args.ledgerStatus),
      ...(args.earlyAlertThresholdRatio !== undefined ? { earlyAlertThresholdRatio: nextEarly } : {}),
      ...(args.nearCapAlertThresholdRatio !== undefined ? { nearCapAlertThresholdRatio: nextNearCap } : {}),
      ...(normalizedRecipients !== undefined ? { alertRecipients: normalizedRecipients } : {}),
      revision: period.revision + 1,
      updatedAt: now,
    })
    const effectiveRecipients = normalizedRecipients ?? period.alertRecipients
    if (args.ledgerStatus !== 'active') {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${args.productMonthKey}:operator:${args.ledgerStatus}`,
        productMonthKey: args.productMonthKey,
        severity: 'hard_stop',
        alertCode: args.ledgerStatus === 'kill_switched' ? 'kill_switch_activated' : 'ledger_paused',
        exposureMicroUsd: period.reservedMicroUsd + period.consumedMicroUsd,
        ceilingMicroUsd: period.ceilingMicroUsd,
        recipients: effectiveRecipients,
        now,
      })
    }
    return {
      kind: 'updated' as const,
      productMonthKey: args.productMonthKey,
      ledgerStatus: args.ledgerStatus,
      earlyAlertThresholdRatio: nextEarly,
      nearCapAlertThresholdRatio: nextNearCap,
      ...(effectiveRecipients ? { alertRecipients: effectiveRecipients } : {}),
      revision: period.revision + 1,
    }
  },
})

/**
 * Internal operator/diagnostic read of a product UTC spend month, carryover
 * exposure, rollover attribution state, and deduplicated alerts.
 */
export const getBudgetLedgerStatus = internalQuery({
  args: {
    productMonthKey: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return {
        enabled: false as const,
        ...t2FallbackEnvelope('phase_g_disabled'),
      }
    }
    assertUtcMonthKey(args.productMonthKey)
    const [period, carryover, killSwitched, alerts] = await Promise.all([
      ctx.db
        .query('phaseGSearchBudgetPeriods')
        .withIndex('by_productMonthKey', q => q.eq('productMonthKey', args.productMonthKey))
        .unique(),
      computePriorMonthCarryoverExposure(ctx, args.productMonthKey),
      hasActiveKillSwitch(ctx),
      ctx.db
        .query('phaseGSearchAlerts')
        .withIndex('by_productMonthKey_and_severity', q => q.eq('productMonthKey', args.productMonthKey))
        .take(32),
    ])
    const ceilingMicroUsd = period?.ceilingMicroUsd ?? PHASE_G_MONTHLY_BUDGET_MICRO_USD
    const reservedMicroUsd = period?.reservedMicroUsd ?? 0
    const consumedMicroUsd = period?.consumedMicroUsd ?? 0
    const effectiveExposureMicroUsd = reservedMicroUsd + consumedMicroUsd + carryover.carryoverMicroUsd
    const availableMicroUsd = Math.max(0, ceilingMicroUsd - effectiveExposureMicroUsd)
    const ledgerStatus = killSwitched ? ('kill_switched' as const) : (period?.ledgerStatus ?? 'active')

    return {
      enabled: true as const,
      productMonthKey: args.productMonthKey,
      ledgerStatus,
      ceilingMicroUsd,
      reservedMicroUsd,
      consumedMicroUsd,
      unresolvedHoldCount: period?.unresolvedHoldCount ?? 0,
      carryoverMicroUsd: carryover.carryoverMicroUsd,
      carryoverCount: carryover.carryoverCount,
      rolloverSettlementCount: carryover.rolloverSettlementCount,
      availableMicroUsd,
      earlyAlertThresholdRatio: period?.earlyAlertThresholdRatio ?? PHASE_G_DEFAULT_EARLY_ALERT_RATIO,
      nearCapAlertThresholdRatio: period?.nearCapAlertThresholdRatio ?? PHASE_G_DEFAULT_NEAR_CAP_ALERT_RATIO,
      alertRecipients: period?.alertRecipients ?? [],
      alerts: alerts.map(alert => ({
        dedupeKey: alert.dedupeKey,
        severity: alert.severity,
        alertCode: alert.alertCode,
        provider: alert.provider,
        ...(alert.recipients ? { recipients: alert.recipients } : {}),
        occurrenceCount: alert.occurrenceCount,
        firstEmittedAt: alert.firstEmittedAt,
        lastEmittedAt: alert.lastEmittedAt,
      })),
      allowLabelledT2Teaching: true as const,
    }
  },
})

/**
 * Public owner-scoped discovery status query.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 * Strictly excludes provider names, provider accounts, windows, ceilings, and
 * billing internals from owner-visible output (#482).
 */
export const getOwnerDiscoveryStatus = query({
  args: {},
  handler: async (ctx) => {
    if (!isLedgerEnabled()) {
      return {
        enabled: false as const,
        recentReservations: [],
        ...t2FallbackEnvelope('phase_g_disabled'),
      }
    }
    const tokenIdentifier = await requireLearnV2QueryAccess(ctx)

    const rows = await ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_userId', q => q.eq('userId', tokenIdentifier))
      .order('desc')
      .take(16)

    return {
      enabled: true as const,
      policyVersion: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
      allowLabelledT2Teaching: true as const,
      fallbackTier: 'T2' as const,
      fallbackLabel: T2_REQUIRED_LABEL,
      recentReservations: rows.map(projectPhaseGReservationForOwnerExport),
    }
  },
})
