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
  type M3BillingPaidPlanTier,
  type M3BillingPlanDefinition,
  type M3BillingPlanTier,
} from '~~/shared/learn-m3-billing'
import {
  buildStarterTrackCreatePath,
  isValidStarterTrackSlug,
} from '~~/shared/learn-sign-in-destination'
import type {
  FlagshipStarterTrackSlug,
  PublicStarterTrackPreview,
  StarterTrackDiscipline,
  StarterTrackLicenseId,
} from '~~/shared/learn-m3-starter-tracks'

/**
 * Client-safe M3-C Personal University Prospectus shell view-model,
 * non-withdrawable placeholder tracks, pricing ledger binder, and route/copy
 * guardrails.
 *
 * CRITICAL INVARIANT (#2 — Zero Withdrawable OER Content in Client Bundle):
 * - This module MUST NEVER import runtime starter-track manifests or OER
 *   catalog projections (type-only imports ONLY).
 * - All withdrawable OER passages, H1-H4 hint steps, source URLs, attributions,
 *   and public demonstrations live strictly server-side in Convex and are
 *   projected per-request by `getPublicStarterTrackCatalog` after checking live
 *   canonical withdrawal authority.
 * - Client placeholders contain ONLY non-withdrawable shell metadata (slug,
 *   discipline, title, catalog number, short generic tagline) with
 *   `availability: 'source_withdrawn_suppressed'`, `specimen: null`,
 *   `sourceAttributionBadges: []`, `publicDemonstration: null`, and enrollment
 *   disabled until server authority resolves.
 */

export const MAX_PROSPECTUS_TOPIC_LENGTH = 160 as const
export const PROSPECTUS_MAX_TOPIC_LENGTH = MAX_PROSPECTUS_TOPIC_LENGTH

export type ProspectusWithdrawalAuthorityStatus = 'pending' | 'resolved' | 'unavailable'
export type ProspectusLearnAccessState = 'guest' | 'checking' | 'allowed' | 'denied'

export const PROSPECTUS_AUTHORITY_PENDING_NOTICE = 'Verifying OER source availability…' as const
export const PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE = 'Source availability verification is temporarily unavailable. Track excerpts and enrollment are paused.' as const
export const PROSPECTUS_ACCESS_DENIED_NOTICE = 'Personal University enrollment is not enabled for this account yet.' as const

export const PROSPECTUS_FLAGSHIP_SLUGS: readonly FlagshipStarterTrackSlug[] = Object.freeze([
  'cs-foundations',
  'python-programming',
  'sql-data-modeling',
  'web-engineering',
  'principles-of-economics',
  'introductory-statistics',
  'linear-algebra',
  'technical-writing',
  'critical-thinking-logic',
  'distributed-systems-design',
] as const)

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
  readonly hintSteps: readonly ProspectusHintStep[]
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

export interface ProspectusTrackPlaceholder {
  readonly slug: FlagshipStarterTrackSlug
  readonly catalogOrder: number
  readonly discipline: StarterTrackDiscipline
  readonly title: string
  readonly tagline: string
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
  readonly isCurrentPlan: boolean
  readonly isCurrentFreeDefault: boolean
  readonly requiresPortalChange: boolean
}

export interface ProspectusBillingEntitlementState {
  readonly effectiveTier: M3BillingPlanTier
  readonly isPaidActive: boolean
  readonly hasBillingProfile: boolean
  readonly billingInterval: M3BillingInterval | null
  readonly cancelAtPeriodEnd: boolean
  readonly currentPeriodEndMs: number | null
}

export type ProspectusBillingActionResult =
  | { readonly ok: true, readonly redirectUrl: string }
  | { readonly ok: false, readonly message: string }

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
    description: 'CC BY 4.0 and Public Domain open textbooks alongside your own PDFs—every claim tagged T0, T1, or T2.',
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
// Lightweight Client-Only Track Shell Placeholders (ZERO Withdrawable OER Data)
// ============================================================================

