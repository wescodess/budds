import { z } from 'zod'
import {
  isM3BillingInterval,
  isM3BillingPaidPlanTier,
  m3BillingCheckoutResultSchema,
  m3BillingNormalizedWebhookEventSchema,
  m3BillingPortalResultSchema,
  type BillingProviderAdapter,
  type BillingProviderCheckoutInput,
  type BillingProviderPortalInput,
  type BillingProviderWebhookInput,
  type M3BillingCheckoutResult,
  type M3BillingErrorCode,
  type M3BillingInterval,
  type M3BillingNormalizedWebhookEvent,
  type M3BillingPaidPlanTier,
  type M3BillingPortalResult,
  type M3BillingSubscriptionStatus,
  type M3BillingWebhookVerificationResult,
} from '../../shared/learn-m3-billing'

/**
 * Provider-neutral Stripe Billing Adapter & Fail-Closed HMAC-SHA256 Webhook
 * Verifier for Milestone M3.
 *
 * Security invariants:
 * - Uses Web Crypto (`crypto.subtle`) and standard `fetch` only — runs cleanly
 *   in Cloudflare Workers, Edge runtimes, and Node 20+ without the `stripe` SDK.
 * - Fails closed (`billing_provider_unconfigured`, 0 network calls) whenever
 *   any Stripe secret or allowlisted price ID is missing, blank, placeholder,
 *   malformed, or duplicated.
 * - Constant-time HMAC-SHA256 Stripe webhook verification over exact raw UTF-8
 *   bytes (`${timestamp}.${rawBody}`), supporting rotated `v1` signatures,
 *   strict replay + future-skew tolerance, and bounded payload size BEFORE
 *   JSON parsing.
 * - Hard-pins Stripe API endpoints to `https://api.stripe.com/v1/...`, enforces
 *   `redirect: 'error'`, validates caller redirect URLs against an explicit
 *   HTTPS Budds origin allowlist, uses `new DOMException('Aborted', 'AbortError')`
 *   on timeouts (`G-08`), checks for reflected secrets, and redacts all Stripe
 *   credentials (`sk_*`, `rk_*`, `whsec_*`, `Bearer`) from diagnostics.
 */

export const STRIPE_API_HOST = 'api.stripe.com' as const
export const STRIPE_CHECKOUT_SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions' as const
export const STRIPE_BILLING_PORTAL_SESSIONS_URL = 'https://api.stripe.com/v1/billing_portal/sessions' as const
export const STRIPE_CHARGES_URL_PREFIX = 'https://api.stripe.com/v1/charges/' as const
export const STRIPE_INVOICES_URL_PREFIX = 'https://api.stripe.com/v1/invoices/' as const
export const STRIPE_PAYMENT_INTENTS_URL_PREFIX = 'https://api.stripe.com/v1/payment_intents/' as const
export const STRIPE_INVOICE_PAYMENTS_URL = 'https://api.stripe.com/v1/invoice_payments' as const
export const STRIPE_CHECKOUT_HOST = 'checkout.stripe.com' as const
export const STRIPE_BILLING_PORTAL_HOST = 'billing.stripe.com' as const

export const DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS = Object.freeze([
  'https://budds.app',
] as const)

export const DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300 as const
export const MAX_STRIPE_WEBHOOK_TOLERANCE_SECONDS = 900 as const
export const DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES = 262_144 as const
export const MAX_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES = 1_048_576 as const
export const DEFAULT_STRIPE_TIMEOUT_MS = 15_000 as const
export const MAX_STRIPE_TIMEOUT_MS = 60_000 as const
export const DEFAULT_STRIPE_MAX_RESPONSE_BYTES = 131_072 as const
export const MAX_STRIPE_RESPONSE_BYTES_LIMIT = 524_288 as const

const MAX_SIGNATURE_HEADER_LENGTH = 4096
const MAX_V1_SIGNATURES = 10
const MAX_REDIRECT_URL_LENGTH = 2048
const MAX_OWNER_USER_REF_LENGTH = 128
const MAX_IDEMPOTENCY_KEY_LENGTH = 255

const STRIPE_SECRET_KEY_REGEX = /^(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]{8,500}$/
const STRIPE_WEBHOOK_SECRET_REGEX = /^whsec_[A-Za-z0-9_]{10,500}$/
const STRIPE_PRICE_ID_REGEX = /^price_[A-Za-z0-9_]{6,128}$/
const STRIPE_CUSTOMER_ID_REGEX = /^cus_[A-Za-z0-9_]{4,128}$/
const STRIPE_SUBSCRIPTION_ID_REGEX = /^sub_[A-Za-z0-9_]{4,128}$/
const STRIPE_CHECKOUT_SESSION_ID_REGEX = /^cs_(?:live_|test_)?[A-Za-z0-9_]{6,200}$/
const STRIPE_PORTAL_SESSION_ID_REGEX = /^bps_[A-Za-z0-9_]{4,128}$/
const STRIPE_CHARGE_ID_REGEX = /^(?:ch|py)_[A-Za-z0-9_]{4,128}$/
const STRIPE_PAYMENT_INTENT_ID_REGEX = /^pi_[A-Za-z0-9_]{4,128}$/
const STRIPE_INVOICE_ID_REGEX = /^in_[A-Za-z0-9_]{4,128}$/
const STRIPE_EVENT_ID_REGEX = /^evt_[A-Za-z0-9_]{4,128}$/
const POSITIVE_UNIX_SECONDS_REGEX = /^[1-9]\d{0,12}$/
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/
const CONTENT_LENGTH_REGEX = /^\d+$/
const PRINTABLE_ASCII_REGEX = /^[!-~]+$/
const PLACEHOLDER_PATTERN = /(?:placeholder|replace[_-]?me|changeme|your[_-]|example|dummy|todo|xxxx{2,}|0000{2,})/i

const utf8Encoder = new TextEncoder()
const utf8DecoderStrict = new TextDecoder('utf-8', { fatal: true })

export type StripeBillingFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export interface StripeBillingPriceIds {
  readonly harnessProMonthly: string
  readonly harnessProAnnual: string
  readonly studioMonthly: string
  readonly studioAnnual: string
}

export interface StripeBillingConfigInput {
  readonly secretKey?: string | null
  readonly webhookSecret?: string | null
  readonly priceIds?: Partial<StripeBillingPriceIds> | null
  readonly allowedRedirectOrigins?: readonly string[] | null
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxWebhookPayloadBytes?: number
  readonly defaultWebhookToleranceSeconds?: number
  readonly fetchImpl?: StripeBillingFetchLike
}

export interface StripeBillingEnvInput {
  readonly STRIPE_SECRET_KEY?: string
  readonly STRIPE_WEBHOOK_SECRET?: string
  readonly STRIPE_PRICE_HARNESS_PRO_MONTHLY?: string
  readonly STRIPE_PRICE_HARNESS_PRO_ANNUAL?: string
  readonly STRIPE_PRICE_STUDIO_MONTHLY?: string
  readonly STRIPE_PRICE_STUDIO_ANNUAL?: string
  readonly BUDDS_BILLING_ALLOWED_ORIGINS?: string
}

export interface ValidatedStripeBillingConfig {
  readonly secretKey: string
  readonly webhookSecret: string
  readonly priceIds: Readonly<StripeBillingPriceIds>
  readonly priceIdToPlan: ReadonlyMap<string, { readonly planTier: M3BillingPaidPlanTier, readonly billingInterval: M3BillingInterval }>
  readonly allowedRedirectOrigins: readonly string[]
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxWebhookPayloadBytes: number
  readonly defaultWebhookToleranceSeconds: number
}

export interface VerifyStripeWebhookSignatureInput {
  readonly rawBody: string | Uint8Array
  readonly signatureHeader: string | null | undefined
  readonly webhookSecret: string | null | undefined
  readonly nowMs?: number
  readonly toleranceSeconds?: number
  readonly maxPayloadBytes?: number
}

export type VerifyStripeWebhookSignatureResult =
  | {
    readonly ok: true
    readonly timestampSeconds: number
    readonly rawBodyText: string
    readonly payloadByteLength: number
  }
  | {
    readonly ok: false
    readonly code: M3BillingErrorCode
    readonly message: string
  }

export interface StripeChargeAssociationInput {
  readonly chargeRef?: string | null
  readonly paymentIntentRef?: string | null
  readonly invoiceRef?: string | null
  readonly metadataSubscriptionHint?: string | null
}

export type StripeChargeAssociationResult =
  | {
    readonly ok: true
    readonly customerRef: string | null
    readonly subscriptionRef: string | null
  }
  | {
    readonly ok: false
    readonly retryable: true
    readonly code: 'provider_unavailable'
    readonly message: string
  }
  | {
    readonly ok: false
    readonly retryable: false
    readonly code: 'not_found' | 'invalid_request' | 'conflict'
    readonly message: string
  }

export interface StripeBillingProviderAdapter extends BillingProviderAdapter {
  resolveChargeAssociation(input: StripeChargeAssociationInput): Promise<StripeChargeAssociationResult>
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function hasWhitespaceOrControlChar(value: string): boolean {
  return hasControlChar(value) || /\s/.test(value)
}

function isPlaceholderValue(value: string): boolean {
  return PLACEHOLDER_PATTERN.test(value)
}

function isValidStripeSecretKey(value: unknown): value is string {
  return (
    typeof value === 'string'
    && STRIPE_SECRET_KEY_REGEX.test(value)
    && !isPlaceholderValue(value)
  )
}

function isValidStripeWebhookSecret(value: unknown): value is string {
  return (
    typeof value === 'string'
    && STRIPE_WEBHOOK_SECRET_REGEX.test(value)
    && !isPlaceholderValue(value)
  )
}

function isValidStripePriceId(value: unknown): value is string {
  return (
    typeof value === 'string'
    && STRIPE_PRICE_ID_REGEX.test(value)
    && !isPlaceholderValue(value)
  )
}

function normalizeAllowedOrigin(rawOrigin: unknown): string | null {
  if (typeof rawOrigin !== 'string') return null
  const trimmed = rawOrigin.trim()
  if (
    trimmed.length === 0
    || trimmed !== rawOrigin
    || trimmed.length > 256
    || hasWhitespaceOrControlChar(trimmed)
    || trimmed.includes('\\')
    || !trimmed.startsWith('https://')
  ) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    return null
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== ''
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.origin !== trimmed
  ) {
    return null
  }
  return parsed.origin
}

function validateAllowedOrigins(origins?: readonly string[] | null): readonly string[] | null {
  const source = origins === undefined || origins === null
    ? DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS
    : origins
  if (!Array.isArray(source) || source.length === 0 || source.length > 16) {
    return null
  }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const candidate of source) {
    const valid = normalizeAllowedOrigin(candidate)
    if (!valid) return null
    if (!seen.has(valid)) {
      seen.add(valid)
      normalized.push(valid)
    }
  }
  return Object.freeze(normalized)
}

function validateBoundedPositiveInt(value: unknown, fallback: number, max: number): number | null {
  const resolved = value === undefined ? fallback : value
  if (typeof resolved !== 'number' || !Number.isSafeInteger(resolved) || resolved < 1 || resolved > max) {
    return null
  }
  return resolved
}

/**
 * Reads Stripe billing configuration strictly from an injected env map
 * without touching `process.env` directly or making any network call.
 */
export function readStripeBillingConfigFromEnv(
  env: StripeBillingEnvInput | null | undefined,
): StripeBillingConfigInput {
  if (!env || typeof env !== 'object') {
    return {}
  }

  let allowedRedirectOrigins: readonly string[] | undefined
  if (typeof env.BUDDS_BILLING_ALLOWED_ORIGINS === 'string' && env.BUDDS_BILLING_ALLOWED_ORIGINS.trim().length > 0) {
    allowedRedirectOrigins = env.BUDDS_BILLING_ALLOWED_ORIGINS
      .split(',')
      .map(part => part.trim())
      .filter(part => part.length > 0)
  }

  return {
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    priceIds: {
      harnessProMonthly: env.STRIPE_PRICE_HARNESS_PRO_MONTHLY,
      harnessProAnnual: env.STRIPE_PRICE_HARNESS_PRO_ANNUAL,
      studioMonthly: env.STRIPE_PRICE_STUDIO_MONTHLY,
      studioAnnual: env.STRIPE_PRICE_STUDIO_ANNUAL,
    },
    ...(allowedRedirectOrigins !== undefined ? { allowedRedirectOrigins } : {}),
  }
}

