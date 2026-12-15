// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { ActionCtx } from './_generated/server'
import { computeHarnessOAuthConsentOwnerDigest } from './learnM3OAuth'
import { handleM3McpBridgeHttpRequest } from './lib/learnM3McpBridge'
import schema from './schema'
import { measuredModules, observeParityCase } from '../tests/fixtures/c4-off-parity/registration-parity'
import {
  LEARN_M3_HARNESS_COLLECTIONS,
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
} from '../shared/learn-m3-harness-mcp'
import {
  computeKeyedPurposeDigest,
  computePkceS256Challenge,
  M3_OAUTH_BRIDGE_PATH,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  M3_OAUTH_DIGEST_PURPOSES,
  M3_OAUTH_LIFETIMES_MS,
  M3_OAUTH_LIMITS,
  M3_OAUTH_POLICY_VERSION,
  signInternalBridgeRequest,
  type M3InternalBridgePayload,
} from '../shared/learn-m3-oauth-mcp'

const m3Flags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: true,
  byokVault: false,
  billingEnabled: false,
  actualHasM3: false,
  actualHarnessPreferences: false,
  actualRemoteMcp: false,
  actualByokVault: false,
}))

vi.mock('../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return m3Flags.billingEnabled },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: m3Flags.billingEnabled,
        stripeCheckout: m3Flags.billingEnabled,
        stripeWebhooks: m3Flags.billingEnabled,
      }
    },
    isLearnM3BillingEnabled: () => m3Flags.billingEnabled,
    isLearnM3StripeCheckoutEnabled: () => m3Flags.billingEnabled,
    isLearnM3StripeWebhooksEnabled: () => m3Flags.billingEnabled,
  }
})

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
  m3Flags.actualHasM3 = actual.HAS_M3_HARNESS_CAPABILITIES
  m3Flags.actualHarnessPreferences = actual.LEARN_M3_HARNESS_CAPABILITIES.harnessPreferences
  m3Flags.actualRemoteMcp = actual.LEARN_M3_HARNESS_CAPABILITIES.remoteMcp
  m3Flags.actualByokVault = actual.LEARN_M3_HARNESS_CAPABILITIES.byokVault
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() {
      return m3Flags.hasAny
    },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        harnessPreferences: m3Flags.harnessPreferences,
        remoteMcp: m3Flags.remoteMcp,
        byokVault: m3Flags.byokVault,
      }
    },
    isLearnM3HarnessEnabled: () => m3Flags.hasAny && m3Flags.harnessPreferences,
    isLearnM3RemoteMcpEnabled: () => m3Flags.hasAny && m3Flags.remoteMcp,
    isLearnM3ByokVaultEnabled: () => m3Flags.hasAny && m3Flags.byokVault,
  }
})

const rawModules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const modules = measuredModules(rawModules)

const BASE_TIME = Date.UTC(2026, 11, 14, 18, 0, 0)
const TEST_HMAC_KEY = 'local-test-m3-oauth-hmac-key-0000'
const TEST_BRIDGE_SECRET = 'local-test-m3-bridge-secret-0000'
const TEST_PKCE_VERIFIER_A = 'verifier-alpha-00000000000000000000000000000000'
const TEST_PKCE_VERIFIER_B = 'verifier-bravo-00000000000000000000000000000000'

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|m3_oauth_owner_a',
  name: 'Alice OAuth',
  email: 'alice.oauth@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|m3_oauth_owner_b',
  name: 'Bob OAuth',
  email: 'bob.oauth@example.com',
}

async function seedOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: { entitled?: boolean } = {},
): Promise<Id<'users'>> {
  const entitled = options.entitled ?? true
  return await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      })
      return existing._id
    }
    return await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
  })
}

async function callSignedBridge(
  t: TestConvex<typeof schema>,
  payload: M3InternalBridgePayload | Record<string, unknown>,
  options: {
    bridgeSecret?: string
    timestamp?: string
    signature?: string
    rawBodyOverride?: string
  } = {},
): Promise<Response> {
  const rawBody = options.rawBodyOverride ?? JSON.stringify(payload)
  const timestamp = options.timestamp ?? String(Date.now())
  const secret = options.bridgeSecret ?? TEST_BRIDGE_SECRET
  const signature = options.signature ?? await signInternalBridgeRequest(secret, {
    method: 'POST',
    path: M3_OAUTH_BRIDGE_PATH,
    timestamp,
    rawBody,
  })
  return await t.fetch(M3_OAUTH_BRIDGE_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
      [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
    },
    body: rawBody,
  })
}

async function registerClient(
  t: TestConvex<typeof schema>,
  overrides: {
    profile?: 'chatgpt' | 'claude' | 'budds_bridge'
    displayName?: string
    redirectUris?: string[]
    allowedScopes?: string[]
  } = {},
) {
  const profile = overrides.profile ?? 'claude'
  const redirectUris = overrides.redirectUris ?? (
    profile === 'claude'
      ? ['https://claude.ai/api/mcp/auth_callback']
      : profile === 'chatgpt'
        ? ['https://chatgpt.com/connector_platform_oauth_redirect']
        : ['http://127.0.0.1:43123/callback']
  )
  return await t.mutation(internal.learnM3OAuth.internalRegisterOAuthClient, {
    profile,
    displayName: overrides.displayName ?? `Test ${profile} Connector`,
    redirectUris,
    allowedScopes: overrides.allowedScopes ?? ['budds.learn.read', 'budds.learn.write'],
  })
}

async function issueGrantPair(
  t: TestConvex<typeof schema>,
  identity: typeof USER_A,
  options: {
    client?: Extract<Awaited<ReturnType<typeof registerClient>>, { ok: true }>
    profile?: 'chatgpt' | 'claude' | 'budds_bridge'
    redirectUri?: string
    scopes?: string[]
    state?: string
    verifier?: string
    deviceLabel?: string
  } = {},
) {
  const profile = options.profile ?? 'claude'
  const registered = options.client ?? await registerClient(t, {
    profile,
    ...(options.scopes ? { allowedScopes: options.scopes } : {}),
  })
  if (!registered.ok) throw new Error(`Client registration failed: ${registered.error}`)

  const verifier = options.verifier ?? TEST_PKCE_VERIFIER_A
  const challenge = await computePkceS256Challenge(verifier)
  const redirectUri = options.redirectUri ?? registered.redirectUris[0]!
  const scopes = options.scopes ?? ['budds.learn.read', 'budds.learn.write']
  const state = options.state ?? `state-${Math.random().toString(36).slice(2)}-${Date.now()}`

  const auth = await t.withIdentity(identity).mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
    responseType: 'code',
    clientId: registered.clientId,
    redirectUri,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    issuer: M3_OAUTH_CANONICAL_ISSUER,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    state,
    requestedScopes: scopes,
    sessionBinding: 'session-binding-fixture-0001',
    ...(options.deviceLabel ? { deviceLabel: options.deviceLabel } : {}),
  })
  if (!auth.enabled) throw new Error('Expected enabled authorization')

  const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth.authorizationCode)
  const exchanged = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
    codeDigest,
    codeVerifier: verifier,
    clientId: registered.clientId,
    redirectUri,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    issuer: M3_OAUTH_CANONICAL_ISSUER,
    ...(options.deviceLabel ? { deviceLabel: options.deviceLabel } : {}),
  })
  if (!exchanged.ok) throw new Error(`Token exchange failed: ${exchanged.error}`)

  return {
    client: registered,
    authorization: auth,
    tokens: exchanged,
    verifier,
    state,
    redirectUri,
  }
}

async function ownerCapacityFixture() {
  const t = convexTest(schema, modules)
  const ownerId = await seedOwner(t, USER_A)
  const client = await registerClient(t)
  if (!client.ok) throw new Error('Expected client registration')
  let sequence = 0
  const issue = async () => (await issueGrantPair(t, USER_A, { client, state: `capacity-state-${++sequence}` })).tokens
  const rotate = async (refreshToken: string) => t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
    refreshTokenDigest: await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, refreshToken),
    clientId: client.clientId,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
  })
  const tokens = () => t.run(ctx => ctx.db.query('learnM3OAuthTokens')
    .withIndex('by_user', q => q.eq('userId', ownerId)).take(M3_OAUTH_LIMITS.maxOwnerTokens + 1))
  const grants = () => t.run(ctx => ctx.db.query('learnM3OAuthGrants')
    .withIndex('by_user', q => q.eq('userId', ownerId)).take(M3_OAUTH_LIMITS.maxOwnerGrants + 1))
  const issueRotated = async (count: number) => {
    for (let i = 0; i < count; i++) {
      const pair = await issue()
      expect((await rotate(pair.refreshToken)).ok).toBe(true)
    }
    const rows = await tokens()
    expect(rows).toHaveLength(count * 3)
    expect(new Set(rows.filter(row => row.status === 'rotated').map(row => row.grantId)).size).toBe(count)
  }
  return { issue, rotate, issueRotated, tokens, grants }
}

