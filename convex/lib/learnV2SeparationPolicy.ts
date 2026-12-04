import type { Doc } from '../_generated/dataModel'
import { normalizeLearnCasePrompt } from '../../shared/learn-v2-case-prompt'
import type { LearnV2SessionContentCandidate } from '../../shared/learn-v2-session-content'
import { canonicalPrivacyJson } from './learnV2ResponsePrivacy'
import {
  EQUAL_GROUPS_LOSS_RENDERER, EQUAL_GROUPS_PACK, EQUAL_GROUPS_RENDERER, EQUAL_GROUPS_SOURCE,
  equalGroupsCheckCase, renderEqualGroupsCheck, renderEqualGroupsQuiz, renderEqualGroupsSession,
} from './learnV2EqualGroupsPack'

export const SEPARATION_POLICY = Object.freeze({
  policyVersion: 'learn-v2.separation.equal-groups.v1',
  extractorVersion: 'learn-v2.separation.equal-groups-fields.v1',
  thresholdVersion: 'learn-v2.separation.exact-and-conservative.v1',
  packVersion: EQUAL_GROUPS_PACK,
  teachingRendererVersion: EQUAL_GROUPS_RENDERER,
})

export const SEPARATION_LIMITS = Object.freeze({ checks: 4, lineages: 32, sessions: 16, instructionalCases: 256, projectionBytes: 32_768, textBytes: 4_096 })
export const SEPARATION_VERIFICATION_INCOMPLETE = 'verification_incomplete' as const
export type SeparationDecision = { decision: 'pass' | 'reject' | 'unknown', coverage: 'complete' | 'unknown' }

export type SeparationSource = {
  snapshotId: string, excerptId: string, revision: number, recordRevision: number, sourceRevision: string,
  contentHash: string, text: string, locator: string,
}

type QuizPayload = Pick<Doc<'quizQuestions'>, 'order' | 'type' | 'question' | 'correctAnswer' | 'options' | 'explanation'
  | 'correctedAnswer' | 'correctedExplanation' | 'gradingCriteria' | 'sourceDocumentId' | 'sourceChunkContent' | 'sourceFilename'>
  & Pick<Doc<'quizzes'>, 'title' | 'description' | 'language' | 'difficulty'>

export type SeparationTeaching = {
  origin: 'original' | 'restricted' | 'unsupported'
  sources: SeparationSource[]
} & (
  | { kind: 'session', candidate: LearnV2SessionContentCandidate }
  | { kind: 'quiz', payload: QuizPayload }
)

export type SeparationCheck = {
  rendererVersion: string
  formLabel: string
  reserve: boolean
  prompt: string
  declaredStimulus: string | null
  responseSpec: Doc<'learnMeasurementItems'>['responseSpec']
  privateScoring: NonNullable<Doc<'learnMeasurementScoringSpecs'>['payload']>
  referenceSolution: string
  derivation: string
  scoringBinding: Doc<'learnMeasurementScoringSpecs'>['scoringBinding']
  claims: Array<Pick<Doc<'learnMeasurementClaims'>, 'order' | 'part' | 'revision'> & { claim: string }>
  source: SeparationSource
}

export type SeparationComparison = {
  teaching: SeparationTeaching[]
  checks: SeparationCheck[]
  delivery?: { texts: string[], citations: Array<{ sourceRef: string, label: string }> }
}

const pass: SeparationDecision = { decision: 'pass', coverage: 'complete' }
const reject: SeparationDecision = { decision: 'reject', coverage: 'complete' }
const unknown: SeparationDecision = { decision: 'unknown', coverage: 'unknown' }
const small = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const tens = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const compounds = /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](one|two|three|four|five|six|seven|eight|nine))?\b/gu
const units = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|dozen)\b/gu

function normalizeQuantities(text: string) {
  return normalizeLearnCasePrompt(text)
    .replace(/\bone hundred(?: and)?\b/gu, '100')
    .replace(compounds, (_, ten: string, unit: string | undefined) => String((tens.indexOf(ten) + 2) * 10 + (unit ? small.indexOf(unit) : 0)))
    .replace(units, (_, word: string) => String(word === 'dozen' ? 12 : small.indexOf(word)))
    .replace(/\bplus\b/gu, '+').replace(/\b(\d+)[ ,](\d{3})\b/gu, '$1$2')
    .replace(/\b100 (\d{1,2})\b/gu, (_, remainder: string) => String(100 + Number(remainder)))
}

function sourceText(source: SeparationSource) { return [source.text, source.locator] }

