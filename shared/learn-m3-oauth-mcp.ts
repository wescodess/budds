import { z } from 'zod'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_HARNESS_TOOL_MANIFEST,
  BUDDS_REMOTE_MCP_ENDPOINT_URL,
  isSafeHarnessText,
  type BuddsHarnessMcpToolName,
} from './learn-m3-harness-mcp'

/**
 * Pure Milestone M3 Remote OAuth 2.1 / PKCE (S256) & Authenticated MCP
 * Transport Contract (`learn-v2.m3-oauth.v1`).
 *
 * ZERO Convex or Nitro runtime imports and ZERO side effects so this module is
 * shared identically across Convex V8 mutations/HTTP actions, Nitro edge routes,
 * and unit/conformance tests.
 */

export const M3_OAUTH_POLICY_VERSION = 'learn-v2.m3-oauth.v1' as const
export const M3_OAUTH_CANONICAL_ISSUER = 'https://budds.app' as const
export const M3_OAUTH_CANONICAL_RESOURCE = BUDDS_REMOTE_MCP_ENDPOINT_URL
export const M3_MCP_PROTOCOL_VERSION = '2025-06-18' as const

export const M3_OAUTH_SCOPES = Object.freeze([
  'budds.learn.read',
  'budds.learn.write',
] as const)
export type M3OAuthScope = typeof M3_OAUTH_SCOPES[number]

export const M3_OAUTH_CLIENT_PROFILES = Object.freeze([
  'chatgpt',
  'claude',
  'budds_bridge',
] as const)
export type M3OAuthClientProfile = typeof M3_OAUTH_CLIENT_PROFILES[number]

export const M3_OAUTH_APPROVED_ORIGINS = Object.freeze([
  'https://budds.app',
  'https://chatgpt.com',
  'https://claude.ai',
] as const)

export const M3_OAUTH_APPROVED_REDIRECT_URIS = Object.freeze({
  chatgpt: Object.freeze([
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://platform.openai.com/apps-manage/oauth',
  ] as const),
  claude: Object.freeze([
    'https://claude.ai/api/mcp/auth_callback',
  ] as const),
} as const)

export const M3_OAUTH_LIFETIMES_MS = Object.freeze({
  authCodeTtlMs: 60_000,
  consentTokenTtlMs: 10 * 60_000,
  accessTokenTtlMs: 5 * 60_000,
  refreshTokenTtlMs: 7 * 24 * 60 * 60_000,
  grantAbsoluteTtlMs: 30 * 24 * 60 * 60_000,
  bridgeTimestampSkewMs: 60_000,
} as const)

export const M3_OAUTH_LIMITS = Object.freeze({
  maxClientRegistrationsTotal: 128,
  maxClientRegistrationsPerProfile: 32,
  maxDisplayNameChars: 120,
  maxDeviceLabelChars: 120,
  maxRedirectUrisPerClient: 4,
  maxRedirectUriChars: 256,
  minStateChars: 8,
  maxStateChars: 256,
  minCodeVerifierChars: 43,
  maxCodeVerifierChars: 128,
  codeChallengeExactChars: 43,
  minSigningSecretChars: 16,
  maxRequestBytes: 256 * 1024,
  maxBridgeEnvelopeOverheadBytes: 4096,
  maxBridgeRequestBytes: 256 * 1024 + 4096,
  maxJsonNestingDepth: 20,
  maxBridgeJsonNestingDepth: 20 + 2,
  maxConcurrentRequestsGlobal: 64,
  maxConcurrentRequestsPerGrant: 8,
  maxOwnerGrants: 32,
  // Protect an access/refresh pair and the newest consumed refresh per grant
  // (32 × 3 = 96), leaving room for issuance and additional rolling history.
  maxOwnerTokens: 128,
  maxRetainedConsumedRefreshTokensPerGrant: 4,
  maxOwnerTransactions: 32,
  maxTokensPerRevocationScan: 64,
} as const)

export const M3_OAUTH_DIGEST_PURPOSES = Object.freeze({
  state: 'm3-oauth:state:v1',
  authCode: 'm3-oauth:auth-code:v1',
  accessToken: 'm3-oauth:access-token:v1',
  refreshToken: 'm3-oauth:refresh-token:v1',
  sessionBinding: 'm3-oauth:session-binding:v1',
  bridgeSignature: 'm3-oauth:bridge-sig:v1',
  consentToken: 'm3-oauth:consent-token:v1',
} as const)
export type M3OAuthDigestPurpose = typeof M3_OAUTH_DIGEST_PURPOSES[keyof typeof M3_OAUTH_DIGEST_PURPOSES]

export const M3_MCP_SUPPORTED_METHODS = Object.freeze([
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'tools/call',
] as const)
export type M3McpSupportedMethod = typeof M3_MCP_SUPPORTED_METHODS[number]

export const M3_OAUTH_BRIDGE_PATH = '/learn-m3/mcp/bridge' as const
export const M3_OAUTH_BRIDGE_TIMESTAMP_HEADER = 'x-budds-m3-bridge-timestamp' as const
export const M3_OAUTH_BRIDGE_SIGNATURE_HEADER = 'x-budds-m3-bridge-signature' as const

const M3_SCOPE_SET: ReadonlySet<string> = new Set(M3_OAUTH_SCOPES)
const M3_APPROVED_ORIGIN_SET: ReadonlySet<string> = new Set(M3_OAUTH_APPROVED_ORIGINS)
const CHATGPT_REDIRECT_SET: ReadonlySet<string> = new Set(M3_OAUTH_APPROVED_REDIRECT_URIS.chatgpt)
const CLAUDE_REDIRECT_SET: ReadonlySet<string> = new Set(M3_OAUTH_APPROVED_REDIRECT_URIS.claude)

