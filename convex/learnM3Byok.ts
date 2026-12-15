import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { hasLearnV2Access, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import {
  assertInternalNonTombstonedHarnessOwner,
  assertNonTombstonedHarnessOwner,
  assertOwnedM3Record,
  M3_HARNESS_BOUNDED_LIMITS,
  M3HarnessAuthorityError,
  m3CredentialConnectionSourceValidator,
  m3CredentialProviderValidator,
  m3HarnessLaneValidator,
  markUserHasM3HarnessRecords,
  projectHarnessCredentialMetadataDto,
  projectHarnessPreferencesDto,
  readBoundedRows,
  readUniqueOwnerPreferenceRow,
} from './learnM3HarnessFoundation'
import {
  isLearnM3ByokVaultEnabled,
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { evaluateAuthoritativeHarnessLaneInTx } from './learnM3Billing'
import {
  BYOK_ENVELOPE_VERSION,
  timingSafeEqualHex,
  type ByokProvider,
} from '../shared/learn-m3-byok-crypto'
import {
  BYOK_CIPHERTEXT_BASE64URL_RE,
  BYOK_HEX_64_LOWER_RE,
  BYOK_KEY_ID_LOOKUP_RE,
  BYOK_KEY_VERSION_STRING_RE,
  BYOK_MASKED_SUFFIX_RE,
  BYOK_NONCE_BASE64URL_RE,
  BYOK_PKCE_CHALLENGE_RE,
  M3_BYOK_PKCE_MAX_TTL_MS,
  M3_BYOK_PKCE_MIN_TTL_MS,
  M3_BYOK_PROVIDER_PRIORITY,
  M3_BYOK_REDACTED_PLACEHOLDER,
} from '../shared/learn-m3-byok-vault'
import { isSafeHarnessText } from '../shared/learn-m3-harness-mcp'

const INVALID_PKCE_STATE_MESSAGE = 'OpenRouter authorization state is invalid or expired'
const NON_DISCLOSING_DENIAL_MESSAGE = 'Harness resource access denied'

function byokVaultDisabledResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_byok_vault_disabled' as const,
  }
}

function assertNonNegativeSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new M3HarnessAuthorityError('invalid_input', `${label} must be a non-negative integer`)
  }
  return value
}

function assertRegexMatch(value: string, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new M3HarnessAuthorityError('invalid_input', `Invalid ${label}`)
  }
  return value
}

function assertSafeRedirectUri(value: string): string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > 256
    || !isSafeHarnessText(value)
    || value.includes('..')
    || value.includes('\\')
    || value.includes('?')
    || value.includes('#')
  ) {
    throw new M3HarnessAuthorityError('invalid_input', 'Invalid redirectUri')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  }
  catch {
    throw new M3HarnessAuthorityError('invalid_input', 'Invalid redirectUri')
  }
  const isLoopbackHttp = parsed.protocol === 'http:'
    && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  if (
    (parsed.protocol !== 'https:' && !isLoopbackHttp)
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== ''
  ) {
    throw new M3HarnessAuthorityError('invalid_input', 'Invalid redirectUri')
  }
  return value
}

async function readOwnerCredentialsBounded(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'learnM3HarnessCredentials'>[]> {
  return await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3HarnessCredentials')
      .withIndex('by_user', q => q.eq('userId', userId))
      .take(takeCount),
    M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials,
    'learnM3HarnessCredentials',
  )
}

function summarizeActiveProviders(rows: readonly Doc<'learnM3HarnessCredentials'>[]): ByokProvider[] {
  const activeSet = new Set<ByokProvider>()
  for (const row of rows) {
    if (row.status === 'active') {
      activeSet.add(row.provider)
    }
  }
  return [...activeSet].sort()
}

/**
 * Shared atomic fail-closed credential revocation used by BOTH public
 * `revokeByokCredential` and internal `internalRevokeByokCredential`.
 *
 * Scrubs `ciphertext`, `nonce`, and `aadDigest` to non-decryptable redacted
 * placeholders (`'revoked'`), bumps credential `generation`, and atomically
 * resets `activeLane` to `'web_open_weight'` if no active BYOK credentials
 * remain while `activeLane === 'byok_openrouter'`.
 */
