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
  if (input.tier === 'T2') {
    if (input.awardsMastery === true || input.countsAsEvidence === true || t0OnlyKindSet.has(input.useKind)) {
      return {
        ok: false,
        code: 't0_required_for_mastery',
        reason: 'T2 model knowledge cannot satisfy assessments, answer keys, rubrics, or mastery decisions',
        policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      }
    }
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

/**
 * ADR-0011 deterministic ordered discovery waterfall stages.
 * Execution stops as soon as the coverage threshold is met.
 */
export const DISCOVERY_WATERFALL_STAGES = Object.freeze([
  'existing_accepted',
  'curated_oer_catalog',
  'open_database_wikimedia',
  'open_database_crossref',
  'web_exa_lite',
  'exhausted_t2_fallback',
] as const)

export type DiscoveryWaterfallStage = typeof DISCOVERY_WATERFALL_STAGES[number]

export type DiscoveryRightsStatus = 'permitted' | 'unknown' | 'prohibited'

export type DiscoveryCandidate = {
  id: string
  title: string
  url: string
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
}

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
    id: 'oer-pro-git-book',
    title: 'Pro Git (2nd Edition)',
    publisher: 'Pro Git',
    url: 'https://git-scm.com/book/en/v2',
    license: 'CC-BY-NC-SA-3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
    attribution: 'Scott Chacon and Ben Straub, Pro Git (CC BY-NC-SA 3.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['git', 'version control', 'branching', 'merging', 'rebasing', 'git internals', 'distributed vcs'],
    keywords: ['commit', 'branch', 'rebase', 'merge', 'cherry-pick', 'worktree', 'reflog', 'stash', 'repository'],
    summary: 'Comprehensive open book on Git version control, branching models, rebasing, conflict resolution, and Git internals.',
  },
  {
    id: 'oer-cs50-intro-cs',
    title: 'CS50x: Introduction to Computer Science',
    publisher: 'CS50 (Harvard OpenCourseWare)',
    url: 'https://cs50.harvard.edu/x/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'David J. Malan and CS50 Staff, Harvard University (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['computer science', 'algorithms', 'data structures', 'sql', 'python', 'c programming', 'memory'],
    keywords: ['pointers', 'hash table', 'linked list', 'sorting', 'searching', 'recursion', 'sqlite', 'relational database'],
    summary: 'Foundational open CS course covering algorithms, memory, data structures, Python, SQL, and web fundamentals.',
  },
  {
    id: 'oer-mit-ocw-6-006-algorithms',
    title: 'MIT 6.006 Introduction to Algorithms',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'MIT OpenCourseWare 6.006 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['algorithms', 'data structures', 'dynamic programming', 'graph algorithms', 'shortest paths', 'asymptotic complexity'],
    keywords: ['big o', 'bfs', 'dfs', 'dijkstra', 'binary search tree', 'heap', 'hashing', 'memoization', 'complexity'],
    summary: 'MIT OpenCourseWare notes and problem sets covering data structures, hashing, trees, graphs, shortest paths, and dynamic programming.',
  },
  {
    id: 'oer-mit-ocw-6-830-databases-sql',
    title: 'MIT 6.830 Database Systems (SQL & Relational Model)',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/6-830-database-systems-fall-2010/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'Sam Madden, MIT OpenCourseWare 6.830 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'cs_js_sql_git',
    topics: ['sql', 'relational databases', 'database indexing', 'query optimization', 'transactions', 'acid', 'joins'],
    keywords: ['select', 'join', 'group by', 'b-tree', 'normalization', 'isolation', 'mvcc', 'concurrency', 'schema'],
    summary: 'Open database systems lectures covering relational algebra, SQL queries, B-tree indexes, query plans, and ACID transactions.',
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
    id: 'oer-mit-ocw-18-06-linear-algebra',
    title: 'MIT 18.06 Linear Algebra',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'Gilbert Strang, MIT OpenCourseWare 18.06 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['linear algebra', 'eigenvalues', 'eigenvectors', 'matrix factorization', 'singular value decomposition', 'vector spaces'],
    keywords: ['matrices', 'orthogonality', 'determinant', 'svd', 'nullspace', 'column space', 'least squares', 'gaussian elimination', 'rank'],
    summary: 'Gilbert Strang linear algebra course covering systems of linear equations, vector spaces, orthogonality, determinants, eigenvalues, and SVD.',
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
    id: 'oer-openstax-calculus-1',
    title: 'OpenStax Calculus Volume 1',
    publisher: 'OpenStax',
    url: 'https://openstax.org/details/books/calculus-volume-1',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'Gilbert Strang and Edwin Herman, OpenStax (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['calculus', 'limits', 'derivatives', 'integrals', 'optimization', 'fundamental theorem of calculus'],
    keywords: ['differentiation', 'chain rule', 'integration', 'continuity', 'rates of change', 'antiderivative', 'riemann sum'],
    summary: 'Open calculus textbook covering limits, continuity, differentiation rules, optimization, and definite and indefinite integration.',
  },
  {
    id: 'oer-mit-ocw-6-041-probability',
    title: 'MIT 6.041 Probabilistic Systems Analysis and Applied Probability',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/6-041-probabilistic-systems-analysis-and-applied-probability-fall-2010/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'John Tsitsiklis, MIT OpenCourseWare 6.041 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'math_linear_algebra_stats',
    topics: ['probability', 'bayesian inference', 'random variables', 'markov chains', 'expectation', 'limit theorems'],
    keywords: ['conditional probability', 'bayes rule', 'poisson', 'gaussian', 'law of large numbers', 'stochastic'],
    summary: 'Open MIT course on probability axioms, conditional probability, random variables, Bayesian inference, limit theorems, and Markov chains.',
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
    id: 'oer-mit-ocw-14-01-microeconomics',
    title: 'MIT 14.01 Principles of Microeconomics',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/14-01-principles-of-microeconomics-fall-2018/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'Jonathan Gruber, MIT OpenCourseWare 14.01 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'economics',
    topics: ['microeconomics', 'consumer choice', 'producer theory', 'monopoly', 'game theory', 'welfare economics'],
    keywords: ['utility', 'indifference curves', 'marginal cost', 'nash equilibrium', 'deadweight loss', 'market failure', 'public goods'],
    summary: 'MIT OpenCourseWare microeconomics covering consumer utility, firm production, competitive equilibrium, monopoly, externalities, and game theory.',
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
    id: 'oer-openlearn-writing-reports',
    title: 'OpenLearn: Technical and Scientific Report Writing',
    publisher: 'OpenLearn (The Open University)',
    url: 'https://www.open.edu/openlearn/science-maths-technology/computing-ict/technical-report-writing',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'The Open University, OpenLearn (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'technical_writing',
    topics: ['technical writing', 'report writing', 'executive summary', 'structured communication', 'scientific writing'],
    keywords: ['abstract', 'methodology', 'diagrams', 'tables', 'reader comprehension', 'documentation'],
    summary: 'OpenLearn module on structuring technical reports, abstracts, evidence presentation, and clear engineering communication.',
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
    id: 'oer-mit-ocw-7-016-biology',
    title: 'MIT 7.016 Introductory Biology',
    publisher: 'MIT OpenCourseWare',
    url: 'https://ocw.mit.edu/courses/7-016-introductory-biology-fall-2018/',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'Barbara Imperiali and Adam Martin, MIT OpenCourseWare 7.016 (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'biology_systems',
    topics: ['molecular biology', 'biochemistry', 'gene regulation', 'cell signaling', 'immunology', 'neurobiology'],
    keywords: ['transcription', 'translation', 'crispr', 'mutations', 'proteins', 'pathways', 'feedback loops'],
    summary: 'MIT OpenCourseWare introductory biology covering biochemistry, genetics, molecular mechanisms, cell signaling, and systems regulation.',
  },
  {
    id: 'oer-openlearn-systems-thinking',
    title: 'OpenLearn: Mastering Systems Thinking in Practice',
    publisher: 'OpenLearn (The Open University)',
    url: 'https://www.open.edu/openlearn/science-maths-technology/mastering-systems-thinking-practice',
    license: 'CC-BY-NC-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    attribution: 'The Open University, OpenLearn (CC BY-NC-SA 4.0)',
    rightsStatus: 'permitted',
    subjectArea: 'biology_systems',
    topics: ['systems thinking', 'feedback loops', 'complex systems', 'emergence', 'homeostasis', 'system dynamics'],
    keywords: ['stocks', 'flows', 'reinforcing loop', 'balancing loop', 'boundaries', 'resilience', 'adaptation', 'causal loop'],
    summary: 'OpenLearn course on systems boundaries, reinforcing and balancing feedback loops, emergence, and complex adaptive systems.',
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

export function canonicalizeDiscoveryUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null
    }
    parsed.hash = ''
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/u, '')
    }
    return parsed.toString()
  }
  catch {
    return null
  }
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
    const normalizedTitle = normalizeText(entry.title)
    const normalizedSummary = normalizeText(entry.summary)
    const normalizedTopics = entry.topics.map(normalizeText)
    const normalizedKeywords = entry.keywords.map(normalizeText)

    for (const topic of normalizedTopics) {
      if (normalizedQuery.includes(topic)) {
        score += topic.includes(' ') ? 8 : 5
      }
      else {
        const topicTokens = topic.split(' ')
        const overlap = topicTokens.filter(token => queryTokens.includes(token)).length
        if (overlap > 0) score += overlap * 3
      }
    }

    for (const keyword of normalizedKeywords) {
      if (normalizedQuery.includes(keyword)) {
        score += keyword.includes(' ') ? 4 : 2.5
      }
    }

    for (const token of queryTokens) {
      if (normalizedTitle.includes(token)) score += 2
      else if (normalizedSummary.includes(token)) score += 1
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
  status: 'ok' | 'skipped' | 'denied' | 'unavailable' | 'error'
  candidates: DiscoveryCandidate[]
  costMicroUsd?: number
  reasonCode?: string
}

