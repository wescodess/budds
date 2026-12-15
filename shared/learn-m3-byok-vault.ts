import { z } from 'zod'
import {
  BYOK_CONNECTION_SOURCES,
  BYOK_ENVELOPE_VERSION,
  BYOK_PROVIDERS,
  bytesToBase64Url,
  generatePkceS256Pair,
  type ByokConnectionSource,
  type ByokProvider,
} from './learn-m3-byok-crypto'
import { isSafeHarnessText } from './learn-m3-harness-mcp'

/**
 * Pure Milestone M3 BYOK Vault, OpenRouter OAuth PKCE & Internal Bridge
 * Contract (`learn-v2.m3-byok-vault.v1`).
 *
 * ZERO Convex, Nitro, or Node runtime imports so this contract is shared
 * identically across Convex V8 queries/mutations/HTTP actions, Nitro edge
 * routes, and unit/integration tests.
 */

export const M3_BYOK_BRIDGE_PATH = '/learn-m3/byok/bridge' as const
export const M3_BYOK_OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth' as const
export const M3_BYOK_OPENROUTER_SESSION_COOKIE = 'budds_m3_openrouter_pkce_binding' as const
export const M3_BYOK_OPENROUTER_COOKIE_PATH = '/api/learn/m3/byok/openrouter' as const
export const M3_BYOK_DEFAULT_CALLBACK_PATH = '/app/settings/harness' as const
export const M3_BYOK_REDACTED_PLACEHOLDER = 'revoked' as const

export const M3_BYOK_PKCE_MIN_TTL_MS = 1_000 as const
export const M3_BYOK_PKCE_MAX_TTL_MS = 10 * 60 * 1_000
export const M3_BYOK_BRIDGE_MAX_REQUEST_BYTES = 65_536 as const
export const M3_BYOK_BRIDGE_MAX_NESTING_DEPTH = 8 as const
export const M3_BYOK_ROUTE_MAX_REQUEST_BYTES = 32_768 as const
export const M3_BYOK_ROUTE_MAX_NESTING_DEPTH = 6 as const

export const M3_BYOK_PROVIDER_PRIORITY: readonly ByokProvider[] = Object.freeze([
  'openrouter',
  'anthropic',
  'openai',
  'gemini',
] as const)

export const M3_BYOK_DEFAULT_TUTOR_MODEL_BY_PROVIDER: Readonly<Record<ByokProvider, string>> = Object.freeze({
  openrouter: 'anthropic/claude-sonnet-5.5',
  openai: 'gpt-5.4-mini',
  anthropic: 'claude-sonnet-5-5',
  gemini: 'gemini-4-neon',
})

export const BYOK_KEY_ID_LOOKUP_RE = /^[A-Za-z0-9._:-]{4,128}$/u
export const BYOK_GENERATED_KEY_ID_RE = /^byok_(?:dk|or)_[A-Za-z0-9_-]{16,96}$/u
export const BYOK_KEY_VERSION_STRING_RE = /^v[1-9]\d*$/u
export const BYOK_NONCE_BASE64URL_RE = /^[A-Za-z0-9_-]{16}$/u
export const BYOK_CIPHERTEXT_BASE64URL_RE = /^[A-Za-z0-9_-]{23,21867}$/u
export const BYOK_HEX_64_LOWER_RE = /^[0-9a-f]{64}$/u
export const BYOK_MASKED_SUFFIX_RE = /^\*{4}[!-~]{0,4}$/u
export const BYOK_PKCE_STATE_RE = /^[A-Za-z0-9._~-]{16,256}$/u
export const BYOK_PKCE_CODE_RE = /^[!-~]{1,2048}$/u
export const BYOK_PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/u
export const BYOK_API_KEY_RE = /^[!-~]{8,4096}$/u
const SAFE_CALLBACK_PATH_RE = /^\/app(?:\/[A-Za-z0-9._-]+){1,8}$/u
const CONVEX_USER_ID_RE = /^[A-Za-z0-9_;:-]{3,128}$/u