async function revokeOwnerByokCredentialsAtomic(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  input: {
    readonly keyId?: string
    readonly provider?: ByokProvider
  },
) {
  const now = Date.now()
  const allOwnerRows = await readOwnerCredentialsBounded(ctx, ownerId)

  let targets: Doc<'learnM3HarnessCredentials'>[] = []
  if (input.keyId !== undefined) {
    const keyRows = await ctx.db
      .query('learnM3HarnessCredentials')
      .withIndex('by_user_key_id', q => q.eq('userId', ownerId).eq('keyId', input.keyId!))
      .take(2)
    if (keyRows.length > 1) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'Duplicate credential key authority records detected',
      )
    }
    const targetRow = assertOwnedM3Record(ownerId, keyRows[0])
    if (input.provider !== undefined && targetRow.provider !== input.provider) {
      throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
    }
    targets = [targetRow]
  }
  else if (input.provider !== undefined) {
    targets = allOwnerRows.filter(row => row.provider === input.provider && row.status !== 'revoked')
  }

  let didWrite = false
  let revokedCount = 0
  const revokedIds = new Set<Id<'learnM3HarnessCredentials'>>()
  const updatedRowById = new Map<Id<'learnM3HarnessCredentials'>, Doc<'learnM3HarnessCredentials'>>()

  for (const row of allOwnerRows) {
    updatedRowById.set(row._id, row)
  }

  for (const target of targets) {
    const needsScrub = target.ciphertext !== M3_BYOK_REDACTED_PLACEHOLDER
      || target.nonce !== M3_BYOK_REDACTED_PLACEHOLDER
      || target.aadDigest !== M3_BYOK_REDACTED_PLACEHOLDER
    const needsRevoke = target.status !== 'revoked'

    if (needsRevoke || needsScrub) {
      if (!didWrite) {
        await markUserHasM3HarnessRecords(ctx, ownerId)
        didWrite = true
      }
      const nextGeneration = needsRevoke ? target.generation + 1 : target.generation
      const nextRevokedAt = target.revokedAt ?? now
      await ctx.db.patch(target._id, {
        status: 'revoked',
        revokedAt: nextRevokedAt,
        updatedAt: now,
        generation: nextGeneration,
        ciphertext: M3_BYOK_REDACTED_PLACEHOLDER,
        nonce: M3_BYOK_REDACTED_PLACEHOLDER,
        aadDigest: M3_BYOK_REDACTED_PLACEHOLDER,
      })
      const reloaded = (await ctx.db.get(target._id))!
      updatedRowById.set(target._id, reloaded)
      if (needsRevoke) {
        revokedCount += 1
      }
    }
    revokedIds.add(target._id)
  }

  const postRows = [...updatedRowById.values()]
  const activeProviders = summarizeActiveProviders(postRows)
  const hasActiveByokCredential = activeProviders.length > 0

  let prefRow = await readUniqueOwnerPreferenceRow(ctx, ownerId)
  let laneResetToOpenWeight = false
  if (!hasActiveByokCredential && prefRow && prefRow.activeLane === 'byok_openrouter') {
    if (!didWrite) {
      await markUserHasM3HarnessRecords(ctx, ownerId)
    }
    await ctx.db.patch(prefRow._id, {
      activeLane: 'web_open_weight',
      generation: prefRow.generation + 1,
      updatedAt: now,
    })
    prefRow = (await ctx.db.get(prefRow._id))!
    laneResetToOpenWeight = true
  }

  const revokedCredentials = [...revokedIds]
    .map(id => updatedRowById.get(id)!)
    .map(projectHarnessCredentialMetadataDto)

  return {
    enabled: true as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    revokedCount,
    revokedCredentials,
    preferences: projectHarnessPreferencesDto(prefRow),
    hasActiveByokCredential,
    activeProviders,
    laneResetToOpenWeight,
  }
}

