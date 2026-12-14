import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_CAPABILITIES,
  LEARN_M2_TUTOR_POLICY_VERSION,
} from './learn-m2-capabilities'
import {
  ALLOWED_T2_TEACHING_USES,
  PROVENANCE_TIER_LABELS,
  PROVENANCE_TIERS,
  T2_REQUIRED_LABEL,
  validateT2TeachingBlock,
  type AllowedT2TeachingUse,
  type ProvenanceTier,
} from './learn-phase-g-discovery'
import {
  hasProhibitedRichTextChars,
  hasUnpairedUtf16Surrogate,
  normalizeLineEndings,
  validateLearnMermaid,
} from './learn-rich-content'
import { detectPrivateRubricEcho, tokenizeNormalized } from './learn-v2-rubric-echo-guard'

export { LEARN_M2_TUTOR_POLICY_VERSION }

export function isLearnM2TutorEnabled(): boolean {
  return HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_CAPABILITIES.inSessionTutor
}

export const M2_TUTOR_ACTIONS = Object.freeze([
  'explain_simpler',
  'go_deeper',
  'show_diagram',
  'progressive_hint',
  'revise_before_answer',
  'fresh_independent_problem',
] as const)

export type M2TutorAction = typeof M2_TUTOR_ACTIONS[number]

export const m2TutorActionValidator = v.union(
  v.literal('explain_simpler'),
  v.literal('go_deeper'),
  v.literal('show_diagram'),
  v.literal('progressive_hint'),
  v.literal('revise_before_answer'),
  v.literal('fresh_independent_problem'),
)

export const m2TutorActionSchema = z.enum(M2_TUTOR_ACTIONS)

export const M2_HINT_TIER_CODES = Object.freeze([
  'H1_question',
  'H2_strategy',
  'H3_partial_example',
  'H4_worked_solution',
] as const)

export type M2HintTierCode = typeof M2_HINT_TIER_CODES[number]
export type M2DisclosedHintTier = 1 | 2 | 3 | 4
export type M2CurrentHintTier = 0 | 1 | 2 | 3 | 4

export const M2_HINT_LADDER_TIERS = Object.freeze([
  { tier: 1 as const, code: 'H1_question' as const, label: 'Guiding Question', contaminatesAttempt: true as const },
  { tier: 2 as const, code: 'H2_strategy' as const, label: 'Strategy', contaminatesAttempt: true as const },
  { tier: 3 as const, code: 'H3_partial_example' as const, label: 'Partial Example', contaminatesAttempt: true as const },
  { tier: 4 as const, code: 'H4_worked_solution' as const, label: 'Worked Solution', contaminatesAttempt: true as const },
] as const)

export const m2HintTierCodeValidator = v.union(
  v.literal('H1_question'),
  v.literal('H2_strategy'),
  v.literal('H3_partial_example'),
  v.literal('H4_worked_solution'),
)

export const m2DisclosedHintTierValidator = v.union(
  v.literal(1),
  v.literal(2),
  v.literal(3),
  v.literal(4),
)

export const m2ProvenanceTierValidator = v.union(
  v.literal('T0'),
  v.literal('T1'),
  v.literal('T2'),
)

export const m2T2TeachingUseValidator = v.union(
  v.literal('analogy'),
  v.literal('example'),
  v.literal('prerequisite_bridge'),
  v.literal('practice_prompt'),
  v.literal('simulation'),
)

export type M2ProvenanceTier = Infer<typeof m2ProvenanceTierValidator>
export type M2T2TeachingUse = Infer<typeof m2T2TeachingUseValidator>

export const M2_TUTOR_LIMITS = Object.freeze({
  defaultStepKey: 'primary',
  maxStepKeyChars: 64,
  maxLearnerPromptChars: 4_000,
  maxLearnerDraftChars: 12_000,
  maxTutorResponseChars: 12_000,
  maxPinnedSources: 16,
  maxRecentTurnsDefault: 10,
  maxRecentTurnsCap: 20,
  maxAttemptCycles: 20,
  maxRevisionCheckpoints: 6,
  maxRevisionCheckpointChars: 240,
  maxMermaidBytes: 2_000,
  maxMermaidLines: 48,
  maxMermaidNodes: 24,
  maxMermaidEdges: 48,
  maxMermaidDescriptionChars: 600,
} as const)

export const SAFE_STEP_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u
export const SAFE_CONVEX_ID_RE = /^[A-Za-z0-9_-]{8,96}$/u
export const SERVER_FRESH_PROBLEM_TOKEN_PREFIX = 'srv_fresh_problem_' as const

const HINT_CODE_TO_TIER: Readonly<Record<M2HintTierCode, M2DisclosedHintTier>> = Object.freeze({
  H1_question: 1,
  H2_strategy: 2,
  H3_partial_example: 3,
  H4_worked_solution: 4,
})

