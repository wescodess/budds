/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { handleM3BillingBridgeHttpRequest } from './lib/learnM3BillingBridge'
import { encodeM3ExternalId } from './learnM3McpTools'
import schema from './schema'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../shared/learn-m2-capabilities'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../shared/learn-v2-blueprint'
import {
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-v2-mastery-ladder'
import { deriveAudioOverviewJobCapability } from '../server/utils/audio-overview-job-auth'
import {
  M3_BILLING_POLICY_VERSION,
  type M3BillingNormalizedWebhookEvent,
} from '../shared/learn-m3-billing'
import {
  LEARN_M3_BILLING_COLLECTIONS,
  LEARN_M3_BILLING_OWNER_COLLECTIONS,
} from '../shared/learn-m3-billing-capabilities'
import { M3_BILLING_BRIDGE_PATH } from '../shared/learn-m3-billing-vault'
import {
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  signInternalBridgeRequest,
} from '../shared/learn-m3-oauth-mcp'

const billingTestFlags = vi.hoisted(() => ({
  hasAny: true,
  billingVault: true,
  stripeCheckout: true,
  stripeWebhooks: true,
  m2DailyLoop: false,
  m2ExpandingMaps: false,
  m3RemoteMcp: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return billingTestFlags.m2DailyLoop || billingTestFlags.m2ExpandingMaps
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        dailyLoop: billingTestFlags.m2DailyLoop,
        expandingMaps: billingTestFlags.m2ExpandingMaps,
      }
    },
    isLearnM2DailyLoopEnabled: () => billingTestFlags.m2DailyLoop,
    isLearnM2ExpandingMapsEnabled: () => billingTestFlags.m2ExpandingMaps,
  }
})

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() { return billingTestFlags.m3RemoteMcp },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        ...actual.LEARN_M3_HARNESS_CAPABILITIES,
        remoteMcp: billingTestFlags.m3RemoteMcp,
      }
    },
    isLearnM3RemoteMcpEnabled: () => billingTestFlags.m3RemoteMcp,
  }
})

vi.mock('../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return billingTestFlags.hasAny },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: billingTestFlags.billingVault,
        stripeCheckout: billingTestFlags.stripeCheckout,
        stripeWebhooks: billingTestFlags.stripeWebhooks,
      }
    },
    isLearnM3BillingEnabled: () => billingTestFlags.hasAny && billingTestFlags.billingVault,
    isLearnM3StripeCheckoutEnabled: () => billingTestFlags.hasAny && billingTestFlags.stripeCheckout,
    isLearnM3StripeWebhooksEnabled: () => billingTestFlags.hasAny && billingTestFlags.stripeWebhooks,
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const BASE_TIME = Date.UTC(2026, 11, 15, 12, 0, 0)
const PERIOD_END_30D = BASE_TIME + 30 * 24 * 60 * 60 * 1000
const PERIOD_END_60D = BASE_TIME + 60 * 24 * 60 * 60 * 1000
const BRIDGE_SECRET = ['budds', 'm3', 'billing', 'bridge', 'fixture', '0'.repeat(16)].join('_')
const FALLBACK_BRIDGE_SECRET = ['budds', 'm3', 'shared', 'bridge', 'fixture', '1'.repeat(16)].join('_')
const SAMPLE_PAYLOAD_DIGEST = 'a'.repeat(64)

const OWNER_A = {
  tokenIdentifier: 'https://auth.example.com|m3_billing_owner_a',
  name: 'Alice Billing',
  email: 'alice.billing@example.com',
}

const OWNER_B = {
  tokenIdentifier: 'https://auth.example.com|m3_billing_owner_b',
  name: 'Bob Billing',
  email: 'bob.billing@example.com',
}

const UNENTITLED = {
  tokenIdentifier: 'https://auth.example.com|m3_billing_unentitled',
  name: 'Charlie NoAccess',
  email: 'charlie.billing@example.com',
}

async function seedUser(
  t: ReturnType<typeof convexTest>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: { entitled?: boolean, tombstoned?: boolean } = {},
): Promise<Id<'users'>> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      ...(options.entitled !== false ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
    if (options.tombstoned) {
      await ctx.db.insert('accountDeletionJobs', {
        userId: identity.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    }
    return userId
  })
}

function makeNormalizedEvent(
  overrides: Partial<M3BillingNormalizedWebhookEvent> = {},
): M3BillingNormalizedWebhookEvent {
  return {
    provider: 'stripe',
    eventId: 'evt_test_default_001',
    eventType: 'subscription.created',
    occurredAt: BASE_TIME,
    customerRef: 'cus_test_alice_001',
    subscriptionRef: 'sub_test_alice_001',
    checkoutSessionRef: null,
    chargeRef: null,
    paymentIntentRef: null,
    ownerUserRef: null,
    planTier: 'harness_pro',
    billingInterval: 'monthly',
    subscriptionStatus: 'active',
    currentPeriodEndAt: PERIOD_END_30D,
    cancelAtPeriodEnd: false,
    revokedImmediately: false,
    refundScope: 'none',
    currency: 'usd',
    amountCents: 1000,
    refundedAmountCents: null,
    ...overrides,
  }
}

