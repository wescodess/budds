import type { H3Event } from 'h3'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  ByokCryptoError,
  computeKeyedDigest,
  parseByokKeyringFromEnv,
  type ByokConnectionSource,
  type ByokMasterKeyring,
  type ByokProvider,
} from '../../shared/learn-m3-byok-crypto'
import {
  M3_BYOK_BRIDGE_MAX_REQUEST_BYTES,
  M3_BYOK_BRIDGE_PATH,
  M3_BYOK_ROUTE_MAX_NESTING_DEPTH,
  M3_BYOK_ROUTE_MAX_REQUEST_BYTES,
  resolveValidatedByokCallbackUrl,
  type M3ByokBridgePayload,
} from '../../shared/learn-m3-byok-vault'
import {
  assertValidSigningSecret,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_LIMITS,
  parseBoundedJsonBody,
  signInternalBridgeRequest,
} from '../../shared/learn-m3-oauth-mcp'
import { makeConvexClient } from './convex-client'
import { sanitizeByokDiagnosticText, type ByokFetchLike } from './learn-m3-byok-transport'
import { readBoundedRawRequestText, resolveM3ConvexBridgeSiteUrl } from './m3-mcp-transport'
import { readConfiguredRuntimeValue } from './runtime-config'

const DEFAULT_BYOK_BRIDGE_TIMEOUT_MS = 15_000
const MAX_BYOK_BRIDGE_RESPONSE_BYTES = 65_536

export interface ByokVaultPreferencesDto {
  readonly configured: boolean
  readonly activeLane: 'web_open_weight' | 'budds_bridge' | 'remote_mcp' | 'byok_openrouter'
  readonly strictZeroDataRetention: boolean
  readonly fallbackToOpenWeight: boolean
  readonly generation: number
  readonly updatedAt: number | null
}

export interface ByokVaultCredentialMetadataDto {
  readonly credentialId: string
  readonly keyId: string
  readonly provider: ByokProvider
  readonly connectionSource: ByokConnectionSource
  readonly status: 'active' | 'rotating' | 'revoked'
  readonly envelopeVersion: number
  readonly keyVersion: string
  readonly maskedSuffix: string
  readonly generation: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly revokedAt: number | null
}

export interface ByokStoreCredentialBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly credential: ByokVaultCredentialMetadataDto
  readonly rotatedCount: number
  readonly preferences: ByokVaultPreferencesDto
}

export interface ByokReadActiveEnvelopeBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly eligible: boolean
  readonly reason?: 'access_denied' | 'no_active_credential' | 'entitlement_required'
  readonly preferences?: ByokVaultPreferencesDto
  readonly envelope?: {
    readonly keyId: string
    readonly provider: ByokProvider
    readonly connectionSource: ByokConnectionSource
    readonly envelopeVersion: number
    readonly keyVersion: string
    readonly ciphertext: string
    readonly nonce: string
    readonly aadDigest: string
    readonly generation: number
    readonly maskedSuffix: string
  }
}

export interface ByokCreatePkceTxBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly expiresAt: number
  readonly connectionGeneration: number
}

export interface ByokConsumePkceTxBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly ok: boolean
  readonly error?: 'access_denied' | 'invalid_pkce_state'
  readonly errorDescription?: string
  readonly encryptedVerifier?: string
  readonly verifierNonce?: string
  readonly verifierKeyVersion?: string
  readonly connectionGeneration?: number
  readonly redirectUri?: string
}

export interface ByokRevokeCredentialBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly revokedCount: number
  readonly revokedCredentials: ByokVaultCredentialMetadataDto[]
  readonly preferences: ByokVaultPreferencesDto
  readonly hasActiveByokCredential: boolean
  readonly activeProviders: ByokProvider[]
  readonly laneResetToOpenWeight: boolean
}

export function applyByokNoStoreHeaders(event: H3Event): void {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Vary', 'Origin, Cookie, Authorization')
}

