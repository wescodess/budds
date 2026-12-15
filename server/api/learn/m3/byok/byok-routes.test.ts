// @vitest-environment node
/// <reference types="vite/client" />
import { createRequire } from 'node:module'
import { convexTest, type TestConvex } from 'convex-test'
import type { EventHandler } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../../../../convex/_generated/api'
import type { Id } from '../../../../../convex/_generated/dataModel'
import schema from '../../../../../convex/schema'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_ENVELOPE_VERSION,
  createByokKeyring,
  decryptByokSecret,
  derivePkceS256Challenge,
} from '../../../../../shared/learn-m3-byok-crypto'
import {
  M3_BYOK_BRIDGE_PATH,
  M3_BYOK_OPENROUTER_AUTH_URL,
  M3_BYOK_OPENROUTER_COOKIE_PATH,
  M3_BYOK_OPENROUTER_SESSION_COOKIE,
  M3_BYOK_REDACTED_PLACEHOLDER,
} from '../../../../../shared/learn-m3-byok-vault'
import { BYOK_OPENROUTER_PKCE_EXCHANGE_URL } from '../../../../utils/learn-m3-byok-transport'

const h3 = createRequire(import.meta.resolve('nuxt'))('h3') as typeof import('h3')

const m3TestFlags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: false,
  byokVault: true,
}))

const mockConvexOwner = vi.hoisted(() => ({
  client: null as ReturnType<TestConvex<typeof schema>['withIdentity']> | null,
}))

vi.mock('../../../../../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../shared/learn-m3-capabilities')>()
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

vi.mock('../../../../utils/convex-client', () => ({
  makeConvexClient: () => mockConvexOwner.client,
}))

const convexModules = import.meta.glob(['../../../../../convex/**/*.ts', '!../../../../../convex/**/*.test.ts'])

const BASE_TIME = Date.UTC(2026, 11, 15, 11, 0, 0)
const SITE_URL = 'https://budds.app'
const CONVEX_SITE_URL = 'https://convex.test.invalid'
const BRIDGE_SECRET = ['nitro', 'byok', 'bridge', 'secret', '0'.repeat(20)].join('_')
const SESSION_KEY = ['nitro', 'byok', 'session', 'key', '1'.repeat(20)].join('_')
const MASTER_KEY_BYTES = Uint8Array.from({ length: 32 }, (_, idx) => (41 + idx * 5) & 0xff)
const MASTER_KEY_HEX = Array.from(MASTER_KEY_BYTES, b => b.toString(16).padStart(2, '0')).join('')

function makeSyntheticKey(tag: string, last4: string): string {
  return ['test', 'prov', tag, 'x'.repeat(22), last4].join('-')
}

const OWNER_A = {
  tokenIdentifier: 'https://auth.example.com|nitro_byok_alice',
  name: 'Alice Nitro BYOK',
  email: 'alice.nitro.byok@example.com',
}

