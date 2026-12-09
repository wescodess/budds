import { ConvexError, v } from 'convex/values'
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
  pilotMarker,
} from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import { getLiveFolder } from './lib/folderAncestry'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { hasLearnV2Access, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { documentMatchesSnapshot } from './lib/learnV2BackingSource'
import { isLiveLearnPlanWork } from './lib/learnV2PlanPins'
import { admitScopedLearnHelp } from './lib/learnV2HelpAdmission'
import { helpAdmissionKey, LEARN_HELP_ADMISSION_VERSION } from './lib/learnV2HelpContract'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { admitLearnV2PublicQuery } from '../server/utils/learn-v2-public-query'
import {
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
  extractObjectiveGapTerms,
  matchesObjectiveGapRelevance,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
  T2_REQUIRED_LABEL,
  type DiscoveryCandidate,
} from '../shared/learn-phase-g-discovery'

export const PHASE_G_MONTHLY_BUDGET_MICRO_USD = LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD
export const PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD = LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
export const PHASE_G_DELETED_OWNER = '__learn_phase_g_deleted_owner__'
export const PHASE_G_RESERVATION_TTL_MS = 5 * 60 * 1000
export const PHASE_G_DISPATCH_LEASE_MS = 30 * 1000
export const PHASE_G_QUERY_FINGERPRINT_TTL_MS = 24 * 60 * 60 * 1000
export const PHASE_G_SHARED_SOURCE_TTL_MS = 7 * 24 * 60 * 60 * 1000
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
const MAX_CARRYOVER_SCAN = 256
const FAIR_USE_SCAN_CAP = 32
const EXISTING_ACCEPTED_SCAN_LIMIT = 12
const OPEN_ASSESSMENT_SCAN_CAP = 16
const OBJECTIVES_SCAN_LIMIT = 24
const SHARED_SOURCE_SCAN_LIMIT = 32
const EDITABLE_BLUEPRINT_STATUSES = new Set(['draft', 'source_review', 'map_review'])
const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/u
const HMAC_FINGERPRINT_PATTERN = /^hmac-sha256:[a-f0-9]{64}$/u
const UTC_MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u
const WINDOW_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/u
const ACCOUNT_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u
const PROFILE_VERSION_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u
const OUTCOME_CODE_PATTERN = /^[a-z0-9_]{1,64}$/u
const LEGACY_SEARCH_PROVIDER = 'tavily_free'
const VERIFIED_NO_CHARGE_HTTP_STATUSES = new Set([400, 401, 402, 403])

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
  let screened: string
  try {
    screened = admitLearnV2PublicQuery(rawCombined)
  }
  catch (error) {
    const looksLikePersonContext = /\b(?:named|person|contact|employee|student|patient|client)\b/iu.test(rawCombined)
    const isTitleCaseTopicOnly = !looksLikePersonContext && /^\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+){1,3}$/u.test(rawCombined)
    if (!isTitleCaseTopicOnly) {
      throw error
    }
    screened = admitLearnV2PublicQuery(rawCombined.toLowerCase())
  }
  const gapTerms = extractObjectiveGapTerms([screened])
  const candidateQuery = gapTerms.length > 0 ? gapTerms.slice(0, 12).join(' ') : screened.toLowerCase()
  const finalQuery = candidateQuery.length >= 3
    ? admitLearnV2PublicQuery(candidateQuery)
    : admitLearnV2PublicQuery(screened.toLowerCase())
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
      attemptCount: existing.attemptCount + (delta.attemptCount ?? 0),
      hitCount: existing.hitCount + (delta.hitCount ?? 0),
      zeroResultCount: existing.zeroResultCount + (delta.zeroResultCount ?? 0),
      errorCount: existing.errorCount + (delta.errorCount ?? 0),
      deniedCount: existing.deniedCount + (delta.deniedCount ?? 0),
      totalChargedMicroUsd: existing.totalChargedMicroUsd + (delta.totalChargedMicroUsd ?? 0),
      updatedAt: now,
    })
    return
  }

  await ctx.db.insert('phaseGSearchLaneCounters', {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    productMonthKey,
    lane,
    attemptCount: delta.attemptCount ?? 0,
    hitCount: delta.hitCount ?? 0,
    zeroResultCount: delta.zeroResultCount ?? 0,
    errorCount: delta.errorCount ?? 0,
    deniedCount: delta.deniedCount ?? 0,
    totalChargedMicroUsd: delta.totalChargedMicroUsd ?? 0,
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
    now: number
  },
): Promise<void> {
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
    now: number
  },
): Promise<void> {
  if (args.ceilingMicroUsd <= 0) return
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
      now: args.now,
    })
  }
  else if (ratio >= 0.8) {
    await emitDeduplicatedAlert(ctx, {
      dedupeKey: `${args.productMonthKey}:budget:near_cap`,
      productMonthKey: args.productMonthKey,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey,
      severity: 'near_cap',
      alertCode: 'monthly_budget_near_cap',
      exposureMicroUsd: args.exposureMicroUsd,
      ceilingMicroUsd: args.ceilingMicroUsd,
      now: args.now,
    })
  }
  else if (ratio >= 0.5) {
    await emitDeduplicatedAlert(ctx, {
      dedupeKey: `${args.productMonthKey}:budget:early`,
      productMonthKey: args.productMonthKey,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey,
      severity: 'early',
      alertCode: 'monthly_budget_early_threshold',
      exposureMicroUsd: args.exposureMicroUsd,
      ceilingMicroUsd: args.ceilingMicroUsd,
      now: args.now,
    })
  }
}

