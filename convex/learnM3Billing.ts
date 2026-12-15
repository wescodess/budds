import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import {
  hasLearnV2Access,
  requireLearnV2MutationAccess,
  requireLearnV2QueryAccess,
} from './lib/learnV2Access'
import {
  evaluateDailyTutorTurnQuota,
  evaluateHarnessLaneAccess,
  evaluateStudioCapabilityAccess,
  evaluateSubjectEnrollmentQuota,
  M3_BILLING_POLICY_VERSION,
  MAX_PORTFOLIO_SUBJECTS,
  m3BillingNormalizedWebhookEventSchema,
  resolveEffectiveEntitlement,
  resolveFreeDefaultEntitlement,
  type DailyTutorTurnQuotaResult,
  type HarnessLaneAccessResult,
  type M3BillingEntitlementSnapshot,
  type M3BillingProvider,
  type M3BillingStudioCapability,
  type M3BillingSubscriptionStatus,
  type StudioCapabilityAccessResult,
  type SubjectEnrollmentQuotaResult,
} from '../shared/learn-m3-billing'
import type { BuddsHarnessLane } from '../shared/learn-m3-harness-mcp'
import {
  isLearnM3BillingEnabled,
  isLearnM3StripeWebhooksEnabled,
  LEARN_M3_BILLING_CLEANUP_BATCH_SIZE,
  LEARN_M3_BILLING_OWNER_COLLECTIONS,
} from '../shared/learn-m3-billing-capabilities'
import {
  M3_BILLING_OPAQUE_PROVIDER_ID_RE,
  M3_BILLING_STRIPE_CUSTOMER_ID_RE,
  M3_BILLING_WEBHOOK_PAYLOAD_DIGEST_RE,
  type M3BillingWebhookOutcome,
} from '../shared/learn-m3-billing-vault'

export const M3_BILLING_BOUNDED_LIMITS = Object.freeze({
  maxOwnerCustomers: 2,
  maxCleanupBatchSize: 32,
} as const)

export const m3BillingProviderValidator = v.union(
  v.literal('stripe'),
  v.literal('polar'),
)

export const m3BillingPaidPlanTierValidator = v.union(
  v.literal('harness_pro'),
  v.literal('studio'),
)

export const m3BillingIntervalValidator = v.union(
  v.literal('monthly'),
  v.literal('annual'),
)

export const m3BillingSubscriptionStatusValidator = v.union(
  v.literal('free_default'),
  v.literal('active'),
  v.literal('trialing'),
  v.literal('canceled_at_period_end'),
  v.literal('canceled_immediately'),
  v.literal('past_due'),
  v.literal('unpaid'),
  v.literal('incomplete_expired'),
  v.literal('refunded'),
  v.literal('chargeback_revoked'),
)

export const m3BillingNormalizedEventTypeValidator = v.union(
  v.literal('checkout.completed'),
  v.literal('subscription.created'),
  v.literal('subscription.updated'),
  v.literal('subscription.deleted'),
  v.literal('charge.refunded'),
  v.literal('charge.disputed'),
  v.literal('invoice.payment_failed'),
)

export const m3BillingRefundScopeValidator = v.union(
  v.literal('none'),
  v.literal('partial'),
  v.literal('full'),
)

export const m3BillingStudioCapabilityValidator = v.union(
  v.literal('managed_frontier_reasoning'),
  v.literal('audio_overviews'),
  v.literal('oral_defense_packs'),
)

export const m3HostedTutorReservationOutcomeValidator = v.union(
  v.literal('consumed'),
  v.literal('released'),
)

export const m3HostedTutorReservationReasonValidator = v.union(
  v.literal('recorded'),
  v.literal('provider_output_rejected'),
  v.literal('provider_failed'),
  v.literal('provider_timeout'),
  v.literal('record_rejected'),
  v.literal('not_dispatched'),
)

export const m3BillingNormalizedWebhookEventValidator = v.object({
  provider: m3BillingProviderValidator,
  eventId: v.string(),
  eventType: m3BillingNormalizedEventTypeValidator,
  occurredAt: v.number(),
  customerRef: v.union(v.string(), v.null()),
  subscriptionRef: v.union(v.string(), v.null()),
  checkoutSessionRef: v.union(v.string(), v.null()),
  chargeRef: v.union(v.string(), v.null()),
  paymentIntentRef: v.union(v.string(), v.null()),
  invoiceRef: v.optional(v.union(v.string(), v.null())),
  ownerUserRef: v.union(v.string(), v.null()),
  planTier: v.union(m3BillingPaidPlanTierValidator, v.null()),
  billingInterval: v.union(m3BillingIntervalValidator, v.null()),
  subscriptionStatus: m3BillingSubscriptionStatusValidator,
  currentPeriodStartAt: v.optional(v.union(v.number(), v.null())),
  currentPeriodEndAt: v.union(v.number(), v.null()),
  cancelAtPeriodEnd: v.boolean(),
  revokedImmediately: v.boolean(),
  refundScope: m3BillingRefundScopeValidator,
  currency: v.union(v.string(), v.null()),
  amountCents: v.union(v.number(), v.null()),
  refundedAmountCents: v.union(v.number(), v.null()),
})

export type M3BillingAuthorityErrorCode =
  | 'anonymous_caller'
  | 'owner_not_found'
  | 'resource_access_denied'
  | 'account_tombstoned'
  | 'duplicate_authority_record'
  | 'cross_user_conflict'
  | 'bounded_query_overflow'
  | 'invalid_input'
  | 'entitlement_denied'
  | 'quota_exceeded'

export class M3BillingAuthorityError extends Error {
  readonly code: M3BillingAuthorityErrorCode

  constructor(code: M3BillingAuthorityErrorCode, message: string) {
    super(message)
    this.name = 'M3BillingAuthorityError'
    this.code = code
  }
}

const NON_DISCLOSING_DENIAL_MESSAGE = 'Billing resource access denied'

function billingDisabledResponse() {
  return {
    enabled: false as const,
    policyVersion: M3_BILLING_POLICY_VERSION,
    reason: 'm3_billing_disabled' as const,
  }
}

function assertPositiveSafeInteger(value: number, label: string, max?: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new M3BillingAuthorityError(
      'invalid_input',
      max !== undefined
        ? `${label} must be an integer between 1 and ${max}`
        : `${label} must be a positive integer`,
    )
  }
  return value
}

function assertValidProviderCustomerId(provider: M3BillingProvider, value: string): string {
  if (typeof value !== 'string' || !M3_BILLING_OPAQUE_PROVIDER_ID_RE.test(value)) {
    throw new M3BillingAuthorityError('invalid_input', 'Invalid providerCustomerId format')
  }
  if (provider === 'stripe' && !M3_BILLING_STRIPE_CUSTOMER_ID_RE.test(value)) {
    throw new M3BillingAuthorityError('invalid_input', 'Invalid Stripe providerCustomerId format')
  }
  return value
}

function isImmediateRevocationStatus(status: M3BillingSubscriptionStatus): boolean {
  return (
    status === 'canceled_immediately'
    || status === 'refunded'
    || status === 'chargeback_revoked'
    || status === 'unpaid'
    || status === 'incomplete_expired'
    || status === 'past_due'
  )
}

