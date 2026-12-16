import { z } from 'zod'
import { LearnInputValidationError } from './learn-v2-errors'
import {
  buildWithdrawnCanonicalUrlIndex,
  detectMultimodalForbiddenDisclosureKeys,
  isCanonicalSourceUrlWithdrawn,
  isSafeMicroLabText,
  isValidMicroLabHttpsUrl,
  normalizeCanonicalSourceUrl,
  type NormalizedWithdrawnUrlIndex,
} from './learn-m4-multimodal-voids'

/**
 * Milestone M5-02A — Pure Shared Creator & Community Track Publishing Contracts (`budds.track.v1`).
 * 100% module-load-pure TypeScript + Zod v4 with ZERO `convex/values`, Convex, Nitro, Vue, DOM,
 * Node-only, network, `eval`, or `Math.random()` usage.
 */
export { buildWithdrawnCanonicalUrlIndex, isCanonicalSourceUrlWithdrawn, normalizeCanonicalSourceUrl, type NormalizedWithdrawnUrlIndex }
export type WithdrawnCanonicalUrlInput = ReadonlySet<string> | ReadonlyArray<string> | NormalizedWithdrawnUrlIndex
export type CanonicalWithdrawalAuthority =
  | { readonly status: 'complete'; readonly withdrawnCanonicalUrls: WithdrawnCanonicalUrlInput }
  | { readonly status: 'unavailable' | 'incomplete_overflow'; readonly reason?: string }

// --- Capability Gate & Closed-Set Constants ---
export const BUDDS_CREATOR_TRACK_SCHEMA_VERSION = 'budds.track.v1' as const
export const LEARN_M5_CREATOR_TRACK_POLICY_VERSION = 'learn-v2.m5-creator-tracks.v1' as const
export const CREATOR_TRACK_PENDING_EVIDENCE_DIGEST = '0000000000000000000000000000000000000000000000000000000000000000' as const

export const LEARN_M5_CREATOR_TRACK_CAPABILITIES = Object.freeze({
  openTrackSchema: false,
  trackForkAndPublish: false,
  paidCreatorCommerce: false,
} as const)
export type LearnM5CreatorTrackCapabilityKey = keyof typeof LEARN_M5_CREATOR_TRACK_CAPABILITIES
export const HAS_M5_CREATOR_TRACK_CAPABILITIES = false as const

export const isLearnM5OpenTrackSchemaEnabled = (): boolean => HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.openTrackSchema
export const isLearnM5TrackForkAndPublishEnabled = (): boolean => HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.trackForkAndPublish
export const isLearnM5PaidCreatorCommerceEnabled = (): boolean => HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.paidCreatorCommerce
export const hasAnyLearnM5CreatorTrackCapability = (): boolean => HAS_M5_CREATOR_TRACK_CAPABILITIES && Object.values(LEARN_M5_CREATOR_TRACK_CAPABILITIES).some(Boolean)

export const CREATOR_TRACK_LIMITS = Object.freeze({
  minMilestones: 1, maxMilestones: 12, minObjectives: 1, maxObjectives: 40, maxPrerequisiteEdges: 120,
  minInstructionalMaterials: 1, maxInstructionalMaterials: 40, minSources: 1, maxSources: 32,
  maxSourceDependencies: 64, maxInheritedTextReferenceUrls: 64, maxAttributionEntries: 64, maxForkDepth: 16, maxForkTreeNodes: 256, maxObjectScanDepth: 24,
  minObjectiveMinutes: 10, maxObjectiveMinutes: 480, minWeeklyMinutes: 15, maxWeeklyMinutes: 2_400,
  minDayMinutesFloor: 15, minDayMinutesCeiling: 60, minEstimatedWeeks: 1, maxEstimatedWeeks: 52,
  minPaidPriceCents: 100, maxPaidPriceCents: 99_900,
} as const)
const L = CREATOR_TRACK_LIMITS

export const CREATOR_TRACK_DISCIPLINES = Object.freeze(['computer_science', 'software_engineering', 'data_and_math', 'economics', 'communication_and_reasoning', 'natural_sciences', 'humanities_and_design'] as const)
export type CreatorTrackDiscipline = typeof CREATOR_TRACK_DISCIPLINES[number]
export const CREATOR_TRACK_OBJECTIVE_DEPTHS = Object.freeze(['foundational', 'working', 'advanced'] as const)
export type CreatorTrackObjectiveDepth = typeof CREATOR_TRACK_OBJECTIVE_DEPTHS[number]
export const CREATOR_TRACK_OER_T0_LICENSE_IDS = Object.freeze(['CC-BY-4.0', 'CC0-1.0', 'Public-Domain'] as const)
export type CreatorTrackOerT0LicenseId = typeof CREATOR_TRACK_OER_T0_LICENSE_IDS[number]
export const CREATOR_TRACK_ORIGINAL_LICENSE_IDS = Object.freeze(['CC-BY-4.0', 'CC0-1.0', 'Public-Domain', 'Budds-Creator-Original-1.0'] as const)
export type CreatorTrackOriginalLicenseId = typeof CREATOR_TRACK_ORIGINAL_LICENSE_IDS[number]
export const CREATOR_TRACK_MATERIAL_KINDS = Object.freeze(['reading_pointer', 'worked_guide', 'concept_diagram', 'practice_prompt', 'video_pointer'] as const)
export type CreatorTrackMaterialKind = typeof CREATOR_TRACK_MATERIAL_KINDS[number]
export const CREATOR_TRACK_CANONICAL_RIGHTS_STATUSES = Object.freeze(['permitted', 'locator_only', 'prohibited', 'unknown'] as const)
export type CreatorTrackCanonicalRightsStatus = typeof CREATOR_TRACK_CANONICAL_RIGHTS_STATUSES[number]
export const CREATOR_TRACK_PUBLISHED_STATUSES = Object.freeze(['published', 'suppressed'] as const)
export type CreatorTrackPublishedStatus = typeof CREATOR_TRACK_PUBLISHED_STATUSES[number]
export const CREATOR_TRACK_AVAILABILITIES = Object.freeze(['available', 'source_withdrawn_suppressed', 'rights_unverified_hold', 'withdrawal_authority_unavailable'] as const)
export type CreatorTrackAvailability = typeof CREATOR_TRACK_AVAILABILITIES[number]
export const CREATOR_TRACK_PURCHASE_STATUSES = Object.freeze(['active', 'pending', 'refunded', 'revoked', 'disputed', 'cancelled'] as const)
export type CreatorTrackPurchaseStatus = typeof CREATOR_TRACK_PURCHASE_STATUSES[number]
export const CREATOR_TRACK_ENROLLMENT_REASONS = Object.freeze([
  'eligible_free_public_track', 'eligible_paid_entitlement_confirmed', 'open_track_schema_disabled',
  'withdrawal_authority_unavailable', 'source_withdrawn_suppressed', 'rights_unverified_hold',
  'paid_commerce_disabled', 'billing_unavailable', 'purchase_entitlement_required',
  'purchase_not_server_confirmed', 'purchase_track_mismatch', 'purchase_refunded_or_revoked', 'purchase_expired',
] as const)
export type CreatorTrackEnrollmentReason = typeof CREATOR_TRACK_ENROLLMENT_REASONS[number]
export const CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE = 'Track temporarily unavailable' as const
export const CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE = 'One or more direct or inherited upstream sources backing this track have been withdrawn pending rights review. Track details, enrollment, and forking are suspended.' as const
export const CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE = 'Live canonical rights-withdrawal authority is currently unavailable or incomplete. Track details, enrollment, and forking are suspended fail-closed.' as const

// --- Pure FIPS 180-4 SHA-256 & Canonical JSON ---
const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const)

function encodeUtf8Bytes(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i)
    if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) { cp = ((cp - 0xD800) << 10) + (low - 0xDC00) + 0x10000; i++ }
    }
    if (cp < 0x80) out.push(cp)
    else if (cp < 0x800) out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F))
    else if (cp < 0x10000) out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F))
    else out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F))
  }
  return new Uint8Array(out)
}

const rotr32 = (v: number, b: number): number => (v >>> b) | (v << (32 - b))

export function sha256CreatorTrackHex(message: string): string {
  const bytes = encodeUtf8Bytes(message)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const pad = new Uint8Array(paddedLen)
  pad.set(bytes); pad[bytes.length] = 0x80
  const hi = Math.floor(bitLen / 0x100000000); const lo = bitLen >>> 0
  pad[paddedLen - 8] = (hi >>> 24) & 0xFF; pad[paddedLen - 7] = (hi >>> 16) & 0xFF
  pad[paddedLen - 6] = (hi >>> 8) & 0xFF; pad[paddedLen - 5] = hi & 0xFF
  pad[paddedLen - 4] = (lo >>> 24) & 0xFF; pad[paddedLen - 3] = (lo >>> 16) & 0xFF
  pad[paddedLen - 2] = (lo >>> 8) & 0xFF; pad[paddedLen - 1] = lo & 0xFF

  let h0 = 0x6A09E667; let h1 = 0xBB67AE85; let h2 = 0x3C6EF372; let h3 = 0xA54FF53A
  let h4 = 0x510E527F; let h5 = 0x9B05688C; let h6 = 0x1F83D9AB; let h7 = 0x5BE0CD19
  const w = new Uint32Array(64)

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      const x = off + i * 4
      w[i] = ((pad[x]! << 24) | (pad[x + 1]! << 16) | (pad[x + 2]! << 8) | pad[x + 3]!) >>> 0
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0; let b = h1; let c = h2; let d = h3; let e = h4; let f = h5; let g = h6; let h = h7
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i]! + w[i]!) >>> 0
      const t2 = ((rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('')
}

const cmpBin = (l: string, r: string): number => (l < r ? -1 : l > r ? 1 : 0)

export function canonicalizeCreatorTrackJson(value: unknown, maxDepth: number = L.maxObjectScanDepth): string {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > L.maxObjectScanDepth * 4) {
    throw new LearnInputValidationError(`Canonical JSON maxDepth must be a safe integer in 1..${L.maxObjectScanDepth * 4}`)
  }
  const active = new WeakSet<object>()
  const visit = (node: unknown, depth: number): string => {
    if (node === null) return 'null'
    if (typeof node === 'boolean' || typeof node === 'string') return JSON.stringify(node)
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) throw new LearnInputValidationError('Canonical JSON requires finite numbers')
      return JSON.stringify(Object.is(node, -0) ? 0 : node)
    }
    if (typeof node === 'object') {
      if (depth > maxDepth) throw new LearnInputValidationError(`Canonical JSON nesting exceeded maxDepth (${maxDepth})`)
      if (active.has(node)) throw new LearnInputValidationError('Canonical JSON rejected circular reference')
      active.add(node)
      try {
        if (Array.isArray(node)) return `[${node.map(v => (v === undefined ? 'null' : visit(v, depth + 1))).join(',')}]`
        const rec = node as Record<string, unknown>
        return `{${Object.keys(rec).filter(k => rec[k] !== undefined).sort(cmpBin).map(k => `${JSON.stringify(k)}:${visit(rec[k], depth + 1)}`).join(',')}}`
      }
      finally { active.delete(node) }
    }
    throw new LearnInputValidationError(`Unsupported canonical JSON value type: ${typeof node}`)
  }
  return visit(value, 0)
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  }
  return value
}

// --- Primitive Validators, OER License Rules & Standard #20 / Privacy Scanner ---
const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/u
const STABLE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const CREATOR_HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/u
const SOURCE_ALIAS_RE = /^src-[a-z0-9]+(?:-[a-z0-9]+)*$/u
const BCP47_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u
const SHA256_RE = /^[a-f0-9]{64}$/u
const ZERO_SHA256_RE = /^0{64}$/u

