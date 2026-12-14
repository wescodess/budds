import { normalizeRobotsOctets } from './learn-robots-octets'
import {
  LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
} from './learn-phase-g-capabilities'

/**
 * ADR-0009 provenance tiers:
 * - T0: Accepted source with entailment verified (sole tier allowed for mastery/assessment).
 * - T1: Fetched public web or open-licensed content, attributed, promotable to T0 once accepted.
 * - T2: Labelled model knowledge ("not source-checked"), limited to teaching scaffolds, NEVER awards mastery.
 */
export const PROVENANCE_TIERS = Object.freeze(['T0', 'T1', 'T2'] as const)
export type ProvenanceTier = typeof PROVENANCE_TIERS[number]

export const T2_REQUIRED_LABEL = 'not source-checked' as const

export const PROVENANCE_TIER_LABELS = Object.freeze({
  T0: 'accepted_source',
  T1: 'fetched_public_attributed',
  T2: T2_REQUIRED_LABEL,
} as const satisfies Record<ProvenanceTier, string>)

export const ALLOWED_T2_TEACHING_USES = Object.freeze([
  'analogy',
  'example',
  'prerequisite_bridge',
  'practice_prompt',
  'simulation',
] as const)
export type AllowedT2TeachingUse = typeof ALLOWED_T2_TEACHING_USES[number]

export const T0_ONLY_CONTENT_KINDS = Object.freeze([
  'answer_key',
  'rubric',
  'measurement_item',
  'mastery_decision',
  'high_stakes_fact',
] as const)
export type T0OnlyContentKind = typeof T0_ONLY_CONTENT_KINDS[number]

const provenanceTierSet = new Set<string>(PROVENANCE_TIERS)
const allowedT2UseSet = new Set<string>(ALLOWED_T2_TEACHING_USES)
const t0OnlyKindSet = new Set<string>(T0_ONLY_CONTENT_KINDS)

export class ProvenanceTierViolationError extends Error {
  readonly code:
    | 'invalid_tier'
    | 't0_required_for_mastery'
    | 't2_cannot_promote_to_t0'
    | 't2_missing_required_label'
    | 't2_disallowed_use'
    | 'unlabelled_tier_blend'

  constructor(
    code: ProvenanceTierViolationError['code'],
    message: string,
  ) {
    super(message)
    this.name = 'ProvenanceTierViolationError'
    this.code = code
  }
}

export function isProvenanceTier(value: unknown): value is ProvenanceTier {
  return typeof value === 'string' && provenanceTierSet.has(value)
}

export function canSatisfyMasteryOrAssessment(tier: ProvenanceTier): boolean {
  return tier === 'T0'
}

export function canCountAsEvidence(tier: ProvenanceTier): boolean {
  return tier === 'T0'
}

export function canPromoteToT0(tier: ProvenanceTier): boolean {
  return tier === 'T1'
}

export function assertMasteryProvenance(
  tier: ProvenanceTier,
  contentKind: T0OnlyContentKind = 'mastery_decision',
): void {
  if (!isProvenanceTier(tier)) {
    throw new ProvenanceTierViolationError('invalid_tier', 'Unknown provenance tier')
  }
  if (!canSatisfyMasteryOrAssessment(tier)) {
    throw new ProvenanceTierViolationError(
      't0_required_for_mastery',
      `Provenance tier ${tier} cannot satisfy ${contentKind}; T0 accepted source is required`,
    )
  }
}

export function assertPromotableToT0(tier: ProvenanceTier): void {
  if (!isProvenanceTier(tier)) {
    throw new ProvenanceTierViolationError('invalid_tier', 'Unknown provenance tier')
  }
  if (tier === 'T2') {
    throw new ProvenanceTierViolationError(
      't2_cannot_promote_to_t0',
      'Model knowledge (T2) can never be promoted to accepted T0 evidence',
    )
  }
  if (tier !== 'T1') {
    throw new ProvenanceTierViolationError(
      'invalid_tier',
      `Only fetched T1 content can be promoted to T0 (received ${tier})`,
    )
  }
}

export type T2TeachingBlockInput = {
  tier: ProvenanceTier
  useKind: string
  label?: string
  awardsMastery?: boolean
  countsAsEvidence?: boolean
  blendedTiers?: readonly ProvenanceTier[]
  separateTierLabels?: boolean
}

export type T2ValidationResult =
  | { ok: true, policyVersion: typeof LEARN_PHASE_G_PROVENANCE_POLICY_VERSION }
  | {
      ok: false
      code: ProvenanceTierViolationError['code']
      reason: string
      policyVersion: typeof LEARN_PHASE_G_PROVENANCE_POLICY_VERSION
    }