/**
 * Bounded pruning of expired or terminal OpenRouter PKCE transactions for an
 * owner BEFORE enforcing `maxOwnerTransactions`. Unexpired `pending` rows are
 * never pruned.
 */
async function pruneOwnerOpenRouterPkceTransactions(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  now: number,
): Promise<Doc<'learnM3OAuthTransactions'>[]> {
  const rows = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_user', q => q.eq('userId', ownerId))
      .take(takeCount),
    M3_HARNESS_BOUNDED_LIMITS.maxOwnerTransactions,
    'learnM3OAuthTransactions',
  )

  const remaining: Doc<'learnM3OAuthTransactions'>[] = []
  for (const tx of rows) {
    if (tx.expiresAt <= now || tx.status === 'expired') {
      await ctx.db.delete(tx._id)
    }
    else {
      remaining.push(tx)
    }
  }

  if (remaining.length >= M3_HARNESS_BOUNDED_LIMITS.maxOwnerTransactions) {
    const oldestTerminal = remaining
      .filter(tx => tx.kind === 'openrouter_pkce' && (tx.status === 'consumed' || tx.status === 'cancelled'))
      .sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime)
    const overflowCount = remaining.length - (M3_HARNESS_BOUNDED_LIMITS.maxOwnerTransactions - 1)
    const deletedIds = new Set<Id<'learnM3OAuthTransactions'>>()
    for (let i = 0; i < Math.min(overflowCount, oldestTerminal.length); i++) {
      const victim = oldestTerminal[i]!
      await ctx.db.delete(victim._id)
      deletedIds.add(victim._id)
    }
    if (deletedIds.size > 0) {
      return remaining.filter(tx => !deletedIds.has(tx._id))
    }
  }

  return remaining
}

// ============================================================================
// Public Authenticated BYOK Vault Entrypoints (ZERO Plaintext / Ciphertext)
// ============================================================================

export const getByokVaultSummary = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const prefRow = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const credentialRows = await readOwnerCredentialsBounded(ctx, owner._id)
    const activeProviders = summarizeActiveProviders(credentialRows)
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      preferences: projectHarnessPreferencesDto(prefRow),
      credentials: credentialRows.map(projectHarnessCredentialMetadataDto),
      hasActiveByokCredential: activeProviders.length > 0,
      activeProviders,
    }
  },
})

/**
 * Authoritative actor resolver for Nitro BYOK server routes.
 * Derives `ownerUserId` EXCLUSIVELY from the verified user Convex JWT,
 * Learn V2 entitlement, and non-tombstoned user authority — NEVER from
 * request bodies or query parameters.
 */
export const resolveAuthenticatedByokActor = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      userId: owner._id,
    }
  },
})

