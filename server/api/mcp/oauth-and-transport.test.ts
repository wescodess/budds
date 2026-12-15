// @vitest-environment node
/// <reference types="vite/client" />
import { createRequire } from 'node:module'
import { convexTest, type TestConvex } from 'convex-test'
import type { EventHandler, H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { measuredModules } from '../../../tests/fixtures/c4-off-parity/registration-parity'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
} from '../../../shared/learn-m3-harness-mcp'
import {
  computePkceS256Challenge,
  decodeBase64Url,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  M3_OAUTH_LIFETIMES_MS,
  M3_OAUTH_LIMITS,
} from '../../../shared/learn-m3-oauth-mcp'
import {
  configureM3TransportLimitsForTests,
  resetM3TransportStateForTests,
} from '../../utils/m3-mcp-transport'

const h3 = createRequire(import.meta.resolve('nuxt'))('h3') as typeof import('h3')

const m3TestFlags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: true,
  byokVault: false,
}))

const mockConvexOwner = vi.hoisted(() => ({
  client: null as ReturnType<TestConvex<typeof schema>['withIdentity']> | null,
}))

vi.mock('../../../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() { return m3TestFlags.hasAny },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        harnessPreferences: m3TestFlags.harnessPreferences,
        remoteMcp: m3TestFlags.remoteMcp,
        byokVault: m3TestFlags.byokVault,
      }
    },
    isLearnM3HarnessEnabled: () => m3TestFlags.hasAny && m3TestFlags.harnessPreferences,
    isLearnM3RemoteMcpEnabled: () => m3TestFlags.hasAny && m3TestFlags.remoteMcp,
    isLearnM3ByokVaultEnabled: () => m3TestFlags.hasAny && m3TestFlags.byokVault,
  }
})

vi.mock('../../utils/convex-client', () => ({
  makeConvexClient: () => mockConvexOwner.client,
}))

const rawConvexModules = import.meta.glob(['../../../convex/**/*.ts', '!../../../convex/**/*.test.ts'])
const convexModules = measuredModules(rawConvexModules)

const BASE_TIME = Date.UTC(2026, 11, 14, 19, 0, 0)
const TEST_HMAC_KEY = 'local-nitro-m3-oauth-hmac-key-0000'
const TEST_BRIDGE_SECRET = 'local-nitro-m3-bridge-secret-0000'
const SITE_URL = 'https://budds.app'
const CONVEX_SITE_URL = 'https://convex.test.invalid'
const VERIFIER_A = 'nitro-pkce-verifier-alpha-000000000000000000000'
const VERIFIER_WRONG = 'nitro-pkce-verifier-wrong-000000000000000000000'

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|nitro_m3_owner_a',
  name: 'Alice Nitro',
  email: 'alice.nitro@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|nitro_m3_owner_b',
  name: 'Bob Nitro',
  email: 'bob.nitro@example.com',
}

interface ExtractedApprovePayload {
  response_type: 'code'
  client_id: string
  redirect_uri: string
  resource: string
  issuer: string
  code_challenge: string
  code_challenge_method: 'S256'
  state: string
  scope: string
  consent_approved: true
  consent_token: string
  device_label?: string
}

function extractApprovePayloadFromConsentHtml(html: string): ExtractedApprovePayload {
  const match = /const cfg = (\{.*?\});/u.exec(html)
  expect(match, 'Consent HTML must embed client cfg payload').not.toBeNull()
  const parsed = JSON.parse(match![1]!) as { approvePayload: ExtractedApprovePayload }
  expect(parsed.approvePayload.consent_token).toMatch(/^m3ct_v1\./u)
  return parsed.approvePayload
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
      convex: { url: 'https://convex.test.cloud' },
    },
  }))
}

async function createTestNitroApp(handlers: Record<string, EventHandler>, convexToken?: string) {
  const app = h3.createApp({ debug: false })
  app.use(h3.eventHandler(async (event: H3Event) => {
    if (convexToken) {
      event.context.convexToken = convexToken
    }
    const url = new URL(event.path, SITE_URL)
    const method = (event.method || 'GET').toUpperCase()
    const handler = handlers[`${method} ${url.pathname}`] ?? handlers[url.pathname]
    if (!handler) {
      throw h3.createError({ statusCode: 404, message: 'Route not mounted in test app' })
    }
    return await handler(event)
  }))
  return h3.toWebHandler(app)
}

async function seedUser(t: TestConvex<typeof schema>, identity: typeof USER_A) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
    })
  })
}

