import {
  FLAGSHIP_STARTER_TRACKS,
  assertStarterTrackStandard20Clean,
  projectPublicStarterTrackPreview,
  scanStarterTrackStandard20,
  type FlagshipStarterTrackSlug,
  type PublicStarterTrackPreview,
  type StarterTrackDiscipline,
  type StarterTrackLicenseId,
} from '../../shared/learn-m3-starter-tracks'

/**
 * Server-only M3-C Personal University Prospectus catalog & specimen projector.
 *
 * CRITICAL INVARIANT (#2 — Zero Withdrawable OER Content in Client Bundle):
 * - This module MUST ONLY be imported by Convex functions (`convex/learnM3StarterTracks.ts`)
 *   and server/unit tests — NEVER by `app/**`!
 * - All withdrawable OER passages, passageReferences, passageExcerpts, H1-H4 hintSteps,
 *   provenanceDisclosures, source URLs, attributions, and public demonstrations live
 *   strictly server-side and are projected per-request ONLY after checking live canonical
 *   withdrawal authority (`readAuthority` + `readRepresentationAuthority`).
 */

export interface ProspectusHintStep {
  levelCode: 'H1' | 'H2' | 'H3' | 'H4'
  buttonLabel: string
  stepHeading: string
  guidanceText: string
}

export interface ProspectusTrackSpecimen {
  trackSlug: FlagshipStarterTrackSlug
  passageReference: string
  passageExcerpt: string
  provenanceDisclosure: string
  disjointFromScoredAssessments: true
  awardsMastery: false
  hintSteps: ProspectusHintStep[]
}

export interface ProspectusTrackCardView {
  preview: PublicStarterTrackPreview
  catalogNumber: string
  disciplineLabel: string
  cadenceLabel: string
  sourceSummaryLine: string
  compactSourceLine: string
  uniqueLicenseIds: StarterTrackLicenseId[]
  licenseSummaryLine: string
  totalObjectives: number
  verificationBadgeLabel: string
  specimen: ProspectusTrackSpecimen | null
}

const SPECIMEN_PROVENANCE_DISCLOSURE = 'Illustrative syllabus specimen · Disjoint from scored checks · Awards no mastery'

function freezeHintTuple(
  steps: [ProspectusHintStep, ProspectusHintStep, ProspectusHintStep, ProspectusHintStep],
): ProspectusHintStep[] {
  return Object.freeze(steps) as unknown as ProspectusHintStep[]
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

export const UNIQUE_STARTER_TRACK_CANONICAL_URLS: readonly string[] = Object.freeze(
  [...new Set(FLAGSHIP_STARTER_TRACKS.flatMap(track => track.sources.map(source => source.canonicalUrl)))].sort(),
)

const DISCIPLINE_LABELS: Readonly<Record<StarterTrackDiscipline, string>> = Object.freeze({
  computer_science: 'Computer Science',
  software_engineering: 'Software & Systems',
  data_and_math: 'Data & Mathematics',
  economics: 'Economics',
  communication_and_reasoning: 'Writing & Logic',
})

function formatCatalogNumber(catalogOrder: number): string {
  return String(Math.max(1, Math.trunc(catalogOrder))).padStart(2, '0')
}

function formatWeeklyCadence(weeklyMinutes: number, estimatedWeeks: number): string {
  const hours = weeklyMinutes / 60
  const formattedHours = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/u, '')
  const weekWord = estimatedWeeks === 1 ? 'week' : 'weeks'
  return `${formattedHours} hrs/wk · ${estimatedWeeks} ${weekWord}`
}

function cloneSpecimenForWire(specimen: ProspectusTrackSpecimen): ProspectusTrackSpecimen {
  return {
    trackSlug: specimen.trackSlug,
    passageReference: specimen.passageReference,
    passageExcerpt: specimen.passageExcerpt,
    provenanceDisclosure: specimen.provenanceDisclosure,
    disjointFromScoredAssessments: true,
    awardsMastery: false,
    hintSteps: specimen.hintSteps.map(step => ({
      levelCode: step.levelCode,
      buttonLabel: step.buttonLabel,
      stepHeading: step.stepHeading,
      guidanceText: step.guidanceText,
    })),
  }
}