export const PROSPECTUS_TRACK_PLACEHOLDERS: readonly ProspectusTrackPlaceholder[] = Object.freeze([
  Object.freeze({
    slug: 'cs-foundations',
    catalogOrder: 1,
    discipline: 'computer_science',
    title: 'Computer Science Foundations',
    tagline: 'Core data structures, algorithmic analysis, and problem-solving foundations.',
  }),
  Object.freeze({
    slug: 'python-programming',
    catalogOrder: 2,
    discipline: 'computer_science',
    title: 'Python Programming',
    tagline: 'Structured programming, state models, and practical software design in Python.',
  }),
  Object.freeze({
    slug: 'sql-data-modeling',
    catalogOrder: 3,
    discipline: 'data_and_math',
    title: 'SQL & Relational Data Modeling',
    tagline: 'Relational schema design, declarative queries, and analytical data modeling.',
  }),
  Object.freeze({
    slug: 'web-engineering',
    catalogOrder: 4,
    discipline: 'software_engineering',
    title: 'Web Development & HTTP Architecture',
    tagline: 'Browser fundamentals, HTTP semantics, caching, and resilient web architecture.',
  }),
  Object.freeze({
    slug: 'principles-of-economics',
    catalogOrder: 5,
    discipline: 'economics',
    title: 'Principles of Economics',
    tagline: 'Supply, demand, market incentives, and equilibrium decision frameworks.',
  }),
  Object.freeze({
    slug: 'introductory-statistics',
    catalogOrder: 6,
    discipline: 'data_and_math',
    title: 'Introductory Statistics & Probability',
    tagline: 'Probability reasoning, statistical inference, and quantitative uncertainty.',
  }),
  Object.freeze({
    slug: 'linear-algebra',
    catalogOrder: 7,
    discipline: 'data_and_math',
    title: 'Linear Algebra for Engineers & ML',
    tagline: 'Vector spaces, linear transformations, orthogonality, and matrix decompositions.',
  }),
  Object.freeze({
    slug: 'technical-writing',
    catalogOrder: 8,
    discipline: 'communication_and_reasoning',
    title: 'Technical Writing for Engineers',
    tagline: 'Clear specifications, architecture docs, and concise engineering communication.',
  }),
  Object.freeze({
    slug: 'critical-thinking-logic',
    catalogOrder: 9,
    discipline: 'communication_and_reasoning',
    title: 'Critical Thinking & Formal Logic',
    tagline: 'Deductive reasoning, formal validity, and structured argument analysis.',
  }),
  Object.freeze({
    slug: 'distributed-systems-design',
    catalogOrder: 10,
    discipline: 'software_engineering',
    title: 'Systems & Distributed Architecture',
    tagline: 'Networking, reliability, congestion control, and distributed coordination.',
  }),
])

// ============================================================================
// Pure Formatting, Placeholder Builders & Route Helpers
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

export function buildProspectusPlaceholderCatalog(
  status: 'pending' | 'unavailable',
): readonly ProspectusTrackCardView[] {
  const notice = status === 'pending'
    ? PROSPECTUS_AUTHORITY_PENDING_NOTICE
    : PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE
  const compactSourceLine = status === 'pending'
    ? PROSPECTUS_AUTHORITY_PENDING_NOTICE
    : 'Source verification temporarily unavailable'
  const licenseSummaryLine = status === 'pending'
    ? 'Verifying sources…'
    : 'Verification paused'
  const verificationBadgeLabel = status === 'pending'
    ? 'Verifying availability…'
    : 'Verification unavailable'
  const cadenceLabel = status === 'pending'
    ? 'Verifying schedule…'
    : 'Schedule paused'

  return Object.freeze(PROSPECTUS_TRACK_PLACEHOLDERS.map((placeholder) => {
    const preview: PublicStarterTrackPreview = Object.freeze({
      schemaVersion: 'budds.track.v1',
      slug: placeholder.slug,
      catalogOrder: placeholder.catalogOrder,
      title: placeholder.title,
      subtitle: placeholder.tagline,
      discipline: placeholder.discipline,
      summary: placeholder.tagline,
      learningOutcomes: Object.freeze([]) as unknown as string[],
      availability: 'source_withdrawn_suppressed',
      enrollmentAllowed: false,
      masteryAuthorityReady: false,
      withdrawnSourceCount: 0,
      suppressionNotice: notice,
      cadence: Object.freeze({
        estimatedWeeks: 0,
        weeklyMinutes: 0,
        minimumDayMinutes: 15,
        totalEstimatedMinutes: 0,
      }),
      syllabusOutline: Object.freeze([]) as unknown as PublicStarterTrackPreview['syllabusOutline'],
      prerequisiteEdges: Object.freeze([]) as unknown as PublicStarterTrackPreview['prerequisiteEdges'],
      sourceAttributionBadges: Object.freeze([]) as unknown as PublicStarterTrackPreview['sourceAttributionBadges'],
      publicDemonstration: null,
    })

    return Object.freeze({
      preview,
      catalogNumber: formatCatalogNumber(placeholder.catalogOrder),
      disciplineLabel: DISCIPLINE_LABELS[placeholder.discipline],
      cadenceLabel,
      sourceSummaryLine: notice,
      compactSourceLine,
      uniqueLicenseIds: Object.freeze([]),
      licenseSummaryLine,
      totalObjectives: 0,
      verificationBadgeLabel,
      specimen: null,
    })
  }))
}

