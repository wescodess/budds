/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_ENVELOPE_VERSION,
  BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
  computeSha256Hex,
  createByokKeyring,
  decryptByokSecret,
  encryptByokSecret,
  formatByokKeyVersion,
  formatMaskedCredentialSuffix,
  generatePkceS256Pair,
} from '../shared/learn-m3-byok-crypto'
import {
  generateByokKeyId,
  M3_BYOK_BRIDGE_PATH,
  M3_BYOK_PKCE_MAX_TTL_MS,
  M3_BYOK_REDACTED_PLACEHOLDER,
} from '../shared/learn-m3-byok-vault'
import {
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import {
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  signInternalBridgeRequest,
} from '../shared/learn-m3-oauth-mcp'

const m3TestFlags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: false,
  byokVault: true,
}))

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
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

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const BASE_TIME = Date.UTC(2026, 11, 15, 10, 0, 0)
const BRIDGE_SECRET = ['budds', 'm3', 'byok', 'bridge', 'fixture', '0'.repeat(16)].join('_')
const FALLBACK_BRIDGE_SECRET = ['budds', 'm3', 'shared', 'bridge', 'fixture', '1'.repeat(16)].join('_')

function makeSyntheticMasterKey(seed: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, idx) => (seed + idx * 7) & 0xff)
}

function makeSyntheticApiKey(tag: string, suffix: string): string {
  return ['fixture', 'byok', tag, '0'.repeat(24), suffix].join('-')
}

const OWNER_A = {
  tokenIdentifier: 'https://auth.example.com|m3_byok_owner_a',
  name: 'Alice BYOK',
  email: 'alice.byok@example.com',
}

const OWNER_B = {
  tokenIdentifier: 'https://auth.example.com|m3_byok_owner_b',
  name: 'Bob BYOK',
  email: 'bob.byok@example.com',
}