const LOOPBACK_BRIDGE_REDIRECT_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/callback$/u
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/u
const PKCE_S256_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/u
const SAFE_STATE_RE = /^[A-Za-z0-9._~-]{8,256}$/u
const CLIENT_ID_RE = /^m3cl_[A-Za-z0-9_-]{16,96}$/u
const GRANT_ID_RE = /^m3g_[A-Za-z0-9_-]{16,96}$/u
const DIGEST_RE = /^hmacv1_[a-f0-9]{64}$/u
const CONSENT_OWNER_DIGEST_RE = /^[a-f0-9]{64}$/u
const CONSENT_TOKEN_RE = /^m3ct_v1\.[A-Za-z0-9_-]{16,2048}\.hmacv1_[a-f0-9]{64}$/u
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/u
const OPAQUE_TOKEN_PREFIX_RE = /^(?:m3a|m3r|m3c|m3s)_[A-Za-z0-9_-]{16,128}$/u
const ACCESS_TOKEN_PREFIX_RE = /^m3a_[A-Za-z0-9_-]{16,128}$/u

function safeBoundedString(min: number, max: number) {
  return z
    .string()
    .min(min)
    .max(max)
    .refine(isSafeHarnessText, 'Text contains prohibited control, bidi, or unpaired surrogate characters')
}

// ============================================================================
// Constant-Time Comparison, Base64URL, Random Tokens & Purpose HMAC Digests
// ============================================================================