const HINT_TIER_TO_CODE: Readonly<Record<M2DisclosedHintTier, M2HintTierCode>> = Object.freeze({
  1: 'H1_question',
  2: 'H2_strategy',
  3: 'H3_partial_example',
  4: 'H4_worked_solution',
})

export function hintTierCodeToNumber(code: M2HintTierCode): M2DisclosedHintTier {
  return HINT_CODE_TO_TIER[code]
}

export function hintTierNumberToCode(tier: M2DisclosedHintTier): M2HintTierCode {
  return HINT_TIER_TO_CODE[tier]
}

export function normalizeHintTierInput(
  input: M2DisclosedHintTier | M2HintTierCode,
): { tier: M2DisclosedHintTier, code: M2HintTierCode } {
  if (typeof input === 'number') {
    const code = HINT_TIER_TO_CODE[input]
    if (!code) {
      throw new Error(`Invalid hint tier: ${String(input)}`)
    }
    return { tier: input, code }
  }
  const tier = HINT_CODE_TO_TIER[input]
  if (!tier) {
    throw new Error(`Invalid hint tier code: ${String(input)}`)
  }
  return { tier, code: input }
}

export function nextUnlockableHintTier(currentTier: M2CurrentHintTier): M2DisclosedHintTier | null {
  if (currentTier === 0) return 1
  if (currentTier === 1) return 2
  if (currentTier === 2) return 3
  if (currentTier === 3) return 4
  return null
}

export type ProgressiveHintTransitionResult =
  | {
    ok: true
    disclosedTier: M2DisclosedHintTier
    disclosedCode: M2HintTierCode
    nextCurrentTier: M2DisclosedHintTier
    isReplay: boolean
    assistedAttemptContaminated: true
    freshProblemEligible: true
  }
  | {
    ok: false
    code: 'hint_tier_skip_forbidden' | 'invalid_hint_tier'
    expectedNextTier: M2DisclosedHintTier | null
    expectedNextCode: M2HintTierCode | null
    message: string
  }

/**
 * Enforces the strict monotonic 4-tier progressive hint ladder:
 * `0 -> H1_question (1) -> H2_strategy (2) -> H3_partial_example (3) -> H4_worked_solution (4)`.
 * Skipping ahead (e.g., `0 -> H2` or `H1 -> H4`) is strictly rejected.
 * Re-viewing an already-unlocked tier (`requested <= currentTier`) is allowed without regressing `currentTier`.
 * Disclosing any hint tier strictly sets `assistedAttemptContaminated: true`.
 */
export function evaluateProgressiveHintTransition(
  currentTier: M2CurrentHintTier,
  requested: M2DisclosedHintTier | M2HintTierCode,
): ProgressiveHintTransitionResult {
  let normalized: { tier: M2DisclosedHintTier, code: M2HintTierCode }
  try {
    normalized = normalizeHintTierInput(requested)
  }
  catch {
    const expected = nextUnlockableHintTier(currentTier)
    return {
      ok: false,
      code: 'invalid_hint_tier',
      expectedNextTier: expected,
      expectedNextCode: expected ? hintTierNumberToCode(expected) : null,
      message: 'Requested hint tier must be H1_question..H4_worked_solution (1..4)',
    }
  }

  if (normalized.tier > currentTier + 1) {
    const expected = nextUnlockableHintTier(currentTier)
    const expectedCode = expected ? hintTierNumberToCode(expected) : null
    return {
      ok: false,
      code: 'hint_tier_skip_forbidden',
      expectedNextTier: expected,
      expectedNextCode: expectedCode,
      message: `Cannot skip to ${normalized.code}; view ${expectedCode ?? 'prior tier'} first`,
    }
  }

  const isReplay = normalized.tier <= currentTier
  const nextCurrentTier = (isReplay ? currentTier : normalized.tier) as M2DisclosedHintTier
  return {
    ok: true,
    disclosedTier: normalized.tier,
    disclosedCode: normalized.code,
    nextCurrentTier,
    isReplay,
    assistedAttemptContaminated: true,
    freshProblemEligible: true,
  }
}

export type FreshProblemEligibilityResult =
  | {
    ok: true
    previousAttemptCycle: number
    nextAttemptCycle: number
    nextHintTier: 0
    assistedAttemptContaminated: false
    freshProblemEligible: false
  }
  | {
    ok: false
    code: 'sealed_assessment_locked' | 'not_assisted' | 'attempt_cycle_limit_exceeded'
    message: string
  }

