import { v } from 'convex/values'
import {
  UNIQUE_STARTER_TRACK_CANONICAL_URLS,
  buildServerProspectusTrackCatalog,
} from './lib/learnM3StarterTrackProspectus'
import {
  readAuthority,
  readRepresentationAuthority,
} from './lib/learnPhaseGSourceAuthority'
import { query } from './lib/pilotSpaceFunctions'

const starterTrackDisciplineValidator = v.union(
  v.literal('computer_science'),
  v.literal('software_engineering'),
  v.literal('data_and_math'),
  v.literal('economics'),
  v.literal('communication_and_reasoning'),
)

const starterTrackLicenseIdValidator = v.union(
  v.literal('CC-BY-4.0'),
  v.literal('CC0-1.0'),
  v.literal('Public-Domain'),
)

const starterTrackVerificationStatusValidator = v.union(
  v.literal('pending_live_ingestion'),
  v.literal('verified_snapshot'),
)

const starterTrackObjectiveDepthValidator = v.union(
  v.literal('foundational'),
  v.literal('working'),
  v.literal('advanced'),
)

const starterTrackEvidenceStatusValidator = v.union(
  v.literal('pending_live_ingestion'),
  v.literal('verified_snapshot'),
  v.literal('source_withdrawn_suppressed'),
)

const publicStarterTrackSourceBadgeValidator = v.object({
  sourceAlias: v.string(),
  title: v.string(),
  creator: v.string(),
  publisher: v.string(),
  edition: v.string(),
  canonicalUrl: v.string(),
  publicLocator: v.string(),
  licenseId: starterTrackLicenseIdValidator,
  licenseUrl: v.string(),
  attribution: v.string(),
  copyrightNotice: v.string(),
  modificationNotice: v.string(),
  verificationStatus: starterTrackVerificationStatusValidator,
})

const publicStarterTrackSyllabusObjectiveValidator = v.object({
  key: v.string(),
  order: v.number(),
  title: v.string(),
  capability: v.string(),
  estimatedMinutes: v.number(),
  depth: starterTrackObjectiveDepthValidator,
  sourceAliases: v.array(v.string()),
  evidenceStatus: starterTrackEvidenceStatusValidator,
})

const publicStarterTrackSyllabusMilestoneValidator = v.object({
  key: v.string(),
  order: v.number(),
  title: v.string(),
  description: v.string(),
  objectives: v.array(publicStarterTrackSyllabusObjectiveValidator),
})

const starterTrackPrerequisiteEdgeValidator = v.object({
  fromObjectiveKey: v.string(),
  toObjectiveKey: v.string(),
})

const starterTrackPublicDemonstrationValidator = v.object({
  title: v.string(),
  kind: v.union(
    v.literal('worked_concept_preview'),
    v.literal('guided_walkthrough'),
    v.literal('diagnostic_orientation'),
  ),
  prompt: v.string(),
  guidedPreviewNote: v.string(),
  provenanceTier: v.union(v.literal('T1'), v.literal('T2')),
  provenanceLabel: v.string(),
  disjointFromScoredAssessments: v.literal(true),
  awardsMastery: v.literal(false),
})

const publicStarterTrackPreviewValidator = v.object({
  schemaVersion: v.literal('budds.track.v1'),
  slug: v.string(),
  catalogOrder: v.number(),
  title: v.string(),
  subtitle: v.string(),
  discipline: starterTrackDisciplineValidator,
  summary: v.string(),
  learningOutcomes: v.array(v.string()),
  availability: v.union(
    v.literal('available'),
    v.literal('source_withdrawn_suppressed'),
  ),
  enrollmentAllowed: v.boolean(),
  masteryAuthorityReady: v.boolean(),
  withdrawnSourceCount: v.number(),
  suppressionNotice: v.union(v.string(), v.null()),
  cadence: v.object({
    estimatedWeeks: v.number(),
    weeklyMinutes: v.number(),
    minimumDayMinutes: v.number(),
    totalEstimatedMinutes: v.number(),
  }),
  syllabusOutline: v.array(publicStarterTrackSyllabusMilestoneValidator),
  prerequisiteEdges: v.array(starterTrackPrerequisiteEdgeValidator),
  sourceAttributionBadges: v.array(publicStarterTrackSourceBadgeValidator),
  publicDemonstration: v.union(starterTrackPublicDemonstrationValidator, v.null()),
})

