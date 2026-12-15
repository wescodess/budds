import { z } from 'zod'
import { LEARN_V2_BLUEPRINT_LIMITS } from './learn-v2-blueprint'
import { LearnInputValidationError } from './learn-v2-errors'

/**
 * Milestone M3-8A — Flagship Commercially-Cleared Public Starter Tracks (`budds.track.v1`)
 * and Strict Manifest / Public Preview Validator.
 *
 * Pure TypeScript + Zod v4 catalog module with ZERO network, Exa, Convex, or Nitro imports.
 *
 * Governing invariants:
 * - Commercial OER lock: closed license union `'CC-BY-4.0' | 'CC0-1.0' | 'Public-Domain'` ONLY
 *   (strictly rejects NC, ND, SA, GFDL, All-Rights-Reserved, and unspecified licenses).
 * - Static seed manifests default to `verificationStatus: 'pending_live_ingestion'` and NEVER
 *   claim `T0` verified mastery authority before live canonical ingestion & `commitVerifiedPublicAccess`.
 * - Exact `shared/learn-v2-blueprint.ts` bounds (`milestones`, `objectives`, `prerequisiteEdges` DAG,
 *   `estimatedMinutes`, `weeklyMinutes`, `minimumDayMinutes`).
 * - Learn Standard `#20` structural isolation: zero assessment items, answer keys, rubrics,
 *   `criterionResults`, `scorerNotes`, `heldOutItem`, or scoring thresholds anywhere in manifests
 *   or public previews (`assertStarterTrackStandard20Clean`).
 * - ADR-0009 provenance discipline: `publicDemonstration` is strictly `disjointFromScoredAssessments: true`,
 *   `awardsMastery: false`, `provenanceTier: 'T1' | 'T2'` (with required `'not source-checked'` label on `T2`).
 * - Immediate withdrawal suppression (`G-01`): `projectPublicStarterTrackPreview(track, withdrawnCanonicalUrls?)`
 *   redacts withdrawn sources and marks the preview `availability: 'source_withdrawn_suppressed'` fail-closed.
 * - Owner Option 1 scope truthfulness: zero references to deferred Void Lab / `sandbox.budds.app` / Tier 3 sandboxes.
 */

export const BUDDS_TRACK_SCHEMA_VERSION = 'budds.track.v1' as const
export const STARTER_TRACK_RIGHTS_POLICY_VERSION = 'budds.oer-commercial-rights.v1' as const
export const STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST = '0000000000000000000000000000000000000000000000000000000000000000' as const

export const STARTER_TRACK_ALLOWED_LICENSE_IDS = Object.freeze([
  'CC-BY-4.0',
  'CC0-1.0',
  'Public-Domain',
] as const)
export type StarterTrackLicenseId = typeof STARTER_TRACK_ALLOWED_LICENSE_IDS[number]

export const STARTER_TRACK_VERIFICATION_STATUSES = Object.freeze([
  'pending_live_ingestion',
  'verified_snapshot',
] as const)
export type StarterTrackVerificationStatus = typeof STARTER_TRACK_VERIFICATION_STATUSES[number]

export const STARTER_TRACK_DISCIPLINES = Object.freeze([
  'computer_science',
  'software_engineering',
  'data_and_math',
  'economics',
  'communication_and_reasoning',
] as const)
export type StarterTrackDiscipline = typeof STARTER_TRACK_DISCIPLINES[number]

export const STARTER_TRACK_OBJECTIVE_DEPTHS = Object.freeze([
  'foundational',
  'working',
  'advanced',
] as const)
export type StarterTrackObjectiveDepth = typeof STARTER_TRACK_OBJECTIVE_DEPTHS[number]

export const STARTER_TRACK_DEMONSTRATION_KINDS = Object.freeze([
  'worked_concept_preview',
  'guided_walkthrough',
  'diagnostic_orientation',
] as const)
export type StarterTrackDemonstrationKind = typeof STARTER_TRACK_DEMONSTRATION_KINDS[number]

export const STARTER_TRACK_DEMONSTRATION_PROVENANCE_TIERS = Object.freeze([
  'T1',
  'T2',
] as const)
export type StarterTrackDemonstrationProvenanceTier = typeof STARTER_TRACK_DEMONSTRATION_PROVENANCE_TIERS[number]

export const STARTER_TRACK_T1_PROVENANCE_LABEL = 'attributed open source (pending live ingestion)' as const
export const STARTER_TRACK_T2_PROVENANCE_LABEL = 'not source-checked' as const

export const STARTER_TRACK_PREVIEW_AVAILABILITIES = Object.freeze([
  'available',
  'source_withdrawn_suppressed',
] as const)
export type StarterTrackPreviewAvailability = typeof STARTER_TRACK_PREVIEW_AVAILABILITIES[number]

export const STARTER_TRACK_CADENCE_LIMITS = Object.freeze({
  minimumWeeklyMinutes: 15,
  maximumWeeklyMinutes: 2_400,
  minimumDayMinutesFloor: 15,
  minimumDayMinutesCeiling: 60,
  minimumWeeks: 1,
  maximumWeeks: 52,
  maxObjectScanDepth: 24,
} as const)

export const STARTER_TRACK_BLUEPRINT_LIMITS = LEARN_V2_BLUEPRINT_LIMITS

export const STARTER_TRACK_FLAGSHIP_SLUGS = Object.freeze([
  'cs-foundations',
  'python-programming',
  'sql-data-modeling',
  'web-engineering',
  'principles-of-economics',
  'introductory-statistics',
  'linear-algebra',
  'technical-writing',
  'critical-thinking-logic',
  'distributed-systems-design',
] as const)
export type FlagshipStarterTrackSlug = typeof STARTER_TRACK_FLAGSHIP_SLUGS[number]

// ============================================================================
// Text, Identifier, Digest, License & URL Validation Helpers
// ============================================================================

const STABLE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const SOURCE_ALIAS_RE = /^src-[a-z0-9]+(?:-[a-z0-9]+)*$/u
const SHA256_HEX_RE = /^[a-f0-9]{64}$/u
const ZERO_SHA256_HEX_RE = /^0{64}$/u
const VERIFIED_SNAPSHOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,95}$/u
const ISO_UTC_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/u

function isValidIsoUtcTimestamp(value: string): boolean {
  const match = ISO_UTC_TIMESTAMP_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return false
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
    && date.getUTCSeconds() === second
  )
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

// Prohibited Unicode control (\p{Cc}) and format (\p{Cf}) characters, including bidi overrides
// and zero-width characters, matching shared/learn-v2-blueprint.ts.
const PROHIBITED_CONTROL_OR_FORMAT_RE = /[\p{Cc}\p{Cf}]/u

const IPV4_HOSTNAME_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true
      i++
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true
    }
  }
  return false
}

export function isSafeStarterTrackText(value: string): boolean {
  return !hasUnpairedSurrogate(value) && !PROHIBITED_CONTROL_OR_FORMAT_RE.test(value)
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .refine(isSafeStarterTrackText, 'Text contains prohibited control, format, or unpaired surrogate characters')
    .refine(value => value.trim().length >= min, `Text must contain at least ${min} non-whitespace characters`)
    .refine(value => value.trim().length <= max, `Text must not exceed ${max} characters`)
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
}

export function isNonZeroSha256Hex(digest: string): boolean {
  return SHA256_HEX_RE.test(digest) && !ZERO_SHA256_HEX_RE.test(digest)
}

export function isValidStarterTrackHttpsUrl(rawUrl: string): boolean {
  if (!isSafeStarterTrackText(rawUrl)) return false
  if (rawUrl.length === 0 || rawUrl.length > 512) return false
  if (rawUrl !== rawUrl.trim()) return false
  if (/\s/u.test(rawUrl)) return false
  if (rawUrl.includes('#')) return false
  if (rawUrl.endsWith('?')) return false
  if (!rawUrl.startsWith('https://')) return false

  // Reject any credentials/userinfo syntax in the authority segment before parsing.
  const withoutScheme = rawUrl.slice('https://'.length)
  const authorityEnd = withoutScheme.search(/[/?#]/u)
  const authority = authorityEnd === -1 ? withoutScheme : withoutScheme.slice(0, authorityEnd)
  if (authority.includes('@')) return false

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    return false
  }

  if (parsed.protocol !== 'https:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  if (parsed.hash !== '') return false
  if (rawUrl.includes('?') && parsed.search === '') return false

  const rawHostname = parsed.hostname.toLowerCase()
  if (!rawHostname || rawHostname.endsWith('.')) return false
  const hostname = rawHostname.replace(/\.+$/u, '')
  if (!hostname || !hostname.includes('.')) return false
  if (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || hostname.startsWith('[')
    || IPV4_HOSTNAME_RE.test(hostname)
  ) {
    return false
  }

  return true
}

export function normalizeStarterTrackCanonicalUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    const normalizedPath = parsed.pathname.replace(/\/+$/u, '') || '/'
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}${parsed.search}`
  }
  catch {
    return trimmed.toLowerCase()
  }
}

const CC_BY_4_URLS = new Set([
  'https://creativecommons.org/licenses/by/4.0',
  'https://creativecommons.org/licenses/by/4.0/',
])

const CC0_1_URLS = new Set([
  'https://creativecommons.org/publicdomain/zero/1.0',
  'https://creativecommons.org/publicdomain/zero/1.0/',
])

const PUBLIC_DOMAIN_MARK_URLS = new Set([
  'https://creativecommons.org/publicdomain/mark/1.0',
  'https://creativecommons.org/publicdomain/mark/1.0/',
])

export function isValidLicenseUrlForLicenseId(
  licenseId: StarterTrackLicenseId,
  licenseUrl: string,
): boolean {
  if (!isValidStarterTrackHttpsUrl(licenseUrl)) return false
  const normalized = licenseUrl.toLowerCase()
  if (licenseId === 'CC-BY-4.0') return CC_BY_4_URLS.has(normalized)
  if (licenseId === 'CC0-1.0') return CC0_1_URLS.has(normalized)
  return PUBLIC_DOMAIN_MARK_URLS.has(normalized)
}

// Rejects non-commercial, no-derivatives, share-alike, GFDL, AI/LLM-restricted, or incompatible legacy OER attributions.
const FORBIDDEN_LICENSE_OR_NC_METADATA_PATTERNS: ReadonlyArray<{ readonly label: string, readonly pattern: RegExp }> = [
  { label: 'CC-BY-NC', pattern: /\b(?:cc[\s-]*by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|non[\s-]?commercial)\b/iu },
  { label: 'CC-BY-ND', pattern: /\b(?:cc[\s-]*by[\s-]*nd|by[\s-]*nd|no[\s-]?derivatives)\b/iu },
  { label: 'CC-BY-SA', pattern: /\b(?:cc[\s-]*by[\s-]*sa|by[\s-]*sa|share[\s-]?alike)\b/iu },
  { label: 'GFDL', pattern: /\b(?:gfdl|gnu\s+free\s+documentation\s+license)\b/iu },
  { label: 'All-Rights-Reserved', pattern: /\ball\s+rights\s+reserved\b/iu },
  { label: 'MIT-OCW-NC', pattern: /\bmit\s+ocw\b/iu },
  { label: 'CS50-NC', pattern: /\bcs50[px]?\b/iu },
  { label: 'Think-Python-NC', pattern: /\bthink\s+python\b/iu },
  { label: 'OpenStax-NC-SA-AI-Restricted', pattern: /\bopenstax\b/iu },
  {
    label: 'AI-LLM-Restriction',
    pattern: /\b(?:no[\s-]*ai|no[\s-]*llm|no[\s-]+ai[\s-]+training|not[\s-]+for[\s-]+ai[\s-]+training|ai[\s-]+training[\s-]+prohibited|llm[\s-]+restriction|ai[\s/-]*llm[\s-]+restriction|no[\s-]+generative[\s-]+ai|no[\s-]+llm[\s-]+ingestion|prohibit(?:s|ed)?\s+(?:ai(?:\s+training)?|llm|generative\s+ai))\b/iu,
  },
]

// Canonical publishers whose current licensing imposes NC/SA or AI/LLM ingestion prohibitions
// without prior written commercial permission.
const DISALLOWED_COMMERCIAL_OER_HOST_SUFFIXES: ReadonlyArray<{ readonly label: string, readonly host: string }> = [
  { label: 'OpenStax (CC BY-NC-SA 4.0 + AI/LLM ingestion restriction)', host: 'openstax.org' },
]

function detectDisallowedCommercialOerHost(rawUrl: string): string | null {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/u, '')
    for (const entry of DISALLOWED_COMMERCIAL_OER_HOST_SUFFIXES) {
      if (hostname === entry.host || hostname.endsWith(`.${entry.host}`)) {
        return entry.label
      }
    }
    return null
  }
  catch {
    return null
  }
}

// Owner Option 1 scope truthfulness: deferred M3 Void Lab / Tier 3 sandbox promises are forbidden.
const FORBIDDEN_UNSHIPPED_SCOPE_PATTERNS: ReadonlyArray<{ readonly label: string, readonly pattern: RegExp }> = [
  { label: 'Void Lab', pattern: /\bvoid\s+lab\b/iu },
  { label: 'sandbox.budds.app', pattern: /\bsandbox\.budds\.app\b/iu },
  { label: 'Tier 3 sandboxed', pattern: /\btier\s*3\s+sandbox(?:ed)?\b/iu },
]

function detectForbiddenLicenseContradiction(text: string): string | null {
  const sanitized = text.replace(/\p{Cf}/gu, '')
  for (const entry of FORBIDDEN_LICENSE_OR_NC_METADATA_PATTERNS) {
    if (entry.pattern.test(sanitized)) return entry.label
  }
  return null
}

function detectForbiddenUnshippedScopeText(text: string): string | null {
  const sanitized = text.replace(/\p{Cf}/gu, '')
  for (const entry of FORBIDDEN_UNSHIPPED_SCOPE_PATTERNS) {
    if (entry.pattern.test(sanitized)) return entry.label
  }
  return null
}

// ============================================================================
// Learn Standard #20 Structural Isolation Scanner (`assertStarterTrackStandard20Clean`)
// ============================================================================

function normalizeForbiddenKeyName(key: string): string {
  return key.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()
}

export const STARTER_TRACK_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  'assessmentContract',
  'assessmentItem',
  'assessmentItems',
  'assessmentPrompt',
  'assessmentRubric',
  'assessmentRubricSnapshot',
  'rubric',
  'rubrics',
  'rubricCriteria',
  'rubricSnapshot',
  'criteria',
  'criteriaKeys',
  'criterionResults',
  'criterionWeights',
  'essentialCriterionKeys',
  'passingScorePercent',
  'passThreshold',
  'scoringThreshold',
  'scoringThresholds',
  'weightPercent',
  'allEssentialCriteriaMet',
  'answerKey',
  'answer_key',
  'correctAnswer',
  'correct_answer',
  'expectedAnswer',
  'expected_answer',
  'modelAnswer',
  'model_answer',
  'workedSolution',
  'h4WorkedSolution',
  'solutionKey',
  'gradingCriteria',
  'grading_criteria',
  'gradingGuide',
  'grading_guide',
  'scoringPrompt',
  'scoring_prompt',
  'scoringBinding',
  'scoringSpec',
  'scorerNotes',
  'scorer_notes',
  'heldOutItem',
  'held_out_item',
  'heldOutItems',
  'held_out_items',
  'heldOutPrompt',
  'held_out_prompt',
  'heldOutAssessment',
  'heldOutQuestion',
  'unseenPrompt',
  'internalModelProbabilities',
  'rawFolderSecret',
  'caseAlias',
  'generatorVersion',
  'providerRequestId',
  'providerModel',
  'modelRoutingVersion',
  'teachingExecutionRef',
  'verificationReceipt',
  'remediationManifestJson',
  'bindingManifestJson',
] as const)

const FORBIDDEN_KEY_NORMALIZED_SET: ReadonlySet<string> = new Set(
  STARTER_TRACK_STANDARD_20_FORBIDDEN_KEYS.map(normalizeForbiddenKeyName),
)

// Ordinary English words that remain forbidden as object keys, quoted JSON keys, or `key=value`,
// while allowed as unquoted prose before a colon (e.g., "Filter records by these criteria: ...").
const UNQUOTED_COLON_PROSE_ALLOWLIST: ReadonlySet<string> = new Set(['criteria'])

// Detects forbidden key names embedded inside serialized JSON (including escaped quotes)
// or unquoted `key: value` / `key=value` snippets inside string values.
const EMBEDDED_KEY_TOKEN_RE = /(?:\\*(["'])([A-Za-z_][A-Za-z0-9_-]{2,64})\\*\1|\b([A-Za-z_][A-Za-z0-9_-]{2,64}))\s*([:=])/gu

// Explicit Learn #20 grading/scoring schema identifiers and answer-disclosure prose that must never appear in public track copy.
const FORBIDDEN_SCHEMA_IDENTIFIER_PROSE_RE = /\b(?:rubrics?|assessment[_.:-]?(?:rubric(?:[_.:-]?snapshot)?|contract|items?)|criterion[\s_.:-]?(?:results|weights)|criteria[_.:-]?keys|essential[_.:-]?criterion[_.:-]?keys|passing[\s_.:-]?score[\s_.:-]?percent|(?:grading|scoring|rubric)[\s_.:-]+criteria|scoring[\s_.:-]?(?:thresholds?|binding|spec|prompt)|scorer[\s_.:-]?notes|held[\s_.:-]?out[\s_.:-]?(?:items?|prompts?|questions?|assessments?)|answer[\s_.:-]?keys?|solution[\s_.:-]+keys?|model[\s_.:-]+answers?|(?:the\s+)?correct\s+answers?\s+(?:is|are)|rubric[_.:-]?(?:snapshot|criteria)|h4[_.:-]?worked[_.:-]?solution|weight[_.:-]?percent|all[_.:-]?essential[_.:-]?criteria[_.:-]?met)\b/iu

export interface StarterTrackStandard20Violation {
  readonly path: string
  readonly kind:
    | 'forbidden_key'
    | 'forbidden_json_string_key'
    | 'forbidden_schema_identifier_text'
    | 'circular_reference'
    | 'max_depth_exceeded'
  readonly detail: string
}

export type StarterTrackStandard20ScanResult =
  | { readonly ok: true, readonly violations: readonly [] }
  | { readonly ok: false, readonly violations: readonly StarterTrackStandard20Violation[] }

function extractEmbeddedJsonCandidates(text: string): unknown[] {
  const results: unknown[] = []
  const trimmed = text.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      results.push(JSON.parse(trimmed))
      return results
    }
    catch {
      // Fall through to substring extraction
    }
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      results.push(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)))
    }
    catch {
      // Malformed snippet still inspected by EMBEDDED_KEY_TOKEN_RE
    }
  }
  return results
}

export function scanStarterTrackStandard20(
  payload: unknown,
  options: { readonly maxDepth?: number } = {},
): StarterTrackStandard20ScanResult {
  const maxDepth = options.maxDepth ?? STARTER_TRACK_CADENCE_LIMITS.maxObjectScanDepth
  const violations: StarterTrackStandard20Violation[] = []
  const activeAncestors = new WeakSet<object>()

  function scanString(text: string, path: string, depth: number): void {
    if (text.length === 0) return
    // Strip Unicode format characters (\p{Cf}, e.g. zero-width joiners/spaces) before scanning
    // so hidden format code points cannot bypass Learn #20 detection.
    const sanitized = text.replace(/\p{Cf}/gu, '')
    if (sanitized.length === 0) return

    // 1. Scan for quoted/escaped/unquoted key[:=] tokens matching forbidden keys.
    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    while (match !== null) {
      const quotedKey = match[2]
      const unquotedKey = match[3]
      const separator = match[4]
      const candidateKey = quotedKey ?? unquotedKey
      const normalized = candidateKey ? normalizeForbiddenKeyName(candidateKey) : ''
      const skipUnquotedProse = !quotedKey && separator === ':' && UNQUOTED_COLON_PROSE_ALLOWLIST.has(normalized)
      if (candidateKey && !skipUnquotedProse && FORBIDDEN_KEY_NORMALIZED_SET.has(normalized)) {
        violations.push({
          path,
          kind: 'forbidden_json_string_key',
          detail: `Forbidden Learn #20 key "${candidateKey}" detected in serialized string`,
        })
      }
      match = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    }

    // 2. Scan for explicit Learn #20 schema identifiers in prose.
    const schemaIdMatch = FORBIDDEN_SCHEMA_IDENTIFIER_PROSE_RE.exec(sanitized)
    if (schemaIdMatch) {
      violations.push({
        path,
        kind: 'forbidden_schema_identifier_text',
        detail: `Forbidden Learn #20 schema identifier "${schemaIdMatch[0]}" detected in string value`,
      })
    }

    // 3. Recursively parse and inspect embedded JSON objects/arrays inside string values.
    // Always recurse with depth + 1 (including at depth === maxDepth) so walk() fails closed
    // with max_depth_exceeded rather than silently skipping embedded JSON at the depth boundary.
    if (sanitized.includes('{') || sanitized.includes('[')) {
      for (const parsed of extractEmbeddedJsonCandidates(sanitized)) {
        if (parsed !== null && typeof parsed === 'object') {
          walk(parsed, `${path}<json>`, depth + 1)
        }
      }
    }
  }

  function walk(value: unknown, path: string, depth: number): void {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      scanString(value, path, depth)
      return
    }
    if (typeof value !== 'object') return

    if (depth > maxDepth) {
      violations.push({
        path,
        kind: 'max_depth_exceeded',
        detail: `Payload nesting exceeded max scan depth (${maxDepth})`,
      })
      return
    }

    if (activeAncestors.has(value)) {
      violations.push({
        path,
        kind: 'circular_reference',
        detail: 'Circular object reference rejected fail-closed during Learn #20 scan',
      })
      return
    }

    activeAncestors.add(value)
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          walk(value[i], `${path}[${i}]`, depth + 1)
        }
        return
      }

      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = `${path}.${key}`
        if (FORBIDDEN_KEY_NORMALIZED_SET.has(normalizeForbiddenKeyName(key))) {
          violations.push({
            path: nextPath,
            kind: 'forbidden_key',
            detail: `Forbidden Learn #20 key "${key}" detected`,
          })
        }
        walk(entry, nextPath, depth + 1)
      }
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  walk(payload, '$', 0)

  if (violations.length > 0) {
    return { ok: false, violations }
  }
  return { ok: true, violations: [] }
}

