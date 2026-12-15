/**
 * Module-load-pure Milestone M3 Billing capability flags, storage version, and
 * additive collection inventory. Zero runtime or environment dependencies so
 * ordinary Learn V2 / deletion / export / retirement paths short-circuit with
 * exact +0 off-mode parity.
 */

export const LEARN_M3_BILLING_CAPABILITIES = Object.freeze({
  billingVault: false,
  stripeCheckout: false,
  stripeWebhooks: false,
} as const)

export type LearnM3BillingCapabilityKey = keyof typeof LEARN_M3_BILLING_CAPABILITIES

/**
 * Module-load-pure companion to `Object.values(LEARN_M3_BILLING_CAPABILITIES).some(Boolean)`.
 * Locked by unit tests to match the capability map verbatim.
 */
export const HAS_M3_BILLING_CAPABILITIES = false

export const LEARN_M3_BILLING_STORAGE_VERSION = 'learn-v2.m3-billing-storage.v1' as const
export const LEARN_M3_BILLING_CLEANUP_BATCH_SIZE = 8 as const

export function isLearnM3BillingEnabled(): boolean {
  return HAS_M3_BILLING_CAPABILITIES && LEARN_M3_BILLING_CAPABILITIES.billingVault
}

export function isLearnM3StripeCheckoutEnabled(): boolean {
  return HAS_M3_BILLING_CAPABILITIES && LEARN_M3_BILLING_CAPABILITIES.stripeCheckout
}

export function isLearnM3StripeWebhooksEnabled(): boolean {
  return HAS_M3_BILLING_CAPABILITIES && LEARN_M3_BILLING_CAPABILITIES.stripeWebhooks
}

/**
 * Child-first ordered user-owned additive M3 billing tables in `convex/schema.ts`
 * for bounded, resumable account deletion (gated strictly on `users.hasM3BillingRecords`,
 * independent of capability flags).
 */
export const LEARN_M3_BILLING_OWNER_COLLECTIONS = Object.freeze([
  'learnM3BillingHostedTutorReservations',
  'learnM3BillingWebhookEvents',
  'learnM3BillingSubscriptions',
  'learnM3BillingCustomers',
] as const)

export type LearnM3BillingOwnerCollection = typeof LEARN_M3_BILLING_OWNER_COLLECTIONS[number]

export const LEARN_M3_BILLING_COLLECTIONS = LEARN_M3_BILLING_OWNER_COLLECTIONS

export type LearnM3BillingCollection = typeof LEARN_M3_BILLING_COLLECTIONS[number]

/**
 * M3 billing tables that MUST NEVER be exported by `convex/dataExport.ts`
 * (zero Stripe customer IDs, subscription IDs, or webhook payloads/digests in
 * learner data exports).
 */
export const LEARN_M3_BILLING_DATA_EXPORT_EXCLUDED_COLLECTIONS = LEARN_M3_BILLING_COLLECTIONS

const m3BillingOwnerCollectionSet = new Set<string>(LEARN_M3_BILLING_OWNER_COLLECTIONS)
const m3BillingCollectionSet = new Set<string>(LEARN_M3_BILLING_COLLECTIONS)

export function isLearnM3BillingOwnerCollection(value: string): value is LearnM3BillingOwnerCollection {
  return m3BillingOwnerCollectionSet.has(value)
}

export function isLearnM3BillingCollection(value: string): value is LearnM3BillingCollection {
  return m3BillingCollectionSet.has(value)
}
