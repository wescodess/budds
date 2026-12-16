import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { LearnAccessError } from '../learnM2DailyLoop'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import { GENERATION_RESPONSE_INSTRUCTIONS } from '../../shared/learn-v2-learner-brief'
import {
  detectPrivateRubricEcho,
  parseStructuredAssessmentRubric,
  tokenizeNormalized,
  type LearnRubricEchoTextEntry,
} from '../../shared/learn-v2-rubric-echo-guard'

type ReadCtx = QueryCtx | MutationCtx

export const M4_MULTIMODAL_STANDARD20_LIMITS = Object.freeze({
  maxObjectivesPerBlueprint: 64,
  maxMeasurementItemsPerVoid: 64,
  maxScoringSpecsPerVoid: 64,
  maxStudyPlanRevisionsPerStatus: 16,
  maxStudySessionsPerPlanRevision: 32,
  maxOpportunitiesPerVoid: 32,
  maxSessionContentsPerVoid: 32,
  maxSessionContentBlocksPerContent: 24,
  maxTextScanDepth: 24,
  maxAdjacentPairs: 256,
} as const)

const PLAN_REVISION_STATUSES = ['draft', 'accepted', 'active', 'superseded'] as const
const HELD_OUT_BLOCK_KINDS = new Set<string>([
  'assessment_prompt',
  'independent_application',
  'independent_application_prompt',
  'rubric',
  'answer_key',
  'grading_guide',
])
const SKIP_METADATA_KEYS = new Set<string>([
  'contractVersion',
  'storageVersion',
  'mode',
  'protocolCode',
  'lectureId',
  'subjectId',
  'milestoneId',
  'promptId',
  'feedbackId',
  'cardId',
  'lessonId',
  'labId',
  'objectiveKey',
  'cacheKey',
  'engineKind',
  'schemaVersion',
  'sourceDigest',
  'verifiedTrackSlug',
  'provenanceTier',
  'provenanceLabel',
  'availability',
  'hostFormat',
  'speaker',
  'language',
  'masteryRung',
  'evidenceAvailability',
  'intelligibilityBand',
  'organizationBand',
  'audioUrl',
  'videoUrl',
  'canonicalUrl',
  'citedSourceUrls',
])

const CONCEPT_LABEL_FALLBACK_KEYS = new Set<string>([
  'conceptId',
  'conceptIds',
  'conceptSlug',
])

const MAX_ORDERED_STEP_GAP_TOKENS = 6
const MAX_SHORT_ORDERED_STEP_GAP_TOKENS = 4
const MAX_ORDERED_STEP_GAP_CJK_CHARS = 12
const MAX_ORDERED_STEP_GAP_SYMBOL_CHARS = 8

const SEQUENCE_BRIDGE_TOKENS = new Set([
  'first', 'then', 'next', 'before', 'after', 'second', 'third', 'fourth', 'fifth',
  'sixth', 'finally', 'lastly', 'last', 'later', 'eventually', 'afterward', 'afterwards',
  'subsequently', 'thereafter', 'followed', 'precedes', 'preceding',
  'yields', 'becomes', 'into', 'to', 'onto',
])

const SEQUENCE_LEAD_TOKENS = new Set([
  'first', 'initially', 'order', 'ordered', 'sequence', 'sequenced', 'rank',
  'ranking', 'after', 'begin', 'begins', 'beginning', 'start', 'starts',
  'starting', 'step', 'stage', 'phase',
])

const SEQUENCE_LEAD_CONNECTOR_WORDS = new Set([
  'is', 'are', 'comes', 'come', 'place', 'put', 'select', 'choose', 'pick',
  'take', 'add', 'apply', 'do', 'use', 'with', 'at', 'the', 'a', 'an', 'in',
  'of', 'from', 'by', 'as', '1', 'one',
])

const SEQUENCE_BRIDGE_ARROW_RE = /(?:-->|->|==>|=>|[→⇒➜➡↦⟶⟹»>])/u
const SEQUENCE_BRIDGE_PHRASE_RE = /\b(?:followed\s+by|leads?\s+to|leading\s+to|goes?\s+to|moves?\s+to|turns?\s+into|converts?\s+to|transitions?\s+to|gives?\s+way\s+to|prior\s+to|and\s+then)\b/iu
const SEQUENCE_STEP_MARKER_RE = /\b(?:step|stage|phase|part|item)\s*\d+\b|(?:^|[\s,;:-])(?:\(\d+\)|\d+[.)])(?=\s|$)/iu
const NON_SEQUENCED_TO_PREFIX_RE = /\b(?:ratio|proportion|compar(?:e|es|ed|ing|ison)|relative|versus|vs\.?)\b/iu