export function assertStarterTrackStandard20Clean(
  payload: unknown,
  label = 'Starter track payload',
): void {
  const result = scanStarterTrackStandard20(payload)
  if (!result.ok) {
    const first = result.violations[0]!
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`,
    )
  }
}

// ============================================================================
// Strict Zod v4 Schemas (`budds.track.v1`)
// ============================================================================

const httpsUrlSchema = z
  .string()
  .refine(isValidStarterTrackHttpsUrl, 'URL must be a valid public HTTPS URL without credentials or fragments')

const stableKeySchema = z
  .string()
  .min(2)
  .max(64)
  .regex(STABLE_SLUG_RE, 'Key must be a stable lowercase kebab-case identifier')

const sourceAliasSchema = z
  .string()
  .min(5)
  .max(64)
  .regex(SOURCE_ALIAS_RE, 'sourceAlias must match src-<lowercase-kebab> format')

export const starterTrackLicenseIdSchema = z.enum(STARTER_TRACK_ALLOWED_LICENSE_IDS)
export const starterTrackVerificationStatusSchema = z.enum(STARTER_TRACK_VERIFICATION_STATUSES)

export const starterTrackSourceSchema = z.object({
  sourceAlias: sourceAliasSchema,
  title: safeTextSchema(2, 200),
  creator: safeTextSchema(2, 240),
  publisher: safeTextSchema(2, 160),
  edition: safeTextSchema(1, 80),
  canonicalUrl: httpsUrlSchema,
  publicLocator: safeTextSchema(2, 240),
  licenseId: starterTrackLicenseIdSchema,
  licenseUrl: httpsUrlSchema,
  attribution: safeTextSchema(8, 400),
  copyrightNotice: safeTextSchema(4, 300),
  modificationNotice: safeTextSchema(8, 300),
  licenseEvidenceDigest: z.string().regex(SHA256_HEX_RE, 'licenseEvidenceDigest must be a 64-character lowercase SHA-256 hex string'),
  rightsPolicyVersion: z.literal(STARTER_TRACK_RIGHTS_POLICY_VERSION),
  verificationStatus: starterTrackVerificationStatusSchema,
  snapshotContentDigest: z.string().regex(SHA256_HEX_RE, 'snapshotContentDigest must be a 64-character lowercase SHA-256 hex string').optional(),
  verifiedSnapshotId: z.string().regex(VERIFIED_SNAPSHOT_ID_RE, 'verifiedSnapshotId must be a safe 6..96 character snapshot identifier').optional(),
  verifiedAt: z.string().refine(isValidIsoUtcTimestamp, 'verifiedAt must be a valid strict ISO-8601 UTC timestamp').optional(),
}).strict().superRefine((source, ctx) => {
  if (!isValidLicenseUrlForLicenseId(source.licenseId, source.licenseUrl)) {
    ctx.addIssue({
      code: 'custom',
      path: ['licenseUrl'],
      message: `licenseUrl does not match canonical legal URL for ${source.licenseId}`,
    })
  }

  const disallowedHost = detectDisallowedCommercialOerHost(source.canonicalUrl)
  if (disallowedHost) {
    ctx.addIssue({
      code: 'custom',
      path: ['canonicalUrl'],
      message: `canonicalUrl references a disallowed OER host without written commercial clearance (${disallowedHost})`,
    })
  }

  for (const field of ['title', 'creator', 'publisher', 'edition', 'publicLocator', 'attribution', 'copyrightNotice', 'modificationNotice'] as const) {
    const contradiction = detectForbiddenLicenseContradiction(source[field])
    if (contradiction) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `Source metadata references non-commercial or disallowed license/source marker (${contradiction})`,
      })
    }
  }

  if (source.verificationStatus === 'verified_snapshot') {
    if (!isNonZeroSha256Hex(source.licenseEvidenceDigest)) {
      ctx.addIssue({
        code: 'custom',
        path: ['licenseEvidenceDigest'],
        message: 'verified_snapshot requires a non-zero SHA-256 licenseEvidenceDigest',
      })
    }
    if (!source.snapshotContentDigest || !isNonZeroSha256Hex(source.snapshotContentDigest)) {
      ctx.addIssue({
        code: 'custom',
        path: ['snapshotContentDigest'],
        message: 'verified_snapshot requires a non-zero SHA-256 snapshotContentDigest',
      })
    }
    if (!source.verifiedSnapshotId) {
      ctx.addIssue({
        code: 'custom',
        path: ['verifiedSnapshotId'],
        message: 'verified_snapshot requires verifiedSnapshotId pin',
      })
    }
    if (!source.verifiedAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['verifiedAt'],
        message: 'verified_snapshot requires verifiedAt UTC timestamp',
      })
    }
  }
  else {
    // pending_live_ingestion MUST keep the zero placeholder digest and MUST NOT carry verified snapshot pin metadata.
    if (source.licenseEvidenceDigest !== STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST) {
      ctx.addIssue({
        code: 'custom',
        path: ['licenseEvidenceDigest'],
        message: 'pending_live_ingestion source must use the zero placeholder licenseEvidenceDigest',
      })
    }
    if (source.snapshotContentDigest !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['snapshotContentDigest'],
        message: 'pending_live_ingestion source must not include snapshotContentDigest',
      })
    }
    if (source.verifiedSnapshotId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['verifiedSnapshotId'],
        message: 'pending_live_ingestion source must not include verifiedSnapshotId',
      })
    }
    if (source.verifiedAt !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['verifiedAt'],
        message: 'pending_live_ingestion source must not include verifiedAt',
      })
    }
  }
})

export type StarterTrackSource = z.infer<typeof starterTrackSourceSchema>

export const starterTrackMilestoneSchema = z.object({
  key: stableKeySchema,
  order: z.number().int().min(0).max(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones - 1),
  title: safeTextSchema(3, 200),
  description: safeTextSchema(10, 500),
}).strict()

export type StarterTrackMilestone = z.infer<typeof starterTrackMilestoneSchema>

export const starterTrackObjectiveSchema = z.object({
  key: stableKeySchema,
  milestoneKey: stableKeySchema,
  order: z.number().int().min(0).max(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives - 1),
  title: safeTextSchema(3, 200),
  capability: safeTextSchema(10, 500),
  estimatedMinutes: z
    .number()
    .int()
    .min(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectiveMinutes)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveMinutes),
  depth: z.enum(STARTER_TRACK_OBJECTIVE_DEPTHS),
  sourceAliases: z
    .array(sourceAliasSchema)
    .min(1)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective),
}).strict()

export type StarterTrackObjective = z.infer<typeof starterTrackObjectiveSchema>

export const starterTrackPrerequisiteEdgeSchema = z.object({
  fromObjectiveKey: stableKeySchema,
  toObjectiveKey: stableKeySchema,
}).strict().superRefine((edge, ctx) => {
  if (edge.fromObjectiveKey === edge.toObjectiveKey) {
    ctx.addIssue({
      code: 'custom',
      path: ['toObjectiveKey'],
      message: 'Prerequisite edge cannot create a self-loop',
    })
  }
})

export type StarterTrackPrerequisiteEdge = z.infer<typeof starterTrackPrerequisiteEdgeSchema>

export const starterTrackPublicDemonstrationSchema = z.object({
  title: safeTextSchema(4, 160),
  kind: z.enum(STARTER_TRACK_DEMONSTRATION_KINDS),
  prompt: safeTextSchema(16, 600),
  guidedPreviewNote: safeTextSchema(16, 600),
  provenanceTier: z.enum(STARTER_TRACK_DEMONSTRATION_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120),
  disjointFromScoredAssessments: z.literal(true),
  awardsMastery: z.literal(false),
}).strict().superRefine((demo, ctx) => {
  if (demo.provenanceTier === 'T2' && demo.provenanceLabel !== STARTER_TRACK_T2_PROVENANCE_LABEL) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `T2 publicDemonstration must carry the exact ADR-0009 label "${STARTER_TRACK_T2_PROVENANCE_LABEL}"`,
    })
  }
  if (demo.provenanceTier === 'T1' && demo.provenanceLabel !== STARTER_TRACK_T1_PROVENANCE_LABEL) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `T1 publicDemonstration must carry the exact label "${STARTER_TRACK_T1_PROVENANCE_LABEL}"`,
    })
  }
})

export type StarterTrackPublicDemonstration = z.infer<typeof starterTrackPublicDemonstrationSchema>

function collectAllStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectAllStrings(item, out)
    return
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    collectAllStrings(entry, out)
  }
}

function hasPrerequisiteCycle(
  objectiveKeys: readonly string[],
  edges: readonly StarterTrackPrerequisiteEdge[],
): boolean {
  const adjacency = new Map<string, string[]>()
  for (const key of objectiveKeys) adjacency.set(key, [])
  for (const edge of edges) {
    adjacency.get(edge.fromObjectiveKey)?.push(edge.toObjectiveKey)
  }

  const state = new Map<string, 0 | 1 | 2>() // 0=unvisited, 1=visiting, 2=visited
  const visit = (node: string): boolean => {
    const current = state.get(node) ?? 0
    if (current === 1) return true
    if (current === 2) return false
    state.set(node, 1)
    for (const neighbor of adjacency.get(node) ?? []) {
      if (visit(neighbor)) return true
    }
    state.set(node, 2)
    return false
  }

  for (const key of objectiveKeys) {
    if (visit(key)) return true
  }
  return false
}

export const starterTrackManifestSchema = z.object({
  schemaVersion: z.literal(BUDDS_TRACK_SCHEMA_VERSION),
  slug: stableKeySchema,
  catalogOrder: z.number().int().min(1).max(100),
  title: safeTextSchema(3, 120),
  subtitle: safeTextSchema(8, 220),
  discipline: z.enum(STARTER_TRACK_DISCIPLINES),
  summary: safeTextSchema(20, 600),
  learningOutcomes: z.array(safeTextSchema(8, 220)).min(3).max(8),
  estimatedWeeks: z
    .number()
    .int()
    .min(STARTER_TRACK_CADENCE_LIMITS.minimumWeeks)
    .max(STARTER_TRACK_CADENCE_LIMITS.maximumWeeks),
  weeklyMinutes: z
    .number()
    .int()
    .min(STARTER_TRACK_CADENCE_LIMITS.minimumWeeklyMinutes)
    .max(STARTER_TRACK_CADENCE_LIMITS.maximumWeeklyMinutes),
  minimumDayMinutes: z
    .number()
    .int()
    .min(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesFloor)
    .max(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesCeiling),
  sources: z
    .array(starterTrackSourceSchema)
    .min(1)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources),
  milestones: z
    .array(starterTrackMilestoneSchema)
    .min(LEARN_V2_BLUEPRINT_LIMITS.minimumMilestones)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones),
  objectives: z
    .array(starterTrackObjectiveSchema)
    .min(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectives)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives),
  prerequisiteEdges: z
    .array(starterTrackPrerequisiteEdgeSchema)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges),
  publicDemonstration: starterTrackPublicDemonstrationSchema,
}).strict().superRefine((track, ctx) => {
  // 1. Cadence consistency
  if (track.weeklyMinutes < track.minimumDayMinutes) {
    ctx.addIssue({
      code: 'custom',
      path: ['weeklyMinutes'],
      message: 'weeklyMinutes must be greater than or equal to minimumDayMinutes',
    })
  }

  // 2. Source uniqueness (aliases & normalized canonical URLs)
  const sourceAliases = new Set<string>()
  const canonicalUrls = new Set<string>()
  for (let i = 0; i < track.sources.length; i++) {
    const source = track.sources[i]!
    if (sourceAliases.has(source.sourceAlias)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sources', i, 'sourceAlias'],
        message: `Duplicate sourceAlias "${source.sourceAlias}"`,
      })
    }
    sourceAliases.add(source.sourceAlias)

    const normalizedUrl = normalizeStarterTrackCanonicalUrl(source.canonicalUrl)
    if (canonicalUrls.has(normalizedUrl)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sources', i, 'canonicalUrl'],
        message: `Duplicate canonicalUrl "${source.canonicalUrl}"`,
      })
    }
    canonicalUrls.add(normalizedUrl)
  }

  // 3. Milestone uniqueness & contiguous 0..M-1 ordering
  const milestoneKeys = new Set<string>()
  const milestoneOrders = new Set<number>()
  for (let i = 0; i < track.milestones.length; i++) {
    const milestone = track.milestones[i]!
    if (milestoneKeys.has(milestone.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['milestones', i, 'key'],
        message: `Duplicate milestone key "${milestone.key}"`,
      })
    }
    milestoneKeys.add(milestone.key)
    milestoneOrders.add(milestone.order)
  }
  for (let expected = 0; expected < track.milestones.length; expected++) {
    if (!milestoneOrders.has(expected)) {
      ctx.addIssue({
        code: 'custom',
        path: ['milestones'],
        message: 'Milestone orders must be unique and contiguous from zero',
      })
      break
    }
  }

  // 4. Objective uniqueness, contiguous 0..N-1 ordering, milestone & source link integrity
  const objectiveKeys = new Set<string>()
  const objectiveOrders = new Set<number>()
  const referencedMilestones = new Set<string>()
  const referencedSources = new Set<string>()
  let totalSourceLinks = 0

  for (let i = 0; i < track.objectives.length; i++) {
    const objective = track.objectives[i]!
    if (objectiveKeys.has(objective.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['objectives', i, 'key'],
        message: `Duplicate objective key "${objective.key}"`,
      })
    }
    objectiveKeys.add(objective.key)
    objectiveOrders.add(objective.order)

    if (!milestoneKeys.has(objective.milestoneKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['objectives', i, 'milestoneKey'],
        message: `Objective "${objective.key}" references unknown milestone "${objective.milestoneKey}"`,
      })
    }
    else {
      referencedMilestones.add(objective.milestoneKey)
    }

    const seenAliasesInObjective = new Set<string>()
    for (let j = 0; j < objective.sourceAliases.length; j++) {
      const alias = objective.sourceAliases[j]!
      if (seenAliasesInObjective.has(alias)) {
        ctx.addIssue({
          code: 'custom',
          path: ['objectives', i, 'sourceAliases', j],
          message: `Objective "${objective.key}" lists duplicate sourceAlias "${alias}"`,
        })
      }
      seenAliasesInObjective.add(alias)
      if (!sourceAliases.has(alias)) {
        ctx.addIssue({
          code: 'custom',
          path: ['objectives', i, 'sourceAliases', j],
          message: `Objective "${objective.key}" references undeclared sourceAlias "${alias}"`,
        })
      }
      else {
        referencedSources.add(alias)
      }
    }
    totalSourceLinks += objective.sourceAliases.length
  }

  for (let expected = 0; expected < track.objectives.length; expected++) {
    if (!objectiveOrders.has(expected)) {
      ctx.addIssue({
        code: 'custom',
        path: ['objectives'],
        message: 'Objective orders must be unique and contiguous from zero',
      })
      break
    }
  }

  for (let i = 0; i < track.milestones.length; i++) {
    const milestone = track.milestones[i]!
    if (!referencedMilestones.has(milestone.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['milestones', i, 'key'],
        message: `Milestone "${milestone.key}" must contain at least one objective`,
      })
    }
  }

  for (let i = 0; i < track.sources.length; i++) {
    const source = track.sources[i]!
    if (!referencedSources.has(source.sourceAlias)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sources', i, 'sourceAlias'],
        message: `Declared source "${source.sourceAlias}" is not referenced by any objective`,
      })
    }
  }

  if (totalSourceLinks > LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveSourceLinks) {
    ctx.addIssue({
      code: 'custom',
      path: ['objectives'],
      message: `Total objective-source links (${totalSourceLinks}) exceed maximum ${LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveSourceLinks}`,
    })
  }

  // 5. Prerequisite edge integrity (zero dangling refs, zero duplicates, strict DAG)
  const edgeKeys = new Set<string>()
  for (let i = 0; i < track.prerequisiteEdges.length; i++) {
    const edge = track.prerequisiteEdges[i]!
    if (!objectiveKeys.has(edge.fromObjectiveKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['prerequisiteEdges', i, 'fromObjectiveKey'],
        message: `Prerequisite edge references unknown objective "${edge.fromObjectiveKey}"`,
      })
    }
    if (!objectiveKeys.has(edge.toObjectiveKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['prerequisiteEdges', i, 'toObjectiveKey'],
        message: `Prerequisite edge references unknown objective "${edge.toObjectiveKey}"`,
      })
    }
    const edgeId = `${edge.fromObjectiveKey}->${edge.toObjectiveKey}`
    if (edgeKeys.has(edgeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['prerequisiteEdges', i],
        message: `Duplicate prerequisite edge "${edgeId}"`,
      })
    }
    edgeKeys.add(edgeId)
  }

  if (hasPrerequisiteCycle([...objectiveKeys], track.prerequisiteEdges)) {
    ctx.addIssue({
      code: 'custom',
      path: ['prerequisiteEdges'],
      message: 'Prerequisite edges must form a valid acyclic DAG (cycle detected)',
    })
  }

  // 6. Track-level commercial license contradiction check on title, subtitle, and summary
  for (const field of ['title', 'subtitle', 'summary'] as const) {
    const contradiction = detectForbiddenLicenseContradiction(track[field])
    if (contradiction) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `Track metadata references non-commercial or disallowed license/source marker (${contradiction})`,
      })
    }
  }

  // 7. Owner Option 1 scope truthfulness across all strings in manifest
  const allStrings: string[] = []
  collectAllStrings(track, allStrings)
  for (const text of allStrings) {
    const forbiddenScope = detectForbiddenUnshippedScopeText(text)
    if (forbiddenScope) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: `Manifest contains deferred/unshipped M3 scope copy (${forbiddenScope})`,
      })
      break
    }
  }

  // 8. Learn Standard #20 isolation check across validated manifest
  const s20 = scanStarterTrackStandard20(track)
  if (!s20.ok) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `Learn Standard #20 violation at ${s20.violations[0]!.path}: ${s20.violations[0]!.detail}`,
    })
  }
})

