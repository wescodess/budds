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
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import {
  HAS_M3_HARNESS_CAPABILITIES,
  LEARN_M3_HARNESS_CAPABILITIES,
  LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE,
  LEARN_M3_HARNESS_OWNER_COLLECTIONS,
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'

export const M3_HARNESS_BOUNDED_LIMITS = Object.freeze({
  maxOwnerCredentials: 16,
  maxOwnerGrants: 32,
  maxOwnerTokens: 64,
  maxOwnerTransactions: 32,
  maxOwnerApprovals: 32,
  maxOwnerReceipts: 64,
  maxCleanupBatchSize: 32,
} as const)

export const m3HarnessLaneValidator = v.union(
  v.literal('web_open_weight'),
  v.literal('budds_bridge'),
  v.literal('remote_mcp'),
  v.literal('byok_openrouter'),
)

export const m3CredentialProviderValidator = v.union(
  v.literal('openrouter'),
  v.literal('openai'),
  v.literal('anthropic'),
  v.literal('gemini'),
)

export const m3CredentialConnectionSourceValidator = v.union(
  v.literal('openrouter_pkce'),
  v.literal('direct_api_key'),
)

export const m3CredentialStatusValidator = v.union(
  v.literal('active'),
  v.literal('rotating'),
  v.literal('revoked'),
)

export type M3HarnessAuthorityErrorCode =
  | 'anonymous_caller'
  | 'owner_not_found'
  | 'resource_access_denied'
  | 'account_tombstoned'
  | 'duplicate_authority_record'
  | 'bounded_query_overflow'
  | 'invalid_input'
  | 'generation_conflict'

export class M3HarnessAuthorityError extends Error {
  readonly code: M3HarnessAuthorityErrorCode

  constructor(code: M3HarnessAuthorityErrorCode, message: string) {
    super(message)
    this.name = 'M3HarnessAuthorityError'
    this.code = code
  }
}

const NON_DISCLOSING_DENIAL_MESSAGE = 'Harness resource access denied'

function isHarnessPreferencesEnabled(): boolean {
  return HAS_M3_HARNESS_CAPABILITIES && LEARN_M3_HARNESS_CAPABILITIES.harnessPreferences
}

function isCredentialMetadataEnabled(): boolean {
  return HAS_M3_HARNESS_CAPABILITIES && (
    LEARN_M3_HARNESS_CAPABILITIES.harnessPreferences || LEARN_M3_HARNESS_CAPABILITIES.byokVault
  )
}

function disabledResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_harness_disabled' as const,
  }
}

function assertPositiveSafeInteger(value: number, label: string, max?: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new M3HarnessAuthorityError(
      'invalid_input',
      max !== undefined
        ? `${label} must be an integer between 1 and ${max}`
        : `${label} must be a positive integer`,
    )
  }
  return value
}

function assertNonNegativeSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new M3HarnessAuthorityError('invalid_input', `${label} must be a non-negative integer`)
  }
  return value
}

function assertNonEmptyTrimmedString(value: string, label: string, maxLength: number): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new M3HarnessAuthorityError('invalid_input', `${label} must be between 1 and ${maxLength} characters`)
  }
  return trimmed
}

/**
 * Bounded N+1 query helper. Always requests `limit + 1` rows and fails closed
 * with `bounded_query_overflow` instead of silently truncating or calling `.collect()`.
 */
export async function readBoundedRows<T>(
  queryRows: (takeCount: number) => Promise<T[]>,
  limit: number,
  label: string,
): Promise<T[]> {
  const safeLimit = assertPositiveSafeInteger(limit, 'Bounded query limit')
  const rows = await queryRows(safeLimit + 1)
  if (rows.length > safeLimit) {
    throw new M3HarnessAuthorityError(
      'bounded_query_overflow',
      `bounded_query_overflow: ${label} exceeded limit ${safeLimit}`,
    )
  }
  return rows
}

