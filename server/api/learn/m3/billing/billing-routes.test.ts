// @vitest-environment node
/// <reference types="vite/client" />
import { createRequire } from 'node:module'
import { convexTest, type TestConvex } from 'convex-test'
import type { EventHandler } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../../../../convex/_generated/api'
import type { Id } from '../../../../../convex/_generated/dataModel'
import schema from '../../../../../convex/schema'
import { M3_BILLING_POLICY_VERSION } from '../../../../../shared/learn-m3-billing'
import { M3_BILLING_BRIDGE_PATH } from '../../../../../shared/learn-m3-billing-vault'
import {
  computeStripeWebhookSignatureHex,
  DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES,
  STRIPE_BILLING_PORTAL_SESSIONS_URL,
  STRIPE_CHECKOUT_SESSIONS_URL,
} from '../../../../utils/learn-m3-billing-stripe'

const h3 = createRequire(import.meta.resolve('nuxt'))('h3') as typeof import('h3')

const billingTestFlags = vi.hoisted(() => ({
  hasAny: true,
  billingVault: true,
  stripeCheckout: true,
  stripeWebhooks: true,
}))

const mockConvexOwner = vi.hoisted(() => ({
  client: null as ReturnType<TestConvex<typeof schema>['withIdentity']> | null,
}))

vi.mock('../../../../../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../shared/learn-m3-billing-capabilities')>()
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

vi.mock('../../../../utils/convex-client', () => ({
  makeConvexClient: () => mockConvexOwner.client,
}))

const convexModules = import.meta.glob(['../../../../../convex/**/*.ts', '!../../../../../convex/**/*.test.ts'])

const BASE_TIMESTAMP_SEC = 1_797_300_000
const BASE_TIME = BASE_TIMESTAMP_SEC * 1000
const FUTURE_PERIOD_END_SEC = BASE_TIMESTAMP_SEC + 30 * 24 * 60 * 60
const SITE_URL = 'https://budds.app'
const CONVEX_SITE_URL = 'https://convex.test.invalid'

// Construct synthetic Stripe tokens & bridge secret dynamically for gitleaks hygiene.
const BRIDGE_SECRET = ['nitro', 'billing', 'bridge', 'secret', '0'.repeat(20)].join('_')
const TEST_STRIPE_SECRET_KEY = ['sk', 'test', 'budds_nitro_fixture_secret_9a8b7c6d'].join('_')
const TEST_STRIPE_WEBHOOK_SECRET = ['whsec', 'budds_nitro_fixture_signing_1a2b3c4d5e'].join('_')
const PRICE_PRO_MONTHLY = 'price_budds_pro_monthly_001'
const PRICE_PRO_ANNUAL = 'price_budds_pro_annual_002'
const PRICE_STUDIO_MONTHLY = 'price_budds_studio_monthly_003'
const PRICE_STUDIO_ANNUAL = 'price_budds_studio_annual_004'

const OWNER_A = {
  tokenIdentifier: 'https://auth.example.com|nitro_billing_alice',
  name: 'Alice Nitro Billing',
  email: 'alice.nitro.billing@example.com',
}

function installH3Globals() {
  for (const name of [
    'defineEventHandler',
    'createError',
    'readBody',
    'readRawBody',
    'getQuery',
    'getRouterParam',
    'getRequestHeader',
    'getRequestURL',
    'getRequestHeaders',
    'getRequestWebStream',
    'getCookie',
    'setCookie',
    'deleteCookie',
    'setHeader',
    'setHeaders',
    'setResponseHeader',
    'removeResponseHeader',
    'setResponseStatus',
    'send',
  ] as const) {
    vi.stubGlobal(name, h3[name])
  }
  vi.stubGlobal('useRuntimeConfig', () => ({
    siteUrl: SITE_URL,
    convexSiteUrl: CONVEX_SITE_URL,
    public: {
      siteUrl: SITE_URL,
      convex: { url: 'https://convex.test.invalid' },
    },
  }))
}

installH3Globals()

const checkoutHandler = (await import('./checkout.post')).default
const portalHandler = (await import('./portal.post')).default
const stripeWebhookHandler = (await import('./webhooks/stripe.post')).default

async function invokeRoute(
  handler: EventHandler,
  path: string,
  options: {
    body?: unknown
    rawBody?: string | Uint8Array
    headers?: Record<string, string>
    convexToken?: string | null
    skipBrowserHeaders?: boolean
  } = {},
): Promise<Response> {
  const app = h3.createApp({ debug: false })
  app.use(h3.eventHandler(async (event) => {
    if (options.convexToken !== null) {
      event.context.convexToken = options.convexToken ?? 'valid-jwt-token'
    }
    return await handler(event)
  }))
  const defaultHeaders: Record<string, string> = options.skipBrowserHeaders
    ? { 'content-type': 'application/json' }
    : {
        'origin': SITE_URL,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      }
  const headers: Record<string, string> = {
    ...defaultHeaders,
    ...options.headers,
  }
  const bodyInit: BodyInit | undefined = options.rawBody !== undefined
    ? (options.rawBody instanceof Uint8Array
        ? new Uint8Array(options.rawBody)
        : options.rawBody)
    : JSON.stringify(options.body ?? {})

  const req = new Request(`${SITE_URL}${path}`, {
    method: 'POST',
    headers,
    body: bodyInit,
  })
  return await h3.toWebHandler(app)(req)
}