export type StarterTrackManifest = z.infer<typeof starterTrackManifestSchema>

/**
 * Validates any candidate `budds.track.v1` starter track manifest fail-closed.
 */
export function validateStarterTrackManifest(input: unknown): StarterTrackManifest {
  assertStarterTrackStandard20Clean(input, 'Starter track manifest')
  const parsed = starterTrackManifestSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid starter track manifest: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertStarterTrackStandard20Clean(parsed.data, 'Validated starter track manifest')
  return parsed.data
}

// ============================================================================
// Public Preview Allowlist DTO & Fail-Closed Withdrawal Projection
// ============================================================================

export const publicStarterTrackSourceBadgeSchema = z.object({
  sourceAlias: sourceAliasSchema,
  title: safeTextSchema(2, 200),
  creator: safeTextSchema(2, 240),
  publisher: safeTextSchema(2, 160),
  edition: safeTextSchema(1, 80),
  canonicalUrl: httpsUrlSchema,
  publicLocator: safeTextSchema(2, 240),
  licenseId: starterTrackLicenseIdSchema,
  licenseUrl: httpsUrlSchema,
  attribution: safeTextSchema(8, 400),
  copyrightNotice: safeTextSchema(4, 300),
  modificationNotice: safeTextSchema(8, 300),
  verificationStatus: starterTrackVerificationStatusSchema,
}).strict()

export type PublicStarterTrackSourceBadge = z.infer<typeof publicStarterTrackSourceBadgeSchema>

export const publicStarterTrackSyllabusObjectiveSchema = z.object({
  key: stableKeySchema,
  order: z.number().int().min(0).max(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives - 1),
  title: safeTextSchema(3, 200),
  capability: safeTextSchema(10, 500),
  estimatedMinutes: z
    .number()
    .int()
    .min(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectiveMinutes)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveMinutes),
  depth: z.enum(STARTER_TRACK_OBJECTIVE_DEPTHS),
  sourceAliases: z.array(sourceAliasSchema).max(LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective),
  evidenceStatus: z.enum([
    'pending_live_ingestion',
    'verified_snapshot',
    'source_withdrawn_suppressed',
  ]),
}).strict()

export const publicStarterTrackSyllabusMilestoneSchema = z.object({
  key: stableKeySchema,
  order: z.number().int().min(0).max(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones - 1),
  title: safeTextSchema(3, 200),
  description: safeTextSchema(10, 500),
  objectives: z.array(publicStarterTrackSyllabusObjectiveSchema).min(1),
}).strict()

export const publicStarterTrackPreviewSchema = z.object({
  schemaVersion: z.literal(BUDDS_TRACK_SCHEMA_VERSION),
  slug: stableKeySchema,
  catalogOrder: z.number().int().min(1).max(100),
  title: safeTextSchema(3, 120),
  subtitle: safeTextSchema(8, 220),
  discipline: z.enum(STARTER_TRACK_DISCIPLINES),
  summary: safeTextSchema(20, 600),
  learningOutcomes: z.array(safeTextSchema(8, 220)).min(3).max(8),
  availability: z.enum(STARTER_TRACK_PREVIEW_AVAILABILITIES),
  enrollmentAllowed: z.boolean(),
  masteryAuthorityReady: z.boolean(),
  withdrawnSourceCount: z.number().int().min(0),
  suppressionNotice: safeTextSchema(10, 300).nullable(),
  cadence: z.object({
    estimatedWeeks: z
      .number()
      .int()
      .min(STARTER_TRACK_CADENCE_LIMITS.minimumWeeks)
      .max(STARTER_TRACK_CADENCE_LIMITS.maximumWeeks),
    weeklyMinutes: z
      .number()
      .int()
      .min(STARTER_TRACK_CADENCE_LIMITS.minimumWeeklyMinutes)
      .max(STARTER_TRACK_CADENCE_LIMITS.maximumWeeklyMinutes),
    minimumDayMinutes: z
      .number()
      .int()
      .min(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesFloor)
      .max(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesCeiling),
    totalEstimatedMinutes: z.number().int().min(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectiveMinutes),
  }).strict(),
  syllabusOutline: z
    .array(publicStarterTrackSyllabusMilestoneSchema)
    .min(LEARN_V2_BLUEPRINT_LIMITS.minimumMilestones)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones),
  prerequisiteEdges: z
    .array(starterTrackPrerequisiteEdgeSchema)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges),
  sourceAttributionBadges: z
    .array(publicStarterTrackSourceBadgeSchema)
    .max(LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources),
  publicDemonstration: starterTrackPublicDemonstrationSchema.nullable(),
}).strict()

