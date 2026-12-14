import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_ASSESSMENT_VERSION,
  type LearnV2StructuredAssessmentContract,
} from './learn-v2-blueprint'
import { GENERATION_RESPONSE_INSTRUCTIONS } from './learn-v2-learner-brief'

export type LearnRubricEchoKind =
  | 'rubric_schema_metadata'
  | 'rubric_instructions_echo'
  | 'rubric_criterion_description_echo'
  | 'rubric_criterion_key_echo'
  | 'rubric_criterion_key_list_echo'

export type LearnRubricEchoMatch = {
  label: string
  kind: LearnRubricEchoKind
  matchedValue: string
}

export type LearnRubricEchoCheckResult =
  | { leaked: false }
  | { leaked: true, match: LearnRubricEchoMatch }

export type LearnRubricEchoTextEntry = {
  label: string
  text: string
}

const ZERO_WIDTH_OR_SOFT_HYPHEN_RE = /[\u00AD\u200B-\u200D\uFEFF]/g

// Explicit grading/rubric schema identifiers that must never appear in learner-facing prose.
// Uses identifier-form boundaries (camelCase or explicit separators) so ordinary domain prose
// such as "criterion 1 weight in linear regression" is never flagged.
const RUBRIC_SCHEMA_METADATA_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'assessmentRubric', pattern: /\bassessment(?:[_.:-]?rubric(?:[_.:-]?snapshot)?)\b/i },
  { label: 'criteriaKeys', pattern: /\bcriteria[_.:-]?keys\b/i },
  { label: 'criterionResults', pattern: /\bcriterion[_.:-]?results\b/i },
  { label: 'essentialCriterionKeys', pattern: /\bessential[_.:-]?criterion[_.:-]?keys\b/i },
  { label: 'passingScorePercent', pattern: /\bpassing[_.:-]?score[_.:-]?percent\b/i },
  { label: 'weightPercent', pattern: /\bweight[_.:-]?percent\b/i },
  { label: 'allEssentialCriteriaMet', pattern: /\ball[_.:-]?essential[_.:-]?criteria[_.:-]?met\b/i },
  { label: 'scoringBinding', pattern: /\bscoring[_.:-]?(?:binding|spec)\b/i },
  { label: 'answerKey', pattern: /\banswer[_.:-]?key\b/i },
]

// Unambiguous grading/rubric context markers (avoids bare physics/general words like "weight", "score", or "grade").
const GRADING_CONTEXT_MARKER_RE = /\b(?:rubrics?|criteri(?:on|a)|grading|graded|grader|grade\s+(?:this|the|whether|on|by|rubric|criteri(?:on|a)|response|answer|student|learner)|scoring|scorer|scored\s+(?:on|by|using|against|with)|passing\s+score|rubric\s+score|score\s+(?:percent|breakdown)|score\s*[:=]|weight\s*percent|(?:criteri(?:on|a)|rubric)\s+weights?|weighted\s+at|\d{1,3}\s*%\s*weight|weight\s*[:=]\s*\d|awarded|checklist|(?:rubric|criteri(?:on|a))\s+keys?|keys?\s*[:=]|evaluated\s+on|assessed\s+on|must\s+satisfy)\b/gi

const FLAT_KEY_LIST_SEPARATOR_RE = /^[\s,;:|/•·\-–—[\]()'"`“”‘’&+]+$/

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'using', 'with',
])

const SAFE_GENERATION_INSTRUCTIONS_NORMALIZED = new Set(
  Object.values(GENERATION_RESPONSE_INSTRUCTIONS).map(text => tokenizeNormalized(text).join(' ')),
)

function stripInvisible(text: string): string {
  return text.normalize('NFKC').replace(ZERO_WIDTH_OR_SOFT_HYPHEN_RE, '')
}

function splitCamelCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
}

export function tokenizeNormalized(text: string): string[] {
  const cleaned = splitCamelCase(stripInvisible(text))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return cleaned ? cleaned.split(/\s+/) : []
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function capitalize(token: string): string {
  return token.length > 0 ? `${token[0]!.toUpperCase()}${token.slice(1)}` : token
}

function countContentWords(tokens: readonly string[]): number {
  let count = 0
  for (const token of tokens) {
    if (token.length >= 3 && !STOPWORDS.has(token)) count += 1
  }
  return count
}

function buildWindowPhrases(
  tokens: readonly string[],
  windowSize: number,
  minContentWords: number,
  minJoinedChars: number,
): string[] {
  if (tokens.length < windowSize) return []
  const phrases: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i <= tokens.length - windowSize; i += 1) {
    const slice = tokens.slice(i, i + windowSize)
    if (countContentWords(slice) < minContentWords) continue
    const joined = slice.join(' ')
    if (joined.length < minJoinedChars || seen.has(joined)) continue
    seen.add(joined)
    phrases.push(joined)
  }
  return phrases
}

