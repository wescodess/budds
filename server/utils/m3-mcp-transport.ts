import type { H3Event } from 'h3'
import { getConvexSiteUrl, toConvexSiteUrl } from './convex-site-url'
import { readConfiguredRuntimeValue } from './runtime-config'
import {
  assertValidSigningSecret,
  computeKeyedPurposeDigest,
  decodeBase64Url,
  encodeBase64Url,
  isApprovedMcpOrigin,
  isValidKeyedDigest,
  M3_OAUTH_BRIDGE_PATH,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_DIGEST_PURPOSES,
  M3_OAUTH_LIFETIMES_MS,
  M3_OAUTH_LIMITS,
  m3OAuthConsentTokenPayloadSchema,
  parseAndValidateOAuthScopes,
  parseBoundedJsonBody,
  sanitizeOAuthLogOrError,
  signInternalBridgeRequest,
  timingSafeEqualStrings,
  type M3_OAUTH_CANONICAL_RESOURCE,
  type M3InternalBridgePayload,
  type M3OAuthConsentTokenPayload,
  type M3OAuthDigestPurpose,
  type M3OAuthScope,
} from '../../shared/learn-m3-oauth-mcp'

export interface M3TransportRuntimeLimits {
  readonly maxRequestBytes: number
  readonly maxJsonNestingDepth: number
  readonly maxConcurrentGlobal: number
  readonly maxConcurrentPerKey: number
  readonly rateWindowMs: number
  readonly rateLimitPerIp: number
  readonly rateLimitPerKey: number
  readonly bridgeTimeoutMs: number
}

const DEFAULT_TRANSPORT_LIMITS: M3TransportRuntimeLimits = Object.freeze({
  maxRequestBytes: M3_OAUTH_LIMITS.maxRequestBytes,
  maxJsonNestingDepth: M3_OAUTH_LIMITS.maxJsonNestingDepth,
  maxConcurrentGlobal: M3_OAUTH_LIMITS.maxConcurrentRequestsGlobal,
  maxConcurrentPerKey: M3_OAUTH_LIMITS.maxConcurrentRequestsPerGrant,
  rateWindowMs: 60_000,
  rateLimitPerIp: 60,
  rateLimitPerKey: 45,
  bridgeTimeoutMs: 15_000,
})

const MAX_TRACKED_BUCKETS = 4_096
const FORBIDDEN_FORM_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function clearCorsOriginHeader(event: H3Event): void {
  if (typeof removeResponseHeader === 'function') {
    removeResponseHeader(event, 'Access-Control-Allow-Origin')
  }
  else {
    event.node?.res?.removeHeader?.('Access-Control-Allow-Origin')
  }
}

interface RateBucket {
  count: number
  resetAt: number
}

let activeLimits: M3TransportRuntimeLimits = DEFAULT_TRANSPORT_LIMITS
let activeGlobalConcurrency = 0
const activeKeyConcurrency = new Map<string, number>()
const rateBuckets = new Map<string, RateBucket>()

export function getM3TransportLimits(): M3TransportRuntimeLimits {
  return activeLimits
}

export function configureM3TransportLimitsForTests(overrides: Partial<M3TransportRuntimeLimits> | null): void {
  activeLimits = overrides ? Object.freeze({ ...DEFAULT_TRANSPORT_LIMITS, ...overrides }) : DEFAULT_TRANSPORT_LIMITS
}

export function resetM3TransportStateForTests(): void {
  activeLimits = DEFAULT_TRANSPORT_LIMITS
  activeGlobalConcurrency = 0
  activeKeyConcurrency.clear()
  rateBuckets.clear()
}

export function applyM3NoStoreHeaders(event: H3Event): void {
  if (typeof setResponseHeader !== 'function') return
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Vary', 'Origin, Authorization')
}