/**
 * Reads the unique `learnM3HarnessPreferences` row for an owner using `.take(2)`.
 * Fails closed with `duplicate_authority_record` if duplicate preference rows exist.
 */
export async function readUniqueOwnerPreferenceRow(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'learnM3HarnessPreferences'> | null> {
  const rows = await ctx.db
    .query('learnM3HarnessPreferences')
    .withIndex('by_user', q => q.eq('userId', userId))
    .take(2)
  if (rows.length > 1) {
    throw new M3HarnessAuthorityError(
      'duplicate_authority_record',
      'Duplicate harness preference authority records detected',
    )
  }
  return rows[0] ?? null
}

/**
 * Non-disclosing ownership assertion for user-owned M3 rows.
 * Produces the identical denial whether a record does not exist or belongs to another owner.
 */
export function assertOwnedM3Record<T extends { userId: Id<'users'> }>(
  ownerUserId: Id<'users'>,
  record: T | null | undefined,
): T {
  if (!record || record.userId !== ownerUserId) {
    throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
  }
  return record
}

/**
 * Internal owner authority assertion for server-side M3 flows (PR 2/3/4 internal
 * queries/mutations where ownership has been resolved server-side).
 * Refuses missing owners, tombstoned/deleting accounts, and duplicate preference
 * authority records (`take(2)`).
 */
export async function assertInternalNonTombstonedHarnessOwner(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'users'>> {
  const ownerRow = await ctx.db.get(userId)
  if (!ownerRow) {
    throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
  }
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new M3HarnessAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  await readUniqueOwnerPreferenceRow(ctx, ownerRow._id)
  return ownerRow
}

/**
 * Canonical authenticated owner authority assertion:
 * 1. Refuses anonymous callers (`anonymous_caller`).
 * 2. Resolves caller `users` row via `by_tokenIdentifier` `.take(2)` (fails closed on missing/duplicate).
 * 3. Refuses foreign-owner `userId` references with a non-disclosing denial.
 * 4. Refuses tombstoned/deleting accounts (`account_tombstoned`).
 * 5. Refuses duplicate `learnM3HarnessPreferences` authority records (`take(2)` -> `duplicate_authority_record`).
 */
export async function assertNonTombstonedHarnessOwner(
  ctx: QueryCtx | MutationCtx,
  expectedUserId?: Id<'users'>,
): Promise<Doc<'users'>> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) {
    throw new M3HarnessAuthorityError('anonymous_caller', 'Authentication is required')
  }
  const userRows = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
    .take(2)
  if (userRows.length > 1) {
    throw new M3HarnessAuthorityError(
      'duplicate_authority_record',
      'Duplicate user authority records detected',
    )
  }
  const callerRow = userRows[0]
  if (!callerRow) {
    throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
  }
  if (expectedUserId !== undefined && callerRow._id !== expectedUserId) {
    throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL_MESSAGE)
  }
  if (await hasAccountDeletionTombstone(ctx, callerRow.tokenIdentifier)) {
    throw new M3HarnessAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  await readUniqueOwnerPreferenceRow(ctx, callerRow._id)
  return callerRow
}

/**
 * Atomically stamps `users.hasM3HarnessRecords = true` inside the same Convex
 * mutation transaction before any durable M3 owner write.
 * Fails closed if the owner `users` row is absent or tombstoned.
 * Because Convex mutations are transactional, any subsequent throw rolls back
 * both the owner marker patch and the attempted M3 record write atomically.
 */
export async function markUserHasM3HarnessRecords(
  ctx: MutationCtx,
  userId: Id<'users'>,
): Promise<Doc<'users'>> {
  const ownerRow = await ctx.db.get(userId)
  if (!ownerRow) {
    throw new M3HarnessAuthorityError('owner_not_found', 'Owner user record is required for M3 harness writes')
  }
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new M3HarnessAuthorityError(
      'account_tombstoned',
      'Account deletion is active or completed',
    )
  }
  if (ownerRow.hasM3HarnessRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM3HarnessRecords: true })
  }
  return ownerRow
}

