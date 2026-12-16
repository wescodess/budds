import { z } from 'zod'
import { isSafeMicroLabText, isValidMicroLabHttpsUrl } from './learn-m4-microlabs'
import {
  buildWithdrawnCanonicalUrlIndex,
  isCanonicalSourceUrlWithdrawn,
  normalizeCanonicalSourceUrl,
  type NormalizedWithdrawnUrlIndex,
} from './learn-m4-multimodal-voids'
import { serializeCanonicalPhaseFJson } from './learn-m4-phase-f-planner'
import { LearnInputValidationError } from './learn-v2-errors'

/**
 * Milestone M5-01A — Pure Shared Applied Capstones, Defense Handoff &
 * Verifiable Competence Link Contracts (`learn-v2.m5-capstones.v1`).
 *
 * 100% module-load-pure TypeScript + Zod v4 module with ZERO Convex, Nitro,
 * Vue, DOM, Node-only, network, or non-deterministic RNG dependencies.
 */

// ============================================================================
// Capability Gate, Policy & Closed-Set Constants
// ============================================================================

export const LEARN_M5_CAPSTONE_CONTRACT_VERSION = 'learn-v2.m5-capstones.v1' as const
export const COMPETENCE_LINK_SCHEMA_VERSION = 'budds.competence-link.v1' as const
export const COMPETENCE_LINK_ISSUER = 'https://budds.app' as const
export const LEARN_M5_CAPSTONE_MODE = 'apply' as const

export const LEARN_M5_CAPSTONE_CAPABILITIES = Object.freeze({
  appliedCapstones: false,
  bridgeLocalVerification: false,
  verifiableCompetenceLinks: false,
} as const)
export const HAS_M5_CAPSTONE_CAPABILITIES = false as const

export const isAppliedCapstonesEnabled = (): boolean => LEARN_M5_CAPSTONE_CAPABILITIES.appliedCapstones
export const isBridgeLocalVerificationEnabled = (): boolean => LEARN_M5_CAPSTONE_CAPABILITIES.bridgeLocalVerification
export const isVerifiableCompetenceLinksEnabled = (): boolean => LEARN_M5_CAPSTONE_CAPABILITIES.verifiableCompetenceLinks

export const CAPSTONE_DELIVERABLE_KINDS = Object.freeze(['github_repo', 'essay_writeup', 'case_study', 'incident_writeup', 'local_lab_run'] as const)
export type CapstoneDeliverableKind = typeof CAPSTONE_DELIVERABLE_KINDS[number]

export const CAPSTONE_REVISION_PIN_KINDS = Object.freeze(['git_commit_sha', 'content_sha256', 'snapshot_revision'] as const)
export type CapstoneRevisionPinKind = typeof CAPSTONE_REVISION_PIN_KINDS[number]

export const CAPSTONE_LOCAL_LAB_RUNNERS = Object.freeze(['python', 'javascript', 'typescript', 'sql', 'git'] as const)
export type CapstoneLocalLabRunner = typeof CAPSTONE_LOCAL_LAB_RUNNERS[number]

export const CAPSTONE_LIFECYCLE_STATES = Object.freeze(['artifact_attached', 'local_outcome_recorded', 'defense_pending', 'defense_scored', 'capstone_awarded'] as const)
export type CapstoneLifecycleState = typeof CAPSTONE_LIFECYCLE_STATES[number]

/** Pure mirror of `LEARN_MASTERY_LADDER_RUNGS` from `shared/learn-v2-mastery-ladder.ts` (parity verified in tests). */
export const CAPSTONE_PHASE_E_MASTERY_RUNGS = Object.freeze(['unseen', 'practising', 'independent', 'retained', 'needs_review'] as const)
export type CapstonePhaseEMasteryRung = typeof CAPSTONE_PHASE_E_MASTERY_RUNGS[number]

export const CAPSTONE_EVIDENCE_AVAILABILITIES = Object.freeze(['available', 'stale', 'evidence_unavailable', 'source_withdrawn_suppressed'] as const)
export type CapstoneEvidenceAvailability = typeof CAPSTONE_EVIDENCE_AVAILABILITIES[number]

export const CAPSTONE_DEFENSE_ASSISTANCE_STATES = Object.freeze(['unassisted', 'assisted', 'unknown'] as const)
export type CapstoneDefenseAssistanceState = typeof CAPSTONE_DEFENSE_ASSISTANCE_STATES[number]

export const CAPSTONE_DEFENSE_PROVENANCE_TIERS = Object.freeze(['T0', 'T1', 'T2'] as const)
export type CapstoneDefenseProvenanceTier = typeof CAPSTONE_DEFENSE_PROVENANCE_TIERS[number]

export const COMPETENCE_SIGNING_ALGORITHMS = Object.freeze(['Ed25519', 'ES256'] as const)
export type CompetenceSigningAlgorithm = typeof COMPETENCE_SIGNING_ALGORITHMS[number]

export const COMPETENCE_KEY_STATUSES = Object.freeze(['active', 'verify_only', 'retired', 'revoked'] as const)
export type CompetenceKeyStatus = typeof COMPETENCE_KEY_STATUSES[number]

export const COMPETENCE_VERIFICATION_STATUSES = Object.freeze(['verified', 'revoked', 'expired', 'unavailable', 'invalid'] as const)
export type CompetenceVerificationStatus = typeof COMPETENCE_VERIFICATION_STATUSES[number]

export const PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS = Object.freeze([
  'schemaVersion', 'issuer', 'credentialRef', 'keyId', 'status', 'verified', 'reason',
  'reissuanceRequired', 'capabilityLabel', 'milestoneTitle', 'awardedAt', 'issuedAt',
  'expiresAt', 'policyVersion', 'evidenceCommitmentDigest', 'verifiedAt',
] as const)

export const CAPSTONE_LIMITS = Object.freeze({
  defensePassingScorePercent: 80,
  maxLocalReceiptAgeMs: 15 * 60 * 1000,
  maxLocalReceiptFutureSkewMs: 60 * 1000,
  maxUrlLength: 512,
  maxTitleLength: 160,
  maxSummaryLength: 1_200,
  maxCapabilityLabelLength: 120,
  maxPrerequisites: 64,
  maxSourceDependencies: 32,
  maxObjectScanDepth: 24,
  maxTestsCount: 10_000,
  maxFilesChanged: 500,
  maxDiffLines: 100_000,
  minCredentialTtlMs: 60 * 1000,
  maxCredentialTtlMs: 5 * 365 * 86_400_000,
  maxTimestampMs: 8_640_000_000_000_000,
} as const)

export { buildWithdrawnCanonicalUrlIndex, isCanonicalSourceUrlWithdrawn, normalizeCanonicalSourceUrl }
export type { NormalizedWithdrawnUrlIndex }

// ============================================================================
// Pure Utilities: Withdrawal Count & Synchronous FIPS 180-4 SHA-256
// ============================================================================