function hasGradingMarkerNear(
  markerSpans: ReadonlyArray<{ start: number, end: number }>,
  matchStart: number,
  matchEnd: number,
  windowChars = 72,
): boolean {
  for (const span of markerSpans) {
    if (span.end >= matchStart - windowChars && span.start <= matchEnd + windowChars) {
      return true
    }
  }
  return false
}

function findGradingMarkerSpans(rawText: string): Array<{ start: number, end: number }> {
  const spans: Array<{ start: number, end: number }> = []
  GRADING_CONTEXT_MARKER_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = GRADING_CONTEXT_MARKER_RE.exec(rawText)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length })
    if (match[0].length === 0) GRADING_CONTEXT_MARKER_RE.lastIndex += 1
  }
  return spans
}

type CompiledCriterionKey = {
  rawKey: string
  tokens: string[]
  compact: string
  isCompound: boolean
  explicitSeparatorRe: RegExp | null
  camelCaseRe: RegExp | null
  collapsedRe: RegExp | null
  allCapsRe: RegExp | null
  backtickedRe: RegExp
  quotedRe: RegExp | null
  keyValueOrWeightRe: RegExp
  bracketedRe: RegExp
  anyFormGlobalRe: RegExp
  anyFormSource: string
}

type CompiledRubricMatcher = {
  fullInstructionPhrase: string | null
  instructionWindowPhrases: string[]
  instructionGradingWindowPhrases: string[]
  fullDescriptionPhrases: string[]
  descriptionWindowPhrases: string[]
  shortDescriptionPhrases: string[]
  keys: CompiledCriterionKey[]
  concatenatedKeyPairRes: Array<{ label: string, pattern: RegExp }>
}

function compileCriterionKey(rawKey: string): CompiledCriterionKey | null {
  const cleanedKey = stripInvisible(rawKey).trim()
  const tokens = tokenizeNormalized(cleanedKey)
  const compact = tokens.join('')
  if (tokens.length === 0 || compact.length < 2) return null

  const isCompound = tokens.length >= 2 || /[-_.:/]/.test(cleanedKey)
  const escapedTokens = tokens.map(escapeRegex)

  let explicitSeparatorRe: RegExp | null = null
  let camelCaseRe: RegExp | null = null
  let collapsedRe: RegExp | null = null
  const formAlts: string[] = []

  if (tokens.length >= 2) {
    const sepSource = escapedTokens.join('[-_.:/]+')
    explicitSeparatorRe = new RegExp(`(?<![A-Za-z0-9])${sepSource}(?![A-Za-z0-9])`, 'i')
    const spaceOrSepSource = escapedTokens.join('[\\s\\-_.:/]+')
    formAlts.push(spaceOrSepSource)

    const firstLower = escapeRegex(tokens[0]!)
    const firstCap = escapeRegex(capitalize(tokens[0]!))
    const restCaps = tokens.slice(1).map(token => escapeRegex(capitalize(token))).join('')
    const camelSource = `(?:${firstLower}|${firstCap})${restCaps}`
    camelCaseRe = new RegExp(`(?<![A-Za-z0-9])${camelSource}(?![A-Za-z0-9])`)
    formAlts.push(camelSource)

    if (compact.length >= 10) {
      const compactEscaped = escapeRegex(compact)
      collapsedRe = new RegExp(`(?<![A-Za-z0-9])${compactEscaped}(?![A-Za-z0-9])`, 'i')
      formAlts.push(compactEscaped)
    }
  }
  else {
    formAlts.push(escapedTokens[0]!)
  }

  const anyFormSource = `(?:${formAlts.join('|')})`

  const allCapsRe = (tokens.length >= 2 && compact.length >= 6)
    ? new RegExp(`(?<![A-Za-z0-9])${tokens.map(token => escapeRegex(token.toUpperCase())).join('[\\s\\-_.:/]+')}(?![A-Za-z0-9])`)
    : (tokens.length === 1 && compact.length >= 5)
        ? new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(tokens[0]!.toUpperCase())}(?![A-Za-z0-9_-])`)
        : null

  const backtickedRe = new RegExp('`\\s*' + anyFormSource + '\\s*`', 'i')
  const quotedRe = (tokens.length >= 2 || compact.length >= 4)
    ? new RegExp(`["'“‘]\\s*${anyFormSource}\\s*["'”’]`, 'i')
    : null

  const keyValueOrWeightRe = new RegExp(
    `(?:\\b(?:key|criteri(?:on|a)|rubric|metric)["'\`]?\\s*[:=]\\s*["'\`]?${anyFormSource}(?![A-Za-z0-9]))`
    + `|(?:(?<![A-Za-z0-9])${anyFormSource}\\s*(?:\\(\\s*\\d{1,3}\\s*%\\s*\\)|:\\s*\\d{1,3}\\s*%|\\s*=\\s*(?:true|false|\\d{1,3}\\s*%?)))`,
    'i',
  )

  const bracketedRe = new RegExp(
    `\\[\\s*["'\`]?${anyFormSource}["'\`]?(?:\\s*,\\s*["'\`]?[A-Za-z0-9_\\s.:/-]{1,64}["'\`]?)*\\s*\\]`,
    'i',
  )

  const anyFormGlobalRe = new RegExp(`(?<![A-Za-z0-9])${anyFormSource}(?![A-Za-z0-9])`, 'gi')

  return {
    rawKey: cleanedKey,
    tokens,
    compact,
    isCompound,
    explicitSeparatorRe,
    camelCaseRe,
    collapsedRe,
    allCapsRe,
    backtickedRe,
    quotedRe,
    keyValueOrWeightRe,
    bracketedRe,
    anyFormGlobalRe,
    anyFormSource,
  }
}