// Strict allowlisted DTO projections — zero raw ciphertext, nonce, aadDigest, or secret tokens.
export function projectHarnessPreferencesDto(row: Doc<'learnM3HarnessPreferences'> | null) {
  if (!row) {
    return {
      configured: false as const,
      activeLane: 'web_open_weight' as const,
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
      generation: 0,
      updatedAt: null,
    }
  }
  return {
    configured: true as const,
    activeLane: row.activeLane,
    strictZeroDataRetention: row.strictZeroDataRetention,
    fallbackToOpenWeight: row.fallbackToOpenWeight,
    generation: row.generation,
    updatedAt: row.updatedAt,
  }
}

export function projectHarnessCredentialMetadataDto(row: Doc<'learnM3HarnessCredentials'>) {
  return {
    credentialId: row._id,
    keyId: row.keyId,
    provider: row.provider,
    connectionSource: row.connectionSource,
    status: row.status,
    envelopeVersion: row.envelopeVersion,
    keyVersion: row.keyVersion,
    maskedSuffix: row.maskedSuffix,
    generation: row.generation,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revokedAt: row.revokedAt ?? null,
  }
}

/**
 * Bounded, resumable child-first account-deletion drain for all 7 user-owned M3 tables.
 * Gated ONLY on `users.hasM3HarnessRecords` (NOT on capability flags), so deletion
 * completes cleanly across page-by-page interruptions AND after capability rollback.
 * Clears `users.hasM3HarnessRecords` only once all 7 tables are proven empty.
 */
export async function drainM3HarnessForAccountDeletion(
  ctx: MutationCtx,
  userId: Id<'users'>,
  batchSize: number = LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE,
): Promise<{ deleted: number, hasMore: boolean }> {
  const normalizedBatchSize = Number.isFinite(batchSize)
    ? Math.floor(batchSize)
    : LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE
  const limit = Math.max(1, Math.min(M3_HARNESS_BOUNDED_LIMITS.maxCleanupBatchSize, normalizedBatchSize))
  let deleted = 0
  let hasMore = false

  for (let tableIndex = 0; tableIndex < LEARN_M3_HARNESS_OWNER_COLLECTIONS.length; tableIndex++) {
    const table = LEARN_M3_HARNESS_OWNER_COLLECTIONS[tableIndex]!
    const remaining = limit - deleted
    if (remaining <= 0) {
      hasMore = true
      break
    }
    const rows = await ctx.db
      .query(table)
      .withIndex('by_user', q => q.eq('userId', userId))
      .take(remaining + 1)

    const toDelete = rows.slice(0, remaining)
    for (const row of toDelete) {
      await ctx.db.delete(row._id)
      deleted += 1
    }

    if (rows.length > remaining) {
      hasMore = true
      break
    }
    if (deleted >= limit && tableIndex < LEARN_M3_HARNESS_OWNER_COLLECTIONS.length - 1) {
      hasMore = true
      break
    }
  }

  if (!hasMore) {
    const ownerRow = await ctx.db.get(userId)
    if (ownerRow && ownerRow.hasM3HarnessRecords !== undefined) {
      await ctx.db.patch(ownerRow._id, { hasM3HarnessRecords: undefined })
    }
  }

  return { deleted, hasMore }
}

// ============================================================================
// Public Authenticated Preference & Metadata Entrypoints (Default-Off Gated)
// ============================================================================

export const getHarnessPreferences = query({
  args: {},
  handler: async (ctx) => {
    if (!isHarnessPreferencesEnabled()) return disabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const row = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      preferences: projectHarnessPreferencesDto(row),
    }
  },
})

