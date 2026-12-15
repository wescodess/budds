import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from './lib/pilotSpaceFunctions'
import { hasLearnV2Access, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import {
  assertInternalNonTombstonedHarnessOwner,
  assertNonTombstonedHarnessOwner,
  assertOwnedM3Record,
  markUserHasM3HarnessRecords,
  M3HarnessAuthorityError,
  readBoundedRows,
} from './learnM3HarnessFoundation'
import {
  isLearnM3RemoteMcpEnabled,
  LEARN_M3_HARNESS_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { evaluateAuthoritativeHarnessLaneInTx } from './learnM3Billing'
import {
  areScopesSubset,
  assertValidSigningSecret,
  computeKeyedPurposeDigest,
  generateOpaque256BitToken,
  isApprovedOAuthRedirectUri,
  isCanonicalOAuthIssuer,
  isCanonicalOAuthResource,
  isValidClientId,
  isValidConsentOwnerDigest,
  isValidGrantId,
  isValidKeyedDigest,
  isValidPkceCodeChallenge,
  isValidPkceCodeVerifier,
  laneForClientProfile,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  M3_OAUTH_DIGEST_PURPOSES,
  M3_OAUTH_LIFETIMES_MS,
  M3_OAUTH_LIMITS,
  M3_OAUTH_POLICY_VERSION,
  matchesRegisteredRedirectUri,
  parseAndValidateOAuthScopes,
  timingSafeEqualStrings,
  verifyPkceS256,
} from '../shared/learn-m3-oauth-mcp'
import { isSafeHarnessText } from '../shared/learn-m3-harness-mcp'

export const m3OAuthClientProfileValidator = v.union(
  v.literal('chatgpt'),
  v.literal('claude'),
  v.literal('budds_bridge'),
)

const NON_DISCLOSING_DENIAL = 'Harness resource access denied'
const CONSENT_OWNER_DIGEST_PREFIX = 'budds-m3-oauth-consent-owner:v1:'

/**
 * Pure deterministic owner digest for OAuth consent account continuity.
 * Binds `GET /api/mcp/oauth/authorize` consent rendering to the exact learner
 * who submits `POST /api/mcp/oauth/authorize` without exposing raw Convex `_id`s.
 */
export async function computeHarnessOAuthConsentOwnerDigest(userId: Id<'users'>): Promise<string> {
  const payload = new TextEncoder().encode(`${CONSENT_OWNER_DIGEST_PREFIX}${String(userId)}`)
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', payload))
  let hex = ''
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

function remoteMcpDisabledResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_remote_mcp_disabled' as const,
  }
}

function readTokenHmacKeyOrThrow(): string {
  return assertValidSigningSecret(process.env.M3_OAUTH_TOKEN_HMAC_KEY, 'M3_OAUTH_TOKEN_HMAC_KEY')
}

function readTokenHmacKeyOrNull(): string | null {
  try {
    return readTokenHmacKeyOrThrow()
  }
  catch {
    return null
  }
}

function sanitizeOptionalLabel(value: string | undefined, maxLength: number): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength || !isSafeHarnessText(trimmed)) {
    throw new M3HarnessAuthorityError('invalid_input', `Label must be 1..${maxLength} safe characters`)
  }
  return trimmed
}

export function projectHarnessOAuthGrantDto(row: Doc<'learnM3OAuthGrants'>) {
  return {
    grantId: row.grantId,
    clientId: row.clientId,
    lane: row.lane,
    audience: row.audience,
    scopes: [...row.scopes],
    generation: row.generation,
    status: row.status,
    deviceLabel: row.deviceLabel ?? null,
    lastUsedAt: row.lastUsedAt ?? null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt ?? null,
    revocationReason: row.revocationReason ?? null,
  }
}

/**
 * Atomically revokes a grant and EVERY token in the grant and its token family
 * (`learnM3OAuthGrants` + `learnM3OAuthTokens`) inside a single Convex mutation
 * transaction. Uses bounded `.take(N + 1)` scans so unbounded collections fail
 * closed instead of silently skipping tokens.
 */
async function revokeGrantAndTokenFamilyAtomic(
  ctx: MutationCtx,
  input: {
    readonly grantId: string
    readonly familyId?: string
    readonly now: number
    readonly reason: string
  },
): Promise<{
  readonly grantRevoked: boolean
  readonly alreadyRevoked: boolean
  readonly revokedTokenCount: number
}> {
  const grantRows = await ctx.db
    .query('learnM3OAuthGrants')
    .withIndex('by_grant_id', q => q.eq('grantId', input.grantId))
    .take(2)
  if (grantRows.length > 1) {
    throw new M3HarnessAuthorityError(
      'duplicate_authority_record',
      'Duplicate OAuth grant authority records detected',
    )
  }

  let grantRevoked = false
  let alreadyRevoked = false
  const grant = grantRows[0] ?? null
  if (grant) {
    if (grant.status === 'revoked') {
      alreadyRevoked = true
    }
    else {
      await ctx.db.patch(grant._id, {
        status: 'revoked',
        revokedAt: input.now,
        revocationReason: input.reason,
      })
      grantRevoked = true
    }
  }

  const tokensByGrant = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3OAuthTokens')
      .withIndex('by_grant_id', q => q.eq('grantId', input.grantId))
      .take(takeCount),
    M3_OAUTH_LIMITS.maxTokensPerRevocationScan,
    'learnM3OAuthTokens.by_grant_id',
  )

  const familyIds = new Set<string>()
  if (input.familyId) familyIds.add(input.familyId)
  for (const token of tokensByGrant) {
    familyIds.add(token.familyId)
  }

  const allTokensById = new Map<Id<'learnM3OAuthTokens'>, Doc<'learnM3OAuthTokens'>>()
  for (const token of tokensByGrant) {
    allTokensById.set(token._id, token)
  }

  for (const familyId of familyIds) {
    const familyTokens = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_family_id', q => q.eq('familyId', familyId))
        .take(takeCount),
      M3_OAUTH_LIMITS.maxTokensPerRevocationScan,
      'learnM3OAuthTokens.by_family_id',
    )
    for (const token of familyTokens) {
      allTokensById.set(token._id, token)
    }
  }

  let revokedTokenCount = 0
  for (const token of allTokensById.values()) {
    if (token.status !== 'revoked') {
      await ctx.db.patch(token._id, {
        status: 'revoked',
        revokedAt: input.now,
      })
      revokedTokenCount += 1
    }
  }

  return {
    grantRevoked,
    alreadyRevoked,
    revokedTokenCount,
  }
}

/**
 * Bounded pruning of expired or terminal OAuth transactions for an owner so
 * completed/expired authorization flows never permanently exhaust `maxOwnerTransactions`.
 * Unexpired `pending` rows are never pruned.
 */