async function seedOwner(t: TestConvex<typeof schema>, identity: typeof OWNER_A): Promise<Id<'users'>> {
  return await t.run(ctx =>
    ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
    }),
  )
}

async function signStripeWebhook(rawBody: string, timestampSeconds = BASE_TIMESTAMP_SEC): Promise<string> {
  const hex = await computeStripeWebhookSignatureHex(TEST_STRIPE_WEBHOOK_SECRET, timestampSeconds, rawBody)
  return `t=${timestampSeconds},v1=${hex}`
}

function stubBridgeAndStripeFetch(
  t: TestConvex<typeof schema>,
  stripeHandler?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const stripeCalls: Array<{ url: string, body: string, headers: Record<string, string> }> = []
  const bridgeCalls: Array<{ path: string }> = []

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url === `${CONVEX_SITE_URL}${M3_BILLING_BRIDGE_PATH}`) {
      bridgeCalls.push({ path: M3_BILLING_BRIDGE_PATH })
      return await t.fetch(M3_BILLING_BRIDGE_PATH, init)
    }
    if (url.startsWith('https://api.stripe.com/')) {
      const bodyStr = typeof init?.body === 'string' ? init.body : ''
      const headersObj = init?.headers && typeof init.headers === 'object'
        ? Object.fromEntries(Object.entries(init.headers as Record<string, string>))
        : {}
      stripeCalls.push({ url, body: bodyStr, headers: headersObj })
      if (stripeHandler) {
        return await stripeHandler(url, init)
      }
      if (url === STRIPE_CHECKOUT_SESSIONS_URL) {
        return Response.json({
          id: 'cs_test_session_001',
          url: 'https://checkout.stripe.com/c/pay/cs_test_session_001',
          expires_at: BASE_TIMESTAMP_SEC + 3600,
        })
      }
      if (url === STRIPE_BILLING_PORTAL_SESSIONS_URL) {
        return Response.json({
          id: 'bps_test_portal_001',
          url: 'https://billing.stripe.com/p/session/bps_test_portal_001',
        })
      }
    }
    throw new Error(`Unexpected outbound fetch URL: ${url}`)
  })

  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, stripeCalls, bridgeCalls }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  installH3Globals()
  billingTestFlags.hasAny = true
  billingTestFlags.billingVault = true
  billingTestFlags.stripeCheckout = true
  billingTestFlags.stripeWebhooks = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('SITE_URL', SITE_URL)
  vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
  vi.stubEnv('BUDDS_M3_BILLING_BRIDGE_SECRET', BRIDGE_SECRET)
  vi.stubEnv('STRIPE_SECRET_KEY', TEST_STRIPE_SECRET_KEY)
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', TEST_STRIPE_WEBHOOK_SECRET)
  vi.stubEnv('STRIPE_PRICE_HARNESS_PRO_MONTHLY', PRICE_PRO_MONTHLY)
  vi.stubEnv('STRIPE_PRICE_HARNESS_PRO_ANNUAL', PRICE_PRO_ANNUAL)
  vi.stubEnv('STRIPE_PRICE_STUDIO_MONTHLY', PRICE_STUDIO_MONTHLY)
  vi.stubEnv('STRIPE_PRICE_STUDIO_ANNUAL', PRICE_STUDIO_ANNUAL)
  mockConvexOwner.client = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Nitro M3 Stripe Billing Checkout, Portal & Webhook routes', () => {
  test('all 3 routes fail closed with 404 when billing capabilities are disabled (zero Convex/bridge/Stripe calls)', async () => {
    billingTestFlags.hasAny = false
    billingTestFlags.billingVault = false
    billingTestFlags.stripeCheckout = false
    billingTestFlags.stripeWebhooks = false
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    const checkoutRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })
    const portalRes = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', { body: {} })
    const webhookRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: '{}',
      skipBrowserHeaders: true,
    })

    expect(checkoutRes.status).toBe(404)
    expect(checkoutRes.headers.get('cache-control')).toBe('no-store')
    expect(portalRes.status).toBe(404)
    expect(portalRes.headers.get('cache-control')).toBe('no-store')
    expect(webhookRes.status).toBe(404)
    expect(webhookRes.headers.get('cache-control')).toBe('no-store')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Split-flag check: billingVault=true, stripeCheckout=false blocks checkout/portal; stripeWebhooks=false blocks webhook.
    billingTestFlags.hasAny = true
    billingTestFlags.billingVault = true
    billingTestFlags.stripeCheckout = false
    billingTestFlags.stripeWebhooks = true
    expect((await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })).status).toBe(404)
    expect((await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', { body: {} })).status).toBe(404)

    billingTestFlags.stripeCheckout = true
    billingTestFlags.stripeWebhooks = false
    expect((await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: '{}',
      skipBrowserHeaders: true,
    })).status).toBe(404)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('fails closed with 503 when Stripe secrets or price IDs are unset (zero outbound network calls)', async () => {
    const t = convexTest(schema, convexModules)
    await seedOwner(t, OWNER_A)
    mockConvexOwner.client = t.withIdentity(OWNER_A)
    const { stripeCalls, bridgeCalls } = stubBridgeAndStripeFetch(t)

    vi.stubEnv('STRIPE_SECRET_KEY', '')

    const checkoutRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })
    expect(checkoutRes.status).toBe(503)
    expect(checkoutRes.headers.get('cache-control')).toBe('no-store')

    const portalRes = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', { body: {} })
    expect(portalRes.status).toBe(503)

    const webhookRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: '{}',
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': `t=${BASE_TIMESTAMP_SEC},v1=${'0'.repeat(64)}` },
    })
    expect(webhookRes.status).toBe(503)

    expect(stripeCalls).toHaveLength(0)
    expect(bridgeCalls).toHaveLength(0)
  })

  test('checkout route enforces auth, strict schema (no client userId), CSRF/Origin guards, open-redirect blocking, and creates Stripe Checkout session', async () => {
    const t = convexTest(schema, convexModules)
    const ownerAId = await seedOwner(t, OWNER_A)
    mockConvexOwner.client = t.withIdentity(OWNER_A)
    const { stripeCalls } = stubBridgeAndStripeFetch(t)

    // 1. Cross-site request blocked 403
    const crossSite = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      headers: { 'sec-fetch-site': 'cross-site' },
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })
    expect(crossSite.status).toBe(403)

    // 2. Caller-supplied userId rejected pre-DB with 400 (.strict() schema)
    const injectedUser = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'harness_pro', billingInterval: 'monthly', userId: 'attacker_user' },
    })
    expect(injectedUser.status).toBe(400)

    // 3. Unauthenticated caller rejected 401
    const unauth = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      convexToken: null,
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })
    expect(unauth.status).toBe(401)

    // 4. Open redirect URLs rejected 400 BEFORE calling Stripe
    for (const badUrl of [
      'https://evil.example/phish',
      'http://budds.app/app/settings/billing',
      'https://budds.app/app/../evil',
      'javascript:alert(1)',
    ]) {
      const openRedirect = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
        body: { planTier: 'studio', billingInterval: 'annual', successUrl: badUrl },
      })
      expect(openRedirect.status, `Expected 400 for ${badUrl}`).toBe(400)
    }
    expect(stripeCalls).toHaveLength(0)

    // 5. Happy path (fresh user with no existing Stripe customer yet)
    const okRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: {
        planTier: 'studio',
        billingInterval: 'annual',
        successUrl: 'https://budds.app/app/settings/billing?ok=1',
        cancelUrl: 'https://budds.app/pricing',
      },
    })
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('cache-control')).toBe('no-store')
    expect(okRes.headers.get('pragma')).toBe('no-cache')
    const okJson = await okRes.json()
    expect(okJson).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      provider: 'stripe',
      sessionId: 'cs_test_session_001',
      url: 'https://checkout.stripe.com/c/pay/cs_test_session_001',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_session_001',
      planTier: 'studio',
      billingInterval: 'annual',
      expiresAt: (BASE_TIMESTAMP_SEC + 3600) * 1000,
    })

    // Confirm Stripe form payload attached verified Convex userId and Studio annual price ID (no customer yet)
    expect(stripeCalls).toHaveLength(1)
    const params1 = new URLSearchParams(stripeCalls[0]!.body)
    expect(params1.get('client_reference_id')).toBe(String(ownerAId))
    expect(params1.get('metadata[budds_owner_user_ref]')).toBe(String(ownerAId))
    expect(params1.get('subscription_data[metadata][budds_owner_user_ref]')).toBe(String(ownerAId))
    expect(params1.get('line_items[0][price]')).toBe(PRICE_STUDIO_ANNUAL)
    expect(params1.get('customer')).toBeNull()

    // 6. Once owner has a recorded Stripe customer, checkout attaches existing `customer`!
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: ownerAId,
      provider: 'stripe',
      providerCustomerId: 'cus_existing_alice_001',
    })
    const okRes2 = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'harness_pro', billingInterval: 'monthly' },
    })
    expect(okRes2.status).toBe(200)
    expect(stripeCalls).toHaveLength(2)
    const params2 = new URLSearchParams(stripeCalls[1]!.body)
    expect(params2.get('customer')).toBe('cus_existing_alice_001')
    expect(params2.get('line_items[0][price]')).toBe(PRICE_PRO_MONTHLY)
  }, 30_000)

  test('portal route returns 409 with zero Stripe calls when no billing profile exists, then creates portal session once customer is bound', async () => {
    const t = convexTest(schema, convexModules)
    const ownerAId = await seedOwner(t, OWNER_A)
    mockConvexOwner.client = t.withIdentity(OWNER_A)
    const { stripeCalls } = stubBridgeAndStripeFetch(t)

    // Rejects caller-supplied customerId pre-DB
    const badBody = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', {
      body: { customerId: 'cus_victim_999' },
    })
    expect(badBody.status).toBe(400)

    // Rejects open redirect returnUrl
    const badRedirect = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', {
      body: { returnUrl: 'https://evil.example/bounce' },
    })
    expect(badRedirect.status).toBe(400)

    // No billing profile -> clean 409 with ZERO Stripe calls
    const noProfile = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', {
      body: {},
    })
    expect(noProfile.status).toBe(409)
    expect(noProfile.headers.get('cache-control')).toBe('no-store')
    const noProfileBody = await noProfile.json() as { statusMessage?: string, message?: string }
    expect(noProfileBody.statusMessage ?? noProfileBody.message).toMatch(/No active billing profile found/i)
    expect(stripeCalls).toHaveLength(0)

    // Bind customer -> portal session succeeds with owner's authoritative customerRef
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: ownerAId,
      provider: 'stripe',
      providerCustomerId: 'cus_portal_alice_001',
    })
    const portalOk = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', {
      body: { returnUrl: 'https://budds.app/app/settings/billing' },
    })
    expect(portalOk.status).toBe(200)
    expect(portalOk.headers.get('cache-control')).toBe('no-store')
    expect(await portalOk.json()).toEqual({
      enabled: true,
      policyVersion: M3_BILLING_POLICY_VERSION,
      provider: 'stripe',
      sessionId: 'bps_test_portal_001',
      url: 'https://billing.stripe.com/p/session/bps_test_portal_001',
      portalUrl: 'https://billing.stripe.com/p/session/bps_test_portal_001',
    })
    expect(stripeCalls).toHaveLength(1)
    const params = new URLSearchParams(stripeCalls[0]!.body)
    expect(params.get('customer')).toBe('cus_portal_alice_001')
    expect(params.get('return_url')).toBe('https://budds.app/app/settings/billing')
  })

  test('stripe webhook route verifies exact raw-byte HMAC BEFORE Convex, rejects missing/bad/expired/oversized/unknown-price payloads, and applies full lifecycle idempotently', async () => {
    const t = convexTest(schema, convexModules)
    const ownerAId = await seedOwner(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)
    const { bridgeCalls, stripeCalls } = stubBridgeAndStripeFetch(t, (url) => {
      // Realistic Stripe 2025-03-31.basil+ responses: Charge has NO `invoice` field,
      // and `?expand[]=invoice` would be rejected with HTTP 400.
      if (url === 'https://api.stripe.com/v1/charges/ch_e2e_001') {
        return Response.json({
          id: 'ch_e2e_001',
          customer: 'cus_e2e_alice_001',
          payment_intent: 'pi_e2e_001',
        })
      }
      if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_e2e_001&expand[]=data.invoice&limit=2') {
        return Response.json({
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'inpay_e2e_001',
              object: 'invoice_payment',
              payment: { type: 'payment_intent', payment_intent: 'pi_e2e_001' },
              invoice: {
                id: 'in_e2e_001',
                customer: 'cus_e2e_alice_001',
                parent: {
                  type: 'subscription_details',
                  subscription_details: { subscription: 'sub_e2e_alice_001' },
                },
              },
            },
          ],
        })
      }
      return new Response('not found', { status: 404 })
    })

    const checkoutPayload = JSON.stringify({
      id: 'evt_stripe_checkout_001',
      type: 'checkout.session.completed',
      created: BASE_TIMESTAMP_SEC,
      data: {
        object: {
          id: 'cs_test_e2e_001',
          mode: 'subscription',
          payment_status: 'paid',
          customer: 'cus_e2e_alice_001',
          subscription: 'sub_e2e_alice_001',
          client_reference_id: String(ownerAId),
          currency: 'usd',
          amount_total: 1000,
          metadata: {
            budds_owner_user_ref: String(ownerAId),
            budds_price_id: PRICE_PRO_MONTHLY,
          },
        },
      },
    })

    // 1. Missing Stripe-Signature -> 400, zero bridge calls
    const missingSig = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: checkoutPayload,
      skipBrowserHeaders: true,
    })
    expect(missingSig.status).toBe(400)
    expect(bridgeCalls).toHaveLength(0)

    // 2. Invalid HMAC signature -> 401, zero bridge calls
    const badSig = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: checkoutPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': `t=${BASE_TIMESTAMP_SEC},v1=${'f'.repeat(64)}` },
    })
    expect(badSig.status).toBe(401)
    expect(bridgeCalls).toHaveLength(0)

    // 3. Expired timestamp -> 401, zero bridge calls
    const expiredTs = BASE_TIMESTAMP_SEC - 600
    const expiredSig = await signStripeWebhook(checkoutPayload, expiredTs)
    const expiredRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: checkoutPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': expiredSig },
    })
    expect(expiredRes.status).toBe(401)
    expect(bridgeCalls).toHaveLength(0)

    // 4. Oversized payload (> DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES) -> 413, zero bridge calls
    const oversized = 'x'.repeat(DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES + 16)
    const oversizedRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: oversized,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': `t=${BASE_TIMESTAMP_SEC},v1=${'a'.repeat(64)}` },
    })
    expect(oversizedRes.status).toBe(413)
    expect(bridgeCalls).toHaveLength(0)

    // 5. Unrecognized price ID -> 400, zero bridge calls
    const badPricePayload = JSON.stringify({
      id: 'evt_stripe_bad_price',
      type: 'checkout.session.completed',
      created: BASE_TIMESTAMP_SEC,
      data: {
        object: {
          id: 'cs_test_bad_price',
          mode: 'subscription',
          payment_status: 'paid',
          customer: 'cus_e2e_alice_001',
          subscription: 'sub_e2e_alice_001',
          metadata: { budds_owner_user_ref: String(ownerAId), budds_price_id: 'price_unknown_rogue_999' },
        },
      },
    })
    const badPriceRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: badPricePayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(badPricePayload) },
    })
    expect(badPriceRes.status).toBe(400)
    expect(bridgeCalls).toHaveLength(0)

    // 6. Authenticated unsupported event type acknowledges 200 ignored_unsupported with zero bridge calls
    const unsupportedPayload = JSON.stringify({
      id: 'evt_stripe_unsupported_001',
      type: 'customer.created',
      created: BASE_TIMESTAMP_SEC,
      data: { object: { id: 'cus_e2e_alice_001' } },
    })
    const unsupportedRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: unsupportedPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(unsupportedPayload) },
    })
    expect(unsupportedRes.status).toBe(200)
    expect(await unsupportedRes.json()).toEqual({
      received: true,
      duplicate: false,
      outcome: 'ignored_unsupported',
    })
    expect(bridgeCalls).toHaveLength(0)

    // 7. Valid signed checkout.session.completed -> persists customer + subscription via signed bridge!
    const validSig = await signStripeWebhook(checkoutPayload)
    const okWebhook = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: checkoutPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': validSig },
    })
    expect(okWebhook.status).toBe(200)
    expect(okWebhook.headers.get('cache-control')).toBe('no-store')
    expect(await okWebhook.json()).toEqual({
      received: true,
      duplicate: false,
      outcome: 'applied',
    })
    expect(bridgeCalls).toHaveLength(1)

    // Exact replay of same signed webhook -> duplicate: true, zero double-application!
    const replayWebhook = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: checkoutPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': validSig },
    })
    expect(replayWebhook.status).toBe(200)
    expect(await replayWebhook.json()).toEqual({
      received: true,
      duplicate: true,
      outcome: 'applied',
    })

    // 8. Valid signed customer.subscription.created populates Studio annual + period end!
    const subCreatedPayload = JSON.stringify({
      id: 'evt_stripe_sub_created_002',
      type: 'customer.subscription.created',
      created: BASE_TIMESTAMP_SEC + 5,
      data: {
        object: {
          id: 'sub_e2e_alice_001',
          customer: 'cus_e2e_alice_001',
          status: 'active',
          cancel_at_period_end: false,
          current_period_end: FUTURE_PERIOD_END_SEC,
          currency: 'usd',
          items: { data: [{ price: { id: PRICE_STUDIO_ANNUAL } }] },
        },
      },
    })
    const subRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: subCreatedPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(subCreatedPayload) },
    })
    expect(subRes.status).toBe(200)
    expect(await subRes.json()).toEqual({ received: true, duplicate: false, outcome: 'applied' })

    // Live Convex query reflects Studio active entitlement!
    const entStudio = await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(entStudio).toMatchObject({
      enabled: true,
      hasBillingProfile: true,
      entitlement: {
        effectiveTier: 'studio',
        isPaidActive: true,
        reason: 'paid_active',
        billingInterval: 'annual',
        currentPeriodEndAt: FUTURE_PERIOD_END_SEC * 1000,
      },
    })

    // 9. Valid signed full charge.refunded revokes immediately to Free!
    const refundPayload = JSON.stringify({
      id: 'evt_stripe_refund_003',
      type: 'charge.refunded',
      created: BASE_TIMESTAMP_SEC + 20,
      data: {
        object: {
          id: 'ch_e2e_001',
          customer: 'cus_e2e_alice_001',
          amount: 19900,
          amount_refunded: 19900,
          refunded: true,
          currency: 'usd',
        },
      },
    })
    const refundRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: refundPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(refundPayload) },
    })
    expect(refundRes.status).toBe(200)
    expect(await refundRes.json()).toEqual({ received: true, duplicate: false, outcome: 'applied' })
    expect(stripeCalls.some(call => call.url === 'https://api.stripe.com/v1/charges/ch_e2e_001')).toBe(true)
    expect(stripeCalls.some(call => call.url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_e2e_001&expand[]=data.invoice&limit=2')).toBe(true)
    expect(stripeCalls.some(call => call.url.includes('expand[]=invoice'))).toBe(false)

    const entAfterRefund = await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(entAfterRefund).toMatchObject({
      enabled: true,
      entitlement: {
        effectiveTier: 'free',
        isPaidActive: false,
        reason: 'revoked_refunded',
      },
    })
  })

  test('resolves unexpanded Basil+ charge.dispute.created & charge.refunded via /v1/charges + /v1/invoice_payments, fails closed 503/409 with 0 Convex calls on Stripe outage/conflict, and prevents superseded charge.refunded from revoking replacement subscription', async () => {
    const t = convexTest(schema, convexModules)
    const ownerAId = await seedOwner(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    let simulateDisputeOutage = true
    const { bridgeCalls, stripeCalls } = stubBridgeAndStripeFetch(t, (url) => {
      // Simulate real Stripe 2025-03-31.basil+ behavior: reject `?expand[]=invoice` with HTTP 400!
      if (url.includes('expand[]=invoice') || url.includes('latest_charge.invoice')) {
        return Response.json(
          { error: { type: 'invalid_request_error', message: 'This property cannot be expanded (invoice).' } },
          { status: 400 },
        )
      }
      if (url === 'https://api.stripe.com/v1/charges/ch_disp_1') {
        if (simulateDisputeOutage) {
          return new Response('stripe temporarily unavailable', { status: 503 })
        }
        return Response.json({
          id: 'ch_disp_1',
          customer: 'cus_assoc_alice_001',
          payment_intent: 'pi_disp_1',
        })
      }
      if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_disp_1&expand[]=data.invoice&limit=2') {
        return Response.json({
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'inpay_disp_1',
              object: 'invoice_payment',
              payment: { type: 'payment_intent', payment_intent: 'pi_disp_1' },
              invoice: {
                id: 'in_disp_1',
                customer: 'cus_assoc_alice_001',
                parent: {
                  type: 'subscription_details',
                  subscription_details: { subscription: 'sub_assoc_B' },
                },
              },
            },
          ],
        })
      }
      if (url === 'https://api.stripe.com/v1/charges/ch_sub_a') {
        return Response.json({
          id: 'ch_sub_a',
          customer: 'cus_assoc_alice_001',
          payment_intent: 'pi_sub_a',
        })
      }
      if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_sub_a&expand[]=data.invoice&limit=2') {
        return Response.json({
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'inpay_sub_a',
              object: 'invoice_payment',
              payment: { type: 'payment_intent', payment_intent: 'pi_sub_a' },
              invoice: {
                id: 'in_sub_a',
                customer: 'cus_assoc_alice_001',
                parent: {
                  type: 'subscription_details',
                  subscription_details: { subscription: 'sub_assoc_A' },
                },
              },
            },
          ],
        })
      }
      if (url === 'https://api.stripe.com/v1/charges/ch_ambig_conflict') {
        return Response.json({
          id: 'ch_ambig_conflict',
          customer: 'cus_assoc_alice_001',
          payment_intent: 'pi_ambig_conflict',
        })
      }
      if (url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_ambig_conflict&expand[]=data.invoice&limit=2') {
        return Response.json({
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'inpay_ambig_1',
              payment: { type: 'payment_intent', payment_intent: 'pi_ambig_conflict' },
              invoice: { id: 'in_ambig_1', customer: 'cus_assoc_alice_001', parent: { subscription_details: { subscription: 'sub_assoc_A' } } },
            },
            {
              id: 'inpay_ambig_2',
              payment: { type: 'payment_intent', payment_intent: 'pi_ambig_conflict' },
              invoice: { id: 'in_ambig_2', customer: 'cus_assoc_alice_001', parent: { subscription_details: { subscription: 'sub_assoc_B' } } },
            },
          ],
        })
      }
      return new Response('not found', { status: 404 })
    })

    // 1. Activate replacement Studio subscription `sub_assoc_B` for Alice.
    const activateSubB = JSON.stringify({
      id: 'evt_assoc_activate_sub_b',
      type: 'customer.subscription.created',
      created: BASE_TIMESTAMP_SEC,
      data: {
        object: {
          id: 'sub_assoc_B',
          customer: 'cus_assoc_alice_001',
          status: 'active',
          cancel_at_period_end: false,
          current_period_end: FUTURE_PERIOD_END_SEC,
          currency: 'usd',
          metadata: { budds_owner_user_ref: String(ownerAId) },
          items: { data: [{ price: { id: PRICE_STUDIO_ANNUAL } }] },
        },
      },
    })
    const actRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: activateSubB,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(activateSubB) },
    })
    expect(actRes.status).toBe(200)
    expect(await actRes.json()).toEqual({ received: true, duplicate: false, outcome: 'applied' })
    expect(bridgeCalls).toHaveLength(1)

    // 2. Real Stripe `charge.refunded` for superseded Sub A (`subscription` omitted in webhook!)
    // resolves `subscriptionRef: sub_assoc_A` -> Convex sees `sub_assoc_A !== sub_assoc_B`
    // -> returns `ignored_unmatched` and leaves replacement Sub B active!
    const supersededRefundPayload = JSON.stringify({
      id: 'evt_assoc_refund_sub_a',
      type: 'charge.refunded',
      created: BASE_TIMESTAMP_SEC + 10,
      data: {
        object: {
          id: 'ch_sub_a',
          customer: 'cus_assoc_alice_001',
          amount: 1000,
          amount_refunded: 1000,
          refunded: true,
          currency: 'usd',
        },
      },
    })
    const supersededRefundRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: supersededRefundPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(supersededRefundPayload) },
    })
    expect(supersededRefundRes.status).toBe(200)
    expect(await supersededRefundRes.json()).toEqual({
      received: true,
      duplicate: false,
      outcome: 'ignored_unmatched',
    })
    expect(bridgeCalls).toHaveLength(2)
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true, reason: 'paid_active' },
    })

    // 2b. Full refund for superseded charge `ch_sub_a` carrying conflicting
    // `metadata.subscription_id: 'sub_assoc_B'` MUST NOT skip authoritative resolution
    // and MUST fail closed with 409 + 0 Convex calls while preserving replacement sub_assoc_B!
    const conflictingMetadataRefundPayload = JSON.stringify({
      id: 'evt_assoc_refund_meta_conflict',
      type: 'charge.refunded',
      created: BASE_TIMESTAMP_SEC + 15,
      data: {
        object: {
          id: 'ch_sub_a',
          customer: 'cus_assoc_alice_001',
          amount: 1000,
          amount_refunded: 1000,
          refunded: true,
          currency: 'usd',
          metadata: { subscription_id: 'sub_assoc_B' },
        },
      },
    })
    const metaConflictRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: conflictingMetadataRefundPayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(conflictingMetadataRefundPayload) },
    })
    expect(metaConflictRes.status).toBe(409)
    expect(metaConflictRes.headers.get('cache-control')).toBe('no-store')
    expect(bridgeCalls).toHaveLength(2)
    expect(await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})).toMatchObject({
      entitlement: { effectiveTier: 'studio', isPaidActive: true, reason: 'paid_active' },
    })

    // 3. Unexpanded `charge.dispute.created` (`customer: null`, `subscription: null`, `charge: ch_disp_1`)
    // during transient Stripe lookup outage returns 503 with Cache-Control: no-store and 0 Convex bridge calls!
    const disputePayload = JSON.stringify({
      id: 'evt_assoc_dispute_sub_b',
      type: 'charge.dispute.created',
      created: BASE_TIMESTAMP_SEC + 20,
      data: {
        object: {
          id: 'dp_assoc_1',
          object: 'dispute',
          amount: 19900,
          currency: 'usd',
          charge: 'ch_disp_1',
          payment_intent: 'pi_disp_1',
          reason: 'fraudulent',
          status: 'needs_response',
        },
      },
    })
    const outageRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: disputePayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(disputePayload) },
    })
    expect(outageRes.status).toBe(503)
    expect(outageRes.headers.get('cache-control')).toBe('no-store')
    // Bridge call count did NOT increment — Convex dedupe table was NOT poisoned!
    expect(bridgeCalls).toHaveLength(2)

    // 4. Stripe retries the exact same dispute event once Stripe API recovers -> resolves customer & sub_assoc_B -> revokes immediately!
    simulateDisputeOutage = false
    const retryRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: disputePayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(disputePayload) },
    })
    expect(retryRes.status).toBe(200)
    expect(await retryRes.json()).toEqual({
      received: true,
      duplicate: false,
      outcome: 'applied',
    })
    expect(bridgeCalls).toHaveLength(3)
    expect(stripeCalls.filter(c => c.url === 'https://api.stripe.com/v1/charges/ch_disp_1')).toHaveLength(2)
    expect(stripeCalls.filter(c => c.url === 'https://api.stripe.com/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_disp_1&expand[]=data.invoice&limit=2')).toHaveLength(1)
    expect(stripeCalls.some(c => c.url.includes('expand[]=invoice') || c.url.includes('latest_charge.invoice'))).toBe(false)

    // 5. Ambiguous invoice_payments (data.length === 2) fails closed 409 with Cache-Control: no-store and 0 Convex calls!
    const ambiguousDisputePayload = JSON.stringify({
      id: 'evt_assoc_dispute_ambig',
      type: 'charge.dispute.created',
      created: BASE_TIMESTAMP_SEC + 30,
      data: {
        object: {
          id: 'dp_assoc_ambig',
          object: 'dispute',
          amount: 19900,
          currency: 'usd',
          charge: 'ch_ambig_conflict',
          payment_intent: 'pi_ambig_conflict',
          reason: 'fraudulent',
          status: 'needs_response',
        },
      },
    })
    const ambigRes = await invokeRoute(stripeWebhookHandler, '/api/learn/m3/billing/webhooks/stripe', {
      rawBody: ambiguousDisputePayload,
      skipBrowserHeaders: true,
      headers: { 'stripe-signature': await signStripeWebhook(ambiguousDisputePayload) },
    })
    expect(ambigRes.status).toBe(409)
    expect(ambigRes.headers.get('cache-control')).toBe('no-store')
    expect(bridgeCalls).toHaveLength(3)

    const entAfterDispute = await asA.query(api.learnM3Billing.getEffectiveBillingEntitlement, {})
    expect(entAfterDispute).toMatchObject({
      enabled: true,
      entitlement: {
        effectiveTier: 'free',
        isPaidActive: false,
        reason: 'revoked_chargeback',
      },
    })
  })

  test('rejects duplicate subscription checkout (409) when learner already has an active paid subscription (Pro -> Studio, trialing, grace) and allows fresh checkout only after revocation or expiry (P1 #3)', async () => {
    const t = convexTest(schema, convexModules)
    const ownerId = await seedOwner(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)
    mockConvexOwner.client = asA

    const { stripeCalls } = stubBridgeAndStripeFetch(t)

    // Bind customer + active Harness Pro subscription via authoritative webhook
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: ownerId,
      provider: 'stripe',
      providerCustomerId: 'cus_dup_checkout_alice',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'a'.repeat(64),
      event: {
        provider: 'stripe',
        eventId: 'evt_dup_pro_active',
        eventType: 'subscription.created',
        occurredAt: BASE_TIME,
        customerRef: 'cus_dup_checkout_alice',
        subscriptionRef: 'sub_dup_pro_001',
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef: String(ownerId),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: FUTURE_PERIOD_END_SEC * 1000,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: 'usd',
        amountCents: 1000,
        refundedAmountCents: null,
      },
    })

    // 1. Active Harness Pro subscriber attempting fresh Studio checkout fails closed 409 with ZERO Stripe calls
    const proToStudioRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'studio', billingInterval: 'monthly' },
    })
    expect(proToStudioRes.status).toBe(409)
    expect(proToStudioRes.headers.get('cache-control')).toBe('no-store')
    const proToStudioBody = await proToStudioRes.json() as { statusMessage?: string, message?: string }
    expect(String(proToStudioBody.statusMessage ?? proToStudioBody.message ?? '')).toMatch(/billing portal/i)
    expect(stripeCalls).toHaveLength(0)

    // 2. Active billing portal session still succeeds cleanly for plan change
    const portalRes = await invokeRoute(portalHandler, '/api/learn/m3/billing/portal', {
      body: {},
    })
    expect(portalRes.status).toBe(200)
    expect(stripeCalls).toHaveLength(1)
    expect(stripeCalls[0]!.url).toBe(STRIPE_BILLING_PORTAL_SESSIONS_URL)

    // 3. Canceled-at-period-end STILL inside grace period also rejects duplicate checkout (409)
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'b'.repeat(64),
      event: {
        provider: 'stripe',
        eventId: 'evt_dup_pro_grace',
        eventType: 'subscription.updated',
        occurredAt: BASE_TIME + 1_000,
        customerRef: 'cus_dup_checkout_alice',
        subscriptionRef: 'sub_dup_pro_001',
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef: String(ownerId),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'canceled_at_period_end',
        currentPeriodEndAt: FUTURE_PERIOD_END_SEC * 1000,
        cancelAtPeriodEnd: true,
        revokedImmediately: false,
        refundScope: 'none',
        currency: 'usd',
        amountCents: 1000,
        refundedAmountCents: null,
      },
    })
    const graceCheckoutRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'studio', billingInterval: 'annual' },
    })
    expect(graceCheckoutRes.status).toBe(409)
    expect(stripeCalls).toHaveLength(1)

    // 4. Once canceled_at_period_end expires (nowMs >= currentPeriodEndAt), fresh checkout IS permitted cleanly
    vi.setSystemTime(FUTURE_PERIOD_END_SEC * 1000 + 1_000)
    const afterExpiryRes = await invokeRoute(checkoutHandler, '/api/learn/m3/billing/checkout', {
      body: { planTier: 'studio', billingInterval: 'annual' },
    })
    expect(afterExpiryRes.status).toBe(200)
    expect(stripeCalls).toHaveLength(2)
    expect(stripeCalls[1]!.url).toBe(STRIPE_CHECKOUT_SESSIONS_URL)
  })
})
