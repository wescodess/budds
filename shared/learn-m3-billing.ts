import { z } from 'zod'
import {
  BUDDS_HARNESS_LANES,
  type BuddsHarnessLane,
} from './learn-m3-harness-mcp'

/**
 * Pure Milestone M3 provider-neutral billing catalog, strict fail-closed
 * entitlement policy engine, deterministic quota evaluators, and Zod v4
 * contracts.
 *
 * Design invariants:
 * - Zero Convex, Nitro, or Node-only imports (100% Web/Edge/Node compatible).
 * - Server-owned Free (`Explorer`) tier admission works independently of any
 *   payment provider configuration or billing record.
 * - Paid unlimited subject tiers resolve truthfully against the real backend
 *   `MAX_PORTFOLIO_SUBJECTS = 64` ceiling (`convex/learnM2DailyLoop.ts`),
 *   emitting distinct denial reasons (`tier_subject_limit_reached` vs
 *   `portfolio_subject_ceiling_reached`).
 * - Strict fail-closed state machine:
 *   - `canceled_at_period_end` retains paid tier strictly while
 *     `nowMs < currentPeriodEndAt` and drops to `free` at `nowMs >= currentPeriodEndAt`.
 *   - `canceled_immediately`, `refunded`, `chargeback_revoked`, `unpaid`,
 *     `incomplete_expired`, and `past_due` fail closed immediately to `free`
 *     regardless of `currentPeriodEndAt`.
 *   - Missing records, unknown statuses, tampered tiers, or invalid timestamps
 *     never throw unguarded and never elevate above `free`.
 * - Option 1 scope truthfulness (`2026-12-14`): zero mentions of deferred
 *   Tier 3 Sandboxed Void Lab (`sandbox.budds.app`).
 * - Learn Standard `#12`: client-facing checkout & portal request schemas use
 *   `.strict()` and reject caller-supplied identity fields.
 */

export const M3_BILLING_POLICY_VERSION = 'learn-v2.m3-billing.v1' as const

/**
 * Mirrors `MAX_PORTFOLIO_SUBJECTS` in `convex/learnM2DailyLoop.ts` so paid
 * "unlimited" subject tiers report and enforce the real backend ceiling
 * truthfully.
 */
export const MAX_PORTFOLIO_SUBJECTS = 64 as const

export const M3_BILLING_PROVIDERS = Object.freeze([
  'stripe',
  'polar',
] as const)

export type M3BillingProvider = typeof M3_BILLING_PROVIDERS[number]

export const M3_BILLING_PLAN_TIERS = Object.freeze([
  'free',
  'harness_pro',
  'studio',
] as const)

export type M3BillingPlanTier = typeof M3_BILLING_PLAN_TIERS[number]

export const M3_BILLING_PAID_PLAN_TIERS = Object.freeze([
  'harness_pro',
  'studio',
] as const)

export type M3BillingPaidPlanTier = typeof M3_BILLING_PAID_PLAN_TIERS[number]

export const M3_BILLING_INTERVALS = Object.freeze([
  'monthly',
  'annual',
] as const)

export type M3BillingInterval = typeof M3_BILLING_INTERVALS[number]

export const M3_BILLING_SUBSCRIPTION_STATUSES = Object.freeze([
  'free_default',
  'active',
  'trialing',
  'canceled_at_period_end',
  'canceled_immediately',
  'past_due',
  'unpaid',
  'incomplete_expired',
  'refunded',
  'chargeback_revoked',
] as const)

export type M3BillingSubscriptionStatus = typeof M3_BILLING_SUBSCRIPTION_STATUSES[number]

export const M3_BILLING_EFFECTIVE_REASONS = Object.freeze([
  'server_owned_free_default',
  'paid_active',
  'paid_trialing',
  'canceled_at_period_end_grace',
  'canceled_at_period_end_expired',
  'period_expired',
  'revoked_canceled_immediately',
  'revoked_refunded',
  'revoked_chargeback',
  'revoked_unpaid',
  'revoked_incomplete_expired',
  'revoked_past_due',
  'invalid_billing_record',
] as const)

export type M3BillingEffectiveReason = typeof M3_BILLING_EFFECTIVE_REASONS[number]

export const M3_BILLING_STUDIO_CAPABILITIES = Object.freeze([
  'managed_frontier_reasoning',
  'audio_overviews',
  'oral_defense_packs',
] as const)

export type M3BillingStudioCapability = typeof M3_BILLING_STUDIO_CAPABILITIES[number]

export const M3_BILLING_REFUND_SCOPES = Object.freeze([
  'none',
  'partial',
  'full',
] as const)

export type M3BillingRefundScope = typeof M3_BILLING_REFUND_SCOPES[number]

export const M3_BILLING_NORMALIZED_EVENT_TYPES = Object.freeze([
  'checkout.completed',
  'subscription.created',
  'subscription.updated',
  'subscription.deleted',
  'charge.refunded',
  'charge.disputed',
  'invoice.payment_failed',
] as const)

export type M3BillingNormalizedEventType = typeof M3_BILLING_NORMALIZED_EVENT_TYPES[number]