export function timingSafeEqualStrings(left: string, right: string): boolean {
  const encoder = new TextEncoder()
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  const maxLength = Math.max(leftBytes.length, rightBytes.length)
  let diff = leftBytes.length ^ rightBytes.length
  for (let i = 0; i < maxLength; i++) {
    const a = i < leftBytes.length ? leftBytes[i]! : 0
    const b = i < rightBytes.length ? rightBytes[i]! : 0
    diff |= a ^ b
  }
  return diff === 0
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

export function decodeBase64Url(encoded: string): Uint8Array | null {
  if (typeof encoded !== 'string' || encoded.length === 0 || !BASE64URL_RE.test(encoded)) {
    return null
  }
  const remainder = encoded.length % 4
  if (remainder === 1) return null
  const padded = remainder === 0 ? encoded : `${encoded}${'='.repeat(4 - remainder)}`
  const base64 = padded.replace(/-/gu, '+').replace(/_/gu, '/')
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }
  catch {
    return null
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export type M3OpaqueTokenPrefix = 'm3a_' | 'm3r_' | 'm3c_' | 'm3s_' | 'm3g_' | 'm3f_' | 'm3cl_'

/**
 * Generates an opaque 256-bit cryptographically random token or identifier using
 * Web Crypto (`crypto.getRandomValues`), encoded as URL-safe base64url.
 */
export function generateOpaque256BitToken(prefix: M3OpaqueTokenPrefix): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return `${prefix}${encodeBase64Url(bytes)}`
}

export function assertValidSigningSecret(secret: string | undefined, label: string): string {
  const trimmed = typeof secret === 'string' ? secret.trim() : ''
  if (trimmed.length < M3_OAUTH_LIMITS.minSigningSecretChars) {
    throw new Error(`${label} is missing or shorter than ${M3_OAUTH_LIMITS.minSigningSecretChars} characters`)
  }
  return trimmed
}

export function isValidKeyedDigest(value: string): boolean {
  return DIGEST_RE.test(value)
}

export function isValidConsentOwnerDigest(value: string): boolean {
  return CONSENT_OWNER_DIGEST_RE.test(value)
}

export function isValidClientId(value: string): boolean {
  return CLIENT_ID_RE.test(value)
}

export function isValidGrantId(value: string): boolean {
  return GRANT_ID_RE.test(value)
}

export function isValidOpaqueBearerSyntax(value: string): boolean {
  return OPAQUE_TOKEN_PREFIX_RE.test(value)
}

export function isValidOpaqueAccessTokenSyntax(value: string): boolean {
  return ACCESS_TOKEN_PREFIX_RE.test(value)
}

/**
 * Computes a purpose-separated HMAC-SHA256 keyed digest (`hmacv1_<64-hex>`).
 * Prevents raw token persistence and prevents cross-purpose digest collisions
 * between states, authorization codes, access tokens, refresh tokens, and
 * session bindings.
 */
export async function computeKeyedPurposeDigest(
  secret: string,
  purpose: M3OAuthDigestPurpose,
  rawValue: string,
): Promise<string> {
  const validSecret = assertValidSigningSecret(secret, 'M3_OAUTH_TOKEN_HMAC_KEY')
  if (typeof rawValue !== 'string' || rawValue.length === 0) {
    throw new Error('Cannot compute purpose digest for empty value')
  }
  const encoder = new TextEncoder()
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(validSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const payload = encoder.encode(`${purpose}\u0000${rawValue}`)
  const signature = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', cryptoKey, payload))
  return `hmacv1_${bytesToHex(signature)}`
}

export async function signInternalBridgeRequest(
  bridgeSecret: string,
  input: {
    readonly method: string
    readonly path: string
    readonly timestamp: string
    readonly rawBody: string
  },
): Promise<string> {
  const validSecret = assertValidSigningSecret(bridgeSecret, 'M3_MCP_INTERNAL_BRIDGE_SECRET')
  const canonical = [
    input.method.toUpperCase(),
    input.path,
    input.timestamp,
    input.rawBody,
  ].join('\u0000')
  return await computeKeyedPurposeDigest(validSecret, M3_OAUTH_DIGEST_PURPOSES.bridgeSignature, canonical)
}

export function hasValidInternalBridgeHeaders(
  bridgeSecret: string | undefined,
  input: {
    readonly timestamp: string | null | undefined
    readonly signature: string | null | undefined
    readonly now: number
    readonly maxSkewMs?: number
  },
): boolean {
  if (!bridgeSecret || bridgeSecret.trim().length < M3_OAUTH_LIMITS.minSigningSecretChars) {
    return false
  }
  if (!input.timestamp || !input.signature || !DIGEST_RE.test(input.signature)) {
    return false
  }
  if (!/^\d{10,16}$/u.test(input.timestamp)) {
    return false
  }
  const parsedTs = Number(input.timestamp)
  const skew = input.maxSkewMs ?? M3_OAUTH_LIFETIMES_MS.bridgeTimestampSkewMs
  if (!Number.isSafeInteger(parsedTs) || Math.abs(input.now - parsedTs) > skew) {
    return false
  }
  return true
}

export async function verifyInternalBridgeRequest(
  bridgeSecret: string | undefined,
  input: {
    readonly method: string
    readonly path: string
    readonly timestamp: string | null | undefined
    readonly signature: string | null | undefined
    readonly rawBody: string
    readonly now: number
    readonly maxSkewMs?: number
  },
): Promise<boolean> {
  if (!hasValidInternalBridgeHeaders(bridgeSecret, input)) {
    return false
  }
  const expected = await signInternalBridgeRequest(bridgeSecret!, {
    method: input.method,
    path: input.path,
    timestamp: input.timestamp!,
    rawBody: input.rawBody,
  })
  return timingSafeEqualStrings(expected, input.signature!)
}

// ============================================================================
// PKCE S256 (RFC 7636) Verification
// ============================================================================

export function isValidPkceCodeVerifier(verifier: string): boolean {
  return typeof verifier === 'string' && PKCE_VERIFIER_RE.test(verifier)
}

export function isValidPkceCodeChallenge(challenge: string): boolean {
  return typeof challenge === 'string' && PKCE_S256_CHALLENGE_RE.test(challenge)
}

export async function computePkceS256Challenge(verifier: string): Promise<string> {
  if (!isValidPkceCodeVerifier(verifier)) {
    throw new Error('Invalid PKCE code_verifier format')
  }
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  )
  return encodeBase64Url(digest)
}

export async function verifyPkceS256(verifier: string, expectedChallenge: string): Promise<boolean> {
  if (!isValidPkceCodeVerifier(verifier) || !isValidPkceCodeChallenge(expectedChallenge)) {
    return false
  }
  const computed = await computePkceS256Challenge(verifier)
  return timingSafeEqualStrings(computed, expectedChallenge)
}

// ============================================================================
// Connector Redirect Profiles, Issuer, Resource, Origin & Scope Validation
// ============================================================================

export function isCanonicalOAuthIssuer(value: string): boolean {
  return value === M3_OAUTH_CANONICAL_ISSUER
}

export function isCanonicalOAuthResource(value: string): boolean {
  return value === M3_OAUTH_CANONICAL_RESOURCE
}

export function isApprovedMcpOrigin(originHeader: string | null | undefined): boolean {
  if (originHeader === null || originHeader === undefined || originHeader === '') {
    return true
  }
  return M3_APPROVED_ORIGIN_SET.has(originHeader)
}

export function laneForClientProfile(profile: M3OAuthClientProfile): 'remote_mcp' | 'budds_bridge' {
  return profile === 'budds_bridge' ? 'budds_bridge' : 'remote_mcp'
}

/**
 * Validates that a redirect URI strictly matches one of the 3 approved M3
 * connector profiles:
 * - `chatgpt`: exact registered OpenAI/ChatGPT OAuth redirect callback
 * - `claude`: exact `https://claude.ai/api/mcp/auth_callback`
 * - `budds_bridge`: literal `http://127.0.0.1:<port>/callback` (ports 1024..65535)
 *
 * Rejects wildcards, arbitrary hosts, fragments, query strings, userinfo,
 * `localhost` / IPv6 aliases, and non-loopback `http://`.
 */
export function isApprovedOAuthRedirectUri(profile: M3OAuthClientProfile, rawUri: string): boolean {
  if (typeof rawUri !== 'string' || rawUri.length === 0 || rawUri.length > M3_OAUTH_LIMITS.maxRedirectUriChars) {
    return false
  }
  if (!isSafeHarnessText(rawUri)) return false
  if (rawUri.includes('*') || rawUri.includes('#') || rawUri.includes('?') || rawUri.includes('\\')) {
    return false
  }

  let parsed: URL
  try {
    parsed = new URL(rawUri)
  }
  catch {
    return false
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    return false
  }

  if (profile === 'chatgpt') {
    return parsed.protocol === 'https:' && CHATGPT_REDIRECT_SET.has(rawUri) && parsed.href === rawUri
  }
  if (profile === 'claude') {
    return parsed.protocol === 'https:' && CLAUDE_REDIRECT_SET.has(rawUri) && parsed.href === rawUri
  }

  // budds_bridge: literal `http://127.0.0.1:<port>/callback` with variable ephemeral port ONLY.
  const match = LOOPBACK_BRIDGE_REDIRECT_RE.exec(rawUri)
  if (!match) return false
  const port = Number(match[1])
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    return false
  }
  return (
    parsed.protocol === 'http:'
    && parsed.hostname === '127.0.0.1'
    && parsed.port === String(port)
    && parsed.pathname === '/callback'
    && parsed.href === rawUri
  )
}