const isNonZeroSha256 = (d: string): boolean => SHA256_RE.test(d) && !ZERO_SHA256_RE.test(d)
const addIssue = (ctx: z.RefinementCtx, path: (string | number)[], message: string): void => ctx.addIssue({ code: 'custom', path, message })
const PRIVATE_HOST_SUFFIX_RE = /\.(?:localhost|local|internal|lan|corp|intranet|home\.arpa)$/u
const EMAIL_OR_MAILTO_RE = /\bmailto\s*:|\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/iu
const IPV4_RE = /(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?!\.\d)(?!\d)/u
const IPV6_BRACKETED_RE = /\[[0-9a-fA-F:.]*:[0-9a-fA-F:.]*:[0-9a-fA-F:.]*(?:%[A-Za-z0-9._-]+)?\]/u
const IPV6_FULL_RE = /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![0-9a-fA-F:])/u
const IPV6_LOOPBACK_OR_MAPPED_RE = /(?<![A-Za-z0-9_:])::(?:1|[0-9a-fA-F]{0,4}\d[0-9a-fA-F]{0,3}(?::[0-9a-fA-F]{1,4})*|(?:ffff:)?(?:\d{1,3}\.){3}\d{1,3})(?![A-Za-z0-9_:])/iu
const IPV6_PREFIXED_RE = /(?<![A-Za-z0-9_:])(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5})?(?![A-Za-z0-9_:])/gu
const URL_IN_TEXT_RE = /\b(?:https?|ftp|ws|wss|file):\/\/[^\s"'<>)\]]+/giu
const HTTP_URL_IN_TEXT_RE = /\bhttps?:\/\/[^\s"'<>)\]]+/giu
const BARE_PRIVATE_HOST_RE = /\blocalhost:\d{1,5}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:localhost|local|internal|intranet|home\.arpa)\b/iu
const SECRET_TOKEN_CASE_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\bsk-(?:live|test|proj|ant|or-v1)?-?[A-Za-z0-9_-]{12,}\b|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bxox[baprs]-[A-Za-z0-9-]{12,}\b|\bAIza[0-9A-Za-z_-]{20,}\b|-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----/u
const SECRET_TOKEN_CI_RE = /\b(?:bearer\s+(?=[A-Za-z0-9._~+/-]*[\d._~+/-])[A-Za-z0-9._~+/-]{12,}=*|authorization\s*:\s*(?:bearer|basic)\s+[A-Za-z0-9._~+/-]{12,}=*|(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|client[_-]?secret)\s*[:=]\s*['"]?[A-Za-z0-9._~+/-]{8,})/iu

const isValidCreatorTrackHttpsUrl = (rawUrl: string): boolean => {
  if (!isValidMicroLabHttpsUrl(rawUrl)) return false
  try { return !PRIVATE_HOST_SUFFIX_RE.test(new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/u, '')) }
  catch { return false }
}

function hasIpv6Address(text: string): string | null {
  const m = IPV6_BRACKETED_RE.exec(text) ?? IPV6_FULL_RE.exec(text) ?? IPV6_LOOPBACK_OR_MAPPED_RE.exec(text)
  if (m) return m[0]
  for (const pm of text.matchAll(IPV6_PREFIXED_RE)) {
    const token = pm[0]
    if (/\d/u.test(token) || (token.match(/:/gu)?.length ?? 0) >= 3) return token
  }
  return null
}

const extractHttpUrlsFromText = (text: string): string[] => [...text.normalize('NFKC').replace(/\p{Cf}/gu, '').matchAll(HTTP_URL_IN_TEXT_RE)].map(m => m[0].replace(/[.,;:!?]+$/u, '')).filter(Boolean)

function findPrivateOrCredentialedUrl(text: string): string | null {
  for (const m of text.matchAll(URL_IN_TEXT_RE)) {
    const raw = m[0].replace(/[.,;!?]+$/u, '')
    if (/^file:\/\//iu.test(raw)) return raw
    const schemeIdx = raw.indexOf('://')
    const after = raw.slice(schemeIdx + 3)
    const authEnd = after.search(/[/?#]/u)
    const authority = authEnd === -1 ? after : after.slice(0, authEnd)
    if (authority.includes('@')) return raw
    try {
      const parsed = new URL(raw)
      if (parsed.username !== '' || parsed.password !== '') return raw
      const h = parsed.hostname.toLowerCase().replace(/\.+$/u, '')
      if (!h || !h.includes('.') || h === 'localhost' || PRIVATE_HOST_SUFFIX_RE.test(h) || h.startsWith('[') || IPV4_RE.test(h)) return raw
    }
    catch { return raw }
  }
  const bare = BARE_PRIVATE_HOST_RE.exec(text)
  return bare ? bare[0] : null
}

type PublicPrivacyIssue = { readonly kind: 'forbidden_pii_email' | 'forbidden_ip_address' | 'forbidden_private_url' | 'forbidden_secret_token'; readonly key: string; readonly detail: string }
function detectPublicMetadataPrivacyIssues(text: string): readonly PublicPrivacyIssue[] {
  const clean = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const issues: PublicPrivacyIssue[] = []
  const privUrl = findPrivateOrCredentialedUrl(clean)
  if (privUrl) issues.push({ kind: 'forbidden_private_url', key: privUrl.slice(0, 48), detail: 'Private, local, internal, or credentialed URL forbidden in public metadata' })
  const email = EMAIL_OR_MAILTO_RE.exec(clean)
  if (email) issues.push({ kind: 'forbidden_pii_email', key: email[0].slice(0, 48), detail: 'Email address or mailto URI forbidden in public metadata' })
  const ip = IPV4_RE.exec(clean)?.[0] ?? hasIpv6Address(clean)
  if (ip) issues.push({ kind: 'forbidden_ip_address', key: ip.slice(0, 48), detail: 'IPv4/IPv6 address forbidden in public metadata' })
  const secret = SECRET_TOKEN_CASE_RE.exec(clean)?.[0] ?? SECRET_TOKEN_CI_RE.exec(clean)?.[0]
  if (secret) issues.push({ kind: 'forbidden_secret_token', key: secret.slice(0, 24), detail: 'Bearer/API-key/secret token pattern forbidden in public metadata' })
  return issues
}

const safeText = (min: number, max: number) => z.string()
  .refine(isSafeMicroLabText, 'Prohibited control, format, HTML, unsafe URI, or executable JS construct')
  .refine(v => v === v.trim() && v.length >= min && v.length <= max, `Trimmed length must be ${min}..${max}`)
const publicText = (min: number, max: number) => safeText(min, max)
  .refine(v => detectPublicMetadataPrivacyIssues(v).length === 0, 'Public metadata must not contain emails, mailto URIs, IP addresses, private/credentialed URLs, or secret tokens')
const nonNegInt = () => z.number().refine(v => Number.isSafeInteger(v) && v >= 0, 'Must be non-negative safe integer')
const revNum = z.number().int().min(1).max(10_000)
const stableId = z.string().regex(STABLE_ID_RE, 'Invalid stable ID').refine(isSafeMicroLabText)
const stableSlug = z.string().min(2).max(64).regex(STABLE_SLUG_RE, 'Must be kebab-case').refine(isSafeMicroLabText)
const creatorHandle = z.string().regex(CREATOR_HANDLE_RE, 'Invalid creatorHandle').refine(isSafeMicroLabText)
const sourceAlias = z.string().min(5).max(64).regex(SOURCE_ALIAS_RE, 'sourceAlias must match src-<kebab>').refine(isSafeMicroLabText)
const httpsUrl = z.string().refine(isValidCreatorTrackHttpsUrl, 'Must be valid public HTTPS URL')
const sha256Hex = z.string().regex(SHA256_RE, 'Must be 64-char lowercase SHA-256 hex')

interface ApprovedLicenseSpec { readonly expectedVersion: string; readonly approvedUrls: ReadonlySet<string> | null }
const APPROVED_LICENSE_SPECS: Readonly<Record<CreatorTrackOriginalLicenseId, ApprovedLicenseSpec>> = Object.freeze({
  'CC-BY-4.0': Object.freeze({ expectedVersion: '4.0', approvedUrls: new Set(['https://creativecommons.org/licenses/by/4.0', 'https://creativecommons.org/licenses/by/4.0/']) }),
  'CC0-1.0': Object.freeze({ expectedVersion: '1.0', approvedUrls: new Set(['https://creativecommons.org/publicdomain/zero/1.0', 'https://creativecommons.org/publicdomain/zero/1.0/']) }),
  'Public-Domain': Object.freeze({ expectedVersion: '1.0', approvedUrls: new Set(['https://creativecommons.org/publicdomain/mark/1.0', 'https://creativecommons.org/publicdomain/mark/1.0/']) }),
  'Budds-Creator-Original-1.0': Object.freeze({ expectedVersion: '1.0', approvedUrls: null }),
})
const FORBIDDEN_OER_CONTRADICTION_RE = /\b(?:cc[\s-]*by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|non[\s-]?commercial|cc[\s-]*by[\s-]*nd|no[\s-]?derivatives|cc[\s-]*by[\s-]*sa|share[\s-]?alike|gfdl|gnu\s+free\s+documentation\s+license|all\s+rights\s+reserved|openstax|mit\s+ocw|cs50[px]?|no[\s-]*ai|no[\s-]*llm|ai[\s-]+training[\s-]+prohibited)\b/iu
const FORBIDDEN_LICENSE_VERSION_RE = /(?:^|[\s._/-])(?:nc|nd|sa|nc-sa|nc-nd|noncommercial|noderivatives|sharealike|gfdl)(?:$|[\s._/-])/iu
const hasOerContradiction = (text: string): boolean => FORBIDDEN_OER_CONTRADICTION_RE.test(text.replace(/\p{Cf}/gu, ''))
const hasForbiddenLicenseVersion = (v: string): boolean => {
  const clean = v.replace(/\p{Cf}/gu, '')
  return FORBIDDEN_OER_CONTRADICTION_RE.test(clean) || FORBIDDEN_LICENSE_VERSION_RE.test(clean)
}
function assertLicenseVersionConsistency(licenseId: unknown, licenseVersion: unknown): ApprovedLicenseSpec {
  if (typeof licenseId !== 'string' || !Object.hasOwn(APPROVED_LICENSE_SPECS, licenseId)) throw new LearnInputValidationError(`Unsupported licenseId "${String(licenseId)}"`)
  const spec = APPROVED_LICENSE_SPECS[licenseId as CreatorTrackOriginalLicenseId]
  if (typeof licenseVersion !== 'string' || hasForbiddenLicenseVersion(licenseVersion) || licenseVersion !== spec.expectedVersion) throw new LearnInputValidationError(`licenseVersion "${String(licenseVersion)}" does not match required version "${spec.expectedVersion}" for ${licenseId}`)
  return spec
}
export function assertOerLicenseConsistency(licenseId: unknown, licenseVersion: unknown, licenseUrl: unknown): void {
  const spec = assertLicenseVersionConsistency(licenseId, licenseVersion)
  if (spec.approvedUrls === null) throw new LearnInputValidationError(`License "${String(licenseId)}" is not an approved T0 OER license`)
  if (typeof licenseUrl !== 'string' || !spec.approvedUrls.has(licenseUrl.toLowerCase())) throw new LearnInputValidationError(`licenseUrl mismatch for ${String(licenseId)}`)
}
const checkLicenseInSchema = (ctx: z.RefinementCtx, check: () => unknown): void => {
  try { check() }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    addIssue(ctx, [msg.includes('licenseUrl') ? 'licenseUrl' : msg.includes('licenseVersion') ? 'licenseVersion' : 'licenseId'], msg)
  }
}
const isDisallowedOerHost = (rawUrl: string): boolean => {
  try { const h = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/u, ''); return h === 'openstax.org' || h.endsWith('.openstax.org') }
  catch { return false }
}

export const CREATOR_TRACK_PRIVATE_BOUNDARY_FORBIDDEN_KEYS = Object.freeze([
  'ownerUserId', 'ownerId', 'ownerRow', 'ownerEmail', 'userId', 'tokenIdentifier', 'clerkUserId',
  'ownerWorkspaceRef', 'privateFolderId', 'folderId', 'personalDocumentId', 'personalDocumentIds',
  'privateNotes', 'privateAuthorNotes', 'learnerSessionId', 'learnerResponse', 'learnerResponses',
  'sessionResponses', 'scoringInternals', 'internalModelProbabilities', 'stripeCustomerId',
  'stripeSubscriptionId', 'heldOutRubric', 'heldOutAnswerKey',
] as const)

const OBFUSCATED_PROSE_TARGETS = Object.freeze([
  'answerkey', 'answerkeys', 'expectedanswer', 'correctanswer', 'modelanswer', 'modelsolution',
  'solutionkey', 'rubric', 'rubrics', 'gradingrubric', 'scoringrubric', 'gradingcriteria',
  'scoringcriteria', 'criterionresults', 'heldoutitem', 'heldoutprompt', 'heldoutrubric',
  'scorernotes', 'passingscorepercent', 'scoringinternals', 'owneruserid', 'tokenidentifier',
  'privatefolderid', 'personaldocumentid', 'learnersessionid', 'learnerresponses',
] as const)
const TIGHT_CONCAT_TARGETS = Object.freeze([
  'answerkey', 'expectedanswer', 'modelsolution', 'correctanswer', 'gradingrubric', 'scoringrubric',
  'gradingcriteria', 'scoringcriteria', 'criterionresults', 'heldoutprompt', 'heldoutrubric',
  'passingscorepercent', 'scorernotes', 'owneruserid', 'privatefolderid', 'privateauthornotes',
  'tokenidentifier', 'scoringinternals', 'rubriccriteria',
] as const)
const HOMOGLYPHS: Readonly<Record<string, string>> = Object.freeze({
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', к: 'k', т: 't', м: 'm', н: 'h',
  Α: 'a', Ε: 'e', Ο: 'o', Ρ: 'p', Τ: 't', Χ: 'x', Μ: 'm', Η: 'h', Κ: 'k', Ι: 'i',
})
const foldObfuscatedAscii = (raw: string): string => raw.normalize('NFKC').replace(/\p{Cf}/gu, '')
  .replace(/[аеорсхуіктмнΑΕΟΡΤΧΜΗΚΙ]/gu, ch => HOMOGLYPHS[ch] ?? ch).toLowerCase()
  .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
  .replace(/[\s_.:/\-–—]+/gu, '')

const PRIVATE_KEY_SET: ReadonlySet<string> = new Set(CREATOR_TRACK_PRIVATE_BOUNDARY_FORBIDDEN_KEYS.map(foldObfuscatedAscii))
const OBFUSCATED_KEY_SET: ReadonlySet<string> = new Set([...PRIVATE_KEY_SET, ...OBFUSCATED_PROSE_TARGETS])
const CJK_S20_RE = /(?:参考答案|标准答案|正确答案|答案解析|评分标准|评分细则|给分标准|采分点|阅卷标准|考核标准|隐藏题库|保留试题|模範解答|正解キー|採点基準|評価ルーブリック|配点基準|모범답안|정답지|채점기준|평가루브릭)/u
const SYMBOL_KEY_RE = /(?:(?:[Qq]?\d+\s*(?:[:=→⇒]|=>)\s*[A-Da-d]\s*[,;|/\s]+){2,}[Qq]?\d+\s*(?:[:=→⇒]|=>)\s*[A-Da-d]|(?:✓|✔|☑)\s*[:=→⇒]\s*[A-Da-d](?:[\s,;|/]+(?:✗|✘|×|☐)\s*[:=→⇒]\s*[A-Da-d])+)/u
const SPACED_OBFUSCATED_RE = /\b(?:a\s+n\s+s\s+w\s+e\s+r\s+k\s+e\s+y|r\s+u\s+b\s+r\s+i\s+c|h\s+e\s+l\s+d\s+o\s+u\s+t\s+(?:i\s+t\s+e\s+m|p\s+r\s+o\s+m\s+p\s+t)|g\s+r\s+a\s+d\s+i\s+n\s+g\s+c\s+r\s+i\s+t\s+e\s+r\s+i\s+a)\b/iu
const WORD_TOKEN_RE = /[A-Za-z0-9_\u0400-\u04FF\u0370-\u03FF-]{2,64}/gu

export type CreatorTrackStandard20ViolationKind =
  | 'forbidden_key' | 'forbidden_private_boundary_key' | 'forbidden_embedded_key'
  | 'forbidden_disclosure_prose' | 'forbidden_cjk_disclosure' | 'forbidden_symbol_key_pattern'
  | 'forbidden_held_out_echo' | 'forbidden_pii_email' | 'forbidden_ip_address'
  | 'forbidden_private_url' | 'forbidden_secret_token' | 'circular_reference' | 'max_depth_exceeded'
export interface CreatorTrackStandard20Violation { readonly path: string; readonly kind: CreatorTrackStandard20ViolationKind; readonly key: string | null; readonly detail: string }
export interface CreatorTrackStandard20ScanOptions { readonly maxDepth?: number; readonly heldOutTexts?: readonly string[] }

const normSpaced = (s: string): string => s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase()
const normCompact = (s: string): string => s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, '').toLowerCase()
const SHORT_HELD_OUT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{S}\p{Script=Greek}]/u
const isActionableHeldOut = (compact: string): boolean => compact.length >= 3 || (compact.length >= 1 && SHORT_HELD_OUT_RE.test(compact))

export function detectCreatorTrackStandard20Violation(payload: unknown, options: CreatorTrackStandard20ScanOptions = {}): readonly CreatorTrackStandard20Violation[] {
  let maxDepth: number = L.maxObjectScanDepth
  if (options.maxDepth !== undefined) {
    if (!Number.isSafeInteger(options.maxDepth) || options.maxDepth < 0) throw new LearnInputValidationError('maxDepth must be a non-negative safe integer')
    maxDepth = Math.min(options.maxDepth, L.maxObjectScanDepth)
  }
  const violations: CreatorTrackStandard20Violation[] = []; const seen = new Set<string>(); const active = new WeakSet<object>(); const collected: string[] = []
  const heldOuts = (options.heldOutTexts ?? []).map(raw => ({ raw, spaced: normSpaced(raw), compact: normCompact(raw) })).filter(e => isActionableHeldOut(e.compact))
  const record = (v: CreatorTrackStandard20Violation): void => {
    const sig = `${v.path}|${v.kind}|${v.key ?? ''}`
    if (!seen.has(sig)) { seen.add(sig); violations.push(v) }
  }
  for (const base of detectMultimodalForbiddenDisclosureKeys(payload, { maxDepth })) record(base)

  const scanText = (sanitized: string, path: string, label: string, tight = false): void => {
    const cjk = CJK_S20_RE.exec(sanitized)
    if (cjk) record({ path, kind: 'forbidden_cjk_disclosure', key: cjk[0], detail: `CJK Learn #20 disclosure "${cjk[0]}" detected ${label}` })
    const sym = SYMBOL_KEY_RE.exec(sanitized)
    if (sym) record({ path, kind: 'forbidden_symbol_key_pattern', key: sym[0], detail: `Symbolic answer-key pattern detected ${label}` })
    const foldedAll = foldObfuscatedAscii(sanitized)
    for (const target of TIGHT_CONCAT_TARGETS) {
      if (foldedAll.includes(target)) record({ path, kind: 'forbidden_embedded_key', key: target, detail: `${tight ? 'Split-field' : 'Obfuscated'} Learn #20 token "${target}" detected ${label}` })
    }
    if (!tight) {
      for (const issue of detectPublicMetadataPrivacyIssues(sanitized)) record({ path, kind: issue.kind, key: issue.key, detail: `${issue.detail} ${label}` })
      const spaced = SPACED_OBFUSCATED_RE.exec(sanitized)
      if (spaced) record({ path, kind: 'forbidden_disclosure_prose', key: spaced[0], detail: `Spaced obfuscated Learn #20 phrase detected ${label}` })
      const tokens = sanitized.match(WORD_TOKEN_RE) ?? []
      for (let i = 0; i < tokens.length; i++) {
        const t1 = tokens[i]!; const f1 = foldObfuscatedAscii(t1)
        if (f1.length >= 5 && OBFUSCATED_KEY_SET.has(f1)) record({ path, kind: 'forbidden_embedded_key', key: t1, detail: `Obfuscated Learn #20 token "${t1}" detected ${label}` })
        if (i + 1 < tokens.length) {
          const pair = `${t1} ${tokens[i + 1]!}`; const f2 = foldObfuscatedAscii(pair)
          if (f2.length >= 6 && OBFUSCATED_KEY_SET.has(f2)) record({ path, kind: 'forbidden_embedded_key', key: pair, detail: `Obfuscated Learn #20 phrase "${pair}" detected ${label}` })
        }
        if (i + 2 < tokens.length) {
          const triple = `${t1} ${tokens[i + 1]!} ${tokens[i + 2]!}`; const f3 = foldObfuscatedAscii(triple)
          if (f3.length >= 8 && OBFUSCATED_KEY_SET.has(f3)) record({ path, kind: 'forbidden_embedded_key', key: triple, detail: `Obfuscated Learn #20 phrase "${triple}" detected ${label}` })
        }
      }
    }
    if (heldOuts.length > 0) {
      const hs = normSpaced(sanitized); const hc = normCompact(sanitized)
      for (const h of heldOuts) {
        if ((h.spaced.length > 0 && hs.includes(h.spaced)) || (h.compact.length > 0 && hc.includes(h.compact))) {
          record({ path, kind: 'forbidden_held_out_echo', key: h.raw.slice(0, 32), detail: `Held-out assessment text echoed ${label}` })
        }
      }
    }
  }

  const walk = (value: unknown, path: string, depth: number): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      const s = value.normalize('NFKC').replace(/\p{Cf}/gu, '')
      if (s.length > 0) { collected.push(s); scanText(s, path, 'in text') }
      return
    }
    if (typeof value !== 'object') return
    if (depth > maxDepth) { record({ path, kind: 'max_depth_exceeded', key: null, detail: `Nesting exceeded max depth (${maxDepth})` }); return }
    if (active.has(value)) { record({ path, kind: 'circular_reference', key: null, detail: 'Circular reference rejected fail-closed' }); return }
    active.add(value)
    try {
      if (Array.isArray(value)) {
        const arr: string[] = []
        for (let i = 0; i < value.length; i++) {
          walk(value[i], `${path}[${i}]`, depth + 1)
          if (typeof value[i] === 'string') arr.push((value[i] as string).normalize('NFKC').replace(/\p{Cf}/gu, ''))
        }
        if (arr.length > 1) {
          scanText(arr.join(' '), `${path}[*]<joined>`, 'across array entries')
          scanText(arr.join(''), `${path}[*]<tight>`, 'across tightly joined array entries', true)
        }
        return
      }
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = `${path}.${key}`; const folded = foldObfuscatedAscii(key)
        if (PRIVATE_KEY_SET.has(folded)) record({ path: nextPath, kind: 'forbidden_private_boundary_key', key, detail: `Private boundary key "${key}" forbidden in public track payload` })
        else if (OBFUSCATED_KEY_SET.has(folded)) record({ path: nextPath, kind: 'forbidden_key', key, detail: `Forbidden or obfuscated Learn #20 key "${key}" detected` })
        walk(entry, nextPath, depth + 1)
      }
    }
    finally { active.delete(value) }
  }

  walk(payload, '$', 0)
  if (collected.length > 1) {
    scanText(collected.join(' '), '$<combined>', 'across concatenated fields')
    scanText(collected.join(''), '$<tight_combined>', 'across tightly concatenated fields', true)
  }
  return Object.freeze(violations)
}