export const M3_BILLING_ERROR_CODES = Object.freeze([
  'billing_provider_unconfigured',
  'invalid_request',
  'invalid_redirect_url',
  'unrecognized_price_id',
  'webhook_payload_too_large',
  'webhook_signature_missing',
  'webhook_signature_invalid',
  'webhook_timestamp_expired',
  'webhook_timestamp_in_future',
  'webhook_payload_invalid',
  'webhook_event_unsupported',
  'upstream_timeout',
  'upstream_aborted',
  'upstream_redirect_rejected',
  'upstream_response_too_large',
  'upstream_http_error',
  'upstream_invalid_response',
  'upstream_network_error',
] as const)

export type M3BillingErrorCode = typeof M3_BILLING_ERROR_CODES[number]

export interface M3BillingPlanDefinition {
  readonly tier: M3BillingPlanTier
  readonly displayName: string
  readonly fullTitle: string
  readonly tagline: string
  readonly currency: 'usd'
  readonly monthlyPriceCents: number
  readonly annualPriceCents: number
  readonly maxActiveSubjects: number | null
  readonly effectivePortfolioSubjectCeiling: number
  readonly dailyHostedTutorTurns: number
  readonly allowedHarnessLanes: readonly BuddsHarnessLane[]
  readonly managedFrontierReasoningAllowed: boolean
  readonly audioOverviewsAllowed: boolean
  readonly oralDefensePacksAllowed: boolean
  readonly requiresPaymentProvider: boolean
  readonly features: readonly string[]
}

const FREE_LANES = Object.freeze([
  'web_open_weight',
] as const)

const ALL_BYO_AI_LANES = Object.freeze([
  'web_open_weight',
  'budds_bridge',
  'remote_mcp',
  'byok_openrouter',
] as const)

export const M3_BILLING_PLAN_CATALOG: Readonly<Record<M3BillingPlanTier, M3BillingPlanDefinition>> = Object.freeze({
  free: Object.freeze({
    tier: 'free',
    displayName: 'Explorer',
    fullTitle: 'Free — Explorer',
    tagline: 'Test the Personal University loop on two real subjects with zero setup.',
    currency: 'usd',
    monthlyPriceCents: 0,
    annualPriceCents: 0,
    maxActiveSubjects: 2,
    effectivePortfolioSubjectCeiling: 2,
    dailyHostedTutorTurns: 25,
    allowedHarnessLanes: FREE_LANES,
    managedFrontierReasoningAllowed: false,
    audioOverviewsAllowed: false,
    oralDefensePacksAllowed: false,
    requiresPaymentProvider: false,
    features: Object.freeze([
      '2 active subjects at once',
      '25 hosted open-weight tutor turns per day',
      'Curated OER (open_database) and personal folder library',
      '15-min Minimum Day and 7d -> 14d -> 30d spaced retention',
      '.ics calendar export',
    ]),
  }),
  harness_pro: Object.freeze({
    tier: 'harness_pro',
    displayName: 'Harness Pro',
    fullTitle: 'Harness Pro',
    tagline: 'The complete education harness for lifelong self-learners and BYO-AI subscribers.',
    currency: 'usd',
    monthlyPriceCents: 1000,
    annualPriceCents: 8900,
    maxActiveSubjects: null,
    effectivePortfolioSubjectCeiling: MAX_PORTFOLIO_SUBJECTS,
    dailyHostedTutorTurns: 150,
    allowedHarnessLanes: ALL_BYO_AI_LANES,
    managedFrontierReasoningAllowed: false,
    audioOverviewsAllowed: false,
    oralDefensePacksAllowed: false,
    requiresPaymentProvider: true,
    features: Object.freeze([
      `Unlimited active subjects (up to ${MAX_PORTFOLIO_SUBJECTS}-subject portfolio ceiling)`,
      '150 hosted open-weight tutor turns per day',
      'All 4 harness lanes: built-in Open-Weight Default plus Local Companion / ACP Bridge, Remote MCP, and BYOK / OpenRouter OAuth at $0 Budds LLM cost',
      'Unified cross-subject weekly scheduler, auto-reflow, and live Google Calendar 2-way sync',
      'Full Misconception Register, Weekly Reviews, and shareable Verified Academic Transcript',
    ]),
  }),
  studio: Object.freeze({
    tier: 'studio',
    displayName: 'Studio',
    fullTitle: 'Studio',
    tagline: 'All-in managed voice, audio lectures, and frontier reasoning with zero key setup.',
    currency: 'usd',
    monthlyPriceCents: 2200,
    annualPriceCents: 19900,
    maxActiveSubjects: null,
    effectivePortfolioSubjectCeiling: MAX_PORTFOLIO_SUBJECTS,
    dailyHostedTutorTurns: 300,
    allowedHarnessLanes: ALL_BYO_AI_LANES,
    managedFrontierReasoningAllowed: true,
    audioOverviewsAllowed: true,
    oralDefensePacksAllowed: true,
    requiresPaymentProvider: true,
    features: Object.freeze([
      'Everything in Harness Pro',
      '300 hosted tutor turns per day',
      'Managed frontier reasoning allowance included (no BYOK required)',
      'Managed Audio Overviews and live voice interjections',
      'Oral teach-back and portfolio defense packs',
    ]),
  }),
})

// ============================================================================
// Strict Zod v4 Contracts
// ============================================================================