const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/u
const OPAQUE_OWNER_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/u
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const ZERO_SHA256_HEX_RE = /^0{64}$/u
const GIT_COMMIT_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u
const ARTIFACT_REVISION_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{3,127}$/u
const BRIDGE_SIGNATURE_RE = /^sig_[A-Za-z0-9_-]{32,256}$/u
const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
const COMPETENCE_KEY_ID_RE = /^[a-z0-9][a-z0-9._-]{3,63}$/u
const BASE64URL_RE = /^[A-Za-z0-9_-]{32,512}$/u
const EMAIL_LIKE_RE = /[^@\s]+@[^@\s]+\.[^@\s]+/u

const compareStringsBinary = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const addIssue = (ctx: z.RefinementCtx, path: (string | number)[], message: string): void => {
  ctx.addIssue({ code: 'custom', path, message })
}

export function countWithdrawnCanonicalUrls(
  candidateUrls: readonly string[],
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): number {
  const index = buildWithdrawnCanonicalUrlIndex(withdrawnCanonicalUrls)
  if (index.exactMatches.size === 0 && index.querylessPathMatches.size === 0) return 0
  const matched = new Set<string>()
  for (const url of candidateUrls) {
    if (isCanonicalSourceUrlWithdrawn(url, index)) matched.add(normalizeCanonicalSourceUrl(url).toLowerCase())
  }
  return matched.size
}

const SHA256_K = new Uint32Array([
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
])
const UTF8_ENCODER = new TextEncoder()
const rotr32 = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits))

function sha256HexPure(message: string): string {
  const bytes = UTF8_ENCODER.encode(message)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  const h = new Uint32Array([0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19])
  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const t1 = (hh! + (rotr32(e!, 6) ^ rotr32(e!, 11) ^ rotr32(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + SHA256_K[i]! + w[i]!) >>> 0
      const t2 = ((rotr32(a!, 2) ^ rotr32(a!, 13) ^ rotr32(a!, 22)) + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) >>> 0
      hh = g
      g = f
      f = e
      e = (d! + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    const delta = [a!, b!, c!, d!, e!, f!, g!, hh!]
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + delta[i]!) >>> 0
  }
  return Array.from(h, word => word.toString(16).padStart(8, '0')).join('')
}

// ============================================================================
// Learn Standard #20 Structural Isolation Scanner (`G-03`)
// ============================================================================

export const CAPSTONE_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  'answerKey', 'answerKeys', 'expectedAnswer', 'expectedAnswers', 'expectedResponse',
  'referenceAnswer', 'correctAnswer', 'correctAnswers', 'correctChoice', 'correctOption',
  'correctResponse', 'modelAnswer', 'modelSolution', 'modelSolutions', 'solutionKey',
  'workedSolution', 'h4WorkedSolution', 'rubric', 'rubrics', 'rubricCriteria',
  'rubricCriterion', 'rubricSnapshot', 'assessmentRubric', 'assessmentRubricSnapshot',
  'assessmentContract', 'gradingCriteria', 'gradingCriterion', 'gradingRubric',
  'gradingGuide', 'gradingKey', 'scoringCriteria', 'scoringCriterion', 'scoringRubric',
  'scoringWeights', 'scoringThreshold', 'scoringBinding', 'scoringSpec', 'scoringPrompt',
  'scoringKey', 'criterionResults', 'criterionResult', 'criterionWeights', 'criterionWeight',
  'criterionKeys', 'criteriaKeys', 'essentialCriterionKeys', 'passingScorePercent',
  'passThreshold', 'masteryFormula', 'masteryThreshold', 'weightPercent',
  'allEssentialCriteriaMet', 'scorerNotes', 'heldOutItem', 'heldOutItems', 'heldOutPrompt',
  'heldOutPrompts', 'heldOutQuestion', 'heldOutAssessment', 'unseenPrompt', 'rawStdout',
  'envVars', 'rawFiles', 'rawFolderSecret', 'generatorVersion', 'providerModel', 'providerRequestId',
] as const)

const stripZeroWidthAndNfkc = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '')
const normalizeDisclosureKey = (key: string): string => stripZeroWidthAndNfkc(key).replace(/[_\-.:\s]/gu, '').toLowerCase()
const normalizeSymbolPreservingText = (text: string): string => stripZeroWidthAndNfkc(text).replace(/\s+/gu, ' ').trim().toLowerCase()

const FORBIDDEN_DISCLOSURE_KEY_SET: ReadonlySet<string> = new Set(CAPSTONE_STANDARD_20_FORBIDDEN_KEYS.map(normalizeDisclosureKey))
const EMBEDDED_KEY_TOKEN_RE = /(?:\\*(["'])([A-Za-z_][A-Za-z0-9_.-]{2,64})\\*\1|(?<![A-Za-z0-9])([A-Za-z_][A-Za-z0-9_.-]{2,64}))\s*([:=])/gu
const LATIN_DISCLOSURE_PROSE_RE = /(?<![A-Za-z])(?:answer[\s_.:-]?keys?|expected[\s_.:-]?(?:answers?|responses?|explanations?)|reference[\s_.:-]?answers?|model[\s_.:-]?(?:answers?|solutions?)|solution[\s_.:-]?keys?|worked[\s_.:-]?solutions?|h4[\s_.:-]?worked[\s_.:-]?solutions?|(?:the\s+)?correct\s+(?:answers?|choices?|options?|responses?)\s+(?:is|are|[:=])|rubrics?|(?:grading|scoring|oral|assessment)[\s_.:-]?rubrics?|rubric[\s_.:-]?(?:criteri(?:a|on)|snapshots?)|assessment[\s_.:-]?(?:contracts?|items?|prompts?)|(?:grading|scoring)[\s_.:-]?(?:criteri(?:a|on)|guides?|weights?|thresholds?|tolerances?|specs?|prompts?|bindings?|keys?)|answer[\s_.:-]?tolerances?|passing[\s_.:-]?score[\s_.:-]?percent|mastery[\s_.:-]?(?:formula|threshold)|criteri(?:on|a)[\s_.:-]?(?:results?|weights?|keys?)|essential[\s_.:-]?criteri(?:on|a)(?:[\s_.:-]?keys?)?|scorer[\s_.:-]?notes?|held[\s_.:-]?out[\s_.:-]?(?:items?|prompts?|questions?|assessments?)|unseen[\s_.:-]?prompts?|weight[\s_.:-]?percent|all[\s_.:-]?essential[\s_.:-]?criteri(?:a|on)[\s_.:-]?met)(?![A-Za-z])/iu
const CJK_DISCLOSURE_PROSE_RE = /(?:标准答案|参考答案|正确答案|答案解析|答案钥匙|评分标准|评分细则|给分标准|采分点|打分标准|阅卷标准|评估量规|评分量规|评分表|评分权重|及格分数线|隐藏题|留出题|模範解答|正解キー|採点基準|評価基準|ルーブリック|配点基準|正答例|모범답안|정답지|채점기준|평가기준|루브릭|배점기준)/u
const SYMBOL_OBFUSCATED_DISCLOSURE_RE = /(?<![A-Za-z])(?:a[^\p{L}\p{N}]{0,2}n[^\p{L}\p{N}]{0,2}s[^\p{L}\p{N}]{0,2}w[^\p{L}\p{N}]{0,2}e[^\p{L}\p{N}]{0,2}r[^\p{L}\p{N}]{0,3}k[^\p{L}\p{N}]{0,2}e[^\p{L}\p{N}]{0,2}y|r[^\p{L}\p{N}]{0,2}u[^\p{L}\p{N}]{0,2}b[^\p{L}\p{N}]{0,2}r[^\p{L}\p{N}]{0,2}i[^\p{L}\p{N}]{0,2}c|m[^\p{L}\p{N}]{0,2}o[^\p{L}\p{N}]{0,2}d[^\p{L}\p{N}]{0,2}e[^\p{L}\p{N}]{0,2}l[^\p{L}\p{N}]{0,3}s[^\p{L}\p{N}]{0,2}o[^\p{L}\p{N}]{0,2}l[^\p{L}\p{N}]{0,2}u[^\p{L}\p{N}]{0,2}t[^\p{L}\p{N}]{0,2}i[^\p{L}\p{N}]{0,2}o[^\p{L}\p{N}]{0,2}n)(?![A-Za-z])/iu

export interface CapstoneDisclosureViolation {
  readonly path: string
  readonly kind: 'forbidden_key' | 'forbidden_embedded_key' | 'forbidden_disclosure_prose' | 'forbidden_cjk_disclosure' | 'forbidden_held_out_match' | 'circular_reference' | 'max_depth_exceeded'
  readonly key: string | null
  readonly detail: string
}

export interface CapstoneStandard20ScanOptions {
  readonly maxDepth?: number
  readonly heldOutTexts?: readonly string[]
}

function extractEmbeddedJsonCandidates(text: string): unknown[] {
  const trimmed = text.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return [JSON.parse(trimmed)] }
    catch { /* fall through */ }
  }
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try { return [JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))] }
    catch { /* scanned by regexes */ }
  }
  return []
}