async function pruneOwnerExpiredOrTerminalTransactions(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  now: number,
): Promise<Doc<'learnM3OAuthTransactions'>[]> {
  const rows = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_user', q => q.eq('userId', ownerId))
      .take(takeCount),
    M3_OAUTH_LIMITS.maxOwnerTransactions,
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

  if (remaining.length >= M3_OAUTH_LIMITS.maxOwnerTransactions) {
    const oldestTerminal = remaining
      .filter(tx => tx.kind === 'mcp_authorize' && (tx.status === 'consumed' || tx.status === 'cancelled'))
      .sort((a, b) => a.createdAt - b.createdAt)
    const overflowCount = remaining.length - (M3_OAUTH_LIMITS.maxOwnerTransactions - 1)
    const toDelete = new Set<Id<'learnM3OAuthTransactions'>>()
    for (let i = 0; i < Math.min(overflowCount, oldestTerminal.length); i++) {
      const victim = oldestTerminal[i]!
      await ctx.db.delete(victim._id)
      toDelete.add(victim._id)
    }
    if (toDelete.size > 0) {
      return remaining.filter(tx => !toDelete.has(tx._id))
    }
  }

  return remaining
}

function isConsumedRefreshToken(tok: Doc<'learnM3OAuthTokens'>): boolean {
  return tok.tokenKind === 'refresh' && (tok.status !== 'active' || tok.consumedAt !== undefined)
}

function compareConsumedRefreshTokensNewestFirst(
  a: Doc<'learnM3OAuthTokens'>,
  b: Doc<'learnM3OAuthTokens'>,
): number {
  return (
    b.generation - a.generation
    || (b.consumedAt ?? b.createdAt) - (a.consumedAt ?? a.createdAt)
    || b.createdAt - a.createdAt
    || b._creationTime - a._creationTime
  )
}

function compareConsumedRefreshTokensOldestFirst(
  a: Doc<'learnM3OAuthTokens'>,
  b: Doc<'learnM3OAuthTokens'>,
): number {
  return (
    (a.consumedAt ?? a.createdAt) - (b.consumedAt ?? b.createdAt)
    || a.createdAt - b.createdAt
    || a._creationTime - b._creationTime
    || a.generation - b.generation
  )
}

/**
 * Bounded pruning of stale owner OAuth tokens before checking `maxOwnerTokens`:
 * - Deletes revoked, expired, or superseded `access` tokens (missing access
 *   digest always fails closed with `401 invalid_token`; access tokens do not
 *   require reuse lineage).
 * - Deletes `refresh` tokens that are expired OR whose owning grant is revoked,
 *   expired, or absent.
 * - Caps unexpired consumed/rotated `refresh` tokens per active grant to a
 *   bounded rolling window (`maxRetainedConsumedRefreshTokensPerGrant`, reserving
 *   1 slot for the grant currently rotating) so each active grant occupies at
 *   most `1` access + `1` active refresh + `<= 4` consumed refresh = `<= 6` rows,
 *   preserving recent refresh-token reuse detection in `O(1)` space.
 * - Under high concurrent-grant cap pressure, additionally evicts the oldest
 *   excess consumed refresh tokens across active grants down to `1` retained
 *   consumed refresh token per non-rotating grant (`0` prior for a rotating
 *   grant whose current refresh token is about to become its newest consumed
 *   token) so fresh authorization exchanges and rotations never deadlock.
 */
async function pruneOwnerStaleOAuthTokens(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  now: number,
  options: {
    readonly rotatingGrantId?: string
    readonly ensureNewTokenSlots?: number
  } = {},
): Promise<{
  readonly ownerGrants: Doc<'learnM3OAuthGrants'>[]
  readonly remainingTokens: Doc<'learnM3OAuthTokens'>[]
}> {
  const ownerGrants = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3OAuthGrants')
      .withIndex('by_user', q => q.eq('userId', ownerId))
      .take(takeCount),
    M3_OAUTH_LIMITS.maxOwnerGrants,
    'learnM3OAuthGrants',
  )
  const grantById = new Map<string, Doc<'learnM3OAuthGrants'>>()
  for (const grant of ownerGrants) {
    grantById.set(grant.grantId, grant)
  }

  const ownerTokens = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3OAuthTokens')
      .withIndex('by_user', q => q.eq('userId', ownerId))
      .take(takeCount),
    M3_OAUTH_LIMITS.maxOwnerTokens,
    'learnM3OAuthTokens',
  )

  const survivors: Doc<'learnM3OAuthTokens'>[] = []
  const deletedIds = new Set<Id<'learnM3OAuthTokens'>>()

  for (const tok of ownerTokens) {
    const owningGrant = grantById.get(tok.grantId)
    const owningGrantInactive = !owningGrant || owningGrant.status !== 'active' || owningGrant.expiresAt <= now
    const shouldPruneAccess = tok.tokenKind === 'access' && (
      tok.status === 'revoked'
      || tok.expiresAt <= now
      || owningGrantInactive
      || tok.generation !== owningGrant.generation
    )
    const shouldPruneRefresh = tok.tokenKind === 'refresh' && (
      tok.expiresAt <= now
      || owningGrantInactive
    )
    if (shouldPruneAccess || shouldPruneRefresh) {
      await ctx.db.delete(tok._id)
      deletedIds.add(tok._id)
    }
    else {
      survivors.push(tok)
    }
  }

  // Enforce bounded per-grant rolling window of unexpired consumed refresh tokens.
  const consumedByGrant = new Map<string, Doc<'learnM3OAuthTokens'>[]>()
  for (const tok of survivors) {
    if (!isConsumedRefreshToken(tok)) continue
    let bucket = consumedByGrant.get(tok.grantId)
    if (!bucket) {
      bucket = []
      consumedByGrant.set(tok.grantId, bucket)
    }
    bucket.push(tok)
  }

  const retainedConsumedByGrant = new Map<string, Doc<'learnM3OAuthTokens'>[]>()
  for (const [grantId, bucket] of consumedByGrant.entries()) {
    bucket.sort(compareConsumedRefreshTokensNewestFirst)
    const perGrantCap = grantId === options.rotatingGrantId
      ? Math.max(0, M3_OAUTH_LIMITS.maxRetainedConsumedRefreshTokensPerGrant - 1)
      : M3_OAUTH_LIMITS.maxRetainedConsumedRefreshTokensPerGrant
    for (let i = perGrantCap; i < bucket.length; i++) {
      const victim = bucket[i]!
      await ctx.db.delete(victim._id)
      deletedIds.add(victim._id)
    }
    retainedConsumedByGrant.set(grantId, bucket.slice(0, perGrantCap))
  }

  let remainingTokens = deletedIds.size > 0
    ? survivors.filter(tok => !deletedIds.has(tok._id))
    : survivors

  // Headroom fallback: if still over cap for the upcoming insert(s), evict the
  // oldest excess consumed refresh tokens across active grants while preserving
  // at least `1` consumed refresh token per active grant.
  if (options.ensureNewTokenSlots !== undefined && options.ensureNewTokenSlots > 0) {
    const supersededAccessCount = options.rotatingGrantId
      ? remainingTokens.filter(tok => tok.grantId === options.rotatingGrantId && tok.tokenKind === 'access').length
      : 0
    const projectedTotal = remainingTokens.length - supersededAccessCount + options.ensureNewTokenSlots
    if (projectedTotal > M3_OAUTH_LIMITS.maxOwnerTokens) {
      let deficit = projectedTotal - M3_OAUTH_LIMITS.maxOwnerTokens
      const evictable: Doc<'learnM3OAuthTokens'>[] = []
      for (const [grantId, retained] of retainedConsumedByGrant.entries()) {
        const floor = grantId === options.rotatingGrantId ? 0 : 1
        for (let i = floor; i < retained.length; i++) {
          evictable.push(retained[i]!)
        }
      }
      evictable.sort(compareConsumedRefreshTokensOldestFirst)
      const extraDeletedIds = new Set<Id<'learnM3OAuthTokens'>>()
      for (let i = 0; i < evictable.length && deficit > 0; i++) {
        const victim = evictable[i]!
        await ctx.db.delete(victim._id)
        extraDeletedIds.add(victim._id)
        deficit -= 1
      }
      if (extraDeletedIds.size > 0) {
        remainingTokens = remainingTokens.filter(tok => !extraDeletedIds.has(tok._id))
      }
    }
  }

  return { ownerGrants, remainingTokens }
}

