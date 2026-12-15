import {
  BUDDS_HARNESS_LANES,
  type BuddsHarnessLane,
} from '~~/shared/learn-m3-harness-mcp'
import {
  M3_BILLING_PLAN_CATALOG,
  M3_BILLING_PLAN_TIERS,
  MAX_PORTFOLIO_SUBJECTS,
  getM3BillingPlanPriceCents,
  type M3BillingInterval,
  type M3BillingPlanDefinition,
  type M3BillingPlanTier,
} from '~~/shared/learn-m3-billing'
import {
  FLAGSHIP_STARTER_TRACKS,
  assertStarterTrackStandard20Clean,
  listPublicStarterTrackPreviews,
  scanStarterTrackStandard20,
  type FlagshipStarterTrackSlug,
  type PublicStarterTrackPreview,
  type StarterTrackDiscipline,
  type StarterTrackLicenseId,
} from '~~/shared/learn-m3-starter-tracks'

/**
 * Pure M3-C Personal University Prospectus view-model, catalog binder,
 * static Learn Standard #20-disjoint syllabus specimen definitions, and
 * route/copy guardrails.
 *
 * Governing invariants:
 * - Single source of truth for the 10 commercially-cleared flagship tracks
 *   (`shared/learn-m3-starter-tracks.ts`, CC-BY-4.0 / Public-Domain ONLY).
 * - Single source of truth for 3-tier pricing (`M3_BILLING_PLAN_CATALOG` &
 *   `MAX_PORTFOLIO_SUBJECTS = 64` in `shared/learn-m3-billing.ts`).
 * - Owner Option 1 scope truthfulness: zero Void Lab / `sandbox.budds.app`
 *   / Tier 3 sandbox mentions anywhere.
 * - Astra Audit #2 + Learn Standard #20: all interactive specimen content is
 *   strictly static, non-scoring, and structurally disjoint from scored
 *   assessment items, private rubrics, answer keys, and delayed checks.
 */

export const MAX_PROSPECTUS_TOPIC_LENGTH = 160 as const
export const PROSPECTUS_MAX_TOPIC_LENGTH = MAX_PROSPECTUS_TOPIC_LENGTH

export type ProspectusWithdrawalAuthorityStatus = 'pending' | 'resolved' | 'unavailable'
export type ProspectusLearnAccessState = 'guest' | 'checking' | 'allowed' | 'denied'

export const PROSPECTUS_AUTHORITY_PENDING_NOTICE = 'Verifying OER source availability…' as const
export const PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE = 'Source availability verification is temporarily unavailable. Track excerpts and enrollment are paused.' as const
export const PROSPECTUS_ACCESS_DENIED_NOTICE = 'Personal University enrollment is not enabled for this account yet.' as const

export const PROSPECTUS_CADENCE_PRESETS = Object.freeze([
  '45m',
  '25m',
  '15m',
] as const)
export type ProspectusCadencePreset = typeof PROSPECTUS_CADENCE_PRESETS[number]

export interface ProspectusCadenceOption {
  readonly id: ProspectusCadencePreset
  readonly label: string
  readonly summaryNote: string
}

export const PROSPECTUS_CADENCE_OPTIONS: readonly ProspectusCadenceOption[] = Object.freeze([
  Object.freeze({
    id: '45m',
    label: 'Full 45m',
    summaryNote: 'Full 45m: 2 source-grounded passages, guided derivation, and 1 unassisted transfer prompt.',
  }),
  Object.freeze({
    id: '25m',
    label: 'Standard 25m',
    summaryNote: 'Standard 25m: 1 source-grounded check plus 1 unassisted transfer prompt.',
  }),
  Object.freeze({
    id: '15m',
    label: '15m Minimum Day',
    summaryNote: '15m Minimum Day: 1 retrieval refresh and 1 concise recall check to keep momentum without overload.',
  }),
])

export const PROSPECTUS_MASTERY_LADDER_RUNGS = Object.freeze([
  Object.freeze({ id: 'guided', label: 'Guided', activeInSpecimen: true }),
  Object.freeze({ id: 'independent', label: 'Independent', activeInSpecimen: true }),
  Object.freeze({ id: '7d', label: '7d', activeInSpecimen: false }),
  Object.freeze({ id: '14d', label: '14d', activeInSpecimen: false }),
  Object.freeze({ id: '30d', label: '30d Retained', activeInSpecimen: false }),
] as const)

export interface ProspectusHintStep {
  readonly levelCode: 'H1' | 'H2' | 'H3' | 'H4'
  readonly buttonLabel: string
  readonly stepHeading: string
  readonly guidanceText: string
}