interface TokenSpan {
  readonly token: string
  readonly start: number
  readonly end: number
}

const INVISIBLE_FORMAT_RE = /\p{Cf}/gu
const UNICODE_DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu
const NON_SPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
const NON_ASCII_SYMBOL_RE = /\p{S}/u
const SAFE_GENERIC_INSTRUCTIONS = new Set(
  Object.values(GENERATION_RESPONSE_INSTRUCTIONS).map(text => tokenizeNormalized(text).join(' ')),
)

interface CompiledHeldOutMatcher {
  readonly raw: string
  readonly symbolSpaced: string | null
  readonly symbolCompact: string | null
  readonly tokenPhrase: string | null
  readonly tokenCompact: string | null
  readonly tokenWindows: readonly string[]
  readonly cjkCompact: string | null
  readonly cjkWindows: readonly string[]
  readonly orderedStepTokens?: readonly (readonly string[])[]
  readonly sequencedShortStepTokens?: readonly (readonly string[])[]
  readonly orderedStepCjk?: readonly string[]
  readonly orderedStepSymbols?: readonly string[]
}

const HELD_OUT_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'using', 'with',
])

function buildTokenWindowPhrases(tokens: readonly string[], windowSize = 6): string[] {
  if (tokens.length < windowSize) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i <= tokens.length - windowSize; i++) {
    const slice = tokens.slice(i, i + windowSize)
    let contentWords = 0
    for (const tok of slice) {
      if (tok.length >= 3 && !HELD_OUT_STOPWORDS.has(tok)) contentWords += 1
    }
    if (contentWords < 4) continue
    const joined = slice.join(' ')
    if (joined.length < 24 || seen.has(joined)) continue
    seen.add(joined)
    out.push(joined)
  }
  return out
}

export interface MultimodalStoredStandard20Guards {
  readonly overflow: boolean
  readonly rubrics: readonly unknown[]
  readonly heldOutMatchers: readonly CompiledHeldOutMatcher[]
}

function stripInvisibleAndNfkc(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE_FORMAT_RE, '').replace(UNICODE_DASH_RE, '-')
}

/**
 * Formats identifier-style concept keys (`conceptId`, `conceptIds`, `conceptSlug`) into the
 * human-readable fallback label rendered by Multimodal Studio UI (`formatConceptIdAsLabel`),
 * also splitting camelCase/snake_case/kebab-case boundaries so Standard #20 echo detection
 * matches the exact visible text shown when `conceptLabel` is omitted.
 */
export function formatMultimodalConceptIdentifier(raw: string): string {
  const cleaned = stripInvisibleAndNfkc(raw)
    .trim()
    .replace(/^concept[.:_-]+/iu, '')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/[-_.:/]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
}

function normalizeSymbolPreserving(text: string): { readonly spaced: string, readonly compact: string } {
  const spaced = stripInvisibleAndNfkc(text).replace(/\s+/gu, ' ').trim().toLowerCase()
  return { spaced, compact: spaced.replace(/\s+/gu, '') }
}

function buildCompactCharWindows(compact: string, windowSize: number): string[] {
  const chars = Array.from(compact)
  if (chars.length < windowSize) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i <= chars.length - windowSize; i++) {
    const slice = chars.slice(i, i + windowSize).join('')
    if (seen.has(slice)) continue
    seen.add(slice)
    out.push(slice)
  }
  return out
}