export function extractClientIpKey(event: H3Event): string {
  const cfIp = getRequestHeader(event, 'cf-connecting-ip')?.trim()
  if (cfIp) return `ip:${cfIp.slice(0, 64)}`
  const forwarded = getRequestHeader(event, 'x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) return `ip:${forwarded.slice(0, 64)}`
  return 'ip:unknown'
}

export function enforceM3OriginPolicy(
  event: H3Event,
  options: {
    readonly allowSiteOrigin?: boolean
    readonly firstPartyOnly?: boolean
    readonly setCorsHeader?: boolean
  } = {},
): { readonly ok: true } | { readonly ok: false, readonly status: 403, readonly body: Record<string, string> } {
  if (options.firstPartyOnly) {
    const rawSecFetchSite = getRequestHeader(event, 'sec-fetch-site')
    if (rawSecFetchSite !== undefined && rawSecFetchSite.trim().toLowerCase() !== 'same-origin') {
      clearCorsOriginHeader(event)
      setResponseStatus(event, 403)
      return {
        ok: false,
        status: 403,
        body: {
          error: 'invalid_origin',
          error_description: 'Only same-origin browser requests are permitted for Budds OAuth browser actions',
        },
      }
    }
  }

  const origin = getRequestHeader(event, 'origin')?.trim()
  if (!origin) {
    if (options.firstPartyOnly) {
      clearCorsOriginHeader(event)
      setResponseStatus(event, 403)
      return {
        ok: false,
        status: 403,
        body: {
          error: 'invalid_origin',
          error_description: 'First-party Origin header is required for Budds OAuth browser actions',
        },
      }
    }
    return { ok: true }
  }

  let allowed = options.firstPartyOnly
    ? origin === M3_OAUTH_CANONICAL_ISSUER
    : isApprovedMcpOrigin(origin)
  if (!allowed && options.allowSiteOrigin) {
    const config = useRuntimeConfig(event)
    const configuredSiteUrl = readConfiguredRuntimeValue(
      config?.public?.siteUrl ?? config?.siteUrl,
      'SITE_URL',
      'NUXT_PUBLIC_SITE_URL',
    )
    if (configuredSiteUrl) {
      try {
        allowed = new URL(configuredSiteUrl).origin === origin
      }
      catch {
        allowed = false
      }
    }
  }

  if (!allowed) {
    clearCorsOriginHeader(event)
    setResponseStatus(event, 403)
    return {
      ok: false,
      status: 403,
      body: {
        error: 'invalid_origin',
        error_description: 'Request origin is not permitted for Budds Remote MCP',
      },
    }
  }

  if (options.setCorsHeader !== false) {
    setResponseHeader(event, 'Access-Control-Allow-Origin', origin)
  }
  return { ok: true }
}

function consumeRateBucket(bucketKey: string, limit: number, now: number, windowMs: number): { allowed: boolean, retryAfterSeconds: number } {
  const existing = rateBuckets.get(bucketKey)
  if (!existing || existing.resetAt <= now) {
    if (rateBuckets.size >= MAX_TRACKED_BUCKETS) {
      for (const [key, entry] of rateBuckets.entries()) {
        if (entry.resetAt <= now) rateBuckets.delete(key)
      }
      if (rateBuckets.size >= MAX_TRACKED_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value
        if (oldestKey !== undefined) rateBuckets.delete(oldestKey)
      }
    }
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs })
    return { allowed: true, retryAfterSeconds: 0 }
  }
  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    }
  }
  existing.count += 1
  return { allowed: true, retryAfterSeconds: 0 }
}

export function enforceM3KeyRateLimit(
  event: H3Event,
  scope: 'oauth_register' | 'oauth_authorize' | 'oauth_token' | 'oauth_revoke' | 'mcp_rpc',
  secondaryKey: string,
): { readonly ok: true } | { readonly ok: false, readonly status: 429, readonly body: Record<string, string> } {
  const now = Date.now()
  const limits = activeLimits
  const keyLimit = scope === 'oauth_token'
    ? Math.min(20, limits.rateLimitPerKey)
    : limits.rateLimitPerKey
  const keyCheck = consumeRateBucket(`${scope}:key:${secondaryKey}`, keyLimit, now, limits.rateWindowMs)
  if (!keyCheck.allowed) {
    setResponseHeader(event, 'Retry-After', keyCheck.retryAfterSeconds)
    setResponseStatus(event, 429)
    return {
      ok: false,
      status: 429,
      body: {
        error: 'rate_limit_exceeded',
        error_description: 'Client or grant rate limit exceeded; retry later',
      },
    }
  }
  return { ok: true }
}

