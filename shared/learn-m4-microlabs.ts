import { z } from 'zod'
import { LearnInputValidationError } from './learn-v2-errors'

/**
 * Milestone M4-02 — Pure Declarative Tier 2 Micro-Labs Catalogue, Schemas & Deterministic Engines.
 *
 * 100% pure, module-load-pure TypeScript + Zod v4 module with ZERO Convex, Nitro, Vue,
 * DOM, network, or `Math.random()` usage.
 *
 * Governing invariants:
 * - ADR-0010 typed catalogue discipline: strict versioned JSON schemas (`.strict()` everywhere)
 *   for 3 closed declarative engines (`curve_slider_plotter`, `algorithm_stepper`,
 *   `probability_bayes_simulator`). Zero string `eval`, `Function`, HTML/script markup,
 *   unsafe URI schemes, or model-defined actions. Python/SQLite/JS WASM execution remains
 *   strictly separate for M4-04.
 * - ADR-0009 provenance discipline: every envelope declares `provenanceTier` (`'T0' | 'T1' | 'T2'`),
 *   `awardsMastery: false` (Tier 2 micro-labs are always interactive practice, never mastery awards),
 *   `rightsDependent`, and `sourceDependencies`. `T2` templates always project `'not source-checked'`.
 * - Canonical rights-withdrawal fail-closed (`G-01`): `projectPublicMicroLabTemplate` normalizes
 *   URLs identically to `shared/learn-m3-starter-tracks.ts` and suppresses `spec`, `accessibleFallback`,
 *   `summary`, and `sourceDependencies` (`availability: 'source_withdrawn_suppressed'`) whenever ANY
 *   dependency matches a withdrawn canonical URL.
 * - Learn Standard `#20` structural isolation (`G-03`): `.strict()` schemas PLUS recursive
 *   `detectMicroLabForbiddenDisclosureKeys` reject forbidden grading/answer keys across inputs,
 *   specs, and generated accessible fallbacks.
 */

export const LEARN_M4_MICROLAB_CONTRACT_VERSION = 'learn-v2.m4-microlab.v1' as const

export const LEARN_M4_MICROLAB_ENGINES = Object.freeze([
  'curve_slider_plotter',
  'algorithm_stepper',
  'probability_bayes_simulator',
] as const)
export type MicroLabEngineKind = typeof LEARN_M4_MICROLAB_ENGINES[number]

export const LEARN_M4_MICROLAB_PROVENANCE_TIERS = Object.freeze([
  'T0',
  'T1',
  'T2',
] as const)
export type MicroLabProvenanceTier = typeof LEARN_M4_MICROLAB_PROVENANCE_TIERS[number]

export const MICROLAB_T0_PROVENANCE_LABEL = 'source-checked' as const
export const MICROLAB_T1_PROVENANCE_LABEL = 'attributed web source (not yet promoted to T0)' as const
export const MICROLAB_T2_PROVENANCE_LABEL = 'not source-checked' as const

export const MICROLAB_PROVENANCE_LABELS = Object.freeze({
  T0: MICROLAB_T0_PROVENANCE_LABEL,
  T1: MICROLAB_T1_PROVENANCE_LABEL,
  T2: MICROLAB_T2_PROVENANCE_LABEL,
} as const)

export const MICROLAB_AVAILABILITIES = Object.freeze([
  'available',
  'source_withdrawn_suppressed',
] as const)
export type MicroLabAvailability = typeof MICROLAB_AVAILABILITIES[number]

export const MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE = 'One or more sources backing this interactive micro-lab have been withdrawn pending rights review. Interactive controls and accessible fallback transcripts are temporarily unavailable.' as const

export const CURVE_PLOTTER_LIMITS = Object.freeze({
  maxAstDepth: 8,
  maxAstNodes: 48,
  maxParameters: 6,
  minSampleCount: 16,
  maxSampleCount: 256,
  maxCurves: 4,
  maxReferencePoints: 8,
  maxAnnotations: 8,
  maxAbsNumericBound: 1_000_000,
} as const)

export const ALGORITHM_STEPPER_LIMITS = Object.freeze({
  minSteps: 2,
  maxSteps: 32,
  maxNodes: 24,
  maxEdges: 48,
  maxStateEntriesPerStep: 16,
  maxStateArrayLength: 16,
  maxCaptionLength: 240,
} as const)

export const PROBABILITY_SIMULATOR_LIMITS = Object.freeze({
  minHypotheses: 2,
  maxHypotheses: 12,
  priorSumTolerance: 1e-4,
  minTrials: 1,
  maxTrials: 10_000,
  minBins: 4,
  maxBins: 32,
  minBinomialN: 1,
  maxBinomialN: 100,
  minSeed: 0,
  maxSeed: 4_294_967_295,
  maxAbsNumericBound: 1_000_000,
} as const)