export const updateHarnessPreferences = mutation({
  args: {
    activeLane: m3HarnessLaneValidator,
    strictZeroDataRetention: v.boolean(),
    fallbackToOpenWeight: v.boolean(),
    expectedGeneration: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isHarnessPreferencesEnabled()) return disabledResponse()
    if (args.expectedGeneration !== undefined) {
      assertNonNegativeSafeInteger(args.expectedGeneration, 'expectedGeneration')
    }
    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const existing = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const currentGeneration = existing?.generation ?? 0
    if (args.expectedGeneration !== undefined && args.expectedGeneration !== currentGeneration) {
      throw new M3HarnessAuthorityError('generation_conflict', 'Harness preferences generation mismatch')
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const now = Date.now()
    const nextGeneration = currentGeneration + 1
    let savedId: Id<'learnM3HarnessPreferences'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        activeLane: args.activeLane,
        strictZeroDataRetention: args.strictZeroDataRetention,
        fallbackToOpenWeight: args.fallbackToOpenWeight,
        generation: nextGeneration,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnM3HarnessPreferences', {
        userId: owner._id,
        activeLane: args.activeLane,
        strictZeroDataRetention: args.strictZeroDataRetention,
        fallbackToOpenWeight: args.fallbackToOpenWeight,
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

export const listHarnessCredentialMetadata = query({
  args: {},
  handler: async (ctx) => {
    if (!isCredentialMetadataEnabled()) return disabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const rows = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3HarnessCredentials')
        .withIndex('by_user', q => q.eq('userId', owner._id))
        .take(takeCount),
      M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials,
      'learnM3HarnessCredentials',
    )
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      credentials: rows.map(projectHarnessCredentialMetadataDto),
    }
  },
})

export const getHarnessCredentialMetadata = query({
  args: {
    credentialId: v.id('learnM3HarnessCredentials'),
  },
  handler: async (ctx, args) => {
    if (!isCredentialMetadataEnabled()) return disabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const row = assertOwnedM3Record(owner._id, await ctx.db.get(args.credentialId))
    return {
      enabled: true as const,
      policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
      credential: projectHarnessCredentialMetadataDto(row),
    }
  },
})

// ============================================================================
// Internal Foundation Helpers for PR 2 / PR 3 / PR 4
// ============================================================================

export const internalGetOwnerPreferences = internalQuery({
  args: {
    userId: v.id('users'),
  },
  handler: async (ctx, args) => {
    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    const row = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    return projectHarnessPreferencesDto(row)
  },
})

export const internalUpsertOwnerPreferences = internalMutation({
  args: {
    userId: v.id('users'),
    activeLane: m3HarnessLaneValidator,
    strictZeroDataRetention: v.boolean(),
    fallbackToOpenWeight: v.boolean(),
    expectedGeneration: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (args.expectedGeneration !== undefined) {
      assertNonNegativeSafeInteger(args.expectedGeneration, 'expectedGeneration')
    }
    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    const existing = await readUniqueOwnerPreferenceRow(ctx, owner._id)
    const currentGeneration = existing?.generation ?? 0
    if (args.expectedGeneration !== undefined && args.expectedGeneration !== currentGeneration) {
      throw new M3HarnessAuthorityError('generation_conflict', 'Harness preferences generation mismatch')
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const now = Date.now()
    const nextGeneration = currentGeneration + 1
    let savedId: Id<'learnM3HarnessPreferences'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        activeLane: args.activeLane,
        strictZeroDataRetention: args.strictZeroDataRetention,
        fallbackToOpenWeight: args.fallbackToOpenWeight,
        generation: nextGeneration,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnM3HarnessPreferences', {
        userId: owner._id,
        activeLane: args.activeLane,
        strictZeroDataRetention: args.strictZeroDataRetention,
        fallbackToOpenWeight: args.fallbackToOpenWeight,
        generation: nextGeneration,
        updatedAt: now,
      })
    }
    const saved = (await ctx.db.get(savedId))!
    return projectHarnessPreferencesDto(saved)
  },
})

export const internalListOwnerCredentialMetadata = internalQuery({
  args: {
    userId: v.id('users'),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = args.limit === undefined
      ? M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials
      : assertPositiveSafeInteger(args.limit, 'limit', M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials)
    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    const rows = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3HarnessCredentials')
        .withIndex('by_user', q => q.eq('userId', owner._id))
        .take(takeCount),
      limit,
      'learnM3HarnessCredentials',
    )
    return rows.map(projectHarnessCredentialMetadataDto)
  },
})