export function assertCreatorTrackStandard20Clean(payload: unknown, label = 'Creator track payload', options?: CreatorTrackStandard20ScanOptions): void {
  const violations = detectCreatorTrackStandard20Violation(payload, options)
  if (violations.length > 0) throw new LearnInputValidationError(`${label} failed Learn Standard #20 / privacy isolation at ${violations[0]!.path}: ${violations[0]!.detail}`)
}

// --- Strict `.strict()` Zod Schemas (`budds.track.v1`) ---
export const creatorTrackSourceDependencySchema = z.object({
  canonicalUrl: httpsUrl, origin: z.enum(['oer_t0', 'original_work']),
  licenseId: z.enum(CREATOR_TRACK_ORIGINAL_LICENSE_IDS), licenseVersion: publicText(1, 32),
  attribution: publicText(4, 360), inheritedFromTrackId: stableId.nullable(),
}).strict().superRefine((dep, ctx) => {
  if (isDisallowedOerHost(dep.canonicalUrl)) addIssue(ctx, ['canonicalUrl'], 'Disallowed commercial OER host')
  checkLicenseInSchema(ctx, () => assertLicenseVersionConsistency(dep.licenseId, dep.licenseVersion))
  if (hasOerContradiction(dep.attribution)) addIssue(ctx, ['attribution'], 'attribution references NC/SA/ND/GFDL/AI-restricted terms')
})
export type CreatorTrackSourceDependency = z.infer<typeof creatorTrackSourceDependencySchema>

export const creatorTrackAttributionEntrySchema = z.object({
  entryId: stableId, trackId: stableId, revisionNumber: revNum, creatorDisplayName: publicText(2, 100),
  licenseId: z.enum(CREATOR_TRACK_ORIGINAL_LICENSE_IDS), licenseVersion: publicText(1, 32),
  attributionText: publicText(8, 360), sourceCanonicalUrls: z.array(httpsUrl).max(L.maxSources), inherited: z.boolean(),
}).strict().superRefine((a, ctx) => {
  checkLicenseInSchema(ctx, () => assertLicenseVersionConsistency(a.licenseId, a.licenseVersion))
  if (hasOerContradiction(a.attributionText)) addIssue(ctx, ['attributionText'], 'attributionText references NC/SA/ND/GFDL/AI-restricted terms')
  a.sourceCanonicalUrls.forEach((u, i) => { if (isDisallowedOerHost(u)) addIssue(ctx, ['sourceCanonicalUrls', i], 'Disallowed commercial OER host') })
})
export type CreatorTrackAttributionEntry = z.infer<typeof creatorTrackAttributionEntrySchema>

