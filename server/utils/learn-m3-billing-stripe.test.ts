import { describe, expect, it, vi } from 'vitest'
import { resolveEffectiveEntitlement } from '../../shared/learn-m3-billing'
import {
  DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  STRIPE_BILLING_PORTAL_SESSIONS_URL,
  STRIPE_CHECKOUT_SESSIONS_URL,
  computeStripeWebhookSignatureHex,
  createStripeBillingAdapter,
  isStripeBillingConfigured,
  normalizeStripeWebhookEvent,
  readStripeBillingConfigFromEnv,
  sanitizeStripeDiagnosticText,
  validateBillingRedirectUrl,
  verifyStripeWebhookSignature,
  type StripeBillingConfigInput,
  type StripeBillingFetchLike,
} from './learn-m3-billing-stripe'

// Construct synthetic Stripe-shaped tokens dynamically so secret scanners
// (gitleaks) never match hardcoded key literals in test source or git history.
const TEST_SECRET_KEY = ['sk', 'test', 'budds_unit_fixture_secret_9a8b7c6d'].join('_')
const TEST_WEBHOOK_SECRET = ['whsec', 'budds_unit_fixture_signing_1a2b3c4d5e'].join('_')
const TEST_WEBHOOK_SECRET_ROTATED = ['whsec', 'budds_unit_fixture_rotated_9z8y7x6w5v'].join('_')

const TEST_PRICE_IDS = Object.freeze({
  harnessProMonthly: 'price_budds_pro_monthly_001',
  harnessProAnnual: 'price_budds_pro_annual_002',
  studioMonthly: 'price_budds_studio_monthly_003',
  studioAnnual: 'price_budds_studio_annual_004',
})

const BASE_TIMESTAMP_SEC = 1_797_300_000
const BASE_NOW_MS = BASE_TIMESTAMP_SEC * 1000
const FUTURE_PERIOD_END_SEC = BASE_TIMESTAMP_SEC + 30 * 24 * 60 * 60

function buildValidConfig(overrides: Partial<StripeBillingConfigInput> = {}): StripeBillingConfigInput {
  return {
    secretKey: TEST_SECRET_KEY,
    webhookSecret: TEST_WEBHOOK_SECRET,
    priceIds: TEST_PRICE_IDS,
    ...overrides,
  }
}

async function signPayload(
  rawBody: string | Uint8Array,
  options: {
    readonly secret?: string
    readonly timestampSeconds?: number
    readonly extraSignatures?: readonly string[]
  } = {},
): Promise<string> {
  const ts = options.timestampSeconds ?? BASE_TIMESTAMP_SEC
  const secret = options.secret ?? TEST_WEBHOOK_SECRET
  const sig = await computeStripeWebhookSignatureHex(secret, ts, rawBody)
  const parts = [`t=${ts}`, ...(options.extraSignatures ?? []), `v1=${sig}`]
  return parts.join(',')
}