function compileHeldOutText(raw: string): CompiledHeldOutMatcher | null {
  const cleaned = stripInvisibleAndNfkc(raw).trim()
  if (!cleaned) return null
  const tokens = tokenizeNormalized(cleaned)
  const tokenJoined = tokens.join(' ')
  if (tokenJoined && SAFE_GENERIC_INSTRUCTIONS.has(tokenJoined)) return null

  const tokenCompactRaw = tokens.join('')
  const hasNonSpaced = NON_SPACED_SCRIPT_RE.test(tokenCompactRaw)
  const sym = normalizeSymbolPreserving(cleaned)
  const symCharLen = Array.from(sym.compact).length

  if (tokens.length === 0) {
    // Pure symbol/punctuation held-out prompt (e.g. "▲◆●→★", "⊕⊗≡≠⇒", "∀").
    if (symCharLen < 2 && !(symCharLen === 1 && NON_ASCII_SYMBOL_RE.test(sym.compact))) {
      return null
    }
    return {
      raw: cleaned,
      symbolSpaced: sym.spaced.length >= 2 ? sym.spaced : null,
      symbolCompact: sym.compact,
      tokenPhrase: null,
      tokenCompact: null,
      tokenWindows: [],
      cjkCompact: null,
      cjkWindows: [],
    }
  }

  if (hasNonSpaced) {
    const cjkLen = Array.from(tokenCompactRaw).length
    if (cjkLen < 2) return null
    return {
      raw: cleaned,
      symbolSpaced: sym.spaced,
      symbolCompact: sym.compact,
      tokenPhrase: null,
      tokenCompact: null,
      tokenWindows: [],
      cjkCompact: tokenCompactRaw,
      cjkWindows: cjkLen >= 12 ? buildCompactCharWindows(tokenCompactRaw, 8) : [],
    }
  }

  // Latin / alphanumeric text: require >= 2 tokens & >= 8 chars OR single long non-trivial token >= 12 chars
  const tokenPhrase = (tokens.length >= 2 && tokenJoined.length >= 8) || (tokens.length === 1 && tokenJoined.length >= 12)
    ? tokenJoined
    : null
  const tokenCompact = tokens.length >= 2 && tokenCompactRaw.length >= 10 ? tokenCompactRaw : null
  const tokenWindows = buildTokenWindowPhrases(tokens, 6)
  const symbolSpaced = sym.spaced.length >= 8 && tokens.length >= 2 ? sym.spaced : null
  const symbolCompact = sym.compact.length >= 10 && tokens.length >= 2 ? sym.compact : null

  if (!tokenPhrase && !tokenCompact && tokenWindows.length === 0 && !symbolSpaced && !symbolCompact) return null
  return {
    raw: cleaned,
    symbolSpaced,
    symbolCompact,
    tokenPhrase,
    tokenCompact,
    tokenWindows,
    cjkCompact: null,
    cjkWindows: [],
  }
}

function compileOrderedSequenceMatcher(expected: readonly string[]): CompiledHeldOutMatcher | null {
  const entries = expected
    .map(entry => stripInvisibleAndNfkc(entry).trim())
    .filter(entry => entry.length > 0)
  if (entries.length < 2) return null

  const joinedSpace = entries.join(' ')
  const joinedArrow = entries.join(' -> ')
  const allTokens = entries.flatMap(entry => tokenizeNormalized(entry))
  const tokenJoined = allTokens.join(' ')
  const tokenCompactRaw = allTokens.join('')
  const hasNonSpaced = NON_SPACED_SCRIPT_RE.test(tokenCompactRaw)
  const symSpace = normalizeSymbolPreserving(joinedSpace)
  const symArrow = normalizeSymbolPreserving(joinedArrow)

  if (allTokens.length === 0) {
    const symbolSteps = entries
      .map(entry => normalizeSymbolPreserving(entry).compact)
      .filter(step => step.length > 0)
    if (symbolSteps.length < 2) return null
    return {
      raw: joinedArrow,
      symbolSpaced: symArrow.spaced.length >= 2 ? symArrow.spaced : null,
      symbolCompact: symSpace.compact.length >= 2 ? symSpace.compact : null,
      tokenPhrase: null,
      tokenCompact: null,
      tokenWindows: [],
      cjkCompact: null,
      cjkWindows: [],
      orderedStepSymbols: symbolSteps,
    }
  }

  if (hasNonSpaced) {
    const cjkSteps = entries
      .map(entry => tokenizeNormalized(entry).join(''))
      .filter(step => step.length > 0)
    if (cjkSteps.length < 2 || Array.from(tokenCompactRaw).length < 2) return null
    return {
      raw: joinedArrow,
      symbolSpaced: symArrow.spaced,
      symbolCompact: symArrow.compact,
      tokenPhrase: null,
      tokenCompact: null,
      tokenWindows: [],
      cjkCompact: tokenCompactRaw,
      cjkWindows: Array.from(tokenCompactRaw).length >= 12 ? buildCompactCharWindows(tokenCompactRaw, 8) : [],
      orderedStepCjk: cjkSteps,
    }
  }

  // Multi-item ordered sequence (expected.length >= 2): bypass single-token 12-char threshold so
  // sequences of short entries (e.g. ["prophase", "metaphase", "anaphase", "telophase"]) are always caught.
  const stepTokenGroups = entries
    .map(entry => tokenizeNormalized(entry))
    .filter(group => group.length > 0)
  if (stepTokenGroups.length < 2) return null

  const substantiveSteps = stepTokenGroups.filter(group =>
    group.some(tok => tok.length >= 3 && !HELD_OUT_STOPWORDS.has(tok)),
  ).length
  const allowGappedOrder = substantiveSteps >= Math.min(stepTokenGroups.length, 2)
    || (stepTokenGroups.length >= 3 && tokenCompactRaw.length >= 6)

  return {
    raw: joinedArrow,
    symbolSpaced: symArrow.spaced.length >= 4 ? symArrow.spaced : null,
    symbolCompact: symArrow.compact.length >= 4 ? symArrow.compact : null,
    tokenPhrase: allTokens.length >= 2 ? tokenJoined : null,
    tokenCompact: allTokens.length >= 2 && tokenCompactRaw.length >= 6 ? tokenCompactRaw : null,
    tokenWindows: buildTokenWindowPhrases(allTokens, 6),
    cjkCompact: null,
    cjkWindows: [],
    ...(allowGappedOrder
      ? { orderedStepTokens: stepTokenGroups }
      : { sequencedShortStepTokens: stepTokenGroups }),
  }
}