export function resolveByokTrustedAppOrigins(event: H3Event): {
  readonly defaultOrigin: string
  readonly trustedOrigins: string[]
} {
  const config = typeof useRuntimeConfig === 'function' ? useRuntimeConfig(event) : undefined
  const configuredSiteUrl = readConfiguredRuntimeValue(
    (config?.public as { siteUrl?: string } | undefined)?.siteUrl ?? (config as { siteUrl?: string } | undefined)?.siteUrl,
    'SITE_URL',
    'NUXT_PUBLIC_SITE_URL',
  )

  const origins = new Set<string>([M3_OAUTH_CANONICAL_ISSUER])
  let defaultOrigin: string = M3_OAUTH_CANONICAL_ISSUER
  if (configuredSiteUrl) {
    try {
      const parsed = new URL(configuredSiteUrl)
      origins.add(parsed.origin)
      defaultOrigin = parsed.origin
    }
    catch {
      // Keep canonical issuer fallback.
    }
  }

  return {
    defaultOrigin,
    trustedOrigins: [...origins],
  }
}

export function isByokSecureCookieContext(event: H3Event): boolean {
  if (process.env.NODE_ENV === 'production') return true
  const { defaultOrigin } = resolveByokTrustedAppOrigins(event)
  return defaultOrigin.startsWith('https://')
}

export function enforceByokFirstPartyPostGuards(event: H3Event): void {
  const secFetchSite = getRequestHeader(event, 'sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite !== undefined && secFetchSite !== '' && secFetchSite !== 'same-origin') {
    throw createError({
      statusCode: 403,
      message: 'Cross-site requests are not permitted for BYOK vault endpoints',
    })
  }

  const origin = getRequestHeader(event, 'origin')?.trim()
  if (origin) {
    const { trustedOrigins } = resolveByokTrustedAppOrigins(event)
    if (!trustedOrigins.includes(origin)) {
      throw createError({
        statusCode: 403,
        message: 'Request origin is not permitted for BYOK vault endpoints',
      })
    }
  }

  const rawContentType = getRequestHeader(event, 'content-type') ?? ''
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mediaType !== 'application/json') {
    throw createError({
      statusCode: 415,
      message: 'Content-Type must be application/json',
    })
  }
}

export async function readBoundedByokJsonBody(
  event: H3Event,
  options: { readonly allowEmptyObject?: boolean } = {},
): Promise<unknown> {
  const raw = await readBoundedRawRequestText(event, M3_BYOK_ROUTE_MAX_REQUEST_BYTES)
  if (!raw.ok) {
    if (options.allowEmptyObject && raw.status === 400 && raw.body.error === 'invalid_request') {
      return {}
    }
    throw createError({
      statusCode: raw.status,
      message: raw.body.error_description || 'Invalid request payload',
    })
  }

  const parsed = parseBoundedJsonBody(
    raw.rawText,
    M3_BYOK_ROUTE_MAX_REQUEST_BYTES,
    M3_BYOK_ROUTE_MAX_NESTING_DEPTH,
  )
  if (!parsed.ok) {
    throw createError({
      statusCode: parsed.code === 'payload_too_large' ? 413 : 400,
      message: parsed.message,
    })
  }
  return parsed.data
}

export function resolveByokBridgeSecretFromEnv(): string | null {
  const dedicated = readConfiguredRuntimeValue(undefined, 'BUDDS_M3_BYOK_BRIDGE_SECRET')
  if (dedicated && dedicated.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return dedicated
  }
  const shared = readConfiguredRuntimeValue(undefined, 'BUDDS_M3_INTERNAL_BRIDGE_SECRET')
  if (shared && shared.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return shared
  }
  return null
}

export function resolveByokSessionBindingKeyFromEnv(): string | null {
  const dedicated = readConfiguredRuntimeValue(undefined, 'BUDDS_M3_BYOK_SESSION_BINDING_KEY')
  if (dedicated && dedicated.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return dedicated
  }
  const bridge = resolveByokBridgeSecretFromEnv()
  if (bridge) return bridge
  const oauth = readConfiguredRuntimeValue(undefined, 'M3_OAUTH_TOKEN_HMAC_KEY')
  if (oauth && oauth.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return oauth
  }
  return null
}

