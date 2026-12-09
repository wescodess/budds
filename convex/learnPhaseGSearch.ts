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
  T2_REQUIRED_LABEL,
  type DiscoveryCandidate,
} from '../shared/learn-phase-g-discovery'

export const PHASE_G_MONTHLY_BUDGET_MICRO_USD = LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD
export const PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD = LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
export const PHASE_G_DELETED_OWNER = '__learn_phase_g_deleted_owner__'
export const PHASE_G_RESERVATION_TTL_MS = 5 * 60 * 1000
export const PHASE_G_DEFAULT_PROVIDER_MAX_REQUESTS = 10_000
export const PHASE_G_DEFAULT_PROVIDER_MAX_SPEND_MICRO_USD = PHASE_G_MONTHLY_BUDGET_MICRO_USD
export const PHASE_G_PAID_OWNER_DAILY_LIMIT = 4
export const PHASE_G_PAID_VOID_LIFETIME_LIMIT = 2

const EXPIRY_CLEANUP_BATCH = 32
const MAX_CARRYOVER_SCAN = 256
const FAIR_USE_SCAN_CAP = 32
const EXISTING_ACCEPTED_SCAN_LIMIT = 12
const EDITABLE_BLUEPRINT_STATUSES = new Set(['draft', 'source_review', 'map_review'])
const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/u
const UTC_MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u
const WINDOW_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/u
const ACCOUNT_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u
const OUTCOME_CODE_PATTERN = /^[a-z0-9_]{1,64}$/u

export const phaseGProviderValidator = v.union(
  v.literal('curated_oer_catalog'),
  v.literal('open_database_wikimedia'),
  v.literal('open_database_crossref'),
  v.literal('web_exa_lite'),
)

export const phaseGLaneCounterValidator = v.union(
  v.literal('existing_accepted'),
  v.literal('curated_oer_catalog'),
  v.literal('open_database_wikimedia'),
  v.literal('open_database_crossref'),
  v.literal('web_exa_lite'),
  v.literal('exhausted_t2_fallback'),
)

export type PhaseGProvider =
  | 'curated_oer_catalog'
  | 'open_database_wikimedia'
  | 'open_database_crossref'
  | 'web_exa_lite'

export type PhaseGLaneCounterKind =
  | 'existing_accepted'
  | PhaseGProvider
  | 'exhausted_t2_fallback'

