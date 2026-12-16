import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  FLAGSHIP_STARTER_TRACKS,
  isNonZeroSha256Hex,
  STARTER_TRACK_RIGHTS_POLICY_VERSION,
} from '../shared/learn-m3-starter-tracks'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../shared/learn-m2-capabilities'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../shared/learn-phase-e-capabilities'
import { LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION } from '../shared/learn-v2-blueprint'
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
  hasRedirectHopGrants,
  isRightsGrantWithdrawn,
  readAuthority,
  readRepresentationAuthority,
  sourceContentKey,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  sourceRightsMetadataKey,
  syncSnapshotRightsKeys,
  type StoredRightsGrant,
} from './lib/learnPhaseGSourceAuthority'
import { requireLearnV2MutationAccess } from './lib/learnV2Access'
import { resolveProspectiveBlueprintAssessmentContractVersion } from './lib/learnV2BlueprintAssessmentPolicy'
import { defaultMapObjectiveContract } from './lib/learnV2MapEdit'
import { isPhaseDTeachingRuntimeActive } from './lib/learnV2PhaseDCanvasProjection'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { matchesLegacyFingerprint } from './lib/learnV2ResponsePrivacy'
import { LEARN_TEACHING_CONTRACTS } from './lib/learnV2TeachingEpochContract'
import { getFrozenLearnTeachingEpoch } from './lib/learnV2TeachingEpochRegistry'
import {
  LEGACY_TEACHING_REGISTRATION,
  observeRootTeachingAccount,
  resolveExistingTeaching,
  resolveRootTeaching,
  sameTeachingExecutionRef,
  toStoredLearnTeachingExecutionRef,
  type LearnTeachingRegistrationMode,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'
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

function resolveStarterTrackTeachingExecution(owner: Doc<'users'>): {
  readonly registration: LearnTeachingRegistrationMode
  readonly teachingExecutionRef?: StoredLearnTeachingExecutionRef
} {
  const account = observeRootTeachingAccount(owner)
  if (account === 'invalid') {
    throw new LearnAccessError('Teaching membership is invalid')
  }
  let registration: LearnTeachingRegistrationMode = LEGACY_TEACHING_REGISTRATION
  if (
    isPhaseDTeachingRuntimeActive()
    && account.kind === 'observed'
    && account.membership?.arm === 'treatment'
  ) {
    const epoch = getFrozenLearnTeachingEpoch(
      account.membership.ref.epochId,
      account.membership.ref.digest,
    )
    const contract = epoch && epoch.arm === 'treatment'
      ? LEARN_TEACHING_CONTRACTS.find(candidate => epoch.supportedContracts.includes(candidate))
      : undefined
    if (contract) {
      registration = { kind: 'versioned', contract }
    }
  }
  const decision = resolveRootTeaching({
    operation: 'create_void',
    owner,
    registration,
  })
  if (registration.kind === 'versioned') {
    if (decision.kind === 'treatment') {
      return {
        registration,
        teachingExecutionRef: toStoredLearnTeachingExecutionRef(decision.ref),
      }
    }
    if (decision.kind === 'dev') {
      return { registration: LEGACY_TEACHING_REGISTRATION }
    }
    throw new LearnAccessError('Starter track enrollment is unavailable for this teaching cohort')
  }
  if (decision.kind !== 'dev') {
    throw new LearnAccessError('Starter track enrollment is unavailable for this teaching cohort')
  }
  return { registration }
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
    const teachingScope = resolveStarterTrackTeachingExecution(ownerRow)
    const teachingExecutionRef = teachingScope.teachingExecutionRef
    const teachingStamp = teachingExecutionRef ? { teachingExecutionRef } : {}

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
    //    every source dependency BEFORE any writes (G-01 / Invariant #2), and detect
    //    whether each source already has live verified canonical ingestion in
    //    `phaseGSharedPublicSources` vs. remains `pending_live_ingestion` metadata.
    const now = Date.now()
    type VerifiedCanonicalStarterSource = {
      readonly rawContentHash: string
      readonly verifiedExcerpt: string
      readonly publicLocator: string
      readonly contentType: 'text/html' | 'text/plain' | 'application/pdf'
      readonly rightsProvenance: 'link_license' | 'html_license'
      readonly verifiedAt: number
      readonly publicAccess: {
        readonly submitted: StoredRightsGrant
        readonly fetched: StoredRightsGrant
        readonly hops: StoredRightsGrant[]
        readonly rightsMetadataHash: string
      }
      readonly primaryRightsKey: string
      readonly primaryRightsRevision: number
      readonly hasRedirectHops: boolean
    }
    const sourceAuthorityEntries: Array<{
      readonly source: typeof track.sources[number]
      readonly pathKey: string
      readonly reprKey: string
      readonly reprRevision: number
      readonly verifiedCanonical: VerifiedCanonicalStarterSource | null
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

      let verifiedCanonical: VerifiedCanonicalStarterSource | null = null
      const cache = pathAuthority.cache
      if (
        cache
        && cache.rightsStatus === 'permitted'
        && cache.expiresAt > now
        && (cache.rightsProvenance === 'link_license' || cache.rightsProvenance === 'html_license')
        && cache.verifiedExcerpt.trim().length > 0
        && pathAuthority.root
        && pathAuthority.root.rightsStatus === 'permitted'
        && reprAuthority.root
        && reprAuthority.root.rightsStatus === 'permitted'
      ) {
        const normalizedDigest = cache.contentHash.trim().toLowerCase().replace(/^sha256:/u, '')
        if (isNonZeroSha256Hex(normalizedDigest)) {
          const expectedContentKey = await sourceContentKey(normalizedDigest)
          const pathRootHasLegacyContent = pathAuthority.root.contentHash.trim().length > 0
          const resolvedMetadataHash = reprAuthority.rightsMetadataHash
            ?? cache.rightsMetadataHash
            ?? await sourceRightsMetadataKey({
              rightsProvenance: cache.rightsProvenance,
              license: cache.license,
              licenseUrl: cache.licenseUrl,
            })
          const contentAgrees = reprAuthority.contentKey === expectedContentKey
            && (!pathRootHasLegacyContent || pathAuthority.contentKey === expectedContentKey)
          const metadataAgrees = (!reprAuthority.rightsMetadataHash || reprAuthority.rightsMetadataHash === resolvedMetadataHash)
            && (!pathRootHasLegacyContent || !pathAuthority.rightsMetadataHash || pathAuthority.rightsMetadataHash === resolvedMetadataHash)
            && (!cache.rightsMetadataHash || cache.rightsMetadataHash === resolvedMetadataHash)

          if (contentAgrees && metadataAgrees) {
            const pathGrant: StoredRightsGrant = pathRootHasLegacyContent
              ? { key: pathAuthority.key, revision: pathAuthority.revision }
              : { key: pathAuthority.key, revision: pathAuthority.revision, pathOnly: true }
            const reprGrant: StoredRightsGrant = {
              key: reprAuthority.key,
              revision: reprAuthority.revision,
            }
            const hopsMap = new Map<string, StoredRightsGrant>()
            hopsMap.set(pathGrant.key, pathGrant)
            hopsMap.set(reprGrant.key, reprGrant)
            for (const grant of cache.rightsGrants ?? []) {
              if (!hopsMap.has(grant.key)) {
                hopsMap.set(grant.key, grant)
              }
            }
            const hops = [...hopsMap.values()]
            let allGrantsLive = true
            for (const hop of hops) {
              if (await isRightsGrantWithdrawn(
                ctx,
                hop,
                hop.pathOnly ? undefined : expectedContentKey,
                hop.pathOnly ? undefined : resolvedMetadataHash,
              )) {
                allGrantsLive = false
                break
              }
            }
            if (allGrantsLive) {
              verifiedCanonical = {
                rawContentHash: normalizedDigest,
                verifiedExcerpt: cache.verifiedExcerpt.trim(),
                publicLocator: cache.publicLocator || source.publicLocator,
                contentType: cache.contentType,
                rightsProvenance: cache.rightsProvenance,
                verifiedAt: cache.verifiedAt,
                publicAccess: {
                  submitted: pathGrant,
                  fetched: pathGrant,
                  hops,
                  rightsMetadataHash: resolvedMetadataHash,
                },
                primaryRightsKey: reprAuthority.key,
                primaryRightsRevision: reprAuthority.revision,
                hasRedirectHops: hasRedirectHopGrants(hops),
              }
            }
          }
        }
      }

      sourceAuthorityEntries.push({
        source,
        pathKey,
        reprKey,
        reprRevision: reprAuthority.revision,
        verifiedCanonical,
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
        if (hasStoredPilotScope(receipt)) {
          throw new LearnAccessError('Learning Void is unavailable')
        }
        const priorDecision = resolveExistingTeaching({
          rawRefs: [receipt.teachingExecutionRef],
          registration: teachingScope.registration,
          pilotAllows: !hasStoredPilotScope(receipt),
        })
        if (
          teachingScope.registration.kind === 'legacy'
            ? priorDecision.kind !== 'dev'
            : (priorDecision.kind !== 'treatment'
              || !teachingExecutionRef
              || !sameTeachingExecutionRef(priorDecision.ref, teachingExecutionRef))
        ) {
          throw new LearnAccessError('Learning Void is unavailable')
        }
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
        const existingBlueprint = receipt.blueprintRevisionId
          ? await ctx.db.get(receipt.blueprintRevisionId)
          : null
        if (
          receipt.blueprintRevisionId
          && (!existingBlueprint || existingBlueprint.userId !== userId || existingBlueprint.learningVoidId !== existingVoid._id)
        ) {
          throw new Error('Blueprint revision not found')
        }
        if (
          hasStoredPilotScope(receipt)
          || hasStoredPilotScope(existingVoid)
          || hasStoredPilotScope(liveFolder)
          || (existingBlueprint && hasStoredPilotScope(existingBlueprint))
        ) {
          throw new LearnAccessError('Learning Void is unavailable')
        }
        const replayDecision = resolveExistingTeaching({
          rawRefs: [
            receipt.teachingExecutionRef,
            existingVoid.teachingExecutionRef,
            ...(existingBlueprint ? [existingBlueprint.teachingExecutionRef] : []),
          ],
          registration: teachingScope.registration,
          pilotAllows: !hasStoredPilotScope(receipt)
            && !hasStoredPilotScope(existingVoid)
            && !hasStoredPilotScope(liveFolder)
            && (!existingBlueprint || !hasStoredPilotScope(existingBlueprint)),
        })
        if (
          teachingScope.registration.kind === 'legacy'
            ? replayDecision.kind !== 'dev'
            : (replayDecision.kind !== 'treatment'
              || !teachingExecutionRef
              || !sameTeachingExecutionRef(replayDecision.ref, teachingExecutionRef))
        ) {
          throw new LearnAccessError('Learning Void is unavailable')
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

    // 7. Fail closed with explicit retry when no verified canonical live cache exists
    //    (or fewer than 3 capabilities are backed by verified canonical sources), so cold
    //    enrollment NEVER creates an uncalibratable quota-consuming subject (B4 / Invariant #4).
    const verifiedSourceAliases = new Set(
      sourceAuthorityEntries
        .filter(entry => entry.verifiedCanonical !== null)
        .map(entry => entry.source.sourceAlias),
    )
    const verifiedSourceCount = verifiedSourceAliases.size
    const pendingSourceCount = sourceAuthorityEntries.length - verifiedSourceCount
    const calibratableObjectiveCount = track.objectives.filter(objective =>
      objective.sourceAliases.some(alias => verifiedSourceAliases.has(alias)),
    ).length
    const MIN_STARTER_CALIBRATION_OBJECTIVES = 3

    if (verifiedSourceCount === 0 || calibratableObjectiveCount < MIN_STARTER_CALIBRATION_OBJECTIVES) {
      return {
        enabled: true as const,
        enrolled: false as const,
        policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
        code: 'starter_sources_pending_ingestion' as const,
        reason: 'starter_sources_pending_ingestion' as const,
        retryable: true as const,
        slug: track.slug,
        verifiedSourceCount,
        pendingSourceCount,
        calibratableObjectiveCount,
        minimumCalibrationObjectives: MIN_STARTER_CALIBRATION_OBJECTIVES,
        message: verifiedSourceCount === 0
          ? `Open-licensed source verification for ${track.title} is still in progress. Retry enrollment shortly or start a custom subject plan now — no subject slot was used.`
          : `Additional open-licensed source verification for ${track.title} is still in progress (${calibratableObjectiveCount}/${MIN_STARTER_CALIBRATION_OBJECTIVES} calibratable capabilities verified). Retry enrollment shortly or start a custom subject plan now — no subject slot was used.`,
      }
    }

    // 8. Authoritative B2 active-subject + total-portfolio admission quota enforcement when M3 billing is enabled.
    if (isLearnM3BillingEnabled()) {
      const quotaCheck = await evaluateAuthoritativeSubjectEnrollmentInTx(ctx, userId, {
        owner: ownerRow,
        creatingNewSubject: true,
        nowMs: now,
      })
      if (quotaCheck.enforced && !quotaCheck.allowed) {
        const reason = quotaCheck.decision.reason === 'portfolio_subject_ceiling_reached'
          ? ('portfolio_subject_ceiling_reached' as const)
          : ('tier_subject_limit_reached' as const)
        const limit = reason === 'portfolio_subject_ceiling_reached'
          ? quotaCheck.decision.effectivePortfolioSubjectCeiling
          : (quotaCheck.decision.tierSubjectLimit ?? quotaCheck.decision.effectivePortfolioSubjectCeiling)
        const observedCount = reason === 'portfolio_subject_ceiling_reached'
          ? (quotaCheck.decision.currentTotalSubjects ?? quotaCheck.decision.currentActiveSubjects)
          : quotaCheck.decision.currentActiveSubjects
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
            ? `Active subject limit reached (${observedCount}/${limit}) for your current plan. Upgrade to Harness Pro or pause an active subject to enroll in ${track.title}.`
            : `Portfolio subject ceiling reached (${observedCount}/${limit}). Archive or remove a subject before enrolling in another.`,
        }
      }
    }

    // 8. Materialize the curated track-backed learning journey into existing Learn V2 tables.
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    const folderId = await ctx.db.insert('folders', {
      userId,
      name: track.title,
      description: track.subtitle,
      documentCount: 0,
      updatedAt: now,
    })

    const assessmentContractVersion = resolveProspectiveBlueprintAssessmentContractVersion(
      teachingExecutionRef ? [teachingExecutionRef] : [],
    )

    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: track.title,
      status: 'map_review',
      revision: 1,
      ...(idempotencyKey ? { lastIdempotencyKey: idempotencyKey } : {}),
      ...teachingStamp,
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
      ...(assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        ? { generatorVersion: LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION }
        : {}),
      ...teachingStamp,
      createdAt: now,
      updatedAt: now,
    })

    const sourceStateByAlias = new Map<string, {
      readonly sourceSnapshotId: Id<'learnSourceSnapshots'>
      readonly verified: boolean
    }>()
    const createdSnapshotIds: Id<'learnSourceSnapshots'>[] = []
    const verifiedSnapshotIds: Id<'learnSourceSnapshots'>[] = []

    for (const entry of sourceAuthorityEntries) {
      const { source, pathKey, reprKey, reprRevision, verifiedCanonical } = entry

      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'open_database',
        externalKey: `starter-track:${track.slug}:${source.sourceAlias}`,
        canonicalUrl: source.canonicalUrl,
        publicLocator: verifiedCanonical?.publicLocator ?? source.publicLocator,
        privateLocator: source.canonicalUrl,
        title: `${source.title} — ${source.publisher}`,
      })

      if (verifiedCanonical) {
        // Live verified canonical ingestion exists in `phaseGSharedPublicSources`:
        // bind actual canonical digest, verified excerpt, and live `publicAccess` grants.
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId,
          sourceIdentityId,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          contentHash: verifiedCanonical.rawContentHash,
          sourceRevision: `sha256:${verifiedCanonical.rawContentHash}`,
          publicLocator: verifiedCanonical.publicLocator,
          privateLocator: source.canonicalUrl,
          contentType: verifiedCanonical.contentType,
          rightsStatus: 'permitted',
          rightsProvenance: verifiedCanonical.rightsProvenance,
          rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
          conflictStatus: 'clear',
          trustClassification: 'untrusted_source_data',
          publicAccess: verifiedCanonical.publicAccess,
          publicRightsKey: verifiedCanonical.primaryRightsKey,
          publicRightsRevision: verifiedCanonical.primaryRightsRevision,
          rightsKeysIndexed: true as const,
          ...(verifiedCanonical.hasRedirectHops ? { hasRedirectHops: true as const } : {}),
          fetchedAt: verifiedCanonical.verifiedAt,
          evaluatedAt: verifiedCanonical.verifiedAt,
          acceptedAt: now,
          createdAt: now,
          updatedAt: now,
        })

        await syncSnapshotRightsKeys(ctx, {
          userId,
          sourceSnapshotId,
          publicAccess: verifiedCanonical.publicAccess,
          primaryRightsKey: verifiedCanonical.primaryRightsKey,
          rightsStatus: 'permitted',
          now,
          alreadyMarkedIndexed: true,
        })

        await ctx.db.insert('learnSourceExcerpts', {
          userId,
          sourceSnapshotId,
          locator: verifiedCanonical.publicLocator,
          privateLocator: source.canonicalUrl,
          excerpt: verifiedCanonical.verifiedExcerpt,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
          publicRightsTracked: true as const,
        })

        sourceStateByAlias.set(source.sourceAlias, { sourceSnapshotId, verified: true })
        createdSnapshotIds.push(sourceSnapshotId)
        verifiedSnapshotIds.push(sourceSnapshotId)
      }
      else {
        // `pending_live_ingestion` source without verified canonical ingestion:
        // preserve strictly as non-T0 candidate metadata (never accepted, never permitted,
        // zero synthetic content hash, zero fake attribution-as-excerpt).
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId,
          sourceIdentityId,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'candidate',
          effectiveStatus: 'candidate',
          publicLocator: source.publicLocator,
          privateLocator: source.canonicalUrl,
          rightsStatus: 'unknown',
          rightsProvenance: 'none',
          rightsPolicyVersion: STARTER_TRACK_RIGHTS_POLICY_VERSION,
          trustClassification: 'untrusted_source_data',
          publicRightsKey: reprKey,
          publicRightsRevision: reprRevision,
          rightsKeysIndexed: true as const,
          createdAt: now,
          updatedAt: now,
        })

        await syncSnapshotRightsKeys(ctx, {
          userId,
          sourceSnapshotId,
          primaryRightsKey: reprKey,
          extraKeys: [pathKey],
          rightsStatus: 'unknown',
          now,
          alreadyMarkedIndexed: true,
        })

        sourceStateByAlias.set(source.sourceAlias, { sourceSnapshotId, verified: false })
        createdSnapshotIds.push(sourceSnapshotId)
      }
    }

    if (verifiedSnapshotIds.length > 0) {
      await ctx.db.patch(blueprintRevisionId, {
        generationSupportingSourceSnapshotIds: verifiedSnapshotIds,
        updatedAt: now,
      })
    }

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
      const linkedSources = objective.sourceAliases
        .map(alias => sourceStateByAlias.get(alias))
        .filter((item): item is { readonly sourceSnapshotId: Id<'learnSourceSnapshots'>, readonly verified: boolean } => item !== undefined)
      const verifiedLinkCount = linkedSources.filter(item => item.verified).length
      const objectiveCoverage: 'strong' | 'partial' | 'gap' = verifiedLinkCount === 0
        ? 'gap'
        : verifiedLinkCount === linkedSources.length
          ? 'strong'
          : 'partial'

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
        coverage: objectiveCoverage,
        ...(objectiveCoverage === 'gap' ? { gapReason: 'Pending live canonical source ingestion' } : {}),
        assessmentContract: defaultMapObjectiveContract(assessmentContractVersion),
      })
      objectiveIdByKey.set(objective.key, objectiveId)

      for (const linked of linkedSources) {
        await ctx.db.insert('learnObjectiveSources', {
          userId,
          objectiveId,
          sourceSnapshotId: linked.sourceSnapshotId,
          coverage: linked.verified ? 'strong' : 'gap',
        })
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
        ...teachingStamp,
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
      verifiedSourceCount: verifiedSnapshotIds.length,
      pendingSourceCount: createdSnapshotIds.length - verifiedSnapshotIds.length,
      masteryAuthorityReady: createdSnapshotIds.length > 0 && verifiedSnapshotIds.length === createdSnapshotIds.length,
      prerequisiteEdgeCount,
    }
  },
})