export function enforceM3RateLimit(
  event: H3Event,
  scope: 'oauth_register' | 'oauth_authorize' | 'oauth_token' | 'oauth_revoke' | 'mcp_rpc',
  secondaryKey?: string,
): { readonly ok: true } | { readonly ok: false, readonly status: 429, readonly body: Record<string, string> } {
  const now = Date.now()
  const limits = activeLimits
  const ipKey = extractClientIpKey(event)

  const ipLimit = scope === 'oauth_register'
    ? Math.min(10, limits.rateLimitPerIp)
    : scope === 'oauth_authorize'
      ? Math.min(20, limits.rateLimitPerIp)
      : scope === 'oauth_token' || scope === 'oauth_revoke'
        ? Math.min(30, limits.rateLimitPerIp)
        : limits.rateLimitPerIp

  const ipCheck = consumeRateBucket(`${scope}:${ipKey}`, ipLimit, now, limits.rateWindowMs)
  if (!ipCheck.allowed) {
    setResponseHeader(event, 'Retry-After', ipCheck.retryAfterSeconds)
    setResponseStatus(event, 429)
    return {
      ok: false,
      status: 429,
      body: {
        error: 'rate_limit_exceeded',
        error_description: 'Too many requests; retry later',
      },
    }
  }

  if (secondaryKey) {
    return enforceM3KeyRateLimit(event, scope, secondaryKey)
  }

  return { ok: true }
}

export function acquireM3ConcurrencySlot(
  event: H3Event,
  concurrencyKey: string,
): { readonly ok: true, readonly release: () => void } | { readonly ok: false, readonly status: 429, readonly body: Record<string, string> } {
  const limits = activeLimits
  const currentForKey = activeKeyConcurrency.get(concurrencyKey) ?? 0
  if (activeGlobalConcurrency >= limits.maxConcurrentGlobal || currentForKey >= limits.maxConcurrentPerKey) {
    setResponseHeader(event, 'Retry-After', 1)
    setResponseStatus(event, 429)
    return {
      ok: false,
      status: 429,
      body: {
        error: 'concurrency_limit_exceeded',
        error_description: 'Too many concurrent requests in flight',
      },
    }
  }

  activeGlobalConcurrency += 1
  activeKeyConcurrency.set(concurrencyKey, currentForKey + 1)
  let released = false
  return {
    ok: true,
    release: () => {
      if (released) return
      released = true
      activeGlobalConcurrency = Math.max(0, activeGlobalConcurrency - 1)
      const remaining = (activeKeyConcurrency.get(concurrencyKey) ?? 1) - 1
      if (remaining <= 0) activeKeyConcurrency.delete(concurrencyKey)
      else activeKeyConcurrency.set(concurrencyKey, remaining)
    },
  }
}

function toUint8ArrayChunk(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk
  if (typeof chunk === 'string') return new TextEncoder().encode(chunk)
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk)
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  return new Uint8Array(0)
}

function concatUint8Arrays(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

export async function readBoundedRawRequestText(
  event: H3Event,
  maxBytes: number = activeLimits.maxRequestBytes,
): Promise<
  | { readonly ok: true, readonly rawText: string, readonly byteLength: number }
  | { readonly ok: false, readonly status: 413 | 400, readonly body: Record<string, string> }
> {
  const contentLengthRaw = getRequestHeader(event, 'content-length')
  if (contentLengthRaw !== undefined) {
    const parsedLength = Number(contentLengthRaw)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      setResponseStatus(event, 413)
      return {
        ok: false,
        status: 413,
        body: {
          error: 'payload_too_large',
          error_description: `Request exceeds maximum size of ${maxBytes} bytes`,
        },
      }
    }
  }

  const webStream = event.web?.request?.body
    ?? (typeof getRequestWebStream === 'function' ? getRequestWebStream(event) : undefined)

  if (webStream && typeof (webStream as ReadableStream<unknown>).getReader === 'function') {
    const reader = (webStream as ReadableStream<unknown>).getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const bytes = toUint8ArrayChunk(value)
        if (bytes.byteLength === 0) continue
        totalBytes += bytes.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          if (!event.web?.request?.body && typeof event.node?.req?.destroy === 'function') {
            event.node.req.destroy()
          }
          setResponseStatus(event, 413)
          return {
            ok: false,
            status: 413,
            body: {
              error: 'payload_too_large',
              error_description: `Request exceeds maximum size of ${maxBytes} bytes`,
            },
          }
        }
        chunks.push(bytes)
      }
    }
    finally {
      reader.releaseLock()
    }

    if (totalBytes === 0) {
      setResponseStatus(event, 400)
      return {
        ok: false,
        status: 400,
        body: {
          error: 'invalid_request',
          error_description: 'Request body is required',
        },
      }
    }
    const combined = concatUint8Arrays(chunks, totalBytes)
    return {
      ok: true,
      rawText: new TextDecoder().decode(combined),
      byteLength: totalBytes,
    }
  }

  // Fallback for synthetic H3Event test mocks without a Web ReadableStream.
  const rawBuffer = await readRawBody(event, false)
  if (!rawBuffer || rawBuffer.byteLength === 0) {
    setResponseStatus(event, 400)
    return {
      ok: false,
      status: 400,
      body: {
        error: 'invalid_request',
        error_description: 'Request body is required',
      },
    }
  }
  if (rawBuffer.byteLength > maxBytes) {
    setResponseStatus(event, 413)
    return {
      ok: false,
      status: 413,
      body: {
        error: 'payload_too_large',
        error_description: `Request exceeds maximum size of ${maxBytes} bytes`,
      },
    }
  }
  return {
    ok: true,
    rawText: new TextDecoder().decode(rawBuffer),
    byteLength: rawBuffer.byteLength,
  }
}