/**
 * Projects all 10 flagship starter tracks server-side after live canonical
 * rights/withdrawal checks.
 *
 * Any track backed by a withdrawn canonical URL is redacted server-side:
 * - `preview.availability === 'source_withdrawn_suppressed'`
 * - `preview.enrollmentAllowed === false`
 * - `preview.sourceAttributionBadges === []`
 * - `preview.publicDemonstration === null`
 * - `specimen === null`
 *
 * Withdrawn passages, hints, URLs, attributions, and demos NEVER leave Convex.
 */
export function buildServerProspectusTrackCatalog(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): ProspectusTrackCardView[] {
  return FLAGSHIP_STARTER_TRACKS.map((track) => {
    const rawPreview = projectPublicStarterTrackPreview(track, withdrawnCanonicalUrls)
    const slug = rawPreview.slug as FlagshipStarterTrackSlug
    const isSuppressed = rawPreview.availability === 'source_withdrawn_suppressed' || rawPreview.withdrawnSourceCount > 0
    const suppressionSummary = rawPreview.suppressionNotice
      ?? 'This starter track is temporarily suppressed pending a source rights review.'
    const preview: PublicStarterTrackPreview = isSuppressed
      ? {
          ...rawPreview,
          subtitle: 'Track details paused pending source rights review.',
          summary: suppressionSummary,
          availability: 'source_withdrawn_suppressed',
          enrollmentAllowed: false,
          masteryAuthorityReady: false,
          suppressionNotice: suppressionSummary,
          sourceAttributionBadges: [],
          syllabusOutline: rawPreview.syllabusOutline.map(milestone => ({
            ...milestone,
            objectives: milestone.objectives.map(objective => ({
              ...objective,
              sourceAliases: [],
              evidenceStatus: 'source_withdrawn_suppressed' as const,
            })),
          })),
          publicDemonstration: null,
        }
      : rawPreview

    const specimen = isSuppressed ? null : cloneSpecimenForWire(TRACK_SPECIMENS[slug])
    const uniqueLicenses: StarterTrackLicenseId[] = []
    const seenLicenses = new Set<StarterTrackLicenseId>()
    for (const badge of preview.sourceAttributionBadges) {
      if (!seenLicenses.has(badge.licenseId)) {
        seenLicenses.add(badge.licenseId)
        uniqueLicenses.push(badge.licenseId)
      }
    }

    const sourceSummaryLine = !isSuppressed && preview.sourceAttributionBadges.length > 0
      ? preview.sourceAttributionBadges.map(badge => `${badge.title} (${badge.publisher})`).join(' · ')
      : 'Source attribution suspended pending rights review'
    const compactSourceLine = !isSuppressed && preview.sourceAttributionBadges.length > 0
      ? preview.sourceAttributionBadges.map(badge => badge.title).join(' · ')
      : 'Source attribution paused pending review'
    const licenseSummaryLine = !isSuppressed && uniqueLicenses.length > 0
      ? uniqueLicenses.join(' · ')
      : 'Source withdrawn'
    const totalObjectives = preview.syllabusOutline.reduce(
      (sum, milestone) => sum + milestone.objectives.length,
      0,
    )
    const verificationBadgeLabel = isSuppressed
      ? 'Source withdrawn'
      : preview.masteryAuthorityReady
        ? 'T0 Snapshot Verified'
        : 'OER · Pending live ingestion'

    return {
      preview,
      catalogNumber: formatCatalogNumber(preview.catalogOrder),
      disciplineLabel: DISCIPLINE_LABELS[preview.discipline],
      cadenceLabel: formatWeeklyCadence(preview.cadence.weeklyMinutes, preview.cadence.estimatedWeeks),
      sourceSummaryLine,
      compactSourceLine,
      uniqueLicenseIds: uniqueLicenses,
      licenseSummaryLine,
      totalObjectives,
      verificationBadgeLabel,
      specimen,
    }
  })
}

export function getServerTrackSpecimen(slug: FlagshipStarterTrackSlug): ProspectusTrackSpecimen {
  return cloneSpecimenForWire(TRACK_SPECIMENS[slug])
}

export function assertServerProspectusCatalogInvariants(): void {
  const tracks = buildServerProspectusTrackCatalog()
  assertStarterTrackStandard20Clean(tracks, 'Server M3-C Prospectus catalog')
  const specimenScan = scanStarterTrackStandard20(TRACK_SPECIMENS)
  if (!specimenScan.ok) {
    throw new Error(`Server prospectus specimens failed Learn #20 check: ${specimenScan.violations[0]?.detail ?? 'unknown'}`)
  }
}