const UNENTITLED = {
  tokenIdentifier: 'https://auth.example.com|m3_byok_unentitled',
  name: 'Charlie NoAccess',
  email: 'charlie@example.com',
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

async function makeSignedBridgeRequest(
  payload: Record<string, unknown>,
  options: { secret?: string, timestamp?: string, tamperBody?: boolean } = {},
) {
  const rawBody = JSON.stringify(payload)
  const timestamp = options.timestamp ?? String(Date.now())
  const secret = options.secret ?? BRIDGE_SECRET
  const signature = await signInternalBridgeRequest(secret, {
    method: 'POST',
    path: M3_BYOK_BRIDGE_PATH,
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
  m3TestFlags.hasAny = true
  m3TestFlags.harnessPreferences = false
  m3TestFlags.remoteMcp = false
  m3TestFlags.byokVault = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', BRIDGE_SECRET)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('convex/learnM3Byok & POST /learn-m3/byok/bridge', () => {
  test('fails closed with exact +0 DB reads/writes on every public, internal, and HTTP bridge entrypoint when byokVault is off', async () => {
    m3TestFlags.hasAny = false
    m3TestFlags.byokVault = false

    const t = convexTest(schema, modules)
    const userId = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    const disabledExpected = {
      enabled: false,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      reason: 'm3_byok_vault_disabled',
    }

    const checks = [
      await asA.query(async (ctx) => ({
        result: await ctx.runQuery(api.learnM3Byok.getByokVaultSummary, {}),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      await asA.query(async (ctx) => ({
        result: await ctx.runQuery(api.learnM3Byok.resolveAuthenticatedByokActor, {}),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      await asA.mutation(async (ctx) => ({
        result: await ctx.runMutation(api.learnM3Byok.updateByokPreferences, { strictZeroDataRetention: true }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      await asA.mutation(async (ctx) => ({
        result: await ctx.runMutation(api.learnM3Byok.revokeByokCredential, { provider: 'openrouter' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      await t.query(async (ctx) => ({
        result: await ctx.runQuery(internal.learnM3Byok.internalReadActiveByokEnvelope, { userId }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      await t.mutation(async (ctx) => ({
        result: await ctx.runMutation(internal.learnM3Byok.internalRevokeByokCredential, { userId, provider: 'openrouter' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
    ]

    for (const check of checks) {
      expect(check.result).toEqual(disabledExpected)
      expect(check.metrics.documentsRead.used).toBe(0)
      expect(check.metrics.bytesRead.used).toBe(0)
      expect(check.metrics.documentsWritten.used).toBe(0)
    }

    const bridgeResp = await t.fetch(M3_BYOK_BRIDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'read_active_envelope', userId }),
    })
    expect(bridgeResp.status).toBe(404)
    expect(bridgeResp.headers.get('cache-control')).toBe('no-store')
    expect(bridgeResp.headers.get('pragma')).toBe('no-cache')
    expect(bridgeResp.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('enforces Learn V2 entitlement, authentication, and non-tombstoned owner authority on all public entrypoints (G-01)', async () => {
    const t = convexTest(schema, modules)
    await seedUser(t, OWNER_A, { entitled: true })
    await seedUser(t, UNENTITLED, { entitled: false })
    await seedUser(t, OWNER_B, { entitled: true, tombstoned: true })

    // Anonymous fails closed.
    await expect(t.query(api.learnM3Byok.getByokVaultSummary, {})).rejects.toThrow(/Authentication|Learn V2/i)
    await expect(t.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})).rejects.toThrow(/Authentication|Learn V2/i)
    await expect(t.mutation(api.learnM3Byok.updateByokPreferences, { fallbackToOpenWeight: false })).rejects.toThrow(/Authentication|Learn V2/i)
    await expect(t.mutation(api.learnM3Byok.revokeByokCredential, { provider: 'openrouter' })).rejects.toThrow(/Authentication|Learn V2/i)

    // Unentitled fails closed.
    const asUnentitled = t.withIdentity(UNENTITLED)
    await expect(asUnentitled.query(api.learnM3Byok.getByokVaultSummary, {})).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM3Byok.updateByokPreferences, { fallbackToOpenWeight: false })).rejects.toThrow(/Learn V2 access denied/i)

    // Tombstoned account fails closed on both public (Learn V2 gate) and internal authority checks.
    const asTombstoned = t.withIdentity(OWNER_B)
    await expect(asTombstoned.query(api.learnM3Byok.getByokVaultSummary, {})).rejects.toThrow(/Learn V2 access denied|Account deletion/i)
    await expect(asTombstoned.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})).rejects.toThrow(/Learn V2 access denied|Account deletion/i)
    await expect(asTombstoned.mutation(api.learnM3Byok.updateByokPreferences, { fallbackToOpenWeight: false })).rejects.toThrow(/Learn V2 access denied|Account deletion/i)
    const tombstonedId = (await t.run(ctx =>
      ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_B.tokenIdentifier)).unique(),
    ))!._id
    await expect(
      t.query(internal.learnM3Byok.internalReadActiveByokEnvelope, { userId: tombstonedId }),
    ).rejects.toThrow(/Account deletion/i)
  })

  test('supports encrypted credential upsert, auto-rotation, masked-only public summary, preference gating, instant revoke with lane reset, and cap eviction', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const userIdB = await seedUser(t, OWNER_B)
    const asA = t.withIdentity(OWNER_A)
    const asB = t.withIdentity(OWNER_B)

    const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: makeSyntheticMasterKey(11) } })

    // 1. Actor resolver returns exact verified Convex userId.
    const actor = await asA.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})
    expect(actor).toEqual({
      enabled: true,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      userId: userIdA,
    })

    // 2. Reject switching to byok_openrouter when no active BYOK credential exists.
    await expect(
      asA.mutation(api.learnM3Byok.updateByokPreferences, { activeLane: 'byok_openrouter' }),
    ).rejects.toThrow(/without an active BYOK credential/i)

    // 3. Upsert encrypted OpenRouter credential via internal mutation.
    const key1Secret = makeSyntheticApiKey('or1', 'A1B2')
    const keyId1 = generateByokKeyId('direct_api_key')
    const env1 = await encryptByokSecret(
      key1Secret,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: keyId1,
      },
      keyring,
    )

    const stored1 = await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
      userId: userIdA,
      keyId: keyId1,
      provider: 'openrouter',
      connectionSource: 'direct_api_key',
      envelopeVersion: env1.envelopeVersion,
      keyVersion: formatByokKeyVersion(env1.keyVersion),
      ciphertext: env1.ciphertext,
      nonce: env1.nonce,
      aadDigest: env1.aadDigest,
      maskedSuffix: formatMaskedCredentialSuffix(key1Secret),
      activateLane: true,
      strictZeroDataRetention: true,
    })

    expect(stored1.enabled).toBe(true)
    if (!stored1.enabled) throw new Error('expected enabled')
    expect(stored1.rotatedCount).toBe(0)
    expect(stored1.credential.maskedSuffix).toBe('****A1B2')
    expect(stored1.credential.generation).toBe(1)
    expect(stored1.preferences.activeLane).toBe('byok_openrouter')
    expect(stored1.preferences.strictZeroDataRetention).toBe(true)
    expect(JSON.stringify(stored1)).not.toContain(env1.ciphertext)
    expect(JSON.stringify(stored1)).not.toContain(env1.nonce)
    expect(JSON.stringify(stored1)).not.toContain(env1.aadDigest)
    expect(JSON.stringify(stored1)).not.toContain(key1Secret)

    // Verify atomic users.hasM3HarnessRecords = true marker stamped!
    const ownerRow = await t.run(ctx => ctx.db.get(userIdA))
    expect(ownerRow?.hasM3HarnessRecords).toBe(true)

    // 4. Public summary returns strictly allowlisted masked metadata (zero ciphertext/nonce/aadDigest).
    const summary = await asA.query(api.learnM3Byok.getByokVaultSummary, {})
    expect(summary.enabled).toBe(true)
    if (!summary.enabled) throw new Error('expected enabled')
    expect(summary.hasActiveByokCredential).toBe(true)
    expect(summary.activeProviders).toEqual(['openrouter'])
    expect(summary.credentials).toHaveLength(1)
    expect(Object.keys(summary.credentials[0]!).sort()).toEqual([
      'connectionSource',
      'createdAt',
      'credentialId',
      'envelopeVersion',
      'generation',
      'keyId',
      'keyVersion',
      'maskedSuffix',
      'provider',
      'revokedAt',
      'status',
      'updatedAt',
    ])
    expect(JSON.stringify(summary)).not.toContain(env1.ciphertext)
    expect(JSON.stringify(summary)).not.toContain(env1.nonce)
    expect(JSON.stringify(summary)).not.toContain(env1.aadDigest)

    // 5. Optimistic generation check rejects stale updateByokPreferences.
    await expect(
      asA.mutation(api.learnM3Byok.updateByokPreferences, {
        fallbackToOpenWeight: false,
        expectedGeneration: 0,
      }),
    ).rejects.toThrow(/generation mismatch/i)

    // 5b. Defense-in-depth: openrouter_pkce connectionSource MUST pair with provider "openrouter".
    const mismatchedPkceKeyId = generateByokKeyId('openrouter_pkce')
    await expect(
      t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
        userId: userIdA,
        keyId: mismatchedPkceKeyId,
        provider: 'openai',
        connectionSource: 'openrouter_pkce',
        envelopeVersion: env1.envelopeVersion,
        keyVersion: formatByokKeyVersion(env1.keyVersion),
        ciphertext: env1.ciphertext,
        nonce: env1.nonce,
        aadDigest: env1.aadDigest,
        maskedSuffix: formatMaskedCredentialSuffix(key1Secret),
      }),
    ).rejects.toThrow(/openrouter_pkce connectionSource requires provider "openrouter"/i)

    // 6. Rotation: storing a second OpenRouter key auto-revokes & scrubs the first key!
    const key2Secret = makeSyntheticApiKey('or2', 'Z9Y8')
    const keyId2 = generateByokKeyId('openrouter_pkce')
    const env2 = await encryptByokSecret(
      key2Secret,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: keyId2,
      },
      keyring,
    )
    const stored2 = await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
      userId: userIdA,
      keyId: keyId2,
      provider: 'openrouter',
      connectionSource: 'openrouter_pkce',
      envelopeVersion: env2.envelopeVersion,
      keyVersion: formatByokKeyVersion(env2.keyVersion),
      ciphertext: env2.ciphertext,
      nonce: env2.nonce,
      aadDigest: env2.aadDigest,
      maskedSuffix: formatMaskedCredentialSuffix(key2Secret),
    })
    expect(stored2.enabled).toBe(true)
    if (!stored2.enabled) throw new Error('expected enabled')
    expect(stored2.rotatedCount).toBe(1)
    expect(stored2.credential.generation).toBeGreaterThan(stored1.credential.generation)

    // Verify first row was scrubbed in DB to non-decryptable 'revoked' placeholders!
    const rawRows = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials').withIndex('by_user', q => q.eq('userId', userIdA)).take(20),
    )
    const oldRow = rawRows.find(r => r.keyId === keyId1)!
    expect(oldRow.status).toBe('revoked')
    expect(oldRow.revokedAt).toBeTypeOf('number')
    expect(oldRow.ciphertext).toBe(M3_BYOK_REDACTED_PLACEHOLDER)
    expect(oldRow.nonce).toBe(M3_BYOK_REDACTED_PLACEHOLDER)
    expect(oldRow.aadDigest).toBe(M3_BYOK_REDACTED_PLACEHOLDER)

    // 7. Internal active envelope read returns ONLY the new active key and decrypts cleanly.
    const activeEnvelope = await t.query(internal.learnM3Byok.internalReadActiveByokEnvelope, {
      userId: userIdA,
    })
    expect(activeEnvelope.enabled).toBe(true)
    if (!activeEnvelope.enabled || !activeEnvelope.eligible) throw new Error('expected eligible')
    expect(activeEnvelope.envelope.keyId).toBe(keyId2)
    const decrypted = await decryptByokSecret(
      {
        envelopeVersion: BYOK_ENVELOPE_VERSION,
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        keyVersion: 1,
        nonce: activeEnvelope.envelope.nonce,
        ciphertext: activeEnvelope.envelope.ciphertext,
        aadDigest: activeEnvelope.envelope.aadDigest,
      },
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: keyId2,
      },
      keyring,
    )
    expect(decrypted).toBe(key2Secret)

    // 8. Cross-owner revocation fails closed with non-disclosing denial (G-01).
    await expect(
      asB.mutation(api.learnM3Byok.revokeByokCredential, { keyId: keyId2 }),
    ).rejects.toThrow(/Harness resource access denied/i)
    await expect(
      t.mutation(internal.learnM3Byok.internalRevokeByokCredential, { userId: userIdB, keyId: keyId2 }),
    ).rejects.toThrow(/Harness resource access denied/i)

    // 9. Owner instant revocation scrubs key2 AND atomically resets activeLane -> web_open_weight!
    const revoked = await asA.mutation(api.learnM3Byok.revokeByokCredential, { keyId: keyId2 })
    expect(revoked.enabled).toBe(true)
    if (!revoked.enabled) throw new Error('expected enabled')
    expect(revoked.revokedCount).toBe(1)
    expect(revoked.hasActiveByokCredential).toBe(false)
    expect(revoked.activeProviders).toEqual([])
    expect(revoked.laneResetToOpenWeight).toBe(true)
    expect(revoked.preferences.activeLane).toBe('web_open_weight')

    const revokedRow = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials').withIndex('by_user_key_id', q => q.eq('userId', userIdA).eq('keyId', keyId2)).unique(),
    )
    expect(revokedRow?.status).toBe('revoked')
    expect(revokedRow?.ciphertext).toBe(M3_BYOK_REDACTED_PLACEHOLDER)
    expect(revokedRow?.nonce).toBe(M3_BYOK_REDACTED_PLACEHOLDER)
    expect(revokedRow?.aadDigest).toBe(M3_BYOK_REDACTED_PLACEHOLDER)

    // 10. Repeated rotations past maxOwnerCredentials (16) reclaim oldest revoked rows without failing!
    for (let i = 0; i < 18; i++) {
      const secret = makeSyntheticApiKey(`rot${i}`, String(1000 + i))
      const kid = generateByokKeyId('direct_api_key')
      const env = await encryptByokSecret(
        secret,
        {
          purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
          canonicalOwner: String(userIdA),
          provider: 'openai',
          keyId: kid,
        },
        keyring,
      )
      await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
        userId: userIdA,
        keyId: kid,
        provider: 'openai',
        connectionSource: 'direct_api_key',
        envelopeVersion: env.envelopeVersion,
        keyVersion: formatByokKeyVersion(env.keyVersion),
        ciphertext: env.ciphertext,
        nonce: env.nonce,
        aadDigest: env.aadDigest,
        maskedSuffix: formatMaskedCredentialSuffix(secret),
      })
    }
    const afterRotations = await t.run(ctx =>
      ctx.db.query('learnM3HarnessCredentials').withIndex('by_user', q => q.eq('userId', userIdA)).take(20),
    )
    expect(afterRotations.length).toBeLessThanOrEqual(16)
    expect(afterRotations.filter(r => r.status === 'active')).toHaveLength(1)
  })

  test('enforces single-use OpenRouter PKCE transaction consumption, verifier scrub, expiry, and non-disclosing mismatch denial', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const userIdB = await seedUser(t, OWNER_B)
    const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: makeSyntheticMasterKey(22) } })

    const pkce = await generatePkceS256Pair()
    const bindingDigest = await computeSha256Hex('binding-nonce-alpha')
    const wrongBindingDigest = await computeSha256Hex('binding-nonce-wrong')
    const redirectUri = 'https://budds.app/app/settings/harness'

    const encVerifier = await encryptByokSecret(
      pkce.codeVerifier,
      {
        purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: pkce.stateDigest,
      },
      keyring,
    )

    // Reject TTL > 10m.
    await expect(
      t.mutation(internal.learnM3Byok.internalCreateOpenRouterPkceTransaction, {
        userId: userIdA,
        stateDigest: pkce.stateDigest,
        redirectUri,
        codeChallenge: pkce.codeChallenge,
        encryptedVerifier: encVerifier.ciphertext,
        verifierNonce: encVerifier.nonce,
        verifierKeyVersion: formatByokKeyVersion(encVerifier.keyVersion),
        sessionBindingDigest: bindingDigest,
        ttlMs: M3_BYOK_PKCE_MAX_TTL_MS + 1,
      }),
    ).rejects.toThrow(/PKCE ttlMs/i)

    const created = await t.mutation(internal.learnM3Byok.internalCreateOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      redirectUri,
      codeChallenge: pkce.codeChallenge,
      encryptedVerifier: encVerifier.ciphertext,
      verifierNonce: encVerifier.nonce,
      verifierKeyVersion: formatByokKeyVersion(encVerifier.keyVersion),
      sessionBindingDigest: bindingDigest,
      ttlMs: M3_BYOK_PKCE_MAX_TTL_MS,
    })
    expect(created.enabled).toBe(true)

    // Wrong owner, wrong sessionBindingDigest, and wrong redirectUri produce IDENTICAL non-disclosing denial.
    const wrongOwner = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdB,
      stateDigest: pkce.stateDigest,
      sessionBindingDigest: bindingDigest,
      redirectUri,
    })
    const wrongBinding = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      sessionBindingDigest: wrongBindingDigest,
      redirectUri,
    })
    const wrongRedirect = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      sessionBindingDigest: bindingDigest,
      redirectUri: 'https://budds.app/app/other',
    })
    expect(wrongOwner).toEqual(wrongBinding)
    expect(wrongBinding).toEqual(wrongRedirect)
    expect(wrongOwner).toMatchObject({ ok: false, error: 'invalid_pkce_state' })

    // Valid consume succeeds ONCE and atomically scrubs encryptedVerifier + verifierNonce + verifierKeyVersion.
    const consumed = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      sessionBindingDigest: bindingDigest,
      redirectUri,
    })
    expect(consumed).toMatchObject({
      enabled: true,
      ok: true,
      encryptedVerifier: encVerifier.ciphertext,
      verifierNonce: encVerifier.nonce,
      verifierKeyVersion: 'v1',
      redirectUri,
    })

    const txRow = await t.run(ctx =>
      ctx.db.query('learnM3OAuthTransactions').withIndex('by_state_digest', q => q.eq('stateDigest', pkce.stateDigest)).unique(),
    )
    expect(txRow?.status).toBe('consumed')
    expect(txRow?.consumedAt).toBe(BASE_TIME)
    expect(txRow?.encryptedVerifier).toBeUndefined()
    expect(txRow?.verifierNonce).toBeUndefined()
    expect(txRow?.verifierKeyVersion).toBeUndefined()

    // Single-use replay MUST fail closed with identical non-disclosing denial!
    const replay = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      sessionBindingDigest: bindingDigest,
      redirectUri,
    })
    expect(replay).toEqual(wrongOwner)

    // Expired PKCE transaction fails closed and scrubs verifier.
    const pkceExpired = await generatePkceS256Pair()
    const encExpired = await encryptByokSecret(
      pkceExpired.codeVerifier,
      {
        purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: pkceExpired.stateDigest,
      },
      keyring,
    )
    await t.mutation(internal.learnM3Byok.internalCreateOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkceExpired.stateDigest,
      redirectUri,
      codeChallenge: pkceExpired.codeChallenge,
      encryptedVerifier: encExpired.ciphertext,
      verifierNonce: encExpired.nonce,
      verifierKeyVersion: formatByokKeyVersion(encExpired.keyVersion),
      sessionBindingDigest: bindingDigest,
      ttlMs: 30_000,
    })
    vi.setSystemTime(BASE_TIME + 30_001)
    const expiredConsume = await t.mutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkceExpired.stateDigest,
      sessionBindingDigest: bindingDigest,
      redirectUri,
    })
    expect(expiredConsume).toEqual(wrongOwner)
    const expiredRow = await t.run(ctx =>
      ctx.db.query('learnM3OAuthTransactions').withIndex('by_state_digest', q => q.eq('stateDigest', pkceExpired.stateDigest)).unique(),
    )
    expect(expiredRow?.status).toBe('expired')
    expect(expiredRow?.encryptedVerifier).toBeUndefined()
  })

  test('authenticates POST /learn-m3/byok/bridge via HMAC-SHA256 + timestamp replay window and fails closed 503 when unset', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)

    // 1. Fails closed 503 when neither BUDDS_M3_BYOK_BRIDGE_SECRET nor BUDDS_M3_INTERNAL_BRIDGE_SECRET is set.
    vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', '')
    vi.stubEnv('BUDDS_M3_INTERNAL_BRIDGE_SECRET', '')
    const missingSecretReq = await makeSignedBridgeRequest({ operation: 'read_active_envelope', userId: userIdA })
    const missingResp = await t.fetch(M3_BYOK_BRIDGE_PATH, missingSecretReq)
    expect(missingResp.status).toBe(503)
    expect(missingResp.headers.get('cache-control')).toBe('no-store')

    // 2. Supports fallback to BUDDS_M3_INTERNAL_BRIDGE_SECRET.
    vi.stubEnv('BUDDS_M3_INTERNAL_BRIDGE_SECRET', FALLBACK_BRIDGE_SECRET)
    const fallbackReq = await makeSignedBridgeRequest(
      { operation: 'read_active_envelope', userId: userIdA },
      { secret: FALLBACK_BRIDGE_SECRET },
    )
    const fallbackResp = await t.fetch(M3_BYOK_BRIDGE_PATH, fallbackReq)
    expect(fallbackResp.status).toBe(200)
    expect(await fallbackResp.json()).toMatchObject({ enabled: true, eligible: false, reason: 'no_active_credential' })

    // 3. Rejects bad signature, tampered body, stale timestamp, and unknown operation.
    vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', BRIDGE_SECRET)
    const wrongSigResp = await t.fetch(
      M3_BYOK_BRIDGE_PATH,
      await makeSignedBridgeRequest({ operation: 'read_active_envelope', userId: userIdA }, { secret: FALLBACK_BRIDGE_SECRET }),
    )
    expect(wrongSigResp.status).toBe(401)

    const tamperedResp = await t.fetch(
      M3_BYOK_BRIDGE_PATH,
      await makeSignedBridgeRequest({ operation: 'read_active_envelope', userId: userIdA }, { tamperBody: true }),
    )
    expect(tamperedResp.status).toBe(401)

    const staleResp = await t.fetch(
      M3_BYOK_BRIDGE_PATH,
      await makeSignedBridgeRequest({ operation: 'read_active_envelope', userId: userIdA }, { timestamp: String(BASE_TIME - 120_000) }),
    )
    expect(staleResp.status).toBe(401)

    const unknownOpResp = await t.fetch(
      M3_BYOK_BRIDGE_PATH,
      await makeSignedBridgeRequest({ operation: 'delete_everything', userId: userIdA }),
    )
    expect(unknownOpResp.status).toBe(400)
  })

  test('excludes BYOK credentials, preferences, and PKCE transactions from data export and drains every row on account deletion even after capability rollback (G-05)', async () => {
    const t = convexTest(schema, modules)
    const userIdA = await seedUser(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)
    const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: makeSyntheticMasterKey(33) } })

    const apiKey = makeSyntheticApiKey('exp', '7788')
    const keyId = generateByokKeyId('direct_api_key')
    const env = await encryptByokSecret(
      apiKey,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId,
      },
      keyring,
    )
    await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
      userId: userIdA,
      keyId,
      provider: 'openrouter',
      connectionSource: 'direct_api_key',
      envelopeVersion: env.envelopeVersion,
      keyVersion: formatByokKeyVersion(env.keyVersion),
      ciphertext: env.ciphertext,
      nonce: env.nonce,
      aadDigest: env.aadDigest,
      maskedSuffix: formatMaskedCredentialSuffix(apiKey),
      activateLane: true,
    })

    const pkce = await generatePkceS256Pair()
    const encVerifier = await encryptByokSecret(
      pkce.codeVerifier,
      {
        purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
        canonicalOwner: String(userIdA),
        provider: 'openrouter',
        keyId: pkce.stateDigest,
      },
      keyring,
    )
    await t.mutation(internal.learnM3Byok.internalCreateOpenRouterPkceTransaction, {
      userId: userIdA,
      stateDigest: pkce.stateDigest,
      redirectUri: 'https://budds.app/app/settings/harness',
      codeChallenge: pkce.codeChallenge,
      encryptedVerifier: encVerifier.ciphertext,
      verifierNonce: encVerifier.nonce,
      verifierKeyVersion: formatByokKeyVersion(encVerifier.keyVersion),
      sessionBindingDigest: await computeSha256Hex('export-test-binding'),
    })

    // 1. Data export MUST exclude all M3 BYOK tables (zero credentials, ciphertexts, or PKCE verifiers).
    const exportMeta = await asA.query(api.dataExport.getExportMetadata, {})
    const exportMetaJson = JSON.stringify(exportMeta)
    expect(exportMetaJson).not.toContain('learnM3HarnessCredentials')
    expect(exportMetaJson).not.toContain('learnM3HarnessPreferences')
    expect(exportMetaJson).not.toContain('learnM3OAuthTransactions')
    expect(exportMetaJson).not.toContain('hasM3HarnessRecords')
    for (const forbiddenTable of ['learnM3HarnessCredentials', 'learnM3HarnessPreferences', 'learnM3OAuthTransactions']) {
      await expect(
        asA.query(api.dataExport.getUserDataPage, {
          collection: forbiddenTable as never,
          paginationOpts: { cursor: null, numItems: 8 },
        }),
      ).rejects.toThrow()
    }

    // 2. Roll back M3 capabilities to false and run account deletion drain -> ALL rows deleted & marker cleared!
    m3TestFlags.hasAny = false
    m3TestFlags.byokVault = false

    let hasMore = true
    let totalDeleted = 0
    for (let i = 0; i < 16 && hasMore; i++) {
      const step = await t.mutation(internal.learnM3HarnessFoundation.internalDrainOwnerM3HarnessBatch, {
        userId: userIdA,
        batchSize: 2,
      })
      totalDeleted += step.deleted
      hasMore = step.hasMore
    }
    expect(hasMore).toBe(false)
    expect(totalDeleted).toBe(3)

    const remaining = await t.run(async (ctx) => ({
      prefs: await ctx.db.query('learnM3HarnessPreferences').withIndex('by_user', q => q.eq('userId', userIdA)).take(5),
      creds: await ctx.db.query('learnM3HarnessCredentials').withIndex('by_user', q => q.eq('userId', userIdA)).take(5),
      txs: await ctx.db.query('learnM3OAuthTransactions').withIndex('by_user', q => q.eq('userId', userIdA)).take(5),
      owner: await ctx.db.get(userIdA),
    }))
    expect(remaining.prefs).toEqual([])
    expect(remaining.creds).toEqual([])
    expect(remaining.txs).toEqual([])
    expect(remaining.owner?.hasM3HarnessRecords).toBeUndefined()
  })
})