export const updateByokPreferences = mutation({
  args: {
    activeLane: v.optional(m3HarnessLaneValidator),
    strictZeroDataRetention: v.optional(v.boolean()),
    fallbackToOpenWeight: v.optional(v.boolean()),
    expectedGeneration: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    if (
      args.activeLane === undefined
      && args.strictZeroDataRetention === undefined
      && args.fallbackToOpenWeight === undefined
    ) {
      throw new M3HarnessAuthorityError(
        'invalid_input',
        'At least one preference field must be provided',
      )
    }
    if (args.expectedGeneration !== undefined) {
      assertNonNegativeSafeInteger(args.expectedGeneration, 'expectedGeneration')
    }

    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const existing = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const currentGeneration = existing?.generation ?? 0
    if (args.expectedGeneration !== undefined && args.expectedGeneration !== currentGeneration) {
      throw new M3HarnessAuthorityError('generation_conflict', 'BYOK preferences generation mismatch')
    }

    const nextActiveLane = args.activeLane ?? existing?.activeLane ?? 'web_open_weight'
    const nextStrictZeroDataRetention = args.strictZeroDataRetention ?? existing?.strictZeroDataRetention ?? false
    const nextFallbackToOpenWeight = args.fallbackToOpenWeight ?? existing?.fallbackToOpenWeight ?? true

    if (nextActiveLane !== 'web_open_weight' && isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, nextActiveLane)
      if (!laneCheck.allowed) {
        throw new M3HarnessAuthorityError(
          'resource_access_denied',
          `Harness Pro or Studio subscription is required for the ${nextActiveLane} lane`,
        )
      }
    }

    if (nextActiveLane === 'byok_openrouter') {
      const credentialRows = await readOwnerCredentialsBounded(ctx, owner._id)
      const activeProviders = summarizeActiveProviders(credentialRows)
      if (activeProviders.length === 0) {
        throw new M3HarnessAuthorityError(
          'invalid_input',
          'Cannot activate byok_openrouter lane without an active BYOK credential',
        )
      }
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const now = Date.now()
    const nextGeneration = currentGeneration + 1
    let savedId: Id<'learnM3HarnessPreferences'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        activeLane: nextActiveLane,
        strictZeroDataRetention: nextStrictZeroDataRetention,
        fallbackToOpenWeight: nextFallbackToOpenWeight,
        generation: nextGeneration,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnM3HarnessPreferences', {
        userId: owner._id,
        activeLane: nextActiveLane,
        strictZeroDataRetention: nextStrictZeroDataRetention,
        fallbackToOpenWeight: nextFallbackToOpenWeight,
        generation: nextGeneration,
        updatedAt: now,
      })
    }

    const saved = (await ctx.db.get(savedId))!
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      preferences: projectHarnessPreferencesDto(saved),
    }
  },
})

export const revokeByokCredential = mutation({
  args: {
    keyId: v.optional(v.string()),
    provider: v.optional(m3CredentialProviderValidator),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    if (args.keyId === undefined && args.provider === undefined) {
      throw new M3HarnessAuthorityError(
        'invalid_input',
        'Either keyId or provider is required to revoke a BYOK credential',
      )
    }
    const keyId = args.keyId !== undefined
      ? assertRegexMatch(args.keyId, BYOK_KEY_ID_LOOKUP_RE, 'keyId')
      : undefined

    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    return await revokeOwnerByokCredentialsAtomic(ctx, owner._id, {
      ...(keyId !== undefined ? { keyId } : {}),
      ...(args.provider !== undefined ? { provider: args.provider } : {}),
    })
  },
})

// ============================================================================
// Internal Server-Bridge BYOK Vault Functions (NEVER Exposed on `api.*`)
// ============================================================================