export const m3BillingProviderSchema = z.enum(M3_BILLING_PROVIDERS)
export const m3BillingPlanTierSchema = z.enum(M3_BILLING_PLAN_TIERS)
export const m3BillingPaidPlanTierSchema = z.enum(M3_BILLING_PAID_PLAN_TIERS)
export const m3BillingIntervalSchema = z.enum(M3_BILLING_INTERVALS)
export const m3BillingSubscriptionStatusSchema = z.enum(M3_BILLING_SUBSCRIPTION_STATUSES)
export const m3BillingEffectiveReasonSchema = z.enum(M3_BILLING_EFFECTIVE_REASONS)
export const m3BillingHarnessLaneSchema = z.enum(BUDDS_HARNESS_LANES)
export const m3BillingStudioCapabilitySchema = z.enum(M3_BILLING_STUDIO_CAPABILITIES)
export const m3BillingRefundScopeSchema = z.enum(M3_BILLING_REFUND_SCOPES)
export const m3BillingNormalizedEventTypeSchema = z.enum(M3_BILLING_NORMALIZED_EVENT_TYPES)
export const m3BillingErrorCodeSchema = z.enum(M3_BILLING_ERROR_CODES)

const boundedUrlStringSchema = z.string().min(8).max(2048)
const boundedOpaqueRefSchema = z.string().min(1).max(256)

/**
 * Client-facing checkout initiation payload.
 * Strictly rejects caller-supplied identity fields (`userId`, `ownerUserId`,
 * `customerId`, `email`, etc.) per Learn Standard `#12`.
 */
export const m3BillingCheckoutRequestSchema = z.object({
  planTier: m3BillingPaidPlanTierSchema,
  billingInterval: m3BillingIntervalSchema,
  successUrl: boundedUrlStringSchema.optional(),
  cancelUrl: boundedUrlStringSchema.optional(),
}).strict()

export type M3BillingCheckoutRequest = z.infer<typeof m3BillingCheckoutRequestSchema>

export const m3BillingCheckoutResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    provider: m3BillingProviderSchema,
    sessionId: boundedOpaqueRefSchema,
    checkoutUrl: boundedUrlStringSchema,
    planTier: m3BillingPaidPlanTierSchema,
    billingInterval: m3BillingIntervalSchema,
    expiresAt: z.number().int().positive().nullable(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    provider: m3BillingProviderSchema,
    code: m3BillingErrorCodeSchema,
    message: z.string().min(1).max(240),
    retryable: z.boolean(),
  }).strict(),
])

export type M3BillingCheckoutResult = z.infer<typeof m3BillingCheckoutResultSchema>

/**
 * Client-facing customer billing portal initiation payload.
 * Strictly rejects caller-supplied identity fields per Learn Standard `#12`.
 */
export const m3BillingPortalRequestSchema = z.object({
  returnUrl: boundedUrlStringSchema.optional(),
}).strict()

export type M3BillingPortalRequest = z.infer<typeof m3BillingPortalRequestSchema>

export const m3BillingPortalResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    provider: m3BillingProviderSchema,
    sessionId: boundedOpaqueRefSchema,
    portalUrl: boundedUrlStringSchema,
  }).strict(),
  z.object({
    ok: z.literal(false),
    provider: m3BillingProviderSchema,
    code: m3BillingErrorCodeSchema,
    message: z.string().min(1).max(240),
    retryable: z.boolean(),
  }).strict(),
])

export type M3BillingPortalResult = z.infer<typeof m3BillingPortalResultSchema>

/**
 * Provider-neutral normalized webhook event with zero raw PII, payment method
 * numbers, card details, emails, or secret material.
 */
export const m3BillingNormalizedWebhookEventSchema = z.object({
  provider: m3BillingProviderSchema,
  eventId: boundedOpaqueRefSchema,
  eventType: m3BillingNormalizedEventTypeSchema,
  occurredAt: z.number().int().positive(),
  customerRef: boundedOpaqueRefSchema.nullable(),
  subscriptionRef: boundedOpaqueRefSchema.nullable(),
  checkoutSessionRef: boundedOpaqueRefSchema.nullable(),
  chargeRef: boundedOpaqueRefSchema.nullable(),
  paymentIntentRef: boundedOpaqueRefSchema.nullable(),
  invoiceRef: boundedOpaqueRefSchema.nullable().optional(),
  ownerUserRef: boundedOpaqueRefSchema.nullable(),
  planTier: m3BillingPaidPlanTierSchema.nullable(),
  billingInterval: m3BillingIntervalSchema.nullable(),
  subscriptionStatus: m3BillingSubscriptionStatusSchema,
  currentPeriodStartAt: z.number().int().positive().nullable().optional(),
  currentPeriodEndAt: z.number().int().positive().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  revokedImmediately: z.boolean(),
  refundScope: m3BillingRefundScopeSchema,
  currency: z.string().regex(/^[a-z]{3}$/).nullable(),
  amountCents: z.number().int().nonnegative().nullable(),
  refundedAmountCents: z.number().int().nonnegative().nullable(),
}).strict()

export type M3BillingNormalizedWebhookEvent = z.infer<typeof m3BillingNormalizedWebhookEventSchema>

