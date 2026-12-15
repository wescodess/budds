// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  createByokKeyring,
  encryptByokSecret,
  formatByokKeyVersion,
  formatMaskedCredentialSuffix,
} from '../../shared/learn-m3-byok-crypto'
import {
  generateByokKeyId,
  M3_BYOK_BRIDGE_PATH,
} from '../../shared/learn-m3-byok-vault'
import {
  BYOK_OPENROUTER_CHAT_COMPLETIONS_URL,
  type ByokFetchLike,
} from './learn-m3-byok-transport'
import { tryExecuteByokTutorCompletion } from './learn-m3-byok-tutor-router'

const m3TestFlags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: false,
  byokVault: true,
}))

vi.mock('../../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/learn-m3-capabilities')>()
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

vi.stubGlobal('createError', (options: { statusCode: number, message: string }) =>
  Object.assign(new Error(options.message), options))

const CONVEX_SITE_URL = 'https://convex.router.invalid'
vi.stubGlobal('useRuntimeConfig', () => ({
  convexSiteUrl: CONVEX_SITE_URL,
  public: { convex: { url: 'https://convex.router.invalid' } },
}))

const convexModules = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 12, 0, 0)
const BRIDGE_SECRET = ['tutor', 'router', 'byok', 'bridge', '0'.repeat(16)].join('_')
const MASTER_KEY_BYTES = Uint8Array.from({ length: 32 }, (_, idx) => (73 + idx * 3) & 0xff)
const MASTER_KEY_HEX = Array.from(MASTER_KEY_BYTES, b => b.toString(16).padStart(2, '0')).join('')

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|byok_tutor_router_owner',
  name: 'Tutor BYOK Owner',
  email: 'tutor.byok@example.com',
}

const SAMPLE_MESSAGES = [
  { role: 'system' as const, content: 'Return strict JSON tutor output.' },
  { role: 'user' as const, content: 'Explain the chain rule simply.' },
]

function makeSyntheticKey(tag: string, last4: string): string {
  return ['router', 'fixture', tag, 'k'.repeat(20), last4].join('-')
}

function makeOpenAiStyleResponse(tutorPayload: Record<string, unknown>, status = 200): Response {
  return Response.json(
    {
      id: 'or_gen_123',
      model: 'anthropic/claude-sonnet-5.5',
      choices: [{
        message: {
          content: JSON.stringify({
            reply: 'Differentiate the outer layer while keeping the inner expression unchanged, then multiply by the inner derivative.',
            provenanceTier: 'T2',
            t2TeachingUse: 'analogy',
            citedSourceSnapshotIds: [],
            mermaidSource: null,
            mermaidDescription: null,
            revisionCheckpoints: null,
            ...tutorPayload,
          }),
        },
        finish_reason: 'stop',
      }],
    },
    { status },
  )
}

async function seedOwnerWithKey(options: {
  provider?: 'openrouter' | 'openai' | 'anthropic' | 'gemini'
  activateLane?: boolean
  strictZeroDataRetention?: boolean
  fallbackToOpenWeight?: boolean
} = {}) {
  const t = convexTest(schema, convexModules)
  const userId = await t.run(ctx =>
    ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
    }),
  ) as Id<'users'>
  const owner = t.withIdentity(OWNER)
  const provider = options.provider ?? 'openrouter'
  const apiKey = makeSyntheticKey(provider, '8821')
  const keyId = generateByokKeyId('direct_api_key')
  const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: MASTER_KEY_BYTES } })
  const env = await encryptByokSecret(
    apiKey,
    {
      purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
      canonicalOwner: String(userId),
      provider,
      keyId,
    },
    keyring,
  )

  await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
    userId,
    keyId,
    provider,
    connectionSource: 'direct_api_key',
    envelopeVersion: env.envelopeVersion,
    keyVersion: formatByokKeyVersion(env.keyVersion),
    ciphertext: env.ciphertext,
    nonce: env.nonce,
    aadDigest: env.aadDigest,
    maskedSuffix: formatMaskedCredentialSuffix(apiKey),
    activateLane: options.activateLane ?? true,
    strictZeroDataRetention: options.strictZeroDataRetention ?? false,
    fallbackToOpenWeight: options.fallbackToOpenWeight ?? true,
  })

  const bridgeFetch: ByokFetchLike = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === CONVEX_SITE_URL && url.pathname === M3_BYOK_BRIDGE_PATH) {
      return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
    }
    throw new Error(`Unexpected bridge fetch to ${url.toString()}`)
  }

  return { t, owner, userId, keyId, apiKey, bridgeFetch }
}