/**
 * Recursively scans all learner/public text fields and nested structures for
 * Learn Standard `#20` violations, including CJK terms, symbol-only held-out
 * prompts, embedded JSON, obfuscated tokens, and cross-field concatenations.
 */
export function detectCapstoneStandard20Violation(
  payload: unknown,
  options: CapstoneStandard20ScanOptions = {},
): readonly CapstoneDisclosureViolation[] {
  const maxDepth = options.maxDepth ?? CAPSTONE_LIMITS.maxObjectScanDepth
  const normalizedHeldOut = (options.heldOutTexts ?? [])
    .map(raw => ({ raw, spaced: normalizeSymbolPreservingText(raw), compact: normalizeSymbolPreservingText(raw).replace(/\s+/gu, '') }))
    .filter(item => item.compact.length >= 2)

  const violations: CapstoneDisclosureViolation[] = []
  const dedupe = new Set<string>()
  const activeAncestors = new WeakSet<object>()
  const collectedStrings: string[] = []

  const record = (violation: CapstoneDisclosureViolation): void => {
    const sig = `${violation.path}|${violation.kind}|${violation.key ?? ''}`
    if (dedupe.has(sig)) return
    dedupe.add(sig)
    violations.push(violation)
  }

  function scanNormalizedText(sanitized: string, path: string, depth: number, parseJson: boolean): void {
    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0
    for (let m = EMBEDDED_KEY_TOKEN_RE.exec(sanitized); m !== null; m = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)) {
      const candidateKey = m[2] ?? m[3]
      if (candidateKey && FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(candidateKey))) {
        record({ path, kind: 'forbidden_embedded_key', key: candidateKey, detail: `Forbidden Learn #20 key "${candidateKey}" detected inside text` })
      }
    }
    const latinMatch = LATIN_DISCLOSURE_PROSE_RE.exec(sanitized)
    if (latinMatch) record({ path, kind: 'forbidden_disclosure_prose', key: latinMatch[0], detail: `Forbidden Learn #20 disclosure phrase "${latinMatch[0]}" detected` })
    const obfMatch = SYMBOL_OBFUSCATED_DISCLOSURE_RE.exec(sanitized)
    if (obfMatch) record({ path, kind: 'forbidden_disclosure_prose', key: obfMatch[0], detail: `Forbidden obfuscated Learn #20 phrase "${obfMatch[0]}" detected` })
    const cjkMatch = CJK_DISCLOSURE_PROSE_RE.exec(sanitized)
    if (cjkMatch) record({ path, kind: 'forbidden_cjk_disclosure', key: cjkMatch[0], detail: `Forbidden Learn #20 CJK disclosure term "${cjkMatch[0]}" detected` })

    if (normalizedHeldOut.length > 0) {
      const spaced = normalizeSymbolPreservingText(sanitized)
      const compact = spaced.replace(/\s+/gu, '')
      for (const heldOut of normalizedHeldOut) {
        if ((heldOut.spaced.length > 0 && spaced.includes(heldOut.spaced)) || compact.includes(heldOut.compact)) {
          record({ path, kind: 'forbidden_held_out_match', key: heldOut.raw.slice(0, 64), detail: 'Held-out assessment or rubric text detected in learner/public surface' })
        }
      }
    }
    if (parseJson && (sanitized.includes('{') || sanitized.includes('['))) {
      for (const parsed of extractEmbeddedJsonCandidates(sanitized)) {
        if (parsed !== null && typeof parsed === 'object') walk(parsed, `${path}<json>`, depth + 1)
      }
    }
  }

  function walk(value: unknown, path: string, depth: number): void {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      const sanitized = stripZeroWidthAndNfkc(value)
      if (!sanitized) return
      collectedStrings.push(sanitized)
      scanNormalizedText(sanitized, path, depth, true)
      return
    }
    if (typeof value !== 'object') return
    if (depth > maxDepth) {
      record({ path, kind: 'max_depth_exceeded', key: null, detail: `Payload nesting exceeded max scan depth (${maxDepth})` })
      return
    }
    if (activeAncestors.has(value)) {
      record({ path, kind: 'circular_reference', key: null, detail: 'Circular object reference rejected fail-closed during Learn #20 scan' })
      return
    }
    activeAncestors.add(value)
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) walk(value[i], `${path}[${i}]`, depth + 1)
        return
      }
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = `${path}.${key}`
        const sanitizedKey = stripZeroWidthAndNfkc(key)
        if (FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(key)) || LATIN_DISCLOSURE_PROSE_RE.test(sanitizedKey) || CJK_DISCLOSURE_PROSE_RE.test(sanitizedKey)) {
          record({ path: nextPath, kind: 'forbidden_key', key, detail: `Forbidden Learn #20 key "${key}" detected` })
        }
        if ((key === 'key' || key === 'id') && typeof entry === 'string' && FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(entry))) {
          record({ path: nextPath, kind: 'forbidden_key', key: entry, detail: `Forbidden Learn #20 identifier "${entry}" detected in "${key}" field` })
        }
        walk(entry, nextPath, depth + 1)
      }
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  walk(payload, '$', 0)
  if (collectedStrings.length >= 2) {
    scanNormalizedText(collectedStrings.join(' '), '$<combined:space>', 0, false)
    scanNormalizedText(collectedStrings.join(''), '$<combined:tight>', 0, false)
    const pairLimit = Math.min(collectedStrings.length - 1, 256)
    for (let i = 0; i < pairLimit; i++) {
      scanNormalizedText(`${collectedStrings[i]!}${collectedStrings[i + 1]!}`, `$<combined:pair[${i}]>`, 0, false)
    }
  }
  return Object.freeze(violations)
}

