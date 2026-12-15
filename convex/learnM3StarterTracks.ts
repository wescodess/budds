import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  FLAGSHIP_STARTER_TRACKS,
  isNonZeroSha256Hex,
  STARTER_TRACK_RIGHTS_POLICY_VERSION,
} from '../shared/learn-m3-starter-tracks'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../shared/learn-m2-capabilities'
import {
  isLearnM3StarterTrackEnrollmentEnabled,
  LEARN_M3_STARTER_TRACK_POLICY_VERSION,
} from '../shared/learn-m3-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { isValidStarterTrackSlug } from '../shared/learn-sign-in-destination'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { getLiveFolder } from './lib/folderAncestry'
import {
  UNIQUE_STARTER_TRACK_CANONICAL_URLS,
  buildServerProspectusTrackCatalog,
} from './lib/learnM3StarterTrackProspectus'
import {
  readAuthority,
  readRepresentationAuthority,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  syncSnapshotRightsKeys,
} from './lib/learnPhaseGSourceAuthority'
import { privacyDigest } from './lib/learnPrivacyDigest'
import { requireLearnV2MutationAccess } from './lib/learnV2Access'
import { defaultMapObjectiveContract } from './lib/learnV2MapEdit'
import { matchesLegacyFingerprint } from './lib/learnV2ResponsePrivacy'
import { mutation, query } from './lib/pilotSpaceFunctions'
import { LearnAccessError, markOwnerHasM2DailyLoopRecords } from './learnM2DailyLoop'
import { evaluateAuthoritativeSubjectEnrollmentInTx } from './learnM3Billing'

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

const MAX_STARTER_TRACK_IDEMPOTENCY_KEY_LENGTH = 128
const PROHIBITED_IDEMPOTENCY_CHARS_RE = /[\p{Cc}\p{Cf}]/u

function normalizeOptionalIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (
    trimmed.length === 0
    || trimmed.length > MAX_STARTER_TRACK_IDEMPOTENCY_KEY_LENGTH
    || PROHIBITED_IDEMPOTENCY_CHARS_RE.test(trimmed)
  ) {
    throw new Error('Invalid idempotencyKey')
  }
  return trimmed
}

/**
 * Authenticated server-side curated starter-track enrollment mutation.
 *
 * - Short-circuits fail-closed (`+0` DB reads/writes) when
 *   `isLearnM3StarterTrackEnrollmentEnabled()` is `false`.
 * - Enforces `requireLearnV2MutationAccess` and live non-tombstoned learner checks.
 * - Resolves the curated manifest strictly server-side from `FLAGSHIP_STARTER_TRACKS`
 *   by validated `slug` (never trusts client-supplied objectives or sources).
 * - Repeats live canonical path + representation rights-withdrawal checks across
 *   every source dependency, failing closed with ZERO DB writes if any source is
 *   withdrawn or suppressed.
 * - Enforces authoritative B2 active-subject admission quota when M3 billing is
 *   enabled.
 * - Materializes a real curated learning journey into existing Learn V2 tables
 *   (folder, void, blueprint + revision, milestones, objectives, prerequisite DAG,
 *   open-licensed source identities/snapshots/excerpts/links, portfolio profile,
 *   and optional idempotency receipt) with ZERO schema changes.
 */