export const internalUpsertEncryptedByokCredential = internalMutation({
  args: {
    userId: v.id('users'),
    keyId: v.string(),
    provider: m3CredentialProviderValidator,
    connectionSource: m3CredentialConnectionSourceValidator,
    envelopeVersion: v.number(),
    keyVersion: v.string(),
    ciphertext: v.string(),
    nonce: v.string(),
    aadDigest: v.string(),
    maskedSuffix: v.string(),
    activateLane: v.optional(v.boolean()),
    strictZeroDataRetention: v.optional(v.boolean()),
    fallbackToOpenWeight: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    if (args.envelopeVersion !== BYOK_ENVELOPE_VERSION) {
      throw new M3HarnessAuthorityError('invalid_input', 'Unsupported BYOK envelopeVersion')
    }
    const keyId = assertRegexMatch(args.keyId, BYOK_KEY_ID_LOOKUP_RE, 'keyId')
    if (keyId.startsWith('byok_dk_') && args.connectionSource !== 'direct_api_key') {
      throw new M3HarnessAuthorityError('invalid_input', 'keyId source prefix mismatch')
    }
    if (keyId.startsWith('byok_or_') && args.connectionSource !== 'openrouter_pkce') {
      throw new M3HarnessAuthorityError('invalid_input', 'keyId source prefix mismatch')
    }
    if (args.connectionSource === 'openrouter_pkce' && args.provider !== 'openrouter') {
      throw new M3HarnessAuthorityError(
        'invalid_input',
        'openrouter_pkce connectionSource requires provider "openrouter"',
      )
    }
    const keyVersion = assertRegexMatch(args.keyVersion, BYOK_KEY_VERSION_STRING_RE, 'keyVersion')
    const ciphertext = assertRegexMatch(args.ciphertext, BYOK_CIPHERTEXT_BASE64URL_RE, 'ciphertext')
    const nonce = assertRegexMatch(args.nonce, BYOK_NONCE_BASE64URL_RE, 'nonce')
    const aadDigest = assertRegexMatch(args.aadDigest, BYOK_HEX_64_LOWER_RE, 'aadDigest')
    const maskedSuffix = assertRegexMatch(args.maskedSuffix, BYOK_MASKED_SUFFIX_RE, 'maskedSuffix')

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      throw new M3HarnessAuthorityError('resource_access_denied', 'Learn V2 access denied')
    }
    if (args.activateLane === true && isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, 'byok_openrouter')
      if (!laneCheck.allowed) {
        throw new M3HarnessAuthorityError(
          'resource_access_denied',
          'Harness Pro or Studio subscription is required for the byok_openrouter lane',
        )
      }
    }

    const existingSameKey = await ctx.db
      .query('learnM3HarnessCredentials')
      .withIndex('by_user_key_id', q => q.eq('userId', owner._id).eq('keyId', keyId))
      .take(2)
    if (existingSameKey.length > 0) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'Credential keyId already exists for owner',
      )
    }

    const existingRows = await readOwnerCredentialsBounded(ctx, owner._id)
    const now = Date.now()

    let nextGeneration = 1
    let rotatedCount = 0
    const revokedPool: Doc<'learnM3HarnessCredentials'>[] = []

    for (const row of existingRows) {
      if (row.provider === args.provider) {
        if (row.status !== 'revoked') {
          const bumpedGen = row.generation + 1
          await ctx.db.patch(row._id, {
            status: 'revoked',
            revokedAt: now,
            updatedAt: now,
            generation: bumpedGen,
            ciphertext: M3_BYOK_REDACTED_PLACEHOLDER,
            nonce: M3_BYOK_REDACTED_PLACEHOLDER,
            aadDigest: M3_BYOK_REDACTED_PLACEHOLDER,
          })
          rotatedCount += 1
          nextGeneration = Math.max(nextGeneration, bumpedGen + 1)
          revokedPool.push({
            ...row,
            status: 'revoked',
            revokedAt: now,
            updatedAt: now,
            generation: bumpedGen,
          })
        }
        else {
          nextGeneration = Math.max(nextGeneration, row.generation + 1)
          revokedPool.push(row)
        }
      }
      else if (row.status === 'revoked') {
        revokedPool.push(row)
      }
    }

    // Reclaim oldest revoked rows ONLY when at the owner credential cap so
    // repeated key rotations succeed cleanly without ever evicting active keys.
    let currentRowCount = existingRows.length
    if (currentRowCount >= M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials) {
      const oldestRevoked = [...revokedPool].sort((a, b) =>
        (a.revokedAt ?? a.updatedAt) - (b.revokedAt ?? b.updatedAt)
        || a.createdAt - b.createdAt
        || a._creationTime - b._creationTime,
      )
      const slotsNeeded = currentRowCount - (M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials - 1)
      for (let i = 0; i < Math.min(slotsNeeded, oldestRevoked.length); i++) {
        await ctx.db.delete(oldestRevoked[i]!._id)
        currentRowCount -= 1
      }
      if (currentRowCount >= M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials) {
        throw new M3HarnessAuthorityError(
          'bounded_query_overflow',
          `bounded_query_overflow: learnM3HarnessCredentials reached limit ${M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials}`,
        )
      }
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const savedId = await ctx.db.insert('learnM3HarnessCredentials', {
      userId: owner._id,
      keyId,
      provider: args.provider,
      connectionSource: args.connectionSource,
      status: 'active',
      envelopeVersion: args.envelopeVersion,
      keyVersion,
      ciphertext,
      nonce,
      aadDigest,
      maskedSuffix,
      generation: nextGeneration,
      createdAt: now,
      updatedAt: now,
    })
    const saved = (await ctx.db.get(savedId))!

    let prefRow = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    if (
      args.activateLane !== undefined
      || args.strictZeroDataRetention !== undefined
      || args.fallbackToOpenWeight !== undefined
    ) {
      const nextActiveLane = args.activateLane === true
        ? 'byok_openrouter' as const
        : args.activateLane === false
          ? 'web_open_weight' as const
          : (prefRow?.activeLane ?? 'web_open_weight')
      const nextStrictZdr = args.strictZeroDataRetention ?? prefRow?.strictZeroDataRetention ?? false
      const nextFallback = args.fallbackToOpenWeight ?? prefRow?.fallbackToOpenWeight ?? true
      const nextPrefGen = (prefRow?.generation ?? 0) + 1
      if (prefRow) {
        await ctx.db.patch(prefRow._id, {
          activeLane: nextActiveLane,
          strictZeroDataRetention: nextStrictZdr,
          fallbackToOpenWeight: nextFallback,
          generation: nextPrefGen,
          updatedAt: now,
        })
        prefRow = (await ctx.db.get(prefRow._id))!
      }
      else {
        const prefId = await ctx.db.insert('learnM3HarnessPreferences', {
          userId: owner._id,
          activeLane: nextActiveLane,
          strictZeroDataRetention: nextStrictZdr,
          fallbackToOpenWeight: nextFallback,
          generation: nextPrefGen,
          updatedAt: now,
        })
        prefRow = (await ctx.db.get(prefId))!
      }
    }

    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      credential: projectHarnessCredentialMetadataDto(saved),
      rotatedCount,
      preferences: projectHarnessPreferencesDto(prefRow),
    }
  },
})