/**
 * Prune tokenless revoked or expired grants. At capacity also reclaim tokenless
 * grants whose refresh lifetime ended before their absolute grant expiry.
 */
async function pruneOwnerStaleOAuthGrants(
  ctx: MutationCtx,
  ownerGrants: readonly Doc<'learnM3OAuthGrants'>[],
  remainingTokens: readonly Doc<'learnM3OAuthTokens'>[],
  now: number,
): Promise<Doc<'learnM3OAuthGrants'>[]> {
  const grantIdsWithTokens = new Set<string>()
  for (const tok of remainingTokens) {
    grantIdsWithTokens.add(tok.grantId)
  }

  const remainingGrants: Doc<'learnM3OAuthGrants'>[] = []
  const atCapacity = ownerGrants.length >= M3_OAUTH_LIMITS.maxOwnerGrants
  for (const grant of ownerGrants) {
    const isInactiveGrant = grant.status === 'revoked' || grant.expiresAt <= now
    if ((isInactiveGrant || atCapacity) && !grantIdsWithTokens.has(grant.grantId)) {
      const leftover = await ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_grant_id', q => q.eq('grantId', grant.grantId))
        .take(1)
      if (leftover.length === 0) {
        await ctx.db.delete(grant._id)
        continue
      }
    }
    remainingGrants.push(grant)
  }
  return remainingGrants
}

// ============================================================================
// Public Authenticated Browser Consent, Grant Listing & Rollback-Safe Revocation
// ============================================================================

export const getHarnessOAuthConsentContext = query({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    requestedScopes: v.array(v.string()),
    resource: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) return remoteMcpDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)

    // Pre-DB syntax and canonical audience validation (G-02).
    if (args.resource !== undefined && !isCanonicalOAuthResource(args.resource)) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_target' as const,
        errorDescription: 'Invalid OAuth resource audience',
      }
    }
    if (!isValidClientId(args.clientId)) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_client' as const,
        errorDescription: 'Invalid OAuth client_id',
      }
    }
    const parsedScopes = parseAndValidateOAuthScopes(args.requestedScopes)
    if (!parsedScopes.ok) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_scope' as const,
        errorDescription: parsedScopes.error,
      }
    }

    const clientRows = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', args.clientId))
      .take(2)
    if (clientRows.length > 1) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_client' as const,
        errorDescription: 'Duplicate OAuth client authority records detected',
      }
    }
    const client = clientRows[0]
    if (!client || client.status !== 'active') {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_client' as const,
        errorDescription: 'Unknown or inactive OAuth client',
      }
    }
    if (!matchesRegisteredRedirectUri(client.profile, client.allowedRedirectUris, args.redirectUri)) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_request' as const,
        errorDescription: 'Redirect URI is not permitted for this OAuth client',
      }
    }
    if (!areScopesSubset(parsedScopes.scopes, client.allowedScopes)) {
      return {
        enabled: true as const,
        valid: false as const,
        policyVersion: M3_OAUTH_POLICY_VERSION,
        error: 'invalid_scope' as const,
        errorDescription: 'Requested scopes exceed client allowed scopes',
      }
    }

    if (isLearnM3BillingEnabled()) {
      const lane = laneForClientProfile(client.profile)
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, lane)
      if (!laneCheck.allowed) {
        return {
          enabled: true as const,
          valid: false as const,
          policyVersion: M3_OAUTH_POLICY_VERSION,
          error: 'access_denied' as const,
          errorDescription: 'Harness Pro or Studio subscription is required for Remote MCP access',
        }
      }
    }

    const consentOwnerDigest = await computeHarnessOAuthConsentOwnerDigest(owner._id)

    return {
      enabled: true as const,
      valid: true as const,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      clientId: client.clientId,
      displayName: client.displayName,
      profile: client.profile,
      redirectUri: args.redirectUri,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      scopes: parsedScopes.scopes,
      consentOwnerDigest,
    }
  },
})

