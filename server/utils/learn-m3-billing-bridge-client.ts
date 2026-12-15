import type { H3Event } from 'h3'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type {
  M3BillingErrorCode,
  M3BillingPlanTier,
  M3BillingProvider,
  M3BillingSubscriptionStatus,
} from '../../shared/learn-m3-billing'
import {
  M3_BILLING_BRIDGE_MAX_REQUEST_BYTES,
  M3_BILLING_BRIDGE_PATH,
  M3_BILLING_ROUTE_MAX_NESTING_DEPTH,
  M3_BILLING_ROUTE_MAX_REQUEST_BYTES,
  type M3BillingBridgePayload,
  type M3BillingWebhookOutcome,
} from '../../shared/learn-m3-billing-vault'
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
import {
  createStripeBillingAdapter,
  DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS,
  readStripeBillingConfigFromEnv,
  sanitizeStripeDiagnosticText,
  validateStripeBillingConfig,
  type StripeBillingConfigInput,
  type StripeBillingFetchLike,
  type ValidatedStripeBillingConfig,
} from './learn-m3-billing-stripe'
import { readBoundedRawRequestText, resolveM3ConvexBridgeSiteUrl } from './m3-mcp-transport'
import { readConfiguredRuntimeValue } from './runtime-config'

const DEFAULT_BILLING_BRIDGE_TIMEOUT_MS = 15_000
const MAX_BILLING_BRIDGE_RESPONSE_BYTES = 65_536
const CONTENT_LENGTH_DIGITS_RE = /^\d+$/

export interface BillingCustomerForCheckoutBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly userId: string
  readonly provider: M3BillingProvider
  readonly providerCustomerId: string | null
  readonly subscriptionStatus: M3BillingSubscriptionStatus
  readonly effectiveTier: M3BillingPlanTier
  readonly isPaidActive: boolean
}

export interface BillingRecordCustomerBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly created: boolean
  readonly userId: string
  readonly provider: M3BillingProvider
  readonly providerCustomerId: string
}

export interface BillingApplyWebhookBridgeResponse {
  readonly enabled: true
  readonly policyVersion: string
  readonly duplicate: boolean
  readonly applied: boolean
  readonly outcome: M3BillingWebhookOutcome
  readonly eventId: string
  readonly generation?: number
}

export function applyBillingNoStoreHeaders(event: H3Event): void {
  if (typeof setResponseHeader !== 'function') return
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Vary', 'Origin, Cookie, Authorization')
}

function tryParseCanonicalHttpsOrigin(raw: string | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('https://')) return null
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol !== 'https:'
      || parsed.username !== ''
      || parsed.password !== ''
    ) {
      return null
    }
    return parsed.origin
  }
  catch {
    return null
  }
}

export function resolveBillingTrustedAppOrigins(event: H3Event): {
  readonly defaultOrigin: string
  readonly trustedOrigins: string[]
} {
  const config = typeof useRuntimeConfig === 'function' ? useRuntimeConfig(event) : undefined
  const configuredSiteUrl = readConfiguredRuntimeValue(
    (config?.public as { siteUrl?: string } | undefined)?.siteUrl ?? (config as { siteUrl?: string } | undefined)?.siteUrl,
    'SITE_URL',
    'NUXT_PUBLIC_SITE_URL',
  )
  const configuredBillingOrigins = readConfiguredRuntimeValue(undefined, 'BUDDS_BILLING_ALLOWED_ORIGINS')

  const origins = new Set<string>([M3_OAUTH_CANONICAL_ISSUER, ...DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS])
  let defaultOrigin: string = M3_OAUTH_CANONICAL_ISSUER

  if (configuredSiteUrl) {
    try {
      const parsed = new URL(configuredSiteUrl)
      origins.add(parsed.origin)
      defaultOrigin = parsed.origin
    }
    catch {
      // Keep canonical origin fallback.
    }
  }

  if (configuredBillingOrigins) {
    for (const part of configuredBillingOrigins.split(',')) {
      const httpsOrigin = tryParseCanonicalHttpsOrigin(part)
      if (httpsOrigin) origins.add(httpsOrigin)
    }
  }

  return {
    defaultOrigin,
    trustedOrigins: [...origins],
  }
}

