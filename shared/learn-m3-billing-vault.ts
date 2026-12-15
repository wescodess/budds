import { z } from 'zod'
import {
  m3BillingNormalizedWebhookEventSchema,
  m3BillingProviderSchema,
} from './learn-m3-billing'

/**
 * Pure Milestone M3 Billing Vault & Internal Bridge Contract
 * (`learn-v2.m3-billing.v1`).
 *
 * ZERO Convex, Nitro, or Node runtime imports so this contract is shared
 * identically across Convex V8 queries/mutations/HTTP actions, Nitro edge
 * routes, and unit/integration tests.
 */

export const M3_BILLING_BRIDGE_PATH = '/learn-m3/billing/bridge' as const

export const M3_BILLING_DEFAULT_SUCCESS_PATH = '/app/settings/billing?checkout=success' as const
export const M3_BILLING_DEFAULT_CANCEL_PATH = '/pricing?checkout=cancelled' as const
export const M3_BILLING_DEFAULT_PORTAL_RETURN_PATH = '/app/settings/billing' as const

export const M3_BILLING_BRIDGE_MAX_REQUEST_BYTES = 65_536 as const
export const M3_BILLING_BRIDGE_MAX_NESTING_DEPTH = 8 as const
export const M3_BILLING_ROUTE_MAX_REQUEST_BYTES = 16_384 as const
export const M3_BILLING_ROUTE_MAX_NESTING_DEPTH = 6 as const

export const M3_BILLING_WEBHOOK_OUTCOMES = Object.freeze([
  'applied',
  'ignored_stale',
  'ignored_unmatched',
] as const)

export type M3BillingWebhookOutcome = typeof M3_BILLING_WEBHOOK_OUTCOMES[number]

export const M3_BILLING_CONVEX_USER_ID_RE = /^[A-Za-z0-9_;:-]{3,128}$/u
export const M3_BILLING_OPAQUE_PROVIDER_ID_RE = /^[A-Za-z0-9_.-]{4,256}$/u
export const M3_BILLING_STRIPE_CUSTOMER_ID_RE = /^cus_[A-Za-z0-9_]{4,128}$/u
export const M3_BILLING_WEBHOOK_PAYLOAD_DIGEST_RE = /^[0-9a-f]{64}$/u

export const m3BillingWebhookOutcomeSchema = z.enum(M3_BILLING_WEBHOOK_OUTCOMES)

export const m3BillingBridgePayloadSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('get_customer_for_checkout'),
    userId: z.string().regex(M3_BILLING_CONVEX_USER_ID_RE, 'Invalid userId'),
    provider: m3BillingProviderSchema,
  }).strict(),
  z.object({
    operation: z.literal('record_customer'),
    userId: z.string().regex(M3_BILLING_CONVEX_USER_ID_RE, 'Invalid userId'),
    provider: m3BillingProviderSchema,
    providerCustomerId: z.string().regex(M3_BILLING_OPAQUE_PROVIDER_ID_RE, 'Invalid providerCustomerId'),
  }).strict(),
  z.object({
    operation: z.literal('apply_webhook_event'),
    payloadDigest: z.string().regex(M3_BILLING_WEBHOOK_PAYLOAD_DIGEST_RE, 'Invalid payloadDigest'),
    event: m3BillingNormalizedWebhookEventSchema,
  }).strict(),
])

export type M3BillingBridgePayload = z.infer<typeof m3BillingBridgePayloadSchema>