export const m3BillingWebhookVerificationResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    provider: m3BillingProviderSchema,
    event: m3BillingNormalizedWebhookEventSchema,
  }).strict(),
  z.object({
    ok: z.literal(false),
    provider: m3BillingProviderSchema,
    code: m3BillingErrorCodeSchema,
    message: z.string().min(1).max(240),
    retryable: z.boolean(),
    eventId: boundedOpaqueRefSchema.optional(),
    rawEventType: z.string().min(1).max(128).optional(),
  }).strict(),
])

export type M3BillingWebhookVerificationResult = z.infer<typeof m3BillingWebhookVerificationResultSchema>

/**
 * Strictly allowlisted client-safe entitlement projection.
 * Contains ZERO payment method, card, invoice, email, customer ID,
 * subscription ID, or secret fields.
 */
export const m3BillingEntitlementSnapshotSchema = z.object({
  policyVersion: z.literal(M3_BILLING_POLICY_VERSION),
  effectiveTier: m3BillingPlanTierSchema,
  displayName: z.string().min(1).max(64),
  subscriptionStatus: m3BillingSubscriptionStatusSchema,
  reason: m3BillingEffectiveReasonSchema,
  isPaidActive: z.boolean(),
  provider: m3BillingProviderSchema.nullable(),
  billingInterval: m3BillingIntervalSchema.nullable(),
  cancelAtPeriodEnd: z.boolean(),
  currentPeriodEndAt: z.number().int().positive().nullable(),
  evaluatedAt: z.number().int().nonnegative(),
  maxActiveSubjects: z.number().int().positive().nullable(),
  effectivePortfolioSubjectCeiling: z.number().int().positive().max(MAX_PORTFOLIO_SUBJECTS),
  dailyHostedTutorTurns: z.number().int().positive(),
  allowedHarnessLanes: z.array(m3BillingHarnessLaneSchema).min(1).max(4),
  managedFrontierReasoningAllowed: z.boolean(),
  audioOverviewsAllowed: z.boolean(),
  oralDefensePacksAllowed: z.boolean(),
}).strict()

export type M3BillingEntitlementSnapshot = z.infer<typeof m3BillingEntitlementSnapshotSchema>

// ============================================================================
// Thin Provider-Neutral Adapter Interface
// ============================================================================

export interface BillingProviderCheckoutInput {
  readonly ownerUserRef: string
  readonly planTier: M3BillingPaidPlanTier
  readonly billingInterval: M3BillingInterval
  readonly successUrl: string
  readonly cancelUrl: string
  readonly existingCustomerRef?: string | null
  readonly idempotencyKey?: string
}

export interface BillingProviderPortalInput {
  readonly customerRef: string
  readonly returnUrl: string
  readonly idempotencyKey?: string
}

export interface BillingProviderWebhookInput {
  readonly rawBody: string | Uint8Array
  readonly signatureHeader: string | null | undefined
  readonly nowMs?: number
  readonly toleranceSeconds?: number
}

export interface BillingProviderAdapter {
  readonly provider: M3BillingProvider
  isConfigured(): boolean
  createCheckoutSession(input: BillingProviderCheckoutInput): Promise<M3BillingCheckoutResult>
  createCustomerPortalSession(input: BillingProviderPortalInput): Promise<M3BillingPortalResult>
  verifyAndNormalizeWebhook(input: BillingProviderWebhookInput): Promise<M3BillingWebhookVerificationResult>
}

// ============================================================================
// Type Guards & Catalog Lookups
// ============================================================================

const providerSet = new Set<string>(M3_BILLING_PROVIDERS)
const planTierSet = new Set<string>(M3_BILLING_PLAN_TIERS)
const paidPlanTierSet = new Set<string>(M3_BILLING_PAID_PLAN_TIERS)
const billingIntervalSet = new Set<string>(M3_BILLING_INTERVALS)
const subscriptionStatusSet = new Set<string>(M3_BILLING_SUBSCRIPTION_STATUSES)
const harnessLaneSet = new Set<string>(BUDDS_HARNESS_LANES)
const studioCapabilitySet = new Set<string>(M3_BILLING_STUDIO_CAPABILITIES)

export function isM3BillingProvider(value: unknown): value is M3BillingProvider {
  return typeof value === 'string' && providerSet.has(value)
}

export function isM3BillingPlanTier(value: unknown): value is M3BillingPlanTier {
  return typeof value === 'string' && planTierSet.has(value)
}

export function isM3BillingPaidPlanTier(value: unknown): value is M3BillingPaidPlanTier {
  return typeof value === 'string' && paidPlanTierSet.has(value)
}

export function isM3BillingInterval(value: unknown): value is M3BillingInterval {
  return typeof value === 'string' && billingIntervalSet.has(value)
}

export function isM3BillingSubscriptionStatus(value: unknown): value is M3BillingSubscriptionStatus {
  return typeof value === 'string' && subscriptionStatusSet.has(value)
}

export function isM3BillingHarnessLane(value: unknown): value is BuddsHarnessLane {
  return typeof value === 'string' && harnessLaneSet.has(value)
}

export function isM3BillingStudioCapability(value: unknown): value is M3BillingStudioCapability {
  return typeof value === 'string' && studioCapabilitySet.has(value)
}

export function getM3BillingPlanDefinition(tier: M3BillingPlanTier): M3BillingPlanDefinition {
  return M3_BILLING_PLAN_CATALOG[tier]
}