export interface ProspectusTrackSpecimen {
  readonly trackSlug: FlagshipStarterTrackSlug
  readonly passageReference: string
  readonly passageExcerpt: string
  readonly provenanceDisclosure: string
  readonly disjointFromScoredAssessments: true
  readonly awardsMastery: false
  readonly hintSteps: readonly [
    ProspectusHintStep,
    ProspectusHintStep,
    ProspectusHintStep,
    ProspectusHintStep,
  ]
}

export interface ProspectusModalityItem {
  readonly id: 'evidence-vault' | 'socratic-tutor' | 'audio-overviews' | 'retrieval-checks'
  readonly eyebrow: string
  readonly title: string
  readonly description: string
}

export interface ProspectusHarnessLaneCard {
  readonly lane: BuddsHarnessLane
  readonly indexLabel: string
  readonly availabilityTag: string
  readonly title: string
  readonly description: string
  readonly technicalNote: string
}

export interface ProspectusFaqItem {
  readonly id: string
  readonly question: string
  readonly answer: string
  readonly defaultOpen: boolean
}

export interface ProspectusTrackCardView {
  readonly preview: PublicStarterTrackPreview
  readonly catalogNumber: string
  readonly disciplineLabel: string
  readonly cadenceLabel: string
  readonly sourceSummaryLine: string
  readonly compactSourceLine: string
  readonly uniqueLicenseIds: readonly StarterTrackLicenseId[]
  readonly licenseSummaryLine: string
  readonly totalObjectives: number
  readonly verificationBadgeLabel: string
  readonly specimen: ProspectusTrackSpecimen | null
}

export interface ProspectusPricingTierView {
  readonly plan: M3BillingPlanDefinition
  readonly recommended: boolean
  readonly priceDisplay: string
  readonly periodDisplay: string
  readonly billingNote: string
  readonly annualSavingsDollars: number
  readonly effectiveMonthlyDollars: string | null
  readonly guestCtaLabel: string
  readonly signedInCtaLabel: string
  readonly isCurrentFreeDefault: boolean
}

export interface ProspectusRouteTarget {
  readonly path: '/login' | '/app' | '/app/learn/create' | '/app/learn' | '/app/learn/today'
  readonly query?: Readonly<Record<string, string>>
}

// ============================================================================
// Shared Warm Focus Tailwind Primitives (0 design-ratchet violations)
// ============================================================================

export const PROSPECTUS_FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

export const PROSPECTUS_BTN_PRIMARY = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4.5 py-2.5 text-center text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transition-none ${PROSPECTUS_FOCUS_RING}`

export const PROSPECTUS_BTN_OUTLINE = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl border border-input bg-transparent px-4 py-2 text-center text-sm font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:border-dashed disabled:bg-secondary disabled:opacity-75 motion-reduce:transition-none ${PROSPECTUS_FOCUS_RING}`