export function validateStripeBillingConfig(
  config: StripeBillingConfigInput | null | undefined,
): ValidatedStripeBillingConfig | null {
  if (!config || typeof config !== 'object') return null

  if (!isValidStripeSecretKey(config.secretKey)) return null
  if (!isValidStripeWebhookSecret(config.webhookSecret)) return null
  if (!config.priceIds || typeof config.priceIds !== 'object') return null

  const { harnessProMonthly, harnessProAnnual, studioMonthly, studioAnnual } = config.priceIds
  if (
    !isValidStripePriceId(harnessProMonthly)
    || !isValidStripePriceId(harnessProAnnual)
    || !isValidStripePriceId(studioMonthly)
    || !isValidStripePriceId(studioAnnual)
  ) {
    return null
  }

  // All four allowlisted price IDs must be distinct to prevent ambiguous
  // webhook tier/interval resolution.
  const distinctPrices = new Set([harnessProMonthly, harnessProAnnual, studioMonthly, studioAnnual])
  if (distinctPrices.size !== 4) {
    return null
  }

  const allowedRedirectOrigins = validateAllowedOrigins(config.allowedRedirectOrigins)
  if (!allowedRedirectOrigins) return null

  const timeoutMs = validateBoundedPositiveInt(config.timeoutMs, DEFAULT_STRIPE_TIMEOUT_MS, MAX_STRIPE_TIMEOUT_MS)
  const maxResponseBytes = validateBoundedPositiveInt(
    config.maxResponseBytes,
    DEFAULT_STRIPE_MAX_RESPONSE_BYTES,
    MAX_STRIPE_RESPONSE_BYTES_LIMIT,
  )
  const maxWebhookPayloadBytes = validateBoundedPositiveInt(
    config.maxWebhookPayloadBytes,
    DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES,
    MAX_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES,
  )
  const defaultWebhookToleranceSeconds = validateBoundedPositiveInt(
    config.defaultWebhookToleranceSeconds,
    DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS,
    MAX_STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  )
  if (
    timeoutMs === null
    || maxResponseBytes === null
    || maxWebhookPayloadBytes === null
    || defaultWebhookToleranceSeconds === null
  ) {
    return null
  }

  const priceIdToPlan = new Map<string, { readonly planTier: M3BillingPaidPlanTier, readonly billingInterval: M3BillingInterval }>([
    [harnessProMonthly, Object.freeze({ planTier: 'harness_pro', billingInterval: 'monthly' })],
    [harnessProAnnual, Object.freeze({ planTier: 'harness_pro', billingInterval: 'annual' })],
    [studioMonthly, Object.freeze({ planTier: 'studio', billingInterval: 'monthly' })],
    [studioAnnual, Object.freeze({ planTier: 'studio', billingInterval: 'annual' })],
  ])

  return Object.freeze({
    secretKey: config.secretKey,
    webhookSecret: config.webhookSecret,
    priceIds: Object.freeze({
      harnessProMonthly,
      harnessProAnnual,
      studioMonthly,
      studioAnnual,
    }),
    priceIdToPlan,
    allowedRedirectOrigins,
    timeoutMs,
    maxResponseBytes,
    maxWebhookPayloadBytes,
    defaultWebhookToleranceSeconds,
  })
}

export function isStripeBillingConfigured(
  config: StripeBillingConfigInput | null | undefined,
): boolean {
  return validateStripeBillingConfig(config) !== null
}

// ============================================================================
// Secret Redaction & URL Validation Helpers
// ============================================================================

function replaceCaseInsensitiveExact(haystack: string, needle: string, replacement: string): string {
  if (needle.length < 4 || haystack.length === 0) return haystack
  const lowerNeedle = needle.toLowerCase()
  if (lowerNeedle.length === 0) return haystack

  const quickLower = haystack.toLowerCase()
  if (!quickLower.includes(lowerNeedle)) return haystack

  // Map each UTF-16 code unit in the lowercased string back to its exact
  // [start, end) slice in `haystack` so length-changing Unicode foldings
  // (e.g. U+0130 'İ' -> 'i\u0307') can never skew offsets and leak secrets.
  let lowered = ''
  const origStarts: number[] = []
  const origEnds: number[] = []
  let allSameLength = true

  for (let i = 0; i < haystack.length;) {
    const codePoint = haystack.codePointAt(i)!
    const step = codePoint > 0xffff ? 2 : 1
    const lowerChunk = haystack.slice(i, i + step).toLowerCase()
    if (lowerChunk.length !== step) {
      allSameLength = false
    }
    for (let j = 0; j < lowerChunk.length; j++) {
      origStarts.push(i)
      origEnds.push(i + step)
    }
    lowered += lowerChunk
    i += step
  }

  if (allSameLength && quickLower.length === haystack.length) {
    let idx = quickLower.indexOf(lowerNeedle, 0)
    if (idx === -1) return haystack

    let out = ''
    let cursor = 0
    while (idx !== -1) {
      out += haystack.slice(cursor, idx) + replacement
      cursor = idx + lowerNeedle.length
      idx = quickLower.indexOf(lowerNeedle, cursor)
    }
    out += haystack.slice(cursor)
    return out
  }

  const searchHaystack = quickLower.length === origStarts.length ? quickLower : lowered
  let idx = searchHaystack.indexOf(lowerNeedle, 0)
  if (idx === -1) return haystack

  let out = ''
  let origCursor = 0
  while (idx !== -1) {
    const matchOrigStart = origStarts[idx]!
    const matchOrigEnd = origEnds[idx + lowerNeedle.length - 1]!
    if (matchOrigStart >= origCursor) {
      out += haystack.slice(origCursor, matchOrigStart) + replacement
      origCursor = matchOrigEnd
      idx = searchHaystack.indexOf(lowerNeedle, idx + lowerNeedle.length)
    }
    else {
      idx = searchHaystack.indexOf(lowerNeedle, idx + 1)
    }
  }
  out += haystack.slice(origCursor)
  return out
}

/**
 * Redacts Stripe API keys (`sk_live_*`, `sk_test_*`, `rk_live_*`, `rk_test_*`),
 * webhook signing secrets (`whsec_*`), Bearer/Basic authorization tokens, and
 * any explicitly supplied secret values from diagnostic or error text.
 */
export function sanitizeStripeDiagnosticText(
  rawText: string,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  if (typeof rawText !== 'string' || rawText.length === 0) return ''

  let scrubbed = rawText
  const candidateSecrets = secrets
    .filter((value): value is string => typeof value === 'string' && value.trim().length >= 4)
    .sort((left, right) => right.length - left.length)

  for (const secret of candidateSecrets) {
    scrubbed = replaceCaseInsensitiveExact(scrubbed, secret, '[REDACTED]')
    const trimmed = secret.trim()
    if (trimmed !== secret && trimmed.length >= 4) {
      scrubbed = replaceCaseInsensitiveExact(scrubbed, trimmed, '[REDACTED]')
    }
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      scrubbed = replaceCaseInsensitiveExact(scrubbed, encoded, '[REDACTED]')
    }
  }

  return scrubbed
    .replace(/(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+/gi, '[REDACTED_STRIPE_KEY]')
    .replace(/whsec_[A-Za-z0-9_]+/gi, '[REDACTED_STRIPE_WEBHOOK_SECRET]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;'"`]+/gi, 'Bearer [REDACTED]')
    .replace(/\bauthorization\s*[:=]\s*[^\r\n,;]+/gi, 'authorization: [REDACTED]')
    .replace(/\n\s+at\s+.+/g, '')
    .trim()
    .slice(0, 240)
}

function hasReflectedStripeSecret(
  text: string,
  secrets: readonly (string | null | undefined)[],
): boolean {
  if (text.length === 0) return false
  const lowerText = text.toLowerCase()
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) {
      if (text.includes(secret) || lowerText.includes(secret.toLowerCase())) {
        return true
      }
      const encoded = encodeURIComponent(secret)
      if (encoded !== secret && (text.includes(encoded) || lowerText.includes(encoded.toLowerCase()))) {
        return true
      }
    }
  }
  return false
}

function hasReflectedStripeSecretInJson(
  value: unknown,
  secrets: readonly (string | null | undefined)[],
): boolean {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (typeof current === 'string') {
      if (hasReflectedStripeSecret(current, secrets)) return true
      continue
    }
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        stack.push(current[i])
      }
      continue
    }
    if (current && typeof current === 'object') {
      for (const [key, entry] of Object.entries(current as Record<string, unknown>)) {
        if (hasReflectedStripeSecret(key, secrets)) return true
        stack.push(entry)
      }
    }
  }
  return false
}

/**
 * Validates a caller-supplied checkout or portal redirect URL against an
 * explicit HTTPS origin allowlist (default `https://budds.app`).
 * Rejects `http:`, `javascript:`, `data:`, protocol-relative `//`, userinfo `@`,
 * backslashes, control chars, path traversal, and foreign hosts.
 */
export function validateBillingRedirectUrl(
  rawUrl: unknown,
  allowedOrigins: readonly string[] = DEFAULT_BUDDS_ALLOWED_REDIRECT_ORIGINS,
): { readonly ok: true, readonly url: string } | { readonly ok: false, readonly reason: string } {
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: 'Redirect URL must be a string' }
  }
  const trimmed = rawUrl.trim()
  if (
    trimmed.length === 0
    || trimmed !== rawUrl
    || trimmed.length > MAX_REDIRECT_URL_LENGTH
    || hasWhitespaceOrControlChar(trimmed)
    || trimmed.includes('\\')
    || trimmed.startsWith('//')
    || !trimmed.startsWith('https://')
  ) {
    return { ok: false, reason: 'Redirect URL must be a canonical HTTPS URL' }
  }

  const validatedOrigins = validateAllowedOrigins(allowedOrigins)
  if (!validatedOrigins) {
    return { ok: false, reason: 'Allowed redirect origins configuration is invalid' }
  }

  // Reject raw `..` and percent-encoded dot-segment traversal BEFORE `new URL()`
  // collapses dot segments during normalization.
  const rawAfterScheme = trimmed.slice('https://'.length)
  const rawPathStart = rawAfterScheme.indexOf('/')
  if (rawPathStart !== -1) {
    const rawPathAndRest = rawAfterScheme.slice(rawPathStart)
    const rawPathOnly = rawPathAndRest.split(/[?#]/, 1)[0] ?? ''
    const rawSegments = rawPathOnly.split('/')
    for (const segment of rawSegments) {
      const normalizedSegment = segment.toLowerCase().replace(/%2e/g, '.')
      if (normalizedSegment === '..') {
        return { ok: false, reason: 'Redirect URL contains forbidden path traversal' }
      }
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    return { ok: false, reason: 'Redirect URL failed URL parsing' }
  }

  if (
    parsed.protocol !== 'https:'
    || parsed.username !== ''
    || parsed.password !== ''
    || !validatedOrigins.includes(parsed.origin)
  ) {
    return { ok: false, reason: 'Redirect URL origin is not in the HTTPS allowlist' }
  }

  return { ok: true, url: parsed.toString() }
}

function assertCanonicalStripeHostedUrl(rawUrl: unknown, expectedHost: string): string | null {
  if (
    typeof rawUrl !== 'string'
    || rawUrl.length === 0
    || rawUrl.length > MAX_REDIRECT_URL_LENGTH
    || hasWhitespaceOrControlChar(rawUrl)
    || rawUrl.includes('\\')
    || !rawUrl.startsWith('https://')
  ) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    return null
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.hostname !== expectedHost
    || parsed.port !== ''
    || parsed.username !== ''
    || parsed.password !== ''
  ) {
    return null
  }
  return parsed.toString()
}

// ============================================================================
// Constant-Time Web Crypto HMAC-SHA256 Helpers
// ============================================================================

function copyToArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

function bytesToLowerHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function timingSafeEqualHex(left: string, right: string): boolean {
  if (
    typeof left !== 'string'
    || typeof right !== 'string'
    || left.length !== right.length
    || left.length === 0
  ) {
    return false
  }
  let diff = 0
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}

/**
 * Computes the canonical Stripe `v1` HMAC-SHA256 hex signature over
 * `${timestampSeconds}.${rawBody}` using Web Crypto.
 */
export async function computeStripeWebhookSignatureHex(
  webhookSecret: string,
  timestampSeconds: number,
  rawBody: string | Uint8Array,
): Promise<string> {
  if (!isValidStripeWebhookSecret(webhookSecret)) {
    throw new Error('Invalid Stripe webhook secret')
  }
  if (typeof timestampSeconds !== 'number' || !Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0) {
    throw new Error('Invalid Stripe webhook timestamp')
  }

  const secretBytes = copyToArrayBufferBytes(utf8Encoder.encode(webhookSecret))
  const prefixBytes = utf8Encoder.encode(`${timestampSeconds}.`)
  const bodyBytes = typeof rawBody === 'string'
    ? utf8Encoder.encode(rawBody)
    : rawBody

  const signedPayload = new Uint8Array(new ArrayBuffer(prefixBytes.byteLength + bodyBytes.byteLength))
  signedPayload.set(prefixBytes, 0)
  signedPayload.set(bodyBytes, prefixBytes.byteLength)

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, signedPayload)
  return bytesToLowerHex(new Uint8Array(mac))
}

/**
 * Parses a Stripe `Stripe-Signature` header (`t=<unix_seconds>,v1=<hex>,...`).
 * Supports multiple `v1` signatures for secret rotation and ignores unknown
 * scheme versions (`v0`, `v2`, etc.) cleanly.
 */