/**
 * Checks whether an authorization-time `redirectUri` is allowed for a
 * registered client:
 * - `chatgpt` / `claude`: exact string match against `allowedRedirectUris`
 * - `budds_bridge`: RFC 8252 §7.3 loopback variable port match ONLY when both
 *   the registered URI and candidate URI are valid `http://127.0.0.1:<port>/callback`
 *   (token exchange STILL requires exact port equality against the transaction!)
 */
export function matchesRegisteredRedirectUri(
  profile: M3OAuthClientProfile,
  allowedRedirectUris: readonly string[],
  candidateUri: string,
): boolean {
  if (!isApprovedOAuthRedirectUri(profile, candidateUri)) {
    return false
  }
  if (allowedRedirectUris.includes(candidateUri)) {
    return true
  }
  if (profile === 'budds_bridge') {
    return allowedRedirectUris.some(registered => isApprovedOAuthRedirectUri('budds_bridge', registered))
  }
  return false
}

export function parseAndValidateOAuthScopes(
  raw: string | readonly string[] | undefined,
): { readonly ok: true, readonly scopes: M3OAuthScope[] } | { readonly ok: false, readonly error: string } {
  const tokens = typeof raw === 'string'
    ? raw.trim().split(/\s+/u).filter(Boolean)
    : Array.isArray(raw)
      ? raw.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
      : []

  if (tokens.length === 0) {
    return { ok: false, error: 'At least one valid OAuth scope is required' }
  }
  const unique = new Set<M3OAuthScope>()
  for (const token of tokens) {
    if (!M3_SCOPE_SET.has(token)) {
      return { ok: false, error: `Unsupported OAuth scope: ${token}` }
    }
    unique.add(token as M3OAuthScope)
  }
  return {
    ok: true,
    scopes: [...unique].sort(),
  }
}

export function areScopesSubset(
  requested: readonly string[],
  allowed: readonly string[],
): boolean {
  if (requested.length === 0) return false
  const allowedSet = new Set(allowed)
  return requested.every(scope => M3_SCOPE_SET.has(scope) && allowedSet.has(scope))
}

export function requiredScopeForMcpTool(
  toolName: BuddsHarnessMcpToolName,
  toolArgs?: unknown,
): M3OAuthScope {
  const descriptor = BUDDS_HARNESS_TOOL_MANIFEST[toolName]
  if (descriptor.mode === 'read' || descriptor.mode === 'read_admit') {
    return 'budds.learn.read'
  }
  if (
    toolName === 'budds_reflow_week'
    && toolArgs !== null
    && typeof toolArgs === 'object'
    && (toolArgs as Record<string, unknown>).mode === 'preview'
  ) {
    return 'budds.learn.read'
  }
  return 'budds.learn.write'
}

// ============================================================================
// OAuth 2.1 Discovery Metadata (RFC 9728 & RFC 8414)
// ============================================================================

export function buildProtectedResourceMetadata() {
  return Object.freeze({
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    authorization_servers: [M3_OAUTH_CANONICAL_ISSUER],
    bearer_methods_supported: ['header'],
    scopes_supported: [...M3_OAUTH_SCOPES],
    resource_name: 'Budds Harness Remote MCP Server',
    resource_documentation: `${M3_OAUTH_CANONICAL_ISSUER}/docs/mcp`,
  })
}

export function buildAuthorizationServerMetadata() {
  return Object.freeze({
    issuer: M3_OAUTH_CANONICAL_ISSUER,
    authorization_endpoint: `${M3_OAUTH_CANONICAL_ISSUER}/api/mcp/oauth/authorize`,
    token_endpoint: `${M3_OAUTH_CANONICAL_ISSUER}/api/mcp/oauth/token`,
    registration_endpoint: `${M3_OAUTH_CANONICAL_ISSUER}/api/mcp/oauth/register`,
    revocation_endpoint: `${M3_OAUTH_CANONICAL_ISSUER}/api/mcp/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...M3_OAUTH_SCOPES],
    resource_indicators_supported: true,
    protected_resources: [M3_OAUTH_CANONICAL_RESOURCE],
  })
}

export function buildWwwAuthenticateHeader(options: {
  readonly error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  readonly errorDescription?: string
  readonly scope?: string
} = {}): string {
  const parts = [
    `resource_metadata="${M3_OAUTH_CANONICAL_ISSUER}/.well-known/oauth-protected-resource"`,
  ]
  if (options.error) {
    parts.push(`error="${options.error}"`)
  }
  if (options.errorDescription) {
    const clean = sanitizeOAuthLogOrError(options.errorDescription).replace(/["\r\n]/gu, '')
    parts.push(`error_description="${clean}"`)
  }
  if (options.scope) {
    parts.push(`scope="${options.scope.replace(/["\r\n]/gu, '')}"`)
  }
  return `Bearer ${parts.join(', ')}`
}

// ============================================================================
// Strict Wire Schemas (Reject Client-Supplied Trust / Identity Claims)
// ============================================================================

export const m3OAuthClientProfileSchema = z.enum(M3_OAUTH_CLIENT_PROFILES)
export const m3OAuthScopeSchema = z.enum(M3_OAUTH_SCOPES)