export function getM3BillingPlanPriceCents(
  tier: M3BillingPlanTier,
  interval: M3BillingInterval,
): number {
  const plan = M3_BILLING_PLAN_CATALOG[tier]
  return interval === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents
}

// ============================================================================
// Fail-Closed Entitlement Policy Engine
// ============================================================================

export interface M3BillingSubscriptionRecord {
  readonly provider?: M3BillingProvider | string | null
  readonly planTier: M3BillingPlanTier | string
  readonly billingInterval?: M3BillingInterval | string | null
  readonly status: M3BillingSubscriptionStatus | string
  readonly currentPeriodEndAt?: number | null
  readonly cancelAtPeriodEnd?: boolean
  readonly revokedAt?: number | null
  readonly lastEventAt?: number | null
  readonly updatedAt?: number | null
}

export interface ResolveEffectiveEntitlementInput {
  readonly record?: M3BillingSubscriptionRecord | null
  readonly nowMs: number
}

function isValidPositiveTimestampMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isValidOptionalTimestampMs(value: unknown): boolean {
  return value === undefined || value === null || isValidPositiveTimestampMs(value)
}

function buildEntitlementSnapshot(params: {
  readonly effectiveTier: M3BillingPlanTier
  readonly subscriptionStatus: M3BillingSubscriptionStatus
  readonly reason: M3BillingEffectiveReason
  readonly isPaidActive: boolean
  readonly provider: M3BillingProvider | null
  readonly billingInterval: M3BillingInterval | null
  readonly cancelAtPeriodEnd: boolean
  readonly currentPeriodEndAt: number | null
  readonly evaluatedAt: number
}): M3BillingEntitlementSnapshot {
  const plan = M3_BILLING_PLAN_CATALOG[params.effectiveTier]
  return Object.freeze({
    policyVersion: M3_BILLING_POLICY_VERSION,
    effectiveTier: plan.tier,
    displayName: plan.displayName,
    subscriptionStatus: params.subscriptionStatus,
    reason: params.reason,
    isPaidActive: params.isPaidActive,
    provider: params.provider,
    billingInterval: params.billingInterval,
    cancelAtPeriodEnd: params.cancelAtPeriodEnd,
    currentPeriodEndAt: params.currentPeriodEndAt,
    evaluatedAt: params.evaluatedAt,
    maxActiveSubjects: plan.maxActiveSubjects,
    effectivePortfolioSubjectCeiling: plan.effectivePortfolioSubjectCeiling,
    dailyHostedTutorTurns: plan.dailyHostedTutorTurns,
    allowedHarnessLanes: [...plan.allowedHarnessLanes],
    managedFrontierReasoningAllowed: plan.managedFrontierReasoningAllowed,
    audioOverviewsAllowed: plan.audioOverviewsAllowed,
    oralDefensePacksAllowed: plan.oralDefensePacksAllowed,
  })
}

/**
 * Returns the server-owned Free (`Explorer`) tier entitlement independently of
 * any billing provider or persisted subscription record.
 */
export function resolveFreeDefaultEntitlement(nowMs: number = 0): M3BillingEntitlementSnapshot {
  const evaluatedAt = isValidPositiveTimestampMs(nowMs) ? nowMs : 0
  return buildEntitlementSnapshot({
    effectiveTier: 'free',
    subscriptionStatus: 'free_default',
    reason: 'server_owned_free_default',
    isPaidActive: false,
    provider: null,
    billingInterval: null,
    cancelAtPeriodEnd: false,
    currentPeriodEndAt: null,
    evaluatedAt,
  })
}

const IMMEDIATE_REVOCATION_REASONS: Readonly<Record<
  'canceled_immediately' | 'refunded' | 'chargeback_revoked' | 'unpaid' | 'incomplete_expired' | 'past_due',
  M3BillingEffectiveReason
>> = Object.freeze({
  canceled_immediately: 'revoked_canceled_immediately',
  refunded: 'revoked_refunded',
  chargeback_revoked: 'revoked_chargeback',
  unpaid: 'revoked_unpaid',
  incomplete_expired: 'revoked_incomplete_expired',
  past_due: 'revoked_past_due',
})

/**
 * Deterministically resolves a learner's effective entitlement snapshot from
 * their server-stored billing record and current wall-clock time (`nowMs`).
 *
 * Strictly fail-closed:
 * - Never throws on null, missing, malformed, or tampered records.
 * - Never elevates above `free` on unknown status, unknown tier, invalid/NaN/
 *   negative timestamps, `past_due`, or any revocation state.
 * - `canceled_at_period_end` retains paid tier strictly while
 *   `nowMs < currentPeriodEndAt` and drops to `free` at `nowMs >= currentPeriodEndAt`.
 * - `canceled_immediately`, `refunded`, `chargeback_revoked`, `unpaid`,
 *   `incomplete_expired`, and `past_due` immediately drop to `free` regardless
 *   of `currentPeriodEndAt`.
 */