export function resolveByokMasterKeyringFromEnv(): ByokMasterKeyring {
  try {
    return parseByokKeyringFromEnv({
      BYOK_KEY_ENCRYPTION_KEY: readConfiguredRuntimeValue(undefined, 'BYOK_KEY_ENCRYPTION_KEY'),
      BYOK_KEY_ENCRYPTION_KEY_VERSION: readConfiguredRuntimeValue(undefined, 'BYOK_KEY_ENCRYPTION_KEY_VERSION'),
      BYOK_KEY_ENCRYPTION_KEYS_JSON: readConfiguredRuntimeValue(undefined, 'BYOK_KEY_ENCRYPTION_KEYS_JSON'),
    })
  }
  catch (error) {
    if (error instanceof ByokCryptoError) {
      throw createError({
        statusCode: 503,
        message: 'BYOK encryption keyring is not configured',
      })
    }
    throw createError({
      statusCode: 503,
      message: 'BYOK encryption keyring is unavailable',
    })
  }
}

export async function computeOpenRouterPkceSessionBindingDigest(input: {
  readonly ownerUserId: Id<'users'>
  readonly stateDigest: string
  readonly sessionBindingNonce: string
}): Promise<string> {
  const signingKey = resolveByokSessionBindingKeyFromEnv()
  if (!signingKey) {
    throw createError({
      statusCode: 503,
      message: 'BYOK PKCE session signing key is not configured',
    })
  }
  return await computeKeyedDigest(
    signingKey,
    `m3-byok-or-pkce-session:${String(input.ownerUserId)}:${input.stateDigest}:${input.sessionBindingNonce}`,
  )
}

export function resolveValidatedCallbackUrlForEvent(
  event: H3Event,
  requestedUrl?: string,
): string {
  const { defaultOrigin, trustedOrigins } = resolveByokTrustedAppOrigins(event)
  const validated = resolveValidatedByokCallbackUrl({
    requestedUrl,
    trustedOrigins,
    defaultOrigin,
  })
  if (!validated.ok) {
    throw createError({
      statusCode: 400,
      message: validated.message,
    })
  }
  return validated.callbackUrl
}

/**
 * Authenticates the caller strictly via their verified Convex JWT
 * (`makeConvexClient(event)`) and derives `ownerUserId` EXCLUSIVELY from
 * `api.learnM3Byok.resolveAuthenticatedByokActor` (NEVER from request bodies
 * or query strings).
 */
export async function resolveAuthenticatedByokOwner(event: H3Event): Promise<{
  readonly ownerUserId: Id<'users'>
  readonly client: NonNullable<ReturnType<typeof makeConvexClient>>
}> {
  const token = (event.context as Record<string, unknown>).convexToken as string | undefined
  if (!token) {
    throw createError({
      statusCode: 401,
      message: 'Authentication required',
    })
  }
  const client = makeConvexClient(event)
  if (!client) {
    throw createError({
      statusCode: 503,
      message: 'BYOK vault backend unavailable',
    })
  }

  let actor: Awaited<ReturnType<typeof client.query<typeof api.learnM3Byok.resolveAuthenticatedByokActor>>>
  try {
    actor = await client.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})
  }
  catch (error) {
    const sanitized = sanitizeByokDiagnosticText(
      error instanceof Error ? error.message : 'BYOK access denied',
      [token],
    )
    const statusCode = /Authentication is required|anonymous/i.test(sanitized)
      ? 401
      : /Learn V2 access denied|Account deletion|Harness resource access denied/i.test(sanitized)
        ? 403
        : 500
    throw createError({
      statusCode,
      message: statusCode === 401
        ? 'Authentication required'
        : statusCode === 403
          ? 'BYOK vault access denied'
          : 'Failed to verify BYOK caller identity',
    })
  }

  if (!actor || actor.enabled !== true) {
    throw createError({
      statusCode: 404,
      message: 'Not found',
    })
  }

  return {
    ownerUserId: actor.userId as Id<'users'>,
    client,
  }
}

async function readBoundedBridgeResponseText(
  response: Response,
  maxBytes: number,
): Promise<{ readonly ok: true, readonly text: string } | { readonly ok: false }> {
  const declared = response.headers?.get?.('content-length')
  if (declared !== null && declared !== undefined) {
    const parsed = Number(declared.trim())
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => {})
      return { ok: false }
    }
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false }
    }
    return { ok: true, text }
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let totalBytes = 0
  let out = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false }
      }
      out += decoder.decode(value, { stream: true })
    }
    out += decoder.decode()
    return { ok: true, text: out }
  }
  finally {
    reader.releaseLock()
  }
}