const creatorTrackOerSourceSchema = z.object({
  sourceAlias, origin: z.literal('oer_t0'), title: publicText(2, 200), creator: publicText(2, 200), publisher: publicText(2, 160),
  canonicalUrl: httpsUrl, licenseId: z.enum(CREATOR_TRACK_OER_T0_LICENSE_IDS), licenseUrl: httpsUrl,
  licenseVersion: publicText(1, 32), attribution: publicText(8, 360),
  rightsStatus: z.enum(CREATOR_TRACK_CANONICAL_RIGHTS_STATUSES),
  rightsVerificationStatus: z.enum(['verified_t0', 'unverified_hold']), provenanceTier: z.enum(['T0', 'T1']),
  licenseEvidenceDigest: sha256Hex, snapshotContentDigest: sha256Hex.optional(), rightsDependent: z.literal(true),
}).strict().superRefine((s, ctx) => {
  checkLicenseInSchema(ctx, () => assertOerLicenseConsistency(s.licenseId, s.licenseVersion, s.licenseUrl))
  if (isDisallowedOerHost(s.canonicalUrl)) addIssue(ctx, ['canonicalUrl'], 'Disallowed commercial OER host')
  for (const f of ['title', 'creator', 'publisher', 'attribution'] as const) {
    if (hasOerContradiction(s[f])) addIssue(ctx, [f], `OER ${f} references NC/SA/ND/GFDL/AI-restricted terms`)
  }
  if (s.rightsVerificationStatus === 'verified_t0') {
    if (s.rightsStatus !== 'permitted') addIssue(ctx, ['rightsStatus'], 'verified_t0 requires canonical rightsStatus "permitted"')
    if (s.provenanceTier !== 'T0') addIssue(ctx, ['provenanceTier'], 'verified_t0 must declare provenanceTier "T0"')
    if (!isNonZeroSha256(s.licenseEvidenceDigest)) addIssue(ctx, ['licenseEvidenceDigest'], 'verified_t0 requires non-zero licenseEvidenceDigest')
    if (!s.snapshotContentDigest || !isNonZeroSha256(s.snapshotContentDigest)) addIssue(ctx, ['snapshotContentDigest'], 'verified_t0 requires non-zero snapshotContentDigest')
  }
  else {
    if (s.provenanceTier === 'T0') addIssue(ctx, ['provenanceTier'], 'unverified_hold material must be held out of T0')
    if (s.licenseEvidenceDigest !== CREATOR_TRACK_PENDING_EVIDENCE_DIGEST) addIssue(ctx, ['licenseEvidenceDigest'], 'unverified_hold must use zero digest')
    if (s.snapshotContentDigest !== undefined) addIssue(ctx, ['snapshotContentDigest'], 'unverified_hold must omit snapshotContentDigest')
  }
})

const creatorTrackOriginalSourceSchema = z.object({
  sourceAlias, origin: z.literal('original_work'), title: publicText(2, 200), creator: publicText(2, 200),
  canonicalUrl: httpsUrl.nullable(), licenseId: z.enum(CREATOR_TRACK_ORIGINAL_LICENSE_IDS),
  licenseVersion: publicText(1, 32), attribution: publicText(8, 360),
  originalWorkAuthorization: z.object({ declaration: z.literal('expressly_authorized_original'), authorAttestation: publicText(12, 300), authorizedAtMs: nonNegInt() }).strict(),
  rightsStatus: z.enum(CREATOR_TRACK_CANONICAL_RIGHTS_STATUSES),
  rightsVerificationStatus: z.enum(['verified_original', 'unverified_hold']), provenanceTier: z.enum(['T0', 'T1']),
  rightsDependent: z.boolean(),
}).strict().superRefine((s, ctx) => {
  if (s.canonicalUrl !== null) {
    if (!s.rightsDependent) addIssue(ctx, ['rightsDependent'], 'URL-backed original work requires rightsDependent: true')
    if (isDisallowedOerHost(s.canonicalUrl)) addIssue(ctx, ['canonicalUrl'], 'Disallowed commercial OER host')
  }
  checkLicenseInSchema(ctx, () => assertLicenseVersionConsistency(s.licenseId, s.licenseVersion))
  for (const f of ['title', 'creator', 'attribution'] as const) {
    if (hasOerContradiction(s[f])) addIssue(ctx, [f], `original_work ${f} references NC/SA/ND/GFDL/AI-restricted terms`)
  }
  if (hasOerContradiction(s.originalWorkAuthorization.authorAttestation)) addIssue(ctx, ['originalWorkAuthorization', 'authorAttestation'], 'authorAttestation references NC/SA/ND/GFDL/AI-restricted terms')
  if (s.rightsVerificationStatus === 'verified_original') {
    if (s.rightsStatus !== 'permitted') addIssue(ctx, ['rightsStatus'], 'verified_original requires canonical rightsStatus "permitted"')
    if (s.provenanceTier !== 'T0') addIssue(ctx, ['provenanceTier'], 'verified_original requires provenanceTier "T0"')
  }
  if (s.rightsVerificationStatus === 'unverified_hold' && s.provenanceTier === 'T0') addIssue(ctx, ['provenanceTier'], 'unverified_hold must be held out of T0')
})

export const creatorTrackSourceSchema = z.discriminatedUnion('origin', [creatorTrackOerSourceSchema, creatorTrackOriginalSourceSchema])
export type CreatorTrackSource = z.infer<typeof creatorTrackSourceSchema>

export const creatorTrackMilestoneSchema = z.object({
  key: stableSlug, order: z.number().int().min(0).max(L.maxMilestones - 1), title: publicText(3, 180), description: publicText(10, 480),
}).strict()
export type CreatorTrackMilestone = z.infer<typeof creatorTrackMilestoneSchema>

export const creatorTrackObjectiveSchema = z.object({
  key: stableSlug, milestoneKey: stableSlug, order: z.number().int().min(0).max(L.maxObjectives - 1),
  title: publicText(3, 180), capability: publicText(10, 480),
  estimatedMinutes: z.number().int().min(L.minObjectiveMinutes).max(L.maxObjectiveMinutes),
  depth: z.enum(CREATOR_TRACK_OBJECTIVE_DEPTHS), sourceAliases: z.array(sourceAlias).min(1).max(8),
}).strict()
export type CreatorTrackObjective = z.infer<typeof creatorTrackObjectiveSchema>

export const creatorTrackPrerequisiteEdgeSchema = z.object({ fromObjectiveKey: stableSlug, toObjectiveKey: stableSlug })
  .strict().superRefine((e, ctx) => { if (e.fromObjectiveKey === e.toObjectiveKey) addIssue(ctx, ['toObjectiveKey'], 'Self-loop not allowed') })
export type CreatorTrackPrerequisiteEdge = z.infer<typeof creatorTrackPrerequisiteEdgeSchema>

export const creatorTrackInstructionalMaterialSchema = z.object({
  materialId: stableId, objectiveKey: stableSlug, kind: z.enum(CREATOR_TRACK_MATERIAL_KINDS),
  title: publicText(3, 160), summary: publicText(10, 480), mediaDescription: publicText(4, 480).nullable(),
  sourceAlias, awardsMastery: z.literal(false), disjointFromScoredAssessments: z.literal(true),
}).strict()
export type CreatorTrackInstructionalMaterial = z.infer<typeof creatorTrackInstructionalMaterialSchema>

export const creatorTrackPricingSchema = z.discriminatedUnion('model', [
  z.object({ model: z.literal('free'), currency: z.null(), priceCents: z.literal(0) }).strict(),
  z.object({ model: z.literal('paid'), currency: z.literal('USD'), priceCents: z.number().int().min(L.minPaidPriceCents).max(L.maxPaidPriceCents) }).strict(),
])
export type CreatorTrackPricing = z.infer<typeof creatorTrackPricingSchema>

export function hasPrerequisiteCycle(objectiveKeys: readonly string[], edges: readonly CreatorTrackPrerequisiteEdge[]): boolean {
  const adj = new Map<string, string[]>(objectiveKeys.map(k => [k, []]))
  for (const e of edges) adj.get(e.fromObjectiveKey)?.push(e.toObjectiveKey)
  const state = new Map<string, 0 | 1 | 2>()
  const dfs = (n: string): boolean => {
    const s = state.get(n) ?? 0
    if (s !== 0) return s === 1
    state.set(n, 1)
    for (const next of adj.get(n) ?? []) if (dfs(next)) return true
    state.set(n, 2)
    return false
  }
  return objectiveKeys.some(dfs)
}

export const creatorTrackManifestSchema = z.object({
  schemaVersion: z.literal(BUDDS_CREATOR_TRACK_SCHEMA_VERSION),
  trackId: stableId, slug: stableSlug, title: publicText(3, 120), subtitle: publicText(8, 220), summary: publicText(20, 600),
  discipline: z.enum(CREATOR_TRACK_DISCIPLINES), language: z.string().regex(BCP47_RE, 'Invalid BCP-47 tag').refine(isSafeMicroLabText),
  creatorDisplayName: publicText(2, 100), creatorHandle, tags: z.array(stableSlug).min(1).max(8),
  learningOutcomes: z.array(publicText(8, 220)).min(2).max(8),
  cadence: z.object({
    estimatedWeeks: z.number().int().min(L.minEstimatedWeeks).max(L.maxEstimatedWeeks),
    weeklyMinutes: z.number().int().min(L.minWeeklyMinutes).max(L.maxWeeklyMinutes),
    minimumDayMinutes: z.number().int().min(L.minDayMinutesFloor).max(L.minDayMinutesCeiling),
  }).strict(),
  pricing: creatorTrackPricingSchema,
  milestones: z.array(creatorTrackMilestoneSchema).min(L.minMilestones).max(L.maxMilestones),
  objectives: z.array(creatorTrackObjectiveSchema).min(L.minObjectives).max(L.maxObjectives),
  prerequisiteEdges: z.array(creatorTrackPrerequisiteEdgeSchema).max(L.maxPrerequisiteEdges),
  instructionalMaterials: z.array(creatorTrackInstructionalMaterialSchema).min(L.minInstructionalMaterials).max(L.maxInstructionalMaterials),
  sources: z.array(creatorTrackSourceSchema).min(L.minSources).max(L.maxSources),
  attributionChain: z.array(creatorTrackAttributionEntrySchema).min(1).max(L.maxAttributionEntries),
}).strict().superRefine((m, ctx) => {
  if (m.cadence.weeklyMinutes < m.cadence.minimumDayMinutes) addIssue(ctx, ['cadence', 'weeklyMinutes'], 'weeklyMinutes must be >= minimumDayMinutes')
  if (new Set(m.tags).size !== m.tags.length) addIssue(ctx, ['tags'], 'tags must be unique')

  const aliases = new Set<string>(); const urls = new Set<string>()
  m.sources.forEach((s, i) => {
    if (aliases.has(s.sourceAlias)) addIssue(ctx, ['sources', i, 'sourceAlias'], `Duplicate sourceAlias "${s.sourceAlias}"`)
    aliases.add(s.sourceAlias)
    if (s.canonicalUrl !== null) {
      const n = normalizeCanonicalSourceUrl(s.canonicalUrl).toLowerCase()
      if (urls.has(n)) addIssue(ctx, ['sources', i, 'canonicalUrl'], `Duplicate canonicalUrl "${s.canonicalUrl}"`)
      urls.add(n)
    }
  })

  const msKeys = new Set<string>()
  m.milestones.forEach((ms, i) => {
    if (ms.order !== i) addIssue(ctx, ['milestones', i, 'order'], `Milestone order must be ${i}`)
    if (msKeys.has(ms.key)) addIssue(ctx, ['milestones', i, 'key'], `Duplicate milestone "${ms.key}"`)
    msKeys.add(ms.key)
  })

  const objKeys = new Set<string>()
  m.objectives.forEach((o, i) => {
    if (o.order !== i) addIssue(ctx, ['objectives', i, 'order'], `Objective order must be ${i}`)
    if (objKeys.has(o.key)) addIssue(ctx, ['objectives', i, 'key'], `Duplicate objective "${o.key}"`)
    objKeys.add(o.key)
    if (!msKeys.has(o.milestoneKey)) addIssue(ctx, ['objectives', i, 'milestoneKey'], `Unknown milestone "${o.milestoneKey}"`)
    const local = new Set<string>()
    o.sourceAliases.forEach((a, j) => {
      if (!aliases.has(a)) addIssue(ctx, ['objectives', i, 'sourceAliases', j], `Unknown sourceAlias "${a}"`)
      if (local.has(a)) addIssue(ctx, ['objectives', i, 'sourceAliases', j], `Duplicate sourceAlias "${a}"`)
      local.add(a)
    })
  })

  const edgeKeys = new Set<string>()
  m.prerequisiteEdges.forEach((e, i) => {
    if (!objKeys.has(e.fromObjectiveKey)) addIssue(ctx, ['prerequisiteEdges', i, 'fromObjectiveKey'], `Unknown "${e.fromObjectiveKey}"`)
    if (!objKeys.has(e.toObjectiveKey)) addIssue(ctx, ['prerequisiteEdges', i, 'toObjectiveKey'], `Unknown "${e.toObjectiveKey}"`)
    const sig = `${e.fromObjectiveKey}->${e.toObjectiveKey}`
    if (edgeKeys.has(sig)) addIssue(ctx, ['prerequisiteEdges', i], `Duplicate edge "${sig}"`)
    edgeKeys.add(sig)
  })
  if (hasPrerequisiteCycle([...objKeys], m.prerequisiteEdges)) addIssue(ctx, ['prerequisiteEdges'], 'prerequisiteEdges must form a cycle-free DAG')

  const matIds = new Set<string>()
  m.instructionalMaterials.forEach((mat, i) => {
    if (matIds.has(mat.materialId)) addIssue(ctx, ['instructionalMaterials', i, 'materialId'], `Duplicate materialId "${mat.materialId}"`)
    matIds.add(mat.materialId)
    if (!objKeys.has(mat.objectiveKey)) addIssue(ctx, ['instructionalMaterials', i, 'objectiveKey'], `Unknown objective "${mat.objectiveKey}"`)
    if (!aliases.has(mat.sourceAlias)) addIssue(ctx, ['instructionalMaterials', i, 'sourceAlias'], `Unknown sourceAlias "${mat.sourceAlias}"`)
  })

  const attrIds = new Set<string>(); let hasSelf = false
  m.attributionChain.forEach((e, i) => {
    if (attrIds.has(e.entryId)) addIssue(ctx, ['attributionChain', i, 'entryId'], `Duplicate entryId "${e.entryId}"`)
    attrIds.add(e.entryId)
    if (e.trackId === m.trackId && !e.inherited) hasSelf = true
  })
  if (!hasSelf) addIssue(ctx, ['attributionChain'], 'attributionChain must include a non-inherited entry for this trackId')
})
export type CreatorTrackManifest = z.infer<typeof creatorTrackManifestSchema>