async function assertNonTombstonedBillingOwner(
  ctx: QueryCtx | MutationCtx,
): Promise<Doc<'users'>> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) {
    throw new M3BillingAuthorityError('anonymous_caller', 'Authentication is required')
  }
  const userRows = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
    .take(2)
  if (userRows.length > 1) {
    throw new M3BillingAuthorityError(
      'duplicate_authority_record',
      'Duplicate user authority records detected',
    )
  }
  const callerRow = userRows[0]
  if (!callerRow) {
    throw new M3BillingAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
  }
  if (await hasAccountDeletionTombstone(ctx, callerRow.tokenIdentifier)) {
    throw new M3BillingAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  return callerRow
}

async function assertInternalNonTombstonedBillingOwner(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'users'>> {
  const ownerRow = await ctx.db.get(userId)
  if (!ownerRow) {
    throw new M3BillingAuthorityError('owner_not_found', 'Owner user record is required for billing access')
  }
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new M3BillingAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  return ownerRow
}

/**
 * Atomically stamps `users.hasM3BillingRecords = true` inside the same Convex
 * mutation transaction before any durable M3 billing owner write.
 * Fails closed if the owner `users` row is absent or tombstoned.
 */
async function markUserHasM3BillingRecords(
  ctx: MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'users'>> {
  const ownerRow = await assertInternalNonTombstonedBillingOwner(ctx, userId)
  if (ownerRow.hasM3BillingRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM3BillingRecords: true })
  }
  return ownerRow
}

async function readOwnerCustomersBounded(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'learnM3BillingCustomers'>[]> {
  const rows = await ctx.db
    .query('learnM3BillingCustomers')
    .withIndex('by_user', q => q.eq('userId', userId))
    .take(M3_BILLING_BOUNDED_LIMITS.maxOwnerCustomers + 1)
  if (rows.length > M3_BILLING_BOUNDED_LIMITS.maxOwnerCustomers) {
    throw new M3BillingAuthorityError(
      'duplicate_authority_record',
      'Duplicate billing customer authority records detected',
    )
  }
  const seenProviders = new Set<M3BillingProvider>()
  for (const row of rows) {
    if (seenProviders.has(row.provider)) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate billing customer authority records detected for provider',
      )
    }
    seenProviders.add(row.provider)
  }
  return rows
}

async function readUniqueOwnerBillingCustomerForProvider(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
  provider: M3BillingProvider,
): Promise<Doc<'learnM3BillingCustomers'> | null> {
  const rows = await ctx.db
    .query('learnM3BillingCustomers')
    .withIndex('by_user_provider', q => q.eq('userId', userId).eq('provider', provider))
    .take(2)
  if (rows.length > 1) {
    throw new M3BillingAuthorityError(
      'duplicate_authority_record',
      'Duplicate billing customer authority records detected',
    )
  }
  return rows[0] ?? null
}

async function readUniqueOwnerBillingSubscription(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'learnM3BillingSubscriptions'> | null> {
  const rows = await ctx.db
    .query('learnM3BillingSubscriptions')
    .withIndex('by_user', q => q.eq('userId', userId))
    .take(2)
  if (rows.length > 1) {
    throw new M3BillingAuthorityError(
      'duplicate_authority_record',
      'Duplicate billing subscription authority records detected',
    )
  }
  return rows[0] ?? null
}

function resolveSnapshotFromSubscriptionRow(
  row: Doc<'learnM3BillingSubscriptions'> | null,
  nowMs: number,
) {
  if (!row) {
    return resolveFreeDefaultEntitlement(nowMs)
  }
  return resolveEffectiveEntitlement({
    record: {
      provider: row.provider,
      planTier: row.planTier,
      billingInterval: row.billingInterval,
      status: row.status,
      currentPeriodEndAt: row.currentPeriodEndMs ?? null,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      revokedAt: row.revokedAt ?? null,
      lastEventAt: row.lastEventCreatedMs,
      updatedAt: row.updatedAt,
    },
    nowMs,
  })
}

/**
 * Single authoritative server-side entitlement resolver reused across all
 * billing queries and runtime enforcement boundaries (active subjects, hosted
 * tutor turns, Remote MCP / BYOK harness lanes, and Studio capabilities).
 */
export async function resolveAuthoritativeLearnerEntitlementInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  nowMs: number = Date.now(),
): Promise<M3BillingEntitlementSnapshot> {
  const subRow = await readUniqueOwnerBillingSubscription(ctx, ownerUserId)
  return resolveSnapshotFromSubscriptionRow(subRow, nowMs)
}

async function resolveOwnerRowByTokenIdentifierInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  preloadedOwner?: Doc<'users'> | null,
): Promise<Doc<'users'>> {
  let ownerRow: Doc<'users'> | null
  if (preloadedOwner && preloadedOwner.tokenIdentifier === tokenIdentifier) {
    ownerRow = preloadedOwner
  }
  else {
    const userRows = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
      .take(2)
    if (userRows.length > 1) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate user authority records detected',
      )
    }
    ownerRow = userRows[0] ?? null
  }
  if (!ownerRow) {
    throw new M3BillingAuthorityError('owner_not_found', 'Owner user record is required for billing entitlement check')
  }
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new M3BillingAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  return ownerRow
}

export async function resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly nowMs?: number
  } = {},
): Promise<{
  readonly owner: Doc<'users'>
  readonly entitlement: M3BillingEntitlementSnapshot
}> {
  const owner = await resolveOwnerRowByTokenIdentifierInTx(ctx, tokenIdentifier, options.owner)
  const entitlement = await resolveAuthoritativeLearnerEntitlementInTx(ctx, owner._id, options.nowMs ?? Date.now())
  return { owner, entitlement }
}

async function countOwnerSubjectsBoundedInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly excludingLearningVoidId?: Id<'learningVoids'>
  } = {},
): Promise<{
  readonly activeSubjects: number
  readonly totalSubjects: number
}> {
  const [ownedVoids, portfolioProfiles] = await Promise.all([
    ctx.db
      .query('learningVoids')
      .withIndex('by_owner_pilot', q => q.eq('userId', tokenIdentifier).eq('pilotScoped', undefined))
      .take(MAX_PORTFOLIO_SUBJECTS + 1),
    ctx.db
      .query('learnSubjectPortfolioProfiles')
      .withIndex('by_userId', q => q.eq('userId', tokenIdentifier))
      .take(MAX_PORTFOLIO_SUBJECTS + 1),
  ])

  const profileByVoidId = new Map<Id<'learningVoids'>, Doc<'learnSubjectPortfolioProfiles'>>()
  for (const profile of portfolioProfiles.slice(0, MAX_PORTFOLIO_SUBJECTS)) {
    profileByVoidId.set(profile.learningVoidId, profile)
  }

  let activeCount = 0
  let totalCount = 0
  for (const row of ownedVoids.slice(0, MAX_PORTFOLIO_SUBJECTS)) {
    if (row.pilotScoped === true) continue
    totalCount += 1
    if (options.excludingLearningVoidId !== undefined && row._id === options.excludingLearningVoidId) {
      continue
    }
    const profile = profileByVoidId.get(row._id)
    const isActive = profile
      ? profile.lifecycle === 'active'
      : (row.status !== 'paused' && row.status !== 'archived' && row.status !== 'completed')
    if (isActive) {
      activeCount += 1
    }
  }

  // Fail closed when owner voids or portfolio profile rows exceed the bounded portfolio ceiling.
  if (ownedVoids.length > MAX_PORTFOLIO_SUBJECTS || portfolioProfiles.length > MAX_PORTFOLIO_SUBJECTS) {
    return {
      activeSubjects: Math.max(activeCount, MAX_PORTFOLIO_SUBJECTS),
      totalSubjects: Math.max(totalCount, MAX_PORTFOLIO_SUBJECTS),
    }
  }
  return {
    activeSubjects: activeCount,
    totalSubjects: totalCount,
  }
}