export function evaluateFreshIndependentProblemEligibility(input: {
  assistedAttemptContaminated: boolean
  currentAttemptCycle: number
  isSealedAssessmentLocked: boolean
}): FreshProblemEligibilityResult {
  if (input.isSealedAssessmentLocked) {
    return {
      ok: false,
      code: 'sealed_assessment_locked',
      message: 'Fresh independent problem reset is unavailable during a locked or held-out assessment',
    }
  }
  if (!input.assistedAttemptContaminated) {
    return {
      ok: false,
      code: 'not_assisted',
      message: 'Fresh independent problem requires prior assisted help on the current step',
    }
  }
  if (!Number.isSafeInteger(input.currentAttemptCycle) || input.currentAttemptCycle < 1 || input.currentAttemptCycle >= M2_TUTOR_LIMITS.maxAttemptCycles) {
    return {
      ok: false,
      code: 'attempt_cycle_limit_exceeded',
      message: `Attempt cycle limit (${M2_TUTOR_LIMITS.maxAttemptCycles}) reached for this step`,
    }
  }
  return {
    ok: true,
    previousAttemptCycle: input.currentAttemptCycle,
    nextAttemptCycle: input.currentAttemptCycle + 1,
    nextHintTier: 0,
    assistedAttemptContaminated: false,
    freshProblemEligible: false,
  }
}

export function normalizeStepKey(raw: string | undefined): string {
  if (raw === undefined) return M2_TUTOR_LIMITS.defaultStepKey
  const trimmed = raw.trim()
  if (!trimmed) return M2_TUTOR_LIMITS.defaultStepKey
  if (trimmed.length > M2_TUTOR_LIMITS.maxStepKeyChars || !SAFE_STEP_KEY_RE.test(trimmed)) {
    throw new Error('Step key must be a safe identifier up to 64 characters')
  }
  return trimmed
}