const flagshipStarterTrackSlugValidator = v.union(
  v.literal('cs-foundations'),
  v.literal('python-programming'),
  v.literal('sql-data-modeling'),
  v.literal('web-engineering'),
  v.literal('principles-of-economics'),
  v.literal('introductory-statistics'),
  v.literal('linear-algebra'),
  v.literal('technical-writing'),
  v.literal('critical-thinking-logic'),
  v.literal('distributed-systems-design'),
)

const prospectusHintStepValidator = v.object({
  levelCode: v.union(
    v.literal('H1'),
    v.literal('H2'),
    v.literal('H3'),
    v.literal('H4'),
  ),
  buttonLabel: v.string(),
  stepHeading: v.string(),
  guidanceText: v.string(),
})

const prospectusTrackSpecimenValidator = v.object({
  trackSlug: flagshipStarterTrackSlugValidator,
  passageReference: v.string(),
  passageExcerpt: v.string(),
  provenanceDisclosure: v.string(),
  disjointFromScoredAssessments: v.literal(true),
  awardsMastery: v.literal(false),
  hintSteps: v.array(prospectusHintStepValidator),
})

const prospectusTrackCardViewValidator = v.object({
  preview: publicStarterTrackPreviewValidator,
  catalogNumber: v.string(),
  disciplineLabel: v.string(),
  cadenceLabel: v.string(),
  sourceSummaryLine: v.string(),
  compactSourceLine: v.string(),
  uniqueLicenseIds: v.array(starterTrackLicenseIdValidator),
  licenseSummaryLine: v.string(),
  totalObjectives: v.number(),
  verificationBadgeLabel: v.string(),
  specimen: v.union(prospectusTrackSpecimenValidator, v.null()),
})

/**
 * Strictly read-only public server-side starter track catalog projection for
 * `/university`.
 *
 * - Iterates ONLY over the bounded constant set of 15 unique canonical OER
 *   source URLs declared in `FLAGSHIP_STARTER_TRACKS` (zero unbounded scans).
 * - Checks BOTH path-level (`readAuthority`) and representation-level
 *   (`readRepresentationAuthority`) canonical authority rows in
 *   `phaseGSharedPublicSources`, failing closed if either authority is missing
 *   or marked `denied`.
 * - Projects every track strictly server-side so withdrawn passages, hints,
 *   source URLs, attributions, and demonstrations NEVER leave Convex and NEVER
 *   ship in public client JavaScript bundles (Invariant #2).
 * - Returns ZERO user-private fields, ZERO internal authority keys/digests,
 *   and ZERO Learn Standard #20 assessment/rubric fields.
 */
export const getPublicStarterTrackCatalog = query({
  args: {},
  returns: v.object({
    tracks: v.array(prospectusTrackCardViewValidator),
    checkedAt: v.number(),
  }),
  handler: async (ctx) => {
    const withdrawnCanonicalUrls: string[] = []
    for (const canonicalUrl of UNIQUE_STARTER_TRACK_CANONICAL_URLS) {
      const pathAuthority = await readAuthority(ctx, canonicalUrl)
      const reprAuthority = await readRepresentationAuthority(
        ctx,
        canonicalUrl,
        pathAuthority?.cache ?? null,
      )
      if (!pathAuthority || pathAuthority.denied || !reprAuthority || reprAuthority.denied) {
        withdrawnCanonicalUrls.push(canonicalUrl)
      }
    }

    const tracks = buildServerProspectusTrackCatalog(withdrawnCanonicalUrls)
    return {
      tracks,
      checkedAt: Date.now(),
    }
  },
})