export const createHarnessOAuthAuthorization = mutation({
  args: {
    responseType: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    resource: v.string(),
    issuer: v.optional(v.string()),
    codeChallenge: v.string(),
    codeChallengeMethod: v.string(),
    state: v.string(),
    requestedScopes: v.array(v.string()),
    sessionBinding: v.string(),
    expectedConsentOwnerDigest: v.optional(v.string()),
    deviceLabel: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) return remoteMcpDisabledResponse()
    await requireLearnV2MutationAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)

    // Pre-DB consent account continuity verification (fail-closed before any reads/writes).
    if (args.expectedConsentOwnerDigest !== undefined) {
      if (!isValidConsentOwnerDigest(args.expectedConsentOwnerDigest)) {
        throw new M3HarnessAuthorityError('invalid_input', 'Invalid expectedConsentOwnerDigest')
      }
      const actualConsentOwnerDigest = await computeHarnessOAuthConsentOwnerDigest(owner._id)
      if (!timingSafeEqualStrings(actualConsentOwnerDigest, args.expectedConsentOwnerDigest)) {
        throw new M3HarnessAuthorityError(
          'resource_access_denied',
          'OAuth consent account mismatch: active session does not match the account that initiated consent',
        )
      }
    }

    // Pre-DB protocol & PKCE validation (S256 ONLY, authorization_code ONLY).
    if (args.responseType !== 'code') {
      throw new M3HarnessAuthorityError('invalid_input', 'Only response_type=code is supported')
    }
    if (args.codeChallengeMethod !== 'S256' || !isValidPkceCodeChallenge(args.codeChallenge)) {
      throw new M3HarnessAuthorityError('invalid_input', 'PKCE code_challenge_method=S256 with a valid S256 code_challenge is required')
    }
    if (!isCanonicalOAuthResource(args.resource)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Invalid OAuth resource audience')
    }
    if (args.issuer !== undefined && !isCanonicalOAuthIssuer(args.issuer)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Invalid OAuth issuer')
    }
    if (!isValidClientId(args.clientId)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Invalid OAuth client_id')
    }
    const trimmedState = args.state.trim()
    if (
      trimmedState.length < M3_OAUTH_LIMITS.minStateChars
      || trimmedState.length > M3_OAUTH_LIMITS.maxStateChars
      || !isSafeHarnessText(trimmedState)
    ) {
      throw new M3HarnessAuthorityError('invalid_input', 'OAuth state must be 8..256 safe characters')
    }
    const trimmedSessionBinding = args.sessionBinding.trim()
    if (trimmedSessionBinding.length === 0 || trimmedSessionBinding.length > 256 || !isSafeHarnessText(trimmedSessionBinding)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Invalid sessionBinding')
    }
    const parsedScopes = parseAndValidateOAuthScopes(args.requestedScopes)
    if (!parsedScopes.ok) {
      throw new M3HarnessAuthorityError('invalid_input', parsedScopes.error)
    }
    sanitizeOptionalLabel(args.deviceLabel, M3_OAUTH_LIMITS.maxDeviceLabelChars)

    const hmacKey = readTokenHmacKeyOrThrow()

    const clientRows = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', args.clientId))
      .take(2)
    if (clientRows.length > 1) {
      throw new M3HarnessAuthorityError('duplicate_authority_record', 'Duplicate OAuth client authority records detected')
    }
    const client = clientRows[0]
    if (!client || client.status !== 'active') {
      throw new M3HarnessAuthorityError('resource_access_denied', 'Unknown or inactive OAuth client')
    }
    if (!matchesRegisteredRedirectUri(client.profile, client.allowedRedirectUris, args.redirectUri)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Redirect URI is not permitted for this OAuth client')
    }
    if (!areScopesSubset(parsedScopes.scopes, client.allowedScopes)) {
      throw new M3HarnessAuthorityError('invalid_input', 'Requested scopes exceed client allowed scopes')
    }
    if (isLearnM3BillingEnabled()) {
      const lane = laneForClientProfile(client.profile)
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, lane)
      if (!laneCheck.allowed) {
        throw new M3HarnessAuthorityError(
          'resource_access_denied',
          'Harness Pro or Studio subscription is required for Remote MCP access',
        )
      }
    }

    const stateDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.state, trimmedState)
    const existingState = await ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_state_digest', q => q.eq('stateDigest', stateDigest))
      .take(2)
    if (existingState.length > 0) {
      throw new M3HarnessAuthorityError('invalid_input', 'OAuth state has already been used')
    }

    const now = Date.now()
    const existingOwnerTransactions = await pruneOwnerExpiredOrTerminalTransactions(ctx, owner._id, now)
    if (existingOwnerTransactions.length >= M3_OAUTH_LIMITS.maxOwnerTransactions) {
      throw new M3HarnessAuthorityError(
        'bounded_query_overflow',
        `bounded_query_overflow: learnM3OAuthTransactions reached limit ${M3_OAUTH_LIMITS.maxOwnerTransactions}`,
      )
    }

    const authorizationCode = generateOpaque256BitToken('m3c_')
    const codeDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.authCode, authorizationCode)
    const existingCode = await ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_code_digest', q => q.eq('codeDigest', codeDigest))
      .take(2)
    if (existingCode.length > 0) {
      throw new M3HarnessAuthorityError('duplicate_authority_record', 'Authorization code digest collision')
    }

    const sessionBindingDigest = await computeKeyedPurposeDigest(
      hmacKey,
      M3_OAUTH_DIGEST_PURPOSES.sessionBinding,
      trimmedSessionBinding,
    )

    // Atomically mark owner BEFORE writing any M3 owner-scoped row (G-05).
    await markUserHasM3HarnessRecords(ctx, owner._id)

    const expiresAt = now + M3_OAUTH_LIFETIMES_MS.authCodeTtlMs
    await ctx.db.insert('learnM3OAuthTransactions', {
      userId: owner._id,
      kind: 'mcp_authorize',
      stateDigest,
      codeDigest,
      clientId: client.clientId,
      redirectUri: args.redirectUri,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      codeChallenge: args.codeChallenge,
      sessionBindingDigest,
      requestedScopes: parsedScopes.scopes,
      connectionGeneration: 1,
      status: 'pending',
      expiresAt,
      createdAt: now,
    })

    return {
      enabled: true as const,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      authorizationCode,
      redirectUri: args.redirectUri,
      state: trimmedState,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      scopes: parsedScopes.scopes,
      expiresAt,
      expiresIn: Math.floor(M3_OAUTH_LIFETIMES_MS.authCodeTtlMs / 1000),
    }
  },
})

export const listHarnessOAuthGrants = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM3RemoteMcpEnabled()) return remoteMcpDisabledResponse()
    await requireLearnV2QueryAccess(ctx)
    const owner = await assertNonTombstonedHarnessOwner(ctx)
    const rows = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3OAuthGrants')
        .withIndex('by_user', q => q.eq('userId', owner._id))
        .take(takeCount),
      M3_OAUTH_LIMITS.maxOwnerGrants,
      'learnM3OAuthGrants',
    )
    return {
      enabled: true as const,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      grants: rows.map(projectHarnessOAuthGrantDto),
    }
  },
})

/**
 * Authenticated browser grant revocation.
 *
 * Rollback invariant (G-04): If an owner has previously created M3 records
 * (`users.hasM3HarnessRecords === true`), revocation MUST remain operational
 * even if `LEARN_M3_HARNESS_CAPABILITIES.remoteMcp` is rolled back to `false`.
 * Ordinary accounts without `hasM3HarnessRecords` return the disabled response
 * off-mode with zero M3 table reads and zero writes.
 */
export const revokeHarnessOAuthGrant = mutation({
  args: {
    grantId: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let observedOwner: Doc<'users'> | null = null
    await requireLearnV2MutationAccess(ctx, (user) => {
      observedOwner = user
    })

    const remoteMcpEnabled = isLearnM3RemoteMcpEnabled()
    const callerRow = observedOwner as Doc<'users'> | null
    if (!callerRow || callerRow.hasM3HarnessRecords !== true) {
      // Off-mode short-circuit BEFORE `assertNonTombstonedHarnessOwner` so ordinary
      // accounts incur zero `learnM3*` reads (including `learnM3HarnessPreferences`).
      if (!remoteMcpEnabled) return remoteMcpDisabledResponse()
      await assertNonTombstonedHarnessOwner(ctx)
      throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL)
    }

    const owner = await assertNonTombstonedHarnessOwner(ctx, callerRow._id)

    if (!isValidGrantId(args.grantId)) {
      throw new M3HarnessAuthorityError('resource_access_denied', NON_DISCLOSING_DENIAL)
    }
    const reason = sanitizeOptionalLabel(args.reason, 120) ?? 'owner_revoked'

    const grantRows = await ctx.db
      .query('learnM3OAuthGrants')
      .withIndex('by_grant_id', q => q.eq('grantId', args.grantId))
      .take(2)
    if (grantRows.length > 1) {
      throw new M3HarnessAuthorityError('duplicate_authority_record', 'Duplicate OAuth grant authority records detected')
    }
    const grant = assertOwnedM3Record(owner._id, grantRows[0])

    const now = Date.now()
    const outcome = await revokeGrantAndTokenFamilyAtomic(ctx, {
      grantId: grant.grantId,
      now,
      reason,
    })

    return {
      enabled: true as const,
      rollbackRevocationActive: !remoteMcpEnabled,
      policyVersion: M3_OAUTH_POLICY_VERSION,
      revoked: true as const,
      alreadyRevoked: outcome.alreadyRevoked,
      grantId: grant.grantId,
      revokedTokenCount: outcome.revokedTokenCount,
    }
  },
})