export function assertSafeTutorText(
  value: string,
  label: string,
  maxChars: number,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`)
  }
  const normalized = normalizeLineEndings(value).trim()
  if (!options.allowEmpty && normalized.length === 0) {
    throw new Error(`${label} must be non-empty`)
  }
  if (normalized.length > maxChars) {
    throw new Error(`${label} must not exceed ${maxChars} characters`)
  }
  if (hasUnpairedUtf16Surrogate(normalized) || hasProhibitedRichTextChars(normalized)) {
    throw new Error(`${label} contains prohibited control or format characters`)
  }
  return normalized
}

export function validateReviseBeforeAnswerDraft(draftText: string): string {
  return assertSafeTutorText(draftText, 'Learner draft', M2_TUTOR_LIMITS.maxLearnerDraftChars, { allowEmpty: false })
}

// ============================================================================
// Learn Standard #20 Structural Isolation, Redaction & Leak Detection
// ============================================================================

export const LEARN_STANDARD_20_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'assessmentRubricSnapshot',
  'assessmentContract',
  'rubric',
  'rubricSnapshot',
  'rubricCriteria',
  'criteria',
  'criteriaKeys',
  'criterionResults',
  'essentialCriterionKeys',
  'passingScorePercent',
  'weightPercent',
  'answerKey',
  'answer_key',
  'correctAnswer',
  'correct_answer',
  'expectedAnswer',
  'expected_answer',
  'modelAnswer',
  'model_answer',
  'gradingCriteria',
  'grading_criteria',
  'gradingGuide',
  'grading_guide',
  'scoringBinding',
  'scoringSpec',
  'heldOutPrompt',
  'heldOutAssessment',
  'heldOutQuestion',
  'unseenPrompt',
  'caseAlias',
  'generatorVersion',
  'providerRequestId',
  'providerModel',
  'modelRoutingVersion',
  'teachingExecutionRef',
  'verificationReceipt',
  'remediationManifestJson',
  'bindingManifestJson',
])

const TUTOR_LEAK_MARKER_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'answer_key_phrase', pattern: /\b(?:answer[\s_-]?key|official\s+answer\s+key|exact\s+expected\s+answer|secret\s+answer)\b/i },
  { label: 'grading_guide_phrase', pattern: /\b(?:grading\s+(?:guide|rubric|criteria|key)|rubric\s+(?:criteria|snapshot|weights?|key)|scoring\s+(?:guide|rubric|spec|binding))\b/i },
  { label: 'held_out_assessment_phrase', pattern: /\b(?:held[\s_-]?out\s+(?:assessment|prompt|item|question|test)|unseen\s+assessment\s+prompt|sealed\s+assessment\s+answer)\b/i },
]

/**
 * Recursively strips every Learn Standard #20 forbidden field (rubrics, answer keys,
 * grading criteria, held-out assessment fields, provider metadata) from an arbitrary
 * object graph. Used as defense-in-depth alongside strict allowlist DTO projection.
 */
export function stripLearnStandard20ForbiddenFields<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(item => stripLearnStandard20ForbiddenFields(item)) as unknown as T
  }
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (LEARN_STANDARD_20_FORBIDDEN_KEYS.has(key)) continue
    out[key] = stripLearnStandard20ForbiddenFields(item)
  }
  return out as T
}

const NON_SPACE_DELIMITED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const NON_ASCII_SYMBOL_RE = /[^\x20-\x7E]/

function normalizeHeldOutLiteral(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export type LearnStandard20LeakResult =
  | { leaked: false }
  | {
    leaked: true
    label: string
    reason: 'rubric_echo' | 'grading_marker' | 'held_out_prompt_overlap' | 'answer_key_overlap'
  }

/**
 * Pure deterministic Learn Standard #20 boundary check.
 * Checks candidate learner-facing text against:
 * 1. Budds' canonical `detectPrivateRubricEcho` matcher (structured rubrics + schema identifiers).
 * 2. Explicit answer-key / grading-guide / held-out-assessment markers.
 * 3. Normalized phrase overlap against any server-held `heldOutPrompts` or `answerKeyCanaries`.
 *
 * Returns opaque reason codes only — NEVER reflects secret rubric or answer-key strings.
 */
export function detectLearnStandard20Leak(input: {
  texts: ReadonlyArray<{ label: string, text: string }>
  rubrics?: ReadonlyArray<unknown>
  heldOutPrompts?: ReadonlyArray<string>
  answerKeyCanaries?: ReadonlyArray<string>
}): LearnStandard20LeakResult {
  const nonEmptyTexts = input.texts.filter(entry => typeof entry.text === 'string' && entry.text.trim().length > 0)
  if (nonEmptyTexts.length === 0) return { leaked: false }

  const rubricCheck = detectPrivateRubricEcho({
    rubrics: input.rubrics ?? [],
    texts: nonEmptyTexts,
  })
  if (rubricCheck.leaked) {
    return {
      leaked: true,
      label: rubricCheck.match.label,
      reason: 'rubric_echo',
    }
  }

  const normalizedHeldOut: string[] = []
  const literalHeldOut: Array<{ spaced: string, compact: string | null }> = []
  for (const prompt of input.heldOutPrompts ?? []) {
    const tokens = tokenizeNormalized(prompt)
    const tokenPhrase = tokens.join(' ')
    if (tokenPhrase.length > 0) {
      normalizedHeldOut.push(tokenPhrase)
    }
    const literal = normalizeHeldOutLiteral(prompt)
    if (!literal) continue
    const compact = literal.replace(/\s+/g, '')
    const isSymbolOnly = tokens.length === 0 && (compact.length >= 2 || NON_ASCII_SYMBOL_RE.test(compact))
    const hasNonSpaceScript = NON_SPACE_DELIMITED_SCRIPT_RE.test(literal)
    if (isSymbolOnly || hasNonSpaceScript) {
      literalHeldOut.push({ spaced: literal, compact: compact.length >= 2 ? compact : null })
    }
  }
  const normalizedCanaries = (input.answerKeyCanaries ?? [])
    .map(canary => tokenizeNormalized(canary).join(' '))
    .filter(phrase => phrase.length >= 10)

  for (const entry of nonEmptyTexts) {
    for (const marker of TUTOR_LEAK_MARKER_PATTERNS) {
      if (marker.pattern.test(entry.text)) {
        return {
          leaked: true,
          label: entry.label,
          reason: 'grading_marker',
        }
      }
    }
    const normalizedText = ` ${tokenizeNormalized(entry.text).join(' ')} `
    for (const heldOut of normalizedHeldOut) {
      if (normalizedText.includes(` ${heldOut} `)) {
        return {
          leaked: true,
          label: entry.label,
          reason: 'held_out_prompt_overlap',
        }
      }
    }
    if (literalHeldOut.length > 0) {
      const normalizedLiteralText = normalizeHeldOutLiteral(entry.text)
      const compactLiteralText = normalizedLiteralText.replace(/\s+/g, '')
      for (const heldOut of literalHeldOut) {
        if (
          normalizedLiteralText.includes(heldOut.spaced)
          || (heldOut.compact !== null && compactLiteralText.includes(heldOut.compact))
        ) {
          return {
            leaked: true,
            label: entry.label,
            reason: 'held_out_prompt_overlap',
          }
        }
      }
    }
    for (const canary of normalizedCanaries) {
      if (normalizedText.includes(` ${canary} `)) {
        return {
          leaked: true,
          label: entry.label,
          reason: 'answer_key_overlap',
        }
      }
    }
  }

  return { leaked: false }
}

// ============================================================================
// Safe Mermaid Diagram Validator (with T0/T1/T2 Provenance Tagging)
// ============================================================================

const MERMAID_EVENT_HANDLER_RE = /\bon[a-z]{2,24}\s*=/i
const MERMAID_SCRIPT_OR_HTML_RE = /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta|form|a|div|span|body|html)\b/i
const MERMAID_CLICK_OR_UNSAFE_URL_RE = /(?:^|\n)\s*click\b|(?:javascript|vbscript|data|file|blob)\s*:/i

export type M2MermaidValidationResult =
  | {
    ok: true
    diagramType: 'flowchart' | 'sequenceDiagram'
    source: string
    description: string
    byteLength: number
    lineCount: number
    nodeCount: number
    edgeCount: number
    provenanceTier: ProvenanceTier
    provenanceLabel: string
    t2TeachingUse?: AllowedT2TeachingUse
    awardsMastery: false
  }
  | {
    ok: false
    code:
      | 'mermaid_empty'
      | 'mermaid_too_large_bytes'
      | 'mermaid_too_many_lines'
      | 'mermaid_too_many_nodes'
      | 'mermaid_too_many_edges'
      | 'mermaid_unsafe_html_or_script'
      | 'mermaid_unsafe_event_handler'
      | 'mermaid_unsafe_click_or_url'
      | 'mermaid_invalid_syntax'
      | 'mermaid_invalid_provenance'
      | 'mermaid_learn_20_leak'
    message: string
  }

export function validateM2TutorMermaidDiagram(input: {
  source: unknown
  description: unknown
  provenanceTier: ProvenanceTier
  t2TeachingUse?: AllowedT2TeachingUse
  rubrics?: ReadonlyArray<unknown>
  heldOutPrompts?: ReadonlyArray<string>
}): M2MermaidValidationResult {
  if (typeof input.source !== 'string' || !input.source.trim()) {
    return { ok: false, code: 'mermaid_empty', message: 'Mermaid diagram source must be a non-empty string' }
  }
  if (typeof input.description !== 'string' || !input.description.trim()) {
    return { ok: false, code: 'mermaid_empty', message: 'Mermaid diagram requires a non-empty accessible description' }
  }

  const canonicalSource = normalizeLineEndings(input.source).trim()
  const canonicalDescription = normalizeLineEndings(input.description).trim()

  const byteLength = new TextEncoder().encode(canonicalSource).byteLength
  if (byteLength > M2_TUTOR_LIMITS.maxMermaidBytes) {
    return {
      ok: false,
      code: 'mermaid_too_large_bytes',
      message: `Mermaid diagram exceeds ${M2_TUTOR_LIMITS.maxMermaidBytes} UTF-8 bytes`,
    }
  }
  if (canonicalDescription.length > M2_TUTOR_LIMITS.maxMermaidDescriptionChars) {
    return {
      ok: false,
      code: 'mermaid_too_large_bytes',
      message: `Mermaid description exceeds ${M2_TUTOR_LIMITS.maxMermaidDescriptionChars} characters`,
    }
  }

  const nonEmptyLines = canonicalSource.split('\n').map(line => line.trim()).filter(Boolean)
  if (nonEmptyLines.length > M2_TUTOR_LIMITS.maxMermaidLines) {
    return {
      ok: false,
      code: 'mermaid_too_many_lines',
      message: `Mermaid diagram exceeds ${M2_TUTOR_LIMITS.maxMermaidLines} lines`,
    }
  }

  // Explicit defense-in-depth checks for raw <script>/HTML, event handlers, and click/unsafe URLs.
  if (MERMAID_SCRIPT_OR_HTML_RE.test(canonicalSource) || MERMAID_SCRIPT_OR_HTML_RE.test(canonicalDescription)) {
    return {
      ok: false,
      code: 'mermaid_unsafe_html_or_script',
      message: 'Mermaid diagram rejects raw HTML and script tags',
    }
  }
  if (MERMAID_EVENT_HANDLER_RE.test(canonicalSource) || MERMAID_EVENT_HANDLER_RE.test(canonicalDescription)) {
    return {
      ok: false,
      code: 'mermaid_unsafe_event_handler',
      message: 'Mermaid diagram rejects inline event handlers',
    }
  }
  if (MERMAID_CLICK_OR_UNSAFE_URL_RE.test(canonicalSource) || MERMAID_CLICK_OR_UNSAFE_URL_RE.test(canonicalDescription)) {
    return {
      ok: false,
      code: 'mermaid_unsafe_click_or_url',
      message: 'Mermaid diagram rejects click directives and unsafe URLs',
    }
  }

  // Structural Mermaid validation via Budds' canonical rich-content validator.
  const structural = validateLearnMermaid(canonicalSource, canonicalDescription)
  if (!structural.ok) {
    return {
      ok: false,
      code: 'mermaid_invalid_syntax',
      message: structural.message,
    }
  }

  if (structural.value.entityCount > M2_TUTOR_LIMITS.maxMermaidNodes) {
    return {
      ok: false,
      code: 'mermaid_too_many_nodes',
      message: `Mermaid diagram exceeds ${M2_TUTOR_LIMITS.maxMermaidNodes} nodes`,
    }
  }
  if (structural.value.edgeCount > M2_TUTOR_LIMITS.maxMermaidEdges) {
    return {
      ok: false,
      code: 'mermaid_too_many_edges',
      message: `Mermaid diagram exceeds ${M2_TUTOR_LIMITS.maxMermaidEdges} edges`,
    }
  }

  // Provenance tier enforcement (T0/T1/T2; T2 never awards mastery and carries required label).
  if (!(PROVENANCE_TIERS as readonly string[]).includes(input.provenanceTier)) {
    return { ok: false, code: 'mermaid_invalid_provenance', message: 'Provenance tier must be T0, T1, or T2' }
  }
  let resolvedT2Use: AllowedT2TeachingUse | undefined
  if (input.provenanceTier === 'T2') {
    resolvedT2Use = input.t2TeachingUse ?? 'analogy'
    const t2Check = validateT2TeachingBlock({
      tier: 'T2',
      useKind: resolvedT2Use,
      label: T2_REQUIRED_LABEL,
      awardsMastery: false,
      countsAsEvidence: false,
    })
    if (!t2Check.ok) {
      return { ok: false, code: 'mermaid_invalid_provenance', message: t2Check.reason }
    }
  }

  const leak = detectLearnStandard20Leak({
    texts: [
      { label: 'mermaid:source', text: structural.value.source },
      { label: 'mermaid:description', text: structural.value.description ?? canonicalDescription },
    ],
    rubrics: input.rubrics,
    heldOutPrompts: input.heldOutPrompts,
  })
  if (leak.leaked) {
    return {
      ok: false,
      code: 'mermaid_learn_20_leak',
      message: 'Mermaid diagram failed Learn Standard #20 boundary check',
    }
  }

  return {
    ok: true,
    diagramType: structural.value.diagramType,
    source: structural.value.source,
    description: structural.value.description ?? canonicalDescription,
    byteLength,
    lineCount: nonEmptyLines.length,
    nodeCount: structural.value.entityCount,
    edgeCount: structural.value.edgeCount,
    provenanceTier: input.provenanceTier,
    provenanceLabel: PROVENANCE_TIER_LABELS[input.provenanceTier],
    ...(resolvedT2Use ? { t2TeachingUse: resolvedT2Use } : {}),
    awardsMastery: false,
  }
}

// ============================================================================
// Provenance Enforcement Helper
// ============================================================================

export function resolveGroundedTutorProvenance(input: {
  requestedTier: ProvenanceTier
  verifiedPinnedSources: ReadonlyArray<{ sourceSnapshotId: string, provenanceTier: 'T0' | 'T1' }>
  citedSourceSnapshotIds: ReadonlyArray<string>
  t2TeachingUse?: AllowedT2TeachingUse
}): {
  provenanceTier: ProvenanceTier
  provenanceLabel: string
  t2TeachingUse?: AllowedT2TeachingUse
  citedSourceSnapshotIds: string[]
  awardsMastery: false
} {
  const sourceById = new Map(input.verifiedPinnedSources.map(src => [src.sourceSnapshotId, src]))
  const verifiedCited: string[] = []
  const seen = new Set<string>()
  for (const id of input.citedSourceSnapshotIds) {
    if (seen.has(id) || !sourceById.has(id)) continue
    seen.add(id)
    verifiedCited.push(id)
  }

  const hasCitedT0 = verifiedCited.some(id => sourceById.get(id)?.provenanceTier === 'T0')
  const hasCitedT1 = verifiedCited.some(id => sourceById.get(id)?.provenanceTier === 'T1')
  const hasAnyPinnedT0 = input.verifiedPinnedSources.some(src => src.provenanceTier === 'T0')
  const hasAnyPinned = input.verifiedPinnedSources.length > 0

  let tier: ProvenanceTier
  if (input.requestedTier === 'T0') {
    if (hasCitedT0) tier = 'T0'
    else if (hasCitedT1) tier = 'T1'
    else if (hasAnyPinnedT0 && verifiedCited.length === 0) tier = 'T2'
    else tier = 'T2'
  }
  else if (input.requestedTier === 'T1') {
    if (hasCitedT0 || hasCitedT1) tier = 'T1'
    else if (hasAnyPinned && verifiedCited.length === 0) tier = 'T2'
    else tier = 'T2'
  }
  else {
    tier = 'T2'
  }

  if (tier === 'T2') {
    const useKind: AllowedT2TeachingUse = input.t2TeachingUse && (ALLOWED_T2_TEACHING_USES as readonly string[]).includes(input.t2TeachingUse)
      ? input.t2TeachingUse
      : 'analogy'
    const check = validateT2TeachingBlock({
      tier: 'T2',
      useKind,
      label: T2_REQUIRED_LABEL,
      awardsMastery: false,
      countsAsEvidence: false,
    })
    if (!check.ok) {
      throw new Error(check.reason)
    }
    return {
      provenanceTier: 'T2',
      provenanceLabel: T2_REQUIRED_LABEL,
      t2TeachingUse: useKind,
      citedSourceSnapshotIds: verifiedCited,
      awardsMastery: false,
    }
  }

  return {
    provenanceTier: tier,
    provenanceLabel: PROVENANCE_TIER_LABELS[tier],
    citedSourceSnapshotIds: verifiedCited,
    awardsMastery: false,
  }
}

// ============================================================================
// Strict API Request & Model Output Schemas (G-02 / G-03)
// ============================================================================

const hintTierRequestSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.enum(M2_HINT_TIER_CODES),
])

export const m2TutorApiRequestSchema = z.object({
  studySessionId: z.string().regex(SAFE_CONVEX_ID_RE, 'Invalid studySessionId'),
  action: m2TutorActionSchema,
  stepKey: z.string().regex(SAFE_STEP_KEY_RE, 'Invalid stepKey').optional(),
  learnerMessage: z.string().max(M2_TUTOR_LIMITS.maxLearnerPromptChars).optional(),
  learnerDraft: z.string().max(M2_TUTOR_LIMITS.maxLearnerDraftChars).optional(),
  requestedHintTier: hintTierRequestSchema.optional(),
  submissionId: z.string().regex(SAFE_CONVEX_ID_RE, 'Invalid submissionId').optional(),
}).strict().superRefine((data, ctx) => {
  if (data.action === 'progressive_hint' && data.requestedHintTier === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['requestedHintTier'],
      message: 'requestedHintTier is required for progressive_hint',
    })
  }
  if (data.action !== 'progressive_hint' && data.requestedHintTier !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['requestedHintTier'],
      message: 'requestedHintTier is only allowed for progressive_hint',
    })
  }
  if (data.action === 'revise_before_answer') {
    const draft = data.learnerDraft ?? data.learnerMessage
    if (!draft || draft.trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['learnerDraft'],
        message: 'learnerDraft is required for revise_before_answer',
      })
    }
  }
  if (data.learnerMessage !== undefined && (hasUnpairedUtf16Surrogate(data.learnerMessage) || hasProhibitedRichTextChars(data.learnerMessage))) {
    ctx.addIssue({
      code: 'custom',
      path: ['learnerMessage'],
      message: 'learnerMessage contains prohibited control characters',
    })
  }
  if (data.learnerDraft !== undefined && (hasUnpairedUtf16Surrogate(data.learnerDraft) || hasProhibitedRichTextChars(data.learnerDraft))) {
    ctx.addIssue({
      code: 'custom',
      path: ['learnerDraft'],
      message: 'learnerDraft contains prohibited control characters',
    })
  }
})

export type M2TutorApiRequest = z.infer<typeof m2TutorApiRequestSchema>

export const m2TutorModelOutputSchema = z.object({
  reply: z.string().min(1).max(M2_TUTOR_LIMITS.maxTutorResponseChars),
  provenanceTier: z.enum(PROVENANCE_TIERS),
  t2TeachingUse: z.enum(ALLOWED_T2_TEACHING_USES).nullish(),
  citedSourceSnapshotIds: z.array(z.string().max(128)).max(M2_TUTOR_LIMITS.maxPinnedSources),
  mermaidSource: z.string().max(M2_TUTOR_LIMITS.maxMermaidBytes).nullish(),
  mermaidDescription: z.string().max(M2_TUTOR_LIMITS.maxMermaidDescriptionChars).nullish(),
  revisionCheckpoints: z.array(z.string().min(1).max(M2_TUTOR_LIMITS.maxRevisionCheckpointChars))
    .max(M2_TUTOR_LIMITS.maxRevisionCheckpoints)
    .nullish(),
}).strict()

export type M2TutorModelOutput = z.infer<typeof m2TutorModelOutputSchema>

export const M2_TUTOR_RESPONSE_JSON_SCHEMA = Object.freeze({
  name: 'learn_m2_tutor_turn',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'reply',
      'provenanceTier',
      't2TeachingUse',
      'citedSourceSnapshotIds',
      'mermaidSource',
      'mermaidDescription',
      'revisionCheckpoints',
    ],
    properties: {
      reply: { type: 'string' },
      provenanceTier: { type: 'string', enum: ['T0', 'T1', 'T2'] },
      t2TeachingUse: {
        anyOf: [
          { type: 'string', enum: [...ALLOWED_T2_TEACHING_USES] },
          { type: 'null' },
        ],
      },
      citedSourceSnapshotIds: {
        type: 'array',
        items: { type: 'string' },
      },
      mermaidSource: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
      },
      mermaidDescription: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
      },
      revisionCheckpoints: {
        anyOf: [
          { type: 'array', items: { type: 'string' } },
          { type: 'null' },
        ],
      },
    },
  },
})

export interface M2TutorTurnAllowlistDto {
  turnId: string
  studySessionId: string
  learningVoidId: string
  objectiveId: string
  stepKey: string
  attemptCycle: number
  turnSequence: number
  action: M2TutorAction
  hintTierDisclosed: M2DisclosedHintTier | null
  hintTierCode: M2HintTierCode | null
  currentHintTierAfter: M2CurrentHintTier
  assistedAttemptContaminated: boolean
  provenanceTier: M2ProvenanceTier
  provenanceLabel: string
  t2TeachingUse: M2T2TeachingUse | null
  awardsMastery: false
  learnerPrompt: string | null
  tutorResponse: string
  mermaidSource: string | null
  mermaidDescription: string | null
  citedSourceSnapshotIds: string[]
  freshProblemHandoffToken: string | null
  sourceWithdrawnRedacted: boolean
  createdAt: number
}

export interface M2TutorStepStateDto {
  stepKey: string
  attemptCycle: number
  currentHintTier: M2CurrentHintTier
  nextHintTier: M2DisclosedHintTier | null
  nextHintTierCode: M2HintTierCode | null
  assistedAttemptContaminated: boolean
  freshProblemEligible: boolean
  sealedAssessmentLocked: boolean
  lastTurnSequence: number
}

/**
 * Strict allowlist projector for API responses so zero internal/provider/rubric
 * keys can ever cross the server-to-client boundary (Learn Standard #20 / G-03).
 */
export function projectSafeTutorApiResponse(input: {
  action: M2TutorAction
  turn: M2TutorTurnAllowlistDto
  state: M2TutorStepStateDto
  revisionCheckpoints?: readonly string[]
  handoffToken?: string | null
  previousAttemptCycle?: number | null
}) {
  const safeTurn: M2TutorTurnAllowlistDto = {
    turnId: input.turn.turnId,
    studySessionId: input.turn.studySessionId,
    learningVoidId: input.turn.learningVoidId,
    objectiveId: input.turn.objectiveId,
    stepKey: input.turn.stepKey,
    attemptCycle: input.turn.attemptCycle,
    turnSequence: input.turn.turnSequence,
    action: input.turn.action,
    hintTierDisclosed: input.turn.hintTierDisclosed,
    hintTierCode: input.turn.hintTierCode,
    currentHintTierAfter: input.turn.currentHintTierAfter,
    assistedAttemptContaminated: input.turn.assistedAttemptContaminated,
    provenanceTier: input.turn.provenanceTier,
    provenanceLabel: input.turn.provenanceLabel,
    t2TeachingUse: input.turn.t2TeachingUse,
    awardsMastery: false,
    learnerPrompt: input.turn.learnerPrompt,
    tutorResponse: input.turn.tutorResponse,
    mermaidSource: input.turn.mermaidSource,
    mermaidDescription: input.turn.mermaidDescription,
    citedSourceSnapshotIds: [...input.turn.citedSourceSnapshotIds],
    freshProblemHandoffToken: input.turn.freshProblemHandoffToken,
    sourceWithdrawnRedacted: input.turn.sourceWithdrawnRedacted,
    createdAt: input.turn.createdAt,
  }
  const safeState: M2TutorStepStateDto = {
    stepKey: input.state.stepKey,
    attemptCycle: input.state.attemptCycle,
    currentHintTier: input.state.currentHintTier,
    nextHintTier: input.state.nextHintTier,
    nextHintTierCode: input.state.nextHintTierCode,
    assistedAttemptContaminated: input.state.assistedAttemptContaminated,
    freshProblemEligible: input.state.freshProblemEligible,
    sealedAssessmentLocked: input.state.sealedAssessmentLocked,
    lastTurnSequence: input.state.lastTurnSequence,
  }
  return {
    enabled: true as const,
    policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
    action: input.action,
    provenanceTier: safeTurn.provenanceTier,
    provenanceLabel: safeTurn.provenanceLabel,
    awardsMastery: false as const,
    turn: safeTurn,
    state: safeState,
    ...(input.revisionCheckpoints && input.revisionCheckpoints.length > 0
      ? { revisionCheckpoints: [...input.revisionCheckpoints] }
      : {}),
    ...(input.handoffToken ? { handoffToken: input.handoffToken } : {}),
    ...(input.previousAttemptCycle !== undefined && input.previousAttemptCycle !== null
      ? { previousAttemptCycle: input.previousAttemptCycle }
      : {}),
  }
}