export const MICROLAB_ENVELOPE_LIMITS = Object.freeze({
  maxSourceDependencies: 16,
  maxObjectScanDepth: 24,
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
const HTML_TAG_OR_COMMENT_RE = /<\/?[a-z][^>]*>|<\s*\/?\s*(?:script|iframe|object|embed|svg|style|link|meta|base|form)\b|<!--[\s\S]*?-->|\bon[a-z]+\s*=/iu
const UNSAFE_URI_SCHEME_RE = /\b(?:javascript|vbscript|file)\s*:|\bdata\s*:\s*(?:text\/html|application\/javascript|text\/javascript|image\/svg\+xml)/iu
const EXECUTABLE_JS_CONSTRUCT_RE = /\beval\b|\bnew\s+function\b|\bconstructor\s*\.\s*constructor\b|__proto__|\bprototype\s*\[|\b(?:import|require|setTimeout|setInterval)\s*\(|\b(?:window|document|globalThis)\s*\.|\$\{[^}]*\}|=>\s*\{/iu
const FUNCTION_CONSTRUCTOR_RE = /\bFunction\s*(?:\(|\.|\[)/u
const IPV4_HOSTNAME_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u

const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const PARAM_ID_RE = /^[a-z][a-zA-Z0-9_]{0,31}$/u
const GRAPH_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,47}$/u

export function isSafeMicroLabText(value: string): boolean {
  if (hasUnpairedSurrogate(value)) return false
  if (PROHIBITED_CONTROL_OR_FORMAT_RE.test(value)) return false
  if (HTML_TAG_OR_COMMENT_RE.test(value)) return false
  if (UNSAFE_URI_SCHEME_RE.test(value)) return false
  if (EXECUTABLE_JS_CONSTRUCT_RE.test(value)) return false
  if (FUNCTION_CONSTRUCTOR_RE.test(value)) return false
  return true
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable JavaScript constructs')
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
    .refine(value => value.length >= min, `Text must contain at least ${min} characters`)
    .refine(value => value.length <= max, `Text must not exceed ${max} characters`)
}

function safeOptionalEmptyTextSchema(max: number) {
  return z
    .string()
    .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable JavaScript constructs')
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
    .refine(value => value.length <= max, `Text must not exceed ${max} characters`)
}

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

export function isValidMicroLabHttpsUrl(rawUrl: string): boolean {
  if (!isSafeMicroLabText(rawUrl)) return false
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
 * Normalizes a canonical URL using the exact same rules as
 * `normalizeStarterTrackCanonicalUrl` in `shared/learn-m3-starter-tracks.ts`.
 */
export function normalizeMicroLabCanonicalUrl(rawUrl: string): string {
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

function normalizeMicroLabCanonicalUrlForMatching(rawUrl: string): {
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

const httpsUrlSchema = z
  .string()
  .refine(isValidMicroLabHttpsUrl, 'URL must be a valid public HTTPS URL without credentials or fragments')

const stableIdSchema = z
  .string()
  .regex(STABLE_ID_RE, 'Identifier must match lowercase stable ID format')
  .refine(isSafeMicroLabText, 'Identifier contains prohibited content')

const paramIdSchema = z
  .string()
  .regex(PARAM_ID_RE, 'Parameter ID must match /^[a-z][a-zA-Z0-9_]{0,31}$/')
  .refine(id => id !== 'x', 'Parameter ID cannot be reserved variable name "x"')
  .refine(isSafeMicroLabText, 'Parameter ID contains prohibited content')

const graphIdSchema = z
  .string()
  .regex(GRAPH_ID_RE, 'Graph identifier must match /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,47}$/')
  .refine(isSafeMicroLabText, 'Graph identifier contains prohibited content')

// ============================================================================
// Learn Standard #20 Structural Isolation Guard
// ============================================================================

function normalizeDisclosureKey(key: string): string {
  return key.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()
}

export const MICROLAB_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  'answerKey',
  'answer_key',
  'expectedAnswer',
  'expected_answer',
  'correctAnswer',
  'correct_answer',
  'modelAnswer',
  'model_answer',
  'solutionKey',
  'workedSolution',
  'h4WorkedSolution',
  'rubric',
  'rubrics',
  'criteria',
  'weights',
  'tolerances',
  'rubricCriteria',
  'rubric_criteria',
  'rubricSnapshot',
  'assessmentRubric',
  'assessmentRubricSnapshot',
  'assessmentContract',
  'assessmentItem',
  'assessmentItems',
  'assessmentPrompt',
  'gradingCriteria',
  'grading_criteria',
  'gradingGuide',
  'grading_guide',
  'scoringCriteria',
  'scoringWeights',
  'scoring_weights',
  'scoringThreshold',
  'scoringThresholds',
  'scoringBinding',
  'scoringSpec',
  'scoringPrompt',
  'tolerance',
  'gradingTolerance',
  'answerTolerance',
  'passingScorePercent',
  'passing_score_percent',
  'passThreshold',
  'masteryFormula',
  'mastery_formula',
  'criterionResults',
  'criterionWeights',
  'criteriaKeys',
  'essentialCriterionKeys',
  'weightPercent',
  'allEssentialCriteriaMet',
  'scorerNotes',
  'scorer_notes',
  'heldOutItem',
  'heldOutItems',
  'heldOutPrompt',
  'heldOutAssessment',
  'heldOutQuestion',
  'unseenPrompt',
  'rawFolderSecret',
  'caseAlias',
  'generatorVersion',
  'providerRequestId',
  'providerModel',
  'modelRoutingVersion',
] as const)

const FORBIDDEN_DISCLOSURE_KEY_SET: ReadonlySet<string> = new Set(
  MICROLAB_STANDARD_20_FORBIDDEN_KEYS.map(normalizeDisclosureKey),
)

const PROSE_AMBIGUOUS_COLON_KEYS: ReadonlySet<string> = new Set([
  'criteria',
  'weights',
  'tolerances',
])

const EMBEDDED_KEY_TOKEN_RE = /(?:\\*(["'])([A-Za-z_][A-Za-z0-9_-]{2,64})\\*\1|\b([A-Za-z_][A-Za-z0-9_-]{2,64}))\s*([:=])/gu

const FORBIDDEN_DISCLOSURE_PROSE_RE = /(?:\b(?:answer[\s_.:-]?keys?|expected[\s_.:-]?answers?|model[\s_.:-]?answers?|solution[\s_.:-]?keys?|(?:the\s+)?correct\s+(?:answers?|choices?|options?|responses?)\s+(?:is|are)|rubrics?|rubric[\s_.:-]?(?:criteria|snapshot)|assessment[\s_.:-]?(?:rubric(?:[\s_.:-]?snapshot)?|contract|items?)|(?:grading|scoring)[\s_.:-]?(?:criteria|guide|weights?|thresholds?|tolerances?|spec|prompt|binding)|answer[\s_.:-]?tolerances?|passing[\s_.:-]?score[\s_.:-]?percent|mastery[\s_.:-]?formula|criterion[\s_.:-]?(?:results|weights)|criteria[\s_.:-]?keys|essential[\s_.:-]?criterion[\s_.:-]?keys|scorer[\s_.:-]?notes|held[\s_.:-]?out[\s_.:-]?(?:items?|prompts?|questions?|assessments?)|h4[\s_.:-]?worked[\s_.:-]?solution|weight[\s_.:-]?percent|all[\s_.:-]?essential[\s_.:-]?criteria[\s_.:-]?met)\b|\b(?:the\s+)?correct\s+(?:answers?|choices?|options?|responses?)\s*[:=])/iu

export interface MicroLabDisclosureViolation {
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

/**
 * Recursively inspects any micro-lab payload, spec, or accessible text fallback
 * for forbidden Learn Standard #20 disclosure keys, serialized key/value tokens,
 * disclosure prose, circular references, or excessive nesting depth.
 *
 * Returns an empty array when clean; non-empty list of violations otherwise.
 */
export function detectMicroLabForbiddenDisclosureKeys(
  payload: unknown,
  options: { readonly maxDepth?: number } = {},
): readonly MicroLabDisclosureViolation[] {
  const maxDepth = options.maxDepth ?? MICROLAB_ENVELOPE_LIMITS.maxObjectScanDepth
  const violations: MicroLabDisclosureViolation[] = []
  const activeAncestors = new WeakSet<object>()

  function scanString(text: string, path: string, depth: number): void {
    if (text.length === 0) return
    const sanitized = text.replace(/\p{Cf}/gu, '')
    if (sanitized.length === 0) return

    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    while (match !== null) {
      const quotedKey = match[2]
      const bareKey = match[3]
      const separator = match[4]
      const candidateKey = quotedKey ?? bareKey
      if (candidateKey) {
        const normalized = normalizeDisclosureKey(candidateKey)
        const isAllowedBareProseColon = quotedKey === undefined
          && separator === ':'
          && PROSE_AMBIGUOUS_COLON_KEYS.has(normalized)
        if (!isAllowedBareProseColon && FORBIDDEN_DISCLOSURE_KEY_SET.has(normalized)) {
          violations.push({
            path,
            kind: 'forbidden_embedded_key',
            key: candidateKey,
            detail: `Forbidden Learn #20 key "${candidateKey}" detected inside string`,
          })
        }
      }
      match = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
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
        if (FORBIDDEN_DISCLOSURE_KEY_SET.has(normalizeDisclosureKey(key))) {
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
  return violations
}

export function assertMicroLabStandard20Clean(
  payload: unknown,
  label = 'Micro-lab payload',
): void {
  const violations = detectMicroLabForbiddenDisclosureKeys(payload)
  if (violations.length > 0) {
    const first = violations[0]!
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`,
    )
  }
}

// ============================================================================
// Engine 1: `curve_slider_plotter` — Bounded Expression AST & Evaluator
// ============================================================================

export const CURVE_BINARY_OPS = Object.freeze(['add', 'sub', 'mul', 'div', 'pow'] as const)
export type CurveBinaryOp = typeof CURVE_BINARY_OPS[number]

export const CURVE_UNARY_OPS = Object.freeze(['sin', 'cos', 'exp', 'ln', 'abs', 'sqrt', 'neg'] as const)
export type CurveUnaryOp = typeof CURVE_UNARY_OPS[number]

export type CurveExpressionAst =
  | { readonly op: 'const', readonly value: number }
  | { readonly op: 'var', readonly name: 'x' }
  | { readonly op: 'param', readonly id: string }
  | { readonly op: CurveBinaryOp, readonly left: CurveExpressionAst, readonly right: CurveExpressionAst }
  | { readonly op: CurveUnaryOp, readonly arg: CurveExpressionAst }

const curveExpressionNodeSchema: z.ZodType<CurveExpressionAst> = z.lazy(() =>
  z.discriminatedUnion('op', [
    z.object({
      op: z.literal('const'),
      value: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
    }).strict(),
    z.object({
      op: z.literal('var'),
      name: z.literal('x'),
    }).strict(),
    z.object({
      op: z.literal('param'),
      id: paramIdSchema,
    }).strict(),
    z.object({
      op: z.literal('add'),
      left: curveExpressionNodeSchema,
      right: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('sub'),
      left: curveExpressionNodeSchema,
      right: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('mul'),
      left: curveExpressionNodeSchema,
      right: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('div'),
      left: curveExpressionNodeSchema,
      right: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('pow'),
      left: curveExpressionNodeSchema,
      right: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('sin'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('cos'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('exp'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('ln'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('abs'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('sqrt'),
      arg: curveExpressionNodeSchema,
    }).strict(),
    z.object({
      op: z.literal('neg'),
      arg: curveExpressionNodeSchema,
    }).strict(),
  ]),
)

export interface CurveAstMetrics {
  readonly depth: number
  readonly nodes: number
  readonly referencedParamIds: ReadonlySet<string>
}

export function analyzeCurveExpressionAst(expr: CurveExpressionAst): CurveAstMetrics {
  const referencedParamIds = new Set<string>()
  let nodes = 0

  function measure(node: CurveExpressionAst): number {
    nodes += 1
    switch (node.op) {
      case 'const':
      case 'var':
        return 1
      case 'param':
        referencedParamIds.add(node.id)
        return 1
      case 'sin':
      case 'cos':
      case 'exp':
      case 'ln':
      case 'abs':
      case 'sqrt':
      case 'neg':
        return 1 + measure(node.arg)
      case 'add':
      case 'sub':
      case 'mul':
      case 'div':
      case 'pow':
        return 1 + Math.max(measure(node.left), measure(node.right))
    }
  }

  const depth = measure(expr)
  return { depth, nodes, referencedParamIds }
}

export const curveExpressionAstSchema = curveExpressionNodeSchema.superRefine((expr, ctx) => {
  const metrics = analyzeCurveExpressionAst(expr)
  if (metrics.depth > CURVE_PLOTTER_LIMITS.maxAstDepth) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `Curve expression AST depth (${metrics.depth}) exceeds maximum ${CURVE_PLOTTER_LIMITS.maxAstDepth}`,
    })
  }
  if (metrics.nodes > CURVE_PLOTTER_LIMITS.maxAstNodes) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `Curve expression AST node count (${metrics.nodes}) exceeds maximum ${CURVE_PLOTTER_LIMITS.maxAstNodes}`,
    })
  }
})

export const curveParameterSchema = z.object({
  id: paramIdSchema,
  label: safeTextSchema(1, 80),
  min: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  max: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  step: finiteNumberSchema(Number.MIN_VALUE, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  defaultValue: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  unit: safeOptionalEmptyTextSchema(24),
}).strict().superRefine((param, ctx) => {
  if (!(param.min < param.max)) {
    ctx.addIssue({
      code: 'custom',
      path: ['max'],
      message: 'Parameter max must be strictly greater than min',
    })
  }
  if (!(param.step > 0)) {
    ctx.addIssue({
      code: 'custom',
      path: ['step'],
      message: 'Parameter step must be strictly positive',
    })
  }
  else if (param.min < param.max && param.step > param.max - param.min) {
    ctx.addIssue({
      code: 'custom',
      path: ['step'],
      message: 'Parameter step must not exceed (max - min)',
    })
  }
  if (param.defaultValue < param.min || param.defaultValue > param.max) {
    ctx.addIssue({
      code: 'custom',
      path: ['defaultValue'],
      message: 'Parameter defaultValue must lie within [min, max]',
    })
  }
})
export type CurveParameter = z.infer<typeof curveParameterSchema>

export const curveDefinitionSchema = z.object({
  id: stableIdSchema,
  label: safeTextSchema(1, 80),
  expression: curveExpressionAstSchema,
}).strict()
export type CurveDefinition = z.infer<typeof curveDefinitionSchema>

export const curveReferencePointSchema = z.object({
  id: stableIdSchema,
  label: safeTextSchema(1, 80),
  x: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  y: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound).optional(),
}).strict()
export type CurveReferencePoint = z.infer<typeof curveReferencePointSchema>

export const curveAnnotationSchema = z.object({
  id: stableIdSchema,
  x: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  text: safeTextSchema(1, 160),
}).strict()
export type CurveAnnotation = z.infer<typeof curveAnnotationSchema>

export const curveSliderPlotterSpecSchema = z.object({
  engine: z.literal('curve_slider_plotter'),
  domain: z.object({
    xMin: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
    xMax: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  }).strict().superRefine((domain, ctx) => {
    if (!(domain.xMin < domain.xMax)) {
      ctx.addIssue({
        code: 'custom',
        path: ['xMax'],
        message: 'Domain xMax must be strictly greater than xMin',
      })
    }
  }),
  yRange: z.object({
    yMin: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
    yMax: finiteNumberSchema(-CURVE_PLOTTER_LIMITS.maxAbsNumericBound, CURVE_PLOTTER_LIMITS.maxAbsNumericBound),
  }).strict().superRefine((yRange, ctx) => {
    if (!(yRange.yMin < yRange.yMax)) {
      ctx.addIssue({
        code: 'custom',
        path: ['yMax'],
        message: 'yRange yMax must be strictly greater than yMin',
      })
    }
  }).optional(),
  xAxisLabel: safeTextSchema(1, 80),
  yAxisLabel: safeTextSchema(1, 80),
  sampleCount: z.number().int().min(CURVE_PLOTTER_LIMITS.minSampleCount).max(CURVE_PLOTTER_LIMITS.maxSampleCount),
  parameters: z.array(curveParameterSchema).max(CURVE_PLOTTER_LIMITS.maxParameters),
  curves: z.array(curveDefinitionSchema).min(1).max(CURVE_PLOTTER_LIMITS.maxCurves),
  referencePoints: z.array(curveReferencePointSchema).max(CURVE_PLOTTER_LIMITS.maxReferencePoints).optional(),
  annotations: z.array(curveAnnotationSchema).max(CURVE_PLOTTER_LIMITS.maxAnnotations).optional(),
}).strict().superRefine((spec, ctx) => {
  const paramIds = new Set<string>()
  for (let i = 0; i < spec.parameters.length; i++) {
    const param = spec.parameters[i]!
    if (paramIds.has(param.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['parameters', i, 'id'],
        message: `Duplicate parameter id "${param.id}"`,
      })
    }
    paramIds.add(param.id)
  }

  const curveIds = new Set<string>()
  for (let i = 0; i < spec.curves.length; i++) {
    const curve = spec.curves[i]!
    if (curveIds.has(curve.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['curves', i, 'id'],
        message: `Duplicate curve id "${curve.id}"`,
      })
    }
    curveIds.add(curve.id)

    const metrics = analyzeCurveExpressionAst(curve.expression)
    for (const refParamId of metrics.referencedParamIds) {
      if (!paramIds.has(refParamId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['curves', i, 'expression'],
          message: `Curve "${curve.id}" references undeclared parameter "${refParamId}"`,
        })
      }
    }
  }

  if (spec.referencePoints) {
    const refIds = new Set<string>()
    for (let i = 0; i < spec.referencePoints.length; i++) {
      const point = spec.referencePoints[i]!
      if (refIds.has(point.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['referencePoints', i, 'id'],
          message: `Duplicate reference point id "${point.id}"`,
        })
      }
      refIds.add(point.id)
      if (point.x < spec.domain.xMin || point.x > spec.domain.xMax) {
        ctx.addIssue({
          code: 'custom',
          path: ['referencePoints', i, 'x'],
          message: `Reference point "${point.id}" x value lies outside domain [${spec.domain.xMin}, ${spec.domain.xMax}]`,
        })
      }
    }
  }

  if (spec.annotations) {
    const annIds = new Set<string>()
    for (let i = 0; i < spec.annotations.length; i++) {
      const annotation = spec.annotations[i]!
      if (annIds.has(annotation.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['annotations', i, 'id'],
          message: `Duplicate annotation id "${annotation.id}"`,
        })
      }
      annIds.add(annotation.id)
      if (annotation.x < spec.domain.xMin || annotation.x > spec.domain.xMax) {
        ctx.addIssue({
          code: 'custom',
          path: ['annotations', i, 'x'],
          message: `Annotation "${annotation.id}" x value lies outside domain [${spec.domain.xMin}, ${spec.domain.xMax}]`,
        })
      }
    }
  }
})
export type CurveSliderPlotterSpec = z.infer<typeof curveSliderPlotterSpecSchema>

export interface CurveSamplePoint {
  readonly x: number
  readonly y: number | null
}

export interface CurveFinitePoint {
  readonly x: number
  readonly y: number
}

export interface EvaluatedCurveSeries {
  readonly id: string
  readonly label: string
  readonly points: readonly CurveSamplePoint[]
  readonly finitePointCount: number
  readonly discontinuityCount: number
  readonly minPoint: CurveFinitePoint | null
  readonly maxPoint: CurveFinitePoint | null
}

export interface CurveAccessibleTableFallback {
  readonly format: 'text_table'
  readonly summary: string
  readonly columns: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly plainText: string
}

export interface CurveSliderPlotterEvaluation {
  readonly engine: 'curve_slider_plotter'
  readonly resolvedParameters: Readonly<Record<string, number>>
  readonly clampedParameterIds: readonly string[]
  readonly curves: readonly EvaluatedCurveSeries[]
  readonly referencePoints: readonly CurveReferencePoint[]
  readonly annotations: readonly CurveAnnotation[]
  readonly accessibleFallback: CurveAccessibleTableFallback
}

function evaluateCurveAstNode(
  node: CurveExpressionAst,
  x: number,
  params: Readonly<Record<string, number>>,
): number | null {
  switch (node.op) {
    case 'const':
      return Number.isFinite(node.value) ? normalizeZero(node.value) : null
    case 'var':
      return Number.isFinite(x) ? normalizeZero(x) : null
    case 'param': {
      const value = params[node.id]
      return typeof value === 'number' && Number.isFinite(value) ? normalizeZero(value) : null
    }
    case 'neg': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      return v === null ? null : normalizeZero(-v)
    }
    case 'abs': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      return v === null ? null : normalizeZero(Math.abs(v))
    }
    case 'sin': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      if (v === null) return null
      const result = Math.sin(v)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'cos': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      if (v === null) return null
      const result = Math.cos(v)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'exp': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      if (v === null) return null
      const result = Math.exp(v)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'ln': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      if (v === null || v <= 0) return null
      const result = Math.log(v)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'sqrt': {
      const v = evaluateCurveAstNode(node.arg, x, params)
      if (v === null || v < 0) return null
      const result = Math.sqrt(v)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'add': {
      const left = evaluateCurveAstNode(node.left, x, params)
      const right = evaluateCurveAstNode(node.right, x, params)
      if (left === null || right === null) return null
      const result = left + right
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'sub': {
      const left = evaluateCurveAstNode(node.left, x, params)
      const right = evaluateCurveAstNode(node.right, x, params)
      if (left === null || right === null) return null
      const result = left - right
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'mul': {
      const left = evaluateCurveAstNode(node.left, x, params)
      const right = evaluateCurveAstNode(node.right, x, params)
      if (left === null || right === null) return null
      const result = left * right
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'div': {
      const left = evaluateCurveAstNode(node.left, x, params)
      const right = evaluateCurveAstNode(node.right, x, params)
      if (left === null || right === null || right === 0) return null
      const result = left / right
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
    case 'pow': {
      const left = evaluateCurveAstNode(node.left, x, params)
      const right = evaluateCurveAstNode(node.right, x, params)
      if (left === null || right === null) return null
      if (left === 0 && right <= 0) return null
      const result = Math.pow(left, right)
      return Number.isFinite(result) ? normalizeZero(result) : null
    }
  }
}

function formatCompactNumber(value: number): string {
  const normalized = normalizeZero(value)
  if (Math.abs(normalized) >= 1e5 || (normalized !== 0 && Math.abs(normalized) < 1e-3)) {
    return normalized.toExponential(3)
  }
  return Number(normalized.toFixed(4)).toString()
}

function selectRepresentativeIndices(total: number, maxRows: number): number[] {
  if (total <= maxRows) {
    return Array.from({ length: total }, (_, idx) => idx)
  }
  const indices: number[] = []
  for (let i = 0; i < maxRows; i++) {
    const idx = i === maxRows - 1 ? total - 1 : Math.round((i * (total - 1)) / (maxRows - 1))
    if (indices[indices.length - 1] !== idx) {
      indices.push(idx)
    }
  }
  return indices
}

export function validateCurveSliderPlotterSpec(input: unknown): CurveSliderPlotterSpec {
  assertMicroLabStandard20Clean(input, 'Curve slider plotter spec')
  const parsed = curveSliderPlotterSpecSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid curve_slider_plotter spec: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  return parsed.data
}

export function evaluateCurveSliderPlotter(
  specInput: unknown,
  parameterOverrides?: Readonly<Record<string, number>>,
): CurveSliderPlotterEvaluation {
  const spec = validateCurveSliderPlotterSpec(specInput)

  const paramById = new Map(spec.parameters.map(param => [param.id, param]))
  const resolvedParameters: Record<string, number> = {}
  const clampedParameterIds: string[] = []

  for (const param of spec.parameters) {
    resolvedParameters[param.id] = normalizeZero(param.defaultValue)
  }

  if (parameterOverrides !== undefined) {
    if (!isPlainObject(parameterOverrides)) {
      throw new LearnInputValidationError('parameterOverrides must be a plain object')
    }
    for (const [key, rawValue] of Object.entries(parameterOverrides)) {
      const param = paramById.get(key)
      if (!param) {
        throw new LearnInputValidationError(`Unknown parameter override "${key}"`)
      }
      if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
        throw new LearnInputValidationError(`Parameter override "${key}" must be a finite number`)
      }
      if (rawValue < param.min) {
        resolvedParameters[key] = normalizeZero(param.min)
        clampedParameterIds.push(key)
      }
      else if (rawValue > param.max) {
        resolvedParameters[key] = normalizeZero(param.max)
        clampedParameterIds.push(key)
      }
      else {
        resolvedParameters[key] = normalizeZero(rawValue)
      }
    }
  }

  const { xMin, xMax } = spec.domain
  const xs: number[] = []
  for (let i = 0; i < spec.sampleCount; i++) {
    const x = i === spec.sampleCount - 1
      ? xMax
      : xMin + ((xMax - xMin) * i) / (spec.sampleCount - 1)
    xs.push(normalizeZero(x))
  }

  const evaluatedCurves: EvaluatedCurveSeries[] = spec.curves.map((curve) => {
    const points: CurveSamplePoint[] = []
    let finitePointCount = 0
    let discontinuityCount = 0
    let minPoint: CurveFinitePoint | null = null
    let maxPoint: CurveFinitePoint | null = null

    for (const x of xs) {
      const y = evaluateCurveAstNode(curve.expression, x, resolvedParameters)
      points.push({ x, y })
      if (y === null) {
        discontinuityCount += 1
      }
      else {
        finitePointCount += 1
        if (minPoint === null || y < minPoint.y) {
          minPoint = { x, y }
        }
        if (maxPoint === null || y > maxPoint.y) {
          maxPoint = { x, y }
        }
      }
    }

    return {
      id: curve.id,
      label: curve.label,
      points,
      finitePointCount,
      discontinuityCount,
      minPoint,
      maxPoint,
    }
  })

  const paramSummary = spec.parameters.length === 0
    ? 'no adjustable parameters'
    : spec.parameters
        .map((param) => {
          const val = formatCompactNumber(resolvedParameters[param.id]!)
          return param.unit ? `${param.label} = ${val} ${param.unit}` : `${param.label} = ${val}`
        })
        .join(', ')

  const extremaSummary = evaluatedCurves
    .map((curve) => {
      if (curve.minPoint === null || curve.maxPoint === null) {
        return `${curve.label}: all ${curve.discontinuityCount} sampled points undefined`
      }
      const discNote = curve.discontinuityCount > 0 ? `, ${curve.discontinuityCount} discontinuities` : ''
      return `${curve.label}: min ${formatCompactNumber(curve.minPoint.y)} at ${spec.xAxisLabel} = ${formatCompactNumber(curve.minPoint.x)}, max ${formatCompactNumber(curve.maxPoint.y)} at ${spec.xAxisLabel} = ${formatCompactNumber(curve.maxPoint.x)}${discNote}`
    })
    .join('; ')

  const columns: string[] = [spec.xAxisLabel, ...evaluatedCurves.map(c => `${c.label} (${spec.yAxisLabel})`)]
  const rowIndices = selectRepresentativeIndices(spec.sampleCount, 9)
  const rows: string[][] = rowIndices.map((idx) => {
    const xLabel = formatCompactNumber(xs[idx]!)
    const yLabels = evaluatedCurves.map((curve) => {
      const yVal = curve.points[idx]!.y
      return yVal === null ? 'undefined (discontinuity)' : formatCompactNumber(yVal)
    })
    return [xLabel, ...yLabels]
  })

  const summary = `Curve plot over ${spec.xAxisLabel} in [${formatCompactNumber(xMin)}, ${formatCompactNumber(xMax)}] (${spec.sampleCount} samples; ${paramSummary}). ${extremaSummary}.`
  const plainTextLines = [
    summary,
    columns.join(' | '),
    ...rows.map(row => row.join(' | ')),
  ]

  const result: CurveSliderPlotterEvaluation = {
    engine: 'curve_slider_plotter',
    resolvedParameters,
    clampedParameterIds,
    curves: evaluatedCurves,
    referencePoints: spec.referencePoints ? [...spec.referencePoints] : [],
    annotations: spec.annotations ? [...spec.annotations] : [],
    accessibleFallback: {
      format: 'text_table',
      summary,
      columns,
      rows,
      plainText: plainTextLines.join('\n'),
    },
  }

  assertMicroLabStandard20Clean(result.accessibleFallback, 'Curve slider plotter accessible fallback')
  return result
}

// ============================================================================
// Engine 2: `algorithm_stepper` — Bounded State-Machine Catalogue & Evaluator
// ============================================================================

const algorithmStateScalarSchema = z.union([
  safeOptionalEmptyTextSchema(120),
  finiteNumberSchema(),
  z.boolean(),
  z.null(),
])
export type AlgorithmStateScalar = z.infer<typeof algorithmStateScalarSchema>

const algorithmStateValueSchema = z.union([
  algorithmStateScalarSchema,
  z.array(algorithmStateScalarSchema).max(ALGORITHM_STEPPER_LIMITS.maxStateArrayLength),
])
export type AlgorithmStateValue = z.infer<typeof algorithmStateValueSchema>

export const algorithmStateEntrySchema = z.object({
  key: safeTextSchema(1, 64),
  value: algorithmStateValueSchema,
}).strict()
export type AlgorithmStateEntry = z.infer<typeof algorithmStateEntrySchema>

export const algorithmNodeSchema = z.object({
  id: graphIdSchema,
  label: safeTextSchema(1, 80),
  group: safeTextSchema(1, 40).optional(),
}).strict()
export type AlgorithmNode = z.infer<typeof algorithmNodeSchema>

export const algorithmEdgeSchema = z.object({
  id: graphIdSchema,
  fromNodeId: graphIdSchema,
  toNodeId: graphIdSchema,
  label: safeTextSchema(1, 64).optional(),
  directed: z.boolean().optional(),
}).strict()
export type AlgorithmEdge = z.infer<typeof algorithmEdgeSchema>

export const algorithmStepSchema = z.object({
  stepIndex: z.number().int().min(0).max(ALGORITHM_STEPPER_LIMITS.maxSteps - 1),
  label: safeTextSchema(1, 120),
  stateSnapshot: z.array(algorithmStateEntrySchema).max(ALGORITHM_STEPPER_LIMITS.maxStateEntriesPerStep),
  activeNodeIds: z.array(graphIdSchema).max(ALGORITHM_STEPPER_LIMITS.maxNodes),
  highlightedEdgeIds: z.array(graphIdSchema).max(ALGORITHM_STEPPER_LIMITS.maxEdges),
  caption: safeTextSchema(1, ALGORITHM_STEPPER_LIMITS.maxCaptionLength),
}).strict().superRefine((step, ctx) => {
  const seenKeys = new Set<string>()
  for (let i = 0; i < step.stateSnapshot.length; i++) {
    const entry = step.stateSnapshot[i]!
    if (seenKeys.has(entry.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['stateSnapshot', i, 'key'],
        message: `Duplicate stateSnapshot key "${entry.key}" in step ${step.stepIndex}`,
      })
    }
    seenKeys.add(entry.key)
  }

  const seenNodes = new Set<string>()
  for (let i = 0; i < step.activeNodeIds.length; i++) {
    const nodeId = step.activeNodeIds[i]!
    if (seenNodes.has(nodeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['activeNodeIds', i],
        message: `Duplicate activeNodeId "${nodeId}" in step ${step.stepIndex}`,
      })
    }
    seenNodes.add(nodeId)
  }

  const seenEdges = new Set<string>()
  for (let i = 0; i < step.highlightedEdgeIds.length; i++) {
    const edgeId = step.highlightedEdgeIds[i]!
    if (seenEdges.has(edgeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['highlightedEdgeIds', i],
        message: `Duplicate highlightedEdgeId "${edgeId}" in step ${step.stepIndex}`,
      })
    }
    seenEdges.add(edgeId)
  }
})
export type AlgorithmStep = z.infer<typeof algorithmStepSchema>

export const algorithmStepperSpecSchema = z.object({
  engine: z.literal('algorithm_stepper'),
  algorithmName: safeTextSchema(2, 120),
  nodes: z.array(algorithmNodeSchema).max(ALGORITHM_STEPPER_LIMITS.maxNodes),
  edges: z.array(algorithmEdgeSchema).max(ALGORITHM_STEPPER_LIMITS.maxEdges),
  steps: z.array(algorithmStepSchema).min(ALGORITHM_STEPPER_LIMITS.minSteps).max(ALGORITHM_STEPPER_LIMITS.maxSteps),
}).strict().superRefine((spec, ctx) => {
  const nodeIds = new Set<string>()
  for (let i = 0; i < spec.nodes.length; i++) {
    const node = spec.nodes[i]!
    if (nodeIds.has(node.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['nodes', i, 'id'],
        message: `Duplicate node id "${node.id}"`,
      })
    }
    nodeIds.add(node.id)
  }

  const edgeIds = new Set<string>()
  for (let i = 0; i < spec.edges.length; i++) {
    const edge = spec.edges[i]!
    if (edgeIds.has(edge.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['edges', i, 'id'],
        message: `Duplicate edge id "${edge.id}"`,
      })
    }
    edgeIds.add(edge.id)

    if (!nodeIds.has(edge.fromNodeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['edges', i, 'fromNodeId'],
        message: `Edge "${edge.id}" references undeclared fromNodeId "${edge.fromNodeId}"`,
      })
    }
    if (!nodeIds.has(edge.toNodeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['edges', i, 'toNodeId'],
        message: `Edge "${edge.id}" references undeclared toNodeId "${edge.toNodeId}"`,
      })
    }
  }

  for (let i = 0; i < spec.steps.length; i++) {
    const step = spec.steps[i]!
    if (step.stepIndex !== i) {
      ctx.addIssue({
        code: 'custom',
        path: ['steps', i, 'stepIndex'],
        message: `Step at position ${i} must have contiguous stepIndex ${i} (received ${step.stepIndex})`,
      })
    }

    for (let j = 0; j < step.activeNodeIds.length; j++) {
      const nodeId = step.activeNodeIds[j]!
      if (!nodeIds.has(nodeId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', i, 'activeNodeIds', j],
          message: `Step ${i} references undeclared activeNodeId "${nodeId}"`,
        })
      }
    }

    for (let j = 0; j < step.highlightedEdgeIds.length; j++) {
      const edgeId = step.highlightedEdgeIds[j]!
      if (!edgeIds.has(edgeId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', i, 'highlightedEdgeIds', j],
          message: `Step ${i} references undeclared highlightedEdgeId "${edgeId}"`,
        })
      }
    }
  }
})
export type AlgorithmStepperSpec = z.infer<typeof algorithmStepperSpecSchema>

export interface AlgorithmStepDiff {
  readonly addedStateKeys: readonly AlgorithmStateEntry[]
  readonly removedStateKeys: readonly { readonly key: string, readonly previousValue: AlgorithmStateValue }[]
  readonly changedStateKeys: readonly { readonly key: string, readonly previousValue: AlgorithmStateValue, readonly nextValue: AlgorithmStateValue }[]
  readonly enteredNodeIds: readonly string[]
  readonly exitedNodeIds: readonly string[]
  readonly activatedEdgeIds: readonly string[]
  readonly deactivatedEdgeIds: readonly string[]
}

export interface AlgorithmAccessibleTranscriptFallback {
  readonly format: 'linear_transcript'
  readonly summary: string
  readonly currentStepLine: string
  readonly transcriptLines: readonly string[]
  readonly plainText: string
}

export interface AlgorithmStepperEvaluation {
  readonly engine: 'algorithm_stepper'
  readonly algorithmName: string
  readonly requestedStepIndex: number
  readonly currentStepIndex: number
  readonly previousStepIndex: number | null
  readonly totalSteps: number
  readonly wasClamped: boolean
  readonly canStepBack: boolean
  readonly canStepForward: boolean
  readonly currentStep: AlgorithmStep
  readonly diffFromPrevious: AlgorithmStepDiff
  readonly accessibleFallback: AlgorithmAccessibleTranscriptFallback
}

function areStateValuesEqual(a: AlgorithmStateValue, b: AlgorithmStateValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false
    }
    return true
  }
  return a === b
}

function formatStateValue(value: AlgorithmStateValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(item => item === null ? 'null' : String(item)).join(', ')}]`
  }
  return value === null ? 'null' : String(value)
}

function cloneStateValue(value: AlgorithmStateValue): AlgorithmStateValue {
  return Array.isArray(value) ? [...value] : value
}

export function validateAlgorithmStepperSpec(input: unknown): AlgorithmStepperSpec {
  assertMicroLabStandard20Clean(input, 'Algorithm stepper spec')
  const parsed = algorithmStepperSpecSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid algorithm_stepper spec: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  return parsed.data
}

export function stepAlgorithmStateMachine(
  specInput: unknown,
  targetStepIndex: number,
): AlgorithmStepperEvaluation {
  const spec = validateAlgorithmStepperSpec(specInput)

  if (typeof targetStepIndex !== 'number' || !Number.isInteger(targetStepIndex)) {
    throw new LearnInputValidationError('targetStepIndex must be a finite integer')
  }

  const maxIndex = spec.steps.length - 1
  const currentStepIndex = Math.max(0, Math.min(maxIndex, targetStepIndex))
  const wasClamped = currentStepIndex !== targetStepIndex
  const previousStepIndex = currentStepIndex > 0 ? currentStepIndex - 1 : null
  const currentStep = spec.steps[currentStepIndex]!
  const previousStep = previousStepIndex !== null ? spec.steps[previousStepIndex]! : null

  const addedStateKeys: AlgorithmStateEntry[] = []
  const removedStateKeys: Array<{ readonly key: string, readonly previousValue: AlgorithmStateValue }> = []
  const changedStateKeys: Array<{ readonly key: string, readonly previousValue: AlgorithmStateValue, readonly nextValue: AlgorithmStateValue }> = []
  const enteredNodeIds: string[] = []
  const exitedNodeIds: string[] = []
  const activatedEdgeIds: string[] = []
  const deactivatedEdgeIds: string[] = []

  if (previousStep !== null) {
    const prevState = new Map(previousStep.stateSnapshot.map(entry => [entry.key, entry.value]))
    const currState = new Map(currentStep.stateSnapshot.map(entry => [entry.key, entry.value]))

    for (const entry of currentStep.stateSnapshot) {
      if (!prevState.has(entry.key)) {
        addedStateKeys.push({ key: entry.key, value: cloneStateValue(entry.value) })
      }
      else {
        const prevVal = prevState.get(entry.key)!
        if (!areStateValuesEqual(prevVal, entry.value)) {
          changedStateKeys.push({
            key: entry.key,
            previousValue: cloneStateValue(prevVal),
            nextValue: cloneStateValue(entry.value),
          })
        }
      }
    }

    for (const entry of previousStep.stateSnapshot) {
      if (!currState.has(entry.key)) {
        removedStateKeys.push({ key: entry.key, previousValue: cloneStateValue(entry.value) })
      }
    }

    const prevNodeSet = new Set(previousStep.activeNodeIds)
    const currNodeSet = new Set(currentStep.activeNodeIds)
    for (const id of currentStep.activeNodeIds) {
      if (!prevNodeSet.has(id)) enteredNodeIds.push(id)
    }
    for (const id of previousStep.activeNodeIds) {
      if (!currNodeSet.has(id)) exitedNodeIds.push(id)
    }

    const prevEdgeSet = new Set(previousStep.highlightedEdgeIds)
    const currEdgeSet = new Set(currentStep.highlightedEdgeIds)
    for (const id of currentStep.highlightedEdgeIds) {
      if (!prevEdgeSet.has(id)) activatedEdgeIds.push(id)
    }
    for (const id of previousStep.highlightedEdgeIds) {
      if (!currEdgeSet.has(id)) deactivatedEdgeIds.push(id)
    }
  }
  else {
    for (const entry of currentStep.stateSnapshot) {
      addedStateKeys.push({ key: entry.key, value: cloneStateValue(entry.value) })
    }
    enteredNodeIds.push(...currentStep.activeNodeIds)
    activatedEdgeIds.push(...currentStep.highlightedEdgeIds)
  }

  const transcriptLines = spec.steps.map((step) => {
    const stateDesc = step.stateSnapshot.length === 0
      ? 'state: empty'
      : `state: ${step.stateSnapshot.map(e => `${e.key}=${formatStateValue(e.value)}`).join(', ')}`
    const nodesDesc = step.activeNodeIds.length === 0 ? 'none' : step.activeNodeIds.join(', ')
    const edgesDesc = step.highlightedEdgeIds.length === 0 ? 'none' : step.highlightedEdgeIds.join(', ')
    return `Step ${step.stepIndex + 1}/${spec.steps.length} (${step.label}): ${step.caption} | ${stateDesc} | active nodes: ${nodesDesc} | highlighted edges: ${edgesDesc}`
  })

  const summary = `${spec.algorithmName} — viewing step ${currentStepIndex + 1} of ${spec.steps.length}: ${currentStep.label}.`
  const currentStepLine = transcriptLines[currentStepIndex]!

  const result: AlgorithmStepperEvaluation = {
    engine: 'algorithm_stepper',
    algorithmName: spec.algorithmName,
    requestedStepIndex: targetStepIndex,
    currentStepIndex,
    previousStepIndex,
    totalSteps: spec.steps.length,
    wasClamped,
    canStepBack: currentStepIndex > 0,
    canStepForward: currentStepIndex < maxIndex,
    currentStep: {
      stepIndex: currentStep.stepIndex,
      label: currentStep.label,
      stateSnapshot: currentStep.stateSnapshot.map(e => ({ key: e.key, value: cloneStateValue(e.value) })),
      activeNodeIds: [...currentStep.activeNodeIds],
      highlightedEdgeIds: [...currentStep.highlightedEdgeIds],
      caption: currentStep.caption,
    },
    diffFromPrevious: {
      addedStateKeys,
      removedStateKeys,
      changedStateKeys,
      enteredNodeIds,
      exitedNodeIds,
      activatedEdgeIds,
      deactivatedEdgeIds,
    },
    accessibleFallback: {
      format: 'linear_transcript',
      summary,
      currentStepLine,
      transcriptLines,
      plainText: [summary, ...transcriptLines].join('\n'),
    },
  }

  assertMicroLabStandard20Clean(result.accessibleFallback, 'Algorithm stepper accessible fallback')
  return result
}

// ============================================================================
// Engine 3: `probability_bayes_simulator` — Exact Bayes & Seeded Monte Carlo
// ============================================================================

export const bayesHypothesisSchema = z.object({
  id: stableIdSchema,
  label: safeTextSchema(1, 100),
  prior: finiteNumberSchema(0, 1),
  likelihood: finiteNumberSchema(0, 1),
}).strict()
export type BayesHypothesis = z.infer<typeof bayesHypothesisSchema>

export const discreteBayesSpecSchema = z.object({
  engine: z.literal('probability_bayes_simulator'),
  mode: z.literal('discrete_bayes'),
  evidenceLabel: safeTextSchema(1, 120),
  hypotheses: z
    .array(bayesHypothesisSchema)
    .min(PROBABILITY_SIMULATOR_LIMITS.minHypotheses)
    .max(PROBABILITY_SIMULATOR_LIMITS.maxHypotheses),
}).strict().superRefine((spec, ctx) => {
  const ids = new Set<string>()
  let priorSum = 0
  for (let i = 0; i < spec.hypotheses.length; i++) {
    const hypothesis = spec.hypotheses[i]!
    if (ids.has(hypothesis.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['hypotheses', i, 'id'],
        message: `Duplicate hypothesis id "${hypothesis.id}"`,
      })
    }
    ids.add(hypothesis.id)
    priorSum += hypothesis.prior
  }

  if (Math.abs(priorSum - 1) > PROBABILITY_SIMULATOR_LIMITS.priorSumTolerance) {
    ctx.addIssue({
      code: 'custom',
      path: ['hypotheses'],
      message: `Hypothesis priors must sum to 1 ± ${PROBABILITY_SIMULATOR_LIMITS.priorSumTolerance} (received ${priorSum.toFixed(6)})`,
    })
  }
})
export type DiscreteBayesSpec = z.infer<typeof discreteBayesSpecSchema>

export const monteCarloDistributionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('bernoulli'),
    p: finiteNumberSchema(0, 1),
  }).strict(),
  z.object({
    kind: z.literal('binomial'),
    n: z.number().int().min(PROBABILITY_SIMULATOR_LIMITS.minBinomialN).max(PROBABILITY_SIMULATOR_LIMITS.maxBinomialN),
    p: finiteNumberSchema(0, 1),
  }).strict(),
  z.object({
    kind: z.literal('normal_clamped'),
    mean: finiteNumberSchema(-PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
    stdDev: finiteNumberSchema(Number.MIN_VALUE, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
    clampMin: finiteNumberSchema(-PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
    clampMax: finiteNumberSchema(-PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
  }).strict().superRefine((dist, ctx) => {
    if (!(dist.stdDev > 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['stdDev'],
        message: 'normal_clamped stdDev must be strictly positive',
      })
    }
    if (!(dist.clampMin < dist.clampMax)) {
      ctx.addIssue({
        code: 'custom',
        path: ['clampMax'],
        message: 'normal_clamped clampMax must be strictly greater than clampMin',
      })
    }
  }),
  z.object({
    kind: z.literal('uniform'),
    min: finiteNumberSchema(-PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
    max: finiteNumberSchema(-PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound, PROBABILITY_SIMULATOR_LIMITS.maxAbsNumericBound),
  }).strict().superRefine((dist, ctx) => {
    if (!(dist.min < dist.max)) {
      ctx.addIssue({
        code: 'custom',
        path: ['max'],
        message: 'uniform max must be strictly greater than min',
      })
    }
  }),
])
export type MonteCarloDistribution = z.infer<typeof monteCarloDistributionSchema>

export const monteCarloSpecSchema = z.object({
  engine: z.literal('probability_bayes_simulator'),
  mode: z.literal('monte_carlo_distribution'),
  variableLabel: safeTextSchema(1, 120),
  distribution: monteCarloDistributionSchema,
  trials: z.number().int().min(PROBABILITY_SIMULATOR_LIMITS.minTrials).max(PROBABILITY_SIMULATOR_LIMITS.maxTrials),
  bins: z.number().int().min(PROBABILITY_SIMULATOR_LIMITS.minBins).max(PROBABILITY_SIMULATOR_LIMITS.maxBins),
  seed: z.number().int().min(PROBABILITY_SIMULATOR_LIMITS.minSeed).max(PROBABILITY_SIMULATOR_LIMITS.maxSeed),
}).strict()
export type MonteCarloSpec = z.infer<typeof monteCarloSpecSchema>

export const probabilityBayesSimulatorSpecSchema = z.discriminatedUnion('mode', [
  discreteBayesSpecSchema,
  monteCarloSpecSchema,
])
export type ProbabilityBayesSimulatorSpec = z.infer<typeof probabilityBayesSimulatorSpecSchema>

export interface ProbabilityAccessibleSummaryFallback {
  readonly format: 'summary_table'
  readonly summary: string
  readonly columns: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly plainText: string
}

export interface EvaluatedBayesHypothesis {
  readonly id: string
  readonly label: string
  readonly prior: number
  readonly likelihood: number
  readonly jointProbability: number
  readonly posterior: number | null
  readonly bayesFactorVsPrior: number | null
}

export interface DiscreteBayesEvaluation {
  readonly engine: 'probability_bayes_simulator'
  readonly mode: 'discrete_bayes'
  readonly evidenceLabel: string
  readonly evidenceProbability: number
  readonly evidenceImpossible: boolean
  readonly hypotheses: readonly EvaluatedBayesHypothesis[]
  readonly accessibleFallback: ProbabilityAccessibleSummaryFallback
}

export interface HistogramBin {
  readonly binIndex: number
  readonly lowerBound: number
  readonly upperBound: number
  readonly count: number
  readonly relativeFrequency: number
}

export interface EmpiricalQuantiles {
  readonly p05: number
  readonly p25: number
  readonly p50: number
  readonly p75: number
  readonly p95: number
}

export interface MonteCarloEvaluation {
  readonly engine: 'probability_bayes_simulator'
  readonly mode: 'monte_carlo_distribution'
  readonly variableLabel: string
  readonly distribution: MonteCarloDistribution
  readonly seedUsed: number
  readonly trials: number
  readonly bins: number
  readonly histogram: readonly HistogramBin[]
  readonly empirical: {
    readonly mean: number
    readonly variance: number
    readonly stdDev: number
    readonly min: number
    readonly max: number
    readonly quantiles: EmpiricalQuantiles
  }
  readonly accessibleFallback: ProbabilityAccessibleSummaryFallback
}

export type ProbabilityBayesSimulatorEvaluation =
  | DiscreteBayesEvaluation
  | MonteCarloEvaluation

export interface DiscreteBayesOverrides {
  readonly priors?: Readonly<Record<string, number>>
  readonly likelihoods?: Readonly<Record<string, number>>
}

export interface MonteCarloOverrides {
  readonly trials?: number
  readonly bins?: number
  readonly seed?: number
  readonly distribution?: MonteCarloDistribution
}

export type ProbabilityBayesSimulatorOverrides =
  | DiscreteBayesOverrides
  | MonteCarloOverrides

/**
 * 100% deterministic Mulberry32 PRNG producing values in [0, 1).
 * Zero `Math.random()` usage anywhere in this module.
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function sampleDistribution(dist: MonteCarloDistribution, rng: () => number): number {
  switch (dist.kind) {
    case 'bernoulli':
      return rng() < dist.p ? 1 : 0
    case 'binomial': {
      let successes = 0
      for (let i = 0; i < dist.n; i++) {
        if (rng() < dist.p) successes += 1
      }
      return successes
    }
    case 'normal_clamped': {
      // Strictly positive u1 guarantees finite Math.log(u1) (never -Infinity).
      const u1 = Math.max(rng(), Number.EPSILON)
      const u2 = rng()
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
      const raw = dist.mean + dist.stdDev * z
      if (!Number.isFinite(raw)) return dist.mean
      return normalizeZero(Math.max(dist.clampMin, Math.min(dist.clampMax, raw)))
    }
    case 'uniform':
      return normalizeZero(dist.min + rng() * (dist.max - dist.min))
  }
}

function computeLinearQuantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 1) return sorted[0]!
  const pos = q * (sorted.length - 1)
  const lower = Math.floor(pos)
  const upper = Math.ceil(pos)
  if (lower === upper) return sorted[lower]!
  const weight = pos - lower
  return normalizeZero(sorted[lower]! * (1 - weight) + sorted[upper]! * weight)
}

export function validateProbabilityBayesSimulatorSpec(input: unknown): ProbabilityBayesSimulatorSpec {
  assertMicroLabStandard20Clean(input, 'Probability/Bayes simulator spec')
  const parsed = probabilityBayesSimulatorSpecSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid probability_bayes_simulator spec: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  return parsed.data
}

export function evaluateProbabilityBayesSimulator(
  specInput: unknown,
  overrides?: ProbabilityBayesSimulatorOverrides,
): ProbabilityBayesSimulatorEvaluation {
  const baseSpec = validateProbabilityBayesSimulatorSpec(specInput)

  if (baseSpec.mode === 'discrete_bayes') {
    let effectiveSpec: DiscreteBayesSpec = baseSpec
    if (overrides !== undefined) {
      if (!isPlainObject(overrides)) {
        throw new LearnInputValidationError('Discrete Bayes overrides must be a plain object')
      }
      const allowedKeys = new Set(['priors', 'likelihoods'])
      for (const key of Object.keys(overrides)) {
        if (!allowedKeys.has(key)) {
          throw new LearnInputValidationError(`Unknown discrete_bayes override key "${key}"`)
        }
      }
      const typedOverrides = overrides as DiscreteBayesOverrides
      const knownIds = new Set(baseSpec.hypotheses.map(h => h.id))

      if (typedOverrides.priors !== undefined) {
        if (!isPlainObject(typedOverrides.priors)) {
          throw new LearnInputValidationError('priors override must be a plain object')
        }
        for (const [id, val] of Object.entries(typedOverrides.priors)) {
          if (!knownIds.has(id)) {
            throw new LearnInputValidationError(`Unknown hypothesis id "${id}" in priors override`)
          }
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new LearnInputValidationError(`Prior override for "${id}" must be a finite number`)
          }
        }
      }

      if (typedOverrides.likelihoods !== undefined) {
        if (!isPlainObject(typedOverrides.likelihoods)) {
          throw new LearnInputValidationError('likelihoods override must be a plain object')
        }
        for (const [id, val] of Object.entries(typedOverrides.likelihoods)) {
          if (!knownIds.has(id)) {
            throw new LearnInputValidationError(`Unknown hypothesis id "${id}" in likelihoods override`)
          }
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new LearnInputValidationError(`Likelihood override for "${id}" must be a finite number`)
          }
        }
      }

      const mergedCandidate: DiscreteBayesSpec = {
        ...baseSpec,
        hypotheses: baseSpec.hypotheses.map(h => ({
          ...h,
          prior: typedOverrides.priors && Object.hasOwn(typedOverrides.priors, h.id)
            ? typedOverrides.priors[h.id]!
            : h.prior,
          likelihood: typedOverrides.likelihoods && Object.hasOwn(typedOverrides.likelihoods, h.id)
            ? typedOverrides.likelihoods[h.id]!
            : h.likelihood,
        })),
      }
      effectiveSpec = validateProbabilityBayesSimulatorSpec(mergedCandidate) as DiscreteBayesSpec
    }

    const joints = effectiveSpec.hypotheses.map(h => normalizeZero(h.prior * h.likelihood))
    const evidenceProbability = normalizeZero(joints.reduce((acc, value) => acc + value, 0))
    const evidenceImpossible = evidenceProbability <= 0

    const evaluatedHypotheses: EvaluatedBayesHypothesis[] = effectiveSpec.hypotheses.map((h, idx) => {
      const joint = joints[idx]!
      const posterior = evidenceImpossible ? null : normalizeZero(joint / evidenceProbability)
      const rawBayesFactor = posterior !== null && h.prior > 0
        ? posterior / h.prior
        : null
      const bayesFactorVsPrior = rawBayesFactor !== null && Number.isFinite(rawBayesFactor)
        ? normalizeZero(rawBayesFactor)
        : null
      return {
        id: h.id,
        label: h.label,
        prior: normalizeZero(h.prior),
        likelihood: normalizeZero(h.likelihood),
        jointProbability: joint,
        posterior,
        bayesFactorVsPrior,
      }
    })

    const columns = ['Hypothesis', 'Prior P(H)', 'Likelihood P(E|H)', 'Joint P(H and E)', 'Posterior P(H|E)']
    const rows = evaluatedHypotheses.map(h => [
      h.label,
      formatCompactNumber(h.prior),
      formatCompactNumber(h.likelihood),
      formatCompactNumber(h.jointProbability),
      h.posterior === null ? 'undefined (P(E)=0)' : formatCompactNumber(h.posterior),
    ])

    const summary = evidenceImpossible
      ? `Discrete Bayes update for evidence "${effectiveSpec.evidenceLabel}": total evidence probability P(E) = 0, so posterior probabilities are undefined.`
      : `Discrete Bayes update for evidence "${effectiveSpec.evidenceLabel}": total evidence probability P(E) = ${formatCompactNumber(evidenceProbability)} across ${evaluatedHypotheses.length} hypotheses.`

    const result: DiscreteBayesEvaluation = {
      engine: 'probability_bayes_simulator',
      mode: 'discrete_bayes',
      evidenceLabel: effectiveSpec.evidenceLabel,
      evidenceProbability,
      evidenceImpossible,
      hypotheses: evaluatedHypotheses,
      accessibleFallback: {
        format: 'summary_table',
        summary,
        columns,
        rows,
        plainText: [summary, columns.join(' | '), ...rows.map(r => r.join(' | '))].join('\n'),
      },
    }

    assertMicroLabStandard20Clean(result.accessibleFallback, 'Discrete Bayes accessible fallback')
    return result
  }

  // mode === 'monte_carlo_distribution'
  let effectiveSpec: MonteCarloSpec = baseSpec
  if (overrides !== undefined) {
    if (!isPlainObject(overrides)) {
      throw new LearnInputValidationError('Monte Carlo overrides must be a plain object')
    }
    const allowedKeys = new Set(['trials', 'bins', 'seed', 'distribution'])
    for (const key of Object.keys(overrides)) {
      if (!allowedKeys.has(key)) {
        throw new LearnInputValidationError(`Unknown monte_carlo_distribution override key "${key}"`)
      }
    }
    const typedOverrides = overrides as MonteCarloOverrides
    const mergedCandidate = {
      ...baseSpec,
      trials: typedOverrides.trials !== undefined ? typedOverrides.trials : baseSpec.trials,
      bins: typedOverrides.bins !== undefined ? typedOverrides.bins : baseSpec.bins,
      seed: typedOverrides.seed !== undefined ? typedOverrides.seed : baseSpec.seed,
      distribution: typedOverrides.distribution !== undefined ? typedOverrides.distribution : baseSpec.distribution,
    }
    effectiveSpec = validateProbabilityBayesSimulatorSpec(mergedCandidate) as MonteCarloSpec
  }

  const rng = createMulberry32(effectiveSpec.seed)
  const samples = new Array<number>(effectiveSpec.trials)
  let sum = 0
  let minVal = Number.POSITIVE_INFINITY
  let maxVal = Number.NEGATIVE_INFINITY

  for (let i = 0; i < effectiveSpec.trials; i++) {
    const sample = sampleDistribution(effectiveSpec.distribution, rng)
    samples[i] = sample
    sum += sample
    if (sample < minVal) minVal = sample
    if (sample > maxVal) maxVal = sample
  }

  const mean = normalizeZero(sum / effectiveSpec.trials)
  let squaredDiffSum = 0
  for (let i = 0; i < effectiveSpec.trials; i++) {
    const diff = samples[i]! - mean
    squaredDiffSum += diff * diff
  }
  const variance = normalizeZero(squaredDiffSum / effectiveSpec.trials)
  const stdDev = normalizeZero(Math.sqrt(variance))

  const sorted = [...samples].sort((a, b) => a - b)
  const quantiles: EmpiricalQuantiles = {
    p05: computeLinearQuantile(sorted, 0.05),
    p25: computeLinearQuantile(sorted, 0.25),
    p50: computeLinearQuantile(sorted, 0.50),
    p75: computeLinearQuantile(sorted, 0.75),
    p95: computeLinearQuantile(sorted, 0.95),
  }

  // Determine deterministic finite histogram bounds even when all samples are equal
  // or when positive subnormal spans underflow binWidth to 0.
  let histMin = minVal
  let histMax = maxVal
  if (histMin === histMax || !((histMax - histMin) / effectiveSpec.bins > 0) || !Number.isFinite((histMax - histMin) / effectiveSpec.bins)) {
    histMin = normalizeZero(minVal - 0.5)
    histMax = normalizeZero(maxVal + 0.5)
  }
  const binWidth = (histMax - histMin) / effectiveSpec.bins
  const counts = new Array<number>(effectiveSpec.bins).fill(0)

  for (let i = 0; i < effectiveSpec.trials; i++) {
    const value = samples[i]!
    let binIndex = Math.floor((value - histMin) / binWidth)
    if (!Number.isFinite(binIndex) || binIndex < 0) binIndex = 0
    if (binIndex >= effectiveSpec.bins) binIndex = effectiveSpec.bins - 1
    counts[binIndex] = counts[binIndex]! + 1
  }

  const histogram: HistogramBin[] = counts.map((count, binIndex) => {
    const lowerBound = normalizeZero(histMin + binIndex * binWidth)
    const upperBound = binIndex === effectiveSpec.bins - 1
      ? normalizeZero(histMax)
      : normalizeZero(histMin + (binIndex + 1) * binWidth)
    return {
      binIndex,
      lowerBound,
      upperBound,
      count,
      relativeFrequency: normalizeZero(count / effectiveSpec.trials),
    }
  })

  const columns = ['Bin Range', 'Count', 'Relative Frequency']
  const rows = histogram.map(bin => [
    `[${formatCompactNumber(bin.lowerBound)}, ${formatCompactNumber(bin.upperBound)}${bin.binIndex === effectiveSpec.bins - 1 ? ']' : ')'}`,
    String(bin.count),
    formatCompactNumber(bin.relativeFrequency),
  ])

  const summary = `Monte Carlo simulation for "${effectiveSpec.variableLabel}" (${effectiveSpec.distribution.kind}, trials=${effectiveSpec.trials}, seed=${effectiveSpec.seed}): mean=${formatCompactNumber(mean)}, stdDev=${formatCompactNumber(stdDev)}, median=${formatCompactNumber(quantiles.p50)}, range=[${formatCompactNumber(minVal)}, ${formatCompactNumber(maxVal)}].`

  const result: MonteCarloEvaluation = {
    engine: 'probability_bayes_simulator',
    mode: 'monte_carlo_distribution',
    variableLabel: effectiveSpec.variableLabel,
    distribution: effectiveSpec.distribution,
    seedUsed: effectiveSpec.seed,
    trials: effectiveSpec.trials,
    bins: effectiveSpec.bins,
    histogram,
    empirical: {
      mean,
      variance,
      stdDev,
      min: normalizeZero(minVal),
      max: normalizeZero(maxVal),
      quantiles,
    },
    accessibleFallback: {
      format: 'summary_table',
      summary,
      columns,
      rows,
      plainText: [summary, columns.join(' | '), ...rows.map(r => r.join(' | '))].join('\n'),
    },
  }

  assertMicroLabStandard20Clean(result.accessibleFallback, 'Monte Carlo accessible fallback')
  return result
}

// ============================================================================
// Discriminated Micro-Lab Spec, ADR-0009 Envelope & Public Projection
// ============================================================================

export const microLabSpecSchema = z.union([
  curveSliderPlotterSpecSchema,
  algorithmStepperSpecSchema,
  discreteBayesSpecSchema,
  monteCarloSpecSchema,
])
export type MicroLabSpec = z.infer<typeof microLabSpecSchema>

export type MicroLabAccessibleFallback =
  | CurveAccessibleTableFallback
  | AlgorithmAccessibleTranscriptFallback
  | ProbabilityAccessibleSummaryFallback

export const microLabSourceDependencySchema = z.object({
  canonicalUrl: httpsUrlSchema,
  license: safeTextSchema(2, 120),
  attribution: safeTextSchema(4, 320),
}).strict()
export type MicroLabSourceDependency = z.infer<typeof microLabSourceDependencySchema>

export const microLabTemplateEnvelopeSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MICROLAB_CONTRACT_VERSION),
  labId: stableIdSchema,
  objectiveKey: stableIdSchema,
  title: safeTextSchema(3, 160),
  summary: safeTextSchema(8, 400),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  awardsMastery: z.literal(false),
  rightsDependent: z.boolean(),
  sourceDependencies: z.array(microLabSourceDependencySchema).max(MICROLAB_ENVELOPE_LIMITS.maxSourceDependencies),
  spec: microLabSpecSchema,
}).strict().superRefine((envelope, ctx) => {
  const expectedLabel = MICROLAB_PROVENANCE_LABELS[envelope.provenanceTier]
  if (envelope.provenanceLabel !== undefined && envelope.provenanceLabel !== expectedLabel) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `provenanceLabel for ${envelope.provenanceTier} must be "${expectedLabel}"`,
    })
  }

  if ((envelope.provenanceTier === 'T0' || envelope.provenanceTier === 'T1') && !envelope.rightsDependent) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: `${envelope.provenanceTier} micro-labs must declare rightsDependent: true`,
    })
  }

  if (envelope.rightsDependent && envelope.sourceDependencies.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['sourceDependencies'],
      message: 'rightsDependent micro-labs must declare at least one sourceDependency',
    })
  }

  if (!envelope.rightsDependent && envelope.sourceDependencies.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: 'Micro-labs with sourceDependencies must declare rightsDependent: true',
    })
  }

  const seenNormalizedUrls = new Set<string>()
  for (let i = 0; i < envelope.sourceDependencies.length; i++) {
    const dep = envelope.sourceDependencies[i]!
    const normalized = normalizeMicroLabCanonicalUrl(dep.canonicalUrl)
    if (seenNormalizedUrls.has(normalized)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceDependencies', i, 'canonicalUrl'],
        message: `Duplicate sourceDependency canonicalUrl "${dep.canonicalUrl}"`,
      })
    }
    seenNormalizedUrls.add(normalized)
  }
})
export type MicroLabTemplateEnvelope = z.infer<typeof microLabTemplateEnvelopeSchema>

export interface PublicMicroLabTemplate {
  readonly contractVersion: typeof LEARN_M4_MICROLAB_CONTRACT_VERSION
  readonly labId: string
  readonly objectiveKey: string
  readonly engine: MicroLabEngineKind
  readonly title: string
  readonly summary: string | null
  readonly provenanceTier: MicroLabProvenanceTier
  readonly provenanceLabel: string
  readonly awardsMastery: false
  readonly rightsDependent: boolean
  readonly availability: MicroLabAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
  readonly spec: MicroLabSpec | null
  readonly accessibleFallback: MicroLabAccessibleFallback | null
}

export function validateMicroLabTemplateEnvelope(input: unknown): MicroLabTemplateEnvelope {
  assertMicroLabStandard20Clean(input, 'Micro-lab template envelope')
  const parsed = microLabTemplateEnvelopeSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid micro-lab template envelope: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMicroLabStandard20Clean(parsed.data, 'Validated micro-lab template envelope')
  return parsed.data
}

function buildInitialAccessibleFallback(spec: MicroLabSpec): MicroLabAccessibleFallback {
  switch (spec.engine) {
    case 'curve_slider_plotter':
      return evaluateCurveSliderPlotter(spec).accessibleFallback
    case 'algorithm_stepper':
      return stepAlgorithmStateMachine(spec, 0).accessibleFallback
    case 'probability_bayes_simulator':
      return evaluateProbabilityBayesSimulator(spec).accessibleFallback
  }
}

/**
 * Projects a validated Tier 2 micro-lab envelope into a learner-safe public DTO.
 *
 * Canonical rights-withdrawal fail-closed (`G-01`):
 * If ANY `sourceDependencies[].canonicalUrl` matches a withdrawn canonical URL
 * (using normalized URL comparison matching `shared/learn-m3-starter-tracks.ts`),
 * immediately fails closed with `availability: 'source_withdrawn_suppressed'`,
 * `spec: null`, `accessibleFallback: null`, `summary: null`, `sourceDependencies: []`,
 * and `suppressionNotice` so zero withdrawn excerpts, transcripts, or fallback text
 * are ever served.
 */
export function projectPublicMicroLabTemplate(
  envelopeInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicMicroLabTemplate {
  const envelope = validateMicroLabTemplateEnvelope(envelopeInput)

  const normalizedWithdrawn = new Set<string>()
  const normalizedWithdrawnQueryless = new Set<string>()
  if (withdrawnCanonicalUrls) {
    for (const rawUrl of withdrawnCanonicalUrls) {
      if (typeof rawUrl !== 'string') continue
      const trimmed = rawUrl.trim()
      if (!trimmed) continue
      const matched = normalizeMicroLabCanonicalUrlForMatching(trimmed)
      normalizedWithdrawn.add(normalizeMicroLabCanonicalUrl(trimmed))
      normalizedWithdrawn.add(matched.normalizedWithSortedQuery)
      normalizedWithdrawn.add(trimmed.toLowerCase())
      if (!matched.hasQuery && matched.querylessPathUrl !== null) {
        normalizedWithdrawnQueryless.add(matched.querylessPathUrl)
      }
    }
  }

  let withdrawnSourceCount = 0
  for (const dep of envelope.sourceDependencies) {
    const normalized = normalizeMicroLabCanonicalUrl(dep.canonicalUrl)
    const depMatched = normalizeMicroLabCanonicalUrlForMatching(dep.canonicalUrl)
    const isWithdrawn = normalizedWithdrawn.has(normalized)
      || normalizedWithdrawn.has(depMatched.normalizedWithSortedQuery)
      || normalizedWithdrawn.has(dep.canonicalUrl.trim().toLowerCase())
      || (depMatched.querylessPathUrl !== null && normalizedWithdrawnQueryless.has(depMatched.querylessPathUrl))
    if (isWithdrawn) {
      withdrawnSourceCount += 1
    }
  }

  const provenanceLabel = MICROLAB_PROVENANCE_LABELS[envelope.provenanceTier]

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicMicroLabTemplate = {
      contractVersion: envelope.contractVersion,
      labId: envelope.labId,
      objectiveKey: envelope.objectiveKey,
      engine: envelope.spec.engine,
      title: envelope.title,
      summary: null,
      provenanceTier: envelope.provenanceTier,
      provenanceLabel,
      awardsMastery: false,
      rightsDependent: envelope.rightsDependent,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount,
      suppressionNotice: MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
      sourceDependencies: [],
      spec: null,
      accessibleFallback: null,
    }
    assertMicroLabStandard20Clean(suppressed, 'Suppressed public micro-lab projection')
    return suppressed
  }

  const accessibleFallback = buildInitialAccessibleFallback(envelope.spec)
  const projected: PublicMicroLabTemplate = {
    contractVersion: envelope.contractVersion,
    labId: envelope.labId,
    objectiveKey: envelope.objectiveKey,
    engine: envelope.spec.engine,
    title: envelope.title,
    summary: envelope.summary,
    provenanceTier: envelope.provenanceTier,
    provenanceLabel,
    awardsMastery: false,
    rightsDependent: envelope.rightsDependent,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: envelope.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
    spec: structuredClone(envelope.spec),
    accessibleFallback,
  }

  assertMicroLabStandard20Clean(projected, 'Public micro-lab projection')
  return projected
}

// ============================================================================
// Declarative Tier 2 Micro-Labs Registry & Reference Catalogue
// ============================================================================

const MICROLAB_ENGINE_REGISTRY = Object.freeze([
  {
    engine: 'curve_slider_plotter' as const,
    displayName: 'Curve & Slider Plotter',
    interactiveControls: Object.freeze(['parameter_slider', 'reset_parameters'] as const),
    accessibleFallbackFormat: 'text_table' as const,
    awardsMastery: false as const,
  },
  {
    engine: 'algorithm_stepper' as const,
    displayName: 'Algorithm State Stepper',
    interactiveControls: Object.freeze(['step_back', 'step_forward', 'jump_to_step', 'reset_step'] as const),
    accessibleFallbackFormat: 'linear_transcript' as const,
    awardsMastery: false as const,
  },
  {
    engine: 'probability_bayes_simulator' as const,
    displayName: 'Probability & Bayes Simulator',
    interactiveControls: Object.freeze(['adjust_prior', 'adjust_likelihood', 'adjust_trials', 'reseed_simulation'] as const),
    accessibleFallbackFormat: 'summary_table' as const,
    awardsMastery: false as const,
  },
])

export function getDeclarativeMicroLabRegistry() {
  return {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    engines: MICROLAB_ENGINE_REGISTRY.map(entry => ({
      ...entry,
      interactiveControls: [...entry.interactiveControls],
    })),
    provenanceTiers: [...LEARN_M4_MICROLAB_PROVENANCE_TIERS],
    limits: {
      curveSliderPlotter: { ...CURVE_PLOTTER_LIMITS },
      algorithmStepper: { ...ALGORITHM_STEPPER_LIMITS },
      probabilityBayesSimulator: { ...PROBABILITY_SIMULATOR_LIMITS },
      envelope: { ...MICROLAB_ENVELOPE_LIMITS },
    },
  }
}

const RAW_DECLARATIVE_MICROLAB_TEMPLATES: readonly MicroLabTemplateEnvelope[] = [
  {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    labId: 'quadratic-vertex-explorer',
    objectiveKey: 'algebra-quadratic-vertex-form',
    title: 'Quadratic Vertex & Curvature Explorer',
    summary: 'Adjust curvature a and vertex shift h to observe how a parabola moves across the coordinate plane.',
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
    spec: {
      engine: 'curve_slider_plotter',
      domain: { xMin: -6, xMax: 6 },
      yRange: { yMin: -10, yMax: 20 },
      xAxisLabel: 'x',
      yAxisLabel: 'f(x)',
      sampleCount: 49,
      parameters: [
        { id: 'a', label: 'Curvature (a)', min: -3, max: 3, step: 0.25, defaultValue: 1, unit: '' },
        { id: 'h', label: 'Horizontal shift (h)', min: -4, max: 4, step: 0.5, defaultValue: 0, unit: 'units' },
        { id: 'k', label: 'Vertical shift (k)', min: -5, max: 5, step: 0.5, defaultValue: 0, unit: 'units' },
      ],
      curves: [
        {
          id: 'parabola',
          label: 'f(x) = a(x - h)^2 + k',
          expression: {
            op: 'add',
            left: {
              op: 'mul',
              left: { op: 'param', id: 'a' },
              right: {
                op: 'pow',
                left: {
                  op: 'sub',
                  left: { op: 'var', name: 'x' },
                  right: { op: 'param', id: 'h' },
                },
                right: { op: 'const', value: 2 },
              },
            },
            right: { op: 'param', id: 'k' },
          },
        },
      ],
      referencePoints: [
        { id: 'origin', label: 'Origin', x: 0, y: 0 },
      ],
      annotations: [
        { id: 'symmetry-axis', x: 0, text: 'Default axis of symmetry at x = 0' },
      ],
    },
  },
  {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    labId: 'bfs-queue-traversal',
    objectiveKey: 'cs-graph-bfs-traversal',
    title: 'Breadth-First Search Queue Stepper',
    summary: 'Step through a 4-node graph traversal to inspect how the FIFO queue visits nodes layer by layer.',
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
    spec: {
      engine: 'algorithm_stepper',
      algorithmName: 'Breadth-First Search (FIFO Queue)',
      nodes: [
        { id: 'nA', label: 'Node A (Start)', group: 'layer-0' },
        { id: 'nB', label: 'Node B', group: 'layer-1' },
        { id: 'nC', label: 'Node C', group: 'layer-1' },
        { id: 'nD', label: 'Node D', group: 'layer-2' },
      ],
      edges: [
        { id: 'eAB', fromNodeId: 'nA', toNodeId: 'nB', label: '1', directed: true },
        { id: 'eAC', fromNodeId: 'nA', toNodeId: 'nC', label: '1', directed: true },
        { id: 'eBD', fromNodeId: 'nB', toNodeId: 'nD', label: '2', directed: true },
      ],
      steps: [
        {
          stepIndex: 0,
          label: 'Enqueue start node A',
          stateSnapshot: [
            { key: 'queue', value: ['nA'] },
            { key: 'visited', value: ['nA'] },
            { key: 'depth', value: 0 },
          ],
          activeNodeIds: ['nA'],
          highlightedEdgeIds: [],
          caption: 'Initialize the FIFO queue with start node A and mark A as visited.',
        },
        {
          stepIndex: 1,
          label: 'Dequeue A and discover B, C',
          stateSnapshot: [
            { key: 'queue', value: ['nB', 'nC'] },
            { key: 'visited', value: ['nA', 'nB', 'nC'] },
            { key: 'depth', value: 1 },
          ],
          activeNodeIds: ['nA', 'nB', 'nC'],
          highlightedEdgeIds: ['eAB', 'eAC'],
          caption: 'Pop A from the front of the queue and append its unvisited neighbors B and C.',
        },
        {
          stepIndex: 2,
          label: 'Dequeue B and discover D',
          stateSnapshot: [
            { key: 'queue', value: ['nC', 'nD'] },
            { key: 'visited', value: ['nA', 'nB', 'nC', 'nD'] },
            { key: 'depth', value: 2 },
          ],
          activeNodeIds: ['nB', 'nD'],
          highlightedEdgeIds: ['eBD'],
          caption: 'Pop B before C (FIFO order) and enqueue its unvisited neighbor D at depth 2.',
        },
        {
          stepIndex: 3,
          label: 'Drain remaining frontier',
          stateSnapshot: [
            { key: 'queue', value: [] },
            { key: 'visited', value: ['nA', 'nB', 'nC', 'nD'] },
            { key: 'depth', value: 2 },
          ],
          activeNodeIds: ['nC', 'nD'],
          highlightedEdgeIds: [],
          caption: 'Nodes C and D have no unvisited outgoing neighbors; traversal completes in level order.',
        },
      ],
    },
  },
  {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    labId: 'diagnostic-bayes-updater',
    objectiveKey: 'stats-bayes-base-rate-updating',
    title: 'Base-Rate & Diagnostic Test Bayes Updater',
    summary: 'Explore how rare base rates interact with test sensitivity and false-positive rates via exact Bayes rule.',
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
    spec: {
      engine: 'probability_bayes_simulator',
      mode: 'discrete_bayes',
      evidenceLabel: 'Positive rapid screening result',
      hypotheses: [
        { id: 'condition-present', label: 'Condition present', prior: 0.02, likelihood: 0.95 },
        { id: 'condition-absent', label: 'Condition absent', prior: 0.98, likelihood: 0.05 },
      ],
    },
  },
  {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    labId: 'binomial-sampling-simulator',
    objectiveKey: 'stats-binomial-sampling-distribution',
    title: 'Seeded Binomial Sampling Simulator',
    summary: 'Run deterministic seeded draws from a binomial process to compare empirical quantiles and histogram shape.',
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
    spec: {
      engine: 'probability_bayes_simulator',
      mode: 'monte_carlo_distribution',
      variableLabel: 'Successes in 20 independent trials',
      distribution: { kind: 'binomial', n: 20, p: 0.35 },
      trials: 1000,
      bins: 10,
      seed: 20261215,
    },
  },
]

export function validateMicroLabTemplateCatalog(
  templates: readonly unknown[],
): readonly MicroLabTemplateEnvelope[] {
  const validated: MicroLabTemplateEnvelope[] = []
  const seenLabIds = new Set<string>()

  for (let i = 0; i < templates.length; i++) {
    const envelope = validateMicroLabTemplateEnvelope(templates[i])
    if (seenLabIds.has(envelope.labId)) {
      throw new LearnInputValidationError(`Duplicate micro-lab template labId "${envelope.labId}" at index ${i}`)
    }
    seenLabIds.add(envelope.labId)
    validated.push(envelope)
  }

  return deepFreeze(validated)
}

export const DECLARATIVE_MICROLAB_TEMPLATES: readonly MicroLabTemplateEnvelope[] = validateMicroLabTemplateCatalog(
  RAW_DECLARATIVE_MICROLAB_TEMPLATES,
)

const DECLARATIVE_MICROLABS_BY_ID: ReadonlyMap<string, MicroLabTemplateEnvelope> = new Map(
  DECLARATIVE_MICROLAB_TEMPLATES.map(template => [template.labId, template]),
)

export function getDeclarativeMicroLabTemplateById(labId: string): MicroLabTemplateEnvelope | null {
  return DECLARATIVE_MICROLABS_BY_ID.get(labId) ?? null
}

export function listPublicMicroLabTemplates(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): readonly PublicMicroLabTemplate[] {
  return Object.freeze(
    DECLARATIVE_MICROLAB_TEMPLATES.map(template => projectPublicMicroLabTemplate(template, withdrawnCanonicalUrls)),
  )
}