export async function readBoundedJsonRequestBody(
  event: H3Event,
): Promise<
  | { readonly ok: true, readonly data: unknown }
  | { readonly ok: false, readonly status: 400 | 413, readonly body: Record<string, string> }
> {
  const raw = await readBoundedRawRequestText(event, activeLimits.maxRequestBytes)
  if (!raw.ok) return raw
  const parsed = parseBoundedJsonBody(raw.rawText, activeLimits.maxRequestBytes, activeLimits.maxJsonNestingDepth)
  if (!parsed.ok) {
    const status = parsed.code === 'payload_too_large' ? 413 : 400
    setResponseStatus(event, status)
    return {
      ok: false,
      status,
      body: {
        error: parsed.code,
        error_description: parsed.message,
      },
    }
  }
  return { ok: true, data: parsed.data }
}

/**
 * Parses either `application/x-www-form-urlencoded` (RFC 6749 §4.1.3) or
 * `application/json` within strict byte and nesting-depth bounds.
 */
export async function readBoundedOAuthFormOrJsonBody(
  event: H3Event,
): Promise<
  | { readonly ok: true, readonly data: unknown }
  | { readonly ok: false, readonly status: 400 | 413, readonly body: Record<string, string> }
> {
  const raw = await readBoundedRawRequestText(event, activeLimits.maxRequestBytes)
  if (!raw.ok) return raw

  const contentType = (getRequestHeader(event, 'content-type') ?? '').toLowerCase()
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(raw.rawText)
    const obj: Record<string, string> = Object.create(null) as Record<string, string>
    let entryCount = 0
    for (const [key, value] of params.entries()) {
      entryCount += 1
      if (entryCount > 32) {
        setResponseStatus(event, 400)
        return {
          ok: false,
          status: 400,
          body: {
            error: 'invalid_request',
            error_description: 'Too many form parameters',
          },
        }
      }
      if (FORBIDDEN_FORM_KEYS.has(key)) {
        setResponseStatus(event, 400)
        return {
          ok: false,
          status: 400,
          body: {
            error: 'invalid_request',
            error_description: 'Forbidden form parameter name',
          },
        }
      }
      if (Object.hasOwn(obj, key)) {
        setResponseStatus(event, 400)
        return {
          ok: false,
          status: 400,
          body: {
            error: 'invalid_request',
            error_description: `Duplicate parameter "${key}" is not permitted`,
          },
        }
      }
      obj[key] = value
    }
    return { ok: true, data: obj }
  }

  const parsed = parseBoundedJsonBody(raw.rawText, activeLimits.maxRequestBytes, activeLimits.maxJsonNestingDepth)
  if (!parsed.ok) {
    const status = parsed.code === 'payload_too_large' ? 413 : 400
    setResponseStatus(event, status)
    return {
      ok: false,
      status,
      body: {
        error: parsed.code,
        error_description: parsed.message,
      },
    }
  }
  return { ok: true, data: parsed.data }
}