export const PROSPECTUS_PENDING_STARTER_TRACKS: readonly ProspectusTrackCardView[] = buildProspectusPlaceholderCatalog('pending')
export const PROSPECTUS_UNAVAILABLE_STARTER_TRACKS: readonly ProspectusTrackCardView[] = buildProspectusPlaceholderCatalog('unavailable')

export function getProspectusTrackBySlug(
  slug: string,
  catalog: readonly ProspectusTrackCardView[] = PROSPECTUS_PENDING_STARTER_TRACKS,
): ProspectusTrackCardView {
  return catalog.find(item => item.preview.slug === slug) ?? catalog[0]!
}

export function formatProspectusTierLabel(tier: M3BillingPlanTier): string {
  if (tier === 'studio') return 'Studio'
  if (tier === 'harness_pro') return 'Harness Pro'
  return 'Explorer'
}

export function isVerifiedStripeBillingRedirectUrl(
  rawUrl: unknown,
  expectedKind: 'checkout' | 'portal',
): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) return false
  if (rawUrl.trim() !== rawUrl || !rawUrl.startsWith('https://')) return false
  try {
    const parsed = new URL(rawUrl)
    const expectedHost = expectedKind === 'checkout' ? 'checkout.stripe.com' : 'billing.stripe.com'
    return (
      parsed.protocol === 'https:'
      && parsed.hostname === expectedHost
      && parsed.username === ''
      && parsed.password === ''
    )
  }
  catch {
    return false
  }
}

function buildOptionalHttpsReturnUrl(pathWithQuery: string): string | undefined {
  if (typeof window === 'undefined' || !window.location?.origin) return undefined
  if (!window.location.origin.startsWith('https://')) return undefined
  return `${window.location.origin}${pathWithQuery}`
}

function sanitizeClientBillingErrorMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = normalizeProspectusTopic(raw)
  return cleaned.length > 0 ? cleaned : fallback
}

export async function requestProspectusCheckoutSession(
  input: {
    readonly planTier: M3BillingPaidPlanTier
    readonly billingInterval: M3BillingInterval
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProspectusBillingActionResult> {
  const successUrl = buildOptionalHttpsReturnUrl('/university?checkout=success')
  const cancelUrl = buildOptionalHttpsReturnUrl('/university?checkout=cancelled')

  let response: Response
  try {
    response = await fetchImpl('/api/learn/m3/billing/checkout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        planTier: input.planTier,
        billingInterval: input.billingInterval,
        ...(successUrl ? { successUrl } : {}),
        ...(cancelUrl ? { cancelUrl } : {}),
      }),
    })
  }
  catch {
    return {
      ok: false,
      message: 'Could not reach checkout right now. Check your connection and try again.',
    }
  }

  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok) {
    const fallback = response.status === 404
      ? 'Self-serve checkout is not enabled for this workspace yet.'
      : response.status === 409
        ? 'An active paid subscription already exists for this account. Use the billing portal to change plans.'
        : 'Unable to start checkout right now. Please try again.'
    return {
      ok: false,
      message: sanitizeClientBillingErrorMessage(
        payload?.message ?? payload?.statusMessage ?? payload?.error_description,
        fallback,
      ),
    }
  }

  const candidateUrl = payload?.checkoutUrl ?? payload?.url
  if (!isVerifiedStripeBillingRedirectUrl(candidateUrl, 'checkout')) {
    return {
      ok: false,
      message: 'Checkout returned an unexpected redirect destination. Please try again.',
    }
  }

  return {
    ok: true,
    redirectUrl: candidateUrl,
  }
}