export const PROSPECTUS_BTN_GHOST = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transition-none ${PROSPECTUS_FOCUS_RING}`

export const PROSPECTUS_CITE_PILL = 'inline-flex items-center justify-center rounded-lg bg-primary px-2 py-0.5 font-inter text-xs font-semibold text-primary-foreground'

export const PROSPECTUS_TAG_CHIP = 'inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground break-words'

// ============================================================================
// Static Editorial Copy (Option 1 + Commercial OER + Standard #20 Clean)
// ============================================================================

export const PROSPECTUS_MODALITIES: readonly ProspectusModalityItem[] = Object.freeze([
  Object.freeze({
    id: 'evidence-vault',
    eyebrow: 'Verified inputs',
    title: 'Folders & OER Evidence Vault',
    description: 'CC BY 4.0 and Public Domain texts from PALNI Press, BCcampus, Systems Approach, web.dev, and Open Logic Project alongside your own PDFs—every claim tagged T0, T1, or T2.',
  }),
  Object.freeze({
    id: 'socratic-tutor',
    eyebrow: 'Anti-sycophancy coaching',
    title: 'Grounded Socratic Tutor',
    description: 'Progressive H1–H4 hints, unassisted transfer checks, a persistent Misconception Register, and FSRS-7 7d → 14d → 30d mastery.',
  }),
  Object.freeze({
    id: 'audio-overviews',
    eyebrow: 'Commute & oral defense',
    title: 'Audio Overviews & Interjections',
    description: 'Two-host lectures anchored to your capability map with live voice interjections, spoken teach-back, and portfolio defense.',
  }),
  Object.freeze({
    id: 'retrieval-checks',
    eyebrow: 'Retrieval & practice',
    title: 'Flashcards, Quizzes & Checks',
    description: '5-minute maintenance cards, typed retrieval checks, and source-linked practice anchored to the exact same canonical Concept IDs.',
  }),
])

const LANE_COPY_MAP: Readonly<Record<BuddsHarnessLane, Omit<ProspectusHarnessLaneCard, 'lane'>>> = Object.freeze({
  web_open_weight: Object.freeze({
    indexLabel: 'Lane 1 · Open-Weight Default',
    availabilityTag: 'Included in Explorer, Pro & Studio',
    title: 'Open-Weight Default',
    description: 'Start learning immediately with zero API keys or desktop installs. Fast open-weight models handle tutoring, hints, diagrams, and cards.',
    technicalNote: '$0 setup · Ready instantly · Budds Web & Mobile',
  }),
  budds_bridge: Object.freeze({
    indexLabel: 'Lane 2 · Local Companion & ACP Bridge',
    availabilityTag: 'Harness Pro & Studio',
    title: 'Local Companion & ACP Bridge',
    description: 'Keep Budds’ calm Warm Focus study desk while inference runs through your locally authenticated CLIs or Ollama—plus real local test runners.',
    technicalNote: 'npx budds-bridge · MIT open source · macOS, Linux, Windows + live Convex sync',
  }),
  remote_mcp: Object.freeze({
    indexLabel: 'Lane 3 · Remote MCP',
    availabilityTag: 'Harness Pro & Studio',
    title: 'Remote MCP at mcp.budds.app',
    description: 'Connect Budds directly inside ChatGPT or Claude web and mobile via official OAuth MCP—no terminal required and no copy-pasting state files.',
    technicalNote: 'OAuth connect · Zero install · ChatGPT & Claude web/mobile apps',
  }),
  byok_openrouter: Object.freeze({
    indexLabel: 'Lane 4 · BYOK / OpenRouter OAuth PKCE',
    availabilityTag: 'Harness Pro & Studio',
    title: 'BYOK / OpenRouter OAuth PKCE',
    description: 'Bring your own OpenRouter wallet or AES-GCM encrypted direct provider key inside Budds’ distraction-free Session Void on any device.',
    technicalNote: '1-click OpenRouter PKCE or encrypted keys · Budds Web & Mobile Void',
  }),
})

export const PROSPECTUS_HARNESS_LANES: readonly ProspectusHarnessLaneCard[] = Object.freeze(
  BUDDS_HARNESS_LANES.map(lane => Object.freeze({
    lane,
    ...LANE_COPY_MAP[lane],
  })),
)

export const PROSPECTUS_AUTHORITY_STATEMENT = 'Regardless of which AI lane drafts explanations, Convex remains the sole server authority for evidence acceptance, T0/T1/T2 provenance, independent verification, 7d/14d/30d mastery transitions, schedules, and Academic Transcripts.'

export const PROSPECTUS_FAQ_ITEMS: readonly ProspectusFaqItem[] = Object.freeze([
  Object.freeze({
    id: 'why-not-raw-chat',
    question: 'Why not just study inside ChatGPT or Claude directly?',
    answer: 'General chat threads optimize for helpful answers right now, which makes it easy to feel fluent without retaining anything a week later. Budds keeps your ChatGPT or Claude subscription via Remote MCP or Local Companion while enforcing verified T0/T1/T2 evidence, fading H1–H4 hints, unassisted transfer checks, and 7d/14d/30d delayed retention.',
    defaultOpen: true,
  }),
  Object.freeze({
    id: 'byok-passthrough',
    question: 'How does Harness Pro stay at $10/month without token markups?',
    answer: 'Default sessions run on fast open-weight models through our Cloudflare AI Gateway, and BYO-AI learners run inference on their own ChatGPT, Claude, local CLI/Ollama, or OpenRouter setups at $0 Budds LLM cost. You pay for scheduling, retention verification, connectors, and transcripts—not marked-up API tokens.',
    defaultOpen: false,
  }),
  Object.freeze({
    id: 'missed-day-reflow',
    question: 'What happens if I miss three days of study?',
    answer: 'No streak penalties or guilt banners. Switch to a 15-minute Minimum Day or reflow incomplete sessions across your open calendar slots while keeping prior mastery rungs intact.',
    defaultOpen: false,
  }),
  Object.freeze({
    id: 'oer-provenance',
    question: 'What do T0, T1, and T2 provenance labels mean?',
    answer: 'T0 marks claims verified directly against an ingested CC BY 4.0 or Public Domain primary text or your uploaded folder excerpt. T1 marks attributed open-source synthesis linked to declared sources. T2 marks non-source-checked orientation previews or exploratory analogies that build intuition but never award mastery on their own.',
    defaultOpen: false,
  }),
  Object.freeze({
    id: 'data-portability',
    question: 'Can I export or delete my study data anytime?',
    answer: 'Yes. Export a complete ZIP archive of your folders, documents, study plans, and verified learning records anytime from your account menu, or permanently delete your account and cascading storage across Convex, Cloudflare R2, and retrieval indexes.',
    defaultOpen: false,
  }),
])

// ============================================================================
// Static Interactive Prospectus Specimens (100% Disjoint from Scored Checks)
// ============================================================================

const SPECIMEN_PROVENANCE_DISCLOSURE = 'Illustrative syllabus specimen · Disjoint from scored checks · Awards no mastery'

function freezeHintTuple(
  steps: readonly [ProspectusHintStep, ProspectusHintStep, ProspectusHintStep, ProspectusHintStep],
): readonly [ProspectusHintStep, ProspectusHintStep, ProspectusHintStep, ProspectusHintStep] {
  return Object.freeze(steps) as readonly [
    ProspectusHintStep,
    ProspectusHintStep,
    ProspectusHintStep,
    ProspectusHintStep,
  ]
}

const TRACK_SPECIMENS: Readonly<Record<FlagshipStarterTrackSlug, ProspectusTrackSpecimen>> = Object.freeze({
  'cs-foundations': Object.freeze({
    trackSlug: 'cs-foundations',
    passageReference: 'PALNI Press · An Open Guide to DSA · Ch. 7',
    passageExcerpt: 'A hash table sustains O(1) expected lookup only while load factor stays bounded and collision chains remain short across buckets.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'How does the expected number of comparisons change when n items share m buckets versus scanning an unsorted array?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Track load factor alpha = n / m and identify what happens to bucket chain lengths if m stays fixed while n grows.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'With uniform hashing, average chain length tracks alpha; doubling m whenever alpha crosses a threshold keeps average probes constant.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Resizing on load threshold keeps expected lookup near O(1), while poor hash distribution collapses chains toward O(n). Live sessions then move to a fresh prompt.',
      }),
    ]),
  }),
  'python-programming': Object.freeze({
    trackSlug: 'python-programming',
    passageReference: 'Sundnes · Scientific Programming with Python · Ch. 3',
    passageExcerpt: 'In Python, assigning or passing a list binds another reference to the same mutable object rather than duplicating its contents.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Does list.append mutate the existing heap object in place or construct a new list binding for the caller?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Trace the caller variable and function parameter as two arrows pointing to the same list identity before and after mutation.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Creating result = list(items) or returning [*items, extra] isolates the caller list from downstream appends.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Because both names alias one list, in-place appends remain visible outside the call; returning a fresh copy preserves immutability for callers.',
      }),
    ]),
  }),
  'sql-data-modeling': Object.freeze({
    trackSlug: 'sql-data-modeling',
    passageReference: 'BCcampus · Database Design 2e · Ch. 15',
    passageExcerpt: 'In SQL query evaluation, JOIN predicates pair rows before WHERE filters discard unmatched rows whose right-hand columns evaluate to NULL.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'For a customer with zero matching orders, what value sits in orders.status right after the LEFT JOIN completes?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Compare SQL evaluation order: FROM and JOIN run first, then WHERE rejects any row where the predicate evaluates to UNKNOWN.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Moving orders.status = \'paid\' into the ON clause restricts which order rows match without dropping unmatched customer rows.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Filtering right-table columns in WHERE eliminates NULL-extended rows; placing that condition in ON preserves zero-order customers cleanly.',
      }),
    ]),
  }),
  'web-engineering': Object.freeze({
    trackSlug: 'web-engineering',
    passageReference: 'web.dev Learn · & Systems Approach · Ch. 9',
    passageExcerpt: 'HTTP freshness directives determine whether a browser reuses a cached response locally or issues a conditional validator request to the origin.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Within the 60-second max-age window, does the browser need to contact the origin server at all?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Separate fresh reuse (age < max-age) from stale conditional revalidation using If-None-Match against the stored ETag.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'At 30s the cache serves directly; at 90s the browser sends If-None-Match and receives 304 Not Modified if unchanged.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Fresh hits avoid network round trips; post-expiry ETag revalidation skips resending the full JSON body when the representation hash still matches.',
      }),
    ]),
  }),
  'principles-of-economics': Object.freeze({
    trackSlug: 'principles-of-economics',
    passageReference: 'Friberg · Microeconomics · Supply & Demand',
    passageExcerpt: 'A shock to production inputs shifts the supply curve and moves buyers along an unchanged demand curve to a new price-quantity equilibrium.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Did the harvest freeze alter household preferences for coffee, or did it alter how much coffee producers can supply at each price?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Shift the supply curve leftward first, then read off the higher equilibrium price and lower quantity along the existing demand curve.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Because only the good’s own price changed from the buyers’ side, quantity demanded decreases along the fixed demand curve.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'The supply curve shifts left while the demand curve stays fixed; households buy fewer bags due to movement up along demand at the higher price.',
      }),
    ]),
  }),
  'introductory-statistics': Object.freeze({
    trackSlug: 'introductory-statistics',
    passageReference: 'OnlineStatBook · Rice Univ. · Public Domain',
    passageExcerpt: 'When a condition has low prevalence, even a small false-positive rate applied to the large unaffected group can outnumber true positives.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Out of 10,000 screened individuals at 0.2% prevalence, roughly how many actually have the condition versus do not?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Convert percentages into natural counts: apply 99% sensitivity to the 20 affected people and 1% false positives to the 9,980 unaffected people.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'You observe about 20 true positives alongside roughly 100 false positives, giving roughly 20 / 120 total positives.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'About 16.5% of positive screens are true cases—far below 99% because rare base rates magnify false positives across the unaffected majority.',
      }),
    ]),
  }),
  'linear-algebra': Object.freeze({
    trackSlug: 'linear-algebra',
    passageReference: 'Austin · Understanding Linear Algebra · Ch. 6',
    passageExcerpt: 'The orthogonal projection of b onto the column space of A minimizes distance precisely when the residual b - Ax is perpendicular to every column of A.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'What dot-product condition holds when the error vector e = b - Ax is orthogonal to every column of A?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Express orthogonality to all columns compactly as A^T(b - Ax) = 0, then rearrange into the normal equations A^T A x = A^T b.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Any perturbation inside Col(A) adds a perpendicular component to e, which by the Pythagorean theorem strictly increases ||b - y||^2.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Orthogonality turns the closest-point geometry into A^T A x = A^T b, guaranteeing a unique minimum-norm residual whenever A has independent columns.',
      }),
    ]),
  }),
  'technical-writing': Object.freeze({
    trackSlug: 'technical-writing',
    passageReference: 'Google Technical Writing One · Active Voice',
    passageExcerpt: 'Active voice names the acting subsystem up front, shortening the sentence and surfacing responsibility that passive phrasing obscures.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Which component detects the retry limit, and which component actually pauses the queue?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Replace passive verbs ("is entered", "is paused") with explicit actor-verb-object clauses so an on-call engineer knows where to inspect.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Try starting with the actor: "When the worker exceeds its retry limit, the scheduler marks the job failed and pauses the queue."',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Naming both actors removes operational guesswork and cuts auxiliary verbs while preserving every state transition.',
      }),
    ]),
  }),
  'critical-thinking-logic': Object.freeze({
    trackSlug: 'critical-thinking-logic',
    passageReference: 'Open Logic Project · forall x: Calgary · Part II',
    passageExcerpt: 'Saying P only if Q states that Q is a necessary condition for P: P cannot hold while Q is false, symbolized as P -> Q.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'Under "reachable only if the database responds", can the service stay reachable while the database does not respond?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Test the truth-table row where P (reachable) is true and Q (database responds) is false versus P false and Q true.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'P = true, Q = false falsifies P -> Q, whereas P = false, Q = true is consistent with the database responding while another outage blocks reachability.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Because P = true with Q = false is the ruled-out case, "P only if Q" maps to P -> Q rather than Q -> P.',
      }),
    ]),
  }),
  'distributed-systems-design': Object.freeze({
    trackSlug: 'distributed-systems-design',
    passageReference: 'Systems Approach · Computer Networks · Ch. 6',
    passageExcerpt: 'When queues saturate near capacity, unthrottled retries multiply offered load and drive latency upward into congestion collapse.',
    provenanceDisclosure: SPECIMEN_PROVENANCE_DISCLOSURE,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: freezeHintTuple([
      Object.freeze({
        levelCode: 'H1',
        buttonLabel: 'H1 Question',
        stepHeading: 'H1 · Guiding question',
        guidanceText: 'If 25% of requests time out and each immediately sends three retries, what multiplier applies to incoming traffic on the next wave?',
      }),
      Object.freeze({
        levelCode: 'H2',
        buttonLabel: 'H2 Strategy',
        stepHeading: 'H2 · Reasoning strategy',
        guidanceText: 'Trace the feedback loop: higher offered load lengthens service queues, which pushes even more requests past the 2-second timeout.',
      }),
      Object.freeze({
        levelCode: 'H3',
        buttonLabel: 'H3 Partial',
        stepHeading: 'H3 · Partial scaffold',
        guidanceText: 'Immediate retries add +75% traffic on the first round alone; jittered exponential backoff and retry budgets cap amplification.',
      }),
      Object.freeze({
        levelCode: 'H4',
        buttonLabel: 'H4 Worked',
        stepHeading: 'H4 · Illustrative walkthrough',
        guidanceText: 'Unbounded synchronous retries turn a partial slowdown into cascading overload; bounding retry ratio plus randomized backoff lets queues drain.',
      }),
    ]),
  }),
})

// ============================================================================
// Pure Formatting, Catalog Builders & Route Helpers
// ============================================================================

const DISCIPLINE_LABELS: Readonly<Record<StarterTrackDiscipline, string>> = Object.freeze({
  computer_science: 'Computer Science',
  software_engineering: 'Software & Systems',
  data_and_math: 'Data & Mathematics',
  economics: 'Economics',
  communication_and_reasoning: 'Writing & Logic',
})

const PROHIBITED_INPUT_CHARS_RE = /[\p{Cc}\p{Cf}]/gu

export const PROSPECTUS_FORBIDDEN_SCOPE_PATTERNS: ReadonlyArray<{ readonly label: string, readonly pattern: RegExp }> = Object.freeze([
  { label: 'Void Lab', pattern: /\bvoid\s+lab\b/iu },
  { label: 'sandbox.budds.app', pattern: /\bsandbox\.budds\.app\b/iu },
  { label: 'Tier 3 sandboxed', pattern: /\btier\s*3\s+sandbox(?:ed)?\b/iu },
])

export const PROSPECTUS_FORBIDDEN_NC_PATTERNS: ReadonlyArray<{ readonly label: string, readonly pattern: RegExp }> = Object.freeze([
  { label: 'CC BY-NC', pattern: /\b(?:cc[\s-]*by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|by[\s-]*nc(?:[\s-]*sa|[\s-]*nd)?|non[\s-]?commercial)\b/iu },
  { label: 'CC BY-SA', pattern: /\b(?:cc[\s-]*by[\s-]*sa|by[\s-]*sa)\b/iu },
  { label: 'GFDL', pattern: /\bgfdl\b/iu },
  { label: 'MIT OCW', pattern: /\bmit\s+ocw\b/iu },
  { label: 'OpenStax', pattern: /\bopenstax\b/iu },
  { label: 'CS50', pattern: /\bcs50[px]?\b/iu },
  { label: 'Think Python', pattern: /\bthink\s+python\b/iu },
])

export function normalizeProspectusTopic(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(PROHIBITED_INPUT_CHARS_RE, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned.slice(0, MAX_PROSPECTUS_TOPIC_LENGTH).trim()
}

export function formatCatalogNumber(catalogOrder: number): string {
  return String(Math.max(1, Math.trunc(catalogOrder))).padStart(2, '0')
}

export function formatWeeklyCadence(weeklyMinutes: number, estimatedWeeks: number): string {
  const hours = weeklyMinutes / 60
  const formattedHours = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/u, '')
  const weekWord = estimatedWeeks === 1 ? 'week' : 'weeks'
  return `${formattedHours} hrs/wk · ${estimatedWeeks} ${weekWord}`
}

export function formatPriceDollars(cents: number): string {
  const dollars = cents / 100
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
}

export function computeAnnualSavingsDollars(plan: M3BillingPlanDefinition): number {
  const yearlyMonthlyCents = plan.monthlyPriceCents * 12
  const deltaCents = Math.max(0, yearlyMonthlyCents - plan.annualPriceCents)
  return Math.round(deltaCents / 100)
}

export function getMaxAnnualSavingsDollars(): number {
  let maxSavings = 0
  for (const tier of M3_BILLING_PLAN_TIERS) {
    const savings = computeAnnualSavingsDollars(M3_BILLING_PLAN_CATALOG[tier])
    if (savings > maxSavings) maxSavings = savings
  }
  return maxSavings
}

export function formatEffectiveMonthlyFromAnnual(plan: M3BillingPlanDefinition): string | null {
  if (plan.annualPriceCents <= 0) return null
  return `$${(plan.annualPriceCents / 1200).toFixed(2)}/mo`
}

const ALL_FLAGSHIP_STARTER_TRACK_CANONICAL_URLS: readonly string[] = Object.freeze(
  [...new Set(FLAGSHIP_STARTER_TRACKS.flatMap(track => track.sources.map(source => source.canonicalUrl)))].sort(),
)

export function buildProspectusTrackCatalog(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
  authorityStatus: ProspectusWithdrawalAuthorityStatus = 'resolved',
): readonly ProspectusTrackCardView[] {
  const effectiveWithdrawn = authorityStatus === 'resolved'
    ? withdrawnCanonicalUrls
    : ALL_FLAGSHIP_STARTER_TRACK_CANONICAL_URLS
  const previews = listPublicStarterTrackPreviews(effectiveWithdrawn)
  return Object.freeze(previews.map((rawPreview) => {
    const slug = rawPreview.slug as FlagshipStarterTrackSlug
    const preview: PublicStarterTrackPreview = authorityStatus === 'resolved'
      ? rawPreview
      : Object.freeze({
          ...rawPreview,
          suppressionNotice: authorityStatus === 'pending'
            ? PROSPECTUS_AUTHORITY_PENDING_NOTICE
            : PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
        })
    const specimen = authorityStatus !== 'resolved' || preview.availability === 'source_withdrawn_suppressed'
      ? null
      : TRACK_SPECIMENS[slug]
    const uniqueLicenses: StarterTrackLicenseId[] = []
    const seenLicenses = new Set<StarterTrackLicenseId>()
    for (const badge of preview.sourceAttributionBadges) {
      if (!seenLicenses.has(badge.licenseId)) {
        seenLicenses.add(badge.licenseId)
        uniqueLicenses.push(badge.licenseId)
      }
    }
    const sourceSummaryLine = authorityStatus === 'pending'
      ? PROSPECTUS_AUTHORITY_PENDING_NOTICE
      : authorityStatus === 'unavailable'
        ? PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE
        : preview.sourceAttributionBadges.length > 0
          ? preview.sourceAttributionBadges.map(badge => `${badge.title} (${badge.publisher})`).join(' · ')
          : 'Source attribution suspended pending rights review'
    const compactSourceLine = authorityStatus === 'pending'
      ? PROSPECTUS_AUTHORITY_PENDING_NOTICE
      : authorityStatus === 'unavailable'
        ? 'Source verification temporarily unavailable'
        : preview.sourceAttributionBadges.length > 0
          ? preview.sourceAttributionBadges.map(badge => badge.title).join(' · ')
          : 'Source attribution paused pending review'
    const licenseSummaryLine = authorityStatus === 'pending'
      ? 'Verifying sources…'
      : authorityStatus === 'unavailable'
        ? 'Verification paused'
        : uniqueLicenses.length > 0
          ? uniqueLicenses.join(' · ')
          : 'Source withdrawn'
    const totalObjectives = preview.syllabusOutline.reduce(
      (sum, milestone) => sum + milestone.objectives.length,
      0,
    )
    const verificationBadgeLabel = authorityStatus === 'pending'
      ? 'Verifying availability…'
      : authorityStatus === 'unavailable'
        ? 'Verification unavailable'
        : preview.availability === 'source_withdrawn_suppressed'
          ? 'Source withdrawn'
          : preview.masteryAuthorityReady
            ? 'T0 Snapshot Verified'
            : 'OER · Pending live ingestion'

    return Object.freeze({
      preview,
      catalogNumber: formatCatalogNumber(preview.catalogOrder),
      disciplineLabel: DISCIPLINE_LABELS[preview.discipline],
      cadenceLabel: formatWeeklyCadence(preview.cadence.weeklyMinutes, preview.cadence.estimatedWeeks),
      sourceSummaryLine,
      compactSourceLine,
      uniqueLicenseIds: Object.freeze(uniqueLicenses),
      licenseSummaryLine,
      totalObjectives,
      verificationBadgeLabel,
      specimen,
    })
  }))
}

export const PROSPECTUS_STARTER_TRACKS: readonly ProspectusTrackCardView[] = buildProspectusTrackCatalog()
export const PROSPECTUS_PENDING_STARTER_TRACKS: readonly ProspectusTrackCardView[] = buildProspectusTrackCatalog(undefined, 'pending')
export const PROSPECTUS_UNAVAILABLE_STARTER_TRACKS: readonly ProspectusTrackCardView[] = buildProspectusTrackCatalog(undefined, 'unavailable')

export function getProspectusTrackBySlug(
  slug: string,
  catalog: readonly ProspectusTrackCardView[] = PROSPECTUS_STARTER_TRACKS,
): ProspectusTrackCardView {
  return catalog.find(item => item.preview.slug === slug) ?? catalog[0]!
}

export function buildProspectusPricingTiers(
  interval: M3BillingInterval,
  isSignedIn: boolean,
): readonly ProspectusPricingTierView[] {
  return Object.freeze(M3_BILLING_PLAN_TIERS.map((tier) => {
    const plan = M3_BILLING_PLAN_CATALOG[tier]
    const priceCents = getM3BillingPlanPriceCents(tier, interval)
    const priceDisplay = formatPriceDollars(priceCents)
    const periodDisplay = priceCents === 0 ? '' : (interval === 'annual' ? '/yr' : '/mo')
    const annualSavingsDollars = computeAnnualSavingsDollars(plan)
    const effectiveMonthlyDollars = formatEffectiveMonthlyFromAnnual(plan)
    const billingNote = priceCents === 0
      ? 'Free forever · No credit card'
      : interval === 'annual'
        ? `${effectiveMonthlyDollars} billed annually · Save $${annualSavingsDollars}/yr`
        : 'Billed monthly · Cancel anytime'

    const guestCtaLabel = tier === 'free'
      ? 'Start learning free'
      : tier === 'harness_pro'
        ? 'Start Harness Pro'
        : 'Start Studio'

    const signedInCtaLabel = tier === 'free'
      ? 'Current plan · Explorer'
      : tier === 'harness_pro'
        ? 'Upgrade to Harness Pro'
        : 'Upgrade to Studio'

    return Object.freeze({
      plan,
      recommended: tier === 'harness_pro',
      priceDisplay,
      periodDisplay,
      billingNote,
      annualSavingsDollars,
      effectiveMonthlyDollars,
      guestCtaLabel,
      signedInCtaLabel,
      isCurrentFreeDefault: isSignedIn && tier === 'free',
    })
  }))
}

export function buildProspectusTopicRoute(params: {
  readonly isSignedIn: boolean
  readonly topic: string
  readonly trackSlug?: string | null
}): ProspectusRouteTarget {
  if (!params.isSignedIn) {
    return { path: '/login' }
  }

  const normalizedTopic = normalizeProspectusTopic(params.topic)
  if (!normalizedTopic) {
    return { path: '/app/learn/create' }
  }

  return {
    path: '/app/learn/create',
    query: { topic: normalizedTopic },
  }
}

export function buildProspectusPlanRoute(params: {
  readonly isSignedIn: boolean
  readonly tier: M3BillingPlanTier
  readonly interval: M3BillingInterval
}): ProspectusRouteTarget {
  if (!params.isSignedIn) {
    return { path: '/login' }
  }

  return { path: '/app/learn' }
}

export function formatLearnerDisplayLabel(user?: { readonly name?: string | null, readonly email?: string | null } | null): string {
  const rawName = typeof user?.name === 'string' ? normalizeProspectusTopic(user.name) : ''
  if (rawName.length > 0) return rawName.slice(0, 48)
  const rawEmail = typeof user?.email === 'string' ? normalizeProspectusTopic(user.email) : ''
  if (rawEmail.length > 0) return rawEmail.slice(0, 48)
  return 'Signed-in learner'
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
    return
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    collectStrings(child, out)
  }
}

export function findForbiddenProspectusScopeMatches(payload: unknown): string[] {
  const texts: string[] = []
  collectStrings(payload, texts)
  const hits = new Set<string>()
  for (const text of texts) {
    const sanitized = text.replace(/\p{Cf}/gu, '')
    for (const entry of PROSPECTUS_FORBIDDEN_SCOPE_PATTERNS) {
      if (entry.pattern.test(sanitized)) hits.add(entry.label)
    }
  }
  return [...hits]
}

export function findForbiddenProspectusNcMatches(payload: unknown): string[] {
  const texts: string[] = []
  collectStrings(payload, texts)
  const hits = new Set<string>()
  for (const text of texts) {
    const sanitized = text.replace(/\p{Cf}/gu, '')
    for (const entry of PROSPECTUS_FORBIDDEN_NC_PATTERNS) {
      if (entry.pattern.test(sanitized)) hits.add(entry.label)
    }
  }
  return [...hits]
}

export function assertProspectusStaticDataInvariants(): void {
  const fullPayload = {
    cadenceOptions: PROSPECTUS_CADENCE_OPTIONS,
    ladder: PROSPECTUS_MASTERY_LADDER_RUNGS,
    modalities: PROSPECTUS_MODALITIES,
    lanes: PROSPECTUS_HARNESS_LANES,
    authorityStatement: PROSPECTUS_AUTHORITY_STATEMENT,
    faq: PROSPECTUS_FAQ_ITEMS,
    tracks: PROSPECTUS_STARTER_TRACKS,
    pricingMonthly: buildProspectusPricingTiers('monthly', false),
    pricingAnnual: buildProspectusPricingTiers('annual', true),
    maxPortfolioSubjects: MAX_PORTFOLIO_SUBJECTS,
    catalogCount: FLAGSHIP_STARTER_TRACKS.length,
  }

  const scopeHits = findForbiddenProspectusScopeMatches(fullPayload)
  if (scopeHits.length > 0) {
    throw new Error(`Prospectus contains forbidden deferred scope copy: ${scopeHits.join(', ')}`)
  }

  const ncHits = findForbiddenProspectusNcMatches(fullPayload)
  if (ncHits.length > 0) {
    throw new Error(`Prospectus contains disallowed non-commercial OER markers: ${ncHits.join(', ')}`)
  }

  assertStarterTrackStandard20Clean(fullPayload, 'M3-C Prospectus static data')
  const s20Scan = scanStarterTrackStandard20(TRACK_SPECIMENS)
  if (!s20Scan.ok) {
    throw new Error(`Prospectus specimens failed Learn #20 check: ${s20Scan.violations[0]?.detail ?? 'unknown'}`)
  }
}

// Re-export catalog constants so callers can inspect single-source truth directly
export {
  FLAGSHIP_STARTER_TRACKS,
  M3_BILLING_PLAN_CATALOG,
  MAX_PORTFOLIO_SUBJECTS,
}