export const m3OAuthClientRegistrationRequestSchema = z.object({
  profile: m3OAuthClientProfileSchema,
  client_name: safeBoundedString(1, M3_OAUTH_LIMITS.maxDisplayNameChars),
  redirect_uris: z.array(safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars))
    .min(1)
    .max(M3_OAUTH_LIMITS.maxRedirectUrisPerClient),
  scope: safeBoundedString(1, 128).optional(),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).min(1).max(2).optional(),
  response_types: z.array(z.literal('code')).length(1).optional(),
  token_endpoint_auth_method: z.literal('none').optional(),
}).strict().superRefine((data, ctx) => {
  for (let i = 0; i < data.redirect_uris.length; i++) {
    const uri = data.redirect_uris[i]!
    if (!isApprovedOAuthRedirectUri(data.profile, uri)) {
      ctx.addIssue({
        code: 'custom',
        path: ['redirect_uris', i],
        message: `redirect_uri is not permitted for profile "${data.profile}"`,
      })
    }
  }
  if (data.scope !== undefined) {
    const parsedScopes = parseAndValidateOAuthScopes(data.scope)
    if (!parsedScopes.ok) {
      ctx.addIssue({
        code: 'custom',
        path: ['scope'],
        message: parsedScopes.error,
      })
    }
  }
})

export type M3OAuthClientRegistrationRequest = z.infer<typeof m3OAuthClientRegistrationRequestSchema>

export const m3OAuthAuthorizeQuerySchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  redirect_uri: safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars),
  scope: safeBoundedString(1, 128),
  code_challenge: z.string().regex(PKCE_S256_CHALLENGE_RE, 'code_challenge must be a valid S256 base64url digest'),
  code_challenge_method: z.literal('S256'),
  state: z.string().regex(SAFE_STATE_RE, 'state must be 8..256 URL-safe characters'),
  resource: z.literal(M3_OAUTH_CANONICAL_RESOURCE).optional(),
}).strict().superRefine((data, ctx) => {
  const parsedScopes = parseAndValidateOAuthScopes(data.scope)
  if (!parsedScopes.ok) {
    ctx.addIssue({
      code: 'custom',
      path: ['scope'],
      message: parsedScopes.error,
    })
  }
  const matchesAnyApprovedProfile = M3_OAUTH_CLIENT_PROFILES.some(
    profile => isApprovedOAuthRedirectUri(profile, data.redirect_uri),
  )
  if (!matchesAnyApprovedProfile) {
    ctx.addIssue({
      code: 'custom',
      path: ['redirect_uri'],
      message: 'redirect_uri is not an approved OAuth callback URL',
    })
  }
})

export type M3OAuthAuthorizeQuery = z.infer<typeof m3OAuthAuthorizeQuerySchema>

/**
 * Reconstructs a strictly first-party relative `/api/mcp/oauth/authorize?...`
 * path exclusively from schema-validated OAuth 2.1 GET query parameters so
 * unauthenticated `/login?redirect=...` redirects can never become open redirects.
 */
export function buildCanonicalRelativeOAuthAuthorizePath(params: M3OAuthAuthorizeQuery): string {
  const parsedScopes = parseAndValidateOAuthScopes(params.scope)
  const canonicalScope = parsedScopes.ok ? parsedScopes.scopes.join(' ') : params.scope.trim()
  const search = new URLSearchParams()
  search.set('response_type', params.response_type)
  search.set('client_id', params.client_id)
  search.set('redirect_uri', params.redirect_uri)
  search.set('scope', canonicalScope)
  search.set('code_challenge', params.code_challenge)
  search.set('code_challenge_method', params.code_challenge_method)
  search.set('state', params.state)
  search.set('resource', params.resource ?? M3_OAUTH_CANONICAL_RESOURCE)
  return `/api/mcp/oauth/authorize?${search.toString()}`
}

export function buildOAuthErrorRedirectUrl(
  redirectUri: string,
  error: 'access_denied',
  state: string,
): string {
  const url = new URL(redirectUri)
  url.searchParams.set('error', error)
  url.searchParams.set('state', state)
  url.searchParams.set('iss', M3_OAUTH_CANONICAL_ISSUER)
  return url.toString()
}

export const m3OAuthConsentTokenPayloadSchema = z.object({
  v: z.literal(1),
  ownerDigest: z.string().regex(CONSENT_OWNER_DIGEST_RE, 'Invalid consent owner digest'),
  clientId: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  redirectUri: safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars),
  resource: z.literal(M3_OAUTH_CANONICAL_RESOURCE),
  issuer: z.literal(M3_OAUTH_CANONICAL_ISSUER),
  codeChallenge: z.string().regex(PKCE_S256_CHALLENGE_RE, 'code_challenge must be a valid S256 base64url digest'),
  codeChallengeMethod: z.literal('S256'),
  state: z.string().regex(SAFE_STATE_RE, 'state must be 8..256 URL-safe characters'),
  scopes: z.array(m3OAuthScopeSchema).min(1).max(M3_OAUTH_SCOPES.length),
  iat: z.number().int().finite(),
  exp: z.number().int().finite(),
}).strict()

export type M3OAuthConsentTokenPayload = z.infer<typeof m3OAuthConsentTokenPayloadSchema>

export const m3OAuthAuthorizeRequestSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  redirect_uri: safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars),
  resource: z.literal(M3_OAUTH_CANONICAL_RESOURCE),
  issuer: z.literal(M3_OAUTH_CANONICAL_ISSUER).optional(),
  code_challenge: z.string().regex(PKCE_S256_CHALLENGE_RE, 'code_challenge must be a valid S256 base64url digest'),
  code_challenge_method: z.literal('S256'),
  state: z.string().regex(SAFE_STATE_RE, 'state must be 8..256 URL-safe characters'),
  scope: safeBoundedString(1, 128),
  consent_approved: z.literal(true),
  consent_token: z.string().regex(CONSENT_TOKEN_RE, 'Valid server-issued consent_token is required'),
  device_label: safeBoundedString(1, M3_OAUTH_LIMITS.maxDeviceLabelChars).optional(),
}).strict().superRefine((data, ctx) => {
  const parsedScopes = parseAndValidateOAuthScopes(data.scope)
  if (!parsedScopes.ok) {
    ctx.addIssue({
      code: 'custom',
      path: ['scope'],
      message: parsedScopes.error,
    })
  }
})