const HELD_OUT_STRUCTURAL_KEYS = new Set<string>([
  'version',
  'kind',
  'type',
  'role',
  'caseRole',
  'releaseBoundary',
  'responseFormat',
  'format',
  'id',
  'key',
  'slug',
  'status',
  'mode',
  'evidenceStatus',
  'scopeKind',
])

function collectRawStringsFromUnknown(value: unknown, out: string[], depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed) out.push(trimmed)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRawStringsFromUnknown(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (HELD_OUT_STRUCTURAL_KEYS.has(key)) continue
      collectRawStringsFromUnknown(entry, out, depth + 1)
    }
  }
}

export async function loadMultimodalStoredStandard20GuardsInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
): Promise<MultimodalStoredStandard20Guards> {
  const rubrics: unknown[] = []
  const heldOutMatchers: CompiledHeldOutMatcher[] = []
  const seenHeldOut = new Set<string>()

  const addHeldOut = (raw: string | undefined | null): void => {
    if (typeof raw !== 'string') return
    const trimmed = raw.trim()
    if (!trimmed || seenHeldOut.has(trimmed)) return
    seenHeldOut.add(trimmed)
    const compiled = compileHeldOutText(trimmed)
    if (compiled) heldOutMatchers.push(compiled)
  }

  const addOrderedSequenceHeldOut = (expected: readonly string[]): void => {
    const cleaned = expected.map(entry => entry.trim()).filter(entry => entry.length > 0)
    if (cleaned.length < 2) return
    const seqKey = `ordered_seq:${cleaned.join('\u001f')}`
    if (seenHeldOut.has(seqKey)) return
    seenHeldOut.add(seqKey)
    const compiled = compileOrderedSequenceMatcher(cleaned)
    if (compiled) heldOutMatchers.push(compiled)
  }

  const [objectives, items, specs, opportunities, ...planRevBuckets] = await Promise.all([
    ctx.db
      .query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxObjectivesPerBlueprint + 1),
    ctx.db
      .query('learnMeasurementItems')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxMeasurementItemsPerVoid + 1),
    ctx.db
      .query('learnMeasurementScoringSpecs')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxScoringSpecsPerVoid + 1),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxOpportunitiesPerVoid + 1),
    ...PLAN_REVISION_STATUSES.map(status =>
      ctx.db
        .query('studyPlanRevisions')
        .withIndex('by_userId_and_learningVoidId_and_status', q =>
          q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('status', status))
        .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxStudyPlanRevisionsPerStatus + 1)),
  ])

  if (
    objectives.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxObjectivesPerBlueprint
    || items.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxMeasurementItemsPerVoid
    || specs.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxScoringSpecsPerVoid
    || opportunities.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxOpportunitiesPerVoid
    || planRevBuckets.some(bucket => bucket.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxStudyPlanRevisionsPerStatus)
  ) {
    return { overflow: true, rubrics: [], heldOutMatchers: [] }
  }

  const addRubricOrRawContract = (contract: unknown): void => {
    if (contract === undefined || contract === null) return
    rubrics.push(contract)
    const parsedContract = parseStructuredAssessmentRubric(contract)
    if (parsedContract) {
      addHeldOut(parsedContract.instructions)
      for (const criterion of parsedContract.criteria) {
        addHeldOut(criterion.description)
      }
      return
    }
    if (typeof contract === 'string') {
      try {
        const parsedJson: unknown = JSON.parse(contract)
        if (parsedJson && typeof parsedJson === 'object') {
          const extracted: string[] = []
          collectRawStringsFromUnknown(parsedJson, extracted)
          for (const str of extracted) addHeldOut(str)
          return
        }
      }
      catch {
        // Plain-text assessment contract; add verbatim below.
      }
      addHeldOut(contract)
      return
    }
    if (typeof contract === 'object') {
      const extracted: string[] = []
      collectRawStringsFromUnknown(contract, extracted)
      for (const str of extracted) addHeldOut(str)
    }
  }

  for (const obj of objectives) {
    if (hasStoredPilotScope(obj)) continue
    if (obj.assessmentContract !== undefined) {
      addRubricOrRawContract(obj.assessmentContract)
    }
  }

  for (const item of items) {
    if (hasStoredPilotScope(item) || item.blueprintRevisionId !== blueprintRevisionId) continue
    addHeldOut(item.prompt)
    addHeldOut(item.declaredStimulus)
    for (const option of item.deliveredOptions ?? []) {
      addHeldOut(option.text)
    }
  }

  for (const spec of specs) {
    if (hasStoredPilotScope(spec) || spec.blueprintRevisionId !== blueprintRevisionId) continue
    addHeldOut(spec.referenceSolution)
    addHeldOut(spec.derivation)
    if (spec.payload?.kind === 'bounded_rubric') {
      rubrics.push({
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: spec.payload.keyInsufficientReason || 'Score response against private criteria',
        passingScorePercent: 80,
        criteria: spec.payload.criteria,
      })
      for (const criterion of spec.payload.criteria) {
        addHeldOut(criterion.description)
      }
    }
    else if (spec.payload?.kind === 'keyed') {
      for (const acceptedSet of spec.payload.acceptedSets) {
        for (const key of acceptedSet) addHeldOut(key)
      }
    }
    else if (spec.payload?.kind === 'ordered') {
      for (const entry of spec.payload.expected) {
        addHeldOut(entry)
      }
      addOrderedSequenceHeldOut(spec.payload.expected)
    }
  }

  const sessionContentsById = new Map<string, Doc<'sessionContent'>>()
  const registerSessionContent = (content: Doc<'sessionContent'>): boolean => {
    if (hasStoredPilotScope(content)) return true
    if (content.blueprintRevisionId !== undefined && content.blueprintRevisionId !== blueprintRevisionId) return true
    if (sessionContentsById.has(String(content._id))) return true
    if (sessionContentsById.size >= M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentsPerVoid) return false
    sessionContentsById.set(String(content._id), content)
    return true
  }

  for (const opp of opportunities) {
    if (hasStoredPilotScope(opp) || opp.blueprintRevisionId !== blueprintRevisionId) continue
    const oppContents = await ctx.db
      .query('sessionContent')
      .withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', userId).eq('assessmentOpportunityId', opp._id))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentsPerVoid + 1)
    if (oppContents.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentsPerVoid) {
      return { overflow: true, rubrics: [], heldOutMatchers: [] }
    }
    for (const content of oppContents) {
      if (!registerSessionContent(content)) return { overflow: true, rubrics: [], heldOutMatchers: [] }
    }
  }

  const planRevs = planRevBuckets.flat().filter(
    rev => !hasStoredPilotScope(rev) && (rev.blueprintRevisionId === undefined || rev.blueprintRevisionId === blueprintRevisionId),
  )
  for (const planRev of planRevs) {
    const sessions = await ctx.db
      .query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', userId).eq('studyPlanRevisionId', planRev._id))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxStudySessionsPerPlanRevision + 1)
    if (sessions.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxStudySessionsPerPlanRevision) {
      return { overflow: true, rubrics: [], heldOutMatchers: [] }
    }
    for (const session of sessions) {
      if (hasStoredPilotScope(session)) continue
      const contents = await ctx.db
        .query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', userId).eq('studySessionId', session._id))
        .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentsPerVoid + 1)
      if (contents.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentsPerVoid) {
        return { overflow: true, rubrics: [], heldOutMatchers: [] }
      }
      for (const content of contents) {
        if (!registerSessionContent(content)) return { overflow: true, rubrics: [], heldOutMatchers: [] }
      }
    }
  }

  for (const content of sessionContentsById.values()) {
    if (content.assessmentRubricSnapshot !== undefined) {
      addRubricOrRawContract(content.assessmentRubricSnapshot)
    }

    const blocks = await ctx.db
      .query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentBlocksPerContent + 1)
    if (blocks.length > M4_MULTIMODAL_STANDARD20_LIMITS.maxSessionContentBlocksPerContent) {
      return { overflow: true, rubrics: [], heldOutMatchers: [] }
    }
    for (const block of blocks) {
      const isHeldOutBlock = HELD_OUT_BLOCK_KINDS.has(block.kind)
        || block.caseRole === 'independent_application_b'
        || block.releaseBoundary === 'after_application_sealed_and_teach_back_response'
      if (!isHeldOutBlock) continue
      addHeldOut(block.content)
      if (block.richBodyJson) {
        try {
          const parsedBody: unknown = JSON.parse(block.richBodyJson)
          const extracted: string[] = []
          collectRawStringsFromUnknown(parsedBody, extracted)
          for (const str of extracted) addHeldOut(str)
        }
        catch {
          addHeldOut(block.richBodyJson)
        }
      }
    }
  }

  return { overflow: false, rubrics, heldOutMatchers }
}

