// @vitest-environment node
import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  type PublicCompetenceVerificationProjection,
} from '../../../../../shared/learn-m5-capstones'

const m5Flags = vi.hoisted(() => ({
  appliedCapstones: false,
  verifiableCompetenceLinks: false,
}))

const convexMock = vi.hoisted(() => ({
  urls: [] as string[],
  setAuthCalls: 0,
  queryFn: vi.fn(),
}))

vi.mock('../../../../../shared/learn-m5-capstones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../shared/learn-m5-capstones')>()
  return {
    ...actual,
    get HAS_M5_CAPSTONE_CAPABILITIES() { return m5Flags.appliedCapstones || m5Flags.verifiableCompetenceLinks },
    get LEARN_M5_CAPSTONE_CAPABILITIES() {
      return Object.freeze({
        appliedCapstones: m5Flags.appliedCapstones,
        bridgeLocalVerification: false,
        verifiableCompetenceLinks: m5Flags.verifiableCompetenceLinks,
      })
    },
    isAppliedCapstonesEnabled: () => m5Flags.appliedCapstones,
    isVerifiableCompetenceLinksEnabled: () => m5Flags.appliedCapstones && m5Flags.verifiableCompetenceLinks,
  }
})

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class MockConvexHttpClient {
    constructor(url: string) { convexMock.urls.push(url) }
    setAuth() { convexMock.setAuthCalls += 1 }
    query(ref: unknown, args: unknown) { return convexMock.queryFn(ref, args) }
  },
}))

const BASE_NOW_MS = 1_765_800_000_000
const VALID_REF = 'cred_9k7x2m4q8p1w6n3v8t5y1234'
const VALID_DIGEST = 'a'.repeat(64)

function createMockEvent(options: {
  readonly path?: string
  readonly headers?: Record<string, string>
  readonly runtimeConvexUrl?: string
} = {}) {
  const responseHeaders = new Map<string, string>()
  let statusCode = 200
  const reqHeaders = Object.fromEntries(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  const event = {
    path: options.path ?? `/api/learn/v2/competence/verify?ref=${VALID_REF}`,
    context: {},
    node: { req: { socket: { remoteAddress: '203.0.113.10' } } },
  } as unknown as H3Event

  vi.stubGlobal('defineEventHandler', (fn: (e: H3Event) => unknown) => fn)
  vi.stubGlobal('createError', (details: { statusCode: number, message: string }) => Object.assign(new Error(details.message), details))
  vi.stubGlobal('setResponseHeader', (_e: H3Event, name: string, value: string | number) => { responseHeaders.set(name.toLowerCase(), String(value)) })
  vi.stubGlobal('setResponseStatus', (_e: H3Event, code: number) => { statusCode = code })
  vi.stubGlobal('getRequestHeader', (_e: H3Event, name: string) => reqHeaders[name.toLowerCase()])
  vi.stubGlobal('getRequestURL', (e: H3Event) => new URL(`https://budds.app${e.path ?? '/'}`))
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { convex: { url: options.runtimeConvexUrl ?? '' } } }))

  return {
    event,
    getStatus: () => statusCode,
    getHeaders: () => Object.fromEntries(responseHeaders.entries()),
  }
}

function buildVerifiedProjection(overrides: Record<string, unknown> = {}): PublicCompetenceVerificationProjection {
  return {
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    issuer: COMPETENCE_LINK_ISSUER,
    credentialRef: VALID_REF,
    keyId: 'budds-ed25519-2026-q4-v1',
    status: 'verified',
    verified: true,
    reason: 'verified',
    reissuanceRequired: false,
    capabilityLabel: 'Applied Distributed Storage · Raft Consensus & WAL Durability',
    milestoneTitle: 'Milestone 3 · Consensus & Crash Recovery',
    awardedAt: BASE_NOW_MS - 3_600_000,
    issuedAt: BASE_NOW_MS - 1_800_000,
    expiresAt: BASE_NOW_MS + 365 * 86_400_000,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    evidenceCommitmentDigest: VALID_DIGEST,
    verifiedAt: BASE_NOW_MS,
    ...overrides,
  } as PublicCompetenceVerificationProjection
}