export const generateOpenRouterPkcePair = generatePkceS256Pair

/**
 * Generates a server-issued opaque BYOK credential keyId encoding its
 * connection source (`byok_dk_*` for direct API keys, `byok_or_*` for
 * OpenRouter PKCE) so AAD binding cryptographically prevents source replay.
 */
export function generateByokKeyId(source: ByokConnectionSource): string {
  const bytes = new Uint8Array(18)
  globalThis.crypto.getRandomValues(bytes)
  const prefix = source === 'openrouter_pkce' ? 'byok_or_' : 'byok_dk_'
  return `${prefix}${bytesToBase64Url(bytes)}`
}

/**
 * Generates a 256-bit cryptographically random session-binding nonce for
 * OpenRouter PKCE HttpOnly cookie binding.
 */
export function generateByokSessionBindingNonce(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return bytesToBase64Url(bytes)
}

function isLoopbackHttpOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin)
    return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  }
  catch {
    return false
  }
}

/**
 * Strictly validates an OpenRouter PKCE callback URL against trusted first-party
 * Budds app origins and safe `/app/...` paths. Prevents open redirects, scheme
 * smuggling, path traversal, userinfo injection, and query/fragment smuggling.
 */
export function resolveValidatedByokCallbackUrl(input: {
  readonly requestedUrl?: string
  readonly trustedOrigins: readonly string[]
  readonly defaultOrigin: string
}): { readonly ok: true, readonly callbackUrl: string } | { readonly ok: false, readonly message: string } {
  const normalizedTrustedOrigins = new Set<string>()
  for (const rawOrigin of input.trustedOrigins) {
    try {
      const parsed = new URL(rawOrigin)
      if (parsed.protocol === 'https:' || isLoopbackHttpOrigin(parsed.origin)) {
        normalizedTrustedOrigins.add(parsed.origin)
      }
    }
    catch {
      // Ignore malformed env origins.
    }
  }

  let normalizedDefaultOrigin: string
  try {
    const parsedDefault = new URL(input.defaultOrigin)
    if (parsedDefault.protocol !== 'https:' && !isLoopbackHttpOrigin(parsedDefault.origin)) {
      return { ok: false, message: 'Trusted app origin is not configured securely' }
    }
    normalizedDefaultOrigin = parsedDefault.origin
    normalizedTrustedOrigins.add(normalizedDefaultOrigin)
  }
  catch {
    return { ok: false, message: 'Trusted app origin is invalid' }
  }

  const candidateRaw = input.requestedUrl === undefined
    ? `${normalizedDefaultOrigin}${M3_BYOK_DEFAULT_CALLBACK_PATH}`
    : input.requestedUrl.trim()

  if (
    candidateRaw.length === 0
    || candidateRaw.length > 256
    || !isSafeHarnessText(candidateRaw)
    || candidateRaw.includes('\\')
    || candidateRaw.includes('..')
    || candidateRaw.includes('?')
    || candidateRaw.includes('#')
  ) {
    return { ok: false, message: 'Callback URL is invalid' }
  }

  let parsedCandidate: URL
  try {
    parsedCandidate = candidateRaw.startsWith('/')
      ? new URL(candidateRaw, normalizedDefaultOrigin)
      : new URL(candidateRaw)
  }
  catch {
    return { ok: false, message: 'Callback URL must be a valid URL' }
  }

  if (
    parsedCandidate.username !== ''
    || parsedCandidate.password !== ''
    || parsedCandidate.search !== ''
    || parsedCandidate.hash !== ''
  ) {
    return { ok: false, message: 'Callback URL must not include credentials, query params, or fragments' }
  }

  if (!normalizedTrustedOrigins.has(parsedCandidate.origin)) {
    return { ok: false, message: 'Callback URL origin is not trusted' }
  }

  if (parsedCandidate.protocol !== 'https:' && !isLoopbackHttpOrigin(parsedCandidate.origin)) {
    return { ok: false, message: 'Callback URL must use HTTPS' }
  }

  if (!SAFE_CALLBACK_PATH_RE.test(parsedCandidate.pathname)) {
    return { ok: false, message: 'Callback URL path is not permitted' }
  }

  const canonical = `${parsedCandidate.origin}${parsedCandidate.pathname}`
  if (!candidateRaw.startsWith('/') && parsedCandidate.href !== canonical) {
    return { ok: false, message: 'Callback URL must be canonical' }
  }

  return { ok: true, callbackUrl: canonical }
}