export const internalReadActiveByokEnvelope = internalQuery({
  args: {
    userId: v.id('users'),
    provider: v.optional(m3CredentialProviderValidator),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      return {
        enabled: true as const,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        eligible: false as const,
        reason: 'access_denied' as const,
      }
    }

    const prefRow = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const preferences = projectHarnessPreferencesDto(prefRow)

    if (isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, 'byok_openrouter')
      if (!laneCheck.allowed) {
        return {
          enabled: true as const,
          policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
          eligible: false as const,
          reason: 'entitlement_required' as const,
          preferences,
        }
      }
    }

    let activeRow: Doc<'learnM3HarnessCredentials'> | null = null
    if (args.provider !== undefined) {
      const rows = await ctx.db
        .query('learnM3HarnessCredentials')
        .withIndex('by_user_provider_status', q =>
          q.eq('userId', owner._id).eq('provider', args.provider!).eq('status', 'active'),
        )
        .take(2)
      if (rows.length > 1) {
        throw new M3HarnessAuthorityError(
          'duplicate_authority_record',
          'Duplicate active BYOK credentials detected for provider',
        )
      }
      activeRow = rows[0] ?? null
    }
    else {
      const ownerRows = await readOwnerCredentialsBounded(ctx, owner._id)
      const activeByProvider = new Map<ByokProvider, Doc<'learnM3HarnessCredentials'>>()
      for (const row of ownerRows) {
        if (row.status !== 'active') continue
        if (activeByProvider.has(row.provider)) {
          throw new M3HarnessAuthorityError(
            'duplicate_authority_record',
            'Duplicate active BYOK credentials detected for provider',
          )
        }
        activeByProvider.set(row.provider, row)
      }
      for (const candidateProvider of M3_BYOK_PROVIDER_PRIORITY) {
        const candidate = activeByProvider.get(candidateProvider)
        if (candidate) {
          activeRow = candidate
          break
        }
      }
    }

    if (!activeRow || activeRow.status !== 'active') {
      return {
        enabled: true as const,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        eligible: false as const,
        reason: 'no_active_credential' as const,
        preferences,
      }
    }

    const ownedRow = assertOwnedM3Record(owner._id, activeRow)
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      eligible: true as const,
      preferences,
      envelope: {
        keyId: ownedRow.keyId,
        provider: ownedRow.provider,
        connectionSource: ownedRow.connectionSource,
        envelopeVersion: ownedRow.envelopeVersion,
        keyVersion: ownedRow.keyVersion,
        ciphertext: ownedRow.ciphertext,
        nonce: ownedRow.nonce,
        aadDigest: ownedRow.aadDigest,
        generation: ownedRow.generation,
        maskedSuffix: ownedRow.maskedSuffix,
      },
    }
  },
})