export function enforceBillingFirstPartyPostGuards(event: H3Event): void {
  const secFetchSite = getRequestHeader(event, 'sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite !== undefined && secFetchSite !== '' && secFetchSite !== 'same-origin') {
    throw createError({
      statusCode: 403,
      message: 'Cross-site requests are not permitted for billing endpoints',
    })
  }

  const origin = getRequestHeader(event, 'origin')?.trim()
  if (origin) {
    const { trustedOrigins } = resolveBillingTrustedAppOrigins(event)
    if (!trustedOrigins.includes(origin)) {
      throw createError({
        statusCode: 403,
        message: 'Request origin is not permitted for billing endpoints',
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

export async function readBoundedBillingJsonBody(
  event: H3Event,
  options: { readonly allowEmptyObject?: boolean } = {},
): Promise<unknown> {
  const raw = await readBoundedRawRequestText(event, M3_BILLING_ROUTE_MAX_REQUEST_BYTES)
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
    M3_BILLING_ROUTE_MAX_REQUEST_BYTES,
    M3_BILLING_ROUTE_MAX_NESTING_DEPTH,
  )
  if (!parsed.ok) {
    throw createError({
      statusCode: parsed.code === 'payload_too_large' ? 413 : 400,
      message: parsed.message,
    })
  }
  return parsed.data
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

/**
 * Reads exact raw UTF-8/binary webhook bytes BEFORE JSON parsing, enforcing
 * declared Content-Length and incremental stream caps to prevent unbounded
 * memory buffering on Stripe webhook routes.
 */
export async function readBoundedRawWebhookBytes(
  event: H3Event,
  maxBytes: number,
): Promise<
  | { readonly ok: true, readonly bytes: Uint8Array }
  | { readonly ok: false, readonly status: 400 | 413, readonly message: string }
> {
  const contentLengthRaw = getRequestHeader(event, 'content-length')
  if (contentLengthRaw !== undefined) {
    const trimmed = contentLengthRaw.trim()
    if (trimmed.length > 0) {
      if (!CONTENT_LENGTH_DIGITS_RE.test(trimmed)) {
        return { ok: false, status: 400, message: 'Invalid Content-Length header' }
      }
      const parsedLength = Number(trimmed)
      if (!Number.isSafeInteger(parsedLength) || parsedLength > maxBytes) {
        return {
          ok: false,
          status: 413,
          message: `Webhook payload exceeds maximum size of ${maxBytes} bytes`,
        }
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
          return {
            ok: false,
            status: 413,
            message: `Webhook payload exceeds maximum size of ${maxBytes} bytes`,
          }
        }
        chunks.push(bytes)
      }
    }
    finally {
      reader.releaseLock()
    }

    if (totalBytes === 0) {
      return { ok: false, status: 400, message: 'Webhook request body is required' }
    }
    return { ok: true, bytes: concatUint8Arrays(chunks, totalBytes) }
  }

  const rawBuffer = await readRawBody(event, false)
  if (!rawBuffer || rawBuffer.byteLength === 0) {
    return { ok: false, status: 400, message: 'Webhook request body is required' }
  }
  const bytes = toUint8ArrayChunk(rawBuffer)
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      message: `Webhook payload exceeds maximum size of ${maxBytes} bytes`,
    }
  }
  return { ok: true, bytes }
}

export async function computeBillingPayloadSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  const view = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < view.byteLength; i++) {
    hex += view[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

export function resolveStripeBillingConfigInput(event: H3Event): StripeBillingConfigInput {
  const envConfig = readStripeBillingConfigFromEnv({
    STRIPE_SECRET_KEY: readConfiguredRuntimeValue(undefined, 'STRIPE_SECRET_KEY'),
    STRIPE_WEBHOOK_SECRET: readConfiguredRuntimeValue(undefined, 'STRIPE_WEBHOOK_SECRET'),
    STRIPE_PRICE_HARNESS_PRO_MONTHLY: readConfiguredRuntimeValue(undefined, 'STRIPE_PRICE_HARNESS_PRO_MONTHLY'),
    STRIPE_PRICE_HARNESS_PRO_ANNUAL: readConfiguredRuntimeValue(undefined, 'STRIPE_PRICE_HARNESS_PRO_ANNUAL'),
    STRIPE_PRICE_STUDIO_MONTHLY: readConfiguredRuntimeValue(undefined, 'STRIPE_PRICE_STUDIO_MONTHLY'),
    STRIPE_PRICE_STUDIO_ANNUAL: readConfiguredRuntimeValue(undefined, 'STRIPE_PRICE_STUDIO_ANNUAL'),
    BUDDS_BILLING_ALLOWED_ORIGINS: readConfiguredRuntimeValue(undefined, 'BUDDS_BILLING_ALLOWED_ORIGINS'),
  })

  if (envConfig.allowedRedirectOrigins !== undefined) {
    return envConfig
  }

  const config = typeof useRuntimeConfig === 'function' ? useRuntimeConfig(event) : undefined
  const configuredSiteUrl = readConfiguredRuntimeValue(
    (config?.public as { siteUrl?: string } | undefined)?.siteUrl ?? (config as { siteUrl?: string } | undefined)?.siteUrl,
    'SITE_URL',
    'NUXT_PUBLIC_SITE_URL',
  )
  const siteHttpsOrigin = tryParseCanonicalHttpsOrigin(configuredSiteUrl)
  if (!siteHttpsOrigin) {
    return envConfig
  }

  const origins = siteHttpsOrigin === DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS[0]
    ? [...DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS]
    : [siteHttpsOrigin, ...DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS]

  return {
    ...envConfig,
    allowedRedirectOrigins: origins,
  }
}

export function createConfiguredStripeBillingAdapter(
  event: H3Event,
  options: { readonly fetchImpl?: StripeBillingFetchLike } = {},
): {
  readonly adapter: ReturnType<typeof createStripeBillingAdapter>
  readonly config: ValidatedStripeBillingConfig
} {
  const configInput = resolveStripeBillingConfigInput(event)
  const validated = validateStripeBillingConfig(configInput)
  if (!validated) {
    throw createError({
      statusCode: 503,
      message: 'Stripe billing provider is not configured',
    })
  }
  const adapter = createStripeBillingAdapter({
    ...configInput,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  })
  return { adapter, config: validated }
}

export function mapStripeErrorCodeToHttpStatus(code: M3BillingErrorCode): number {
  switch (code) {
    case 'billing_provider_unconfigured':
      return 503
    case 'invalid_request':
    case 'invalid_redirect_url':
    case 'unrecognized_price_id':
    case 'webhook_payload_invalid':
    case 'webhook_signature_missing':
      return 400
    case 'webhook_signature_invalid':
    case 'webhook_timestamp_expired':
    case 'webhook_timestamp_in_future':
      return 401
    case 'webhook_payload_too_large':
      return 413
    case 'upstream_timeout':
      return 504
    default:
      return 502
  }
}

export function resolveBillingBridgeSecretFromEnv(): string | null {
  const dedicated = readConfiguredRuntimeValue(undefined, 'BUDDS_M3_BILLING_BRIDGE_SECRET')
  if (dedicated && dedicated.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return dedicated
  }
  const shared = readConfiguredRuntimeValue(undefined, 'BUDDS_M3_INTERNAL_BRIDGE_SECRET')
  if (shared && shared.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return shared
  }
  return null
}

/**
 * Authenticates the caller strictly via their verified Convex JWT
 * (`makeConvexClient(event)`) and derives `ownerUserId` EXCLUSIVELY from
 * `api.learnM3Billing.resolveAuthenticatedBillingActor` (NEVER from request
 * bodies or query strings).
 */
export async function resolveAuthenticatedBillingOwner(event: H3Event): Promise<{
  readonly ownerUserId: Id<'users'>
  readonly hasCustomer: boolean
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
      message: 'Billing backend unavailable',
    })
  }

  let actor: Awaited<ReturnType<typeof client.query<typeof api.learnM3Billing.resolveAuthenticatedBillingActor>>>
  try {
    actor = await client.query(api.learnM3Billing.resolveAuthenticatedBillingActor, {})
  }
  catch (error) {
    const sanitized = sanitizeStripeDiagnosticText(
      error instanceof Error ? error.message : 'Billing access denied',
      [token],
    )
    const statusCode = /Authentication is required|anonymous/i.test(sanitized)
      ? 401
      : /Learn V2 access denied|Account deletion|Billing resource access denied/i.test(sanitized)
        ? 403
        : 500
    throw createError({
      statusCode,
      message: statusCode === 401
        ? 'Authentication required'
        : statusCode === 403
          ? 'Billing access denied'
          : 'Failed to verify billing caller identity',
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
    hasCustomer: actor.hasCustomer,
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

export async function invokeConvexBillingBridge<TResponse>(
  event: H3Event,
  payload: M3BillingBridgePayload,
  options: {
    readonly fetchImpl?: StripeBillingFetchLike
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
  const bridgeSecretRaw = resolveBillingBridgeSecretFromEnv()
  let bridgeSecret: string
  try {
    bridgeSecret = assertValidSigningSecret(bridgeSecretRaw ?? undefined, 'BUDDS_M3_BILLING_BRIDGE_SECRET')
  }
  catch {
    return {
      ok: false,
      status: 503,
      error: 'bridge_unavailable',
      errorDescription: 'Internal billing bridge secret is not configured',
    }
  }

  if (!convexSiteUrl) {
    return {
      ok: false,
      status: 503,
      error: 'bridge_unavailable',
      errorDescription: 'Billing backend site URL is not configured',
    }
  }

  const rawBody = JSON.stringify(payload)
  if (new TextEncoder().encode(rawBody).byteLength > M3_BILLING_BRIDGE_MAX_REQUEST_BYTES) {
    return {
      ok: false,
      status: 413,
      error: 'payload_too_large',
      errorDescription: 'Billing bridge request exceeds byte cap',
    }
  }

  const timestamp = String(Date.now())
  const signature = await signInternalBridgeRequest(bridgeSecret, {
    method: 'POST',
    path: M3_BILLING_BRIDGE_PATH,
    timestamp,
    rawBody,
  })

  const abortController = new AbortController()
  const timeoutMs = options.timeoutMs ?? DEFAULT_BILLING_BRIDGE_TIMEOUT_MS
  const timeoutHandle = setTimeout(() => {
    abortController.abort(new DOMException('Aborted', 'AbortError'))
  }, timeoutMs)

  const fetchFn = options.fetchImpl ?? fetch
  const scrubList = [bridgeSecret, ...(options.secretsToScrub ?? [])]

  try {
    const response = await fetchFn(`${convexSiteUrl}${M3_BILLING_BRIDGE_PATH}`, {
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
        errorDescription: 'Billing internal bridge rejected upstream redirect',
      }
    }

    const bounded = await readBoundedBridgeResponseText(response, MAX_BILLING_BRIDGE_RESPONSE_BYTES)
    if (!bounded.ok) {
      return {
        ok: false,
        status: 502,
        error: 'invalid_bridge_response',
        errorDescription: 'Billing internal bridge response exceeded byte limit',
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
        errorDescription: 'Billing internal bridge returned malformed JSON',
      }
    }

    if (!response.ok) {
      const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      const errorCode = typeof errObj.error === 'string' ? errObj.error : 'bridge_error'
      const rawDesc = typeof errObj.error_description === 'string'
        ? errObj.error_description
        : `Billing internal bridge failed with HTTP ${response.status}`
      return {
        ok: false,
        status: response.status,
        error: errorCode,
        errorDescription: sanitizeStripeDiagnosticText(rawDesc, scrubList),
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
      errorDescription: isAbort ? 'Billing backend timed out' : 'Billing backend unavailable',
    }
  }
  finally {
    clearTimeout(timeoutHandle)
  }
}