export const internalGetOwnerCredentialMetadataByKeyId = internalQuery({
  args: {
    userId: v.id('users'),
    keyId: v.string(),
  },
  handler: async (ctx, args) => {
    const keyId = assertNonEmptyTrimmedString(args.keyId, 'keyId', 128)
    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)
    const rows = await ctx.db
      .query('learnM3HarnessCredentials')
      .withIndex('by_user_key_id', q => q.eq('userId', owner._id).eq('keyId', keyId))
      .take(2)
    if (rows.length > 1) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'Duplicate credential key authority records detected',
      )
    }
    const row = rows[0]
    return row ? projectHarnessCredentialMetadataDto(row) : null
  },
})

export const internalStoreEncryptedCredential = internalMutation({
  args: {
    userId: v.id('users'),
    keyId: v.string(),
    provider: m3CredentialProviderValidator,
    connectionSource: m3CredentialConnectionSourceValidator,
    status: m3CredentialStatusValidator,
    envelopeVersion: v.number(),
    keyVersion: v.string(),
    ciphertext: v.string(),
    nonce: v.string(),
    aadDigest: v.string(),
    maskedSuffix: v.string(),
    generation: v.number(),
  },
  handler: async (ctx, args) => {
    const keyId = assertNonEmptyTrimmedString(args.keyId, 'keyId', 128)
    const keyVersion = assertNonEmptyTrimmedString(args.keyVersion, 'keyVersion', 64)
    const ciphertext = assertNonEmptyTrimmedString(args.ciphertext, 'ciphertext', 16_384)
    const nonce = assertNonEmptyTrimmedString(args.nonce, 'nonce', 256)
    const aadDigest = assertNonEmptyTrimmedString(args.aadDigest, 'aadDigest', 128)
    const maskedSuffix = assertNonEmptyTrimmedString(args.maskedSuffix, 'maskedSuffix', 32)
    assertPositiveSafeInteger(args.envelopeVersion, 'envelopeVersion', 100)
    assertPositiveSafeInteger(args.generation, 'generation')

    const owner = await assertInternalNonTombstonedHarnessOwner(ctx, args.userId)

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

    // Fail closed if adding another credential would exceed the bounded owner cap.
    const existingRows = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3HarnessCredentials')
        .withIndex('by_user', q => q.eq('userId', owner._id))
        .take(takeCount),
      M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials,
      'learnM3HarnessCredentials',
    )
    if (existingRows.length >= M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials) {
      throw new M3HarnessAuthorityError(
        'bounded_query_overflow',
        `bounded_query_overflow: learnM3HarnessCredentials reached limit ${M3_HARNESS_BOUNDED_LIMITS.maxOwnerCredentials}`,
      )
    }

    await markUserHasM3HarnessRecords(ctx, owner._id)

    const now = Date.now()
    const savedId = await ctx.db.insert('learnM3HarnessCredentials', {
      userId: owner._id,
      keyId,
      provider: args.provider,
      connectionSource: args.connectionSource,
      status: args.status,
      envelopeVersion: args.envelopeVersion,
      keyVersion,
      ciphertext,
      nonce,
      aadDigest,
      maskedSuffix,
      generation: args.generation,
      createdAt: now,
      updatedAt: now,
    })
    const saved = (await ctx.db.get(savedId))!
    return projectHarnessCredentialMetadataDto(saved)
  },
})

export const internalDrainOwnerM3HarnessBatch = internalMutation({
  args: {
    userId: v.id('users'),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = args.batchSize === undefined
      ? LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE
      : assertPositiveSafeInteger(args.batchSize, 'batchSize', M3_HARNESS_BOUNDED_LIMITS.maxCleanupBatchSize)
    return await drainM3HarnessForAccountDeletion(ctx, args.userId, batchSize)
  },
})