export const PHASE_G_PROVIDER_MAX_CHARGE_MICRO_USD: Readonly<Record<PhaseGProvider, number>> = Object.freeze({
  curated_oer_catalog: 0,
  open_database_wikimedia: 0,
  open_database_crossref: 0,
  web_exa_lite: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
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

function assertHash(value: string, label: string): void {
  if (!HASH_PATTERN.test(value)) throw new Error(`Invalid ${label}`)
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

async function hasOpenAssessmentTest(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
): Promise<boolean> {
  const openTest = await ctx.db
    .query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_phase', q => q.eq('userId', tokenIdentifier).eq('phase', 'test_open'))
    .first()
  return openTest !== null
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
  return { learningVoid, revision }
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
  const [ownerDayRows, voidLifetimeRows] = await Promise.all([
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
  ])

  const ownerDayActiveCount = ownerDayRows.filter(row => row.status !== 'released_undispatched').length
  if (ownerDayRows.length >= FAIR_USE_SCAN_CAP || ownerDayActiveCount >= PHASE_G_PAID_OWNER_DAILY_LIMIT) {
    return { allowed: false, reason: 'owner_fair_use_limit_reached' }
  }

  const voidActiveCount = voidLifetimeRows.filter(row => row.status !== 'released_undispatched').length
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
 * Only dollar-bearing (`heldMicroUsd > 0`) rows set `reconciliationRequired: true`,
 * preventing zero-dollar open-database lanes from saturating the scan.
 */
async function computePriorMonthCarryoverExposure(
  ctx: QueryCtx | MutationCtx,
  productMonthKey: string,
): Promise<{ carryoverMicroUsd: number, carryoverCount: number, saturated: boolean, priorPeriodPaused: boolean }> {
  const monthStart = utcMonthStartMs(productMonthKey)
  const openHolds = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_reconciliationRequired_and_providerWindowEndsAt', q => q
      .eq('reconciliationRequired', true)
      .gte('providerWindowEndsAt', monthStart))
    .take(MAX_CARRYOVER_SCAN)

  if (openHolds.length >= MAX_CARRYOVER_SCAN) {
    return { carryoverMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD, carryoverCount: openHolds.length, saturated: true, priorPeriodPaused: false }
  }

  let carryoverMicroUsd = 0
  let carryoverCount = 0
  const priorPeriodIds = new Set<Id<'phaseGSearchBudgetPeriods'>>()
  for (const row of openHolds) {
    if (row.productMonthKey < productMonthKey && row.maxChargeMicroUsd > 0 && row.heldMicroUsd > 0) {
      carryoverMicroUsd += row.heldMicroUsd
      carryoverCount++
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
  return { carryoverMicroUsd, carryoverCount, saturated: false, priorPeriodPaused }
}

function reservationSummary(row: Doc<'phaseGSearchReservations'>) {
  return {
    reservationId: row._id,
    status: row.status,
    dispatchState: row.dispatchState,
    reconciliationRequired: row.reconciliationRequired,
    productMonthKey: row.productMonthKey,
    providerWindowKey: row.providerWindowKey,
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
 * fingerprints, and query digests.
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
    revision: providerWindow.revision + 1,
    updatedAt: now,
  })
}

/**
 * Account deletion handler (#482):
 * - Releases unused/undispatched reservations and deletes them.
 * - Deletes terminal settled reservations (product aggregate spend stays intact).
 * - Preserves unresolved billing holds (`dispatched` / `ambiguous_hold`) while
 *   stripping owner links, void scope keys, idempotency hashes, request
 *   fingerprints, and query digests.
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

  if (
    reservation.status === 'settled_charged'
    || reservation.status === 'settled_no_charge'
    || reservation.status === 'released_undispatched'
  ) {
    await ctx.db.delete(reservation._id)
    return 'deleted_terminal'
  }

  // Unresolved billing hold (dispatched or ambiguous_hold): strip all owner
  // links & request identifiers while preserving the aggregate dollar hold on
  // both `phaseGSearchBudgetPeriods` and `phaseGSearchProviderWindows`.
  await ctx.db.patch(reservation._id, {
    userId: PHASE_G_DELETED_OWNER,
    learningVoidId: undefined,
    blueprintRevisionId: undefined,
    voidScopeKey: undefined,
    idempotencyKeyHash: undefined,
    requestFingerprint: undefined,
    queryDigest: undefined,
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
  const rows = await ctx.db
    .query('phaseGSearchReservations')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(Math.max(1, Math.min(32, Math.floor(batchSize))))
  for (const row of rows) {
    await preparePhaseGReservationForAccountDeletion(ctx, row, now)
  }
  return rows.length
}

/**
 * Pre-flight authority and accepted-source context read for the Phase G
 * discovery action. Enforces Learn V2 entitlement, account-deletion tombstone,
 * live Void/Blueprint/`folder_only` authority, and open-assessment gating
 * before any external discovery stage runs.
 */
export const prepareDiscoveryContext = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return {
        enabled: false as const,
        admitted: false as const,
        reason: 'phase_g_disabled' as const,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
      }
    }

    await assertUnloadedPilotRoots(
      ctx,
      args.tokenIdentifier,
      [
        { table: 'learningVoids', id: args.learningVoidId },
        { table: 'learnBlueprintRevisions', id: args.blueprintRevisionId },
      ],
    )
    await assertInternalPilotGenerationAllowed(
      ctx,
      [
        { table: 'learningVoids', id: args.learningVoidId },
        { table: 'learnBlueprintRevisions', id: args.blueprintRevisionId },
      ],
      args.tokenIdentifier,
    )

    assertPositiveRevision(args.expectedVoidRevision, 'Learning Void revision')
    assertPositiveRevision(args.expectedBlueprintRecordRevision, 'Blueprint record revision')

    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      throw new Error('Learn V2 access denied')
    }

    await requireCurrentPhaseGBlueprint(
      ctx,
      args.tokenIdentifier,
      args.learningVoidId,
      args.blueprintRevisionId,
      args.expectedVoidRevision,
      args.expectedBlueprintRecordRevision,
    )

    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier)) {
      return {
        enabled: true as const,
        admitted: false as const,
        reason: 'assessment_help_denied' as const,
        existingAcceptedCandidates: [] as DiscoveryCandidate[],
        existingAcceptedExcludeUrls: [] as string[],
      }
    }

    const now = resolveNowMs(args.nowMs)
    const productMonthKey = utcMonthKeyFromTimestamp(now)
    const acceptedSnapshots = await ctx.db
      .query('learnSourceSnapshots')
      .withIndex('by_userId_and_voidId_and_effective_and_status_and_purgedAt', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('learningVoidId', args.learningVoidId)
        .eq('effectiveStatus', 'user_accepted')
        .eq('status', 'user_accepted')
        .eq('evidencePurgedAt', undefined))
      .take(EXISTING_ACCEPTED_SCAN_LIMIT)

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
      // Transient ledger read outage after owner/scope/assessment admission
      // stops external discovery while preserving eligible labelled T2 teaching.
      ledgerUnavailableReason = 'dispatch_ledger_unavailable'
    }

    // Mirror convex/learnV2Sources.ts: include legacy accepted rows whose
    // effectiveStatus is undefined so existing web sources are not missed.
    const combinedAcceptedSnapshots = [...acceptedSnapshots]
    if (combinedAcceptedSnapshots.length < EXISTING_ACCEPTED_SCAN_LIMIT) {
      const legacyAccepted = await ctx.db
        .query('learnSourceSnapshots')
        .withIndex('by_userId_and_voidId_and_effective_and_status_and_purgedAt', q => q
          .eq('userId', args.tokenIdentifier)
          .eq('learningVoidId', args.learningVoidId)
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

    // Deduplicate accepted snapshots by sourceIdentityId (keeping highest revision)
    // so multiple accepted revisions of one source never double-count toward coverage.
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

    const existingAcceptedCandidates: DiscoveryCandidate[] = []
    const existingAcceptedExcludeUrls: string[] = []
    for (const snapshot of latestSnapshotByIdentity.values()) {
      const sourceIdentity = await ctx.db.get(snapshot.sourceIdentityId)
      if (
        !sourceIdentity
        || sourceIdentity.userId !== args.tokenIdentifier
        || sourceIdentity.learningVoidId !== args.learningVoidId
        || sourceIdentity.tombstonedAt !== undefined
      ) {
        continue
      }
      // Keep client-facing accepted candidate URLs origin-only (matching publicLocator)
      // so raw path/query capability URLs in sourceIdentity.canonicalUrl are never echoed to clients.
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
      existingAcceptedCandidates.push({
        id: `accepted:${String(snapshot.sourceIdentityId)}`,
        title,
        url: originOnlyUrl,
        snippet: title,
        lane: 'existing_accepted',
        provenanceTier: 'T0',
        rightsStatus: snapshot.rightsStatus ?? 'unknown',
        attribution: hostname,
        publisher: hostname,
        costMicroUsd: 0,
        publisherFetchVerified: true,
        ...(snapshot.contentHash ? { verifiedContentHash: snapshot.contentHash } : {}),
        ...(snapshot.contentType ? { verifiedContentType: snapshot.contentType } : {}),
        ...(snapshot.rightsProvenance ? { verifiedRightsProvenance: snapshot.rightsProvenance } : {}),
      })
    }

    return {
      enabled: true as const,
      admitted: true as const,
      ...(ledgerUnavailableReason ? { ledgerUnavailableReason } : {}),
      existingAcceptedCandidates,
      existingAcceptedExcludeUrls,
    }
  },
})