export function resolveEffectiveEntitlement(
  input?: ResolveEffectiveEntitlementInput | null,
): M3BillingEntitlementSnapshot {
  const failClosedInvalid = (evaluatedAt: number): M3BillingEntitlementSnapshot => buildEntitlementSnapshot({
    effectiveTier: 'free',
    subscriptionStatus: 'free_default',
    reason: 'invalid_billing_record',
    isPaidActive: false,
    provider: null,
    billingInterval: null,
    cancelAtPeriodEnd: false,
    currentPeriodEndAt: null,
    evaluatedAt,
  })

  if (!input || typeof input !== 'object') {
    return failClosedInvalid(0)
  }

  if (!isValidPositiveTimestampMs(input.nowMs)) {
    return failClosedInvalid(0)
  }

  const nowMs = input.nowMs
  const record = input.record

  if (record === null || record === undefined) {
    return resolveFreeDefaultEntitlement(nowMs)
  }

  if (typeof record !== 'object' || Array.isArray(record)) {
    return failClosedInvalid(nowMs)
  }

  if (!isM3BillingPlanTier(record.planTier) || !isM3BillingSubscriptionStatus(record.status)) {
    return failClosedInvalid(nowMs)
  }

  if (record.provider !== undefined && record.provider !== null && !isM3BillingProvider(record.provider)) {
    return failClosedInvalid(nowMs)
  }

  if (record.billingInterval !== undefined && record.billingInterval !== null && !isM3BillingInterval(record.billingInterval)) {
    return failClosedInvalid(nowMs)
  }

  if (
    !isValidOptionalTimestampMs(record.currentPeriodEndAt)
    || !isValidOptionalTimestampMs(record.revokedAt)
    || !isValidOptionalTimestampMs(record.lastEventAt)
    || !isValidOptionalTimestampMs(record.updatedAt)
  ) {
    return failClosedInvalid(nowMs)
  }

  if (record.cancelAtPeriodEnd !== undefined && typeof record.cancelAtPeriodEnd !== 'boolean') {
    return failClosedInvalid(nowMs)
  }

  const provider: M3BillingProvider | null = record.provider ?? null
  const billingInterval: M3BillingInterval | null = record.billingInterval ?? null
  const currentPeriodEndAt: number | null = record.currentPeriodEndAt ?? null

  if (record.planTier === 'free' || record.status === 'free_default') {
    if (record.planTier === 'free' && record.status === 'free_default') {
      return resolveFreeDefaultEntitlement(nowMs)
    }
    return failClosedInvalid(nowMs)
  }

  // At this point `record.planTier` is guaranteed to be a paid tier (`harness_pro` | `studio`).
  if (
    record.status === 'canceled_immediately'
    || record.status === 'refunded'
    || record.status === 'chargeback_revoked'
    || record.status === 'unpaid'
    || record.status === 'incomplete_expired'
    || record.status === 'past_due'
  ) {
    return buildEntitlementSnapshot({
      effectiveTier: 'free',
      subscriptionStatus: record.status,
      reason: IMMEDIATE_REVOCATION_REASONS[record.status],
      isPaidActive: false,
      provider,
      billingInterval,
      cancelAtPeriodEnd: false,
      currentPeriodEndAt,
      evaluatedAt: nowMs,
    })
  }

  // Contradictory active/grace record carrying a revocation timestamp fails closed.
  if (record.revokedAt !== undefined && record.revokedAt !== null) {
    return failClosedInvalid(nowMs)
  }

  // Scheduled cancellation at period end: requires a valid currentPeriodEndAt
  // and retains paid access strictly while `nowMs < currentPeriodEndAt`.
  if (record.status === 'canceled_at_period_end' || record.cancelAtPeriodEnd === true) {
    if (currentPeriodEndAt === null) {
      return failClosedInvalid(nowMs)
    }
    if (nowMs < currentPeriodEndAt) {
      return buildEntitlementSnapshot({
        effectiveTier: record.planTier,
        subscriptionStatus: 'canceled_at_period_end',
        reason: 'canceled_at_period_end_grace',
        isPaidActive: true,
        provider,
        billingInterval,
        cancelAtPeriodEnd: true,
        currentPeriodEndAt,
        evaluatedAt: nowMs,
      })
    }
    return buildEntitlementSnapshot({
      effectiveTier: 'free',
      subscriptionStatus: 'canceled_at_period_end',
      reason: 'canceled_at_period_end_expired',
      isPaidActive: false,
      provider,
      billingInterval,
      cancelAtPeriodEnd: true,
      currentPeriodEndAt,
      evaluatedAt: nowMs,
    })
  }

  // Active or trialing paid subscription.
  if (currentPeriodEndAt !== null && nowMs >= currentPeriodEndAt) {
    return buildEntitlementSnapshot({
      effectiveTier: 'free',
      subscriptionStatus: record.status,
      reason: 'period_expired',
      isPaidActive: false,
      provider,
      billingInterval,
      cancelAtPeriodEnd: false,
      currentPeriodEndAt,
      evaluatedAt: nowMs,
    })
  }

  return buildEntitlementSnapshot({
    effectiveTier: record.planTier,
    subscriptionStatus: record.status,
    reason: record.status === 'trialing' ? 'paid_trialing' : 'paid_active',
    isPaidActive: true,
    provider,
    billingInterval,
    cancelAtPeriodEnd: false,
    currentPeriodEndAt,
    evaluatedAt: nowMs,
  })
}

// ============================================================================
// Deterministic Pure Quota & Capability Evaluators
// ============================================================================