export function validateT2TeachingBlock(input: T2TeachingBlockInput): T2ValidationResult {
  if (!isProvenanceTier(input.tier)) {
    return {
      ok: false,
      code: 'invalid_tier',
      reason: 'Provenance tier must be T0, T1, or T2',
      policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
    }
  }
  if (input.blendedTiers && input.blendedTiers.length > 0) {
    if (!input.blendedTiers.every(isProvenanceTier)) {
      return {
        ok: false,
        code: 'invalid_tier',
        reason: 'All blended provenance tiers must be T0, T1, or T2',
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
    const distinct = new Set<ProvenanceTier>([input.tier, ...input.blendedTiers])
    if (distinct.size > 1 && input.separateTierLabels !== true) {
      return {
        ok: false,
        code: 'unlabelled_tier_blend',
        reason: 'Blending provenance tiers without explicit separate labels is forbidden by ADR-0009',
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
  }
  const nonT0Tier = input.tier !== 'T0'
    ? input.tier
    : input.blendedTiers?.find(tier => tier !== 'T0')
  if (nonT0Tier !== undefined) {
    if (input.awardsMastery === true || input.countsAsEvidence === true || t0OnlyKindSet.has(input.useKind)) {
      return {
        ok: false,
        code: 't0_required_for_mastery',
        reason: `${nonT0Tier} content cannot satisfy assessments, answer keys, rubrics, or mastery decisions`,
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
  }
  const includesT2 = input.tier === 'T2' || (input.blendedTiers?.includes('T2') ?? false)
  if (includesT2) {
    if (!allowedT2UseSet.has(input.useKind)) {
      return {
        ok: false,
        code: 't2_disallowed_use',
        reason: `T2 model knowledge is limited to ${ALLOWED_T2_TEACHING_USES.join(', ')}`,
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
    if (input.label?.trim().toLowerCase() !== T2_REQUIRED_LABEL) {
      return {
        ok: false,
        code: 't2_missing_required_label',
        reason: `T2 model knowledge must carry the visible label "${T2_REQUIRED_LABEL}"`,
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
  }
  return { ok: true, policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION }
}

export type LabelledT2FallbackNotice = {
  tier: 'T2'
  label: typeof T2_REQUIRED_LABEL
  allowLabelledT2Teaching: true
  canAwardMastery: false
  allowedUses: readonly AllowedT2TeachingUse[]
  reason: string
  policyVersion: typeof LEARN_PHASE_G_PROVENANCE_POLICY_VERSION
}

export function createLabelledT2FallbackNotice(reason: string): LabelledT2FallbackNotice {
  return {
    tier: 'T2',
    label: T2_REQUIRED_LABEL,
    allowLabelledT2Teaching: true,
    canAwardMastery: false,
    allowedUses: ALLOWED_T2_TEACHING_USES,
    reason,
    policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  }
}

export type T2OrientationBlock = {
  tier: 'T2'
  label: typeof T2_REQUIRED_LABEL
  useKind: AllowedT2TeachingUse
  awardsMastery: false
  countsAsEvidence: false
  topicLabel: string
  explanation: string
  exampleOrAnalogy: string
  boundaryNote: string
  policyVersion: typeof LEARN_PHASE_G_PROVENANCE_POLICY_VERSION
}

export type T2OrientationBlockInput = {
  topicTitle?: string
  query?: string
  subjectArea?: CuratedOerSubjectArea
  goal?: string
  background?: string
  familiarity?: string
  focus?: string
}

function sanitizeOrientationText(value: string | undefined, maxChars: number): string {
  if (typeof value !== 'string') return ''
  let cleaned = ''
  for (const ch of value.normalize('NFKC')) {
    const code = ch.codePointAt(0) ?? 0
    cleaned += (code <= 31 || code === 127) ? ' ' : ch
  }
  const collapsed = cleaned.replace(/\s+/gu, ' ').trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

const GENERIC_ORIENTATION_OVERLAP_TERMS = new Set([
  'analysis', 'applied', 'basics', 'change', 'choice', 'concepts', 'control', 'cycle', 'data',
  'design', 'equilibrium', 'flow', 'function', 'functions', 'fundamentals', 'general', 'growth',
  'guide', 'handbook', 'introduction', 'law', 'laws', 'method', 'methods', 'model', 'models',
  'modern', 'policy', 'practice', 'principles', 'problem', 'process', 'public', 'rate', 'rates',
  'scale', 'state', 'structure', 'structures', 'system', 'systems', 'theory', 'value', 'values',
])

const PHYSICAL_SCIENCE_ORIENTATION_CUES = new Set([
  'physics', 'quantum', 'thermodynamics', 'entropy', 'mechanics', 'optics', 'photonic',
  'chemistry', 'molecule', 'reaction', 'fluid', 'baroclinic', 'geostrophic', 'quasigeostrophic',
  'vorticity', 'atmospheric', 'meteorology', 'oceanography', 'electromagnetism', 'relativity',
  'wave', 'energy', 'kinematics', 'dynamics', 'orbital', 'astrophysics', 'geophysics', 'instability',
])

function inferOrientationSubjectArea(
  explicit: CuratedOerSubjectArea | undefined,
  topicText: string,
): CuratedOerSubjectArea | 'physical_science' | 'general' {
  if (explicit) return explicit
  const tokens = new Set(tokenizeQuery(topicText))
  if (tokens.size === 0) return 'general'
  const normalizedText = ` ${[...tokens].join(' ')} `

  const scores = new Map<CuratedOerSubjectArea | 'physical_science', number>()
  let physicalScore = 0
  for (const cue of PHYSICAL_SCIENCE_ORIENTATION_CUES) {
    if (tokens.has(cue)) physicalScore += 2
  }
  if (physicalScore > 0) {
    scores.set('physical_science', physicalScore)
  }

  for (const entry of CURATED_OER_CATALOG) {
    let overlap = 0
    for (const phrase of [...entry.topics, ...entry.keywords]) {
      const phraseTokens = tokenizeQuery(phrase)
      if (phraseTokens.length >= 2 && normalizedText.includes(` ${phraseTokens.join(' ')} `)) {
        overlap += 3
      }
    }
    for (const term of extractObjectiveGapTerms([...entry.topics, ...entry.keywords])) {
      if (!GENERIC_ORIENTATION_OVERLAP_TERMS.has(term) && tokens.has(term)) {
        overlap += 1
      }
    }
    if (overlap > 0) {
      scores.set(entry.subjectArea, (scores.get(entry.subjectArea) ?? 0) + overlap)
    }
  }

  let bestArea: CuratedOerSubjectArea | 'physical_science' | null = null
  let bestScore = 0
  for (const [area, score] of scores) {
    if (score > bestScore) {
      bestScore = score
      bestArea = area
    }
  }
  return bestArea ?? 'general'
}

function selectT2OrientationUseKind(familiarity: string, background: string): AllowedT2TeachingUse {
  const combined = `${familiarity} ${background}`.toLowerCase()
  if (combined.includes('first time') || combined.includes('beginner') || combined.includes('new')) {
    return 'analogy'
  }
  if (combined.includes('applying') || combined.includes('class') || combined.includes('practice') || combined.includes('working')) {
    return 'example'
  }
  return 'prerequisite_bridge'
}

/**
 * Builds an ADR-0009 compliant, topic-specific T2 ("not source-checked") orientation
 * teaching block grounded strictly in the learner's own topic/query/intent.
 * Never awards mastery, never counts as evidence, and validates via `validateT2TeachingBlock`.
 */
export function buildT2OrientationBlock(input: T2OrientationBlockInput): T2OrientationBlock {
  const topicLabel = sanitizeOrientationText(input.topicTitle, 140)
    || sanitizeOrientationText(input.query, 140)
    || 'this topic'
  const focus = sanitizeOrientationText(input.focus || input.goal, 220)
  const familiarity = sanitizeOrientationText(input.familiarity, 80)
  const background = sanitizeOrientationText(input.background, 120)
  const effectiveBackground = background || familiarity
  const useKind = selectT2OrientationUseKind(familiarity, background)

  const combinedTopicText = [topicLabel, focus, sanitizeOrientationText(input.query, 140)].filter(Boolean).join(' ')
  const domain = inferOrientationSubjectArea(input.subjectArea, combinedTopicText)
  const keyTerms = extractObjectiveGapTerms([topicLabel, focus]).slice(0, 4)
  const focusClause = focus
    ? ` Your current focus is "${focus}", so treat that as the concrete question you want every definition and step to answer.`
    : ''
  const backgroundClause = effectiveBackground
    ? ` Starting from "${effectiveBackground}", begin by linking the core terms in ${topicLabel} to what you already know before testing edge cases.`
    : ''

  let domainExplanation: string
  let exampleOrAnalogy: string

  switch (domain) {
    case 'cs_js_sql_git': {
      domainExplanation = `${topicLabel} is easiest to orient around inputs, state transitions, and the guarantees an operation preserves when data or execution order changes.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: picture a recipe card that tracks both the ingredients currently on the counter (state) and the exact order steps run (execution), so you can trace what changes at each step${focus ? ` while keeping "${focus}" in view` : ''}.`
        : `Worked check for ${topicLabel}: pick one minimal 3-step input${focus ? ` targeting "${focus}"` : ''}, trace the intermediate state after each operation by hand, and verify where an assumption could break on an edge input.`
      break
    }
    case 'math_linear_algebra_stats': {
      domainExplanation = `${topicLabel} connects an algebraic or statistical rule to a geometric or distributional meaning: what quantities are fixed, what transforms them, and what invariant stays true.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: think of a transformation or estimator as a calibrated measuring lens—before computing numbers, ask what stays unchanged and what gets stretched or shifted${focus ? ` when examining "${focus}"` : ''}.`
        : `Small worked example for ${topicLabel}: test the core relationship on a tiny 2-value or 2x2 case first${focus ? ` for "${focus}"` : ''}, check units and boundary values (0, 1, or extreme values), then generalize to the full form.`
      break
    }
    case 'economics': {
      domainExplanation = `${topicLabel} turns on incentives, trade-offs at the margin, and how a shift in one constraint moves equilibrium outcomes across buyers, firms, or policy actors.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: treat the system like a see-saw under a budget constraint—pushing one side (a price, rate, or policy change) triggers an offsetting behavioral response${focus ? ` around "${focus}"` : ''}.`
        : `Concrete example for ${topicLabel}: compare a baseline scenario against a single one-variable shock${focus ? ` related to "${focus}"` : ''}, tracking who bears the marginal cost and which curve or incentive shifts first.`
      break
    }
    case 'technical_writing': {
      domainExplanation = `${topicLabel} centers on matching structure, precision, and evidence to a specific reader's decision so every sentence removes ambiguity rather than adding filler.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: treat a technical explanation like a well-marked trail map—name the destination first, keep each sign brief, and separate verified facts from background context${focus ? ` for "${focus}"` : ''}.`
        : `Concrete example for ${topicLabel}: draft a 2-sentence summary of "${focus || topicLabel}" for your target reader, then cut any clause that does not clarify the action, constraint, or reason.`
      break
    }
    case 'biology_systems': {
      domainExplanation = `${topicLabel} works through interacting components, energy or signal flows, and feedback mechanisms that keep a biological system regulated across changing conditions.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: imagine a thermostat-controlled greenhouse where sensors detect drift, trigger a corrective pathway, and settle back toward balance${focus ? `—trace that loop for "${focus}"` : ''}.`
        : `Concrete example for ${topicLabel}: trace one complete pathway from initial stimulus to downstream response${focus ? ` focused on "${focus}"` : ''}, noting what happens when one step is blocked or amplified.`
      break
    }
    case 'physical_science': {
      domainExplanation = `${topicLabel} links conserved quantities, governing state variables, and how physical systems respond when boundary conditions or driving forces shift.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: picture a balanced physical ledger where energy, momentum, or flux cannot vanish—every change in one state variable must show up in a coupled response${focus ? ` relevant to "${focus}"` : ''}.`
        : `Worked check for ${topicLabel}: identify the two dominant state variables${focus ? ` in "${focus}"` : ''}, check limiting cases (zero or very large scale), and verify that the direction of change matches physical intuition.`
      break
    }
    default: {
      const termList = keyTerms.length >= 2
        ? `${keyTerms.slice(0, -1).join(', ')} and ${keyTerms[keyTerms.length - 1]}`
        : topicLabel
      domainExplanation = `${topicLabel} can be approached by separating its core definitions (${termList}), the main mechanism or relationship connecting them, and the conditions where that relationship breaks down.`
      exampleOrAnalogy = useKind === 'analogy'
        ? `Analogy for ${topicLabel}: think of it as building a rough sketch before measuring a room—identify the main landmarks (${termList}) and how they connect${focus ? ` to "${focus}"` : ''} before checking exact source details.`
        : `Concrete orientation exercise for ${topicLabel}: write one plain-language example illustrating ${focus || topicLabel}, then list one question you want a verified study source to confirm.`
      break
    }
  }

  const block: T2OrientationBlock = {
    tier: 'T2',
    label: T2_REQUIRED_LABEL,
    useKind,
    awardsMastery: false,
    countsAsEvidence: false,
    topicLabel,
    explanation: `${domainExplanation}${focusClause}${backgroundClause}`,
    exampleOrAnalogy,
    boundaryNote: 'Model-knowledge orientation · not source-checked · never awards mastery',
    policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  }

  const validation = validateT2TeachingBlock({
    tier: block.tier,
    useKind: block.useKind,
    label: block.label,
    awardsMastery: block.awardsMastery,
    countsAsEvidence: block.countsAsEvidence,
  })
  if (!validation.ok) {
    throw new ProvenanceTierViolationError(validation.code, validation.reason)
  }
  return block
}

/**
 * ADR-0011 deterministic ordered discovery waterfall stages.
 * Execution stops as soon as the coverage threshold is met.
 */
export const DISCOVERY_WATERFALL_STAGES = Object.freeze([
  'existing_accepted',
  'shared_public_source',
  'curated_oer_catalog',
  'nominated_url',
  'citation_hop',
  'open_database_wikimedia',
  'open_database_crossref',
  'free_web_search',
  'web_exa_lite',
  'exhausted_t2_fallback',
] as const)

export type DiscoveryWaterfallStage = typeof DISCOVERY_WATERFALL_STAGES[number]

export type DiscoveryRightsStatus = 'permitted' | 'unknown' | 'prohibited'

export type SourceGrant = { id: string, key: string, revision: number, pathOnly?: true }

export type DiscoveryCandidate = {
  id: string
  publicSourceId?: string
  folderlessSourceId?: string
  sourceRevision?: number
  representationKey?: string
  rightsRevision?: number
  grants?: SourceGrant[]
  cachePin?: string
  title: string
  verifiedTitle?: string
  url: string
  publicLocator?: string
  sourceKind?: 'web' | 'folder_document'
  sourceSnapshotId?: string
  objectiveIds?: readonly string[]
  coveredGapIds?: readonly string[]
  citationUrls?: readonly string[]
  snippet: string
  lane: Exclude<DiscoveryWaterfallStage, 'exhausted_t2_fallback'>
  provenanceTier: 'T0' | 'T1'
  rightsStatus: DiscoveryRightsStatus
  license?: string
  licenseUrl?: string
  attribution: string
  publisher?: string
  doi?: string
  score?: number
  costMicroUsd: number
  publisherFetchVerified?: boolean
  verifiedContentHash?: string
  verifiedContentType?: 'text/html' | 'text/plain' | 'application/pdf'
  verifiedExcerpt?: string
  verifiedRightsProvenance?: 'noarchive' | 'link_license' | 'html_license' | 'none'
}

export type VerifiedPublisherCoverage =
  | {
      verified: true
      finalUrl: string
      representationKey?: string
      rightsRevision?: number
      grants?: SourceGrant[]
      publicLocator?: string
      title?: string
      license?: string
      licenseUrl?: string
      rightsStatus: DiscoveryRightsStatus
      contentHash: string
      contentType: 'text/html' | 'text/plain' | 'application/pdf'
      excerpt?: string
      rightsProvenance?: 'noarchive' | 'link_license' | 'html_license' | 'none'
      citationUrls?: readonly string[]
    }
  | {
      verified: false
      reasonCode: string
      retryable?: boolean
      fatalDenial?: boolean
    }

export type PublisherCoverageVerifier = (
  candidate: DiscoveryCandidate,
) => Promise<VerifiedPublisherCoverage> | VerifiedPublisherCoverage

export type CuratedOerSubjectArea =
  | 'cs_js_sql_git'
  | 'math_linear_algebra_stats'
  | 'economics'
  | 'technical_writing'
  | 'biology_systems'

export type CuratedOerEntry = {
  readonly id: string
  readonly title: string
  readonly publisher: string
  readonly url: string
  readonly license: string
  readonly licenseUrl: string
  readonly attribution: string
  readonly rightsStatus: 'permitted'
  readonly subjectArea: CuratedOerSubjectArea
  readonly topics: readonly string[]
  readonly keywords: readonly string[]
  readonly summary: string
}

/**
 * Curated, rights-permitted open-licensed (CC / OER) starter catalog supporting
 * zero-dollar deterministic topic matching for foundational subjects.
 */
export const CURATED_OER_CATALOG: readonly CuratedOerEntry[] = Object.freeze([
  // CS / JavaScript / SQL / Git
  {
    id: 'oer-mdn-javascript-guide',
    title: 'MDN JavaScript Guide',
    publisher: 'MDN Web Docs',
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide',
    license: 'CC-BY-SA-2.5',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.5/',
    attribution: 'MDN Contributors (CC BY-SA 2.5)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['javascript', 'closures', 'promises', 'async await', 'prototypes', 'event loop', 'web development'],
    keywords: ['js', 'ecmascript', 'functions', 'scope', 'asynchronous', 'modules', 'objects', 'arrays', 'types'],
    summary: 'Open-licensed JavaScript language guide covering grammar, closures, prototypes, promises, async functions, and modules.',
  },
  {
    id: 'oer-wikibooks-git',
    title: 'Wikibooks: Git Version Control',
    publisher: 'Wikibooks',
    url: 'https://en.wikibooks.org/wiki/Git',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Wikibooks Contributors (CC BY-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['git', 'version control', 'branching', 'merging', 'rebasing', 'git internals', 'distributed vcs'],
    keywords: ['commit', 'branch', 'rebase', 'merge', 'cherry-pick', 'worktree', 'reflog', 'stash', 'repository'],
    summary: 'Open-licensed Wikibooks guide to Git version control, branching models, rebasing, conflict resolution, and repository history.',
  },
  {
    id: 'oer-mdn-http-web-apis',
    title: 'MDN HTTP & Web Fundamentals',
    publisher: 'MDN Web Docs',
    url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP',
    license: 'CC-BY-SA-2.5',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.5/',
    attribution: 'MDN Contributors (CC BY-SA 2.5)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['http', 'computer networks', 'web architecture', 'rest apis', 'caching', 'authentication', 'cors'],
    keywords: ['headers', 'status codes', 'tls', 'cookies', 'requests', 'responses', 'web security', 'protocols'],
    summary: 'Open-licensed MDN reference on HTTP semantics, status codes, caching, security headers, and web protocol architecture.',
  },
  {
    id: 'oer-wikibooks-data-structures',
    title: 'Wikibooks: Data Structures and Algorithms',
    publisher: 'Wikibooks',
    url: 'https://en.wikibooks.org/wiki/Data_Structures',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Wikibooks Contributors (CC BY-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['algorithms', 'data structures', 'dynamic programming', 'graph algorithms', 'shortest paths', 'asymptotic complexity'],
    keywords: ['big o', 'bfs', 'dfs', 'dijkstra', 'binary search tree', 'heap', 'hashing', 'memoization', 'complexity'],
    summary: 'Open-licensed text covering arrays, linked lists, hash tables, trees, heaps, graph traversal, and algorithmic complexity.',
  },
  {
    id: 'oer-wikibooks-sql',
    title: 'Wikibooks: Structured Query Language (SQL)',
    publisher: 'Wikibooks',
    url: 'https://en.wikibooks.org/wiki/Structured_Query_Language',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Wikibooks Contributors (CC BY-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['sql', 'relational databases', 'database indexing', 'query optimization', 'transactions', 'acid', 'joins'],
    keywords: ['select', 'join', 'group by', 'b-tree', 'normalization', 'isolation', 'mvcc', 'concurrency', 'schema'],
    summary: 'Open-licensed SQL and relational database guide covering joins, grouping, indexes, normalization, and ACID transactions.',
  },
  {
    id: 'oer-openstax-python',
    title: 'OpenStax Introduction to Python Programming',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/introduction-python-programming',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'OpenStax, Rice University (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['python', 'programming fundamentals', 'control flow', 'functions', 'classes', 'recursion'],
    keywords: ['loops', 'lists', 'dictionaries', 'object oriented', 'debugging', 'modules', 'files'],
    summary: 'Peer-reviewed CC-BY textbook introducing Python programming, functions, data structures, classes, and problem decomposition.',
  },

  // Math / Linear Algebra / Statistics
  {
    id: 'oer-wikibooks-linear-algebra',
    title: 'Wikibooks: Linear Algebra',
    publisher: 'Wikibooks',
    url: 'https://en.wikibooks.org/wiki/Linear_Algebra',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Wikibooks Contributors (CC BY-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['linear algebra', 'eigenvalues', 'eigenvectors', 'matrix factorization', 'singular value decomposition', 'vector spaces'],
    keywords: ['matrices', 'orthogonality', 'determinant', 'svd', 'nullspace', 'column space', 'least squares', 'gaussian elimination', 'rank'],
    summary: 'Open-licensed linear algebra book covering linear systems, vector spaces, orthogonality, determinants, eigenvalues, and matrix decompositions.',
  },
  {
    id: 'oer-openstax-intro-statistics',
    title: 'OpenStax Introductory Statistics 2e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/introductory-statistics-2e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Barbara Illowsky and Susan Dean, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['statistics', 'probability', 'hypothesis testing', 'confidence intervals', 'linear regression', 'central limit theorem'],
    keywords: ['p-value', 'normal distribution', 'variance', 'standard deviation', 'bayes', 'sampling', 'chi-square', 'anova', 'correlation'],
    summary: 'Open CC-BY statistics textbook covering descriptive statistics, probability, distributions, sampling, confidence intervals, and hypothesis tests.',
  },
  {
    id: 'oer-openstax-precalculus-2e',
    title: 'OpenStax Precalculus 2e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/precalculus-2e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Jay Abramson, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['calculus', 'precalculus', 'limits', 'functions', 'trigonometry', 'vectors', 'sequences'],
    keywords: ['derivatives', 'continuity', 'rates of change', 'polynomials', 'exponential', 'logarithms', 'matrices'],
    summary: 'Peer-reviewed CC-BY mathematics textbook covering functions, trigonometry, vectors, systems, sequences, and an introduction to limits and calculus.',
  },
  {
    id: 'oer-openstax-contemporary-math',
    title: 'OpenStax Contemporary Mathematics',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/contemporary-mathematics',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Donna Kirk, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['probability', 'bayesian inference', 'logic', 'graph theory', 'combinatorics', 'quantitative reasoning'],
    keywords: ['conditional probability', 'bayes rule', 'sets', 'counting', 'permutations', 'combinations', 'expectation'],
    summary: 'Peer-reviewed CC-BY textbook covering sets, logic, combinatorics, probability, graph theory, and quantitative modeling.',
  },

  // Economics
  {
    id: 'oer-openstax-principles-economics-3e',
    title: 'OpenStax Principles of Economics 3e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/principles-economics-3e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'David Shapiro, Daniel MacDonald, and Steven A. Greenlaw, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'economics',
    topics: ['economics', 'supply and demand', 'elasticity', 'market structures', 'gdp', 'inflation', 'monetary policy'],
    keywords: ['microeconomics', 'macroeconomics', 'opportunity cost', 'equilibrium', 'fiscal policy', 'externalities', 'trade', 'comparative advantage'],
    summary: 'CC-BY introductory economics textbook covering scarcity, supply and demand, elasticity, market competition, GDP, inflation, and monetary policy.',
  },
  {
    id: 'oer-openstax-microeconomics-3e',
    title: 'OpenStax Principles of Microeconomics 3e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/principles-microeconomics-3e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'David Shapiro, Daniel MacDonald, and Steven A. Greenlaw, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'economics',
    topics: ['microeconomics', 'consumer choice', 'producer theory', 'monopoly', 'game theory', 'welfare economics'],
    keywords: ['utility', 'indifference curves', 'marginal cost', 'nash equilibrium', 'deadweight loss', 'market failure', 'public goods'],
    summary: 'Peer-reviewed CC-BY microeconomics textbook covering consumer utility, firm production, competitive equilibrium, monopoly, externalities, and public goods.',
  },
  {
    id: 'oer-openstax-macroeconomics-3e',
    title: 'OpenStax Principles of Macroeconomics 3e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/principles-macroeconomics-3e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'OpenStax, Rice University (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'economics',
    topics: ['macroeconomics', 'unemployment', 'inflation', 'central banking', 'fiscal policy', 'economic growth'],
    keywords: ['interest rates', 'aggregate demand', 'aggregate supply', 'exchange rates', 'federal reserve', 'business cycle', 'cpi'],
    summary: 'Open CC-BY macroeconomics textbook covering national income accounting, economic growth, unemployment, inflation, and monetary and fiscal policy.',
  },

  // Technical Writing
  {
    id: 'oer-openstax-writing-guide',
    title: 'OpenStax Writing Guide with Handbook',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/writing-guide',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Michelle Bachelor Robinson, Maria Jerskey, and Toby Fulwiler, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'technical_writing',
    topics: ['technical writing', 'clear writing', 'rhetorical analysis', 'editing', 'documentation', 'argument structure'],
    keywords: ['clarity', 'audience', 'conciseness', 'revision', 'citations', 'structure', 'prose', 'active voice', 'report writing'],
    summary: 'CC-BY handbook on audience-aware composition, clear structure, evidence integration, editing, and concise prose.',
  },
  {
    id: 'oer-google-technical-writing',
    title: 'Technical Writing Courses (Foundations & API Documentation)',
    publisher: 'Google Developers Technical Writing (CC BY 4.0)',
    url: 'https://developers.google.com/tech-writing',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Google Technical Writing Team (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'technical_writing',
    topics: ['technical writing', 'engineering documentation', 'api documentation', 'active voice', 'short sentences', 'lists and tables'],
    keywords: ['docs', 'readme', 'rfc', 'design doc', 'specification', 'style guide', 'jargon', 'terminology', 'clarity'],
    summary: 'Open CC-BY-4.0 engineering writing curriculum covering terminology, active voice, clear sentences, structured lists, and audience scoping.',
  },
  {
    id: 'oer-wikibooks-technical-writing',
    title: 'Wikibooks: Professional and Technical Writing',
    publisher: 'Wikibooks',
    url: 'https://en.wikibooks.org/wiki/Professional_and_Technical_Writing',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Wikibooks Contributors (CC BY-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'technical_writing',
    topics: ['technical writing', 'report writing', 'executive summary', 'structured communication', 'scientific writing'],
    keywords: ['abstract', 'methodology', 'diagrams', 'tables', 'reader comprehension', 'documentation'],
    summary: 'Open-licensed guide on structuring technical reports, abstracts, evidence presentation, and clear engineering communication.',
  },

  // Biology / Systems
  {
    id: 'oer-openstax-biology-2e',
    title: 'OpenStax Biology 2e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/biology-2e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Mary Ann Clark, Matthew Douglas, and Jung Choi, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'biology_systems',
    topics: ['biology', 'cell biology', 'genetics', 'evolution', 'photosynthesis', 'cellular respiration', 'ecology'],
    keywords: ['dna', 'rna', 'mitosis', 'meiosis', 'atp', 'enzymes', 'metabolism', 'proteins', 'homeostasis', 'membrane'],
    summary: 'Peer-reviewed CC-BY biology textbook covering cell structure, metabolism, genetics, molecular biology, evolution, and ecosystems.',
  },
  {
    id: 'oer-openstax-microbiology',
    title: 'OpenStax Microbiology',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/microbiology',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Nina Parker, Mark Schneegurt, Anh-Hue Thi Tu, Philip Lister, and Brian M. Forster, OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'biology_systems',
    topics: ['molecular biology', 'microbiology', 'biochemistry', 'gene regulation', 'cell signaling', 'immunology'],
    keywords: ['transcription', 'translation', 'mutations', 'proteins', 'pathways', 'microbial genetics', 'immune response'],
    summary: 'Peer-reviewed CC-BY textbook covering microbial biochemistry, genetics, molecular mechanisms, gene regulation, and host immunity.',
  },
  {
    id: 'oer-openstax-anatomy-physiology-2e',
    title: 'OpenStax Anatomy and Physiology 2e',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/anatomy-and-physiology-2e',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'J. Gordon Betts et al., OpenStax (CC BY 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'biology_systems',
    topics: ['systems thinking', 'feedback loops', 'homeostasis', 'physiological systems', 'complex systems', 'regulation'],
    keywords: ['negative feedback', 'positive feedback', 'endocrine', 'nervous system', 'adaptation', 'equilibrium', 'organ systems'],
    summary: 'Peer-reviewed CC-BY textbook detailing physiological feedback loops, homeostasis, regulatory pathways, and integrated biological systems.',
  },
])

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
  'in', 'into', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'to', 'what',
  'when', 'where', 'which', 'why', 'with', 'about', 'learn', 'basics', 'intro',
])

function normalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim()
}

function tokenizeQuery(value: string): string[] {
  const normalized = normalizeText(value)
  if (!normalized) return []
  const tokens = normalized.split(' ').filter(token => token.length >= 2 && !STOP_WORDS.has(token))
  return [...new Set(tokens)]
}

export function extractObjectiveGapTerms(inputs: readonly (string | undefined)[]): string[] {
  const tokens = new Set<string>()
  for (const input of inputs) {
    if (!input) continue
    for (const token of tokenizeQuery(input)) {
      tokens.add(token)
    }
  }
  return [...tokens]
}

export type ObjectiveGapSpec = {
  gapId: string
  objectiveId?: string
  terms: readonly string[]
}

export function matchesObjectiveGapRelevance(
  candidate: Pick<DiscoveryCandidate, 'lane' | 'title' | 'verifiedTitle' | 'snippet' | 'verifiedExcerpt' | 'url' | 'objectiveIds' | 'doi' | 'publisherFetchVerified'>,
  gapTerms: readonly string[],
): boolean {
  if (candidate.lane === 'existing_accepted' && candidate.objectiveIds && candidate.objectiveIds.length > 0) {
    return true
  }
  const normalizedGapTerms = extractObjectiveGapTerms(gapTerms)
  if (normalizedGapTerms.length === 0) return false

  let urlPathText: string
  try {
    urlPathText = decodeURIComponent(new URL(candidate.url).pathname)
  }
  catch {
    urlPathText = ''
  }

  // A6: For verified external candidates, judge relevance ONLY on publisher-derived
  // verified evidence (never unverified discovery snippets or query-generated titles).
  const isVerifiedExternal = candidate.publisherFetchVerified === true && candidate.lane !== 'existing_accepted'
  const textParts = isVerifiedExternal
    ? [
        candidate.verifiedTitle
          ?? (candidate.lane === 'shared_public_source' || candidate.lane === 'curated_oer_catalog' ? candidate.title : ''),
        candidate.verifiedExcerpt ?? '',
        urlPathText,
        candidate.doi ?? '',
      ]
    : [
        candidate.title,
        candidate.verifiedExcerpt ?? '',
        candidate.snippet,
        urlPathText,
        candidate.doi ?? '',
      ]

  const candidateTokens = new Set(tokenizeQuery(textParts.join(' ')))
  if (candidateTokens.size === 0) return false

  for (const term of normalizedGapTerms) {
    if (candidateTokens.has(term)) return true
  }
  return false
}

export function matchCoveredGapIds(
  candidate: Pick<DiscoveryCandidate, 'lane' | 'title' | 'verifiedTitle' | 'snippet' | 'verifiedExcerpt' | 'url' | 'objectiveIds' | 'doi' | 'publisherFetchVerified'>,
  gapSpecs: readonly ObjectiveGapSpec[],
): string[] {
  const matched: string[] = []
  for (const spec of gapSpecs) {
    if (
      candidate.lane === 'existing_accepted'
      && spec.objectiveId
      && candidate.objectiveIds?.includes(spec.objectiveId)
    ) {
      matched.push(spec.gapId)
      continue
    }
    if (spec.terms.length > 0 && matchesObjectiveGapRelevance(candidate, spec.terms)) {
      matched.push(spec.gapId)
    }
  }
  return matched
}

const MAX_DISCOVERY_URL_CHARS = 2_048

function isBlockedPrivateOrInternalHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (!host) return true
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.home.arpa')
  ) {
    return true
  }
  // Reject IPv6 literals (loopback ::1, ULA fc00::/7, link-local fe80::/10, IPv4-mapped, etc.)
  if (host.includes(':')) return true
  // Reject bare numeric/hex/octal IPv4 encodings
  if (/^(?:0x[0-9a-f]+|\d+)$/u.test(host)) return true
  // Check dotted IPv4 literals
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (ipv4Match) {
    const [a, b, c, d] = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4])]
    if (a > 255 || b > 255 || c > 255 || d > 255) return true
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a >= 224) return true
  }
  return !host.includes('.')
}

export function canonicalizeDiscoveryUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_DISCOVERY_URL_CHARS) {
    return null
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null
    }
    if (isBlockedPrivateOrInternalHost(parsed.hostname)) {
      return null
    }
    parsed.hash = ''
    parsed.pathname = normalizeRobotsOctets(parsed.pathname)
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/u, '')
    }
    const serialized = parsed.toString()
    return serialized.length <= MAX_DISCOVERY_URL_CHARS ? serialized : null
  }
  catch {
    return null
  }
}

/**
 * M4 / ADR-0011: Strict canonicalizer for shared cross-learner public cache rows.
 * Rejects any URL containing query strings (potential bearer/capability tokens),
 * auth info, fragments, or private/internal hosts.
 */
export function canonicalizeSharedPublicSourceUrl(rawUrl: string): string | null {
  const canonical = canonicalizeDiscoveryUrl(rawUrl)
  if (!canonical) return null
  try {
    const parsed = new URL(canonical)
    if (parsed.search !== '' || parsed.username || parsed.password) {
      return null
    }
    parsed.hash = ''
    parsed.search = ''
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/u, '')
    }
    const serialized = parsed.toString()
    return serialized.length <= MAX_DISCOVERY_URL_CHARS ? serialized : null
  }
  catch {
    return null
  }
}

/**
 * Derives the query-stripped canonical URL used to key canonical rights
 * withdrawal tombstones across learners (matching `phaseGSharedPublicSources`).
 */
export function deriveCanonicalRightsUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null
  const canonical = canonicalizeDiscoveryUrl(rawUrl)
  if (!canonical) return null
  try {
    const parsed = new URL(canonical)
    parsed.search = ''
    parsed.hash = ''
    return canonicalizeSharedPublicSourceUrl(parsed.toString())
  }
  catch {
    return null
  }
}

/**
 * Derives the normalized representation URL preserving normalized query
 * parameters (sorted by key/value). Used ONLY to compute an opaque SHA-256
 * representation digest for content/licence change detection; NEVER persisted
 * in shared records.
 */
export function deriveCanonicalRepresentationUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null
  const canonical = canonicalizeDiscoveryUrl(rawUrl)
  if (!canonical) return null
  try {
    const parsed = new URL(canonical)
    parsed.hash = ''
    const base = canonicalizeSharedPublicSourceUrl(`${parsed.origin}${parsed.pathname}`)
    if (!base) return null
    const entries = [...parsed.searchParams.entries()]
    if (entries.length === 0) return base
    entries.sort(([ka, va], [kb, vb]) => (ka < kb ? -1 : ka > kb ? 1 : va < vb ? -1 : va > vb ? 1 : 0))
    const normalizedSearch = new URLSearchParams(entries).toString()
    return normalizedSearch ? `${base}?${normalizedSearch}` : base
  }
  catch {
    return null
  }
}

function containsWholePhrase(paddedHaystack: string, needle: string): boolean {
  return needle.length > 0 && paddedHaystack.includes(` ${needle} `)
}

export function matchCuratedOerCatalog(
  query: string,
  options: {
    maxResults?: number
    subjectArea?: CuratedOerSubjectArea
    excludeUrls?: ReadonlySet<string>
  } = {},
): DiscoveryCandidate[] {
  const normalizedQuery = normalizeText(query)
  const queryTokens = tokenizeQuery(query)
  if (!normalizedQuery || queryTokens.length === 0) return []
  const paddedQuery = ` ${normalizedQuery} `

  const maxResults = Math.max(1, Math.min(12, Math.floor(options.maxResults ?? 5)))
  const excluded = new Set<string>()
  if (options.excludeUrls) {
    for (const url of options.excludeUrls) {
      const canonical = canonicalizeDiscoveryUrl(url)
      if (canonical) excluded.add(canonical)
    }
  }

  const scored: Array<{ entry: CuratedOerEntry, score: number }> = []
  for (const entry of CURATED_OER_CATALOG) {
    if (options.subjectArea && entry.subjectArea !== options.subjectArea) continue
    const canonical = canonicalizeDiscoveryUrl(entry.url)
    if (!canonical || excluded.has(canonical)) continue

    let score = 0
    const paddedTitle = ` ${normalizeText(entry.title)} `
    const paddedSummary = ` ${normalizeText(entry.summary)} `
    const normalizedTopics = entry.topics.map(normalizeText)
    const normalizedKeywords = entry.keywords.map(normalizeText)

    for (const topic of normalizedTopics) {
      if (containsWholePhrase(paddedQuery, topic)) {
        score += topic.includes(' ') ? 8 : 5
      }
      else {
        const topicTokens = topic.split(' ')
        const overlap = topicTokens.filter(token => queryTokens.includes(token)).length
        if (overlap > 0) score += overlap * 3
      }
    }

    for (const keyword of normalizedKeywords) {
      if (containsWholePhrase(paddedQuery, keyword)) {
        score += keyword.includes(' ') ? 4 : 2.5
      }
    }

    for (const token of queryTokens) {
      if (containsWholePhrase(paddedTitle, token)) score += 2
      else if (containsWholePhrase(paddedSummary, token)) score += 1
    }

    if (score > 0) {
      scored.push({ entry, score })
    }
  }

  scored.sort((a, b) => (b.score - a.score) || a.entry.id.localeCompare(b.entry.id))

  return scored.slice(0, maxResults).map(({ entry, score }) => ({
    id: entry.id,
    title: entry.title,
    url: entry.url,
    snippet: entry.summary,
    lane: 'curated_oer_catalog',
    provenanceTier: 'T1',
    rightsStatus: entry.rightsStatus,
    license: entry.license,
    licenseUrl: entry.licenseUrl,
    attribution: entry.attribution,
    publisher: entry.publisher,
    score,
    costMicroUsd: 0,
  }))
}

export type WaterfallStageExecutionResult = {
  status: 'ok' | 'skipped' | 'throttled' | 'denied' | 'unavailable' | 'error'
  candidates: DiscoveryCandidate[]
  costMicroUsd?: number
  reasonCode?: string
}

export type WaterfallStageExecutor = (context: {
  query: string
  gapTerms: readonly string[]
  remainingNeeded: number
  existingUrls: ReadonlySet<string>
  verifiedCandidates: readonly DiscoveryCandidate[]
}) => Promise<WaterfallStageExecutionResult> | WaterfallStageExecutionResult

export type DiscoveryWaterfallExecutors = Partial<
  Record<Exclude<DiscoveryWaterfallStage, 'exhausted_t2_fallback'>, WaterfallStageExecutor>
>

export type WaterfallStageTrace = {
  stage: DiscoveryWaterfallStage
  attempted: boolean
  status: 'ok' | 'skipped' | 'throttled' | 'denied' | 'unavailable' | 'error' | 'fallback_activated'
  addedCandidates: number
  verifiedCandidates: number
  rejectedUnverifiedCandidates: number
  costMicroUsd: number
  reasonCode?: string
}

export type DiscoveryWaterfallResult = {
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  coveredGapIds?: string[]
  stoppedAtStage: DiscoveryWaterfallStage
  candidates: DiscoveryCandidate[]
  totalCostMicroUsd: number
  traces: WaterfallStageTrace[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: LabelledT2FallbackNotice | null
}

export const PHASE_G_DISCOVERY_RUN_DEADLINE_MS = 45_000 as const
export const PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE = 2 as const
export const PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN = 12 as const

function isCandidateVerifiedForCoverage(candidate: DiscoveryCandidate): boolean {
  if (candidate.rightsStatus !== 'permitted') return false
  if (candidate.lane === 'existing_accepted' && candidate.provenanceTier === 'T0') {
    return true
  }
  if (candidate.publisherFetchVerified !== true) return false
  return true
}

function isFolderDocumentCandidate(candidate: DiscoveryCandidate): boolean {
  return candidate.lane === 'existing_accepted'
    && candidate.provenanceTier === 'T0'
    && candidate.sourceKind === 'folder_document'
}

export async function runDiscoveryWaterfall(
  input: {
    query: string
    gapTerms?: readonly string[]
    gapSpecs?: readonly ObjectiveGapSpec[]
    requireObjectiveGapRelevance?: boolean
    coverageThreshold?: number
    subjectArea?: CuratedOerSubjectArea
    verifyPublisherCandidate?: PublisherCoverageVerifier
    initialExcludeUrls?: readonly string[]
    initialExcludeRepresentationKeys?: readonly string[]
    maxPublisherFetchesPerStage?: number
    maxPublisherFetchAttempts?: number
    runDeadlineAt?: number
    nowMs?: () => number
  },
  executors: DiscoveryWaterfallExecutors = {},
): Promise<DiscoveryWaterfallResult> {
  // A6: When no material uncovered gaps exist (`coverageThreshold === 0`), stop immediately
  // without running external discovery stages or paid overflow.
  if (input.coverageThreshold === 0) {
    return {
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: true,
      coverageThreshold: 0,
      verifiedCoverageCount: 0,
      coveredGapIds: [],
      stoppedAtStage: 'existing_accepted',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
    }
  }

  const gapSpecs = input.gapSpecs && input.gapSpecs.length > 0 ? input.gapSpecs : undefined
  const coverageThreshold = gapSpecs
    ? Math.max(1, Math.min(12, gapSpecs.length))
    : Math.max(1, Math.min(12, Math.floor(input.coverageThreshold ?? 3)))
  const gapTerms = extractObjectiveGapTerms(
    input.gapTerms && input.gapTerms.length > 0 ? input.gapTerms : [input.query],
  )
  const enforceRelevance = input.requireObjectiveGapRelevance === true
  const maxStageFetches = input.maxPublisherFetchesPerStage !== undefined
    ? Math.max(1, Math.min(12, Math.floor(input.maxPublisherFetchesPerStage)))
    : PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE
  const maxRunFetches = input.maxPublisherFetchAttempts !== undefined
    ? Math.max(1, Math.min(24, Math.floor(input.maxPublisherFetchAttempts)))
    : PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN
  const getNowMs = input.nowMs ?? Date.now
  const isRunDeadlineExceeded = () => input.runDeadlineAt !== undefined && getNowMs() >= input.runDeadlineAt
  const seenUrls = new Set<string>()
  for (const rawUrl of input.initialExcludeUrls ?? []) {
    const canonical = canonicalizeDiscoveryUrl(rawUrl)
    if (canonical) seenUrls.add(canonical)
  }
  const seenRepresentationKeys = new Set<string>(input.initialExcludeRepresentationKeys ?? [])
  const seenAcceptedIds = new Set<string>()
  const seenContentHashes = new Set<string>()
  const seenDois = new Set<string>()
  const coveredGapIds = new Set<string>()
  const collected: DiscoveryCandidate[] = []
  const traces: WaterfallStageTrace[] = []
  let verifiedCoverageCount = 0
  let totalCostMicroUsd = 0
  let totalPublisherFetchAttempts = 0
  let sawTransientFreeError = false

  const activeGapTerms = (): readonly string[] => {
    if (!gapSpecs) return gapTerms
    const remaining = gapSpecs.filter(spec => !coveredGapIds.has(spec.gapId))
    if (remaining.length === 0) return gapTerms
    return extractObjectiveGapTerms(remaining.flatMap(spec => spec.terms))
  }

  const evaluateCandidateGapCoverage = (candidate: DiscoveryCandidate): { relevant: boolean, newlyCovered: string[] } => {
    if (gapSpecs) {
      const matchedGaps = matchCoveredGapIds(candidate, gapSpecs)
      const newlyCovered = matchedGaps.filter(gapId => !coveredGapIds.has(gapId))
      if (coveredGapIds.size < gapSpecs.length) {
        return {
          relevant: newlyCovered.length > 0,
          newlyCovered,
        }
      }
      // All distinct gaps are already covered, but additional verified sources are still
      // needed to reach coverageThreshold: require relevance to at least one gap or gapTerms.
      return {
        relevant: matchedGaps.length > 0 || !enforceRelevance || matchesObjectiveGapRelevance(candidate, gapTerms),
        newlyCovered: matchedGaps,
      }
    }
    if (enforceRelevance && !matchesObjectiveGapRelevance(candidate, gapTerms)) {
      return { relevant: false, newlyCovered: [] }
    }
    return { relevant: true, newlyCovered: [] }
  }

  const recordCandidateCoverage = (candidate: DiscoveryCandidate, newlyCovered: string[]): DiscoveryCandidate => {
    verifiedCoverageCount++
    if (gapSpecs) {
      for (const gapId of newlyCovered) {
        coveredGapIds.add(gapId)
      }
      return { ...candidate, coveredGapIds: newlyCovered }
    }
    return candidate
  }

  const isCoverageSatisfied = (): boolean =>
    verifiedCoverageCount >= coverageThreshold
    && (!gapSpecs || coveredGapIds.size >= Math.min(gapSpecs.length, coverageThreshold))

  const defaultOerExecutor: WaterfallStageExecutor = ({ query, remainingNeeded, existingUrls }) => ({
    status: 'ok',
    candidates: matchCuratedOerCatalog(query, {
      maxResults: remainingNeeded,
      subjectArea: input.subjectArea,
      excludeUrls: existingUrls,
    }),
    costMicroUsd: 0,
  })

  for (const stage of DISCOVERY_WATERFALL_STAGES) {
    if (stage === 'exhausted_t2_fallback') {
      const notice = createLabelledT2FallbackNotice('discovery_waterfall_exhausted')
      traces.push({
        stage,
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: stage,
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    if (stage !== 'existing_accepted' && isRunDeadlineExceeded()) {
      const notice = createLabelledT2FallbackNotice('run_deadline_exceeded')
      traces.push({
        stage: 'exhausted_t2_fallback',
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: 'exhausted_t2_fallback',
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    if (stage !== 'existing_accepted' && stage !== 'shared_public_source' && totalPublisherFetchAttempts >= maxRunFetches) {
      const notice = createLabelledT2FallbackNotice('publisher_fetch_budget_exhausted')
      traces.push({
        stage: 'exhausted_t2_fallback',
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: 'exhausted_t2_fallback',
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    // #482 / A2: A transient provider error or throttle on a free route may move
    // to another eligible free route, but must NEVER trigger paid overflow spend.
    if (stage === 'web_exa_lite' && sawTransientFreeError) {
      traces.push({
        stage,
        attempted: false,
        status: 'skipped',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: 'free_route_transient_error',
      })
      continue
    }

    const executor = executors[stage] ?? (stage === 'curated_oer_catalog' ? defaultOerExecutor : undefined)
    if (!executor) {
      traces.push({
        stage,
        attempted: false,
        status: 'skipped',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: 'stage_not_configured',
      })
      continue
    }

    const remainingNeeded = coverageThreshold - verifiedCoverageCount
    let stageResult: WaterfallStageExecutionResult
    try {
      stageResult = await executor({
        query: input.query,
        gapTerms: activeGapTerms(),
        remainingNeeded,
        existingUrls: seenUrls,
        verifiedCandidates: collected,
      })
    }
    catch {
      stageResult = {
        status: 'error',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'stage_execution_error',
      }
    }

    const stageCost = Number.isSafeInteger(stageResult.costMicroUsd) && (stageResult.costMicroUsd ?? 0) >= 0
      ? (stageResult.costMicroUsd ?? 0)
      : 0
    totalCostMicroUsd += stageCost

    let added = 0
    let verifiedAdded = 0
    let rejectedUnverified = 0
    let stagePublisherFetchAttempts = 0
    let deadlineExceededDuringStage = false
    let fatalDenialReason: string | undefined
    for (const candidate of stageResult.candidates) {
      if (isCoverageSatisfied()) break
      if (candidate.rightsStatus === 'prohibited') {
        rejectedUnverified++
        continue
      }

      const folderDoc = isFolderDocumentCandidate(candidate)
      const canonical = folderDoc ? candidate.url : canonicalizeDiscoveryUrl(candidate.url)
      if (!canonical) continue

      if (candidate.lane === 'existing_accepted') {
        if (candidate.provenanceTier !== 'T0' || !isCandidateVerifiedForCoverage(candidate)) {
          rejectedUnverified++
          continue
        }
        if (seenAcceptedIds.has(candidate.id)) continue
        const coverageEval = evaluateCandidateGapCoverage(candidate)
        if (!coverageEval.relevant) {
          rejectedUnverified++
          continue
        }
        const normalizedHash = candidate.verifiedContentHash?.trim().toLowerCase()
        const normalizedDoi = candidate.doi?.trim().toLowerCase()
        if ((normalizedHash && seenContentHashes.has(normalizedHash)) || (normalizedDoi && seenDois.has(normalizedDoi))) {
          rejectedUnverified++
          continue
        }
        seenAcceptedIds.add(candidate.id)
        if (normalizedHash) seenContentHashes.add(normalizedHash)
        if (normalizedDoi) seenDois.add(normalizedDoi)
        if (!folderDoc) {
          if (candidate.representationKey) {
            seenRepresentationKeys.add(candidate.representationKey)
          }
          const parsed = new URL(canonical)
          if (!candidate.representationKey && (parsed.pathname !== '/' || parsed.search !== '')) {
            seenUrls.add(canonical)
          }
        }
        collected.push(recordCandidateCoverage({ ...candidate, url: canonical }, coverageEval.newlyCovered))
        added++
        verifiedAdded++
        continue
      }

      if (seenUrls.has(canonical) || (candidate.representationKey && seenRepresentationKeys.has(candidate.representationKey))) continue
      const candidateDoi = candidate.doi?.trim().toLowerCase()
      if (candidateDoi && seenDois.has(candidateDoi)) {
        rejectedUnverified++
        continue
      }

      let resolvedCandidate: DiscoveryCandidate = { ...candidate, url: canonical }
      let newlyCoveredForCandidate: string[]
      if (!isCandidateVerifiedForCoverage(resolvedCandidate)) {
        if (!input.verifyPublisherCandidate) {
          rejectedUnverified++
          continue
        }
        if (isRunDeadlineExceeded()) {
          deadlineExceededDuringStage = true
          break
        }
        if (stagePublisherFetchAttempts >= maxStageFetches || totalPublisherFetchAttempts >= maxRunFetches) {
          break
        }
        stagePublisherFetchAttempts++
        totalPublisherFetchAttempts++
        let verification: VerifiedPublisherCoverage
        try {
          verification = await input.verifyPublisherCandidate(resolvedCandidate)
        }
        catch {
          verification = { verified: false, reasonCode: 'safe_fetch_error', retryable: true }
        }
        if (!verification.verified || verification.rightsStatus === 'prohibited') {
          rejectedUnverified++
          if (!verification.verified && verification.fatalDenial === true) {
            fatalDenialReason = verification.reasonCode
            break
          }
          if (!verification.verified && verification.reasonCode === 'run_deadline_exceeded') {
            deadlineExceededDuringStage = true
            break
          }
          if (
            stage !== 'web_exa_lite'
            && !verification.verified
            && (verification.retryable === true
              || verification.reasonCode === 'deadline_exceeded'
              || verification.reasonCode === 'network_failure'
              || verification.reasonCode === 'dns_resolution_failed'
              || verification.reasonCode === 'robots_unavailable'
              || verification.reasonCode === 'safe_fetch_error'
              || verification.reasonCode === 'provider_cooldown_active'
              || verification.reasonCode === 'provider_rate_limited'
              || verification.reasonCode === 'provider_concurrency_limit_reached')
          ) {
            sawTransientFreeError = true
          }
          continue
        }
        if (verification.rightsStatus !== 'permitted') {
          rejectedUnverified++
          continue
        }
        const verifiedUrl = canonicalizeDiscoveryUrl(verification.finalUrl)
        const verifiedRepresentationKey = verification.representationKey
        const normalizedContentHash = verification.contentHash.trim().toLowerCase()
        if (
          !verifiedUrl
          || seenUrls.has(verifiedUrl)
          || (verifiedRepresentationKey && seenRepresentationKeys.has(verifiedRepresentationKey))
          || !normalizedContentHash
          || seenContentHashes.has(normalizedContentHash)
        ) {
          rejectedUnverified++
          continue
        }
        const publisherTitle = verification.title?.trim()
        const candidateWithVerification: DiscoveryCandidate = {
          ...resolvedCandidate,
          url: verifiedUrl,
          ...(verifiedRepresentationKey ? { representationKey: verifiedRepresentationKey } : {}),
          ...(publisherTitle ? { title: publisherTitle, verifiedTitle: publisherTitle } : {}),
          ...(verification.publicLocator ? { publicLocator: verification.publicLocator } : {}),
          ...(verification.license ? { license: verification.license } : {}),
          ...(verification.licenseUrl ? { licenseUrl: verification.licenseUrl } : {}),
          rightsStatus: verification.rightsStatus,
          rightsRevision: verification.rightsRevision,
          grants: verification.grants,
          publisherFetchVerified: true,
          verifiedContentHash: verification.contentHash,
          verifiedContentType: verification.contentType,
          ...(verification.excerpt ? { verifiedExcerpt: verification.excerpt } : {}),
          ...(verification.rightsProvenance ? { verifiedRightsProvenance: verification.rightsProvenance } : {}),
          ...(verification.citationUrls && verification.citationUrls.length > 0 ? { citationUrls: verification.citationUrls } : {}),
        }
        const coverageEval = evaluateCandidateGapCoverage(candidateWithVerification)
        if (!coverageEval.relevant) {
          rejectedUnverified++
          continue
        }
        newlyCoveredForCandidate = coverageEval.newlyCovered
        seenUrls.add(canonical)
        seenUrls.add(verifiedUrl)
        if (verifiedRepresentationKey) seenRepresentationKeys.add(verifiedRepresentationKey)
        seenContentHashes.add(normalizedContentHash)
        if (candidateDoi) seenDois.add(candidateDoi)
        resolvedCandidate = candidateWithVerification
      }
      else {
        const coverageEval = evaluateCandidateGapCoverage(resolvedCandidate)
        if (!coverageEval.relevant) {
          rejectedUnverified++
          continue
        }
        newlyCoveredForCandidate = coverageEval.newlyCovered
        const preVerifiedHash = resolvedCandidate.verifiedContentHash?.trim().toLowerCase()
        if (preVerifiedHash && seenContentHashes.has(preVerifiedHash)) {
          rejectedUnverified++
          continue
        }
        seenUrls.add(canonical)
        if (resolvedCandidate.representationKey) seenRepresentationKeys.add(resolvedCandidate.representationKey)
        if (preVerifiedHash) seenContentHashes.add(preVerifiedHash)
        if (candidateDoi) seenDois.add(candidateDoi)
      }

      collected.push(recordCandidateCoverage(resolvedCandidate, newlyCoveredForCandidate))
      added++
      verifiedAdded++
    }

    traces.push({
      stage,
      attempted: true,
      status: fatalDenialReason ? 'denied' : stageResult.status,
      addedCandidates: added,
      verifiedCandidates: verifiedAdded,
      rejectedUnverifiedCandidates: rejectedUnverified,
      costMicroUsd: stageCost,
      ...((fatalDenialReason ?? stageResult.reasonCode) ? { reasonCode: fatalDenialReason ?? stageResult.reasonCode } : {}),
    })

    if (fatalDenialReason) {
      const notice = createLabelledT2FallbackNotice(fatalDenialReason)
      traces.push({
        stage: 'exhausted_t2_fallback',
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: 'exhausted_t2_fallback',
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    if (deadlineExceededDuringStage && verifiedCoverageCount < coverageThreshold) {
      const notice = createLabelledT2FallbackNotice('run_deadline_exceeded')
      traces.push({
        stage: 'exhausted_t2_fallback',
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: 'exhausted_t2_fallback',
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    // #482: Privacy, assessment, ledger, or unresolved accounting denials
    // halt escalation immediately and return labelled T2 fallback.
    if (stageResult.status === 'denied') {
      const notice = createLabelledT2FallbackNotice(stageResult.reasonCode ?? 'discovery_denied')
      traces.push({
        stage: 'exhausted_t2_fallback',
        attempted: true,
        status: 'fallback_activated',
        addedCandidates: 0,
        verifiedCandidates: 0,
        rejectedUnverifiedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: 'exhausted_t2_fallback',
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    // A2: Transient free-provider errors, unavailability, OR rate/cooldown/concurrency
    // throttles suppress paid Exa overflow; unconfigured optional stages (`skipped`) do not.
    if (
      stage !== 'web_exa_lite'
      && (stageResult.status === 'error' || stageResult.status === 'unavailable' || stageResult.status === 'throttled')
    ) {
      sawTransientFreeError = true
    }

    if (isCoverageSatisfied()) {
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: true,
        coverageThreshold,
        verifiedCoverageCount,
        ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
        stoppedAtStage: stage,
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: false,
        t2FallbackNotice: null,
      }
    }
  }

  const notice = createLabelledT2FallbackNotice('discovery_waterfall_exhausted')
  return {
    policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
    coverageMet: false,
    coverageThreshold,
    verifiedCoverageCount,
    ...(gapSpecs ? { coveredGapIds: [...coveredGapIds] } : {}),
    stoppedAtStage: 'exhausted_t2_fallback',
    candidates: collected,
    totalCostMicroUsd,
    traces,
    allowLabelledT2Teaching: true,
    t2FallbackNotice: notice,
  }
}