// ============================================================================
// Internal OAuth 2.1 Authority Entrypoints (Called ONLY by Convex HTTP Bridge)
// ============================================================================

export const internalRegisterOAuthClient = internalMutation({
  args: {
    profile: m3OAuthClientProfileValidator,
    displayName: v.string(),
    redirectUris: v.array(v.string()),
    allowedScopes: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        ok: false as const,
        error: 'm3_remote_mcp_disabled' as const,
        errorDescription: 'Remote MCP is disabled',
      }
    }

    const displayName = args.displayName.trim()
    if (
      displayName.length === 0
      || displayName.length > M3_OAUTH_LIMITS.maxDisplayNameChars
      || !isSafeHarnessText(displayName)
    ) {
      return {
        ok: false as const,
        error: 'invalid_client_metadata' as const,
        errorDescription: 'client_name must be 1..120 safe characters',
      }
    }

    if (args.redirectUris.length === 0 || args.redirectUris.length > M3_OAUTH_LIMITS.maxRedirectUrisPerClient) {
      return {
        ok: false as const,
        error: 'invalid_redirect_uri' as const,
        errorDescription: `redirect_uris must contain 1..${M3_OAUTH_LIMITS.maxRedirectUrisPerClient} URIs`,
      }
    }

    const deduplicatedRedirects: string[] = []
    const seenRedirects = new Set<string>()
    for (const uri of args.redirectUris) {
      if (!isApprovedOAuthRedirectUri(args.profile, uri)) {
        return {
          ok: false as const,
          error: 'invalid_redirect_uri' as const,
          errorDescription: `Unapproved redirect_uri for profile "${args.profile}"`,
        }
      }
      if (!seenRedirects.has(uri)) {
        seenRedirects.add(uri)
        deduplicatedRedirects.push(uri)
      }
    }

    const parsedScopes = parseAndValidateOAuthScopes(args.allowedScopes)
    if (!parsedScopes.ok) {
      return {
        ok: false as const,
        error: 'invalid_scope' as const,
        errorDescription: parsedScopes.error,
      }
    }

    const existingClients = await ctx.db
      .query('learnM3OAuthClients')
      .take(M3_OAUTH_LIMITS.maxClientRegistrationsTotal + 1)
    if (existingClients.length >= M3_OAUTH_LIMITS.maxClientRegistrationsTotal) {
      return {
        ok: false as const,
        error: 'registration_quota_exceeded' as const,
        errorDescription: 'Global OAuth client registration quota reached',
      }
    }
    const profileCount = existingClients.filter(row => row.profile === args.profile).length
    if (profileCount >= M3_OAUTH_LIMITS.maxClientRegistrationsPerProfile) {
      return {
        ok: false as const,
        error: 'registration_quota_exceeded' as const,
        errorDescription: 'Connector profile registration quota reached',
      }
    }

    const clientId = generateOpaque256BitToken('m3cl_')
    const collision = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', clientId))
      .take(2)
    if (collision.length > 0) {
      return {
        ok: false as const,
        error: 'server_error' as const,
        errorDescription: 'Client ID generation conflict',
      }
    }

    const now = Date.now()
    await ctx.db.insert('learnM3OAuthClients', {
      clientId,
      profile: args.profile,
      displayName,
      allowedRedirectUris: deduplicatedRedirects,
      allowedScopes: parsedScopes.scopes,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })

    return {
      ok: true as const,
      clientId,
      profile: args.profile,
      displayName,
      redirectUris: deduplicatedRedirects,
      allowedScopes: parsedScopes.scopes,
      tokenEndpointAuthMethod: 'none' as const,
      grantTypes: ['authorization_code', 'refresh_token'] as const,
      responseTypes: ['code'] as const,
      createdAt: now,
    }
  },
})