export function assertCapstoneStandard20Clean(
  payload: unknown,
  label = 'Capstone payload',
  options?: CapstoneStandard20ScanOptions,
): void {
  const violations = detectCapstoneStandard20Violation(payload, options)
  if (violations.length > 0) {
    const first = violations[0]!
    throw new LearnInputValidationError(`${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`)
  }
}

// ============================================================================
// Shared Strict Zod Primitives
// ============================================================================

const safeTextSchema = (min: number, max: number) => z.string()
  .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable constructs')
  .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
  .refine(value => value.length >= min && value.length <= max, `Text length must be between ${min} and ${max} characters`)

const safeNonNegativeIntSchema = (max: number) => z.number()
  .refine(Number.isSafeInteger, 'Value must be a finite safe integer')
  .refine(v => v >= 0 && v <= max, `Value must be within 0..${max}`)

const safeTimestampSchema = z.number()
  .refine(Number.isSafeInteger, 'Timestamp must be a finite safe integer')
  .refine(v => v >= 1 && v <= CAPSTONE_LIMITS.maxTimestampMs, 'Timestamp out of valid UTC ms range')

const stableIdSchema = z.string().regex(STABLE_ID_RE, 'Invalid bounded stable identifier').refine(isSafeMicroLabText, 'Identifier contains prohibited content')
const opaqueOwnerKeySchema = z.string().regex(OPAQUE_OWNER_KEY_RE, 'Owner key must be an opaque identifier (8-128 safe chars)').refine(v => !EMAIL_LIKE_RE.test(v), 'Owner key must not be an email')
const idempotencyKeySchema = z.string().regex(IDEMPOTENCY_KEY_RE, 'Idempotency key must be 8-128 bounded safe chars')
const sha256HexSchema = z.string().regex(SHA256_HEX_RE, 'Digest must be a 64-char lowercase SHA-256 hex string').refine(v => !ZERO_SHA256_HEX_RE.test(v), 'Digest must not be an all-zero placeholder')
const artifactRevisionSchema = z.string().regex(ARTIFACT_REVISION_RE, 'Artifact revision must be an immutable revision pin (4-128 chars)')
const httpsUrlSchema = z.string().max(CAPSTONE_LIMITS.maxUrlLength).refine(isValidMicroLabHttpsUrl, 'URL must be a valid public HTTPS URL without credentials, fragments, or private hosts')
const bridgeSignatureSchema = z.string().regex(BRIDGE_SIGNATURE_RE, 'Signature must match signed budds-bridge receipt format')
const credentialRefSchema = z.string().regex(CREDENTIAL_REF_RE, 'Credential ref must be an opaque cred_* identifier').refine(v => !EMAIL_LIKE_RE.test(v), 'Credential ref must not contain emails')
const competenceKeyIdSchema = z.string().regex(COMPETENCE_KEY_ID_RE, 'Key ID must match versioned lowercase key identifier format')

// ============================================================================
// Pillar 1 — Applied Capstones (`mode: 'apply'`) & `budds-bridge` Verification
// ============================================================================

export const capstoneSourceDependencySchema = z.object({
  canonicalUrl: httpsUrlSchema,
  sourceSnapshotId: stableIdSchema,
}).strict()
export type CapstoneSourceDependency = z.infer<typeof capstoneSourceDependencySchema>

export const capstoneDeliverableAttachmentSchema = z.object({
  mode: z.literal(LEARN_M5_CAPSTONE_MODE),
  capstoneId: stableIdSchema,
  ownerKey: opaqueOwnerKeySchema,
  milestoneId: stableIdSchema,
  objectiveId: stableIdSchema,
  kind: z.enum(CAPSTONE_DELIVERABLE_KINDS),
  title: safeTextSchema(3, CAPSTONE_LIMITS.maxTitleLength),
  summary: safeTextSchema(10, CAPSTONE_LIMITS.maxSummaryLength),
  artifactUrl: httpsUrlSchema.optional(),
  revisionPinKind: z.enum(CAPSTONE_REVISION_PIN_KINDS),
  artifactRevision: artifactRevisionSchema,
  attachedAtMs: safeTimestampSchema,
}).strict().superRefine((deliverable, ctx) => {
  if (deliverable.kind === 'github_repo') {
    if (deliverable.artifactUrl === undefined) addIssue(ctx, ['artifactUrl'], 'github_repo deliverables require a validated HTTPS artifactUrl')
    if (deliverable.revisionPinKind !== 'git_commit_sha') addIssue(ctx, ['revisionPinKind'], 'github_repo deliverables must pin an immutable git_commit_sha revision')
  }
  if (deliverable.revisionPinKind === 'git_commit_sha' && !GIT_COMMIT_SHA_RE.test(deliverable.artifactRevision)) {
    addIssue(ctx, ['artifactRevision'], 'git_commit_sha artifactRevision must be a 40- or 64-character lowercase hex commit SHA')
  }
  if (deliverable.revisionPinKind === 'content_sha256' && !SHA256_HEX_RE.test(deliverable.artifactRevision)) {
    addIssue(ctx, ['artifactRevision'], 'content_sha256 artifactRevision must be a 64-character lowercase SHA-256 hex digest')
  }
  const violations = detectCapstoneStandard20Violation({ title: deliverable.title, summary: deliverable.summary })
  if (violations.length > 0) addIssue(ctx, ['summary'], `Deliverable text failed Learn Standard #20 check: ${violations[0]!.detail}`)
})
export type CapstoneDeliverableAttachment = z.infer<typeof capstoneDeliverableAttachmentSchema>

/** Authenticated `budds-bridge` local test receipt; strictly excludes raw files, env vars, secrets, and raw stdout. */
export const capstoneLocalLabSummarySchema = z.object({
  contractVersion: z.literal(LEARN_M5_CAPSTONE_CONTRACT_VERSION),
  lane: z.literal('budds_bridge'),
  ownerKey: opaqueOwnerKeySchema,
  capstoneId: stableIdSchema,
  objectiveId: stableIdSchema,
  artifactRevision: artifactRevisionSchema,
  approvedTestManifestDigest: sha256HexSchema,
  assessmentRevision: z.number().int().min(1).max(1_000_000),
  idempotencyKey: idempotencyKeySchema,
  runner: z.enum(CAPSTONE_LOCAL_LAB_RUNNERS),
  passedCount: safeNonNegativeIntSchema(CAPSTONE_LIMITS.maxTestsCount),
  failedCount: safeNonNegativeIntSchema(CAPSTONE_LIMITS.maxTestsCount),
  stdoutSha256: sha256HexSchema,
  diffStats: z.object({
    filesChanged: safeNonNegativeIntSchema(CAPSTONE_LIMITS.maxFilesChanged),
    insertions: safeNonNegativeIntSchema(CAPSTONE_LIMITS.maxDiffLines),
    deletions: safeNonNegativeIntSchema(CAPSTONE_LIMITS.maxDiffLines),
  }).strict(),
  executedAtMs: safeTimestampSchema,
  signedAtMs: safeTimestampSchema,
  expiresAtMs: safeTimestampSchema,
  signature: bridgeSignatureSchema,
}).strict().superRefine((receipt, ctx) => {
  if (receipt.passedCount + receipt.failedCount < 1) addIssue(ctx, ['passedCount'], 'Local test verification receipt must execute at least one test')
  if (receipt.signedAtMs < receipt.executedAtMs) addIssue(ctx, ['signedAtMs'], 'signedAtMs must be >= executedAtMs')
  if (receipt.expiresAtMs <= receipt.signedAtMs) addIssue(ctx, ['expiresAtMs'], 'expiresAtMs must be strictly greater than signedAtMs')
  if (receipt.expiresAtMs - receipt.signedAtMs > CAPSTONE_LIMITS.maxLocalReceiptAgeMs) {
    addIssue(ctx, ['expiresAtMs'], `Local receipt freshness window exceeds ${CAPSTONE_LIMITS.maxLocalReceiptAgeMs}ms`)
  }
})
export type CapstoneLocalLabSummary = z.infer<typeof capstoneLocalLabSummarySchema>