function collectDisplayOrderTextEntries(payload: unknown): LearnRubricEchoTextEntry[] {
  const leafEntries: LearnRubricEchoTextEntry[] = []
  const orderedStrings: string[] = []
  const seenObjects = new WeakSet<object>()

  const walk = (value: unknown, path: string, depth: number, parentKey: string | null): void => {
    if (value === null || value === undefined || depth > M4_MULTIMODAL_STANDARD20_LIMITS.maxTextScanDepth) return
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return
      leafEntries.push({ label: path, text: trimmed })
      orderedStrings.push(trimmed)
      if (parentKey !== null && CONCEPT_LABEL_FALLBACK_KEYS.has(parentKey)) {
        const formatted = formatMultimodalConceptIdentifier(trimmed)
        if (formatted && formatted !== trimmed) {
          leafEntries.push({ label: `${path}:formatted`, text: formatted })
          orderedStrings.push(formatted)
        }
      }
      return
    }
    if (typeof value !== 'object') return
    if (seenObjects.has(value)) return
    seenObjects.add(value)
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) walk(value[i], `${path}[${i}]`, depth + 1, parentKey)
      return
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SKIP_METADATA_KEYS.has(key)) continue
      walk(entry, `${path}.${key}`, depth + 1, key)
    }
  }

  walk(payload, '$', 0, null)

  const combinedEntries: LearnRubricEchoTextEntry[] = [...leafEntries]
  if (orderedStrings.length >= 2) {
    const pairLimit = Math.min(orderedStrings.length - 1, M4_MULTIMODAL_STANDARD20_LIMITS.maxAdjacentPairs)
    for (let i = 0; i < pairLimit; i++) {
      combinedEntries.push({ label: `$<pair_space[${i}]>`, text: `${orderedStrings[i]!} ${orderedStrings[i + 1]!}` })
      combinedEntries.push({ label: `$<pair_tight[${i}]>`, text: `${orderedStrings[i]!}${orderedStrings[i + 1]!}` })
    }
    combinedEntries.push({ label: '$<display_space>', text: orderedStrings.join(' ') })
    combinedEntries.push({ label: '$<display_tight>', text: orderedStrings.join('') })
  }
  return combinedEntries
}

