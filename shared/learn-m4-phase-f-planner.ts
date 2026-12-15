import { z } from 'zod'
import { LearnInputValidationError } from './learn-v2-errors'

/**
 * Milestone M4-07A — Pure Phase F Next-Move Planner (ADR-0015) &
 * Milestone-Bound Sequencing Experiment (ADR-0016) Contracts.
 *
 * 100% module-load-pure TypeScript + Zod v4 module with ZERO `convex/values`,
 * Convex, Nitro, Vue, DOM, Node-only, network, or `Math.random()` usage.
 *
 * Governing invariants:
 * - Default-off server capability gate: `LEARN_M4_PHASE_F_CAPABILITIES` and
 *   `HAS_M4_PHASE_F_CAPABILITIES` ship strictly literal `false`.
 * - ADR-0015 (Freeze Learn next-move decisions independently of activity content):
 *   bounded versioned snapshots strictly separated from Learner Brief and
 *   generated activity content; immutable teaching-epoch binding; canonical
 *   snapshot digest; live-authority point-of-use validation (unstarted work
 *   invalidates & replans, admitted/submitted work resumes original pins under
 *   live authority, withdrawn sources or revoked authority fail closed); exact
 *   replay that never silently fabricates a new move when inputs or policy
 *   version can no longer reproduce the recorded decision.
 * - ADR-0016 (Bind sequencing experiments to Milestone Revisions):
 *   deterministic immutable per-(learnerKey, milestoneRevisionId, analysisVersion,
 *   randomizationSalt) assignment; single pre-named measurement objective before
 *   cold delivery/assignment; graph-successor linkage preserving original arm
 *   without re-randomization; separate delivered-exposure record; Intention-To-Treat
 *   (ITT) population retention including untreated and missing-outcome rows;
 *   frozen preregistration bounds; learner-clustered Day-30 Verified Learning Gain
 *   mean difference and CR1 cluster-robust standard error.
 * - Canonical rights-withdrawal fail-closed (`G-01`) matching
 *   `shared/learn-m4-microlabs.ts` URL normalization.
 * - Learn Standard `#20` structural isolation (`G-03`) via `.strict()` schemas
 *   and recursive forbidden-disclosure scanning.
 */

// ============================================================================
// Policy, Capability & Closed-Set Constants
// ============================================================================

export const LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION = 'learn-v2.m4-phase-f-planner.v1' as const
export const LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION = 'learn-v2.m4-sequencing-exp.v1' as const

export const LEARN_M4_PHASE_F_SUPPORTED_REPLAY_POLICY_VERSIONS = Object.freeze([
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
] as const)
export type PhaseFSupportedReplayPolicyVersion = typeof LEARN_M4_PHASE_F_SUPPORTED_REPLAY_POLICY_VERSIONS[number]

export const LEARN_M4_PHASE_F_CAPABILITIES = Object.freeze({
  nextMovePlanner: false,
  milestoneSequencingExperiment: false,
} as const)

export const HAS_M4_PHASE_F_CAPABILITIES = false as const

export function isPhaseFNextMovePlannerEnabled(): boolean {
  return LEARN_M4_PHASE_F_CAPABILITIES.nextMovePlanner
}

export function isPhaseFMilestoneSequencingExperimentEnabled(): boolean {
  return LEARN_M4_PHASE_F_CAPABILITIES.milestoneSequencingExperiment
}

/**
 * Aligned with `LEARN_MASTERY_LADDER_RUNGS` in `shared/learn-v2-mastery-ladder.ts`
 * without importing `convex/values` into this pure module.
 */
export const PHASE_F_MASTERY_LADDER_RUNGS = Object.freeze([
  'unseen',
  'practising',
  'independent',
  'retained',
  'needs_review',
] as const)
export type PhaseFMasteryLadderRung = typeof PHASE_F_MASTERY_LADDER_RUNGS[number]

export const PHASE_F_EVIDENCE_AVAILABILITIES = Object.freeze([
  'available',
  'stale',
  'evidence_unavailable',
  'source_withdrawn_suppressed',
] as const)
export type PhaseFEvidenceAvailability = typeof PHASE_F_EVIDENCE_AVAILABILITIES[number]

export const PHASE_F_NEXT_MOVES = Object.freeze([
  'guided_explanation',
  'worked_example',
  'interactive_microlab',
  'independent_practice',
  'spaced_retrieval_check',
  'remediation_targeted',
  'held_out_transfer_check',
] as const)
export type PhaseFNextMove = typeof PHASE_F_NEXT_MOVES[number]

export const PHASE_F_WORK_STATES = Object.freeze([
  'unstarted',
  'admitted',
  'submitted',
] as const)
export type PhaseFWorkState = typeof PHASE_F_WORK_STATES[number]

export const PHASE_F_SEQUENCING_ARMS = Object.freeze([
  'fixed',
  'adaptive',
] as const)
export type PhaseFSequencingArm = typeof PHASE_F_SEQUENCING_ARMS[number]

export const PHASE_F_EXPOSURE_STATUSES = Object.freeze([
  'delivered',
  'partial',
  'not_delivered',
  'withdrawn_suppressed',
] as const)
export type PhaseFExposureStatus = typeof PHASE_F_EXPOSURE_STATUSES[number]

export const PHASE_F_PLANNER_LIMITS = Object.freeze({
  maxSourceDependencies: 32,
  maxObjectScanDepth: 24,
  maxRecentAttempts: 1_000,
  maxDaysSinceLastPractice: 3_650,
  spacedRetrievalDaysThreshold: 7,
  independentPracticeMinUnassisted: 2,
  maxTimestampMs: 8_640_000_000_000_000,
  minPreregSampleSizePerArm: 2,
  maxPreregSampleSizePerArm: 1_000_000,
  maxPreregAccrualCap: 2_000_000,
  maxIttRecords: 100_000,
} as const)

// ============================================================================
// Pure Utilities: Deep Freeze, Safe Text, URL Validation & Normalization
// ============================================================================

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function compareStringsBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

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

const PROHIBITED_CONTROL_OR_FORMAT_RE = /[\p{Cc}\p{Cf}]/u
const IPV4_HOSTNAME_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const OPAQUE_LEARNER_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/u
const HEX_DIGEST_RE = /^[0-9a-f]{16,128}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const EMAIL_LIKE_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u

function isSafePhaseFText(value: string): boolean {
  if (hasUnpairedSurrogate(value)) return false
  if (PROHIBITED_CONTROL_OR_FORMAT_RE.test(value)) return false
  return true
}