function parseStripeSignatureHeader(header: string): {
  readonly ok: true
  readonly timestampSeconds: number
  readonly v1Signatures: readonly string[]
} | {
  readonly ok: false
  readonly message: string
} {
  if (header.length === 0 || header.length > MAX_SIGNATURE_HEADER_LENGTH || hasControlChar(header)) {
    return { ok: false, message: 'Stripe-Signature header is missing or malformed' }
  }

  const parts = header.split(',')
  let timestampSeconds: number | null = null
  const v1Signatures: string[] = []

  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (part.length === 0) {
      return { ok: false, message: 'Stripe-Signature header contains an empty segment' }
    }
    const equalsIndex = part.indexOf('=')
    if (equalsIndex <= 0 || equalsIndex === part.length - 1) {
      return { ok: false, message: 'Stripe-Signature header segment is malformed' }
    }
    const key = part.slice(0, equalsIndex).trim()
    const value = part.slice(equalsIndex + 1).trim()
    if (key.length === 0 || value.length === 0 || hasWhitespaceOrControlChar(key) || hasWhitespaceOrControlChar(value)) {
      return { ok: false, message: 'Stripe-Signature header key/value is malformed' }
    }

    if (key === 't') {
      if (timestampSeconds !== null || !POSITIVE_UNIX_SECONDS_REGEX.test(value)) {
        return { ok: false, message: 'Stripe-Signature timestamp is duplicate or malformed' }
      }
      const parsedTimestamp = Number(value)
      if (!Number.isSafeInteger(parsedTimestamp) || parsedTimestamp <= 0) {
        return { ok: false, message: 'Stripe-Signature timestamp is out of bounds' }
      }
      timestampSeconds = parsedTimestamp
    }
    else if (key === 'v1') {
      if (!HEX_64_REGEX.test(value)) {
        return { ok: false, message: 'Stripe-Signature v1 digest must be a 64-character hex string' }
      }
      if (v1Signatures.length >= MAX_V1_SIGNATURES) {
        return { ok: false, message: 'Stripe-Signature header contains too many v1 signatures' }
      }
      v1Signatures.push(value.toLowerCase())
    }
    // Unknown scheme keys (e.g. `v0`, `v2`) are safely ignored per Stripe's
    // forward-compatibility specification.
  }

  if (timestampSeconds === null || v1Signatures.length === 0) {
    return { ok: false, message: 'Stripe-Signature header requires a valid timestamp and v1 signature' }
  }

  return {
    ok: true,
    timestampSeconds,
    v1Signatures: Object.freeze(v1Signatures),
  }
}

/**
 * Verifies a Stripe webhook payload's byte-size cap, `Stripe-Signature`
 * header format, replay + future-skew tolerance window, and constant-time
 * HMAC-SHA256 digest over exact raw UTF-8 bytes BEFORE any JSON parsing.
 */
export async function verifyStripeWebhookSignature(
  input: VerifyStripeWebhookSignatureInput,
): Promise<VerifyStripeWebhookSignatureResult> {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      code: 'webhook_payload_invalid',
      message: 'Webhook verification input is missing',
    }
  }

  if (!isValidStripeWebhookSecret(input.webhookSecret)) {
    return {
      ok: false,
      code: 'billing_provider_unconfigured',
      message: 'Stripe webhook secret is not configured',
    }
  }

  const maxPayloadBytes = validateBoundedPositiveInt(
    input.maxPayloadBytes,
    DEFAULT_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES,
    MAX_STRIPE_WEBHOOK_MAX_PAYLOAD_BYTES,
  )
  const toleranceSeconds = validateBoundedPositiveInt(
    input.toleranceSeconds,
    DEFAULT_STRIPE_WEBHOOK_TOLERANCE_SECONDS,
    MAX_STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  )
  if (maxPayloadBytes === null || toleranceSeconds === null) {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Webhook verification limits are invalid',
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Webhook verification clock timestamp is invalid',
    }
  }

  let bodyBytes: Uint8Array
  if (typeof input.rawBody === 'string') {
    if (input.rawBody.length === 0) {
      return {
        ok: false,
        code: 'webhook_payload_invalid',
        message: 'Webhook raw body must not be empty',
      }
    }
    // UTF-8 byte length is always >= UTF-16 string length, so reject oversized
    // strings before allocating a large Uint8Array.
    if (input.rawBody.length > maxPayloadBytes) {
      return {
        ok: false,
        code: 'webhook_payload_too_large',
        message: 'Webhook raw body exceeds maximum allowed byte size',
      }
    }
    bodyBytes = utf8Encoder.encode(input.rawBody)
  }
  else if (input.rawBody instanceof Uint8Array) {
    bodyBytes = input.rawBody
  }
  else {
    return {
      ok: false,
      code: 'webhook_payload_invalid',
      message: 'Webhook raw body must be a UTF-8 string or Uint8Array',
    }
  }

  if (bodyBytes.byteLength === 0) {
    return {
      ok: false,
      code: 'webhook_payload_invalid',
      message: 'Webhook raw body must not be empty',
    }
  }

  if (bodyBytes.byteLength > maxPayloadBytes) {
    return {
      ok: false,
      code: 'webhook_payload_too_large',
      message: 'Webhook raw body exceeds maximum allowed byte size',
    }
  }

  if (typeof input.signatureHeader !== 'string' || input.signatureHeader.trim().length === 0) {
    return {
      ok: false,
      code: 'webhook_signature_missing',
      message: 'Stripe-Signature header is missing',
    }
  }

  const parsedHeader = parseStripeSignatureHeader(input.signatureHeader)
  if (!parsedHeader.ok) {
    return {
      ok: false,
      code: 'webhook_signature_invalid',
      message: parsedHeader.message,
    }
  }

  const signedAtMs = parsedHeader.timestampSeconds * 1000
  const toleranceMs = toleranceSeconds * 1000
  if (nowMs - signedAtMs > toleranceMs) {
    return {
      ok: false,
      code: 'webhook_timestamp_expired',
      message: 'Stripe webhook timestamp is outside the replay tolerance window',
    }
  }
  if (signedAtMs - nowMs > toleranceMs) {
    return {
      ok: false,
      code: 'webhook_timestamp_in_future',
      message: 'Stripe webhook timestamp is too far in the future',
    }
  }

  const expectedHex = await computeStripeWebhookSignatureHex(
    input.webhookSecret,
    parsedHeader.timestampSeconds,
    bodyBytes,
  )

  // Compare against every parsed v1 signature without early exit so timing
  // does not reveal which rotated secret index matched.
  let matched = 0
  for (const candidateHex of parsedHeader.v1Signatures) {
    if (timingSafeEqualHex(expectedHex, candidateHex)) {
      matched |= 1
    }
  }

  if (matched !== 1) {
    return {
      ok: false,
      code: 'webhook_signature_invalid',
      message: 'Stripe webhook HMAC-SHA256 signature verification failed',
    }
  }

  let rawBodyText: string
  try {
    rawBodyText = typeof input.rawBody === 'string'
      ? input.rawBody
      : utf8DecoderStrict.decode(bodyBytes)
  }
  catch {
    return {
      ok: false,
      code: 'webhook_payload_invalid',
      message: 'Webhook raw body is not valid UTF-8',
    }
  }

  return Object.freeze({
    ok: true,
    timestampSeconds: parsedHeader.timestampSeconds,
    rawBodyText,
    payloadByteLength: bodyBytes.byteLength,
  })
}

// ============================================================================
// Deterministic Stripe Webhook Event Normalization
// ============================================================================

const stripeWebhookEnvelopeSchema = z.object({
  id: z.string().regex(STRIPE_EVENT_ID_REGEX),
  type: z.string().min(1).max(128),
  created: z.number().int().positive(),
  data: z.object({
    object: z.record(z.string(), z.unknown()),
  }),
})

function extractStripeId(value: unknown, regex: RegExp): string | null {
  if (typeof value === 'string' && regex.test(value)) {
    return value
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const nestedId = (value as Record<string, unknown>).id
    if (typeof nestedId === 'string' && regex.test(nestedId)) {
      return nestedId
    }
  }
  return null
}

function extractSafeOwnerUserRef(obj: Record<string, unknown>): string | null {
  const candidates: unknown[] = []
  if (typeof obj.client_reference_id === 'string') {
    candidates.push(obj.client_reference_id)
  }
  if (obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)) {
    const metadata = obj.metadata as Record<string, unknown>
    candidates.push(metadata.budds_owner_user_ref, metadata.owner_user_ref)
  }
  if (
    obj.subscription_details
    && typeof obj.subscription_details === 'object'
    && !Array.isArray(obj.subscription_details)
  ) {
    const details = obj.subscription_details as Record<string, unknown>
    if (details.metadata && typeof details.metadata === 'object' && !Array.isArray(details.metadata)) {
      const metadata = details.metadata as Record<string, unknown>
      candidates.push(metadata.budds_owner_user_ref, metadata.owner_user_ref)
    }
  }
  if (
    obj.parent
    && typeof obj.parent === 'object'
    && !Array.isArray(obj.parent)
  ) {
    const parentSubDetails = (obj.parent as Record<string, unknown>).subscription_details
    if (
      parentSubDetails
      && typeof parentSubDetails === 'object'
      && !Array.isArray(parentSubDetails)
    ) {
      const metadata = (parentSubDetails as Record<string, unknown>).metadata
      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        const metaRecord = metadata as Record<string, unknown>
        candidates.push(metaRecord.budds_owner_user_ref, metaRecord.owner_user_ref)
      }
    }
  }

  for (const candidate of candidates) {
    if (
      typeof candidate === 'string'
      && candidate.length >= 1
      && candidate.length <= MAX_OWNER_USER_REF_LENGTH
      && PRINTABLE_ASCII_REGEX.test(candidate)
      && !candidate.includes('@')
    ) {
      return candidate
    }
  }
  return null
}

function extractSafeCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return /^[a-z]{3}$/.test(normalized) ? normalized : null
}

function extractNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value
  }
  return null
}

function extractUnixSecondsToMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    const ms = value * 1000
    return Number.isSafeInteger(ms) && ms > 0 ? ms : null
  }
  return null
}

function inspectItemPrice(itemRecord: Record<string, unknown>): {
  readonly priceId: string | null
  readonly malformed: boolean
} {
  const parsePriceCandidate = (value: unknown): {
    readonly present: boolean
    readonly priceId: string | null
    readonly malformed: boolean
  } => {
    if (value === undefined || value === null) {
      return { present: false, priceId: null, malformed: false }
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      return trimmed.length > 0
        ? { present: true, priceId: trimmed, malformed: false }
        : { present: true, priceId: null, malformed: true }
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      const id = (value as Record<string, unknown>).id
      if (typeof id === 'string' && id.trim().length > 0) {
        return { present: true, priceId: id.trim(), malformed: false }
      }
      return { present: true, priceId: null, malformed: true }
    }
    return { present: true, priceId: null, malformed: true }
  }

  const fromPrice = parsePriceCandidate(itemRecord.price)
  if (fromPrice.present) {
    return { priceId: fromPrice.priceId, malformed: fromPrice.malformed }
  }

  // Stripe 2025-03-31.basil+ Invoice Line Item `pricing.price_details.price`
  if (itemRecord.pricing !== undefined && itemRecord.pricing !== null) {
    if (typeof itemRecord.pricing !== 'object' || Array.isArray(itemRecord.pricing)) {
      return { priceId: null, malformed: true }
    }
    const priceDetails = (itemRecord.pricing as Record<string, unknown>).price_details
    if (priceDetails !== undefined && priceDetails !== null) {
      if (typeof priceDetails !== 'object' || Array.isArray(priceDetails)) {
        return { priceId: null, malformed: true }
      }
      const fromPricing = parsePriceCandidate((priceDetails as Record<string, unknown>).price)
      if (fromPricing.present) {
        return { priceId: fromPricing.priceId, malformed: fromPricing.malformed }
      }
    }
  }

  const fromPlan = parsePriceCandidate(itemRecord.plan)
  if (fromPlan.present) {
    return { priceId: fromPlan.priceId, malformed: fromPlan.malformed }
  }

  return { priceId: null, malformed: false }
}

function extractPriceIdFromItemsContainer(container: unknown): {
  readonly found: boolean
  readonly priceId: string | null
  readonly distinctPriceIds: readonly string[]
  readonly malformed: boolean
  readonly invalid: boolean
} {
  if (!container || typeof container !== 'object' || Array.isArray(container)) {
    return { found: false, priceId: null, distinctPriceIds: [], malformed: false, invalid: false }
  }
  const data = (container as Record<string, unknown>).data
  if (!Array.isArray(data) || data.length === 0) {
    return { found: false, priceId: null, distinctPriceIds: [], malformed: false, invalid: false }
  }

  const priceIds: string[] = []
  let malformed = false
  let hasMissingPrice = false

  for (const item of data) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { found: true, priceId: null, distinctPriceIds: [], malformed: true, invalid: true }
    }
    const inspected = inspectItemPrice(item as Record<string, unknown>)
    if (inspected.malformed) {
      malformed = true
    }
    else if (inspected.priceId === null) {
      hasMissingPrice = true
    }
    else {
      priceIds.push(inspected.priceId)
    }
  }

  const distinctPriceIds = Object.freeze([...new Set(priceIds)])
  const invalid = malformed || hasMissingPrice || distinctPriceIds.length !== 1
  return {
    found: true,
    priceId: invalid ? null : distinctPriceIds[0]!,
    distinctPriceIds,
    malformed,
    invalid,
  }
}

function extractFirstItemPeriodEndMs(container: unknown): number | null {
  if (!container || typeof container !== 'object' || Array.isArray(container)) return null
  const data = (container as Record<string, unknown>).data
  if (!Array.isArray(data) || data.length === 0) return null
  const first = data[0]
  if (!first || typeof first !== 'object' || Array.isArray(first)) return null
  return extractUnixSecondsToMs((first as Record<string, unknown>).current_period_end)
}