type ResolvedProviderProfile = {
  profileId?: Id<'phaseGProviderProfiles'>
  provider: PhaseGProvider
  providerAccountKey: string
  profileVersion: string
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

function isProfileCorrupt(profile: Doc<'phaseGProviderProfiles'>): boolean {
  const paidProvider = profile.provider === 'web_exa_lite'
  if (
    profile.storageVersion !== LEARN_PHASE_G_STORAGE_VERSION
    || !ACCOUNT_KEY_PATTERN.test(profile.providerAccountKey)
    || !PROFILE_VERSION_PATTERN.test(profile.profileVersion)
    || !WINDOW_KEY_PATTERN.test(profile.providerWindowKey)
    || !Number.isSafeInteger(profile.windowStartsAt)
    || !Number.isSafeInteger(profile.windowEndsAt)
    || profile.windowEndsAt <= profile.windowStartsAt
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
  if (paidProvider) {
    if (
      profile.billingMode !== 'paid'
      || profile.maxChargeMicroUsdPerRequest > PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
      || profile.maxChargeMicroUsdPerRequest < 1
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
  if (profile.verifiedNoChargeHttpStatuses) {
    if (!profile.verifiedNoChargeHttpStatuses.every(code => Number.isSafeInteger(code) && VERIFIED_NO_CHARGE_HTTP_STATUSES.has(code))) {
      return true
    }
  }
  return false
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
  const candidates = await ctx.db
    .query('phaseGProviderProfiles')
    .withIndex('by_provider_and_approvalStatus_and_enabled', q => q
      .eq('provider', args.provider)
      .eq('approvalStatus', 'approved')
      .eq('enabled', true))
    .take(16)

  const filtered = candidates.filter(profile =>
    (args.providerAccountKey === undefined || profile.providerAccountKey === args.providerAccountKey)
    && (args.profileVersion === undefined || profile.profileVersion === args.profileVersion))

  if (filtered.length === 0) {
    // Publisher safe-fetch is Budds' own direct $0 HTTPS verifier; allow a safe
    // built-in $0 policy unless a stored publisher_safe_fetch profile was explicitly
    // revoked or disabled.
    if (args.provider === 'publisher_safe_fetch' && args.providerAccountKey === undefined && args.profileVersion === undefined) {
      const revokedOrDisabled = await ctx.db
        .query('phaseGProviderProfiles')
        .withIndex('by_provider_and_approvalStatus_and_enabled', q => q
          .eq('provider', 'publisher_safe_fetch')
          .eq('approvalStatus', 'revoked'))
        .first()
      const approvedDisabled = await ctx.db
        .query('phaseGProviderProfiles')
        .withIndex('by_provider_and_approvalStatus_and_enabled', q => q
          .eq('provider', 'publisher_safe_fetch')
          .eq('approvalStatus', 'approved')
          .eq('enabled', false))
        .first()
      if (revokedOrDisabled || approvedDisabled) {
        return { ok: false, reason: 'provider_profile_revoked' }
      }
      return {
        ok: true,
        profile: {
          provider: 'publisher_safe_fetch',
          providerAccountKey: 'budds_safe_fetch',
          profileVersion: 'builtin-safe-fetch.v1',
          billingMode: 'free',
          windowStartsAt: utcMonthStartMs(args.productMonthKey),
          windowEndsAt: utcMonthEndMs(args.productMonthKey),
          providerWindowKey: args.productMonthKey,
          maxRequestsPerWindow: 100_000,
          maxSpendMicroUsdPerWindow: 0,
          maxChargeMicroUsdPerRequest: 0,
          costHeadroomMicroUsd: 0,
          maxConcurrentDispatches: 3,
          rateLimitRequests: 60,
          rateLimitWindowMs: 60_000,
          requireDispatchLease: false,
          verifiedNoChargeHttpStatuses: [],
        },
      }
    }
    return { ok: false, reason: 'provider_profile_unapproved' }
  }

  // Prefer the newest active profile matching `now` within [windowStartsAt, windowEndsAt).
  const active = filtered
    .filter(profile => !isProfileCorrupt(profile) && args.now >= profile.windowStartsAt && args.now < profile.windowEndsAt)
    .sort((a, b) => (b.updatedAt - a.updatedAt) || (b.revision - a.revision))

  const selected = active[0]
  if (!selected) {
    const anyCorrupt = filtered.some(isProfileCorrupt)
    return { ok: false, reason: anyCorrupt ? 'provider_profile_corrupt' : 'provider_profile_window_inactive' }
  }

  const rate = effectiveRateCap(selected.provider, selected.rateLimitRequests, selected.rateLimitWindowMs)
  return {
    ok: true,
    profile: {
      profileId: selected._id,
      provider: selected.provider,
      providerAccountKey: selected.providerAccountKey,
      profileVersion: selected.profileVersion,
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
    },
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
  const flagged = await ctx.db
    .query('phaseGSearchProviderWindows')
    .withIndex('by_provider_and_status', q => q
      .eq('provider', provider)
      .eq('status', 'review_required'))
    .first()
  return flagged !== null
}

/**
 * Bounded live-assessment predicate (#830 / ADR-0007):
 * Reuses `isLiveLearnPlanWork` plus close-time and cancellation checks so
 * elapsed or cancelled `test_open` rows do not block discovery after authority
 * closes, while failing closed if the bounded scan saturates.
 */
export function isLiveOpenAssessmentTest(
  row: Doc<'learnAssessmentOpportunities'>,
  now: number,
): boolean {
  if (row.phase !== 'test_open') return false
  if (!isLiveLearnPlanWork(row)) return false
  if (row.submissionId !== undefined) return false
  if (row.pilotLearnerCancelledAt !== undefined || row.pilotDeliveryDeniedAt !== undefined) return false
  if (row.todayWindowOutcome !== undefined) return false
  if (row.todayAdmission === 'closed') return false
  if (Number.isFinite(row.closeAt) && now >= row.closeAt) return false
  return true
}

export async function hasOpenAssessmentTest(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  now: number,
): Promise<boolean> {
  const rows = await ctx.db
    .query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_phase', q => q.eq('userId', tokenIdentifier).eq('phase', 'test_open'))
    .take(OPEN_ASSESSMENT_SCAN_CAP)
  if (rows.length >= OPEN_ASSESSMENT_SCAN_CAP) return true
  return rows.some(row => isLiveOpenAssessmentTest(row, now))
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
  const [openHolds, pendingRolloverSettlements] = await Promise.all([
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_reconciliationRequired_and_providerWindowEndsAt', q => q
        .eq('reconciliationRequired', true)
        .gte('providerWindowEndsAt', monthStart))
      .take(MAX_CARRYOVER_SCAN),
    ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_billingAttributionStatus_and_providerWindowEndsAt', q => q
        .eq('billingAttributionStatus', 'estimated_pending_rollover_reconciliation')
        .gte('providerWindowEndsAt', monthStart))
      .take(MAX_CARRYOVER_SCAN),
  ])

  if (openHolds.length >= MAX_CARRYOVER_SCAN || pendingRolloverSettlements.length >= MAX_CARRYOVER_SCAN) {
    return {
      carryoverMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      carryoverCount: openHolds.length + pendingRolloverSettlements.length,
      rolloverSettlementCount: pendingRolloverSettlements.length,
      saturated: true,
      priorPeriodPaused: false,
    }
  }

  let carryoverMicroUsd = 0
  let carryoverCount = 0
  let rolloverSettlementCount = 0
  const seenIds = new Set<string>()
  const priorPeriodIds = new Set<Id<'phaseGSearchBudgetPeriods'>>()

  for (const row of openHolds) {
    if (row.productMonthKey < productMonthKey && row.maxChargeMicroUsd > 0 && row.heldMicroUsd > 0) {
      seenIds.add(String(row._id))
      carryoverMicroUsd += row.heldMicroUsd
      carryoverCount++
      priorPeriodIds.add(row.budgetPeriodId)
    }
  }

  for (const row of pendingRolloverSettlements) {
    if (seenIds.has(String(row._id))) continue
    const carryoverAmount = row.rolloverCarryoverMicroUsd ?? row.settledMicroUsd
    if (row.productMonthKey < productMonthKey && row.maxChargeMicroUsd > 0 && carryoverAmount > 0) {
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

function reservationSummary(row: Doc<'phaseGSearchReservations'>) {
  return {
    reservationId: row._id,
    status: row.status,
    dispatchState: row.dispatchState,
    reconciliationRequired: row.reconciliationRequired,
    billingAttributionStatus: row.billingAttributionStatus,
    rolloverCarryoverMicroUsd: row.rolloverCarryoverMicroUsd,
    productMonthKey: row.productMonthKey,
    providerWindowKey: row.providerWindowKey,
    providerAccountKey: row.providerAccountKey,
    providerProfileVersion: row.providerProfileVersion,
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

/**
 * Redacted owner-export projection (#482): strictly excludes provider names,
 * provider account keys, provider windows, provider request IDs, budget period
 * IDs, dollar ceilings/balances, permit hashes, idempotency keys, request
 * fingerprints, query fingerprints, and query digests.
 */
export function projectPhaseGReservationForOwnerExport(row: Doc<'phaseGSearchReservations'>) {
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    status: row.status,
    reconciliationRequired: row.reconciliationRequired,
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
  if (rows.length > 0) {
    return rows.length
  }

  // After all reservations are drained/anonymized, delete any owner-scoped folderless
  // first-lesson Void sources and Voids (#830/#831).
  let deleted = 0
  for (const status of ['active', 'archived'] as const) {
    const folderlessVoids = await ctx.db
      .query('phaseGFolderlessVoids')
      .withIndex('by_userId_and_status', q => q.eq('userId', userId).eq('status', status))
      .take(limit)
    for (const voidRow of folderlessVoids) {
      const sources = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', userId)
          .eq('folderlessVoidId', voidRow._id))
        .take(limit - deleted)
      for (const source of sources) {
        await ctx.db.delete(source._id)
        deleted += 1
        if (deleted >= limit) return deleted
      }
      await ctx.db.delete(voidRow._id)
      deleted += 1
      if (deleted >= limit) return deleted
    }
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
    if (
      !Number.isSafeInteger(args.windowStartsAt)
      || !Number.isSafeInteger(args.windowEndsAt)
      || args.windowEndsAt <= args.windowStartsAt
    ) {
      throw new Error('Invalid provider profile window bounds')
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
      if (args.billingMode !== 'paid' || args.maxChargeMicroUsdPerRequest < 1 || args.maxChargeMicroUsdPerRequest > PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD) {
        throw new Error('Paid provider profile must declare paid billing mode within Exa Lite max charge ceiling')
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
    if (args.verifiedNoChargeHttpStatuses) {
      for (const code of args.verifiedNoChargeHttpStatuses) {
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
      ...(args.verifiedNoChargeHttpStatuses ? { verifiedNoChargeHttpStatuses: [...new Set(args.verifiedNoChargeHttpStatuses)].sort((a, b) => a - b) } : {}),
      enabled: args.enabled,
      updatedAt: now,
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        ...payload,
        revision: existing.revision + 1,
      })
      return {
        kind: 'updated' as const,
        profileId: existing._id,
        revision: existing.revision + 1,
      }
    }

    const profileId = await ctx.db.insert('phaseGProviderProfiles', {
      ...payload,
      revision: 1,
      createdAt: now,
    })
    return {
      kind: 'created' as const,
      profileId,
      revision: 1,
    }
  },
})

/**
 * Stores Budds' own verified public publisher fetch in the shared public source
 * cache (ADR-0011). Never caches raw provider payloads, learner queries, private
 * material, or rights-unknown/prohibited pages.
 */
export const storeVerifiedSharedPublicSource = internalMutation({
  args: {
    canonicalUrl: v.string(),
    publicLocator: v.string(),
    title: v.string(),
    publisher: v.optional(v.string()),
    attribution: v.string(),
    license: v.optional(v.string()),
    licenseUrl: v.optional(v.string()),
    rightsProvenance: v.union(v.literal('link_license'), v.literal('html_license')),
    contentHash: v.string(),
    contentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
    verifiedExcerpt: v.string(),
    doi: v.optional(v.string()),
    citationUrls: v.optional(v.array(v.string())),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!HAS_PHASE_G_CAPABILITIES || !LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache) {
      return { kind: 'disabled' as const }
    }
    const canonicalUrl = canonicalizeDiscoveryUrl(args.canonicalUrl)
    const publicLocator = canonicalizeDiscoveryUrl(args.publicLocator)
    const title = args.title.trim().slice(0, 300)
    const verifiedExcerpt = args.verifiedExcerpt.trim().slice(0, 2_000)
    if (!canonicalUrl || !publicLocator || !title || !verifiedExcerpt || !args.contentHash.trim()) {
      return { kind: 'rejected' as const }
    }
    const now = resolveNowMs(args.nowMs)
    const topicTokens = extractObjectiveGapTerms([title, verifiedExcerpt]).slice(0, 32)
    const sanitizedCitations = (args.citationUrls ?? [])
      .map(url => canonicalizeDiscoveryUrl(url))
      .filter((url): url is string => url !== null)
      .slice(0, 8)
    const existing = await ctx.db
      .query('phaseGSharedPublicSources')
      .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', canonicalUrl))
      .unique()

    const doc = {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      canonicalUrl,
      publicLocator,
      title,
      ...(args.publisher?.trim() ? { publisher: args.publisher.trim().slice(0, 160) } : {}),
      attribution: args.attribution.trim().slice(0, 240) || new URL(canonicalUrl).hostname,
      ...(args.license?.trim() ? { license: args.license.trim().slice(0, 80) } : {}),
      ...(args.licenseUrl && canonicalizeDiscoveryUrl(args.licenseUrl) ? { licenseUrl: canonicalizeDiscoveryUrl(args.licenseUrl)! } : {}),
      rightsStatus: 'permitted' as const,
      rightsProvenance: args.rightsProvenance,
      contentHash: args.contentHash.trim().slice(0, 128),
      contentType: args.contentType,
      verifiedExcerpt,
      topicTokens,
      ...(args.doi?.trim() ? { doi: args.doi.trim().slice(0, 128) } : {}),
      ...(sanitizedCitations.length > 0 ? { citationUrls: sanitizedCitations } : {}),
      verifiedAt: now,
      expiresAt: now + PHASE_G_SHARED_SOURCE_TTL_MS,
    }

    if (existing) {
      await ctx.db.patch(existing._id, doc)
      return { kind: 'updated' as const, sourceId: existing._id }
    }
    const sourceId = await ctx.db.insert('phaseGSharedPublicSources', doc)
    return { kind: 'stored' as const, sourceId }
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
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return {
        enabled: false as const,
        admitted: false as const,
        reason: 'phase_g_disabled' as const,
        derivedSearchQuery: '',
        gapTerms: [] as string[],
        coverageThreshold: 3,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
        acceptedSnapshotPins: [] as AcceptedSnapshotPin[],
        sharedPublicCandidates: [] as DiscoveryCandidate[],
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
        coverageThreshold: 3,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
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
    let coverageThreshold: number
    const existingAcceptedCandidates: DiscoveryCandidate[] = []
    const existingAcceptedExcludeUrls: string[] = []
    const acceptedSnapshotPins: AcceptedSnapshotPin[] = []

    if (scope.kind === 'folderless_first_lesson') {
      const folderlessVoid = await requireCurrentFolderlessVoid(
        ctx,
        args.tokenIdentifier,
        scope.folderlessVoidId,
        scope.expectedVoidRevision,
      )
      const derived = derivePublicSearchQueryFromTopicParts([folderlessVoid.title, folderlessVoid.focus])
      derivedSearchQuery = derived.query
      gapTerms = derived.gapTerms
      coverageThreshold = 3

      const folderlessSources = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('folderlessVoidId', scope.folderlessVoidId))
        .take(EXISTING_ACCEPTED_SCAN_LIMIT)

      for (const source of folderlessSources) {
        if (source.tier !== 'T0') continue
        const canonical = canonicalizeDiscoveryUrl(source.publicLocator)
        if (!canonical) continue
        const candidate: DiscoveryCandidate = {
          id: `accepted:folderless:${String(source._id)}`,
          title: source.title,
          url: canonical,
          publicLocator: canonical,
          sourceKind: 'web',
          snippet: source.verifiedExcerpt,
          lane: 'existing_accepted',
          provenanceTier: 'T0',
          rightsStatus: source.rightsStatus,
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
        existingAcceptedExcludeUrls.push(canonical)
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
      const activeObjectives = gapObjectives.length > 0 ? gapObjectives : targetObjectives

      const topicParts: Array<string | undefined> = activeObjectives.length > 0
        ? activeObjectives.slice(0, 3).flatMap(obj => [obj.title, obj.capability, obj.gapReason])
        : [learningVoid.title, revision.desiredOutcome]

      const derived = derivePublicSearchQueryFromTopicParts(topicParts)
      derivedSearchQuery = derived.query
      gapTerms = derived.gapTerms
      coverageThreshold = gapObjectives.length > 0
        ? Math.max(1, Math.min(4, gapObjectives.length))
        : 3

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
        if (!canonicalPublic) continue
        const parsedPublic = new URL(canonicalPublic)
        const originOnlyUrl = `${parsedPublic.origin}/`
        if (sourceIdentity.canonicalUrl) {
          const canonicalFull = canonicalizeDiscoveryUrl(sourceIdentity.canonicalUrl)
          if (canonicalFull) existingAcceptedExcludeUrls.push(canonicalFull)
        }
        const hostname = parsedPublic.hostname
        const title = snapshot.filename?.trim() || sourceIdentity.title?.trim() || hostname
        const webCandidate: DiscoveryCandidate = {
          id: `accepted:${String(snapshot.sourceIdentityId)}`,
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

    // ADR-0011 shared public source cache (ONLY Budds' own verified permitted public fetches).
    const sharedPublicCandidates: DiscoveryCandidate[] = []
    if (LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache && !ledgerUnavailableReason) {
      const cachedRows = await ctx.db
        .query('phaseGSharedPublicSources')
        .withIndex('by_expiresAt', q => q.gt('expiresAt', now))
        .take(SHARED_SOURCE_SCAN_LIMIT)
      for (const row of cachedRows) {
        const candidate: DiscoveryCandidate = {
          id: `shared:${String(row._id)}`,
          title: row.title,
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
          verifiedContentType: row.contentType,
          verifiedExcerpt: row.verifiedExcerpt,
          verifiedRightsProvenance: row.rightsProvenance,
        }
        if (matchesObjectiveGapRelevance(candidate, gapTerms)) {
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
      coverageThreshold,
      existingAcceptedCandidates,
      existingAcceptedExcludeUrls,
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
    deliverHelp: v.boolean(),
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
    if (scope.kind === 'blueprint' && args.acceptedSnapshotPins.length > 0) {
      const pinsValid = await verifyAcceptedSnapshotPins(ctx, args.tokenIdentifier, scope.learningVoidId, args.acceptedSnapshotPins)
      if (!pinsValid) {
        return { admitted: false as const, reason: 'accepted_source_revoked_before_delivery' as const }
      }
    }
    if (args.deadlineAt !== undefined && now >= args.deadlineAt) {
      return { admitted: false as const, reason: 'run_deadline_exceeded' as const }
    }

    if (args.deliverHelp && scope.kind === 'blueprint' && LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const helpAdmission = await admitScopedLearnHelp(
        ctx,
        {
          version: LEARN_HELP_ADMISSION_VERSION,
          kind: 'search',
          scope: { references: [{ kind: 'learning_void', id: scope.learningVoidId }] },
          idempotencyKey: await helpAdmissionKey('action:search', args.idempotencyKey),
        },
        true,
      )
      if (helpAdmission.status === 'denied') {
        return { admitted: false as const, reason: helpAdmission.reasonCode }
      }
    }

    return { admitted: true as const }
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
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    queryFingerprint: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('phase_g_disabled'),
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

    assertHash(args.idempotencyKeyHash, 'idempotency key hash')
    assertHash(args.requestFingerprint, 'request fingerprint')
    assertKeyedQueryFingerprint(args.queryFingerprint)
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
      ...(profile.profileId ? { profileId: profile.profileId } : {}),
      profileVersion: profile.profileVersion,
      costHeadroomMicroUsd: profile.costHeadroomMicroUsd,
      revision: providerWindow.revision + 1,
      updatedAt: now,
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
      ...(profile.profileId ? { providerProfileId: profile.profileId } : {}),
      providerProfileVersion: profile.profileVersion,
      budgetPeriodId: budgetPeriod._id,
      providerWindowId: providerWindow._id,
      productMonthKey,
      providerWindowKey: profile.providerWindowKey,
      providerWindowEndsAt: providerWindow.windowEndsAt,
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
      queryFingerprint: args.queryFingerprint,
      queryFingerprintExpiresAt: now + PHASE_G_QUERY_FINGERPRINT_TTL_MS,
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

    // #830 Req 2: Re-verify the pinned approved provider profile is still active at dispatch.
    let profile: ResolvedProviderProfile
    if (reservation.providerProfileId) {
      const storedProfile = await ctx.db.get(reservation.providerProfileId)
      if (
        !storedProfile
        || storedProfile.approvalStatus !== 'approved'
        || !storedProfile.enabled
        || isProfileCorrupt(storedProfile)
        || now < storedProfile.windowStartsAt
        || now >= storedProfile.windowEndsAt
      ) {
        return await releaseBeforeDispatch('provider_profile_revoked', true)
      }
      const rate = effectiveRateCap(storedProfile.provider, storedProfile.rateLimitRequests, storedProfile.rateLimitWindowMs)
      profile = {
        profileId: storedProfile._id,
        provider: storedProfile.provider,
        providerAccountKey: storedProfile.providerAccountKey,
        profileVersion: storedProfile.profileVersion,
        billingMode: storedProfile.billingMode,
        windowStartsAt: storedProfile.windowStartsAt,
        windowEndsAt: storedProfile.windowEndsAt,
        providerWindowKey: storedProfile.providerWindowKey,
        maxRequestsPerWindow: storedProfile.maxRequestsPerWindow,
        maxSpendMicroUsdPerWindow: storedProfile.maxSpendMicroUsdPerWindow,
        maxChargeMicroUsdPerRequest: storedProfile.maxChargeMicroUsdPerRequest,
        costHeadroomMicroUsd: storedProfile.costHeadroomMicroUsd,
        maxConcurrentDispatches: effectiveConcurrencyCap(storedProfile.provider, storedProfile.maxConcurrentDispatches),
        rateLimitRequests: rate.requests,
        rateLimitWindowMs: rate.windowMs,
        requireDispatchLease: storedProfile.provider === 'web_exa_lite' ? true : storedProfile.requireDispatchLease,
        verifiedNoChargeHttpStatuses: [...(storedProfile.verifiedNoChargeHttpStatuses ?? [])],
      }
    }
    else {
      const resolved = await resolveApprovedProviderProfile(ctx, {
        provider: reservation.provider,
        providerAccountKey: reservation.provider === 'publisher_safe_fetch' ? undefined : reservation.providerAccountKey,
        profileVersion: reservation.provider === 'publisher_safe_fetch' ? undefined : reservation.providerProfileVersion,
        now,
        productMonthKey: reservation.productMonthKey,
      })
      if (!resolved.ok) {
        return await releaseBeforeDispatch(resolved.reason, true)
      }
      profile = resolved.profile
    }

    const [budgetPeriod, providerWindow, killSwitched, providerReviewRequired] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
      hasActiveKillSwitch(ctx),
      hasProviderReviewRequiredWindow(ctx, reservation.provider),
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
    if (killSwitched || providerReviewRequired) {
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
    if (providerWindow.cooldownUntil !== undefined && now < providerWindow.cooldownUntil) {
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

    // #830 Req 2: Exclusive dispatch lease serialization for paid Exa Lite.
    if (
      profile.requireDispatchLease
      && providerWindow.activeDispatchReservationId
      && providerWindow.activeDispatchReservationId !== String(reservation._id)
      && (providerWindow.activeDispatchLeaseExpiresAt ?? 0) > now
    ) {
      return await releaseBeforeDispatch('dispatch_lease_busy', true)
    }

    // #830 Req 2: Per-provider short-window concurrency & rate limit enforcement.
    const inFlightRows = await ctx.db
      .query('phaseGSearchReservations')
      .withIndex('by_providerWindowId_and_status', q => q
        .eq('providerWindowId', providerWindow._id)
        .eq('status', 'dispatched'))
      .take(profile.maxConcurrentDispatches + 1)
    const activeConcurrentCount = inFlightRows.filter(row =>
      row._id !== reservation._id && ((row.dispatchedAt ?? row.createdAt) + PHASE_G_DISPATCH_LEASE_MS) > now).length
    if (activeConcurrentCount >= profile.maxConcurrentDispatches) {
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.provider, { deniedCount: 1 }, now)
      return await releaseBeforeDispatch('provider_concurrency_limit_reached', true)
    }

    const recentRateEvents = await ctx.db
      .query('phaseGSearchRateEvents')
      .withIndex('by_provider_and_providerAccountKey_and_dispatchedAt', q => q
        .eq('provider', reservation.provider)
        .eq('providerAccountKey', reservation.providerAccountKey)
        .gte('dispatchedAt', now - profile.rateLimitWindowMs))
      .take(profile.rateLimitRequests)
    if (recentRateEvents.length >= profile.rateLimitRequests) {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${reservation.productMonthKey}:rate_limit:${reservation.provider}:${reservation.providerAccountKey}`,
        productMonthKey: reservation.productMonthKey,
        provider: reservation.provider,
        providerAccountKey: reservation.providerAccountKey,
        severity: 'anomaly',
        alertCode: 'provider_rate_limited',
        now,
      })
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.provider, { deniedCount: 1 }, now)
      return await releaseBeforeDispatch('provider_rate_limited', true)
    }

    // Record short-window rate event + acquire dispatch lease / active count.
    await ctx.db.insert('phaseGSearchRateEvents', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: reservation.provider,
      providerAccountKey: reservation.providerAccountKey,
      reservationId: String(reservation._id),
      dispatchedAt: now,
      expiresAt: now + Math.max(profile.rateLimitWindowMs, 60_000),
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

    await ctx.db.patch(reservation._id, {
      status: 'dispatched',
      dispatchState: 'dispatched',
      reconciliationRequired: reservation.maxChargeMicroUsd > 0,
      permitUsedAt: now,
      dispatchedAt: now,
      updatedAt: now,
      revision: reservation.revision + 1,
    })

    return {
      kind: 'dispatched' as const,
      reservationId: reservation._id,
      revision: reservation.revision + 1,
      dispatchedAt: now,
      heldMicroUsd: reservation.heldMicroUsd,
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

    const settlementKeyHash = await sha256(`settle:${args.settlementIdempotencyKey}`)
    const outcomeDigest = await sha256(JSON.stringify({
      outcome: args.outcome,
      actualChargeMicroUsd: args.actualChargeMicroUsd ?? null,
      estimatedChargeMicroUsd: args.estimatedChargeMicroUsd ?? null,
      outcomeCode: args.outcomeCode ?? null,
    }))

    // Exact idempotency replay check.
    if (reservation.settlementIdempotencyKeyHash === settlementKeyHash) {
      if (reservation.settlementOutcomeDigest !== outcomeDigest) {
        throw new Error('Settlement idempotency key was used for a different outcome')
      }
      return {
        kind: 'replayed' as const,
        ...reservationSummary(reservation),
        ...(reservation.status === 'ambiguous_hold' ? t2FallbackEnvelope(reservation.outcomeCode ?? 'ambiguous_hold') : {}),
      }
    }

    // ADR-0014: Once in `ambiguous_hold`, a subsequent settlement call with a
    // different key cannot release the hold or overwrite the idempotency record.
    // Only `reconcileAmbiguousHold` with verified billing evidence may resolve it.
    if (reservation.status === 'ambiguous_hold') {
      return {
        kind: 'already_held_for_reconciliation' as const,
        ...t2FallbackEnvelope(reservation.outcomeCode ?? 'ambiguous_hold'),
        ...reservationSummary(reservation),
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
        ...reservationSummary(reservation),
      }
    }

    const now = resolveNowMs(args.nowMs)
    const [budgetPeriod, providerWindow] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
    ])
    if (!budgetPeriod || !providerWindow) throw new Error('Phase G ledger unavailable')

    const clampedRetryAfterMs = typeof args.retryAfterMs === 'number' && Number.isFinite(args.retryAfterMs) && args.retryAfterMs > 0
      ? Math.min(3_600_000, Math.max(1_000, Math.floor(args.retryAfterMs)))
      : undefined
    const cooldownPatch = clampedRetryAfterMs !== undefined
      ? {
          cooldownUntil: Math.max(providerWindow.cooldownUntil ?? 0, now + clampedRetryAfterMs),
          cooldownReason: args.outcomeCode ?? 'provider_rate_limited',
        }
      : {}
    const releaseDispatchLeasePatch = {
      ...(providerWindow.activeDispatchReservationId === String(reservation._id)
        ? { activeDispatchReservationId: undefined, activeDispatchLeaseExpiresAt: undefined }
        : {}),
      ...(providerWindow.activeDispatchCount !== undefined
        ? { activeDispatchCount: Math.max(0, providerWindow.activeDispatchCount - 1) }
        : {}),
    }

    if (clampedRetryAfterMs !== undefined) {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${reservation.productMonthKey}:cooldown:${reservation.provider}:${reservation.providerAccountKey}`,
        productMonthKey: reservation.productMonthKey,
        provider: reservation.provider,
        providerAccountKey: reservation.providerAccountKey,
        severity: 'anomaly',
        alertCode: 'provider_cooldown_triggered',
        now,
      })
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
          billingAttributionStatus: 'not_applicable',
          rolloverCarryoverMicroUsd: 0,
          settlementIdempotencyKeyHash: settlementKeyHash,
          settlementOutcomeDigest: outcomeDigest,
          outcomeCode: code,
          settledAt: now,
          updatedAt: now,
          revision: reservation.revision + 1,
        })
        await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, { errorCount: 1 }, now)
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
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${reservation.productMonthKey}:anomaly:${reservation.provider}:${code}`,
        productMonthKey: reservation.productMonthKey,
        provider: reservation.provider,
        providerAccountKey: reservation.providerAccountKey,
        severity: 'anomaly',
        alertCode: code,
        exposureMicroUsd: budgetPeriod.reservedMicroUsd + budgetPeriod.consumedMicroUsd,
        ceilingMicroUsd: budgetPeriod.ceilingMicroUsd,
        now,
      })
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
        settlementIdempotencyKeyHash: settlementKeyHash,
        settlementOutcomeDigest: outcomeDigest,
        outcomeCode: code,
        updatedAt: now,
        revision: reservation.revision + 1,
      })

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
        billingAttributionStatus: 'not_applicable',
        rolloverCarryoverMicroUsd: 0,
        settlementIdempotencyKeyHash: settlementKeyHash,
        settlementOutcomeDigest: outcomeDigest,
        outcomeCode: args.outcomeCode ?? 'definitive_no_charge',
        settledAt: now,
        updatedAt: now,
        revision: reservation.revision + 1,
      })
      await incrementLaneCounter(ctx, reservation.productMonthKey, reservation.lane, { errorCount: 1 }, now)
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
    // #482 Item 3 & #830 Req 1: For paid lanes (Exa Lite), response `costDollars` is an
    // estimate only; conservatively debit the full `maxChargeMicroUsd` AND if the
    // provider accounting window or settlement timestamp spans a UTC month rollover,
    // keep the settlement distinguishable (`estimated_pending_rollover_reconciliation`)
    // with full `rolloverCarryoverMicroUsd` until verified billing attribution confirms
    // the charged month.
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

    const spansUtcMonthRollover = debitedCharge > 0 && (
      reservation.providerWindowEndsAt > utcMonthEndMs(reservation.productMonthKey)
      || utcMonthKeyFromTimestamp(now) !== reservation.productMonthKey
    )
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
    const providerRequestIdHash = args.providerRequestId ? await sha256(args.providerRequestId) : undefined
    await ctx.db.patch(reservation._id, {
      status: finalStatus,
      dispatchState: 'dispatched',
      permitUsedAt: reservation.permitUsedAt ?? now,
      dispatchedAt: reservation.dispatchedAt ?? now,
      heldMicroUsd: 0,
      settledMicroUsd: debitedCharge,
      estimatedChargeMicroUsd,
      billingAttributionStatus,
      rolloverCarryoverMicroUsd,
      reconciliationRequired: spansUtcMonthRollover,
      ...(providerRequestIdHash ? { providerRequestIdHash } : {}),
      settlementIdempotencyKeyHash: settlementKeyHash,
      settlementOutcomeDigest: outcomeDigest,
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

    return {
      kind: 'settled' as const,
      reservationId: reservation._id,
      status: finalStatus,
      billingAttributionStatus,
      rolloverCarryoverMicroUsd,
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
 * strictly tied to the original dispatch, provider, account key, accounting
 * window, and product UTC spend month (ADR-0014, #830 Req 1).
 */
export const reconcileAmbiguousHold = pilotInternalMutation({
  args: {
    reservationId: v.id('phaseGSearchReservations'),
    reconciliationIdempotencyKey: v.string(),
    billingEvidenceId: v.string(),
    provider: phaseGProviderValidator,
    providerAccountKey: v.optional(v.string()),
    providerWindowKey: v.string(),
    productMonthKey: v.string(),
    billedProductMonthKey: v.optional(v.string()),
    confirmedChargeMicroUsd: v.number(),
    evidenceSource: v.string(),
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
    const normalizedBillingEvidenceId = args.billingEvidenceId.trim()
    if (!normalizedBillingEvidenceId || normalizedBillingEvidenceId.length > 128) {
      throw new Error('Invalid verified billing evidence ID')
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
    const evidenceIdHash = await sha256(`billing-evidence:${normalizedBillingEvidenceId}`)
    const evidenceDigest = await sha256(JSON.stringify({
      billingEvidenceId: normalizedBillingEvidenceId,
      provider: args.provider,
      providerAccountKey: args.providerAccountKey ?? reservation.providerAccountKey,
      providerWindowKey: args.providerWindowKey,
      productMonthKey: args.productMonthKey,
      billedProductMonthKey: args.billedProductMonthKey ?? args.productMonthKey,
      confirmedChargeMicroUsd: args.confirmedChargeMicroUsd,
      evidenceSource: args.evidenceSource,
    }))

    if (reservation.reconciliationKeyHash === reconciliationKeyHash) {
      if (reservation.reconciliationEvidenceDigest !== evidenceDigest) {
        throw new Error('Reconciliation idempotency key was used for different evidence')
      }
      return { kind: 'replayed' as const, ...reservationSummary(reservation) }
    }

    const isPendingRolloverSettlement = reservation.status === 'settled_charged'
      && reservation.billingAttributionStatus === 'estimated_pending_rollover_reconciliation'

    if (
      !isPendingRolloverSettlement
      && (reservation.status === 'settled_charged'
        || reservation.status === 'settled_no_charge'
        || reservation.status === 'released_undispatched')
    ) {
      return { kind: 'already_settled' as const, ...reservationSummary(reservation) }
    }

    if (!isPendingRolloverSettlement && reservation.status !== 'ambiguous_hold' && reservation.status !== 'dispatched') {
      throw new Error('Only dispatched, ambiguous, or rollover-pending reservations can be reconciled')
    }

    // ADR-0014: evidence MUST match original dispatch's provider, account key,
    // accounting window, and product UTC spend month. Mismatched evidence fails
    // closed and retains the full hold/carryover.
    if (
      args.provider !== reservation.provider
      || (args.providerAccountKey !== undefined && args.providerAccountKey.trim() !== reservation.providerAccountKey)
      || args.providerWindowKey !== reservation.providerWindowKey
      || args.productMonthKey !== reservation.productMonthKey
    ) {
      throw new Error('Reconciliation evidence does not match original provider or accounting window')
    }
    if (args.confirmedChargeMicroUsd > reservation.maxChargeMicroUsd) {
      throw new Error('Confirmed charge exceeds reserved maximum charge')
    }

    // #830 Req 1: Single-use verified billing evidence enforcement.
    // One billing evidence ID can NEVER settle two receipts or cross account keys.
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

    const billedMonthKey = args.billedProductMonthKey ?? reservation.productMonthKey
    if (billedMonthKey < reservation.productMonthKey) {
      throw new Error('Billed product month cannot precede reservation product month')
    }
    if (billedMonthKey !== reservation.productMonthKey) {
      const billedMonthStart = utcMonthStartMs(billedMonthKey)
      const billedMonthEnd = utcMonthEndMs(billedMonthKey)
      const overlapsWindow = providerWindow.windowStartsAt < billedMonthEnd
        && providerWindow.windowEndsAt >= billedMonthStart
      if (!overlapsWindow) {
        throw new Error('Billed product month does not overlap pinned provider accounting window')
      }
    }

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
      }
      else {
        await ctx.db.patch(budgetPeriod._id, {
          consumedMicroUsd: budgetPeriod.consumedMicroUsd - priorDebited,
          revision: budgetPeriod.revision + 1,
          updatedAt: now,
        })
        if (args.confirmedChargeMicroUsd > 0) {
          const billedPeriod = await getOrCreateBudgetPeriod(ctx, billedMonthKey, now)
          await ctx.db.patch(billedPeriod._id, {
            consumedMicroUsd: billedPeriod.consumedMicroUsd + args.confirmedChargeMicroUsd,
            revision: billedPeriod.revision + 1,
            updatedAt: now,
          })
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
        reconciliationEvidenceDigest: evidenceDigest,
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

    const wasDispatched = reservation.dispatchState === 'dispatched'
      || reservation.dispatchedAt !== undefined
      || reservation.permitUsedAt !== undefined
    const wasExpiryQuarantined = reservation.status === 'ambiguous_hold'
      && reservation.quarantinedByExpiry === true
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
      reconciliationEvidenceDigest: evidenceDigest,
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
      return { kind: 'already_released' as const, ...reservationSummary(reservation) }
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

  let purgedFingerprints = 0
  let purgedRateEvents = 0
  if (isLedgerEnabled()) {
    // Bounded retention expiry for keyed replay query fingerprints (#830 Req 4).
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
    // Bounded expiry for short-window rate events (#830 Req 2).
    const expiredRateEvents = await ctx.db
      .query('phaseGSearchRateEvents')
      .withIndex('by_expiresAt', q => q.lte('expiresAt', now))
      .take(EXPIRY_CLEANUP_BATCH)
    for (const event of expiredRateEvents) {
      await ctx.db.delete(event._id)
      purgedRateEvents++
    }
  }

  return {
    released,
    ...(isLedgerEnabled() ? { purgedFingerprints, purgedRateEvents } : {}),
    hasMore: expired.length === EXPIRY_CLEANUP_BATCH,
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

/**
 * Scheduled cron wrapper for expiring undispatched Phase G reservations.
 * Short-circuits with 0 DB reads when Phase G is disabled (Learn Standard #1 / #642 Condition 2).
 */
export const expireUndispatchedReservationsCron = internalMutation({
  args: {
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return { released: 0, hasMore: false }
    }
    return await runExpireUndispatchedReservations(ctx, args.nowMs)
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
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return { kind: 'disabled' as const }
    }
    assertUtcMonthKey(args.productMonthKey)
    const now = resolveNowMs(args.nowMs)
    const period = await getOrCreateBudgetPeriod(ctx, args.productMonthKey, now)
    await ctx.db.patch(period._id, {
      ledgerStatus: args.ledgerStatus,
      pauseReason: args.ledgerStatus === 'active' ? undefined : (args.pauseReason ?? args.ledgerStatus),
      revision: period.revision + 1,
      updatedAt: now,
    })
    if (args.ledgerStatus !== 'active') {
      await emitDeduplicatedAlert(ctx, {
        dedupeKey: `${args.productMonthKey}:operator:${args.ledgerStatus}`,
        productMonthKey: args.productMonthKey,
        severity: 'hard_stop',
        alertCode: args.ledgerStatus === 'kill_switched' ? 'kill_switch_activated' : 'ledger_paused',
        exposureMicroUsd: period.reservedMicroUsd + period.consumedMicroUsd,
        ceilingMicroUsd: period.ceilingMicroUsd,
        now,
      })
    }
    return {
      kind: 'updated' as const,
      productMonthKey: args.productMonthKey,
      ledgerStatus: args.ledgerStatus,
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
      alerts: alerts.map(alert => ({
        dedupeKey: alert.dedupeKey,
        severity: alert.severity,
        alertCode: alert.alertCode,
        provider: alert.provider,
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