export function isValidPhaseFSourceHttpsUrl(rawUrl: string): boolean {
  if (!isSafePhaseFText(rawUrl)) return false
  if (rawUrl.length === 0 || rawUrl.length > 512) return false
  if (rawUrl !== rawUrl.trim()) return false
  if (/\s/u.test(rawUrl)) return false
  if (rawUrl.includes('#')) return false
  if (rawUrl.endsWith('?')) return false
  if (!rawUrl.startsWith('https://')) return false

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

/**
 * Canonical URL normalization matching `normalizeMicroLabCanonicalUrl` in
 * `shared/learn-m4-microlabs.ts` and `normalizeStarterTrackCanonicalUrl` in
 * `shared/learn-m3-starter-tracks.ts`.
 */
export function normalizePhaseFCanonicalUrl(rawUrl: string): string {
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

function normalizePhaseFCanonicalUrlForMatching(rawUrl: string): {
  readonly normalizedWithSortedQuery: string
  readonly querylessPathUrl: string | null
  readonly hasQuery: boolean
} {
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    const normalizedPath = parsed.pathname.replace(/\/+$/u, '') || '/'
    const querylessPathUrl = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}`
    if (!parsed.search) {
      return { normalizedWithSortedQuery: querylessPathUrl, querylessPathUrl, hasQuery: false }
    }
    const sortedParams = new URLSearchParams(parsed.searchParams)
    sortedParams.sort()
    const serializedQuery = sortedParams.toString()
    return {
      normalizedWithSortedQuery: serializedQuery ? `${querylessPathUrl}?${serializedQuery}` : querylessPathUrl,
      querylessPathUrl,
      hasQuery: serializedQuery.length > 0,
    }
  }
  catch {
    const lower = trimmed.toLowerCase()
    return { normalizedWithSortedQuery: lower, querylessPathUrl: null, hasQuery: false }
  }
}

function mergeUniqueSourceDependencies(
  left: ReadonlyArray<{ readonly canonicalUrl: string }>,
  right: ReadonlyArray<{ readonly canonicalUrl: string }>,
): ReadonlyArray<{ readonly canonicalUrl: string }> {
  const seen = new Set<string>()
  const merged: Array<{ readonly canonicalUrl: string }> = []
  for (const dep of [...left, ...right]) {
    const normalized = normalizePhaseFCanonicalUrl(dep.canonicalUrl)
    if (!seen.has(normalized)) {
      seen.add(normalized)
      merged.push(dep)
    }
  }
  return merged
}

function countWithdrawnSourceDependencies(
  sourceDependencies: ReadonlyArray<{ readonly canonicalUrl: string }>,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): number {
  if (!withdrawnCanonicalUrls || sourceDependencies.length === 0) return 0

  const normalizedWithdrawn = new Set<string>()
  const normalizedWithdrawnQueryless = new Set<string>()
  for (const rawUrl of withdrawnCanonicalUrls) {
    if (typeof rawUrl !== 'string') continue
    const trimmed = rawUrl.trim()
    if (!trimmed) continue
    const matched = normalizePhaseFCanonicalUrlForMatching(trimmed)
    normalizedWithdrawn.add(normalizePhaseFCanonicalUrl(trimmed))
    normalizedWithdrawn.add(matched.normalizedWithSortedQuery)
    normalizedWithdrawn.add(trimmed.toLowerCase())
    if (!matched.hasQuery && matched.querylessPathUrl !== null) {
      normalizedWithdrawnQueryless.add(matched.querylessPathUrl)
    }
  }

  if (normalizedWithdrawn.size === 0 && normalizedWithdrawnQueryless.size === 0) return 0

  let withdrawnCount = 0
  for (const dep of sourceDependencies) {
    const normalized = normalizePhaseFCanonicalUrl(dep.canonicalUrl)
    const depMatched = normalizePhaseFCanonicalUrlForMatching(dep.canonicalUrl)
    const isWithdrawn = normalizedWithdrawn.has(normalized)
      || normalizedWithdrawn.has(depMatched.normalizedWithSortedQuery)
      || normalizedWithdrawn.has(dep.canonicalUrl.trim().toLowerCase())
      || (depMatched.querylessPathUrl !== null && normalizedWithdrawnQueryless.has(depMatched.querylessPathUrl))
    if (isWithdrawn) {
      withdrawnCount += 1
    }
  }
  return withdrawnCount
}

// ============================================================================
// Pure Synchronous UTF-8 Encoder & FIPS 180-4 SHA-256 (Zero Node Crypto)
// ============================================================================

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

function encodeUtf8Bytes(text: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let codePoint = text.charCodeAt(i)
    if (codePoint >= 0xD800 && codePoint <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) {
        codePoint = ((codePoint - 0xD800) << 10) + (low - 0xDC00) + 0x10000
        i += 1
      }
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint)
    }
    else if (codePoint < 0x800) {
      bytes.push(0xC0 | (codePoint >> 6), 0x80 | (codePoint & 0x3F))
    }
    else if (codePoint < 0x10000) {
      bytes.push(
        0xE0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3F),
        0x80 | (codePoint & 0x3F),
      )
    }
    else {
      bytes.push(
        0xF0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3F),
        0x80 | ((codePoint >> 6) & 0x3F),
        0x80 | (codePoint & 0x3F),
      )
    }
  }
  return new Uint8Array(bytes)
}

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

function sha256HexPure(message: string): string {
  const bytes = encodeUtf8Bytes(message)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const highBits = Math.floor(bitLength / 0x100000000)
  const lowBits = bitLength >>> 0
  padded[paddedLength - 8] = (highBits >>> 24) & 0xFF
  padded[paddedLength - 7] = (highBits >>> 16) & 0xFF
  padded[paddedLength - 6] = (highBits >>> 8) & 0xFF
  padded[paddedLength - 5] = highBits & 0xFF
  padded[paddedLength - 4] = (lowBits >>> 24) & 0xFF
  padded[paddedLength - 3] = (lowBits >>> 16) & 0xFF
  padded[paddedLength - 2] = (lowBits >>> 8) & 0xFF
  padded[paddedLength - 1] = lowBits & 0xFF

  let h0 = 0x6A09E667
  let h1 = 0xBB67AE85
  let h2 = 0x3C6EF372
  let h3 = 0xA54FF53A
  let h4 = 0x510E527F
  let h5 = 0x9B05688C
  let h6 = 0x1F83D9AB
  let h7 = 0x5BE0CD19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4
      w[i] = ((padded[idx]! << 24)
        | (padded[idx + 1]! << 16)
        | (padded[idx + 2]! << 8)
        | padded[idx + 3]!) >>> 0
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(word => word.toString(16).padStart(8, '0'))
    .join('')
}

function canonicalizeJsonValue(
  value: unknown,
  activeAncestors: WeakSet<object>,
  depth: number,
): string {
  if (depth > PHASE_F_PLANNER_LIMITS.maxObjectScanDepth) {
    throw new LearnInputValidationError('Canonical JSON serialization exceeded maximum nesting depth')
  }
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LearnInputValidationError('Canonical JSON serialization rejects non-finite numbers')
    }
    return JSON.stringify(normalizeZero(value))
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (activeAncestors.has(value)) {
      throw new LearnInputValidationError('Canonical JSON serialization rejects circular arrays')
    }
    activeAncestors.add(value)
    try {
      return `[${value.map(item => canonicalizeJsonValue(item, activeAncestors, depth + 1)).join(',')}]`
    }
    finally {
      activeAncestors.delete(value)
    }
  }
  if (isPlainObject(value)) {
    if (activeAncestors.has(value)) {
      throw new LearnInputValidationError('Canonical JSON serialization rejects circular objects')
    }
    activeAncestors.add(value)
    try {
      const keys = Object.keys(value).sort(compareStringsBinary)
      const entries: string[] = []
      for (const key of keys) {
        const entry = value[key]
        if (entry === undefined) continue
        entries.push(`${JSON.stringify(key)}:${canonicalizeJsonValue(entry, activeAncestors, depth + 1)}`)
      }
      return `{${entries.join(',')}}`
    }
    finally {
      activeAncestors.delete(value)
    }
  }
  throw new LearnInputValidationError(`Canonical JSON serialization does not support value type "${typeof value}"`)
}

export function serializeCanonicalPhaseFJson(value: unknown): string {
  return canonicalizeJsonValue(value, new WeakSet<object>(), 0)
}

// ============================================================================
// Learn Standard #20 Structural Isolation Guard
// ============================================================================

function normalizeDisclosureKey(key: string): string {
  return key.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()
}

export const PHASE_F_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  'answerKey',
  'answer_key',
  'answerKeys',
  'answer_keys',
  'expectedAnswer',
  'expected_answer',
  'expectedAnswers',
  'expected_answers',
  'correctAnswer',
  'correct_answer',
  'correctAnswers',
  'correct_answers',
  'correctChoice',
  'correct_choice',
  'correctChoices',
  'correct_choices',
  'correctOption',
  'correct_option',
  'correctOptions',
  'correct_options',
  'correctResponse',
  'correct_response',
  'correctResponses',
  'correct_responses',
  'modelAnswer',
  'model_answer',
  'modelAnswers',
  'model_answers',
  'modelSolution',
  'model_solution',
  'modelSolutions',
  'model_solutions',
  'solutionKey',
  'solution_key',
  'solutionKeys',
  'solution_keys',
  'workedSolution',
  'worked_solution',
  'workedSolutions',
  'worked_solutions',
  'h4WorkedSolution',
  'h4_worked_solution',
  'h4WorkedSolutions',
  'h4_worked_solutions',
  'rubric',
  'rubrics',
  'rubricCriterion',
  'rubric_criterion',
  'rubricCriteria',
  'rubric_criteria',
  'rubricSnapshot',
  'rubric_snapshot',
  'rubricSnapshots',
  'rubric_snapshots',
  'assessmentRubric',
  'assessmentRubrics',
  'assessmentRubricSnapshot',
  'assessmentRubricSnapshots',
  'assessmentContract',
  'assessmentContracts',
  'assessmentItem',
  'assessmentItems',
  'assessmentPrompt',
  'assessmentPrompts',
  'gradingCriterion',
  'grading_criterion',
  'gradingCriteria',
  'grading_criteria',
  'gradingGuide',
  'grading_guide',
  'gradingGuides',
  'grading_guides',
  'scoringCriterion',
  'scoring_criterion',
  'scoringCriteria',
  'scoring_criteria',
  'scoringWeight',
  'scoring_weight',
  'scoringWeights',
  'scoring_weights',
  'scoringThreshold',
  'scoringThresholds',
  'scoringBinding',
  'scoringBindings',
  'scoringSpec',
  'scoringSpecs',
  'scoringPrompt',
  'scoringPrompts',
  'gradingTolerance',
  'gradingTolerances',
  'answerTolerance',
  'answerTolerances',
  'tolerance',
  'tolerances',
  'weight',
  'weights',
  'passingScorePercent',
  'passing_score_percent',
  'passThreshold',
  'passThresholds',
  'masteryFormula',
  'mastery_formula',
  'masteryFormulas',
  'mastery_formulas',
  'criterion',
  'criteria',
  'criterionResult',
  'criterion_result',
  'criterionResults',
  'criterion_results',
  'criterionWeight',
  'criterion_weight',
  'criterionWeights',
  'criterion_weights',
  'criterionKey',
  'criterion_key',
  'criterionKeys',
  'criterion_keys',
  'criteriaKey',
  'criteria_key',
  'criteriaKeys',
  'criteria_keys',
  'essentialCriterionKey',
  'essential_criterion_key',
  'essentialCriterionKeys',
  'essential_criterion_keys',
  'weightPercent',
  'weight_percent',
  'allEssentialCriteriaMet',
  'scorerNote',
  'scorer_note',
  'scorerNotes',
  'scorer_notes',
  'heldOutItem',
  'heldOutItems',
  'heldOutPrompt',
  'heldOutPrompts',
  'heldOutContent',
  'heldOutAssessment',
  'heldOutAssessments',
  'heldOutQuestion',
  'heldOutQuestions',
  'unseenPrompt',
  'unseenPrompts',
  'learnerBrief',
  'activityContent',
  'generatedActivity',
  'generatedPrompt',
  'rawFolderSecret',
  'caseAlias',
  'generatorVersion',
  'providerRequestId',
  'providerModel',
  'modelRoutingVersion',
] as const)

const FORBIDDEN_DISCLOSURE_KEY_SET: ReadonlySet<string> = new Set(
  PHASE_F_STANDARD_20_FORBIDDEN_KEYS.map(normalizeDisclosureKey),
)

const EMBEDDED_KEY_TOKEN_RE = /(?:\\*(["'])([A-Za-z_][A-Za-z0-9_-]{2,64})\\*\1|(?<![A-Za-z0-9])([A-Za-z_][A-Za-z0-9_-]{2,64}))\s*([:=])/gu

const IDENTIFIER_SEGMENT_TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]{1,64}/gu

const FORBIDDEN_DISCLOSURE_PROSE_RE = /(?:(?<![A-Za-z])(?:answer[\s_.:-]?keys?|expected[\s_.:-]?answers?|correct[\s_.:-]?(?:answers?|choices?|options?|responses?)|model[\s_.:-]?(?:answers?|solutions?)|solution[\s_.:-]?keys?|worked[\s_.:-]?solutions?|h4[\s_.:-]?worked[\s_.:-]?solutions?|rubrics?|rubric[\s_.:-]?(?:criteria|criterion|snapshots?)|assessment[\s_.:-]?(?:rubrics?(?:[\s_.:-]?snapshots?)?|contracts?|items?|prompts?)|(?:grading|scoring)[\s_.:-]?(?:criteria|criterion|guides?|weights?|thresholds?|tolerances?|specs?|prompts?|bindings?)|answer[\s_.:-]?tolerances?|passing[\s_.:-]?score[\s_.:-]?percent|pass[\s_.:-]?thresholds?|mastery[\s_.:-]?formulas?|criterion[\s_.:-]?(?:results?|weights?|keys?)|criteria[\s_.:-]?keys?|essential[\s_.:-]?criterion[\s_.:-]?keys?|criterion|criteria|weights?|tolerances?|scorer[\s_.:-]?notes?|held[\s_.:-]?out[\s_.:-]?(?:items?|prompts?|questions?|assessments?|content)|unseen[\s_.:-]?prompts?|weight[\s_.:-]?percent|all[\s_.:-]?essential[\s_.:-]?criteria[\s_.:-]?met)(?![A-Za-z]))/iu

export interface PhaseFDisclosureViolation {
  readonly path: string
  readonly kind:
    | 'forbidden_key'
    | 'forbidden_embedded_key'
    | 'forbidden_disclosure_prose'
    | 'circular_reference'
    | 'max_depth_exceeded'
  readonly key: string | null
  readonly detail: string
}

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
      // Malformed snippet is still scanned by token regexes
    }
  }
  return results
}

export function detectPhaseFPlannerForbiddenDisclosureKeys(
  payload: unknown,
  options: { readonly maxDepth?: number } = {},
): readonly PhaseFDisclosureViolation[] {
  const maxDepth = options.maxDepth ?? PHASE_F_PLANNER_LIMITS.maxObjectScanDepth
  const violations: PhaseFDisclosureViolation[] = []
  const activeAncestors = new WeakSet<object>()
  const collectedStrings: string[] = []
  const maxPairwiseCombinedStrings = 512

  function scanString(text: string, path: string, depth: number, collect = true): void {
    if (text.length === 0) return
    const sanitized = text.replace(/\p{Cf}/gu, '')
    if (sanitized.length === 0) return
    if (collect) {
      collectedStrings.push(sanitized)
    }

    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    while (match !== null) {
      const quotedKey = match[2]
      const bareKey = match[3]
      const candidateKey = quotedKey ?? bareKey
      if (candidateKey && FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(candidateKey))) {
        violations.push({
          path,
          kind: 'forbidden_embedded_key',
          key: candidateKey,
          detail: `Forbidden Learn #20 key "${candidateKey}" detected inside string`,
        })
      }
      match = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    }

    IDENTIFIER_SEGMENT_TOKEN_RE.lastIndex = 0
    let segmentMatch: RegExpExecArray | null = IDENTIFIER_SEGMENT_TOKEN_RE.exec(sanitized)
    while (segmentMatch !== null) {
      const candidateToken = segmentMatch[0]
      if (FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(candidateToken))) {
        violations.push({
          path,
          kind: 'forbidden_embedded_key',
          key: candidateToken,
          detail: `Forbidden Learn #20 identifier "${candidateToken}" detected inside string`,
        })
      }
      segmentMatch = IDENTIFIER_SEGMENT_TOKEN_RE.exec(sanitized)
    }

    const proseMatch = FORBIDDEN_DISCLOSURE_PROSE_RE.exec(sanitized)
    if (proseMatch) {
      violations.push({
        path,
        kind: 'forbidden_disclosure_prose',
        key: proseMatch[0],
        detail: `Forbidden Learn #20 disclosure identifier "${proseMatch[0]}" detected in text`,
      })
    }

    if (collect && (sanitized.includes('{') || sanitized.includes('['))) {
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
        key: null,
        detail: `Payload nesting exceeded max scan depth (${maxDepth})`,
      })
      return
    }

    if (activeAncestors.has(value)) {
      violations.push({
        path,
        kind: 'circular_reference',
        key: null,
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
        const sanitizedKey = key.replace(/\p{Cf}/gu, '')
        if (
          FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(key))
          || FORBIDDEN_DISCLOSURE_PROSE_RE.test(sanitizedKey)
        ) {
          violations.push({
            path: nextPath,
            kind: 'forbidden_key',
            key,
            detail: `Forbidden Learn #20 key "${key}" detected`,
          })
        }
        if (
          (key === 'key' || key === 'id')
          && typeof entry === 'string'
          && FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(entry))
        ) {
          violations.push({
            path: nextPath,
            kind: 'forbidden_key',
            key: entry,
            detail: `Forbidden Learn #20 identifier "${entry}" detected in "${key}" field`,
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

  // Cross-field concatenation scan (space-joined, tightly joined, and adjacent pairs)
  // so split payloads across sibling fields fail closed under Learn Standard #20.
  if (collectedStrings.length >= 2) {
    scanString(collectedStrings.join(' '), '$<combined:space>', 0, false)
    scanString(collectedStrings.join(''), '$<combined:tight>', 0, false)
    const pairLimit = Math.min(collectedStrings.length - 1, maxPairwiseCombinedStrings)
    for (let i = 0; i < pairLimit; i++) {
      scanString(`${collectedStrings[i]!}${collectedStrings[i + 1]!}`, `$<combined:pair[${i}]>`, 0, false)
    }
  }

  return violations
}

export function assertPhaseFPlannerStandard20Clean(
  payload: unknown,
  label = 'Phase F payload',
): void {
  const violations = detectPhaseFPlannerForbiddenDisclosureKeys(payload)
  if (violations.length > 0) {
    const first = violations[0]!
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`,
    )
  }
}

// ============================================================================
// Shared Strict Zod Primitives
// ============================================================================

const stableIdSchema = z
  .string()
  .regex(STABLE_ID_RE, 'Identifier must match bounded stable identifier format')
  .refine(isSafePhaseFText, 'Identifier contains prohibited control or format characters')

const opaqueLearnerKeySchema = z
  .string()
  .regex(OPAQUE_LEARNER_KEY_RE, 'Learner key must be an opaque server-owned identifier (8-128 safe characters)')
  .refine(isSafePhaseFText, 'Learner key contains prohibited characters')
  .refine(value => !value.includes('@') && !EMAIL_LIKE_RE.test(value), 'Learner key must not contain raw email or PII')

const hexDigestSchema = z
  .string()
  .regex(HEX_DIGEST_RE, 'Digest must be a non-empty lowercase hexadecimal string (16-128 hex chars)')

const sha256HexSchema = z
  .string()
  .regex(SHA256_HEX_RE, 'Digest must be a 64-character lowercase SHA-256 hex digest')

const httpsUrlSchema = z
  .string()
  .refine(isValidPhaseFSourceHttpsUrl, 'URL must be a valid public HTTPS URL without credentials or fragments')

const timestampMsSchema = z
  .number()
  .int()
  .min(0)
  .max(PHASE_F_PLANNER_LIMITS.maxTimestampMs)

function finiteNumberSchema(min?: number, max?: number) {
  let schema = z.number().refine(Number.isFinite, 'Number must be finite')
  if (min !== undefined) {
    schema = schema.refine(value => value >= min, `Number must be >= ${min}`)
  }
  if (max !== undefined) {
    schema = schema.refine(value => value <= max, `Number must be <= ${max}`)
  }
  return schema
}

// ============================================================================
// Part A — Frozen Next-Move Planner (ADR-0015)
// ============================================================================

export const phaseFSourceDependencySchema = z.object({
  canonicalUrl: httpsUrlSchema,
  sourceSnapshotId: stableIdSchema.optional(),
}).strict()
export type PhaseFSourceDependency = z.infer<typeof phaseFSourceDependencySchema>

const phaseFPlannerSnapshotBaseShape = {
  teachingEpochId: stableIdSchema,
  opportunityId: stableIdSchema,
  conceptId: stableIdSchema,
  masteryRung: z.enum(PHASE_F_MASTERY_LADDER_RUNGS),
  evidenceAvailability: z.enum(PHASE_F_EVIDENCE_AVAILABILITIES),
  recentUnassistedAttempts: z.number().int().min(0).max(PHASE_F_PLANNER_LIMITS.maxRecentAttempts),
  recentAssistedAttempts: z.number().int().min(0).max(PHASE_F_PLANNER_LIMITS.maxRecentAttempts),
  daysSinceLastPractice: finiteNumberSchema(0, PHASE_F_PLANNER_LIMITS.maxDaysSinceLastPractice).nullable(),
  hasActiveMisconception: z.boolean(),
  activeInteractiveLabAvailable: z.boolean(),
  evidenceDigest: hexDigestSchema,
  capturedAtMs: timestampMsSchema,
  sourceDependencies: z.array(phaseFSourceDependencySchema).max(PHASE_F_PLANNER_LIMITS.maxSourceDependencies),
} as const

export const phaseFPlannerSnapshotSchema = z.object({
  policyVersion: z.literal(LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION),
  ...phaseFPlannerSnapshotBaseShape,
}).strict()
export type PhaseFPlannerSnapshot = z.infer<typeof phaseFPlannerSnapshotSchema>

const phaseFReplaySnapshotSchema = z.object({
  policyVersion: stableIdSchema,
  ...phaseFPlannerSnapshotBaseShape,
}).strict()

export type PhaseFNextMoveReasonCode =
  | 'capability_disabled'
  | 'source_withdrawn_suppressed'
  | 'evidence_unavailable'
  | 'active_misconception_remediation'
  | 'needs_review_remediation'
  | 'retained_spaced_retrieval'
  | 'independent_spaced_retrieval'
  | 'independent_held_out_transfer'
  | 'unseen_interactive_exploration'
  | 'unseen_concept_introduction'
  | 'practising_spaced_retrieval'
  | 'practising_ready_for_independent'
  | 'practising_interactive_microlab'
  | 'practising_assisted_to_independent'
  | 'practising_worked_example_scaffold'

export const PHASE_F_PLANNED_REASON_CODES = Object.freeze([
  'active_misconception_remediation',
  'needs_review_remediation',
  'retained_spaced_retrieval',
  'independent_spaced_retrieval',
  'independent_held_out_transfer',
  'unseen_interactive_exploration',
  'unseen_concept_introduction',
  'practising_spaced_retrieval',
  'practising_ready_for_independent',
  'practising_interactive_microlab',
  'practising_assisted_to_independent',
  'practising_worked_example_scaffold',
] as const)

export const phaseFPlannedMoveDecisionSchema = z.object({
  status: z.literal('planned'),
  policyVersion: z.literal(LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION),
  move: z.enum(PHASE_F_NEXT_MOVES),
  reasonCode: z.enum(PHASE_F_PLANNED_REASON_CODES),
  snapshotDigest: sha256HexSchema,
  evidenceDigest: hexDigestSchema,
  teachingEpochId: stableIdSchema,
  opportunityId: stableIdSchema,
  conceptId: stableIdSchema,
  sourceDependencies: z.array(phaseFSourceDependencySchema).max(PHASE_F_PLANNER_LIMITS.maxSourceDependencies),
  sourceDependenciesDigest: sha256HexSchema,
  withdrawnSourceCount: z.literal(0),
  awardsMastery: z.literal(false),
}).strict()
export type PhaseFPlannedMoveDecision = z.infer<typeof phaseFPlannedMoveDecisionSchema>

export type PhaseFDisabledMoveDecision = Readonly<{
  status: 'disabled'
  policyVersion: typeof LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION
  move: null
  reasonCode: 'capability_disabled'
  snapshotDigest: null
  teachingEpochId: string
  opportunityId: string
  conceptId: string
  withdrawnSourceCount: 0
  awardsMastery: false
}>

export type PhaseFUnavailableMoveDecision = Readonly<{
  status: 'unavailable'
  policyVersion: typeof LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION
  move: null
  reasonCode: 'source_withdrawn_suppressed' | 'evidence_unavailable'
  snapshotDigest: string
  teachingEpochId: string
  opportunityId: string
  conceptId: string
  withdrawnSourceCount: number
  awardsMastery: false
}>

export type PhaseFNextMoveDecision =
  | PhaseFPlannedMoveDecision
  | PhaseFDisabledMoveDecision
  | PhaseFUnavailableMoveDecision

function parseStrict<TSchema extends z.ZodType>(
  schema: TSchema,
  input: unknown,
  label: string,
): z.infer<TSchema> {
  assertPhaseFPlannerStandard20Clean(input, label)
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path?.length ? issue.path.join('.') : '$'
    throw new LearnInputValidationError(
      `${label} validation failed at ${path}: ${issue?.message ?? 'Invalid input'}`,
    )
  }
  return parsed.data
}

function computeSnapshotDigestFromValidated(snapshot: z.infer<typeof phaseFReplaySnapshotSchema>): string {
  const canonicalPayload = serializeCanonicalPhaseFJson(snapshot)
  return sha256HexPure(`phase-f-snapshot:v1:${canonicalPayload}`)
}

function canonicalizePhaseFSourceDependencies(
  sourceDependencies: readonly PhaseFSourceDependency[],
): readonly PhaseFSourceDependency[] {
  const seen = new Set<string>()
  const unique: PhaseFSourceDependency[] = []
  for (const dep of sourceDependencies) {
    const normalized: PhaseFSourceDependency = dep.sourceSnapshotId !== undefined
      ? {
          canonicalUrl: normalizePhaseFCanonicalUrl(dep.canonicalUrl),
          sourceSnapshotId: dep.sourceSnapshotId,
        }
      : {
          canonicalUrl: normalizePhaseFCanonicalUrl(dep.canonicalUrl),
        }
    const key = serializeCanonicalPhaseFJson(normalized)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(normalized)
    }
  }
  unique.sort((left, right) => {
    const urlCmp = compareStringsBinary(left.canonicalUrl, right.canonicalUrl)
    if (urlCmp !== 0) return urlCmp
    return compareStringsBinary(left.sourceSnapshotId ?? '', right.sourceSnapshotId ?? '')
  })
  return unique
}

function computePhaseFSourceDependenciesDigest(fields: {
  readonly snapshotDigest: string
  readonly teachingEpochId: string
  readonly opportunityId: string
  readonly conceptId: string
  readonly sourceDependencies: readonly PhaseFSourceDependency[]
}): string {
  const canonicalPayload = serializeCanonicalPhaseFJson({
    conceptId: fields.conceptId,
    opportunityId: fields.opportunityId,
    snapshotDigest: fields.snapshotDigest,
    sourceDependencies: fields.sourceDependencies,
    teachingEpochId: fields.teachingEpochId,
  })
  return sha256HexPure(`phase-f-source-dependencies:v1:${canonicalPayload}`)
}

function assertValidPlannedDecisionSourceBinding(
  decision: PhaseFPlannedMoveDecision,
  frozenSnapshot?: PhaseFPlannerSnapshot,
): void {
  const canonicalDecisionDeps = canonicalizePhaseFSourceDependencies(decision.sourceDependencies)
  if (
    serializeCanonicalPhaseFJson(decision.sourceDependencies)
    !== serializeCanonicalPhaseFJson(canonicalDecisionDeps)
  ) {
    throw new LearnInputValidationError(
      'Phase F planned decision sourceDependencies must be canonicalized and bound',
    )
  }
  const expectedDigest = computePhaseFSourceDependenciesDigest({
    snapshotDigest: decision.snapshotDigest,
    teachingEpochId: decision.teachingEpochId,
    opportunityId: decision.opportunityId,
    conceptId: decision.conceptId,
    sourceDependencies: decision.sourceDependencies,
  })
  if (decision.sourceDependenciesDigest !== expectedDigest) {
    throw new LearnInputValidationError(
      'Phase F planned decision failed sourceDependenciesDigest binding verification',
    )
  }
  if (frozenSnapshot !== undefined) {
    const actualSnapshotDigest = computeSnapshotDigestFromValidated(frozenSnapshot)
    const canonicalSnapshotDeps = canonicalizePhaseFSourceDependencies(frozenSnapshot.sourceDependencies)
    if (
      actualSnapshotDigest !== decision.snapshotDigest
      || frozenSnapshot.teachingEpochId !== decision.teachingEpochId
      || frozenSnapshot.opportunityId !== decision.opportunityId
      || frozenSnapshot.conceptId !== decision.conceptId
      || frozenSnapshot.evidenceDigest !== decision.evidenceDigest
      || serializeCanonicalPhaseFJson(canonicalSnapshotDeps) !== serializeCanonicalPhaseFJson(decision.sourceDependencies)
    ) {
      throw new LearnInputValidationError(
        'Phase F planned decision failed frozenSnapshot sourceDependencies binding verification',
      )
    }
  }
}

/**
 * Computes a deterministic 64-character lowercase SHA-256 hex digest over a
 * frozen planner snapshot independent of object key insertion order.
 */
export function computePhaseFPlannerSnapshotDigest(snapshotInput: unknown): string {
  const snapshot = parseStrict(phaseFPlannerSnapshotSchema, snapshotInput, 'Phase F planner snapshot')
  return computeSnapshotDigestFromValidated(snapshot)
}

export interface EvaluatePhaseFPolicyOptions {
  readonly withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>
}

export interface DerivePhaseFNextMoveOptions extends EvaluatePhaseFPolicyOptions {
  readonly enabled?: boolean
  readonly bypassDefaultOffForReplayOrTest?: boolean
}

function selectMoveForAvailableSnapshot(
  snapshot: PhaseFPlannerSnapshot,
): { readonly move: PhaseFNextMove, readonly reasonCode: typeof PHASE_F_PLANNED_REASON_CODES[number] } {
  if (snapshot.hasActiveMisconception) {
    return { move: 'remediation_targeted', reasonCode: 'active_misconception_remediation' }
  }
  if (snapshot.masteryRung === 'needs_review') {
    return { move: 'remediation_targeted', reasonCode: 'needs_review_remediation' }
  }
  if (snapshot.masteryRung === 'retained') {
    return { move: 'spaced_retrieval_check', reasonCode: 'retained_spaced_retrieval' }
  }
  if (snapshot.masteryRung === 'independent') {
    if (
      snapshot.daysSinceLastPractice !== null
      && snapshot.daysSinceLastPractice >= PHASE_F_PLANNER_LIMITS.spacedRetrievalDaysThreshold
    ) {
      return { move: 'spaced_retrieval_check', reasonCode: 'independent_spaced_retrieval' }
    }
    return { move: 'held_out_transfer_check', reasonCode: 'independent_held_out_transfer' }
  }
  if (snapshot.masteryRung === 'unseen') {
    if (snapshot.activeInteractiveLabAvailable && snapshot.recentAssistedAttempts >= 1) {
      return { move: 'interactive_microlab', reasonCode: 'unseen_interactive_exploration' }
    }
    return { move: 'guided_explanation', reasonCode: 'unseen_concept_introduction' }
  }

  // `masteryRung === 'practising'`
  if (
    snapshot.daysSinceLastPractice !== null
    && snapshot.daysSinceLastPractice >= PHASE_F_PLANNER_LIMITS.spacedRetrievalDaysThreshold
    && snapshot.recentUnassistedAttempts >= 1
  ) {
    return { move: 'spaced_retrieval_check', reasonCode: 'practising_spaced_retrieval' }
  }
  if (snapshot.recentUnassistedAttempts >= PHASE_F_PLANNER_LIMITS.independentPracticeMinUnassisted) {
    return { move: 'independent_practice', reasonCode: 'practising_ready_for_independent' }
  }
  if (snapshot.activeInteractiveLabAvailable) {
    return { move: 'interactive_microlab', reasonCode: 'practising_interactive_microlab' }
  }
  if (snapshot.recentAssistedAttempts >= 1) {
    return { move: 'independent_practice', reasonCode: 'practising_assisted_to_independent' }
  }
  return { move: 'worked_example', reasonCode: 'practising_worked_example_scaffold' }
}

function evaluateValidatedPhaseFNextMovePolicy(
  snapshot: PhaseFPlannerSnapshot,
  options: EvaluatePhaseFPolicyOptions = {},
): PhaseFPlannedMoveDecision | PhaseFUnavailableMoveDecision {
  const snapshotDigest = computeSnapshotDigestFromValidated(snapshot)

  const withdrawnMatches = countWithdrawnSourceDependencies(
    snapshot.sourceDependencies,
    options.withdrawnCanonicalUrls,
  )
  if (snapshot.evidenceAvailability === 'source_withdrawn_suppressed' || withdrawnMatches > 0) {
    const suppressed: PhaseFUnavailableMoveDecision = {
      status: 'unavailable',
      policyVersion: snapshot.policyVersion,
      move: null,
      reasonCode: 'source_withdrawn_suppressed',
      snapshotDigest,
      teachingEpochId: snapshot.teachingEpochId,
      opportunityId: snapshot.opportunityId,
      conceptId: snapshot.conceptId,
      withdrawnSourceCount: Math.max(withdrawnMatches, snapshot.evidenceAvailability === 'source_withdrawn_suppressed' ? 1 : 0),
      awardsMastery: false,
    }
    assertPhaseFPlannerStandard20Clean(suppressed, 'Phase F suppressed decision')
    return deepFreeze(suppressed)
  }

  if (snapshot.evidenceAvailability !== 'available') {
    const unavailable: PhaseFUnavailableMoveDecision = {
      status: 'unavailable',
      policyVersion: snapshot.policyVersion,
      move: null,
      reasonCode: 'evidence_unavailable',
      snapshotDigest,
      teachingEpochId: snapshot.teachingEpochId,
      opportunityId: snapshot.opportunityId,
      conceptId: snapshot.conceptId,
      withdrawnSourceCount: 0,
      awardsMastery: false,
    }
    assertPhaseFPlannerStandard20Clean(unavailable, 'Phase F unavailable decision')
    return deepFreeze(unavailable)
  }

  const { move, reasonCode } = selectMoveForAvailableSnapshot(snapshot)
  const canonicalSourceDependencies = canonicalizePhaseFSourceDependencies(snapshot.sourceDependencies)
  const sourceDependenciesDigest = computePhaseFSourceDependenciesDigest({
    snapshotDigest,
    teachingEpochId: snapshot.teachingEpochId,
    opportunityId: snapshot.opportunityId,
    conceptId: snapshot.conceptId,
    sourceDependencies: canonicalSourceDependencies,
  })
  const decision: PhaseFPlannedMoveDecision = {
    status: 'planned',
    policyVersion: snapshot.policyVersion,
    move,
    reasonCode,
    snapshotDigest,
    evidenceDigest: snapshot.evidenceDigest,
    teachingEpochId: snapshot.teachingEpochId,
    opportunityId: snapshot.opportunityId,
    conceptId: snapshot.conceptId,
    sourceDependencies: [...canonicalSourceDependencies],
    sourceDependenciesDigest,
    withdrawnSourceCount: 0,
    awardsMastery: false,
  }
  assertPhaseFPlannerStandard20Clean(decision, 'Phase F planned decision')
  return deepFreeze(decision)
}

/**
 * Pure policy evaluation for a frozen Phase F snapshot (used directly by replay
 * and internally by capability-gated `derivePhaseFNextMove`). Enforces `#20`
 * structural isolation and fail-closed canonical rights-withdrawal suppression.
 */
export function evaluatePhaseFNextMovePolicy(
  snapshotInput: unknown,
  options: EvaluatePhaseFPolicyOptions = {},
): PhaseFPlannedMoveDecision | PhaseFUnavailableMoveDecision {
  const snapshot = parseStrict(phaseFPlannerSnapshotSchema, snapshotInput, 'Phase F planner snapshot')
  return evaluateValidatedPhaseFNextMovePolicy(snapshot, options)
}

/**
 * Capability-gated Phase F next-move derivation. Fails closed with
 * `{ status: 'disabled', move: null }` while `LEARN_M4_PHASE_F_CAPABILITIES.nextMovePlanner`
 * is `false` unless caller explicitly passes `{ enabled: true }` or
 * `{ bypassDefaultOffForReplayOrTest: true }`.
 */
export function derivePhaseFNextMove(
  snapshotInput: unknown,
  options: DerivePhaseFNextMoveOptions = {},
): PhaseFNextMoveDecision {
  const snapshot = parseStrict(phaseFPlannerSnapshotSchema, snapshotInput, 'Phase F planner snapshot')
  const isEnabled = options.enabled ?? isPhaseFNextMovePlannerEnabled()
  if (!isEnabled && !options.bypassDefaultOffForReplayOrTest) {
    const disabled: PhaseFDisabledMoveDecision = {
      status: 'disabled',
      policyVersion: snapshot.policyVersion,
      move: null,
      reasonCode: 'capability_disabled',
      snapshotDigest: null,
      teachingEpochId: snapshot.teachingEpochId,
      opportunityId: snapshot.opportunityId,
      conceptId: snapshot.conceptId,
      withdrawnSourceCount: 0,
      awardsMastery: false,
    }
    assertPhaseFPlannerStandard20Clean(disabled, 'Phase F disabled decision')
    return deepFreeze(disabled)
  }
  return evaluateValidatedPhaseFNextMovePolicy(snapshot, {
    withdrawnCanonicalUrls: options.withdrawnCanonicalUrls,
  })
}

export const derivePhaseFNextMoveDecision = derivePhaseFNextMove

// ----------------------------------------------------------------------------
// Live-Authority Re-Validation & Admission Transition (ADR-0015)
// ----------------------------------------------------------------------------

export const phaseFPointOfUseInputSchema = z.object({
  decision: phaseFPlannedMoveDecisionSchema,
  frozenSnapshot: phaseFPlannerSnapshotSchema.optional(),
  workState: z.enum(PHASE_F_WORK_STATES),
  liveAuthorityValid: z.boolean(),
  liveEvidenceAvailability: z.enum(PHASE_F_EVIDENCE_AVAILABILITIES),
  liveEvidenceDigest: hexDigestSchema,
  liveSnapshotDigest: sha256HexSchema.optional(),
  liveTeachingEpochId: stableIdSchema,
  sourceDependencies: z.array(phaseFSourceDependencySchema).max(PHASE_F_PLANNER_LIMITS.maxSourceDependencies),
  originalActivityPinId: stableIdSchema.nullable().optional(),
  originalSubmissionPinId: stableIdSchema.nullable().optional(),
}).strict()
export type PhaseFPointOfUseInput = z.infer<typeof phaseFPointOfUseInputSchema>

export type PhaseFPointOfUseAction =
  | 'admit_decision'
  | 'invalidate_and_replan'
  | 'resume_original_pins'
  | 'withhold_unavailable'

export type PhaseFPointOfUseReasonCode =
  | 'live_authority_and_snapshot_valid'
  | 'source_withdrawn_suppressed'
  | 'live_authority_revoked'
  | 'evidence_unavailable'
  | 'teaching_epoch_changed'
  | 'evidence_stale'
  | 'evidence_digest_changed'
  | 'snapshot_digest_changed'
  | 'admitted_work_preserves_pins'

export interface PhaseFPointOfUseResult {
  readonly action: PhaseFPointOfUseAction
  readonly reasonCode: PhaseFPointOfUseReasonCode
  readonly workState: PhaseFWorkState
  readonly preserveOriginalPins: boolean
  readonly requiresLinkedReplacementDecision: boolean
  readonly originalActivityPinId: string | null
  readonly originalSubmissionPinId: string | null
  readonly withdrawnSourceCount: number
  readonly awardsMastery: false
}

/**
 * Evaluates live authority, evidence freshness, teaching-epoch identity, and
 * canonical rights withdrawals at the point of use (ADR-0015):
 * - Verifies immutable `sourceDependenciesDigest` binding on the frozen decision
 *   (and optional `frozenSnapshot` binding) before evaluating authority/pins.
 * - Withdrawn sources on EITHER the verified original frozen pin dependencies OR
 *   live candidate dependencies, as well as revoked/unavailable live authority,
 *   ALWAYS fail closed with `action: 'withhold_unavailable'`.
 * - Admitted/submitted work under valid live authority returns
 *   `action: 'resume_original_pins'`, preserving original activity & submission pins.
 * - Unstarted work whose live digest, freshness, or teaching epoch diverged
 *   returns `action: 'invalidate_and_replan'`.
 */
export function evaluatePhaseFDecisionAtPointOfUse(
  input: unknown,
  options: EvaluatePhaseFPolicyOptions = {},
): PhaseFPointOfUseResult {
  const validated = parseStrict(phaseFPointOfUseInputSchema, input, 'Phase F point-of-use check')
  assertValidPlannedDecisionSourceBinding(validated.decision, validated.frozenSnapshot)

  const boundAndLiveSourceDependencies = mergeUniqueSourceDependencies(
    validated.decision.sourceDependencies,
    validated.sourceDependencies,
  )
  const withdrawnMatches = countWithdrawnSourceDependencies(
    boundAndLiveSourceDependencies,
    options.withdrawnCanonicalUrls,
  )

  if (validated.liveEvidenceAvailability === 'source_withdrawn_suppressed' || withdrawnMatches > 0) {
    return deepFreeze({
      action: 'withhold_unavailable' as const,
      reasonCode: 'source_withdrawn_suppressed' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: false,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: Math.max(
        withdrawnMatches,
        validated.liveEvidenceAvailability === 'source_withdrawn_suppressed' ? 1 : 0,
      ),
      awardsMastery: false as const,
    })
  }

  if (!validated.liveAuthorityValid) {
    return deepFreeze({
      action: 'withhold_unavailable' as const,
      reasonCode: 'live_authority_revoked' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: false,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (validated.liveEvidenceAvailability === 'evidence_unavailable') {
    return deepFreeze({
      action: 'withhold_unavailable' as const,
      reasonCode: 'evidence_unavailable' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: false,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (validated.workState === 'admitted' || validated.workState === 'submitted') {
    const activityPinId = validated.originalActivityPinId ?? null
    const submissionPinId = validated.originalSubmissionPinId ?? null
    if (activityPinId === null) {
      throw new LearnInputValidationError(
        `originalActivityPinId is required when workState is "${validated.workState}"`,
      )
    }
    if (validated.workState === 'submitted' && submissionPinId === null) {
      throw new LearnInputValidationError(
        'originalSubmissionPinId is required when workState is "submitted"',
      )
    }
    return deepFreeze({
      action: 'resume_original_pins' as const,
      reasonCode: 'admitted_work_preserves_pins' as const,
      workState: validated.workState,
      preserveOriginalPins: true,
      requiresLinkedReplacementDecision: false,
      originalActivityPinId: activityPinId,
      originalSubmissionPinId: submissionPinId,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (validated.liveTeachingEpochId !== validated.decision.teachingEpochId) {
    return deepFreeze({
      action: 'invalidate_and_replan' as const,
      reasonCode: 'teaching_epoch_changed' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: true,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (validated.liveEvidenceAvailability === 'stale') {
    return deepFreeze({
      action: 'invalidate_and_replan' as const,
      reasonCode: 'evidence_stale' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: true,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (validated.liveEvidenceDigest !== validated.decision.evidenceDigest) {
    return deepFreeze({
      action: 'invalidate_and_replan' as const,
      reasonCode: 'evidence_digest_changed' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: true,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  if (
    validated.liveSnapshotDigest !== undefined
    && validated.liveSnapshotDigest !== validated.decision.snapshotDigest
  ) {
    return deepFreeze({
      action: 'invalidate_and_replan' as const,
      reasonCode: 'snapshot_digest_changed' as const,
      workState: validated.workState,
      preserveOriginalPins: false,
      requiresLinkedReplacementDecision: true,
      originalActivityPinId: null,
      originalSubmissionPinId: null,
      withdrawnSourceCount: 0,
      awardsMastery: false as const,
    })
  }

  return deepFreeze({
    action: 'admit_decision' as const,
    reasonCode: 'live_authority_and_snapshot_valid' as const,
    workState: validated.workState,
    preserveOriginalPins: false,
    requiresLinkedReplacementDecision: false,
    originalActivityPinId: validated.originalActivityPinId ?? null,
    originalSubmissionPinId: null,
    withdrawnSourceCount: 0,
    awardsMastery: false as const,
  })
}

// ----------------------------------------------------------------------------
// Exact Replay Engine (ADR-0015)
// ----------------------------------------------------------------------------

const phaseFRecordedDecisionEnvelopeSchema = z.object({
  status: z.literal('planned'),
  policyVersion: stableIdSchema,
  move: stableIdSchema,
  reasonCode: stableIdSchema,
  snapshotDigest: sha256HexSchema,
  evidenceDigest: hexDigestSchema.optional(),
  teachingEpochId: stableIdSchema,
  opportunityId: stableIdSchema,
  conceptId: stableIdSchema,
  sourceDependencies: z.array(phaseFSourceDependencySchema).max(PHASE_F_PLANNER_LIMITS.maxSourceDependencies).optional(),
  sourceDependenciesDigest: sha256HexSchema.optional(),
  withdrawnSourceCount: z.literal(0).optional(),
  awardsMastery: z.literal(false),
}).strict()

const phaseFRecordedDecisionForReplaySchema = z.object({
  status: z.literal('planned'),
  policyVersion: z.literal(LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION),
  move: z.enum(PHASE_F_NEXT_MOVES),
  reasonCode: z.enum(PHASE_F_PLANNED_REASON_CODES),
  snapshotDigest: sha256HexSchema,
  evidenceDigest: hexDigestSchema,
  teachingEpochId: stableIdSchema,
  opportunityId: stableIdSchema,
  conceptId: stableIdSchema,
  sourceDependencies: z.array(phaseFSourceDependencySchema).max(PHASE_F_PLANNER_LIMITS.maxSourceDependencies),
  sourceDependenciesDigest: sha256HexSchema,
  withdrawnSourceCount: z.literal(0).optional(),
  awardsMastery: z.literal(false),
}).strict()

export type PhaseFReplayFailureReason =
  | 'unsupported_policy_version'
  | 'snapshot_digest_mismatch'
  | 'replay_divergence'
  | 'source_withdrawn_suppressed'

export type PhaseFReplayResult =
  | Readonly<{
    status: 'verified'
    exactMatch: true
    policyVersion: PhaseFSupportedReplayPolicyVersion
    move: PhaseFNextMove
    reasonCode: typeof PHASE_F_PLANNED_REASON_CODES[number]
    expectedSnapshotDigest: string
    actualSnapshotDigest: string
    teachingEpochId: string
    opportunityId: string
    conceptId: string
    awardsMastery: false
  }>
  | Readonly<{
    status: 'unavailable'
    exactMatch: false
    policyVersion: string
    move: null
    reasonCode: PhaseFReplayFailureReason
    expectedSnapshotDigest: string
    actualSnapshotDigest: string | null
    teachingEpochId: string
    opportunityId: string
    conceptId: string
    awardsMastery: false
  }>

const SUPPORTED_REPLAY_POLICY_SET: ReadonlySet<string> = new Set(
  LEARN_M4_PHASE_F_SUPPORTED_REPLAY_POLICY_VERSIONS,
)

/**
 * Verifies exact deterministic replay of a recorded Phase F decision against
 * its frozen snapshot and policy version (ADR-0015). Returns
 * `{ status: 'unavailable', exactMatch: false, move: null }` on unsupported
 * policy versions, digest mismatches, binding drift, or re-derived move drift
 * — never silently fabricating a new move on replay.
 */
export function replayPhaseFNextMoveDecision(
  frozenSnapshotInput: unknown,
  recordedDecisionInput: unknown,
  options: EvaluatePhaseFPolicyOptions = {},
): PhaseFReplayResult {
  const snapshot = parseStrict(phaseFReplaySnapshotSchema, frozenSnapshotInput, 'Phase F replay snapshot')
  const recordedEnvelope = parseStrict(
    phaseFRecordedDecisionEnvelopeSchema,
    recordedDecisionInput,
    'Phase F recorded decision',
  )

  if (
    !SUPPORTED_REPLAY_POLICY_SET.has(recordedEnvelope.policyVersion)
    || !SUPPORTED_REPLAY_POLICY_SET.has(snapshot.policyVersion)
    || snapshot.policyVersion !== recordedEnvelope.policyVersion
  ) {
    return deepFreeze({
      status: 'unavailable' as const,
      exactMatch: false as const,
      policyVersion: recordedEnvelope.policyVersion,
      move: null,
      reasonCode: 'unsupported_policy_version' as const,
      expectedSnapshotDigest: recordedEnvelope.snapshotDigest,
      actualSnapshotDigest: null,
      teachingEpochId: recordedEnvelope.teachingEpochId,
      opportunityId: recordedEnvelope.opportunityId,
      conceptId: recordedEnvelope.conceptId,
      awardsMastery: false as const,
    })
  }

  const recorded = parseStrict(
    phaseFRecordedDecisionForReplaySchema,
    recordedEnvelope,
    'Phase F recorded decision',
  )
  const v1Snapshot: PhaseFPlannerSnapshot = {
    ...snapshot,
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
  }

  const actualSnapshotDigest = computeSnapshotDigestFromValidated(v1Snapshot)
  const canonicalSourceDependencies = canonicalizePhaseFSourceDependencies(v1Snapshot.sourceDependencies)
  const expectedSourceDependenciesDigest = computePhaseFSourceDependenciesDigest({
    snapshotDigest: actualSnapshotDigest,
    teachingEpochId: v1Snapshot.teachingEpochId,
    opportunityId: v1Snapshot.opportunityId,
    conceptId: v1Snapshot.conceptId,
    sourceDependencies: canonicalSourceDependencies,
  })
  if (
    actualSnapshotDigest !== recorded.snapshotDigest
    || v1Snapshot.evidenceDigest !== recorded.evidenceDigest
    || recorded.sourceDependenciesDigest !== expectedSourceDependenciesDigest
    || serializeCanonicalPhaseFJson(recorded.sourceDependencies) !== serializeCanonicalPhaseFJson(canonicalSourceDependencies)
    || v1Snapshot.teachingEpochId !== recorded.teachingEpochId
    || v1Snapshot.opportunityId !== recorded.opportunityId
    || v1Snapshot.conceptId !== recorded.conceptId
  ) {
    return deepFreeze({
      status: 'unavailable' as const,
      exactMatch: false as const,
      policyVersion: recorded.policyVersion,
      move: null,
      reasonCode: 'snapshot_digest_mismatch' as const,
      expectedSnapshotDigest: recorded.snapshotDigest,
      actualSnapshotDigest,
      teachingEpochId: recorded.teachingEpochId,
      opportunityId: recorded.opportunityId,
      conceptId: recorded.conceptId,
      awardsMastery: false as const,
    })
  }

  const replayed = evaluateValidatedPhaseFNextMovePolicy(v1Snapshot, {
    withdrawnCanonicalUrls: options.withdrawnCanonicalUrls,
  })

  if (replayed.status !== 'planned') {
    const failureReason: PhaseFReplayFailureReason = replayed.reasonCode === 'source_withdrawn_suppressed'
      ? 'source_withdrawn_suppressed'
      : 'replay_divergence'
    return deepFreeze({
      status: 'unavailable' as const,
      exactMatch: false as const,
      policyVersion: recorded.policyVersion,
      move: null,
      reasonCode: failureReason,
      expectedSnapshotDigest: recorded.snapshotDigest,
      actualSnapshotDigest,
      teachingEpochId: recorded.teachingEpochId,
      opportunityId: recorded.opportunityId,
      conceptId: recorded.conceptId,
      awardsMastery: false as const,
    })
  }

  if (replayed.move !== recorded.move || replayed.reasonCode !== recorded.reasonCode) {
    return deepFreeze({
      status: 'unavailable' as const,
      exactMatch: false as const,
      policyVersion: recorded.policyVersion,
      move: null,
      reasonCode: 'replay_divergence' as const,
      expectedSnapshotDigest: recorded.snapshotDigest,
      actualSnapshotDigest,
      teachingEpochId: recorded.teachingEpochId,
      opportunityId: recorded.opportunityId,
      conceptId: recorded.conceptId,
      awardsMastery: false as const,
    })
  }

  return deepFreeze({
    status: 'verified' as const,
    exactMatch: true as const,
    policyVersion: replayed.policyVersion,
    move: replayed.move,
    reasonCode: replayed.reasonCode,
    expectedSnapshotDigest: recorded.snapshotDigest,
    actualSnapshotDigest,
    teachingEpochId: replayed.teachingEpochId,
    opportunityId: replayed.opportunityId,
    conceptId: replayed.conceptId,
    awardsMastery: false as const,
  })
}

// ============================================================================
// Part B — Milestone-Bound Sequencing Experiment (ADR-0016)
// ============================================================================

export const phaseFMilestoneAssignmentSchema = z.object({
  assignmentId: stableIdSchema,
  arm: z.enum(PHASE_F_SEQUENCING_ARMS),
  analysisVersion: z.literal(LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION),
  learnerKey: opaqueLearnerKeySchema,
  milestoneRevisionId: stableIdSchema,
  blueprintRevisionId: stableIdSchema,
  measurementObjectiveId: stableIdSchema,
  assignedAtMs: timestampMsSchema,
  assignmentDigest: sha256HexSchema,
  predecessorAssignmentId: stableIdSchema.nullable(),
  preregistrationId: stableIdSchema,
}).strict()
export type PhaseFMilestoneAssignment = z.infer<typeof phaseFMilestoneAssignmentSchema>

export const phaseFMilestoneAssignmentInputSchema = z.object({
  learnerKey: opaqueLearnerKeySchema,
  milestoneRevisionId: stableIdSchema,
  blueprintRevisionId: stableIdSchema,
  measurementObjectiveId: stableIdSchema,
  preregistrationId: stableIdSchema,
  assignedAtMs: timestampMsSchema,
  randomizationSalt: z.string()
    .min(8, 'Randomization salt must be at least 8 characters')
    .max(128, 'Randomization salt must not exceed 128 characters')
    .refine(isSafePhaseFText, 'Randomization salt contains prohibited control or format characters')
    .refine(value => value === value.trim(), 'Randomization salt must not have leading or trailing whitespace'),
  analysisVersion: z.literal(LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION).optional(),
}).strict()
export type PhaseFMilestoneAssignmentInput = z.infer<typeof phaseFMilestoneAssignmentInputSchema>

export interface AssignMilestoneSequencingOptions {
  readonly enabled?: boolean
  readonly bypassDefaultOffForReplayOrTest?: boolean
}

export type AssignMilestoneSequencingResult =
  | Readonly<{
    status: 'disabled'
    reasonCode: 'capability_disabled'
    assignment: null
  }>
  | Readonly<{
    status: 'assigned'
    reasonCode: 'deterministic_arm_assigned'
    assignment: PhaseFMilestoneAssignment
  }>

function computeMilestoneArmFromTuple(tuple: {
  readonly learnerKey: string
  readonly milestoneRevisionId: string
  readonly analysisVersion: typeof LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
  readonly randomizationSalt: string
}): PhaseFSequencingArm {
  const canonicalTuple = serializeCanonicalPhaseFJson({
    analysisVersion: tuple.analysisVersion,
    learnerKey: tuple.learnerKey,
    milestoneRevisionId: tuple.milestoneRevisionId,
    randomizationSalt: tuple.randomizationSalt,
  })
  const digest = sha256HexPure(`phase-f-milestone-arm:v1:${canonicalTuple}`)
  const top32 = Number.parseInt(digest.slice(0, 8), 16)
  return top32 < 0x80000000 ? 'fixed' : 'adaptive'
}

function computeAssignmentIdentity(fields: {
  readonly arm: PhaseFSequencingArm
  readonly analysisVersion: typeof LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
  readonly learnerKey: string
  readonly milestoneRevisionId: string
  readonly blueprintRevisionId: string
  readonly measurementObjectiveId: string
  readonly predecessorAssignmentId: string | null
  readonly preregistrationId: string
}): { readonly assignmentId: string, readonly assignmentDigest: string } {
  const canonical = serializeCanonicalPhaseFJson(fields)
  const assignmentDigest = sha256HexPure(`phase-f-assignment-identity:v1:${canonical}`)
  const assignmentId = `mseq_${assignmentDigest.slice(0, 24)}`
  return { assignmentId, assignmentDigest }
}

function assertValidMilestoneAssignmentIdentity(
  assignment: PhaseFMilestoneAssignment,
  label: string,
): void {
  const expectedIdentity = computeAssignmentIdentity({
    arm: assignment.arm,
    analysisVersion: assignment.analysisVersion,
    learnerKey: assignment.learnerKey,
    milestoneRevisionId: assignment.milestoneRevisionId,
    blueprintRevisionId: assignment.blueprintRevisionId,
    measurementObjectiveId: assignment.measurementObjectiveId,
    predecessorAssignmentId: assignment.predecessorAssignmentId,
    preregistrationId: assignment.preregistrationId,
  })
  if (
    assignment.assignmentId !== expectedIdentity.assignmentId
    || assignment.assignmentDigest !== expectedIdentity.assignmentDigest
  ) {
    throw new LearnInputValidationError(
      `${label} failed assignmentId/assignmentDigest identity verification`,
    )
  }
}

/**
 * Deterministically assigns `fixed` vs `adaptive` sequencing once per
 * `(learnerKey, milestoneRevisionId, analysisVersion, randomizationSalt)`.
 * 100% immutable across retries and independent of timestamps or call order.
 * Enforces a single pre-named `measurementObjectiveId` before assignment and
 * stays default-off unless `{ enabled: true }` or
 * `{ bypassDefaultOffForReplayOrTest: true }` is explicitly supplied.
 */
export function assignMilestoneSequencingArm(
  input: unknown,
  options: AssignMilestoneSequencingOptions = {},
): AssignMilestoneSequencingResult {
  const validated = parseStrict(
    phaseFMilestoneAssignmentInputSchema,
    input,
    'Phase F milestone sequencing assignment input',
  )
  const analysisVersion = validated.analysisVersion ?? LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION

  const isEnabled = options.enabled ?? isPhaseFMilestoneSequencingExperimentEnabled()
  if (!isEnabled && !options.bypassDefaultOffForReplayOrTest) {
    return deepFreeze({
      status: 'disabled' as const,
      reasonCode: 'capability_disabled' as const,
      assignment: null,
    })
  }

  const arm = computeMilestoneArmFromTuple({
    learnerKey: validated.learnerKey,
    milestoneRevisionId: validated.milestoneRevisionId,
    analysisVersion,
    randomizationSalt: validated.randomizationSalt,
  })

  const { assignmentId, assignmentDigest } = computeAssignmentIdentity({
    arm,
    analysisVersion,
    learnerKey: validated.learnerKey,
    milestoneRevisionId: validated.milestoneRevisionId,
    blueprintRevisionId: validated.blueprintRevisionId,
    measurementObjectiveId: validated.measurementObjectiveId,
    predecessorAssignmentId: null,
    preregistrationId: validated.preregistrationId,
  })

  const assignment = parseStrict(
    phaseFMilestoneAssignmentSchema,
    {
      assignmentId,
      arm,
      analysisVersion,
      learnerKey: validated.learnerKey,
      milestoneRevisionId: validated.milestoneRevisionId,
      blueprintRevisionId: validated.blueprintRevisionId,
      measurementObjectiveId: validated.measurementObjectiveId,
      assignedAtMs: validated.assignedAtMs,
      assignmentDigest,
      predecessorAssignmentId: null,
      preregistrationId: validated.preregistrationId,
    },
    'Phase F milestone sequencing assignment',
  )

  return deepFreeze({
    status: 'assigned' as const,
    reasonCode: 'deterministic_arm_assigned' as const,
    assignment,
  })
}

export const phaseFGraphSuccessorInputSchema = z.object({
  learnerKey: opaqueLearnerKeySchema,
  successorMilestoneRevisionId: stableIdSchema,
  successorBlueprintRevisionId: stableIdSchema,
  measurementObjectiveId: stableIdSchema,
  linkedAtMs: timestampMsSchema,
}).strict()
export type PhaseFGraphSuccessorInput = z.infer<typeof phaseFGraphSuccessorInputSchema>

/**
 * Links a graph successor Milestone Revision back to `originalAssignment.arm`
 * without re-randomizing (ADR-0016). Rejects cross-learner linkage and
 * self-linkage fail-closed.
 */
export function linkGraphSuccessorAssignment(
  originalAssignmentInput: unknown,
  successorInput: unknown,
): PhaseFMilestoneAssignment {
  const original = parseStrict(
    phaseFMilestoneAssignmentSchema,
    originalAssignmentInput,
    'Phase F original milestone assignment',
  )
  const successor = parseStrict(
    phaseFGraphSuccessorInputSchema,
    successorInput,
    'Phase F graph successor input',
  )

  assertValidMilestoneAssignmentIdentity(original, 'Original milestone assignment')

  if (successor.learnerKey !== original.learnerKey) {
    throw new LearnInputValidationError(
      'Graph successor assignment cannot link across different learner keys',
    )
  }
  if (successor.successorMilestoneRevisionId === original.milestoneRevisionId) {
    throw new LearnInputValidationError(
      'Graph successor milestoneRevisionId must differ from the original milestoneRevisionId',
    )
  }
  if (successor.linkedAtMs < original.assignedAtMs) {
    throw new LearnInputValidationError(
      'Graph successor linkedAtMs cannot precede original assignedAtMs',
    )
  }

  const { assignmentId, assignmentDigest } = computeAssignmentIdentity({
    arm: original.arm,
    analysisVersion: original.analysisVersion,
    learnerKey: original.learnerKey,
    milestoneRevisionId: successor.successorMilestoneRevisionId,
    blueprintRevisionId: successor.successorBlueprintRevisionId,
    measurementObjectiveId: successor.measurementObjectiveId,
    predecessorAssignmentId: original.assignmentId,
    preregistrationId: original.preregistrationId,
  })

  const linked = parseStrict(
    phaseFMilestoneAssignmentSchema,
    {
      assignmentId,
      arm: original.arm,
      analysisVersion: original.analysisVersion,
      learnerKey: original.learnerKey,
      milestoneRevisionId: successor.successorMilestoneRevisionId,
      blueprintRevisionId: successor.successorBlueprintRevisionId,
      measurementObjectiveId: successor.measurementObjectiveId,
      assignedAtMs: successor.linkedAtMs,
      assignmentDigest,
      predecessorAssignmentId: original.assignmentId,
      preregistrationId: original.preregistrationId,
    },
    'Phase F linked successor assignment',
  )

  return deepFreeze(linked)
}

// ----------------------------------------------------------------------------
// Separate Delivered-Exposure Record (ADR-0016)
// ----------------------------------------------------------------------------

export const phaseFDeliveredExposureSchema = z.object({
  exposureId: stableIdSchema,
  assignmentId: stableIdSchema,
  assignmentDigest: sha256HexSchema,
  learnerKey: opaqueLearnerKeySchema,
  milestoneRevisionId: stableIdSchema,
  analysisVersion: z.literal(LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION),
  exposureStatus: z.enum(PHASE_F_EXPOSURE_STATUSES),
  deliveredMove: z.enum(PHASE_F_NEXT_MOVES).nullable(),
  recordedAtMs: timestampMsSchema,
  outcomeWindowClosedAtMs: timestampMsSchema.nullable(),
}).strict().superRefine((value, ctx) => {
  if (
    (value.exposureStatus === 'not_delivered' || value.exposureStatus === 'withdrawn_suppressed')
    && value.deliveredMove !== null
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['deliveredMove'],
      message: `deliveredMove must be null when exposureStatus is "${value.exposureStatus}"`,
    })
  }
  if (value.exposureStatus === 'delivered' && value.deliveredMove === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['deliveredMove'],
      message: 'deliveredMove is required when exposureStatus is "delivered"',
    })
  }
  if (value.outcomeWindowClosedAtMs !== null && value.outcomeWindowClosedAtMs < value.recordedAtMs) {
    ctx.addIssue({
      code: 'custom',
      path: ['outcomeWindowClosedAtMs'],
      message: 'outcomeWindowClosedAtMs cannot precede recordedAtMs',
    })
  }
})
export type PhaseFDeliveredExposure = z.infer<typeof phaseFDeliveredExposureSchema>

export function validatePhaseFDeliveredExposure(input: unknown): PhaseFDeliveredExposure {
  return deepFreeze(
    parseStrict(phaseFDeliveredExposureSchema, input, 'Phase F delivered exposure record'),
  )
}

// ----------------------------------------------------------------------------
// Preregistration Guard & Learner-Clustered Day-30 VLG Estimator (ADR-0016)
// ----------------------------------------------------------------------------

export const phaseFExperimentPreregistrationSchema = z.object({
  preregistrationId: stableIdSchema,
  analysisVersion: z.literal(LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION),
  frozen: z.literal(true),
  approvedAtMs: z.number().int().min(1).max(PHASE_F_PLANNER_LIMITS.maxTimestampMs),
  protocolSurface: z.literal('today'),
  primaryOutcomeMetric: z.literal('day_30_verified_learning_gain'),
  minSampleSizePerArm: z.number()
    .int()
    .min(PHASE_F_PLANNER_LIMITS.minPreregSampleSizePerArm)
    .max(PHASE_F_PLANNER_LIMITS.maxPreregSampleSizePerArm),
  maxAccrualCap: z.number()
    .int()
    .min(PHASE_F_PLANNER_LIMITS.minPreregSampleSizePerArm * 2)
    .max(PHASE_F_PLANNER_LIMITS.maxPreregAccrualCap),
  minOutcomeCoverageRatio: finiteNumberSchema(0, 1).refine(
    value => value > 0,
    'minOutcomeCoverageRatio must be strictly greater than 0',
  ),
  maxClusterStandardError: finiteNumberSchema(0, 1).refine(
    value => value > 0,
    'maxClusterStandardError must be strictly greater than 0',
  ),
  minPracticalGainDelta: finiteNumberSchema(0, 1).refine(
    value => value > 0,
    'minPracticalGainDelta must be strictly greater than 0',
  ),
}).strict().superRefine((value, ctx) => {
  if (value.maxAccrualCap < value.minSampleSizePerArm * 2) {
    ctx.addIssue({
      code: 'custom',
      path: ['maxAccrualCap'],
      message: 'maxAccrualCap must be at least 2 * minSampleSizePerArm',
    })
  }
})
export type PhaseFExperimentPreregistration = z.infer<typeof phaseFExperimentPreregistrationSchema>

/**
 * Validates that an experiment preregistration is frozen and all accrual,
 * coverage, precision, and minimum-practical-gain bounds are finite and valid.
 */
export function validateExperimentPreregistration(input: unknown): PhaseFExperimentPreregistration {
  return deepFreeze(
    parseStrict(phaseFExperimentPreregistrationSchema, input, 'Phase F experiment preregistration'),
  )
}

export const phaseFIttOutcomeRecordSchema = z.object({
  assignment: phaseFMilestoneAssignmentSchema,
  exposure: phaseFDeliveredExposureSchema.nullable(),
  day30VerifiedLearningGain: finiteNumberSchema(-1, 1).nullable(),
  outcomeWindowClosed: z.boolean(),
}).strict().superRefine((record, ctx) => {
  if (record.exposure !== null) {
    if (record.exposure.assignmentId !== record.assignment.assignmentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'assignmentId'],
        message: 'Exposure assignmentId must match assignment.assignmentId',
      })
    }
    if (record.exposure.assignmentDigest !== record.assignment.assignmentDigest) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'assignmentDigest'],
        message: 'Exposure assignmentDigest must match assignment.assignmentDigest',
      })
    }
    if (record.exposure.learnerKey !== record.assignment.learnerKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'learnerKey'],
        message: 'Exposure learnerKey must match assignment.learnerKey',
      })
    }
    if (record.exposure.milestoneRevisionId !== record.assignment.milestoneRevisionId) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'milestoneRevisionId'],
        message: 'Exposure milestoneRevisionId must match assignment.milestoneRevisionId',
      })
    }
    if (!record.outcomeWindowClosed && record.exposure.outcomeWindowClosedAtMs !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'outcomeWindowClosedAtMs'],
        message: 'exposure.outcomeWindowClosedAtMs must be null when outcomeWindowClosed is false',
      })
    }
    if (record.outcomeWindowClosed && record.exposure.outcomeWindowClosedAtMs === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['exposure', 'outcomeWindowClosedAtMs'],
        message: 'exposure.outcomeWindowClosedAtMs must be non-null when outcomeWindowClosed is true',
      })
    }
  }
})
export type PhaseFIttOutcomeRecord = z.infer<typeof phaseFIttOutcomeRecordSchema>