export async function evaluateAuthoritativeSubjectEnrollmentInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly excludingLearningVoidId?: Id<'learningVoids'>
    readonly creatingNewSubject?: boolean
    readonly nowMs?: number
  } = {},
): Promise<
  | { readonly enforced: false, readonly allowed: true }
  | {
    readonly enforced: true
    readonly allowed: boolean
    readonly entitlement: M3BillingEntitlementSnapshot
    readonly decision: SubjectEnrollmentQuotaResult
  }
> {
  if (!isLearnM3BillingEnabled()) {
    return { enforced: false, allowed: true }
  }
  const { entitlement } = await resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(
    ctx,
    tokenIdentifier,
    options,
  )
  const counts = await countOwnerSubjectsBoundedInTx(ctx, tokenIdentifier, {
    excludingLearningVoidId: options.excludingLearningVoidId,
  })
  const decision = evaluateSubjectEnrollmentQuota({
    entitlement,
    currentActiveSubjects: counts.activeSubjects,
    currentTotalSubjects: counts.totalSubjects,
    creatingNewSubject: options.creatingNewSubject !== false,
  })
  return {
    enforced: true,
    allowed: decision.allowed,
    entitlement,
    decision,
  }
}

export async function assertSubjectEnrollmentQuotaInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly excludingLearningVoidId?: Id<'learningVoids'>
    readonly creatingNewSubject?: boolean
    readonly nowMs?: number
  } = {},
): Promise<void> {
  const result = await evaluateAuthoritativeSubjectEnrollmentInTx(ctx, tokenIdentifier, options)
  if (!result.enforced || result.allowed) return
  if (result.decision.reason === 'tier_subject_limit_reached') {
    throw new M3BillingAuthorityError(
      'quota_exceeded',
      `Active subject limit reached (${result.decision.currentActiveSubjects}/${result.decision.tierSubjectLimit}) for ${result.decision.effectiveTier} tier (tier_subject_limit_reached). Upgrade to Harness Pro or pause an active subject to add another.`,
    )
  }
  const observedCount = result.decision.currentTotalSubjects ?? result.decision.currentActiveSubjects
  throw new M3BillingAuthorityError(
    'quota_exceeded',
    `Portfolio subject ceiling reached (${observedCount}/${result.decision.effectivePortfolioSubjectCeiling}) (${result.decision.reason}).`,
  )
}

const HOSTED_TUTOR_RESERVATION_KEY_RE = /^[A-Za-z0-9:_-]{8,128}$/

function formatUtcDayKey(nowMs: number): string {
  const date = new Date(nowMs)
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function assertValidHostedTutorReservationKey(value: string): string {
  if (typeof value !== 'string' || !HOSTED_TUTOR_RESERVATION_KEY_RE.test(value)) {
    throw new M3BillingAuthorityError('invalid_input', 'Invalid hosted tutor reservationKey format')
  }
  return value
}

async function countOwnerHostedTutorTurnsTodayBoundedInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  dailyLimit: number,
  nowMs: number,
): Promise<number> {
  const utcDayKey = formatUtcDayKey(nowMs)
  const cap = Math.max(1, dailyLimit)

  const [reservedRows, consumedRows] = await Promise.all([
    ctx.db
      .query('learnM3BillingHostedTutorReservations')
      .withIndex('by_user_day_status', q =>
        q.eq('userId', ownerUserId).eq('utcDayKey', utcDayKey).eq('status', 'reserved'),
      )
      .take(cap + 1),
    ctx.db
      .query('learnM3BillingHostedTutorReservations')
      .withIndex('by_user_day_status', q =>
        q.eq('userId', ownerUserId).eq('utcDayKey', utcDayKey).eq('status', 'consumed'),
      )
      .take(cap + 1),
  ])

  const totalUsed = reservedRows.length + consumedRows.length
  if (reservedRows.length > cap || consumedRows.length > cap) {
    return Math.max(totalUsed, cap)
  }
  return totalUsed
}

export async function evaluateAuthoritativeHostedTutorQuotaInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly nowMs?: number
  } = {},
): Promise<
  | { readonly enforced: false, readonly allowed: true }
  | {
    readonly enforced: true
    readonly allowed: boolean
    readonly owner: Doc<'users'>
    readonly entitlement: M3BillingEntitlementSnapshot
    readonly decision: DailyTutorTurnQuotaResult
  }
> {
  if (!isLearnM3BillingEnabled()) {
    return { enforced: false, allowed: true }
  }
  const nowMs = options.nowMs ?? Date.now()
  const { owner, entitlement } = await resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(
    ctx,
    tokenIdentifier,
    { owner: options.owner, nowMs },
  )
  const turnsUsedToday = await countOwnerHostedTutorTurnsTodayBoundedInTx(
    ctx,
    owner._id,
    entitlement.dailyHostedTutorTurns,
    nowMs,
  )
  const decision = evaluateDailyTutorTurnQuota({
    entitlement,
    turnsUsedToday,
  })
  return {
    enforced: true,
    allowed: decision.allowed,
    owner,
    entitlement,
    decision,
  }
}

export async function assertHostedTutorQuotaInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly nowMs?: number
  } = {},
): Promise<void> {
  const result = await evaluateAuthoritativeHostedTutorQuotaInTx(ctx, tokenIdentifier, options)
  if (!result.enforced || result.allowed) return
  throw new M3BillingAuthorityError(
    'quota_exceeded',
    `Daily hosted tutor turn limit reached (${result.decision.turnsUsedToday}/${result.decision.dailyLimit}) for ${result.decision.effectiveTier} tier (${result.decision.reason}). Upgrade your plan or use BYOK to continue.`,
  )
}

/**
 * Authoritatively consumes a pre-reserved hosted tutor turn inside the same
 * Convex transaction as `recordTutorInteraction`, or atomically enforces and
 * records a hosted consumption entry for direct Convex callers without a
 * pre-dispatch reservation key.
 */