export type M3OAuthAuthorizeRequest = z.infer<typeof m3OAuthAuthorizeRequestSchema>

export const m3OAuthTokenExchangeRequestSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: safeBoundedString(16, 256),
  code_verifier: z.string().regex(PKCE_VERIFIER_RE, 'Invalid PKCE code_verifier format'),
  client_id: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  redirect_uri: safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars),
  resource: z.literal(M3_OAUTH_CANONICAL_RESOURCE),
  issuer: z.literal(M3_OAUTH_CANONICAL_ISSUER).optional(),
  scope: safeBoundedString(1, 128).optional(),
  device_label: safeBoundedString(1, M3_OAUTH_LIMITS.maxDeviceLabelChars).optional(),
}).strict()

export const m3OAuthTokenRefreshRequestSchema = z.object({
  grant_type: z.literal('refresh_token'),
  refresh_token: safeBoundedString(16, 256),
  client_id: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  resource: z.literal(M3_OAUTH_CANONICAL_RESOURCE),
  issuer: z.literal(M3_OAUTH_CANONICAL_ISSUER).optional(),
  scope: safeBoundedString(1, 128).optional(),
}).strict()

export const m3OAuthTokenRequestSchema = z.discriminatedUnion('grant_type', [
  m3OAuthTokenExchangeRequestSchema,
  m3OAuthTokenRefreshRequestSchema,
])
export type M3OAuthTokenRequest = z.infer<typeof m3OAuthTokenRequestSchema>

export const m3OAuthRevokeTokenRequestSchema = z.object({
  token: safeBoundedString(16, 256),
  client_id: z.string().regex(CLIENT_ID_RE, 'Invalid client_id format'),
  token_type_hint: z.enum(['access_token', 'refresh_token']).optional(),
}).strict()

export const m3OAuthRevokeGrantRequestSchema = z.object({
  grant_id: z.string().regex(GRANT_ID_RE, 'Invalid grant_id format'),
  reason: safeBoundedString(1, 120).optional(),
}).strict()

export const m3McpJsonRpcIdSchema = z.union([z.string().max(128), z.number().int(), z.null()])

export const m3McpJsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: m3McpJsonRpcIdSchema.optional(),
  method: z.enum(M3_MCP_SUPPORTED_METHODS),
  params: z.record(z.string(), z.unknown()).optional(),
}).strict().superRefine((data, ctx) => {
  if (data.method === 'notifications/initialized') {
    if (data.id !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: 'JSON-RPC notification "notifications/initialized" must omit id',
      })
    }
    return
  }
  if (data.id === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['id'],
      message: `JSON-RPC request "${data.method}" requires an id`,
    })
  }
})

export type M3McpJsonRpcRequest = z.infer<typeof m3McpJsonRpcRequestSchema>

// Narrowly scoped internal bridge envelopes (Nitro -> Convex HTTP action).
// NEVER accepts caller-supplied userId, ownerId, lane, or entitlement fields.
export const m3InternalBridgePayloadSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('oauth_register'),
    profile: m3OAuthClientProfileSchema,
    displayName: safeBoundedString(1, M3_OAUTH_LIMITS.maxDisplayNameChars),
    redirectUris: z.array(safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars))
      .min(1)
      .max(M3_OAUTH_LIMITS.maxRedirectUrisPerClient),
    allowedScopes: z.array(m3OAuthScopeSchema).min(1).max(M3_OAUTH_SCOPES.length),
  }).strict(),
  z.object({
    operation: z.literal('oauth_token_exchange'),
    codeDigest: z.string().regex(DIGEST_RE, 'Invalid codeDigest'),
    codeVerifier: z.string().regex(PKCE_VERIFIER_RE, 'Invalid codeVerifier'),
    clientId: z.string().regex(CLIENT_ID_RE, 'Invalid clientId'),
    redirectUri: safeBoundedString(1, M3_OAUTH_LIMITS.maxRedirectUriChars),
    resource: z.string().min(1).max(256),
    issuer: z.string().min(1).max(256).optional(),
    requestedScopes: z.array(z.string().min(1).max(64)).min(1).max(8).optional(),
    deviceLabel: safeBoundedString(1, M3_OAUTH_LIMITS.maxDeviceLabelChars).optional(),
  }).strict(),
  z.object({
    operation: z.literal('oauth_token_refresh'),
    refreshTokenDigest: z.string().regex(DIGEST_RE, 'Invalid refreshTokenDigest'),
    clientId: z.string().regex(CLIENT_ID_RE, 'Invalid clientId'),
    resource: z.string().min(1).max(256),
    issuer: z.string().min(1).max(256).optional(),
    requestedScopes: z.array(z.string().min(1).max(64)).min(1).max(8).optional(),
  }).strict(),
  z.object({
    operation: z.literal('oauth_revoke_token'),
    tokenDigests: z.array(z.string().regex(DIGEST_RE, 'Invalid tokenDigest')).min(1).max(2),
    clientId: z.string().regex(CLIENT_ID_RE, 'Invalid clientId'),
  }).strict(),
  z.object({
    operation: z.literal('mcp_rpc'),
    tokenDigest: z.string().regex(DIGEST_RE, 'Invalid tokenDigest'),
    resource: z.string().min(1).max(256),
    rpc: m3McpJsonRpcRequestSchema,
  }).strict(),
])

export type M3InternalBridgePayload = z.infer<typeof m3InternalBridgePayloadSchema>

// ============================================================================
// Bounded JSON Size/Depth Checks & Raw Token Sanitization
// ============================================================================