function teachingTexts(teaching: SeparationTeaching): string[] {
  const sources = teaching.sources.flatMap(sourceText)
  if (teaching.kind === 'session') {
    const { blocks, claims, assessmentRubric } = teaching.candidate
    return [...sources, ...blocks.map(block => block.content), ...claims.map(claim => claim.claim),
      assessmentRubric.instructions, ...assessmentRubric.criteria.flatMap(criterion => [criterion.key, criterion.description])]
  }
  const row = teaching.payload
  return [...sources, row.title, row.question, row.correctAnswer,
    ...[row.description, row.language, row.difficulty, row.explanation, row.correctedAnswer,
      row.correctedExplanation, row.sourceChunkContent, row.sourceFilename].filter((text): text is string => text !== undefined),
    ...(row.options ?? []), ...(row.gradingCriteria ?? []).flatMap(criterion => [criterion.key, criterion.description])]
}

function isPackSource(source: SeparationSource) {
  return source.sourceRevision === EQUAL_GROUPS_SOURCE.revision && source.revision === 1 && source.recordRevision === 1
    && source.text === EQUAL_GROUPS_SOURCE.text && source.locator === EQUAL_GROUPS_SOURCE.locator
}

export function isPackTeaching(teaching: SeparationTeaching) {
  if (teaching.origin !== 'original') return false
  if (teaching.kind === 'quiz') return !teaching.sources.length
    && canonicalPrivacyJson(teaching.payload) === canonicalPrivacyJson(renderEqualGroupsQuiz())
  return teaching.sources.length === 1 && isPackSource(teaching.sources[0]!)
    && canonicalPrivacyJson(teaching.candidate) === canonicalPrivacyJson(renderEqualGroupsSession(teaching.sources[0]!.snapshotId))
}

export function isPackCheck(check: SeparationCheck) {
  const { rendererVersion, scoringBinding, source, ...payload } = check
  const lossFixture = rendererVersion === EQUAL_GROUPS_LOSS_RENDERER
  if (!isPackSource(source) || rendererVersion !== EQUAL_GROUPS_RENDERER && !lossFixture
    || scoringBinding.kind !== (lossFixture ? 'model' : 'deterministic')) return false
  if (scoringBinding.kind === 'deterministic' && (scoringBinding.engineVersion !== 'equal-groups.exact.v1'
    || scoringBinding.thresholdVersion !== 'equal-groups.threshold.v1')) return false
  return canonicalPrivacyJson(payload) === canonicalPrivacyJson(renderEqualGroupsCheck(check.formLabel, lossFixture))
}

function bounded(value: unknown, maximum: number) {
  return new TextEncoder().encode(JSON.stringify(value)).length <= maximum
}

export function compareLearnSeparation(input: SeparationComparison | undefined): SeparationDecision {
  if (!input || !input.checks.length || input.checks.length > SEPARATION_LIMITS.checks || input.teaching.length > SEPARATION_LIMITS.lineages
    || !bounded(input, SEPARATION_LIMITS.projectionBytes) || !input.checks.every(isPackCheck)) return unknown
  if (input.teaching.some(teaching => teaching.origin === 'restricted')) return reject

  const instructional = input.teaching.flatMap(teachingTexts)
  const texts = [...instructional, ...input.checks.flatMap(check => sourceText(check.source)),
    ...(input.delivery?.texts ?? []), ...(input.delivery?.citations.map(citation => citation.label) ?? [])]
  if (texts.some(text => !bounded(text, SEPARATION_LIMITS.textBytes))) return unknown
  const normalized = texts.map(normalizeLearnCasePrompt)
  const quantities = texts.map(normalizeQuantities).join('\n')
  const numbers = new Set(Array.from(quantities.matchAll(/\b\d+\b/gu), match => Number(match[0])))
  const sums = Array.from(quantities.matchAll(/\b\d+(?:\s*\+\s*\d+)+\b/gu), match => match[0].split('+').map(Number))
  const pairs = new Set<string>()
  const totals = new Set<number>()
  for (const check of input.checks) {
    for (const text of [check.prompt, check.declaredStimulus, check.referenceSolution, check.derivation]) {
      if (text && normalized.some(candidate => candidate.includes(normalizeLearnCasePrompt(text)))) return reject
    }
    const value = equalGroupsCheckCase(check.formLabel)
    if (!value) return unknown
    const { groups, size } = value
    const total = groups * size
    const pair = [groups, size].sort((a, b) => a - b).join(':')
    if (pairs.has(pair) || totals.has(total) || numbers.has(total) || numbers.has(groups) && numbers.has(size)
      || sums.some(terms => terms.length === groups && terms.every(term => term === size)
        || terms.length === size && terms.every(term => term === groups))) return reject
    pairs.add(pair)
    totals.add(total)
  }
  if (input.delivery && (input.delivery.texts.some(text => !instructional.includes(text))
    || input.delivery.citations.some(citation => citation.label !== 'Accepted source 1'))) return unknown
  return input.teaching.every(isPackTeaching) ? pass : unknown
}