function resolveCanonicalPlanFromEntitlement(
  entitlement: M3BillingEntitlementSnapshot | null | undefined,
): M3BillingPlanDefinition {
  if (
    !entitlement
    || typeof entitlement !== 'object'
    || !isM3BillingPlanTier(entitlement.effectiveTier)
  ) {
    return M3_BILLING_PLAN_CATALOG.free
  }
  return M3_BILLING_PLAN_CATALOG[entitlement.effectiveTier]
}

export type SubjectEnrollmentQuotaReason =
  | 'within_quota'
  | 'tier_subject_limit_reached'
  | 'portfolio_subject_ceiling_reached'
  | 'invalid_quota_input'

export interface SubjectEnrollmentQuotaResult {
  readonly allowed: boolean
  readonly reason: SubjectEnrollmentQuotaReason
  readonly effectiveTier: M3BillingPlanTier
  readonly currentActiveSubjects: number
  readonly currentTotalSubjects?: number
  readonly tierSubjectLimit: number | null
  readonly effectivePortfolioSubjectCeiling: number
  readonly remainingSubjects: number
  readonly upgradeRequired: boolean
}

export function evaluateSubjectEnrollmentQuota(input: {
  readonly entitlement: M3BillingEntitlementSnapshot
  readonly currentActiveSubjects: number
  readonly currentTotalSubjects?: number
  readonly creatingNewSubject?: boolean
}): SubjectEnrollmentQuotaResult {
  const plan = resolveCanonicalPlanFromEntitlement(input?.entitlement)
  const hasTotalInput = input !== null && input !== undefined && input.currentTotalSubjects !== undefined
  const creatingNewSubject = input?.creatingNewSubject !== false

  if (
    !input
    || typeof input.currentActiveSubjects !== 'number'
    || !Number.isSafeInteger(input.currentActiveSubjects)
    || input.currentActiveSubjects < 0
    || (
      hasTotalInput
      && (
        typeof input.currentTotalSubjects !== 'number'
        || !Number.isSafeInteger(input.currentTotalSubjects)
        || input.currentTotalSubjects < 0
      )
    )
  ) {
    return Object.freeze({
      allowed: false,
      reason: 'invalid_quota_input',
      effectiveTier: plan.tier,
      currentActiveSubjects: 0,
      ...(hasTotalInput ? { currentTotalSubjects: 0 } : {}),
      tierSubjectLimit: plan.maxActiveSubjects,
      effectivePortfolioSubjectCeiling: plan.effectivePortfolioSubjectCeiling,
      remainingSubjects: 0,
      upgradeRequired: false,
    })
  }

  const current = input.currentActiveSubjects
  const currentTotal = input.currentTotalSubjects

  if (creatingNewSubject && currentTotal !== undefined && currentTotal >= MAX_PORTFOLIO_SUBJECTS) {
    return Object.freeze({
      allowed: false,
      reason: 'portfolio_subject_ceiling_reached',
      effectiveTier: plan.tier,
      currentActiveSubjects: current,
      currentTotalSubjects: currentTotal,
      tierSubjectLimit: plan.maxActiveSubjects,
      effectivePortfolioSubjectCeiling: MAX_PORTFOLIO_SUBJECTS,
      remainingSubjects: 0,
      upgradeRequired: false,
    })
  }

  if (plan.maxActiveSubjects !== null && current >= plan.maxActiveSubjects) {
    return Object.freeze({
      allowed: false,
      reason: 'tier_subject_limit_reached',
      effectiveTier: plan.tier,
      currentActiveSubjects: current,
      ...(currentTotal !== undefined ? { currentTotalSubjects: currentTotal } : {}),
      tierSubjectLimit: plan.maxActiveSubjects,
      effectivePortfolioSubjectCeiling: plan.effectivePortfolioSubjectCeiling,
      remainingSubjects: 0,
      upgradeRequired: true,
    })
  }

  if (current >= plan.effectivePortfolioSubjectCeiling) {
    return Object.freeze({
      allowed: false,
      reason: 'portfolio_subject_ceiling_reached',
      effectiveTier: plan.tier,
      currentActiveSubjects: current,
      ...(currentTotal !== undefined ? { currentTotalSubjects: currentTotal } : {}),
      tierSubjectLimit: plan.maxActiveSubjects,
      effectivePortfolioSubjectCeiling: plan.effectivePortfolioSubjectCeiling,
      remainingSubjects: 0,
      upgradeRequired: false,
    })
  }

  const effectiveLimit = plan.maxActiveSubjects !== null
    ? Math.min(plan.maxActiveSubjects, plan.effectivePortfolioSubjectCeiling)
    : plan.effectivePortfolioSubjectCeiling
  const activeRemaining = Math.max(0, effectiveLimit - current)
  const portfolioRemaining = creatingNewSubject && currentTotal !== undefined
    ? Math.max(0, MAX_PORTFOLIO_SUBJECTS - currentTotal)
    : activeRemaining

  return Object.freeze({
    allowed: true,
    reason: 'within_quota',
    effectiveTier: plan.tier,
    currentActiveSubjects: current,
    ...(currentTotal !== undefined ? { currentTotalSubjects: currentTotal } : {}),
    tierSubjectLimit: plan.maxActiveSubjects,
    effectivePortfolioSubjectCeiling: plan.effectivePortfolioSubjectCeiling,
    remainingSubjects: Math.min(activeRemaining, portfolioRemaining),
    upgradeRequired: false,
  })
}

