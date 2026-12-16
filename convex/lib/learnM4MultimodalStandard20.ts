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
  'conceptId',
  'conceptIds',
  'labId',
  'objectiveKey',
  'cacheKey',
  'conceptSlug',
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

  const walk = (value: unknown, path: string, depth: number): void => {
    if (value === null || value === undefined || depth > M4_MULTIMODAL_STANDARD20_LIMITS.maxTextScanDepth) return
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return
      leafEntries.push({ label: path, text: trimmed })
      orderedStrings.push(trimmed)
      return
    }
    if (typeof value !== 'object') return
    if (seenObjects.has(value)) return
    seenObjects.add(value)
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) walk(value[i], `${path}[${i}]`, depth + 1)
      return
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SKIP_METADATA_KEYS.has(key)) continue
      walk(entry, `${path}.${key}`, depth + 1)
    }
  }

  walk(payload, '$', 0)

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

function matchHeldOutInText(text: string, matchers: readonly CompiledHeldOutMatcher[]): string | null {
  if (matchers.length === 0) return null
  const sym = normalizeSymbolPreserving(text)
  const tokens = tokenizeNormalized(text)
  const paddedTokens = tokens.length > 0 ? ` ${tokens.join(' ')} ` : ''
  const compactTokens = tokens.join('')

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