export type PublicStarterTrackPreview = z.infer<typeof publicStarterTrackPreviewSchema>

const WITHDRAWN_TRACK_SUPPRESSION_NOTICE = 'One or more open educational sources backing this track have been withdrawn pending rights review. Preview excerpts and enrollment are temporarily suspended.'

/**
 * Projects a validated `budds.track.v1` manifest into its strictly allowlisted,
 * learner-safe `PublicStarterTrackPreview` DTO.
 *
 * Fail-closed canonical withdrawal parity (`G-01`):
 * - If ANY source's `canonicalUrl` appears in `withdrawnCanonicalUrls`, that source is
 *   immediately redacted from `sourceAttributionBadges` and objective `sourceAliases`.
 * - Because every declared source backs required syllabus objectives, any withdrawn source
 *   marks the preview `availability: 'source_withdrawn_suppressed'`, disables enrollment,
 *   sets `masteryAuthorityReady: false`, and suppresses `publicDemonstration` (`null`) so zero
 *   metadata or excerpts tied to a withdrawn source can leak.
 */
export function projectPublicStarterTrackPreview(
  trackInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicStarterTrackPreview {
  const track = validateStarterTrackManifest(trackInput)

  const normalizedWithdrawn = new Set<string>()
  if (withdrawnCanonicalUrls) {
    for (const rawUrl of withdrawnCanonicalUrls) {
      if (typeof rawUrl !== 'string') continue
      const trimmed = rawUrl.trim()
      if (!trimmed) continue
      normalizedWithdrawn.add(normalizeStarterTrackCanonicalUrl(trimmed))
      normalizedWithdrawn.add(trimmed.toLowerCase())
    }
  }

  const withdrawnAliases = new Set<string>()
  const activeSourceByAlias = new Map<string, StarterTrackSource>()
  const sourceAttributionBadges: PublicStarterTrackSourceBadge[] = []

  for (const source of track.sources) {
    const normalized = normalizeStarterTrackCanonicalUrl(source.canonicalUrl)
    const isWithdrawn = normalizedWithdrawn.has(normalized)
      || normalizedWithdrawn.has(source.canonicalUrl.trim().toLowerCase())
    if (isWithdrawn) {
      withdrawnAliases.add(source.sourceAlias)
      continue
    }
    activeSourceByAlias.set(source.sourceAlias, source)
    sourceAttributionBadges.push({
      sourceAlias: source.sourceAlias,
      title: source.title,
      creator: source.creator,
      publisher: source.publisher,
      edition: source.edition,
      canonicalUrl: source.canonicalUrl,
      publicLocator: source.publicLocator,
      licenseId: source.licenseId,
      licenseUrl: source.licenseUrl,
      attribution: source.attribution,
      copyrightNotice: source.copyrightNotice,
      modificationNotice: source.modificationNotice,
      verificationStatus: source.verificationStatus,
    })
  }

  const withdrawnSourceCount = withdrawnAliases.size
  const isSuppressed = withdrawnSourceCount > 0
  const allSourcesVerified = !isSuppressed
    && track.sources.every(source => source.verificationStatus === 'verified_snapshot')

  const objectivesByMilestone = new Map<string, Array<z.infer<typeof publicStarterTrackSyllabusObjectiveSchema>>>()
  let totalEstimatedMinutes = 0

  const sortedObjectives = [...track.objectives].sort((a, b) => a.order - b.order)
  for (const objective of sortedObjectives) {
    totalEstimatedMinutes += objective.estimatedMinutes
    const hasWithdrawnEvidence = objective.sourceAliases.some(alias => withdrawnAliases.has(alias))
    const visibleAliases = objective.sourceAliases.filter(alias => !withdrawnAliases.has(alias))
    let evidenceStatus: 'pending_live_ingestion' | 'verified_snapshot' | 'source_withdrawn_suppressed'
    if (hasWithdrawnEvidence) {
      evidenceStatus = 'source_withdrawn_suppressed'
    }
    else if (visibleAliases.every(alias => activeSourceByAlias.get(alias)?.verificationStatus === 'verified_snapshot')) {
      evidenceStatus = 'verified_snapshot'
    }
    else {
      evidenceStatus = 'pending_live_ingestion'
    }

    const list = objectivesByMilestone.get(objective.milestoneKey) ?? []
    list.push({
      key: objective.key,
      order: objective.order,
      title: objective.title,
      capability: objective.capability,
      estimatedMinutes: objective.estimatedMinutes,
      depth: objective.depth,
      sourceAliases: visibleAliases,
      evidenceStatus,
    })
    objectivesByMilestone.set(objective.milestoneKey, list)
  }

  const syllabusOutline = [...track.milestones]
    .sort((a, b) => a.order - b.order)
    .map(milestone => ({
      key: milestone.key,
      order: milestone.order,
      title: milestone.title,
      description: milestone.description,
      objectives: objectivesByMilestone.get(milestone.key) ?? [],
    }))

  const candidatePreview: PublicStarterTrackPreview = {
    schemaVersion: track.schemaVersion,
    slug: track.slug,
    catalogOrder: track.catalogOrder,
    title: track.title,
    subtitle: track.subtitle,
    discipline: track.discipline,
    summary: track.summary,
    learningOutcomes: [...track.learningOutcomes],
    availability: isSuppressed ? 'source_withdrawn_suppressed' : 'available',
    enrollmentAllowed: !isSuppressed,
    masteryAuthorityReady: allSourcesVerified,
    withdrawnSourceCount,
    suppressionNotice: isSuppressed ? WITHDRAWN_TRACK_SUPPRESSION_NOTICE : null,
    cadence: {
      estimatedWeeks: track.estimatedWeeks,
      weeklyMinutes: track.weeklyMinutes,
      minimumDayMinutes: track.minimumDayMinutes,
      totalEstimatedMinutes,
    },
    syllabusOutline,
    prerequisiteEdges: track.prerequisiteEdges.map(edge => ({
      fromObjectiveKey: edge.fromObjectiveKey,
      toObjectiveKey: edge.toObjectiveKey,
    })),
    sourceAttributionBadges,
    publicDemonstration: isSuppressed
      ? null
      : {
          title: track.publicDemonstration.title,
          kind: track.publicDemonstration.kind,
          prompt: track.publicDemonstration.prompt,
          guidedPreviewNote: track.publicDemonstration.guidedPreviewNote,
          provenanceTier: track.publicDemonstration.provenanceTier,
          provenanceLabel: track.publicDemonstration.provenanceLabel,
          disjointFromScoredAssessments: true,
          awardsMastery: false,
        },
  }

  const parsedPreview = publicStarterTrackPreviewSchema.parse(candidatePreview)
  assertStarterTrackStandard20Clean(parsedPreview, `Public preview for ${track.slug}`)
  return parsedPreview
}

// ============================================================================
// 10 Flagship Commercially-Cleared Public Starter Tracks (`budds.track.v1`)
// ============================================================================

const CC_BY_4_URL = 'https://creativecommons.org/licenses/by/4.0/' as const
const PUBLIC_DOMAIN_MARK_URL = 'https://creativecommons.org/publicdomain/mark/1.0/' as const

const RAW_FLAGSHIP_STARTER_TRACKS: readonly StarterTrackManifest[] = [
  // 1. Computer Science Foundations
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'cs-foundations',
    catalogOrder: 1,
    title: 'Computer Science Foundations',
    subtitle: 'Discrete structures, logic, proof by induction, core data structures, and algorithmic complexity from CC BY 4.0 texts.',
    discipline: 'computer_science',
    summary: 'Build durable computer science mental models by pairing Yuliya Lierler’s Discrete Mathematics in a Nutshell with Paul W. Bible & Lucas Moser’s An Open Guide to Data Structures and Algorithms.',
    learningOutcomes: [
      'Model problems formally using sets, functions, relations, propositional logic, and mathematical induction.',
      'Select arrays, linked structures, hash tables, search trees, and graphs based on operational complexity.',
      'Reason about asymptotic growth, recursion trees, and dynamic programming subproblems rigorously.',
      'Prove loop invariants and partial correctness for foundational iterative and recursive algorithms.',
    ],
    estimatedWeeks: 8,
    weeklyMinutes: 240,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-palni-open-dsa',
        title: 'An Open Guide to Data Structures and Algorithms',
        creator: 'Paul W. Bible and Lucas Moser',
        publisher: 'PALNI Press',
        edition: '1st Edition (2023)',
        canonicalUrl: 'https://pressbooks.palni.org/anopenguidetodatastructuresandalgorithms/',
        publicLocator: 'Chapters 1-12: Algorithms, Big-O Complexity, Recursion, Linked Lists, Stacks/Queues, Hash Tables, Trees, Dynamic Programming, and Graphs',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Paul W. Bible and Lucas Moser, An Open Guide to Data Structures and Algorithms, PALNI Press, CC BY 4.0.',
        copyrightNotice: 'Copyright Paul W. Bible and Lucas Moser (PALNI Press). Licensed under CC BY 4.0.',
        modificationNotice: 'Structured by Budds into milestone objectives and prerequisite edges; full text remains at pressbooks.palni.org pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-uno-discrete-math-cs',
        title: 'Discrete Mathematics in a Nutshell or Theoretical Foundations of Computer Science',
        creator: 'Yuliya Lierler',
        publisher: 'University of Nebraska at Omaha (DigitalCommons@UNO)',
        edition: '1st Edition (2024)',
        canonicalUrl: 'https://digitalcommons.unomaha.edu/compscifacbooks/5/',
        publicLocator: 'Chapters 1-7: Sets, Functions, Sequences, Propositional Logic, Induction, Relations, Graphs, and Program Correctness',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Yuliya Lierler, Discrete Mathematics in a Nutshell or Theoretical Foundations of Computer Science, University of Nebraska at Omaha, CC BY 4.0.',
        copyrightNotice: 'Copyright Yuliya Lierler (University of Nebraska at Omaha). Licensed under CC BY 4.0.',
        modificationNotice: 'Selected discrete structures, logic, induction, and program correctness chapters mapped into Budds objectives; unmodified open textbook pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'representation-and-logic',
        order: 0,
        title: 'Discrete Structures, Sets & Propositional Logic',
        description: 'Connect sets, functions, truth tables, and formal induction to how algorithms specify and preserve state.',
      },
      {
        key: 'algorithms-and-complexity',
        order: 1,
        title: 'Algorithms, Recursion & Asymptotic Growth',
        description: 'Analyze iterative and recursive procedures and compare time and space trade-offs rigorously.',
      },
      {
        key: 'core-data-structures',
        order: 2,
        title: 'Core Data Structures & Graph Models',
        description: 'Choose linear, associative, hierarchical, and graph structures to match real access patterns.',
      },
      {
        key: 'dynamic-programming-and-correctness',
        order: 3,
        title: 'Dynamic Programming & Algorithmic Correctness',
        description: 'Formulate optimal substructure recurrences and verify loop invariants and partial correctness.',
      },
    ],
    objectives: [
      {
        key: 'sets-functions-and-relations',
        milestoneKey: 'representation-and-logic',
        order: 0,
        title: 'Sets, Functions, Sequences & Relations',
        capability: 'Model discrete domains with set operations, injective/bijective mappings, and equivalence relations.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-uno-discrete-math-cs'],
      },
      {
        key: 'sets-and-boolean-logic',
        milestoneKey: 'representation-and-logic',
        order: 1,
        title: 'Propositional Logic, Truth Tables & Induction',
        capability: 'Simplify compound logical expressions using De Morgan laws and construct inductive correctness proofs.',
        estimatedMinutes: 50,
        depth: 'foundational',
        sourceAliases: ['src-uno-discrete-math-cs'],
      },
      {
        key: 'asymptotic-complexity',
        milestoneKey: 'algorithms-and-complexity',
        order: 2,
        title: 'Asymptotic Growth & Big-O Analysis',
        capability: 'Classify search and sorting procedures by worst-case time and auxiliary space complexity.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-palni-open-dsa'],
      },
      {
        key: 'recursion-and-divide-conquer',
        milestoneKey: 'algorithms-and-complexity',
        order: 3,
        title: 'Recursion & Divide-and-Conquer Decomposition',
        capability: 'Verify base cases, inductive progress, and call-stack depth for recursive divide-and-conquer algorithms.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-palni-open-dsa', 'src-uno-discrete-math-cs'],
      },
      {
        key: 'linear-and-hashed-structures',
        milestoneKey: 'core-data-structures',
        order: 4,
        title: 'Arrays, Linked Lists, Stacks, Queues & Hash Tables',
        capability: 'Compare contiguous arrays, linked nodes, and hash tables under lookup, insertion, and collision workloads.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-palni-open-dsa'],
      },
      {
        key: 'trees-and-graph-traversal',
        milestoneKey: 'core-data-structures',
        order: 5,
        title: 'Trees, Graphs & Traversal Strategies',
        capability: 'Model relationships as directed or undirected graphs and trace breadth-first and depth-first traversals.',
        estimatedMinutes: 70,
        depth: 'working',
        sourceAliases: ['src-palni-open-dsa', 'src-uno-discrete-math-cs'],
      },
      {
        key: 'dynamic-programming-and-invariants',
        milestoneKey: 'dynamic-programming-and-correctness',
        order: 6,
        title: 'Dynamic Programming, Optimal Substructure & Loop Invariants',
        capability: 'Eliminate overlapping recursive recomputation with memoization/tabulation and prove loop invariants.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-palni-open-dsa', 'src-uno-discrete-math-cs'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'sets-functions-and-relations', toObjectiveKey: 'sets-and-boolean-logic' },
      { fromObjectiveKey: 'sets-and-boolean-logic', toObjectiveKey: 'asymptotic-complexity' },
      { fromObjectiveKey: 'asymptotic-complexity', toObjectiveKey: 'recursion-and-divide-conquer' },
      { fromObjectiveKey: 'asymptotic-complexity', toObjectiveKey: 'linear-and-hashed-structures' },
      { fromObjectiveKey: 'recursion-and-divide-conquer', toObjectiveKey: 'trees-and-graph-traversal' },
      { fromObjectiveKey: 'linear-and-hashed-structures', toObjectiveKey: 'trees-and-graph-traversal' },
      { fromObjectiveKey: 'recursion-and-divide-conquer', toObjectiveKey: 'dynamic-programming-and-invariants' },
    ],
    publicDemonstration: {
      title: 'Why Hash Tables Outperform Linear Scans at Scale',
      kind: 'worked_concept_preview',
      prompt: 'A directory grows from 500 records to 500,000 records. How does switching from an unsorted array lookup to a well-sized hash table change average lookup work, and what failure mode degrades performance?',
      guidedPreviewNote: 'In a live session, Budds walks through operation-count growth step by step, surfaces collision-chain edge cases via progressive hints, and schedules a delayed check after independent recall.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 2. Python Programming
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'python-programming',
    catalogOrder: 2,
    title: 'Python Programming',
    subtitle: 'Idiomatic Python from expressions and control flow to data structures, functions, classes, and file I/O.',
    discipline: 'computer_science',
    summary: 'Learn to write clear, testable Python programs using Joakim Sundnes’s CC BY 4.0 Introduction to Scientific Programming with Python, moving deliberately from control flow and functions into collections, object design, and structured error handling.',
    learningOutcomes: [
      'Write clean Python functions using explicit parameters, return values, and lexical scope rules.',
      'Choose lists, tuples, dictionaries, and sets appropriately while avoiding aliasing bugs.',
      'Model domain concepts with classes, methods, and composition without tangled global state.',
      'Read, transform, and validate structured text and CSV files with predictable exception handling.',
    ],
    estimatedWeeks: 6,
    weeklyMinutes: 180,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-springer-sundnes-python',
        title: 'Introduction to Scientific Programming with Python',
        creator: 'Joakim Sundnes',
        publisher: 'Springer (Simula SpringerBriefs on Computing)',
        edition: '1st Edition (2020)',
        canonicalUrl: 'https://link.springer.com/book/10.1007/978-3-030-50356-7',
        publicLocator: 'Chapters 1-8: Computing with Formulas, Loops and Lists, Functions and Branching, User Input and Error Handling, Dictionaries and Strings, Files, and Classes',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Joakim Sundnes, Introduction to Scientific Programming with Python, Springer (Simula SpringerBriefs on Computing, 2020), CC BY 4.0.',
        copyrightNotice: 'Copyright Joakim Sundnes (published open access by Springer). Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into Budds study milestones and prerequisite links; canonical text stays unmodified at link.springer.com pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'python-core-syntax',
        order: 0,
        title: 'Values, Expressions & Control Flow',
        description: 'Reason accurately about Python types, truthiness, branching, and deterministic loop invariants.',
      },
      {
        key: 'functions-and-collections',
        order: 1,
        title: 'Functions, Strings & Core Collections',
        description: 'Decompose problems into cohesive functions and manipulate lists, dictionaries, and sets safely.',
      },
      {
        key: 'objects-files-and-testing',
        order: 2,
        title: 'Classes, File I/O & Defensive Debugging',
        description: 'Organize stateful programs with classes, handle runtime exceptions cleanly, and verify edge cases.',
      },
    ],
    objectives: [
      {
        key: 'variables-types-and-expressions',
        milestoneKey: 'python-core-syntax',
        order: 0,
        title: 'Variables, Dynamic Types & Expression Evaluation',
        capability: 'Predict object references, numeric conversions, and operator precedence in Python expressions.',
        estimatedMinutes: 40,
        depth: 'foundational',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'branching-and-loops',
        milestoneKey: 'python-core-syntax',
        order: 1,
        title: 'Conditionals, Loops & Iteration Patterns',
        capability: 'Construct clear if/elif branches and bounded for/while loops without off-by-one defects.',
        estimatedMinutes: 50,
        depth: 'foundational',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'functions-and-scope',
        milestoneKey: 'functions-and-collections',
        order: 2,
        title: 'Functions, Parameters & Variable Scope',
        capability: 'Design modular functions with clean input/output contracts and avoid mutable default traps.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'lists-tuples-and-aliasing',
        milestoneKey: 'functions-and-collections',
        order: 3,
        title: 'Lists, Tuples, Slicing & Mutability',
        capability: 'Distinguish shallow copies from shared list references and use slicing cleanly.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'dictionaries-and-sets',
        milestoneKey: 'functions-and-collections',
        order: 4,
        title: 'Dictionaries, Sets & Frequency Aggregations',
        capability: 'Index, group, and deduplicate records using dictionaries and sets in linear time.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'classes-and-encapsulation',
        milestoneKey: 'objects-files-and-testing',
        order: 5,
        title: 'Classes, Instances & Methods',
        capability: 'Define classes with explicit __init__ invariants and clean string representations.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-springer-sundnes-python'],
      },
      {
        key: 'files-exceptions-and-modules',
        milestoneKey: 'objects-files-and-testing',
        order: 6,
        title: 'File Processing, Exceptions & Modules',
        capability: 'Read and write UTF-8 files using context managers while handling malformed input exceptions explicitly.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-springer-sundnes-python'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'variables-types-and-expressions', toObjectiveKey: 'branching-and-loops' },
      { fromObjectiveKey: 'branching-and-loops', toObjectiveKey: 'functions-and-scope' },
      { fromObjectiveKey: 'functions-and-scope', toObjectiveKey: 'lists-tuples-and-aliasing' },
      { fromObjectiveKey: 'lists-tuples-and-aliasing', toObjectiveKey: 'dictionaries-and-sets' },
      { fromObjectiveKey: 'functions-and-scope', toObjectiveKey: 'classes-and-encapsulation' },
      { fromObjectiveKey: 'dictionaries-and-sets', toObjectiveKey: 'files-exceptions-and-modules' },
    ],
    publicDemonstration: {
      title: 'Spotting Shared List Mutation Inside a Function',
      kind: 'guided_walkthrough',
      prompt: 'When a helper function appends items to a list passed in by a caller versus returning a new list, how does Python object aliasing affect subsequent calls?',
      guidedPreviewNote: 'Budds walks through stack frames and heap object references visually before asking you to predict behavior on a fresh snippet.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 3. SQL & Relational Data Modeling
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'sql-data-modeling',
    catalogOrder: 3,
    title: 'SQL & Relational Data Modeling',
    subtitle: 'Entity-relationship modeling, normalization, relational integrity, joins, aggregations, and transactions.',
    discipline: 'data_and_math',
    summary: 'Master relational database design and SQL querying from BCcampus Database Design 2nd Edition, connecting clean ER schemas and normal forms to expressive, accurate SQL queries.',
    learningOutcomes: [
      'Translate business rules into normalized entity-relationship models with sound primary and foreign keys.',
      'Eliminate update, insertion, and deletion anomalies through 1NF, 2NF, and 3NF decomposition.',
      'Write accurate multi-table joins, grouped aggregations, and filtered subqueries in SQL.',
      'Reason about referential integrity, constraints, and multi-statement transaction guarantees.',
    ],
    estimatedWeeks: 6,
    weeklyMinutes: 180,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-bccampus-database-design-2e',
        title: 'Database Design - 2nd Edition',
        creator: 'Adrienne Watt and Nelson Eng',
        publisher: 'BCcampus Open Education',
        edition: '2nd Edition (2014)',
        canonicalUrl: 'https://opentextbc.ca/dbdesign01/',
        publicLocator: 'Chapters 1-16: Relational Model, ER Modeling, Integrity Rules, Normalization, and SQL DML/DDL',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Adrienne Watt and Nelson Eng, Database Design - 2nd Edition, BCcampus Open Education, CC BY 4.0.',
        copyrightNotice: 'Copyright Adrienne Watt and Nelson Eng (BCcampus). Licensed under CC BY 4.0.',
        modificationNotice: 'Organized by Budds into milestone objectives and prerequisite sequencing; original textbook content stays at BCcampus pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'relational-and-er-modeling',
        order: 0,
        title: 'Relational Theory & Entity-Relationship Design',
        description: 'Model entities, cardinalities, keys, and integrity rules before writing schema DDL.',
      },
      {
        key: 'functional-dependencies-normalization',
        order: 1,
        title: 'Functional Dependencies & Normalization',
        description: 'Identify repeating groups, partial dependencies, and transitive dependencies to build clean schemas.',
      },
      {
        key: 'sql-querying-and-integrity',
        order: 2,
        title: 'SQL Queries, Joins, Aggregations & Transactions',
        description: 'Query relational schemas accurately with joins, grouping, constraints, and safe mutations.',
      },
    ],
    objectives: [
      {
        key: 'relational-model-and-keys',
        milestoneKey: 'relational-and-er-modeling',
        order: 0,
        title: 'Tables, Primary Keys & Foreign Key Constraints',
        capability: 'Identify candidate keys, primary keys, and referential integrity rules across related tables.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
      {
        key: 'er-diagrams-and-cardinality',
        milestoneKey: 'relational-and-er-modeling',
        order: 1,
        title: 'Entity-Relationship Modeling & Many-to-Many Bridges',
        capability: 'Resolve many-to-many relationships into associative join tables with clear cardinality constraints.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
      {
        key: 'functional-dependencies-and-normal-forms',
        milestoneKey: 'functional-dependencies-normalization',
        order: 2,
        title: 'First, Second & Third Normal Forms (1NF-3NF)',
        capability: 'Decompose denormalized tables to eliminate partial and transitive functional dependencies.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
      {
        key: 'sql-filtering-and-joins',
        milestoneKey: 'sql-querying-and-integrity',
        order: 3,
        title: 'SELECT Filtering, NULL Semantics & Multi-Table Joins',
        capability: 'Combine INNER and LEFT JOIN clauses accurately while handling three-valued NULL comparisons.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
      {
        key: 'sql-grouping-and-subqueries',
        milestoneKey: 'sql-querying-and-integrity',
        order: 4,
        title: 'GROUP BY, HAVING & Correlated Subqueries',
        capability: 'Aggregate grouped rows with WHERE vs. HAVING precision and express nested filter subqueries.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
      {
        key: 'ddl-constraints-and-transactions',
        milestoneKey: 'sql-querying-and-integrity',
        order: 5,
        title: 'Schema DDL, Check Constraints & ACID Basics',
        capability: 'Author CREATE TABLE constraints and explain why multi-row updates require atomic transactions.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-bccampus-database-design-2e'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'relational-model-and-keys', toObjectiveKey: 'er-diagrams-and-cardinality' },
      { fromObjectiveKey: 'er-diagrams-and-cardinality', toObjectiveKey: 'functional-dependencies-and-normal-forms' },
      { fromObjectiveKey: 'relational-model-and-keys', toObjectiveKey: 'sql-filtering-and-joins' },
      { fromObjectiveKey: 'sql-filtering-and-joins', toObjectiveKey: 'sql-grouping-and-subqueries' },
      { fromObjectiveKey: 'functional-dependencies-and-normal-forms', toObjectiveKey: 'ddl-constraints-and-transactions' },
    ],
    publicDemonstration: {
      title: 'Why a Filter in WHERE Turns a LEFT JOIN into an INNER JOIN',
      kind: 'worked_concept_preview',
      prompt: 'You join customers to orders with a LEFT JOIN to keep customers who have zero orders, then filter orders.status in the WHERE clause. Why do zero-order customers disappear?',
      guidedPreviewNote: 'This non-scoring preview illustrates how Budds contrasts SQL execution order against ON-clause predicates before you practice on new schemas.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 4. Web Development & HTTP Architecture
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'web-engineering',
    catalogOrder: 4,
    title: 'Web Development & HTTP Architecture',
    subtitle: 'Semantic HTML, modern CSS layout, accessibility, browser performance, and HTTP/TLS transport semantics.',
    discipline: 'software_engineering',
    summary: 'Connect front-end document craft to how browsers and servers speak over HTTP and TLS, pairing web.dev open engineering guides with Computer Networks: A Systems Approach.',
    learningOutcomes: [
      'Author semantic, keyboard-accessible HTML documents with predictable ARIA and form semantics.',
      'Build resilient responsive layouts using CSS box model, Flexbox, and Grid without layout shift.',
      'Trace HTTP request/response lifecycles, status codes, caching headers, and TLS handshakes.',
      'Diagnose rendering bottlenecks across network waterfalls, Core Web Vitals, and asset delivery.',
    ],
    estimatedWeeks: 7,
    weeklyMinutes: 210,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-webdev-learn-platform',
        title: 'web.dev Learn HTML, CSS, Accessibility & Performance',
        creator: 'Google Chrome Developers',
        publisher: 'Google Developers (web.dev)',
        edition: 'Living Open Edition',
        canonicalUrl: 'https://web.dev/learn',
        publicLocator: 'Learn HTML, Learn CSS, Learn Accessibility, and Learn Performance courses',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Google Chrome Developers, web.dev Learn courses (HTML, CSS, Accessibility, Performance), CC BY 4.0.',
        copyrightNotice: 'Copyright Google LLC. Text content licensed under CC BY 4.0.',
        modificationNotice: 'Curated by Budds into milestone objectives and prerequisite edges; full text remains at web.dev pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-systems-approach-networks-http',
        title: 'Computer Networks: A Systems Approach',
        creator: 'Larry Peterson and Bruce Davie',
        publisher: 'Systems Approach',
        edition: 'Open Community Edition (v6+)',
        canonicalUrl: 'https://book.systemsapproach.org/',
        publicLocator: 'Chapters 5, 8, and 9: Transport Protocols, Network Security/TLS, and HTTP Application Protocols',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Larry Peterson and Bruce Davie, Computer Networks: A Systems Approach, Systems Approach, CC BY 4.0.',
        copyrightNotice: 'Copyright Larry Peterson and Bruce Davie. Licensed under CC BY 4.0.',
        modificationNotice: 'Selected HTTP, DNS, TCP, and TLS chapters linked to web architecture milestones by Budds; unmodified open textbook pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'semantic-html-and-a11y',
        order: 0,
        title: 'Semantic HTML & Accessible Interaction',
        description: 'Structure web documents for browsers, keyboards, and assistive technology from the start.',
      },
      {
        key: 'css-layout-and-responsive',
        order: 1,
        title: 'CSS Cascade, Box Model & Responsive Layout',
        description: 'Master specificity, Flexbox, Grid, and fluid typography across desktop and mobile viewports.',
      },
      {
        key: 'http-tls-and-caching',
        order: 2,
        title: 'HTTP Semantics, TLS & Web Performance',
        description: 'Understand DNS, TCP, TLS, HTTP caching, and browser rendering pipelines end to end.',
      },
    ],
    objectives: [
      {
        key: 'document-structure-and-forms',
        milestoneKey: 'semantic-html-and-a11y',
        order: 0,
        title: 'Semantic Landmarks, Headings & Native Forms',
        capability: 'Structure interactive pages with native HTML landmarks, labels, buttons, and form validation.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-webdev-learn-platform'],
      },
      {
        key: 'keyboard-focus-and-aria',
        milestoneKey: 'semantic-html-and-a11y',
        order: 1,
        title: 'Keyboard Navigation, Focus Management & ARIA Rules',
        capability: 'Ensure interactive controls maintain visible focus order and accurate screen-reader states.',
        estimatedMinutes: 50,
        depth: 'working',
        sourceAliases: ['src-webdev-learn-platform'],
      },
      {
        key: 'cascade-specificity-and-box-model',
        milestoneKey: 'css-layout-and-responsive',
        order: 2,
        title: 'CSS Cascade, Specificity & Box Sizing',
        capability: 'Predict computed styles across origin, specificity, inheritance, and border-box layout.',
        estimatedMinutes: 50,
        depth: 'foundational',
        sourceAliases: ['src-webdev-learn-platform'],
      },
      {
        key: 'flexbox-grid-and-responsive-design',
        milestoneKey: 'css-layout-and-responsive',
        order: 3,
        title: 'Flexbox, CSS Grid & Container-Resilient Layouts',
        capability: 'Compose multi-column responsive layouts that adapt cleanly down to 320px viewports without overflow.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-webdev-learn-platform'],
      },
      {
        key: 'http-requests-headers-and-caching',
        milestoneKey: 'http-tls-and-caching',
        order: 4,
        title: 'HTTP Methods, Status Codes & Cache-Control Semantics',
        capability: 'Select idempotent HTTP methods, accurate status codes, and safe ETag/Cache-Control policies.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-systems-approach-networks-http', 'src-webdev-learn-platform'],
      },
      {
        key: 'tls-transport-and-web-vitals',
        milestoneKey: 'http-tls-and-caching',
        order: 5,
        title: 'DNS, TLS Handshakes & Browser Rendering Performance',
        capability: 'Trace how DNS lookup, TLS negotiation, and render-blocking assets affect LCP, INP, and CLS.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-systems-approach-networks-http', 'src-webdev-learn-platform'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'document-structure-and-forms', toObjectiveKey: 'keyboard-focus-and-aria' },
      { fromObjectiveKey: 'document-structure-and-forms', toObjectiveKey: 'cascade-specificity-and-box-model' },
      { fromObjectiveKey: 'cascade-specificity-and-box-model', toObjectiveKey: 'flexbox-grid-and-responsive-design' },
      { fromObjectiveKey: 'http-requests-headers-and-caching', toObjectiveKey: 'tls-transport-and-web-vitals' },
      { fromObjectiveKey: 'flexbox-grid-and-responsive-design', toObjectiveKey: 'tls-transport-and-web-vitals' },
    ],
    publicDemonstration: {
      title: 'Tracing Cache-Control and ETag Revalidation on an API Response',
      kind: 'guided_walkthrough',
      prompt: 'A browser fetches a JSON catalog with Cache-Control: max-age=60 and an ETag header. What changes on a request made 30 seconds later versus 90 seconds later?',
      guidedPreviewNote: 'Budds contrasts fresh cache hits against conditional If-None-Match 304 revalidation so you understand both bandwidth savings and freshness invariants.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 5. Principles of Economics
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'principles-of-economics',
    catalogOrder: 5,
    title: 'Principles of Economics',
    subtitle: 'Scarcity, supply and demand, elasticity, market structures, GDP, inflation, and macroeconomic policy.',
    discipline: 'economics',
    summary: 'Develop rigorous economic intuition across microeconomics and macroeconomics by pairing Richard Friberg’s Microeconomics: An Open Introduction with Kenny Christianson’s Introduction to Macroeconomics.',
    learningOutcomes: [
      'Apply opportunity cost, marginal analysis, and comparative advantage to allocation decisions.',
      'Predict equilibrium price and quantity shifts from demand, supply, and price-control shocks.',
      'Compare firm behavior and welfare outcomes across competitive, monopolistic, and oligopolistic markets.',
      'Interpret GDP, inflation indices, unemployment, and fiscal or monetary policy transmission channels.',
    ],
    estimatedWeeks: 8,
    weeklyMinutes: 210,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-friberg-microeconomics-open',
        title: 'Microeconomics: An Open Introduction',
        creator: 'Richard Friberg',
        publisher: 'Routledge (Taylor & Francis)',
        edition: '1st Edition (2025)',
        canonicalUrl: 'https://www.taylorfrancis.com/books/oa-mono/10.4324/9781003623854/microeconomics-richard-friberg',
        publicLocator: 'Chapters on Supply and Demand, Elasticity, Production Costs, Competition, Market Power, and Externalities',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Richard Friberg, Microeconomics: An Open Introduction, Routledge (Taylor & Francis, 2025), CC BY 4.0.',
        copyrightNotice: 'Copyright Richard Friberg (published open access by Routledge / Taylor & Francis). Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into microeconomics milestones and prerequisite sequencing by Budds; original open textbook stays unmodified at taylorfrancis.com pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-christianson-intro-macroeconomics',
        title: 'Introduction to Macroeconomics',
        creator: 'Kenny Christianson',
        publisher: 'Binghamton University (The Open Repository @ Binghamton)',
        edition: 'Open Edition (2022)',
        canonicalUrl: 'https://orb.binghamton.edu/economics_fac/13/',
        publicLocator: 'Chapters on Scarcity, Supply and Demand, Real GDP, Inflation, Unemployment, Aggregate Demand/Supply, and Monetary/Fiscal Policy',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Kenny Christianson, Introduction to Macroeconomics, Binghamton University (The ORB, 2022), CC BY 4.0.',
        copyrightNotice: 'Copyright Kenny Christianson (Binghamton University). Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into macroeconomics milestones and prerequisite sequencing by Budds; original open textbook stays unmodified at orb.binghamton.edu pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'scarcity-and-markets',
        order: 0,
        title: 'Scarcity, Incentives & Market Equilibrium',
        description: 'Build core tools for opportunity cost, supply-demand shifts, and elasticity.',
      },
      {
        key: 'firms-competition-and-market-failure',
        order: 1,
        title: 'Firms, Market Structures & Externalities',
        description: 'Analyze production costs, competitive vs. monopoly pricing, and public-good trade-offs.',
      },
      {
        key: 'macroeconomic-measurement-and-policy',
        order: 2,
        title: 'Macroeconomic Indicators & Policy Trade-offs',
        description: 'Connect GDP, inflation, labor markets, central banking, and fiscal budgets.',
      },
    ],
    objectives: [
      {
        key: 'scarcity-and-opportunity-cost',
        milestoneKey: 'scarcity-and-markets',
        order: 0,
        title: 'Scarcity, Opportunity Cost & Marginal Reasoning',
        capability: 'Distinguish sunk costs from marginal trade-offs using production possibilities frontiers.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-christianson-intro-macroeconomics', 'src-friberg-microeconomics-open'],
      },
      {
        key: 'supply-demand-and-equilibrium',
        milestoneKey: 'scarcity-and-markets',
        order: 1,
        title: 'Demand, Supply, Equilibrium & Price Controls',
        capability: 'Separate movements along a curve from curve shifts and predict shortages or surpluses under ceilings and floors.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-friberg-microeconomics-open', 'src-christianson-intro-macroeconomics'],
      },
      {
        key: 'elasticity-and-tax-incidence',
        milestoneKey: 'scarcity-and-markets',
        order: 2,
        title: 'Price Elasticity & Tax Incidence',
        capability: 'Compute midpoint price elasticity and explain how relative elasticities split tax burdens between buyers and sellers.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-friberg-microeconomics-open'],
      },
      {
        key: 'costs-and-market-structures',
        milestoneKey: 'firms-competition-and-market-failure',
        order: 3,
        title: 'Production Costs, Perfect Competition & Monopoly',
        capability: 'Contrast marginal cost pricing in competitive markets against output restriction and deadweight loss under monopoly.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-friberg-microeconomics-open'],
      },
      {
        key: 'externalities-and-public-goods',
        milestoneKey: 'firms-competition-and-market-failure',
        order: 4,
        title: 'Externalities, Public Goods & Market Failures',
        capability: 'Identify private vs. social costs and evaluate Pigouvian taxes, subsidies, and property-rights remedies.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-friberg-microeconomics-open'],
      },
      {
        key: 'gdp-inflation-and-unemployment',
        milestoneKey: 'macroeconomic-measurement-and-policy',
        order: 5,
        title: 'Real GDP, Price Indices & Labor Market Metrics',
        capability: 'Differentiate nominal vs. real GDP, CPI inflation, and frictional, structural, and cyclical unemployment.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-christianson-intro-macroeconomics'],
      },
      {
        key: 'monetary-and-fiscal-policy',
        milestoneKey: 'macroeconomic-measurement-and-policy',
        order: 6,
        title: 'Aggregate Demand/Supply, Central Banking & Fiscal Policy',
        capability: 'Trace how interest-rate adjustments and fiscal deficits influence output, inflation, and investment over time.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-christianson-intro-macroeconomics'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'scarcity-and-opportunity-cost', toObjectiveKey: 'supply-demand-and-equilibrium' },
      { fromObjectiveKey: 'supply-demand-and-equilibrium', toObjectiveKey: 'elasticity-and-tax-incidence' },
      { fromObjectiveKey: 'elasticity-and-tax-incidence', toObjectiveKey: 'costs-and-market-structures' },
      { fromObjectiveKey: 'costs-and-market-structures', toObjectiveKey: 'externalities-and-public-goods' },
      { fromObjectiveKey: 'supply-demand-and-equilibrium', toObjectiveKey: 'gdp-inflation-and-unemployment' },
      { fromObjectiveKey: 'gdp-inflation-and-unemployment', toObjectiveKey: 'monetary-and-fiscal-policy' },
    ],
    publicDemonstration: {
      title: 'Separating a Demand Shift from Quantity Demanded',
      kind: 'diagnostic_orientation',
      prompt: 'After a freeze destroys a third of a coffee harvest, retail coffee prices rise and households buy fewer bags. Did the demand curve shift left, or did quantity demanded move along a fixed demand curve?',
      guidedPreviewNote: 'This orientation preview shows how Budds catches the classic supply-shock vs. demand-shift confusion early and reinforces the distinction over spaced checks.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 6. Introductory Statistics & Probability
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'introductory-statistics',
    catalogOrder: 6,
    title: 'Introductory Statistics & Probability',
    subtitle: 'Data distributions, probability rules, sampling variability, confidence intervals, hypothesis testing, and regression.',
    discipline: 'data_and_math',
    summary: 'Build statistical literacy you can trust in real analysis using David M. Lane’s Public Domain Online Statistics Education, emphasizing sampling variability, honest interpretation of uncertainty, and linear modeling.',
    learningOutcomes: [
      'Summarize distributions with center, spread, and shape while spotting outliers and sampling bias.',
      'Compute conditional probabilities, Bayes updates, and binomial or normal probabilities accurately.',
      'Construct and interpret confidence intervals and hypothesis tests without conflating p-values with effect size.',
      'Fit and critique simple linear regression models using residuals and correlation bounds.',
    ],
    estimatedWeeks: 7,
    weeklyMinutes: 210,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-lane-online-statistics-education',
        title: 'Online Statistics Education: A Multimedia Course of Study',
        creator: 'David M. Lane et al.',
        publisher: 'OnlineStatBook Project (Rice University)',
        edition: '2nd Edition (Open Living Edition)',
        canonicalUrl: 'https://onlinestatbook.com/',
        publicLocator: 'Chapters 1-14: Research Design, Summarizing Distributions, Probability, Normal/Sampling Distributions, Estimation, Hypothesis Testing, and Regression',
        licenseId: 'Public-Domain',
        licenseUrl: PUBLIC_DOMAIN_MARK_URL,
        attribution: 'David M. Lane et al., Online Statistics Education: A Multimedia Course of Study (onlinestatbook.com), Rice University, Public Domain.',
        copyrightNotice: 'Released into the Public Domain by the OnlineStatBook project (free to copy and reproduce without limitation).',
        modificationNotice: 'Structured by Budds into milestone objectives and prerequisite DAG links; canonical public-domain text remains at onlinestatbook.com pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'sampling-and-descriptive-stats',
        order: 0,
        title: 'Sampling Design & Descriptive Statistics',
        description: 'Evaluate data collection quality and summarize location, dispersion, and skew accurately.',
      },
      {
        key: 'probability-and-distributions',
        order: 1,
        title: 'Probability, Random Variables & Sampling Distributions',
        description: 'Connect conditional probability and the Central Limit Theorem to estimation uncertainty.',
      },
      {
        key: 'inference-and-regression',
        order: 2,
        title: 'Confidence Intervals, Hypothesis Tests & Linear Regression',
        description: 'Draw disciplined statistical conclusions from samples and diagnose linear model assumptions.',
      },
    ],
    objectives: [
      {
        key: 'sampling-bias-and-study-design',
        milestoneKey: 'sampling-and-descriptive-stats',
        order: 0,
        title: 'Sampling Methods, Confounding & Observational vs. Experimental Studies',
        capability: 'Identify selection bias, confounding variables, and when causal claims are warranted.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'center-spread-and-shape',
        milestoneKey: 'sampling-and-descriptive-stats',
        order: 1,
        title: 'Mean, Median, IQR, Standard Deviation & Skew',
        capability: 'Choose robust vs. mean-based summaries based on skew and outliers in empirical distributions.',
        estimatedMinutes: 50,
        depth: 'foundational',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'conditional-probability-and-bayes',
        milestoneKey: 'probability-and-distributions',
        order: 2,
        title: 'Conditional Probability, Independence & Bayes Rule',
        capability: 'Compute posterior probabilities from base rates and test sensitivity without base-rate neglect.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'normal-distribution-and-clt',
        milestoneKey: 'probability-and-distributions',
        order: 3,
        title: 'Normal Distribution, Z-Scores & Central Limit Theorem',
        capability: 'Explain how sample size reduces standard error of the sample mean under the Central Limit Theorem.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'confidence-intervals-and-margin-of-error',
        milestoneKey: 'inference-and-regression',
        order: 4,
        title: 'Confidence Intervals & Margin of Error',
        capability: 'Construct and interpret confidence intervals for means and proportions without probability misstatements.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'hypothesis-testing-and-errors',
        milestoneKey: 'inference-and-regression',
        order: 5,
        title: 'Hypothesis Testing, P-Values & Type I/II Errors',
        capability: 'Formulate null and alternative hypotheses, interpret p-values accurately, and balance error trade-offs.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
      {
        key: 'correlation-and-linear-regression',
        milestoneKey: 'inference-and-regression',
        order: 6,
        title: 'Correlation, Least-Squares Regression & Residual Diagnostics',
        capability: 'Interpret slope, R-squared, and residual patterns while guarding against extrapolation.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-lane-online-statistics-education'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'sampling-bias-and-study-design', toObjectiveKey: 'center-spread-and-shape' },
      { fromObjectiveKey: 'center-spread-and-shape', toObjectiveKey: 'conditional-probability-and-bayes' },
      { fromObjectiveKey: 'conditional-probability-and-bayes', toObjectiveKey: 'normal-distribution-and-clt' },
      { fromObjectiveKey: 'normal-distribution-and-clt', toObjectiveKey: 'confidence-intervals-and-margin-of-error' },
      { fromObjectiveKey: 'confidence-intervals-and-margin-of-error', toObjectiveKey: 'hypothesis-testing-and-errors' },
      { fromObjectiveKey: 'center-spread-and-shape', toObjectiveKey: 'correlation-and-linear-regression' },
    ],
    publicDemonstration: {
      title: 'Why Base Rate Matters in a 99%-Accurate Diagnostic Test',
      kind: 'worked_concept_preview',
      prompt: 'A screening test has 99% sensitivity and 99% specificity, yet only 0.2% of the screened population has the condition. Intuitively, is a positive result closer to 99% likely or under 20% likely?',
      guidedPreviewNote: 'Budds builds a 10,000-person natural-frequency table alongside Bayes rule so you see false positives dominate rare events before attempting fresh probability scenarios.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 7. Linear Algebra for Engineers & ML
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'linear-algebra',
    catalogOrder: 7,
    title: 'Linear Algebra for Engineers & ML',
    subtitle: 'Vectors, linear systems, matrix transformations, eigenvalues, orthogonality, least squares, and SVD.',
    discipline: 'data_and_math',
    summary: 'Master the geometric and algebraic backbone of scientific computing and machine learning using David Austin’s CC BY 4.0 Understanding Linear Algebra—no prior calculus required.',
    learningOutcomes: [
      'Solve linear systems via Gaussian elimination and interpret solution sets geometrically as spans and subspaces.',
      'View matrices as linear transformations, compositions, and invertibility conditions.',
      'Compute eigenvalues, eigenvectors, and diagonalizations to analyze dynamical systems and covariance.',
      'Apply orthogonal projection, Gram-Schmidt, least-squares fitting, and Singular Value Decomposition.',
    ],
    estimatedWeeks: 9,
    weeklyMinutes: 240,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-austin-understanding-linear-algebra',
        title: 'Understanding Linear Algebra',
        creator: 'David Austin',
        publisher: 'Grand Valley State University (Open Textbook Initiative)',
        edition: 'Open Living Edition',
        canonicalUrl: 'https://understandinglinearalgebra.org/',
        publicLocator: 'Chapters 1-7: Linear Systems, Vectors/Matrices, Invertibility, Eigenvalues, Orthogonality, Least Squares, and SVD',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'David Austin, Understanding Linear Algebra, Grand Valley State University, CC BY 4.0.',
        copyrightNotice: 'Copyright David Austin. Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into Budds study milestones and prerequisite DAG edges; canonical textbook remains at understandinglinearalgebra.org pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'systems-vectors-and-span',
        order: 0,
        title: 'Linear Systems, Vectors & Linear Combinations',
        description: 'Connect row reduction to vector equations, span, and linear independence.',
      },
      {
        key: 'transformations-subspaces-and-rank',
        order: 1,
        title: 'Matrix Transformations, Subspaces & Invertibility',
        description: 'Reason about matrix multiplication as composition and characterize column space, null space, and rank.',
      },
      {
        key: 'eigen-orthogonality-and-svd',
        order: 2,
        title: 'Eigenvalues, Orthogonal Projections, Least Squares & SVD',
        description: 'Unlock spectral thinking, best-fit approximations, and low-rank matrix factorization.',
      },
    ],
    objectives: [
      {
        key: 'gaussian-elimination-and-pivots',
        milestoneKey: 'systems-vectors-and-span',
        order: 0,
        title: 'Gaussian Elimination, Row Echelon Form & Pivot Structure',
        capability: 'Determine consistency, uniqueness, and free variables of linear systems from pivot positions.',
        estimatedMinutes: 55,
        depth: 'foundational',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'span-and-linear-independence',
        milestoneKey: 'systems-vectors-and-span',
        order: 1,
        title: 'Linear Combinations, Span & Linear Independence',
        capability: 'Test whether a target vector lies in a span and identify redundant vectors in a generating set.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'linear-transformations-and-composition',
        milestoneKey: 'transformations-subspaces-and-rank',
        order: 2,
        title: 'Matrix Transformations, Composition & Invertibility',
        capability: 'Translate geometric transformations into matrix columns and explain why non-zero determinant implies invertibility.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'subspaces-basis-and-rank',
        milestoneKey: 'transformations-subspaces-and-rank',
        order: 3,
        title: 'Column Space, Null Space, Basis & Rank-Nullity',
        capability: 'Compute bases for column and null spaces and verify dimension balance via the rank-nullity theorem.',
        estimatedMinutes: 70,
        depth: 'working',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'eigenvalues-and-diagonalization',
        milestoneKey: 'eigen-orthogonality-and-svd',
        order: 4,
        title: 'Eigenvalues, Eigenvectors & Diagonalization',
        capability: 'Identify invariant directions of a linear map and use diagonalization to predict long-term matrix powers.',
        estimatedMinutes: 75,
        depth: 'working',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'orthogonality-and-least-squares',
        milestoneKey: 'eigen-orthogonality-and-svd',
        order: 5,
        title: 'Orthogonal Projections, Gram-Schmidt & Least Squares',
        capability: 'Project data vectors onto subspaces and formulate normal equations for overdetermined least-squares fits.',
        estimatedMinutes: 75,
        depth: 'advanced',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
      {
        key: 'singular-value-decomposition',
        milestoneKey: 'eigen-orthogonality-and-svd',
        order: 6,
        title: 'Symmetric Matrices, PCA Intuition & Singular Value Decomposition',
        capability: 'Interpret singular values and truncated SVD approximations for dimensionality reduction and compression.',
        estimatedMinutes: 80,
        depth: 'advanced',
        sourceAliases: ['src-austin-understanding-linear-algebra'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'gaussian-elimination-and-pivots', toObjectiveKey: 'span-and-linear-independence' },
      { fromObjectiveKey: 'span-and-linear-independence', toObjectiveKey: 'linear-transformations-and-composition' },
      { fromObjectiveKey: 'linear-transformations-and-composition', toObjectiveKey: 'subspaces-basis-and-rank' },
      { fromObjectiveKey: 'subspaces-basis-and-rank', toObjectiveKey: 'eigenvalues-and-diagonalization' },
      { fromObjectiveKey: 'subspaces-basis-and-rank', toObjectiveKey: 'orthogonality-and-least-squares' },
      { fromObjectiveKey: 'eigenvalues-and-diagonalization', toObjectiveKey: 'singular-value-decomposition' },
      { fromObjectiveKey: 'orthogonality-and-least-squares', toObjectiveKey: 'singular-value-decomposition' },
    ],
    publicDemonstration: {
      title: 'Why an Overdetermined System Has a Unique Projection Even Without an Exact Solution',
      kind: 'worked_concept_preview',
      prompt: 'When you fit a line through 20 noisy measurements, Ax = b has no exact solution because b lies outside the column space of A. Geometrically, what makes the least-squares residual orthogonal to the column space?',
      guidedPreviewNote: 'Budds pairs low-dimensional geometric intuition with algebraic derivation of the normal equations before moving to independent synthesis.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 8. Technical Writing for Engineers
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'technical-writing',
    catalogOrder: 8,
    title: 'Technical Writing for Engineers',
    subtitle: 'Clear prose, audience scoping, RFCs, API documentation, structural editing, and evidence-backed arguments.',
    discipline: 'communication_and_reasoning',
    summary: 'Sharpen engineering clarity across design docs, API references, and technical reports by combining Google Developers Technical Writing Courses with BCcampus Technical Writing Essentials.',
    learningOutcomes: [
      'Eliminate ambiguity, passive-voice fog, and bloated phrasing in technical sentences.',
      'Scope documentation to a concrete reader persona with explicit prerequisites and non-goals.',
      'Structure RFCs, runbooks, and API references with scannable headings, tables, and concrete examples.',
      'Run disciplined structural and line-editing passes that cut word count while raising precision.',
    ],
    estimatedWeeks: 5,
    weeklyMinutes: 150,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-google-technical-writing',
        title: 'Technical Writing Courses (One & Two)',
        creator: 'Google Technical Writing Team',
        publisher: 'Google Developers',
        edition: 'Living Open Edition',
        canonicalUrl: 'https://developers.google.com/tech-writing',
        publicLocator: 'Technical Writing One & Technical Writing Two: Words, Active Voice, Clear Sentences, Lists/Tables, Audience, and Self-Editing',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Google Technical Writing Team, Technical Writing Courses, Google Developers, CC BY 4.0.',
        copyrightNotice: 'Copyright Google LLC. Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into Budds practice milestones and prerequisite sequencing; full open curriculum remains at developers.google.com pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-bccampus-technical-writing-essentials',
        title: 'Technical Writing Essentials: Introduction to Professional Communications in the Technical Fields',
        creator: 'Suzan Last, with Candice Neveu and Monika Smith',
        publisher: 'University of Victoria / BCcampus Open Education',
        edition: '1st Edition (2019)',
        canonicalUrl: 'https://pressbooks.bccampus.ca/technicalwriting/',
        publicLocator: 'Chapters 1-3 and 7 (CC BY 4.0 text): Audience Analysis, Professional Style, Document Design, Proposals, and Technical Reports',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Suzan Last, with Candice Neveu and Monika Smith, Technical Writing Essentials, University of Victoria / BCcampus Open Education, CC BY 4.0.',
        copyrightNotice: 'Copyright Suzan Last (University of Victoria / BCcampus). Textbook prose licensed under CC BY 4.0.',
        modificationNotice: 'Selected audience analysis, document design, and technical proposal text chapters linked into Budds milestones; unmodified open textbook pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'sentence-clarity-and-terminology',
        order: 0,
        title: 'Terminology, Active Voice & Sentence Precision',
        description: 'Replace ambiguous actors, jargon drift, and long nested clauses with crisp engineering prose.',
      },
      {
        key: 'structure-audience-and-docs',
        order: 1,
        title: 'Audience Scoping, Document Architecture & Visual Scannability',
        description: 'Organize procedures, tables, and examples so busy engineers find decisions fast.',
      },
      {
        key: 'editing-and-engineering-rfcs',
        order: 2,
        title: 'Self-Editing, Evidence Integration & Design Docs',
        description: 'Revise multi-page technical proposals for logical coherence, trade-offs, and concise clarity.',
      },
    ],
    objectives: [
      {
        key: 'consistent-terms-and-acronyms',
        milestoneKey: 'sentence-clarity-and-terminology',
        order: 0,
        title: 'Consistent Terminology, Acronyms & Pronoun Clarity',
        capability: 'Eliminate synonym drift and ambiguous pronoun references across technical explanations.',
        estimatedMinutes: 40,
        depth: 'foundational',
        sourceAliases: ['src-google-technical-writing'],
      },
      {
        key: 'active-voice-and-concise-sentences',
        milestoneKey: 'sentence-clarity-and-terminology',
        order: 1,
        title: 'Active Voice, Strong Verbs & Short Sentences',
        capability: 'Rewrite passive, nominalized prose into direct active sentences that name the acting component.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-google-technical-writing'],
      },
      {
        key: 'lists-tables-and-paragraph-focus',
        milestoneKey: 'structure-audience-and-docs',
        order: 2,
        title: 'Topic Sentences, Parallel Lists & Comparison Tables',
        capability: 'Convert dense wall-of-text paragraphs into scannable parallel lists and structured comparison tables.',
        estimatedMinutes: 45,
        depth: 'working',
        sourceAliases: ['src-google-technical-writing'],
      },
      {
        key: 'audience-and-document-scoping',
        milestoneKey: 'structure-audience-and-docs',
        order: 3,
        title: 'Audience Modeling, Prerequisites & Non-Goals',
        capability: 'Define target reader knowledge, explicit scope boundaries, and progressive disclosure for a document.',
        estimatedMinutes: 50,
        depth: 'working',
        sourceAliases: ['src-google-technical-writing', 'src-bccampus-technical-writing-essentials'],
      },
      {
        key: 'evidence-and-tradeoff-arguments',
        milestoneKey: 'editing-and-engineering-rfcs',
        order: 4,
        title: 'Evidence-Backed Engineering Proposals & Trade-Offs',
        capability: 'Present architectural alternatives, constraints, and cited evidence clearly without hand-waving.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-bccampus-technical-writing-essentials', 'src-google-technical-writing'],
      },
      {
        key: 'multi-pass-self-editing',
        milestoneKey: 'editing-and-engineering-rfcs',
        order: 5,
        title: 'Multi-Pass Structural & Line Editing',
        capability: 'Audit a draft across audience fit, structural flow, and sentence conciseness in separate revision passes.',
        estimatedMinutes: 50,
        depth: 'working',
        sourceAliases: ['src-google-technical-writing', 'src-bccampus-technical-writing-essentials'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'consistent-terms-and-acronyms', toObjectiveKey: 'active-voice-and-concise-sentences' },
      { fromObjectiveKey: 'active-voice-and-concise-sentences', toObjectiveKey: 'lists-tables-and-paragraph-focus' },
      { fromObjectiveKey: 'lists-tables-and-paragraph-focus', toObjectiveKey: 'audience-and-document-scoping' },
      { fromObjectiveKey: 'audience-and-document-scoping', toObjectiveKey: 'evidence-and-tradeoff-arguments' },
      { fromObjectiveKey: 'evidence-and-tradeoff-arguments', toObjectiveKey: 'multi-pass-self-editing' },
    ],
    publicDemonstration: {
      title: 'Diagnosing Hidden Actors in Passive Incident Prose',
      kind: 'guided_walkthrough',
      prompt: 'Read the sentence: "An error state is entered when the retry threshold is exceeded and the queue is paused." What critical operational facts are missing until you rewrite it in active voice?',
      guidedPreviewNote: 'Budds highlights the missing actor-action chain so you practice naming which subsystem detects the threshold and which subsystem pauses the queue.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 9. Critical Thinking & Formal Logic
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'critical-thinking-logic',
    catalogOrder: 9,
    title: 'Critical Thinking & Formal Logic',
    subtitle: 'Argument reconstruction, validity vs. soundness, truth-functional logic, natural deduction, and informal fallacies.',
    discipline: 'communication_and_reasoning',
    summary: 'Train disciplined analytical reasoning using the Open Logic Project’s forall x: Calgary alongside Rebus Community’s Introduction to Philosophy: Logic, bridging everyday argument evaluation and formal proof.',
    learningOutcomes: [
      'Reconstruct implicit premises and distinguish deductive validity, soundness, and inductive strength.',
      'Translate natural-language claims into truth-functional logic and test validity via truth tables.',
      'Construct clean natural-deduction proofs and countermodels in propositional and first-order logic.',
      'Diagnose informal fallacies, necessary vs. sufficient confusions, and evidence gaps in persuasive arguments.',
    ],
    estimatedWeeks: 7,
    weeklyMinutes: 180,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-forallx-calgary',
        title: 'forall x: Calgary - An Introduction to Formal Logic',
        creator: 'P. D. Magnus, Tim Button, J. Robert Loftis, Aaron Thomas-Bolduc, and Richard Zach',
        publisher: 'Open Logic Project (University of Calgary)',
        edition: 'Calgary Edition (Open Revision)',
        canonicalUrl: 'https://forallx.openlogicproject.org/',
        publicLocator: 'Parts I-VI: Key Notions of Logic, Truth-Functional Logic, Truth Tables, First-Order Logic, and Natural Deduction',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'P. D. Magnus, Tim Button, J. Robert Loftis, Aaron Thomas-Bolduc, and Richard Zach, forall x: Calgary, Open Logic Project, CC BY 4.0.',
        copyrightNotice: 'Copyright Open Logic Project contributors. Licensed under CC BY 4.0.',
        modificationNotice: 'Sequenced into Budds milestones and prerequisite edges; original open textbook remains at forallx.openlogicproject.org pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-rebus-intro-phil-logic',
        title: 'Introduction to Philosophy: Logic',
        creator: 'Benjamin Martin (Ed.), Christina Hendricks (Series Ed.), Bahram Assadian, Matthew Knachel, Cassiano Terra Rodrigues, Michael Shaffer, and Nathan Smith',
        publisher: 'Rebus Community',
        edition: '1st Edition (2020)',
        canonicalUrl: 'https://press.rebus.community/intro-to-phil-logic/',
        publicLocator: 'Chapters 1-5: What is Logic, Evaluating Arguments, Formal Logic in Philosophy, Informal Fallacies, and Necessary and Sufficient Conditions',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Benjamin Martin (Ed.) and Christina Hendricks (Series Ed.), Introduction to Philosophy: Logic, Rebus Community (2020), CC BY 4.0.',
        copyrightNotice: 'Copyright Rebus Community contributors. Licensed under CC BY 4.0.',
        modificationNotice: 'Argument evaluation, informal fallacy, and necessary/sufficient condition chapters mapped into Budds objectives; unmodified open textbook stays at press.rebus.community pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'arguments-and-informal-reasoning',
        order: 0,
        title: 'Argument Reconstruction, Validity & Biases',
        description: 'Separate premises from conclusions, distinguish validity from truth, and recognize reasoning distortions.',
      },
      {
        key: 'truth-functional-logic',
        order: 1,
        title: 'Truth-Functional Symbolization & Semantic Testing',
        description: 'Formalize conditionals, biconditionals, and negations and prove validity or counterexamples with truth tables.',
      },
      {
        key: 'quantifiers-and-natural-deduction',
        order: 2,
        title: 'First-Order Quantifiers & Natural Deduction',
        description: 'Express universal and existential claims cleanly and derive conclusions through explicit inference rules.',
      },
    ],
    objectives: [
      {
        key: 'validity-soundness-and-argument-form',
        milestoneKey: 'arguments-and-informal-reasoning',
        order: 0,
        title: 'Premises, Conclusions, Validity & Soundness',
        capability: 'Distinguish valid-but-unsound arguments from invalid arguments with true premises and true conclusions.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-forallx-calgary', 'src-rebus-intro-phil-logic'],
      },
      {
        key: 'informal-fallacies-and-biases',
        milestoneKey: 'arguments-and-informal-reasoning',
        order: 1,
        title: 'Informal Fallacies, Steelmanning & Necessary/Sufficient Conditions',
        capability: 'Diagnose straw-man, equivocation, false-dilemma, and necessary-vs-sufficient reasoning errors in real prose.',
        estimatedMinutes: 50,
        depth: 'working',
        sourceAliases: ['src-rebus-intro-phil-logic'],
      },
      {
        key: 'tfl-symbolization-and-conditionals',
        milestoneKey: 'truth-functional-logic',
        order: 2,
        title: 'Symbolizing Claims in Truth-Functional Logic (TFL)',
        capability: 'Translate "if", "only if", "unless", and "neither/nor" into unambiguous TFL formulas.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-forallx-calgary'],
      },
      {
        key: 'truth-tables-and-counterexamples',
        milestoneKey: 'truth-functional-logic',
        order: 3,
        title: 'Truth Tables, Tautologies & Semantic Counterexamples',
        capability: 'Construct partial or full truth tables to establish entailment or exhibit a falsifying valuation.',
        estimatedMinutes: 55,
        depth: 'working',
        sourceAliases: ['src-forallx-calgary'],
      },
      {
        key: 'natural-deduction-tfl',
        milestoneKey: 'quantifiers-and-natural-deduction',
        order: 4,
        title: 'Natural Deduction Proofs in Propositional Logic',
        capability: 'Structure subproofs for conditional introduction and reductio ad absurdum cleanly.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-forallx-calgary'],
      },
      {
        key: 'first-order-quantifiers-and-domains',
        milestoneKey: 'quantifiers-and-natural-deduction',
        order: 5,
        title: 'Universal & Existential Quantifiers in First-Order Logic',
        capability: 'Distinguish quantifier scope order and construct small-domain interpretations to disprove invalid schemas.',
        estimatedMinutes: 65,
        depth: 'advanced',
        sourceAliases: ['src-forallx-calgary'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'validity-soundness-and-argument-form', toObjectiveKey: 'informal-fallacies-and-biases' },
      { fromObjectiveKey: 'validity-soundness-and-argument-form', toObjectiveKey: 'tfl-symbolization-and-conditionals' },
      { fromObjectiveKey: 'tfl-symbolization-and-conditionals', toObjectiveKey: 'truth-tables-and-counterexamples' },
      { fromObjectiveKey: 'truth-tables-and-counterexamples', toObjectiveKey: 'natural-deduction-tfl' },
      { fromObjectiveKey: 'tfl-symbolization-and-conditionals', toObjectiveKey: 'first-order-quantifiers-and-domains' },
    ],
    publicDemonstration: {
      title: 'Why "Only If" Points the Arrow Differently Than "If"',
      kind: 'diagnostic_orientation',
      prompt: 'Consider: "A service stays reachable only if the database responds." Which single truth assignment proves whether a claim matches P -> Q versus Q -> P?',
      guidedPreviewNote: 'Budds walks through necessary vs. sufficient conditions with a single counterexample row before asking you to formalize new domain rules.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },

  // 10. Systems & Distributed Architecture
  {
    schemaVersion: BUDDS_TRACK_SCHEMA_VERSION,
    slug: 'distributed-systems-design',
    catalogOrder: 10,
    title: 'Systems & Distributed Architecture',
    subtitle: 'Packet networks, end-to-end reliability, congestion control, distributed messaging models, and fault-tolerant coordination.',
    discipline: 'software_engineering',
    summary: 'Reason rigorously about real networks and distributed algorithms using Larry Peterson & Bruce Davie’s Computer Networks: A Systems Approach alongside Juho Hirvonen & Jukka Suomela’s CC BY 4.0 Distributed Algorithms.',
    learningOutcomes: [
      'Analyze latency, bandwidth-delay product, packet loss, and end-to-end reliability in real networks.',
      'Explain how TCP flow control, congestion control, and routing protocols adapt to partial failure.',
      'Model synchronous and asynchronous distributed nodes exchanging messages under local visibility.',
      'Evaluate consistency, idempotency, retry storms, and coordination bottlenecks in distributed designs.',
    ],
    estimatedWeeks: 8,
    weeklyMinutes: 240,
    minimumDayMinutes: 15,
    sources: [
      {
        sourceAlias: 'src-systems-approach-networks-dist',
        title: 'Computer Networks: A Systems Approach',
        creator: 'Larry Peterson and Bruce Davie',
        publisher: 'Systems Approach',
        edition: 'Open Community Edition (v6+)',
        canonicalUrl: 'https://book.systemsapproach.org/',
        publicLocator: 'Chapters 1, 3, 5, 6, and 9: Architecture, Routing, End-to-End Protocols, Congestion Control, and Distributed Applications',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Larry Peterson and Bruce Davie, Computer Networks: A Systems Approach, Systems Approach, CC BY 4.0.',
        copyrightNotice: 'Copyright Larry Peterson and Bruce Davie. Licensed under CC BY 4.0.',
        modificationNotice: 'Mapped into Budds systems and distributed architecture milestones; original open text remains at book.systemsapproach.org pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
      {
        sourceAlias: 'src-hirvonen-suomela-distributed-algorithms',
        title: 'Distributed Algorithms',
        creator: 'Juho Hirvonen and Jukka Suomela',
        publisher: 'Aalto University',
        edition: '2020 Open Living Edition',
        canonicalUrl: 'https://jukkasuomela.fi/da2020/',
        publicLocator: 'Chapters 1-6: Distributed Models of Computing, Symmetry Breaking, Locality, and Message-Passing Complexity',
        licenseId: 'CC-BY-4.0',
        licenseUrl: CC_BY_4_URL,
        attribution: 'Juho Hirvonen and Jukka Suomela, Distributed Algorithms, Aalto University, CC BY 4.0.',
        copyrightNotice: 'Copyright Juho Hirvonen and Jukka Suomela. Licensed under CC BY 4.0.',
        modificationNotice: 'Selected message-passing and locality chapters structured into Budds objectives; original textbook stays unmodified at jukkasuomela.fi pending live ingestion.',
        licenseEvidenceDigest: STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        verificationStatus: 'pending_live_ingestion',
      },
    ],
    milestones: [
      {
        key: 'network-foundations-and-routing',
        order: 0,
        title: 'Network Architecture, Latency & Routing',
        description: 'Quantify throughput, propagation delay, packet switching, and inter-domain routing trade-offs.',
      },
      {
        key: 'reliable-transport-and-congestion',
        order: 1,
        title: 'End-to-End Reliability, RPC & Congestion Control',
        description: 'Understand timeouts, idempotent retries, flow control, and congestion collapse prevention.',
      },
      {
        key: 'distributed-models-and-coordination',
        order: 2,
        title: 'Message-Passing Models, Locality & Fault Tolerance',
        description: 'Analyze what distributed nodes can decide with bounded communication rounds and partial visibility.',
      },
    ],
    objectives: [
      {
        key: 'latency-bandwidth-and-layering',
        milestoneKey: 'network-foundations-and-routing',
        order: 0,
        title: 'Latency, Bandwidth-Delay Product & Protocol Layering',
        capability: 'Calculate round-trip transfer bounds and separate propagation latency from link bandwidth bottlenecks.',
        estimatedMinutes: 55,
        depth: 'foundational',
        sourceAliases: ['src-systems-approach-networks-dist'],
      },
      {
        key: 'routing-and-failure-convergence',
        milestoneKey: 'network-foundations-and-routing',
        order: 1,
        title: 'Distance-Vector, Link-State & BGP Routing Convergence',
        capability: 'Contrast local Bellman-Ford updates against link-state flooding when links fail or flap.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-systems-approach-networks-dist'],
      },
      {
        key: 'reliable-transport-and-rpc',
        milestoneKey: 'reliable-transport-and-congestion',
        order: 2,
        title: 'Sliding Windows, Timeouts & Idempotent RPC Semantics',
        capability: 'Explain why duplicate delivery occurs across unreliable networks and why mutating RPCs require idempotency keys.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-systems-approach-networks-dist'],
      },
      {
        key: 'congestion-control-and-backpressure',
        milestoneKey: 'reliable-transport-and-congestion',
        order: 3,
        title: 'AIMD Congestion Control, Queuing & Backpressure',
        capability: 'Predict how queue buildup, additive-increase/multiplicative-decrease, and backoff prevent retry storms.',
        estimatedMinutes: 65,
        depth: 'working',
        sourceAliases: ['src-systems-approach-networks-dist'],
      },
      {
        key: 'message-passing-and-symmetry-breaking',
        milestoneKey: 'distributed-models-and-coordination',
        order: 4,
        title: 'Distributed Message-Passing Models & Symmetry Breaking',
        capability: 'Analyze deterministic distributed rounds, unique node identifiers, and why anonymous symmetry blocks coordination.',
        estimatedMinutes: 70,
        depth: 'advanced',
        sourceAliases: ['src-hirvonen-suomela-distributed-algorithms'],
      },
      {
        key: 'locality-bounds-and-global-coordination',
        milestoneKey: 'distributed-models-and-coordination',
        order: 5,
        title: 'Locality Limits, Global Coordination & Partition Trade-Offs',
        capability: 'Distinguish problems solvable in constant local rounds from global invariants requiring network-wide coordination.',
        estimatedMinutes: 75,
        depth: 'advanced',
        sourceAliases: ['src-hirvonen-suomela-distributed-algorithms', 'src-systems-approach-networks-dist'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'latency-bandwidth-and-layering', toObjectiveKey: 'routing-and-failure-convergence' },
      { fromObjectiveKey: 'latency-bandwidth-and-layering', toObjectiveKey: 'reliable-transport-and-rpc' },
      { fromObjectiveKey: 'reliable-transport-and-rpc', toObjectiveKey: 'congestion-control-and-backpressure' },
      { fromObjectiveKey: 'routing-and-failure-convergence', toObjectiveKey: 'message-passing-and-symmetry-breaking' },
      { fromObjectiveKey: 'reliable-transport-and-rpc', toObjectiveKey: 'locality-bounds-and-global-coordination' },
      { fromObjectiveKey: 'message-passing-and-symmetry-breaking', toObjectiveKey: 'locality-bounds-and-global-coordination' },
    ],
    publicDemonstration: {
      title: 'Why Unbounded Retries Amplify a Partial Outage',
      kind: 'worked_concept_preview',
      prompt: 'A downstream database slows down so 25% of RPCs hit a 2-second timeout. If every caller immediately retries three times without jittered backoff, what happens to offered load and tail latency?',
      guidedPreviewNote: 'Budds walks through queue utilization and load amplification step by step before contrasting exponential backoff with jitter and bounded retry budgets.',
      provenanceTier: 'T2',
      provenanceLabel: STARTER_TRACK_T2_PROVENANCE_LABEL,
      disjointFromScoredAssessments: true,
      awardsMastery: false,
    },
  },
]