function extractFirstItemPeriodStartMs(container: unknown): number | null {
  if (!container || typeof container !== 'object' || Array.isArray(container)) return null
  const data = (container as Record<string, unknown>).data
  if (!Array.isArray(data) || data.length === 0) return null
  const first = data[0]
  if (!first || typeof first !== 'object' || Array.isArray(first)) return null
  return extractUnixSecondsToMs((first as Record<string, unknown>).current_period_start)
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function extractMetadataSubscriptionRef(obj: Record<string, unknown>): string | null {
  const metadata = asPlainRecord(obj.metadata)
  if (!metadata) return null
  return extractStripeId(metadata.subscriptionId, STRIPE_SUBSCRIPTION_ID_REGEX)
    ?? extractStripeId(metadata.subscription_id, STRIPE_SUBSCRIPTION_ID_REGEX)
}

function mergeConsistentRefs(
  ...refs: readonly (string | null | undefined)[]
): { readonly ok: true, readonly value: string | null } | { readonly ok: false } {
  let resolved: string | null = null
  for (const ref of refs) {
    if (ref === null || ref === undefined) continue
    if (resolved !== null && resolved !== ref) {
      return { ok: false }
    }
    resolved = ref
  }
  return { ok: true, value: resolved }
}

/**
 * Extracts metadata subscription hints from an already signature-verified Stripe
 * `charge.refunded` or `charge.dispute.created` webhook payload strictly as a
 * consistency hint (never authoritative subscription identity).
 */
export function extractStripeChargeMetadataSubscriptionHint(
  rawBytes: Uint8Array,
): { readonly ok: true, readonly hint: string | null } | { readonly ok: false } {
  try {
    const parsed = JSON.parse(utf8DecoderStrict.decode(rawBytes)) as unknown
    const envelope = asPlainRecord(parsed)
    const data = envelope ? asPlainRecord(envelope.data) : null
    const obj = data ? asPlainRecord(data.object) : null
    if (!obj) return { ok: true, hint: null }
    const chargeObj = asPlainRecord(obj.charge)
    const piObj = asPlainRecord(obj.payment_intent)
    const invoiceObj = asPlainRecord(obj.invoice)
    const chargeInvoiceObj = chargeObj ? asPlainRecord(chargeObj.invoice) : null
    const merged = mergeConsistentRefs(
      extractMetadataSubscriptionRef(obj),
      chargeObj ? extractMetadataSubscriptionRef(chargeObj) : null,
      piObj ? extractMetadataSubscriptionRef(piObj) : null,
      invoiceObj ? extractMetadataSubscriptionRef(invoiceObj) : null,
      chargeInvoiceObj ? extractMetadataSubscriptionRef(chargeInvoiceObj) : null,
    )
    if (!merged.ok) return { ok: false }
    return { ok: true, hint: merged.value }
  }
  catch {
    return { ok: true, hint: null }
  }
}

function extractInvoiceSubscriptionRef(invoiceObj: Record<string, unknown>): string | null {
  const direct = extractStripeId(invoiceObj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX)
  if (direct) return direct
  const parent = asPlainRecord(invoiceObj.parent)
  const parentSubDetails = parent ? asPlainRecord(parent.subscription_details) : null
  if (parentSubDetails) {
    const fromParent = extractStripeId(parentSubDetails.subscription, STRIPE_SUBSCRIPTION_ID_REGEX)
    if (fromParent) return fromParent
  }
  return null
}

function extractAssociationFromInvoiceObject(invoiceObj: Record<string, unknown>): {
  readonly customerRef: string | null
  readonly subscriptionRef: string | null
  readonly metadataSubscriptionHint: string | null
  readonly metadataSubscriptionConflict: boolean
} {
  const subscriptionRef = extractInvoiceSubscriptionRef(invoiceObj)
  const metadataSubscriptionHint = extractMetadataSubscriptionRef(invoiceObj)
  return {
    customerRef: extractStripeId(invoiceObj.customer, STRIPE_CUSTOMER_ID_REGEX),
    subscriptionRef,
    metadataSubscriptionHint,
    metadataSubscriptionConflict: subscriptionRef !== null
      && metadataSubscriptionHint !== null
      && subscriptionRef !== metadataSubscriptionHint,
  }
}

function mergeCustomerRefs(
  ...refs: readonly (string | null | undefined)[]
): { readonly ok: true, readonly customerRef: string | null } | { readonly ok: false } {
  let resolved: string | null = null
  for (const ref of refs) {
    if (ref === null || ref === undefined) continue
    if (resolved !== null && resolved !== ref) {
      return { ok: false }
    }
    resolved = ref
  }
  return { ok: true, customerRef: resolved }
}

function buildStripeInvoicePaymentsUrl(paymentIntentRef: string): string | null {
  if (!STRIPE_PAYMENT_INTENT_ID_REGEX.test(paymentIntentRef)) {
    return null
  }
  return `${STRIPE_INVOICE_PAYMENTS_URL}?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(paymentIntentRef)}&expand[]=data.invoice&limit=2`
}

function extractAssociationFromChargeObject(chargeObj: Record<string, unknown>): {
  readonly customerRef: string | null
  readonly subscriptionRef: string | null
  readonly metadataSubscriptionHint: string | null
  readonly metadataSubscriptionConflict: boolean
  readonly followUpInvoiceRef: string | null
  readonly resolvedInvoiceId: string | null
  readonly hasExpandedInvoice: boolean
  readonly paymentIntentRef: string | null
  readonly customerConflict: boolean
  readonly invoiceConflict: boolean
} {
  const chargeCustomerRef = extractStripeId(chargeObj.customer, STRIPE_CUSTOMER_ID_REGEX)
  const invoiceObj = asPlainRecord(chargeObj.invoice)
  const piObj = asPlainRecord(chargeObj.payment_intent)
  const invoiceAssoc = invoiceObj ? extractAssociationFromInvoiceObject(invoiceObj) : null
  const piCustomerRef = piObj
    ? extractStripeId(piObj.customer, STRIPE_CUSTOMER_ID_REGEX)
    : null
  const piInvoiceObj = piObj ? asPlainRecord(piObj.invoice) : null
  const piInvoiceAssoc = piInvoiceObj ? extractAssociationFromInvoiceObject(piInvoiceObj) : null

  const mergedCustomer = mergeCustomerRefs(
    chargeCustomerRef,
    invoiceAssoc?.customerRef,
    piCustomerRef,
    piInvoiceAssoc?.customerRef,
  )

  const paymentIntentRef = extractStripeId(chargeObj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX)
  const chargeInvoiceId = extractStripeId(chargeObj.invoice, STRIPE_INVOICE_ID_REGEX)
  const piInvoiceId = piObj ? extractStripeId(piObj.invoice, STRIPE_INVOICE_ID_REGEX) : null
  const invoiceConflict = chargeInvoiceId !== null && piInvoiceId !== null && chargeInvoiceId !== piInvoiceId
  const resolvedInvoiceId = chargeInvoiceId ?? piInvoiceId
  const hasExpandedInvoice = invoiceObj !== null || piInvoiceObj !== null

  const mergedSubscription = mergeConsistentRefs(
    invoiceAssoc?.subscriptionRef,
    piInvoiceAssoc?.subscriptionRef,
    extractStripeId(chargeObj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX),
  )
  const subscriptionRef = mergedSubscription.ok ? mergedSubscription.value : null
  const mergedMetaHint = mergeConsistentRefs(
    extractMetadataSubscriptionRef(chargeObj),
    piObj ? extractMetadataSubscriptionRef(piObj) : null,
    invoiceAssoc?.metadataSubscriptionHint,
    piInvoiceAssoc?.metadataSubscriptionHint,
  )
  const metadataSubscriptionHint = mergedMetaHint.ok ? mergedMetaHint.value : null
  const metadataSubscriptionConflict = !mergedSubscription.ok
    || !mergedMetaHint.ok
    || (invoiceAssoc?.metadataSubscriptionConflict ?? false)
    || (piInvoiceAssoc?.metadataSubscriptionConflict ?? false)
    || (subscriptionRef !== null && metadataSubscriptionHint !== null && subscriptionRef !== metadataSubscriptionHint)

  // If `charge.invoice` (or `payment_intent.invoice`) is an unexpanded string ID `in_...`, return it for Path A GET.
  const followUpInvoiceRef = subscriptionRef === null && !hasExpandedInvoice
    ? resolvedInvoiceId
    : null

  return {
    customerRef: mergedCustomer.ok ? mergedCustomer.customerRef : null,
    subscriptionRef,
    metadataSubscriptionHint,
    metadataSubscriptionConflict,
    followUpInvoiceRef,
    resolvedInvoiceId,
    hasExpandedInvoice,
    paymentIntentRef,
    customerConflict: !mergedCustomer.ok,
    invoiceConflict,
  }
}

function extractAssociationFromPaymentIntentObject(piObj: Record<string, unknown>): {
  readonly customerRef: string | null
  readonly subscriptionRef: string | null
  readonly metadataSubscriptionHint: string | null
  readonly metadataSubscriptionConflict: boolean
  readonly followUpInvoiceRef: string | null
  readonly resolvedInvoiceId: string | null
  readonly hasExpandedInvoice: boolean
  readonly customerConflict: boolean
  readonly invoiceConflict: boolean
} {
  const piCustomerRef = extractStripeId(piObj.customer, STRIPE_CUSTOMER_ID_REGEX)
  const latestChargeObj = asPlainRecord(piObj.latest_charge)
  const piInvoiceObj = asPlainRecord(piObj.invoice)
  const piInvoiceAssoc = piInvoiceObj ? extractAssociationFromInvoiceObject(piInvoiceObj) : null
  const piInvoiceId = extractStripeId(piObj.invoice, STRIPE_INVOICE_ID_REGEX)

  const fromCharge = latestChargeObj
    ? extractAssociationFromChargeObject(latestChargeObj)
    : null

  const mergedCustomer = mergeCustomerRefs(
    piCustomerRef,
    fromCharge?.customerRef,
    piInvoiceAssoc?.customerRef,
  )

  const invoiceConflict = (fromCharge?.invoiceConflict ?? false)
    || (
      fromCharge?.resolvedInvoiceId !== null
      && fromCharge?.resolvedInvoiceId !== undefined
      && piInvoiceId !== null
      && fromCharge.resolvedInvoiceId !== piInvoiceId
    )

  const customerConflict = (fromCharge?.customerConflict ?? false) || !mergedCustomer.ok
  const resolvedInvoiceId = fromCharge?.resolvedInvoiceId ?? piInvoiceId
  const hasExpandedInvoice = (fromCharge?.hasExpandedInvoice ?? false) || piInvoiceObj !== null

  const mergedSubscription = mergeConsistentRefs(
    fromCharge?.subscriptionRef,
    piInvoiceAssoc?.subscriptionRef,
  )
  const subscriptionRef = mergedSubscription.ok ? mergedSubscription.value : null
  const mergedMetaHint = mergeConsistentRefs(
    fromCharge?.metadataSubscriptionHint,
    extractMetadataSubscriptionRef(piObj),
    piInvoiceAssoc?.metadataSubscriptionHint,
  )
  const metadataSubscriptionHint = mergedMetaHint.ok ? mergedMetaHint.value : null
  const metadataSubscriptionConflict = !mergedSubscription.ok
    || !mergedMetaHint.ok
    || (fromCharge?.metadataSubscriptionConflict ?? false)
    || (piInvoiceAssoc?.metadataSubscriptionConflict ?? false)
    || (subscriptionRef !== null && metadataSubscriptionHint !== null && subscriptionRef !== metadataSubscriptionHint)

  const followUpInvoiceRef = subscriptionRef === null && !hasExpandedInvoice
    ? (fromCharge?.followUpInvoiceRef ?? piInvoiceId)
    : null

  return {
    customerRef: mergedCustomer.ok ? mergedCustomer.customerRef : null,
    subscriptionRef,
    metadataSubscriptionHint,
    metadataSubscriptionConflict,
    followUpInvoiceRef,
    resolvedInvoiceId,
    hasExpandedInvoice,
    customerConflict,
    invoiceConflict,
  }
}

function makeWebhookFailure(params: {
  readonly code: M3BillingErrorCode
  readonly message: string
  readonly retryable?: boolean
  readonly eventId?: string
  readonly rawEventType?: string
}): M3BillingWebhookVerificationResult {
  return Object.freeze({
    ok: false as const,
    provider: 'stripe' as const,
    code: params.code,
    message: params.message,
    retryable: params.retryable ?? false,
    ...(params.eventId ? { eventId: params.eventId } : {}),
    ...(params.rawEventType ? { rawEventType: params.rawEventType } : {}),
  })
}

function finalizeNormalizedEvent(
  candidate: M3BillingNormalizedWebhookEvent,
  rawEventType: string,
): M3BillingWebhookVerificationResult {
  const parsed = m3BillingNormalizedWebhookEventSchema.safeParse(candidate)
  if (!parsed.success) {
    return makeWebhookFailure({
      code: 'webhook_payload_invalid',
      message: 'Normalized Stripe webhook event failed schema validation',
      eventId: candidate.eventId,
      rawEventType,
    })
  }
  return Object.freeze({
    ok: true as const,
    provider: 'stripe' as const,
    event: Object.freeze(parsed.data),
  })
}

/**
 * Normalizes a verified Stripe webhook payload into a provider-neutral
 * `M3BillingNormalizedWebhookEvent` with strict price-ID allowlisting and zero
 * raw PII, payment method, card, or secret fields.
 */
export function normalizeStripeWebhookEvent(
  rawPayload: unknown,
  config: StripeBillingConfigInput | ValidatedStripeBillingConfig | null | undefined,
): M3BillingWebhookVerificationResult {
  const validatedConfig = (
    config
    && typeof config === 'object'
    && 'priceIdToPlan' in config
    && config.priceIdToPlan instanceof Map
  )
    ? config
    : validateStripeBillingConfig(config as StripeBillingConfigInput | null | undefined)

  if (!validatedConfig) {
    return makeWebhookFailure({
      code: 'billing_provider_unconfigured',
      message: 'Stripe billing provider is not configured',
    })
  }

  const envelope = stripeWebhookEnvelopeSchema.safeParse(rawPayload)
  if (!envelope.success) {
    return makeWebhookFailure({
      code: 'webhook_payload_invalid',
      message: 'Stripe webhook event envelope is malformed',
    })
  }

  const { id: eventId, type: rawEventType, created } = envelope.data
  const occurredAt = extractUnixSecondsToMs(created)
  if (occurredAt === null) {
    return makeWebhookFailure({
      code: 'webhook_payload_invalid',
      message: 'Stripe webhook event created timestamp is invalid',
      eventId,
      rawEventType,
    })
  }

  const obj = envelope.data.data.object
  const ownerUserRef = extractSafeOwnerUserRef(obj)

  const resolveConfiguredPrice = (priceId: string | null) => {
    if (!priceId) return null
    return validatedConfig.priceIdToPlan.get(priceId) ?? null
  }

  switch (rawEventType) {
    case 'checkout.session.completed': {
      const checkoutSessionRef = extractStripeId(obj.id, STRIPE_CHECKOUT_SESSION_ID_REGEX)
      if (!checkoutSessionRef) {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe checkout.session.completed payload missing valid session id',
          eventId,
          rawEventType,
        })
      }
      if (obj.mode !== 'subscription') {
        return makeWebhookFailure({
          code: 'webhook_event_unsupported',
          message: 'Only subscription mode Stripe checkout sessions are supported',
          eventId,
          rawEventType,
        })
      }

      const lineItemPrice = extractPriceIdFromItemsContainer(obj.line_items)
      const metadataPriceId = (
        obj.metadata
        && typeof obj.metadata === 'object'
        && !Array.isArray(obj.metadata)
        && typeof (obj.metadata as Record<string, unknown>).budds_price_id === 'string'
      )
        ? (obj.metadata as Record<string, unknown>).budds_price_id as string
        : null

      if (lineItemPrice.invalid) {
        return makeWebhookFailure({
          code: 'unrecognized_price_id',
          message: 'Stripe checkout session contained malformed or multi-price line items',
          eventId,
          rawEventType,
        })
      }

      if (lineItemPrice.priceId && metadataPriceId && lineItemPrice.priceId !== metadataPriceId) {
        return makeWebhookFailure({
          code: 'unrecognized_price_id',
          message: 'Stripe checkout session line item price mismatched metadata price id',
          eventId,
          rawEventType,
        })
      }

      const resolvedPriceId = lineItemPrice.priceId ?? metadataPriceId
      const mappedPlan = resolveConfiguredPrice(resolvedPriceId)
      if (!mappedPlan) {
        return makeWebhookFailure({
          code: 'unrecognized_price_id',
          message: 'Stripe checkout session referenced an unrecognized price id',
          eventId,
          rawEventType,
        })
      }

      const paymentStatus = typeof obj.payment_status === 'string' ? obj.payment_status : ''
      const subscriptionStatus: M3BillingSubscriptionStatus = paymentStatus === 'paid'
        ? 'active'
        : 'unpaid'

      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: 'checkout.completed',
        occurredAt,
        customerRef: extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX),
        subscriptionRef: extractStripeId(obj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX),
        checkoutSessionRef,
        chargeRef: null,
        paymentIntentRef: extractStripeId(obj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX),
        ownerUserRef,
        planTier: mappedPlan.planTier,
        billingInterval: mappedPlan.billingInterval,
        subscriptionStatus,
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: extractSafeCurrency(obj.currency),
        amountCents: extractNonNegativeInt(obj.amount_total),
        refundedAmountCents: null,
      }, rawEventType)
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const subscriptionRef = extractStripeId(obj.id, STRIPE_SUBSCRIPTION_ID_REGEX)
      if (!subscriptionRef) {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe subscription event missing valid subscription id',
          eventId,
          rawEventType,
        })
      }

      const itemPrice = extractPriceIdFromItemsContainer(obj.items)
      if (!itemPrice.found || itemPrice.invalid) {
        return makeWebhookFailure({
          code: 'unrecognized_price_id',
          message: 'Stripe subscription event missing a single valid allowlisted price id',
          eventId,
          rawEventType,
        })
      }

      const mappedPlan = resolveConfiguredPrice(itemPrice.priceId)
      if (!mappedPlan) {
        return makeWebhookFailure({
          code: 'unrecognized_price_id',
          message: 'Stripe subscription event referenced an unrecognized price id',
          eventId,
          rawEventType,
        })
      }

      const stripeStatus = typeof obj.status === 'string' ? obj.status : ''
      const cancelAtPeriodEndRaw = obj.cancel_at_period_end === true
      const hasRawTopPeriodEnd = obj.current_period_end !== undefined && obj.current_period_end !== null
      const currentPeriodEndAt = hasRawTopPeriodEnd
        ? extractUnixSecondsToMs(obj.current_period_end)
        : extractFirstItemPeriodEndMs(obj.items)
      const hasRawTopPeriodStart = obj.current_period_start !== undefined && obj.current_period_start !== null
      const currentPeriodStartAt = hasRawTopPeriodStart
        ? extractUnixSecondsToMs(obj.current_period_start)
        : extractFirstItemPeriodStartMs(obj.items)

      let subscriptionStatus: M3BillingSubscriptionStatus
      let cancelAtPeriodEnd = false
      let revokedImmediately = false

      if (stripeStatus === 'canceled') {
        subscriptionStatus = 'canceled_immediately'
        revokedImmediately = true
      }
      else if (stripeStatus === 'unpaid') {
        subscriptionStatus = 'unpaid'
        revokedImmediately = true
      }
      else if (stripeStatus === 'incomplete_expired') {
        subscriptionStatus = 'incomplete_expired'
        revokedImmediately = true
      }
      else if (stripeStatus === 'past_due' || stripeStatus === 'incomplete' || stripeStatus === 'paused') {
        subscriptionStatus = 'past_due'
        revokedImmediately = false
      }
      else if (stripeStatus === 'active' || stripeStatus === 'trialing') {
        if (currentPeriodEndAt === null) {
          return makeWebhookFailure({
            code: 'webhook_payload_invalid',
            message: 'Stripe active or trialing subscription event requires a valid current_period_end timestamp',
            eventId,
            rawEventType,
          })
        }
        if (cancelAtPeriodEndRaw) {
          subscriptionStatus = 'canceled_at_period_end'
          cancelAtPeriodEnd = true
        }
        else {
          subscriptionStatus = stripeStatus
        }
      }
      else {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe subscription event contained an unsupported status',
          eventId,
          rawEventType,
        })
      }

      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: rawEventType === 'customer.subscription.created'
          ? 'subscription.created'
          : 'subscription.updated',
        occurredAt,
        customerRef: extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX),
        subscriptionRef,
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef,
        planTier: mappedPlan.planTier,
        billingInterval: mappedPlan.billingInterval,
        subscriptionStatus,
        ...(currentPeriodStartAt !== null ? { currentPeriodStartAt } : {}),
        currentPeriodEndAt,
        cancelAtPeriodEnd,
        revokedImmediately,
        refundScope: 'none',
        currency: extractSafeCurrency(obj.currency),
        amountCents: null,
        refundedAmountCents: null,
      }, rawEventType)
    }

    case 'customer.subscription.deleted': {
      const subscriptionRef = extractStripeId(obj.id, STRIPE_SUBSCRIPTION_ID_REGEX)
      if (!subscriptionRef) {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe customer.subscription.deleted payload missing valid subscription id',
          eventId,
          rawEventType,
        })
      }

      const itemPrice = extractPriceIdFromItemsContainer(obj.items)
      let planTier: M3BillingPaidPlanTier | null = null
      let billingInterval: M3BillingInterval | null = null

      if (itemPrice.found) {
        if (itemPrice.invalid) {
          return makeWebhookFailure({
            code: 'unrecognized_price_id',
            message: 'Stripe subscription deletion contained malformed price items',
            eventId,
            rawEventType,
          })
        }
        const mappedPlan = resolveConfiguredPrice(itemPrice.priceId)
        if (!mappedPlan) {
          return makeWebhookFailure({
            code: 'unrecognized_price_id',
            message: 'Stripe subscription deletion referenced an unrecognized price id',
            eventId,
            rawEventType,
          })
        }
        planTier = mappedPlan.planTier
        billingInterval = mappedPlan.billingInterval
      }

      const currentPeriodStartAt = extractUnixSecondsToMs(obj.current_period_start)
        ?? extractFirstItemPeriodStartMs(obj.items)
      const currentPeriodEndAt = extractUnixSecondsToMs(obj.current_period_end)
        ?? extractFirstItemPeriodEndMs(obj.items)

      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: 'subscription.deleted',
        occurredAt,
        customerRef: extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX),
        subscriptionRef,
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef,
        planTier,
        billingInterval,
        subscriptionStatus: 'canceled_immediately',
        ...(currentPeriodStartAt !== null ? { currentPeriodStartAt } : {}),
        currentPeriodEndAt,
        cancelAtPeriodEnd: false,
        revokedImmediately: true,
        refundScope: 'none',
        currency: extractSafeCurrency(obj.currency),
        amountCents: null,
        refundedAmountCents: null,
      }, rawEventType)
    }

    case 'charge.refunded': {
      const amountCents = extractNonNegativeInt(obj.amount)
      const refundedAmountCents = extractNonNegativeInt(obj.amount_refunded)
      const refundedFlag = obj.refunded === true

      if (amountCents === null || refundedAmountCents === null) {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe charge.refunded payload missing valid amount fields',
          eventId,
          rawEventType,
        })
      }

      const isFullRefund = refundedFlag || (amountCents > 0 && refundedAmountCents >= amountCents)
      const isPartialRefund = !isFullRefund && refundedAmountCents > 0 && refundedAmountCents < amountCents

      if (!isFullRefund && !isPartialRefund) {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe charge.refunded payload did not record a refunded amount',
          eventId,
          rawEventType,
        })
      }

      const paymentIntentObject = asPlainRecord(obj.payment_intent)
      const invoiceObject = asPlainRecord(obj.invoice)
      const invoiceRef = extractStripeId(obj.invoice, STRIPE_INVOICE_ID_REGEX)
      const customerRef = extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX)
        ?? (paymentIntentObject ? extractStripeId(paymentIntentObject.customer, STRIPE_CUSTOMER_ID_REGEX) : null)
        ?? (invoiceObject ? extractStripeId(invoiceObject.customer, STRIPE_CUSTOMER_ID_REGEX) : null)
      const subscriptionRef = extractStripeId(obj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX)
        ?? (invoiceObject ? extractInvoiceSubscriptionRef(invoiceObject) : null)

      // Full refunds revoke immediately to `refunded`.
      // Partial refunds are explicitly distinguished (`refundScope: 'partial'`)
      // and handled conservatively fail-closed (`past_due`, which never grants
      // paid access in `resolveEffectiveEntitlement`).
      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: 'charge.refunded',
        occurredAt,
        customerRef,
        subscriptionRef,
        checkoutSessionRef: null,
        chargeRef: extractStripeId(obj.id, STRIPE_CHARGE_ID_REGEX),
        paymentIntentRef: extractStripeId(obj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX),
        ...(invoiceRef !== null ? { invoiceRef } : {}),
        ownerUserRef: ownerUserRef ?? (paymentIntentObject ? extractSafeOwnerUserRef(paymentIntentObject) : null),
        planTier: null,
        billingInterval: null,
        subscriptionStatus: isFullRefund ? 'refunded' : 'past_due',
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: isFullRefund,
        refundScope: isFullRefund ? 'full' : 'partial',
        currency: extractSafeCurrency(obj.currency),
        amountCents,
        refundedAmountCents,
      }, rawEventType)
    }

    case 'charge.dispute.created': {
      const amountCents = extractNonNegativeInt(obj.amount)
      const chargeObject = asPlainRecord(obj.charge)
      const paymentIntentObject = asPlainRecord(obj.payment_intent)
      const chargeInvoiceObject = chargeObject ? asPlainRecord(chargeObject.invoice) : null
      const chargeRef = extractStripeId(obj.charge, STRIPE_CHARGE_ID_REGEX)
      const paymentIntentRef = extractStripeId(obj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX)
        ?? (chargeObject ? extractStripeId(chargeObject.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX) : null)
      const invoiceRef = extractStripeId(obj.invoice, STRIPE_INVOICE_ID_REGEX)
        ?? (chargeObject ? extractStripeId(chargeObject.invoice, STRIPE_INVOICE_ID_REGEX) : null)
      const customerRef = extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX)
        ?? (chargeObject ? extractStripeId(chargeObject.customer, STRIPE_CUSTOMER_ID_REGEX) : null)
        ?? (paymentIntentObject ? extractStripeId(paymentIntentObject.customer, STRIPE_CUSTOMER_ID_REGEX) : null)
        ?? (chargeInvoiceObject ? extractStripeId(chargeInvoiceObject.customer, STRIPE_CUSTOMER_ID_REGEX) : null)
      const subscriptionRef = extractStripeId(obj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX)
        ?? (chargeObject ? extractStripeId(chargeObject.subscription, STRIPE_SUBSCRIPTION_ID_REGEX) : null)
        ?? (chargeInvoiceObject ? extractInvoiceSubscriptionRef(chargeInvoiceObject) : null)
      const resolvedOwnerUserRef = ownerUserRef
        ?? (chargeObject ? extractSafeOwnerUserRef(chargeObject) : null)
        ?? (paymentIntentObject ? extractSafeOwnerUserRef(paymentIntentObject) : null)

      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: 'charge.disputed',
        occurredAt,
        customerRef,
        subscriptionRef,
        checkoutSessionRef: null,
        chargeRef,
        paymentIntentRef,
        ...(invoiceRef !== null ? { invoiceRef } : {}),
        ownerUserRef: resolvedOwnerUserRef,
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: true,
        refundScope: 'none',
        currency: extractSafeCurrency(obj.currency),
        amountCents,
        refundedAmountCents: null,
      }, rawEventType)
    }

    case 'invoice.payment_failed': {
      const linePrice = extractPriceIdFromItemsContainer(obj.lines)
      let planTier: M3BillingPaidPlanTier | null = null
      let billingInterval: M3BillingInterval | null = null

      if (linePrice.found) {
        if (linePrice.malformed) {
          return makeWebhookFailure({
            code: 'unrecognized_price_id',
            message: 'Stripe invoice.payment_failed contained malformed line item prices',
            eventId,
            rawEventType,
          })
        }
        if (linePrice.distinctPriceIds.length > 0) {
          const resolvedPlans = linePrice.distinctPriceIds.map(priceId => resolveConfiguredPrice(priceId))
          if (resolvedPlans.some(plan => plan === null)) {
            return makeWebhookFailure({
              code: 'unrecognized_price_id',
              message: 'Stripe invoice.payment_failed referenced an unrecognized price id',
              eventId,
              rawEventType,
            })
          }
          // Single unambiguous allowlisted price resolves tier + interval;
          // multi-line proration invoices with multiple allowlisted Budds
          // prices emit `past_due` cleanly with `planTier: null, billingInterval: null`.
          if (resolvedPlans.length === 1) {
            planTier = resolvedPlans[0]!.planTier
            billingInterval = resolvedPlans[0]!.billingInterval
          }
        }
      }

      const parentSubDetails = (
        obj.parent
        && typeof obj.parent === 'object'
        && !Array.isArray(obj.parent)
        && (obj.parent as Record<string, unknown>).subscription_details
        && typeof (obj.parent as Record<string, unknown>).subscription_details === 'object'
        && !Array.isArray((obj.parent as Record<string, unknown>).subscription_details)
      )
        ? (obj.parent as Record<string, unknown>).subscription_details as Record<string, unknown>
        : null
      const parentSub = parentSubDetails ? parentSubDetails.subscription : null

      const invoiceRef = extractStripeId(obj.id, STRIPE_INVOICE_ID_REGEX)

      return finalizeNormalizedEvent({
        provider: 'stripe',
        eventId,
        eventType: 'invoice.payment_failed',
        occurredAt,
        customerRef: extractStripeId(obj.customer, STRIPE_CUSTOMER_ID_REGEX),
        subscriptionRef: extractStripeId(obj.subscription, STRIPE_SUBSCRIPTION_ID_REGEX)
          ?? extractStripeId(parentSub, STRIPE_SUBSCRIPTION_ID_REGEX),
        checkoutSessionRef: null,
        chargeRef: extractStripeId(obj.charge, STRIPE_CHARGE_ID_REGEX),
        paymentIntentRef: extractStripeId(obj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX),
        ...(invoiceRef !== null ? { invoiceRef } : {}),
        ownerUserRef,
        planTier,
        billingInterval,
        subscriptionStatus: 'past_due',
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: extractSafeCurrency(obj.currency),
        amountCents: extractNonNegativeInt(obj.amount_due),
        refundedAmountCents: null,
      }, rawEventType)
    }

    default:
      return makeWebhookFailure({
        code: 'webhook_event_unsupported',
        message: 'Unsupported Stripe webhook event type',
        eventId,
        rawEventType,
      })
  }
}