function compileRubricMatcher(rubric: LearnV2StructuredAssessmentContract): CompiledRubricMatcher {
  const instrTokens = tokenizeNormalized(rubric.instructions)
  const instrJoined = instrTokens.join(' ')
  const isSafeGenericInstruction = SAFE_GENERATION_INSTRUCTIONS_NORMALIZED.has(instrJoined)

  const fullInstructionPhrase = !isSafeGenericInstruction && instrTokens.length >= 3 && instrJoined.length >= 12
    ? instrJoined
    : null
  const instructionWindowPhrases = !isSafeGenericInstruction && instrTokens.length >= 6
    ? buildWindowPhrases(instrTokens, instrTokens.length >= 7 ? 6 : 5, 4, 28)
    : []
  const instructionGradingWindowPhrases = !isSafeGenericInstruction && instrTokens.length >= 4
    ? buildWindowPhrases(instrTokens, 4, 2, 18)
    : []

  const fullDescriptionPhrases: string[] = []
  const descriptionWindowPhrases: string[] = []
  const shortDescriptionPhrases: string[] = []
  const keys: CompiledCriterionKey[] = []

  for (const criterion of rubric.criteria) {
    const compiledKey = compileCriterionKey(criterion.key)
    if (compiledKey) keys.push(compiledKey)

    const descTokens = tokenizeNormalized(criterion.description)
    const descJoined = descTokens.join(' ')
    if (descTokens.length >= 3 && descJoined.length >= 15) {
      fullDescriptionPhrases.push(descJoined)
    }
    else if (descTokens.length >= 2 && descJoined.length >= 10) {
      shortDescriptionPhrases.push(descJoined)
    }
    if (descTokens.length >= 7) {
      descriptionWindowPhrases.push(...buildWindowPhrases(descTokens, 6, 4, 30))
    }
  }

  const concatenatedKeyPairRes: Array<{ label: string, pattern: RegExp }> = []
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = 0; j < keys.length; j += 1) {
      if (i === j) continue
      const left = keys[i]!
      const right = keys[j]!
      const leftSep = left.tokens.map(escapeRegex).join('[-_.:/]*')
      const rightSep = right.tokens.map(escapeRegex).join('[-_.:/]*')
      concatenatedKeyPairRes.push({
        label: `${left.rawKey}+${right.rawKey}`,
        pattern: new RegExp(`(?<![A-Za-z0-9])${leftSep}[-_.:/]+${rightSep}(?![A-Za-z0-9])`, 'i'),
      })
      const leftCamel = `${escapeRegex(left.tokens[0]!)}${left.tokens.slice(1).map(t => escapeRegex(capitalize(t))).join('')}`
      const leftPascal = left.tokens.map(t => escapeRegex(capitalize(t))).join('')
      const rightPascal = right.tokens.map(t => escapeRegex(capitalize(t))).join('')
      concatenatedKeyPairRes.push({
        label: `${left.rawKey}+${right.rawKey}`,
        pattern: new RegExp(`(?<![A-Za-z0-9])(?:${leftCamel}|${leftPascal})${rightPascal}(?![A-Za-z0-9])`),
      })
    }
  }

  return {
    fullInstructionPhrase,
    instructionWindowPhrases,
    instructionGradingWindowPhrases,
    fullDescriptionPhrases,
    descriptionWindowPhrases,
    shortDescriptionPhrases,
    keys,
    concatenatedKeyPairRes,
  }
}