export async function consumeOrAssertHostedTutorTurnInTx(
  ctx: MutationCtx,
  tokenIdentifier: string,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly reservationKey?: string
    readonly fallbackReservationKey?: string
    readonly nowMs?: number
  } = {},
): Promise<void> {
  if (!isLearnM3BillingEnabled()) return
  const nowMs = options.nowMs ?? Date.now()
  const { owner, entitlement } = await resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(
    ctx,
    tokenIdentifier,
    { owner: options.owner, nowMs },
  )

  if (options.reservationKey !== undefined) {
    const reservationKey = assertValidHostedTutorReservationKey(options.reservationKey)
    const rows = await ctx.db
      .query('learnM3BillingHostedTutorReservations')
      .withIndex('by_user_reservation_key', q =>
        q.eq('userId', owner._id).eq('reservationKey', reservationKey),
      )
      .take(2)
    if (rows.length > 1) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate hosted tutor turn reservation records detected',
      )
    }
    const existing = rows[0]
    if (!existing || existing.status !== 'reserved') {
      throw new M3BillingAuthorityError(
        'quota_exceeded',
        'Valid active hosted tutor turn reservation is required (reservation_missing_or_finalized).',
      )
    }
    await ctx.db.patch(existing._id, {
      status: 'consumed',
      outcomeReason: 'recorded',
      finalizedAt: nowMs,
      updatedAt: nowMs,
    })
    return
  }

  const turnsUsedToday = await countOwnerHostedTutorTurnsTodayBoundedInTx(
    ctx,
    owner._id,
    entitlement.dailyHostedTutorTurns,
    nowMs,
  )
  const decision = evaluateDailyTutorTurnQuota({
    entitlement,
    turnsUsedToday,
  })
  if (!decision.allowed) {
    throw new M3BillingAuthorityError(
      'quota_exceeded',
      `Daily hosted tutor turn limit reached (${decision.turnsUsedToday}/${decision.dailyLimit}) for ${decision.effectiveTier} tier (${decision.reason}). Upgrade your plan or use BYOK to continue.`,
    )
  }

  const fallbackKey = assertValidHostedTutorReservationKey(
    options.fallbackReservationKey ?? `direct-hosted:${nowMs}:${turnsUsedToday + 1}`,
  )
  const existingDirect = await ctx.db
    .query('learnM3BillingHostedTutorReservations')
    .withIndex('by_user_reservation_key', q =>
      q.eq('userId', owner._id).eq('reservationKey', fallbackKey),
    )
    .take(2)
  if (existingDirect.length > 0) {
    throw new M3BillingAuthorityError(
      'invalid_input',
      'Hosted tutor turn reservationKey was already used',
    )
  }

  await markUserHasM3BillingRecords(ctx, owner._id)
  await ctx.db.insert('learnM3BillingHostedTutorReservations', {
    userId: owner._id,
    utcDayKey: formatUtcDayKey(nowMs),
    reservationKey: fallbackKey,
    status: 'consumed',
    outcomeReason: 'recorded',
    createdAt: nowMs,
    updatedAt: nowMs,
    finalizedAt: nowMs,
  })
}

export async function evaluateAuthoritativeHarnessLaneInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  lane: BuddsHarnessLane,
  nowMs: number = Date.now(),
): Promise<
  | { readonly enforced: false, readonly allowed: true }
  | {
    readonly enforced: true
    readonly allowed: boolean
    readonly entitlement: M3BillingEntitlementSnapshot
    readonly decision: HarnessLaneAccessResult
  }
> {
  if (!isLearnM3BillingEnabled()) {
    return { enforced: false, allowed: true }
  }
  const entitlement = await resolveAuthoritativeLearnerEntitlementInTx(ctx, ownerUserId, nowMs)
  const decision = evaluateHarnessLaneAccess({
    entitlement,
    lane,
  })
  return {
    enforced: true,
    allowed: decision.allowed,
    entitlement,
    decision,
  }
}

export async function assertHarnessLaneEntitlementInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  lane: BuddsHarnessLane,
  nowMs: number = Date.now(),
): Promise<void> {
  const result = await evaluateAuthoritativeHarnessLaneInTx(ctx, ownerUserId, lane, nowMs)
  if (!result.enforced || result.allowed) return
  throw new M3BillingAuthorityError(
    'entitlement_denied',
    `Harness Pro or Studio subscription is required for the ${lane} lane (${result.decision.reason}).`,
  )
}

export async function evaluateAuthoritativeStudioCapabilityInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  capability: M3BillingStudioCapability,
  nowMs: number = Date.now(),
): Promise<
  | { readonly enforced: false, readonly allowed: true }
  | {
    readonly enforced: true
    readonly allowed: boolean
    readonly entitlement: M3BillingEntitlementSnapshot
    readonly decision: StudioCapabilityAccessResult
  }
> {
  if (!isLearnM3BillingEnabled()) {
    return { enforced: false, allowed: true }
  }
  const entitlement = await resolveAuthoritativeLearnerEntitlementInTx(ctx, ownerUserId, nowMs)
  const decision = evaluateStudioCapabilityAccess({
    entitlement,
    capability,
  })
  return {
    enforced: true,
    allowed: decision.allowed,
    entitlement,
    decision,
  }
}

export async function assertStudioCapabilityEntitlementInTx(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  capability: M3BillingStudioCapability,
  nowMs: number = Date.now(),
): Promise<void> {
  const result = await evaluateAuthoritativeStudioCapabilityInTx(ctx, ownerUserId, capability, nowMs)
  if (!result.enforced || result.allowed) return
  throw new M3BillingAuthorityError(
    'entitlement_denied',
    `Studio subscription is required for ${capability} (${result.decision.reason}).`,
  )
}

export async function assertStudioCapabilityEntitlementByTokenIdentifierInTx(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  capability: M3BillingStudioCapability,
  options: {
    readonly owner?: Doc<'users'> | null
    readonly nowMs?: number
  } = {},
): Promise<void> {
  if (!isLearnM3BillingEnabled()) return
  const nowMs = options.nowMs ?? Date.now()
  const { owner } = await resolveAuthoritativeLearnerEntitlementByTokenIdentifierInTx(
    ctx,
    tokenIdentifier,
    { owner: options.owner, nowMs },
  )
  await assertStudioCapabilityEntitlementInTx(ctx, owner._id, capability, nowMs)
}

/**
 * Strictly allowlisted client-safe subscription summary.
 * Contains ZERO raw Stripe/Polar customer IDs, subscription IDs, webhook event
 * IDs, or payment details.
 */
function projectSafeSubscriptionSummary(row: Doc<'learnM3BillingSubscriptions'> | null) {
  if (!row) {
    return {
      hasSubscription: false as const,
      provider: null,
      planTier: 'free' as const,
      billingInterval: null,
      status: 'free_default' as const,
      cancelAtPeriodEnd: false,
      currentPeriodEndMs: null,
      generation: 0,
      updatedAt: null,
    }
  }
  return {
    hasSubscription: true as const,
    provider: row.provider,
    planTier: row.planTier,
    billingInterval: row.billingInterval,
    status: row.status,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodEndMs: row.currentPeriodEndMs ?? null,
    generation: row.generation,
    updatedAt: row.updatedAt,
  }
}

/**
 * Bounded, resumable child-first account-deletion drain for all 4 user-owned M3
 * billing tables (`learnM3BillingHostedTutorReservations`,
 * `learnM3BillingWebhookEvents`, `learnM3BillingSubscriptions`,
 * `learnM3BillingCustomers`).
 *
 * Gated ONLY on `users.hasM3BillingRecords` in `convex/accountDeletion.ts`
 * (NEVER on capability flags), so deletion completes cleanly across interrupted
 * batches AND after capability rollback while preserving exact `+0` reads when
 * `users.hasM3BillingRecords` is unset.
 */