const phaseFClusteredVlgInputSchema = z.object({
  preregistration: phaseFExperimentPreregistrationSchema,
  records: z.array(z.unknown()).max(PHASE_F_PLANNER_LIMITS.maxIttRecords),
}).strict()

export interface PhaseFArmIttSummary {
  readonly arm: PhaseFSequencingArm
  readonly assignedCount: number
  readonly openWindowExcludedCount: number
  readonly deliveredExposureCount: number
  readonly partialExposureCount: number
  readonly notDeliveredCount: number
  readonly withdrawnSuppressedCount: number
  readonly observedOutcomeCount: number
  readonly missingOutcomeCount: number
  readonly outcomeCoverageRatio: number
  readonly learnerClusterCount: number
  readonly observedLearnerClusterCount: number
  readonly meanVerifiedLearningGain: number | null
  readonly armClusterStandardError: number | null
}

export type PhaseFExperimentReadinessStatus =
  | 'accrual_cap_exceeded'
  | 'insufficient_sample'
  | 'insufficient_coverage'
  | 'insufficient_precision'
  | 'practical_gain_met'
  | 'practical_gain_not_met'

export interface PhaseFClusteredVlgSummary {
  readonly analysisVersion: typeof LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
  readonly preregistrationId: string
  readonly totalEnrolledAssignmentCount: number
  readonly totalAssignedCount: number
  readonly openWindowExcludedCount: number
  readonly totalObservedOutcomeCount: number
  readonly totalMissingOutcomeCount: number
  readonly overallOutcomeCoverageRatio: number
  readonly totalLearnerClusterCount: number
  readonly observedLearnerClusterCount: number
  readonly arms: Readonly<{
    fixed: PhaseFArmIttSummary
    adaptive: PhaseFArmIttSummary
  }>
  readonly meanGainDifference: number | null
  readonly clusterStandardError: number | null
  readonly gates: Readonly<{
    meetsMinSampleSizePerArm: boolean
    withinAccrualCap: boolean
    meetsOutcomeCoverageFloor: boolean
    meetsPrecisionFloor: boolean
    meetsMinimumPracticalGain: boolean
  }>
  readonly readinessStatus: PhaseFExperimentReadinessStatus
}