function readM3OAuthHmacKeyFromEnv():
  | { readonly ok: true, readonly key: string }
  | { readonly ok: false, readonly status: 503, readonly body: Record<string, string> } {
  const hmacKey = readConfiguredRuntimeValue(undefined, 'M3_OAUTH_TOKEN_HMAC_KEY')
  try {
    return {
      ok: true,
      key: assertValidSigningSecret(hmacKey, 'M3_OAUTH_TOKEN_HMAC_KEY'),
    }
  }
  catch {
    return {
      ok: false,
      status: 503,
      body: {
        error: 'server_error',
        error_description: 'OAuth token signing service is not configured',
      },
    }
  }
}

export async function computeM3TokenDigestFromEnv(
  purpose: M3OAuthDigestPurpose,
  rawToken: string,
): Promise<
  | { readonly ok: true, readonly digest: string }
  | { readonly ok: false, readonly status: 503, readonly body: Record<string, string> }
> {
  const keyResult = readM3OAuthHmacKeyFromEnv()
  if (!keyResult.ok) return keyResult
  try {
    const digest = await computeKeyedPurposeDigest(keyResult.key, purpose, rawToken)
    return { ok: true, digest }
  }
  catch {
    return {
      ok: false,
      status: 503,
      body: {
        error: 'server_error',
        error_description: 'OAuth token signing service is not configured',
      },
    }
  }
}

const CONSENT_TOKEN_PREFIX = 'm3ct_v1'
const CONSENT_TOKEN_MAX_CLOCK_SKEW_MS = 30_000

export interface M3OAuthConsentTokenIssueInput {
  readonly ownerDigest: string
  readonly clientId: string
  readonly redirectUri: string
  readonly resource: typeof M3_OAUTH_CANONICAL_RESOURCE
  readonly issuer: typeof M3_OAUTH_CANONICAL_ISSUER
  readonly codeChallenge: string
  readonly codeChallengeMethod: 'S256'
  readonly state: string
  readonly scopes: readonly M3OAuthScope[]
  readonly now?: number
}

export interface M3OAuthConsentTokenExpectedBinding {
  readonly clientId: string
  readonly redirectUri: string
  readonly resource: string
  readonly issuer: string
  readonly codeChallenge: string
  readonly codeChallengeMethod: 'S256'
  readonly state: string
  readonly scopes: readonly M3OAuthScope[]
  readonly now?: number
}

function invalidConsentTokenResult(description: string): {
  readonly ok: false
  readonly status: 400
  readonly body: Record<string, string>
} {
  return {
    ok: false,
    status: 400,
    body: {
      error: 'invalid_request',
      error_description: description,
    },
  }
}

/**
 * Issues a short-lived HMAC-SHA256 signed consent token binding `GET /api/mcp/oauth/authorize`
 * rendering to the authenticated learner's `ownerDigest` and exact OAuth request parameters.
 */
export async function issueM3OAuthConsentToken(
  input: M3OAuthConsentTokenIssueInput,
): Promise<
  | { readonly ok: true, readonly token: string, readonly payload: M3OAuthConsentTokenPayload }
  | { readonly ok: false, readonly status: 400 | 503, readonly body: Record<string, string> }
> {
  const keyResult = readM3OAuthHmacKeyFromEnv()
  if (!keyResult.ok) return keyResult

  const normalizedScopes = parseAndValidateOAuthScopes(input.scopes)
  if (!normalizedScopes.ok) {
    return invalidConsentTokenResult(normalizedScopes.error)
  }

  const now = input.now ?? Date.now()
  const parsedPayload = m3OAuthConsentTokenPayloadSchema.safeParse({
    v: 1,
    ownerDigest: input.ownerDigest,
    clientId: input.clientId,
    redirectUri: input.redirectUri,
    resource: input.resource,
    issuer: input.issuer,
    codeChallenge: input.codeChallenge,
    codeChallengeMethod: input.codeChallengeMethod,
    state: input.state,
    scopes: normalizedScopes.scopes,
    iat: now,
    exp: now + M3_OAUTH_LIFETIMES_MS.consentTokenTtlMs,
  })
  if (!parsedPayload.success) {
    return invalidConsentTokenResult('Invalid OAuth consent token payload')
  }

  const encodedPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(parsedPayload.data)))
  const signature = await computeKeyedPurposeDigest(
    keyResult.key,
    M3_OAUTH_DIGEST_PURPOSES.consentToken,
    encodedPayload,
  )

  return {
    ok: true,
    token: `${CONSENT_TOKEN_PREFIX}.${encodedPayload}.${signature}`,
    payload: parsedPayload.data,
  }
}