/**
 * Pre-delivery authority re-check for the Phase G discovery action (#482):
 * Re-verifies Learn V2 entitlement, account-deletion tombstone, live Void /
 * Blueprint revisions and `sourcePolicy !== 'folder_only'`, and open-assessment
 * gating immediately before returning candidates or T2 fallback.
 */
export const verifyDiscoveryDeliveryAuthority = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    deadlineAt: v.optional(v.number()),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled() || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return { admitted: false as const, reason: 'phase_g_disabled' as const }
    }
    await assertUnloadedPilotRoots(
      ctx,
      args.tokenIdentifier,
      [
        { table: 'learningVoids', id: args.learningVoidId },
        { table: 'learnBlueprintRevisions', id: args.blueprintRevisionId },
      ],
    )
    await assertInternalPilotGenerationAllowed(
      ctx,
      [
        { table: 'learningVoids', id: args.learningVoidId },
        { table: 'learnBlueprintRevisions', id: args.blueprintRevisionId },
      ],
      args.tokenIdentifier,
    )
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return { admitted: false as const, reason: 'account_deletion_active' as const }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return { admitted: false as const, reason: 'learn_v2_access_denied' as const }
    }
    try {
      await requireCurrentPhaseGBlueprint(
        ctx,
        args.tokenIdentifier,
        args.learningVoidId,
        args.blueprintRevisionId,
        args.expectedVoidRevision,
        args.expectedBlueprintRecordRevision,
      )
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
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier)) {
      return { admitted: false as const, reason: 'assessment_help_denied' as const }
    }
    if (args.deadlineAt !== undefined && resolveNowMs(args.nowMs) >= args.deadlineAt) {
      return { admitted: false as const, reason: 'run_deadline_exceeded' as const }
    }
    return { admitted: true as const }
  },
})