// ============================================================================
// Hard-Pinned Stripe Form-Encoded HTTP Transport
// ============================================================================

const stripeCheckoutApiResponseSchema = z.object({
  id: z.string().regex(STRIPE_CHECKOUT_SESSION_ID_REGEX),
  url: z.string().min(8).max(MAX_REDIRECT_URL_LENGTH),
  expires_at: z.number().int().positive().nullable().optional(),
})

const stripePortalApiResponseSchema = z.object({
  id: z.string().regex(STRIPE_PORTAL_SESSION_ID_REGEX),
  url: z.string().min(8).max(MAX_REDIRECT_URL_LENGTH),
})

function cancelResponseBody(body: { cancel: () => Promise<unknown> } | null | undefined): void {
  try {
    void Promise.resolve(body?.cancel()).catch(() => undefined)
  }
  catch {
    // Cleanup errors must never mask primary transport errors.
  }
}

async function readBoundedResponseText(
  response: Response,
  maxResponseBytes: number,
): Promise<{ readonly ok: true, readonly text: string } | { readonly ok: false, readonly code: M3BillingErrorCode, readonly message: string }> {
  const declaredLength = response.headers?.get?.('content-length')
  if (declaredLength !== null && declaredLength !== undefined) {
    const trimmed = declaredLength.trim()
    if (!CONTENT_LENGTH_REGEX.test(trimmed)) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_response_too_large',
        message: 'Stripe response declared an invalid Content-Length header',
      }
    }
    const parsedLength = Number(trimmed)
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maxResponseBytes) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_response_too_large',
        message: 'Stripe response exceeded maximum allowed byte size',
      }
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let totalBytes = 0
    let text = ''
    let completed = false

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          completed = true
          break
        }
        totalBytes += value.byteLength
        if (totalBytes > maxResponseBytes) {
          return {
            ok: false,
            code: 'upstream_response_too_large',
            message: 'Stripe response stream exceeded maximum allowed byte size',
          }
        }
        text += decoder.decode(value, { stream: true })
      }
      return { ok: true, text: text + decoder.decode() }
    }
    finally {
      if (!completed) cancelResponseBody(reader)
      try {
        reader.releaseLock()
      }
      catch {
        // Ignore lock release failures after stream cancellation.
      }
    }
  }

  if (typeof response.text === 'function') {
    const text = await response.text()
    if (utf8Encoder.encode(text).byteLength > maxResponseBytes) {
      return {
        ok: false,
        code: 'upstream_response_too_large',
        message: 'Stripe response exceeded maximum allowed byte size',
      }
    }
    return { ok: true, text }
  }

  return {
    ok: false,
    code: 'upstream_invalid_response',
    message: 'Stripe response body is unreadable',
  }
}