describe('M3 PR 2: Convex Remote OAuth 2.1/PKCE Issuer & Authenticated MCP Bridge', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('M3_OAUTH_TOKEN_HMAC_KEY', TEST_HMAC_KEY)
    vi.stubEnv('M3_MCP_INTERNAL_BRIDGE_SECRET', TEST_BRIDGE_SECRET)
    vi.stubEnv('SITE_URL', 'https://budds.app')
    vi.stubEnv('BETTER_AUTH_SECRET', 'oauth-test-better-auth-secret-0000')
    m3Flags.hasAny = true
    m3Flags.harnessPreferences = false
    m3Flags.remoteMcp = true
    m3Flags.byokVault = false
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  test('[Pass 1 #1] rejects unapproved redirects (evil host, wildcard, non-loopback http, localhost, fragment, query, cross-profile) and enforces registration quotas', async () => {
    const t = convexTest(schema, modules)

    const badCases: Array<{ profile: 'chatgpt' | 'claude' | 'budds_bridge', uri: string }> = [
      { profile: 'claude', uri: 'https://evil.example/cb' },
      { profile: 'claude', uri: 'https://claude.ai/api/mcp/*' },
      { profile: 'claude', uri: 'http://claude.ai/api/mcp/auth_callback' },
      { profile: 'claude', uri: 'https://claude.ai/api/mcp/auth_callback#frag' },
      { profile: 'claude', uri: 'https://claude.ai/api/mcp/auth_callback?next=evil' },
      { profile: 'claude', uri: 'https://chatgpt.com/connector_platform_oauth_redirect' },
      { profile: 'chatgpt', uri: 'https://chatgpt.com/*' },
      { profile: 'chatgpt', uri: 'https://evil.example/connector_platform_oauth_redirect' },
      { profile: 'chatgpt', uri: 'http://127.0.0.1:43123/callback' },
      { profile: 'budds_bridge', uri: 'http://127.0.0.1:*/callback' },
      { profile: 'budds_bridge', uri: 'http://localhost:43123/callback' },
      { profile: 'budds_bridge', uri: 'http://127.0.0.2:43123/callback' },
      { profile: 'budds_bridge', uri: 'http://192.168.1.5:43123/callback' },
      { profile: 'budds_bridge', uri: 'http://127.0.0.1:80/callback' },
      { profile: 'budds_bridge', uri: 'http://127.0.0.1:43123/callback?x=1' },
      { profile: 'budds_bridge', uri: 'http://127.0.0.1:43123/callback#frag' },
      { profile: 'budds_bridge', uri: 'https://127.0.0.1:43123/callback' },
    ]

    for (const item of badCases) {
      const res = await registerClient(t, { profile: item.profile, redirectUris: [item.uri] })
      expect(res.ok, `${item.profile} ${item.uri}`).toBe(false)
      if (!res.ok) expect(res.error).toBe('invalid_redirect_uri')
    }

    // Approved connector profiles succeed (ChatGPT, Claude, and budds_bridge variable loopback port).
    const chatgpt = await registerClient(t, { profile: 'chatgpt' })
    const claude = await registerClient(t, { profile: 'claude' })
    const bridge = await registerClient(t, { profile: 'budds_bridge', redirectUris: ['http://127.0.0.1:43123/callback'] })
    expect(chatgpt.ok).toBe(true)
    expect(claude.ok).toBe(true)
    expect(bridge.ok).toBe(true)

    // Profile registration quota enforced cleanly.
    for (let i = 1; i < M3_OAUTH_LIMITS.maxClientRegistrationsPerProfile; i++) {
      const next = await registerClient(t, { profile: 'claude', displayName: `Claude ${i}` })
      expect(next.ok).toBe(true)
    }
    const overQuota = await registerClient(t, { profile: 'claude', displayName: 'Claude Over Quota' })
    expect(overQuota.ok).toBe(false)
    if (!overQuota.ok) expect(overQuota.error).toBe('registration_quota_exceeded')
  })

  test('[Pass 1 #2] rejects missing or invalid S256 PKCE proof (plain method, malformed challenge, wrong verifier)', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const client = await registerClient(t, { profile: 'claude' })
    if (!client.ok) throw new Error('Expected registration')
    const asA = t.withIdentity(USER_A)
    const validChallenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

    // Reject `plain` PKCE method.
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: validChallenge,
      codeChallengeMethod: 'plain',
      state: 'pkce-state-plain-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/S256/)

    // Reject missing/malformed code_challenge.
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: 'too-short',
      codeChallengeMethod: 'S256',
      state: 'pkce-state-short-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/S256/)

    // Reject non-code response_type.
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'token',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: validChallenge,
      codeChallengeMethod: 'S256',
      state: 'pkce-state-token-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/response_type=code/)

    // Valid authorize, then exchange with WRONG PKCE verifier -> fails closed with zero tokens issued.
    const auth = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: validChallenge,
      codeChallengeMethod: 'S256',
      state: 'pkce-state-wrong-ver-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })
    if (!auth.enabled) throw new Error('Expected enabled auth')

    const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth.authorizationCode)
    const badExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest,
      codeVerifier: TEST_PKCE_VERIFIER_B,
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(badExchange.ok).toBe(false)
    if (!badExchange.ok) expect(badExchange.error).toBe('invalid_grant')

    // Zero grants or tokens created.
    const counts = await t.run(async ctx => ({
      grants: (await ctx.db.query('learnM3OAuthGrants').take(10)).length,
      tokens: (await ctx.db.query('learnM3OAuthTokens').take(10)).length,
    }))
    expect(counts).toEqual({ grants: 0, tokens: 0 })
  })

  test('[Pass 1 #3] rejects expired (>60s), already-consumed authorization codes, and replayed state', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const client = await registerClient(t, { profile: 'claude' })
    if (!client.ok) throw new Error('Expected registration')
    const asA = t.withIdentity(USER_A)
    const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

    // 1. State replay fails.
    const auth1 = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'single-use-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })
    if (!auth1.enabled) throw new Error('Expected enabled auth')

    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'single-use-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/already been used/)

    // 2. Consume code once -> succeeds; second exchange of same code fails.
    const digest1 = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth1.authorizationCode)
    const firstExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: digest1,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(firstExchange.ok).toBe(true)

    const replayExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: digest1,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(replayExchange.ok).toBe(false)
    if (!replayExchange.ok) expect(replayExchange.error).toBe('invalid_grant')

    // 3. Expired (>60s) code fails closed.
    const auth2 = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'expiring-state-0002',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0002',
    })
    if (!auth2.enabled) throw new Error('Expected enabled auth')

    vi.advanceTimersByTime(M3_OAUTH_LIFETIMES_MS.authCodeTtlMs + 1)

    const digest2 = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth2.authorizationCode)
    const expiredExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: digest2,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: client.clientId,
      redirectUri: client.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(expiredExchange.ok).toBe(false)
    if (!expiredExchange.ok) expect(expiredExchange.error).toBe('invalid_grant')
  })

  test('[Pass 1 #4] rejects mismatched clientId, issuer, resource, or redirectUri (including loopback port) on exchange, refresh, and MCP use', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const bridgeClient = await registerClient(t, { profile: 'budds_bridge', redirectUris: ['http://127.0.0.1:43123/callback'] })
    const otherClient = await registerClient(t, { profile: 'claude' })
    if (!bridgeClient.ok || !otherClient.ok) throw new Error('Expected client registration')

    const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

    // Mismatched resource or issuer rejected at authorize.
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: bridgeClient.clientId,
      redirectUri: 'http://127.0.0.1:43125/callback',
      resource: 'https://evil.example/v1',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'bad-resource-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/resource/)

    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: bridgeClient.clientId,
      redirectUri: 'http://127.0.0.1:43125/callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: 'https://evil.example',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'bad-issuer-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/issuer/)

    // Variable loopback port 43125 is allowed at authorize for budds_bridge,
    // but token exchange MUST match exact port 43125 (port 43126 fails!).
    const authPort = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: bridgeClient.clientId,
      redirectUri: 'http://127.0.0.1:43125/callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'port-mismatch-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })
    if (!authPort.enabled) throw new Error('Expected enabled auth')
    const portDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, authPort.authorizationCode)
    const wrongPortExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: portDigest,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: bridgeClient.clientId,
      redirectUri: 'http://127.0.0.1:43126/callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(wrongPortExchange.ok).toBe(false)
    if (!wrongPortExchange.ok) expect(wrongPortExchange.error).toBe('invalid_grant')

    // Wrong clientId at exchange fails.
    const authClient = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: bridgeClient.clientId,
      redirectUri: 'http://127.0.0.1:43125/callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'client-mismatch-state-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })
    if (!authClient.enabled) throw new Error('Expected enabled auth')
    const clientDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, authClient.authorizationCode)
    const wrongClientExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: clientDigest,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: otherClient.clientId,
      redirectUri: 'http://127.0.0.1:43125/callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(wrongClientExchange.ok).toBe(false)
    if (!wrongClientExchange.ok) expect(wrongClientExchange.error).toBe('invalid_grant')

    // Valid grant -> wrong clientId / resource / issuer on refresh AND wrong resource on MCP use all fail!
    const issued = await issueGrantPair(t, USER_A, { profile: 'claude' })
    const refreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, issued.tokens.refreshToken)
    const accessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, issued.tokens.accessToken)

    const badClientRefresh = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: refreshDigest,
      clientId: bridgeClient.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(badClientRefresh.ok).toBe(false)

    const badResourceRefresh = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: refreshDigest,
      clientId: issued.client.clientId,
      resource: 'https://mcp.budds.app/v2',
    })
    expect(badResourceRefresh.ok).toBe(false)
    if (!badResourceRefresh.ok) expect(badResourceRefresh.error).toBe('invalid_target')

    const badIssuerRefresh = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: refreshDigest,
      clientId: issued.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: 'https://evil.example',
    })
    expect(badIssuerRefresh.ok).toBe(false)

    // Mismatched resource on MCP bearer verification & bridge dispatch fails closed with 401.
    const badResourceVerify = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: accessDigest,
      resource: 'https://evil.example/v1',
    })
    expect(badResourceVerify.ok).toBe(false)
    if (!badResourceVerify.ok) expect(badResourceVerify.code).toBe('invalid_target')

    const badBridgeUse = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: 'https://evil.example/v1',
      rpc: { jsonrpc: '2.0', id: 1, method: 'ping' },
    })
    expect(badBridgeUse.status).toBe(401)
  })

  test('[Pass 1 #5] rejects unconsented scope expansion on authorize, exchange, refresh, and MCP tool calls', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const readOnlyClient = await registerClient(t, {
      profile: 'claude',
      allowedScopes: ['budds.learn.read'],
    })
    if (!readOnlyClient.ok) throw new Error('Expected registration')
    const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

    // 1. Authorize requesting write scope on read-only client fails.
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: readOnlyClient.clientId,
      redirectUri: readOnlyClient.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'scope-expand-auth-0001',
      requestedScopes: ['budds.learn.read', 'budds.learn.write'],
      sessionBinding: 'session-bind-0001',
    })).rejects.toThrow(/allowed scopes/)

    // 2. Full client consented only to read -> exchange trying to widen to write fails.
    const fullClient = await registerClient(t, {
      profile: 'claude',
      allowedScopes: ['budds.learn.read', 'budds.learn.write'],
    })
    if (!fullClient.ok) throw new Error('Expected registration')

    const readAuth = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: fullClient.clientId,
      redirectUri: fullClient.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'scope-expand-exch-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-0001',
    })
    if (!readAuth.enabled) throw new Error('Expected auth')

    const exchDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, readAuth.authorizationCode)
    const widenExch = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: exchDigest,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: fullClient.clientId,
      redirectUri: fullClient.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requestedScopes: ['budds.learn.read', 'budds.learn.write'],
    })
    expect(widenExch.ok).toBe(false)
    if (!widenExch.ok) expect(widenExch.error).toBe('invalid_scope')

    // 3. Read-only grant -> refresh trying to widen to write fails.
    const issuedRead = await issueGrantPair(t, USER_A, {
      profile: 'claude',
      scopes: ['budds.learn.read'],
    })
    const refreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, issuedRead.tokens.refreshToken)
    const widenRefresh = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: refreshDigest,
      clientId: issuedRead.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requestedScopes: ['budds.learn.read', 'budds.learn.write'],
    })
    expect(widenRefresh.ok).toBe(false)
    if (!widenRefresh.ok) expect(widenRefresh.error).toBe('invalid_scope')

    // 4. Read-only access token calling mutating MCP tool fails with 403 insufficient_scope.
    const readAccessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, issuedRead.tokens.accessToken)
    const writeToolRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: readAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'budds_record_hint',
          arguments: {
            idempotencyKey: 'idem-scope-test-0001',
            studySessionId: 'session_12345678',
            expectedSessionRevision: 1,
            hintTierCode: 'H1_question',
          },
        },
      },
    })
    expect(writeToolRes.status).toBe(403)
    expect(writeToolRes.headers.get('www-authenticate')).toContain('insufficient_scope')

    // 5. Narrowing on refresh succeeds, and subsequent re-expansion fails.
    const issuedFull = await issueGrantPair(t, USER_A, {
      profile: 'claude',
      scopes: ['budds.learn.read', 'budds.learn.write'],
    })
    const fullRefreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, issuedFull.tokens.refreshToken)
    const narrowed = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: fullRefreshDigest,
      clientId: issuedFull.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requestedScopes: ['budds.learn.read'],
    })
    expect(narrowed.ok).toBe(true)
    if (!narrowed.ok) throw new Error('Expected narrowed rotation')
    expect(narrowed.scope).toBe('budds.learn.read')

    const narrowedRefreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, narrowed.refreshToken)
    const reExpand = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: narrowedRefreshDigest,
      clientId: issuedFull.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requestedScopes: ['budds.learn.read', 'budds.learn.write'],
    })
    expect(reExpand.ok).toBe(false)
    if (!reExpand.ok) expect(reExpand.error).toBe('invalid_scope')
  })

  test('[Pass 1 #6] concurrent refresh results in at most ONE successful rotation and revokes family on collision', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const issued = await issueGrantPair(t, USER_A, { profile: 'claude' })
    const refreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, issued.tokens.refreshToken)

    const results = await Promise.all([
      t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: refreshDigest,
        clientId: issued.client.clientId,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
      t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: refreshDigest,
        clientId: issued.client.clientId,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
      t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: refreshDigest,
        clientId: issued.client.clientId,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
    ])

    const successes = results.filter(r => r.ok)
    const failures = results.filter(r => !r.ok)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(2)
    for (const fail of failures) {
      if (!fail.ok) {
        expect(fail.error).toBe('invalid_grant')
        expect(fail.familyRevoked).toBe(true)
      }
    }

    // Because concurrent reuse occurred, the entire grant and newly minted successor token are revoked!
    const winner = successes[0]!
    if (!winner.ok) throw new Error('Expected winner')
    const winnerAccessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, winner.accessToken)
    const check = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: winnerAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(check.ok).toBe(false)
  })

  test('[Pass 1 #7] consumed refresh token reuse atomically revokes the ENTIRE device grant and token family before refusing', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)

    const grant1 = await issueGrantPair(t, USER_A, { profile: 'claude', deviceLabel: 'Device 1' })
    const grant2 = await issueGrantPair(t, USER_A, { profile: 'chatgpt', deviceLabel: 'Device 2' })

    const r1Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, grant1.tokens.refreshToken)
    const rotated = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: r1Digest,
      clientId: grant1.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(rotated.ok).toBe(true)
    if (!rotated.ok) throw new Error('Expected first rotation to succeed')

    // Successor access token A2 works BEFORE reuse.
    const a2Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, rotated.accessToken)
    const beforeReuse = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(beforeReuse.ok).toBe(true)

    // Replay consumed R1 -> fails closed AND atomically revokes Grant 1 + ALL family tokens (R1, A1, A2, R2).
    const reused = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: r1Digest,
      clientId: grant1.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(reused).toEqual({
      ok: false,
      error: 'invalid_grant',
      errorDescription: 'Refresh token reuse detected; grant and token family revoked',
      familyRevoked: true,
    })

    // Inspect DB state directly: Grant 1 is revoked, superseded A1 was deleted on rotation,
    // and ALL 3 remaining tokens in Grant 1 (R1, A2, R2) are revoked.
    const dbState = await t.run(async (ctx) => {
      const g1 = await ctx.db.query('learnM3OAuthGrants').withIndex('by_grant_id', q => q.eq('grantId', grant1.tokens.grantId)).unique()
      const g1Tokens = await ctx.db.query('learnM3OAuthTokens').withIndex('by_grant_id', q => q.eq('grantId', grant1.tokens.grantId)).take(20)
      const g2 = await ctx.db.query('learnM3OAuthGrants').withIndex('by_grant_id', q => q.eq('grantId', grant2.tokens.grantId)).unique()
      return { g1, g1Tokens, g2 }
    })
    expect(dbState.g1?.status).toBe('revoked')
    expect(dbState.g1?.revocationReason).toBe('refresh_token_reuse_detected')
    expect(dbState.g1Tokens).toHaveLength(3)
    expect(dbState.g1Tokens.every(tok => tok.status === 'revoked')).toBe(true)

    // Superseded access token A1 also fails closed immediately (deleted on rotation).
    const a1Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, grant1.tokens.accessToken)
    const a1After = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a1Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(a1After.ok).toBe(false)

    // Subsequent MCP request with A2 AND refresh with R2 immediately fail.
    const a2After = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(a2After.ok).toBe(false)

    const r2Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, rotated.refreshToken)
    const r2After = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: r2Digest,
      clientId: grant1.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(r2After.ok).toBe(false)

    // Unrelated Device 2 grant remains completely active!
    expect(dbState.g2?.status).toBe('active')
    const g2AccessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, grant2.tokens.accessToken)
    const g2Verify = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: g2AccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(g2Verify.ok).toBe(true)
  })

  test('[Pass 1 #8] revoked grants, capability-rollback revocation (G-04), tombstoned accounts, and revoked Learn V2 entitlement fail closed immediately', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedOwner(t, USER_A)
    await seedOwner(t, USER_B)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const grantA1 = await issueGrantPair(t, USER_A, { profile: 'claude', deviceLabel: 'MacBook' })
    const grantA2 = await issueGrantPair(t, USER_A, { profile: 'budds_bridge', deviceLabel: 'Bridge CLI' })

    // Listing grants returns strictly allowlisted DTOs for owner A only.
    const listedA = await asA.query(api.learnM3OAuth.listHarnessOAuthGrants, {})
    expect(listedA.enabled).toBe(true)
    if (listedA.enabled) {
      expect(listedA.grants).toHaveLength(2)
      expect(JSON.stringify(listedA.grants)).not.toContain('tokenDigest')
    }

    // Foreign owner B cannot revoke A's grant (identical non-disclosing denial as missing grant).
    let foreignErr: unknown
    try {
      await asB.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, { grantId: grantA1.tokens.grantId })
    }
    catch (err) {
      foreignErr = err
    }
    let missingErr: unknown
    try {
      await asB.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, { grantId: 'm3g_nonexistent_000000000000' })
    }
    catch (err) {
      missingErr = err
    }
    expect(foreignErr).toBeInstanceOf(Error)
    expect(missingErr).toBeInstanceOf(Error)
    expect((foreignErr as Error).message).toBe((missingErr as Error).message)

    // 1. Revoke grantA1 -> active access token fails IMMEDIATELY (no positive cache).
    const a1Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, grantA1.tokens.accessToken)
    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a1Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(true)

    const revokedA1 = await asA.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
      grantId: grantA1.tokens.grantId,
      reason: 'user_clicked_disconnect',
    })
    expect(revokedA1).toMatchObject({ enabled: true, revoked: true, grantId: grantA1.tokens.grantId })

    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a1Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(false)

    // 2. Rollback safety (G-04): flip remoteMcp OFF -> revocation of grantA2 STILL succeeds!
    m3Flags.hasAny = false
    m3Flags.remoteMcp = false

    const rollbackRevoked = await asA.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
      grantId: grantA2.tokens.grantId,
      reason: 'revoked_during_rollback',
    })
    expect(rollbackRevoked).toMatchObject({
      enabled: true,
      rollbackRevocationActive: true,
      revoked: true,
      grantId: grantA2.tokens.grantId,
    })

    // Re-enable remoteMcp -> grantA2 stays permanently revoked!
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true
    const a2Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, grantA2.tokens.accessToken)
    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(false)

    // 3. Revoking Learn V2 entitlement immediately blocks active token.
    const grantA3 = await issueGrantPair(t, USER_A, { profile: 'claude' })
    const a3Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, grantA3.tokens.accessToken)
    await t.run(async ctx => await ctx.db.patch(userAId, { learnV2Entitlement: { enabled: false, updatedAt: BASE_TIME + 1 } }))
    const unentitled = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a3Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(unentitled.ok).toBe(false)
    if (!unentitled.ok) expect(unentitled.httpStatus).toBe(403)

    // Restore entitlement, then tombstone account -> active token & refresh immediately fail!
    await t.run(async (ctx) => {
      await ctx.db.patch(userAId, { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME + 2 } })
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_A.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: BASE_TIME + 3,
        updatedAt: BASE_TIME + 3,
      })
    })
    const tombstonedVerify = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: a3Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(tombstonedVerify.ok).toBe(false)
    if (!tombstonedVerify.ok) expect(tombstonedVerify.httpStatus).toBe(401)

    const a3RefreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, grantA3.tokens.refreshToken)
    const tombstonedRefresh = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: a3RefreshDigest,
      clientId: grantA3.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(tombstonedRefresh.ok).toBe(false)
  })

  test('[Pass 1 #9] Convex HTTP bridge rejects missing/bad HMAC signature, stale timestamp, oversized payload, deep nesting, and caller-supplied identity/lane fields before DB work', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)

    // 1. Missing/bad bridge HMAC signature -> 401 with 0 DB reads.
    const unsignedRes = await t.fetch(M3_OAUTH_BRIDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'oauth_register' }),
    })
    expect(unsignedRes.status).toBe(401)

    const badSigRes = await callSignedBridge(t, { operation: 'oauth_register' }, { bridgeSecret: 'wrong-bridge-secret-00000000' })
    expect(badSigRes.status).toBe(401)

    // 2. Stale timestamp (>60s skew) -> 401.
    const staleTs = String(BASE_TIME - 120_000)
    const staleRes = await callSignedBridge(t, { operation: 'oauth_register' }, { timestamp: staleTs })
    expect(staleRes.status).toBe(401)

    // 3. Oversized (> maxBridgeRequestBytes) payload -> 413.
    const hugeBody = JSON.stringify({ operation: 'oauth_register', pad: 'x'.repeat(M3_OAUTH_LIMITS.maxBridgeRequestBytes + 64) })
    const oversizedRes = await callSignedBridge(t, {}, { rawBodyOverride: hugeBody })
    expect(oversizedRes.status).toBe(413)

    // 4. Deep JSON nesting (>20 levels) -> 400.
    let nested: Record<string, unknown> = { leaf: 1 }
    for (let i = 0; i < 25; i++) nested = { next: nested }
    const deepRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: 'hmacv1_' + 'a'.repeat(64),
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 1, method: 'ping', params: nested },
    })
    expect(deepRes.status).toBe(400)
    expect(await deepRes.json()).toMatchObject({ error: 'max_nesting_depth_exceeded' })

    // 5. Caller-supplied userId / lane / entitlement in bridge envelope -> 400 (strict schema rejects!).
    const spoofedBridgeRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: 'hmacv1_' + 'a'.repeat(64),
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      userId: 'spoofed_owner',
      lane: 'budds_bridge',
      entitlement: true,
      rpc: { jsonrpc: '2.0', id: 1, method: 'ping' },
    })
    expect(spoofedBridgeRes.status).toBe(400)
  })

  test('[Pass 1 #10] raw tokens/codes never persist in Convex DB, MCP JSON-RPC shell works end-to-end with Learn #12 rejection, and off-mode has +0 reads/writes', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedOwner(t, USER_A)

    const issued = await issueGrantPair(t, USER_A, {
      profile: 'claude',
      state: 'raw-state-never-persisted-0001',
      verifier: TEST_PKCE_VERIFIER_A,
    })

    // Confirm atomic users.hasM3HarnessRecords stamping (G-05).
    const ownerRow = await t.run(async ctx => await ctx.db.get(userAId))
    expect(ownerRow?.hasM3HarnessRecords).toBe(true)

    // Rotate once to exercise parentTokenDigest lineage as well.
    const r1Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, issued.tokens.refreshToken)
    const rotated = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: r1Digest,
      clientId: issued.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    if (!rotated.ok) throw new Error('Expected rotation')

    // Dump EVERY row across ALL 8 learnM3* tables and assert ZERO raw secrets appear anywhere!
    const allM3Rows = await t.run(async (ctx) => {
      const dump: Record<string, unknown[]> = {}
      for (const table of LEARN_M3_HARNESS_COLLECTIONS) {
        dump[table] = await ctx.db.query(table).take(200)
      }
      return dump
    })
    const serializedDb = JSON.stringify(allM3Rows)
    const rawSecrets = [
      issued.state,
      issued.authorization.authorizationCode,
      issued.tokens.accessToken,
      issued.tokens.refreshToken,
      rotated.accessToken,
      rotated.refreshToken,
      TEST_PKCE_VERIFIER_A,
      'session-binding-fixture-0001',
    ]
    for (const secret of rawSecrets) {
      expect(serializedDb, `Raw secret ${secret.slice(0, 10)}... must NEVER be persisted in Convex DB`).not.toContain(secret)
    }

    // Authenticated MCP JSON-RPC shell: initialize, ping, tools/list (exact 8 frozen tools), tools/call (#12 + fail-closed PR 2 hook).
    const a2Digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, rotated.accessToken)

    const initRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 1, method: 'initialize' },
    })
    expect(initRes.status).toBe(200)
    expect(initRes.headers.get('cache-control')).toBe('no-store')
    expect(initRes.headers.get('pragma')).toBe('no-cache')
    expect(await initRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        serverInfo: { name: 'budds-harness-mcp', version: BUDDS_HARNESS_MCP_CONTRACT_VERSION },
      },
    })

    const pingRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 2, method: 'ping' },
    })
    expect(pingRes.status).toBe(200)
    expect(await pingRes.json()).toEqual({ jsonrpc: '2.0', id: 2, result: {} })

    const listRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    })
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json() as { result: { tools: Array<{ name: string }> } }
    expect(listBody.result.tools.map(tool => tool.name)).toEqual([...BUDDS_HARNESS_MCP_TOOLS])

    // Learn Standard #12 identity field rejected on tools/call.
    const spoofedToolRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          arguments: { userId: 'victim_user_id', energyMode: 'standard_25' },
        },
      },
    })
    expect(spoofedToolRes.status).toBe(200)
    expect(await spoofedToolRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 4,
      error: {
        code: -32602,
        data: { code: 'forbidden_identity_field' },
      },
    })

    // Valid tools/call dispatches to the real M3 PR 3 domain adapter and returns canonical MCP result.
    const validToolRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: a2Digest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          arguments: { energyMode: 'minimum_15' },
        },
      },
    })
    expect(validToolRes.status).toBe(200)
    expect(await validToolRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 5,
      result: {
        isError: false,
        structuredContent: {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane: 'remote_mcp',
          energyMode: 'minimum_15',
          recommendedDurationMinutes: 15,
        },
      },
    })

    // Off-mode parity: literal default flags are false AND off-mode produces exact 0 DB reads/writes.
    expect(m3Flags.actualHasM3).toBe(false)
    expect(m3Flags.actualRemoteMcp).toBe(false)
    expect(m3Flags.actualHarnessPreferences).toBe(false)
    expect(m3Flags.actualByokVault).toBe(false)

    m3Flags.hasAny = false
    m3Flags.remoteMcp = false

    const offObserved = await observeParityCase(
      t,
      ['users', ...LEARN_M3_HARNESS_COLLECTIONS],
      false,
      async () => {
        const listOff = await t.withIdentity(USER_A).query(api.learnM3OAuth.listHarnessOAuthGrants, {})
        expect(listOff).toEqual({
          enabled: false,
          policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
          reason: 'm3_remote_mcp_disabled',
        })
        const bridgeOff = await callSignedBridge(t, {
          operation: 'mcp_rpc',
          tokenDigest: a2Digest,
          resource: M3_OAUTH_CANONICAL_RESOURCE,
          rpc: { jsonrpc: '2.0', id: 9, method: 'ping' },
        })
        expect(bridgeOff.status).toBe(404)
        return null
      },
    )
    expect(offObserved.cost.documents).toBe(0)
    expect(offObserved.cost.ranges).toBe(0)
    expect(offObserved.cost.writes).toBe(0)
    expect(offObserved.cost.bytes).toBe(0)
    expect(offObserved.cost.scheduled).toBe(0)

    // Fail-closed when M3_OAUTH_TOKEN_HMAC_KEY is unset.
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true
    vi.stubEnv('M3_OAUTH_TOKEN_HMAC_KEY', '')
    const missingKeyRes = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: r1Digest,
      clientId: issued.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(missingKeyRes.ok).toBe(false)
    if (!missingKeyRes.ok) expect(missingKeyRes.error).toBe('server_error')
  })

  test('[#843 P3 follow-up] single-flag isolation: remoteMcp-only vs harnessPreferences-only vs byokVault-only', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. remoteMcp ONLY -> OAuth works; harnessPreferences and credential metadata stay disabled with 0 reads/writes.
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true
    m3Flags.harnessPreferences = false
    m3Flags.byokVault = false

    expect(await asA.query(api.learnM3OAuth.listHarnessOAuthGrants, {})).toMatchObject({
      enabled: true,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      grants: [],
    })
    const prefsWhileRemoteOnly = await observeParityCase(t, ['users', ...LEARN_M3_HARNESS_COLLECTIONS], false, async () => {
      expect(await asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})).toEqual({
        enabled: false,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        reason: 'm3_harness_disabled',
      })
      expect(await asA.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})).toEqual({
        enabled: false,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        reason: 'm3_harness_disabled',
      })
      return null
    })
    expect(prefsWhileRemoteOnly.cost.documents).toBe(0)
    expect(prefsWhileRemoteOnly.cost.writes).toBe(0)

    // 2. harnessPreferences ONLY -> preferences & credential metadata work; remoteMcp stays disabled with 0 reads/writes.
    m3Flags.hasAny = true
    m3Flags.remoteMcp = false
    m3Flags.harnessPreferences = true
    m3Flags.byokVault = false

    expect(await asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})).toMatchObject({ enabled: true })
    expect(await asA.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})).toMatchObject({ enabled: true })
    const remoteWhilePrefsOnly = await observeParityCase(t, ['users', ...LEARN_M3_HARNESS_COLLECTIONS], false, async () => {
      expect(await asA.query(api.learnM3OAuth.listHarnessOAuthGrants, {})).toEqual({
        enabled: false,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        reason: 'm3_remote_mcp_disabled',
      })
      const bridgeRes = await callSignedBridge(t, {
        operation: 'oauth_register',
        profile: 'claude',
        displayName: 'Should Stay Off',
        redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
        allowedScopes: ['budds.learn.read'],
      })
      expect(bridgeRes.status).toBe(404)
      return null
    })
    expect(remoteWhilePrefsOnly.cost.documents).toBe(0)
    expect(remoteWhilePrefsOnly.cost.writes).toBe(0)

    // 3. byokVault ONLY -> credential metadata works; harnessPreferences AND remoteMcp stay disabled with 0 reads/writes.
    m3Flags.hasAny = true
    m3Flags.remoteMcp = false
    m3Flags.harnessPreferences = false
    m3Flags.byokVault = true

    expect(await asA.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})).toMatchObject({ enabled: true })
    const othersWhileByokOnly = await observeParityCase(t, ['users', ...LEARN_M3_HARNESS_COLLECTIONS], false, async () => {
      expect(await asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})).toEqual({
        enabled: false,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        reason: 'm3_harness_disabled',
      })
      expect(await asA.query(api.learnM3OAuth.listHarnessOAuthGrants, {})).toEqual({
        enabled: false,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        reason: 'm3_remote_mcp_disabled',
      })
      return null
    })
    expect(othersWhileByokOnly.cost.documents).toBe(0)
    expect(othersWhileByokOnly.cost.writes).toBe(0)
  })

  test('[Tier 1 P1 #1 & Tier 2 #4] bridge rejects unauthenticated/stale/oversized-Content-Length BEFORE reading body, cancels oversized chunked streams incrementally, and permits valid 256 KiB / depth-20 payloads after bridge wrapping', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    const issued = await issueGrantPair(t, USER_A, { profile: 'claude' })
    const accessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, issued.tokens.accessToken)

    const unusedCtx = {
      runQuery: vi.fn(),
      runMutation: vi.fn(),
    } as unknown as ActionCtx

    function createCountingChunkedStream(totalChunks: number, chunkBytes: number) {
      let chunksPulled = 0
      let cancelled = false
      const payloadChunk = new Uint8Array(chunkBytes).fill(0x78)
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunksPulled >= totalChunks) {
            controller.close()
            return
          }
          chunksPulled += 1
          controller.enqueue(payloadChunk)
        },
        cancel() {
          cancelled = true
        },
      }, { highWaterMark: 0 })
      return {
        stream,
        getChunksPulled: () => chunksPulled,
        wasCancelled: () => cancelled,
      }
    }

    // 1. Unauthenticated oversized request -> 401 with ZERO body chunks read.
    const unauthStream = createCountingChunkedStream(32, 64 * 1024)
    const unauthReq = new Request(`https://convex.test${M3_OAUTH_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(2 * 1024 * 1024),
      },
      body: unauthStream.stream,
      duplex: 'half',
    } as RequestInit)
    const unauthGetReaderSpy = vi.spyOn(unauthReq.body!, 'getReader')
    const unauthArrayBufferSpy = vi.spyOn(unauthReq, 'arrayBuffer')
    const unauthRes = await handleM3McpBridgeHttpRequest(unusedCtx, unauthReq)
    expect(unauthRes.status).toBe(401)
    expect(unauthStream.getChunksPulled()).toBe(0)
    expect(unauthGetReaderSpy).not.toHaveBeenCalled()
    expect(unauthArrayBufferSpy).not.toHaveBeenCalled()

    // 2. Stale-timestamp oversized request -> 401 with ZERO body chunks read.
    const staleStream = createCountingChunkedStream(32, 64 * 1024)
    const staleReq = new Request(`https://convex.test${M3_OAUTH_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: String(BASE_TIME - 120_000),
        [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: `hmacv1_${'a'.repeat(64)}`,
      },
      body: staleStream.stream,
      duplex: 'half',
    } as RequestInit)
    const staleGetReaderSpy = vi.spyOn(staleReq.body!, 'getReader')
    const staleRes = await handleM3McpBridgeHttpRequest(unusedCtx, staleReq)
    expect(staleRes.status).toBe(401)
    expect(staleStream.getChunksPulled()).toBe(0)
    expect(staleGetReaderSpy).not.toHaveBeenCalled()

    // 3. Valid bridge headers + oversized declared Content-Length -> 413 with ZERO body chunks read.
    const bigHeaderStream = createCountingChunkedStream(32, 64 * 1024)
    const bigHeaderReq = new Request(`https://convex.test${M3_OAUTH_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(M3_OAUTH_LIMITS.maxBridgeRequestBytes + 1),
        [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: String(BASE_TIME),
        [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: `hmacv1_${'b'.repeat(64)}`,
      },
      body: bigHeaderStream.stream,
      duplex: 'half',
    } as RequestInit)
    const bigHeaderGetReaderSpy = vi.spyOn(bigHeaderReq.body!, 'getReader')
    const bigHeaderRes = await handleM3McpBridgeHttpRequest(unusedCtx, bigHeaderReq)
    expect(bigHeaderRes.status).toBe(413)
    expect(bigHeaderStream.getChunksPulled()).toBe(0)
    expect(bigHeaderGetReaderSpy).not.toHaveBeenCalled()

    // 4. Valid bridge headers + chunked streaming body > maxBridgeRequestBytes (NO Content-Length) -> 413 & early cancel!
    const chunkedStream = createCountingChunkedStream(32, 64 * 1024)
    const chunkedReq = new Request(`https://convex.test${M3_OAUTH_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: String(BASE_TIME),
        [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: `hmacv1_${'c'.repeat(64)}`,
      },
      body: chunkedStream.stream,
      duplex: 'half',
    } as RequestInit)
    const chunkedRes = await handleM3McpBridgeHttpRequest(unusedCtx, chunkedReq)
    expect(chunkedRes.status).toBe(413)
    expect(chunkedStream.wasCancelled()).toBe(true)
    expect(chunkedStream.getChunksPulled()).toBeLessThanOrEqual(6)

    // 5. Bridge headroom (Tier 2 #4): valid client RPC right at 256 KiB succeeds after bridge wrapping!
    const baseRpc = { jsonrpc: '2.0' as const, id: 77, method: 'ping' as const, params: { pad: '' } }
    const padLen = M3_OAUTH_LIMITS.maxRequestBytes - JSON.stringify(baseRpc).length
    const boundaryRpc = { ...baseRpc, params: { pad: 'z'.repeat(padLen) } }
    expect(new TextEncoder().encode(JSON.stringify(boundaryRpc)).byteLength).toBe(M3_OAUTH_LIMITS.maxRequestBytes)
    const boundaryBridgePayload = {
      operation: 'mcp_rpc' as const,
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: boundaryRpc,
    }
    expect(new TextEncoder().encode(JSON.stringify(boundaryBridgePayload)).byteLength).toBeGreaterThan(M3_OAUTH_LIMITS.maxRequestBytes)
    const boundaryRes = await callSignedBridge(t, boundaryBridgePayload)
    expect(boundaryRes.status).toBe(200)
    expect(await boundaryRes.json()).toEqual({ jsonrpc: '2.0', id: 77, result: {} })

    // 6. Bridge headroom (Tier 2 #4): valid client RPC right at depth 20 succeeds; depth 21 fails closed!
    let depth20Params: Record<string, unknown> = { ok: true }
    for (let i = 0; i < 19; i++) depth20Params = { n: depth20Params }
    const depth20Res = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 78, method: 'ping', params: depth20Params },
    })
    expect(depth20Res.status).toBe(200)

    const depth21Res = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: { jsonrpc: '2.0', id: 79, method: 'ping', params: { extra: depth20Params } },
    })
    expect(depth21Res.status).toBe(400)
    expect(await depth21Res.json()).toMatchObject({ error: 'max_nesting_depth_exceeded' })
  })

  test('owner capacity protects one consumed refresh per grant plus a new token pair', () => {
    const { maxOwnerGrants, maxOwnerTokens, maxRetainedConsumedRefreshTokensPerGrant } = M3_OAUTH_LIMITS
    expect(maxRetainedConsumedRefreshTokensPerGrant).toBeGreaterThanOrEqual(1)
    expect(maxOwnerTokens).toBeGreaterThanOrEqual(maxOwnerGrants * 3 + 2)
  })

  test('owner capacity admits the final exchange with every prior grant rotated once', async () => {
    const { issue, issueRotated, grants, tokens } = await ownerCapacityFixture()
    const prior = M3_OAUTH_LIMITS.maxOwnerGrants - 1
    await issueRotated(prior)
    const last = await issue()
    expect(await grants()).toHaveLength(M3_OAUTH_LIMITS.maxOwnerGrants)
    const rows = await tokens()
    expect(rows).toHaveLength(prior * 3 + 2)
    expect(rows.filter(row => row.grantId === last.grantId && row.status === 'active')).toHaveLength(2)
    await expect(issue()).rejects.toThrow('Token exchange failed: invalid_grant')
  })

  test('owner capacity permits both first rotations at the grant limit and revokes only the replayed family', async () => {
    const { issue, issueRotated, rotate, grants, tokens } = await ownerCapacityFixture()
    const count = M3_OAUTH_LIMITS.maxOwnerGrants
    await issueRotated(count - 2)
    const first = await issue()
    const second = await issue()
    expect(await tokens()).toHaveLength((count - 2) * 3 + 4)
    expect((await rotate(first.refreshToken)).ok).toBe(true)
    expect((await rotate(second.refreshToken)).ok).toBe(true)
    expect(await tokens()).toHaveLength(count * 3)
    expect(await rotate(first.refreshToken)).toMatchObject({ ok: false, error: 'invalid_grant', familyRevoked: true })
    const revoked = (await tokens()).filter(row => row.status === 'revoked')
    expect(revoked).toHaveLength(3)
    expect(revoked.every(row => row.grantId === first.grantId)).toBe(true)
    expect((await grants()).filter(row => row.status === 'revoked').map(row => row.grantId)).toEqual([first.grantId])

    await issue()
    expect(await grants()).toHaveLength(count)
    expect((await tokens()).some(row => row.grantId === first.grantId)).toBe(false)
  })

  test('owner capacity reclaims expired token families before the absolute grant expiry', async () => {
    const { issue, rotate, grants, tokens } = await ownerCapacityFixture()
    const stale = await issue()
    vi.advanceTimersByTime(60_000)
    for (let i = 1; i < M3_OAUTH_LIMITS.maxOwnerGrants; i++) await issue()
    vi.advanceTimersByTime(M3_OAUTH_LIFETIMES_MS.refreshTokenTtlMs - 60_000)
    const replacement = await issue()
    const remaining = await grants()
    expect(remaining).toHaveLength(M3_OAUTH_LIMITS.maxOwnerGrants)
    expect(remaining.some(grant => grant.grantId === stale.grantId)).toBe(false)
    expect((await rotate(replacement.refreshToken)).ok).toBe(true)

    vi.advanceTimersByTime(M3_OAUTH_LIFETIMES_MS.grantAbsoluteTtlMs)
    await issue()
    expect(await grants()).toHaveLength(1)
    expect(await tokens()).toHaveLength(2)
  })

  test('[Tier 1 P1 #3] bounded rolling refresh history allows 70 consecutive rotations with <=6 rows, reuse detection intact, and guaranteed fresh re-authorization recovery', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. Rotate one grant 70 consecutive times, well beyond the per-grant history window.
    const issued = await issueGrantPair(t, USER_A, { profile: 'claude', deviceLabel: 'Long Study Session' })
    let currentRefresh = issued.tokens.refreshToken
    let currentAccess = issued.tokens.accessToken
    let savedEvictedRefresh = ''
    let savedPreviousRefresh = ''

    for (let i = 1; i <= 70; i++) {
      vi.advanceTimersByTime(60_000)
      const refreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, currentRefresh)
      if (i === 10) savedEvictedRefresh = currentRefresh
      if (i === 70) savedPreviousRefresh = currentRefresh
      const rotated = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: refreshDigest,
        clientId: issued.client.clientId,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      })
      expect(rotated.ok, `rotation #${i} should succeed`).toBe(true)
      if (!rotated.ok) throw new Error(`Rotation #${i} failed: ${rotated.errorDescription}`)
      currentRefresh = rotated.refreshToken
      currentAccess = rotated.accessToken
    }

    // Latest access token works, and owner token rows stay strictly bounded at <= 6
    // (1 active access + 1 active refresh + maxRetainedConsumedRefreshTokensPerGrant=4 consumed refresh).
    const latestAccessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, currentAccess)
    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: latestAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(true)

    const tokenBreakdown = await t.run(async (ctx) => {
      const ownerRows = await ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_user', q => q.eq('userId', userAId))
        .take(100)
      const grantRows = await ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_grant_id', q => q.eq('grantId', issued.tokens.grantId))
        .take(100)
      return {
        ownerTotal: ownerRows.length,
        accessCount: grantRows.filter(r => r.tokenKind === 'access').length,
        activeRefreshCount: grantRows.filter(r => r.tokenKind === 'refresh' && r.status === 'active').length,
        consumedRefreshCount: grantRows.filter(r => r.tokenKind === 'refresh' && r.status === 'rotated').length,
      }
    })
    expect(tokenBreakdown.ownerTotal).toBeLessThanOrEqual(6)
    expect(tokenBreakdown).toEqual({
      ownerTotal: 2 + M3_OAUTH_LIMITS.maxRetainedConsumedRefreshTokensPerGrant,
      accessCount: 1,
      activeRefreshCount: 1,
      consumedRefreshCount: M3_OAUTH_LIMITS.maxRetainedConsumedRefreshTokensPerGrant,
    })

    // Fresh authorization + code exchange succeeds cleanly even AFTER 70 consecutive rotations on an active grant!
    const freshWhileActive = await issueGrantPair(t, USER_A, { profile: 'chatgpt', deviceLabel: 'Fresh Re-Auth After 70 Rotations' })
    const freshWhileActiveAccessDigest = await computeKeyedPurposeDigest(
      TEST_HMAC_KEY,
      M3_OAUTH_DIGEST_PURPOSES.accessToken,
      freshWhileActive.tokens.accessToken,
    )
    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: freshWhileActiveAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(true)
    await asA.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
      grantId: freshWhileActive.tokens.grantId,
      reason: 'cleanup_fresh_reauth_check',
    })

    // Replaying an evicted older refresh token (#10) fails closed with 400 invalid_grant (without revoking active grant).
    const evictedDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, savedEvictedRefresh)
    const evictedRes = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: evictedDigest,
      clientId: issued.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(evictedRes).toMatchObject({
      ok: false,
      error: 'invalid_grant',
      familyRevoked: false,
    })
    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: latestAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(true)

    // Replaying the immediately previous rotated refresh token (#69, consumed on rotation #70)
    // STILL atomically revokes the ENTIRE grant family!
    const previousDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, savedPreviousRefresh)
    const reuseRes = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: previousDigest,
      clientId: issued.client.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(reuseRes.ok).toBe(false)
    if (!reuseRes.ok) expect(reuseRes.familyRevoked).toBe(true)

    expect((await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: latestAccessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })).ok).toBe(false)

    // 2. After grant revocation, fresh authorization + code exchange (and 36 revoke+re-authorize cycles) succeeds cleanly!
    const sharedClient = await registerClient(t, { profile: 'claude', displayName: 'Reconnect Client' })
    if (!sharedClient.ok) throw new Error('Expected client registration')
    const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

    for (let i = 1; i <= 36; i++) {
      vi.advanceTimersByTime(M3_OAUTH_LIFETIMES_MS.authCodeTtlMs + 1000)
      const auth = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
        responseType: 'code',
        clientId: sharedClient.clientId,
        redirectUri: sharedClient.redirectUris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state: `reconnect-cycle-state-${i}`,
        requestedScopes: ['budds.learn.read'],
        sessionBinding: `session-bind-reconnect-${i}`,
      })
      expect(auth.enabled).toBe(true)
      if (!auth.enabled) throw new Error('Expected enabled auth')

      const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth.authorizationCode)
      const exchanged = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
        codeDigest,
        codeVerifier: TEST_PKCE_VERIFIER_A,
        clientId: sharedClient.clientId,
        redirectUri: sharedClient.redirectUris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      })
      expect(exchanged.ok, `re-authorize #${i} should succeed`).toBe(true)
      if (!exchanged.ok) throw new Error(`Exchange #${i} failed: ${exchanged.errorDescription}`)

      const revoked = await asA.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
        grantId: exchanged.grantId,
        reason: `disconnect_cycle_${i}`,
      })
      expect(revoked).toMatchObject({ enabled: true, revoked: true })
    }

    // Owner row counts stay strictly bounded after 36 disconnect/reconnect cycles.
    const finalCounts = await t.run(async ctx => ({
      grants: (await ctx.db.query('learnM3OAuthGrants').withIndex('by_user', q => q.eq('userId', userAId)).take(100)).length,
      tokens: (await ctx.db.query('learnM3OAuthTokens').withIndex('by_user', q => q.eq('userId', userAId)).take(100)).length,
      transactions: (await ctx.db.query('learnM3OAuthTransactions').withIndex('by_user', q => q.eq('userId', userAId)).take(100)).length,
    }))
    expect(finalCounts.grants).toBeLessThanOrEqual(2)
    expect(finalCounts.tokens).toBeLessThanOrEqual(4)
    expect(finalCounts.transactions).toBeLessThanOrEqual(2)

    // Fill the owner cap with rolling history, forcing eviction during rotation and exchange.
    const { maxOwnerTokens, maxRetainedConsumedRefreshTokensPerGrant } = M3_OAUTH_LIMITS
    const pressureGrants = Math.ceil(maxOwnerTokens / (2 + maxRetainedConsumedRefreshTokensPerGrant))
    const userBId = await seedOwner(t, USER_B)
    const asB = t.withIdentity(USER_B)
    const capClient = await registerClient(t, { profile: 'claude', displayName: 'Cap Pressure Client' })
    if (!capClient.ok) throw new Error('Expected cap client registration')
    const grantLastRotatedDigests: Array<{ grantId: string, lastRotatedDigest: string }> = []

    for (let g = 1; g <= pressureGrants; g++) {
      vi.advanceTimersByTime(1000)
      const auth = await asB.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
        responseType: 'code',
        clientId: capClient.clientId,
        redirectUri: capClient.redirectUris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state: `cap-pressure-grant-${g}`,
        requestedScopes: ['budds.learn.read'],
        sessionBinding: `session-bind-cap-${g}`,
      })
      if (!auth.enabled) throw new Error('Expected enabled auth')
      const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth.authorizationCode)
      const exchanged = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
        codeDigest,
        codeVerifier: TEST_PKCE_VERIFIER_A,
        clientId: capClient.clientId,
        redirectUri: capClient.redirectUris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      })
      if (!exchanged.ok) throw new Error(`Cap grant #${g} exchange failed: ${exchanged.errorDescription}`)

      let refresh = exchanged.refreshToken
      let lastRotatedDigest = ''
      const rotations = maxRetainedConsumedRefreshTokensPerGrant
      for (let r = 1; r <= rotations; r++) {
        vi.advanceTimersByTime(1000)
        const digest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, refresh)
        lastRotatedDigest = digest
        const rotated = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
          refreshTokenDigest: digest,
          clientId: capClient.clientId,
          resource: M3_OAUTH_CANONICAL_RESOURCE,
        })
        if (!rotated.ok) throw new Error(`Cap grant #${g} rotation #${r} failed: ${rotated.errorDescription}`)
        refresh = rotated.refreshToken
      }
      grantLastRotatedDigests.push({ grantId: exchanged.grantId, lastRotatedDigest })
    }

    const beforeCapExchangeCount = await t.run(async ctx =>
      (await ctx.db.query('learnM3OAuthTokens').withIndex('by_user', q => q.eq('userId', userBId)).take(maxOwnerTokens + 1)).length,
    )
    expect(beforeCapExchangeCount).toBe(M3_OAUTH_LIMITS.maxOwnerTokens)

    // A new exchange needs two slots at the owner cap.
    vi.advanceTimersByTime(1000)
    const freshAuth = await asB.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: capClient.clientId,
      redirectUri: capClient.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'cap-pressure-recovery',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-bind-cap-recovery',
    })
    if (!freshAuth.enabled) throw new Error('Expected enabled recovery auth')
    const freshCodeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, freshAuth.authorizationCode)
    const freshExchange = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
      codeDigest: freshCodeDigest,
      codeVerifier: TEST_PKCE_VERIFIER_A,
      clientId: capClient.clientId,
      redirectUri: capClient.redirectUris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(freshExchange.ok, 'Fresh code exchange at the owner cap must succeed').toBe(true)

    const afterExchange = await t.run(ctx => ctx.db.query('learnM3OAuthTokens')
      .withIndex('by_user', q => q.eq('userId', userBId)).take(maxOwnerTokens + 1))
    expect(afterExchange).toHaveLength(maxOwnerTokens)
    const retained = new Set(afterExchange.filter(row => row.status === 'rotated').map(row => row.tokenDigest))
    expect(grantLastRotatedDigests.every(row => retained.has(row.lastRotatedDigest))).toBe(true)
    const grant1Reuse = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
      refreshTokenDigest: grantLastRotatedDigests[0]!.lastRotatedDigest,
      clientId: capClient.clientId,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(grant1Reuse).toMatchObject({
      ok: false,
      error: 'invalid_grant',
      familyRevoked: true,
    })
  })

  test('[Tier 2 #1, #3, #6] revokeHarnessOAuthGrant off-mode incurs zero M3 table reads, rpc.params wrapper enforces Learn #12, and live client.allowedScopes narrowing takes immediate effect', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, USER_A)
    await seedOwner(t, USER_B)
    const asB = t.withIdentity(USER_B)

    // Tier 2 #1: ordinary user (hasM3HarnessRecords !== true) calling revokeHarnessOAuthGrant off-mode -> 0 learnM3* reads/writes!
    m3Flags.hasAny = false
    m3Flags.remoteMcp = false
    const offRevokeObserved = await observeParityCase(
      t,
      [...LEARN_M3_HARNESS_COLLECTIONS],
      false,
      async () => {
        const res = await asB.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
          grantId: 'm3g_ordinary_off_000000000000',
        })
        expect(res).toEqual({
          enabled: false,
          policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
          reason: 'm3_remote_mcp_disabled',
        })
        return null
      },
    )
    // Zero M3 table index reads (no `learnM3HarnessPreferences` or `learnM3OAuth*` reads) and zero writes;
    // only `requireLearnV2MutationAccess`'s single `users` + `accountDeletionJobs` lookup executes.
    expect(Object.keys(offRevokeObserved.cost.indexes).filter(key => key.startsWith('learnM3'))).toEqual([])
    expect(offRevokeObserved.cost.indexes).toEqual({
      'accountDeletionJobs.by_userId': 1,
      'users.by_tokenIdentifier': 1,
    })
    expect(offRevokeObserved.cost.documents).toBe(1)
    expect(offRevokeObserved.cost.writes).toBe(0)

    // Re-enable remoteMcp for Tier 2 #3 and #6 checks.
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true
    const issued = await issueGrantPair(t, USER_A, {
      profile: 'claude',
      scopes: ['budds.learn.read', 'budds.learn.write'],
    })
    const accessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, issued.tokens.accessToken)

    // Tier 2 #3: forbidden caller-identity key on rpc.params wrapper (outside `arguments`) AND on `ping` -> rejected!
    const wrapperIdentityRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 88,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          userId: 'spoofed_wrapper_user',
          arguments: { energyMode: 'standard_25' },
        },
      },
    })
    expect(wrapperIdentityRes.status).toBe(200)
    expect(await wrapperIdentityRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 88,
      error: {
        code: -32602,
        data: { code: 'forbidden_identity_field' },
      },
    })

    const pingIdentityRes = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 89,
        method: 'ping',
        params: { ownerId: 'spoofed_ping_owner' },
      },
    })
    expect(pingIdentityRes.status).toBe(200)
    expect(await pingIdentityRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 89,
      error: {
        code: -32602,
        data: { code: 'forbidden_identity_field' },
      },
    })

    // Tier 2 #6: narrowing client.allowedScopes live immediately blocks write scope on active access token!
    await t.run(async (ctx) => {
      const clientRow = await ctx.db
        .query('learnM3OAuthClients')
        .withIndex('by_client_id', q => q.eq('clientId', issued.client.clientId))
        .unique()
      if (!clientRow) throw new Error('Expected client row')
      await ctx.db.patch(clientRow._id, {
        allowedScopes: ['budds.learn.read'],
        updatedAt: BASE_TIME + 500,
      })
    })

    const verifyWrite = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requiredScopes: ['budds.learn.write'],
    })
    expect(verifyWrite.ok).toBe(false)
    if (!verifyWrite.ok) {
      expect(verifyWrite.code).toBe('insufficient_scope')
      expect(verifyWrite.httpStatus).toBe(403)
    }

    const verifyRead = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      requiredScopes: ['budds.learn.read'],
    })
    expect(verifyRead.ok).toBe(true)
    if (verifyRead.ok) {
      expect(verifyRead.scopes).toEqual(['budds.learn.read'])
    }
  })

  test('[B1 Launch Gate] getHarnessOAuthConsentContext enforces off-mode +0 reads, Learn V2 access, client/redirect/scope authority, and bridge handles notifications/initialized as HTTP 202', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedOwner(t, USER_A, { entitled: true })
    await seedOwner(t, USER_B, { entitled: false })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const expectedOwnerADigest = await computeHarnessOAuthConsentOwnerDigest(userAId)
    expect(expectedOwnerADigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(expectedOwnerADigest).not.toContain(String(userAId))

    const regClient = await registerClient(t, {
      profile: 'claude',
      displayName: 'Claude Consent Client',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      allowedScopes: ['budds.learn.read'],
    })
    if (!regClient.ok) throw new Error('Expected client registration')
    const issued = await issueGrantPair(t, USER_A, {
      client: regClient,
      scopes: ['budds.learn.read'],
      state: 'b1_consent_ctx_state_001',
    })

    // 1. Valid consent lookup returns verified client metadata.
    const okConsent = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: issued.client.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScopes: ['budds.learn.read'],
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(okConsent).toEqual({
      enabled: true,
      valid: true,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      clientId: issued.client.clientId,
      displayName: 'Claude Consent Client',
      profile: 'claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      scopes: ['budds.learn.read'],
      consentOwnerDigest: expectedOwnerADigest,
    })

    // 2. Unregistered client, mismatched redirect URI, and disallowed scope fail closed (`valid: false`).
    const unknownClient = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: 'm3cl_unknown_client_000000000000',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScopes: ['budds.learn.read'],
    })
    expect(unknownClient).toMatchObject({ enabled: true, valid: false, error: 'invalid_client' })

    const wrongRedirect = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: issued.client.clientId,
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      requestedScopes: ['budds.learn.read'],
    })
    expect(wrongRedirect).toMatchObject({ enabled: true, valid: false, error: 'invalid_request' })

    const excessScope = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: issued.client.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScopes: ['budds.learn.write'],
    })
    expect(excessScope).toMatchObject({ enabled: true, valid: false, error: 'invalid_scope' })

    // 3. Non-entitled user is rejected by requireLearnV2QueryAccess (G-01).
    await expect(asB.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: issued.client.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScopes: ['budds.learn.read'],
    })).rejects.toThrow(/Learn V2 access denied/i)

    // 4. Bridge handles authenticated `notifications/initialized` as HTTP 202 with empty body + `no-store`.
    const accessDigest = await computeKeyedPurposeDigest(
      TEST_HMAC_KEY,
      M3_OAUTH_DIGEST_PURPOSES.accessToken,
      issued.tokens.accessToken,
    )
    const notif202 = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
    })
    expect(notif202.status).toBe(202)
    expect(notif202.headers.get('cache-control')).toBe('no-store')
    expect(await notif202.text()).toBe('')

    // Learn Standard #12 caller-identity scan still applies to `notifications/initialized` params!
    const notifIdentityLeak = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: accessDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: { userId: 'spoofed_owner' },
      },
    })
    expect(notifIdentityLeak.status).toBe(200)
    expect(await notifIdentityLeak.json()).toMatchObject({
      jsonrpc: '2.0',
      error: {
        code: -32602,
        data: { code: 'forbidden_identity_field' },
      },
    })

    // Invalid bearer token on `notifications/initialized` fails closed with HTTP 401!
    const badDigest = await computeKeyedPurposeDigest(
      TEST_HMAC_KEY,
      M3_OAUTH_DIGEST_PURPOSES.accessToken,
      'm3a_invalid_token_000000000000000000000000',
    )
    const notifUnauth = await callSignedBridge(t, {
      operation: 'mcp_rpc',
      tokenDigest: badDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
    })
    expect(notifUnauth.status).toBe(401)
    expect(notifUnauth.headers.get('www-authenticate')).toContain('invalid_token')

    // 5. Off-mode returns disabled response with exact +0 DB reads.
    m3Flags.hasAny = false
    m3Flags.remoteMcp = false
    const offObserved = await observeParityCase(
      t,
      ['learnM3OAuthClients', 'users'],
      true,
      async () => {
        const res = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
          clientId: issued.client.clientId,
          redirectUri: 'https://claude.ai/api/mcp/auth_callback',
          requestedScopes: ['budds.learn.read'],
        })
        expect(res).toEqual({
          enabled: false,
          policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
          reason: 'm3_remote_mcp_disabled',
        })
        return null
      },
    )
    expect(offObserved.cost.documents).toBe(0)
    expect(offObserved.cost.writes).toBe(0)
  })

  test('[PR #926 P1] createHarnessOAuthAuthorization enforces expectedConsentOwnerDigest fail-closed with zero transactions on mismatch', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedOwner(t, USER_A, { entitled: true })
    await seedOwner(t, USER_B, { entitled: true })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const regClient = await registerClient(t, {
      profile: 'claude',
      displayName: 'Claude Owner Continuity Client',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      allowedScopes: ['budds.learn.read'],
    })
    if (!regClient.ok) throw new Error('Expected client registration')

    const consentContextA = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: regClient.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScopes: ['budds.learn.read'],
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })
    expect(consentContextA.enabled && consentContextA.valid).toBe(true)
    if (!consentContextA.enabled || !consentContextA.valid) {
      throw new Error('Expected valid consent context for Learner A')
    }

    const challenge = await computePkceS256Challenge('convex-consent-continuity-verifier-0000000000000')

    // 1. Learner B submitting Learner A's expectedConsentOwnerDigest throws & creates 0 rows!
    await expect(asB.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: regClient.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'convex-owner-mismatch-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-binding-learner-b',
      expectedConsentOwnerDigest: consentContextA.consentOwnerDigest,
    })).rejects.toThrow(/OAuth consent account mismatch/i)

    // 2. Malformed expectedConsentOwnerDigest throws & creates 0 rows!
    await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: regClient.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'convex-owner-malformed-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-binding-learner-a',
      expectedConsentOwnerDigest: 'not-a-sha256-digest',
    })).rejects.toThrow(/Invalid expectedConsentOwnerDigest/i)

    const txAfterRejections = await t.run(async ctx => await ctx.db.query('learnM3OAuthTransactions').collect())
    expect(txAfterRejections).toHaveLength(0)

    // 3. Learner A submitting Learner A's expectedConsentOwnerDigest succeeds and binds to userAId.
    const okAuth = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: 'code',
      clientId: regClient.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'convex-owner-match-0001',
      requestedScopes: ['budds.learn.read'],
      sessionBinding: 'session-binding-learner-a',
      expectedConsentOwnerDigest: consentContextA.consentOwnerDigest,
    })
    expect(okAuth.enabled).toBe(true)

    const txAfterSuccess = await t.run(async ctx => await ctx.db.query('learnM3OAuthTransactions').collect())
    expect(txAfterSuccess).toHaveLength(1)
    expect(txAfterSuccess[0]!.userId).toBe(userAId)
  })

  test('enforces authoritative B2 harness lane entitlement on OAuth consent, authorization, exchange, refresh, and bearer verification with immediate revocation fail-closed (403)', async () => {
    m3Flags.billingEnabled = true
    try {
      const t = convexTest(schema, modules)
      const userAId = await seedOwner(t, USER_A)
      const asA = t.withIdentity(USER_A)

      const regClient = await t.mutation(internal.learnM3OAuth.internalRegisterOAuthClient, {
        profile: 'claude',
        displayName: 'Claude Remote MCP',
        redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
        allowedScopes: ['budds.learn.read', 'budds.learn.write'],
      })
      if (!regClient.ok) throw new Error('Expected client registration to succeed')

      const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER_A)

      // 1. Free Explorer fails closed on consent context & authorization creation
      const freeConsent = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
        clientId: regClient.clientId,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        requestedScopes: ['budds.learn.read'],
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      })
      expect(freeConsent).toMatchObject({
        enabled: true,
        valid: false,
        error: 'access_denied',
      })

      await expect(asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
        responseType: 'code',
        clientId: regClient.clientId,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        issuer: M3_OAUTH_CANONICAL_ISSUER,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state: 'billing-oauth-free-001',
        requestedScopes: ['budds.learn.read'],
        sessionBinding: 'session-billing-free',
      })).rejects.toThrow(/Harness Pro or Studio subscription is required/i)

      // 2. Grant active Harness Pro subscription -> consent, authorize, exchange, and bearer verify succeed
      await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
        userId: userAId,
        provider: 'stripe',
        providerCustomerId: 'cus_oauth_b2_001',
      })
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'a'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_oauth_b2_pro_active',
          eventType: 'subscription.created',
          occurredAt: BASE_TIME,
          customerRef: 'cus_oauth_b2_001',
          subscriptionRef: 'sub_oauth_b2_001',
          checkoutSessionRef: null,
          chargeRef: null,
          paymentIntentRef: null,
          ownerUserRef: String(userAId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'active',
          currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
          cancelAtPeriodEnd: false,
          revokedImmediately: false,
          refundScope: 'none',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: null,
        },
      })

      const proConsent = await asA.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
        clientId: regClient.clientId,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        requestedScopes: ['budds.learn.read'],
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      })
      expect(proConsent).toMatchObject({ enabled: true, valid: true })

      const authRes = await asA.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
        responseType: 'code',
        clientId: regClient.clientId,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        issuer: M3_OAUTH_CANONICAL_ISSUER,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state: 'billing-oauth-pro-001',
        requestedScopes: ['budds.learn.read'],
        sessionBinding: 'session-billing-pro',
      })
      if (!authRes.enabled) throw new Error('Expected auth to succeed')

      const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, authRes.authorizationCode)
      const exchanged = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
        codeDigest,
        codeVerifier: TEST_PKCE_VERIFIER_A,
        clientId: regClient.clientId,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        issuer: M3_OAUTH_CANONICAL_ISSUER,
      })
      if (!exchanged.ok) throw new Error('Expected code exchange to succeed')

      const accessDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.accessToken, exchanged.accessToken)
      const refreshDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.refreshToken, exchanged.refreshToken)

      const verifiedBeforeRevoke = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
        tokenDigest: accessDigest,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        requiredScopes: ['budds.learn.read'],
      })
      expect(verifiedBeforeRevoke).toMatchObject({ ok: true, ownerUserId: userAId, lane: 'remote_mcp' })

      // 3. Immediate refund revocation -> live bearer verification AND refresh rotation fail closed with 403 / access_denied!
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'b'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_oauth_b2_pro_refunded',
          eventType: 'charge.refunded',
          occurredAt: BASE_TIME + 5_000,
          customerRef: 'cus_oauth_b2_001',
          subscriptionRef: 'sub_oauth_b2_001',
          checkoutSessionRef: null,
          chargeRef: 'ch_oauth_b2_refund',
          paymentIntentRef: null,
          ownerUserRef: String(userAId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'refunded',
          currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
          cancelAtPeriodEnd: false,
          revokedImmediately: true,
          refundScope: 'full',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: 1000,
        },
      })

      const verifiedAfterRevoke = await t.query(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
        tokenDigest: accessDigest,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        requiredScopes: ['budds.learn.read'],
      })
      expect(verifiedAfterRevoke).toMatchObject({
        ok: false,
        code: 'access_denied',
        httpStatus: 403,
      })

      const refreshedAfterRevoke = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: refreshDigest,
        clientId: regClient.clientId,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        issuer: M3_OAUTH_CANONICAL_ISSUER,
      })
      expect(refreshedAfterRevoke).toMatchObject({
        ok: false,
        error: 'access_denied',
      })
    }
    finally {
      m3Flags.billingEnabled = false
    }
  })
})