/**
 * Single-transaction reservation & sealed single-use dispatch permit (ADR-0014):
 * Commits both the provider accounting window allowance AND the shared USD 25/mo
 * UTC spend month ceiling before emitting a single-use permit for egress.
 */
export const reserveAndSealDispatchPermit = pilotInternalMutation({
  args: {
    tokenIdentifier: v.string(),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    voidScopeKey: v.optional(v.string()),
    provider: phaseGProviderValidator,
    providerAccountKey: v.optional(v.string()),
    providerWindowKey: v.optional(v.string()),
    providerWindowStartsAt: v.optional(v.number()),
    providerWindowEndsAt: v.optional(v.number()),
    providerMaxRequests: v.optional(v.number()),
    providerMaxSpendMicroUsd: v.optional(v.number()),
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    queryDigest: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLedgerEnabled()) {
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('phase_g_disabled'),
      }
    }

    if (
      !args.learningVoidId
      || !args.blueprintRevisionId
      || args.expectedVoidRevision === undefined
      || args.expectedBlueprintRecordRevision === undefined
    ) {
      throw new Error('Learning Void and Blueprint scope pins are required')
    }
    const learningVoidId = args.learningVoidId
    const blueprintRevisionId = args.blueprintRevisionId
    const expectedVoidRevision = args.expectedVoidRevision
    const expectedBlueprintRecordRevision = args.expectedBlueprintRecordRevision

    await assertUnloadedPilotRoots(
      ctx,
      args.tokenIdentifier,
      [
        { table: 'learningVoids', id: learningVoidId },
        { table: 'learnBlueprintRevisions', id: blueprintRevisionId },
      ],
    )
    await assertInternalPilotGenerationAllowed(
      ctx,
      [
        { table: 'learningVoids', id: learningVoidId },
        { table: 'learnBlueprintRevisions', id: blueprintRevisionId },
      ],
      args.tokenIdentifier,
    )

    assertPositiveRevision(expectedVoidRevision, 'Learning Void revision')
    assertPositiveRevision(expectedBlueprintRecordRevision, 'Blueprint record revision')
    assertHash(args.idempotencyKeyHash, 'idempotency key hash')
    assertHash(args.requestFingerprint, 'request fingerprint')
    assertHash(args.queryDigest, 'query digest')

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

    // #482 Item 1: enforce live Learning Void / editable Blueprint / folder_only authority.
    await requireCurrentPhaseGBlueprint(
      ctx,
      args.tokenIdentifier,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision,
      expectedBlueprintRecordRevision,
    )

    const now = resolveNowMs(args.nowMs)
    const productMonthKey = utcMonthKeyFromTimestamp(now)
    const productDayKey = utcDayKeyFromTimestamp(now)

    // #482 Item 2: deny discovery while an assessment opportunity is in `test_open`.
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier)) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...blockedHelpEnvelope('assessment_help_denied'),
      }
    }

    const voidScopeKey = await sha256(`void:${String(learningVoidId)}`)
    const defaultWindowStart = utcMonthStartMs(productMonthKey)
    const defaultWindowEnd = utcMonthEndMs(productMonthKey)
    const providerAccountKey = (args.providerAccountKey ?? (args.provider === 'web_exa_lite' ? 'default' : 'keyless')).trim()
    const providerWindowKey = (args.providerWindowKey ?? productMonthKey).trim()
    const windowStartsAt = args.providerWindowStartsAt ?? defaultWindowStart
    const windowEndsAt = args.providerWindowEndsAt ?? defaultWindowEnd

    if (!ACCOUNT_KEY_PATTERN.test(providerAccountKey) || !WINDOW_KEY_PATTERN.test(providerWindowKey)) {
      throw new Error('Invalid provider window coordinates')
    }
    if (
      !Number.isSafeInteger(windowStartsAt)
      || !Number.isSafeInteger(windowEndsAt)
      || windowEndsAt <= windowStartsAt
      || now < windowStartsAt
      || now >= windowEndsAt
    ) {
      throw new Error('Invalid provider window bounds')
    }

    const maxChargeMicroUsd = PHASE_G_PROVIDER_MAX_CHARGE_MICRO_USD[args.provider]
    const providerMaxRequests = args.providerMaxRequests ?? PHASE_G_DEFAULT_PROVIDER_MAX_REQUESTS
    const providerMaxSpendMicroUsd = args.providerMaxSpendMicroUsd
      ?? (maxChargeMicroUsd === 0 ? 0 : PHASE_G_DEFAULT_PROVIDER_MAX_SPEND_MICRO_USD)
    assertSafeNonNegativeInt(providerMaxRequests, 'provider max requests')
    assertSafeNonNegativeInt(providerMaxSpendMicroUsd, 'provider max spend')
    if (providerMaxRequests < 1) throw new Error('Invalid provider max requests')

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

    // #482 Item 5: enforce per-owner daily and per-Void lifetime fair-use
    // limits before admitting paid Exa Lite calls.
    if (maxChargeMicroUsd > 0) {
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
      providerAccountKey,
      providerWindowKey,
      windowStartsAt,
      windowEndsAt,
      maxRequests: providerMaxRequests,
      maxSpendMicroUsd: providerMaxSpendMicroUsd,
    }, now)
    if (isProviderWindowCorrupt(providerWindow)) {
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

    // Check provider accounting window request & spend ceilings.
    if (
      providerWindow.reservedRequests + providerWindow.consumedRequests + 1 > providerWindow.maxRequests
      || providerWindow.reservedMicroUsd + providerWindow.consumedMicroUsd + maxChargeMicroUsd > providerWindow.maxSpendMicroUsd
    ) {
      await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
      return {
        kind: 'denied' as const,
        ...t2FallbackEnvelope('provider_window_exhausted'),
      }
    }

    // For paid/possibly-paid lanes, enforce the shared USD 25/mo UTC ceiling
    // including any unresolved carryover exposure from prior months whose
    // provider accounting window still overlaps this UTC month.
    if (maxChargeMicroUsd > 0) {
      const carryover = await computePriorMonthCarryoverExposure(ctx, productMonthKey)
      if (carryover.saturated) {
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
      const projectedMonthExposure = budgetPeriod.reservedMicroUsd
        + budgetPeriod.consumedMicroUsd
        + carryover.carryoverMicroUsd
        + maxChargeMicroUsd
      if (projectedMonthExposure > budgetPeriod.ceilingMicroUsd) {
        await incrementLaneCounter(ctx, productMonthKey, args.provider, { deniedCount: 1 }, now)
        return {
          kind: 'denied' as const,
          ...t2FallbackEnvelope('monthly_budget_exhausted'),
        }
      }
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
      revision: providerWindow.revision + 1,
      updatedAt: now,
    })

    const permitToken = crypto.randomUUID()
    const permitNonceHash = await sha256(permitToken)
    const reservationId = await ctx.db.insert('phaseGSearchReservations', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      userId: args.tokenIdentifier,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision,
      expectedBlueprintRecordRevision,
      voidScopeKey,
      productDayKey,
      lane: args.provider,
      provider: args.provider,
      providerAccountKey,
      budgetPeriodId: budgetPeriod._id,
      providerWindowId: providerWindow._id,
      productMonthKey,
      providerWindowKey,
      providerWindowEndsAt: providerWindow.windowEndsAt,
      maxChargeMicroUsd,
      heldMicroUsd: maxChargeMicroUsd,
      settledMicroUsd: 0,
      status: 'reserved',
      dispatchState: 'permit_sealed',
      reconciliationRequired: false,
      permitNonceHash,
      idempotencyKeyHash: args.idempotencyKeyHash,
      requestFingerprint: args.requestFingerprint,
      queryDigest: args.queryDigest,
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
      providerWindowKey,
      maxChargeMicroUsd,
      heldMicroUsd: maxChargeMicroUsd,
      expiresAt: now + PHASE_G_RESERVATION_TTL_MS,
    }
  },
})