function matchStepTokensAt(textTokens: readonly string[], pos: number, step: readonly string[]): boolean {
  if (pos + step.length > textTokens.length) return false
  for (let i = 0; i < step.length; i++) {
    if (textTokens[pos + i] !== step[i]) return false
  }
  return true
}

function matchesOrderedTokenSteps(
  textTokens: readonly string[],
  steps: readonly (readonly string[])[],
  maxGapTokens: number,
): boolean {
  if (steps.length < 2 || textTokens.length < steps.length) return false
  const firstStep = steps[0]!
  const failed = new Set<number>()
  const stride = textTokens.length + 1

  const search = (stepIdx: number, prevEnd: number): boolean => {
    if (stepIdx >= steps.length) return true
    const key = stepIdx * stride + prevEnd
    if (failed.has(key)) return false
    const step = steps[stepIdx]!
    const maxStart = Math.min(textTokens.length - step.length, prevEnd + maxGapTokens)
    for (let pos = prevEnd; pos <= maxStart; pos++) {
      if (matchStepTokensAt(textTokens, pos, step)) {
        if (search(stepIdx + 1, pos + step.length)) return true
      }
    }
    failed.add(key)
    return false
  }

  for (let start = 0; start <= textTokens.length - firstStep.length; start++) {
    if (matchStepTokensAt(textTokens, start, firstStep)) {
      if (search(1, start + firstStep.length)) return true
    }
  }
  return false
}

function matchesOrderedSubstringSteps(
  haystack: string,
  steps: readonly string[],
  maxGapChars: number,
): boolean {
  if (steps.length < 2 || haystack.length < steps.length) return false
  const firstStep = steps[0]!
  const failed = new Set<number>()
  const stride = haystack.length + 1

  const search = (stepIdx: number, prevEnd: number): boolean => {
    if (stepIdx >= steps.length) return true
    const key = stepIdx * stride + prevEnd
    if (failed.has(key)) return false
    const step = steps[stepIdx]!
    const maxStart = Math.min(haystack.length - step.length, prevEnd + maxGapChars)
    let pos = haystack.indexOf(step, prevEnd)
    while (pos !== -1 && pos <= maxStart) {
      if (search(stepIdx + 1, pos + step.length)) return true
      pos = haystack.indexOf(step, pos + 1)
    }
    failed.add(key)
    return false
  }

  let start = haystack.indexOf(firstStep, 0)
  while (start !== -1) {
    if (search(1, start + firstStep.length)) return true
    start = haystack.indexOf(firstStep, start + 1)
  }
  return false
}