export const internalCreateOpenRouterPkceTransaction = internalMutation({
  args: {
    userId: v.id('users'),
    stateDigest: v.string(),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    encryptedVerifier: v.string(),
    verifierNonce: v.string(),
    verifierKeyVersion: v.string(),
    sessionBindingDigest: v.string(),
    ttlMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    const stateDigest = assertRegexMatch(args.stateDigest, BYOK_HEX_64_LOWER_RE, 'stateDigest')
    const redirectUri = assertSafeRedirectUri(args.redirectUri)
    const codeChallenge = assertRegexMatch(args.codeChallenge, BYOK_PKCE_CHALLENGE_RE, 'codeChallenge')
    const encryptedVerifier = assertRegexMatch(args.encryptedVerifier, BYOK_CIPHERTEXT_BASE64URL_RE, 'encryptedVerifier')
    const verifierNonce = assertRegexMatch(args.verifierNonce, BYOK_NONCE_BASE64URL_RE, 'verifierNonce')
    const verifierKeyVersion = assertRegexMatch(args.verifierKeyVersion, BYOK_KEY_VERSION_STRING_RE, 'verifierKeyVersion')
    const sessionBindingDigest = assertRegexMatch(args.sessionBindingDigest, BYOK_HEX_64_LOWER_RE, 'sessionBindingDigest')

    const ttlMs = args.ttlMs ?? M3_BYOK_PKCE_MAX_TTL_MS
    if (!Number.isSafeInteger(ttlMs) || ttlMs < M3_BYOK_PKCE_MIN_TTL_MS || ttlMs > M3_BYOK_PKCE_MAX_TTL_MS) {
      throw new M3HarnessAuthorityError(
        'invalid_input',
        `PKCE ttlMs must be an integer between ${M3_BYOK_PKCE_MIN_TTL_MS} and ${M3_BYOK_PKCE_MAX_TTL_MS}`,
      )
    }

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      throw new M3HarnessAuthorityError('resource_access_denied', 'Learn V2 access denied')
    }
    if (isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, 'byok_openrouter')
      if (!laneCheck.allowed) {
        throw new M3HarnessAuthorityError(
          'resource_access_denied',
          'Harness Pro or Studio subscription is required for the byok_openrouter lane',
        )
      }
    }

    const duplicateState = await ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_state_digest', q => q.eq('stateDigest', stateDigest))
      .take(2)
    if (duplicateState.length > 0) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'OpenRouter PKCE stateDigest already exists',
      )
    }

    const now = Date.now()
    const remaining = await pruneOwnerOpenRouterPkceTransactions(ctx, owner._id, now)
    if (remaining.length >= M3_HARNESS_BOUNDED_LIMITS.maxOwnerTransactions) {
      throw new M3HarnessAuthorityError(
        'bounded_query_overflow',
        `bounded_query_overflow: learnM3OAuthTransactions reached limit ${M3_HARNESS_BOUNDED_LIMITS.maxOwnerTransactions}`,
      )
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const prefRow = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const connectionGeneration = (prefRow?.generation ?? 0) + 1
    const expiresAt = now + ttlMs

    await ctx.db.insert('learnM3OAuthTransactions', {
      userId: owner._id,
      kind: 'openrouter_pkce',
      stateDigest,
      redirectUri,
      codeChallenge,
      encryptedVerifier,
      verifierNonce,
      verifierKeyVersion,
      sessionBindingDigest,
      requestedScopes: [],
      connectionGeneration,
      status: 'pending',
      expiresAt,
      createdAt: now,
    })

    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      expiresAt,
      connectionGeneration,
    }
  },
})