/**
 * Verifies a server-issued `consent_token` signature (constant-time, MAC-before-parse),
 * expiry window, and exact parameter equality against the submitted POST consent request.
 */
export async function verifyM3OAuthConsentToken(
  rawToken: string,
  expected: M3OAuthConsentTokenExpectedBinding,
): Promise<
  | { readonly ok: true, readonly payload: M3OAuthConsentTokenPayload }
  | { readonly ok: false, readonly status: 400 | 503, readonly body: Record<string, string> }
> {
  const keyResult = readM3OAuthHmacKeyFromEnv()
  if (!keyResult.ok) return keyResult

  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    return invalidConsentTokenResult('Missing OAuth consent token')
  }

  const parts = rawToken.split('.')
  if (parts.length !== 3) {
    return invalidConsentTokenResult('Malformed OAuth consent token')
  }
  const [prefix, encodedPayload, signature] = parts
  if (
    prefix !== CONSENT_TOKEN_PREFIX
    || !encodedPayload
    || encodedPayload.length < 16
    || encodedPayload.length > 2_048
    || !signature
    || !isValidKeyedDigest(signature)
  ) {
    return invalidConsentTokenResult('Malformed OAuth consent token')
  }

  // Constant-time MAC verification BEFORE decoding or parsing payload bytes.
  const expectedSignature = await computeKeyedPurposeDigest(
    keyResult.key,
    M3_OAUTH_DIGEST_PURPOSES.consentToken,
    encodedPayload,
  )
  if (!timingSafeEqualStrings(expectedSignature, signature)) {
    return invalidConsentTokenResult('Invalid OAuth consent token signature')
  }

  const payloadBytes = decodeBase64Url(encodedPayload)
  if (!payloadBytes) {
    return invalidConsentTokenResult('Malformed OAuth consent token payload')
  }

  let rawPayload: unknown
  try {
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes)
    rawPayload = JSON.parse(jsonText)
  }
  catch {
    return invalidConsentTokenResult('Malformed OAuth consent token payload')
  }

  const parsedPayload = m3OAuthConsentTokenPayloadSchema.safeParse(rawPayload)
  if (!parsedPayload.success) {
    return invalidConsentTokenResult('Invalid OAuth consent token payload')
  }

  const payload = parsedPayload.data
  const now = expected.now ?? Date.now()
  if (
    payload.exp <= payload.iat
    || payload.exp - payload.iat > M3_OAUTH_LIFETIMES_MS.consentTokenTtlMs
    || payload.iat > now + CONSENT_TOKEN_MAX_CLOCK_SKEW_MS
  ) {
    return invalidConsentTokenResult('Invalid OAuth consent token lifetime')
  }
  if (now >= payload.exp) {
    return invalidConsentTokenResult('OAuth consent token has expired; please restart authorization')
  }

  const normalizedPayloadScopes = parseAndValidateOAuthScopes(payload.scopes)
  const normalizedExpectedScopes = parseAndValidateOAuthScopes(expected.scopes)
  if (!normalizedPayloadScopes.ok || !normalizedExpectedScopes.ok) {
    return invalidConsentTokenResult('OAuth consent token scope mismatch')
  }

  const scopesMatch = normalizedPayloadScopes.scopes.length === normalizedExpectedScopes.scopes.length
    && normalizedPayloadScopes.scopes.every((scope, index) => scope === normalizedExpectedScopes.scopes[index])

  if (
    payload.clientId !== expected.clientId
    || payload.redirectUri !== expected.redirectUri
    || payload.resource !== expected.resource
    || payload.issuer !== expected.issuer
    || payload.codeChallenge !== expected.codeChallenge
    || payload.codeChallengeMethod !== expected.codeChallengeMethod
    || payload.state !== expected.state
    || !scopesMatch
  ) {
    return invalidConsentTokenResult('OAuth consent token does not match authorization request parameters')
  }

  return { ok: true, payload }
}