async function postStripeFormEndpoint(options: {
  readonly url: typeof STRIPE_CHECKOUT_SESSIONS_URL | typeof STRIPE_BILLING_PORTAL_SESSIONS_URL
  readonly secretKey: string
  readonly webhookSecret: string
  readonly formFields: ReadonlyArray<readonly [string, string]>
  readonly idempotencyKey?: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly fetchImpl: StripeBillingFetchLike
}): Promise<
  | { readonly ok: true, readonly payload: unknown }
  | { readonly ok: false, readonly code: M3BillingErrorCode, readonly message: string, readonly retryable: boolean }
> {
  // Defense-in-depth: confirm URL is pinned strictly to https://api.stripe.com/v1/...
  const parsedUrl = new URL(options.url)
  if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== STRIPE_API_HOST || parsedUrl.port !== '') {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Stripe API endpoint failed canonical host verification',
      retryable: false,
    }
  }

  const formBody = new URLSearchParams()
  for (const [key, value] of options.formFields) {
    formBody.append(key, value)
  }

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${options.secretKey}`,
    'Content-Type': 'application/x-www-form-urlencoded',
    'Accept': 'application/json',
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    // Construct explicit 2-arg DOMException so error.name === 'AbortError' (G-08).
    controller.abort(new DOMException('Aborted', 'AbortError'))
  }, options.timeoutMs)

  const secrets = [options.secretKey, options.webhookSecret]

  let response: Response
  try {
    response = await options.fetchImpl(options.url, {
      method: 'POST',
      headers,
      body: formBody.toString(),
      redirect: 'error',
      signal: controller.signal,
    })
  }
  catch (error) {
    clearTimeout(timer)
    if (timedOut) {
      return {
        ok: false,
        code: 'upstream_timeout',
        message: 'Stripe API request timed out',
        retryable: true,
      }
    }
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return {
        ok: false,
        code: 'upstream_aborted',
        message: 'Stripe API request was aborted',
        retryable: false,
      }
    }
    const rawMessage = error instanceof Error ? error.message : ''
    const causeMessage = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
    if (/redirect/i.test(rawMessage) || /redirect/i.test(causeMessage)) {
      return {
        ok: false,
        code: 'upstream_redirect_rejected',
        message: 'Stripe API transport rejected an unexpected HTTP redirect',
        retryable: false,
      }
    }
    return {
      ok: false,
      code: 'upstream_network_error',
      message: sanitizeStripeDiagnosticText(
        rawMessage ? `Stripe API network failure: ${rawMessage}` : 'Stripe API network request failed',
        secrets,
      ) || 'Stripe API network request failed',
      retryable: true,
    }
  }

  try {
    if (
      response.redirected
      || response.type === 'opaqueredirect'
      || (response.status >= 300 && response.status < 400)
    ) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_redirect_rejected',
        message: `Stripe API rejected HTTP ${response.status} redirect`,
        retryable: false,
      }
    }

    if (!response.ok) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_http_error',
        message: `Stripe API returned HTTP ${response.status}`,
        retryable: response.status === 429 || response.status >= 500,
      }
    }

    const bodyResult = await readBoundedResponseText(response, options.maxResponseBytes)
    if (!bodyResult.ok) {
      return {
        ok: false,
        code: bodyResult.code,
        message: bodyResult.message,
        retryable: false,
      }
    }

    if (hasReflectedStripeSecret(bodyResult.text, secrets)) {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API response reflected sensitive credential material',
        retryable: false,
      }
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(bodyResult.text) as unknown
    }
    catch {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API returned invalid JSON',
        retryable: false,
      }
    }

    if (hasReflectedStripeSecretInJson(parsedJson, secrets)) {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API response reflected sensitive credential material',
        retryable: false,
      }
    }

    return { ok: true, payload: parsedJson }
  }
  catch (error) {
    if (timedOut) {
      return {
        ok: false,
        code: 'upstream_timeout',
        message: 'Stripe API response timed out',
        retryable: true,
      }
    }
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return {
        ok: false,
        code: 'upstream_aborted',
        message: 'Stripe API response was aborted',
        retryable: false,
      }
    }
    const rawMessage = error instanceof Error ? error.message : ''
    return {
      ok: false,
      code: 'upstream_invalid_response',
      message: sanitizeStripeDiagnosticText(
        rawMessage ? `Stripe API response failure: ${rawMessage}` : 'Stripe API response stream failed',
        secrets,
      ) || 'Stripe API response stream failed',
      retryable: false,
    }
  }
  finally {
    clearTimeout(timer)
  }
}

async function getStripeJsonEndpoint(options: {
  readonly url: string
  readonly secretKey: string
  readonly webhookSecret: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly fetchImpl: StripeBillingFetchLike
}): Promise<
  | { readonly ok: true, readonly payload: unknown }
  | {
    readonly ok: false
    readonly code: M3BillingErrorCode
    readonly message: string
    readonly retryable: boolean
    readonly httpStatus?: number
  }
> {
  // Defense-in-depth: confirm URL is pinned strictly to https://api.stripe.com/v1/...
  let parsedUrl: URL
  try {
    parsedUrl = new URL(options.url)
  }
  catch {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Stripe API endpoint URL is malformed',
      retryable: false,
    }
  }

  if (
    parsedUrl.protocol !== 'https:'
    || parsedUrl.hostname !== STRIPE_API_HOST
    || parsedUrl.port !== ''
    || parsedUrl.username !== ''
    || parsedUrl.password !== ''
    || parsedUrl.hash !== ''
    || !parsedUrl.pathname.startsWith('/v1/')
    || parsedUrl.pathname.includes('..')
  ) {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Stripe API endpoint failed canonical host verification',
      retryable: false,
    }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.secretKey}`,
    Accept: 'application/json',
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    // Construct explicit 2-arg DOMException so error.name === 'AbortError' (G-08).
    controller.abort(new DOMException('Aborted', 'AbortError'))
  }, options.timeoutMs)

  const secrets = [options.secretKey, options.webhookSecret]

  let response: Response
  try {
    response = await options.fetchImpl(options.url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: controller.signal,
    })
  }
  catch (error) {
    clearTimeout(timer)
    if (timedOut) {
      return {
        ok: false,
        code: 'upstream_timeout',
        message: 'Stripe API lookup timed out',
        retryable: true,
      }
    }
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return {
        ok: false,
        code: 'upstream_aborted',
        message: 'Stripe API lookup was aborted',
        retryable: true,
      }
    }
    const rawMessage = error instanceof Error ? error.message : ''
    const causeMessage = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
    if (/redirect/i.test(rawMessage) || /redirect/i.test(causeMessage)) {
      return {
        ok: false,
        code: 'upstream_redirect_rejected',
        message: 'Stripe API transport rejected an unexpected HTTP redirect',
        retryable: true,
      }
    }
    return {
      ok: false,
      code: 'upstream_network_error',
      message: sanitizeStripeDiagnosticText(
        rawMessage ? `Stripe API network failure: ${rawMessage}` : 'Stripe API network request failed',
        secrets,
      ) || 'Stripe API network request failed',
      retryable: true,
    }
  }

  try {
    if (
      response.redirected
      || response.type === 'opaqueredirect'
      || (response.status >= 300 && response.status < 400)
    ) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_redirect_rejected',
        message: `Stripe API rejected HTTP ${response.status} redirect`,
        retryable: true,
        httpStatus: response.status,
      }
    }

    if (!response.ok) {
      cancelResponseBody(response.body)
      return {
        ok: false,
        code: 'upstream_http_error',
        message: `Stripe API returned HTTP ${response.status}`,
        retryable: response.status !== 404,
        httpStatus: response.status,
      }
    }

    const bodyResult = await readBoundedResponseText(response, options.maxResponseBytes)
    if (!bodyResult.ok) {
      return {
        ok: false,
        code: bodyResult.code,
        message: bodyResult.message,
        retryable: true,
      }
    }

    if (hasReflectedStripeSecret(bodyResult.text, secrets)) {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API response reflected sensitive credential material',
        retryable: true,
      }
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(bodyResult.text) as unknown
    }
    catch {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API returned invalid JSON',
        retryable: true,
      }
    }

    if (hasReflectedStripeSecretInJson(parsedJson, secrets)) {
      return {
        ok: false,
        code: 'upstream_invalid_response',
        message: 'Stripe API response reflected sensitive credential material',
        retryable: true,
      }
    }

    return { ok: true, payload: parsedJson }
  }
  catch (error) {
    if (timedOut) {
      return {
        ok: false,
        code: 'upstream_timeout',
        message: 'Stripe API response timed out',
        retryable: true,
      }
    }
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return {
        ok: false,
        code: 'upstream_aborted',
        message: 'Stripe API response was aborted',
        retryable: true,
      }
    }
    const rawMessage = error instanceof Error ? error.message : ''
    return {
      ok: false,
      code: 'upstream_invalid_response',
      message: sanitizeStripeDiagnosticText(
        rawMessage ? `Stripe API response failure: ${rawMessage}` : 'Stripe API response stream failed',
        secrets,
      ) || 'Stripe API response stream failed',
      retryable: true,
    }
  }
  finally {
    clearTimeout(timer)
  }
}

