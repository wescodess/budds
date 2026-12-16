import type { H3Event } from 'h3'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '../../../../../convex/_generated/api'
import {
  assertCapstoneStandard20Clean,
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  isAppliedCapstonesEnabled,
  isVerifiableCompetenceLinksEnabled,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  type PublicCompetenceVerificationProjection,
} from '../../../../../shared/learn-m5-capstones'
import { definePilotRoute } from '../../../../utils/pilot-space-route'
import { readConfiguredRuntimeValue } from '../../../../utils/runtime-config'

const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
const MAX_QUERY_STRING_BYTES = 512
const MAX_QUERY_PARAMS = 4
const MAX_RATE_BUCKETS = 4_096
const FORBIDDEN_QUERY_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
const ALLOWED_PUBLIC_KEYS: ReadonlySet<string> = new Set(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)

interface VerifyRateLimitConfig {
  readonly windowMs: number
  readonly maxRequestsPerIp: number
}
interface RateBucket {
  count: number
  resetAt: number
}

const DEFAULT_RATE_LIMIT: VerifyRateLimitConfig = Object.freeze({ windowMs: 60_000, maxRequestsPerIp: 30 })
let activeRateLimit: VerifyRateLimitConfig = DEFAULT_RATE_LIMIT
const ipRateBuckets = new Map<string, RateBucket>()

export function configureCompetenceVerifyRateLimitForTests(overrides: Partial<VerifyRateLimitConfig> | null): void {
  activeRateLimit = overrides ? Object.freeze({ ...DEFAULT_RATE_LIMIT, ...overrides }) : DEFAULT_RATE_LIMIT
}

export function resetCompetenceVerifyRateLimitForTests(): void {
  activeRateLimit = DEFAULT_RATE_LIMIT
  ipRateBuckets.clear()
}

function applyVerifySecurityHeaders(event: H3Event): void {
  if (typeof setResponseHeader !== 'function') return
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  setResponseHeader(event, 'X-Frame-Options', 'DENY')
}

function extractAnonymousClientIpKey(event: H3Event): string {
  const cfIp = typeof getRequestHeader === 'function' ? getRequestHeader(event, 'cf-connecting-ip')?.trim() : undefined
  if (cfIp) return `ip:${cfIp.slice(0, 64)}`
  const forwarded = typeof getRequestHeader === 'function' ? getRequestHeader(event, 'x-forwarded-for')?.split(',')[0]?.trim() : undefined
  if (forwarded) return `ip:${forwarded.slice(0, 64)}`
  const remote = event.node?.req?.socket?.remoteAddress?.trim()
  return remote ? `ip:${remote.slice(0, 64)}` : 'ip:anonymous'
}

function checkAnonymousRateLimit(key: string, nowMs: number): { readonly allowed: true } | { readonly allowed: false, readonly retryAfterSeconds: number } {
  const existing = ipRateBuckets.get(key)
  if (existing && nowMs < existing.resetAt) {
    if (existing.count >= activeRateLimit.maxRequestsPerIp) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1_000)) }
    }
    existing.count += 1
    return { allowed: true }
  }
  if (ipRateBuckets.size >= MAX_RATE_BUCKETS) {
    for (const [bucketKey, bucket] of ipRateBuckets) {
      if (nowMs >= bucket.resetAt) ipRateBuckets.delete(bucketKey)
    }
    if (ipRateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldest = ipRateBuckets.keys().next().value
      if (oldest !== undefined) ipRateBuckets.delete(oldest)
    }
  }
  ipRateBuckets.set(key, { count: 1, resetAt: nowMs + activeRateLimit.windowMs })
  return { allowed: true }
}

function extractStrictCredentialRef(event: H3Event): string | null {
  let rawSearch: string
  try { rawSearch = getRequestURL(event).search }
  catch {
    const rawPath = typeof event.path === 'string' ? event.path : ''
    const idx = rawPath.indexOf('?')
    rawSearch = idx >= 0 ? rawPath.slice(idx) : ''
  }
  if (!rawSearch || new TextEncoder().encode(rawSearch).byteLength > MAX_QUERY_STRING_BYTES) return null
  const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch)
  const seen = new Set<string>()
  let count = 0
  let refValue: string | null = null
  for (const [key, value] of params.entries()) {
    count += 1
    if (count > MAX_QUERY_PARAMS || FORBIDDEN_QUERY_KEYS.has(key) || seen.has(key)) return null
    seen.add(key)
    if (key !== 'ref') return null
    refValue = value
  }
  return refValue && CREDENTIAL_REF_RE.test(refValue) ? refValue : null
}

/** Single generic anti-enumeration envelope for all invalid, missing, revoked, withdrawn, expired, or deleted credentials. */
function buildGenericUnavailableProjection(verifiedAt: number): PublicCompetenceVerificationProjection {
  return Object.freeze({
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    issuer: COMPETENCE_LINK_ISSUER,
    credentialRef: null,
    status: 'unavailable',
    verified: false,
    reason: 'withdrawal_authority_unavailable',
    reissuanceRequired: false,
    verifiedAt,
  })
}

function sanitizeVerifiedPublicProjection(raw: unknown): PublicCompetenceVerificationProjection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (record.verified !== true || record.status !== 'verified') return null
  for (const key of Object.keys(record)) {
    if (!ALLOWED_PUBLIC_KEYS.has(key)) return null
  }
  const clean: Record<string, unknown> = {}
  for (const key of PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS) {
    if (Object.hasOwn(record, key)) clean[key] = record[key]
  }
  try { assertCapstoneStandard20Clean(clean, 'Public competence verification HTTP response') }
  catch { return null }
  return Object.freeze(clean) as unknown as PublicCompetenceVerificationProjection
}

export default definePilotRoute(async (event) => {
  applyVerifySecurityHeaders(event)
  if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  const nowMs = Date.now()
  const rate = checkAnonymousRateLimit(extractAnonymousClientIpKey(event), nowMs)
  if (!rate.allowed) {
    if (typeof setResponseHeader === 'function') setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    setResponseStatus(event, 429)
    return { error: 'rate_limited', verified: false, status: 'unavailable' as const, verifiedAt: nowMs }
  }

  const credentialRef = extractStrictCredentialRef(event)
  if (!credentialRef) {
    setResponseStatus(event, 404)
    return buildGenericUnavailableProjection(nowMs)
  }

  const config = useRuntimeConfig(event)
  const convexUrl = readConfiguredRuntimeValue(config.public?.convex?.url, 'NUXT_PUBLIC_CONVEX_URL', 'CONVEX_URL')
  if (!convexUrl) {
    setResponseStatus(event, 503)
    return buildGenericUnavailableProjection(nowMs)
  }

  try {
    // Strictly unauthenticated public client — never forwards caller session cookies or auth tokens.
    const client = new ConvexHttpClient(convexUrl)
    const result = await client.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef })
    const verified = sanitizeVerifiedPublicProjection(result)
    if (!verified) {
      setResponseStatus(event, 404)
      return buildGenericUnavailableProjection(nowMs)
    }
    setResponseStatus(event, 200)
    return verified
  }
  catch {
    setResponseStatus(event, 503)
    return buildGenericUnavailableProjection(nowMs)
  }
})