export const internalExchangeAuthorizationCode = internalMutation({
  args: {
    codeDigest: v.string(),
    codeVerifier: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    resource: v.string(),
    issuer: v.optional(v.string()),
    requestedScopes: v.optional(v.array(v.string())),
    deviceLabel: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        ok: false as const,
        error: 'm3_remote_mcp_disabled' as const,
        errorDescription: 'Remote MCP is disabled',
      }
    }

    // Cheap pre-DB short-circuits (G-02).
    if (!isCanonicalOAuthResource(args.resource)) {
      return {
        ok: false as const,
        error: 'invalid_target' as const,
        errorDescription: 'Resource does not match canonical MCP audience',
      }
    }
    if (args.issuer !== undefined && !isCanonicalOAuthIssuer(args.issuer)) {
      return {
        ok: false as const,
        error: 'invalid_request' as const,
        errorDescription: 'Issuer does not match canonical Budds OAuth issuer',
      }
    }
    if (!isValidKeyedDigest(args.codeDigest)) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Invalid authorization code',
      }
    }
    if (!isValidPkceCodeVerifier(args.codeVerifier)) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Invalid PKCE code_verifier',
      }
    }
    if (!isValidClientId(args.clientId)) {
      return {
        ok: false as const,
        error: 'invalid_client' as const,
        errorDescription: 'Invalid client_id',
      }
    }

    let safeDeviceLabel: string | undefined
    try {
      safeDeviceLabel = sanitizeOptionalLabel(args.deviceLabel, M3_OAUTH_LIMITS.maxDeviceLabelChars)
    }
    catch {
      return {
        ok: false as const,
        error: 'invalid_request' as const,
        errorDescription: 'Invalid device_label',
      }
    }

    const hmacKey = readTokenHmacKeyOrNull()
    if (!hmacKey) {
      return {
        ok: false as const,
        error: 'server_error' as const,
        errorDescription: 'OAuth signing key unavailable',
      }
    }

    const txRows = await ctx.db
      .query('learnM3OAuthTransactions')
      .withIndex('by_code_digest', q => q.eq('codeDigest', args.codeDigest))
      .take(2)
    if (txRows.length !== 1) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code is invalid or unavailable',
      }
    }
    const tx = txRows[0]!
    if (tx.kind !== 'mcp_authorize') {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code is invalid',
      }
    }

    const now = Date.now()
    if (tx.status !== 'pending') {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code has already been used or invalidated',
      }
    }
    if (tx.expiresAt <= now) {
      await ctx.db.patch(tx._id, { status: 'expired' })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code has expired',
      }
    }

    // Strict binding verification against the persisted authorization transaction.
    // On any mismatch or failed PKCE proof, burn the single-use code atomically.
    if (tx.clientId !== args.clientId) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code client binding mismatch',
      }
    }
    if (tx.redirectUri !== args.redirectUri) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Authorization code redirect_uri mismatch',
      }
    }
    if (tx.resource !== M3_OAUTH_CANONICAL_RESOURCE || tx.resource !== args.resource) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_target' as const,
        errorDescription: 'Authorization code resource audience mismatch',
      }
    }
    if (!tx.codeChallenge || !(await verifyPkceS256(args.codeVerifier, tx.codeChallenge))) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'PKCE S256 verification failed',
      }
    }

    // Scope subset check (never permit unconsented scope expansion at exchange).
    let grantedScopes = [...tx.requestedScopes]
    if (args.requestedScopes !== undefined) {
      const parsedRequested = parseAndValidateOAuthScopes(args.requestedScopes)
      if (!parsedRequested.ok || !areScopesSubset(parsedRequested.scopes, tx.requestedScopes)) {
        await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
        return {
          ok: false as const,
          error: 'invalid_scope' as const,
          errorDescription: 'Requested scope exceeds consented authorization scopes',
        }
      }
      grantedScopes = parsedRequested.scopes
    }

    // Live client authority check.
    const clientRows = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', args.clientId))
      .take(2)
    const client = clientRows.length === 1 ? clientRows[0] : null
    if (
      !client
      || client.status !== 'active'
      || !matchesRegisteredRedirectUri(client.profile, client.allowedRedirectUris, tx.redirectUri)
      || !areScopesSubset(grantedScopes, client.allowedScopes)
    ) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_client' as const,
        errorDescription: 'OAuth client is inactive or unauthorized',
      }
    }

    // Live non-tombstoned owner & Learn V2 entitlement authority check (G-01).
    let owner: Doc<'users'>
    try {
      owner = await assertInternalNonTombstonedHarnessOwner(ctx, tx.userId)
    }
    catch {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Account unavailable for OAuth token exchange',
      }
    }
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
      return {
        ok: false as const,
        error: 'access_denied' as const,
        errorDescription: 'Learn V2 access denied',
      }
    }
    if (isLearnM3BillingEnabled()) {
      const lane = laneForClientProfile(client.profile)
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, lane, now)
      if (!laneCheck.allowed) {
        await ctx.db.patch(tx._id, { status: 'cancelled', consumedAt: now })
        return {
          ok: false as const,
          error: 'access_denied' as const,
          errorDescription: 'Harness Pro or Studio subscription is required for Remote MCP access',
        }
      }
    }

    // Prune stale tokens before deciding which grants still occupy a slot.
    const { ownerGrants, remainingTokens } = await pruneOwnerStaleOAuthTokens(ctx, owner._id, now, {
      ensureNewTokenSlots: 2,
    })
    const existingGrants = await pruneOwnerStaleOAuthGrants(ctx, ownerGrants, remainingTokens, now)
    if (existingGrants.length >= M3_OAUTH_LIMITS.maxOwnerGrants) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Maximum active OAuth grants reached',
      }
    }

    if (remainingTokens.length + 2 > M3_OAUTH_LIMITS.maxOwnerTokens) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Maximum OAuth token lineage cap reached',
      }
    }

    // Consume authorization code atomically ONCE and issue grant + access/refresh tokens.
    await ctx.db.patch(tx._id, {
      status: 'consumed',
      consumedAt: now,
    })
    await markUserHasM3HarnessRecords(ctx, owner._id)

    const grantId = generateOpaque256BitToken('m3g_')
    const familyId = generateOpaque256BitToken('m3f_')
    const accessToken = generateOpaque256BitToken('m3a_')
    const refreshToken = generateOpaque256BitToken('m3r_')

    const accessDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.accessToken, accessToken)
    const refreshDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.refreshToken, refreshToken)

    const grantExpiresAt = now + M3_OAUTH_LIFETIMES_MS.grantAbsoluteTtlMs
    const accessExpiresAt = Math.min(now + M3_OAUTH_LIFETIMES_MS.accessTokenTtlMs, grantExpiresAt)
    const refreshExpiresAt = Math.min(now + M3_OAUTH_LIFETIMES_MS.refreshTokenTtlMs, grantExpiresAt)

    await ctx.db.insert('learnM3OAuthGrants', {
      userId: owner._id,
      grantId,
      clientId: client.clientId,
      lane: laneForClientProfile(client.profile),
      audience: M3_OAUTH_CANONICAL_RESOURCE,
      scopes: grantedScopes,
      generation: 1,
      status: 'active',
      ...(safeDeviceLabel ? { deviceLabel: safeDeviceLabel } : {}),
      lastUsedAt: now,
      expiresAt: grantExpiresAt,
      createdAt: now,
    })

    await ctx.db.insert('learnM3OAuthTokens', {
      userId: owner._id,
      grantId,
      tokenKind: 'access',
      tokenDigest: accessDigest,
      familyId,
      generation: 1,
      status: 'active',
      expiresAt: accessExpiresAt,
      createdAt: now,
    })

    await ctx.db.insert('learnM3OAuthTokens', {
      userId: owner._id,
      grantId,
      tokenKind: 'refresh',
      tokenDigest: refreshDigest,
      familyId,
      generation: 1,
      status: 'active',
      expiresAt: refreshExpiresAt,
      createdAt: now,
    })

    return {
      ok: true as const,
      accessToken,
      refreshToken,
      tokenType: 'Bearer' as const,
      expiresIn: Math.max(1, Math.floor((accessExpiresAt - now) / 1000)),
      scope: grantedScopes.join(' '),
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      grantId,
    }
  },
})