export const enrollInStarterTrack = mutation({
  args: {
    slug: v.string(),
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // 1. Fail-closed capability gate FIRST (+0 DB reads/writes while disabled).
    if (!isLearnM3StarterTrackEnrollmentEnabled()) {
      return {
        enabled: false as const,
        policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
        reason: 'm3_starter_track_enrollment_disabled' as const,
      }
    }

    // 2. Cheap pre-DB validation (G-02).
    const idempotencyKey = normalizeOptionalIdempotencyKey(args.idempotencyKey)
    const slug = typeof args.slug === 'string' ? args.slug.trim() : ''

    // 3. Authenticated Learn V2 mutation access + non-tombstoned owner check.
    let observedOwner: Doc<'users'> | null = null
    const userId = await requireLearnV2MutationAccess(ctx, (owner) => {
      observedOwner = owner
    })

    let ownerRow: Doc<'users'> | null = observedOwner
    if (!ownerRow) {
      const ownerRows = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .take(2)
      if (ownerRows.length > 1) {
        throw new LearnAccessError('Duplicate user authority records detected')
      }
      ownerRow = ownerRows[0] ?? null
    }
    if (!ownerRow) {
      throw new LearnAccessError('Owner user record is required for starter track enrollment')
    }
    if (await hasAccountDeletionTombstone(ctx, userId)) {
      throw new LearnAccessError('Account deletion is active or completed')
    }

    // 4. Authoritative server-side manifest resolution (reject unknown/malformed slugs fail-closed).
    if (!isValidStarterTrackSlug(slug)) {
      return {
        enabled: true as const,
        enrolled: false as const,
        policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
        reason: 'unknown_starter_track' as const,
        message: 'Requested starter track was not found.',
      }
    }
    const track = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === slug)
    if (!track) {
      return {
        enabled: true as const,
        enrolled: false as const,
        policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
        reason: 'unknown_starter_track' as const,
        message: 'Requested starter track was not found.',
      }
    }

    // 5. Repeat LIVE canonical path + representation rights-withdrawal checks across
    //    every source dependency BEFORE any writes (G-01 / Invariant #2).
    const sourceAuthorityEntries: Array<{
      readonly source: typeof track.sources[number]
      readonly pathKey: string
      readonly reprKey: string
      readonly pathRevision: number
    }> = []
    let withdrawnSourceCount = 0

    for (const source of track.sources) {
      const [pathAuthority, pathKey, reprKey] = await Promise.all([
        readAuthority(ctx, source.canonicalUrl),
        sourceRightsKey(source.canonicalUrl),
        sourceRepresentationRightsKey(source.canonicalUrl),
      ])
      const reprAuthority = await readRepresentationAuthority(
        ctx,
        source.canonicalUrl,
        pathAuthority?.cache ?? null,
      )
      if (
        !pathAuthority
        || pathAuthority.denied
        || !reprAuthority
        || reprAuthority.denied
        || !pathKey
        || !reprKey
      ) {
        withdrawnSourceCount += 1
        continue
      }
      sourceAuthorityEntries.push({
        source,
        pathKey,
        reprKey,
        pathRevision: pathAuthority.revision,
      })
    }

    if (withdrawnSourceCount > 0) {
      return {
        enabled: true as const,
        enrolled: false as const,
        policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
        reason: 'source_withdrawn_suppressed' as const,
        slug: track.slug,
        withdrawnSourceCount,
        message: 'This starter track is temporarily paused because one or more underlying OER sources are withdrawn or under rights review.',
      }
    }

    // 6. Optional bounded idempotency replay (prevents duplicate voids on retries/double-clicks).
    const requestFingerprint = JSON.stringify({ command: 'enrollInStarterTrack', slug: track.slug })
    if (idempotencyKey !== undefined) {
      const existingReceipts = await ctx.db
        .query('learnLifecycleReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', userId).eq('idempotencyKey', idempotencyKey))
        .take(2)
      if (existingReceipts.length > 1) {
        throw new LearnAccessError('Duplicate lifecycle receipt detected')
      }
      const receipt = existingReceipts[0]
      if (receipt) {
        if (!(await matchesLegacyFingerprint(receipt.requestFingerprint, requestFingerprint))) {
          throw new Error('Idempotency key was already used for a different request')
        }
        const existingVoid = await ctx.db.get(receipt.learningVoidId)
        if (!existingVoid || existingVoid.userId !== userId) {
          throw new Error('Learning Void not found')
        }
        const liveFolder = await getLiveFolder(ctx, userId, existingVoid.folderId)
        if (!liveFolder) {
          throw new Error('Learning Void folder not found')
        }
        return {
          enabled: true as const,
          enrolled: true as const,
          idempotentReplay: true as const,
          policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
          slug: track.slug,
          title: track.title,
          learningVoidId: existingVoid._id,
          folderId: existingVoid.folderId,
          blueprintRevisionId: receipt.blueprintRevisionId ?? null,
          route: `/app/learn/${String(existingVoid._id)}?section=map`,
          milestoneCount: track.milestones.length,
          objectiveCount: track.objectives.length,
          sourceCount: track.sources.length,
          prerequisiteEdgeCount: track.prerequisiteEdges.length,
        }
      }
    }

    // 7. Authoritative B2 active-subject admission quota enforcement when M3 billing is enabled.
    if (isLearnM3BillingEnabled()) {
      const quotaCheck = await evaluateAuthoritativeSubjectEnrollmentInTx(ctx, userId, {
        owner: ownerRow,
      })
      if (quotaCheck.enforced && !quotaCheck.allowed) {
        const limit = quotaCheck.decision.tierSubjectLimit ?? quotaCheck.decision.effectivePortfolioSubjectCeiling
        const reason = quotaCheck.decision.reason === 'portfolio_subject_ceiling_reached'
          ? ('portfolio_subject_ceiling_reached' as const)
          : ('tier_subject_limit_reached' as const)
        return {
          enabled: true as const,
          enrolled: false as const,
          policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
          reason,
          slug: track.slug,
          effectiveTier: quotaCheck.decision.effectiveTier,
          currentActiveSubjects: quotaCheck.decision.currentActiveSubjects,
          limit,
          upgradeRequired: quotaCheck.decision.upgradeRequired,
          message: reason === 'tier_subject_limit_reached'
            ? `Active subject limit reached (${quotaCheck.decision.currentActiveSubjects}/${limit}) for your current plan. Upgrade to Harness Pro or pause an active subject to enroll in ${track.title}.`
            : `Portfolio active subject ceiling reached (${quotaCheck.decision.currentActiveSubjects}/${limit}). Pause or archive a subject before enrolling in another.`,
        }
      }
    }

    // 8. Materialize the curated track-backed learning journey into existing Learn V2 tables.
    const now = Date.now()
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    const folderId = await ctx.db.insert('folders', {
      userId,
      name: track.title,
      description: track.subtitle,
      documentCount: 0,
      updatedAt: now,
    })

    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: track.title,
      status: 'map_review',
      revision: 1,
      ...(idempotencyKey ? { lastIdempotencyKey: idempotencyKey } : {}),
      createdAt: now,
      updatedAt: now,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })

    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'map_review',
      intentVersion: 'learn-v2.blueprint-intent.v1',
      desiredOutcome: `${track.title}: ${track.subtitle}`,
      mode: 'understand',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      sessionMinutes: 25,
      createdAt: now,
      updatedAt: now,
    })

    const snapshotIdByAlias = new Map<string, Id<'learnSourceSnapshots'>>()
    const createdSnapshotIds: Id<'learnSourceSnapshots'>[] = []

    for (const entry of sourceAuthorityEntries) {
      const { source, pathKey, reprKey, pathRevision } = entry
      const contentHash = isNonZeroSha256Hex(source.licenseEvidenceDigest)
        ? `sha256:${source.licenseEvidenceDigest}`
        : `sha256:${await privacyDigest(['starter-track.source.v1', track.slug, source.sourceAlias, source.canonicalUrl])}`

      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'open_database',
        externalKey: `starter-track:${track.slug}:${source.sourceAlias}`,
        canonicalUrl: source.canonicalUrl,
        publicLocator: source.publicLocator,
        privateLocator: source.canonicalUrl,
        title: `${source.title} — ${source.publisher}`,
      })

      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash,
        publicLocator: source.publicLocator,
        privateLocator: source.canonicalUrl,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
        conflictStatus: 'clear',
        trustClassification: 'untrusted_source_data',
        publicRightsKey: pathKey,
        publicRightsRevision: pathRevision,
        rightsKeysIndexed: true as const,
        fetchedAt: now,
        evaluatedAt: now,
        acceptedAt: now,
        createdAt: now,
        updatedAt: now,
      })

      await syncSnapshotRightsKeys(ctx, {
        userId,
        sourceSnapshotId,
        primaryRightsKey: pathKey,
        extraKeys: [reprKey],
        rightsStatus: 'permitted',
        now,
        alreadyMarkedIndexed: true,
      })

      await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId,
        locator: source.publicLocator,
        privateLocator: source.canonicalUrl,
        excerpt: `${source.attribution} (${source.licenseId})`,
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
        publicRightsTracked: true as const,
      })

      snapshotIdByAlias.set(source.sourceAlias, sourceSnapshotId)
      createdSnapshotIds.push(sourceSnapshotId)
    }

    await ctx.db.patch(blueprintRevisionId, {
      generationSupportingSourceSnapshotIds: createdSnapshotIds,
      updatedAt: now,
    })

    const milestoneIdByKey = new Map<string, Id<'learnMilestones'>>()
    for (const milestone of track.milestones) {
      const milestoneId = await ctx.db.insert('learnMilestones', {
        userId,
        blueprintRevisionId,
        stableKey: milestone.key,
        order: milestone.order,
        title: milestone.title,
        description: milestone.description,
      })
      milestoneIdByKey.set(milestone.key, milestoneId)
    }

    const objectiveIdByKey = new Map<string, Id<'learnObjectives'>>()
    let globalObjectiveOrder = 0

    for (const objective of track.objectives) {
      globalObjectiveOrder += 1
      const milestoneId = milestoneIdByKey.get(objective.milestoneKey)
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        stableKey: objective.key,
        ...(milestoneId ? { milestoneId } : {}),
        order: globalObjectiveOrder,
        title: objective.title,
        capability: objective.capability,
        estimatedMinutes: objective.estimatedMinutes,
        depth: objective.depth,
        coverage: 'strong',
        assessmentContract: defaultMapObjectiveContract(),
      })
      objectiveIdByKey.set(objective.key, objectiveId)

      for (const sourceAlias of objective.sourceAliases) {
        const sourceSnapshotId = snapshotIdByAlias.get(sourceAlias)
        if (sourceSnapshotId) {
          await ctx.db.insert('learnObjectiveSources', {
            userId,
            objectiveId,
            sourceSnapshotId,
            coverage: 'strong',
          })
        }
      }
    }

    let prerequisiteEdgeCount = 0
    for (const edge of track.prerequisiteEdges) {
      const fromId = objectiveIdByKey.get(edge.fromObjectiveKey)
      const toId = objectiveIdByKey.get(edge.toObjectiveKey)
      if (fromId && toId) {
        await ctx.db.insert('learnObjectivePrerequisites', {
          userId,
          blueprintRevisionId,
          objectiveId: toId,
          prerequisiteObjectiveId: fromId,
        })
        prerequisiteEdgeCount += 1
      }
    }

    await ctx.db.insert('learnSubjectPortfolioProfiles', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      learningVoidId,
      lifecycle: 'active',
      priority: 'medium',
      targetWeeklyMinutes: track.weeklyMinutes,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })

    if (idempotencyKey !== undefined) {
      await ctx.db.insert('learnLifecycleReceipts', {
        userId,
        learningVoidId,
        idempotencyKey,
        command: 'enrollInStarterTrack',
        requestFingerprint,
        revision: 1,
        status: 'map_review',
        blueprintRevisionId,
        blueprintRevisionOrdinal: 1,
        blueprintRecordRevision: 1,
        createdAt: now,
      })
    }

    return {
      enabled: true as const,
      enrolled: true as const,
      idempotentReplay: false as const,
      policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
      slug: track.slug,
      title: track.title,
      learningVoidId,
      folderId,
      blueprintRevisionId,
      route: `/app/learn/${String(learningVoidId)}?section=map`,
      milestoneCount: track.milestones.length,
      objectiveCount: globalObjectiveOrder,
      sourceCount: createdSnapshotIds.length,
      prerequisiteEdgeCount,
    }
  },
})