export const creatorTrackForkLineageSchema = z.object({
  rootTrackId: stableId, rootRevisionId: stableId, rootRevisionNumber: revNum, parentTrackId: stableId, parentRevisionId: stableId, parentRevisionNumber: revNum,
  ancestorTrackIds: z.array(stableId).min(1).max(L.maxForkDepth), depth: z.number().int().min(1).max(L.maxForkDepth),
  licenseId: z.enum(CREATOR_TRACK_ORIGINAL_LICENSE_IDS), licenseVersion: publicText(1, 32),
  inheritedAttributionChain: z.array(creatorTrackAttributionEntrySchema).min(1).max(L.maxAttributionEntries),
  inheritedSourceDependencies: z.array(creatorTrackSourceDependencySchema).max(L.maxSourceDependencies),
  inheritedTextReferenceUrls: z.array(httpsUrl).max(L.maxInheritedTextReferenceUrls),
}).strict().superRefine((lin, ctx) => {
  checkLicenseInSchema(ctx, () => assertLicenseVersionConsistency(lin.licenseId, lin.licenseVersion))
  if (lin.depth !== lin.ancestorTrackIds.length) addIssue(ctx, ['depth'], 'depth must equal ancestorTrackIds length')
  if (lin.ancestorTrackIds[0] !== lin.rootTrackId) addIssue(ctx, ['rootTrackId'], 'ancestorTrackIds[0] must match rootTrackId')
  if (lin.ancestorTrackIds[lin.ancestorTrackIds.length - 1] !== lin.parentTrackId) addIssue(ctx, ['parentTrackId'], 'Last ancestor must match parentTrackId')
  if (lin.depth === 1 && (lin.rootRevisionId !== lin.parentRevisionId || lin.rootRevisionNumber !== lin.parentRevisionNumber)) addIssue(ctx, ['rootRevisionId'], 'Depth-1 fork rootRevisionId/Number must match parent')
  if (new Set(lin.ancestorTrackIds).size !== lin.ancestorTrackIds.length) addIssue(ctx, ['ancestorTrackIds'], 'Duplicate ancestor trackId (cycle detected)')
  const inheritedAttrIds = new Set<string>()
  lin.inheritedAttributionChain.forEach((e, i) => {
    if (!e.inherited) addIssue(ctx, ['inheritedAttributionChain', i, 'inherited'], 'Must be inherited: true')
    if (inheritedAttrIds.has(e.entryId)) addIssue(ctx, ['inheritedAttributionChain', i, 'entryId'], `Duplicate inherited attribution "${e.entryId}"`)
    inheritedAttrIds.add(e.entryId)
  })
  const inheritedTextUrls = new Set<string>()
  lin.inheritedTextReferenceUrls.forEach((u, i) => { const k = normalizeCanonicalSourceUrl(u).toLowerCase(); if (inheritedTextUrls.has(k)) addIssue(ctx, ['inheritedTextReferenceUrls', i], `Duplicate inheritedTextReferenceUrl "${u}"`); inheritedTextUrls.add(k) })
})
export type CreatorTrackForkLineage = z.infer<typeof creatorTrackForkLineageSchema>

export const creatorTrackDraftSchema = z.object({
  status: z.literal('draft'), draftId: stableId, trackId: stableId, ownerWorkspaceRef: stableId,
  privateAuthorNotes: safeText(1, 1_000).nullable(), basePublishedRevisionNumber: revNum.nullable(),
  forkLineage: creatorTrackForkLineageSchema.nullable(), manifest: creatorTrackManifestSchema, updatedAtMs: nonNegInt(),
}).strict().superRefine((d, ctx) => {
  if (d.manifest.trackId !== d.trackId) addIssue(ctx, ['manifest', 'trackId'], 'manifest.trackId must match draft.trackId')
  if (d.forkLineage?.ancestorTrackIds.includes(d.trackId)) addIssue(ctx, ['forkLineage', 'ancestorTrackIds'], 'Fork cycle: draft trackId in ancestorTrackIds')
})
export type CreatorTrackDraft = z.infer<typeof creatorTrackDraftSchema>

export const publishedCreatorTrackRevisionSchema = z.object({
  schemaVersion: z.literal(BUDDS_CREATOR_TRACK_SCHEMA_VERSION), revisionId: stableId, trackId: stableId,
  revisionNumber: revNum, status: z.enum(CREATOR_TRACK_PUBLISHED_STATUSES), publishedAtMs: nonNegInt(),
  canonicalDigest: sha256Hex.refine(isNonZeroSha256, 'canonicalDigest must be non-zero SHA-256 hex'),
  manifest: creatorTrackManifestSchema, forkLineage: creatorTrackForkLineageSchema.nullable(),
  sourceDependencies: z.array(creatorTrackSourceDependencySchema).max(L.maxSourceDependencies),
  suppressedReason: z.enum(['source_withdrawn', 'rights_hold', 'moderation_hold']).nullable(),
}).strict().superRefine((rev, ctx) => {
  if (rev.manifest.trackId !== rev.trackId) addIssue(ctx, ['manifest', 'trackId'], 'manifest.trackId must match revision.trackId')
  if (rev.status === 'suppressed' && rev.suppressedReason === null) addIssue(ctx, ['suppressedReason'], 'Suppressed revision requires suppressedReason')
  if (rev.status === 'published' && rev.suppressedReason !== null) addIssue(ctx, ['suppressedReason'], 'Published revision must have suppressedReason: null')
  const revUrls = new Set<string>()
  rev.sourceDependencies.forEach((d, i) => {
    const norm = normalizeCanonicalSourceUrl(d.canonicalUrl).toLowerCase()
    if (revUrls.has(norm)) addIssue(ctx, ['sourceDependencies', i, 'canonicalUrl'], `Duplicate sourceDependency "${d.canonicalUrl}"`)
    revUrls.add(norm)
  })
  for (const s of rev.manifest.sources) {
    if (s.canonicalUrl !== null && !revUrls.has(normalizeCanonicalSourceUrl(s.canonicalUrl).toLowerCase())) {
      addIssue(ctx, ['sourceDependencies'], `Revision dropped manifest source dependency "${s.canonicalUrl}"`)
    }
  }
  if (rev.forkLineage) {
    if (rev.forkLineage.ancestorTrackIds.includes(rev.trackId)) addIssue(ctx, ['forkLineage', 'ancestorTrackIds'], 'Fork cycle: revision trackId in ancestorTrackIds')
    for (const dep of rev.forkLineage.inheritedSourceDependencies) {
      if (!revUrls.has(normalizeCanonicalSourceUrl(dep.canonicalUrl).toLowerCase())) addIssue(ctx, ['sourceDependencies'], `Fork dropped inherited dependency "${dep.canonicalUrl}"`)
    }
    const attrById = new Map(rev.manifest.attributionChain.map(a => [a.entryId, a]))
    for (const expected of rev.forkLineage.inheritedAttributionChain) {
      const actual = attrById.get(expected.entryId)
      if (!actual) addIssue(ctx, ['manifest', 'attributionChain'], `Fork dropped inherited attribution "${expected.entryId}"`)
      else if (canonicalizeCreatorTrackJson(actual) !== canonicalizeCreatorTrackJson(expected)) {
        addIssue(ctx, ['manifest', 'attributionChain'], `Fork mutated immutable inherited attribution "${expected.entryId}"`)
      }
    }
  }
})
export type PublishedCreatorTrackRevision = z.infer<typeof publishedCreatorTrackRevisionSchema>

export const creatorTrackPurchaseEntitlementSchema = z.object({
  entitlementId: stableId, trackId: stableId, serverConfirmed: z.boolean(),
  status: z.enum(CREATOR_TRACK_PURCHASE_STATUSES), confirmedAtMs: nonNegInt(),
  refundedAtMs: nonNegInt().nullable(), expiresAtMs: nonNegInt().nullable(),
}).strict()
export type CreatorTrackPurchaseEntitlement = z.infer<typeof creatorTrackPurchaseEntitlementSchema>

// --- Digest, Rights Verification, Forking & Live Canonical Withdrawal Engine ---
export function computeCreatorTrackCanonicalDigest(input: {
  readonly schemaVersion: typeof BUDDS_CREATOR_TRACK_SCHEMA_VERSION; readonly trackId: string
  readonly revisionNumber: number; readonly manifest: CreatorTrackManifest; readonly forkLineage: CreatorTrackForkLineage | null
  readonly sourceDependencies: readonly CreatorTrackSourceDependency[]
}): string {
  return sha256CreatorTrackHex(`budds.track.v1:revision:${canonicalizeCreatorTrackJson({
    schemaVersion: input.schemaVersion, trackId: input.trackId, revisionNumber: input.revisionNumber,
    manifest: input.manifest, forkLineage: input.forkLineage, sourceDependencies: input.sourceDependencies,
  })}`)
}

function isValidWithdrawnUrlInput(input: unknown): input is WithdrawnCanonicalUrlInput {
  if (input instanceof Set || Array.isArray(input)) {
    for (const entry of input) if (typeof entry !== 'string') return false
    return true
  }
  if (input !== null && typeof input === 'object' && 'exactMatches' in input && 'querylessPathMatches' in input) {
    const idx = input as { exactMatches?: unknown; querylessPathMatches?: unknown }
    return idx.exactMatches instanceof Set && idx.querylessPathMatches instanceof Set
  }
  return false
}

type ResolvedWithdrawalAuthority = { readonly ok: true; readonly index: NormalizedWithdrawnUrlIndex } | { readonly ok: false; readonly reason: string }
function resolveLiveWithdrawalAuthority(authority: CanonicalWithdrawalAuthority | null | undefined): ResolvedWithdrawalAuthority {
  if (!authority || typeof authority !== 'object') return { ok: false, reason: 'missing_withdrawal_authority' }
  if (authority.status !== 'complete') {
    const label = authority.status === 'incomplete_overflow' ? 'incomplete_overflow' : authority.status === 'unavailable' ? 'unavailable' : 'invalid_status'
    const detail = typeof authority.reason === 'string' && authority.reason.trim().length > 0 ? `${label}: ${authority.reason.trim()}` : label
    return { ok: false, reason: detail }
  }
  if (!isValidWithdrawnUrlInput(authority.withdrawnCanonicalUrls)) return { ok: false, reason: 'invalid_withdrawn_urls' }
  const raw = authority.withdrawnCanonicalUrls
  const index = 'exactMatches' in raw && 'querylessPathMatches' in raw ? raw : buildWithdrawnCanonicalUrlIndex(raw)
  return { ok: true, index }
}

function mergeSourceDependencies(direct: readonly CreatorTrackSourceDependency[], inherited: readonly CreatorTrackSourceDependency[]): CreatorTrackSourceDependency[] {
  const byUrl = new Map<string, CreatorTrackSourceDependency>()
  for (const dep of inherited) { const n = normalizeCanonicalSourceUrl(dep.canonicalUrl); byUrl.set(n.toLowerCase(), { ...dep, canonicalUrl: n }) }
  for (const dep of direct) { const n = normalizeCanonicalSourceUrl(dep.canonicalUrl); if (!byUrl.has(n.toLowerCase())) byUrl.set(n.toLowerCase(), { ...dep, canonicalUrl: n }) }
  const merged = [...byUrl.values()].sort((a, b) => cmpBin(a.canonicalUrl, b.canonicalUrl))
  if (merged.length > L.maxSourceDependencies) throw new LearnInputValidationError(`Combined sourceDependencies (${merged.length}) exceed max (${L.maxSourceDependencies})`)
  return merged
}

