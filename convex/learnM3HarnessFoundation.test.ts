// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import type { GenericValidator } from 'convex/values'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { measuredModules, observeParityCase } from '../tests/fixtures/c4-off-parity/registration-parity'
import {
  LEARN_M3_HARNESS_COLLECTIONS,
  LEARN_M3_HARNESS_OWNER_COLLECTIONS,
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import {
  M3_HARNESS_BOUNDED_LIMITS,
  M3HarnessAuthorityError,
  assertNonTombstonedHarnessOwner,
  markUserHasM3HarnessRecords,
} from './learnM3HarnessFoundation'

const m3Flags = vi.hoisted(() => ({
  enabled: true,
  actualHasM3: false,
  actualHarnessPreferences: false,
  actualRemoteMcp: false,
  actualByokVault: false,
}))

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
  m3Flags.actualHasM3 = actual.HAS_M3_HARNESS_CAPABILITIES
  m3Flags.actualHarnessPreferences = actual.LEARN_M3_HARNESS_CAPABILITIES.harnessPreferences
  m3Flags.actualRemoteMcp = actual.LEARN_M3_HARNESS_CAPABILITIES.remoteMcp
  m3Flags.actualByokVault = actual.LEARN_M3_HARNESS_CAPABILITIES.byokVault
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() {
      return m3Flags.enabled
    },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        harnessPreferences: m3Flags.enabled,
        remoteMcp: m3Flags.enabled,
        byokVault: m3Flags.enabled,
      }
    },
    isLearnM3HarnessEnabled: () => m3Flags.enabled,
    isLearnM3RemoteMcpEnabled: () => m3Flags.enabled,
    isLearnM3ByokVaultEnabled: () => m3Flags.enabled,
  }
})

const rawModules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const modules = measuredModules(rawModules)

const BASE_TIME = Date.UTC(2026, 11, 14, 12, 0, 0)

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|m3_owner_a',
  name: 'Alice M3',
  email: 'alice.m3@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|m3_owner_b',
  name: 'Bob M3',
  email: 'bob.m3@example.com',
}

const USER_NO_ROW = {
  tokenIdentifier: 'https://auth.example.com|m3_no_row',
  name: 'No Row User',
  email: 'norow.m3@example.com',
}

interface TestIdentity {
  tokenIdentifier: string
  name: string
  email?: string
}

async function seedUser(
  t: TestConvex<typeof schema>,
  identity: TestIdentity,
  options: { entitled?: boolean, hasM3HarnessRecords?: boolean } = {},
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
        ...(options.hasM3HarnessRecords !== undefined ? { hasM3HarnessRecords: options.hasM3HarnessRecords } : {}),
      })
      return existing._id
    }
    return await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      ...(options.hasM3HarnessRecords !== undefined ? { hasM3HarnessRecords: options.hasM3HarnessRecords } : {}),
    })
  })
}