/**
 * Consumes a single-use sealed dispatch permit immediately before external
 * provider egress. Replay of an already-used permit is rejected so one
 * reservation can never authorize two outbound provider calls.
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

    // #482 Items 1 & 2: re-verify live access, tombstone, assessment-help,
    // and Void/Blueprint/folder_only scope right before external egress;
    // release the undispatched hold cleanly if authority changed.
    const releaseBeforeDispatch = async (reason: string) => {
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
        ...blockedHelpEnvelope(reason),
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
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier)) {
      return await releaseBeforeDispatch('assessment_help_denied')
    }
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
        ...t2FallbackEnvelope(reason),
      }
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
        ...t2FallbackEnvelope(reason),
      }
    }
    if (reservation.maxChargeMicroUsd > 0) {
      const carryover = await computePriorMonthCarryoverExposure(ctx, reservation.productMonthKey)
      if (carryover.saturated || carryover.priorPeriodPaused) {
        const reason = carryover.saturated ? 'ledger_carryover_limit_reached' : 'ledger_paused'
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
          ...t2FallbackEnvelope(reason),
        }
      }
    }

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
    providerRequestId: v.optional(v.string()),
    resultCount: v.optional(v.number()),
    outcomeCode: v.optional(v.string()),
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
        revision: providerWindow.revision + 1,
        updatedAt: now,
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
    // #482 Item 3: For paid lanes (Exa Lite), response `costDollars` is an estimate only;
    // conservatively debit the full `maxChargeMicroUsd` so unverified estimates never
    // refund ceiling capacity before billing reconciliation.
    const reportedCharge = args.actualChargeMicroUsd ?? reservation.maxChargeMicroUsd
    assertSafeNonNegativeInt(reportedCharge, 'actual charge micro-USD')
    if (reportedCharge > reservation.maxChargeMicroUsd) {
      throw new Error('Actual charge exceeds reserved maximum charge')
    }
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
      reconciliationRequired: false,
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
      heldMicroUsd: 0,
      settledMicroUsd: debitedCharge,
      reconciliationRequired: false,
      revision: reservation.revision + 1,
      settledAt: now,
    }
  },
})

/**
 * Reconciles an open `ambiguous_hold` or `dispatched` reservation against
 * reliable billing evidence strictly tied to the original dispatch, provider,
 * provider accounting window, and product UTC spend month (ADR-0014).
 * Works across month rollovers and after owner account deletion.
 */