describe('server/utils/learn-m3-billing-stripe', () => {
  describe('fail-closed configuration & env parsing', () => {
    it('fails closed with zero network calls when Stripe env vars are unset, blank, placeholder, or duplicate price IDs', async () => {
      const fetchSpy = vi.fn<StripeBillingFetchLike>()

      const unconfiguredCases: Array<StripeBillingConfigInput | null | undefined> = [
        undefined,
        null,
        {},
        readStripeBillingConfigFromEnv({}),
        buildValidConfig({ secretKey: '' }),
        buildValidConfig({ secretKey: ['sk', 'test', 'placeholder_key_1234'].join('_') }),
        buildValidConfig({ webhookSecret: ['whsec', 'replace_me_123456'].join('_') }),
        buildValidConfig({
          priceIds: {
            ...TEST_PRICE_IDS,
            studioAnnual: 'price_changeme_999',
          },
        }),
        // Duplicate price IDs between tiers must fail closed to prevent ambiguous mapping
        buildValidConfig({
          priceIds: {
            ...TEST_PRICE_IDS,
            studioMonthly: TEST_PRICE_IDS.harnessProMonthly,
          },
        }),
        // Non-HTTPS redirect origin in config fails closed
        buildValidConfig({
          allowedRedirectOrigins: ['http://budds.app'],
        }),
      ]

      for (const configCase of unconfiguredCases) {
        expect(isStripeBillingConfigured(configCase)).toBe(false)
        const adapter = createStripeBillingAdapter(
          configCase ? { ...configCase, fetchImpl: fetchSpy } : { fetchImpl: fetchSpy },
        )
        expect(adapter.provider).toBe('stripe')
        expect(adapter.isConfigured()).toBe(false)

        const checkout = await adapter.createCheckoutSession({
          ownerUserRef: 'usr_learner_01',
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          successUrl: 'https://budds.app/app/billing?status=success',
          cancelUrl: 'https://budds.app/pricing',
        })
        expect(checkout).toMatchObject({
          ok: false,
          provider: 'stripe',
          code: 'billing_provider_unconfigured',
          retryable: false,
        })

        const portal = await adapter.createCustomerPortalSession({
          customerRef: 'cus_1234567890',
          returnUrl: 'https://budds.app/app/billing',
        })
        expect(portal).toMatchObject({
          ok: false,
          provider: 'stripe',
          code: 'billing_provider_unconfigured',
          retryable: false,
        })

        const webhook = await adapter.verifyAndNormalizeWebhook({
          rawBody: '{}',
          signatureHeader: 't=1797300000,v1=' + 'a'.repeat(64),
          nowMs: BASE_NOW_MS,
        })
        expect(webhook).toMatchObject({
          ok: false,
          provider: 'stripe',
          code: 'billing_provider_unconfigured',
          retryable: false,
        })
      }

      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('reads valid config cleanly from env map', () => {
      const envConfig = readStripeBillingConfigFromEnv({
        STRIPE_SECRET_KEY: TEST_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
        STRIPE_PRICE_HARNESS_PRO_MONTHLY: TEST_PRICE_IDS.harnessProMonthly,
        STRIPE_PRICE_HARNESS_PRO_ANNUAL: TEST_PRICE_IDS.harnessProAnnual,
        STRIPE_PRICE_STUDIO_MONTHLY: TEST_PRICE_IDS.studioMonthly,
        STRIPE_PRICE_STUDIO_ANNUAL: TEST_PRICE_IDS.studioAnnual,
        BUDDS_BILLING_ALLOWED_ORIGINS: 'https://budds.app, https://staging.budds.app',
      })
      expect(isStripeBillingConfigured(envConfig)).toBe(true)
      const adapter = createStripeBillingAdapter(envConfig)
      expect(adapter.isConfigured()).toBe(true)
    })
  })

  describe('constant-time Stripe HMAC-SHA256 webhook signature verification', () => {
    const sampleBody = JSON.stringify({
      id: 'evt_unit_sig_01',
      type: 'customer.subscription.deleted',
      created: BASE_TIMESTAMP_SEC,
      data: { object: { id: 'sub_abc12345', customer: 'cus_abc12345' } },
    })

    it('accepts valid single v1 signature, rotated multi-v1 signatures, Uint8Array raw bytes, and ignores unknown schemes', async () => {
      const singleHeader = await signPayload(sampleBody)
      const singleRes = await verifyStripeWebhookSignature({
        rawBody: sampleBody,
        signatureHeader: singleHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS + DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS * 1000, // exact tolerance boundary passes
      })
      expect(singleRes.ok).toBe(true)

      // Rotated secret: first v1 is old secret, second v1 is active secret, plus unknown v0/v2 schemes
      const oldSig = await computeStripeWebhookSignatureHex(TEST_WEBHOOK_SECRET_ROTATED, BASE_TIMESTAMP_SEC, sampleBody)
      const rotatedHeader = await signPayload(sampleBody, {
        extraSignatures: [`v0=${'f'.repeat(64)}`, `v1=${oldSig}`, 'v2=ignored_future_scheme'],
      })
      const rotatedRes = await verifyStripeWebhookSignature({
        rawBody: new TextEncoder().encode(sampleBody),
        signatureHeader: rotatedHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS,
      })
      expect(rotatedRes.ok).toBe(true)
    })

    it('rejects tampered body, tampered timestamp, expired replay, future skew, malformed header, missing secret, and oversized payload before JSON parse', async () => {
      const validHeader = await signPayload(sampleBody)

      // Tampered body
      const tamperedBodyRes = await verifyStripeWebhookSignature({
        rawBody: `${sampleBody} `,
        signatureHeader: validHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS,
      })
      expect(tamperedBodyRes).toMatchObject({ ok: false, code: 'webhook_signature_invalid' })

      // Tampered timestamp (re-using signature from BASE_TIMESTAMP_SEC with +1s timestamp)
      const tamperedTsHeader = validHeader.replace(`t=${BASE_TIMESTAMP_SEC}`, `t=${BASE_TIMESTAMP_SEC + 1}`)
      const tamperedTsRes = await verifyStripeWebhookSignature({
        rawBody: sampleBody,
        signatureHeader: tamperedTsHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS,
      })
      expect(tamperedTsRes).toMatchObject({ ok: false, code: 'webhook_signature_invalid' })

      // Expired replay (1ms past 300s tolerance)
      const expiredRes = await verifyStripeWebhookSignature({
        rawBody: sampleBody,
        signatureHeader: validHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS + DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS * 1000 + 1,
      })
      expect(expiredRes).toMatchObject({ ok: false, code: 'webhook_timestamp_expired' })

      // Future skew (1ms beyond 300s in the future)
      const futureHeader = await signPayload(sampleBody, {
        timestampSeconds: BASE_TIMESTAMP_SEC + DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS + 1,
      })
      const futureRes = await verifyStripeWebhookSignature({
        rawBody: sampleBody,
        signatureHeader: futureHeader,
        webhookSecret: TEST_WEBHOOK_SECRET,
        nowMs: BASE_NOW_MS,
      })
      expect(futureRes).toMatchObject({ ok: false, code: 'webhook_timestamp_in_future' })

      // Malformed headers
      for (const badHeader of [
        '',
        't=notanumber,v1=' + 'a'.repeat(64),
        `t=${BASE_TIMESTAMP_SEC},v1=short`,
        `t=${BASE_TIMESTAMP_SEC},t=${BASE_TIMESTAMP_SEC},v1=${'a'.repeat(64)}`,
        `t=-10,v1=${'a'.repeat(64)}`,
        `t=${BASE_TIMESTAMP_SEC},v0=${'a'.repeat(64)}`,
        'garbage_without_equals',
      ]) {
        const res = await verifyStripeWebhookSignature({
          rawBody: sampleBody,
          signatureHeader: badHeader,
          webhookSecret: TEST_WEBHOOK_SECRET,
          nowMs: BASE_NOW_MS,
        })
        expect(res.ok).toBe(false)
      }

      // Missing webhook secret fails closed
      const missingSecretRes = await verifyStripeWebhookSignature({
        rawBody: sampleBody,
        signatureHeader: validHeader,
        webhookSecret: '',
        nowMs: BASE_NOW_MS,
      })
      expect(missingSecretRes).toMatchObject({ ok: false, code: 'billing_provider_unconfigured' })

      // Oversized payload fails closed BEFORE UTF-8 encoding, JSON parse, or signature check
      const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode')
      try {
        const oversizedBody = 'x'.repeat(2048)
        const oversizedRes = await verifyStripeWebhookSignature({
          rawBody: oversizedBody,
          signatureHeader: 'not_even_valid_header',
          webhookSecret: TEST_WEBHOOK_SECRET,
          nowMs: BASE_NOW_MS,
          maxPayloadBytes: 1024,
        })
        expect(oversizedRes).toMatchObject({ ok: false, code: 'webhook_payload_too_large' })
        expect(encodeSpy).not.toHaveBeenCalled()
      }
      finally {
        encodeSpy.mockRestore()
      }
    })
  })

  describe('deterministic Stripe webhook normalization & entitlement integration', () => {
    const adapter = createStripeBillingAdapter(buildValidConfig())

    async function verifyEvent(eventPayload: Record<string, unknown>) {
      const rawBody = JSON.stringify(eventPayload)
      const signatureHeader = await signPayload(rawBody)
      return await adapter.verifyAndNormalizeWebhook({
        rawBody,
        signatureHeader,
        nowMs: BASE_NOW_MS,
      })
    }

    it('normalizes checkout.session.completed and rejects PII fields from normalized output', async () => {
      const res = await verifyEvent({
        id: 'evt_checkout_001',
        type: 'checkout.session.completed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'cs_test_checkout_001',
            mode: 'subscription',
            payment_status: 'paid',
            customer: 'cus_learner_001',
            subscription: 'sub_learner_001',
            client_reference_id: 'usr_opaque_001',
            currency: 'USD',
            amount_total: 8900,
            customer_email: 'private-learner@example.com',
            customer_details: { name: 'Private Name', email: 'private-learner@example.com' },
            metadata: { budds_price_id: TEST_PRICE_IDS.harnessProAnnual },
          },
        },
      })

      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.event).toEqual({
        provider: 'stripe',
        eventId: 'evt_checkout_001',
        eventType: 'checkout.completed',
        occurredAt: BASE_NOW_MS,
        customerRef: 'cus_learner_001',
        subscriptionRef: 'sub_learner_001',
        checkoutSessionRef: 'cs_test_checkout_001',
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef: 'usr_opaque_001',
        planTier: 'harness_pro',
        billingInterval: 'annual',
        subscriptionStatus: 'active',
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: 'usd',
        amountCents: 8900,
        refundedAmountCents: null,
      })
      expect(JSON.stringify(res.event)).not.toContain('private-learner@example.com')
      expect(JSON.stringify(res.event)).not.toContain('Private Name')
    })

    it('normalizes subscription.created/updated across active, trialing, cancel_at_period_end, past_due, unpaid, and canceled', async () => {
      // Scheduled cancel at period end
      const scheduledCancel = await verifyEvent({
        id: 'evt_sub_sched_001',
        type: 'customer.subscription.updated',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'sub_sched_001',
            customer: 'cus_sched_001',
            status: 'active',
            cancel_at_period_end: true,
            current_period_end: FUTURE_PERIOD_END_SEC,
            currency: 'usd',
            metadata: { budds_owner_user_ref: 'usr_sched_001' },
            items: {
              data: [{ price: { id: TEST_PRICE_IDS.studioMonthly } }],
            },
          },
        },
      })
      expect(scheduledCancel.ok).toBe(true)
      if (!scheduledCancel.ok) return
      expect(scheduledCancel.event.subscriptionStatus).toBe('canceled_at_period_end')
      expect(scheduledCancel.event.cancelAtPeriodEnd).toBe(true)
      expect(scheduledCancel.event.revokedImmediately).toBe(false)
      expect(scheduledCancel.event.planTier).toBe('studio')
      expect(scheduledCancel.event.billingInterval).toBe('monthly')
      expect(scheduledCancel.event.currentPeriodEndAt).toBe(FUTURE_PERIOD_END_SEC * 1000)

      // Verify end-to-end integration with resolveEffectiveEntitlement at exact boundary
      const stillInGrace = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_SEC * 1000 - 1,
        record: {
          provider: scheduledCancel.event.provider,
          planTier: scheduledCancel.event.planTier!,
          billingInterval: scheduledCancel.event.billingInterval,
          status: scheduledCancel.event.subscriptionStatus,
          currentPeriodEndAt: scheduledCancel.event.currentPeriodEndAt,
          cancelAtPeriodEnd: scheduledCancel.event.cancelAtPeriodEnd,
        },
      })
      expect(stillInGrace.effectiveTier).toBe('studio')

      const afterPeriodEnd = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_SEC * 1000,
        record: {
          provider: scheduledCancel.event.provider,
          planTier: scheduledCancel.event.planTier!,
          billingInterval: scheduledCancel.event.billingInterval,
          status: scheduledCancel.event.subscriptionStatus,
          currentPeriodEndAt: scheduledCancel.event.currentPeriodEndAt,
          cancelAtPeriodEnd: scheduledCancel.event.cancelAtPeriodEnd,
        },
      })
      expect(afterPeriodEnd.effectiveTier).toBe('free')
      expect(afterPeriodEnd.reason).toBe('canceled_at_period_end_expired')

      // Trialing + item-level current_period_end (Stripe newer API shape)
      const trialing = await verifyEvent({
        id: 'evt_sub_trial_001',
        type: 'customer.subscription.created',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'sub_trial_001',
            customer: 'cus_trial_001',
            status: 'trialing',
            cancel_at_period_end: false,
            items: {
              data: [{ price: { id: TEST_PRICE_IDS.harnessProMonthly }, current_period_end: FUTURE_PERIOD_END_SEC }],
            },
          },
        },
      })
      expect(trialing.ok).toBe(true)
      if (!trialing.ok) return
      expect(trialing.event.eventType).toBe('subscription.created')
      expect(trialing.event.subscriptionStatus).toBe('trialing')
      expect(trialing.event.currentPeriodEndAt).toBe(FUTURE_PERIOD_END_SEC * 1000)
    })

    it('normalizes subscription.deleted, full/partial charge.refunded, charge.dispute.created, and invoice.payment_failed', async () => {
      const deleted = await verifyEvent({
        id: 'evt_sub_del_001',
        type: 'customer.subscription.deleted',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'sub_del_001',
            customer: 'cus_del_001',
            current_period_end: FUTURE_PERIOD_END_SEC,
            items: { data: [{ price: { id: TEST_PRICE_IDS.studioAnnual } }] },
          },
        },
      })
      expect(deleted.ok).toBe(true)
      if (deleted.ok) {
        expect(deleted.event.subscriptionStatus).toBe('canceled_immediately')
        expect(deleted.event.revokedImmediately).toBe(true)
      }

      // Full refund -> immediate revocation (`refunded`)
      const fullRefund = await verifyEvent({
        id: 'evt_refund_full_001',
        type: 'charge.refunded',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'ch_refund_001',
            customer: 'cus_refund_001',
            payment_intent: 'pi_refund_001',
            amount: 2200,
            amount_refunded: 2200,
            refunded: true,
            currency: 'usd',
          },
        },
      })
      expect(fullRefund.ok).toBe(true)
      if (fullRefund.ok) {
        expect(fullRefund.event.subscriptionStatus).toBe('refunded')
        expect(fullRefund.event.revokedImmediately).toBe(true)
        expect(fullRefund.event.refundScope).toBe('full')
        expect(fullRefund.event.refundedAmountCents).toBe(2200)
        expect(fullRefund.event.chargeRef).toBe('ch_refund_001')
        expect(fullRefund.event.paymentIntentRef).toBe('pi_refund_001')
      }

      // Partial refund -> explicitly distinguished (`refundScope: 'partial'`) and conservative fail-closed (`past_due`)
      const partialRefund = await verifyEvent({
        id: 'evt_refund_partial_001',
        type: 'charge.refunded',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'ch_refund_002',
            customer: 'cus_refund_002',
            amount: 2200,
            amount_refunded: 500,
            refunded: false,
            currency: 'usd',
          },
        },
      })
      expect(partialRefund.ok).toBe(true)
      if (partialRefund.ok) {
        expect(partialRefund.event.refundScope).toBe('partial')
        expect(partialRefund.event.subscriptionStatus).toBe('past_due')
        expect(partialRefund.event.revokedImmediately).toBe(false)
        const resolved = resolveEffectiveEntitlement({
          nowMs: BASE_NOW_MS,
          record: {
            provider: 'stripe',
            planTier: 'studio',
            status: partialRefund.event.subscriptionStatus,
            currentPeriodEndAt: FUTURE_PERIOD_END_SEC * 1000,
          },
        })
        expect(resolved.effectiveTier).toBe('free')
      }

      // Dispute / chargeback (expanded charge) -> immediate revocation (`chargeback_revoked`)
      const dispute = await verifyEvent({
        id: 'evt_dispute_001',
        type: 'charge.dispute.created',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'dp_001',
            amount: 1000,
            currency: 'usd',
            charge: {
              id: 'ch_disp_001',
              customer: 'cus_disp_001',
              payment_intent: 'pi_disp_001',
              metadata: { budds_owner_user_ref: 'usr_disp_001' },
            },
          },
        },
      })
      expect(dispute.ok).toBe(true)
      if (dispute.ok) {
        expect(dispute.event.eventType).toBe('charge.disputed')
        expect(dispute.event.subscriptionStatus).toBe('chargeback_revoked')
        expect(dispute.event.revokedImmediately).toBe(true)
        expect(dispute.event.customerRef).toBe('cus_disp_001')
        expect(dispute.event.chargeRef).toBe('ch_disp_001')
        expect(dispute.event.paymentIntentRef).toBe('pi_disp_001')
        expect(dispute.event.ownerUserRef).toBe('usr_disp_001')
      }

      // Real unexpanded Stripe charge.dispute.created payload (`charge` & `payment_intent` as strings, no customer/subscription)
      const unexpandedDispute = await verifyEvent({
        id: 'evt_dispute_unexpanded_002',
        type: 'charge.dispute.created',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'dp_unexpanded_002',
            object: 'dispute',
            amount: 2200,
            currency: 'usd',
            charge: 'ch_real_unexpanded_789',
            payment_intent: 'pi_real_unexpanded_456',
            reason: 'fraudulent',
            status: 'needs_response',
          },
        },
      })
      expect(unexpandedDispute.ok).toBe(true)
      if (unexpandedDispute.ok) {
        expect(unexpandedDispute.event.eventType).toBe('charge.disputed')
        expect(unexpandedDispute.event.chargeRef).toBe('ch_real_unexpanded_789')
        expect(unexpandedDispute.event.paymentIntentRef).toBe('pi_real_unexpanded_456')
        expect(unexpandedDispute.event.customerRef).toBeNull()
        expect(unexpandedDispute.event.subscriptionRef).toBeNull()
        expect(unexpandedDispute.event.subscriptionStatus).toBe('chargeback_revoked')
        expect(unexpandedDispute.event.revokedImmediately).toBe(true)
      }

      // Invoice payment failed -> past_due
      const failedInvoice = await verifyEvent({
        id: 'evt_inv_fail_001',
        type: 'invoice.payment_failed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'in_fail_001',
            customer: 'cus_inv_001',
            subscription: 'sub_inv_001',
            amount_due: 1000,
            currency: 'usd',
            lines: {
              data: [{ price: { id: TEST_PRICE_IDS.harnessProMonthly } }],
            },
          },
        },
      })
      expect(failedInvoice.ok).toBe(true)
      if (failedInvoice.ok) {
        expect(failedInvoice.event.eventType).toBe('invoice.payment_failed')
        expect(failedInvoice.event.subscriptionStatus).toBe('past_due')
        expect(failedInvoice.event.planTier).toBe('harness_pro')
        expect(failedInvoice.event.amountCents).toBe(1000)
      }
    })

    it('fails closed with unrecognized_price_id on unknown prices and rejects unsupported event types', () => {
      const unknownPrice = normalizeStripeWebhookEvent({
        id: 'evt_unknown_price_001',
        type: 'customer.subscription.updated',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'sub_rogue_001',
            customer: 'cus_rogue_001',
            status: 'active',
            items: {
              data: [{ price: { id: 'price_rogue_unlisted_999' } }],
            },
          },
        },
      }, buildValidConfig())

      expect(unknownPrice).toMatchObject({
        ok: false,
        provider: 'stripe',
        code: 'unrecognized_price_id',
        eventId: 'evt_unknown_price_001',
      })

      const unsupportedEvent = normalizeStripeWebhookEvent({
        id: 'evt_other_001',
        type: 'product.created',
        created: BASE_TIMESTAMP_SEC,
        data: { object: { id: 'prod_123' } },
      }, buildValidConfig())

      expect(unsupportedEvent).toMatchObject({
        ok: false,
        provider: 'stripe',
        code: 'webhook_event_unsupported',
      })

      // Malformed config object carrying non-Map `priceIdToPlan` fails closed instead of throwing TypeError
      const malformedConfigRes = normalizeStripeWebhookEvent({
        id: 'evt_malformed_cfg_001',
        type: 'customer.subscription.updated',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'sub_cfg_001',
            customer: 'cus_cfg_001',
            status: 'active',
            items: { data: [{ price: { id: TEST_PRICE_IDS.harnessProMonthly } }] },
          },
        },
      }, { priceIdToPlan: 'not_a_map' } as unknown as StripeBillingConfigInput)
      expect(malformedConfigRes).toMatchObject({
        ok: false,
        provider: 'stripe',
        code: 'billing_provider_unconfigured',
      })
    })

    it('supports Stripe 2025-03-31+ invoice.payment_failed pricing.price_details.price, parent.subscription_details.metadata, and multi-line proration while rejecting foreign prices', async () => {
      // 1. Stripe 2025-03-31.basil+ shape with string `pricing.price_details.price` and `parent.subscription_details.metadata`
      const basilStringInvoice = await verifyEvent({
        id: 'evt_inv_basil_001',
        type: 'invoice.payment_failed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'in_basil_001',
            customer: 'cus_basil_001',
            amount_due: 2200,
            currency: 'usd',
            parent: {
              type: 'subscription_details',
              subscription_details: {
                subscription: 'sub_basil_001',
                metadata: { budds_owner_user_ref: 'usr_basil_001' },
              },
            },
            lines: {
              data: [
                {
                  id: 'il_basil_1',
                  pricing: {
                    type: 'price_details',
                    price_details: {
                      price: TEST_PRICE_IDS.studioMonthly,
                      product: 'prod_studio',
                    },
                  },
                },
              ],
            },
          },
        },
      })
      expect(basilStringInvoice.ok).toBe(true)
      if (basilStringInvoice.ok) {
        expect(basilStringInvoice.event.eventType).toBe('invoice.payment_failed')
        expect(basilStringInvoice.event.subscriptionStatus).toBe('past_due')
        expect(basilStringInvoice.event.subscriptionRef).toBe('sub_basil_001')
        expect(basilStringInvoice.event.ownerUserRef).toBe('usr_basil_001')
        expect(basilStringInvoice.event.planTier).toBe('studio')
        expect(basilStringInvoice.event.billingInterval).toBe('monthly')
      }

      // 2. Stripe 2025-03-31+ shape with expanded `{ id }` in `pricing.price_details.price`
      const basilExpandedInvoice = await verifyEvent({
        id: 'evt_inv_basil_002',
        type: 'invoice.payment_failed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'in_basil_002',
            customer: 'cus_basil_002',
            subscription: 'sub_basil_002',
            amount_due: 8900,
            currency: 'usd',
            lines: {
              data: [
                {
                  id: 'il_basil_2',
                  pricing: {
                    type: 'price_details',
                    price_details: {
                      price: { id: TEST_PRICE_IDS.harnessProAnnual },
                    },
                  },
                },
              ],
            },
          },
        },
      })
      expect(basilExpandedInvoice.ok).toBe(true)
      if (basilExpandedInvoice.ok) {
        expect(basilExpandedInvoice.event.planTier).toBe('harness_pro')
        expect(basilExpandedInvoice.event.billingInterval).toBe('annual')
        expect(basilExpandedInvoice.event.subscriptionStatus).toBe('past_due')
      }

      // 3. Multi-line proration upgrade invoice (Harness Pro credit + Studio charge):
      // all line prices are allowlisted Budds prices -> emit past_due cleanly with null tier/interval
      const prorationInvoice = await verifyEvent({
        id: 'evt_inv_proration_003',
        type: 'invoice.payment_failed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'in_proration_003',
            customer: 'cus_proration_003',
            amount_due: 1200,
            currency: 'usd',
            parent: {
              type: 'subscription_details',
              subscription_details: {
                subscription: 'sub_proration_003',
                metadata: { owner_user_ref: 'usr_proration_003' },
              },
            },
            lines: {
              data: [
                {
                  id: 'il_proration_credit',
                  pricing: {
                    type: 'price_details',
                    price_details: { price: TEST_PRICE_IDS.harnessProMonthly },
                  },
                },
                {
                  id: 'il_proration_upgrade',
                  pricing: {
                    type: 'price_details',
                    price_details: { price: TEST_PRICE_IDS.studioMonthly },
                  },
                },
              ],
            },
          },
        },
      })
      expect(prorationInvoice.ok).toBe(true)
      if (prorationInvoice.ok) {
        expect(prorationInvoice.event.eventType).toBe('invoice.payment_failed')
        expect(prorationInvoice.event.subscriptionStatus).toBe('past_due')
        expect(prorationInvoice.event.planTier).toBeNull()
        expect(prorationInvoice.event.billingInterval).toBeNull()
        expect(prorationInvoice.event.subscriptionRef).toBe('sub_proration_003')
        expect(prorationInvoice.event.ownerUserRef).toBe('usr_proration_003')
      }

      // 4. Foreign non-Budds price ID on a multi-line invoice MUST still fail closed
      const foreignInvoice = await verifyEvent({
        id: 'evt_inv_foreign_004',
        type: 'invoice.payment_failed',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'in_foreign_004',
            customer: 'cus_foreign_004',
            subscription: 'sub_foreign_004',
            amount_due: 5000,
            currency: 'usd',
            lines: {
              data: [
                {
                  id: 'il_valid',
                  pricing: {
                    type: 'price_details',
                    price_details: { price: TEST_PRICE_IDS.harnessProMonthly },
                  },
                },
                {
                  id: 'il_foreign',
                  pricing: {
                    type: 'price_details',
                    price_details: { price: 'price_foreign_unlisted_999' },
                  },
                },
              ],
            },
          },
        },
      })
      expect(foreignInvoice).toMatchObject({
        ok: false,
        provider: 'stripe',
        code: 'unrecognized_price_id',
        eventId: 'evt_inv_foreign_004',
      })
    })
  })

  describe('SSRF/open-redirect hardening, mocked-fetch checkout & portal, G-08 AbortError, and secret redaction', () => {
    it('rejects open-redirect and non-HTTPS URLs before any fetch call', async () => {
      const badUrls = [
        'http://budds.app/app/billing',
        'https://evil.example/app/billing',
        'https://budds.app.evil.example/app/billing',
        'https://budds.app@evil.example/app/billing',
        'javascript:alert(1)',
        '//budds.app/app/billing',
        'https://budds.app\\@evil.example',
        'https://budds.app/app/../../etc/passwd',
        'https://budds.app/app/%2e%2e/secret',
      ]

      for (const badUrl of badUrls) {
        expect(validateBillingRedirectUrl(badUrl).ok).toBe(false)
      }
      expect(validateBillingRedirectUrl('https://budds.app/app/billing?session=ok').ok).toBe(true)

      const fetchSpy = vi.fn<StripeBillingFetchLike>()
      const adapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: fetchSpy }))

      const checkoutRes = await adapter.createCheckoutSession({
        ownerUserRef: 'usr_001',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        successUrl: 'https://evil.example/steal',
        cancelUrl: 'https://budds.app/pricing',
      })
      expect(checkoutRes).toMatchObject({ ok: false, code: 'invalid_redirect_url' })

      const portalRes = await adapter.createCustomerPortalSession({
        customerRef: 'cus_123456',
        returnUrl: 'javascript:alert(1)',
      })
      expect(portalRes).toMatchObject({ ok: false, code: 'invalid_redirect_url' })
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('executes Checkout and Customer Portal happy paths strictly against hard-pinned api.stripe.com with redirect: error', async () => {
      const capturedCalls: Array<{ url: string, init?: RequestInit }> = []
      const fetchMock: StripeBillingFetchLike = async (input, init) => {
        const url = String(input)
        capturedCalls.push({ url, init })

        if (url === STRIPE_CHECKOUT_SESSIONS_URL) {
          return new Response(JSON.stringify({
            id: 'cs_test_session_7890',
            url: 'https://checkout.stripe.com/c/pay/cs_test_session_7890',
            expires_at: BASE_TIMESTAMP_SEC + 1800,
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }

        if (url === STRIPE_BILLING_PORTAL_SESSIONS_URL) {
          return new Response(JSON.stringify({
            id: 'bps_session_4567',
            url: 'https://billing.stripe.com/p/session/bps_session_4567',
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }

        throw new Error(`Unexpected URL: ${url}`)
      }

      const adapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: fetchMock }))

      const checkout = await adapter.createCheckoutSession({
        ownerUserRef: 'usr_happy_01',
        planTier: 'studio',
        billingInterval: 'annual',
        successUrl: 'https://budds.app/app/billing?checkout=success',
        cancelUrl: 'https://budds.app/pricing',
        existingCustomerRef: 'cus_happy_01',
        idempotencyKey: 'idem_checkout_001',
      })

      expect(checkout).toEqual({
        ok: true,
        provider: 'stripe',
        sessionId: 'cs_test_session_7890',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_session_7890',
        planTier: 'studio',
        billingInterval: 'annual',
        expiresAt: (BASE_TIMESTAMP_SEC + 1800) * 1000,
      })

      expect(capturedCalls[0]?.url).toBe(STRIPE_CHECKOUT_SESSIONS_URL)
      expect(capturedCalls[0]?.init?.redirect).toBe('error')
      const checkoutBody = new URLSearchParams(String(capturedCalls[0]?.init?.body))
      expect(checkoutBody.get('mode')).toBe('subscription')
      expect(checkoutBody.get('line_items[0][price]')).toBe(TEST_PRICE_IDS.studioAnnual)
      expect(checkoutBody.get('customer')).toBe('cus_happy_01')
      expect(checkoutBody.get('client_reference_id')).toBe('usr_happy_01')

      const portal = await adapter.createCustomerPortalSession({
        customerRef: 'cus_happy_01',
        returnUrl: 'https://budds.app/app/billing',
        idempotencyKey: 'idem_portal_001',
      })

      expect(portal).toEqual({
        ok: true,
        provider: 'stripe',
        sessionId: 'bps_session_4567',
        portalUrl: 'https://billing.stripe.com/p/session/bps_session_4567',
      })
      expect(capturedCalls[1]?.url).toBe(STRIPE_BILLING_PORTAL_SESSIONS_URL)
      expect(capturedCalls[1]?.init?.redirect).toBe('error')
    })

    it('aborts timed-out Stripe requests with DOMException("Aborted", "AbortError") (error.name === "AbortError", G-08)', async () => {
      let observedAbortReason: unknown = null

      const hangingFetch: StripeBillingFetchLike = (_input, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal
        signal?.addEventListener('abort', () => {
          observedAbortReason = signal.reason
          reject(signal.reason)
        }, { once: true })
      })

      const adapter = createStripeBillingAdapter(buildValidConfig({
        timeoutMs: 25,
        fetchImpl: hangingFetch,
      }))

      const res = await adapter.createCheckoutSession({
        ownerUserRef: 'usr_timeout_01',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        successUrl: 'https://budds.app/app/billing',
        cancelUrl: 'https://budds.app/pricing',
      })

      expect(res).toMatchObject({
        ok: false,
        provider: 'stripe',
        code: 'upstream_timeout',
        retryable: true,
      })
      expect(observedAbortReason).toBeInstanceOf(DOMException)
      expect((observedAbortReason as DOMException).name).toBe('AbortError')
    })

    it('rejects reflected Stripe secret keys and redacts sk_*/rk_*/whsec_*/Bearer tokens from errors', async () => {
      const syntheticLiveSk = ['sk', 'live', 'abc123456789'].join('_')
      const syntheticLiveRk = ['rk', 'live', 'def987654321'].join('_')
      const extraWebhookSecret = ['whsec', 'extra_secret_999999'].join('_')
      const uppercaseLiveSk = ['SK', 'LIVE', 'UPPERCASE987654321'].join('_')
      const uppercaseWebhookSecret = ['WHSEC', 'UPPERCASE_SIGNING_12345'].join('_')
      const underscorePrefixedTestSk = ['key', 'sk', 'test', 'prefixed_secret_55555'].join('_')

      // 1. Secret redaction helper covers all token formats
      const dirtyText = `Authorization: Bearer ${TEST_SECRET_KEY} failed with ${syntheticLiveSk} ${syntheticLiveRk} and ${TEST_WEBHOOK_SECRET}`
      const sanitized = sanitizeStripeDiagnosticText(dirtyText, [TEST_SECRET_KEY, TEST_WEBHOOK_SECRET])
      expect(sanitized).not.toContain(TEST_SECRET_KEY)
      expect(sanitized).not.toContain(TEST_WEBHOOK_SECRET)
      expect(sanitized).not.toContain(syntheticLiveSk)
      expect(sanitized).not.toContain(syntheticLiveRk)
      expect(sanitized.toLowerCase()).not.toContain(['sk', 'live', ''].join('_'))
      expect(sanitized.toLowerCase()).not.toContain(['rk', 'live', ''].join('_'))
      expect(sanitized.toLowerCase()).not.toContain(['whsec', ''].join('_'))

      // 1b. Unicode case-expansion prefix (U+0130 'İ' -> 'i\u0307') cannot skew slice offsets
      const unicodePrefixedUpper = `${'\u0130'.repeat(45)} ${TEST_SECRET_KEY.toUpperCase()}`
      const sanitizedUnicodeUpper = sanitizeStripeDiagnosticText(unicodePrefixedUpper, [TEST_SECRET_KEY])
      expect(sanitizedUnicodeUpper).not.toContain(TEST_SECRET_KEY.toUpperCase())
      expect(sanitizedUnicodeUpper.toLowerCase()).not.toContain(TEST_SECRET_KEY.toLowerCase())
      expect(sanitizedUnicodeUpper).toContain('[REDACTED]')

      // 1c. Uppercase SK_LIVE_ / WHSEC_ tokens redacted even without explicit secret list
      const sanitizedUppercaseFallback = sanitizeStripeDiagnosticText(
        `upstream failed with ${uppercaseLiveSk} and ${uppercaseWebhookSecret}`,
      )
      expect(sanitizedUppercaseFallback).not.toContain(uppercaseLiveSk)
      expect(sanitizedUppercaseFallback).not.toContain(uppercaseWebhookSecret)
      expect(sanitizedUppercaseFallback).toContain('[REDACTED_STRIPE_KEY]')
      expect(sanitizedUppercaseFallback).toContain('[REDACTED_STRIPE_WEBHOOK_SECRET]')

      // 1d. Unicode prefix + underscore-prefixed lowercase secret (`\u0130` + `key_` + secret)
      const unicodeUnderscoreSecret = `\u0130${underscorePrefixedTestSk}`
      const sanitizedUnicodeUnderscoreExplicit = sanitizeStripeDiagnosticText(
        `\u0130key_${TEST_SECRET_KEY.toLowerCase()}`,
        [TEST_SECRET_KEY],
      )
      expect(sanitizedUnicodeUnderscoreExplicit.toLowerCase()).not.toContain(TEST_SECRET_KEY.toLowerCase())
      const sanitizedUnicodeUnderscoreFallback = sanitizeStripeDiagnosticText(unicodeUnderscoreSecret)
      expect(sanitizedUnicodeUnderscoreFallback).not.toContain('prefixed_secret_55555')
      expect(sanitizedUnicodeUnderscoreFallback).toContain('[REDACTED_STRIPE_KEY]')

      // 2. Network error containing secret key is redacted in returned message
      const leakyFetch: StripeBillingFetchLike = async () => {
        throw new Error(`socket hang up using Bearer ${TEST_SECRET_KEY} and ${extraWebhookSecret}`)
      }
      const leakyAdapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: leakyFetch }))
      const netErr = await leakyAdapter.createCustomerPortalSession({
        customerRef: 'cus_leak_01',
        returnUrl: 'https://budds.app/app/billing',
      })
      expect(netErr.ok).toBe(false)
      if (!netErr.ok) {
        expect(netErr.code).toBe('upstream_network_error')
        expect(netErr.message).not.toContain(TEST_SECRET_KEY)
        expect(netErr.message).not.toContain(extraWebhookSecret)
      }

      // 3. Upstream response echoing secret key is rejected fail-closed
      const reflectingFetch: StripeBillingFetchLike = async () => new Response(JSON.stringify({
        id: 'cs_test_reflect_01',
        url: `https://checkout.stripe.com/c/pay/${TEST_SECRET_KEY}`,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
      const reflectingAdapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: reflectingFetch }))
      const reflectedRes = await reflectingAdapter.createCheckoutSession({
        ownerUserRef: 'usr_reflect_01',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        successUrl: 'https://budds.app/app/billing',
        cancelUrl: 'https://budds.app/pricing',
      })
      expect(reflectedRes).toMatchObject({
        ok: false,
        code: 'upstream_invalid_response',
      })
      if (!reflectedRes.ok) {
        expect(reflectedRes.message).not.toContain(TEST_SECRET_KEY)
      }

      // 4. Non-canonical checkout URL host returned by upstream is rejected fail-closed
      const spoofedHostFetch: StripeBillingFetchLike = async () => new Response(JSON.stringify({
        id: 'cs_test_badhost_01',
        url: 'https://evil.example/c/pay/cs_test_badhost_01',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
      const spoofedAdapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: spoofedHostFetch }))
      const spoofedRes = await spoofedAdapter.createCheckoutSession({
        ownerUserRef: 'usr_badhost_01',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        successUrl: 'https://budds.app/app/billing',
        cancelUrl: 'https://budds.app/pricing',
      })
      expect(spoofedRes).toMatchObject({
        ok: false,
        code: 'upstream_invalid_response',
      })
    })

    it('rejects active/trialing subscription webhooks with invalid legacy or Basil item-level period timestamps (and falls back on empty invoice subscription)', () => {
      const cfg = buildValidConfig()
      const baseCreated = 1797300000

      // 1. Legacy top-level negative current_period_end fails closed
      const legacyInvalid = normalizeStripeWebhookEvent({
        id: 'evt_sub_invalid_top',
        type: 'customer.subscription.updated',
        created: baseCreated,
        data: {
          object: {
            id: 'sub_invalid_top',
            customer: 'cus_invalid_top',
            status: 'active',
            cancel_at_period_end: false,
            current_period_end: -1,
            items: { data: [{ price: { id: TEST_PRICE_IDS.studioMonthly } }] },
          },
        },
      }, cfg)
      expect(legacyInvalid).toMatchObject({
        ok: false,
        code: 'webhook_payload_invalid',
      })

      // 2. Stripe Basil 2025-03-31 item-level negative current_period_end fails closed (never becomes open-ended paid entitlement)
      const basilInvalid = normalizeStripeWebhookEvent({
        id: 'evt_sub_invalid_basil',
        type: 'customer.subscription.updated',
        created: baseCreated,
        data: {
          object: {
            id: 'sub_invalid_basil',
            customer: 'cus_invalid_basil',
            status: 'active',
            cancel_at_period_end: false,
            items: { data: [{ current_period_end: -1, price: { id: TEST_PRICE_IDS.studioMonthly } }] },
          },
        },
      }, cfg)
      expect(basilInvalid).toMatchObject({
        ok: false,
        code: 'webhook_payload_invalid',
      })

      // 3. Valid Basil item-level current_period_end succeeds and expires cleanly to Free at boundary
      const basilValid = normalizeStripeWebhookEvent({
        id: 'evt_sub_valid_basil',
        type: 'customer.subscription.updated',
        created: baseCreated,
        data: {
          object: {
            id: 'sub_valid_basil',
            customer: 'cus_valid_basil',
            status: 'active',
            cancel_at_period_end: false,
            items: { data: [{ current_period_end: 1797386400, price: { id: TEST_PRICE_IDS.studioMonthly } }] },
          },
        },
      }, cfg)
      expect(basilValid.ok).toBe(true)
      if (basilValid.ok) {
        expect(basilValid.event.currentPeriodEndAt).toBe(1797386400 * 1000)
        const expired = resolveEffectiveEntitlement({
          nowMs: 1797386400 * 1000,
          record: {
            provider: basilValid.event.provider,
            planTier: basilValid.event.planTier!,
            billingInterval: basilValid.event.billingInterval,
            status: basilValid.event.subscriptionStatus,
            currentPeriodEndAt: basilValid.event.currentPeriodEndAt,
          },
        })
        expect(expired.effectiveTier).toBe('free')
        expect(expired.dailyHostedTutorTurns).toBe(25)
      }

      // 4. Empty string top-level invoice.subscription falls back to parent.subscription_details.subscription
      const emptySubInvoice = normalizeStripeWebhookEvent({
        id: 'evt_inv_empty_sub',
        type: 'invoice.payment_failed',
        created: baseCreated,
        data: {
          object: {
            id: 'in_empty_sub',
            customer: 'cus_inv_parent',
            subscription: '',
            parent: { subscription_details: { subscription: 'sub_from_parent_01' } },
            lines: { data: [{ pricing: { price_details: { price: TEST_PRICE_IDS.harnessProMonthly } } }] },
          },
        },
      }, cfg)
      expect(emptySubInvoice.ok).toBe(true)
      if (emptySubInvoice.ok) {
        expect(emptySubInvoice.event.subscriptionRef).toBe('sub_from_parent_01')
        expect(emptySubInvoice.event.invoiceRef).toBe('in_empty_sub')
      }
    })
  })

  describe('authoritative HTTPS-pinned resolveChargeAssociation lookups', () => {
    it('resolves customerRef and subscriptionRef across both pre-Basil and 2025-03-31.basil+ without fragile expand[]=invoice params', async () => {
      const requestedUrls: string[] = []
      const fetchMock: StripeBillingFetchLike = vi.fn(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        requestedUrls.push(url)
        expect(init?.method).toBe('GET')
        expect(init?.redirect).toBe('error')
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(`Bearer ${TEST_SECRET_KEY}`)
        // Never send ?expand[]=invoice or ?expand[]=latest_charge.invoice (rejected with HTTP 400 on 2025-03-31.basil+).
        expect(url).not.toContain('expand[]=invoice')
        expect(url).not.toContain('latest_charge.invoice')

        // 1. Pre-Basil expanded invoice on charge (already expanded -> no redundant GET /v1/invoices/...)
        if (url === 'https://api.stripe.com/v1/charges/ch_expanded_1') {
          return Response.json({
            id: 'ch_expanded_1',
            customer: 'cus_assoc_1',
            invoice: { id: 'in_assoc_1', customer: 'cus_assoc_1', subscription: 'sub_assoc_1' },
          })
        }
        // 2. Pre-Basil unexpanded charge.invoice string -> Path A GET /v1/invoices/in_followup_1 (never hits invoice_payments)
        if (url === 'https://api.stripe.com/v1/charges/ch_prebasil_1') {
          return Response.json({
            id: 'ch_prebasil_1',
            customer: 'cus_prebasil_1',
            invoice: 'in_prebasil_1',
            payment_intent: 'pi_prebasil_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoices/in_prebasil_1') {
          return Response.json({
            id: 'in_prebasil_1',
            customer: 'cus_prebasil_1',
            subscription: 'sub_prebasil_1',
          })
        }
        // 3. Basil+ charge.dispute.created (unexpanded charge + payment_intent, NO invoice field on Charge)
        if (url === 'https://api.stripe.com/v1/charges/ch_basil_dispute_1') {
          return Response.json({
            id: 'ch_basil_dispute_1',
            customer: 'cus_basil_dispute_1',
            payment_intent: 'pi_basil_dispute_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_dispute_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_basil_dispute_1',
                object: 'invoice_payment',
                payment: { type: 'payment_intent', payment_intent: 'pi_basil_dispute_1' },
                invoice: {
                  id: 'in_basil_dispute_1',
                  customer: 'cus_basil_dispute_1',
                  parent: {
                    type: 'subscription_details',
                    subscription_details: { subscription: 'sub_basil_dispute_1' },
                  },
                },
              },
            ],
          })
        }
        // 4. Basil+ charge.refunded (unexpanded charge only, no payment_intent in event -> discovers pi from charge)
        if (url === 'https://api.stripe.com/v1/charges/ch_basil_refund_sub_a') {
          return Response.json({
            id: 'ch_basil_refund_sub_a',
            customer: 'cus_basil_refund_1',
            payment_intent: 'pi_basil_refund_sub_a',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_refund_sub_a&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_basil_refund_sub_a',
                object: 'invoice_payment',
                payment: { type: 'payment_intent', payment_intent: 'pi_basil_refund_sub_a' },
                invoice: {
                  id: 'in_basil_refund_sub_a',
                  customer: 'cus_basil_refund_1',
                  parent: {
                    type: 'subscription_details',
                    subscription_details: { subscription: 'sub_superseded_A' },
                  },
                },
              },
            ],
          })
        }
        // 5. Basil+ invoice_payments returning unexpanded invoice string -> 3rd bounded GET /v1/invoices/in_...
        if (url === 'https://api.stripe.com/v1/charges/ch_basil_unexp_inv') {
          return Response.json({
            id: 'ch_basil_unexp_inv',
            customer: 'cus_basil_unexp_1',
            payment_intent: 'pi_basil_unexp_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_unexp_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_unexp_1',
                object: 'invoice_payment',
                payment: { type: 'payment_intent', payment_intent: 'pi_basil_unexp_1' },
                invoice: 'in_basil_unexp_1',
              },
            ],
          })
        }
        if (url === 'https://api.stripe.com/v1/invoices/in_basil_unexp_1') {
          return Response.json({
            id: 'in_basil_unexp_1',
            customer: 'cus_basil_unexp_1',
            parent: { subscription_details: { subscription: 'sub_basil_unexp_1' } },
          })
        }
        // 6. Basil+ non-subscription one-time charge -> invoice_payments returns empty data: []
        if (url === 'https://api.stripe.com/v1/charges/ch_basil_onetime_1') {
          return Response.json({
            id: 'ch_basil_onetime_1',
            customer: 'cus_onetime_1',
            payment_intent: 'pi_basil_onetime_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_onetime_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [],
          })
        }
        // 7. Expanded one-off invoice on charge with matching invoiceRef -> does NOT issue redundant GET /v1/invoices/in_onetime_exp
        if (url === 'https://api.stripe.com/v1/charges/ch_expanded_onetime') {
          return Response.json({
            id: 'ch_expanded_onetime',
            customer: 'cus_exp_onetime',
            invoice: { id: 'in_onetime_exp', customer: 'cus_exp_onetime', subscription: null },
          })
        }
        // 8. Basil+ PaymentIntent-only lookup (no chargeRef, no invoice field on PI -> hits invoice_payments)
        if (url === 'https://api.stripe.com/v1/payment_intents/pi_only_basil_1') {
          return Response.json({
            id: 'pi_only_basil_1',
            customer: 'cus_pi_basil_1',
            latest_charge: 'ch_pi_basil_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_only_basil_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_pi_only_1',
                object: 'invoice_payment',
                payment: { type: 'payment_intent', payment_intent: 'pi_only_basil_1' },
                invoice: {
                  id: 'in_pi_basil_1',
                  customer: 'cus_pi_basil_1',
                  parent: { subscription_details: { subscription: 'sub_pi_basil_1' } },
                },
              },
            ],
          })
        }
        // 9. Direct invoiceRef lookup
        if (url === 'https://api.stripe.com/v1/invoices/in_direct_1') {
          return Response.json({
            id: 'in_direct_1',
            customer: 'cus_direct_1',
            parent: { subscription_details: { subscription: 'sub_direct_1' } },
          })
        }
        return new Response('not found', { status: 404 })
      })

      const adapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: fetchMock }))

      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_expanded_1' })).toEqual({
        ok: true,
        customerRef: 'cus_assoc_1',
        subscriptionRef: 'sub_assoc_1',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_prebasil_1' })).toEqual({
        ok: true,
        customerRef: 'cus_prebasil_1',
        subscriptionRef: 'sub_prebasil_1',
      })
      expect(await adapter.resolveChargeAssociation({
        chargeRef: 'ch_basil_dispute_1',
        paymentIntentRef: 'pi_basil_dispute_1',
      })).toEqual({
        ok: true,
        customerRef: 'cus_basil_dispute_1',
        subscriptionRef: 'sub_basil_dispute_1',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_basil_refund_sub_a' })).toEqual({
        ok: true,
        customerRef: 'cus_basil_refund_1',
        subscriptionRef: 'sub_superseded_A',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_basil_unexp_inv' })).toEqual({
        ok: true,
        customerRef: 'cus_basil_unexp_1',
        subscriptionRef: 'sub_basil_unexp_1',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_basil_onetime_1' })).toEqual({
        ok: true,
        customerRef: 'cus_onetime_1',
        subscriptionRef: null,
      })
      expect(await adapter.resolveChargeAssociation({
        chargeRef: 'ch_expanded_onetime',
        invoiceRef: 'in_onetime_exp',
      })).toEqual({
        ok: true,
        customerRef: 'cus_exp_onetime',
        subscriptionRef: null,
      })
      expect(await adapter.resolveChargeAssociation({ paymentIntentRef: 'pi_only_basil_1' })).toEqual({
        ok: true,
        customerRef: 'cus_pi_basil_1',
        subscriptionRef: 'sub_pi_basil_1',
      })
      expect(await adapter.resolveChargeAssociation({ invoiceRef: 'in_direct_1' })).toEqual({
        ok: true,
        customerRef: 'cus_direct_1',
        subscriptionRef: 'sub_direct_1',
      })

      expect(requestedUrls).toEqual([
        'https://api.stripe.com/v1/charges/ch_expanded_1',
        'https://api.stripe.com/v1/charges/ch_prebasil_1',
        'https://api.stripe.com/v1/invoices/in_prebasil_1',
        'https://api.stripe.com/v1/charges/ch_basil_dispute_1',
        'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_dispute_1&expand[]=data.invoice&limit=2',
        'https://api.stripe.com/v1/charges/ch_basil_refund_sub_a',
        'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_refund_sub_a&expand[]=data.invoice&limit=2',
        'https://api.stripe.com/v1/charges/ch_basil_unexp_inv',
        'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_unexp_1&expand[]=data.invoice&limit=2',
        'https://api.stripe.com/v1/invoices/in_basil_unexp_1',
        'https://api.stripe.com/v1/charges/ch_basil_onetime_1',
        'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_onetime_1&expand[]=data.invoice&limit=2',
        'https://api.stripe.com/v1/charges/ch_expanded_onetime',
        'https://api.stripe.com/v1/payment_intents/pi_only_basil_1',
        'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_only_basil_1&expand[]=data.invoice&limit=2',
        'https://api.stripe.com/v1/invoices/in_direct_1',
      ])
    })

    it('fails closed as conflict on ambiguous Basil+ invoice_payments (data.length === 2) and on customer mismatch between invoiceCustomerRef and piCustomerRef even when chargeCustomerRef is null', async () => {
      const fetchMock: StripeBillingFetchLike = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

        // Ambiguous invoice_payments (2 records) -> must fail closed as conflict, never pick arbitrary invoice
        if (url === 'https://api.stripe.com/v1/charges/ch_ambig_1') {
          return Response.json({
            id: 'ch_ambig_1',
            customer: 'cus_ambig_1',
            payment_intent: 'pi_ambig_1',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_ambig_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_ambig_1',
                payment: { type: 'payment_intent', payment_intent: 'pi_ambig_1' },
                invoice: { id: 'in_ambig_1', customer: 'cus_ambig_1', parent: { subscription_details: { subscription: 'sub_ambig_1' } } },
              },
              {
                id: 'inpay_ambig_2',
                payment: { type: 'payment_intent', payment_intent: 'pi_ambig_1' },
                invoice: { id: 'in_ambig_2', customer: 'cus_ambig_1', parent: { subscription_details: { subscription: 'sub_ambig_2' } } },
              },
            ],
          })
        }

        // Customer mismatch between invoiceCustomerRef and piCustomerRef when chargeCustomerRef === null (inline expanded)
        if (url === 'https://api.stripe.com/v1/charges/ch_null_cust_inline_mismatch') {
          return Response.json({
            id: 'ch_null_cust_inline_mismatch',
            customer: null,
            invoice: { id: 'in_mismatch_1', customer: 'cus_invoice_A', subscription: 'sub_mismatch_1' },
            payment_intent: { id: 'pi_mismatch_1', customer: 'cus_pi_B' },
          })
        }

        // Customer mismatch between invoiceCustomerRef (from Basil+ invoice_payments) and piCustomerRef when chargeCustomerRef === null
        if (url === 'https://api.stripe.com/v1/charges/ch_null_cust_basil_mismatch') {
          return Response.json({
            id: 'ch_null_cust_basil_mismatch',
            customer: null,
            payment_intent: { id: 'pi_basil_mismatch_1', customer: 'cus_pi_B' },
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_basil_mismatch_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_mismatch_1',
                payment: { type: 'payment_intent', payment_intent: 'pi_basil_mismatch_1' },
                invoice: {
                  id: 'in_basil_mismatch_1',
                  customer: 'cus_invoice_A',
                  parent: { subscription_details: { subscription: 'sub_basil_mismatch_1' } },
                },
              },
            ],
          })
        }

        // Customer mismatch on PI-only path (chargeCustomerRef === null, piCustomerRef !== invoiceCustomerRef)
        if (url === 'https://api.stripe.com/v1/payment_intents/pi_only_mismatch_1') {
          return Response.json({
            id: 'pi_only_mismatch_1',
            customer: 'cus_pi_only_B',
          })
        }
        if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_only_mismatch_1&expand[]=data.invoice&limit=2') {
          return Response.json({
            object: 'list',
            has_more: false,
            data: [
              {
                id: 'inpay_pi_mismatch_1',
                payment: { type: 'payment_intent', payment_intent: 'pi_only_mismatch_1' },
                invoice: {
                  id: 'in_pi_mismatch_1',
                  customer: 'cus_invoice_only_A',
                  parent: { subscription_details: { subscription: 'sub_pi_mismatch_1' } },
                },
              },
            ],
          })
        }

        return new Response('not found', { status: 404 })
      })

      const adapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: fetchMock }))

      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_ambig_1' })).toMatchObject({
        ok: false,
        retryable: false,
        code: 'conflict',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_null_cust_inline_mismatch' })).toMatchObject({
        ok: false,
        retryable: false,
        code: 'conflict',
      })
      expect(await adapter.resolveChargeAssociation({ chargeRef: 'ch_null_cust_basil_mismatch' })).toMatchObject({
        ok: false,
        retryable: false,
        code: 'conflict',
      })
      expect(await adapter.resolveChargeAssociation({ paymentIntentRef: 'pi_only_mismatch_1' })).toMatchObject({
        ok: false,
        retryable: false,
        code: 'conflict',
      })
    })

    it('rejects path traversal, query injection, and malformed Stripe IDs with zero network calls', async () => {
      const fetchSpy = vi.fn<StripeBillingFetchLike>()
      const adapter = createStripeBillingAdapter(buildValidConfig({ fetchImpl: fetchSpy }))

      for (const badInput of [
        {},
        { chargeRef: 'ch_123/../customers' },
        { chargeRef: 'ch_123?expand=customer' },
        { chargeRef: 'ch_123#frag' },
        { chargeRef: 'sub_wrong_prefix' },
        { paymentIntentRef: 'pi_123/../../v1/charges' },
        { paymentIntentRef: 'pi_123?foo=bar' },
        { invoiceRef: 'in_123%2f..%2fsecret' },
        { invoiceRef: 'ch_wrong_prefix' },
      ]) {
        const res = await adapter.resolveChargeAssociation(badInput)
        expect(res).toMatchObject({
          ok: false,
          retryable: false,
          code: 'invalid_request',
        })
      }

      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('distinguishes retryable provider_unavailable (5xx, 429, timeout, network error, missing secret) from non-retryable 404 not_found', async () => {
      // Unconfigured adapter -> retryable provider_unavailable with zero network calls
      const unconfigFetch = vi.fn<StripeBillingFetchLike>()
      const unconfigAdapter = createStripeBillingAdapter({ fetchImpl: unconfigFetch })
      expect(await unconfigAdapter.resolveChargeAssociation({ chargeRef: 'ch_unconfig_1' })).toMatchObject({
        ok: false,
        retryable: true,
        code: 'provider_unavailable',
      })
      expect(unconfigFetch).not.toHaveBeenCalled()

      // Stripe 503 -> retryable provider_unavailable
      const err503Adapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async () => new Response('upstream unavailable', { status: 503 }),
      }))
      expect(await err503Adapter.resolveChargeAssociation({ chargeRef: 'ch_outage_503' })).toMatchObject({
        ok: false,
        retryable: true,
        code: 'provider_unavailable',
      })

      // Stripe 429 -> retryable provider_unavailable
      const err429Adapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async () => new Response('rate limited', { status: 429 }),
      }))
      expect(await err429Adapter.resolveChargeAssociation({ chargeRef: 'ch_rate_429' })).toMatchObject({
        ok: false,
        retryable: true,
        code: 'provider_unavailable',
      })

      // Timeout -> retryable provider_unavailable with explicit AbortError DOMException
      let abortReason: unknown
      const timeoutAdapter = createStripeBillingAdapter(buildValidConfig({
        timeoutMs: 15,
        fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortReason = init.signal?.reason
            reject(init.signal?.reason)
          })
        }),
      }))
      expect(await timeoutAdapter.resolveChargeAssociation({ chargeRef: 'ch_timeout_1' })).toMatchObject({
        ok: false,
        retryable: true,
        code: 'provider_unavailable',
      })
      expect(abortReason).toBeInstanceOf(DOMException)
      expect((abortReason as DOMException).name).toBe('AbortError')

      // Network error redacts secret key
      const netErrAdapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async () => {
          throw new Error(`connect failed using Bearer ${TEST_SECRET_KEY}`)
        },
      }))
      const netErr = await netErrAdapter.resolveChargeAssociation({ chargeRef: 'ch_neterr_1' })
      expect(netErr).toMatchObject({ ok: false, retryable: true, code: 'provider_unavailable' })
      if (!netErr.ok) {
        expect(netErr.message).not.toContain(TEST_SECRET_KEY)
      }

      // Stripe 404 -> non-retryable not_found
      const notFoundAdapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'No such charge' } }), { status: 404 }),
      }))
      expect(await notFoundAdapter.resolveChargeAssociation({ chargeRef: 'ch_missing_404' })).toMatchObject({
        ok: false,
        retryable: false,
        code: 'not_found',
      })
    })

    it('never promotes metadata subscription_id over invoice-backed identity and returns conflict on disagreement', async () => {
      // 1. Normalization of charge.refunded & charge.dispute.created ignores metadata.subscription_id
      const refundRaw = JSON.stringify({
        id: 'evt_meta_refund_001',
        type: 'charge.refunded',
        created: BASE_TIMESTAMP_SEC,
        data: {
          object: {
            id: 'ch_meta_sub_a',
            customer: 'cus_meta_1',
            amount: 19900,
            amount_refunded: 19900,
            refunded: true,
            currency: 'usd',
            metadata: { subscription_id: 'sub_replacement_b' },
          },
        },
      })
      const refundAdapter = createStripeBillingAdapter(buildValidConfig())
      const refundVerified = await refundAdapter.verifyAndNormalizeWebhook({
        rawBody: refundRaw,
        signatureHeader: await signPayload(refundRaw),
        nowMs: BASE_NOW_MS,
      })
      expect(refundVerified.ok).toBe(true)
      if (refundVerified.ok) {
        expect(refundVerified.event.subscriptionRef).toBeNull()
      }

      // 2. resolveChargeAssociation follows unexpanded charge.invoice even when charge.metadata.subscription_id is present,
      // and fails closed with conflict when invoice-backed sub_A disagrees with metadata sub_B!
      const urls: string[] = []
      const conflictAdapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async (input) => {
          const url = String(input)
          urls.push(url)
          if (url === 'https://api.stripe.com/v1/charges/ch_meta_sub_a') {
            return new Response(JSON.stringify({
              id: 'ch_meta_sub_a',
              customer: 'cus_meta_1',
              invoice: 'in_meta_sub_a',
              metadata: { subscription_id: 'sub_replacement_b' },
            }), { status: 200 })
          }
          if (url === 'https://api.stripe.com/v1/invoices/in_meta_sub_a') {
            return new Response(JSON.stringify({
              id: 'in_meta_sub_a',
              customer: 'cus_meta_1',
              subscription: 'sub_superseded_a',
            }), { status: 200 })
          }
          return new Response('unexpected', { status: 500 })
        },
      }))

      const conflictRes = await conflictAdapter.resolveChargeAssociation({
        chargeRef: 'ch_meta_sub_a',
        metadataSubscriptionHint: 'sub_replacement_b',
      })
      expect(conflictRes).toMatchObject({
        ok: false,
        retryable: false,
        code: 'conflict',
      })
      expect(urls).toEqual([
        'https://api.stripe.com/v1/charges/ch_meta_sub_a',
        'https://api.stripe.com/v1/invoices/in_meta_sub_a',
      ])

      // 3. Matching metadata hint + invoice-backed sub_A succeeds cleanly
      const matchingAdapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async (input) => {
          const url = String(input)
          if (url === 'https://api.stripe.com/v1/charges/ch_meta_match') {
            return new Response(JSON.stringify({
              id: 'ch_meta_match',
              customer: 'cus_meta_1',
              payment_intent: 'pi_meta_match',
              metadata: { subscription_id: 'sub_match_a' },
            }), { status: 200 })
          }
          if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_meta_match&expand[]=data.invoice&limit=2') {
            return new Response(JSON.stringify({
              data: [{
                id: 'inpay_meta_match',
                payment: { type: 'payment_intent', payment_intent: 'pi_meta_match' },
                invoice: {
                  id: 'in_meta_match',
                  customer: 'cus_meta_1',
                  parent: { subscription_details: { subscription: 'sub_match_a' } },
                },
              }],
            }), { status: 200 })
          }
          return new Response('unexpected', { status: 500 })
        },
      }))
      expect(await matchingAdapter.resolveChargeAssociation({
        chargeRef: 'ch_meta_match',
        metadataSubscriptionHint: 'sub_match_a',
      })).toEqual({
        ok: true,
        customerRef: 'cus_meta_1',
        subscriptionRef: 'sub_match_a',
      })

      // 4. Invoice with metadata.subscription_id only (no authoritative invoice.subscription or parent.subscription_details)
      // does NOT promote metadata into subscriptionRef
      const nonSubInvoiceAdapter = createStripeBillingAdapter(buildValidConfig({
        fetchImpl: async () => new Response(JSON.stringify({
          id: 'in_non_sub_only_meta',
          customer: 'cus_meta_1',
          subscription: null,
          metadata: { subscription_id: 'sub_replacement_b' },
        }), { status: 200 }),
      }))
      expect(await nonSubInvoiceAdapter.resolveChargeAssociation({
        invoiceRef: 'in_non_sub_only_meta',
      })).toEqual({
        ok: true,
        customerRef: 'cus_meta_1',
        subscriptionRef: null,
      })
    })
  })
})