export type DailyTutorTurnQuotaReason =
  | 'within_quota'
  | 'daily_tutor_turn_limit_reached'
  | 'invalid_quota_input'

export interface DailyTutorTurnQuotaResult {
  readonly allowed: boolean
  readonly reason: DailyTutorTurnQuotaReason
  readonly effectiveTier: M3BillingPlanTier
  readonly turnsUsedToday: number
  readonly dailyLimit: number
  readonly remainingTurns: number
  readonly upgradeRequired: boolean
}

export function evaluateDailyTutorTurnQuota(input: {
  readonly entitlement: M3BillingEntitlementSnapshot
  readonly turnsUsedToday: number
}): DailyTutorTurnQuotaResult {
  const plan = resolveCanonicalPlanFromEntitlement(input?.entitlement)

  if (
    !input
    || typeof input.turnsUsedToday !== 'number'
    || !Number.isSafeInteger(input.turnsUsedToday)
    || input.turnsUsedToday < 0
  ) {
    return Object.freeze({
      allowed: false,
      reason: 'invalid_quota_input',
      effectiveTier: plan.tier,
      turnsUsedToday: 0,
      dailyLimit: plan.dailyHostedTutorTurns,
      remainingTurns: 0,
      upgradeRequired: false,
    })
  }

  const used = input.turnsUsedToday
  if (used >= plan.dailyHostedTutorTurns) {
    return Object.freeze({
      allowed: false,
      reason: 'daily_tutor_turn_limit_reached',
      effectiveTier: plan.tier,
      turnsUsedToday: used,
      dailyLimit: plan.dailyHostedTutorTurns,
      remainingTurns: 0,
      upgradeRequired: plan.tier !== 'studio',
    })
  }

  return Object.freeze({
    allowed: true,
    reason: 'within_quota',
    effectiveTier: plan.tier,
    turnsUsedToday: used,
    dailyLimit: plan.dailyHostedTutorTurns,
    remainingTurns: plan.dailyHostedTutorTurns - used,
    upgradeRequired: false,
  })
}

export type HarnessLaneAccessReason =
  | 'lane_allowed'
  | 'harness_pro_required'
  | 'unknown_harness_lane'

export interface HarnessLaneAccessResult {
  readonly allowed: boolean
  readonly reason: HarnessLaneAccessReason
  readonly effectiveTier: M3BillingPlanTier
  readonly lane: BuddsHarnessLane | null
  readonly requiredTier: M3BillingPaidPlanTier | null
  readonly zeroBuddsLlmCost: boolean
}

export function evaluateHarnessLaneAccess(input: {
  readonly entitlement: M3BillingEntitlementSnapshot
  readonly lane: BuddsHarnessLane | string
}): HarnessLaneAccessResult {
  const plan = resolveCanonicalPlanFromEntitlement(input?.entitlement)

  if (!input || !isM3BillingHarnessLane(input.lane)) {
    return Object.freeze({
      allowed: false,
      reason: 'unknown_harness_lane',
      effectiveTier: plan.tier,
      lane: null,
      requiredTier: null,
      zeroBuddsLlmCost: false,
    })
  }

  const lane = input.lane
  const allowed = plan.allowedHarnessLanes.includes(lane)

  if (!allowed) {
    return Object.freeze({
      allowed: false,
      reason: 'harness_pro_required',
      effectiveTier: plan.tier,
      lane,
      requiredTier: 'harness_pro',
      zeroBuddsLlmCost: lane !== 'web_open_weight',
    })
  }

  return Object.freeze({
    allowed: true,
    reason: 'lane_allowed',
    effectiveTier: plan.tier,
    lane,
    requiredTier: null,
    zeroBuddsLlmCost: lane !== 'web_open_weight',
  })
}

export type StudioCapabilityAccessReason =
  | 'capability_allowed'
  | 'studio_tier_required'
  | 'unknown_studio_capability'

export interface StudioCapabilityAccessResult {
  readonly allowed: boolean
  readonly reason: StudioCapabilityAccessReason
  readonly effectiveTier: M3BillingPlanTier
  readonly capability: M3BillingStudioCapability | null
  readonly requiredTier: 'studio' | null
}

export function evaluateStudioCapabilityAccess(input: {
  readonly entitlement: M3BillingEntitlementSnapshot
  readonly capability: M3BillingStudioCapability | string
}): StudioCapabilityAccessResult {
  const plan = resolveCanonicalPlanFromEntitlement(input?.entitlement)

  if (!input || !isM3BillingStudioCapability(input.capability)) {
    return Object.freeze({
      allowed: false,
      reason: 'unknown_studio_capability',
      effectiveTier: plan.tier,
      capability: null,
      requiredTier: null,
    })
  }

  const capability = input.capability
  const allowed = capability === 'managed_frontier_reasoning'
    ? plan.managedFrontierReasoningAllowed
    : capability === 'audio_overviews'
      ? plan.audioOverviewsAllowed
      : plan.oralDefensePacksAllowed

  if (!allowed) {
    return Object.freeze({
      allowed: false,
      reason: 'studio_tier_required',
      effectiveTier: plan.tier,
      capability,
      requiredTier: 'studio',
    })
  }

  return Object.freeze({
    allowed: true,
    reason: 'capability_allowed',
    effectiveTier: plan.tier,
    capability,
    requiredTier: null,
  })
}