export function measureJsonNestingDepth(value: unknown, maxDepth: number): { ok: true, depth: number } | { ok: false } {
  function walk(node: unknown, depth: number): number | null {
    if (node === null || typeof node !== 'object') return depth
    if (depth > maxDepth) return null
    let deepest = depth
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const child = walk(node[i], depth + 1)
        if (child === null) return null
        if (child > deepest) deepest = child
      }
      return deepest
    }
    for (const entry of Object.values(node as Record<string, unknown>)) {
      const child = walk(entry, depth + 1)
      if (child === null) return null
      if (child > deepest) deepest = child
    }
    return deepest
  }

  const measured = walk(value, 0)
  return measured === null ? { ok: false } : { ok: true, depth: measured }
}

export type BoundedJsonParseResult =
  | { readonly ok: true, readonly data: unknown, readonly byteLength: number }
  | { readonly ok: false, readonly code: 'payload_too_large' | 'invalid_json' | 'max_nesting_depth_exceeded', readonly message: string }

export function parseBoundedJsonBody(
  rawText: string,
  maxBytes: number = M3_OAUTH_LIMITS.maxRequestBytes,
  maxDepth: number = M3_OAUTH_LIMITS.maxJsonNestingDepth,
): BoundedJsonParseResult {
  const byteLength = new TextEncoder().encode(rawText).byteLength
  if (byteLength > maxBytes) {
    return {
      ok: false,
      code: 'payload_too_large',
      message: `Request body exceeds maximum size of ${maxBytes} bytes`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  }
  catch {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Request body must be valid JSON',
    }
  }
  const depthCheck = measureJsonNestingDepth(parsed, maxDepth)
  if (!depthCheck.ok) {
    return {
      ok: false,
      code: 'max_nesting_depth_exceeded',
      message: `JSON nesting depth exceeds maximum allowed depth of ${maxDepth}`,
    }
  }
  return { ok: true, data: parsed, byteLength }
}

const RAW_SECRET_REDACT_RE = /\b(?:m3a|m3r|m3c|m3s)_[A-Za-z0-9_-]{8,}\b/gu
const CONSENT_TOKEN_REDACT_RE = /\bm3ct_v1\.[A-Za-z0-9_-]+\.hmacv1_[a-f0-9]+\b/gu
const BEARER_HEADER_REDACT_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu

export function sanitizeOAuthLogOrError(message: string): string {
  return message
    .replace(CONSENT_TOKEN_REDACT_RE, '[redacted_m3_consent_token]')
    .replace(RAW_SECRET_REDACT_RE, '[redacted_m3_token]')
    .replace(BEARER_HEADER_REDACT_RE, 'Bearer [redacted]')
}

// ============================================================================
// Frozen 8-Tool MCP Manifest Projection (`tools/list`)
// ============================================================================

export interface M3McpToolManifestItem {
  readonly name: BuddsHarnessMcpToolName
  readonly description: string
  readonly inputSchema: {
    readonly type: 'object'
    readonly additionalProperties: false
    readonly properties: Record<string, { readonly type: string, readonly description: string }>
    readonly required?: readonly string[]
  }
  readonly annotations: {
    readonly contractVersion: typeof BUDDS_HARNESS_MCP_CONTRACT_VERSION
    readonly mode: 'read' | 'read_admit' | 'write' | 'write_score' | 'read_write'
    readonly requiredScope: M3OAuthScope
    readonly requiresIdempotencyKey: 'never' | 'optional' | 'always' | 'on_accept'
    readonly requiresConfirmationTokenOnConfirm: boolean
    readonly mutatesKnowledgeLayer: boolean
    readonly canAwardMastery: boolean
  }
}

const TOOL_DESCRIPTIONS: Readonly<Record<BuddsHarnessMcpToolName, string>> = Object.freeze({
  budds_start_day: 'Return today\'s energy-aware Personal University briefing, active subjects, overdue FSRS-7 reviews, priority session, and 15-minute Minimum Day option.',
  budds_get_session_context: 'Admit or resume a ready study session with permitted T0/T1 source excerpts, prior draft, and bounded Learner Brief.',
  budds_record_hint: 'Record a progressive assistance tier (H1..H4) against a pinned sessionRevision; blocked during sealed assessments.',
  budds_submit_attempt: 'Submit a learner response and confidence rating for authoritative Convex scoring and disclosure-permitted feedback.',
  budds_log_misconception: 'Append a structured advisory misconception observation to the learner\'s Support Layer without mutating mastery.',
  budds_save_session_draft: 'Persist partial session progress for clean handoff back to Budds Web or Mobile.',
  budds_manage_subject: 'Propose or confirm explicit learner-approved subject portfolio changes using a two-step confirmation token.',
  budds_reflow_week: 'Preview or accept deterministic weekly schedule reflow across active subjects with revision pinning.',
})