export async function drainM3BillingForAccountDeletion(
  ctx: MutationCtx,
  userId: Id<'users'>,
  batchSize: number = LEARN_M3_BILLING_CLEANUP_BATCH_SIZE,
): Promise<{ deleted: number, hasMore: boolean }> {
  const normalizedBatchSize = Number.isFinite(batchSize)
    ? Math.floor(batchSize)
    : LEARN_M3_BILLING_CLEANUP_BATCH_SIZE
  const limit = Math.max(1, Math.min(M3_BILLING_BOUNDED_LIMITS.maxCleanupBatchSize, normalizedBatchSize))
  let deleted = 0
  let hasMore = false

  for (let tableIndex = 0; tableIndex < LEARN_M3_BILLING_OWNER_COLLECTIONS.length; tableIndex++) {
    const table = LEARN_M3_BILLING_OWNER_COLLECTIONS[tableIndex]!
    const remaining = limit - deleted
    if (remaining <= 0) {
      hasMore = true
      break
    }
    const rows = await ctx.db
      .query(table)
      .withIndex('by_user', q => q.eq('userId', userId))
      .take(remaining + 1)

    const toDelete = rows.slice(0, remaining)
    for (const row of toDelete) {
      await ctx.db.delete(row._id)
      deleted += 1
    }

    if (rows.length > remaining) {
      hasMore = true
      break
    }
    if (deleted >= limit && tableIndex < LEARN_M3_BILLING_OWNER_COLLECTIONS.length - 1) {
      hasMore = true
      break
    }
  }

  if (!hasMore) {
    const ownerRow = await ctx.db.get(userId)
    if (ownerRow && ownerRow.hasM3BillingRecords !== undefined) {
      await ctx.db.patch(ownerRow._id, { hasM3BillingRecords: undefined })
    }
  }

  return { deleted, hasMore }
}

// ============================================================================
// Public Authenticated Billing Queries (Server-Owned Free Default; Zero Stripe Calls)
// ============================================================================

export const getEffectiveBillingEntitlement = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)

    const subRow = await readUniqueOwnerBillingSubscription(ctx, owner._id)
    const customerRows = await readOwnerCustomersBounded(ctx, owner._id)
    const nowMs = Date.now()
    const entitlement = resolveSnapshotFromSubscriptionRow(subRow, nowMs)

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      entitlement,
      hasBillingProfile: customerRows.length > 0,
      subscriptionSummary: projectSafeSubscriptionSummary(subRow),
    }
  },
})

/**
 * Authoritative actor resolver for Nitro billing checkout & portal routes.
 * Derives `userId` EXCLUSIVELY from the verified user Convex JWT, Learn V2
 * access, and non-tombstoned user authority — NEVER from request bodies.
 */
export const resolveAuthenticatedBillingActor = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)
    const customerRows = await readOwnerCustomersBounded(ctx, owner._id)

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      userId: owner._id,
      hasCustomer: customerRows.length > 0,
    }
  },
})

/**
 * Authoritative hosted tutor turn quota check reporting today's consumption
 * from `learnM3BillingHostedTutorReservations` (`reserved` + `consumed`).
 */
export const getHostedTutorQuotaStatus = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)
    const result = await evaluateAuthoritativeHostedTutorQuotaInTx(ctx, owner.tokenIdentifier, { owner })
    if (!result.enforced) return billingDisabledResponse()

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      effectiveTier: result.entitlement.effectiveTier,
      isPaidActive: result.entitlement.isPaidActive,
      allowed: result.decision.allowed,
      reason: result.decision.reason,
      turnsUsedToday: result.decision.turnsUsedToday,
      dailyLimit: result.decision.dailyLimit,
      remainingTurns: result.decision.remainingTurns,
      upgradeRequired: result.decision.upgradeRequired,
    }
  },
})

/**
 * Atomically reserves one daily hosted tutor turn inside Convex OCC BEFORE
 * `POST /api/learn/tutor` invokes Cloudflare AI Gateway, preventing concurrent
 * requests at `N-1/N` from double-dispatching and ensuring provider spend is
 * accounted for even when downstream model output is rejected.
 */
export const reserveHostedTutorTurn = mutation({
  args: {
    reservationKey: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)
    const reservationKey = assertValidHostedTutorReservationKey(args.reservationKey)

    const existingRows = await ctx.db
      .query('learnM3BillingHostedTutorReservations')
      .withIndex('by_user_reservation_key', q =>
        q.eq('userId', owner._id).eq('reservationKey', reservationKey),
      )
      .take(2)
    if (existingRows.length > 0) {
      throw new M3BillingAuthorityError(
        'invalid_input',
        'Hosted tutor turn reservationKey was already used',
      )
    }

    const nowMs = Date.now()
    const result = await evaluateAuthoritativeHostedTutorQuotaInTx(ctx, owner.tokenIdentifier, {
      owner,
      nowMs,
    })
    if (!result.enforced) return billingDisabledResponse()

    if (!result.allowed) {
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        allowed: false as const,
        reservationKey: null,
        effectiveTier: result.entitlement.effectiveTier,
        isPaidActive: result.entitlement.isPaidActive,
        reason: result.decision.reason,
        turnsUsedToday: result.decision.turnsUsedToday,
        dailyLimit: result.decision.dailyLimit,
        remainingTurns: 0,
        upgradeRequired: result.decision.upgradeRequired,
      }
    }

    await markUserHasM3BillingRecords(ctx, owner._id)
    await ctx.db.insert('learnM3BillingHostedTutorReservations', {
      userId: owner._id,
      utcDayKey: formatUtcDayKey(nowMs),
      reservationKey,
      status: 'reserved',
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    const nextTurnsUsed = result.decision.turnsUsedToday + 1
    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      allowed: true as const,
      reservationKey,
      effectiveTier: result.entitlement.effectiveTier,
      isPaidActive: result.entitlement.isPaidActive,
      reason: result.decision.reason,
      turnsUsedToday: nextTurnsUsed,
      dailyLimit: result.decision.dailyLimit,
      remainingTurns: Math.max(0, result.decision.dailyLimit - nextTurnsUsed),
      upgradeRequired: false as const,
    }
  },
})

/**
 * Monotonically finalizes an active hosted tutor turn reservation post-dispatch:
 * - `consumed` records actual provider spend (including rejected/invalid model output or provider timeout/errors).
 * - `released` is permitted ONLY with `reason: 'not_dispatched'` when aborted strictly prior to provider dispatch.
 */