function forEachManifestText(m: CreatorTrackManifest, fn: (text: string | null | undefined, inherited: boolean) => void): void {
  fn(m.title, false); fn(m.subtitle, false); fn(m.summary, false); fn(m.creatorDisplayName, false)
  for (const lo of m.learningOutcomes) fn(lo, false)
  for (const ms of m.milestones) { fn(ms.title, false); fn(ms.description, false) }
  for (const obj of m.objectives) { fn(obj.title, false); fn(obj.capability, false) }
  for (const mat of m.instructionalMaterials) { fn(mat.title, false); fn(mat.summary, false); fn(mat.mediaDescription, false) }
  for (const s of m.sources) { fn(s.title, false); fn(s.creator, false); fn(s.attribution, false); fn(s.origin === 'oer_t0' ? s.publisher : s.originalWorkAuthorization.authorAttestation, false) }
  for (const a of m.attributionChain) { fn(a.creatorDisplayName, a.inherited); fn(a.attributionText, a.inherited) }
}
function collectInheritedTextReferenceUrls(parent: PublishedCreatorTrackRevision): string[] {
  const byUrl = new Map<string, string>()
  const addUrl = (raw: string): void => { const norm = normalizeCanonicalSourceUrl(/^http:\/\//iu.test(raw) ? `https://${raw.slice(7)}` : raw); if (!isValidCreatorTrackHttpsUrl(norm)) throw new LearnInputValidationError(`Extracted instructional text URL cannot be represented in fork lineage: "${raw.slice(0, 96)}"`); if (!byUrl.has(norm.toLowerCase())) byUrl.set(norm.toLowerCase(), norm) }
  for (const u of parent.forkLineage?.inheritedTextReferenceUrls ?? []) addUrl(u)
  forEachManifestText(parent.manifest, (text) => { if (text) for (const u of extractHttpUrlsFromText(text)) addUrl(u) })
  const collected = [...byUrl.values()].sort(cmpBin)
  if (collected.length > L.maxInheritedTextReferenceUrls) throw new LearnInputValidationError(`Inherited instructional text URLs (${collected.length}) exceed max (${L.maxInheritedTextReferenceUrls})`)
  return collected
}

export interface CreatorTrackRightsVerificationResult {
  readonly t0Eligible: boolean; readonly admittedT0SourceAliases: readonly string[]
  readonly heldOutSourceAliases: readonly string[]; readonly reasons: readonly string[]
}

export function verifyCreatorTrackSourceRights(manifest: CreatorTrackManifest): CreatorTrackRightsVerificationResult {
  const admitted: string[] = []; const heldOut: string[] = []; const reasons: string[] = []
  for (const s of manifest.sources) {
    const srcReasons: string[] = []
    if (s.rightsStatus !== 'permitted') srcReasons.push(`canonical rightsStatus "${String(s.rightsStatus ?? 'missing')}" is not "permitted"`)
    if (s.origin === 'oer_t0') {
      try { assertOerLicenseConsistency(s.licenseId, s.licenseVersion, s.licenseUrl) }
      catch (err) { srcReasons.push(err instanceof Error ? err.message : String(err)) }
      if (s.rightsVerificationStatus !== 'verified_t0' || s.provenanceTier !== 'T0' || s.rightsDependent !== true) srcReasons.push(`unverified status (${s.rightsVerificationStatus}/${s.provenanceTier})`)
      if (typeof s.canonicalUrl !== 'string' || !isValidCreatorTrackHttpsUrl(s.canonicalUrl) || isDisallowedOerHost(s.canonicalUrl)) srcReasons.push('disallowed or invalid canonicalUrl')
      if (typeof s.licenseEvidenceDigest !== 'string' || !isNonZeroSha256(s.licenseEvidenceDigest)) srcReasons.push('invalid licenseEvidenceDigest')
      if (typeof s.snapshotContentDigest !== 'string' || !isNonZeroSha256(s.snapshotContentDigest)) srcReasons.push('invalid snapshotContentDigest')
      for (const f of ['title', 'creator', 'publisher', 'attribution'] as const) if (typeof s[f] !== 'string' || hasOerContradiction(s[f])) srcReasons.push(`disallowed OER term in ${f}`)
    }
    else {
      try { assertLicenseVersionConsistency(s.licenseId, s.licenseVersion) }
      catch (err) { srcReasons.push(err instanceof Error ? err.message : String(err)) }
      if (s.rightsVerificationStatus !== 'verified_original' || s.provenanceTier !== 'T0' || s.originalWorkAuthorization?.declaration !== 'expressly_authorized_original') srcReasons.push(`unverified original status (${s.rightsVerificationStatus}/${s.provenanceTier})`)
      if (s.canonicalUrl !== null && (s.rightsDependent !== true || typeof s.canonicalUrl !== 'string' || !isValidCreatorTrackHttpsUrl(s.canonicalUrl) || isDisallowedOerHost(s.canonicalUrl))) srcReasons.push('disallowed or invalid original_work canonicalUrl')
      for (const f of ['title', 'creator', 'attribution'] as const) if (typeof s[f] !== 'string' || hasOerContradiction(s[f])) srcReasons.push(`disallowed rights term in ${f}`)
      if (typeof s.originalWorkAuthorization?.authorAttestation !== 'string' || hasOerContradiction(s.originalWorkAuthorization.authorAttestation)) srcReasons.push('disallowed rights term in authorAttestation')
    }
    if (srcReasons.length === 0) admitted.push(s.sourceAlias)
    else { heldOut.push(s.sourceAlias); reasons.push(`Source "${s.sourceAlias}" held out of T0: ${srcReasons.join(', ')}`) }
  }
  for (const attr of manifest.attributionChain) {
    try { assertLicenseVersionConsistency(attr.licenseId, attr.licenseVersion) }
    catch (err) { reasons.push(`Attribution "${attr.entryId}": ${err instanceof Error ? err.message : String(err)}`) }
    if (typeof attr.attributionText !== 'string' || hasOerContradiction(attr.attributionText)) reasons.push(`Attribution "${attr.entryId}" references disallowed rights terms`)
    for (const u of attr.sourceCanonicalUrls) if (!isValidCreatorTrackHttpsUrl(u) || isDisallowedOerHost(u)) reasons.push(`Attribution "${attr.entryId}" references disallowed source URL`)
  }
  return Object.freeze({ t0Eligible: heldOut.length === 0 && reasons.length === 0 && admitted.length > 0, admittedT0SourceAliases: Object.freeze(admitted), heldOutSourceAliases: Object.freeze(heldOut), reasons: Object.freeze(reasons) })
}

export function validatePublishedCreatorTrackRevision(input: unknown, scanOptions?: CreatorTrackStandard20ScanOptions): PublishedCreatorTrackRevision {
  assertCreatorTrackStandard20Clean(input, 'Published creator track revision', scanOptions)
  const parsed = publishedCreatorTrackRevisionSchema.safeParse(input)
  if (!parsed.success) throw new LearnInputValidationError(`Invalid published creator track revision: ${parsed.error.issues[0]?.path.join('.') ?? ''}: ${parsed.error.issues[0]?.message ?? 'failed'}`)
  if (parsed.data.canonicalDigest !== computeCreatorTrackCanonicalDigest(parsed.data)) {
    throw new LearnInputValidationError('Published creator track revision canonicalDigest mismatch (integrity check failed)')
  }
  assertCreatorTrackStandard20Clean(parsed.data, 'Validated published creator track revision', scanOptions)
  return parsed.data
}

export interface TrackAndForkRightsEvaluation {
  readonly availability: CreatorTrackAvailability; readonly allowed: boolean; readonly enrollable: boolean; readonly forkable: boolean
  readonly directWithdrawnCount: number; readonly inheritedWithdrawnCount: number; readonly totalWithdrawnCount: number
  readonly inheritedWithdrawalTriggered: boolean; readonly t0Eligible: boolean; readonly forkDepth: number; readonly suppressionNotice: string | null
}

export function evaluateTrackAndForkRights(
  revisionInput: unknown,
  withdrawalAuthority: CanonicalWithdrawalAuthority,
  scanOptions?: CreatorTrackStandard20ScanOptions,
): TrackAndForkRightsEvaluation {
  const rev = validatePublishedCreatorTrackRevision(revisionInput, scanOptions)
  const rights = verifyCreatorTrackSourceRights(rev.manifest)
  const forkDepth = rev.forkLineage?.depth ?? 0
  const resolved = resolveLiveWithdrawalAuthority(withdrawalAuthority)
  if (!resolved.ok) {
    return Object.freeze({ availability: 'withdrawal_authority_unavailable', allowed: false, enrollable: false, forkable: false, directWithdrawnCount: 0, inheritedWithdrawnCount: 0, totalWithdrawnCount: 0, inheritedWithdrawalTriggered: false, t0Eligible: rights.t0Eligible, forkDepth, suppressionNotice: CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE })
  }
  const index = resolved.index
  const direct = new Set<string>(); const inherited = new Set<string>()
  const check = (url: string, isInherited: boolean): void => {
    const candidates = /^http:\/\//iu.test(url) ? [url, `https://${url.slice(7)}`] : [url]
    const matched = candidates.find(candidate => isCanonicalSourceUrlWithdrawn(candidate, index))
    if (!matched) return
    const n = normalizeCanonicalSourceUrl(matched).toLowerCase()
    if (isInherited) inherited.add(n)
    else direct.add(n)
  }
  const checkText = (text: string | null | undefined, isInherited: boolean): void => {
    if (!text) return
    for (const url of extractHttpUrlsFromText(text)) check(url, isInherited)
  }
  const m = rev.manifest
  forEachManifestText(m, checkText)
  for (const s of m.sources) if (s.canonicalUrl) check(s.canonicalUrl, false)
  for (const a of m.attributionChain) for (const u of a.sourceCanonicalUrls) check(u, a.inherited)
  for (const d of rev.sourceDependencies) { check(d.canonicalUrl, d.inheritedFromTrackId !== null); checkText(d.attribution, d.inheritedFromTrackId !== null) }
  if (rev.forkLineage) {
    for (const d of rev.forkLineage.inheritedSourceDependencies) { check(d.canonicalUrl, true); checkText(d.attribution, true) }
    for (const u of rev.forkLineage.inheritedTextReferenceUrls) check(u, true)
    for (const a of rev.forkLineage.inheritedAttributionChain) {
      for (const u of a.sourceCanonicalUrls) check(u, true)
      checkText(a.creatorDisplayName, true); checkText(a.attributionText, true)
    }
  }
  const all = new Set<string>([...direct, ...inherited])

  if (rev.status === 'suppressed' || all.size > 0) {
    return Object.freeze({ availability: 'source_withdrawn_suppressed', allowed: false, enrollable: false, forkable: false, directWithdrawnCount: direct.size, inheritedWithdrawnCount: inherited.size, totalWithdrawnCount: all.size, inheritedWithdrawalTriggered: inherited.size > 0, t0Eligible: rights.t0Eligible, forkDepth, suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE })
  }
  if (!rights.t0Eligible) {
    return Object.freeze({ availability: 'rights_unverified_hold', allowed: false, enrollable: false, forkable: false, directWithdrawnCount: 0, inheritedWithdrawnCount: 0, totalWithdrawnCount: 0, inheritedWithdrawalTriggered: false, t0Eligible: false, forkDepth, suppressionNotice: 'One or more sources are unverified and held out of T0 rights clearance.' })
  }
  return Object.freeze({ availability: 'available', allowed: true, enrollable: true, forkable: forkDepth < L.maxForkDepth, directWithdrawnCount: 0, inheritedWithdrawnCount: 0, totalWithdrawnCount: 0, inheritedWithdrawalTriggered: false, t0Eligible: true, forkDepth, suppressionNotice: null })
}

export function evaluateForkTreeWithdrawalCascade(
  revisionsInput: readonly unknown[],
  withdrawalAuthority: CanonicalWithdrawalAuthority,
  options?: { readonly maxNodes?: number; readonly scanOptions?: CreatorTrackStandard20ScanOptions },
): ReadonlyMap<string, TrackAndForkRightsEvaluation> {
  let maxNodes: number = L.maxForkTreeNodes
  if (options?.maxNodes !== undefined) {
    if (!Number.isSafeInteger(options.maxNodes) || options.maxNodes < 1) throw new LearnInputValidationError('maxNodes must be a positive safe integer')
    maxNodes = Math.min(options.maxNodes, L.maxForkTreeNodes)
  }
  if (revisionsInput.length > maxNodes) throw new LearnInputValidationError(`Fork tree node count (${revisionsInput.length}) exceeds maximum (${maxNodes})`)
  const resolved = resolveLiveWithdrawalAuthority(withdrawalAuthority)
  const authorityForEval: CanonicalWithdrawalAuthority = resolved.ok ? { status: 'complete', withdrawnCanonicalUrls: resolved.index } : withdrawalAuthority
  const revisions = revisionsInput.map(item => validatePublishedCreatorTrackRevision(item, options?.scanOptions))
  const byId = new Map<string, PublishedCreatorTrackRevision>()
  for (const rev of revisions) {
    if (byId.has(rev.trackId)) throw new LearnInputValidationError(`Duplicate trackId "${rev.trackId}" in fork tree`)
    byId.set(rev.trackId, rev)
  }
  for (const rev of revisions) {
    const visited = new Set<string>([rev.trackId]); let cursor = rev.forkLineage?.parentTrackId ?? null; let hops = 0
    while (cursor !== null) {
      if (++hops > L.maxForkDepth) throw new LearnInputValidationError(`Fork depth overflow at "${rev.trackId}"`)
      if (visited.has(cursor)) throw new LearnInputValidationError(`Fork lineage cycle involving "${cursor}"`)
      visited.add(cursor); cursor = byId.get(cursor)?.forkLineage?.parentTrackId ?? null
    }
  }
  const results = new Map<string, TrackAndForkRightsEvaluation>(); const suppressed = new Set<string>()
  for (const rev of revisions) {
    const ev = evaluateTrackAndForkRights(rev, authorityForEval, options?.scanOptions); results.set(rev.trackId, ev)
    if (ev.availability === 'source_withdrawn_suppressed') suppressed.add(rev.trackId)
  }
  if (!resolved.ok) return results
  let changed = true
  while (changed) {
    changed = false
    for (const rev of revisions) {
      if (suppressed.has(rev.trackId)) continue
      const lin = rev.forkLineage
      if (lin && (suppressed.has(lin.parentTrackId) || lin.ancestorTrackIds.some(id => suppressed.has(id)))) {
        const prev = results.get(rev.trackId)!
        results.set(rev.trackId, Object.freeze({ ...prev, availability: 'source_withdrawn_suppressed', allowed: false, enrollable: false, forkable: false, inheritedWithdrawnCount: Math.max(1, prev.inheritedWithdrawnCount), totalWithdrawnCount: Math.max(1, prev.totalWithdrawnCount), inheritedWithdrawalTriggered: true, suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }))
        suppressed.add(rev.trackId); changed = true
      }
    }
  }
  return results
}

export interface DeriveForkDraftOptions {
  readonly newDraftId: string; readonly newTrackId: string; readonly newSlug: string; readonly newTitle?: string
  readonly newCreatorDisplayName: string; readonly newCreatorHandle: string; readonly ownerWorkspaceRef: string
  readonly privateAuthorNotes?: string | null; readonly updatedAtMs: number
  readonly withdrawalAuthority: CanonicalWithdrawalAuthority; readonly scanOptions?: CreatorTrackStandard20ScanOptions
}

function buildDefaultForkTitle(parentTitle: string): string {
  const suffix = ' (Fork)'
  if (parentTitle.length + suffix.length <= 120) return `${parentTitle}${suffix}`
  let maxBase = 120 - suffix.length
  if (parentTitle.charCodeAt(maxBase - 1) >= 0xD800 && parentTitle.charCodeAt(maxBase - 1) <= 0xDBFF) maxBase--
  return `${parentTitle.slice(0, maxBase).trimEnd()}${suffix}`
}

export function deriveForkedTrackDraft(parentRevisionInput: unknown, options: DeriveForkDraftOptions): CreatorTrackDraft {
  const parent = validatePublishedCreatorTrackRevision(parentRevisionInput, options?.scanOptions)
  const parentRights = evaluateTrackAndForkRights(parent, options?.withdrawalAuthority, options?.scanOptions)
  if (!parentRights.allowed || parentRights.availability !== 'available') {
    throw new LearnInputValidationError(`Cannot fork track "${parent.trackId}" (${parentRights.availability}): ${parentRights.suppressionNotice ?? parentRights.availability}`)
  }
  const nextDepth = (parent.forkLineage?.depth ?? 0) + 1
  if (nextDepth > L.maxForkDepth) throw new LearnInputValidationError(`Fork depth ${nextDepth} exceeds maximum ${L.maxForkDepth}`)
  const nextAncestors = [...(parent.forkLineage?.ancestorTrackIds ?? []), parent.trackId]
  if (nextAncestors.includes(options.newTrackId)) throw new LearnInputValidationError(`Fork cycle detected for "${options.newTrackId}"`)

  const inheritedDeps = parent.sourceDependencies.map(dep => ({ ...dep, canonicalUrl: normalizeCanonicalSourceUrl(dep.canonicalUrl), inheritedFromTrackId: dep.inheritedFromTrackId ?? parent.trackId }))
  const inheritedTextReferenceUrls = collectInheritedTextReferenceUrls(parent)
  const inheritedAttr: CreatorTrackAttributionEntry[] = parent.manifest.attributionChain.map(e => ({ ...e, sourceCanonicalUrls: [...e.sourceCanonicalUrls], inherited: true }))
  if (inheritedAttr.length + 1 > L.maxAttributionEntries) throw new LearnInputValidationError('Attribution chain exceeds maximum length on fork')

  const primary = parent.manifest.sources[0]!
  const forkLineage: CreatorTrackForkLineage = {
    rootTrackId: parent.forkLineage?.rootTrackId ?? parent.trackId, rootRevisionId: parent.forkLineage?.rootRevisionId ?? parent.revisionId,
    rootRevisionNumber: parent.forkLineage?.rootRevisionNumber ?? parent.revisionNumber,
    parentTrackId: parent.trackId, parentRevisionId: parent.revisionId, parentRevisionNumber: parent.revisionNumber,
    ancestorTrackIds: nextAncestors, depth: nextDepth, licenseId: primary.licenseId, licenseVersion: primary.licenseVersion,
    inheritedAttributionChain: inheritedAttr, inheritedSourceDependencies: inheritedDeps, inheritedTextReferenceUrls,
  }
  const selfAttr: CreatorTrackAttributionEntry = {
    entryId: `attr-${options.newTrackId}-r1`, trackId: options.newTrackId, revisionNumber: 1,
    creatorDisplayName: options.newCreatorDisplayName, licenseId: primary.licenseId, licenseVersion: primary.licenseVersion,
    attributionText: `Forked and adapted by ${options.newCreatorDisplayName} from ${parent.manifest.creatorDisplayName}`,
    sourceCanonicalUrls: parent.manifest.sources.flatMap(s => (s.canonicalUrl ? [s.canonicalUrl] : [])), inherited: false,
  }
  const draft: CreatorTrackDraft = {
    status: 'draft', draftId: options.newDraftId, trackId: options.newTrackId, ownerWorkspaceRef: options.ownerWorkspaceRef,
    privateAuthorNotes: options.privateAuthorNotes ?? null, basePublishedRevisionNumber: null, forkLineage, updatedAtMs: options.updatedAtMs,
    manifest: { ...parent.manifest, trackId: options.newTrackId, slug: options.newSlug, title: options.newTitle ?? buildDefaultForkTitle(parent.manifest.title), creatorDisplayName: options.newCreatorDisplayName, creatorHandle: options.newCreatorHandle, attributionChain: [...inheritedAttr, selfAttr] },
  }
  assertCreatorTrackStandard20Clean(draft.manifest, 'Forked creator track manifest', options.scanOptions)
  assertCreatorTrackStandard20Clean(draft.forkLineage, 'Forked creator track lineage', options.scanOptions)
  const parsed = creatorTrackDraftSchema.safeParse(draft)
  if (!parsed.success) throw new LearnInputValidationError(`Invalid forked draft: ${parsed.error.issues[0]?.message ?? 'failed'}`)
  return parsed.data
}

export interface PublishDraftOptions {
  readonly revisionId: string; readonly revisionNumber: number; readonly publishedAtMs: number
  readonly withdrawalAuthority: CanonicalWithdrawalAuthority; readonly parentPublishedRevision?: unknown; readonly scanOptions?: CreatorTrackStandard20ScanOptions
}

export function publishCreatorTrackDraft(draftInput: unknown, options: PublishDraftOptions): PublishedCreatorTrackRevision {
  const parsed = creatorTrackDraftSchema.safeParse(draftInput)
  if (!parsed.success) throw new LearnInputValidationError(`Invalid creator track draft: ${parsed.error.issues[0]?.message ?? 'failed'}`)
  const draft = parsed.data
  assertCreatorTrackStandard20Clean(draft.manifest, 'Draft manifest before publication', options?.scanOptions)
  if (draft.forkLineage) assertCreatorTrackStandard20Clean(draft.forkLineage, 'Draft fork lineage before publication', options?.scanOptions)
  const rights = verifyCreatorTrackSourceRights(draft.manifest)
  if (!rights.t0Eligible) throw new LearnInputValidationError(`Draft cannot publish to T0: ${rights.reasons.join('; ')}`)
  let manifest = draft.manifest; let validatedParent: PublishedCreatorTrackRevision | null = null
  if (draft.forkLineage) {
    if (options.parentPublishedRevision === undefined || options.parentPublishedRevision === null) throw new LearnInputValidationError('Fork publication requires authoritative parentPublishedRevision')
    const parent = validatePublishedCreatorTrackRevision(options.parentPublishedRevision, options?.scanOptions); validatedParent = parent
    const lin = draft.forkLineage; const pLin = parent.forkLineage; const parentPrimary = parent.manifest.sources[0]!
    const expRootTrack = pLin?.rootTrackId ?? parent.trackId; const expRootRevId = pLin?.rootRevisionId ?? parent.revisionId; const expRootRevNum = pLin?.rootRevisionNumber ?? parent.revisionNumber
    const expDepth = (pLin?.depth ?? 0) + 1; const expAncestors = [...(pLin?.ancestorTrackIds ?? []), parent.trackId]
    if (lin.parentTrackId !== parent.trackId || lin.parentRevisionId !== parent.revisionId || lin.parentRevisionNumber !== parent.revisionNumber) throw new LearnInputValidationError('Fork lineage parentTrackId/parentRevisionId/parentRevisionNumber mismatch against authoritative parentPublishedRevision')
    if (lin.rootTrackId !== expRootTrack || lin.rootRevisionId !== expRootRevId || lin.rootRevisionNumber !== expRootRevNum) throw new LearnInputValidationError('Fork lineage rootTrackId/rootRevisionId/rootRevisionNumber mismatch against authoritative parentPublishedRevision')
    if (expDepth > L.maxForkDepth || lin.depth !== expDepth || lin.ancestorTrackIds.length !== expAncestors.length || lin.ancestorTrackIds.some((id, i) => id !== expAncestors[i])) throw new LearnInputValidationError('Fork lineage depth or ancestorTrackIds mismatch against authoritative parentPublishedRevision')
    if (lin.licenseId !== parentPrimary.licenseId || lin.licenseVersion !== parentPrimary.licenseVersion) throw new LearnInputValidationError('Fork lineage licenseId/licenseVersion mismatch against authoritative parentPublishedRevision primary source')
    const expectedInheritedTextUrls = collectInheritedTextReferenceUrls(parent); const draftInheritedTextUrls = new Set(lin.inheritedTextReferenceUrls.map(u => normalizeCanonicalSourceUrl(u).toLowerCase()))
    for (const expUrl of expectedInheritedTextUrls) if (!draftInheritedTextUrls.has(expUrl.toLowerCase())) throw new LearnInputValidationError(`Fork draft dropped inherited instructional text URL "${expUrl}" from parent revision`)
    if (draftInheritedTextUrls.size !== expectedInheritedTextUrls.length) throw new LearnInputValidationError('Fork draft inheritedTextReferenceUrls mismatch against authoritative parentPublishedRevision')
    if (parent.sourceDependencies.length > 0 && lin.inheritedSourceDependencies.length === 0) throw new LearnInputValidationError('Fork draft cannot omit inheritedSourceDependencies when parent revision has sourceDependencies')
    const draftInheritedDeps = new Map<string, CreatorTrackSourceDependency>()
    for (const dep of lin.inheritedSourceDependencies) { const k = normalizeCanonicalSourceUrl(dep.canonicalUrl).toLowerCase(); if (draftInheritedDeps.has(k)) throw new LearnInputValidationError(`Duplicate inheritedSourceDependency "${dep.canonicalUrl}" in fork draft`); draftInheritedDeps.set(k, dep) }
    for (const parentDep of parent.sourceDependencies) {
      const normUrl = normalizeCanonicalSourceUrl(parentDep.canonicalUrl); const actual = draftInheritedDeps.get(normUrl.toLowerCase())
      if (!actual) throw new LearnInputValidationError(`Fork draft dropped inherited source dependency "${normUrl}" from parent revision`)
      const expectedDep: CreatorTrackSourceDependency = { ...parentDep, canonicalUrl: normUrl, inheritedFromTrackId: parentDep.inheritedFromTrackId ?? parent.trackId }
      if (canonicalizeCreatorTrackJson({ ...actual, canonicalUrl: normalizeCanonicalSourceUrl(actual.canonicalUrl) }) !== canonicalizeCreatorTrackJson(expectedDep)) throw new LearnInputValidationError(`Fork draft altered immutable inherited source dependency "${normUrl}"`)
    }
    for (const s of parent.manifest.sources) if (s.canonicalUrl !== null && !draftInheritedDeps.has(normalizeCanonicalSourceUrl(s.canonicalUrl).toLowerCase())) throw new LearnInputValidationError(`Fork draft dropped parent manifest source dependency "${s.canonicalUrl}"`)
    const expectedInheritedAttr: CreatorTrackAttributionEntry[] = parent.manifest.attributionChain.map(e => ({ ...e, sourceCanonicalUrls: [...e.sourceCanonicalUrls], inherited: true }))
    const draftLinAttrById = new Map(lin.inheritedAttributionChain.map(a => [a.entryId, a]))
    if (lin.inheritedAttributionChain.length !== expectedInheritedAttr.length) throw new LearnInputValidationError('Fork draft inheritedAttributionChain does not match authoritative parentPublishedRevision')
    const existingById = new Map(manifest.attributionChain.map(a => [a.entryId, a])); const missing: CreatorTrackAttributionEntry[] = []
    for (const expected of expectedInheritedAttr) {
      const expectedJson = canonicalizeCreatorTrackJson(expected); const actualLin = draftLinAttrById.get(expected.entryId)
      if (!actualLin || canonicalizeCreatorTrackJson(actualLin) !== expectedJson) throw new LearnInputValidationError(`Fork draft altered or omitted immutable inherited attribution entry "${expected.entryId}"`)
      const existing = existingById.get(expected.entryId)
      if (!existing) missing.push(expected)
      else if (canonicalizeCreatorTrackJson(existing) !== expectedJson) throw new LearnInputValidationError(`Fork mutated immutable inherited attribution entry "${expected.entryId}"`)
    }
    if (missing.length > 0) {
      const combined = [...missing, ...manifest.attributionChain]
      if (combined.length > L.maxAttributionEntries) throw new LearnInputValidationError(`Attribution chain (${combined.length}) exceeds maximum (${L.maxAttributionEntries})`)
      manifest = { ...manifest, attributionChain: combined }
    }
  }
  const directDeps: CreatorTrackSourceDependency[] = manifest.sources.flatMap(s => s.canonicalUrl === null
    ? []
    : [{ canonicalUrl: normalizeCanonicalSourceUrl(s.canonicalUrl), origin: s.origin, licenseId: s.licenseId, licenseVersion: s.licenseVersion, attribution: s.attribution, inheritedFromTrackId: null }])
  const sourceDependencies = mergeSourceDependencies(directDeps, draft.forkLineage?.inheritedSourceDependencies ?? [])
  const canonicalDigest = computeCreatorTrackCanonicalDigest({ schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION, trackId: draft.trackId, revisionNumber: options.revisionNumber, manifest, forkLineage: draft.forkLineage, sourceDependencies })
  const validated = validatePublishedCreatorTrackRevision({
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION, revisionId: options.revisionId, trackId: draft.trackId,
    revisionNumber: options.revisionNumber, status: 'published', publishedAtMs: options.publishedAtMs,
    canonicalDigest, manifest, forkLineage: draft.forkLineage, sourceDependencies, suppressedReason: null,
  }, options?.scanOptions)
  const evalRights = evaluateTrackAndForkRights(validated, options?.withdrawalAuthority, options?.scanOptions)
  const parentRights = validatedParent ? evaluateTrackAndForkRights(validatedParent, options?.withdrawalAuthority, options?.scanOptions) : null
  if (evalRights.availability === 'withdrawal_authority_unavailable' || parentRights?.availability === 'withdrawal_authority_unavailable') throw new LearnInputValidationError('Cannot publish creator track: withdrawal_authority_unavailable (live canonical withdrawal authority is unavailable or incomplete)')
  if (evalRights.availability === 'source_withdrawn_suppressed' || parentRights?.availability === 'source_withdrawn_suppressed') throw new LearnInputValidationError('Cannot publish creator track: one or more direct or inherited sources are canonically withdrawn')
  if (evalRights.availability !== 'available' || (parentRights && parentRights.availability !== 'available')) throw new LearnInputValidationError(`Cannot publish creator track: ${evalRights.availability !== 'available' ? evalRights.availability : parentRights!.availability}`)
  return deepFreeze(validated)
}

// --- Server-Side Public Projection & Commerce-Independent Enrollment Evaluator ---
export interface PublicCreatorTrackForkSummary {
  readonly isFork: boolean; readonly depth: number; readonly rootTrackId: string | null
  readonly parentTrackId: string | null; readonly parentRevisionNumber: number | null
  readonly licenseId: CreatorTrackOriginalLicenseId | null; readonly licenseVersion: string | null
}

export interface PublicCreatorTrackProjection {
  readonly schemaVersion: typeof BUDDS_CREATOR_TRACK_SCHEMA_VERSION
  readonly trackId: string; readonly revisionId: string; readonly revisionNumber: number
  readonly canonicalDigest: string; readonly publishedAtMs: number; readonly availability: CreatorTrackAvailability
  readonly enrollable: boolean; readonly enrollableWithoutBilling: boolean; readonly forkable: boolean
  readonly slug: string; readonly title: string; readonly subtitle: string | null; readonly summary: string | null
  readonly discipline: CreatorTrackDiscipline; readonly language: string
  readonly creatorDisplayName: string | null; readonly creatorHandle: string | null
  readonly tags: readonly string[]; readonly learningOutcomes: readonly string[]
  readonly cadence: CreatorTrackManifest['cadence']; readonly pricing: CreatorTrackPricing
  readonly milestones: readonly CreatorTrackMilestone[]; readonly objectives: readonly CreatorTrackObjective[]
  readonly prerequisiteEdges: readonly CreatorTrackPrerequisiteEdge[]
  readonly instructionalMaterials: readonly CreatorTrackInstructionalMaterial[]
  readonly sources: readonly CreatorTrackSource[]; readonly sourceDependencies: readonly CreatorTrackSourceDependency[]
  readonly attributionChain: readonly CreatorTrackAttributionEntry[]
  readonly forkSummary: PublicCreatorTrackForkSummary | null
  readonly suppressedSourceCount: number; readonly inheritedWithdrawalTriggered: boolean; readonly suppressionNotice: string | null
}

export function projectPublicCreatorTrack(
  revisionInput: unknown,
  options: { readonly withdrawalAuthority: CanonicalWithdrawalAuthority; readonly scanOptions?: CreatorTrackStandard20ScanOptions },
): PublicCreatorTrackProjection {
  const rev = validatePublishedCreatorTrackRevision(revisionInput, options?.scanOptions)
  const rights = evaluateTrackAndForkRights(rev, options?.withdrawalAuthority, options?.scanOptions)
  const m = rev.manifest
  const base = {
    schemaVersion: rev.schemaVersion, trackId: rev.trackId, revisionId: rev.revisionId, revisionNumber: rev.revisionNumber,
    canonicalDigest: rev.canonicalDigest, publishedAtMs: rev.publishedAtMs, slug: m.slug, discipline: m.discipline,
    language: m.language, cadence: { ...m.cadence }, pricing: { ...m.pricing },
  }
  const out: PublicCreatorTrackProjection = rights.availability !== 'available'
    ? {
        ...base, availability: rights.availability, enrollable: false, enrollableWithoutBilling: false, forkable: false,
        title: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE, subtitle: null, summary: null, creatorDisplayName: null, creatorHandle: null,
        tags: [], learningOutcomes: [], milestones: [], objectives: [], prerequisiteEdges: [], instructionalMaterials: [],
        sources: [], sourceDependencies: [], attributionChain: [], forkSummary: null,
        suppressedSourceCount: Math.max(rights.totalWithdrawnCount, rev.status === 'suppressed' ? 1 : 0),
        inheritedWithdrawalTriggered: rights.inheritedWithdrawalTriggered, suppressionNotice: rights.suppressionNotice,
      }
    : {
        ...base, availability: 'available', enrollable: true, enrollableWithoutBilling: m.pricing.model === 'free', forkable: rights.forkable,
        title: m.title, subtitle: m.subtitle, summary: m.summary, creatorDisplayName: m.creatorDisplayName, creatorHandle: m.creatorHandle,
        tags: [...m.tags], learningOutcomes: [...m.learningOutcomes],
        milestones: m.milestones.map(ms => ({ ...ms })),
        objectives: m.objectives.map(obj => ({ ...obj, sourceAliases: [...obj.sourceAliases] })),
        prerequisiteEdges: m.prerequisiteEdges.map(edge => ({ ...edge })),
        instructionalMaterials: m.instructionalMaterials.map(mat => ({ ...mat })),
        sources: m.sources.map(src => (src.origin === 'original_work' ? { ...src, originalWorkAuthorization: { ...src.originalWorkAuthorization } } : { ...src })),
        sourceDependencies: rev.sourceDependencies.map(dep => ({ ...dep })),
        attributionChain: m.attributionChain.map(attr => ({ ...attr, sourceCanonicalUrls: [...attr.sourceCanonicalUrls] })),
        forkSummary: rev.forkLineage
          ? { isFork: true, depth: rev.forkLineage.depth, rootTrackId: rev.forkLineage.rootTrackId, parentTrackId: rev.forkLineage.parentTrackId, parentRevisionNumber: rev.forkLineage.parentRevisionNumber, licenseId: rev.forkLineage.licenseId, licenseVersion: rev.forkLineage.licenseVersion }
          : { isFork: false, depth: 0, rootTrackId: null, parentTrackId: null, parentRevisionNumber: null, licenseId: null, licenseVersion: null },
        suppressedSourceCount: 0, inheritedWithdrawalTriggered: false, suppressionNotice: null,
      }
  assertCreatorTrackStandard20Clean(out, 'Public creator track projection', options?.scanOptions)
  return deepFreeze(out)
}

export interface CreatorTrackEnrollmentInput {
  readonly revision: unknown; readonly nowMs: number; readonly withdrawalAuthority: CanonicalWithdrawalAuthority
  readonly openTrackSchemaEnabled?: boolean; readonly paidCreatorCommerceEnabled?: boolean
  readonly billingServiceAvailable?: boolean; readonly purchaseEntitlement?: unknown; readonly scanOptions?: CreatorTrackStandard20ScanOptions
}
export interface CreatorTrackEnrollmentResult {
  readonly eligible: boolean; readonly reason: CreatorTrackEnrollmentReason; readonly pricingModel: CreatorTrackPricing['model']
  readonly availability: CreatorTrackAvailability; readonly billingRequired: boolean; readonly entitlementId: string | null
}

export function evaluateCreatorTrackEnrollment(input: CreatorTrackEnrollmentInput): CreatorTrackEnrollmentResult {
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) throw new LearnInputValidationError('nowMs must be a non-negative safe integer')
  const rev = validatePublishedCreatorTrackRevision(input.revision, input.scanOptions)
  const pricingModel = rev.manifest.pricing.model; const billingRequired = pricingModel === 'paid'
  const outcome = (eligible: boolean, reason: CreatorTrackEnrollmentReason, availability: CreatorTrackAvailability = 'available', entitlementId: string | null = null): CreatorTrackEnrollmentResult =>
    Object.freeze({ eligible, reason, pricingModel, availability, billingRequired, entitlementId })

  if (!(input.openTrackSchemaEnabled ?? isLearnM5OpenTrackSchemaEnabled())) return outcome(false, 'open_track_schema_disabled')
  const rights = evaluateTrackAndForkRights(rev, input.withdrawalAuthority, input.scanOptions)
  if (rights.availability === 'withdrawal_authority_unavailable') return outcome(false, 'withdrawal_authority_unavailable', 'withdrawal_authority_unavailable')
  if (rights.availability === 'source_withdrawn_suppressed') return outcome(false, 'source_withdrawn_suppressed', 'source_withdrawn_suppressed')
  if (rights.availability !== 'available') return outcome(false, 'rights_unverified_hold', rights.availability)
  if (pricingModel === 'free') return outcome(true, 'eligible_free_public_track')

  if (!(input.paidCreatorCommerceEnabled ?? isLearnM5PaidCreatorCommerceEnabled())) return outcome(false, 'paid_commerce_disabled')
  if (input.billingServiceAvailable === false) return outcome(false, 'billing_unavailable')
  if (input.purchaseEntitlement === null || input.purchaseEntitlement === undefined) return outcome(false, 'purchase_entitlement_required')

  const parsed = creatorTrackPurchaseEntitlementSchema.safeParse(input.purchaseEntitlement)
  if (!parsed.success) return outcome(false, 'purchase_entitlement_required')
  const ent = parsed.data
  if (!ent.serverConfirmed) return outcome(false, 'purchase_not_server_confirmed')
  if (ent.trackId !== rev.trackId) return outcome(false, 'purchase_track_mismatch')
  if (ent.status !== 'active' || ent.refundedAtMs !== null) return outcome(false, 'purchase_refunded_or_revoked')
  if (ent.expiresAtMs !== null && ent.expiresAtMs <= input.nowMs) return outcome(false, 'purchase_expired')
  return outcome(true, 'eligible_paid_entitlement_confirmed', 'available', ent.entitlementId)
}