/**
 * Constructs the canonical OpenRouter OAuth PKCE S256 authorization URL.
 * Embeds the opaque `state` parameter on the validated first-party `callback_url`
 * so OpenRouter preserves it alongside the returned `?code=...` query parameter.
 */
export function buildOpenRouterPkceAuthorizationUrl(input: {
  readonly callbackUrl: string
  readonly codeChallenge: string
  readonly state: string
}): string {
  const callbackWithState = new URL(input.callbackUrl)
  callbackWithState.searchParams.set('state', input.state)

  const authUrl = new URL(M3_BYOK_OPENROUTER_AUTH_URL)
  authUrl.searchParams.set('callback_url', callbackWithState.toString())
  authUrl.searchParams.set('code_challenge', input.codeChallenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  return authUrl.toString()
}

// ============================================================================
// Strict Wire Schemas (Nitro Routes & Internal Convex Bridge)
// ============================================================================

export const byokProviderSchema = z.enum(BYOK_PROVIDERS)
export const byokConnectionSourceSchema = z.enum(BYOK_CONNECTION_SOURCES)

export const m3ByokSaveCredentialRequestSchema = z.object({
  provider: byokProviderSchema,
  apiKey: z.string().regex(BYOK_API_KEY_RE, 'API key must be 8..4096 printable ASCII characters with no whitespace'),
  activateLane: z.boolean().optional(),
  strictZeroDataRetention: z.boolean().optional(),
  fallbackToOpenWeight: z.boolean().optional(),
}).strict()

export type M3ByokSaveCredentialRequest = z.infer<typeof m3ByokSaveCredentialRequestSchema>

export const m3ByokRevokeCredentialRequestSchema = z.object({
  keyId: z.string().regex(BYOK_KEY_ID_LOOKUP_RE, 'Invalid BYOK keyId format').optional(),
  provider: byokProviderSchema.optional(),
}).strict().superRefine((data, ctx) => {
  if (data.keyId === undefined && data.provider === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['keyId'],
      message: 'Either keyId or provider is required to revoke a BYOK credential',
    })
  }
})

export type M3ByokRevokeCredentialRequest = z.infer<typeof m3ByokRevokeCredentialRequestSchema>

export const m3ByokOpenRouterStartRequestSchema = z.object({
  callbackUrl: z.string().min(1).max(256).refine(isSafeHarnessText, 'Invalid callbackUrl').optional(),
}).strict()

export type M3ByokOpenRouterStartRequest = z.infer<typeof m3ByokOpenRouterStartRequestSchema>

export const m3ByokOpenRouterCallbackRequestSchema = z.object({
  code: z.string().regex(BYOK_PKCE_CODE_RE, 'Invalid OpenRouter authorization code'),
  state: z.string().regex(BYOK_PKCE_STATE_RE, 'Invalid OpenRouter authorization state'),
  callbackUrl: z.string().min(1).max(256).refine(isSafeHarnessText, 'Invalid callbackUrl').optional(),
  activateLane: z.boolean().optional(),
  strictZeroDataRetention: z.boolean().optional(),
  fallbackToOpenWeight: z.boolean().optional(),
}).strict()

export type M3ByokOpenRouterCallbackRequest = z.infer<typeof m3ByokOpenRouterCallbackRequestSchema>