export const internalRotateRefreshToken = internalMutation({
  args: {
    refreshTokenDigest: v.string(),
    clientId: v.string(),
    resource: v.string(),
    issuer: v.optional(v.string()),
    requestedScopes: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        ok: false as const,
        error: 'm3_remote_mcp_disabled' as const,
        errorDescription: 'Remote MCP is disabled',
        familyRevoked: false as const,
      }
    }

    if (!isCanonicalOAuthResource(args.resource)) {
      return {
        ok: false as const,
        error: 'invalid_target' as const,
        errorDescription: 'Resource does not match canonical MCP audience',
        familyRevoked: false as const,
      }
    }
    if (args.issuer !== undefined && !isCanonicalOAuthIssuer(args.issuer)) {
      return {
        ok: false as const,
        error: 'invalid_request' as const,
        errorDescription: 'Issuer does not match canonical Budds OAuth issuer',
        familyRevoked: false as const,
      }
    }
    if (!isValidKeyedDigest(args.refreshTokenDigest) || !isValidClientId(args.clientId)) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Invalid refresh token request',
        familyRevoked: false as const,
      }
    }

    const hmacKey = readTokenHmacKeyOrNull()
    if (!hmacKey) {
      return {
        ok: false as const,
        error: 'server_error' as const,
        errorDescription: 'OAuth signing key unavailable',
        familyRevoked: false as const,
      }
    }

    const tokenRows = await ctx.db
      .query('learnM3OAuthTokens')
      .withIndex('by_token_digest', q => q.eq('tokenDigest', args.refreshTokenDigest))
      .take(2)
    if (tokenRows.length !== 1) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Refresh token is invalid',
        familyRevoked: false as const,
      }
    }
    const token = tokenRows[0]!
    if (token.tokenKind !== 'refresh') {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Presented token is not a refresh token',
        familyRevoked: false as const,
      }
    }

    const now = Date.now()

    // REUSE DETECTION: Presenting ANY already-consumed/rotated/revoked refresh
    // token atomically revokes the ENTIRE grant and token family BEFORE refusing.
    if (token.status !== 'active' || token.consumedAt !== undefined) {
      await revokeGrantAndTokenFamilyAtomic(ctx, {
        grantId: token.grantId,
        familyId: token.familyId,
        now,
        reason: 'refresh_token_reuse_detected',
      })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Refresh token reuse detected; grant and token family revoked',
        familyRevoked: true as const,
      }
    }

    const grantRows = await ctx.db
      .query('learnM3OAuthGrants')
      .withIndex('by_grant_id', q => q.eq('grantId', token.grantId))
      .take(2)
    const grant = grantRows.length === 1 ? grantRows[0] : null
    if (
      !grant
      || grant.userId !== token.userId
      || grant.status !== 'active'
      || grant.expiresAt <= now
      || grant.audience !== M3_OAUTH_CANONICAL_RESOURCE
      || grant.clientId !== args.clientId
    ) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'OAuth grant is revoked, expired, or mismatched',
        familyRevoked: false as const,
      }
    }

    if (token.expiresAt <= now) {
      await ctx.db.patch(token._id, {
        status: 'revoked',
        revokedAt: now,
      })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Refresh token has expired',
        familyRevoked: false as const,
      }
    }

    const clientRows = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', grant.clientId))
      .take(2)
    const client = clientRows.length === 1 ? clientRows[0] : null
    if (!client || client.status !== 'active') {
      return {
        ok: false as const,
        error: 'invalid_client' as const,
        errorDescription: 'OAuth client is inactive',
        familyRevoked: false as const,
      }
    }

    let owner: Doc<'users'>
    try {
      owner = await assertInternalNonTombstonedHarnessOwner(ctx, grant.userId)
    }
    catch {
      await revokeGrantAndTokenFamilyAtomic(ctx, {
        grantId: grant.grantId,
        familyId: token.familyId,
        now,
        reason: 'owner_unavailable_or_tombstoned',
      })
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Account unavailable for refresh rotation',
        familyRevoked: true as const,
      }
    }
    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      return {
        ok: false as const,
        error: 'access_denied' as const,
        errorDescription: 'Learn V2 access denied',
        familyRevoked: false as const,
      }
    }
    if (isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, grant.lane, now)
      if (!laneCheck.allowed) {
        return {
          ok: false as const,
          error: 'access_denied' as const,
          errorDescription: 'Harness Pro or Studio subscription is required for Remote MCP access',
          familyRevoked: false as const,
        }
      }
    }

    // Reject unconsented scope expansion on refresh (may narrow, never widen).
    let effectiveScopes = [...grant.scopes]
    if (args.requestedScopes !== undefined) {
      const parsedRequested = parseAndValidateOAuthScopes(args.requestedScopes)
      if (!parsedRequested.ok || !areScopesSubset(parsedRequested.scopes, grant.scopes)) {
        return {
          ok: false as const,
          error: 'invalid_scope' as const,
          errorDescription: 'Requested scope exceeds granted OAuth scopes',
          familyRevoked: false as const,
        }
      }
      effectiveScopes = parsedRequested.scopes
    }
    if (!areScopesSubset(effectiveScopes, client.allowedScopes)) {
      return {
        ok: false as const,
        error: 'invalid_scope' as const,
        errorDescription: 'Requested scope exceeds client allowed scopes',
        familyRevoked: false as const,
      }
    }

    // Bounded pruning of expired/revoked tokens and excess per-grant consumed refresh history
    // BEFORE checking `maxOwnerTokens` (reserving 1 rolling slot for the token being rotated).
    const { remainingTokens } = await pruneOwnerStaleOAuthTokens(ctx, owner._id, now, {
      rotatingGrantId: grant.grantId,
      ensureNewTokenSlots: 2,
    })

    const grantTokens = await readBoundedRows(
      takeCount => ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_grant_id', q => q.eq('grantId', grant.grantId))
        .take(takeCount),
      M3_OAUTH_LIMITS.maxTokensPerRevocationScan,
      'learnM3OAuthTokens.by_grant_id',
    )
    const supersededAccessTokens = grantTokens.filter(prior => prior.tokenKind === 'access')

    if (remainingTokens.length - supersededAccessTokens.length + 2 > M3_OAUTH_LIMITS.maxOwnerTokens) {
      return {
        ok: false as const,
        error: 'invalid_grant' as const,
        errorDescription: 'Token rotation lineage cap reached; re-authorization required',
        familyRevoked: false as const,
      }
    }

    // Atomically mark old refresh token rotated (retained within the per-grant rolling window for reuse detection),
    // delete superseded access tokens in the same grant (missing access digest fails closed with 401),
    // bump generation, and mint successor pair.
    await ctx.db.patch(token._id, {
      status: 'rotated',
      consumedAt: now,
    })

    for (const prior of supersededAccessTokens) {
      await ctx.db.delete(prior._id)
    }

    const nextGeneration = grant.generation + 1
    await ctx.db.patch(grant._id, {
      generation: nextGeneration,
      scopes: effectiveScopes,
      lastUsedAt: now,
    })
    await markUserHasM3HarnessRecords(ctx, owner._id)

    const nextAccessToken = generateOpaque256BitToken('m3a_')
    const nextRefreshToken = generateOpaque256BitToken('m3r_')
    const nextAccessDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.accessToken, nextAccessToken)
    const nextRefreshDigest = await computeKeyedPurposeDigest(hmacKey, M3_OAUTH_DIGEST_PURPOSES.refreshToken, nextRefreshToken)

    const accessExpiresAt = Math.min(now + M3_OAUTH_LIFETIMES_MS.accessTokenTtlMs, grant.expiresAt)
    const refreshExpiresAt = Math.min(now + M3_OAUTH_LIFETIMES_MS.refreshTokenTtlMs, grant.expiresAt)

    await ctx.db.insert('learnM3OAuthTokens', {
      userId: owner._id,
      grantId: grant.grantId,
      tokenKind: 'access',
      tokenDigest: nextAccessDigest,
      familyId: token.familyId,
      parentTokenDigest: args.refreshTokenDigest,
      generation: nextGeneration,
      status: 'active',
      expiresAt: accessExpiresAt,
      createdAt: now,
    })

    await ctx.db.insert('learnM3OAuthTokens', {
      userId: owner._id,
      grantId: grant.grantId,
      tokenKind: 'refresh',
      tokenDigest: nextRefreshDigest,
      familyId: token.familyId,
      parentTokenDigest: args.refreshTokenDigest,
      generation: nextGeneration,
      status: 'active',
      expiresAt: refreshExpiresAt,
      createdAt: now,
    })

    return {
      ok: true as const,
      accessToken: nextAccessToken,
      refreshToken: nextRefreshToken,
      tokenType: 'Bearer' as const,
      expiresIn: Math.max(1, Math.floor((accessExpiresAt - now) / 1000)),
      scope: effectiveScopes.join(' '),
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      grantId: grant.grantId,
    }
  },
})