export const internalConsumeOpenRouterPkceTransaction = internalMutation({
  args: {
    userId: v.id('users'),
    stateDigest: v.string(),
    sessionBindingDigest: v.string(),
    redirectUri: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    const stateDigest = assertRegexMatch(args.stateDigest, BYOK_HEX_64_LOWER_RE, 'stateDigest')
    const sessionBindingDigest = assertRegexMatch(args.sessionBindingDigest, BYOK_HEX_64_LOWER_RE, 'sessionBindingDigest')
    const redirectUri = assertSafeRedirectUri(args.redirectUri)

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      return {
        enabled: true as const,
        policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
        ok: false as const,
        error: 'access_denied' as const,
        errorDescription: 'Learn V2 access denied',
      }
    }

    const rows = await ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_state_digest', q => q.eq('stateDigest', stateDigest))
      .take(2)
    if (rows.length > 1) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'Duplicate OpenRouter PKCE transaction records detected',
      )
    }

    const invalidState = {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      ok: false as const,
      error: 'invalid_pkce_state' as const,
      errorDescription: INVALID_PKCE_STATE_MESSAGE,
    }

    const tx = rows[0]
    if (!tx || tx.kind !== 'openrouter_pkce' || tx.userId !== owner._id || tx.status !== 'pending') {
      return invalidState
    }

    const now = Date.now()
    if (now >= tx.expiresAt) {
      await ctx.db.patch(tx._id, {
        status: 'expired',
        encryptedVerifier: undefined,
        verifierNonce: undefined,
        verifierKeyVersion: undefined,
      })
      return invalidState
    }

    if (!timingSafeEqualHex(tx.sessionBindingDigest, sessionBindingDigest)) {
      return invalidState
    }

    if (tx.redirectUri !== redirectUri) {
      return invalidState
    }

    if (!tx.encryptedVerifier || !tx.verifierNonce || !tx.verifierKeyVersion) {
      await ctx.db.patch(tx._id, {
        status: 'cancelled',
        consumedAt: now,
        encryptedVerifier: undefined,
        verifierNonce: undefined,
        verifierKeyVersion: undefined,
      })
      return invalidState
    }

    const encryptedVerifier = tx.encryptedVerifier
    const verifierNonce = tx.verifierNonce
    const verifierKeyVersion = tx.verifierKeyVersion

    // Single-use anti-replay transition + verifier scrub in the SAME transaction.
    await ctx.db.patch(tx._id, {
      status: 'consumed',
      consumedAt: now,
      encryptedVerifier: undefined,
      verifierNonce: undefined,
      verifierKeyVersion: undefined,
    })

    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      ok: true as const,
      encryptedVerifier,
      verifierNonce,
      verifierKeyVersion,
      connectionGeneration: tx.connectionGeneration,
      redirectUri: tx.redirectUri,
    }
  },
})

export const internalRevokeByokCredential = internalMutation({
  args: {
    userId: v.id('users'),
    keyId: v.optional(v.string()),
    provider: v.optional(m3CredentialProviderValidator),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3ByokVaultEnabled()) return byokVaultDisabledResponse()

    if (args.keyId === undefined && args.provider === undefined) {
      throw new M3HarnessAuthorityError(
        'invalid_input',
        'Either keyId or provider is required to revoke a BYOK credential',
      )
    }
    const keyId = args.keyId !== undefined
      ? assertRegexMatch(args.keyId, BYOK_KEY_ID_LOOKUP_RE, 'keyId')
      : undefined

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      throw new M3HarnessAuthorityError('resource_access_denied', 'Learn V2 access denied')
    }

    return await revokeOwnerByokCredentialsAtomic(ctx, owner._id, {
      ...(keyId !== undefined ? { keyId } : {}),
      ...(args.provider !== undefined ? { provider: args.provider } : {}),
    })
  },
})