function summarizeSingleArm(
  arm: PhaseFSequencingArm,
  records: readonly PhaseFIttOutcomeRecord[],
  openWindowExcludedCount: number,
): PhaseFArmIttSummary {
  let deliveredExposureCount = 0
  let partialExposureCount = 0
  let notDeliveredCount = 0
  let withdrawnSuppressedCount = 0
  let observedOutcomeCount = 0
  let outcomeSum = 0

  const allLearners = new Set<string>()
  const observedByLearner = new Map<string, number[]>()

  for (const record of records) {
    allLearners.add(record.assignment.learnerKey)

    const status = record.exposure?.exposureStatus ?? 'not_delivered'
    if (status === 'delivered') deliveredExposureCount += 1
    else if (status === 'partial') partialExposureCount += 1
    else if (status === 'withdrawn_suppressed') withdrawnSuppressedCount += 1
    else notDeliveredCount += 1

    if (record.day30VerifiedLearningGain !== null) {
      observedOutcomeCount += 1
      outcomeSum += record.day30VerifiedLearningGain
      const existing = observedByLearner.get(record.assignment.learnerKey)
      if (existing) existing.push(record.day30VerifiedLearningGain)
      else observedByLearner.set(record.assignment.learnerKey, [record.day30VerifiedLearningGain])
    }
  }

  const assignedCount = records.length
  const missingOutcomeCount = assignedCount - observedOutcomeCount
  const outcomeCoverageRatio = assignedCount > 0 ? observedOutcomeCount / assignedCount : 0
  const meanVerifiedLearningGain = observedOutcomeCount > 0
    ? normalizeZero(outcomeSum / observedOutcomeCount)
    : null

  let armClusterStandardError: number | null = null
  const observedClusterCount = observedByLearner.size
  if (meanVerifiedLearningGain !== null && observedClusterCount >= 2 && observedOutcomeCount > 0) {
    let scoreSqSum = 0
    for (const values of observedByLearner.values()) {
      let clusterResidualSum = 0
      for (const y of values) {
        clusterResidualSum += y - meanVerifiedLearningGain
      }
      const psi = clusterResidualSum / observedOutcomeCount
      scoreSqSum += psi * psi
    }
    const variance = (observedClusterCount / (observedClusterCount - 1)) * scoreSqSum
    armClusterStandardError = normalizeZero(Math.sqrt(Math.max(0, variance)))
  }

  return {
    arm,
    assignedCount,
    openWindowExcludedCount,
    deliveredExposureCount,
    partialExposureCount,
    notDeliveredCount,
    withdrawnSuppressedCount,
    observedOutcomeCount,
    missingOutcomeCount,
    outcomeCoverageRatio,
    learnerClusterCount: allLearners.size,
    observedLearnerClusterCount: observedClusterCount,
    meanVerifiedLearningGain,
    armClusterStandardError,
  }
}