export const internalRevokeByTokenDigest = internalMutation({
  args: {
    tokenDigests: v.array(v.string()),
    clientId: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        ok: false as const,
        error: 'm3_remote_mcp_disabled' as const,
      }
    }
    if (!isValidClientId(args.clientId) || args.tokenDigests.length === 0 || args.tokenDigests.length > 2) {
      return {
        ok: false as const,
        error: 'invalid_request' as const,
      }
    }

    const now = Date.now()
    let revokedCount = 0
    for (const digest of args.tokenDigests) {
      if (!isValidKeyedDigest(digest)) continue
      const rows = await ctx.db
        .query('learnM3OAuthTokens')
        .withIndex('by_token_digest', q => q.eq('tokenDigest', digest))
        .take(2)
      if (rows.length !== 1) continue
      const token = rows[0]!

      const grantRows = await ctx.db
        .query('learnM3OAuthGrants')
        .withIndex('by_grant_id', q => q.eq('grantId', token.grantId))
        .take(2)
      const grant = grantRows.length === 1 ? grantRows[0] : null
      if (!grant || grant.clientId !== args.clientId) {
        continue
      }

      if (token.tokenKind === 'refresh') {
        const outcome = await revokeGrantAndTokenFamilyAtomic(ctx, {
          grantId: grant.grantId,
          familyId: token.familyId,
          now,
          reason: 'oauth_token_revoked',
        })
        revokedCount += outcome.revokedTokenCount + (outcome.grantRevoked ? 1 : 0)
        break
      }
      else if (token.status !== 'revoked') {
        await ctx.db.patch(token._id, {
          status: 'revoked',
          revokedAt: now,
        })
        revokedCount += 1
        break
      }
      break
    }

    return {
      ok: true as const,
      revoked: revokedCount > 0,
    }
  },
})

/**
 * Live, zero-cache bearer token authority verification executed independently on
 * EVERY Remote MCP request inside Convex.
 *
 * Verifies in one transactional read:
 * `isLearnM3RemoteMcpEnabled()` -> live `tokenDigest` -> active access token &
 * non-expired -> live `learnM3OAuthGrants` active, non-expired, matching
 * generation, canonical resource/audience -> active `learnM3OAuthClients` ->
 * `assertInternalNonTombstonedHarnessOwner` -> live `hasLearnV2Access` ->
 * required OAuth scopes.
 */
export const internalVerifyBearerAccessToken = internalQuery({
  args: {
    tokenDigest: v.string(),
    resource: v.string(),
    requiredScopes: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        ok: false as const,
        code: 'm3_remote_mcp_disabled' as const,
        httpStatus: 404 as const,
        error: 'Not found',
      }
    }
    if (!isCanonicalOAuthResource(args.resource)) {
      return {
        ok: false as const,
        code: 'invalid_target' as const,
        httpStatus: 401 as const,
        error: 'Resource audience mismatch',
      }
    }
    if (!isValidKeyedDigest(args.tokenDigest)) {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'Invalid bearer token',
      }
    }

    const now = Date.now()
    const tokenRows = await ctx.db
      .query('learnM3OAuthTokens')
      .withIndex('by_token_digest', q => q.eq('tokenDigest', args.tokenDigest))
      .take(2)
    if (tokenRows.length !== 1) {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'Access token is invalid or revoked',
      }
    }
    const token = tokenRows[0]!
    if (token.tokenKind !== 'access' || token.status !== 'active' || token.expiresAt <= now) {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'Access token is expired or revoked',
      }
    }

    const grantRows = await ctx.db
      .query('learnM3OAuthGrants')
      .withIndex('by_grant_id', q => q.eq('grantId', token.grantId))
      .take(2)
    if (grantRows.length !== 1) {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'OAuth grant is unavailable',
      }
    }
    const grant = grantRows[0]!
    if (
      grant.userId !== token.userId
      || grant.status !== 'active'
      || grant.expiresAt <= now
      || grant.generation !== token.generation
      || grant.audience !== M3_OAUTH_CANONICAL_RESOURCE
    ) {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'OAuth grant is revoked, expired, or stale',
      }
    }

    const clientRows = await ctx.db
      .query('learnM3OAuthClients')
      .withIndex('by_client_id', q => q.eq('clientId', grant.clientId))
      .take(2)
    if (clientRows.length !== 1 || clientRows[0]!.status !== 'active') {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'OAuth client is suspended or unavailable',
      }
    }
    const client = clientRows[0]!

    let owner: Doc<'users'>
    try {
      owner = await assertInternalNonTombstonedHarnessOwner(ctx, grant.userId)
    }
    catch {
      return {
        ok: false as const,
        code: 'invalid_token' as const,
        httpStatus: 401 as const,
        error: 'Account is tombstoned or unavailable',
      }
    }

    if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
      return {
        ok: false as const,
        code: 'access_denied' as const,
        httpStatus: 403 as const,
        error: 'Learn V2 access denied',
      }
    }
    if (isLearnM3BillingEnabled()) {
      const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, grant.lane, now)
      if (!laneCheck.allowed) {
        return {
          ok: false as const,
          code: 'access_denied' as const,
          httpStatus: 403 as const,
          error: 'Harness Pro or Studio subscription is required for Remote MCP access',
        }
      }
    }

    if (args.requiredScopes && args.requiredScopes.length > 0) {
      if (
        !areScopesSubset(args.requiredScopes, grant.scopes)
        || !areScopesSubset(args.requiredScopes, client.allowedScopes)
      ) {
        return {
          ok: false as const,
          code: 'insufficient_scope' as const,
          httpStatus: 403 as const,
          error: 'Insufficient OAuth scope for requested MCP operation',
          requiredScopes: args.requiredScopes,
        }
      }
    }

    const effectiveScopes = grant.scopes.filter(scope => client.allowedScopes.includes(scope))

    return {
      ok: true as const,
      ownerUserId: owner._id,
      grantId: grant.grantId,
      clientId: grant.clientId,
      lane: grant.lane,
      audience: grant.audience,
      scopes: effectiveScopes,
      generation: grant.generation,
    }
  },
})
