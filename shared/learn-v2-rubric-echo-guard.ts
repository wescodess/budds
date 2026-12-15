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
  | 'private_scoring_metadata'
  | 'private_solution_echo'
  | 'private_derivation_echo'
  | 'private_accepted_key_echo'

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

const INVISIBLE_FORMAT_RE = /\p{Cf}/gu

const UNICODE_DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu

const NON_SPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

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

// Unambiguous grading/rubric context markers (avoids bare physics/math/study words like
// "weight", "score", "grade", "checklist", "meet the criterion", or domain "stability criterion").
const GRADING_CONTEXT_MARKER_RE = /(?:(?<![\p{L}\p{N}])(?:rubrics?|(?:grading|rubric|scoring|assessment|evaluation|marking|passing|mastery|essential)\s+criteri(?:on|a)|criteri(?:on|a)\s*(?:[:=]|keys?|weights?|results?|breakdown|list|descriptions?|scores?)|grading|graded|grader|grade\s+(?:this|the|whether|on|by|rubric|criteri(?:on|a)|response|answer|student|learner)|scoring|scorer|scored\s+(?:on|by|using|against|with)|passing\s+score|rubric\s+score|score\s+(?:percent|breakdown)|score\s*[:=]|weight\s*percent|(?:criteri(?:on|a)|rubric)\s+weights?|weights?\s+(?:allocation|breakdown|distribution|scheme)|weighting\s*[:=]|weighted\s+at|\d{1,3}\s*%\s*weight|weights?\s*[:=](?=\s*(?:\d{1,3}\s*%|["'`“‘]?[\p{L}\p{N}_-]{1,40}(?:\s+[\p{L}\p{N}_-]{1,24}){0,2}["'`”’]?\s*(?:\(\s*\d{1,3}\s*%\s*\)|[:=-]\s*\d{1,3}\s*%)))|awarded|award\s+(?:(?:full|partial|no)\s+)?credit|(?:full|partial)\s+credit|deduct\s+(?:points?|marks?|credit)|mark(?:s|ing)?\s+(?:allocation|scheme|breakdown|rubric|criteri(?:on|a)|guide|instructions?)|point(?:s)?\s+(?:allocation|breakdown|rubric|criteri(?:on|a))|(?:rubric|criteri(?:on|a))\s+keys?|keys?\s*[:=]|evaluated\s+on|assessed\s+on)(?![\p{L}\p{N}])|(?:评分标准|评分细则|给分标准|采分点))/giu

const FLAT_KEY_LIST_SEPARATOR_RE = /^[\s,;:|/•·\-–—[\]()'"`“”‘’&+]+$/

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'using', 'with',
])

const SAFE_GENERATION_INSTRUCTIONS_NORMALIZED = new Set(
  Object.values(GENERATION_RESPONSE_INSTRUCTIONS).map(text => tokenizeNormalized(text).join(' ')),
)

function stripInvisible(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE_FORMAT_RE, '')
    .replace(UNICODE_DASH_RE, '-')
}

function splitCamelCase(text: string): string {
  return text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
}

export function tokenizeNormalized(text: string): string[] {
  const cleaned = splitCamelCase(stripInvisible(text))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return cleaned ? cleaned.split(/\s+/) : []
}

function buildCompactCharWindows(compact: string, windowSize: number): string[] {
  const chars = Array.from(compact)
  if (chars.length < windowSize) return []
  const windows: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i <= chars.length - windowSize; i += 1) {
    const slice = chars.slice(i, i + windowSize).join('')
    if (seen.has(slice)) continue
    seen.add(slice)
    windows.push(slice)
  }
  return windows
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
  weightPercent: number
  isCompound: boolean
  isSingleChar: boolean
  isNonOrdinaryIdentifier: boolean
  explicitSeparatorRe: RegExp | null
  camelCaseRe: RegExp | null
  collapsedRe: RegExp | null
  allCapsRe: RegExp | null
  backtickedRe: RegExp | null
  quotedRe: RegExp | null
  keyValueOrBoolRe: RegExp
  weightAnnotationGlobalRe: RegExp
  bracketedRe: RegExp | null
  anyFormGlobalRe: RegExp
  anyFormSource: string
}

type CompiledRubricMatcher = {
  fullInstructionPhrase: string | null
  fullInstructionCompactPhrase: string | null
  shortInstructionPhrase: string | null
  shortInstructionCompactPhrase: string | null
  instructionWindowPhrases: string[]
  instructionCompactWindows: string[]
  instructionGradingWindowPhrases: string[]
  fullDescriptionPhrases: string[]
  fullDescriptionCompactPhrases: string[]
  descriptionWindowPhrases: string[]
  descriptionCompactWindows: string[]
  shortDescriptionPhrases: string[]
  shortDescriptionCompactPhrases: string[]
  keys: CompiledCriterionKey[]
  concatenatedKeyPairRes: Array<{ label: string, pattern: RegExp }>
}

function compileCriterionKey(rawKey: string, weightPercent: number): CompiledCriterionKey | null {
  const cleanedKey = stripInvisible(rawKey).trim()
  const tokens = tokenizeNormalized(cleanedKey)
  const compact = tokens.join('')
  if (tokens.length === 0 || compact.length === 0) return null

  const isSingleChar = tokens.length === 1 && compact.length === 1
  const isCompound = tokens.length >= 2 || /[-_.:/]/.test(cleanedKey)
  const isNonOrdinaryIdentifier = isCompound || /\p{N}/u.test(cleanedKey)
  const escapedTokens = tokens.map(escapeRegex)
  const hasCasedLetters = tokens.some(token => token.toUpperCase() !== token.toLowerCase())

  let explicitSeparatorRe: RegExp | null = null
  let camelCaseRe: RegExp | null = null
  let collapsedRe: RegExp | null = null
  const formAlts: string[] = []

  if (tokens.length >= 2) {
    const sepSource = escapedTokens.join('[-_.:/]+')
    explicitSeparatorRe = new RegExp(`(?<![\\p{L}\\p{N}])${sepSource}(?![\\p{L}\\p{N}])`, 'iu')
    const spaceOrSepSource = escapedTokens.join('[\\s\\-_.:/]+')
    formAlts.push(spaceOrSepSource)

    if (hasCasedLetters) {
      const firstLower = escapeRegex(tokens[0]!)
      const firstCap = escapeRegex(capitalize(tokens[0]!))
      const restCaps = tokens.slice(1).map(token => escapeRegex(capitalize(token))).join('')
      const camelSource = `(?:${firstLower}|${firstCap})${restCaps}`
      camelCaseRe = new RegExp(`(?<![\\p{L}\\p{N}])${camelSource}(?![\\p{L}\\p{N}])`, 'u')
      formAlts.push(camelSource)
    }

    if (compact.length >= 10) {
      const compactEscaped = escapeRegex(compact)
      collapsedRe = new RegExp(`(?<![\\p{L}\\p{N}])${compactEscaped}(?![\\p{L}\\p{N}])`, 'iu')
      formAlts.push(compactEscaped)
    }
  }
  else {
    formAlts.push(escapedTokens[0]!)
  }

  const anyFormSource = `(?:${formAlts.join('|')})`

  const allCapsRe = !hasCasedLetters
    ? null
    : (tokens.length >= 2 && compact.length >= 6)
        ? new RegExp(`(?<![\\p{L}\\p{N}])${tokens.map(token => escapeRegex(token.toUpperCase())).join('[\\s\\-_.:/]+')}(?![\\p{L}\\p{N}])`, 'u')
        : (tokens.length === 1 && compact.length >= 5)
            ? new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(tokens[0]!.toUpperCase())}(?![\\p{L}\\p{N}_-])`, 'u')
            : null

  // Single ordinary-word keys (e.g. "accuracy") are NOT flagged standalone just for appearing
  // inside quotes or backticks — they require corroborating grading/rubric context (caught via
  // anyFormGlobalRe + nearGrading). Compound or alphanumeric identifier keys still match directly.
  const backtickedRe = isNonOrdinaryIdentifier
    ? new RegExp('`\\s*' + anyFormSource + '\\s*`', 'iu')
    : null
  const quotedRe = isNonOrdinaryIdentifier && (tokens.length >= 2 || compact.length >= 4)
    ? new RegExp(`["'“‘]\\s*${anyFormSource}\\s*["'”’]`, 'iu')
    : null

  const keyValueOrBoolRe = isSingleChar
    ? new RegExp(
        `(?<![\\p{L}\\p{N}])(?:rubric\\s+key|criteri(?:on|a)(?:\\s+key)?)["'\`]?\\s*[:=]\\s*["'\`]?${anyFormSource}(?![\\p{L}\\p{N}])`,
        'iu',
      )
    : new RegExp(
        `(?:(?<![\\p{L}\\p{N}])(?:key|criteri(?:on|a)|rubric|metric)["'\`]?\\s*[:=]\\s*["'\`]?${anyFormSource}(?![\\p{L}\\p{N}]))`
        + `|(?:(?<![\\p{L}\\p{N}])${anyFormSource}\\s*[:=]\\s*(?:true|false)(?![\\p{L}\\p{N}]))`,
        'iu',
      )

  const weightAnnotationGlobalRe = new RegExp(
    `(?<![\\p{L}\\p{N}])["'\`“‘]?${anyFormSource}["'\`”’]?\\s*(?:(\\(\\s*(\\d{1,3})\\s*%\\s*\\))|([:\\-=])\\s*(\\d{1,3})\\s*%)`,
    'giu',
  )

  const bracketedRe = isSingleChar
    ? null
    : new RegExp(
        `\\[\\s*["'\`]?${anyFormSource}["'\`]?(?:\\s*,\\s*["'\`]?[\\p{L}\\p{N}_\\s.:/-]{1,64}["'\`]?)*\\s*\\]`,
        'iu',
      )

  const anyFormGlobalRe = new RegExp(`(?<![\\p{L}\\p{N}])${anyFormSource}(?![\\p{L}\\p{N}])`, 'giu')

  return {
    rawKey: cleanedKey,
    tokens,
    compact,
    weightPercent,
    isCompound,
    isSingleChar,
    isNonOrdinaryIdentifier,
    explicitSeparatorRe,
    camelCaseRe,
    collapsedRe,
    allCapsRe,
    backtickedRe,
    quotedRe,
    keyValueOrBoolRe,
    weightAnnotationGlobalRe,
    bracketedRe,
    anyFormGlobalRe,
    anyFormSource,
  }
}

function compileRubricMatcher(rubric: LearnV2StructuredAssessmentContract): CompiledRubricMatcher {
  const instrTokens = tokenizeNormalized(rubric.instructions)
  const instrJoined = instrTokens.join(' ')
  const instrCompact = instrTokens.join('')
  const instrHasNonSpacedScript = NON_SPACED_SCRIPT_RE.test(instrCompact)
  const isSafeGenericInstruction = SAFE_GENERATION_INSTRUCTIONS_NORMALIZED.has(instrJoined)

  const fullInstructionPhrase = !isSafeGenericInstruction && !instrHasNonSpacedScript && instrTokens.length >= 3 && instrJoined.length >= 12
    ? instrJoined
    : null
  const fullInstructionCompactPhrase = !isSafeGenericInstruction && instrHasNonSpacedScript && Array.from(instrCompact).length >= 6
    ? instrCompact
    : null
  const shortInstructionPhrase = !isSafeGenericInstruction && !fullInstructionPhrase && !instrHasNonSpacedScript && instrTokens.length >= 2 && instrJoined.length >= 8
    ? instrJoined
    : null
  const shortInstructionCompactPhrase = !isSafeGenericInstruction && !fullInstructionCompactPhrase && instrHasNonSpacedScript && Array.from(instrCompact).length >= 4
    ? instrCompact
    : null
  const instructionWindowPhrases = !isSafeGenericInstruction && !instrHasNonSpacedScript && instrTokens.length >= 6
    ? buildWindowPhrases(instrTokens, instrTokens.length >= 7 ? 6 : 5, 4, 28)
    : []
  const instructionCompactWindows = !isSafeGenericInstruction && instrHasNonSpacedScript && Array.from(instrCompact).length >= 12
    ? buildCompactCharWindows(instrCompact, 8)
    : []
  const instructionGradingWindowPhrases = !isSafeGenericInstruction && !instrHasNonSpacedScript && instrTokens.length >= 4
    ? buildWindowPhrases(instrTokens, 4, 2, 18)
    : []

  const fullDescriptionPhrases: string[] = []
  const fullDescriptionCompactPhrases: string[] = []
  const descriptionWindowPhrases: string[] = []
  const descriptionCompactWindows: string[] = []
  const shortDescriptionPhrases: string[] = []
  const shortDescriptionCompactPhrases: string[] = []
  const keys: CompiledCriterionKey[] = []

  for (const criterion of rubric.criteria) {
    const compiledKey = compileCriterionKey(criterion.key, criterion.weightPercent)
    if (compiledKey) keys.push(compiledKey)

    const descTokens = tokenizeNormalized(criterion.description)
    const descJoined = descTokens.join(' ')
    const descCompact = descTokens.join('')
    const descHasNonSpacedScript = NON_SPACED_SCRIPT_RE.test(descCompact)
    if (descHasNonSpacedScript) {
      const charLen = Array.from(descCompact).length
      if (charLen >= 6) {
        fullDescriptionCompactPhrases.push(descCompact)
      }
      else if (charLen >= 4) {
        shortDescriptionCompactPhrases.push(descCompact)
      }
      if (charLen >= 12) {
        descriptionCompactWindows.push(...buildCompactCharWindows(descCompact, 8))
      }
    }
    else {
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
  }

  const concatenatedKeyPairRes: Array<{ label: string, pattern: RegExp }> = []
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = 0; j < keys.length; j += 1) {
      if (i === j) continue
      const left = keys[i]!
      const right = keys[j]!
      if (left.isSingleChar || right.isSingleChar) continue
      const leftSep = left.tokens.map(escapeRegex).join('[-_.:/]*')
      const rightSep = right.tokens.map(escapeRegex).join('[-_.:/]*')
      concatenatedKeyPairRes.push({
        label: `${left.rawKey}+${right.rawKey}`,
        pattern: new RegExp(`(?<![\\p{L}\\p{N}])${leftSep}[-_.:/]+${rightSep}(?![\\p{L}\\p{N}])`, 'iu'),
      })
      const leftHasCase = left.tokens.some(t => t.toUpperCase() !== t.toLowerCase())
      const rightHasCase = right.tokens.some(t => t.toUpperCase() !== t.toLowerCase())
      if (leftHasCase && rightHasCase) {
        const leftCamel = `${escapeRegex(left.tokens[0]!)}${left.tokens.slice(1).map(t => escapeRegex(capitalize(t))).join('')}`
        const leftPascal = left.tokens.map(t => escapeRegex(capitalize(t))).join('')
        const rightPascal = right.tokens.map(t => escapeRegex(capitalize(t))).join('')
        concatenatedKeyPairRes.push({
          label: `${left.rawKey}+${right.rawKey}`,
          pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${leftCamel}|${leftPascal})${rightPascal}(?![\\p{L}\\p{N}])`, 'u'),
        })
      }
    }
  }

  return {
    fullInstructionPhrase,
    fullInstructionCompactPhrase,
    shortInstructionPhrase,
    shortInstructionCompactPhrase,
    instructionWindowPhrases,
    instructionCompactWindows,
    instructionGradingWindowPhrases,
    fullDescriptionPhrases,
    fullDescriptionCompactPhrases,
    descriptionWindowPhrases,
    descriptionCompactWindows,
    shortDescriptionPhrases,
    shortDescriptionCompactPhrases,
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
  const compactNormalized = textTokens.join('')
  const markerSpans = findGradingMarkerSpans(cleaned)
  const hasAnyGradingMarker = markerSpans.length > 0

  // 2. Private rubric.instructions exact & transformed phrase echoes.
  if (compiled.fullInstructionPhrase && paddedNormalized.includes(` ${compiled.fullInstructionPhrase} `)) {
    return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.fullInstructionPhrase }
  }
  if (compiled.fullInstructionCompactPhrase && compactNormalized.includes(compiled.fullInstructionCompactPhrase)) {
    return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.fullInstructionCompactPhrase }
  }
  for (const phrase of compiled.instructionWindowPhrases) {
    if (paddedNormalized.includes(` ${phrase} `)) {
      return { label, kind: 'rubric_instructions_echo', matchedValue: phrase }
    }
  }
  for (const phrase of compiled.instructionCompactWindows) {
    if (compactNormalized.includes(phrase)) {
      return { label, kind: 'rubric_instructions_echo', matchedValue: phrase }
    }
  }
  if (compiled.shortInstructionPhrase) {
    if (hasAnyGradingMarker && paddedNormalized.includes(` ${compiled.shortInstructionPhrase} `)) {
      return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.shortInstructionPhrase }
    }
    const shortInstrBacktickRe = new RegExp('`\\s*' + compiled.shortInstructionPhrase.split(' ').map(escapeRegex).join('[\\s\\-_.:/]+') + '[.!?]?\\s*`', 'iu')
    if (shortInstrBacktickRe.test(cleaned)) {
      return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.shortInstructionPhrase }
    }
  }
  if (compiled.shortInstructionCompactPhrase && hasAnyGradingMarker && compactNormalized.includes(compiled.shortInstructionCompactPhrase)) {
    return { label, kind: 'rubric_instructions_echo', matchedValue: compiled.shortInstructionCompactPhrase }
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
  for (const desc of compiled.fullDescriptionCompactPhrases) {
    if (compactNormalized.includes(desc)) {
      return { label, kind: 'rubric_criterion_description_echo', matchedValue: desc }
    }
  }
  for (const phrase of compiled.descriptionWindowPhrases) {
    if (paddedNormalized.includes(` ${phrase} `)) {
      return { label, kind: 'rubric_criterion_description_echo', matchedValue: phrase }
    }
  }
  for (const phrase of compiled.descriptionCompactWindows) {
    if (compactNormalized.includes(phrase)) {
      return { label, kind: 'rubric_criterion_description_echo', matchedValue: phrase }
    }
  }
  if (compiled.shortDescriptionPhrases.length > 0) {
    for (const shortDesc of compiled.shortDescriptionPhrases) {
      if (hasAnyGradingMarker && paddedNormalized.includes(` ${shortDesc} `)) {
        return { label, kind: 'rubric_criterion_description_echo', matchedValue: shortDesc }
      }
      const shortBacktickRe = new RegExp('`\\s*' + shortDesc.split(' ').map(escapeRegex).join('[\\s\\-_.:/]+') + '[.!?]?\\s*`', 'iu')
      if (shortBacktickRe.test(cleaned)) {
        return { label, kind: 'rubric_criterion_description_echo', matchedValue: shortDesc }
      }
    }
  }
  if (hasAnyGradingMarker && compiled.shortDescriptionCompactPhrases.length > 0) {
    for (const shortDesc of compiled.shortDescriptionCompactPhrases) {
      if (compactNormalized.includes(shortDesc)) {
        return { label, kind: 'rubric_criterion_description_echo', matchedValue: shortDesc }
      }
    }
  }

  // 4. Actual rubric criterion keys (exact & transformed).
  const keyOccurrences: Array<{ start: number, end: number, keyIndex: number, rawKey: string }> = []
  const exactWeightMatchedKeys = new Map<number, string>()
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
    if (key.backtickedRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.quotedRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.keyValueOrBoolRe.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    key.weightAnnotationGlobalRe.lastIndex = 0
    let weightMatch: RegExpExecArray | null
    while ((weightMatch = key.weightAnnotationGlobalRe.exec(cleaned)) !== null) {
      const matchStart = weightMatch.index
      const matchEnd = matchStart + weightMatch[0].length
      const isParens = weightMatch[1] !== undefined
      const operator = weightMatch[3]
      const percent = Number(isParens ? weightMatch[2] : weightMatch[4])
      const nearGrading = hasAnyGradingMarker && hasGradingMarkerNear(markerSpans, matchStart, matchEnd)
      if (nearGrading) {
        return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
      }
      if (!key.isSingleChar && operator !== '=' && key.weightPercent > 0 && percent === key.weightPercent) {
        return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
      }
      if (key.weightPercent > 0 && percent === key.weightPercent) {
        exactWeightMatchedKeys.set(keyIndex, key.rawKey)
        if (exactWeightMatchedKeys.size >= 2) {
          return {
            label,
            kind: 'rubric_criterion_key_list_echo',
            matchedValue: [...exactWeightMatchedKeys.values()].slice(0, 2).join(','),
          }
        }
      }
      if (weightMatch[0].length === 0) key.weightAnnotationGlobalRe.lastIndex += 1
    }
    if (key.bracketedRe?.test(cleaned)) {
      return { label, kind: 'rubric_criterion_key_echo', matchedValue: key.rawKey }
    }
    if (key.isSingleChar) continue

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

const PRIVATE_SCORING_METADATA_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'acceptedSets', pattern: /(?<![\p{L}\p{N}])accepted[_.:-]?sets(?![\p{L}\p{N}])/iu },
  { label: 'privateScoring', pattern: /(?<![\p{L}\p{N}])private[_.:-]?scoring(?![\p{L}\p{N}])/iu },
  { label: 'referenceSolution', pattern: /(?<![\p{L}\p{N}])reference[_.:-]?solution(?![\p{L}\p{N}])/iu },
  { label: 'normalizationVersion', pattern: /(?<![\p{L}\p{N}])normalization[_.:-]?version(?![\p{L}\p{N}])/iu },
  { label: 'isCorrect', pattern: /(?<![\p{L}\p{N}])is[_.:-]?correct(?![\p{L}\p{N}])/iu },
  { label: 'correctOptionId', pattern: /(?<![\p{L}\p{N}])correct[_.:-]?option(?:[_.:-]?id)?(?![\p{L}\p{N}])/iu },
  { label: 'correctKey', pattern: /(?<![\p{L}\p{N}])correct[_.:-]?key(?![\p{L}\p{N}])/iu },
  { label: 'correctAnswer', pattern: /(?<![\p{L}\p{N}])correct[_.:-]?answer(?![\p{L}\p{N}])/iu },
  { label: 'rubricSnapshot', pattern: /(?<![\p{L}\p{N}])rubric[_.:-]?snapshot(?![\p{L}\p{N}])/iu },
  { label: 'scorePercent', pattern: /(?<![\p{L}\p{N}])score[_.:-]?percent(?![\p{L}\p{N}])/iu },
  { label: 'thresholdPercent', pattern: /(?<![\p{L}\p{N}])threshold[_.:-]?percent(?![\p{L}\p{N}])/iu },
]

const ACCEPTED_KEY_CORRECTNESS_MARKER_RE = /(?:(?<![\p{L}\p{N}])(?:correct(?:\s+(?:option|choice|key|answer))?|accepted(?:\s+(?:set|key|option|answer))?|right\s+(?:option|choice|answer)|answer\s*[:=]|key\s*[:=]|solution\s*[:=]|select\s+this\s+(?:option|answer))(?![\p{L}\p{N}])|(?:正确答案|参考答案|评分标准|评分细则|采分点))/giu

type CompiledPrivateSecretMatcher = {
  kind: 'private_solution_echo' | 'private_derivation_echo'
  fullPhrase: string | null
  fullCompact: string | null
  shortPhrase: string | null
  shortCompact: string | null
  windowPhrases: string[]
  compactWindows: string[]
  symbolSecret: string | null
}

function compilePrivateSecretMatcher(
  kind: 'private_solution_echo' | 'private_derivation_echo',
  rawSecret: string | null | undefined,
): CompiledPrivateSecretMatcher | null {
  if (!rawSecret) return null
  const cleaned = stripInvisible(rawSecret).trim()
  if (!cleaned) return null
  const tokens = tokenizeNormalized(cleaned)
  const joined = tokens.join(' ')
  const compact = tokens.join('')
  const hasNonSpacedScript = NON_SPACED_SCRIPT_RE.test(compact)
  const strippedSymbols = cleaned.replace(/\s+/gu, '')
  const symbolSecret = tokens.length === 0 && Array.from(strippedSymbols).length >= 4
    ? strippedSymbols
    : null

  const fullPhrase = !hasNonSpacedScript && tokens.length >= 3 && joined.length >= 12
    ? joined
    : null
  const fullCompact = hasNonSpacedScript
    ? (Array.from(compact).length >= 6 ? compact : null)
    : (tokens.length >= 3 && compact.length >= 14 ? compact : null)
  const shortPhrase = !fullPhrase && !hasNonSpacedScript && tokens.length >= 2 && joined.length >= 8
    ? joined
    : null
  const shortCompact = !fullCompact && hasNonSpacedScript && Array.from(compact).length >= 4
    ? compact
    : null
  const windowPhrases = !hasNonSpacedScript && tokens.length >= 7
    ? buildWindowPhrases(tokens, 6, 4, 30)
    : []
  const compactWindows = hasNonSpacedScript && Array.from(compact).length >= 12
    ? buildCompactCharWindows(compact, 8)
    : []

  if (!fullPhrase && !fullCompact && !shortPhrase && !shortCompact && windowPhrases.length === 0 && compactWindows.length === 0 && !symbolSecret) {
    return null
  }
  return {
    kind,
    fullPhrase,
    fullCompact,
    shortPhrase,
    shortCompact,
    windowPhrases,
    compactWindows,
    symbolSecret,
  }
}

function findAcceptedKeyMarkerSpans(rawText: string): Array<{ start: number, end: number }> {
  const spans = findGradingMarkerSpans(rawText)
  ACCEPTED_KEY_CORRECTNESS_MARKER_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ACCEPTED_KEY_CORRECTNESS_MARKER_RE.exec(rawText)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length })
    if (match[0].length === 0) ACCEPTED_KEY_CORRECTNESS_MARKER_RE.lastIndex += 1
  }
  return spans
}

function checkTextAgainstPrivateSecret(
  label: string,
  rawInput: string,
  matcher: CompiledPrivateSecretMatcher,
): LearnRubricEchoMatch | null {
  const cleaned = stripInvisible(rawInput)
  if (!cleaned.trim()) return null

  if (matcher.symbolSecret && cleaned.replace(/\s+/gu, '').includes(matcher.symbolSecret)) {
    return { label, kind: matcher.kind, matchedValue: matcher.symbolSecret }
  }

  const tokens = tokenizeNormalized(cleaned)
  const paddedNormalized = tokens.length > 0 ? ` ${tokens.join(' ')} ` : ''
  const compactNormalized = tokens.join('')

  if (matcher.fullPhrase && paddedNormalized.includes(` ${matcher.fullPhrase} `)) {
    return { label, kind: matcher.kind, matchedValue: matcher.fullPhrase }
  }
  if (matcher.fullCompact && compactNormalized.includes(matcher.fullCompact)) {
    return { label, kind: matcher.kind, matchedValue: matcher.fullCompact }
  }
  for (const phrase of matcher.windowPhrases) {
    if (paddedNormalized.includes(` ${phrase} `)) {
      return { label, kind: matcher.kind, matchedValue: phrase }
    }
  }
  for (const phrase of matcher.compactWindows) {
    if (compactNormalized.includes(phrase)) {
      return { label, kind: matcher.kind, matchedValue: phrase }
    }
  }

  const markerSpans = findAcceptedKeyMarkerSpans(cleaned)
  const hasMarker = markerSpans.length > 0
  if (matcher.shortPhrase) {
    if (hasMarker && paddedNormalized.includes(` ${matcher.shortPhrase} `)) {
      return { label, kind: matcher.kind, matchedValue: matcher.shortPhrase }
    }
    const shortBacktickRe = new RegExp('`\\s*' + matcher.shortPhrase.split(' ').map(escapeRegex).join('[\\s\\-_.:/]+') + '[.!?]?\\s*`', 'iu')
    if (shortBacktickRe.test(cleaned)) {
      return { label, kind: matcher.kind, matchedValue: matcher.shortPhrase }
    }
  }
  if (matcher.shortCompact && hasMarker && compactNormalized.includes(matcher.shortCompact)) {
    return { label, kind: matcher.kind, matchedValue: matcher.shortCompact }
  }
  return null
}

/**
 * Standard #20 isolation check for keyed measurement items with frozen `deliveredOptions`.
 * Scans prompt, declaredStimulus, every optionId/text individually, and concatenated
 * payloads against structured rubrics, private scoring metadata, acceptedSets keys,
 * referenceSolution, and derivation.
 */
export function detectMeasurementDeliveredOptionsLeak(input: {
  prompt: string
  declaredStimulus: string | null
  deliveredOptions: ReadonlyArray<{ optionId: string, text: string }>
  rubrics: ReadonlyArray<unknown>
  privateScoring?: { kind: 'keyed', acceptedSets: ReadonlyArray<ReadonlyArray<string>>, normalizationVersion: string } | null
  referenceSolution?: string | null
  derivation?: string | null
}): LearnRubricEchoCheckResult {
  const proseTexts: LearnRubricEchoTextEntry[] = [
    { label: 'measurement:prompt', text: input.prompt },
    ...(input.declaredStimulus ? [{ label: 'measurement:declaredStimulus', text: input.declaredStimulus }] : []),
    ...input.deliveredOptions.map((option, index) => ({
      label: `measurement:deliveredOption:${index}`,
      text: option.text,
    })),
  ]
  const combinedOptionsText = input.deliveredOptions.map(option => option.text).join(' ')
  const combinedAllText = [
    input.prompt,
    ...(input.declaredStimulus ? [input.declaredStimulus] : []),
    ...input.deliveredOptions.map(option => option.text),
  ].join('\n')
  const combinedTexts: LearnRubricEchoTextEntry[] = [
    ...proseTexts,
    ...(combinedOptionsText.trim() ? [{ label: 'measurement:combined_options', text: combinedOptionsText }] : []),
    ...(combinedAllText.trim() ? [{ label: 'measurement:combined_prompt_and_options', text: combinedAllText }] : []),
  ]
  const optionIdTexts: LearnRubricEchoTextEntry[] = input.deliveredOptions.map((option, index) => ({
    label: `measurement:deliveredOptionId:${index}`,
    text: option.optionId,
  }))
  const allTexts: LearnRubricEchoTextEntry[] = [...combinedTexts, ...optionIdTexts]

  const rubricEcho = detectPrivateRubricEcho({ rubrics: input.rubrics, texts: allTexts })
  if (rubricEcho.leaked) return rubricEcho

  for (const entry of allTexts) {
    const cleaned = stripInvisible(entry.text)
    if (!cleaned.trim()) continue
    for (const pattern of PRIVATE_SCORING_METADATA_PATTERNS) {
      if (pattern.pattern.test(cleaned)) {
        return { leaked: true, match: { label: entry.label, kind: 'private_scoring_metadata', matchedValue: pattern.label } }
      }
    }
  }

  const secretMatchers = [
    compilePrivateSecretMatcher('private_solution_echo', input.referenceSolution),
    compilePrivateSecretMatcher('private_derivation_echo', input.derivation),
  ].filter((matcher): matcher is CompiledPrivateSecretMatcher => matcher !== null)

  for (const entry of allTexts) {
    for (const matcher of secretMatchers) {
      const match = checkTextAgainstPrivateSecret(entry.label, entry.text, matcher)
      if (match) return { leaked: true, match }
    }
  }

  if (input.privateScoring?.kind === 'keyed') {
    const normVersion = stripInvisible(input.privateScoring.normalizationVersion).trim()
    const normRe = normVersion.length >= 4
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(normVersion)}(?![\\p{L}\\p{N}])`, 'iu')
      : null
    const uniqueAcceptedKeys = [...new Set(input.privateScoring.acceptedSets.flat())]
      .map(key => stripInvisible(key).trim())
      .filter(key => key.length > 0)
    const acceptedKeyRes = uniqueAcceptedKeys.map((key) => {
      const isSingleChar = Array.from(key).length === 1
      return {
        key,
        isSingleChar,
        pattern: isSingleChar
          ? new RegExp(`(?:(?<![\\p{L}\\p{N}])(?:(?:correct|accepted|right)\\s+(?:option|choice|key|answer)\\s*(?:is|[:=])|(?:answer|key|solution)\\s*[:=])|(?:正确答案|参考答案)\\s*(?:是|[:：=])?)\\s*["'\`(\\[{]*${escapeRegex(key)}(?![\\p{L}\\p{N}_-])`, 'giu')
          : new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(key)}(?![\\p{L}\\p{N}_-])`, 'giu'),
      }
    })

    for (const entry of combinedTexts) {
      const cleaned = stripInvisible(entry.text)
      if (!cleaned.trim()) continue
      const markerSpans = findAcceptedKeyMarkerSpans(cleaned)
      if (markerSpans.length === 0) continue

      if (normRe?.test(cleaned)) {
        return { leaked: true, match: { label: entry.label, kind: 'private_scoring_metadata', matchedValue: normVersion } }
      }
      for (const { key, isSingleChar, pattern } of acceptedKeyRes) {
        pattern.lastIndex = 0
        if (isSingleChar) {
          if (pattern.test(cleaned)) {
            return { leaked: true, match: { label: entry.label, kind: 'private_accepted_key_echo', matchedValue: key } }
          }
          continue
        }
        let match: RegExpExecArray | null
        while ((match = pattern.exec(cleaned)) !== null) {
          if (hasGradingMarkerNear(markerSpans, match.index, match.index + match[0].length)) {
            return { leaked: true, match: { label: entry.label, kind: 'private_accepted_key_echo', matchedValue: key } }
          }
          if (match[0].length === 0) pattern.lastIndex += 1
        }
      }
    }
  }

  return { leaked: false }
}