export type WaterfallStageExecutor = (context: {
  query: string
  remainingNeeded: number
  existingUrls: ReadonlySet<string>
}) => Promise<WaterfallStageExecutionResult> | WaterfallStageExecutionResult

export type DiscoveryWaterfallExecutors = Partial<
  Record<Exclude<DiscoveryWaterfallStage, 'exhausted_t2_fallback'>, WaterfallStageExecutor>
>

export type WaterfallStageTrace = {
  stage: DiscoveryWaterfallStage
  attempted: boolean
  status: 'ok' | 'skipped' | 'denied' | 'unavailable' | 'error' | 'fallback_activated'
  addedCandidates: number
  costMicroUsd: number
  reasonCode?: string
}

export type DiscoveryWaterfallResult = {
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  stoppedAtStage: DiscoveryWaterfallStage
  candidates: DiscoveryCandidate[]
  totalCostMicroUsd: number
  traces: WaterfallStageTrace[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: LabelledT2FallbackNotice | null
}

/**
 * Runs the ADR-0011 ordered discovery waterfall deterministically and stops as
 * soon as `coverageThreshold` distinct valid candidates are collected.
 * Never logs or persists raw query strings in traces.
 */
export async function runDiscoveryWaterfall(
  input: {
    query: string
    coverageThreshold?: number
    subjectArea?: CuratedOerSubjectArea
  },
  executors: DiscoveryWaterfallExecutors = {},
): Promise<DiscoveryWaterfallResult> {
  const coverageThreshold = Math.max(1, Math.min(12, Math.floor(input.coverageThreshold ?? 3)))
  const seenUrls = new Set<string>()
  const collected: DiscoveryCandidate[] = []
  const traces: WaterfallStageTrace[] = []
  let totalCostMicroUsd = 0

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
        costMicroUsd: 0,
        reasonCode: notice.reason,
      })
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: false,
        coverageThreshold,
        stoppedAtStage: stage,
        candidates: collected,
        totalCostMicroUsd,
        traces,
        allowLabelledT2Teaching: true,
        t2FallbackNotice: notice,
      }
    }

    const executor = executors[stage] ?? (stage === 'curated_oer_catalog' ? defaultOerExecutor : undefined)
    if (!executor) {
      traces.push({
        stage,
        attempted: false,
        status: 'skipped',
        addedCandidates: 0,
        costMicroUsd: 0,
        reasonCode: 'stage_not_configured',
      })
      continue
    }

    const remainingNeeded = coverageThreshold - collected.length
    let stageResult: WaterfallStageExecutionResult
    try {
      stageResult = await executor({
        query: input.query,
        remainingNeeded,
        existingUrls: seenUrls,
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
    for (const candidate of stageResult.candidates) {
      if (candidate.rightsStatus === 'prohibited') continue
      const canonical = canonicalizeDiscoveryUrl(candidate.url)
      if (!canonical || seenUrls.has(canonical)) continue
      seenUrls.add(canonical)
      collected.push({ ...candidate, url: canonical })
      added++
    }

    traces.push({
      stage,
      attempted: true,
      status: stageResult.status,
      addedCandidates: added,
      costMicroUsd: stageCost,
      ...(stageResult.reasonCode ? { reasonCode: stageResult.reasonCode } : {}),
    })

    if (collected.length >= coverageThreshold) {
      return {
        policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
        coverageMet: true,
        coverageThreshold,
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
    stoppedAtStage: 'exhausted_t2_fallback',
    candidates: collected,
    totalCostMicroUsd,
    traces,
    allowLabelledT2Teaching: true,
    t2FallbackNotice: notice,
  }
}