function validateSafeOwnerRef(value: unknown): string | null {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > MAX_OWNER_USER_REF_LENGTH
    || !PRINTABLE_ASCII_REGEX.test(value)
    || value.includes('@')
  ) {
    return null
  }
  return value
}

function validateOptionalIdempotencyKey(value: unknown): { readonly valid: boolean, readonly key?: string } {
  if (value === undefined) return { valid: true }
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > MAX_IDEMPOTENCY_KEY_LENGTH
    || !PRINTABLE_ASCII_REGEX.test(value)
  ) {
    return { valid: false }
  }
  return { valid: true, key: value }
}

function resolvePriceIdForPlan(
  priceIds: Readonly<StripeBillingPriceIds>,
  planTier: M3BillingPaidPlanTier,
  billingInterval: M3BillingInterval,
): string {
  if (planTier === 'harness_pro') {
    return billingInterval === 'annual' ? priceIds.harnessProAnnual : priceIds.harnessProMonthly
  }
  return billingInterval === 'annual' ? priceIds.studioAnnual : priceIds.studioMonthly
}

// ============================================================================
// Stripe BillingProviderAdapter Factory
// ============================================================================

/**
 * Instantiates a provider-neutral `BillingProviderAdapter` backed by Stripe.
 * Fails closed (`billing_provider_unconfigured`, 0 fetch calls) whenever
 * required secrets or price IDs are unset, blank, placeholder, or invalid.
 */