async function seedAllSevenOwnerTables(
  t: TestConvex<typeof schema>,
  userId: Id<'users'>,
  prefix: string,
  counts: {
    credentials?: number
    transactions?: number
    grants?: number
    tokens?: number
    approvals?: number
    receipts?: number
  } = {},
) {
  const credCount = counts.credentials ?? 3
  const txCount = counts.transactions ?? 3
  const grantCount = counts.grants ?? 3
  const tokenCount = counts.tokens ?? 4
  const approvalCount = counts.approvals ?? 3
  const receiptCount = counts.receipts ?? 4

  await t.run(async (ctx) => {
    await ctx.db.patch(userId, { hasM3HarnessRecords: true })
    await ctx.db.insert('learnM3HarnessPreferences', {
      userId,
      activeLane: 'byok_openrouter',
      strictZeroDataRetention: true,
      fallbackToOpenWeight: true,
      generation: 1,
      updatedAt: BASE_TIME,
    })

    for (let i = 0; i < credCount; i++) {
      await ctx.db.insert('learnM3HarnessCredentials', {
        userId,
        keyId: `${prefix}-key-${i}`,
        provider: 'openrouter',
        connectionSource: 'openrouter_pkce',
        status: 'active',
        envelopeVersion: 1,
        keyVersion: 'kv-01',
        ciphertext: `synth-cipher-${prefix}-${i}`,
        nonce: `synth-nonce-${prefix}-${i}`,
        aadDigest: `synth-aad-${prefix}-${i}`,
        maskedSuffix: `000${i}`,
        generation: i + 1,
        createdAt: BASE_TIME + i,
        updatedAt: BASE_TIME + i,
      })
    }

    for (let i = 0; i < txCount; i++) {
      await ctx.db.insert('learnM3OAuthTransactions', {
        userId,
        kind: i % 2 === 0 ? 'mcp_authorize' : 'openrouter_pkce',
        stateDigest: `synth-state-${prefix}-${i}`,
        codeDigest: `synth-code-${prefix}-${i}`,
        clientId: `client-${prefix}`,
        redirectUri: 'https://budds.app/oauth/callback',
        resource: 'https://mcp.budds.app/v1',
        codeChallenge: `synth-challenge-${prefix}-${i}`,
        encryptedVerifier: `synth-verifier-${prefix}-${i}`,
        verifierNonce: `synth-vnonce-${prefix}-${i}`,
        verifierKeyVersion: 'kv-01',
        sessionBindingDigest: `synth-sbind-${prefix}-${i}`,
        requestedScopes: ['learn:read'],
        connectionGeneration: 1,
        status: 'pending',
        expiresAt: BASE_TIME + 600_000,
        createdAt: BASE_TIME + i,
      })
    }

    for (let i = 0; i < grantCount; i++) {
      await ctx.db.insert('learnM3OAuthGrants', {
        userId,
        grantId: `grant-${prefix}-${i}`,
        clientId: `client-${prefix}`,
        lane: i % 2 === 0 ? 'remote_mcp' : 'budds_bridge',
        audience: 'https://mcp.budds.app/v1',
        scopes: ['learn:read', 'learn:write'],
        generation: 1,
        status: 'active',
        deviceLabel: `Device ${i}`,
        expiresAt: BASE_TIME + 3_600_000,
        createdAt: BASE_TIME + i,
      })
    }

    for (let i = 0; i < tokenCount; i++) {
      await ctx.db.insert('learnM3OAuthTokens', {
        userId,
        grantId: `grant-${prefix}-0`,
        tokenKind: i % 2 === 0 ? 'access' : 'refresh',
        tokenDigest: `synth-tokdigest-${prefix}-${i}`,
        familyId: `family-${prefix}-${i}`,
        generation: 1,
        status: 'active',
        expiresAt: BASE_TIME + 3_600_000,
        createdAt: BASE_TIME + i,
      })
    }

    for (let i = 0; i < approvalCount; i++) {
      await ctx.db.insert('learnM3HarnessApprovals', {
        userId,
        grantId: `grant-${prefix}-0`,
        kind: i % 2 === 0 ? 'subject_confirmation' : 'reflow_preview',
        approvalDigest: `synth-approval-${prefix}-${i}`,
        previewRevision: 1,
        lane: 'remote_mcp',
        action: 'pause',
        canonicalPayloadDigest: `synth-payload-${prefix}-${i}`,
        status: 'pending',
        expiresAt: BASE_TIME + 600_000,
        createdAt: BASE_TIME + i,
      })
    }

    for (let i = 0; i < receiptCount; i++) {
      await ctx.db.insert('learnM3HarnessReceipts', {
        userId,
        grantId: `grant-${prefix}-0`,
        tool: 'budds_record_hint',
        idempotencyKey: `idem-${prefix}-${i}`,
        requestDigest: `synth-req-${prefix}-${i}`,
        responseSummaryJson: `{"receiptMarker":"synth-receipt-${prefix}-${i}"}`,
        expiresAt: BASE_TIME + 3_600_000,
        createdAt: BASE_TIME + i,
      })
    }
  })
}

async function countOwnerM3Rows(t: TestConvex<typeof schema>, userId: Id<'users'>): Promise<Record<string, number>> {
  return await t.run(async (ctx) => {
    const counts: Record<string, number> = {}
    for (const table of LEARN_M3_HARNESS_OWNER_COLLECTIONS) {
      const rows = await ctx.db
        .query(table)
        .withIndex('by_user', q => q.eq('userId', userId))
        .take(200)
      counts[table] = rows.length
    }
    return counts
  })
}

function validatorContainsAny(validator: GenericValidator): boolean {
  if (validator.kind === 'any') return true
  if (validator.kind === 'object') {
    return Object.values(validator.fields).some(field => validatorContainsAny(field))
  }
  if (validator.kind === 'union') {
    return validator.members.some(member => validatorContainsAny(member))
  }
  if (validator.kind === 'array') {
    return validatorContainsAny(validator.element)
  }
  if (validator.kind === 'record') {
    return validatorContainsAny(validator.key) || validatorContainsAny(validator.value)
  }
  return false
}