export async function requestProspectusBillingPortalSession(
  fetchImpl: typeof fetch = fetch,
): Promise<ProspectusBillingActionResult> {
  const returnUrl = buildOptionalHttpsReturnUrl('/university')

  let response: Response
  try {
    response = await fetchImpl('/api/learn/m3/billing/portal', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(returnUrl ? { returnUrl } : {}),
    })
  }
  catch {
    return {
      ok: false,
      message: 'Could not reach the billing portal right now. Check your connection and try again.',
    }
  }

  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok) {
    const fallback = response.status === 409
      ? 'No active billing profile was found for this account.'
      : 'Unable to open the billing portal right now. Please try again.'
    return {
      ok: false,
      message: sanitizeClientBillingErrorMessage(
        payload?.message ?? payload?.statusMessage ?? payload?.error_description,
        fallback,
      ),
    }
  }

  const candidateUrl = payload?.portalUrl ?? payload?.url
  if (!isVerifiedStripeBillingRedirectUrl(candidateUrl, 'portal')) {
    return {
      ok: false,
      message: 'Billing portal returned an unexpected redirect destination. Please try again.',
    }
  }

  return {
    ok: true,
    redirectUrl: candidateUrl,
  }
}

const TIER_RANK: Readonly<Record<M3BillingPlanTier, number>> = Object.freeze({
  free: 0,
  harness_pro: 1,
  studio: 2,
})

export function buildProspectusPricingTiers(
  interval: M3BillingInterval,
  isSignedIn: boolean,
  effectiveTier: M3BillingPlanTier = 'free',
): readonly ProspectusPricingTierView[] {
  const activeTier: M3BillingPlanTier = isSignedIn ? effectiveTier : 'free'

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

    const isCurrentPlan = isSignedIn && tier === activeTier
    const hasActivePaidPlan = isSignedIn && activeTier !== 'free'
    const requiresPortalChange = hasActivePaidPlan && !isCurrentPlan

    const signedInCtaLabel = isCurrentPlan
      ? `Current plan · ${formatProspectusTierLabel(tier)}`
      : requiresPortalChange
        ? (TIER_RANK[tier] > TIER_RANK[activeTier]
            ? `Upgrade to ${formatProspectusTierLabel(tier)} in billing portal`
            : 'Manage in billing portal')
        : tier === 'harness_pro'
          ? 'Upgrade to Harness Pro'
          : tier === 'studio'
            ? 'Upgrade to Studio'
            : 'Current plan · Explorer'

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
      isCurrentPlan,
      isCurrentFreeDefault: isSignedIn && tier === 'free' && activeTier === 'free',
      requiresPortalChange,
    })
  }))
}

export function buildProspectusTopicRoute(params: {
  readonly isSignedIn: boolean
  readonly topic: string
  readonly trackSlug?: string | null
}): ProspectusRouteTarget {
  const validTrackSlug = isValidStarterTrackSlug(params.trackSlug) ? params.trackSlug : null
  if (validTrackSlug) {
    if (!params.isSignedIn) {
      const destination = buildStarterTrackCreatePath(validTrackSlug)!
      return {
        path: '/login',
        query: {
          redirect: destination,
        },
      }
    }
    return {
      path: '/app/learn/create',
      query: {
        track: validTrackSlug,
      },
    }
  }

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
    placeholders: PROSPECTUS_TRACK_PLACEHOLDERS,
    pendingTracks: PROSPECTUS_PENDING_STARTER_TRACKS,
    unavailableTracks: PROSPECTUS_UNAVAILABLE_STARTER_TRACKS,
    pricingMonthly: buildProspectusPricingTiers('monthly', false),
    pricingAnnual: buildProspectusPricingTiers('annual', true),
    maxPortfolioSubjects: MAX_PORTFOLIO_SUBJECTS,
    catalogCount: PROSPECTUS_FLAGSHIP_SLUGS.length,
  }

  const scopeHits = findForbiddenProspectusScopeMatches(fullPayload)
  if (scopeHits.length > 0) {
    throw new Error(`Prospectus contains forbidden deferred scope copy: ${scopeHits.join(', ')}`)
  }

  const ncHits = findForbiddenProspectusNcMatches(fullPayload)
  if (ncHits.length > 0) {
    throw new Error(`Prospectus contains disallowed non-commercial OER markers: ${ncHits.join(', ')}`)
  }
}

// Re-export non-withdrawable billing constants so callers can inspect single-source truth directly
export {
  M3_BILLING_PLAN_CATALOG,
  MAX_PORTFOLIO_SUBJECTS,
}