function checkTextAgainstCompiledRubric(
  label: string,
  rawInput: string,
  compiled: CompiledRubricMatcher | null,
): LearnRubricEchoMatch | null {
  const cleaned = stripInvisible(rawInput)
  if (!cleaned.trim()) return null

  // 1. Explicit rubric/grading schema metadata identifiers (always blocked).
  for (const entry of RUBRIC_SCHEMA_METADATA_PATTERNS) {
    if (entry.pattern.test(cleaned)) {
      return { label, kind: 'rubric_schema_metadata', matchedValue: entry.label }
    }
  }

  if (!compiled) return null

  const textTokens = tokenizeNormalized(cleaned)
  const paddedNormalized = textTokens.length > 0 ? ` ${textTokens.join(' ')} ` : ''
  const markerSpans = findGradingMarkerSpans(cleaned)
  const hasAnyGradingMarker = markerSpans.length > 0

  // 2. Private rubric.instructions exact & transformed phrase echoes.
  if (compiled.fullInstructionPhrase && paddedNormalized.includes(` ${compiled.fullInstructionPhrase} `)) {
    return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.fullInstructionPhrase }
  }
  for (const phrase of compiled.instructionWindowPhrases) {
    if (paddedNormalized.includes(` ${phrase} `)) {
      return { label, kind: 'rubric_instructions_echo', matchedValue: phrase }
    }
  }
  if (hasAnyGradingMarker) {
    for (const phrase of compiled.instructionGradingWindowPhrases) {
      if (paddedNormalized.includes(` ${phrase} `)) {
        return { label, kind: 'rubric_instructions_echo', matchedValue: phrase }
      }
    }
  }

  // 3. Private rubric.criteria[*].description echoes.
  for (const desc of compiled.fullDescriptionPhrases) {
    if (paddedNormalized.includes(` ${desc} `)) {
      return { label, kind: 'rubric_criterion_description_echo', matchedValue: desc }
    }
  }
  for (const phrase of compiled.descriptionWindowPhrases) {
    if (paddedNormalized.includes(` ${phrase} `)) {
      return { label, kind: 'rubric_criterion_description_echo', matchedValue: phrase }
    }
  }
  if (compiled.shortDescriptionPhrases.length > 0) {
    for (const shortDesc of compiled.shortDescriptionPhrases) {
      if (hasAnyGradingMarker && paddedNormalized.includes(` ${shortDesc} `)) {
        return { label, kind: 'rubric_criterion_description_echo', matchedValue: shortDesc }
      }
      const shortBacktickRe = new RegExp('`\\s*' + shortDesc.split(' ').map(escapeRegex).join('[\\s\\-_.:/]+') + '[.!?]?\\s*`', 'i')
      if (shortBacktickRe.test(cleaned)) {
        return { label, kind: 'rubric_criterion_description_echo', matchedValue: shortDesc }
      }
    }
  }

  // 4. Actual rubric criterion keys (exact & transformed).
  const keyOccurrences: Array<{ start: number, end: number, keyIndex: number, rawKey: string }> = []
  for (let keyIndex = 0; keyIndex < compiled.keys.length; keyIndex += 1) {
    const key = compiled.keys[keyIndex]!
    if (key.explicitSeparatorRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.camelCaseRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.collapsedRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.allCapsRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.backtickedRe.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.quotedRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.keyValueOrWeightRe.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.bracketedRe.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }

    key.anyFormGlobalRe.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = key.anyFormGlobalRe.exec(cleaned)) !== null) {
      const start = match.index
      const end = start + match[0].length
      if (hasAnyGradingMarker && hasGradingMarkerNear(markerSpans, start, end)) {
        return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
      }
      keyOccurrences.push({ start, end, keyIndex, rawKey: key.rawKey })
      if (match[0].length === 0) key.anyFormGlobalRe.lastIndex += 1
    }
  }

  // 5. Concatenated or flat-listed multi-key echoes (e.g., "accuracy application", "accuracy, application", "accuracy_application").
  for (const pair of compiled.concatenatedKeyPairRes) {
    if (pair.pattern.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_list_echo', matchedValue: pair.label }
    }
  }
  if (keyOccurrences.length >= 2) {
    keyOccurrences.sort((left, right) => left.start - right.start || left.end - right.end)
    for (let i = 0; i < keyOccurrences.length - 1; i += 1) {
      const current = keyOccurrences[i]!
      const next = keyOccurrences[i + 1]!
      if (current.keyIndex === next.keyIndex || next.start < current.end) continue
      const between = cleaned.slice(current.end, next.start)
      if (between.length > 0 && between.length <= 16 && FLAT_KEY_LIST_SEPARATOR_RE.test(between)) {
        return {
          label,
          kind: 'rubric_criterion_key_list_echo',
          matchedValue: `${current.rawKey},${next.rawKey}`,
        }
      }
    }
  }

  return null
}