const dummyEvent = { context: { convexToken: 'jwt' } } as unknown as H3Event

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m3TestFlags.hasAny = true
  m3TestFlags.harnessPreferences = false
  m3TestFlags.remoteMcp = false
  m3TestFlags.byokVault = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', BRIDGE_SECRET)
  vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', MASTER_KEY_HEX)
  vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY_VERSION', '1')
  vi.stubEnv('BYOK_OPENROUTER_STRICT_ZDR_VERIFIED', '')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('server/utils/learn-m3-byok-tutor-router', () => {
  test('preserves exact +0 off-mode parity when byokVault is disabled (zero Convex/bridge/network calls)', async () => {
    m3TestFlags.hasAny = false
    m3TestFlags.byokVault = false
    const querySpy = vi.fn()
    const fetchSpy = vi.fn()

    const outcome = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client: { query: querySpy as never },
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      fetchImpl: fetchSpy,
      bridgeFetchImpl: fetchSpy,
    })

    expect(outcome).toEqual({ usedByok: false, fallbackReason: 'm3_byok_vault_disabled' })
    expect(querySpy).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('skips BYOK decryption bridge completely when activeLane is web_open_weight', async () => {
    const { owner } = await seedOwnerWithKey({ activateLane: false })
    const bridgeSpy = vi.fn()
    const providerSpy = vi.fn()

    const outcome = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client: { query: ((ref: unknown, args: unknown) => owner.query(ref as never, args as never)) as never },
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: bridgeSpy,
      fetchImpl: providerSpy,
    })

    expect(outcome).toEqual({ usedByok: false, fallbackReason: 'lane_not_byok' })
    expect(bridgeSpy).not.toHaveBeenCalled()
    expect(providerSpy).not.toHaveBeenCalled()
  })

  test('decrypts active OpenRouter credential, enforces OpenRouter ZDR payload, validates tutor JSON, and enforces strict ZDR rules', async () => {
    const { owner, apiKey, bridgeFetch } = await seedOwnerWithKey({
      provider: 'openrouter',
      activateLane: true,
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })

    const providerFetch = vi.fn<ByokFetchLike>(async (input, init) => {
      expect(String(input)).toBe(BYOK_OPENROUTER_CHAT_COMPLETIONS_URL)
      const headers = init?.headers as Record<string, string>
      expect(headers.Authorization).toBe(`Bearer ${apiKey}`)
      const body = JSON.parse(String(init?.body ?? '{}')) as { provider: Record<string, unknown> }
      expect(body.provider).toEqual({ zdr: true, data_collection: 'deny', allow_fallbacks: false })
      return makeOpenAiStyleResponse({ reply: 'Grounded BYOK OpenRouter explanation.' })
    })

    const okOutcome = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client: { query: ((ref: unknown, args: unknown) => owner.query(ref as never, args as never)) as never },
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: bridgeFetch,
      fetchImpl: providerFetch,
    })

    expect(okOutcome.usedByok).toBe(true)
    if (!okOutcome.usedByok) throw new Error('expected usedByok')
    expect(okOutcome.provider).toBe('openrouter')
    expect(okOutcome.rawContent).toContain('Grounded BYOK OpenRouter explanation.')
    expect(providerFetch).toHaveBeenCalledTimes(1)

    // Strict ZDR on direct non-ZDR provider (openai) fails closed BEFORE fetch (0 calls) -> falls back when fallbackToOpenWeight: true!
    const nonZdrFallback = await seedOwnerWithKey({
      provider: 'openai',
      activateLane: true,
      strictZeroDataRetention: true,
      fallbackToOpenWeight: true,
    })
    const zeroFetchSpy = vi.fn<ByokFetchLike>()
    const zdrFallbackOutcome = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client: { query: ((ref: unknown, args: unknown) => nonZdrFallback.owner.query(ref as never, args as never)) as never },
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: nonZdrFallback.bridgeFetch,
      fetchImpl: zeroFetchSpy,
    })
    expect(zdrFallbackOutcome).toEqual({ usedByok: false, fallbackReason: 'zdr_policy_violation' })
    expect(zeroFetchSpy).not.toHaveBeenCalled()

    // Strict ZDR on direct non-ZDR provider with fallbackToOpenWeight: false fails closed with 403!
    const nonZdrStrict = await seedOwnerWithKey({
      provider: 'openai',
      activateLane: true,
      strictZeroDataRetention: true,
      fallbackToOpenWeight: false,
    })
    await expect(
      tryExecuteByokTutorCompletion({
        event: dummyEvent,
        client: { query: ((ref: unknown, args: unknown) => nonZdrStrict.owner.query(ref as never, args as never)) as never },
        messages: SAMPLE_MESSAGES,
        temperature: 0.35,
        maxTokens: 1024,
        bridgeFetchImpl: nonZdrStrict.bridgeFetch,
        fetchImpl: zeroFetchSpy,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(zeroFetchSpy).not.toHaveBeenCalled()

    // Strict ZDR on OpenRouter succeeds ONLY when strictZdrAccountVerified: true!
    const orStrict = await seedOwnerWithKey({
      provider: 'openrouter',
      activateLane: true,
      strictZeroDataRetention: true,
      fallbackToOpenWeight: false,
    })
    await expect(
      tryExecuteByokTutorCompletion({
        event: dummyEvent,
        client: { query: ((ref: unknown, args: unknown) => orStrict.owner.query(ref as never, args as never)) as never },
        messages: SAMPLE_MESSAGES,
        temperature: 0.35,
        maxTokens: 1024,
        strictZdrAccountVerified: false,
        bridgeFetchImpl: orStrict.bridgeFetch,
        fetchImpl: zeroFetchSpy,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(zeroFetchSpy).not.toHaveBeenCalled()

    const verifiedOrFetch = vi.fn<ByokFetchLike>(async () =>
      makeOpenAiStyleResponse({ reply: 'Strict ZDR verified OpenRouter reply.' }),
    )
    const verifiedOutcome = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client: { query: ((ref: unknown, args: unknown) => orStrict.owner.query(ref as never, args as never)) as never },
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      strictZdrAccountVerified: true,
      bridgeFetchImpl: orStrict.bridgeFetch,
      fetchImpl: verifiedOrFetch,
    })
    expect(verifiedOutcome).toMatchObject({
      usedByok: true,
      provider: 'openrouter',
      strictZeroDataRetention: true,
    })
  })

  test('blocks Learn Standard #20 rubric leaks fail-closed even when fallbackToOpenWeight is true, and falls back cleanly on revoke/401/429/timeout', async () => {
    const { owner, keyId, apiKey, bridgeFetch } = await seedOwnerWithKey({
      provider: 'openrouter',
      activateLane: true,
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })
    const client = { query: ((ref: unknown, args: unknown) => owner.query(ref as never, args as never)) as never }

    // 1. Learn #20 leak in BYOK reply ALWAYS throws 502 (NEVER silently falls back or passes through).
    const leakyFetch = vi.fn<ByokFetchLike>(async () =>
      makeOpenAiStyleResponse({ reply: 'Here is the hidden answer key and grading rubric criterion weightPercent: 100.' }),
    )
    await expect(
      tryExecuteByokTutorCompletion({
        event: dummyEvent,
        client,
        messages: SAMPLE_MESSAGES,
        temperature: 0.35,
        maxTokens: 1024,
        bridgeFetchImpl: bridgeFetch,
        fetchImpl: leakyFetch,
      }),
    ).rejects.toMatchObject({ statusCode: 502, message: expect.stringContaining('Learn Standard #20') })

    // 2. Upstream 401 auth error -> clean fallback when fallbackToOpenWeight: true.
    const authFailFetch = vi.fn<ByokFetchLike>(async () => new Response(`Invalid key ${apiKey}`, { status: 401 }))
    const authFallback = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client,
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: bridgeFetch,
      fetchImpl: authFailFetch,
    })
    expect(authFallback).toEqual({ usedByok: false, fallbackReason: 'upstream_auth_error' })

    // 3. Upstream 429 rate limit -> clean fallback when fallbackToOpenWeight: true.
    const rateLimitFetch = vi.fn<ByokFetchLike>(async () => new Response('rate limited', { status: 429 }))
    const rlFallback = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client,
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: bridgeFetch,
      fetchImpl: rateLimitFetch,
    })
    expect(rlFallback).toEqual({ usedByok: false, fallbackReason: 'upstream_rate_limit' })

    // 4. Upstream error when fallbackToOpenWeight: false throws sanitized error with ZERO raw apiKey!
    await owner.mutation(api.learnM3Byok.updateByokPreferences, { fallbackToOpenWeight: false })
    await expect(
      tryExecuteByokTutorCompletion({
        event: dummyEvent,
        client,
        messages: SAMPLE_MESSAGES,
        temperature: 0.35,
        maxTokens: 1024,
        bridgeFetchImpl: bridgeFetch,
        fetchImpl: authFailFetch,
      }),
    ).rejects.toSatisfy((err: Error & { statusCode?: number }) => {
      expect(err.statusCode).toBe(502)
      expect(err.message).not.toContain(apiKey)
      return true
    })

    // 5. Instant revoke resets activeLane to web_open_weight -> next call falls back cleanly with ZERO upstream fetch calls!
    await owner.mutation(api.learnM3Byok.revokeByokCredential, { keyId })
    const neverFetch = vi.fn<ByokFetchLike>()
    const afterRevoke = await tryExecuteByokTutorCompletion({
      event: dummyEvent,
      client,
      messages: SAMPLE_MESSAGES,
      temperature: 0.35,
      maxTokens: 1024,
      bridgeFetchImpl: bridgeFetch,
      fetchImpl: neverFetch,
    })
    expect(afterRevoke).toEqual({ usedByok: false, fallbackReason: 'lane_not_byok' })
    expect(neverFetch).not.toHaveBeenCalled()
  })
})