export const reconcileAmbiguousHold = pilotInternalMutation({
  args: {
    reservationId: v.id('phaseGSearchReservations'),
    reconciliationIdempotencyKey: v.string(),
    provider: phaseGProviderValidator,
    providerWindowKey: v.string(),
    productMonthKey: v.string(),
    billedProductMonthKey: v.optional(v.string()),
    confirmedChargeMicroUsd: v.number(),
    evidenceSource: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // #482 Item 7 & Learn Standard #2: stored ambiguous holds remain reconcilable
    // across rollbacks and after owner deletion; enforce pilot guard only when enabled.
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
    const evidenceDigest = await sha256(JSON.stringify({
      provider: args.provider,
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

    if (
      reservation.status === 'settled_charged'
      || reservation.status === 'settled_no_charge'
      || reservation.status === 'released_undispatched'
    ) {
      return { kind: 'already_settled' as const, ...reservationSummary(reservation) }
    }

    if (reservation.status !== 'ambiguous_hold' && reservation.status !== 'dispatched') {
      throw new Error('Only dispatched or ambiguous reservations can be reconciled')
    }

    // ADR-0014: evidence MUST match original dispatch's provider, accounting
    // window, and product UTC spend month. Mismatched evidence fails closed
    // and retains the full hold.
    if (
      args.provider !== reservation.provider
      || args.providerWindowKey !== reservation.providerWindowKey
      || args.productMonthKey !== reservation.productMonthKey
    ) {
      throw new Error('Reconciliation evidence does not match original provider or accounting window')
    }
    if (args.confirmedChargeMicroUsd > reservation.maxChargeMicroUsd) {
      throw new Error('Confirmed charge exceeds reserved maximum charge')
    }

    const now = resolveNowMs(args.nowMs)
    const [budgetPeriod, providerWindow] = await Promise.all([
      ctx.db.get(reservation.budgetPeriodId),
      ctx.db.get(reservation.providerWindowId),
    ])
    if (!budgetPeriod || !providerWindow) throw new Error('Phase G ledger unavailable')
    if (
      budgetPeriod.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedMicroUsd < reservation.heldMicroUsd
      || providerWindow.reservedRequests < 1
    ) {
      throw new Error('Phase G ledger integrity error')
    }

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
      billedProductMonthKey: billedMonthKey,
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
  return { released, hasMore: expired.length === EXPIRY_CLEANUP_BATCH }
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
    return {
      kind: 'updated' as const,
      productMonthKey: args.productMonthKey,
      ledgerStatus: args.ledgerStatus,
      revision: period.revision + 1,
    }
  },
})

/**
 * Internal operator/diagnostic read of a product UTC spend month & carryover exposure.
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
    const [period, carryover, killSwitched] = await Promise.all([
      ctx.db
        .query('phaseGSearchBudgetPeriods')
        .withIndex('by_productMonthKey', q => q.eq('productMonthKey', args.productMonthKey))
        .unique(),
      computePriorMonthCarryoverExposure(ctx, args.productMonthKey),
      hasActiveKillSwitch(ctx),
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
      availableMicroUsd,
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