describe('GET /api/learn/v2/competence/verify', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW_MS)
    m5Flags.appliedCapstones = false
    m5Flags.verifiableCompetenceLinks = false
    convexMock.urls = []
    convexMock.setAuthCalls = 0
    convexMock.queryFn.mockReset()
    vi.unstubAllEnvs()
  })

  afterEach(async () => {
    const mod = await import('./verify.get')
    mod.resetCompetenceVerifyRateLimitForTests()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  test('short-circuits with 404, strict no-store headers, and 0 Convex calls while default-off', async () => {
    const ctx = createMockEvent()
    const handler = (await import('./verify.get')).default
    await expect(handler(ctx.event)).rejects.toMatchObject({ statusCode: 404, message: 'Not found' })
    expect(ctx.getHeaders()).toEqual({
      'cache-control': 'no-store',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    })
    expect(convexMock.urls).toHaveLength(0)
    expect(convexMock.queryFn).not.toHaveBeenCalled()
  })

  test('returns 200 with strict PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS, no-store headers, and unauthenticated Convex query via CI-env NUXT_PUBLIC_CONVEX_URL', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    convexMock.queryFn.mockResolvedValue(buildVerifiedProjection())

    const ctx = createMockEvent({ headers: { 'cf-connecting-ip': '198.51.100.24' } })
    const handler = (await import('./verify.get')).default
    const body = await handler(ctx.event) as Record<string, unknown>

    expect(ctx.getStatus()).toBe(200)
    expect(ctx.getHeaders()['cache-control']).toBe('no-store')
    expect(ctx.getHeaders()['referrer-policy']).toBe('no-referrer')
    expect(convexMock.urls).toEqual(['https://ci-parity.convex.cloud'])
    expect(convexMock.setAuthCalls).toBe(0)
    expect(Object.keys(body).every(key => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(key))).toBe(true)
    expect(body).toMatchObject({
      verified: true,
      status: 'verified',
      credentialRef: VALID_REF,
      keyId: 'budds-ed25519-2026-q4-v1',
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    })
  })

  test('collapses missing, malformed, duplicate, prototype, revoked, withdrawn, expired, deleted, and PII-leaking responses into ONE identical generic 404 unavailable envelope', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    const handler = (await import('./verify.get')).default

    const expectedGeneric = {
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: null,
      status: 'unavailable',
      verified: false,
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
      verifiedAt: BASE_NOW_MS,
    }

    // Input-level failures (0 Convex calls)
    for (const badPath of [
      '/api/learn/v2/competence/verify',
      '/api/learn/v2/competence/verify?ref=not-valid',
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&ref=${VALID_REF}`,
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&__proto__=polluted`,
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&extra=1`,
    ]) {
      const ctx = createMockEvent({ path: badPath, headers: { 'cf-connecting-ip': '198.51.100.30' } })
      const body = await handler(ctx.event)
      expect(ctx.getStatus(), badPath).toBe(404)
      expect(ctx.getHeaders()['cache-control'], badPath).toBe('no-store')
      expect(body, badPath).toEqual(expectedGeneric)
    }
    expect(convexMock.queryFn).not.toHaveBeenCalled()

    // Server-side failure states & anti-enumeration + allowlist defense-in-depth
    const nonVerifiedPayloads: unknown[] = [
      null,
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'revoked', verified: false, reason: 'revoked', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'revoked', verified: false, reason: 'backing_source_withdrawn', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'expired', verified: false, reason: 'credential_expired', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: null, status: 'unavailable', verified: false, reason: 'owner_deleted', reissuanceRequired: false, verifiedAt: BASE_NOW_MS },
      { ...buildVerifiedProjection(), email: 'leak@example.com' },
      { ...buildVerifiedProjection(), capabilityLabel: 'Rubric answer key leaked here' },
    ]
    for (const [idx, payload] of nonVerifiedPayloads.entries()) {
      convexMock.queryFn.mockResolvedValueOnce(payload)
      const ctx = createMockEvent({ headers: { 'cf-connecting-ip': `198.51.100.${40 + idx}` } })
      const body = await handler(ctx.event)
      expect(ctx.getStatus()).toBe(404)
      expect(ctx.getHeaders()['cache-control']).toBe('no-store')
      expect(body).toEqual(expectedGeneric)
    }
  })

  test('enforces bounded anonymous per-IP rate limiting with 429, Retry-After, no-store, and zero credentialRef echo', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    convexMock.queryFn.mockResolvedValue(buildVerifiedProjection())

    const mod = await import('./verify.get')
    mod.configureCompetenceVerifyRateLimitForTests({ windowMs: 60_000, maxRequestsPerIp: 2 })

    for (let i = 0; i < 2; i++) {
      const okCtx = createMockEvent({ headers: { 'cf-connecting-ip': '203.0.113.77' } })
      await mod.default(okCtx.event)
      expect(okCtx.getStatus()).toBe(200)
    }

    const limitedCtx = createMockEvent({ headers: { 'cf-connecting-ip': '203.0.113.77' } })
    const limitedBody = await mod.default(limitedCtx.event) as Record<string, unknown>
    expect(limitedCtx.getStatus()).toBe(429)
    expect(limitedCtx.getHeaders()['cache-control']).toBe('no-store')
    expect(Number(limitedCtx.getHeaders()['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(limitedBody)).not.toContain(VALID_REF)
    expect(limitedBody).toMatchObject({ error: 'rate_limited', verified: false, status: 'unavailable' })
  })

  test('fails closed with 503 and no-store when Convex URL is unconfigured', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', '')
    vi.stubEnv('CONVEX_URL', '')

    const ctx = createMockEvent({ runtimeConvexUrl: '' })
    const handler = (await import('./verify.get')).default
    const body = await handler(ctx.event)
    expect(ctx.getStatus()).toBe(503)
    expect(ctx.getHeaders()['cache-control']).toBe('no-store')
    expect(body).toMatchObject({ status: 'unavailable', verified: false, credentialRef: null })
    expect(convexMock.queryFn).not.toHaveBeenCalled()
  })
})