const TOOL_INPUT_SHAPES: Readonly<Record<BuddsHarnessMcpToolName, M3McpToolManifestItem['inputSchema']>> = Object.freeze({
  budds_start_day: {
    type: 'object',
    additionalProperties: false,
    properties: {
      energyMode: { type: 'string', description: 'Optional energy mode (full_45, standard_25, minimum_15).' },
      timezone: { type: 'string', description: 'Optional IANA timezone.' },
      localDate: { type: 'string', description: 'Optional YYYY-MM-DD local date.' },
    },
  },
  budds_get_session_context: {
    type: 'object',
    additionalProperties: false,
    required: ['studySessionId'],
    properties: {
      studySessionId: { type: 'string', description: 'Target Budds study session ID.' },
      idempotencyKey: { type: 'string', description: 'Optional idempotency key for session admission.' },
      includePriorDraft: { type: 'boolean', description: 'Whether to include prior saved session draft.' },
    },
  },
  budds_record_hint: {
    type: 'object',
    additionalProperties: false,
    required: ['idempotencyKey', 'studySessionId', 'expectedSessionRevision', 'hintTierCode'],
    properties: {
      idempotencyKey: { type: 'string', description: 'Required idempotency key.' },
      studySessionId: { type: 'string', description: 'Target Budds study session ID.' },
      expectedSessionRevision: { type: 'integer', description: 'Pinned session revision.' },
      hintTierCode: { type: 'string', description: 'Assistance tier (H1_question..H4_worked_solution).' },
      stepKey: { type: 'string', description: 'Optional step key within the session.' },
    },
  },
  budds_submit_attempt: {
    type: 'object',
    additionalProperties: false,
    required: ['idempotencyKey', 'studySessionId', 'expectedSessionRevision', 'expectedAssessmentRevision', 'response', 'confidence'],
    properties: {
      idempotencyKey: { type: 'string', description: 'Required idempotency key.' },
      studySessionId: { type: 'string', description: 'Target Budds study session ID.' },
      expectedSessionRevision: { type: 'integer', description: 'Pinned session revision.' },
      expectedAssessmentRevision: { type: 'integer', description: 'Pinned assessment revision.' },
      response: { type: 'string', description: 'Learner response text.' },
      confidence: { type: 'integer', description: 'Self-rated confidence (1..5).' },
      provenanceBasis: { type: 'string', description: 'Optional provenance basis (T0, T1, T2).' },
      localLabSummary: { type: 'object', description: 'Signed local lab outcome summary (budds_bridge lane only).' },
    },
  },
  budds_log_misconception: {
    type: 'object',
    additionalProperties: false,
    required: ['idempotencyKey', 'studySessionId', 'conceptId', 'pattern', 'triggerContext'],
    properties: {
      idempotencyKey: { type: 'string', description: 'Required idempotency key.' },
      studySessionId: { type: 'string', description: 'Target Budds study session ID.' },
      conceptId: { type: 'string', description: 'Target concept ID.' },
      pattern: { type: 'string', description: 'Concise misconception pattern description.' },
      triggerContext: { type: 'string', description: 'Observed tutoring trigger context.' },
    },
  },
  budds_save_session_draft: {
    type: 'object',
    additionalProperties: false,
    required: ['idempotencyKey', 'studySessionId', 'expectedSessionRevision', 'phase', 'draftText', 'activeStudySeconds'],
    properties: {
      idempotencyKey: { type: 'string', description: 'Required idempotency key.' },
      studySessionId: { type: 'string', description: 'Target Budds study session ID.' },
      expectedSessionRevision: { type: 'integer', description: 'Pinned session revision.' },
      phase: { type: 'string', description: 'Current session phase.' },
      draftText: { type: 'string', description: 'Learner partial draft text.' },
      activeStudySeconds: { type: 'integer', description: 'Elapsed active study seconds.' },
    },
  },
  budds_manage_subject: {
    type: 'object',
    additionalProperties: false,
    required: ['idempotencyKey', 'stage', 'action'],
    properties: {
      idempotencyKey: { type: 'string', description: 'Required idempotency key.' },
      stage: { type: 'string', description: 'propose or confirm.' },
      action: { type: 'string', description: 'Subject portfolio action.' },
      learningVoidId: { type: 'string', description: 'Target subject ID (required except enroll_proposal).' },
      subjectTitle: { type: 'string', description: 'Proposed subject title (required for enroll_proposal).' },
      priority: { type: 'string', description: 'Target priority (high, medium, low).' },
      targetWeeklyMinutes: { type: 'integer', description: 'Optional weekly study target in minutes.' },
      confirmationToken: { type: 'string', description: 'Server-issued cnf_* token required on stage=confirm.' },
    },
  },
  budds_reflow_week: {
    type: 'object',
    additionalProperties: false,
    required: ['mode'],
    properties: {
      mode: { type: 'string', description: 'preview or accept.' },
      idempotencyKey: { type: 'string', description: 'Required when mode=accept.' },
      previewRevision: { type: 'integer', description: 'Pinned preview revision required when mode=accept.' },
      weekStartLocalDate: { type: 'string', description: 'Optional YYYY-MM-DD week start date.' },
      reason: { type: 'string', description: 'Optional reflow reason.' },
    },
  },
})

export function buildMcpToolsList(): M3McpToolManifestItem[] {
  return BUDDS_HARNESS_MCP_TOOLS.map((toolName) => {
    const descriptor = BUDDS_HARNESS_TOOL_MANIFEST[toolName]
    return {
      name: toolName,
      description: TOOL_DESCRIPTIONS[toolName],
      inputSchema: TOOL_INPUT_SHAPES[toolName],
      annotations: {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        mode: descriptor.mode,
        requiredScope: requiredScopeForMcpTool(toolName),
        requiresIdempotencyKey: descriptor.requiresIdempotencyKey,
        requiresConfirmationTokenOnConfirm: descriptor.requiresConfirmationTokenOnConfirm,
        mutatesKnowledgeLayer: descriptor.mutatesKnowledgeLayer,
        canAwardMastery: descriptor.canAwardMastery,
      },
    }
  })
}

export function buildMcpInitializeResult() {
  return {
    protocolVersion: M3_MCP_PROTOCOL_VERSION,
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    serverInfo: {
      name: 'budds-harness-mcp',
      version: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
    },
    instructions: 'Budds Personal University Remote MCP Server (budds.harness-mcp.v1). Use Budds tools to read permitted study context and record practice; Budds Convex remains authoritative for mastery and scoring.',
  }
}