/**
 * Safely parses a stored `assessmentRubricSnapshot` JSON string or structured
 * `objective.assessmentContract` object in memory (zero DB reads).
 * Accepts legacy v1 criterion keys that use underscores/colons/dots as well as
 * canonical lowercase kebab-case keys.
 */
export function parseStructuredAssessmentRubric(
  value: unknown,
): LearnV2StructuredAssessmentContract | null {
  let candidate: unknown = value
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    if (!trimmed) return null
    try {
      candidate = JSON.parse(trimmed)
    }
    catch {
      return null
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
  const record = candidate as Record<string, unknown>
  const version = record.version
  if (version !== LEARN_V2_ASSESSMENT_VERSION && version !== LEARN_V2_ASSESSMENT_V2_VERSION) {
    return null
  }
  const kind = record.kind
  const responseFormat = record.responseFormat
  const instructions = typeof record.instructions === 'string' ? record.instructions.trim() : ''
  if (
    (kind !== 'machine_checkable' && kind !== 'bounded_rubric')
    || (responseFormat !== 'short_text' && responseFormat !== 'structured')
    || !instructions
    || instructions.length > 1_000
    || !Array.isArray(record.criteria)
    || record.criteria.length === 0
    || record.criteria.length > 16
  ) {
    return null
  }
  const criteria: Array<{ key: string, description: string, weightPercent: number }> = []
  for (const rawCriterion of record.criteria) {
    if (!rawCriterion || typeof rawCriterion !== 'object' || Array.isArray(rawCriterion)) return null
    const entry = rawCriterion as Record<string, unknown>
    const key = typeof entry.key === 'string' ? entry.key.trim() : ''
    const description = typeof entry.description === 'string' ? entry.description.trim() : ''
    const weightPercent = typeof entry.weightPercent === 'number' && Number.isFinite(entry.weightPercent)
      ? entry.weightPercent
      : 0
    if (!key || key.length > 64 || !description || description.length > 300) return null
    criteria.push({ key, description, weightPercent })
  }
  if (version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    const essentialCriterionKeys = Array.isArray(record.essentialCriterionKeys)
      ? record.essentialCriterionKeys.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : []
    return {
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind,
      responseFormat,
      instructions,
      passingScorePercent: 80,
      criteria,
      essentialCriterionKeys,
    }
  }
  return {
    version: LEARN_V2_ASSESSMENT_VERSION,
    kind,
    responseFormat,
    instructions,
    passingScorePercent: 80,
    criteria,
  }
}

/**
 * Checks learner-facing texts against one or more structured assessment rubrics
 * (v1 and/or v2) for exact or transformed echoes of private grading instructions,
 * criterion keys, criterion descriptions, or rubric schema metadata.
 *
 * Pure, deterministic, zero-I/O check designed to preserve ordinary subject prose
 * while failing closed on private grading disclosures.
 */
export function detectPrivateRubricEcho(input: {
  rubrics: ReadonlyArray<unknown>
  texts: ReadonlyArray<LearnRubricEchoTextEntry>
}): LearnRubricEchoCheckResult {
  const parsedRubrics: LearnV2StructuredAssessmentContract[] = []
  const seenKeys = new Set<string>()
  for (const raw of input.rubrics) {
    const parsed = parseStructuredAssessmentRubric(raw)
    if (!parsed) continue
    const dedupKey = `${parsed.version}:${parsed.instructions}:${parsed.criteria.map(c => `${c.key}:${c.description}`).join('|')}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    parsedRubrics.push(parsed)
  }

  const compiledRubrics = parsedRubrics.map(compileRubricMatcher)

  for (const entry of input.texts) {
    if (!entry.text || !entry.text.trim()) continue
    if (compiledRubrics.length === 0) {
      const schemaMatch = checkTextAgainstCompiledRubric(entry.label, entry.text, null)
      if (schemaMatch) return { leaked: true, match: schemaMatch }
      continue
    }
    for (const compiled of compiledRubrics) {
      const match = checkTextAgainstCompiledRubric(entry.label, entry.text, compiled)
      if (match) return { leaked: true, match }
    }
  }

  return { leaked: false }
}