export const finalizeHostedTutorTurnReservation = mutation({
  args: {
    reservationKey: v.string(),
    outcome: m3HostedTutorReservationOutcomeValidator,
    reason: m3HostedTutorReservationReasonValidator,
  },
  handler: async (ctx, args) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)
    const reservationKey = assertValidHostedTutorReservationKey(args.reservationKey)

    if (args.outcome === 'released' && args.reason !== 'not_dispatched') {
      throw new M3BillingAuthorityError(
        'invalid_input',
        'Hosted tutor reservation release is only allowed for not_dispatched failures',
      )
    }
    if (args.outcome === 'consumed' && args.reason === 'not_dispatched') {
      throw new M3BillingAuthorityError(
        'invalid_input',
        'Consumed hosted tutor reservations cannot use not_dispatched reason',
      )
    }

    const rows = await ctx.db
      .query('learnM3BillingHostedTutorReservations')
      .withIndex('by_user_reservation_key', q =>
        q.eq('userId', owner._id).eq('reservationKey', reservationKey),
      )
      .take(2)
    if (rows.length > 1) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate hosted tutor turn reservation records detected',
      )
    }
    const existing = rows[0]
    if (!existing) {
      throw new M3BillingAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
    }

    if (existing.status === args.outcome) {
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        reservationKey,
        status: existing.status,
        alreadyFinalized: true as const,
      }
    }
    if (existing.status !== 'reserved') {
      throw new M3BillingAuthorityError(
        'invalid_input',
        'Hosted tutor turn reservation is already finalized with a conflicting outcome',
      )
    }

    const nowMs = Date.now()
    await ctx.db.patch(existing._id, {
      status: args.outcome,
      outcomeReason: args.reason,
      finalizedAt: nowMs,
      updatedAt: nowMs,
    })

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      reservationKey,
      status: args.outcome,
      alreadyFinalized: false as const,
    }
  },
})

/**
 * Authoritative Studio multimodal/audio capability entitlement check
 * (`audio_overviews`, `oral_defense_packs`, `managed_frontier_reasoning`).
 */
export const evaluateStudioCapabilityEntitlement = query({
  args: {
    capability: m3BillingStudioCapabilityValidator,
  },
  handler: async (ctx, args) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedBillingOwner(ctx)
    const result = await evaluateAuthoritativeStudioCapabilityInTx(ctx, owner._id, args.capability)
    if (!result.enforced) return billingDisabledResponse()

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      capability: args.capability,
      effectiveTier: result.entitlement.effectiveTier,
      isPaidActive: result.entitlement.isPaidActive,
      allowed: result.decision.allowed,
      reason: result.decision.reason,
      requiredTier: result.decision.requiredTier,
      upgradeRequired: !result.decision.allowed,
    }
  },
})

// ============================================================================
// Internal Server-Bridge Billing Functions (NEVER Exposed on `api.*`)
// ============================================================================

export const internalGetBillingCustomerForCheckout = internalQuery({
  args: {
    userId: v.id('users'),
    provider: m3BillingProviderValidator,
  },
  handler: async (ctx, args) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()

    const owner = await assertInternalNonTombstonedBillingOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      throw new M3BillingAuthorityError('resource_access_denied', 'Learn V2 access denied')
    }

    const customerRow = await readUniqueOwnerBillingCustomerForProvider(ctx, owner._id, args.provider)
    const subRow = await readUniqueOwnerBillingSubscription(ctx, owner._id)
    const entitlement = resolveSnapshotFromSubscriptionRow(subRow, Date.now())

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      userId: owner._id,
      provider: args.provider,
      providerCustomerId: customerRow?.providerCustomerId ?? null,
      subscriptionStatus: subRow?.status ?? ('free_default' as const),
      effectiveTier: entitlement.effectiveTier,
      isPaidActive: entitlement.isPaidActive,
    }
  },
})

export const internalRecordBillingCustomer = internalMutation({
  args: {
    userId: v.id('users'),
    provider: m3BillingProviderValidator,
    providerCustomerId: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3BillingEnabled()) return billingDisabledResponse()

    const providerCustomerId = assertValidProviderCustomerId(args.provider, args.providerCustomerId)
    const owner = await assertInternalNonTombstonedBillingOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      throw new M3BillingAuthorityError('resource_access_denied', 'Learn V2 access denied')
    }

    const byProviderRows = await ctx.db
      .query('learnM3BillingCustomers')
      .withIndex('by_provider_customer_id', q =>
        q.eq('provider', args.provider).eq('providerCustomerId', providerCustomerId),
      )
      .take(2)
    if (byProviderRows.length > 1) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate billing customer provider binding detected',
      )
    }
    const existingByProvider = byProviderRows[0] ?? null
    if (existingByProvider && existingByProvider.userId !== owner._id) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Billing customer identifier is already bound to another account',
      )
    }

    const existingForUser = await readUniqueOwnerBillingCustomerForProvider(ctx, owner._id, args.provider)
    if (existingForUser && existingForUser.providerCustomerId !== providerCustomerId) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Account is already bound to a different billing customer identifier',
      )
    }

    await markUserHasM3BillingRecords(ctx, owner._id)

    if (existingForUser) {
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        created: false as const,
        userId: owner._id,
        provider: args.provider,
        providerCustomerId: existingForUser.providerCustomerId,
      }
    }

    const now = Date.now()
    await ctx.db.insert('learnM3BillingCustomers', {
      userId: owner._id,
      provider: args.provider,
      providerCustomerId,
      createdAt: now,
      updatedAt: now,
    })

    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      created: true as const,
      userId: owner._id,
      provider: args.provider,
      providerCustomerId,
    }
  },
})