export const m3ByokBridgePayloadSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('store_credential'),
    userId: z.string().regex(CONVEX_USER_ID_RE, 'Invalid userId'),
    keyId: z.string().regex(BYOK_GENERATED_KEY_ID_RE, 'Invalid keyId'),
    provider: byokProviderSchema,
    connectionSource: byokConnectionSourceSchema,
    envelopeVersion: z.literal(BYOK_ENVELOPE_VERSION),
    keyVersion: z.string().regex(BYOK_KEY_VERSION_STRING_RE, 'Invalid keyVersion'),
    ciphertext: z.string().regex(BYOK_CIPHERTEXT_BASE64URL_RE, 'Invalid ciphertext'),
    nonce: z.string().regex(BYOK_NONCE_BASE64URL_RE, 'Invalid nonce'),
    aadDigest: z.string().regex(BYOK_HEX_64_LOWER_RE, 'Invalid aadDigest'),
    maskedSuffix: z.string().regex(BYOK_MASKED_SUFFIX_RE, 'Invalid maskedSuffix'),
    activateLane: z.boolean().optional(),
    strictZeroDataRetention: z.boolean().optional(),
    fallbackToOpenWeight: z.boolean().optional(),
  }).strict(),
  z.object({
    operation: z.literal('read_active_envelope'),
    userId: z.string().regex(CONVEX_USER_ID_RE, 'Invalid userId'),
    provider: byokProviderSchema.optional(),
  }).strict(),
  z.object({
    operation: z.literal('create_pkce_tx'),
    userId: z.string().regex(CONVEX_USER_ID_RE, 'Invalid userId'),
    stateDigest: z.string().regex(BYOK_HEX_64_LOWER_RE, 'Invalid stateDigest'),
    redirectUri: z.string().min(1).max(256).refine(isSafeHarnessText, 'Invalid redirectUri'),
    codeChallenge: z.string().regex(BYOK_PKCE_CHALLENGE_RE, 'Invalid codeChallenge'),
    encryptedVerifier: z.string().regex(BYOK_CIPHERTEXT_BASE64URL_RE, 'Invalid encryptedVerifier'),
    verifierNonce: z.string().regex(BYOK_NONCE_BASE64URL_RE, 'Invalid verifierNonce'),
    verifierKeyVersion: z.string().regex(BYOK_KEY_VERSION_STRING_RE, 'Invalid verifierKeyVersion'),
    sessionBindingDigest: z.string().regex(BYOK_HEX_64_LOWER_RE, 'Invalid sessionBindingDigest'),
    ttlMs: z.number().int().min(M3_BYOK_PKCE_MIN_TTL_MS).max(M3_BYOK_PKCE_MAX_TTL_MS).optional(),
  }).strict(),
  z.object({
    operation: z.literal('consume_pkce_tx'),
    userId: z.string().regex(CONVEX_USER_ID_RE, 'Invalid userId'),
    stateDigest: z.string().regex(BYOK_HEX_64_LOWER_RE, 'Invalid stateDigest'),
    sessionBindingDigest: z.string().regex(BYOK_HEX_64_LOWER_RE, 'Invalid sessionBindingDigest'),
    redirectUri: z.string().min(1).max(256).refine(isSafeHarnessText, 'Invalid redirectUri'),
  }).strict(),
  z.object({
    operation: z.literal('revoke_credential'),
    userId: z.string().regex(CONVEX_USER_ID_RE, 'Invalid userId'),
    keyId: z.string().regex(BYOK_KEY_ID_LOOKUP_RE, 'Invalid keyId').optional(),
    provider: byokProviderSchema.optional(),
  }).strict().superRefine((data, ctx) => {
    if (data.keyId === undefined && data.provider === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['keyId'],
        message: 'Either keyId or provider is required',
      })
    }
  }),
])

export type M3ByokBridgePayload = z.infer<typeof m3ByokBridgePayloadSchema>