describe('M3 PR 2: Nitro OAuth 2.1 Discovery/Endpoints & Authenticated Remote MCP Transport', () => {
  let protectedResourceHandler: EventHandler
  let authServerHandler: EventHandler
  let registerHandler: EventHandler
  let authorizeGetHandler: EventHandler
  let authorizeHandler: EventHandler
  let tokenHandler: EventHandler
  let revokeHandler: EventHandler
  let mcpV1Handler: EventHandler

  let bridgeFetchCalls: Array<{ url: string, body: string, headers: Record<string, string> }>
  let bridgeDelayHook: (() => Promise<void>) | null

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    resetM3TransportStateForTests()
    installH3Globals()

    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('M3_OAUTH_TOKEN_HMAC_KEY', TEST_HMAC_KEY)
    vi.stubEnv('M3_MCP_INTERNAL_BRIDGE_SECRET', TEST_BRIDGE_SECRET)
    vi.stubEnv('SITE_URL', SITE_URL)
    vi.stubEnv('BETTER_AUTH_SECRET', 'nitro-oauth-test-better-auth-secret-0000')

    m3TestFlags.hasAny = true
    m3TestFlags.harnessPreferences = false
    m3TestFlags.remoteMcp = true
    m3TestFlags.byokVault = false
    bridgeFetchCalls = []
    bridgeDelayHook = null

    protectedResourceHandler = (await import('../../routes/.well-known/oauth-protected-resource.get')).default as EventHandler
    authServerHandler = (await import('../../routes/.well-known/oauth-authorization-server.get')).default as EventHandler
    registerHandler = (await import('./oauth/register.post')).default as EventHandler
    authorizeGetHandler = (await import('./oauth/authorize.get')).default as EventHandler
    authorizeHandler = (await import('./oauth/authorize.post')).default as EventHandler
    tokenHandler = (await import('./oauth/token.post')).default as EventHandler
    revokeHandler = (await import('./oauth/revoke.post')).default as EventHandler
    mcpV1Handler = (await import('./v1.post')).default as EventHandler
  })

  afterEach(() => {
    resetM3TransportStateForTests()
    mockConvexOwner.client = null
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function wireBridgeToConvex(t: TestConvex<typeof schema>) {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const bodyStr = typeof init?.body === 'string' ? init.body : ''
      const headersObj: Record<string, string> = {}
      if (init?.headers && typeof init.headers === 'object') {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          headersObj[k.toLowerCase()] = v
        }
      }
      bridgeFetchCalls.push({ url: url.toString(), body: bodyStr, headers: headersObj })
      if (bridgeDelayHook) {
        await bridgeDelayHook()
      }
      return await t.fetch(url.pathname, init)
    })
  }

  async function mountAllHandlers(convexToken?: string) {
    return await createTestNitroApp({
      'GET /.well-known/oauth-protected-resource': protectedResourceHandler,
      'GET /.well-known/oauth-authorization-server': authServerHandler,
      'POST /api/mcp/oauth/register': registerHandler,
      'GET /api/mcp/oauth/authorize': authorizeGetHandler,
      'POST /api/mcp/oauth/authorize': authorizeHandler,
      'POST /api/mcp/oauth/token': tokenHandler,
      'POST /api/mcp/oauth/revoke': revokeHandler,
      'POST /api/mcp/v1': mcpV1Handler,
    }, convexToken)
  }

  test('publishes RFC 9728 Protected Resource & RFC 8414 Authorization Server metadata (S256 only, canonical issuer & resource)', async () => {
    const web = await mountAllHandlers()

    const prmRes = await web(new Request(`${SITE_URL}/.well-known/oauth-protected-resource`))
    expect(prmRes.status).toBe(200)
    expect(prmRes.headers.get('cache-control')).toBe('no-store')
    expect(await prmRes.json()).toEqual({
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      authorization_servers: [M3_OAUTH_CANONICAL_ISSUER],
      bearer_methods_supported: ['header'],
      scopes_supported: ['budds.learn.read', 'budds.learn.write'],
      resource_name: 'Budds Harness Remote MCP Server',
      resource_documentation: `${M3_OAUTH_CANONICAL_ISSUER}/docs/mcp`,
    })

    const asmRes = await web(new Request(`${SITE_URL}/.well-known/oauth-authorization-server`))
    expect(asmRes.status).toBe(200)
    expect(asmRes.headers.get('cache-control')).toBe('no-store')
    expect(await asmRes.json()).toMatchObject({
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      resource_indicators_supported: true,
      protected_resources: [M3_OAUTH_CANONICAL_RESOURCE],
    })
  })

  test('[Pass 1 #1, #2, #3, #4, #5, #7, #8, #10] end-to-end Nitro -> Convex HTTP bridge flow with zero raw tokens on bridge wire or logs', async () => {
    const t = convexTest(schema, convexModules)
    await seedUser(t, USER_A)
    mockConvexOwner.client = t.withIdentity(USER_A)
    wireBridgeToConvex(t)

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Use a realistic >320-char synthetic session token to verify Nitro hashes it
    // before crossing the Convex mutation boundary (never exceeding 256 chars or leaking raw JWT).
    const longSyntheticSessionToken = `synthetic-better-auth-convex-jwt-${'0'.repeat(320)}`
    const web = await mountAllHandlers(longSyntheticSessionToken)

    // 1. Register unapproved redirect & client-supplied trust claim -> rejected BEFORE Convex bridge!
    const badReg = await web(new Request(`${SITE_URL}/api/mcp/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
      body: JSON.stringify({
        profile: 'claude',
        client_name: 'Bad Client',
        redirect_uris: ['https://evil.example/cb'],
      }),
    }))
    expect(badReg.status).toBe(400)
    expect(bridgeFetchCalls).toHaveLength(0)

    const spoofedTrustReg = await web(new Request(`${SITE_URL}/api/mcp/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
      body: JSON.stringify({
        profile: 'claude',
        client_name: 'Trust Spoof',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        trusted: true,
        userId: 'victim',
      }),
    }))
    expect(spoofedTrustReg.status).toBe(400)
    expect(bridgeFetchCalls).toHaveLength(0)

    // 2. Register approved Claude connector.
    const regRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': 'https://claude.ai', 'cf-connecting-ip': '198.51.100.2' },
      body: JSON.stringify({
        profile: 'claude',
        client_name: 'Claude Remote Connector',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'budds.learn.read budds.learn.write',
      }),
    }))
    expect(regRes.status).toBe(201)
    expect(regRes.headers.get('cache-control')).toBe('no-store')
    expect(regRes.headers.get('access-control-allow-origin')).toBe('https://claude.ai')
    const client = await regRes.json() as { client_id: string, redirect_uris: string[] }
    expect(client.client_id).toMatch(/^m3cl_/u)

    // 3. Explicit authenticated browser consent (`GET` -> `POST /api/mcp/oauth/authorize`) with S256 PKCE.
    // First-party CSRF check: third-party connector origin & cross-site fetch must be rejected (403).
    const challenge = await computePkceS256Challenge(VERIFIER_A)
    const state = 'nitro-consent-state-0001'
    const authorizeGetRes = await web(new Request(
      `${SITE_URL}/api/mcp/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0]!,
        scope: 'budds.learn.read budds.learn.write',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }).toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.2' } },
    ))
    expect(authorizeGetRes.status).toBe(200)
    const authorizePayload = JSON.stringify({
      ...extractApprovePayloadFromConsentHtml(await authorizeGetRes.text()),
      device_label: 'Claude Web',
    })
    const thirdPartyOriginAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': 'https://claude.ai', 'cf-connecting-ip': '198.51.100.2' },
      body: authorizePayload,
    }))
    expect(thirdPartyOriginAuth.status).toBe(403)

    const crossSiteAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': SITE_URL,
        'sec-fetch-site': 'cross-site',
        'cf-connecting-ip': '198.51.100.2',
      },
      body: authorizePayload,
    }))
    expect(crossSiteAuth.status).toBe(403)

    const authRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': SITE_URL, 'cf-connecting-ip': '198.51.100.2' },
      body: authorizePayload,
    }))
    expect(authRes.status).toBe(200)
    expect(authRes.headers.get('cache-control')).toBe('no-store')
    const authBody = await authRes.json() as { code: string, state: string, redirect_url: string }
    expect(authBody.code).toMatch(/^m3c_/u)
    expect(authBody.state).toBe(state)
    expect(authBody.redirect_url).toContain('code=')

    // 4. Token exchange via RFC 6749 application/x-www-form-urlencoded.
    const tokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code: authBody.code,
      code_verifier: VERIFIER_A,
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0]!,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
    })
    const tokRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '198.51.100.2',
      },
      body: tokenForm.toString(),
    }))
    expect(tokRes.status).toBe(200)
    expect(tokRes.headers.get('cache-control')).toBe('no-store')
    expect(tokRes.headers.get('pragma')).toBe('no-cache')
    const tok1 = await tokRes.json() as { access_token: string, refresh_token: string, token_type: string, expires_in: number }
    expect(tok1.token_type).toBe('Bearer')
    expect(tok1.expires_in).toBe(300)
    expect(tok1.access_token).toMatch(/^m3a_/u)
    expect(tok1.refresh_token).toMatch(/^m3r_/u)

    // Replaying authorization code fails closed.
    const replayCodeRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '198.51.100.2' },
      body: tokenForm.toString(),
    }))
    expect(replayCodeRes.status).toBe(400)
    expect(await replayCodeRes.json()).toMatchObject({ error: 'invalid_grant' })

    // 5. Authenticated MCP JSON-RPC calls: initialize, ping, tools/list (exact 8 frozen tools), tools/call (#12 + fail-closed PR 2).
    const mcpListRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tok1.access_token}`,
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.2',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' }),
    }))
    expect(mcpListRes.status).toBe(200)
    expect(mcpListRes.headers.get('cache-control')).toBe('no-store')
    const mcpListBody = await mcpListRes.json() as { result: { tools: Array<{ name: string }> } }
    expect(mcpListBody.result.tools.map(item => item.name)).toEqual([...BUDDS_HARNESS_MCP_TOOLS])

    const mcpToolCallRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tok1.access_token}`,
        'cf-connecting-ip': '198.51.100.2',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          arguments: { energyMode: 'standard_25' },
        },
      }),
    }))
    expect(mcpToolCallRes.status).toBe(200)
    expect(await mcpToolCallRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 11,
      result: {
        isError: false,
        structuredContent: {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane: 'remote_mcp',
          energyMode: 'standard_25',
          recommendedDurationMinutes: 25,
        },
      },
    })

    // Mismatched resource header on MCP use fails closed with 401 BEFORE Convex!
    const callsBeforeBadResource = bridgeFetchCalls.length
    const badResourceUse = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tok1.access_token}`,
        'x-budds-mcp-resource': 'https://evil.example/v1',
        'cf-connecting-ip': '198.51.100.2',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'ping' }),
    }))
    expect(badResourceUse.status).toBe(401)
    expect(bridgeFetchCalls).toHaveLength(callsBeforeBadResource)

    // 6. Refresh rotation -> succeeds; replaying old refresh token revokes entire family & blocks new access token!
    const refreshRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.2' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: tok1.refresh_token,
        client_id: client.client_id,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
    }))
    expect(refreshRes.status).toBe(200)
    const tok2 = await refreshRes.json() as { access_token: string, refresh_token: string }

    const reuseRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.2' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: tok1.refresh_token,
        client_id: client.client_id,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
    }))
    expect(reuseRes.status).toBe(400)
    expect(await reuseRes.json()).toMatchObject({ error: 'invalid_grant' })

    // Successor access token tok2 is immediately rejected with 401 (no positive cache!).
    const blockedAfterReuse = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tok2.access_token}`,
        'cf-connecting-ip': '198.51.100.2',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'ping' }),
    }))
    expect(blockedAfterReuse.status).toBe(401)
    expect(blockedAfterReuse.headers.get('www-authenticate')).toContain('invalid_token')

    // 7. Assert ZERO raw tokens, authorization codes, or session JWTs ever crossed the Nitro -> Convex bridge wire or logs!
    const allRawSecrets = [
      longSyntheticSessionToken,
      authBody.code,
      tok1.access_token,
      tok1.refresh_token,
      tok2.access_token,
      tok2.refresh_token,
    ]
    const allBridgeBodies = bridgeFetchCalls.map(call => call.body).join('\n')
    const allLogs = [...errorSpy.mock.calls, ...warnSpy.mock.calls].flat().join('\n')
    for (const secret of allRawSecrets) {
      expect(allBridgeBodies, 'Raw OAuth secret must never be sent over Nitro -> Convex bridge').not.toContain(secret)
      expect(allLogs, 'Raw OAuth secret must never appear in logs').not.toContain(secret)
    }

    // 8. Browser-authenticated grant revocation via POST /api/mcp/oauth/revoke (rejects third-party origin!).
    const grantsBefore = await t.withIdentity(USER_A).query(api.learnM3OAuth.listHarnessOAuthGrants, {})
    expect(grantsBefore.enabled).toBe(true)
    if (grantsBefore.enabled) {
      expect(grantsBefore.grants).toHaveLength(1)
      const crossOriginRevoke = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'origin': 'https://chatgpt.com', 'cf-connecting-ip': '198.51.100.2' },
        body: JSON.stringify({ grant_id: grantsBefore.grants[0]!.grantId }),
      }))
      expect(crossOriginRevoke.status).toBe(403)
      expect(crossOriginRevoke.headers.get('access-control-allow-origin')).toBeNull()

      const revokeRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'origin': SITE_URL, 'cf-connecting-ip': '198.51.100.2' },
        body: JSON.stringify({ grant_id: grantsBefore.grants[0]!.grantId }),
      }))
      expect(revokeRes.status).toBe(200)
      expect(await revokeRes.json()).toMatchObject({ revoked: true })
    }
  })

  test('[Pass 1 #9] rate, concurrency, nesting-depth, request-size, origin, and bearer limits fail closed BEFORE any Convex bridge call', async () => {
    const t = convexTest(schema, convexModules)
    await seedUser(t, USER_A)
    wireBridgeToConvex(t)

    const web = await mountAllHandlers()
    const validBearerSyntax = 'm3a_synthetic_token_000000000000000000000000'

    // 1. Disallowed Origin -> 403, 0 bridge calls.
    const badOrigin = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': 'https://evil.example',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.10',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))
    expect(badOrigin.status).toBe(403)
    expect(bridgeFetchCalls).toHaveLength(0)

    // 2. Missing Bearer header -> 401 with WWW-Authenticate, 0 bridge calls.
    const noBearer = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.11' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))
    expect(noBearer.status).toBe(401)
    expect(noBearer.headers.get('www-authenticate')).toContain('oauth-protected-resource')
    expect(bridgeFetchCalls).toHaveLength(0)

    // 3. Oversized (> 256 KiB) body -> 413, 0 bridge calls.
    const oversizedPayload = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
      params: { huge: 'a'.repeat(M3_OAUTH_LIMITS.maxRequestBytes + 128) },
    })
    const oversized = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.12',
      },
      body: oversizedPayload,
    }))
    expect(oversized.status).toBe(413)
    expect(bridgeFetchCalls).toHaveLength(0)

    // 4. Excessive JSON nesting depth (> 20) -> 400, 0 bridge calls.
    let deepObj: Record<string, unknown> = { ok: true }
    for (let i = 0; i < 25; i++) deepObj = { nested: deepObj }
    const deepRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.13',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: deepObj }),
    }))
    expect(deepRes.status).toBe(400)
    expect(await deepRes.json()).toMatchObject({ error: 'max_nesting_depth_exceeded' })
    expect(bridgeFetchCalls).toHaveLength(0)

    // 5. Rate limit saturation -> 429 + Retry-After, 0 bridge calls for blocked request.
    configureM3TransportLimitsForTests({ rateLimitPerIp: 2, rateLimitPerKey: 2 })
    for (let i = 0; i < 2; i++) {
      await web(new Request(`${SITE_URL}/api/mcp/v1`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${validBearerSyntax}`,
          'cf-connecting-ip': '198.51.100.14',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }),
      }))
    }
    const callsBeforeRateLimit = bridgeFetchCalls.length
    expect(callsBeforeRateLimit).toBe(2)

    const rateLimited = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.14',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }),
    }))
    expect(rateLimited.status).toBe(429)
    expect(rateLimited.headers.get('retry-after')).toBeTruthy()
    expect(bridgeFetchCalls).toHaveLength(callsBeforeRateLimit)

    // 6. Concurrency limit saturation -> 429 BEFORE second request invokes Convex bridge!
    resetM3TransportStateForTests()
    configureM3TransportLimitsForTests({ maxConcurrentPerKey: 1, maxConcurrentGlobal: 2 })

    let releaseFirstBridge!: () => void
    const firstBridgeStarted = new Promise<void>((resolve) => {
      bridgeDelayHook = async () => {
        resolve()
        await new Promise<void>((done) => {
          releaseFirstBridge = done
        })
      }
    })

    const callsBeforeConcurrency = bridgeFetchCalls.length
    const inFlight = web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.15',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))
    await firstBridgeStarted

    const rejectedConcurrent = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${validBearerSyntax}`,
        'cf-connecting-ip': '198.51.100.16',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    }))
    expect(rejectedConcurrent.status).toBe(429)
    expect(await rejectedConcurrent.json()).toMatchObject({ error: 'concurrency_limit_exceeded' })
    expect(bridgeFetchCalls).toHaveLength(callsBeforeConcurrency + 1)

    releaseFirstBridge()
    await inFlight
  })

  test('[Pass 1 #10] off-mode (`remoteMcp = false`) returns 404 across all 8 Nitro routes with zero bridge calls', async () => {
    const t = convexTest(schema, convexModules)
    wireBridgeToConvex(t)
    // Use a realistic >320-char synthetic session token to verify Nitro hashes it
    // before crossing the Convex mutation boundary (never exceeding 256 chars or leaking raw JWT).
    const longSyntheticSessionToken = `synthetic-better-auth-convex-jwt-${'0'.repeat(320)}`
    const web = await mountAllHandlers(longSyntheticSessionToken)

    m3TestFlags.hasAny = false
    m3TestFlags.remoteMcp = false

    const routes: Array<{ method: string, path: string }> = [
      { method: 'GET', path: '/.well-known/oauth-protected-resource' },
      { method: 'GET', path: '/.well-known/oauth-authorization-server' },
      { method: 'POST', path: '/api/mcp/oauth/register' },
      { method: 'GET', path: '/api/mcp/oauth/authorize' },
      { method: 'POST', path: '/api/mcp/oauth/authorize' },
      { method: 'POST', path: '/api/mcp/oauth/token' },
      { method: 'POST', path: '/api/mcp/oauth/revoke' },
      { method: 'POST', path: '/api/mcp/v1' },
    ]

    for (const route of routes) {
      const res = await web(new Request(`${SITE_URL}${route.path}`, {
        method: route.method,
        headers: { 'content-type': 'application/json' },
        ...(route.method === 'POST' ? { body: '{}' } : {}),
      }))
      expect(res.status, `${route.method} ${route.path}`).toBe(404)
      if (route.method === 'GET' && route.path === '/api/mcp/oauth/authorize') {
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
    }

    expect(bridgeFetchCalls).toHaveLength(0)

    // Invalid verifier fails cleanly at Nitro pre-validation too without calling Convex.
    m3TestFlags.hasAny = true
    m3TestFlags.remoteMcp = true
    const shortVerifier = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.19' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: 'm3c_000000000000000000000000',
        code_verifier: 'short',
        client_id: 'm3cl_000000000000000000000000',
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
    }))
    expect(shortVerifier.status).toBe(400)
    expect(VERIFIER_WRONG.length).toBeGreaterThanOrEqual(43)
    expect(bridgeFetchCalls).toHaveLength(0)
  })

  test('[Tier 1 P1 #1, #2 & Tier 2 #2, #3, #4, #5] streaming 256 KiB abort, strict first-party CSRF/CORS hygiene, RFC 7009 hint fallback, strict m3a_ prefix, boundary payload headroom, and prototype key rejection', async () => {
    const t = convexTest(schema, convexModules)
    await seedUser(t, USER_A)
    mockConvexOwner.client = t.withIdentity(USER_A)
    wireBridgeToConvex(t)

    const web = await mountAllHandlers(`synthetic-better-auth-session-${'0'.repeat(128)}`)

    // 1. Tier 1 P1 #1: Chunked streaming body > 256 KiB (no Content-Length) aborts incrementally with 413 & 0 bridge calls.
    let chunksPulled = 0
    let streamCancelled = false
    const oversizedChunkedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksPulled >= 32) {
          controller.close()
          return
        }
        chunksPulled += 1
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x61))
      },
      cancel() {
        streamCancelled = true
      },
    })
    const chunkedRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer m3a_streaming_cap_test_00000000000000000000',
        'cf-connecting-ip': '198.51.100.40',
      },
      body: oversizedChunkedStream,
      duplex: 'half',
    } as RequestInit))
    expect(chunkedRes.status).toBe(413)
    expect(streamCancelled).toBe(true)
    expect(chunksPulled).toBeLessThanOrEqual(6)
    expect(bridgeFetchCalls).toHaveLength(0)

    // 2. Tier 2 #3: Non-`m3a_` bearer prefixes (`m3r_`, `m3c_`) short-circuit with 401 BEFORE Convex bridge!
    for (const nonAccessBearer of [
      'm3r_refresh_token_sent_as_bearer_00000000000000',
      'm3c_auth_code_sent_as_bearer_000000000000000000',
      'm3s_session_token_sent_as_bearer_00000000000000',
    ]) {
      const badPrefixRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${nonAccessBearer}`,
          'cf-connecting-ip': '198.51.100.41',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }))
      expect(badPrefixRes.status).toBe(401)
      expect(badPrefixRes.headers.get('www-authenticate')).toContain('invalid_token')
    }
    expect(bridgeFetchCalls).toHaveLength(0)

    // 3. Tier 2 #5: Form-urlencoded prototype pollution keys (`__proto__`, `constructor`, `prototype`) rejected fail-closed!
    for (const badKey of ['__proto__', 'constructor', 'prototype']) {
      const formRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': '198.51.100.42',
        },
        body: `grant_type=refresh_token&${badKey}=polluted`,
      }))
      expect(formRes.status).toBe(400)
      expect(await formRes.json()).toMatchObject({ error: 'invalid_request' })
    }
    expect(bridgeFetchCalls).toHaveLength(0)

    // Register a real client to exercise authorize, revoke, and boundary MCP RPC end-to-end.
    const regRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': 'https://claude.ai', 'cf-connecting-ip': '198.51.100.43' },
      body: JSON.stringify({
        profile: 'claude',
        client_name: 'Hardening Test Client',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'budds.learn.read budds.learn.write',
      }),
    }))
    expect(regRes.status).toBe(201)
    const client = await regRes.json() as { client_id: string, redirect_uris: string[] }

    const challenge = await computePkceS256Challenge(VERIFIER_A)
    const hardeningGetRes = await web(new Request(
      `${SITE_URL}/api/mcp/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0]!,
        scope: 'budds.learn.read budds.learn.write',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'hardening-csrf-state-0001',
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }).toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.43' } },
    ))
    expect(hardeningGetRes.status).toBe(200)
    const validAuthorizeBody = JSON.stringify(
      extractApprovePayloadFromConsentHtml(await hardeningGetRes.text()),
    )

    // 4. Tier 1 P1 #2: Strict `firstPartyOnly` CSRF & Content-Type enforcement on `/api/mcp/oauth/authorize`.
    // 4a. Missing Origin -> 403, zero CORS header.
    const missingOriginAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.43' },
      body: validAuthorizeBody,
    }))
    expect(missingOriginAuth.status).toBe(403)
    expect(missingOriginAuth.headers.get('access-control-allow-origin')).toBeNull()

    // 4b. `Sec-Fetch-Site: same-site` and `none` -> 403, zero CORS header.
    for (const forbiddenFetchSite of ['same-site', 'cross-site', 'none']) {
      const badFetchSiteAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'origin': SITE_URL,
          'sec-fetch-site': forbiddenFetchSite,
          'cf-connecting-ip': '198.51.100.43',
        },
        body: validAuthorizeBody,
      }))
      expect(badFetchSiteAuth.status, `sec-fetch-site=${forbiddenFetchSite}`).toBe(403)
      expect(badFetchSiteAuth.headers.get('access-control-allow-origin')).toBeNull()
    }

    // 4c. Non-JSON / CORS-simple Content-Type -> 415 unsupported_media_type.
    for (const badContentType of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain; x=application/json']) {
      const badMediaAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
        method: 'POST',
        headers: {
          'content-type': badContentType,
          'origin': SITE_URL,
          'sec-fetch-site': 'same-origin',
          'cf-connecting-ip': '198.51.100.43',
        },
        body: validAuthorizeBody,
      }))
      expect(badMediaAuth.status, `content-type=${badContentType}`).toBe(415)
    }

    // 4d. Valid first-party `Origin` + `Sec-Fetch-Site: same-origin` + `application/json; charset=utf-8` succeeds!
    const okAuth = await web(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'origin': SITE_URL,
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '198.51.100.43',
      },
      body: validAuthorizeBody,
    }))
    expect(okAuth.status).toBe(200)
    const okAuthBody = await okAuth.json() as { code: string }

    const tokRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.43' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: okAuthBody.code,
        code_verifier: VERIFIER_A,
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }),
    }))
    expect(tokRes.status).toBe(200)
    const issuedTokens = await tokRes.json() as { access_token: string, refresh_token: string }

    // 5. Tier 2 #4: Valid exact 256 KiB payload passes end-to-end Nitro -> Convex bridge without failing closed!
    const baseBoundaryRpc = { jsonrpc: '2.0', id: 501, method: 'ping', params: { pad: '' } }
    const boundaryPadLength = M3_OAUTH_LIMITS.maxRequestBytes - JSON.stringify(baseBoundaryRpc).length
    const boundaryBody = JSON.stringify({ ...baseBoundaryRpc, params: { pad: 'p'.repeat(boundaryPadLength) } })
    expect(new TextEncoder().encode(boundaryBody).byteLength).toBe(M3_OAUTH_LIMITS.maxRequestBytes)
    const boundaryMcpRes = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${issuedTokens.access_token}`,
        'cf-connecting-ip': '198.51.100.44',
      },
      body: boundaryBody,
    }))
    expect(boundaryMcpRes.status).toBe(200)
    expect(await boundaryMcpRes.json()).toEqual({ jsonrpc: '2.0', id: 501, result: {} })

    // 6. Tier 1 P1 #2: Path 1 `/api/mcp/oauth/revoke` (`grant_id`) rejects missing Origin, same-site, and third-party origin with ZERO CORS header!
    const grantsRes = await t.withIdentity(USER_A).query(api.learnM3OAuth.listHarnessOAuthGrants, {})
    expect(grantsRes.enabled).toBe(true)
    const grantId = grantsRes.enabled ? grantsRes.grants[0]!.grantId : ''

    const path1NoOrigin = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.44' },
      body: JSON.stringify({ grant_id: grantId }),
    }))
    expect(path1NoOrigin.status).toBe(403)
    expect(path1NoOrigin.headers.get('access-control-allow-origin')).toBeNull()

    const path1SameSite = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': SITE_URL,
        'sec-fetch-site': 'same-site',
        'cf-connecting-ip': '198.51.100.44',
      },
      body: JSON.stringify({ grant_id: grantId }),
    }))
    expect(path1SameSite.status).toBe(403)
    expect(path1SameSite.headers.get('access-control-allow-origin')).toBeNull()

    const path1ThirdParty = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.44',
      },
      body: JSON.stringify({ grant_id: grantId }),
    }))
    expect(path1ThirdParty.status).toBe(403)
    expect(path1ThirdParty.headers.get('access-control-allow-origin')).toBeNull()

    // 7. Tier 2 #2: RFC 7009 §2.1 inaccurate `token_type_hint` STILL revokes cleanly (refresh token with access_token hint)!
    const wrongHintRevokeRes = await web(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.44',
      },
      body: new URLSearchParams({
        token: issuedTokens.refresh_token,
        client_id: client.client_id,
        token_type_hint: 'access_token',
      }).toString(),
    }))
    expect(wrongHintRevokeRes.status).toBe(200)
    expect(wrongHintRevokeRes.headers.get('access-control-allow-origin')).toBe('https://claude.ai')
    expect(await wrongHintRevokeRes.json()).toEqual({ revoked: true })

    // Because the refresh token was found via fallback digest and revoked its family, access token immediately returns 401!
    const afterWrongHintRevoke = await web(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${issuedTokens.access_token}`,
        'cf-connecting-ip': '198.51.100.44',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 502, method: 'ping' }),
    }))
    expect(afterWrongHintRevoke.status).toBe(401)
  })

  test('[B1 Launch Gate] full connector-shaped E2E: discovery -> GET /authorize (unauth 302, invalid 400, auth 200 strict CSP) -> POST /authorize -> PKCE token -> initialize -> notifications/initialized (202 empty) -> tools/list & tools/call', { timeout: 20_000 }, async () => {
    const t = convexTest(schema, convexModules)
    await seedUser(t, USER_A)
    mockConvexOwner.client = t.withIdentity(USER_A)
    wireBridgeToConvex(t)

    const unauthWeb = await mountAllHandlers()
    const authWeb = await mountAllHandlers(`synthetic-better-auth-session-b1-${'0'.repeat(128)}`)

    // 1. Discovery metadata (`/.well-known/oauth-authorization-server` + `/.well-known/oauth-protected-resource`).
    const asmRes = await unauthWeb(new Request(`${SITE_URL}/.well-known/oauth-authorization-server`))
    expect(asmRes.status).toBe(200)
    const asm = await asmRes.json() as {
      authorization_endpoint: string
      token_endpoint: string
      registration_endpoint: string
    }
    expect(asm.authorization_endpoint).toBe(`${SITE_URL}/api/mcp/oauth/authorize`)

    const prmRes = await unauthWeb(new Request(`${SITE_URL}/.well-known/oauth-protected-resource`))
    expect(prmRes.status).toBe(200)
    const prm = await prmRes.json() as { resource: string, authorization_servers: string[] }
    expect(prm.resource).toBe(M3_OAUTH_CANONICAL_RESOURCE)
    expect(prm.authorization_servers).toEqual([M3_OAUTH_CANONICAL_ISSUER])

    // Register a connector whose display name includes adversarial HTML characters to prove strict escaping.
    const adversarialName = 'Claude <script>alert("xss")</script> & Connector'
    const regRes = await unauthWeb(new Request(asm.registration_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.80',
      },
      body: JSON.stringify({
        profile: 'claude',
        client_name: adversarialName,
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'budds.learn.read budds.learn.write',
      }),
    }))
    expect(regRes.status).toBe(201)
    const registeredClient = await regRes.json() as { client_id: string, redirect_uris: string[] }

    const challenge = await computePkceS256Challenge(VERIFIER_A)
    const state = 'b1-connector-e2e-state-0001'
    const validAuthorizeQuery = new URLSearchParams({
      response_type: 'code',
      client_id: registeredClient.client_id,
      redirect_uri: registeredClient.redirect_uris[0]!,
      scope: 'budds.learn.read budds.learn.write',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })

    // 2. Unauthenticated GET /api/mcp/oauth/authorize -> 302 to strictly relative `/login?redirect=...` + `no-store`.
    const unauthGetRes = await unauthWeb(new Request(
      `${asm.authorization_endpoint}?${validAuthorizeQuery.toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.81' } },
    ))
    expect(unauthGetRes.status).toBe(302)
    expect(unauthGetRes.headers.get('cache-control')).toBe('no-store')
    expect(unauthGetRes.headers.get('x-frame-options')).toBe('DENY')
    expect(unauthGetRes.headers.get('referrer-policy')).toBe('no-referrer')
    expect(unauthGetRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const loginLocation = unauthGetRes.headers.get('location') ?? ''
    expect(loginLocation.startsWith('/login?redirect=')).toBe(true)
    const decodedRedirectTarget = decodeURIComponent(loginLocation.slice('/login?redirect='.length))
    expect(decodedRedirectTarget.startsWith('/api/mcp/oauth/authorize?')).toBe(true)
    const targetParams = new URL(decodedRedirectTarget, SITE_URL).searchParams
    expect(targetParams.get('client_id')).toBe(registeredClient.client_id)
    expect(targetParams.get('state')).toBe(state)
    expect(targetParams.get('resource')).toBe(M3_OAUTH_CANONICAL_RESOURCE)

    // 3. Invalid params / unapproved redirect / duplicate params / unregistered client / mismatched redirect -> 400, NO redirect!
    const badRedirectRes = await unauthWeb(new Request(
      `${asm.authorization_endpoint}?${new URLSearchParams({
        ...Object.fromEntries(validAuthorizeQuery.entries()),
        redirect_uri: 'https://evil.example/steal',
      }).toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.82' } },
    ))
    expect(badRedirectRes.status).toBe(400)
    expect(badRedirectRes.headers.get('cache-control')).toBe('no-store')
    expect(badRedirectRes.headers.get('location')).toBeNull()

    const dupParamRes = await authWeb(new Request(
      `${asm.authorization_endpoint}?${validAuthorizeQuery.toString()}&state=duplicate_state_0002`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.82' } },
    ))
    expect(dupParamRes.status).toBe(400)
    expect(dupParamRes.headers.get('location')).toBeNull()

    const unregisteredClientRes = await authWeb(new Request(
      `${asm.authorization_endpoint}?${new URLSearchParams({
        ...Object.fromEntries(validAuthorizeQuery.entries()),
        client_id: 'm3cl_unregistered_client_0000000000',
      }).toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.82' } },
    ))
    expect(unregisteredClientRes.status).toBe(400)
    expect(unregisteredClientRes.headers.get('cache-control')).toBe('no-store')
    expect(unregisteredClientRes.headers.get('location')).toBeNull()
    expect(await unregisteredClientRes.json()).toMatchObject({ error: 'invalid_client' })

    const mismatchedRedirectRes = await authWeb(new Request(
      `${asm.authorization_endpoint}?${new URLSearchParams({
        ...Object.fromEntries(validAuthorizeQuery.entries()),
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      }).toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.82' } },
    ))
    expect(mismatchedRedirectRes.status).toBe(400)
    expect(mismatchedRedirectRes.headers.get('location')).toBeNull()

    // 4. Authenticated GET /api/mcp/oauth/authorize -> 200 HTML consent page with strict CSP + per-response nonce + escaped client/scopes.
    const authGetRes1 = await authWeb(new Request(
      `${asm.authorization_endpoint}?${validAuthorizeQuery.toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.83' } },
    ))
    expect(authGetRes1.status).toBe(200)
    expect(authGetRes1.headers.get('content-type')).toContain('text/html')
    expect(authGetRes1.headers.get('cache-control')).toBe('no-store')
    expect(authGetRes1.headers.get('x-frame-options')).toBe('DENY')
    expect(authGetRes1.headers.get('referrer-policy')).toBe('no-referrer')
    expect(authGetRes1.headers.get('x-content-type-options')).toBe('nosniff')
    const csp1 = authGetRes1.headers.get('content-security-policy') ?? ''
    expect(csp1).toContain("default-src 'none'")
    expect(csp1).toContain("frame-ancestors 'none'")
    expect(csp1).toContain("connect-src 'self'")
    expect(csp1).toContain("base-uri 'none'")
    expect(csp1).toContain("form-action 'none'")
    const nonceMatch1 = /script-src 'nonce-([A-Za-z0-9_-]+)'/u.exec(csp1)
    expect(nonceMatch1).not.toBeNull()
    const nonce1 = nonceMatch1![1]!
    expect(csp1).toContain(`style-src 'nonce-${nonce1}'`)

    const consentHtml1 = await authGetRes1.text()
    expect(consentHtml1).toContain(`<script nonce="${nonce1}">`)
    expect(consentHtml1).toContain(`<style nonce="${nonce1}">`)
    expect(consentHtml1).not.toContain('<script>alert("xss")</script>')
    expect(consentHtml1).toContain('Claude &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Connector')
    expect(consentHtml1).toContain('budds.learn.read')
    expect(consentHtml1).toContain('budds.learn.write')
    expect(consentHtml1).toContain(M3_OAUTH_CANONICAL_RESOURCE)
    expect(consentHtml1).toContain('id="approve-btn"')
    expect(consentHtml1).toContain('id="deny-btn"')
    expect(consentHtml1).toContain('error=access_denied')

    // Confirm per-response CSP nonce is freshly randomized on every request.
    const authGetRes2 = await authWeb(new Request(
      `${asm.authorization_endpoint}?${validAuthorizeQuery.toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.83' } },
    ))
    expect(authGetRes2.status).toBe(200)
    const nonceMatch2 = /script-src 'nonce-([A-Za-z0-9_-]+)'/u.exec(authGetRes2.headers.get('content-security-policy') ?? '')
    expect(nonceMatch2?.[1]).toBeTruthy()
    expect(nonceMatch2![1]).not.toBe(nonce1)

    // 5. POST /api/mcp/oauth/authorize using the exact server-issued approvePayload from GET HTML.
    const approvePayloadFromHtml = extractApprovePayloadFromConsentHtml(consentHtml1)
    const postAuthRes = await authWeb(new Request(asm.authorization_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': SITE_URL,
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '198.51.100.83',
      },
      body: JSON.stringify(approvePayloadFromHtml),
    }))
    expect(postAuthRes.status).toBe(200)
    const authData = await postAuthRes.json() as { code: string, redirect_url: string }
    const callbackUrl = new URL(authData.redirect_url)
    expect(callbackUrl.origin).toBe('https://claude.ai')
    expect(callbackUrl.pathname).toBe('/api/mcp/auth_callback')
    expect(callbackUrl.searchParams.get('code')).toBe(authData.code)
    expect(callbackUrl.searchParams.get('state')).toBe(state)

    // 6. POST /api/mcp/oauth/token with PKCE S256.
    const tokenRes = await unauthWeb(new Request(asm.token_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '198.51.100.84',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authData.code,
        code_verifier: VERIFIER_A,
        client_id: registeredClient.client_id,
        redirect_uri: registeredClient.redirect_uris[0]!,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
      }).toString(),
    }))
    expect(tokenRes.status).toBe(200)
    const tokens = await tokenRes.json() as { access_token: string, refresh_token: string }

    // 7. POST /api/mcp/v1 `initialize`.
    const initRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude', version: '1.0' } },
      }),
    }))
    expect(initRes.status).toBe(200)
    expect(await initRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'budds-harness-mcp' },
      },
    })

    // 8. POST /api/mcp/v1 `notifications/initialized` (omitted id -> HTTP 202 empty body + no-store).
    const notifRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    }))
    expect(notifRes.status).toBe(202)
    expect(notifRes.headers.get('cache-control')).toBe('no-store')
    expect(await notifRes.text()).toBe('')

    // Non-notification method without `id` MUST still be rejected with 400 BEFORE Convex!
    const callsBeforeMissingId = bridgeFetchCalls.length
    const pingNoIdRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'ping' }),
    }))
    expect(pingNoIdRes.status).toBe(400)
    expect(bridgeFetchCalls).toHaveLength(callsBeforeMissingId)

    // Unauthenticated `notifications/initialized` MUST still be rejected with 401!
    const unauthNotifRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }))
    expect(unauthNotifRes.status).toBe(401)
    expect(unauthNotifRes.headers.get('www-authenticate')).toContain('invalid_token')

    // 9. POST /api/mcp/v1 `tools/list` & `tools/call`.
    const listRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }))
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json() as { result: { tools: Array<{ name: string }> } }
    expect(listBody.result.tools.map(item => item.name)).toEqual([...BUDDS_HARNESS_MCP_TOOLS])

    const callRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          arguments: { energyMode: 'minimum_15' },
        },
      }),
    }))
    expect(callRes.status).toBe(200)
    expect(await callRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 3,
      result: {
        isError: false,
        structuredContent: {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          energyMode: 'minimum_15',
          recommendedDurationMinutes: 15,
        },
      },
    })

    // Revoking the grant immediately causes `notifications/initialized` with the revoked access token to return 401!
    const revokeRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/oauth/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '198.51.100.84',
      },
      body: new URLSearchParams({
        token: tokens.refresh_token,
        client_id: registeredClient.client_id,
      }).toString(),
    }))
    expect(revokeRes.status).toBe(200)

    const revokedNotifRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${tokens.access_token}`,
        'cf-connecting-ip': '198.51.100.84',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }))
    expect(revokedNotifRes.status).toBe(401)
    expect(revokedNotifRes.headers.get('www-authenticate')).toContain('invalid_token')
  })

  test('[PR #926 P1] OAuth consent account continuity & signed consent_token enforcement (cross-account 403, tampered/expired/missing/mismatched 400 with 0 Convex calls, same-learner 200)', async () => {
    const t = convexTest(schema, convexModules)
    const userAId = await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    wireBridgeToConvex(t)

    const unauthWeb = await mountAllHandlers()
    const learnerAWeb = await mountAllHandlers(`synthetic-better-auth-session-a-${'0'.repeat(128)}`)
    const learnerBWeb = await mountAllHandlers(`synthetic-better-auth-session-b-${'1'.repeat(128)}`)

    const regRes = await unauthWeb(new Request(`${SITE_URL}/api/mcp/oauth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': 'https://claude.ai',
        'cf-connecting-ip': '198.51.100.90',
      },
      body: JSON.stringify({
        profile: 'claude',
        client_name: 'Continuity Guard Client',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'budds.learn.read budds.learn.write',
      }),
    }))
    expect(regRes.status).toBe(201)
    const registeredClient = await regRes.json() as { client_id: string, redirect_uris: string[] }

    const challenge = await computePkceS256Challenge(VERIFIER_A)
    const state = 'consent-continuity-state-0001'
    const authorizeQuery = new URLSearchParams({
      response_type: 'code',
      client_id: registeredClient.client_id,
      redirect_uri: registeredClient.redirect_uris[0]!,
      scope: 'budds.learn.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    })

    // 1. Learner A renders GET /api/mcp/oauth/authorize and receives HTML with signed consent_token.
    mockConvexOwner.client = t.withIdentity(USER_A)
    const getConsentRes = await learnerAWeb(new Request(
      `${SITE_URL}/api/mcp/oauth/authorize?${authorizeQuery.toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.91' } },
    ))
    expect(getConsentRes.status).toBe(200)
    const consentHtml = await getConsentRes.text()
    expect(consentHtml).not.toContain(String(userAId))

    const approvePayloadA = extractApprovePayloadFromConsentHtml(consentHtml)
    const tokenParts = approvePayloadA.consent_token.split('.')
    expect(tokenParts).toHaveLength(3)
    const decodedPayloadBytes = decodeBase64Url(tokenParts[1]!)
    expect(decodedPayloadBytes).not.toBeNull()
    const decodedPayloadText = new TextDecoder().decode(decodedPayloadBytes!)
    expect(decodedPayloadText).not.toContain(String(userAId))

    // 2. Account-change continuity regression: browser switches to Learner B (entitled!) and submits Learner A's approvePayload -> 403 access_denied & 0 transactions!
    mockConvexOwner.client = t.withIdentity(USER_B)
    const crossAccountRes = await learnerBWeb(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': SITE_URL,
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '198.51.100.92',
      },
      body: JSON.stringify(approvePayloadA),
    }))
    expect(crossAccountRes.status).toBe(403)
    expect(crossAccountRes.headers.get('cache-control')).toBe('no-store')
    const crossAccountBody = await crossAccountRes.json() as { error: string, error_description: string }
    expect(crossAccountBody.error).toBe('access_denied')
    expect(crossAccountBody.error_description).not.toContain(approvePayloadA.consent_token)
    expect(crossAccountBody.error_description).not.toContain(String(userAId))

    const txAfterCrossAccount = await t.run(async ctx => await ctx.db.query('learnM3OAuthTransactions').collect())
    expect(txAfterCrossAccount).toHaveLength(0)

    // 3. Missing, malformed, tampered, request-mismatched, and expired consent_token all fail closed (400) BEFORE Convex!
    const learnerAClient = t.withIdentity(USER_A)
    const mutationSpy = vi.spyOn(learnerAClient, 'mutation')
    mockConvexOwner.client = learnerAClient

    const postAsA = async (body: Record<string, unknown>, ip = '198.51.100.93') => {
      return await learnerAWeb(new Request(`${SITE_URL}/api/mcp/oauth/authorize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'origin': SITE_URL,
          'sec-fetch-site': 'same-origin',
          'cf-connecting-ip': ip,
        },
        body: JSON.stringify(body),
      }))
    }

    // 3a. Missing consent_token
    const { consent_token: _omitted, ...withoutConsentToken } = approvePayloadA
    const missingTokenRes = await postAsA(withoutConsentToken)
    expect(missingTokenRes.status).toBe(400)
    expect(await missingTokenRes.json()).toMatchObject({ error: 'invalid_request' })

    // 3b. Malformed consent_token
    const malformedTokenRes = await postAsA({ ...approvePayloadA, consent_token: 'malformed-token-value' })
    expect(malformedTokenRes.status).toBe(400)
    expect(await malformedTokenRes.json()).toMatchObject({ error: 'invalid_request' })

    // 3c. Tampered signature (flip last hex char)
    const lastChar = approvePayloadA.consent_token.slice(-1)
    const flippedLastChar = lastChar === '0' ? '1' : '0'
    const tamperedSigToken = `${approvePayloadA.consent_token.slice(0, -1)}${flippedLastChar}`
    const tamperedSigRes = await postAsA({ ...approvePayloadA, consent_token: tamperedSigToken })
    expect(tamperedSigRes.status).toBe(400)
    expect(await tamperedSigRes.json()).toMatchObject({ error: 'invalid_request' })

    // 3d. Tampered payload (re-encoded payload with original signature)
    const tamperedPayloadObj = {
      ...JSON.parse(decodedPayloadText) as Record<string, unknown>,
      ownerDigest: 'f'.repeat(64),
    }
    const tamperedEncodedPayload = Buffer.from(JSON.stringify(tamperedPayloadObj)).toString('base64url')
    const tamperedPayloadToken = `${tokenParts[0]}.${tamperedEncodedPayload}.${tokenParts[2]}`
    const tamperedPayloadRes = await postAsA({ ...approvePayloadA, consent_token: tamperedPayloadToken })
    expect(tamperedPayloadRes.status).toBe(400)
    expect(await tamperedPayloadRes.json()).toMatchObject({ error: 'invalid_request' })

    // 3e. Request-mismatched parameters (escalated scope, altered state, altered PKCE challenge, altered redirect_uri)
    const altChallenge = await computePkceS256Challenge(VERIFIER_WRONG)
    for (const mutated of [
      { ...approvePayloadA, scope: 'budds.learn.read budds.learn.write' },
      { ...approvePayloadA, state: 'different-state-9999' },
      { ...approvePayloadA, code_challenge: altChallenge },
      { ...approvePayloadA, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect' },
    ]) {
      const mismatchRes = await postAsA(mutated, '198.51.100.94')
      expect(mismatchRes.status).toBe(400)
      expect(await mismatchRes.json()).toMatchObject({ error: 'invalid_request' })
    }

    // 3f. Expired consent_token (advance past 10-minute TTL)
    vi.setSystemTime(BASE_TIME + M3_OAUTH_LIFETIMES_MS.consentTokenTtlMs + 1)
    const expiredRes = await postAsA(approvePayloadA, '198.51.100.95')
    expect(expiredRes.status).toBe(400)
    expect(await expiredRes.json()).toMatchObject({ error: 'invalid_request' })

    expect(mutationSpy).not.toHaveBeenCalled()
    const txAfterInvalid = await t.run(async ctx => await ctx.db.query('learnM3OAuthTransactions').collect())
    expect(txAfterInvalid).toHaveLength(0)

    // 4. Same-learner happy path: fresh GET as Learner A -> POST as Learner A succeeds (200) & persists 1 tx for Learner A!
    const freshGetRes = await learnerAWeb(new Request(
      `${SITE_URL}/api/mcp/oauth/authorize?${authorizeQuery.toString()}`,
      { method: 'GET', headers: { 'cf-connecting-ip': '198.51.100.96' } },
    ))
    expect(freshGetRes.status).toBe(200)
    const freshApprovePayloadA = extractApprovePayloadFromConsentHtml(await freshGetRes.text())

    const sameLearnerPostRes = await postAsA(freshApprovePayloadA, '198.51.100.96')
    expect(sameLearnerPostRes.status).toBe(200)
    const sameLearnerBody = await sameLearnerPostRes.json() as { code: string, redirect_url: string, state: string }
    expect(sameLearnerBody.code).toMatch(/^m3c_/u)
    expect(sameLearnerBody.state).toBe(state)
    expect(sameLearnerBody.redirect_url).toContain(`code=${encodeURIComponent(sameLearnerBody.code)}`)

    const txAfterSuccess = await t.run(async ctx => await ctx.db.query('learnM3OAuthTransactions').collect())
    expect(txAfterSuccess).toHaveLength(1)
    expect(txAfterSuccess[0]!.userId).toBe(userAId)
  })
})