export async function invokeConvexByokBridge<TResponse>(
  event: H3Event,
  payload: M3ByokBridgePayload,
  options: {
    readonly fetchImpl?: ByokFetchLike
    readonly timeoutMs?: number
    readonly secretsToScrub?: readonly (string | null | undefined)[]
  } = {},
): Promise<{
  readonly ok: true
  readonly status: number
  readonly data: TResponse
} | {
  readonly ok: false
  readonly status: number
  readonly error: string
  readonly errorDescription: string
}> {
  const convexSiteUrl = resolveM3ConvexBridgeSiteUrl(event)
  const bridgeSecretRaw = resolveByokBridgeSecretFromEnv()
  let bridgeSecret: string
  try {
    bridgeSecret = assertValidSigningSecret(bridgeSecretRaw ?? undefined, 'BUDDS_M3_BYOK_BRIDGE_SECRET')
  }
  catch {
    return {
      ok: false,
      status: 503,
      error: 'bridge_unavailable',
      errorDescription: 'Internal BYOK bridge secret is not configured',
    }
  }

  if (!convexSiteUrl) {
    return {
      ok: false,
      status: 503,
      error: 'bridge_unavailable',
      errorDescription: 'BYOK backend site URL is not configured',
    }
  }

  const rawBody = JSON.stringify(payload)
  if (new TextEncoder().encode(rawBody).byteLength > M3_BYOK_BRIDGE_MAX_REQUEST_BYTES) {
    return {
      ok: false,
      status: 413,
      error: 'payload_too_large',
      errorDescription: 'BYOK bridge request exceeds byte cap',
    }
  }

  const timestamp = String(Date.now())
  const signature = await signInternalBridgeRequest(bridgeSecret, {
    method: 'POST',
    path: M3_BYOK_BRIDGE_PATH,
    timestamp,
    rawBody,
  })

  const abortController = new AbortController()
  const timeoutMs = options.timeoutMs ?? DEFAULT_BYOK_BRIDGE_TIMEOUT_MS
  const timeoutHandle = setTimeout(() => {
    abortController.abort(new DOMException('Aborted', 'AbortError'))
  }, timeoutMs)

  const fetchFn = options.fetchImpl ?? fetch
  const scrubList = [bridgeSecret, ...(options.secretsToScrub ?? [])]

  try {
    const response = await fetchFn(`${convexSiteUrl}${M3_BYOK_BRIDGE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
        [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
      },
      body: rawBody,
      redirect: 'error',
      signal: abortController.signal,
    })

    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {})
      return {
        ok: false,
        status: 502,
        error: 'bridge_redirect_rejected',
        errorDescription: 'BYOK internal bridge rejected upstream redirect',
      }
    }

    const bounded = await readBoundedBridgeResponseText(response, MAX_BYOK_BRIDGE_RESPONSE_BYTES)
    if (!bounded.ok) {
      return {
        ok: false,
        status: 502,
        error: 'invalid_bridge_response',
        errorDescription: 'BYOK internal bridge response exceeded byte limit',
      }
    }

    let parsed: unknown
    try {
      parsed = bounded.text ? JSON.parse(bounded.text) : {}
    }
    catch {
      return {
        ok: false,
        status: 502,
        error: 'invalid_bridge_response',
        errorDescription: 'BYOK internal bridge returned malformed JSON',
      }
    }

    if (!response.ok) {
      const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      const errorCode = typeof errObj.error === 'string' ? errObj.error : 'bridge_error'
      const rawDesc = typeof errObj.error_description === 'string'
        ? errObj.error_description
        : `BYOK internal bridge failed with HTTP ${response.status}`
      return {
        ok: false,
        status: response.status,
        error: errorCode,
        errorDescription: sanitizeByokDiagnosticText(rawDesc, scrubList),
      }
    }

    return {
      ok: true,
      status: response.status,
      data: parsed as TResponse,
    }
  }
  catch (error) {
    const isAbort = typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError'
    return {
      ok: false,
      status: isAbort ? 504 : 503,
      error: isAbort ? 'gateway_timeout' : 'bridge_unavailable',
      errorDescription: isAbort ? 'BYOK vault backend timed out' : 'BYOK vault backend unavailable',
    }
  }
  finally {
    clearTimeout(timeoutHandle)
  }
}