function tokenizeNormalizedWithSpans(rawText: string): { readonly surface: string, readonly spans: readonly TokenSpan[] } {
  const surface = stripInvisibleAndNfkc(rawText)
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
  const spans: TokenSpan[] = []
  const tokenRe = /[\p{L}\p{N}]+/gu
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(surface)) !== null) {
    spans.push({
      token: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return { surface, spans }
}

function hasImmediateSequenceLeadCue(
  surface: string,
  spans: readonly TokenSpan[],
  firstStepStartIdx: number,
): boolean {
  if (firstStepStartIdx <= 0) return false
  const firstStartChar = spans[firstStepStartIdx]!.start
  const minIdx = Math.max(0, firstStepStartIdx - 3)
  for (let idx = firstStepStartIdx - 1; idx >= minIdx; idx--) {
    const span = spans[idx]!
    const betweenFromTokenStart = surface.slice(span.start, firstStartChar)
    const betweenAfterToken = surface.slice(span.end, firstStartChar)
    if (SEQUENCE_STEP_MARKER_RE.test(betweenFromTokenStart)) {
      return true
    }
    if (/[!?;]/u.test(betweenAfterToken)) {
      break
    }
    if (SEQUENCE_LEAD_TOKENS.has(span.token)) {
      // Do not treat clause-introductory "First, remember that ..." as sequencing a distant pair.
      if (/,/u.test(betweenAfterToken) && idx < firstStepStartIdx - 1) {
        break
      }
      let allConnectors = true
      for (let k = idx + 1; k < firstStepStartIdx; k++) {
        if (!SEQUENCE_LEAD_CONNECTOR_WORDS.has(spans[k]!.token)) {
          allConnectors = false
          break
        }
      }
      if (allConnectors) return true
      break
    }
    if (!SEQUENCE_LEAD_CONNECTOR_WORDS.has(span.token)) {
      break
    }
  }
  return false
}

function hasSequenceBridgeCue(
  rawBridge: string,
  gapTokens: readonly string[],
  surface: string,
  spans: readonly TokenSpan[],
  firstStepStartIdx: number,
): boolean {
  if (SEQUENCE_BRIDGE_ARROW_RE.test(rawBridge)) return true
  if (SEQUENCE_STEP_MARKER_RE.test(rawBridge)) return true
  if (SEQUENCE_BRIDGE_PHRASE_RE.test(rawBridge)) return true
  const matchedTokens = gapTokens.filter(tok => SEQUENCE_BRIDGE_TOKENS.has(tok))
  if (matchedTokens.length === 0) return false
  // Guard bare "to" in comparative/ratio phrasing (e.g. "ratio of Na to Cl" / "compare Na to Cl").
  if (matchedTokens.every(tok => tok === 'to')) {
    const prefixStart = firstStepStartIdx > 0 ? spans[Math.max(0, firstStepStartIdx - 4)]!.start : 0
    const leadWindow = surface.slice(prefixStart, spans[firstStepStartIdx]!.start)
    if (NON_SEQUENCED_TO_PREFIX_RE.test(leadWindow)) {
      return false
    }
  }
  return true
}

function matchesSequencedShortOrderedSteps(
  surface: string,
  spans: readonly TokenSpan[],
  steps: readonly (readonly string[])[],
  maxGapTokens: number,
): boolean {
  if (steps.length < 2 || spans.length < steps.length) return false
  const tokens = spans.map(s => s.token)
  const firstStep = steps[0]!
  const stride = spans.length + 1

  for (let start = 0; start <= spans.length - firstStep.length; start++) {
    if (!matchStepTokensAt(tokens, start, firstStep)) continue
    const leadCue = hasImmediateSequenceLeadCue(surface, spans, start)
    const failed = new Set<number>()

    const search = (stepIdx: number, prevEnd: number, hasSeqCue: boolean): boolean => {
      if (stepIdx >= steps.length) return hasSeqCue
      const stateKey = (stepIdx * stride + prevEnd) * 2 + (hasSeqCue ? 1 : 0)
      if (failed.has(stateKey)) return false
      const step = steps[stepIdx]!
      const maxStart = Math.min(spans.length - step.length, prevEnd + maxGapTokens)
      for (let pos = prevEnd; pos <= maxStart; pos++) {
        if (!matchStepTokensAt(tokens, pos, step)) continue
        const gapTokens = tokens.slice(prevEnd, pos)
        const rawBridge = surface.slice(spans[prevEnd - 1]!.end, spans[pos]!.start)
        const bridgeCue = hasSequenceBridgeCue(rawBridge, gapTokens, surface, spans, start)
        if (!bridgeCue && ((gapTokens.length > 2 && !hasSeqCue) || /[.!?;]/u.test(rawBridge))) {
          continue
        }
        if (search(stepIdx + 1, pos + step.length, hasSeqCue || bridgeCue)) {
          return true
        }
      }
      failed.add(stateKey)
      return false
    }

    if (search(1, start + firstStep.length, leadCue)) {
      return true
    }
  }
  return false
}

function matchHeldOutInText(text: string, matchers: readonly CompiledHeldOutMatcher[]): string | null {
  if (matchers.length === 0) return null
  const sym = normalizeSymbolPreserving(text)
  const tokens = tokenizeNormalized(text)
  const paddedTokens = tokens.length > 0 ? ` ${tokens.join(' ')} ` : ''
  const compactTokens = tokens.join('')
  let tokenizedSpans: { readonly surface: string, readonly spans: readonly TokenSpan[] } | null = null

  for (const matcher of matchers) {
    if (matcher.symbolCompact && sym.compact.includes(matcher.symbolCompact)) {
      return matcher.raw.slice(0, 64)
    }
    if (matcher.symbolSpaced && sym.spaced.includes(matcher.symbolSpaced)) {
      return matcher.raw.slice(0, 64)
    }
    if (matcher.cjkCompact && compactTokens.includes(matcher.cjkCompact)) {
      return matcher.raw.slice(0, 64)
    }
    for (const win of matcher.cjkWindows) {
      if (compactTokens.includes(win)) return win
    }
    if (matcher.tokenPhrase && paddedTokens.includes(` ${matcher.tokenPhrase} `)) {
      return matcher.tokenPhrase.slice(0, 64)
    }
    if (matcher.tokenCompact && compactTokens.includes(matcher.tokenCompact)) {
      return matcher.tokenCompact.slice(0, 64)
    }
    for (const win of matcher.tokenWindows) {
      if (paddedTokens.includes(` ${win} `)) return win
    }
    if (
      matcher.orderedStepTokens
      && matchesOrderedTokenSteps(tokens, matcher.orderedStepTokens, MAX_ORDERED_STEP_GAP_TOKENS)
    ) {
      return matcher.raw.slice(0, 64)
    }
    if (matcher.sequencedShortStepTokens) {
      tokenizedSpans ??= tokenizeNormalizedWithSpans(text)
      if (
        matchesSequencedShortOrderedSteps(
          tokenizedSpans.surface,
          tokenizedSpans.spans,
          matcher.sequencedShortStepTokens,
          MAX_SHORT_ORDERED_STEP_GAP_TOKENS,
        )
      ) {
        return matcher.raw.slice(0, 64)
      }
    }
    if (
      matcher.orderedStepCjk
      && matchesOrderedSubstringSteps(compactTokens, matcher.orderedStepCjk, MAX_ORDERED_STEP_GAP_CJK_CHARS)
    ) {
      return matcher.raw.slice(0, 64)
    }
    if (
      matcher.orderedStepSymbols
      && matchesOrderedSubstringSteps(sym.compact, matcher.orderedStepSymbols, MAX_ORDERED_STEP_GAP_SYMBOL_CHARS)
    ) {
      return matcher.raw.slice(0, 64)
    }
  }
  return null
}

export function detectMultimodalStoredStandard20Echo(
  payload: unknown,
  guards: MultimodalStoredStandard20Guards,
): { readonly leaked: false } | { readonly leaked: true, readonly reason: string, readonly label: string } {
  if (guards.overflow) {
    return { leaked: true, reason: 'stored_standard20_scan_overflow', label: '$' }
  }
  if (guards.rubrics.length === 0 && guards.heldOutMatchers.length === 0) {
    return { leaked: false }
  }

  const entries = collectDisplayOrderTextEntries(payload)
  if (entries.length === 0) return { leaked: false }

  const rubricEcho = detectPrivateRubricEcho({
    rubrics: guards.rubrics,
    texts: entries,
  })
  if (rubricEcho.leaked) {
    return { leaked: true, reason: rubricEcho.match.kind, label: rubricEcho.match.label }
  }

  for (const entry of entries) {
    const heldOutMatch = matchHeldOutInText(entry.text, guards.heldOutMatchers)
    if (heldOutMatch !== null) {
      return { leaked: true, reason: 'stored_held_out_echo', label: entry.label }
    }
  }

  return { leaked: false }
}

export function assertMultimodalPayloadCleanAgainstStoredAssessments(
  payload: unknown,
  label: string,
  guards: MultimodalStoredStandard20Guards,
): void {
  if (guards.overflow) {
    throw new LearnAccessError(`${label} cannot be verified because stored assessment scan overflowed`)
  }
  const result = detectMultimodalStoredStandard20Echo(payload, guards)
  if (result.leaked) {
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 stored-assessment isolation (${result.reason}) at ${result.label}`,
    )
  }
}