/**
 * Summarizes Intention-To-Treat (ITT) Day-30 Verified Learning Gain by assigned
 * arm (`fixed` vs `adaptive`), verifying every assignment's deterministic
 * `(assignmentId, assignmentDigest, arm)` identity before deduplication and
 * grouping, explicitly retaining untreated and missing-outcome closed-window
 * assignments in the ITT denominator while segregating open-window
 * (`outcomeWindowClosed === false`) records into `openWindowExcludedCount` so
 * they never enter the closed-window ITT denominator or mean VLG. Enforces
 * `withinAccrualCap` against ALL unique enrolled assignments including open
 * windows (`totalEnrolledAssignmentCount = totalAssignedCount + openWindowExcludedCount`),
 * deduplicates on both `assignmentId` and `(learnerKey, milestoneRevisionId, analysisVersion)`,
 * computes learner-clustered mean difference and CR1 cluster-robust standard error
 * clustered by `learnerKey` (requiring >= 2 observed learner clusters per arm),
 * and enforces frozen preregistration accrual, coverage, precision, and
 * practical-gain gates.
 */
export function summarizeClusteredVerifiedLearningGain(input: {
  readonly preregistration: unknown
  readonly records: readonly unknown[]
}): PhaseFClusteredVlgSummary {
  const validatedInput = parseStrict(
    phaseFClusteredVlgInputSchema,
    input,
    'Phase F clustered VLG input',
  )
  const preregistration = validatedInput.preregistration

  const fixedRecords: PhaseFIttOutcomeRecord[] = []
  const adaptiveRecords: PhaseFIttOutcomeRecord[] = []
  let fixedOpenWindowExcludedCount = 0
  let adaptiveOpenWindowExcludedCount = 0
  const seenAssignmentIds = new Set<string>()
  const seenRandomizationUnits = new Set<string>()
  const allLearners = new Set<string>()
  const observedLearners = new Set<string>()

  for (let i = 0; i < validatedInput.records.length; i++) {
    const record = parseStrict(
      phaseFIttOutcomeRecordSchema,
      validatedInput.records[i],
      `Phase F ITT record [${i}]`,
    )
    assertValidMilestoneAssignmentIdentity(
      record.assignment,
      `Phase F ITT record [${i}] milestone assignment`,
    )
    if (record.assignment.preregistrationId !== preregistration.preregistrationId) {
      throw new LearnInputValidationError(
        `ITT record [${i}] preregistrationId "${record.assignment.preregistrationId}" does not match "${preregistration.preregistrationId}"`,
      )
    }
    if (record.assignment.analysisVersion !== preregistration.analysisVersion) {
      throw new LearnInputValidationError(
        `ITT record [${i}] analysisVersion does not match preregistration analysisVersion`,
      )
    }
    if (seenAssignmentIds.has(record.assignment.assignmentId)) {
      throw new LearnInputValidationError(
        `Duplicate ITT assignmentId "${record.assignment.assignmentId}" at index ${i}`,
      )
    }
    const randomizationUnitKey = serializeCanonicalPhaseFJson([
      record.assignment.learnerKey,
      record.assignment.milestoneRevisionId,
      record.assignment.analysisVersion,
    ])
    if (seenRandomizationUnits.has(randomizationUnitKey)) {
      throw new LearnInputValidationError(
        `Duplicate ITT randomization unit (${record.assignment.learnerKey}, ${record.assignment.milestoneRevisionId}, ${record.assignment.analysisVersion}) at index ${i}`,
      )
    }
    seenAssignmentIds.add(record.assignment.assignmentId)
    seenRandomizationUnits.add(randomizationUnitKey)

    if (!record.outcomeWindowClosed) {
      if (record.assignment.arm === 'fixed') {
        fixedOpenWindowExcludedCount += 1
      }
      else {
        adaptiveOpenWindowExcludedCount += 1
      }
      continue
    }

    allLearners.add(record.assignment.learnerKey)
    if (record.day30VerifiedLearningGain !== null) {
      observedLearners.add(record.assignment.learnerKey)
    }
    if (record.assignment.arm === 'fixed') {
      fixedRecords.push(record)
    }
    else {
      adaptiveRecords.push(record)
    }
  }

  const fixedSummary = summarizeSingleArm('fixed', fixedRecords, fixedOpenWindowExcludedCount)
  const adaptiveSummary = summarizeSingleArm('adaptive', adaptiveRecords, adaptiveOpenWindowExcludedCount)

  const totalAssignedCount = fixedSummary.assignedCount + adaptiveSummary.assignedCount
  const openWindowExcludedCount = fixedSummary.openWindowExcludedCount + adaptiveSummary.openWindowExcludedCount
  const totalEnrolledAssignmentCount = totalAssignedCount + openWindowExcludedCount
  const totalObservedOutcomeCount = fixedSummary.observedOutcomeCount + adaptiveSummary.observedOutcomeCount
  const totalMissingOutcomeCount = totalAssignedCount - totalObservedOutcomeCount
  const overallOutcomeCoverageRatio = totalAssignedCount > 0
    ? totalObservedOutcomeCount / totalAssignedCount
    : 0

  const meanGainDifference = (
    adaptiveSummary.meanVerifiedLearningGain !== null
    && fixedSummary.meanVerifiedLearningGain !== null
  )
    ? normalizeZero(adaptiveSummary.meanVerifiedLearningGain - fixedSummary.meanVerifiedLearningGain)
    : null

  // Liang-Zeger CR1 cluster-robust variance estimator clustered by learnerKey.
  // Accounts for both within-arm repeated milestones and cross-arm within-learner covariance.
  // Requires at least 2 observed learner clusters in EACH arm to avoid a degenerate
  // zero-residual false-zero SE when each arm has only a single learner cluster.
  let clusterStandardError: number | null = null
  const observedClusterCount = observedLearners.size
  if (
    meanGainDifference !== null
    && adaptiveSummary.meanVerifiedLearningGain !== null
    && fixedSummary.meanVerifiedLearningGain !== null
    && adaptiveSummary.observedOutcomeCount > 0
    && fixedSummary.observedOutcomeCount > 0
    && observedClusterCount >= 2
    && fixedSummary.observedLearnerClusterCount >= 2
    && adaptiveSummary.observedLearnerClusterCount >= 2
  ) {
    const clusterScores = new Map<string, number>()
    const meanAdaptive = adaptiveSummary.meanVerifiedLearningGain
    const meanFixed = fixedSummary.meanVerifiedLearningGain
    const nAdaptive = adaptiveSummary.observedOutcomeCount
    const nFixed = fixedSummary.observedOutcomeCount

    for (const record of adaptiveRecords) {
      if (record.day30VerifiedLearningGain === null) continue
      const key = record.assignment.learnerKey
      const contribution = (record.day30VerifiedLearningGain - meanAdaptive) / nAdaptive
      clusterScores.set(key, (clusterScores.get(key) ?? 0) + contribution)
    }
    for (const record of fixedRecords) {
      if (record.day30VerifiedLearningGain === null) continue
      const key = record.assignment.learnerKey
      const contribution = -(record.day30VerifiedLearningGain - meanFixed) / nFixed
      clusterScores.set(key, (clusterScores.get(key) ?? 0) + contribution)
    }

    let scoreSqSum = 0
    for (const score of clusterScores.values()) {
      scoreSqSum += score * score
    }
    const variance = (observedClusterCount / (observedClusterCount - 1)) * scoreSqSum
    clusterStandardError = normalizeZero(Math.sqrt(Math.max(0, variance)))
  }

  const meetsMinSampleSizePerArm = fixedSummary.assignedCount >= preregistration.minSampleSizePerArm
    && adaptiveSummary.assignedCount >= preregistration.minSampleSizePerArm
  const withinAccrualCap = totalEnrolledAssignmentCount <= preregistration.maxAccrualCap
  const meetsOutcomeCoverageFloor = fixedSummary.outcomeCoverageRatio >= preregistration.minOutcomeCoverageRatio
    && adaptiveSummary.outcomeCoverageRatio >= preregistration.minOutcomeCoverageRatio
  const meetsPrecisionFloor = clusterStandardError !== null
    && Number.isFinite(clusterStandardError)
    && clusterStandardError <= preregistration.maxClusterStandardError
  const meetsMinimumPracticalGain = meanGainDifference !== null
    && Number.isFinite(meanGainDifference)
    && meanGainDifference >= preregistration.minPracticalGainDelta

  let readinessStatus: PhaseFExperimentReadinessStatus
  if (!withinAccrualCap) {
    readinessStatus = 'accrual_cap_exceeded'
  }
  else if (!meetsMinSampleSizePerArm) {
    readinessStatus = 'insufficient_sample'
  }
  else if (!meetsOutcomeCoverageFloor) {
    readinessStatus = 'insufficient_coverage'
  }
  else if (!meetsPrecisionFloor) {
    readinessStatus = 'insufficient_precision'
  }
  else if (meetsMinimumPracticalGain) {
    readinessStatus = 'practical_gain_met'
  }
  else {
    readinessStatus = 'practical_gain_not_met'
  }

  const summary: PhaseFClusteredVlgSummary = {
    analysisVersion: preregistration.analysisVersion,
    preregistrationId: preregistration.preregistrationId,
    totalEnrolledAssignmentCount,
    totalAssignedCount,
    openWindowExcludedCount,
    totalObservedOutcomeCount,
    totalMissingOutcomeCount,
    overallOutcomeCoverageRatio,
    totalLearnerClusterCount: allLearners.size,
    observedLearnerClusterCount: observedClusterCount,
    arms: {
      fixed: fixedSummary,
      adaptive: adaptiveSummary,
    },
    meanGainDifference,
    clusterStandardError,
    gates: {
      meetsMinSampleSizePerArm,
      withinAccrualCap,
      meetsOutcomeCoverageFloor,
      meetsPrecisionFloor,
      meetsMinimumPracticalGain,
    },
    readinessStatus,
  }

  assertPhaseFPlannerStandard20Clean(summary, 'Phase F clustered VLG summary')
  return deepFreeze(summary)
}