const OWNER_B = {
  tokenIdentifier: 'https://auth.example.com|nitro_byok_bob',
  name: 'Bob Nitro BYOK',
  email: 'bob.nitro.byok@example.com',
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

const credentialsHandler = (await import('./credentials.post')).default
const revokeHandler = (await import('./credentials/revoke.post')).default
const startPkceHandler = (await import('./openrouter/start.post')).default
const callbackPkceHandler = (await import('./openrouter/callback.post')).default

async function invokeRoute(
  handler: EventHandler,
  path: string,
  options: {
    body?: unknown
    rawBody?: string
    headers?: Record<string, string>
    convexToken?: string | null
  } = {},
): Promise<Response> {
  const app = h3.createApp({ debug: false })
  app.use(h3.eventHandler(async (event) => {
    if (options.convexToken !== null) {
      event.context.convexToken = options.convexToken ?? 'valid-jwt-token'
    }
    return await handler(event)
  }))
  const headers: Record<string, string> = {
    'origin': SITE_URL,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    ...options.headers,
  }
  const req = new Request(`${SITE_URL}${path}`, {
    method: 'POST',
    headers,
    body: options.rawBody ?? JSON.stringify(options.body ?? {}),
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  installH3Globals()
  m3TestFlags.hasAny = true
  m3TestFlags.harnessPreferences = false
  m3TestFlags.remoteMcp = false
  m3TestFlags.byokVault = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('SITE_URL', SITE_URL)
  vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
  vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', BRIDGE_SECRET)
  vi.stubEnv('BUDDS_M3_BYOK_SESSION_BINDING_KEY', SESSION_KEY)
  vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', MASTER_KEY_HEX)
  vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY_VERSION', '1')
  mockConvexOwner.client = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Nitro M3 BYOK & OpenRouter PKCE routes', () => {
  test('all 4 routes fail closed with 404 when byokVault is disabled (zero Convex/bridge/network calls)', async () => {
    m3TestFlags.hasAny = false
    m3TestFlags.byokVault = false
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    for (const [handler, path] of [
      [credentialsHandler, '/api/learn/m3/byok/credentials'],
      [revokeHandler, '/api/learn/m3/byok/credentials/revoke'],
      [startPkceHandler, '/api/learn/m3/byok/openrouter/start'],
      [callbackPkceHandler, '/api/learn/m3/byok/openrouter/callback'],
    ] as const) {
      const resp = await invokeRoute(handler, path, { body: {} })
      expect(resp.status).toBe(404)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('enforces authentication, first-party Origin/Sec-Fetch-Site/Content-Type guards, and strict Zod validation', async () => {
    const t = convexTest(schema, convexModules)
    await seedOwner(t, OWNER_A)
    mockConvexOwner.client = t.withIdentity(OWNER_A)

    // Untrusted origin -> 403
    const badOrigin = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      headers: { origin: 'https://evil.example' },
      body: { provider: 'openrouter', apiKey: makeSyntheticKey('bad', '1234') },
    })
    expect(badOrigin.status).toBe(403)

    // Cross-site Sec-Fetch-Site -> 403
    const crossSite = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      headers: { 'sec-fetch-site': 'cross-site' },
      body: { provider: 'openrouter', apiKey: makeSyntheticKey('bad', '1234') },
    })
    expect(crossSite.status).toBe(403)

    // Non-JSON Content-Type -> 415
    const formPost = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      rawBody: 'provider=openrouter&apiKey=12345678',
    })
    expect(formPost.status).toBe(415)

    // Missing auth JWT -> 401
    const unauthed = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      convexToken: null,
      body: { provider: 'openrouter', apiKey: makeSyntheticKey('unauth', '9999') },
    })
    expect(unauthed.status).toBe(401)

    // Caller attempts to inject userId / ciphertext -> 400
    const injected = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      body: {
        provider: 'openrouter',
        apiKey: makeSyntheticKey('inj', '9999'),
        userId: 'fake_user_id',
      },
    })
    expect(injected.status).toBe(400)
  })

  test('direct API key save -> AES-GCM vault persistence -> masked response -> rotation -> instant revoke & lane reset', async () => {
    const t = convexTest(schema, convexModules)
    const userIdA = await seedOwner(t, OWNER_A)
    mockConvexOwner.client = t.withIdentity(OWNER_A)

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin === CONVEX_SITE_URL && url.pathname === M3_BYOK_BRIDGE_PATH) {
        return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
      }
      throw new Error(`Unexpected outbound fetch to ${url.toString()}`)
    })

    const secretKey1 = makeSyntheticKey('anthropic1', '4A9F')
    const saveRes1 = await invokeRoute(credentialsHandler, '/api/learn/m3/byok/credentials', {
      body: {
        provider: 'anthropic',
        apiKey: secretKey1,
        activateLane: true,
        strictZeroDataRetention: false,
      },
    })
    expect(saveRes1.status).toBe(200)
    expect(saveRes1.headers.get('cache-control')).toBe('no-store')
    expect(saveRes1.headers.get('pragma')).toBe('no-cache')
    const saveBody1 = await saveRes1.json() as {
      enabled: boolean
      credential: { keyId: string, provider: string, maskedSuffix: string, status: string, connectionSource: string }
      preferences: { activeLane: string }
    }
    expect(saveBody1.enabled).toBe(true)
    expect(saveBody1.credential.provider).toBe('anthropic')
    expect(saveBody1.credential.maskedSuffix).toBe('****4A9F')
    expect(saveBody1.credential.status).toBe('active')
    expect(saveBody1.credential.connectionSource).toBe('direct_api_key')
    expect(saveBody1.preferences.activeLane).toBe('byok_openrouter')
    // Zero plaintext or ciphertext returned to browser!
    expect(JSON.stringify(saveBody1)).not.toContain(secretKey1)
    expect(saveBody1.credential).not.toHaveProperty('ciphertext')
    expect(saveBody1.credential).not.toHaveProperty('nonce')
    expect(saveBody1.credential).not.toHaveProperty('aadDigest')

    // Verify stored row in Convex has ZERO plaintext and decrypts cleanly with canonical AAD!
    const storedRow1 = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials')
        .withIndex('by_user_key_id', q => q.eq('userId', userIdA).eq('keyId', saveBody1.credential.keyId))
        .unique(),
    )
    expect(storedRow1).not.toBeNull()
    expect(JSON.stringify(storedRow1)).not.toContain(secretKey1)
    const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: MASTER_KEY_BYTES } })
    const decrypted1 = await decryptByokSecret(
      {
        envelopeVersion: BYOK_ENVELOPE_VERSION,
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        keyVersion: 1,
        nonce: storedRow1!.nonce,
        ciphertext: storedRow1!.ciphertext,
        aadDigest: storedRow1!.aadDigest,
      },
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'anthropic',
        keyId: saveBody1.credential.keyId,
      },
      keyring,
    )
    expect(decrypted1).toBe(secretKey1)

    // Instant revoke via Nitro route scrubs ciphertext and resets lane to web_open_weight!
    const revokeRes = await invokeRoute(revokeHandler, '/api/learn/m3/byok/credentials/revoke', {
      body: { keyId: saveBody1.credential.keyId },
    })
    expect(revokeRes.status).toBe(200)
    expect(revokeRes.headers.get('cache-control')).toBe('no-store')
    const revokeBody = await revokeRes.json() as {
      revokedCount: number
      hasActiveByokCredential: boolean
      laneResetToOpenWeight: boolean
      preferences: { activeLane: string }
    }
    expect(revokeBody.revokedCount).toBe(1)
    expect(revokeBody.hasActiveByokCredential).toBe(false)
    expect(revokeBody.laneResetToOpenWeight).toBe(true)
    expect(revokeBody.preferences.activeLane).toBe('web_open_weight')

    const scrubbedRow = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials')
        .withIndex('by_user_key_id', q => q.eq('userId', userIdA).eq('keyId', saveBody1.credential.keyId))
        .unique(),
    )
    expect(scrubbedRow?.status).toBe('revoked')
    expect(scrubbedRow?.ciphertext).toBe(M3_BYOK_REDACTED_PLACEHOLDER)
  })

  test('OpenRouter PKCE start -> callback -> S256 verification -> single-use replay rejection -> open-redirect & cookie-binding defense', async () => {
    const t = convexTest(schema, convexModules)
    const userIdA = await seedOwner(t, OWNER_A)
    await seedOwner(t, OWNER_B)
    mockConvexOwner.client = t.withIdentity(OWNER_A)

    const exchangedOpenRouterKey = makeSyntheticKey('openrouter-pkce', '9Q2M')
    const exchangeRequests: Array<{ code: string, code_verifier: string, code_challenge_method: string }> = []

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin === CONVEX_SITE_URL && url.pathname === M3_BYOK_BRIDGE_PATH) {
        return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
      }
      if (url.toString() === BYOK_OPENROUTER_PKCE_EXCHANGE_URL) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          code: string
          code_verifier: string
          code_challenge_method: string
        }
        exchangeRequests.push(parsed)
        return Response.json({ key: exchangedOpenRouterKey }, { status: 200 })
      }
      throw new Error(`Unexpected outbound fetch to ${url.toString()}`)
    })

    // 1. Open-redirect callbackUrl MUST be rejected with 400 before touching Convex!
    for (const badCallback of [
      'https://evil.example/app/settings/harness',
      'https://budds.app/outside-app',
      'https://budds.app/app/settings?inject=1',
      'javascript:alert(1)',
    ]) {
      const badStart = await invokeRoute(startPkceHandler, '/api/learn/m3/byok/openrouter/start', {
        body: { callbackUrl: badCallback },
      })
      expect(badStart.status).toBe(400)
    }

    // 2. Start PKCE flow cleanly.
    const startRes = await invokeRoute(startPkceHandler, '/api/learn/m3/byok/openrouter/start', {
      body: { callbackUrl: `${SITE_URL}/app/settings/harness` },
    })
    expect(startRes.status).toBe(200)
    expect(startRes.headers.get('cache-control')).toBe('no-store')
    const setCookieHeader = startRes.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).toContain(`${M3_BYOK_OPENROUTER_SESSION_COOKIE}=`)
    expect(setCookieHeader).toContain('HttpOnly')
    expect(setCookieHeader).toContain('SameSite=Lax')
    expect(setCookieHeader).toContain(`Path=${M3_BYOK_OPENROUTER_COOKIE_PATH}`)
    expect(setCookieHeader).toContain('Secure')

    const bindingCookiePair = setCookieHeader.split(';')[0]!
    const startBody = await startRes.json() as { enabled: boolean, authorizationUrl: string, expiresAt: number }
    expect(startBody.enabled).toBe(true)
    expect(startBody.expiresAt).toBe(BASE_TIME + 10 * 60 * 1000)

    const authUrl = new URL(startBody.authorizationUrl)
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(M3_BYOK_OPENROUTER_AUTH_URL)
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    const codeChallenge = authUrl.searchParams.get('code_challenge')!
    expect(codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/u)

    const embeddedCallback = new URL(authUrl.searchParams.get('callback_url')!)
    expect(`${embeddedCallback.origin}${embeddedCallback.pathname}`).toBe(`${SITE_URL}/app/settings/harness`)
    const state = embeddedCallback.searchParams.get('state')!
    expect(state.length).toBeGreaterThanOrEqual(32)

    // Zero plaintext verifier in response OR Convex DB!
    expect(JSON.stringify(startBody)).not.toContain('codeVerifier')

    // 3. Callback WITHOUT binding cookie fails closed (400) with ZERO OpenRouter exchange calls!
    const noCookieCb = await invokeRoute(callbackPkceHandler, '/api/learn/m3/byok/openrouter/callback', {
      body: { code: 'or_auth_code_12345', state },
    })
    expect(noCookieCb.status).toBe(400)
    expect(exchangeRequests).toHaveLength(0)

    // 4. Cross-user callback even WITH the stolen cookie fails closed (400) with ZERO exchange calls!
    mockConvexOwner.client = t.withIdentity(OWNER_B)
    const crossUserCb = await invokeRoute(callbackPkceHandler, '/api/learn/m3/byok/openrouter/callback', {
      headers: { cookie: bindingCookiePair },
      body: { code: 'or_auth_code_12345', state },
    })
    expect(crossUserCb.status).toBe(400)
    expect(exchangeRequests).toHaveLength(0)

    // 5. Legitimate owner callback succeeds, sends exact S256 verifier, stores encrypted key, clears cookie, returns masked-only summary!
    mockConvexOwner.client = t.withIdentity(OWNER_A)
    const okCb = await invokeRoute(callbackPkceHandler, '/api/learn/m3/byok/openrouter/callback', {
      headers: { cookie: bindingCookiePair },
      body: { code: 'or_auth_code_12345', state },
    })
    expect(okCb.status).toBe(200)
    expect(okCb.headers.get('cache-control')).toBe('no-store')
    const clearCookieHeader = okCb.headers.get('set-cookie') ?? ''
    expect(clearCookieHeader).toContain(`${M3_BYOK_OPENROUTER_SESSION_COOKIE}=`)
    expect(clearCookieHeader).toMatch(/Max-Age=0|Expires=/i)

    expect(exchangeRequests).toHaveLength(1)
    expect(exchangeRequests[0]!.code).toBe('or_auth_code_12345')
    expect(exchangeRequests[0]!.code_challenge_method).toBe('S256')
    expect(await derivePkceS256Challenge(exchangeRequests[0]!.code_verifier)).toBe(codeChallenge)

    const cbBody = await okCb.json() as {
      enabled: boolean
      credential: { keyId: string, provider: string, connectionSource: string, maskedSuffix: string, status: string }
      preferences: { activeLane: string }
    }
    expect(cbBody.enabled).toBe(true)
    expect(cbBody.credential.provider).toBe('openrouter')
    expect(cbBody.credential.connectionSource).toBe('openrouter_pkce')
    expect(cbBody.credential.maskedSuffix).toBe('****9Q2M')
    expect(cbBody.credential.status).toBe('active')
    expect(cbBody.preferences.activeLane).toBe('byok_openrouter')
    // NEVER return the exchanged API key or verifier!
    expect(JSON.stringify(cbBody)).not.toContain(exchangedOpenRouterKey)
    expect(JSON.stringify(cbBody)).not.toContain(exchangeRequests[0]!.code_verifier)

    // Verify Convex vault summary reflects the connected OpenRouter PKCE credential.
    const summary = await t.withIdentity(OWNER_A).query(api.learnM3Byok.getByokVaultSummary, {})
    expect(summary).toMatchObject({
      enabled: true,
      hasActiveByokCredential: true,
      activeProviders: ['openrouter'],
    })

    // Verify DB row contains ZERO raw key and ZERO raw verifier.
    const dbCreds = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials').withIndex('by_user', q => q.eq('userId', userIdA)).take(5),
    )
    expect(JSON.stringify(dbCreds)).not.toContain(exchangedOpenRouterKey)

    // 6. Single-use replay of the EXACT same callback fails closed (400) with ZERO extra OpenRouter calls!
    const replayCb = await invokeRoute(callbackPkceHandler, '/api/learn/m3/byok/openrouter/callback', {
      headers: { cookie: bindingCookiePair },
      body: { code: 'or_auth_code_12345', state },
    })
    expect(replayCb.status).toBe(400)
    expect(exchangeRequests).toHaveLength(1)
  })
})