describe('M3 PR 1: Storage, Authority & Lifecycle Foundation', () => {
  const prevLearnV2Enabled = process.env.LEARN_V2_ENABLED

  beforeEach(() => {
    process.env.LEARN_V2_ENABLED = 'true'
    m3Flags.enabled = true
  })

  afterEach(() => {
    if (prevLearnV2Enabled === undefined) delete process.env.LEARN_V2_ENABLED
    else process.env.LEARN_V2_ENABLED = prevLearnV2Enabled
    m3Flags.enabled = true
  })

  test('additive schema declares all 8 M3 tables, users.hasM3HarnessRecords, exact indexes, and zero v.any()', () => {
    expect(schema.tables.users.validator.fields.hasM3HarnessRecords).toBeDefined()

    const expectedIndexes: Record<string, Array<{ name: string, fields: string[] }>> = {
      learnM3HarnessPreferences: [
        { name: 'by_user', fields: ['userId'] },
      ],
      learnM3HarnessCredentials: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_user_provider_status', fields: ['userId', 'provider', 'status'] },
        { name: 'by_user_key_id', fields: ['userId', 'keyId'] },
      ],
      learnM3OAuthClients: [
        { name: 'by_client_id', fields: ['clientId'] },
      ],
      learnM3OAuthTransactions: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_state_digest', fields: ['stateDigest'] },
        { name: 'by_code_digest', fields: ['codeDigest'] },
        { name: 'by_expires_at', fields: ['expiresAt'] },
      ],
      learnM3OAuthGrants: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_grant_id', fields: ['grantId'] },
        { name: 'by_user_status', fields: ['userId', 'status'] },
        { name: 'by_expires_at', fields: ['expiresAt'] },
      ],
      learnM3OAuthTokens: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_token_digest', fields: ['tokenDigest'] },
        { name: 'by_grant_id', fields: ['grantId'] },
        { name: 'by_family_id', fields: ['familyId'] },
        { name: 'by_expires_at', fields: ['expiresAt'] },
      ],
      learnM3HarnessApprovals: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_approval_digest', fields: ['approvalDigest'] },
        { name: 'by_user_grant_kind', fields: ['userId', 'grantId', 'kind'] },
        { name: 'by_expires_at', fields: ['expiresAt'] },
      ],
      learnM3HarnessReceipts: [
        { name: 'by_user', fields: ['userId'] },
        { name: 'by_owner_grant_tool_key', fields: ['userId', 'grantId', 'tool', 'idempotencyKey'] },
        { name: 'by_expires_at', fields: ['expiresAt'] },
      ],
    }

    expect(Object.keys(expectedIndexes).sort()).toEqual([...LEARN_M3_HARNESS_COLLECTIONS].sort())

    for (const [tableName, indexes] of Object.entries(expectedIndexes)) {
      const tableDef = schema.tables[tableName as keyof typeof schema.tables]
      expect(tableDef, tableName).toBeDefined()
      expect(validatorContainsAny(tableDef.validator), `${tableName} must not use v.any()`).toBe(false)
      const declared = (tableDef as unknown as {
        indexes: Array<{ indexDescriptor: string, fields: string[] }>
      }).indexes.map(idx => ({ name: idx.indexDescriptor, fields: idx.fields }))
      expect(declared.sort((a, b) => a.name.localeCompare(b.name)), tableName).toEqual(
        [...indexes].sort((a, b) => a.name.localeCompare(b.name)),
      )
    }
  })

  test('[Pass 1 #1] disabled capability produces zero ordinary-path DB reads/writes and exact default-off flags', async () => {
    expect(m3Flags.actualHasM3).toBe(false)
    expect(m3Flags.actualHarnessPreferences).toBe(false)
    expect(m3Flags.actualRemoteMcp).toBe(false)
    expect(m3Flags.actualByokVault).toBe(false)

    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const credId = await t.run(async ctx => await ctx.db.insert('learnM3HarnessCredentials', {
      userId: userAId,
      keyId: 'off-mode-key-1',
      provider: 'openrouter',
      connectionSource: 'direct_api_key',
      status: 'active',
      envelopeVersion: 1,
      keyVersion: 'kv-01',
      ciphertext: 'synth-off-cipher',
      nonce: 'synth-off-nonce',
      aadDigest: 'synth-off-aad',
      maskedSuffix: '9999',
      generation: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    }))

    m3Flags.enabled = false
    const asA = t.withIdentity(USER_A)

    const disabledExpected = {
      enabled: false,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      reason: 'm3_harness_disabled',
    }

    const calls: Array<{ name: string, run: () => Promise<unknown> }> = [
      {
        name: 'learnM3HarnessFoundation.getHarnessPreferences',
        run: () => asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {}),
      },
      {
        name: 'learnM3HarnessFoundation.updateHarnessPreferences',
        run: () => asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
          activeLane: 'remote_mcp',
          strictZeroDataRetention: true,
          fallbackToOpenWeight: false,
        }),
      },
      {
        name: 'learnM3HarnessFoundation.listHarnessCredentialMetadata',
        run: () => asA.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {}),
      },
      {
        name: 'learnM3HarnessFoundation.getHarnessCredentialMetadata',
        run: () => asA.query(api.learnM3HarnessFoundation.getHarnessCredentialMetadata, { credentialId: credId }),
      },
    ]

    for (const call of calls) {
      const observed = await observeParityCase(
        t,
        ['users', ...LEARN_M3_HARNESS_COLLECTIONS],
        false,
        async () => {
          const result = await call.run()
          expect(result, call.name).toEqual(disabledExpected)
          return null
        },
      )
      expect(observed.cost.documents, `${call.name} documents`).toBe(0)
      expect(observed.cost.ranges, `${call.name} ranges`).toBe(0)
      expect(observed.cost.writes, `${call.name} writes`).toBe(0)
      expect(observed.cost.bytes, `${call.name} bytes`).toBe(0)
      expect(observed.cost.scheduled, `${call.name} scheduled`).toBe(0)
      expect(observed.documents, `${call.name} diffs`).toEqual([])
      expect(observed.jobs, `${call.name} jobs`).toEqual([])
    }

    // Confirm zero preference rows were written and hasM3HarnessRecords was untouched.
    const state = await t.run(async ctx => ({
      prefs: await ctx.db.query('learnM3HarnessPreferences').withIndex('by_user', q => q.eq('userId', userAId)).take(2),
      user: await ctx.db.get(userAId),
    }))
    expect(state.prefs).toHaveLength(0)
    expect(state.user?.hasM3HarnessRecords).toBeUndefined()
  })

  test('[Pass 1 #2] anonymous credential and preference operations are refused fail-closed', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const stored = await t.mutation(internal.learnM3HarnessFoundation.internalStoreEncryptedCredential, {
      userId: userAId,
      keyId: 'anon-test-key',
      provider: 'openrouter',
      connectionSource: 'openrouter_pkce',
      status: 'active',
      envelopeVersion: 1,
      keyVersion: 'kv-01',
      ciphertext: 'synth-anon-cipher',
      nonce: 'synth-anon-nonce',
      aadDigest: 'synth-anon-aad',
      maskedSuffix: '1234',
      generation: 1,
    })

    await expect(t.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})).rejects.toThrow('Learn V2 access denied')
    await expect(t.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'budds_bridge',
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })).rejects.toThrow('Learn V2 access denied')
    await expect(t.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})).rejects.toThrow('Learn V2 access denied')
    await expect(t.query(api.learnM3HarnessFoundation.getHarnessCredentialMetadata, {
      credentialId: stored.credentialId,
    })).rejects.toThrow('Learn V2 access denied')

    // Direct authority helper also fails closed with anonymous_caller.
    await expect(t.run(async (ctx) => {
      await assertNonTombstonedHarnessOwner(ctx, userAId)
    })).rejects.toThrowError(M3HarnessAuthorityError)
  })

  test('[Pass 1 #3] foreign-owner references disclose nothing and credential projections never expose secrets', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const updatedA = await asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'remote_mcp',
      strictZeroDataRetention: true,
      fallbackToOpenWeight: false,
    })
    expect(updatedA.enabled).toBe(true)

    const credA = await t.mutation(internal.learnM3HarnessFoundation.internalStoreEncryptedCredential, {
      userId: userAId,
      keyId: 'owner-a-key-01',
      provider: 'anthropic',
      connectionSource: 'direct_api_key',
      status: 'active',
      envelopeVersion: 1,
      keyVersion: 'kv-01',
      ciphertext: 'synth-secret-cipher-a',
      nonce: 'synth-secret-nonce-a',
      aadDigest: 'synth-secret-aad-a',
      maskedSuffix: '4321',
      generation: 1,
    })

    // Confirm metadata projection never returns ciphertext, nonce, or aadDigest.
    const serializedCredA = JSON.stringify(credA)
    expect(serializedCredA).not.toContain('ciphertext')
    expect(serializedCredA).not.toContain('nonce')
    expect(serializedCredA).not.toContain('aadDigest')
    expect(serializedCredA).not.toContain('synth-secret-cipher-a')

    // Create and immediately delete a credential ID to compare foreign-owner vs missing-ID denial identically.
    const deletedCredId = await t.run(async (ctx) => {
      const tempId = await ctx.db.insert('learnM3HarnessCredentials', {
        userId: userAId,
        keyId: 'temp-deleted-key',
        provider: 'openai',
        connectionSource: 'direct_api_key',
        status: 'revoked',
        envelopeVersion: 1,
        keyVersion: 'kv-01',
        ciphertext: 'synth-temp-cipher',
        nonce: 'synth-temp-nonce',
        aadDigest: 'synth-temp-aad',
        maskedSuffix: '0000',
        generation: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      await ctx.db.delete(tempId)
      return tempId
    })

    let foreignError: unknown
    try {
      await asB.query(api.learnM3HarnessFoundation.getHarnessCredentialMetadata, {
        credentialId: credA.credentialId,
      })
    }
    catch (err) {
      foreignError = err
    }

    let missingError: unknown
    try {
      await asB.query(api.learnM3HarnessFoundation.getHarnessCredentialMetadata, {
        credentialId: deletedCredId,
      })
    }
    catch (err) {
      missingError = err
    }

    expect(foreignError).toBeInstanceOf(Error)
    expect(missingError).toBeInstanceOf(Error)
    expect((foreignError as Error).message).toBe('Harness resource access denied')
    expect((missingError as Error).message).toBe('Harness resource access denied')
    expect((foreignError as Error).message).toBe((missingError as Error).message)

    // User B list/preferences queries see only User B's empty/default state.
    const listB = await asB.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})
    expect(listB).toEqual({
      enabled: true,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      credentials: [],
    })
    const prefsB = await asB.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})
    expect(prefsB).toEqual({
      enabled: true,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      preferences: {
        configured: false,
        activeLane: 'web_open_weight',
        strictZeroDataRetention: false,
        fallbackToOpenWeight: true,
        generation: 0,
        updatedAt: null,
      },
    })

    // User A reading own credential succeeds and still omits ciphertext/nonce/aadDigest.
    const ownCred = await asA.query(api.learnM3HarnessFoundation.getHarnessCredentialMetadata, {
      credentialId: credA.credentialId,
    })
    expect(ownCred.enabled).toBe(true)
    if (ownCred.enabled) {
      expect(ownCred.credential.keyId).toBe('owner-a-key-01')
      expect('ciphertext' in ownCred.credential).toBe(false)
      expect('nonce' in ownCred.credential).toBe(false)
      expect('aadDigest' in ownCred.credential).toBe(false)
    }

    // Direct owner assertion refuses foreign userId with identical non-disclosing denial.
    await expect(t.run(async (ctx) => {
      const authedCtx = {
        ...ctx,
        auth: { getUserIdentity: async () => USER_B },
      } as unknown as Parameters<typeof assertNonTombstonedHarnessOwner>[0]
      await assertNonTombstonedHarnessOwner(authedCtx, userAId)
    })).rejects.toThrow('Harness resource access denied')
  })

  test('[Pass 1 #4] tombstoned accounts (active or completed) cannot create or resume M3 harness records', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Seed an active deletion tombstone.
    const jobId = await t.run(async ctx => await ctx.db.insert('accountDeletionJobs', {
      userId: USER_A.tokenIdentifier,
      status: 'active',
      phase: 'messages',
      startedAt: BASE_TIME,
      updatedAt: BASE_TIME,
    }))

    for (const status of ['active', 'complete'] as const) {
      await t.run(async ctx => await ctx.db.patch(jobId, {
        status,
        phase: status === 'complete' ? 'complete' : 'messages',
      }))

      // Public entrypoints refuse tombstoned accounts.
      await expect(asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {})).rejects.toThrow('Learn V2 access denied')
      await expect(asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
        activeLane: 'remote_mcp',
        strictZeroDataRetention: true,
        fallbackToOpenWeight: true,
      })).rejects.toThrow('Learn V2 access denied')
      await expect(asA.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})).rejects.toThrow('Learn V2 access denied')

      // Internal entrypoints & owner marker helper refuse tombstoned accounts.
      await expect(t.query(internal.learnM3HarnessFoundation.internalGetOwnerPreferences, { userId: userAId }))
        .rejects.toThrow('Account deletion is active or completed')
      await expect(t.mutation(internal.learnM3HarnessFoundation.internalUpsertOwnerPreferences, {
        userId: userAId,
        activeLane: 'byok_openrouter',
        strictZeroDataRetention: false,
        fallbackToOpenWeight: true,
      })).rejects.toThrow('Account deletion is active or completed')
      await expect(t.mutation(internal.learnM3HarnessFoundation.internalStoreEncryptedCredential, {
        userId: userAId,
        keyId: `tombstone-key-${status}`,
        provider: 'openrouter',
        connectionSource: 'openrouter_pkce',
        status: 'active',
        envelopeVersion: 1,
        keyVersion: 'kv-01',
        ciphertext: 'synth-tomb-cipher',
        nonce: 'synth-tomb-nonce',
        aadDigest: 'synth-tomb-aad',
        maskedSuffix: '0001',
        generation: 1,
      })).rejects.toThrow('Account deletion is active or completed')
      await expect(t.run(async ctx => await markUserHasM3HarnessRecords(ctx, userAId)))
        .rejects.toThrow('Account deletion is active or completed')
    }

    // Confirm zero M3 rows were created for the tombstoned owner.
    const counts = await countOwnerM3Rows(t, userAId)
    expect(Object.values(counts).every(count => count === 0)).toBe(true)
  })

  test('[Pass 1 #5] first-write failures cannot leave unmarked records and successful writes stamp hasM3HarnessRecords atomically', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const asA = t.withIdentity(USER_A)
    const asNoRow = t.withIdentity(USER_NO_ROW)

    // 1. Missing owner row fails closed with zero records written.
    await expect(asNoRow.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'budds_bridge',
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })).rejects.toThrow('Learn V2 access denied')

    // 2. First-write generation mismatch fails closed: zero preference rows & hasM3HarnessRecords stays undefined.
    await expect(asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'remote_mcp',
      strictZeroDataRetention: true,
      fallbackToOpenWeight: false,
      expectedGeneration: 5,
    })).rejects.toThrow('Harness preferences generation mismatch')

    const afterMismatch = await t.run(async ctx => ({
      user: await ctx.db.get(userAId),
      prefs: await ctx.db.query('learnM3HarnessPreferences').withIndex('by_user', q => q.eq('userId', userAId)).take(2),
    }))
    expect(afterMismatch.user?.hasM3HarnessRecords).toBeUndefined()
    expect(afterMismatch.prefs).toHaveLength(0)

    // 3. Simulated mid-transaction abort after marking + inserting rolls back BOTH atomically.
    await expect(t.run(async (ctx) => {
      await markUserHasM3HarnessRecords(ctx, userAId)
      await ctx.db.insert('learnM3HarnessPreferences', {
        userId: userAId,
        activeLane: 'byok_openrouter',
        strictZeroDataRetention: true,
        fallbackToOpenWeight: true,
        generation: 1,
        updatedAt: BASE_TIME,
      })
      throw new Error('simulated_tx_abort')
    })).rejects.toThrow('simulated_tx_abort')

    const afterAbort = await t.run(async ctx => ({
      user: await ctx.db.get(userAId),
      prefs: await ctx.db.query('learnM3HarnessPreferences').withIndex('by_user', q => q.eq('userId', userAId)).take(2),
    }))
    expect(afterAbort.user?.hasM3HarnessRecords).toBeUndefined()
    expect(afterAbort.prefs).toHaveLength(0)

    // 4. Successful first write atomically stamps hasM3HarnessRecords === true and persists preference row.
    const saved = await asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'byok_openrouter',
      strictZeroDataRetention: true,
      fallbackToOpenWeight: true,
      expectedGeneration: 0,
    })
    expect(saved).toMatchObject({
      enabled: true,
      preferences: {
        configured: true,
        activeLane: 'byok_openrouter',
        strictZeroDataRetention: true,
        fallbackToOpenWeight: true,
        generation: 1,
      },
    })

    const afterCommit = await t.run(async ctx => ({
      user: await ctx.db.get(userAId),
      prefs: await ctx.db.query('learnM3HarnessPreferences').withIndex('by_user', q => q.eq('userId', userAId)).take(2),
    }))
    expect(afterCommit.user?.hasM3HarnessRecords).toBe(true)
    expect(afterCommit.prefs).toHaveLength(1)
  })

  test('[Pass 1 #6] dataExport.ts excludes all M3 tables and leaks zero credentials, ciphertexts, nonces, tokens, verifiers, approvals, or receipts', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    await seedAllSevenOwnerTables(t, userAId, 'expA', {
      credentials: 2,
      transactions: 2,
      grants: 2,
      tokens: 2,
      approvals: 2,
      receipts: 2,
    })
    await t.run(async ctx => await ctx.db.insert('learnM3OAuthClients', {
      clientId: 'client-expA',
      profile: 'claude',
      displayName: 'Claude M3 Test',
      allowedRedirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      allowedScopes: ['learn:read'],
      status: 'active',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    }))

    const asA = t.withIdentity(USER_A)
    const metadata = await asA.query(api.dataExport.getExportMetadata, {})
    const metadataJson = JSON.stringify(metadata)

    // None of the 8 M3 tables or secret sentinels appear in export metadata.
    for (const table of LEARN_M3_HARNESS_COLLECTIONS) {
      expect(metadataJson).not.toContain(table)
    }
    expect(metadataJson).not.toContain('hasM3HarnessRecords')

    const authorizationId = await authorizeExport(asA)

    // Attempting to request ANY of the 8 M3 tables via dataExport.getUserDataPage is rejected.
    for (const table of LEARN_M3_HARNESS_COLLECTIONS) {
      await expect(asA.query(api.dataExport.getUserDataPage, {
        collection: table as never,
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      })).rejects.toThrow()
    }

    // Export ordinary collections (e.g. folders, learnProfile) and verify zero M3 sentinel leaks.
    const ordinaryExports = await Promise.all([
      asA.query(api.dataExport.getUserDataPage, {
        collection: 'folders',
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      }),
      asA.query(api.dataExport.getUserDataPage, {
        collection: 'learnProfile',
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      }),
    ])

    const fullExportDump = JSON.stringify({ metadata, ordinaryExports })
    for (const forbiddenSentinel of [
      'synth-cipher-expA',
      'synth-nonce-expA',
      'synth-aad-expA',
      'synth-state-expA',
      'synth-code-expA',
      'synth-verifier-expA',
      'synth-vnonce-expA',
      'synth-sbind-expA',
      'synth-tokdigest-expA',
      'synth-approval-expA',
      'synth-payload-expA',
      'synth-req-expA',
      'synth-receipt-expA',
      'client-expA',
      'grant-expA',
    ]) {
      expect(fullExportDump).not.toContain(forbiddenSentinel)
    }
  })

  test('[Pass 1 #7] multi-page accountDeletion survives interruption and drains all 7 owner M3 tables even after capability rollback to false', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const userBId = await seedUser(t, USER_B)

    // Seed 21 rows across all 7 user-owned M3 tables for User A (> 2 full 8-row deletion batches).
    await seedAllSevenOwnerTables(t, userAId, 'delA', {
      credentials: 3,
      transactions: 3,
      grants: 3,
      tokens: 4,
      approvals: 3,
      receipts: 4,
    })
    // Seed User B rows to prove strict per-owner isolation during deletion.
    await seedAllSevenOwnerTables(t, userBId, 'keepB', {
      credentials: 1,
      transactions: 1,
      grants: 1,
      tokens: 1,
      approvals: 1,
      receipts: 1,
    })
    // Seed global OAuth client registry row (must survive single-user deletion).
    const clientRowId = await t.run(async ctx => await ctx.db.insert('learnM3OAuthClients', {
      clientId: 'global-client-keep',
      profile: 'chatgpt',
      displayName: 'ChatGPT M3',
      allowedRedirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      allowedScopes: ['learn:read'],
      status: 'active',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    }))

    // Roll back all M3 capability flags to FALSE before deletion starts!
    m3Flags.enabled = false

    // Start deletion directly in the `user` phase (where deleteUserRow drains owner markers).
    await t.run(async ctx => await ctx.db.insert('accountDeletionJobs', {
      userId: USER_A.tokenIdentifier,
      status: 'active',
      phase: 'user',
      startedAt: BASE_TIME,
      updatedAt: BASE_TIME,
    }))

    // Batch 1: drains first 8 M3 rows, MUST NOT clear hasM3HarnessRecords or delete userRow yet.
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: USER_A.tokenIdentifier })
    const afterBatch1Counts = await countOwnerM3Rows(t, userAId)
    const afterBatch1Total = Object.values(afterBatch1Counts).reduce((sum, n) => sum + n, 0)
    const afterBatch1User = await t.run(async ctx => await ctx.db.get(userAId))
    const afterBatch1Phase = (await t.query(internal.accountDeletion.getDeletionTombstone, { userId: USER_A.tokenIdentifier }))?.phase

    expect(afterBatch1Total).toBe(13) // 21 seeded - 8 drained in batch 1
    expect(afterBatch1User).not.toBeNull()
    expect(afterBatch1User?.hasM3HarnessRecords).toBe(true)
    expect(afterBatch1Phase).toBe('user')

    // Simulated interruption here — resume page-by-page across remaining batches until waitingExternal/complete!
    let batchesAfterInterruption = 0
    while (batchesAfterInterruption < 20) {
      batchesAfterInterruption += 1
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: USER_A.tokenIdentifier })
      const phase = (await t.query(internal.accountDeletion.getDeletionTombstone, { userId: USER_A.tokenIdentifier }))?.phase
      if (phase === 'waitingExternal' || phase === 'complete') break
    }

    // All 7 user-owned M3 tables for User A are completely empty, and User A row is removed.
    const finalCountsA = await countOwnerM3Rows(t, userAId)
    expect(Object.values(finalCountsA).every(count => count === 0)).toBe(true)
    const finalUserA = await t.run(async ctx => await ctx.db.get(userAId))
    expect(finalUserA).toBeNull()

    // User B's M3 rows and marker + global OAuth client registry are 100% untouched.
    const finalCountsB = await countOwnerM3Rows(t, userBId)
    expect(Object.values(finalCountsB).reduce((sum, n) => sum + n, 0)).toBe(7)
    const finalUserB = await t.run(async ctx => await ctx.db.get(userBId))
    expect(finalUserB?.hasM3HarnessRecords).toBe(true)
    expect(await t.run(async ctx => await ctx.db.get(clientRowId))).not.toBeNull()

    // Also verify standalone internalDrainOwnerM3HarnessBatch clears hasM3HarnessRecords ONLY once all 7 tables are empty.
    const bBatch1 = await t.mutation(internal.learnM3HarnessFoundation.internalDrainOwnerM3HarnessBatch, {
      userId: userBId,
      batchSize: 4,
    })
    expect(bBatch1).toEqual({ deleted: 4, hasMore: true })
    expect((await t.run(async ctx => await ctx.db.get(userBId)))?.hasM3HarnessRecords).toBe(true)

    const bBatch2 = await t.mutation(internal.learnM3HarnessFoundation.internalDrainOwnerM3HarnessBatch, {
      userId: userBId,
      batchSize: 4,
    })
    expect(bBatch2).toEqual({ deleted: 3, hasMore: false })
    expect((await t.run(async ctx => await ctx.db.get(userBId)))?.hasM3HarnessRecords).toBeUndefined()
    const bAfterDrain = await countOwnerM3Rows(t, userBId)
    expect(Object.values(bAfterDrain).every(count => count === 0)).toBe(true)
  })

  test('[Pass 1 #8] duplicate authority records and bounded-query overflow (LIMIT + 1) both fail closed cleanly', async () => {
    const t = convexTest(schema, modules)
    const userAId = await seedUser(t, USER_A)
    const userBId = await seedUser(t, USER_B)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    // 1. Duplicate authority records (2 rows in learnM3HarnessPreferences for User A) fail closed everywhere.
    await t.run(async (ctx) => {
      await ctx.db.patch(userAId, { hasM3HarnessRecords: true })
      await ctx.db.insert('learnM3HarnessPreferences', {
        userId: userAId,
        activeLane: 'web_open_weight',
        strictZeroDataRetention: false,
        fallbackToOpenWeight: true,
        generation: 1,
        updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnM3HarnessPreferences', {
        userId: userAId,
        activeLane: 'remote_mcp',
        strictZeroDataRetention: true,
        fallbackToOpenWeight: false,
        generation: 2,
        updatedAt: BASE_TIME + 1,
      })
    })

    await expect(asA.query(api.learnM3HarnessFoundation.getHarnessPreferences, {}))
      .rejects.toThrow('Duplicate harness preference authority records detected')
    await expect(asA.mutation(api.learnM3HarnessFoundation.updateHarnessPreferences, {
      activeLane: 'budds_bridge',
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })).rejects.toThrow('Duplicate harness preference authority records detected')
    await expect(t.query(internal.learnM3HarnessFoundation.internalGetOwnerPreferences, { userId: userAId }))
      .rejects.toThrow('Duplicate harness preference authority records detected')
    await expect(t.mutation(internal.learnM3HarnessFoundation.internalUpsertOwnerPreferences, {
      userId: userAId,
      activeLane: 'budds_bridge',
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })).rejects.toThrow('Duplicate harness preference authority records detected')

    // 2. Bounded-query overflow (LIMIT + 1 rows in learnM3HarnessCredentials for User B) fails closed cleanly.
    const cap = M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials
    await t.run(async (ctx) => {
      await ctx.db.patch(userBId, { hasM3HarnessRecords: true })
      for (let i = 0; i < cap; i++) {
        await ctx.db.insert('learnM3HarnessCredentials', {
          userId: userBId,
          keyId: `cap-key-${i}`,
          provider: 'openrouter',
          connectionSource: 'direct_api_key',
          status: 'active',
          envelopeVersion: 1,
          keyVersion: 'kv-01',
          ciphertext: `synth-cap-cipher-${i}`,
          nonce: `synth-cap-nonce-${i}`,
          aadDigest: `synth-cap-aad-${i}`,
          maskedSuffix: `10${String(i).padStart(2, '0')}`,
          generation: i + 1,
          createdAt: BASE_TIME + i,
          updatedAt: BASE_TIME + i,
        })
      }
    })

    // At exact cap (16), list succeeds and storing a 17th via internal mutation is refused fail-closed.
    const atCapList = await asB.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {})
    expect(atCapList.enabled).toBe(true)
    if (atCapList.enabled) {
      expect(atCapList.credentials).toHaveLength(cap)
    }
    await expect(t.mutation(internal.learnM3HarnessFoundation.internalStoreEncryptedCredential, {
      userId: userBId,
      keyId: 'cap-key-overflow-write',
      provider: 'openrouter',
      connectionSource: 'direct_api_key',
      status: 'active',
      envelopeVersion: 1,
      keyVersion: 'kv-01',
      ciphertext: 'synth-overflow-cipher',
      nonce: 'synth-overflow-nonce',
      aadDigest: 'synth-overflow-aad',
      maskedSuffix: '9999',
      generation: cap + 1,
    })).rejects.toThrow('bounded_query_overflow')

    // Smaller explicit limit on internalListOwnerCredentialMetadata also fails closed on overflow.
    await expect(t.query(internal.learnM3HarnessFoundation.internalListOwnerCredentialMetadata, {
      userId: userBId,
      limit: 2,
    })).rejects.toThrow('bounded_query_overflow')

    // Seed row LIMIT + 1 directly and verify public + internal queries fail closed with bounded_query_overflow.
    await t.run(async (ctx) => {
      await ctx.db.insert('learnM3HarnessCredentials', {
        userId: userBId,
        keyId: `cap-key-${cap}`,
        provider: 'openrouter',
        connectionSource: 'direct_api_key',
        status: 'active',
        envelopeVersion: 1,
        keyVersion: 'kv-01',
        ciphertext: 'synth-cap-cipher-overflow',
        nonce: 'synth-cap-nonce-overflow',
        aadDigest: 'synth-cap-aad-overflow',
        maskedSuffix: '8888',
        generation: cap + 1,
        createdAt: BASE_TIME + cap,
        updatedAt: BASE_TIME + cap,
      })
    })

    await expect(asB.query(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, {}))
      .rejects.toThrow('bounded_query_overflow')
    await expect(t.query(internal.learnM3HarnessFoundation.internalListOwnerCredentialMetadata, {
      userId: userBId,
    })).rejects.toThrow('bounded_query_overflow')
  })
})