const CAPSTONE_STATE_ORDER: Readonly<Record<CapstoneLifecycleState, number>> = Object.freeze({
  artifact_attached: 0, local_outcome_recorded: 1, defense_pending: 2, defense_scored: 3, capstone_awarded: 4,
})
const ALLOWED_CAPSTONE_TRANSITIONS: Readonly<Record<CapstoneLifecycleState, ReadonlySet<CapstoneLifecycleState>>> = Object.freeze({
  artifact_attached: new Set<CapstoneLifecycleState>(['local_outcome_recorded', 'defense_pending']),
  local_outcome_recorded: new Set<CapstoneLifecycleState>(['defense_pending']),
  defense_pending: new Set<CapstoneLifecycleState>(['defense_scored']),
  defense_scored: new Set<CapstoneLifecycleState>(['capstone_awarded']),
  capstone_awarded: new Set<CapstoneLifecycleState>([]),
})

export type CapstoneStateTransitionReason =
  | 'valid_transition' | 'invalid_from_state' | 'invalid_to_state' | 'self_transition_not_allowed'
  | 'terminal_state_locked' | 'backward_transition_not_allowed' | 'defense_gate_skip_not_allowed'

export interface CapstoneStateTransitionResult {
  readonly allowed: boolean
  readonly from: string
  readonly to: string
  readonly reason: CapstoneStateTransitionReason
}

export function validateCapstoneStateTransition(from: string, to: string): CapstoneStateTransitionResult {
  if (!Object.hasOwn(CAPSTONE_STATE_ORDER, from)) return Object.freeze({ allowed: false, from, to, reason: 'invalid_from_state' })
  if (!Object.hasOwn(CAPSTONE_STATE_ORDER, to)) return Object.freeze({ allowed: false, from, to, reason: 'invalid_to_state' })
  const typedFrom = from as CapstoneLifecycleState
  const typedTo = to as CapstoneLifecycleState
  if (typedFrom === typedTo) return Object.freeze({ allowed: false, from, to, reason: 'self_transition_not_allowed' })
  if (typedFrom === 'capstone_awarded') return Object.freeze({ allowed: false, from, to, reason: 'terminal_state_locked' })
  if (CAPSTONE_STATE_ORDER[typedTo] < CAPSTONE_STATE_ORDER[typedFrom]) return Object.freeze({ allowed: false, from, to, reason: 'backward_transition_not_allowed' })
  if (!ALLOWED_CAPSTONE_TRANSITIONS[typedFrom].has(typedTo)) return Object.freeze({ allowed: false, from, to, reason: 'defense_gate_skip_not_allowed' })
  return Object.freeze({ allowed: true, from, to, reason: 'valid_transition' })
}

export const recordLocalCapstoneOutcomeInputSchema = z.object({
  currentState: z.enum(CAPSTONE_LIFECYCLE_STATES),
  expectedOwnerKey: opaqueOwnerKeySchema,
  expectedCapstoneId: stableIdSchema,
  expectedObjectiveId: stableIdSchema,
  expectedArtifactRevision: artifactRevisionSchema,
  expectedApprovedTestManifestDigest: sha256HexSchema,
  expectedAssessmentRevision: z.number().int().min(1).max(1_000_000),
  nowMs: safeTimestampSchema,
  bridgeSignatureVerified: z.boolean(),
  localLabSummary: capstoneLocalLabSummarySchema,
}).strict()
export type RecordLocalCapstoneOutcomeInput = z.infer<typeof recordLocalCapstoneOutcomeInputSchema>

export type LocalCapstoneOutcomeReason =
  | 'recorded_awaiting_sealed_defense' | 'invalid_state_transition' | 'bridge_signature_unverified'
  | 'owner_key_mismatch' | 'capstone_id_mismatch' | 'objective_id_mismatch'
  | 'artifact_revision_mismatch' | 'test_manifest_digest_mismatch' | 'assessment_revision_mismatch'
  | 'receipt_future_dated' | 'receipt_expired' | 'receipt_stale'

export interface LocalCapstoneOutcomeResult {
  readonly accepted: boolean
  readonly awardsMastery: false
  readonly nextState: CapstoneLifecycleState
  readonly reason: LocalCapstoneOutcomeReason
  readonly allLocalTestsPassed: boolean
  readonly passedCount: number
  readonly failedCount: number
  readonly idempotencyKey: string
  readonly nextRequiredAction: 'start_sealed_defense' | 'resolve_local_verification_error'
}

/** Authoritative Award Separation: ALWAYS returns `awardsMastery: false`. */
export function recordLocalCapstoneOutcome(rawInput: RecordLocalCapstoneOutcomeInput): LocalCapstoneOutcomeResult {
  const input = recordLocalCapstoneOutcomeInputSchema.parse(rawInput)
  const { localLabSummary: summary } = input
  const allLocalTestsPassed = summary.failedCount === 0 && summary.passedCount > 0
  const reject = (reason: LocalCapstoneOutcomeReason): LocalCapstoneOutcomeResult => Object.freeze({
    accepted: false, awardsMastery: false as const, nextState: input.currentState, reason,
    allLocalTestsPassed, passedCount: summary.passedCount, failedCount: summary.failedCount,
    idempotencyKey: summary.idempotencyKey, nextRequiredAction: 'resolve_local_verification_error' as const,
  })

  if (!validateCapstoneStateTransition(input.currentState, 'local_outcome_recorded').allowed) return reject('invalid_state_transition')
  if (!input.bridgeSignatureVerified) return reject('bridge_signature_unverified')
  if (summary.ownerKey !== input.expectedOwnerKey) return reject('owner_key_mismatch')
  if (summary.capstoneId !== input.expectedCapstoneId) return reject('capstone_id_mismatch')
  if (summary.objectiveId !== input.expectedObjectiveId) return reject('objective_id_mismatch')
  if (summary.artifactRevision !== input.expectedArtifactRevision) return reject('artifact_revision_mismatch')
  if (summary.approvedTestManifestDigest !== input.expectedApprovedTestManifestDigest) return reject('test_manifest_digest_mismatch')
  if (summary.assessmentRevision !== input.expectedAssessmentRevision) return reject('assessment_revision_mismatch')
  if (summary.signedAtMs > input.nowMs + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs) return reject('receipt_future_dated')
  if (input.nowMs >= summary.expiresAtMs) return reject('receipt_expired')
  if (input.nowMs - summary.signedAtMs > CAPSTONE_LIMITS.maxLocalReceiptAgeMs) return reject('receipt_stale')

  return Object.freeze({
    accepted: true, awardsMastery: false as const, nextState: 'local_outcome_recorded' as const,
    reason: 'recorded_awaiting_sealed_defense' as const, allLocalTestsPassed,
    passedCount: summary.passedCount, failedCount: summary.failedCount,
    idempotencyKey: summary.idempotencyKey, nextRequiredAction: 'start_sealed_defense' as const,
  })
}