/**
 * Validates a full catalog of starter track manifests for per-track validity,
 * unique slugs, and unique catalog ordering.
 */
export function validateStarterTrackCatalog(
  tracks: readonly unknown[],
): readonly StarterTrackManifest[] {
  const validated: StarterTrackManifest[] = []
  const seenSlugs = new Set<string>()
  const seenOrders = new Set<number>()

  for (let i = 0; i < tracks.length; i++) {
    const manifest = validateStarterTrackManifest(tracks[i])
    if (seenSlugs.has(manifest.slug)) {
      throw new LearnInputValidationError(`Duplicate starter track slug "${manifest.slug}" at index ${i}`)
    }
    seenSlugs.add(manifest.slug)
    if (seenOrders.has(manifest.catalogOrder)) {
      throw new LearnInputValidationError(`Duplicate starter track catalogOrder ${manifest.catalogOrder} at index ${i}`)
    }
    seenOrders.add(manifest.catalogOrder)
    validated.push(manifest)
  }

  return deepFreeze(validated)
}

export const FLAGSHIP_STARTER_TRACKS: readonly StarterTrackManifest[] = validateStarterTrackCatalog(
  RAW_FLAGSHIP_STARTER_TRACKS,
)

const FLAGSHIP_TRACKS_BY_SLUG: ReadonlyMap<string, StarterTrackManifest> = new Map(
  FLAGSHIP_STARTER_TRACKS.map(track => [track.slug, track]),
)

export function getFlagshipStarterTrackBySlug(slug: string): StarterTrackManifest | null {
  return FLAGSHIP_TRACKS_BY_SLUG.get(slug) ?? null
}

export function listPublicStarterTrackPreviews(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): readonly PublicStarterTrackPreview[] {
  return Object.freeze(
    FLAGSHIP_STARTER_TRACKS.map(track => projectPublicStarterTrackPreview(track, withdrawnCanonicalUrls)),
  )
}