export const internalApplyNormalizedBillingWebhookEvent = internalMutation({
  args: {
    payloadDigest: v.string(),
    event: m3BillingNormalizedWebhookEventValidator,
  },
  handler: async (ctx, args) => {
    // Dual-gate: vault must be enabled AND provider webhooks must be enabled for Stripe.
    if (
      !isLearnM3BillingEnabled()
      || (args.event.provider === 'stripe' && !isLearnM3StripeWebhooksEnabled())
    ) {
      return billingDisabledResponse()
    }

    if (typeof args.payloadDigest !== 'string' || !M3_BILLING_WEBHOOK_PAYLOAD_DIGEST_RE.test(args.payloadDigest)) {
      throw new M3BillingAuthorityError('invalid_input', 'Invalid webhook payloadDigest')
    }

    const parsedEvent = m3BillingNormalizedWebhookEventSchema.safeParse(args.event)
    if (!parsedEvent.success) {
      throw new M3BillingAuthorityError('invalid_input', 'Normalized webhook event failed validation')
    }
    const event = parsedEvent.data

    if (event.customerRef !== null) {
      assertValidProviderCustomerId(event.provider, event.customerRef)
    }

    // 1. Idempotency check FIRST (exact .take(2) duplicate authority detection).
    const existingEventRows = await ctx.db
      .query('learnM3BillingWebhookEvents')
      .withIndex('by_provider_event_id', q =>
        q.eq('provider', event.provider).eq('providerEventId', event.eventId),
      )
      .take(2)
    if (existingEventRows.length > 1) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Duplicate billing webhook event records detected',
      )
    }
    if (existingEventRows.length === 1) {
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        duplicate: true as const,
        applied: false as const,
        outcome: existingEventRows[0]!.outcome as M3BillingWebhookOutcome,
        eventId: event.eventId,
      }
    }

    const now = Date.now()
    const recordWebhookAudit = async (
      userId: Id<'users'> | undefined,
      outcome: M3BillingWebhookOutcome,
    ) => {
      await ctx.db.insert('learnM3BillingWebhookEvents', {
        ...(userId !== undefined ? { userId } : {}),
        provider: event.provider,
        providerEventId: event.eventId,
        eventType: event.eventType,
        eventCreatedMs: event.occurredAt,
        payloadDigest: args.payloadDigest,
        outcome,
        processedAt: now,
      })
    }

    // 2. Strict owner binding & cross-user conflict detection.
    let customerBinding: Doc<'learnM3BillingCustomers'> | null = null
    if (event.customerRef !== null) {
      const customerRows = await ctx.db
        .query('learnM3BillingCustomers')
        .withIndex('by_provider_customer_id', q =>
          q.eq('provider', event.provider).eq('providerCustomerId', event.customerRef!),
        )
        .take(2)
      if (customerRows.length > 1) {
        throw new M3BillingAuthorityError(
          'duplicate_authority_record',
          'Duplicate billing customer provider bindings detected',
        )
      }
      customerBinding = customerRows[0] ?? null
    }

    let subscriptionBinding: Doc<'learnM3BillingSubscriptions'> | null = null
    if (event.subscriptionRef !== null) {
      const subRows = await ctx.db
        .query('learnM3BillingSubscriptions')
        .withIndex('by_provider_subscription_id', q =>
          q.eq('provider', event.provider).eq('providerSubscriptionId', event.subscriptionRef!),
        )
        .take(2)
      if (subRows.length > 1) {
        throw new M3BillingAuthorityError(
          'duplicate_authority_record',
          'Duplicate billing subscription provider bindings detected',
        )
      }
      subscriptionBinding = subRows[0] ?? null
    }

    if (customerBinding && subscriptionBinding && customerBinding.userId !== subscriptionBinding.userId) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Webhook customer and subscription bindings refer to different accounts',
      )
    }

    if (customerBinding && event.ownerUserRef !== null && String(customerBinding.userId) !== event.ownerUserRef) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Webhook owner metadata conflicts with existing billing customer binding',
      )
    }

    if (subscriptionBinding && event.ownerUserRef !== null && String(subscriptionBinding.userId) !== event.ownerUserRef) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Webhook owner metadata conflicts with existing billing subscription binding',
      )
    }

    let metaOwner: Doc<'users'> | null = null
    if (!customerBinding && !subscriptionBinding && event.ownerUserRef !== null) {
      const normalizedUserId = ctx.db.normalizeId('users', event.ownerUserRef)
      if (normalizedUserId !== null) {
        metaOwner = await ctx.db.get(normalizedUserId)
      }
    }

    const resolvedUserId: Id<'users'> | null = customerBinding?.userId
      ?? subscriptionBinding?.userId
      ?? (metaOwner ? metaOwner._id : null)

    if (resolvedUserId === null) {
      await recordWebhookAudit(undefined, 'ignored_unmatched')
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        duplicate: false as const,
        applied: false as const,
        outcome: 'ignored_unmatched' as const,
        eventId: event.eventId,
      }
    }

    const ownerRow = await ctx.db.get(resolvedUserId)
    if (!ownerRow || (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier))) {
      // Never resurrect or attach new user-owned rows to a deleted or deleting account.
      await recordWebhookAudit(undefined, 'ignored_unmatched')
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        duplicate: false as const,
        applied: false as const,
        outcome: 'ignored_unmatched' as const,
        eventId: event.eventId,
      }
    }

    const existingUserCustomer = await readUniqueOwnerBillingCustomerForProvider(ctx, ownerRow._id, event.provider)
    if (
      event.customerRef !== null
      && existingUserCustomer
      && existingUserCustomer.providerCustomerId !== event.customerRef
    ) {
      throw new M3BillingAuthorityError(
        'cross_user_conflict',
        'Webhook customer identifier conflicts with account billing profile',
      )
    }

    // 3. Ensure user has at most one authoritative subscription row across providers.
    const existingAnySub = await readUniqueOwnerBillingSubscription(ctx, ownerRow._id)
    if (existingAnySub && existingAnySub.provider !== event.provider) {
      throw new M3BillingAuthorityError(
        'duplicate_authority_record',
        'Account already has an authoritative subscription on another billing provider',
      )
    }
    const existingSub = existingAnySub

    // 4. Stamp deletion marker atomically BEFORE writing any user-owned billing row.
    await markUserHasM3BillingRecords(ctx, ownerRow._id)

    if (event.customerRef !== null && !customerBinding && !existingUserCustomer) {
      await ctx.db.insert('learnM3BillingCustomers', {
        userId: ownerRow._id,
        provider: event.provider,
        providerCustomerId: event.customerRef,
        createdAt: now,
        updatedAt: now,
      })
    }

    const incomingIsRevocation = isImmediateRevocationStatus(event.subscriptionStatus) || event.revokedImmediately

    if (existingSub) {
      const requiresExplicitSubscriptionRef = event.eventType === 'checkout.completed'
        || event.eventType === 'subscription.created'
        || event.eventType === 'subscription.updated'
        || event.eventType === 'subscription.deleted'
        || event.eventType === 'charge.refunded'
        || event.eventType === 'charge.disputed'
      if (requiresExplicitSubscriptionRef && event.subscriptionRef === null) {
        await recordWebhookAudit(ownerRow._id, 'ignored_unmatched')
        return {
          enabled: true as const,
          policyVersion: M3_BILLING_POLICY_VERSION,
          duplicate: false as const,
          applied: false as const,
          outcome: 'ignored_unmatched' as const,
          eventId: event.eventId,
        }
      }

      // Never let a superseded/different subscription ID overwrite or revoke an active authoritative
      // subscription. Only checkout.completed / subscription.created (non-revocation) or a non-revoked
      // subscription.updated replacing an already-revoked subscription may switch providerSubscriptionId.
      if (
        event.subscriptionRef !== null
        && event.subscriptionRef !== existingSub.providerSubscriptionId
      ) {
        const existingIsRevoked = isImmediateRevocationStatus(existingSub.status)
        const maySwitchSubscriptionId = !incomingIsRevocation && (
          event.eventType === 'checkout.completed'
          || event.eventType === 'subscription.created'
          || (event.eventType === 'subscription.updated' && existingIsRevoked)
        )
        if (!maySwitchSubscriptionId) {
          await recordWebhookAudit(ownerRow._id, 'ignored_unmatched')
          return {
            enabled: true as const,
            policyVersion: M3_BILLING_POLICY_VERSION,
            duplicate: false as const,
            applied: false as const,
            outcome: 'ignored_unmatched' as const,
            eventId: event.eventId,
          }
        }
      }

      // Monotonic event ordering: strictly older events NEVER regress newer state.
      // Exception: when `existingSub` is a period-less checkout placeholder
      // (`currentPeriodEndMs === undefined`) and an earlier-timestamped non-revocation
      // event arrives for the exact same subscription with a valid `currentPeriodEndAt`,
      // enrich ONLY the missing period boundaries without regressing status, plan,
      // interval, cancelAtPeriodEnd, or monotonic watermark.
      if (event.occurredAt < existingSub.lastEventCreatedMs) {
        if (
          existingSub.currentPeriodEndMs === undefined
          && event.subscriptionRef !== null
          && event.subscriptionRef === existingSub.providerSubscriptionId
          && event.currentPeriodEndAt !== null
          && !isImmediateRevocationStatus(existingSub.status)
          && !incomingIsRevocation
        ) {
          const nextGeneration = existingSub.generation + 1
          const nextCurrentPeriodStartMs = existingSub.currentPeriodStartMs
            ?? event.currentPeriodStartAt
            ?? undefined
          await ctx.db.patch(existingSub._id, {
            currentPeriodEndMs: event.currentPeriodEndAt,
            ...(nextCurrentPeriodStartMs !== undefined ? { currentPeriodStartMs: nextCurrentPeriodStartMs } : {}),
            generation: nextGeneration,
            updatedAt: now,
          })
          await recordWebhookAudit(ownerRow._id, 'applied')
          return {
            enabled: true as const,
            policyVersion: M3_BILLING_POLICY_VERSION,
            duplicate: false as const,
            applied: true as const,
            outcome: 'applied' as const,
            eventId: event.eventId,
            generation: nextGeneration,
          }
        }

        await recordWebhookAudit(ownerRow._id, 'ignored_stale')
        return {
          enabled: true as const,
          policyVersion: M3_BILLING_POLICY_VERSION,
          duplicate: false as const,
          applied: false as const,
          outcome: 'ignored_stale' as const,
          eventId: event.eventId,
        }
      }

      // Same-second tie-breaking (Stripe `created` is 1-second resolution):
      // - Never let a non-revocation event overwrite an immediate revocation in the same second.
      // - Never let a period-less `checkout.completed` overwrite an already period-populated
      //   `subscription.created`/`updated` row in the same second.
      if (event.occurredAt === existingSub.lastEventCreatedMs) {
        const existingIsRevocation = isImmediateRevocationStatus(existingSub.status)
        if (existingIsRevocation && !incomingIsRevocation) {
          await recordWebhookAudit(ownerRow._id, 'ignored_stale')
          return {
            enabled: true as const,
            policyVersion: M3_BILLING_POLICY_VERSION,
            duplicate: false as const,
            applied: false as const,
            outcome: 'ignored_stale' as const,
            eventId: event.eventId,
          }
        }
        if (
          event.eventType === 'checkout.completed'
          && !incomingIsRevocation
          && existingSub.currentPeriodEndMs !== undefined
          && (event.subscriptionRef === null || event.subscriptionRef === existingSub.providerSubscriptionId)
        ) {
          await recordWebhookAudit(ownerRow._id, 'ignored_stale')
          return {
            enabled: true as const,
            policyVersion: M3_BILLING_POLICY_VERSION,
            duplicate: false as const,
            applied: false as const,
            outcome: 'ignored_stale' as const,
            eventId: event.eventId,
          }
        }
      }

      const nextCustomerId = event.customerRef ?? existingSub.providerCustomerId
      const nextSubscriptionId = event.subscriptionRef ?? existingSub.providerSubscriptionId
      const isNewSubscription = nextSubscriptionId !== existingSub.providerSubscriptionId
      const nextPlanTier = event.planTier ?? existingSub.planTier
      const nextBillingInterval = event.billingInterval ?? existingSub.billingInterval
      const nextCurrentPeriodStartMs = event.currentPeriodStartAt !== undefined && event.currentPeriodStartAt !== null
        ? event.currentPeriodStartAt
        : isNewSubscription
          ? undefined
          : existingSub.currentPeriodStartMs
      const nextCurrentPeriodEndMs = event.currentPeriodEndAt !== null
        ? event.currentPeriodEndAt
        : isNewSubscription
          ? undefined
          : existingSub.currentPeriodEndMs
      const nextRevokedAt = incomingIsRevocation
        ? (existingSub.revokedAt ?? event.occurredAt)
        : undefined
      const nextGeneration = existingSub.generation + 1

      await ctx.db.patch(existingSub._id, {
        providerCustomerId: nextCustomerId,
        providerSubscriptionId: nextSubscriptionId,
        planTier: nextPlanTier,
        billingInterval: nextBillingInterval,
        status: event.subscriptionStatus,
        currentPeriodStartMs: nextCurrentPeriodStartMs,
        currentPeriodEndMs: nextCurrentPeriodEndMs,
        cancelAtPeriodEnd: event.cancelAtPeriodEnd,
        revokedAt: nextRevokedAt,
        lastEventCreatedMs: event.occurredAt,
        lastProviderEventId: event.eventId,
        generation: nextGeneration,
        updatedAt: now,
      })

      await recordWebhookAudit(ownerRow._id, 'applied')
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        duplicate: false as const,
        applied: true as const,
        outcome: 'applied' as const,
        eventId: event.eventId,
        generation: nextGeneration,
      }
    }

    // No existing subscription row yet: insert only when authoritative plan + IDs are present.
    const resolvedCustomerId = event.customerRef ?? existingUserCustomer?.providerCustomerId ?? null
    if (
      resolvedCustomerId === null
      || event.subscriptionRef === null
      || event.planTier === null
      || event.billingInterval === null
    ) {
      await recordWebhookAudit(ownerRow._id, 'ignored_unmatched')
      return {
        enabled: true as const,
        policyVersion: M3_BILLING_POLICY_VERSION,
        duplicate: false as const,
        applied: false as const,
        outcome: 'ignored_unmatched' as const,
        eventId: event.eventId,
      }
    }

    await ctx.db.insert('learnM3BillingSubscriptions', {
      userId: ownerRow._id,
      provider: event.provider,
      providerCustomerId: resolvedCustomerId,
      providerSubscriptionId: event.subscriptionRef,
      planTier: event.planTier,
      billingInterval: event.billingInterval,
      status: event.subscriptionStatus,
      ...(event.currentPeriodStartAt !== undefined && event.currentPeriodStartAt !== null
        ? { currentPeriodStartMs: event.currentPeriodStartAt }
        : {}),
      ...(event.currentPeriodEndAt !== null ? { currentPeriodEndMs: event.currentPeriodEndAt } : {}),
      cancelAtPeriodEnd: event.cancelAtPeriodEnd,
      ...(incomingIsRevocation ? { revokedAt: event.occurredAt } : {}),
      lastEventCreatedMs: event.occurredAt,
      lastProviderEventId: event.eventId,
      generation: 1,
      createdAt: now,
      updatedAt: now,
    })

    await recordWebhookAudit(ownerRow._id, 'applied')
    return {
      enabled: true as const,
      policyVersion: M3_BILLING_POLICY_VERSION,
      duplicate: false as const,
      applied: true as const,
      outcome: 'applied' as const,
      eventId: event.eventId,
      generation: 1,
    }
  },
})

export const internalDrainOwnerM3BillingBatch = internalMutation({
  args: {
    userId: v.id('users'),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = args.batchSize === undefined
      ? LEARN_M3_BILLING_CLEANUP_BATCH_SIZE
      : assertPositiveSafeInteger(args.batchSize, 'batchSize', M3_BILLING_BOUNDED_LIMITS.maxCleanupBatchSize)
    return await drainM3BillingForAccountDeletion(ctx, args.userId, batchSize)
  },
})