export function createStripeBillingAdapter(
  config?: StripeBillingConfigInput | null,
): StripeBillingProviderAdapter {
  const validatedConfig = validateStripeBillingConfig(config)
  const fetchImpl: StripeBillingFetchLike = config?.fetchImpl ?? fetch

  const unconfiguredCheckoutFailure = (): M3BillingCheckoutResult => Object.freeze({
    ok: false,
    provider: 'stripe',
    code: 'billing_provider_unconfigured',
    message: 'Stripe billing provider is not configured',
    retryable: false,
  })

  const unconfiguredPortalFailure = (): M3BillingPortalResult => Object.freeze({
    ok: false,
    provider: 'stripe',
    code: 'billing_provider_unconfigured',
    message: 'Stripe billing provider is not configured',
    retryable: false,
  })

  return Object.freeze({
    provider: 'stripe' as const,

    isConfigured(): boolean {
      return validatedConfig !== null
    },

    async createCheckoutSession(input: BillingProviderCheckoutInput): Promise<M3BillingCheckoutResult> {
      if (!validatedConfig) {
        return unconfiguredCheckoutFailure()
      }

      if (!input || typeof input !== 'object') {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Checkout session request must be an object',
          retryable: false,
        })
      }

      const ownerUserRef = validateSafeOwnerRef(input.ownerUserRef)
      if (!ownerUserRef) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Checkout session requires a valid opaque ownerUserRef',
          retryable: false,
        })
      }

      if (!isM3BillingPaidPlanTier(input.planTier) || !isM3BillingInterval(input.billingInterval)) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Checkout session requires a valid paid planTier and billingInterval',
          retryable: false,
        })
      }

      let existingCustomerRef: string | null = null
      if (input.existingCustomerRef !== undefined && input.existingCustomerRef !== null) {
        if (typeof input.existingCustomerRef !== 'string' || !STRIPE_CUSTOMER_ID_REGEX.test(input.existingCustomerRef)) {
          return Object.freeze({
            ok: false,
            provider: 'stripe',
            code: 'invalid_request',
            message: 'Checkout session existingCustomerRef must be a valid Stripe customer id',
            retryable: false,
          })
        }
        existingCustomerRef = input.existingCustomerRef
      }

      const idempotency = validateOptionalIdempotencyKey(input.idempotencyKey)
      if (!idempotency.valid) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Checkout session idempotencyKey is invalid',
          retryable: false,
        })
      }

      const validatedSuccessUrl = validateBillingRedirectUrl(input.successUrl, validatedConfig.allowedRedirectOrigins)
      if (!validatedSuccessUrl.ok) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_redirect_url',
          message: validatedSuccessUrl.reason,
          retryable: false,
        })
      }

      const validatedCancelUrl = validateBillingRedirectUrl(input.cancelUrl, validatedConfig.allowedRedirectOrigins)
      if (!validatedCancelUrl.ok) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_redirect_url',
          message: validatedCancelUrl.reason,
          retryable: false,
        })
      }

      const priceId = resolvePriceIdForPlan(validatedConfig.priceIds, input.planTier, input.billingInterval)
      const formFields: Array<readonly [string, string]> = [
        ['mode', 'subscription'],
        ['line_items[0][price]', priceId],
        ['line_items[0][quantity]', '1'],
        ['success_url', validatedSuccessUrl.url],
        ['cancel_url', validatedCancelUrl.url],
        ['client_reference_id', ownerUserRef],
        ['metadata[budds_owner_user_ref]', ownerUserRef],
        ['metadata[budds_plan_tier]', input.planTier],
        ['metadata[budds_billing_interval]', input.billingInterval],
        ['metadata[budds_price_id]', priceId],
        ['subscription_data[metadata][budds_owner_user_ref]', ownerUserRef],
        ['subscription_data[metadata][budds_price_id]', priceId],
      ]
      if (existingCustomerRef) {
        formFields.push(['customer', existingCustomerRef])
      }

      const postResult = await postStripeFormEndpoint({
        url: STRIPE_CHECKOUT_SESSIONS_URL,
        secretKey: validatedConfig.secretKey,
        webhookSecret: validatedConfig.webhookSecret,
        formFields,
        idempotencyKey: idempotency.key,
        timeoutMs: validatedConfig.timeoutMs,
        maxResponseBytes: validatedConfig.maxResponseBytes,
        fetchImpl,
      })

      if (!postResult.ok) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: postResult.code,
          message: postResult.message,
          retryable: postResult.retryable,
        })
      }

      const parsedResponse = stripeCheckoutApiResponseSchema.safeParse(postResult.payload)
      if (!parsedResponse.success) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe checkout session response failed schema validation',
          retryable: false,
        })
      }

      const checkoutUrl = assertCanonicalStripeHostedUrl(parsedResponse.data.url, STRIPE_CHECKOUT_HOST)
      if (!checkoutUrl) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe checkout session returned a non-canonical checkout URL',
          retryable: false,
        })
      }

      const expiresAt = parsedResponse.data.expires_at
        ? extractUnixSecondsToMs(parsedResponse.data.expires_at)
        : null

      const result = m3BillingCheckoutResultSchema.safeParse({
        ok: true,
        provider: 'stripe',
        sessionId: parsedResponse.data.id,
        checkoutUrl,
        planTier: input.planTier,
        billingInterval: input.billingInterval,
        expiresAt,
      })

      if (!result.success) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe checkout session result failed contract validation',
          retryable: false,
        })
      }

      return Object.freeze(result.data)
    },

    async createCustomerPortalSession(input: BillingProviderPortalInput): Promise<M3BillingPortalResult> {
      if (!validatedConfig) {
        return unconfiguredPortalFailure()
      }

      if (!input || typeof input !== 'object') {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Customer portal request must be an object',
          retryable: false,
        })
      }

      if (typeof input.customerRef !== 'string' || !STRIPE_CUSTOMER_ID_REGEX.test(input.customerRef)) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Customer portal session requires a valid Stripe customer id',
          retryable: false,
        })
      }

      const idempotency = validateOptionalIdempotencyKey(input.idempotencyKey)
      if (!idempotency.valid) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_request',
          message: 'Customer portal idempotencyKey is invalid',
          retryable: false,
        })
      }

      const validatedReturnUrl = validateBillingRedirectUrl(input.returnUrl, validatedConfig.allowedRedirectOrigins)
      if (!validatedReturnUrl.ok) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'invalid_redirect_url',
          message: validatedReturnUrl.reason,
          retryable: false,
        })
      }

      const postResult = await postStripeFormEndpoint({
        url: STRIPE_BILLING_PORTAL_SESSIONS_URL,
        secretKey: validatedConfig.secretKey,
        webhookSecret: validatedConfig.webhookSecret,
        formFields: [
          ['customer', input.customerRef],
          ['return_url', validatedReturnUrl.url],
        ],
        idempotencyKey: idempotency.key,
        timeoutMs: validatedConfig.timeoutMs,
        maxResponseBytes: validatedConfig.maxResponseBytes,
        fetchImpl,
      })

      if (!postResult.ok) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: postResult.code,
          message: postResult.message,
          retryable: postResult.retryable,
        })
      }

      const parsedResponse = stripePortalApiResponseSchema.safeParse(postResult.payload)
      if (!parsedResponse.success) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe customer portal response failed schema validation',
          retryable: false,
        })
      }

      const portalUrl = assertCanonicalStripeHostedUrl(parsedResponse.data.url, STRIPE_BILLING_PORTAL_HOST)
      if (!portalUrl) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe customer portal returned a non-canonical portal URL',
          retryable: false,
        })
      }

      const result = m3BillingPortalResultSchema.safeParse({
        ok: true,
        provider: 'stripe',
        sessionId: parsedResponse.data.id,
        portalUrl,
      })

      if (!result.success) {
        return Object.freeze({
          ok: false,
          provider: 'stripe',
          code: 'upstream_invalid_response',
          message: 'Stripe customer portal result failed contract validation',
          retryable: false,
        })
      }

      return Object.freeze(result.data)
    },

    async verifyAndNormalizeWebhook(input: BillingProviderWebhookInput): Promise<M3BillingWebhookVerificationResult> {
      if (!validatedConfig) {
        return makeWebhookFailure({
          code: 'billing_provider_unconfigured',
          message: 'Stripe billing provider is not configured',
        })
      }

      const sigResult = await verifyStripeWebhookSignature({
        rawBody: input?.rawBody,
        signatureHeader: input?.signatureHeader,
        webhookSecret: validatedConfig.webhookSecret,
        nowMs: input?.nowMs,
        toleranceSeconds: input?.toleranceSeconds ?? validatedConfig.defaultWebhookToleranceSeconds,
        maxPayloadBytes: validatedConfig.maxWebhookPayloadBytes,
      })

      if (!sigResult.ok) {
        return makeWebhookFailure({
          code: sigResult.code,
          message: sigResult.message,
        })
      }

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(sigResult.rawBodyText) as unknown
      }
      catch {
        return makeWebhookFailure({
          code: 'webhook_payload_invalid',
          message: 'Stripe webhook payload is not valid JSON',
        })
      }

      return normalizeStripeWebhookEvent(parsedJson, validatedConfig)
    },

    async resolveChargeAssociation(input: StripeChargeAssociationInput): Promise<StripeChargeAssociationResult> {
      if (!validatedConfig) {
        return Object.freeze({
          ok: false as const,
          retryable: true as const,
          code: 'provider_unavailable' as const,
          message: 'Stripe billing provider is not configured',
        })
      }

      if (!input || typeof input !== 'object') {
        return Object.freeze({
          ok: false as const,
          retryable: false as const,
          code: 'invalid_request' as const,
          message: 'Stripe charge association input must be an object',
        })
      }

      let chargeRef: string | null = null
      if (input.chargeRef !== undefined && input.chargeRef !== null) {
        if (typeof input.chargeRef !== 'string' || !STRIPE_CHARGE_ID_REGEX.test(input.chargeRef)) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe chargeRef format',
          })
        }
        chargeRef = input.chargeRef
      }

      let paymentIntentRef: string | null = null
      if (input.paymentIntentRef !== undefined && input.paymentIntentRef !== null) {
        if (typeof input.paymentIntentRef !== 'string' || !STRIPE_PAYMENT_INTENT_ID_REGEX.test(input.paymentIntentRef)) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe paymentIntentRef format',
          })
        }
        paymentIntentRef = input.paymentIntentRef
      }

      let invoiceRef: string | null = null
      if (input.invoiceRef !== undefined && input.invoiceRef !== null) {
        if (typeof input.invoiceRef !== 'string' || !STRIPE_INVOICE_ID_REGEX.test(input.invoiceRef)) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe invoiceRef format',
          })
        }
        invoiceRef = input.invoiceRef
      }

      let metadataSubscriptionHint: string | null = null
      if (input.metadataSubscriptionHint !== undefined && input.metadataSubscriptionHint !== null) {
        if (
          typeof input.metadataSubscriptionHint !== 'string'
          || !STRIPE_SUBSCRIPTION_ID_REGEX.test(input.metadataSubscriptionHint)
        ) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe metadataSubscriptionHint format',
          })
        }
        metadataSubscriptionHint = input.metadataSubscriptionHint
      }

      if (chargeRef === null && paymentIntentRef === null && invoiceRef === null) {
        return Object.freeze({
          ok: false as const,
          retryable: false as const,
          code: 'invalid_request' as const,
          message: 'At least one Stripe chargeRef, paymentIntentRef, or invoiceRef is required',
        })
      }

      const secrets = [validatedConfig.secretKey, validatedConfig.webhookSecret]
      const MAX_CHARGE_ASSOCIATION_GETS = 3
      let remainingGets = MAX_CHARGE_ASSOCIATION_GETS

      const makeConflict = (message: string): StripeChargeAssociationResult => Object.freeze({
        ok: false as const,
        retryable: false as const,
        code: 'conflict' as const,
        message,
      })

      const finalizeAssociation = (
        customerRef: string | null,
        subscriptionRef: string | null,
        ...extraMetadataHints: readonly (string | null | undefined)[]
      ): StripeChargeAssociationResult => {
        const mergedHint = mergeConsistentRefs(metadataSubscriptionHint, ...extraMetadataHints)
        if (!mergedHint.ok) {
          return makeConflict('Stripe metadata subscription hints conflicted across charge association objects')
        }
        if (
          subscriptionRef !== null
          && mergedHint.value !== null
          && subscriptionRef !== mergedHint.value
        ) {
          return makeConflict('Stripe metadata subscription hint conflicted with authoritative invoice subscription')
        }
        return Object.freeze({
          ok: true as const,
          customerRef,
          subscriptionRef,
        })
      }

      const mapGetError = (
        res: Extract<Awaited<ReturnType<typeof getStripeJsonEndpoint>>, { ok: false }>,
      ): StripeChargeAssociationResult => {
        if (res.httpStatus === 404) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'not_found' as const,
            message: 'Stripe charge association object was not found',
          })
        }
        return Object.freeze({
          ok: false as const,
          retryable: true as const,
          code: 'provider_unavailable' as const,
          message: sanitizeStripeDiagnosticText(res.message, secrets) || 'Stripe charge association lookup unavailable',
        })
      }

      const fetchStripeObject = async (
        url: string,
      ): Promise<Awaited<ReturnType<typeof getStripeJsonEndpoint>>> => {
        if (remainingGets <= 0) {
          return {
            ok: false as const,
            code: 'upstream_network_error' as const,
            message: 'Stripe charge association lookup exceeded bounded request limit',
            retryable: true,
          }
        }
        remainingGets -= 1
        return await getStripeJsonEndpoint({
          url,
          secretKey: validatedConfig.secretKey,
          webhookSecret: validatedConfig.webhookSecret,
          timeoutMs: validatedConfig.timeoutMs,
          maxResponseBytes: validatedConfig.maxResponseBytes,
          fetchImpl,
        })
      }

      const resolveFromInvoice = async (
        targetInvoiceRef: string,
        knownCustomerRef: string | null,
        ...priorMetadataHints: readonly (string | null | undefined)[]
      ): Promise<StripeChargeAssociationResult> => {
        if (!STRIPE_INVOICE_ID_REGEX.test(targetInvoiceRef)) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe invoiceRef format',
          })
        }
        const invRes = await fetchStripeObject(`${STRIPE_INVOICES_URL_PREFIX}${targetInvoiceRef}`)
        if (!invRes.ok) {
          return mapGetError(invRes)
        }
        const invObj = asPlainRecord(invRes.payload)
        if (!invObj) {
          return Object.freeze({
            ok: false as const,
            retryable: true as const,
            code: 'provider_unavailable' as const,
            message: 'Stripe invoice lookup returned a malformed payload',
          })
        }
        const extracted = extractAssociationFromInvoiceObject(invObj)
        if (extracted.metadataSubscriptionConflict) {
          return makeConflict('Stripe invoice metadata subscription conflicted with authoritative invoice subscription')
        }
        const merged = mergeCustomerRefs(knownCustomerRef, extracted.customerRef)
        if (!merged.ok) {
          return makeConflict('Stripe invoice customer conflicted with charge or payment intent customer')
        }
        return finalizeAssociation(
          merged.customerRef,
          extracted.subscriptionRef,
          ...priorMetadataHints,
          extracted.metadataSubscriptionHint,
        )
      }

      const resolveFromInvoicePayments = async (
        targetPaymentIntentRef: string,
        knownCustomerRef: string | null,
        ...priorMetadataHints: readonly (string | null | undefined)[]
      ): Promise<StripeChargeAssociationResult> => {
        const invoicePaymentsUrl = buildStripeInvoicePaymentsUrl(targetPaymentIntentRef)
        if (invoicePaymentsUrl === null) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe paymentIntentRef format',
          })
        }

        const listRes = await fetchStripeObject(invoicePaymentsUrl)
        if (!listRes.ok) {
          return mapGetError(listRes)
        }

        const listObj = asPlainRecord(listRes.payload)
        if (!listObj || !Array.isArray(listObj.data)) {
          return Object.freeze({
            ok: false as const,
            retryable: true as const,
            code: 'provider_unavailable' as const,
            message: 'Stripe invoice payments lookup returned a malformed payload',
          })
        }

        if (listObj.data.length > 1 || listObj.has_more === true) {
          return makeConflict('Stripe invoice payments lookup returned ambiguous multiple invoices for payment intent')
        }

        if (listObj.data.length === 0) {
          return finalizeAssociation(knownCustomerRef, null, ...priorMetadataHints)
        }

        const entryObj = asPlainRecord(listObj.data[0])
        if (!entryObj) {
          return Object.freeze({
            ok: false as const,
            retryable: true as const,
            code: 'provider_unavailable' as const,
            message: 'Stripe invoice payment entry was malformed',
          })
        }

        const paymentObj = asPlainRecord(entryObj.payment)
        const entryPiRef = paymentObj
          ? extractStripeId(paymentObj.payment_intent, STRIPE_PAYMENT_INTENT_ID_REGEX)
          : null
        if (entryPiRef !== null && entryPiRef !== targetPaymentIntentRef) {
          return makeConflict('Stripe invoice payment belonged to a different payment intent')
        }
        const entryPiObj = paymentObj ? asPlainRecord(paymentObj.payment_intent) : null
        const entryPiCustomerRef = entryPiObj
          ? extractStripeId(entryPiObj.customer, STRIPE_CUSTOMER_ID_REGEX)
          : null
        const entryPiMetaHint = entryPiObj ? extractMetadataSubscriptionRef(entryPiObj) : null

        const expandedInvoiceObj = asPlainRecord(entryObj.invoice)
        if (expandedInvoiceObj) {
          const extracted = extractAssociationFromInvoiceObject(expandedInvoiceObj)
          if (extracted.metadataSubscriptionConflict) {
            return makeConflict('Stripe invoice payment metadata subscription conflicted with authoritative invoice subscription')
          }
          const merged = mergeCustomerRefs(knownCustomerRef, entryPiCustomerRef, extracted.customerRef)
          if (!merged.ok) {
            return makeConflict('Stripe invoice payment customer conflicted with charge or payment intent customer')
          }
          return finalizeAssociation(
            merged.customerRef,
            extracted.subscriptionRef,
            ...priorMetadataHints,
            entryPiMetaHint,
            extracted.metadataSubscriptionHint,
          )
        }

        const unexpandedInvoiceId = extractStripeId(entryObj.invoice, STRIPE_INVOICE_ID_REGEX)
        if (unexpandedInvoiceId !== null) {
          const mergedSoFar = mergeCustomerRefs(knownCustomerRef, entryPiCustomerRef)
          if (!mergedSoFar.ok) {
            return makeConflict('Stripe invoice payment customer conflicted with charge or payment intent customer')
          }
          return await resolveFromInvoice(unexpandedInvoiceId, mergedSoFar.customerRef, ...priorMetadataHints, entryPiMetaHint)
        }

        return Object.freeze({
          ok: false as const,
          retryable: true as const,
          code: 'provider_unavailable' as const,
          message: 'Stripe invoice payment entry did not contain a valid invoice reference',
        })
      }

      const resolveFromPaymentIntent = async (
        targetPaymentIntentRef: string,
      ): Promise<StripeChargeAssociationResult> => {
        if (!STRIPE_PAYMENT_INTENT_ID_REGEX.test(targetPaymentIntentRef)) {
          return Object.freeze({
            ok: false as const,
            retryable: false as const,
            code: 'invalid_request' as const,
            message: 'Invalid Stripe paymentIntentRef format',
          })
        }
        const piRes = await fetchStripeObject(
          `${STRIPE_PAYMENT_INTENTS_URL_PREFIX}${targetPaymentIntentRef}`,
        )
        if (!piRes.ok) {
          return mapGetError(piRes)
        }
        const piObj = asPlainRecord(piRes.payload)
        if (!piObj) {
          return Object.freeze({
            ok: false as const,
            retryable: true as const,
            code: 'provider_unavailable' as const,
            message: 'Stripe payment intent lookup returned a malformed payload',
          })
        }
        const extracted = extractAssociationFromPaymentIntentObject(piObj)
        if (extracted.customerConflict || extracted.invoiceConflict || extracted.metadataSubscriptionConflict) {
          return makeConflict('Stripe payment intent association contained conflicting identifiers')
        }
        if (extracted.subscriptionRef !== null || extracted.hasExpandedInvoice) {
          return finalizeAssociation(extracted.customerRef, extracted.subscriptionRef, extracted.metadataSubscriptionHint)
        }
        if (extracted.followUpInvoiceRef !== null) {
          return await resolveFromInvoice(
            extracted.followUpInvoiceRef,
            extracted.customerRef,
            extracted.metadataSubscriptionHint,
          )
        }
        return await resolveFromInvoicePayments(
          targetPaymentIntentRef,
          extracted.customerRef,
          extracted.metadataSubscriptionHint,
        )
      }

      if (chargeRef !== null) {
        const chargeRes = await fetchStripeObject(`${STRIPE_CHARGES_URL_PREFIX}${chargeRef}`)
        if (!chargeRes.ok) {
          if (chargeRes.httpStatus === 404) {
            if (invoiceRef !== null) {
              return await resolveFromInvoice(invoiceRef, null)
            }
            if (paymentIntentRef !== null) {
              return await resolveFromPaymentIntent(paymentIntentRef)
            }
          }
          return mapGetError(chargeRes)
        }
        const chargeObj = asPlainRecord(chargeRes.payload)
        if (!chargeObj) {
          return Object.freeze({
            ok: false as const,
            retryable: true as const,
            code: 'provider_unavailable' as const,
            message: 'Stripe charge lookup returned a malformed payload',
          })
        }
        const extracted = extractAssociationFromChargeObject(chargeObj)
        if (extracted.customerConflict || extracted.invoiceConflict || extracted.metadataSubscriptionConflict) {
          return makeConflict('Stripe charge association contained conflicting identifiers')
        }
        if (
          invoiceRef !== null
          && extracted.resolvedInvoiceId !== null
          && invoiceRef !== extracted.resolvedInvoiceId
        ) {
          return makeConflict('Stripe charge invoice conflicted with event invoice reference')
        }
        if (
          paymentIntentRef !== null
          && extracted.paymentIntentRef !== null
          && paymentIntentRef !== extracted.paymentIntentRef
        ) {
          return makeConflict('Stripe charge payment intent conflicted with event payment intent reference')
        }
        if (extracted.subscriptionRef !== null || extracted.hasExpandedInvoice) {
          return finalizeAssociation(extracted.customerRef, extracted.subscriptionRef, extracted.metadataSubscriptionHint)
        }

        // Path A: explicit invoiceRef from event OR pre-Basil charge.invoice / payment_intent.invoice.
        const nextInvoiceRef = extracted.followUpInvoiceRef ?? invoiceRef
        if (nextInvoiceRef !== null) {
          return await resolveFromInvoice(
            nextInvoiceRef,
            extracted.customerRef,
            extracted.metadataSubscriptionHint,
          )
        }

        // Path B: Stripe 2025-03-31.basil+ Invoice Payments API via payment_intent.
        const resolvedPiRef = extracted.paymentIntentRef ?? paymentIntentRef
        if (resolvedPiRef !== null) {
          return await resolveFromInvoicePayments(
            resolvedPiRef,
            extracted.customerRef,
            extracted.metadataSubscriptionHint,
          )
        }

        return finalizeAssociation(extracted.customerRef, null, extracted.metadataSubscriptionHint)
      }

      if (invoiceRef !== null) {
        const invResult = await resolveFromInvoice(invoiceRef, null)
        if (!invResult.ok && invResult.code === 'not_found' && paymentIntentRef !== null) {
          return await resolveFromPaymentIntent(paymentIntentRef)
        }
        return invResult
      }

      return await resolveFromPaymentIntent(paymentIntentRef!)
    },
  })
}