export function resolveM3ConvexBridgeSiteUrl(event: H3Event): string {
  const config = useRuntimeConfig(event)
  const fromConfig = getConvexSiteUrl(config)
  if (fromConfig) return fromConfig
  const fallback = readConfiguredRuntimeValue(
    undefined,
    'AUTH_PROXY_TARGET_URL',
    'CONVEX_SITE_URL',
    'NUXT_PUBLIC_CONVEX_URL',
    'CONVEX_URL',
  )
  return toConvexSiteUrl(fallback)
}

export async function invokeConvexM3Bridge(
  event: H3Event,
  payload: M3InternalBridgePayload,
): Promise<{
  readonly status: number
  readonly body: unknown
  readonly wwwAuthenticate?: string
}> {
  const convexSiteUrl = resolveM3ConvexBridgeSiteUrl(event)
  const bridgeSecretRaw = readConfiguredRuntimeValue(undefined, 'M3_MCP_INTERNAL_BRIDGE_SECRET')
  let bridgeSecret: string
  try {
    bridgeSecret = assertValidSigningSecret(bridgeSecretRaw, 'M3_MCP_INTERNAL_BRIDGE_SECRET')
  }
  catch {
    setResponseStatus(event, 503)
    return {
      status: 503,
      body: {
        error: 'server_error',
        error_description: 'Remote MCP bridge is not configured',
      },
    }
  }

  if (!convexSiteUrl) {
    setResponseStatus(event, 503)
    return {
      status: 503,
      body: {
        error: 'server_error',
        error_description: 'Remote MCP backend URL is not configured',
      },
    }
  }

  const rawBody = JSON.stringify(payload)
  const timestamp = String(Date.now())
  const signature = await signInternalBridgeRequest(bridgeSecret, {
    method: 'POST',
    path: M3_OAUTH_BRIDGE_PATH,
    timestamp,
    rawBody,
  })

  const abortController = new AbortController()
  const timeoutHandle = setTimeout(() => {
    abortController.abort(new DOMException('Aborted', 'AbortError'))
  }, activeLimits.bridgeTimeoutMs)

  try {
    const response = await fetch(`${convexSiteUrl}${M3_OAUTH_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
        [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
      },
      body: rawBody,
      signal: abortController.signal,
    })

    const wwwAuthenticate = response.headers.get('www-authenticate') ?? undefined
    if (wwwAuthenticate) {
      setResponseHeader(event, 'WWW-Authenticate', wwwAuthenticate)
    }

    const responseText = await response.text()
    let parsedBody: unknown
    if ((response.status === 202 || response.status === 204) && responseText.length === 0) {
      parsedBody = null
    }
    else {
      try {
        parsedBody = responseText ? JSON.parse(responseText) : {}
      }
      catch {
        parsedBody = {
          error: 'server_error',
          error_description: sanitizeOAuthLogOrError(responseText || 'Unexpected bridge response'),
        }
      }
    }

    setResponseStatus(event, response.status)
    return {
      status: response.status,
      body: parsedBody,
      ...(wwwAuthenticate ? { wwwAuthenticate } : {}),
    }
  }
  catch (error) {
    const isAbort = typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError'
    const status = isAbort ? 504 : 503
    setResponseStatus(event, status)
    return {
      status,
      body: {
        error: isAbort ? 'gateway_timeout' : 'server_error',
        error_description: isAbort ? 'Remote MCP backend timed out' : 'Remote MCP backend unavailable',
      },
    }
  }
  finally {
    clearTimeout(timeoutHandle)
  }
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) return null
  const trimmed = authorizationHeader.trim()
  if (!trimmed.startsWith('Bearer ')) return null
  const token = trimmed.slice('Bearer '.length).trim()
  if (token.length === 0 || /\s/u.test(token)) return null
  return token
}

export function buildAuthorizationRedirectUrl(redirectUri: string, code: string, state: string): string {
  const url = new URL(redirectUri)
  url.searchParams.set('code', code)
  url.searchParams.set('state', state)
  url.searchParams.set('iss', M3_OAUTH_CANONICAL_ISSUER)
  return url.toString()
}

export { M3_OAUTH_DIGEST_PURPOSES }