export const capstonePrerequisiteRungSchema = z.object({
  objectiveId: stableIdSchema,
  rung: z.enum(CAPSTONE_PHASE_E_MASTERY_RUNGS),
  liveReadiness: z.boolean(),
  evidenceAvailability: z.enum(CAPSTONE_EVIDENCE_AVAILABILITIES),
}).strict()
export type CapstonePrerequisiteRung = z.infer<typeof capstonePrerequisiteRungSchema>

export const capstoneSealedDefenseVerdictSchema = z.object({
  submissionId: stableIdSchema,
  attemptId: stableIdSchema,
  caseId: stableIdSchema,
  assessmentRevision: z.number().int().min(1).max(1_000_000),
  authoritative: z.boolean(),
  scoringStatus: z.enum(['scored', 'pending', 'failed']),
  assistanceState: z.enum(CAPSTONE_DEFENSE_ASSISTANCE_STATES),
  scorePercent: safeNonNegativeIntSchema(100),
  allEssentialCriteriaMet: z.boolean(),
  provenanceTier: z.enum(CAPSTONE_DEFENSE_PROVENANCE_TIERS),
  t0EvidenceChainValid: z.boolean(),
  sourceDependencies: z.array(capstoneSourceDependencySchema).min(1).max(CAPSTONE_LIMITS.maxSourceDependencies),
  scoredAtMs: safeTimestampSchema,
}).strict()
export type CapstoneSealedDefenseVerdict = z.infer<typeof capstoneSealedDefenseVerdictSchema>

export const capstoneAwardEligibilityInputSchema = z.object({
  currentState: z.enum(CAPSTONE_LIFECYCLE_STATES),
  deliverable: capstoneDeliverableAttachmentSchema,
  milestonePrerequisites: z.array(capstonePrerequisiteRungSchema).min(1).max(CAPSTONE_LIMITS.maxPrerequisites)
    .refine(items => new Set(items.map(i => i.objectiveId)).size === items.length, 'Duplicate objectiveId in milestonePrerequisites'),
  sealedDefense: capstoneSealedDefenseVerdictSchema,
  capabilityLabel: safeTextSchema(3, CAPSTONE_LIMITS.maxCapabilityLabelLength),
  milestoneTitle: safeTextSchema(3, CAPSTONE_LIMITS.maxTitleLength),
  learnerFacingTexts: z.record(z.string(), z.string()).optional(),
  withdrawnCanonicalUrls: z.array(z.string()).optional(),
  heldOutTexts: z.array(z.string()).optional(),
}).strict()
export type CapstoneAwardEligibilityInput = z.infer<typeof capstoneAwardEligibilityInputSchema>

export type CapstoneAwardBlockingReason =
  | 'invalid_lifecycle_state' | 'prerequisite_not_retained' | 'prerequisite_not_live_ready'
  | 'prerequisite_evidence_unavailable' | 'defense_not_authoritative' | 'defense_not_scored'
  | 'defense_not_unassisted' | 'defense_score_below_threshold' | 'defense_essential_criteria_unmet'
  | 'defense_t0_evidence_chain_invalid' | 'backing_source_withdrawn' | 'standard_20_violation'

export interface CapstoneAwardEligibilityResult {
  readonly eligible: boolean
  readonly nextState: CapstoneLifecycleState
  readonly blockingReasons: readonly CapstoneAwardBlockingReason[]
  readonly withdrawnSourceCount: number
  readonly disclosureViolations: readonly CapstoneDisclosureViolation[]
}

export function evaluateCapstoneAwardEligibility(rawInput: CapstoneAwardEligibilityInput): CapstoneAwardEligibilityResult {
  const input = capstoneAwardEligibilityInputSchema.parse(rawInput)
  const reasons = new Set<CapstoneAwardBlockingReason>()

  if (!validateCapstoneStateTransition(input.currentState, 'capstone_awarded').allowed) reasons.add('invalid_lifecycle_state')
  for (const prereq of input.milestonePrerequisites) {
    if (prereq.rung !== 'retained') reasons.add('prerequisite_not_retained')
    if (!prereq.liveReadiness) reasons.add('prerequisite_not_live_ready')
    if (prereq.evidenceAvailability !== 'available') reasons.add('prerequisite_evidence_unavailable')
  }

  const { sealedDefense: defense } = input
  if (!defense.authoritative) reasons.add('defense_not_authoritative')
  if (defense.scoringStatus !== 'scored') reasons.add('defense_not_scored')
  if (defense.assistanceState !== 'unassisted') reasons.add('defense_not_unassisted')
  if (defense.scorePercent < CAPSTONE_LIMITS.defensePassingScorePercent) reasons.add('defense_score_below_threshold')
  if (!defense.allEssentialCriteriaMet) reasons.add('defense_essential_criteria_unmet')
  if (defense.provenanceTier !== 'T0' || !defense.t0EvidenceChainValid) reasons.add('defense_t0_evidence_chain_invalid')

  const withdrawnSourceCount = countWithdrawnCanonicalUrls(defense.sourceDependencies.map(d => d.canonicalUrl), input.withdrawnCanonicalUrls)
  if (withdrawnSourceCount > 0) reasons.add('backing_source_withdrawn')

  const disclosureViolations = detectCapstoneStandard20Violation(
    {
      deliverableTitle: input.deliverable.title,
      deliverableSummary: input.deliverable.summary,
      capabilityLabel: input.capabilityLabel,
      milestoneTitle: input.milestoneTitle,
      ...(input.learnerFacingTexts !== undefined ? { learnerFacingTexts: input.learnerFacingTexts } : {}),
    },
    input.heldOutTexts ? { heldOutTexts: input.heldOutTexts } : undefined,
  )
  if (disclosureViolations.length > 0) reasons.add('standard_20_violation')

  const blockingReasons = Object.freeze([...reasons])
  const eligible = blockingReasons.length === 0
  return Object.freeze({ eligible, nextState: eligible ? 'capstone_awarded' : input.currentState, blockingReasons, withdrawnSourceCount, disclosureViolations })
}

// ============================================================================
// Pillar 2 — Cryptographically Anchored Verifiable Competence Links
// ============================================================================