async function makeSignedBridgeRequest(
  payload: Record<string, unknown>,
  options: { secret?: string, timestamp?: string, tamperBody?: boolean } = {},
) {
  const rawBody = JSON.stringify(payload)
  const timestamp = options.timestamp ?? String(Date.now())
  const secret = options.secret ?? BRIDGE_SECRET
  const signature = await signInternalBridgeRequest(secret, {
    method: 'POST',
    path: M3_BILLING_BRIDGE_PATH,
    timestamp,
    rawBody,
  })
  return {
    method: 'POST' as const,
    headers: {
      'content-type': 'application/json',
      [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
      [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
    },
    body: options.tamperBody ? JSON.stringify({ ...payload, extra: 'tampered' }) : rawBody,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  billingTestFlags.hasAny = true
  billingTestFlags.billingVault = true
  billingTestFlags.stripeCheckout = true
  billingTestFlags.stripeWebhooks = true
  billingTestFlags.m2DailyLoop = false
  billingTestFlags.m2ExpandingMaps = false
  billingTestFlags.m3RemoteMcp = false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('BUDDS_M3_BILLING_BRIDGE_SECRET', BRIDGE_SECRET)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('convex/learnM3Billing & POST /learn-m3/billing/bridge', () => {
  test('declares strictly additive schema: users.hasM3BillingRecords, 4 billing tables, exact indexes, and zero v.any()', () => {
    expect(schema.tables.users.validator.fields.hasM3BillingRecords).toBeDefined()

    const expectedIndexes: Record<string, Record<string, string[]>> = {
      learnM3BillingCustomers: {
        by_user: ['userId'],
        by_user_provider: ['userId', 'provider'],
        by_provider_customer_id: ['provider', 'providerCustomerId'],
      },
      learnM3BillingSubscriptions: {
        by_user: ['userId'],
        by_user_provider: ['userId', 'provider'],
        by_provider_subscription_id: ['provider', 'providerSubscriptionId'],
      },
      learnM3BillingWebhookEvents: {
        by_provider_event_id: ['provider', 'providerEventId'],
        by_user: ['userId'],
        by_processed_at: ['processedAt'],
      },
      learnM3BillingHostedTutorReservations: {
        by_user: ['userId'],
        by_user_day_status: ['userId', 'utcDayKey', 'status'],
        by_user_reservation_key: ['userId', 'reservationKey'],
      },
    }

    expect(Object.keys(expectedIndexes).sort()).toEqual([...LEARN_M3_BILLING_COLLECTIONS].sort())

    const exportSchemaFn = Reflect.get(schema, 'export') as () => string
    const exported = JSON.parse(Reflect.apply(exportSchemaFn, schema, [])) as {
      tables: Array<{ tableName: string, documentType: unknown, indexes: Array<{ indexDescriptor: string, fields: string[] }> }>
    }

    for (const [tableName, indexes] of Object.entries(expectedIndexes)) {
      const table = schema.tables[tableName as keyof typeof schema.tables]
      expect(table, `Missing table ${tableName}`).toBeDefined()
      const tableMeta = exported.tables.find(entry => entry.tableName === tableName)
      expect(tableMeta).toBeDefined()
      expect(JSON.stringify(tableMeta!.documentType)).not.toContain('"type":"any"')

      const actualIndexes = Object.fromEntries(tableMeta!.indexes.map(idx => [idx.indexDescriptor, idx.fields]))
      expect(actualIndexes).toEqual(indexes)
    }
  })

  test('fails closed with exact +0 DB reads/writes on every public, internal, and HTTP bridge entrypoint when billing flags are off', async () => {
    billingTestFlags.hasAny = false
    billingTestFlags.billingVault = false
    billingTestFlags.stripeCheckout = false
    billingTestFlags.stripeWebhooks = false

    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const disabledExpected = {
      enabled: false,
      policyVersion: M3_BILLING_POLICY_VERSION,
      reason: 'm3_billing_disabled',
    }

    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toEqual(disabledExpected)
    expect(await asA.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})).toEqual(disabledExpected)
    expect(await asA.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})).toEqual(disabledExpected)
    expect(await asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
      reservationKey: 'disabled-reserve-001',
    })).toEqual(disabledExpected)
    expect(await asA.mutation(api.learnM3Billing.finalizeHostedTutorTurnReservation, {
      reservationKey: 'disabled-reserve-001',
      outcome: 'consumed',
      reason: 'recorded',
    })).toEqual(disabledExpected)
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'audio_overviews',
    })).toEqual(disabledExpected)
    expect(await t.query(internal.learnM3Billing.internalGetBillingCustomerForCheckout, {
      userId,
      provider: 'stripe',
    })).toEqual(disabledExpected)
    expect(await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_disabled_001',
    })).toEqual(disabledExpected)
    expect(await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({ ownerUserRef: String(userId) }),
    })).toEqual(disabledExpected)

    const bridgeReply = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest({
      operation: 'get_customer_for_checkout',
      userId: String(userId),
      provider: 'stripe',
    }))
    expect(bridgeReply.status).toBe(404)
    expect(bridgeReply.headers.get('cache-control')).toBe('no-store')
    expect(await bridgeReply.json()).toEqual({ error: 'not_found', error_description: 'Not found' })

    // Dual-gate check: billingVault=true but stripeWebhooks=false still blocks Stripe webhook apply.
    billingTestFlags.hasAny = true
    billingTestFlags.billingVault = true
    billingTestFlags.stripeWebhooks = false

    expect(await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({ ownerUserRef: String(userId) }),
    })).toEqual(disabledExpected)

    const webhookBridgeReply = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest({
      operation: 'apply_webhook_event',
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({ ownerUserRef: String(userId) }),
    }))
    expect(webhookBridgeReply.status).toBe(404)

    // Verify ZERO billing rows were written and users.hasM3BillingRecords stays undefined.
    const counts = await t.run(async (ctx) => {
      const owner = await ctx.db.get(userId)
      const customers = await ctx.db.query('learnM3BillingCustomers').take(10)
      const subs = await ctx.db.query('learnM3BillingSubscriptions').take(10)
      const events = await ctx.db.query('learnM3BillingWebhookEvents').take(10)
      const reservations = await ctx.db.query('learnM3BillingHostedTutorReservations').take(10)
      return {
        hasM3BillingRecords: owner?.hasM3BillingRecords,
        customers: customers.length,
        subs: subs.length,
        events: events.length,
        reservations: reservations.length,
      }
    })
    expect(counts).toEqual({
      hasM3BillingRecords: undefined,
      customers: 0,
      subs: 0,
      events: 0,
      reservations: 0,
    })
  }, 20_000)

  test('enforces authentication, Learn V2 access, and tombstone refusal strictly after off-mode gate', async () => {
    const t = convexTest(schema, modules)
    const unentitledId = await seedUser(t, UNENTITLED, { entitled: false })
    const tombstonedId = await seedUser(t, OWNER_B, { entitled: true, tombstoned: true })

    // Anonymous caller
    await expect(t.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).rejects.toThrow(/Authentication|Learn V2/i)
    await expect(t.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})).rejects.toThrow(/Authentication|Learn V2/i)

    // Unentitled caller
    const asUnentitled = t.withIdentity(UNENTITLED)
    await expect(asUnentitled.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})).rejects.toThrow(/Learn V2 access denied/i)
    await expect(t.query(internal.learnM3Billing.internalGetBillingCustomerForCheckout, {
      userId: unentitledId,
      provider: 'stripe',
    })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: unentitledId,
      provider: 'stripe',
      providerCustomerId: 'cus_unentitled_001',
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Tombstoned caller
    const asTombstoned = t.withIdentity(OWNER_B)
    await expect(asTombstoned.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).rejects.toThrow(/Learn V2 access denied|Account deletion/i)
    await expect(asTombstoned.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})).rejects.toThrow(/Learn V2 access denied|Account deletion/i)
    await expect(t.query(internal.learnM3Billing.internalGetBillingCustomerForCheckout, {
      userId: tombstonedId,
      provider: 'stripe',
    })).rejects.toThrow(/Account deletion/i)
    await expect(t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: tombstonedId,
      provider: 'stripe',
      providerCustomerId: 'cus_tombstoned_001',
    })).rejects.toThrow(/Account deletion/i)
  })

  test('resolves server-owned Free default entitlement independently of Stripe and returns zero raw provider IDs', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const actor = await asA.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})
    expect(actor).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      userId: userIdA,
      hasCustomer: false,
    })

    const res = await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(res).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      hasBillingProfile: false,
      entitlement: {
        policyVersion: M3_BILLING_POLICY_VERSION,
        effectiveTier: 'free',
        displayName: 'Explorer',
        subscriptionStatus: 'free_default',
        reason: 'server_owned_free_default',
        isPaidActive: false,
        provider: null,
        billingInterval: null,
        cancelAtPeriodEnd: false,
        currentPeriodEndAt: null,
        evaluatedAt: BASE_TIME,
        maxActiveSubjects: 2,
        effectivePortfolioSubjectCeiling: 2,
        dailyHostedTutorTurns: 25,
        allowedHarnessLanes: ['web_open_weight'],
        managedFrontierReasoningAllowed: false,
        audioOverviewsAllowed: false,
        oralDefensePacksAllowed: false,
      },
      subscriptionSummary: {
        hasSubscription: false,
        provider: null,
        planTier: 'free',
        billingInterval: null,
        status: 'free_default',
        cancelAtPeriodEnd: false,
        currentPeriodEndMs: null,
        generation: 0,
        updatedAt: null,
      },
    })
  })

  test('enforces idempotent customer binding, atomic users.hasM3BillingRecords stamping, and cross-user customer hijack refusal', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const userIdB = await seedUser(t, OWNER_B)
    const asA = t.withIdentity(OWNER_A)

    // Invalid Stripe customer ID rejected pre-DB without stamping hasM3BillingRecords.
    await expect(t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'not_a_stripe_cus_id',
    })).rejects.toThrow(/Invalid Stripe providerCustomerId/i)
    expect((await t.run(ctx => ctx.db.get(userIdA)))?.hasM3BillingRecords).toBeUndefined()

    // First valid customer binding creates row and atomically stamps users.hasM3BillingRecords = true.
    const first = await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'cus_alice_unique_001',
    })
    expect(first).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      created: true,
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'cus_alice_unique_001',
    })
    expect((await t.run(ctx => ctx.db.get(userIdA)))?.hasM3BillingRecords).toBe(true)

    // Idempotent repeat for same user succeeds without creating duplicates.
    const repeat = await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'cus_alice_unique_001',
    })
    expect(repeat).toMatchObject({ enabled: true, created: false, providerCustomerId: 'cus_alice_unique_001' })

    // Cross-user hijack attempt (binding Alice's customer ID to Bob) FAILS CLOSED!
    await expect(t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdB,
      provider: 'stripe',
      providerCustomerId: 'cus_alice_unique_001',
    })).rejects.toThrow(/already bound to another account/i)
    expect((await t.run(ctx => ctx.db.get(userIdB)))?.hasM3BillingRecords).toBeUndefined()

    // Binding a different customer ID to Alice FAILS CLOSED!
    await expect(t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'cus_alice_other_002',
    })).rejects.toThrow(/different billing customer identifier/i)

    // Public actor query reflects hasCustomer=true without exposing raw cus_* ID.
    const actor = await asA.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})
    expect(actor).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      userId: userIdA,
      hasCustomer: true,
    })
    expect(JSON.stringify(actor)).not.toContain('cus_alice_unique_001')
  })

  test('applies full webhook lifecycle monotonically, enforces idempotency, revocations, grace expiry, and zero PII/provider ID projection', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    await seedUser(t, OWNER_B)
    const asA = t.withIdentity(OWNER_A)
    const asB = t.withIdentity(OWNER_B)

    // 1. checkout.completed binds customer + activates harness_pro monthly (generation 1).
    const checkoutApply = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '1'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_01_checkout',
        eventType: 'checkout.completed',
        occurredAt: BASE_TIME,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        checkoutSessionRef: 'cs_test_lifecycle_001',
        ownerUserRef: String(userIdA),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: null,
      }),
    })
    expect(checkoutApply).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      duplicate: false,
      applied: true,
      outcome: 'applied',
      eventId: 'evt_01_checkout',
      generation: 1,
    })
    expect((await t.run(ctx => ctx.db.get(userIdA)))?.hasM3BillingRecords).toBe(true)

    // 2. Exact duplicate replay returns { duplicate: true, applied: false } with zero generation bump!
    const duplicateReplay = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '1'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_01_checkout',
        eventType: 'checkout.completed',
        occurredAt: BASE_TIME,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        ownerUserRef: String(userIdA),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: null,
      }),
    })
    expect(duplicateReplay).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      duplicate: true,
      applied: false,
      outcome: 'applied',
      eventId: 'evt_01_checkout',
    })

    // 3. Same-second subscription.created enriches currentPeriodEndMs (generation 2).
    const subCreated = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '2'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_02_sub_created',
        eventType: 'subscription.created',
        occurredAt: BASE_TIME,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_30D,
      }),
    })
    expect(subCreated).toMatchObject({ duplicate: false, applied: true, outcome: 'applied', generation: 2 })

    // Verify Alice's entitlement is harness_pro and ZERO raw Stripe IDs appear in serialized output!
    const aliceEnt = await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(aliceEnt).toMatchObject({
      enabled: true,
      hasBillingProfile: true,
      entitlement: {
        effectiveTier: 'harness_pro',
        isPaidActive: true,
        reason: 'paid_active',
        dailyHostedTutorTurns: 150,
        maxActiveSubjects: null,
        effectivePortfolioSubjectCeiling: 64,
        managedFrontierReasoningAllowed: false,
      },
      subscriptionSummary: {
        hasSubscription: true,
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        status: 'active',
        currentPeriodEndMs: PERIOD_END_30D,
        generation: 2,
      },
    })
    const serializedAlice = JSON.stringify(aliceEnt)
    expect(serializedAlice).not.toContain('cus_lifecycle_001')
    expect(serializedAlice).not.toContain('sub_lifecycle_001')
    expect(serializedAlice).not.toContain('evt_02_sub_created')

    // Bob remains strictly isolated on Free default!
    const bobEnt = await asB.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(bobEnt).toMatchObject({
      enabled: true,
      hasBillingProfile: false,
      entitlement: { effectiveTier: 'free', isPaidActive: false, reason: 'server_owned_free_default' },
    })

    // 4. Upgrade to Studio annual with cancel_at_period_end (generation 3).
    const cancelAtEnd = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '3'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_03_cancel_period_end',
        eventType: 'subscription.updated',
        occurredAt: BASE_TIME + 10_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'studio',
        billingInterval: 'annual',
        subscriptionStatus: 'canceled_at_period_end',
        currentPeriodEndAt: PERIOD_END_30D,
        cancelAtPeriodEnd: true,
      }),
    })
    expect(cancelAtEnd).toMatchObject({ applied: true, outcome: 'applied', generation: 3 })

    // Still in grace period -> Studio active!
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: {
        effectiveTier: 'studio',
        isPaidActive: true,
        reason: 'canceled_at_period_end_grace',
        managedFrontierReasoningAllowed: true,
        audioOverviewsAllowed: true,
        oralDefensePacksAllowed: true,
      },
    })

    // 5. Out-of-order STALE event (occurredAt < lastEventCreatedMs) is recorded as ignored_stale and does NOT regress state!
    const staleEvent = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '4'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_04_stale_older',
        eventType: 'subscription.updated',
        occurredAt: BASE_TIME + 5_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_30D,
        cancelAtPeriodEnd: false,
      }),
    })
    expect(staleEvent).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      duplicate: false,
      applied: false,
      outcome: 'ignored_stale',
      eventId: 'evt_04_stale_older',
    })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', reason: 'canceled_at_period_end_grace' },
      subscriptionSummary: { generation: 3 },
    })

    // Advance clock past PERIOD_END_30D -> automatically drops to Free without needing a webhook!
    vi.setSystemTime(PERIOD_END_30D)
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'free', isPaidActive: false, reason: 'canceled_at_period_end_expired' },
    })

    // 6. Renewal / reactivation at newer timestamp clears expired/revoked state (generation 4).
    const renewed = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '5'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_05_renewed',
        eventType: 'subscription.updated',
        occurredAt: PERIOD_END_30D + 1_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'studio',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_60D,
        cancelAtPeriodEnd: false,
      }),
    })
    expect(renewed).toMatchObject({ applied: true, outcome: 'applied', generation: 4 })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true, reason: 'paid_active' },
    })

    // 7. invoice.payment_failed -> past_due -> fails closed immediately to Free (generation 5).
    const pastDue = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '6'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_06_past_due',
        eventType: 'invoice.payment_failed',
        occurredAt: PERIOD_END_30D + 5_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'past_due',
        currentPeriodEndAt: null,
      }),
    })
    expect(pastDue).toMatchObject({ applied: true, outcome: 'applied', generation: 5 })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'free', isPaidActive: false, reason: 'revoked_past_due' },
    })

    // 8. Same-second non-revocation event NEVER overwrites same-second revocation!
    const sameSecondNonRev = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '7'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_07_same_sec_active',
        eventType: 'subscription.updated',
        occurredAt: PERIOD_END_30D + 5_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'studio',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_60D,
      }),
    })
    expect(sameSecondNonRev).toMatchObject({ applied: false, outcome: 'ignored_stale' })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'free', isPaidActive: false, reason: 'revoked_past_due' },
    })

    // 9. Newer active renewal recovers from past_due cleanly (clears revokedAt, generation 6).
    const recovered = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '8'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_08_recovered',
        eventType: 'subscription.updated',
        occurredAt: PERIOD_END_30D + 10_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        planTier: 'studio',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_60D,
      }),
    })
    expect(recovered).toMatchObject({ applied: true, outcome: 'applied', generation: 6 })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true, reason: 'paid_active' },
    })

    // 10. Deletion of a DIFFERENT (old) subscription ID is ignored_unmatched and preserves active sub!
    const otherSubDeleted = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '9'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_09_old_sub_deleted',
        eventType: 'subscription.deleted',
        occurredAt: PERIOD_END_30D + 15_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_old_superseded_999',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'canceled_immediately',
        revokedImmediately: true,
        currentPeriodEndAt: null,
      }),
    })
    expect(otherSubDeleted).toMatchObject({ applied: false, outcome: 'ignored_unmatched' })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true },
    })

    // 11. charge.disputed with null or mismatched subscriptionRef is ignored_unmatched; matching subscriptionRef revokes immediately (generation 7)!
    const disputedNullSub = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'b'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_10a_disputed_null_sub',
        eventType: 'charge.disputed',
        occurredAt: PERIOD_END_30D + 18_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: null,
        chargeRef: 'ch_test_null_sub',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        revokedImmediately: true,
        currentPeriodEndAt: null,
      }),
    })
    expect(disputedNullSub).toMatchObject({ applied: false, outcome: 'ignored_unmatched' })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true },
    })

    const disputed = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'b'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_10_disputed',
        eventType: 'charge.disputed',
        occurredAt: PERIOD_END_30D + 20_000,
        customerRef: 'cus_lifecycle_001',
        subscriptionRef: 'sub_lifecycle_001',
        chargeRef: 'ch_test_001',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        revokedImmediately: true,
        currentPeriodEndAt: null,
      }),
    })
    expect(disputed).toMatchObject({ applied: true, outcome: 'applied', generation: 7 })
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'free', isPaidActive: false, reason: 'revoked_chargeback' },
    })
  })

  test('fails closed on cross-user webhook conflicts, ignores unmatched/tombstoned webhooks, and detects duplicate authority records', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const userIdB = await seedUser(t, OWNER_B)
    const tombstonedId = await seedUser(t, {
      tokenIdentifier: 'https://auth.example.com|m3_billing_deleting',
      name: 'Deleting User',
      email: 'deleting@example.com',
    }, { tombstoned: true })

    // Bind customer to Alice.
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: userIdA,
      provider: 'stripe',
      providerCustomerId: 'cus_conflict_alice',
    })

    // Webhook referencing Alice's customerRef + Bob's ownerUserRef FAILS CLOSED!
    await expect(t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({
        eventId: 'evt_conflict_001',
        customerRef: 'cus_conflict_alice',
        ownerUserRef: String(userIdB),
      }),
    })).rejects.toThrow(/conflicts with existing billing customer binding/i)

    // Tombstoned user webhook is recorded without userId (ignored_unmatched) and NEVER stamps hasM3BillingRecords.
    const tombResult = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({
        eventId: 'evt_tombstoned_001',
        customerRef: 'cus_tomb_001',
        subscriptionRef: 'sub_tomb_001',
        ownerUserRef: String(tombstonedId),
      }),
    })
    expect(tombResult).toMatchObject({ duplicate: false, applied: false, outcome: 'ignored_unmatched' })
    expect((await t.run(ctx => ctx.db.get(tombstonedId)))?.hasM3BillingRecords).toBeUndefined()

    // Unmatched unknown owner webhook records ignored_unmatched cleanly.
    const unmatched = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: SAMPLE_PAYLOAD_DIGEST,
      event: makeNormalizedEvent({
        eventId: 'evt_unmatched_001',
        customerRef: 'cus_unknown_999',
        subscriptionRef: 'sub_unknown_999',
        ownerUserRef: 'not_a_valid_convex_user_id',
      }),
    })
    expect(unmatched).toMatchObject({ duplicate: false, applied: false, outcome: 'ignored_unmatched' })

    // Duplicate subscription authority records fail closed on getEffectiveBillingEntitlement (.take(2)).
    await t.run(async (ctx) => {
      await ctx.db.insert('learnM3BillingSubscriptions', {
        userId: userIdA,
        provider: 'stripe',
        providerCustomerId: 'cus_conflict_alice',
        providerSubscriptionId: 'sub_dup_1',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        status: 'active',
        currentPeriodEndMs: PERIOD_END_30D,
        cancelAtPeriodEnd: false,
        lastEventCreatedMs: BASE_TIME,
        lastProviderEventId: 'evt_dup_1',
        generation: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnM3BillingSubscriptions', {
        userId: userIdA,
        provider: 'stripe',
        providerCustomerId: 'cus_conflict_alice',
        providerSubscriptionId: 'sub_dup_2',
        planTier: 'studio',
        billingInterval: 'annual',
        status: 'active',
        currentPeriodEndMs: PERIOD_END_60D,
        cancelAtPeriodEnd: false,
        lastEventCreatedMs: BASE_TIME,
        lastProviderEventId: 'evt_dup_2',
        generation: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })
    await expect(
      t.withIdentity(OWNER_A).query(api.learnM3Billing.getEffectiveBillingEntitlement, {}),
    ).rejects.toThrow(/Duplicate billing subscription authority records/i)
  })

  test('authenticates POST /learn-m3/billing/bridge with HMAC-SHA256, replay window, fallback secret, and fail-closed 503 when unset', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)

    // Missing secret -> 503 fail closed
    vi.stubEnv('BUDDS_M3_BILLING_BRIDGE_SECRET', '')
    vi.stubEnv('BUDDS_M3_INTERNAL_BRIDGE_SECRET', '')
    const missingSecretRes = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest({
      operation: 'get_customer_for_checkout',
      userId: String(userIdA),
      provider: 'stripe',
    }))
    expect(missingSecretRes.status).toBe(503)
    expect(missingSecretRes.headers.get('cache-control')).toBe('no-store')

    // Fallback BUDDS_M3_INTERNAL_BRIDGE_SECRET accepted
    vi.stubEnv('BUDDS_M3_INTERNAL_BRIDGE_SECRET', FALLBACK_BRIDGE_SECRET)
    const fallbackRes = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest(
      {
        operation: 'record_customer',
        userId: String(userIdA),
        provider: 'stripe',
        providerCustomerId: 'cus_bridge_fallback_001',
      },
      { secret: FALLBACK_BRIDGE_SECRET },
    ))
    expect(fallbackRes.status).toBe(200)
    expect(await fallbackRes.json()).toMatchObject({
      enabled: true,
      created: true,
      providerCustomerId: 'cus_bridge_fallback_001',
    })

    // Restore dedicated secret; verify bad signature, body tamper, expired timestamp -> 401
    vi.stubEnv('BUDDS_M3_BILLING_BRIDGE_SECRET', BRIDGE_SECRET)
    const wrongSecret = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest(
      { operation: 'get_customer_for_checkout', userId: String(userIdA), provider: 'stripe' },
      { secret: FALLBACK_BRIDGE_SECRET },
    ))
    expect(wrongSecret.status).toBe(401)

    const tampered = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest(
      { operation: 'get_customer_for_checkout', userId: String(userIdA), provider: 'stripe' },
      { tamperBody: true },
    ))
    expect(tampered.status).toBe(401)

    const expired = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest(
      { operation: 'get_customer_for_checkout', userId: String(userIdA), provider: 'stripe' },
      { timestamp: String(BASE_TIME - 10 * 60 * 1000) },
    ))
    expect(expired.status).toBe(401)

    // Valid signed get_customer_for_checkout returns 200 with recorded customer
    const validRes = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest({
      operation: 'get_customer_for_checkout',
      userId: String(userIdA),
      provider: 'stripe',
    }))
    expect(validRes.status).toBe(200)
    expect(await validRes.json()).toMatchObject({
      enabled: true,
      providerCustomerId: 'cus_bridge_fallback_001',
      effectiveTier: 'free',
    })

    // Valid signed apply_webhook_event returns 200
    const webhookRes = await t.fetch(M3_BILLING_BRIDGE_PATH, await makeSignedBridgeRequest({
      operation: 'apply_webhook_event',
      payloadDigest: 'c'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_bridge_001',
        customerRef: 'cus_bridge_fallback_001',
        subscriptionRef: 'sub_bridge_001',
        planTier: 'studio',
        billingInterval: 'annual',
      }),
    }))
    expect(webhookRes.status).toBe(200)
    expect(await webhookRes.json()).toMatchObject({
      enabled: true,
      duplicate: false,
      applied: true,
      outcome: 'applied',
      generation: 1,
    })
  })

  test('drains all 4 billing tables child-first across multi-batch account deletion EVEN WHEN flags are off and excludes billing from dataExport', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const userIdB = await seedUser(t, OWNER_B)
    const asA = t.withIdentity(OWNER_A)

    // Seed billing records across all 4 tables for Alice and Bob (including hosted tutor reservations).
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'd'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_drain_a_1',
        customerRef: 'cus_drain_a',
        subscriptionRef: 'sub_drain_a',
        ownerUserRef: String(userIdA),
        occurredAt: BASE_TIME,
      }),
    })
    for (let i = 2; i <= 10; i++) {
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'e'.repeat(64),
        event: makeNormalizedEvent({
          eventId: `evt_drain_a_${i}`,
          eventType: 'subscription.updated',
          customerRef: 'cus_drain_a',
          subscriptionRef: 'sub_drain_a',
          occurredAt: BASE_TIME + i * 1000,
        }),
      })
    }
    await t.run(async (ctx) => {
      await ctx.db.insert('learnM3BillingHostedTutorReservations', {
        userId: userIdA,
        utcDayKey: '2026-12-14',
        reservationKey: 'res_drain_a_1',
        status: 'consumed',
        outcomeReason: 'recorded',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
        finalizedAt: BASE_TIME,
      })
      await ctx.db.insert('learnM3BillingHostedTutorReservations', {
        userId: userIdA,
        utcDayKey: '2026-12-14',
        reservationKey: 'res_drain_a_2',
        status: 'reserved',
        createdAt: BASE_TIME + 100,
        updatedAt: BASE_TIME + 100,
      })
      await ctx.db.insert('learnM3BillingHostedTutorReservations', {
        userId: userIdB,
        utcDayKey: '2026-12-14',
        reservationKey: 'res_drain_b_1',
        status: 'consumed',
        outcomeReason: 'recorded',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
        finalizedAt: BASE_TIME,
      })
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'f'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_drain_b_1',
        customerRef: 'cus_drain_b',
        subscriptionRef: 'sub_drain_b',
        ownerUserRef: String(userIdB),
        occurredAt: BASE_TIME,
      }),
    })

    // Data export metadata must NEVER list billing tables or hasM3BillingRecords, and getUserDataPage rejects all 4.
    const exportMeta = await asA.query(api.dataExport.getExportMetadata, {})
    const exportMetaJson = JSON.stringify(exportMeta)
    expect(exportMetaJson).not.toContain('hasM3BillingRecords')
    for (const table of LEARN_M3_BILLING_OWNER_COLLECTIONS) {
      expect(exportMetaJson).not.toContain(table)
      await expect(asA.query(api.dataExport.getUserDataPage, {
        collection: table as never,
        paginationOpts: { numItems: 5, cursor: null },
      })).rejects.toThrow()
    }

    // Flip ALL billing capability flags OFF (rollback simulation) BEFORE deleting account!
    billingTestFlags.hasAny = false
    billingTestFlags.billingVault = false
    billingTestFlags.stripeCheckout = false
    billingTestFlags.stripeWebhooks = false

    // Start durable account deletion for Alice (jumping directly to `user` phase to exercise deleteUserRow).
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A.tokenIdentifier,
        status: 'active',
        phase: 'user',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })

    // Batch 1 (8 rows): drains 2 hosted tutor reservations + first 6 webhook events; Alice's userRow and hasM3BillingRecords stay intact until empty!
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER_A.tokenIdentifier })
    const afterBatch1 = await t.run(async (ctx) => ({
      userA: await ctx.db.get(userIdA),
      reservationsA: (await ctx.db.query('learnM3BillingHostedTutorReservations').withIndex('by_user', q => q.eq('userId', userIdA)).take(20)).length,
      eventsA: (await ctx.db.query('learnM3BillingWebhookEvents').withIndex('by_user', q => q.eq('userId', userIdA)).take(20)).length,
      subsA: (await ctx.db.query('learnM3BillingSubscriptions').withIndex('by_user', q => q.eq('userId', userIdA)).take(20)).length,
      custsA: (await ctx.db.query('learnM3BillingCustomers').withIndex('by_user', q => q.eq('userId', userIdA)).take(20)).length,
    }))
    expect(afterBatch1.userA?.hasM3BillingRecords).toBe(true)
    expect(afterBatch1.reservationsA).toBe(0)
    expect(afterBatch1.eventsA).toBe(4) // 2 reservations + 6 events = 8 drained, 4 events left
    expect(afterBatch1.subsA).toBe(1)
    expect(afterBatch1.custsA).toBe(1)

    // Subsequent batches drain remaining webhook events -> subscription -> customer -> delete userRow!
    for (let i = 0; i < 6; i++) {
      const job = await t.run(ctx =>
        ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).unique(),
      )
      if (!job || job.phase === 'waitingExternal' || job.phase === 'complete') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER_A.tokenIdentifier })
    }

    const finalState = await t.run(async (ctx) => ({
      userA: await ctx.db.get(userIdA),
      reservationsA: (await ctx.db.query('learnM3BillingHostedTutorReservations').withIndex('by_user', q => q.eq('userId', userIdA)).take(10)).length,
      eventsA: (await ctx.db.query('learnM3BillingWebhookEvents').withIndex('by_user', q => q.eq('userId', userIdA)).take(10)).length,
      subsA: (await ctx.db.query('learnM3BillingSubscriptions').withIndex('by_user', q => q.eq('userId', userIdA)).take(10)).length,
      custsA: (await ctx.db.query('learnM3BillingCustomers').withIndex('by_user', q => q.eq('userId', userIdA)).take(10)).length,
      userB: await ctx.db.get(userIdB),
      reservationsB: (await ctx.db.query('learnM3BillingHostedTutorReservations').withIndex('by_user', q => q.eq('userId', userIdB)).take(10)).length,
      eventsB: (await ctx.db.query('learnM3BillingWebhookEvents').withIndex('by_user', q => q.eq('userId', userIdB)).take(10)).length,
      subsB: (await ctx.db.query('learnM3BillingSubscriptions').withIndex('by_user', q => q.eq('userId', userIdB)).take(10)).length,
      custsB: (await ctx.db.query('learnM3BillingCustomers').withIndex('by_user', q => q.eq('userId', userIdB)).take(10)).length,
    }))

    expect(finalState.userA).toBeNull()
    expect(finalState.reservationsA).toBe(0)
    expect(finalState.eventsA).toBe(0)
    expect(finalState.subsA).toBe(0)
    expect(finalState.custsA).toBe(0)

    // Bob's billing records are completely untouched!
    expect(finalState.userB?.hasM3BillingRecords).toBe(true)
    expect(finalState.reservationsB).toBe(1)
    expect(finalState.eventsB).toBe(1)
    expect(finalState.subsB).toBe(1)
    expect(finalState.custsB).toBe(1)

    // Standalone internalDrainOwnerM3BillingBatch clears hasM3BillingRecords ONLY once all 4 tables are empty.
    const partialDrain = await t.mutation(internal.learnM3Billing.internalDrainOwnerM3BillingBatch, {
      userId: userIdB,
      batchSize: 1,
    })
    expect(partialDrain).toEqual({ deleted: 1, hasMore: true })
    expect((await t.run(ctx => ctx.db.get(userIdB)))?.hasM3BillingRecords).toBe(true)

    const restDrain = await t.mutation(internal.learnM3Billing.internalDrainOwnerM3BillingBatch, {
      userId: userIdB,
      batchSize: 8,
    })
    expect(restDrain).toEqual({ deleted: 3, hasMore: false })
    expect((await t.run(ctx => ctx.db.get(userIdB)))?.hasM3BillingRecords).toBeUndefined()
  }, 20_000)

  test('Stage 0 regressions: ignores superseded subscription.updated & null-ref checkout.completed, and maps serialized bridge conflicts/validation errors to 409/400', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    billingTestFlags.hasAny = true
    billingTestFlags.billingVault = true
    billingTestFlags.stripeCheckout = true
    billingTestFlags.stripeWebhooks = true
    vi.stubEnv('BUDDS_M3_BILLING_BRIDGE_SECRET', BRIDGE_SECRET)

    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    // 1. Activate authoritative Studio subscription `sub_new_auth`.
    const created = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'a'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_stage0_active_new',
        eventType: 'subscription.created',
        occurredAt: BASE_TIME + 1_000,
        customerRef: 'cus_stage0_001',
        subscriptionRef: 'sub_new_auth',
        ownerUserRef: String(userIdA),
        planTier: 'studio',
        billingInterval: 'annual',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_30D,
      }),
    })
    expect(created).toMatchObject({ applied: true, outcome: 'applied', generation: 1 })

    // 2. Superseded `sub_old_superseded` `subscription.updated` (canceled_at_period_end or active) must be ignored_unmatched.
    const supersededUpdate = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'b'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_stage0_superseded_update',
        eventType: 'subscription.updated',
        occurredAt: BASE_TIME + 2_000,
        customerRef: 'cus_stage0_001',
        subscriptionRef: 'sub_old_superseded',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'canceled_at_period_end',
        currentPeriodEndAt: PERIOD_END_30D,
        cancelAtPeriodEnd: true,
      }),
    })
    expect(supersededUpdate).toMatchObject({ applied: false, outcome: 'ignored_unmatched' })

    // 3. `checkout.completed` with `subscriptionRef: null` (e.g. unpaid async checkout) must NOT revoke `sub_new_auth`.
    const nullRefCheckout = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'c'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_stage0_null_ref_checkout',
        eventType: 'checkout.completed',
        occurredAt: BASE_TIME + 3_000,
        customerRef: 'cus_stage0_001',
        subscriptionRef: null,
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'unpaid',
        revokedImmediately: true,
      }),
    })
    expect(nullRefCheckout).toMatchObject({ applied: false, outcome: 'ignored_unmatched' })

    // Authoritative `sub_new_auth` Studio subscription remains untouched at generation 1!
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true },
      subscriptionSummary: { generation: 1, planTier: 'studio', status: 'active' },
    })

    // 4. Serialized plain Error messages crossing Convex isolate boundary map cleanly to 409/400 (never 500).
    const serializedCases: Array<{ message: string, expectedStatus: number }> = [
      { message: 'Webhook customer and subscription bindings refer to different accounts', expectedStatus: 409 },
      { message: 'Account already has an authoritative subscription on another billing provider', expectedStatus: 409 },
      { message: 'Normalized webhook event failed validation', expectedStatus: 400 },
    ]
    for (const tc of serializedCases) {
      const fakeCtx = {
        runQuery: vi.fn(),
        runMutation: vi.fn().mockRejectedValue(new Error(tc.message)),
      } as unknown as Parameters<typeof handleM3BillingBridgeHttpRequest>[0]
      const init = await makeSignedBridgeRequest({
        operation: 'record_customer',
        userId: String(userIdA),
        provider: 'stripe',
        providerCustomerId: 'cus_serialized_test',
      })
      const req = new Request(`https://example.convex.site${M3_BILLING_BRIDGE_PATH}`, init)
      const res = await handleM3BillingBridgeHttpRequest(fakeCtx, req)
      expect(res.status).toBe(tc.expectedStatus)
    }
  })

  test('Fix Cycle 1 regressions: requires matching subscriptionRef on charge.refunded/charge.disputed and enriches missing period on out-of-order subscription.created without regressing state', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    // 1. Reversed delivery: period-less checkout.completed arrives FIRST at BASE_TIME + 5_000.
    const checkoutFirst = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '1'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_ooo_checkout_first',
        eventType: 'checkout.completed',
        occurredAt: BASE_TIME + 5_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: 'sub_ooo_1',
        checkoutSessionRef: 'cs_test_ooo_1',
        ownerUserRef: String(userIdA),
        planTier: 'studio',
        billingInterval: 'annual',
        subscriptionStatus: 'active',
        currentPeriodEndAt: null,
      }),
    })
    expect(checkoutFirst).toMatchObject({ applied: true, outcome: 'applied', generation: 1 })

    // 2. Earlier-timestamped subscription.created arrives SECOND (occurredAt: BASE_TIME + 1_000)
    // with currentPeriodStartAt and currentPeriodEndAt -> enriches ONLY missing period boundaries
    // without regressing planTier/billingInterval/status/lastEventCreatedMs/lastProviderEventId!
    const subCreatedSecond = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '2'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_ooo_sub_created_second',
        eventType: 'subscription.created',
        occurredAt: BASE_TIME + 1_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: 'sub_ooo_1',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'trialing',
        currentPeriodStartAt: BASE_TIME,
        currentPeriodEndAt: PERIOD_END_30D,
      }),
    })
    expect(subCreatedSecond).toMatchObject({
      duplicate: false,
      applied: true,
      outcome: 'applied',
      generation: 2,
    })

    const subRowAfterEnrich = await t.run(async ctx =>
      await ctx.db
        .query('learnM3BillingSubscriptions')
        .withIndex('by_user', q => q.eq('userId', userIdA))
        .unique(),
    )
    expect(subRowAfterEnrich).toMatchObject({
      providerSubscriptionId: 'sub_ooo_1',
      planTier: 'studio',
      billingInterval: 'annual',
      status: 'active',
      currentPeriodStartMs: BASE_TIME,
      currentPeriodEndMs: PERIOD_END_30D,
      lastEventCreatedMs: BASE_TIME + 5_000,
      lastProviderEventId: 'evt_ooo_checkout_first',
      generation: 2,
    })

    // 3. A genuinely stale event trying to downgrade an ALREADY period-populated subscription is STILL ignored_stale!
    const staleDowngrade = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '3'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_ooo_stale_downgrade',
        eventType: 'subscription.updated',
        occurredAt: BASE_TIME + 2_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: 'sub_ooo_1',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'canceled_at_period_end',
        currentPeriodEndAt: PERIOD_END_60D,
        cancelAtPeriodEnd: true,
      }),
    })
    expect(staleDowngrade).toMatchObject({
      duplicate: false,
      applied: false,
      outcome: 'ignored_stale',
    })

    // 4. charge.refunded and charge.disputed with null or mismatched subscriptionRef return ignored_unmatched
    // and leave `sub_ooo_1` completely untouched!
    for (const [idx, badChargeEvent] of [
      makeNormalizedEvent({
        eventId: 'evt_charge_refund_null_sub',
        eventType: 'charge.refunded',
        occurredAt: BASE_TIME + 10_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: null,
        chargeRef: 'ch_onetime_001',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'refunded',
        revokedImmediately: true,
        refundScope: 'full',
        currentPeriodEndAt: null,
      }),
      makeNormalizedEvent({
        eventId: 'evt_charge_refund_wrong_sub',
        eventType: 'charge.refunded',
        occurredAt: BASE_TIME + 11_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: 'sub_old_superseded_a',
        chargeRef: 'ch_old_sub_a',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'refunded',
        revokedImmediately: true,
        refundScope: 'full',
        currentPeriodEndAt: null,
      }),
      makeNormalizedEvent({
        eventId: 'evt_charge_dispute_null_sub',
        eventType: 'charge.disputed',
        occurredAt: BASE_TIME + 12_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: null,
        chargeRef: 'ch_disp_null_sub',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        revokedImmediately: true,
        currentPeriodEndAt: null,
      }),
      makeNormalizedEvent({
        eventId: 'evt_charge_dispute_wrong_sub',
        eventType: 'charge.disputed',
        occurredAt: BASE_TIME + 13_000,
        customerRef: 'cus_ooo_001',
        subscriptionRef: 'sub_old_superseded_a',
        chargeRef: 'ch_disp_old_sub_a',
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        revokedImmediately: true,
        currentPeriodEndAt: null,
      }),
    ].entries()) {
      const res = await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: String(idx + 4).repeat(64),
        event: badChargeEvent,
      })
      expect(res, badChargeEvent.eventId).toMatchObject({
        duplicate: false,
        applied: false,
        outcome: 'ignored_unmatched',
      })
    }

    // Active Studio entitlement remains intact at generation 2 BEFORE PERIOD_END_30D...
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: {
        effectiveTier: 'studio',
        isPaidActive: true,
        reason: 'paid_active',
        currentPeriodEndAt: PERIOD_END_30D,
      },
      subscriptionSummary: { generation: 2, planTier: 'studio', status: 'active' },
    })

    // ...and advancing clock to PERIOD_END_30D expires cleanly to Free thanks to out-of-order period enrichment!
    vi.setSystemTime(PERIOD_END_30D)
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: {
        effectiveTier: 'free',
        isPaidActive: false,
        reason: 'period_expired',
      },
    })
  })

  test('enforces authoritative active-subject quota on createLearningVoid (Free 2 -> Pro 64 -> Revoked 2) and stays inert when billing is off', async () => {
    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const folderId = await t.run(async ctx =>
      await ctx.db.insert('folders', {
        userId: OWNER_A.tokenIdentifier,
        name: 'Quota Test Folder',
        documentCount: 0,
        updatedAt: BASE_TIME,
      }),
    )

    // 1. Free Explorer allows 2 active subjects via real registered createLearningVoid
    const v1 = await asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Subject 1',
      idempotencyKey: 'billing-quota-v1',
    })
    const v2 = await asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Subject 2',
      idempotencyKey: 'billing-quota-v2',
    })
    expect(v1._id).toBeTruthy()
    expect(v2._id).toBeTruthy()

    // 2. 3rd active subject on Free Explorer fails closed (tier_subject_limit_reached)
    await expect(
      asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: 'Subject 3 Blocked On Free',
        idempotencyKey: 'billing-quota-v3-blocked',
      }),
    ).rejects.toThrow(/tier_subject_limit_reached/i)

    // 3. Billing OFF short-circuits with zero enforcement so 3rd active subject succeeds cleanly
    billingTestFlags.hasAny = false
    billingTestFlags.billingVault = false
    const v3Off = await asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Subject 3 While Billing Off',
      idempotencyKey: 'billing-quota-v3-off',
    })
    expect(v3Off._id).toBeTruthy()

    // Re-enable billing: Free learner now has 3 active subjects -> 4th fails closed until upgraded to Harness Pro
    billingTestFlags.hasAny = true
    billingTestFlags.billingVault = true
    await expect(
      asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: 'Subject 4 Blocked On Free',
        idempotencyKey: 'billing-quota-v4-blocked',
      }),
    ).rejects.toThrow(/tier_subject_limit_reached/i)

    // 4. Active Harness Pro webhook unlocks creating additional active subjects (up to 64)
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_quota_void_001',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'd'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_quota_pro_001',
        customerRef: 'cus_quota_void_001',
        subscriptionRef: 'sub_quota_void_001',
        planTier: 'harness_pro',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 1_000,
      }),
    })
    const v4Pro = await asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Subject 4 On Harness Pro',
      idempotencyKey: 'billing-quota-v4-pro',
    })
    expect(v4Pro._id).toBeTruthy()

    // 5. Immediate chargeback revocation drops learner back to Free ceiling immediately
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'e'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_quota_chargeback_001',
        eventType: 'charge.disputed',
        customerRef: 'cus_quota_void_001',
        subscriptionRef: 'sub_quota_void_001',
        chargeRef: 'ch_quota_cb_001',
        subscriptionStatus: 'chargeback_revoked',
        revokedImmediately: true,
        occurredAt: BASE_TIME + 2_000,
      }),
    })
    await expect(
      asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: 'Subject 5 Blocked After Revocation',
        idempotencyKey: 'billing-quota-v5-revoked',
      }),
    ).rejects.toThrow(/tier_subject_limit_reached/i)
  })

  test('governs Studio multimodal/audio capabilities across free -> harness_pro -> studio -> grace -> expired -> revoked transitions', async () => {
    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    // 1. Free default denied for all Studio capabilities
    for (const capability of ['audio_overviews', 'oral_defense_packs', 'managed_frontier_reasoning'] as const) {
      expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, { capability })).toMatchObject({
        enabled: true,
        capability,
        effectiveTier: 'free',
        isPaidActive: false,
        allowed: false,
        reason: 'studio_tier_required',
        requiredTier: 'studio',
        upgradeRequired: true,
      })
    }

    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_studio_cap_001',
    })

    // 2. Active Harness Pro still denied for Studio capabilities
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '1'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_studio_cap_pro',
        customerRef: 'cus_studio_cap_001',
        subscriptionRef: 'sub_studio_cap_001',
        planTier: 'harness_pro',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 1_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'audio_overviews',
    })).toMatchObject({
      enabled: true,
      effectiveTier: 'harness_pro',
      isPaidActive: true,
      allowed: false,
      reason: 'studio_tier_required',
      upgradeRequired: true,
    })

    // 3. Active Studio allows all Studio capabilities
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '2'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_studio_cap_active',
        eventType: 'subscription.updated',
        customerRef: 'cus_studio_cap_001',
        subscriptionRef: 'sub_studio_cap_001',
        planTier: 'studio',
        subscriptionStatus: 'active',
        currentPeriodEndAt: PERIOD_END_30D,
        occurredAt: BASE_TIME + 2_000,
      }),
    })
    for (const capability of ['audio_overviews', 'oral_defense_packs', 'managed_frontier_reasoning'] as const) {
      expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, { capability })).toMatchObject({
        enabled: true,
        capability,
        effectiveTier: 'studio',
        isPaidActive: true,
        allowed: true,
        reason: 'capability_allowed',
        requiredTier: null,
        upgradeRequired: false,
      })
    }

    // 4. Canceled at period end stays allowed during grace period, then denies immediately at PERIOD_END_30D
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '3'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_studio_cap_cancel_grace',
        eventType: 'subscription.updated',
        customerRef: 'cus_studio_cap_001',
        subscriptionRef: 'sub_studio_cap_001',
        planTier: 'studio',
        subscriptionStatus: 'canceled_at_period_end',
        cancelAtPeriodEnd: true,
        currentPeriodEndAt: PERIOD_END_30D,
        occurredAt: BASE_TIME + 3_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'audio_overviews',
    })).toMatchObject({
      effectiveTier: 'studio',
      allowed: true,
      reason: 'capability_allowed',
    })

    vi.setSystemTime(PERIOD_END_30D)
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'audio_overviews',
    })).toMatchObject({
      effectiveTier: 'free',
      isPaidActive: false,
      allowed: false,
      reason: 'studio_tier_required',
      upgradeRequired: true,
    })

    // 5. Re-activated Studio then immediately revoked via refund denies immediately even before period end
    vi.setSystemTime(BASE_TIME + 4_000)
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '4'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_studio_cap_reactivated',
        eventType: 'subscription.updated',
        customerRef: 'cus_studio_cap_001',
        subscriptionRef: 'sub_studio_cap_001',
        planTier: 'studio',
        subscriptionStatus: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEndAt: PERIOD_END_60D,
        occurredAt: BASE_TIME + 4_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'oral_defense_packs',
    })).toMatchObject({ allowed: true, effectiveTier: 'studio' })

    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '5'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_studio_cap_refunded',
        eventType: 'charge.refunded',
        customerRef: 'cus_studio_cap_001',
        subscriptionRef: 'sub_studio_cap_001',
        chargeRef: 'ch_studio_refund_001',
        planTier: 'studio',
        subscriptionStatus: 'refunded',
        revokedImmediately: true,
        refundScope: 'full',
        occurredAt: BASE_TIME + 5_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.evaluateStudioCapabilityEntitlement, {
      capability: 'oral_defense_packs',
    })).toMatchObject({
      effectiveTier: 'free',
      isPaidActive: false,
      allowed: false,
      reason: 'studio_tier_required',
    })
  })

  test('computes daily hosted tutor turn quota strictly from authoritative hosted reservations (P1 #1 + P2 #4): excludes BYOK/MCP/fresh resets and enforces Free (25) -> Pro (150) -> Studio (300) -> Revoked (25)', async () => {
    billingTestFlags.m3RemoteMcp = true
    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    // Seed a session + yesterday reservations + released pre-dispatch reservations + MCP progressive_hint turns + fresh resets
    const seededSession = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', {
        userId: OWNER_A.tokenIdentifier,
        name: 'Tutor Quota Folder',
        documentCount: 0,
        updatedAt: BASE_TIME,
      })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Tutor Quota Subject',
        status: 'active',
        revision: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId,
        revision: 1,
        createdAt: BASE_TIME,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER_A.tokenIdentifier,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId,
        order: 1,
        title: 'Quota Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId,
        revision: 1,
        createdAt: BASE_TIME,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'active',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanRevisionId,
        primaryObjectiveId: objectiveId,
        placementKind: 'learning',
        status: 'in_progress',
        scheduledStartAt: BASE_TIME,
        scheduledEndAt: BASE_TIME + 25 * 60_000,
        timezone: 'UTC',
        offsetMinutes: 0,
        effectiveDurationMinutes: 25,
        revision: 1,
      })

      const yesterdayMs = BASE_TIME - 24 * 60 * 60 * 1000
      const yesterdayKey = new Date(yesterdayMs).toISOString().slice(0, 10)
      for (let i = 0; i < 5; i++) {
        await ctx.db.insert('learnM3BillingHostedTutorReservations', {
          userId,
          utcDayKey: yesterdayKey,
          reservationKey: `yesterday-hosted-${i + 1}`,
          status: 'consumed',
          outcomeReason: 'recorded',
          createdAt: yesterdayMs + i * 1_000,
          updatedAt: yesterdayMs + i * 1_000,
          finalizedAt: yesterdayMs + i * 1_000,
        })
      }

      // Raw learnSessionTutorTurns (e.g. BYOK / legacy / fresh resets) must NOT consume hosted quota
      for (let i = 0; i < 10; i++) {
        await ctx.db.insert('learnSessionTutorTurns', {
          storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          studySessionId,
          learningVoidId,
          objectiveId,
          stepKey: 'step-1',
          attemptCycle: 1,
          turnSequence: i + 1,
          action: i === 9 ? 'fresh_independent_problem' : 'explain_simpler',
          currentHintTierAfter: 0,
          assistedAttemptContaminated: false,
          provenanceTier: 'T2',
          provenanceLabel: 'not source-checked',
          t2TeachingUse: 'analogy',
          awardsMastery: false,
          tutorResponse: `External or BYOK turn ${i + 1}`,
          citedSourceSnapshotIds: [],
          pinnedSourceSnapshotIds: [],
          createdAt: BASE_TIME - 30_000 + i * 1_000,
        })
      }

      return { studySessionId }
    })

    // Reserve 24 hosted turns via real registered atomic reservation mutation (and finalize 1 as released not_dispatched to confirm release doesn't count)
    const releasedRes = await asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
      reservationKey: 'released-pre-dispatch-001',
    })
    expect(releasedRes).toMatchObject({ enabled: true, allowed: true, turnsUsedToday: 1, remainingTurns: 24 })
    expect(await asA.mutation(api.learnM3Billing.finalizeHostedTutorTurnReservation, {
      reservationKey: 'released-pre-dispatch-001',
      outcome: 'released',
      reason: 'not_dispatched',
    })).toMatchObject({ enabled: true, status: 'released', alreadyFinalized: false })
    // Conflicting transition (`released` -> `consumed`) fails closed!
    await expect(
      asA.mutation(api.learnM3Billing.finalizeHostedTutorTurnReservation, {
        reservationKey: 'released-pre-dispatch-001',
        outcome: 'consumed',
        reason: 'recorded',
      }),
    ).rejects.toThrow(/already finalized/i)
    // Duplicate reservationKey reuse fails closed!
    await expect(
      asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
        reservationKey: 'released-pre-dispatch-001',
      }),
    ).rejects.toThrow(/already used/i)

    for (let i = 0; i < 24; i++) {
      const r = await asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
        reservationKey: `hosted-day-slot-${String(i + 1).padStart(3, '0')}`,
      })
      expect(r).toMatchObject({ enabled: true, allowed: true, turnsUsedToday: i + 1 })
      if (i < 23) {
        await asA.mutation(api.learnM3Billing.finalizeHostedTutorTurnReservation, {
          reservationKey: `hosted-day-slot-${String(i + 1).padStart(3, '0')}`,
          outcome: 'consumed',
          reason: i === 22 ? 'provider_output_rejected' : 'recorded',
        })
      }
    }

    // At 24/25: 1 remaining slot left. Reserve the 25th -> succeeds; 26th -> denied!
    const slot25 = await asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
      reservationKey: 'hosted-day-slot-025',
    })
    expect(slot25).toMatchObject({ enabled: true, allowed: true, turnsUsedToday: 25, remainingTurns: 0 })

    const slot26Denied = await asA.mutation(api.learnM3Billing.reserveHostedTutorTurn, {
      reservationKey: 'hosted-day-slot-026',
    })
    expect(slot26Denied).toMatchObject({
      enabled: true,
      allowed: false,
      reservationKey: null,
      effectiveTier: 'free',
      reason: 'daily_tutor_turn_limit_reached',
      turnsUsedToday: 25,
      dailyLimit: 25,
      remainingTurns: 0,
      upgradeRequired: true,
    })

    // Free Explorer capped at 25/25
    expect(await asA.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})).toMatchObject({
      enabled: true,
      effectiveTier: 'free',
      allowed: false,
      reason: 'daily_tutor_turn_limit_reached',
      turnsUsedToday: 25,
      dailyLimit: 25,
      remainingTurns: 0,
      upgradeRequired: true,
    })

    // Upgrade to Harness Pro -> 25/150 allowed
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_tutor_quota_001',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '6'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_tutor_quota_pro',
        customerRef: 'cus_tutor_quota_001',
        subscriptionRef: 'sub_tutor_quota_001',
        planTier: 'harness_pro',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 1_000,
      }),
    })

    // Record an external MCP `progressive_hint` turn via real registered `internalRecordHint` -> MUST NOT increment hosted quota!
    const mcpHintRes = await t.mutation(internal.learnM3McpTools.internalRecordHint, {
      ownerUserId: userId,
      grantId: 'grant_quota_mcp_hint',
      lane: 'remote_mcp',
      input: {
        studySessionId: encodeM3ExternalId(String(seededSession.studySessionId)),
        expectedSessionRevision: 1,
        hintTierCode: 'H1_question',
        stepKey: 'step-1',
        idempotencyKey: 'mcp-hint-does-not-burn-hosted-quota',
      },
    })
    expect(mcpHintRes.ok).toBe(true)

    expect(await asA.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})).toMatchObject({
      enabled: true,
      effectiveTier: 'harness_pro',
      allowed: true,
      reason: 'within_quota',
      turnsUsedToday: 25,
      dailyLimit: 150,
      remainingTurns: 125,
      upgradeRequired: false,
    })

    // Upgrade to Studio -> 25/300 allowed
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '7'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_tutor_quota_studio',
        eventType: 'subscription.updated',
        customerRef: 'cus_tutor_quota_001',
        subscriptionRef: 'sub_tutor_quota_001',
        planTier: 'studio',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 2_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})).toMatchObject({
      effectiveTier: 'studio',
      allowed: true,
      turnsUsedToday: 25,
      dailyLimit: 300,
      remainingTurns: 275,
    })

    // Immediate revocation -> immediately drops back to Free 25/25 denied
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: '8'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_tutor_quota_revoked',
        eventType: 'charge.refunded',
        customerRef: 'cus_tutor_quota_001',
        subscriptionRef: 'sub_tutor_quota_001',
        chargeRef: 'ch_tutor_ref_001',
        planTier: 'studio',
        subscriptionStatus: 'refunded',
        revokedImmediately: true,
        refundScope: 'full',
        occurredAt: BASE_TIME + 3_000,
      }),
    })
    expect(await asA.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})).toMatchObject({
      effectiveTier: 'free',
      allowed: false,
      reason: 'daily_tutor_turn_limit_reached',
      turnsUsedToday: 25,
      dailyLimit: 25,
      remainingTurns: 0,
      upgradeRequired: true,
    })
  })

  test('enforces subject admission across learnV2Upgrade, learnM2ExpandingMaps, and the 64-total-row portfolio boundary with 1 inactive row (P2 #5)', async () => {
    billingTestFlags.m2DailyLoop = true
    billingTestFlags.m2ExpandingMaps = true
    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const { folderId, legacyCourseId, eligibleInactiveParentId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', {
        userId: OWNER_A.tokenIdentifier,
        name: 'Subject Admission Folder',
        documentCount: 0,
        updatedAt: BASE_TIME,
      })
      const documentId = await ctx.db.insert('documents', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        filename: 'notes.pdf',
        status: 'success',
        fileSize: 256,
        r2Key: 'owner/folder/notes.pdf',
        contentHash: 'a'.repeat(64),
        sourceRevision: `sha256:${'a'.repeat(64)}`,
      })
      const legacyCourseId = await ctx.db.insert('courses', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Legacy Calculus Course',
        sourceType: 'folder',
        sourceConfidence: { docCount: 1, webPercent: 0 },
        pace: 'steady',
        outlineSections: [{
          title: 'Limits',
          description: 'Core limits',
          knowledgeType: 'concept',
          order: 0,
        }],
        completedSectionCount: 0,
        totalSectionCount: 1,
        webSearchEnabled: false,
        status: 'ready',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      // Two active voids occupying Free Explorer's 2 active slots
      await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Active Subject 1',
        status: 'active',
        revision: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Active Subject 2',
        status: 'active',
        revision: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      // One eligible COMPLETED (inactive) parent void for Expanding Maps progression
      const eligibleInactiveParentId = await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Completed Foundations Subject',
        status: 'completed',
        revision: 1,
        createdAt: BASE_TIME - 14 * 86_400_000,
        updatedAt: BASE_TIME - 86_400_000,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: eligibleInactiveParentId,
        revision: 1,
        createdAt: BASE_TIME - 14 * 86_400_000,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER_A.tokenIdentifier,
        blueprintId,
        learningVoidId: eligibleInactiveParentId,
        revision: 1,
        recordRevision: 1,
        status: 'active',
        desiredDepth: 'overview',
        mode: 'understand',
        sourcePolicy: 'folder_only',
        sessionMinutes: 25,
        createdAt: BASE_TIME - 14 * 86_400_000,
        updatedAt: BASE_TIME - 86_400_000,
      })
      await ctx.db.patch(eligibleInactiveParentId, { activeBlueprintRevisionId: blueprintRevisionId })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: eligibleInactiveParentId,
        origin: 'folder_document',
        externalKey: `doc:${String(documentId)}`,
        folderDocumentId: documentId,
        title: 'Course Notes',
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: eligibleInactiveParentId,
        sourceIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: 'a'.repeat(64),
        sourceRevision: 'doc.r1',
        createdAt: BASE_TIME - 14 * 86_400_000,
        updatedAt: BASE_TIME - 14 * 86_400_000,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER_A.tokenIdentifier,
        sourceSnapshotId,
        locator: 'p:1',
        excerpt: 'Core theorem notes.',
        rightsStatus: 'permitted',
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId,
        stableKey: 'obj-1',
        order: 0,
        title: 'Core objective',
        capability: 'Apply core theorem',
        depth: 'foundational',
        assessmentContract: {
          version: LEARN_V2_ASSESSMENT_V2_VERSION,
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: 'Show steps.',
          passingScorePercent: 80,
          criteria: [{ key: 'c1', description: 'Applies theorem', weightPercent: 100 }],
          essentialCriterionKeys: ['c1'],
        },
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER_A.tokenIdentifier,
        objectiveId,
        sourceSnapshotId,
        coverage: 'strong',
      })
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: BASE_TIME - 10 * 86_400_000,
        idempotencyKey: `attempt-indep-${String(objectiveId)}`,
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        sourceSnapshotIdsJson: JSON.stringify([String(sourceSnapshotId)]),
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: eligibleInactiveParentId,
        blueprintRevisionId,
        objectiveId,
        scopeKey: `scope:${String(blueprintRevisionId)}:${String(objectiveId)}`,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        rung: 'independent',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        independentAttainedAtUtcMs: BASE_TIME - 10 * 86_400_000,
        independentBasis: [],
        retainedBasis: [],
        lastDecisionSequence: 1,
        lastVerifiedResultAtUtcMs: BASE_TIME - 10 * 86_400_000,
        createdAt: BASE_TIME - 10 * 86_400_000,
        updatedAt: BASE_TIME - 10 * 86_400_000,
      })
      return { folderId, legacyCourseId, eligibleInactiveParentId }
    })

    // 1. Free learner at 2/2 active subjects CANNOT upgrade legacy course into 3rd draft
    await expect(
      asA.mutation(api.learnV2Upgrade.upgradeLegacyCourse, {
        legacyCourseId,
        idempotencyKey: 'upgrade-blocked-free-2of2',
      }),
    ).rejects.toThrow(/tier_subject_limit_reached/i)

    // 2. Free learner at 2/2 active subjects CANNOT advance an eligible INACTIVE parent into a 3rd active child
    await expect(
      asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
        learningVoidId: eligibleInactiveParentId,
        idempotencyKey: 'advance-blocked-free-2of2',
        parentLifecycleAfterAdvance: 'maintenance',
      }),
    ).rejects.toThrow(/tier_subject_limit_reached/i)

    // 3. Upgrade learner to Harness Pro -> upgradeLegacyCourse AND advanceMissionToNextLevel BOTH succeed!
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_p2_5_pro',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'a'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_p2_5_pro_active',
        customerRef: 'cus_p2_5_pro',
        subscriptionRef: 'sub_p2_5_pro',
        planTier: 'harness_pro',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 1_000,
      }),
    })

    const upgraded = await asA.mutation(api.learnV2Upgrade.upgradeLegacyCourse, {
      legacyCourseId,
      idempotencyKey: 'upgrade-allowed-pro',
    })
    expect(upgraded._id).toBeTruthy()

    const advanced = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligibleInactiveParentId,
      idempotencyKey: 'advance-allowed-pro',
      parentLifecycleAfterAdvance: 'maintenance',
    })
    expect(advanced).toMatchObject({ enabled: true })

    // 4. 64-total-row boundary with 1 inactive row: seed up to 64 total learningVoids (63 active + 1 paused/inactive)
    const pausedVoidId = await t.run(async (ctx) => {
      const existingVoids = await ctx.db
        .query('learningVoids')
        .withIndex('by_owner_pilot', q => q.eq('userId', OWNER_A.tokenIdentifier).eq('pilotScoped', undefined))
        .collect()
      // existingVoids has 5 rows (2 active + 1 completed/maintenance parent + 1 upgraded draft + 1 child draft)
      const needed = 64 - existingVoids.length
      for (let i = 0; i < needed; i++) {
        await ctx.db.insert('learningVoids', {
          userId: OWNER_A.tokenIdentifier,
          folderId,
          title: `Filler Subject ${i + 1}`,
          status: 'active',
          revision: 1,
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME,
        })
      }
      // Ensure the completed parent has a paused profile so total = 64, active = 63
      const parentProfile = await ctx.db
        .query('learnSubjectPortfolioProfiles')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier).eq('learningVoidId', eligibleInactiveParentId))
        .unique()
      if (parentProfile) {
        await ctx.db.patch(parentProfile._id, { lifecycle: 'paused' })
      }
      return eligibleInactiveParentId
    })

    // Creating a 65th portfolio row MUST FAIL CLOSED with portfolio_subject_ceiling_reached even with 1 inactive row!
    await expect(
      asA.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: '65th Row Must Fail Closed',
        idempotencyKey: 'create-65th-blocked',
      }),
    ).rejects.toThrow(/portfolio_subject_ceiling_reached/i)

    // Meanwhile, reactivating the existing 64th paused row via upsertSubjectPortfolioSettings SUCCEEDS (stays at 64 total)!
    const reactivated = await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: pausedVoidId,
      lifecycle: 'active',
      priority: 'medium',
    })
    expect(reactivated).toMatchObject({ enabled: true })
  })

  test('enforces Studio entitlement at convex/audioOverviewJobs.request when billing is enabled and preserves untouched off-mode behavior (P2 #7)', async () => {
    const jobSecret = 'test-audio-overview-job-secret-32-chars'
    vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', jobSecret)

    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const { folderId, roomId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', {
        userId: OWNER_A.tokenIdentifier,
        name: 'Audio Folder',
        documentCount: 1,
        updatedAt: BASE_TIME,
      })
      await ctx.db.insert('documents', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        filename: 'lecture.pdf',
        status: 'success',
        fileSize: 512,
        r2Key: 'owner/folder/lecture.pdf',
        contentHash: 'b'.repeat(64),
        sourceRevision: `sha256:${'b'.repeat(64)}`,
      })
      const roomId = await ctx.db.insert('audioOverviewRooms', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        title: 'Default Room',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      return { folderId, roomId }
    })

    const makeRequestArgs = async (idempotencyKey: string) => ({
      folderId,
      roomId,
      scope: { mode: 'folder' as const },
      preferences: { lengthMinutes: 5 as const, complexity: 'beginner' as const },
      voiceProfile: { hostA: 'asteria' as const, hostB: 'orion' as const },
      hostNames: { hostA: 'Maya', hostB: 'Leo' },
      idempotencyKey,
      capability: await deriveAudioOverviewJobCapability(jobSecret, OWNER_A.tokenIdentifier, idempotencyKey),
    })

    // 1. Billing enabled: Free learner DENIED with zero jobs/tasks created
    await expect(
      asA.mutation(api.audioOverviewJobs.request, await makeRequestArgs('audio_req_free_denied_001')),
    ).rejects.toThrow(/Studio subscription is required.*studio_tier_required/i)
    expect(await t.run(ctx => ctx.db.query('audioOverviewJobs').collect())).toHaveLength(0)

    // 2. Billing enabled: Active Harness Pro learner STILL DENIED
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_audio_studio_001',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'c'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_audio_pro_active',
        customerRef: 'cus_audio_studio_001',
        subscriptionRef: 'sub_audio_001',
        planTier: 'harness_pro',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 1_000,
      }),
    })
    await expect(
      asA.mutation(api.audioOverviewJobs.request, await makeRequestArgs('audio_req_pro_denied_002')),
    ).rejects.toThrow(/Studio subscription is required.*studio_tier_required/i)
    expect(await t.run(ctx => ctx.db.query('audioOverviewJobs').collect())).toHaveLength(0)

    // 3. Billing enabled: Active Studio learner ALLOWED with independent budget reservation preserved!
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'd'.repeat(64),
      event: makeNormalizedEvent({
        eventId: 'evt_audio_studio_active',
        eventType: 'subscription.updated',
        customerRef: 'cus_audio_studio_001',
        subscriptionRef: 'sub_audio_001',
        planTier: 'studio',
        subscriptionStatus: 'active',
        occurredAt: BASE_TIME + 2_000,
      }),
    })
    const studioJob = await asA.mutation(api.audioOverviewJobs.request, await makeRequestArgs('audio_req_studio_ok_003'))
    expect(studioJob.status).toBe('accepted')
    expect(studioJob.budget.reservedMicrousd).toBeGreaterThan(0)
    expect(studioJob.quota.used).toBe(1)

    // 4. Billing OFF: Free learner on untouched off-mode path succeeds cleanly
    billingTestFlags.hasAny = false
    billingTestFlags.billingVault = false
    await t.run(async (ctx) => {
      // Mark previous task completed so active-task guard allows a new request in off-mode check
      await ctx.db.patch(studioJob.taskId, { status: 'completed' })
    })
    // Revoke subscription while testing off-mode (off-mode must ignore billing entirely)
    const offModeJob = await asA.mutation(api.audioOverviewJobs.request, await makeRequestArgs('audio_req_off_mode_ok_004'))
    expect(offModeJob.status).toBe('accepted')
  })
})