function validateCompetenceClaimInvariants(
  claim: { readonly capabilityLabel: string, readonly milestoneTitle: string, readonly awardedAt: number, readonly issuedAt: number, readonly expiresAt: number },
  ctx: z.RefinementCtx,
): void {
  if (claim.issuedAt < claim.awardedAt) addIssue(ctx, ['issuedAt'], 'issuedAt must be >= awardedAt')
  if (claim.expiresAt <= claim.issuedAt) addIssue(ctx, ['expiresAt'], 'expiresAt must be strictly greater than issuedAt')
  const ttlMs = claim.expiresAt - claim.issuedAt
  if (ttlMs < CAPSTONE_LIMITS.minCredentialTtlMs || ttlMs > CAPSTONE_LIMITS.maxCredentialTtlMs) addIssue(ctx, ['expiresAt'], 'Credential TTL out of bounds')
  const violations = detectCapstoneStandard20Violation({ capabilityLabel: claim.capabilityLabel, milestoneTitle: claim.milestoneTitle })
  if (violations.length > 0) addIssue(ctx, ['capabilityLabel'], `Competence claim failed Learn Standard #20 check: ${violations[0]!.detail}`)
}

const competenceClaimShape = {
  schemaVersion: z.literal(COMPETENCE_LINK_SCHEMA_VERSION),
  issuer: z.literal(COMPETENCE_LINK_ISSUER),
  credentialRef: credentialRefSchema,
  keyId: competenceKeyIdSchema,
  capabilityLabel: safeTextSchema(3, CAPSTONE_LIMITS.maxCapabilityLabelLength),
  milestoneTitle: safeTextSchema(3, CAPSTONE_LIMITS.maxTitleLength),
  awardedAt: safeTimestampSchema,
  issuedAt: safeTimestampSchema,
  expiresAt: safeTimestampSchema,
  policyVersion: z.literal(LEARN_M5_CAPSTONE_CONTRACT_VERSION),
  evidenceCommitmentDigest: sha256HexSchema,
} as const

export const verifiableCompetenceClaimSchema = z.object(competenceClaimShape).strict().superRefine(validateCompetenceClaimInvariants)
export type VerifiableCompetenceClaim = z.infer<typeof verifiableCompetenceClaimSchema>

export const canonicalCompetenceSigningPayloadSchema = z.object(competenceClaimShape).strict().superRefine(validateCompetenceClaimInvariants)
export type CanonicalCompetenceSigningPayload = z.infer<typeof canonicalCompetenceSigningPayloadSchema>

export const signedCompetenceEnvelopeSchema = z.object({
  payload: canonicalCompetenceSigningPayloadSchema,
  signatureAlgorithm: z.enum(COMPETENCE_SIGNING_ALGORITHMS),
  signature: z.string().regex(BASE64URL_RE, 'Signature must be a valid base64url asymmetric signature'),
}).strict()
export type SignedCompetenceEnvelope = z.infer<typeof signedCompetenceEnvelopeSchema>

export const canonicalizeCompetencePayload = (payload: CanonicalCompetenceSigningPayload): string =>
  serializeCanonicalPhaseFJson(canonicalCompetenceSigningPayloadSchema.parse(payload))

export const computeCompetencePayloadDigest = (payload: CanonicalCompetenceSigningPayload): string =>
  sha256HexPure(canonicalizeCompetencePayload(payload))

export const evidenceCommitmentInputSchema = z.object({
  policyVersion: z.literal(LEARN_M5_CAPSTONE_CONTRACT_VERSION),
  capstoneId: stableIdSchema,
  milestoneId: stableIdSchema,
  artifactRevision: artifactRevisionSchema,
  defenseSubmissionId: stableIdSchema,
  defenseAttemptId: stableIdSchema,
  defenseCaseId: stableIdSchema,
  prerequisiteObjectiveIds: z.array(stableIdSchema).min(1).max(CAPSTONE_LIMITS.maxPrerequisites),
  sourceSnapshotDigests: z.array(sha256HexSchema).min(1).max(CAPSTONE_LIMITS.maxSourceDependencies),
}).strict()
export type EvidenceCommitmentInput = z.infer<typeof evidenceCommitmentInputSchema>

export function computeEvidenceCommitmentDigest(rawInput: EvidenceCommitmentInput): string {
  const input = evidenceCommitmentInputSchema.parse(rawInput)
  return sha256HexPure(serializeCanonicalPhaseFJson({
    policyVersion: input.policyVersion,
    capstoneId: input.capstoneId,
    milestoneId: input.milestoneId,
    artifactRevision: input.artifactRevision,
    defenseSubmissionId: input.defenseSubmissionId,
    defenseAttemptId: input.defenseAttemptId,
    defenseCaseId: input.defenseCaseId,
    prerequisiteObjectiveIds: [...new Set(input.prerequisiteObjectiveIds)].sort(compareStringsBinary),
    sourceSnapshotDigests: [...new Set(input.sourceSnapshotDigests)].sort(compareStringsBinary),
  }))
}

export const competenceKeyRegistryEntrySchema = z.object({
  keyId: competenceKeyIdSchema,
  algorithm: z.enum(COMPETENCE_SIGNING_ALGORITHMS),
  status: z.enum(COMPETENCE_KEY_STATUSES),
  publicKeySpkiBase64Url: z.string().regex(BASE64URL_RE, 'Public key must be a valid base64url SPKI encoding'),
  activatedAtMs: safeTimestampSchema,
  rotatedAtMs: safeTimestampSchema.optional(),
  retiredAtMs: safeTimestampSchema.optional(),
  revokedAtMs: safeTimestampSchema.optional(),
}).strict().superRefine((entry, ctx) => {
  if (entry.rotatedAtMs !== undefined && entry.rotatedAtMs < entry.activatedAtMs) addIssue(ctx, ['rotatedAtMs'], 'rotatedAtMs must be >= activatedAtMs')
  if (entry.status === 'active' && (entry.retiredAtMs !== undefined || entry.revokedAtMs !== undefined)) addIssue(ctx, ['status'], 'active key cannot carry retiredAtMs or revokedAtMs')
  if (entry.status === 'retired' && (entry.retiredAtMs === undefined || entry.retiredAtMs < entry.activatedAtMs)) addIssue(ctx, ['retiredAtMs'], 'retired key requires retiredAtMs >= activatedAtMs')
  if (entry.status === 'revoked' && (entry.revokedAtMs === undefined || entry.revokedAtMs < entry.activatedAtMs)) addIssue(ctx, ['revokedAtMs'], 'revoked key requires revokedAtMs >= activatedAtMs')
})
export type CompetenceKeyRegistryEntry = z.infer<typeof competenceKeyRegistryEntrySchema>

export interface CompetenceKeyStatusEvaluation {
  readonly keyId: string
  readonly status: CompetenceKeyStatus
  readonly canSign: boolean
  readonly canVerify: boolean
  readonly reason: 'active_signing_key' | 'verify_only_rotated_key' | 'signing_key_retired' | 'signing_key_revoked'
}

export function evaluateCompetenceKeyStatus(rawEntry: CompetenceKeyRegistryEntry): CompetenceKeyStatusEvaluation {
  const entry = competenceKeyRegistryEntrySchema.parse(rawEntry)
  if (entry.status === 'active') return Object.freeze({ keyId: entry.keyId, status: entry.status, canSign: true, canVerify: true, reason: 'active_signing_key' })
  if (entry.status === 'verify_only') return Object.freeze({ keyId: entry.keyId, status: entry.status, canSign: false, canVerify: true, reason: 'verify_only_rotated_key' })
  if (entry.status === 'retired') return Object.freeze({ keyId: entry.keyId, status: entry.status, canSign: false, canVerify: false, reason: 'signing_key_retired' })
  return Object.freeze({ keyId: entry.keyId, status: entry.status, canSign: false, canVerify: false, reason: 'signing_key_revoked' })
}

export const competenceLiveAuthoritySchema = z.object({
  ownerDeleted: z.boolean(),
  credentialRevoked: z.boolean(),
  previouslyRevokedOrWithdrawn: z.boolean(),
  phaseELadderReady: z.boolean(),
  allPrerequisitesRetained: z.boolean(),
  backingSourceUrls: z.array(httpsUrlSchema).max(CAPSTONE_LIMITS.maxSourceDependencies),
}).strict()
export type CompetenceLiveAuthority = z.infer<typeof competenceLiveAuthoritySchema>

export const competenceVerificationInputSchema = z.object({
  claim: verifiableCompetenceClaimSchema,
  signatureVerified: z.boolean(),
  keyRegistry: z.array(competenceKeyRegistryEntrySchema).max(64)
    .refine(entries => new Set(entries.map(e => e.keyId)).size === entries.length, 'Duplicate keyId entries in keyRegistry are not allowed'),
  liveAuthority: competenceLiveAuthoritySchema,
  nowMs: safeTimestampSchema,
  withdrawnCanonicalUrls: z.array(z.string()).optional(),
  heldOutTexts: z.array(z.string()).optional(),
}).strict()
export type CompetenceVerificationInput = z.infer<typeof competenceVerificationInputSchema>

export type CompetenceVerificationReason =
  | 'verified' | 'owner_deleted' | 'unknown_signing_key' | 'signing_key_revoked' | 'signing_key_retired'
  | 'invalid_signature' | 'credential_revoked' | 'prior_revocation_requires_reissuance'
  | 'credential_expired' | 'credential_not_yet_valid' | 'phase_e_ladder_not_ready'
  | 'missing_backing_sources' | 'backing_source_withdrawn' | 'standard_20_violation'

export type PublicCompetenceVerificationProjection =
  | Readonly<{
      schemaVersion: typeof COMPETENCE_LINK_SCHEMA_VERSION
      issuer: typeof COMPETENCE_LINK_ISSUER
      credentialRef: string
      keyId: string
      status: 'verified'
      verified: true
      reason: 'verified'
      reissuanceRequired: false
      capabilityLabel: string
      milestoneTitle: string
      awardedAt: number
      issuedAt: number
      expiresAt: number
      policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
      evidenceCommitmentDigest: string
      verifiedAt: number
    }>
  | Readonly<{
      schemaVersion: typeof COMPETENCE_LINK_SCHEMA_VERSION
      issuer: typeof COMPETENCE_LINK_ISSUER
      credentialRef: string
      status: Exclude<CompetenceVerificationStatus, 'verified'>
      verified: false
      reason: Exclude<CompetenceVerificationReason, 'verified'>
      reissuanceRequired: boolean
      verifiedAt: number
    }>

/**
 * Zero-PII public verifier projection with live fail-closed authority checks.
 * Strictly emits allowlisted public fields only; previously revoked/withdrawn
 * credentials never auto-resurrect (`reissuanceRequired: true`).
 */
export function projectPublicCompetenceVerification(
  rawInput: CompetenceVerificationInput,
): PublicCompetenceVerificationProjection {
  const input = competenceVerificationInputSchema.parse(rawInput)
  const { claim, liveAuthority, nowMs } = input
  const failClosed = (
    status: Exclude<CompetenceVerificationStatus, 'verified'>,
    reason: Exclude<CompetenceVerificationReason, 'verified'>,
    reissuanceRequired: boolean,
  ): PublicCompetenceVerificationProjection => Object.freeze({
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    issuer: COMPETENCE_LINK_ISSUER,
    credentialRef: claim.credentialRef,
    status,
    verified: false as const,
    reason,
    reissuanceRequired,
    verifiedAt: nowMs,
  })

  if (liveAuthority.ownerDeleted) return failClosed('unavailable', 'owner_deleted', true)
  const keyEntry = input.keyRegistry.find(entry => entry.keyId === claim.keyId)
  if (!keyEntry) return failClosed('invalid', 'unknown_signing_key', true)
  const keyEval = evaluateCompetenceKeyStatus(keyEntry)
  if (!keyEval.canVerify) return keyEval.status === 'revoked' ? failClosed('revoked', 'signing_key_revoked', true) : failClosed('unavailable', 'signing_key_retired', true)
  if (!input.signatureVerified) return failClosed('invalid', 'invalid_signature', true)
  if (liveAuthority.credentialRevoked) return failClosed('revoked', 'credential_revoked', true)
  if (liveAuthority.previouslyRevokedOrWithdrawn) return failClosed('revoked', 'prior_revocation_requires_reissuance', true)
  if (nowMs >= claim.expiresAt) return failClosed('expired', 'credential_expired', true)
  if (nowMs < claim.issuedAt) return failClosed('invalid', 'credential_not_yet_valid', false)
  if (!liveAuthority.phaseELadderReady || !liveAuthority.allPrerequisitesRetained) return failClosed('unavailable', 'phase_e_ladder_not_ready', true)
  if (liveAuthority.backingSourceUrls.length === 0) return failClosed('unavailable', 'missing_backing_sources', true)
  if (countWithdrawnCanonicalUrls(liveAuthority.backingSourceUrls, input.withdrawnCanonicalUrls) > 0) return failClosed('revoked', 'backing_source_withdrawn', true)

  const disclosureViolations = detectCapstoneStandard20Violation(
    { capabilityLabel: claim.capabilityLabel, milestoneTitle: claim.milestoneTitle },
    input.heldOutTexts ? { heldOutTexts: input.heldOutTexts } : undefined,
  )
  if (disclosureViolations.length > 0) return failClosed('unavailable', 'standard_20_violation', true)

  return Object.freeze({
    schemaVersion: claim.schemaVersion,
    issuer: claim.issuer,
    credentialRef: claim.credentialRef,
    keyId: claim.keyId,
    status: 'verified' as const,
    verified: true as const,
    reason: 'verified' as const,
    reissuanceRequired: false as const,
    capabilityLabel: claim.capabilityLabel,
    milestoneTitle: claim.milestoneTitle,
    awardedAt: claim.awardedAt,
    issuedAt: claim.issuedAt,
    expiresAt: claim.expiresAt,
    policyVersion: claim.policyVersion,
    evidenceCommitmentDigest: claim.evidenceCommitmentDigest,
    verifiedAt: nowMs,
  })
}
