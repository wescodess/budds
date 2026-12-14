import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  LEARN_RICH_CONTENT_VERSION,
  learnRichContentToPlainText,
  type LearnRichContentBody,
} from '../../shared/learn-rich-content'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  LEARN_V2_FORMATIVE_STAGES,
  expandCompactFormativeStageStatus,
  type LearnFormativeStageDeliveryEntry,
  type LearnSessionStageDeliveryState,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '../../shared/learn-v2-formative'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  detectPrivateRubricEcho,
  type LearnRubricEchoTextEntry,
} from '../../shared/learn-v2-rubric-echo-guard'
import {
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  hasExactServerIssuedLearnV2SurfaceIds,
  type LearnV2CaseRole,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../../shared/learn-v2-session-content'
import { learnWorkloadTreatmentValidator } from '../../shared/learn-v2-scheduling'
import {
  LEARN_V2_TEACHING_API_VERSION,
  learnCanvasTeachingProjectionSchema,
  learnPublicT1AttributionSchema,
  learnTodayTeachingProjectionSchema,
  type LearnCanvasTeachingProjection,
  type LearnTodayTeachingProjection,
} from '../../shared/learn-v2-teaching-api'
import {
  learnClaimEvidenceGroupValidator,
  learnClaimProvenanceTierValidator,
  learnRetrievalStatusValidator,
  learnSurfaceCaseRoleValidator,
  learnSurfaceReleaseBoundaryValidator,
  learnSurfaceRoleValidator,
  learnTeachingPurposeValidator,
} from '../../shared/learn-v2-teaching-storage-manifest'
import {
  projectPhaseDV2SessionContentForOwner,
  type PhaseDV2ProjectionInternals,
} from '../learnV2SessionContent'
import { getLiveFolder } from './folderAncestry'
import { isProspectivePhaseDSession } from './learnV2ApplicationAuthority'
import { isLearnV2ContentEvidenceReady } from './learnV2ContentEvidenceReady'
import { isContentPublicSourceAuthorityRequired, verifySessionContentPublicSourcesLive } from './learnPhaseGDownstreamAuthority'
import { readFormativeStageStateForOwner } from './learnV2FormativeFeedback'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { retainedResponsePayload } from './learnV2ResponsePrivacy'
import { isPhaseDProgressionEnabled } from './learnV2RevisionReplacement'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import {
  observeRootTeachingAccount,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'
import {
  getFrozenLearnTeachingEpoch,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './learnV2TeachingEpochRegistry'

type ReadCtx = QueryCtx | MutationCtx
type Flow = 'today' | 'canvas'

const MAX_FORMATIVE_SLOTS_READ = 16
const MAX_SESSION_BLOCKS_READ = 16
const MAX_SESSION_CLAIMS_READ = 32
const MAX_SUPPORTS_PER_CLAIM = 8
const MAX_SESSION_OPPORTUNITIES_READ = 16

const FORMATIVE_STAGE_SET = new Set<string>(LEARN_V2_FORMATIVE_STAGES)

/**
 * True whenever Phase D teaching epochs or Phase D progression admission are
 * active in this runtime. When false (default-off), ordinary non-Phase-D paths
 * MUST avoid extra `users` / Phase D DB reads to preserve strict zero-cost-delta
 * off-parity while still failing closed on any prospective Phase D record.
 */
export function isPhaseDTeachingRuntimeActive(): boolean {
  return Boolean(HAS_APPROVED_LEARN_TEACHING_EPOCHS || LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission)
}

export type CallerPhaseDEligibility =
  | { readonly kind: 'corrupt_membership', readonly phaseDEnabled: false }
  | { readonly kind: 'baseline_locked', readonly phaseDEnabled: false }
  | { readonly kind: 'treatment_unapproved', readonly phaseDEnabled: false }
  | {
    readonly kind: 'disabled'
    readonly phaseDEnabled: false
    readonly treatmentRef: StoredLearnTeachingExecutionRef | null
  }
  | {
    readonly kind: 'eligible'
    readonly phaseDEnabled: true
    readonly treatmentRef: StoredLearnTeachingExecutionRef | null
  }

/**
 * Resolves whether a caller may enter Phase D progression on a surface.
 * - Corrupt teaching membership always fails closed.
 * - Explicit `baseline` accounts NEVER receive Phase D even if flags are on
 *   or if the learner switches capability/wrapper.
 * - Explicit `treatment` accounts require their pinned epoch to remain frozen
 *   and approved in the registry.
 * - Master `phaseDAdmission` is always enforced before `phaseDCanvasAdmission`
 *   through `isPhaseDProgressionEnabled(flow)`.
 */
export function resolveCallerPhaseDEligibility(
  owner: Doc<'users'> | null | undefined,
  flow: Flow,
): CallerPhaseDEligibility {
  const observed = observeRootTeachingAccount(owner)
  if (observed === 'invalid') {
    return { kind: 'corrupt_membership', phaseDEnabled: false }
  }
  if (observed.kind === 'observed' && observed.membership?.arm === 'baseline') {
    return { kind: 'baseline_locked', phaseDEnabled: false }
  }
  let treatmentRef: StoredLearnTeachingExecutionRef | null = null
  if (observed.kind === 'observed' && observed.membership?.arm === 'treatment') {
    const ref = observed.membership.ref
    if (getFrozenLearnTeachingEpoch(ref.epochId, ref.digest) === null) {
      return { kind: 'treatment_unapproved', phaseDEnabled: false }
    }
    treatmentRef = {
      version: ref.version,
      kind: ref.kind,
      epochId: ref.epochId,
      digest: ref.digest,
    }
  }
  if (!isPhaseDProgressionEnabled(flow)) {
    return { kind: 'disabled', phaseDEnabled: false, treatmentRef }
  }
  return { kind: 'eligible', phaseDEnabled: true, treatmentRef }
}

/**
 * Returns true when an endpoint MUST fail closed for the supplied caller and
 * session/content pair (corrupt membership, Phase D disabled on a prospective
 * Phase D session, baseline learner hitting a Phase D session, unapproved
 * treatment epoch, or mismatched stored treatment epoch reference).
 */
export function shouldFailClosedOnPhaseDRecord(
  owner: Doc<'users'> | null | undefined,
  flow: Flow,
  session: Pick<Doc<'studySessions'>, 'formativeStageState' | 'teachingPurpose' | 'teachingExecutionRef'> | null | undefined,
  content?: Pick<Doc<'sessionContent'>, 'contentVersion' | 'teachingAvailability' | 'assessmentEligibility' | 'teachingExecutionRef'> | null,
): boolean {
  // Default-off zero-extra-read path: caller omitted `owner` lookup while runtime is off.
  // Ordinary legacy records pass with zero extra DB reads; prospective Phase D records still fail closed.
  if (owner === undefined && !isPhaseDTeachingRuntimeActive()) {
    return Boolean(session && isProspectivePhaseDSession(session, content))
  }
  const eligibility = resolveCallerPhaseDEligibility(owner, flow)
  if (eligibility.kind === 'corrupt_membership') return true
  if (!session || !isProspectivePhaseDSession(session, content)) {
    return false
  }
  if (!eligibility.phaseDEnabled) return true
  if (
    content !== null
    && content !== undefined
    && !sameStoredTeachingRef(session.teachingExecutionRef, content.teachingExecutionRef)
  ) {
    return true
  }
  if (eligibility.treatmentRef !== null) {
    if (!sameStoredTeachingRef(session.teachingExecutionRef, eligibility.treatmentRef)) {
      return true
    }
    if (
      content !== null
      && content !== undefined
      && !sameStoredTeachingRef(content.teachingExecutionRef, eligibility.treatmentRef)
    ) {
      return true
    }
  }
  else {
    if (session.teachingExecutionRef !== undefined || content?.teachingExecutionRef !== undefined) {
      return true
    }
  }
  if (
    session.teachingExecutionRef
    && getFrozenLearnTeachingEpoch(session.teachingExecutionRef.epochId, session.teachingExecutionRef.digest) === null
  ) {
    return true
  }
  if (
    content?.teachingExecutionRef
    && getFrozenLearnTeachingEpoch(content.teachingExecutionRef.epochId, content.teachingExecutionRef.digest) === null
  ) {
    return true
  }
  return false
}

export type PhaseDPublicT1Attribution = {
  canonicalLocator: string
  attributionLabel: string
}

export type PhaseDProjectedSurface = {
  surfaceId: string
  role: LearnTeachingSurfaceRole
  path: string
  targetObjectiveId: Id<'learnObjectives'>
  caseRole: LearnV2CaseRole
  caseAlias?: string
  releaseBoundary: Doc<'sessionContentBlocks'>['releaseBoundary']
  provenanceTier: 'T0_accepted_evidence' | 'T1_fetched_attributed' | 'T2_illustrative_synthesis'
  provenanceLabel: 'source_checked' | 'fetched_attributed' | 'not_source_checked'
  t1Attribution: PhaseDPublicT1Attribution | null
  richContentVersion: typeof LEARN_RICH_CONTENT_VERSION
  body: LearnRichContentBody
  plainText: string
  claimOrders: number[]
  comparisonGuide: LearnV2ComparisonGuideMetadata | null
  fadedPracticePrompt: { totalSteps: number, suppliedStepCount: number, omittedStepIndexes: number[] } | null
  fadedPracticeGuide: LearnV2FadedPracticeMetadata | null
}

export type PhaseDWithheldSurface = {
  role: LearnTeachingSurfaceRole
  releaseBoundary: Doc<'sessionContentBlocks'>['releaseBoundary']
  reasonCode: 'test_open' | 'not_delivered' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable' | 'unavailable'
}

export type PhaseDPublicClaim = {
  order: number
  claim: string
  provenanceTier: 'T0_accepted_evidence' | 'T1_fetched_attributed' | 'T2_illustrative_synthesis'
  evidenceGroup: 'primary' | 'retrieval'
  targetObjectiveId: Id<'learnObjectives'>
  sourceCount: number
  t1Attribution: PhaseDPublicT1Attribution | null
  surfaceRoles: LearnTeachingSurfaceRole[]
}

export type PhaseDProjectedFormativeSlot = {
  stage: LearnV2FormativeStage
  responseSlotId: Id<'learnResponseSlots'>
  slotRevision: number
  status: Doc<'learnResponseSlots'>['status']
  targetObjectiveId: Id<'learnObjectives'>
  submissionId: Id<'learnResponses'> | null
  acceptedAt: number | null
  bodyAvailability: 'none' | 'available' | 'purged' | 'unavailable'
  submittedText?: string
  guideGrant: {
    deliveryExposureId: Id<'learnAssessmentExposures'>
    guideRevision: number
    guideDigest: string
    releasedAt: number
  } | null
}

export type PhaseDCanvasTeachingProjection = {
  contentVersion: typeof LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  sessionContentId: Id<'sessionContent'>
  contentRevision: number
  purpose: NonNullable<Doc<'studySessions'>['teachingPurpose']>
  workload: {
    treatment: NonNullable<Doc<'studySessions'>['workloadTreatment']>
    effectiveDurationMinutes: number
    originalEstimatedMinutes: number
  }
  teachingAvailability: 't0_backed' | 'teaching_only_t1_t2'
  assessmentEligibility: 'eligible_t0' | 'ineligible_no_t0'
  retrievalState:
    | { status: 'selected', targetObjectiveId: Id<'learnObjectives'> }
    | { status: 'not_applicable_no_prior_teaching', marker: string }
    | { status: 'retrieval_evidence_unavailable' }
    | { status: 'retrieval_target_unknown' }
  objectiveMetadata: {
    objectiveId: Id<'learnObjectives'>
    title: string
    capability: string
    depth: Doc<'learnObjectives'>['depth']
  }
  scheduleMetadata: {
    studySessionId: Id<'studySessions'>
    scheduledStartAt: number
    scheduledEndAt?: number
    timezone: string
    placementKind?: Doc<'studySessions'>['placementKind']
    followUpReason: NonNullable<Doc<'studySessions'>['followUpReason']>
  }
  formativeStage: {
    currentStage: string
    retrievalApplicability: NonNullable<Doc<'sessionContent'>['retrievalApplicability']>
    applicationReady: boolean
    applicationBlockingReasons: string[]
    applicationSealed: boolean
    activeTestOpen: boolean
    compactStageState: NonNullable<Doc<'studySessions'>['formativeStageState']> | null
  }
  teachingEpoch: { epochId: string, digest: string } | null
  applicationSubmissionId: Id<'learnResponses'> | null
  surfaces: PhaseDProjectedSurface[]
  withheldSurfaces: PhaseDWithheldSurface[]
  claims: PhaseDPublicClaim[]
  formativeSlots: PhaseDProjectedFormativeSlot[]
  releasedSourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}

const learnRichContentSegmentValidator = v.union(
  v.object({
    kind: v.literal('markdown'),
    source: v.string(),
    claimOrders: v.array(v.number()),
  }),
  v.object({
    kind: v.literal('mermaid'),
    source: v.string(),
    description: v.string(),
    claimOrders: v.array(v.number()),
  }),
)

const learnRichContentBodyValidator = v.object({
  version: v.literal(LEARN_RICH_CONTENT_VERSION),
  segments: v.array(learnRichContentSegmentValidator),
})

const learnPublicT1AttributionValidator = v.object({
  canonicalLocator: v.string(),
  attributionLabel: v.string(),
})

const learnPublicComparisonGuideValidator = v.object({
  feedbackMode: v.literal('reference_comparison'),
  evaluationStatus: v.literal('not_evaluated'),
  essentialPoints: v.array(v.string()),
})

const learnPublicFadedPracticePromptValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
})

const learnPublicFadedPracticeGuideValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
  finalStepSummary: v.string(),
})

const learnFormativeStageDeliveryEntryValidator = v.object({
  status: v.union(
    v.literal('not_applicable'),
    v.literal('pending_delivery'),
    v.literal('delivered_awaiting_response'),
    v.literal('response_accepted_guide_released'),
    v.literal('awaiting_application_seal'),
    v.literal('blocked_unknown_target'),
    v.literal('withheld_test_open'),
  ),
  responseSlotId: v.optional(v.id('learnResponseSlots')),
  submissionId: v.optional(v.id('learnResponses')),
  guideReleasedAt: v.optional(v.number()),
  guideDeliveryExposureId: v.optional(v.id('learnAssessmentExposures')),
})

const learnSessionStageDeliveryStateValidator = v.object({
  version: v.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
  currentStage: v.union(
    v.literal('retrieval'),
    v.literal('prediction'),
    v.literal('explanation'),
    v.literal('worked_example'),
    v.literal('practice'),
    v.literal('independent_application'),
    v.literal('teach_back'),
    v.literal('completed'),
  ),
  retrievalApplicability: learnRetrievalStatusValidator,
  activeTestOpen: v.boolean(),
  applicationSealed: v.boolean(),
  applicationSubmissionId: v.optional(v.id('learnResponses')),
  stages: v.object({
    retrieval: learnFormativeStageDeliveryEntryValidator,
    prediction: learnFormativeStageDeliveryEntryValidator,
    practice: learnFormativeStageDeliveryEntryValidator,
    teach_back: learnFormativeStageDeliveryEntryValidator,
  }),
})

export const learnTodayTeachingAvailableValidator = v.object({
  version: v.literal(LEARN_V2_TEACHING_API_VERSION),
  player: v.literal('today'),
  status: v.literal('available'),
  studySessionId: v.id('studySessions'),
  contentVersion: v.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  purpose: learnTeachingPurposeValidator,
  workload: learnWorkloadTreatmentValidator,
  teachingAvailability: v.union(v.literal('t0_backed'), v.literal('teaching_only_t1_t2')),
  assessmentEligibility: v.union(v.literal('eligible_t0'), v.literal('ineligible_no_t0')),
  objectiveMetadata: v.object({
    objectiveId: v.id('learnObjectives'),
    title: v.string(),
    capability: v.string(),
  }),
  scheduleMetadata: v.object({
    nextReviewAt: v.union(v.number(), v.null()),
    reviewState: v.union(v.literal('scheduled'), v.literal('not_scheduled'), v.literal('completed')),
  }),
  retrievalState: v.union(
    v.object({ status: v.literal('selected'), targetObjectiveId: v.id('learnObjectives') }),
    v.object({
      status: v.literal('not_applicable_no_prior_teaching'),
      briefMarker: v.union(v.literal('no_prior_target'), v.literal('entry_recall')),
    }),
    v.object({ status: v.literal('retrieval_target_unknown') }),
  ),
  stageState: learnSessionStageDeliveryStateValidator,
  surfaces: v.array(v.object({
    surfaceId: v.string(),
    role: learnSurfaceRoleValidator,
    path: v.string(),
    targetObjectiveId: v.id('learnObjectives'),
    caseRole: learnSurfaceCaseRoleValidator,
    releaseBoundary: learnSurfaceReleaseBoundaryValidator,
    provenanceTier: learnClaimProvenanceTierValidator,
    provenanceLabel: v.union(
      v.literal('source_checked'),
      v.literal('fetched_attributed'),
      v.literal('not_source_checked'),
    ),
    t1Attribution: v.union(learnPublicT1AttributionValidator, v.null()),
    richContentVersion: v.literal(LEARN_RICH_CONTENT_VERSION),
    body: learnRichContentBodyValidator,
    plainText: v.string(),
    claimOrders: v.array(v.number()),
    comparisonGuide: v.union(learnPublicComparisonGuideValidator, v.null()),
    fadedPracticePrompt: v.union(learnPublicFadedPracticePromptValidator, v.null()),
    fadedPracticeGuide: v.union(learnPublicFadedPracticeGuideValidator, v.null()),
  })),
  withheldSurfaces: v.array(v.object({
    role: learnSurfaceRoleValidator,
    releaseBoundary: learnSurfaceReleaseBoundaryValidator,
    reasonCode: v.union(
      v.literal('test_open'),
      v.literal('not_delivered'),
      v.literal('retrieval_target_unknown'),
      v.literal('retrieval_evidence_unavailable'),
      v.literal('unavailable'),
    ),
  })),
  claims: v.array(v.object({
    order: v.number(),
    claim: v.string(),
    provenanceTier: learnClaimProvenanceTierValidator,
    evidenceGroup: learnClaimEvidenceGroupValidator,
    targetObjectiveId: v.id('learnObjectives'),
    sourceCount: v.number(),
    t1Attribution: v.union(learnPublicT1AttributionValidator, v.null()),
  })),
})

export const learnV2JourneyPhaseDSummaryValidator = v.object({
  contentVersion: v.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  purpose: learnTeachingPurposeValidator,
  workload: v.object({
    treatment: learnWorkloadTreatmentValidator,
    effectiveDurationMinutes: v.number(),
    originalEstimatedMinutes: v.number(),
  }),
  teachingAvailability: v.union(v.literal('t0_backed'), v.literal('teaching_only_t1_t2')),
  assessmentEligibility: v.union(v.literal('eligible_t0'), v.literal('ineligible_no_t0')),
  retrievalState: v.union(
    v.object({ status: v.literal('selected'), targetObjectiveId: v.id('learnObjectives') }),
    v.object({ status: v.literal('not_applicable_no_prior_teaching'), marker: v.string() }),
    v.object({ status: v.literal('retrieval_evidence_unavailable') }),
    v.object({ status: v.literal('retrieval_target_unknown') }),
  ),
  formativeStage: v.object({
    currentStage: v.string(),
    retrievalApplicability: learnRetrievalStatusValidator,
    applicationReady: v.boolean(),
    applicationBlockingReasons: v.array(v.string()),
    applicationSealed: v.boolean(),
    activeTestOpen: v.boolean(),
  }),
  releasedSurfaceRoles: v.array(learnSurfaceRoleValidator),
  withheldSurfaceRoles: v.array(learnSurfaceRoleValidator),
  teachingEpoch: v.union(v.object({ epochId: v.string(), digest: v.string() }), v.null()),
})

function isFormativeStage(stage: string): stage is LearnV2FormativeStage {
  return FORMATIVE_STAGE_SET.has(stage)
}

function guideRoleForStage(stage: LearnV2FormativeStage): LearnTeachingSurfaceRole {
  if (stage === 'retrieval') return 'retrieval_guide'
  if (stage === 'prediction') return 'prediction_guide'
  if (stage === 'practice') return 'practice_guide'
  return 'teach_back_guide'
}

type ParsedBlockT1Attribution = {
  publicAttribution: PhaseDPublicT1Attribution
  digest: string
}

function parseBlockT1Attribution(
  block: Doc<'sessionContentBlocks'> | undefined,
): ParsedBlockT1Attribution | null {
  if (!block?.bindingManifestJson) return null
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(block.bindingManifestJson)
  }
  catch {
    return null
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return null
  }
  const rawT1 = (parsedJson as Record<string, unknown>).t1Attribution
  if (!rawT1 || typeof rawT1 !== 'object' || Array.isArray(rawT1)) {
    return null
  }
  const record = rawT1 as Record<string, unknown>
  const publicParsed = learnPublicT1AttributionSchema.safeParse({
    canonicalLocator: record.canonicalLocator,
    attributionLabel: record.attributionLabel,
  })
  if (!publicParsed.success) {
    return null
  }
  return {
    publicAttribution: publicParsed.data,
    digest: sha256LearnDigest(rawT1),
  }
}

function resolveReleasedT1ClaimAttribution(
  claimOrder: number,
  t1AttributionDigest: string | undefined,
  rolesByOrder: ReadonlyMap<number, LearnTeachingSurfaceRole[]>,
  parsedT1ByRole: ReadonlyMap<LearnTeachingSurfaceRole, ParsedBlockT1Attribution>,
): PhaseDPublicT1Attribution | null {
  if (typeof t1AttributionDigest !== 'string' || t1AttributionDigest.length === 0) {
    return null
  }
  const referencingRoles = rolesByOrder.get(claimOrder) ?? []
  for (const role of referencingRoles) {
    const parsed = parsedT1ByRole.get(role)
    if (parsed && parsed.digest === t1AttributionDigest) {
      return parsed.publicAttribution
    }
  }
  return null
}

function buildSurfaceRolesByClaimOrder(
  surfaces: readonly Pick<PhaseDProjectedSurface, 'role' | 'claimOrders'>[],
): Map<number, LearnTeachingSurfaceRole[]> {
  const byOrder = new Map<number, LearnTeachingSurfaceRole[]>()
  for (const surface of surfaces) {
    for (const order of surface.claimOrders) {
      const existing = byOrder.get(order) ?? []
      if (!existing.includes(surface.role)) existing.push(surface.role)
      byOrder.set(order, existing)
    }
  }
  return byOrder
}

async function resolveReleasedSourceSnapshotIds(
  ctx: ReadCtx,
  userId: string,
  contentId: Id<'sessionContent'>,
  releasedClaimOrders: ReadonlySet<number>,
  preloadedClaims?: readonly Doc<'sessionContentClaims'>[],
  preloadedSupportsByClaimId?: ReadonlyMap<string, readonly Doc<'learnClaimSupports'>[]>,
): Promise<Id<'learnSourceSnapshots'>[] | null> {
  if (releasedClaimOrders.size === 0) return []
  const claims = preloadedClaims ?? await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId))
    .take(MAX_SESSION_CLAIMS_READ + 1)
  if (claims.length > MAX_SESSION_CLAIMS_READ) return null
  const snapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const claim of claims) {
    if (!releasedClaimOrders.has(claim.order)) continue
    const supports = preloadedSupportsByClaimId?.get(String(claim._id)) ?? await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(MAX_SUPPORTS_PER_CLAIM + 1)
    if (supports.length > MAX_SUPPORTS_PER_CLAIM) return null
    for (const support of supports) {
      if (support.evidenceStatus !== 'evidence_available' || support.entailment !== 'entailed') continue
      const snapshotId = support.sourceSnapshotId ?? (await ctx.db.get(support.sourceExcerptId))?.sourceSnapshotId
      if (snapshotId) snapshotIds.add(snapshotId)
    }
  }
  return [...snapshotIds].sort((a, b) => String(a).localeCompare(String(b)))
}

async function loadCanonicalFormativeSlotsForSession(
  ctx: ReadCtx,
  userId: string,
  params: {
    session: Doc<'studySessions'>
    learningVoidId: Id<'learningVoids'>
    releasedSurfaceRoles: ReadonlySet<LearnTeachingSurfaceRole>
    includeSavedResponse: boolean
  },
): Promise<PhaseDProjectedFormativeSlot[] | null> {
  const { session, learningVoidId, releasedSurfaceRoles, includeSavedResponse } = params
  const rawSlots = await ctx.db.query('learnResponseSlots')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(MAX_FORMATIVE_SLOTS_READ + 1)
  if (rawSlots.length > MAX_FORMATIVE_SLOTS_READ) return null

  const formativeSlots = rawSlots
    .filter(slot =>
      slot.scopeKind === 'v2'
      && isFormativeStage(slot.stage)
      && !slot.slotKey.startsWith('post-seal:')
      && sameStoredTeachingRef(session.teachingExecutionRef, slot.teachingExecutionRef),
    )
    .sort((left, right) => {
      const stageOrder = LEARN_V2_FORMATIVE_STAGES.indexOf(left.stage as LearnV2FormativeStage)
        - LEARN_V2_FORMATIVE_STAGES.indexOf(right.stage as LearnV2FormativeStage)
      return stageOrder !== 0 ? stageOrder : String(left._id).localeCompare(String(right._id))
    })

  const projected: PhaseDProjectedFormativeSlot[] = []
  for (const slot of formativeSlots) {
    const stage = slot.stage as LearnV2FormativeStage
    const targetObjectiveId = slot.targetObjectiveId ?? session.primaryObjectiveId
    const rawResponse = slot.submissionId ? await ctx.db.get(slot.submissionId) : null
    const scopedResponse = rawResponse
      && rawResponse.userId === userId
      && 'responseSlotId' in rawResponse
      && rawResponse.responseSlotId === slot._id
      && sameStoredTeachingRef(session.teachingExecutionRef, rawResponse.teachingExecutionRef)
      ? rawResponse
      : null

    let bodyAvailability: PhaseDProjectedFormativeSlot['bodyAvailability'] = 'none'
    let submittedText: string | undefined
    if (scopedResponse) {
      if (scopedResponse.bodyAvailability === 'purged') {
        bodyAvailability = 'purged'
      }
      else if (scopedResponse.bodyAvailability !== 'available' || scopedResponse.evidenceStatus !== 'available' || scopedResponse.invalidatedAt !== undefined) {
        bodyAvailability = 'unavailable'
      }
      else {
        const payload = await retainedResponsePayload(ctx, userId, scopedResponse)
        if (!payload) {
          bodyAvailability = 'unavailable'
        }
        else {
          bodyAvailability = 'available'
          if (includeSavedResponse && payload.kind === 'text') {
            submittedText = payload.text
          }
        }
      }
    }

    let guideGrant: PhaseDProjectedFormativeSlot['guideGrant'] = null
    if (
      releasedSurfaceRoles.has(guideRoleForStage(stage))
      && slot.feedbackDeliveryExposureId
      && slot.guideDigest
      && slot.guideRevision !== undefined
    ) {
      const exposure = await ctx.db.get(slot.feedbackDeliveryExposureId)
      if (
        exposure
        && exposure.userId === userId
        && exposure.purpose === 'feedback'
        && exposure.status === 'granted'
        && exposure.projectionDigest === slot.guideDigest
        && exposure.learningVoidId === learningVoidId
        && exposure.studySessionId === session._id
        && exposure.objectiveId === targetObjectiveId
        && sameStoredTeachingRef(session.teachingExecutionRef, exposure.teachingExecutionRef)
      ) {
        guideGrant = {
          deliveryExposureId: exposure._id,
          guideRevision: slot.guideRevision,
          guideDigest: slot.guideDigest,
          releasedAt: exposure.serverTime,
        }
      }
    }

    projected.push({
      stage,
      responseSlotId: slot._id,
      slotRevision: slot.revision,
      status: slot.status,
      targetObjectiveId,
      submissionId: scopedResponse?._id ?? null,
      acceptedAt: scopedResponse?.acceptedAt ?? null,
      bodyAvailability,
      ...(submittedText !== undefined ? { submittedText } : {}),
      guideGrant,
    })
  }
  return projected
}

async function loadSealedApplicationSubmissionId(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
  learningVoid: Doc<'learningVoids'>,
): Promise<{ overflow: boolean, submissionId: Id<'learnResponses'> | null }> {
  const voidPilotScoped = hasStoredPilotScope(learningVoid) ? true : undefined
  const rows = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(MAX_SESSION_OPPORTUNITIES_READ + 1)
  if (rows.length > MAX_SESSION_OPPORTUNITIES_READ) {
    return { overflow: true, submissionId: null }
  }
  for (const row of rows) {
    if (row.purpose.kind !== 'independent_application') continue
    if (row.pilotScoped !== voidPilotScoped) continue
    if (!sameStoredTeachingRef(session.teachingExecutionRef, row.teachingExecutionRef)) continue
    if (row.submissionId !== undefined) {
      return { overflow: false, submissionId: row.submissionId }
    }
  }
  return { overflow: false, submissionId: null }
}

function promptRoleForStage(stage: LearnV2FormativeStage): LearnTeachingSurfaceRole {
  if (stage === 'retrieval') return 'retrieval_prompt'
  if (stage === 'prediction') return 'prediction_prompt'
  if (stage === 'practice') return 'practice_prompt'
  return 'teach_back_prompt'
}

const VALID_CURRENT_STAGES = new Set<LearnSessionStageDeliveryState['currentStage']>([
  'retrieval',
  'prediction',
  'explanation',
  'worked_example',
  'practice',
  'independent_application',
  'teach_back',
  'completed',
])

function buildStageDeliveryStateForTeachingApi(
  projection: PhaseDCanvasTeachingProjection,
  sessionStatus: Doc<'studySessions'>['status'],
): LearnSessionStageDeliveryState {
  const releasedRoles = new Set(projection.surfaces.map(surface => surface.role))
  const withheldRoles = new Set(projection.withheldSurfaces.map(surface => surface.role))
  const slotByStage = new Map<LearnV2FormativeStage, PhaseDProjectedFormativeSlot>()
  for (const slot of projection.formativeSlots) {
    if (!slotByStage.has(slot.stage)) slotByStage.set(slot.stage, slot)
  }

  const retrievalApplicability = projection.formativeStage.retrievalApplicability
  const activeTestOpen = projection.formativeStage.activeTestOpen
  const applicationSealed = projection.formativeStage.applicationSealed && projection.applicationSubmissionId !== null
  // For in_progress/completed sessions, compactStageState comes directly from
  // authoritative D10 readFormativeStageStateForOwner; mirror buildDeliveryStateForProjection
  // so accepted-but-not-yet-granted formative responses and unassisted open applications
  // stay 100% aligned with canReleaseSurfaceAtStage.
  const compact = sessionStatus !== 'ready' ? projection.formativeStage.compactStageState : null

  const buildEntry = (stage: LearnV2FormativeStage): LearnFormativeStageDeliveryEntry => {
    if (stage === 'retrieval') {
      if (retrievalApplicability === 'not_applicable_no_prior_teaching') {
        return { status: 'not_applicable' }
      }
      if (retrievalApplicability === 'retrieval_target_unknown' || retrievalApplicability === 'retrieval_evidence_unavailable') {
        return { status: 'blocked_unknown_target' }
      }
    }
    const slot = slotByStage.get(stage)
    const promptRole = promptRoleForStage(stage)
    const guideRole = guideRoleForStage(stage)
    const hasStage = Boolean(
      slot
      || releasedRoles.has(promptRole)
      || releasedRoles.has(guideRole)
      || withheldRoles.has(promptRole)
      || withheldRoles.has(guideRole),
    )
    if (stage !== 'retrieval' && !hasStage) {
      return { status: 'not_applicable' }
    }
    if (activeTestOpen) {
      return {
        status: 'withheld_test_open',
        ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
        ...(slot?.submissionId ? { submissionId: slot.submissionId } : {}),
      }
    }

    if (compact !== null) {
      const compactStatus = stage === 'retrieval'
        ? compact.retrieval
        : stage === 'prediction'
          ? compact.prediction
          : stage === 'practice'
            ? compact.practice
            : compact.teachBack
      const expandedStatus = expandCompactFormativeStageStatus(compactStatus)
      if (expandedStatus === 'not_applicable' || expandedStatus === 'blocked_unknown_target') {
        return { status: expandedStatus }
      }
      if (expandedStatus === 'response_accepted_guide_released') {
        if (stage === 'teach_back' && !applicationSealed) {
          return {
            status: 'awaiting_application_seal',
            ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
            ...(slot?.submissionId ? { submissionId: slot.submissionId } : {}),
          }
        }
        if (slot?.submissionId && slot.acceptedAt !== null) {
          return {
            status: 'response_accepted_guide_released',
            responseSlotId: slot.responseSlotId,
            submissionId: slot.submissionId,
            guideReleasedAt: slot.guideGrant?.releasedAt ?? slot.acceptedAt,
            ...(slot.guideGrant ? { guideDeliveryExposureId: slot.guideGrant.deliveryExposureId } : {}),
          }
        }
      }
      return {
        status: expandedStatus === 'response_accepted_guide_released'
          ? (slot ? 'delivered_awaiting_response' : 'pending_delivery')
          : expandedStatus,
        ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
        ...(slot?.submissionId ? { submissionId: slot.submissionId } : {}),
      }
    }

    if (
      slot
      && slot.submissionId
      && slot.guideGrant
      && (stage !== 'teach_back' || applicationSealed)
    ) {
      return {
        status: 'response_accepted_guide_released',
        responseSlotId: slot.responseSlotId,
        submissionId: slot.submissionId,
        guideReleasedAt: slot.guideGrant.releasedAt,
        guideDeliveryExposureId: slot.guideGrant.deliveryExposureId,
      }
    }
    if (stage === 'teach_back' && !applicationSealed) {
      return {
        status: 'awaiting_application_seal',
        ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
      }
    }
    if (releasedRoles.has(promptRole)) {
      return {
        status: 'delivered_awaiting_response',
        ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
        ...(slot?.submissionId ? { submissionId: slot.submissionId } : {}),
      }
    }
    if (slot || withheldRoles.has(promptRole) || withheldRoles.has(guideRole)) {
      return {
        status: 'pending_delivery',
        ...(slot ? { responseSlotId: slot.responseSlotId } : {}),
      }
    }
    return { status: 'not_applicable' }
  }

  const rawStage = (compact?.stage ?? projection.formativeStage.currentStage) as LearnSessionStageDeliveryState['currentStage']
  const currentStage: LearnSessionStageDeliveryState['currentStage'] = VALID_CURRENT_STAGES.has(rawStage)
    ? rawStage
    : retrievalApplicability === 'selected'
      ? 'retrieval'
      : 'prediction'

  return {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage,
    retrievalApplicability,
    activeTestOpen,
    applicationSealed,
    ...(applicationSealed && projection.applicationSubmissionId
      ? { applicationSubmissionId: projection.applicationSubmissionId }
      : {}),
    stages: {
      retrieval: buildEntry('retrieval'),
      prediction: buildEntry('prediction'),
      practice: buildEntry('practice'),
      teach_back: buildEntry('teach_back'),
    },
  }
}

function buildSharedTeachingApiBase(
  projection: PhaseDCanvasTeachingProjection,
  sessionStatus: Doc<'studySessions'>['status'],
) {
  const stageState = buildStageDeliveryStateForTeachingApi(projection, sessionStatus)
  const surfaces = projection.surfaces.map(surface => ({
    surfaceId: surface.surfaceId,
    role: surface.role,
    path: surface.path,
    targetObjectiveId: surface.targetObjectiveId,
    caseRole: surface.caseRole,
    releaseBoundary: surface.releaseBoundary,
    provenanceTier: surface.provenanceTier,
    provenanceLabel: surface.provenanceLabel,
    t1Attribution: surface.t1Attribution
      ? {
          canonicalLocator: surface.t1Attribution.canonicalLocator,
          attributionLabel: surface.t1Attribution.attributionLabel,
        }
      : null,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    body: surface.body,
    plainText: learnRichContentToPlainText(surface.body),
    claimOrders: [...surface.claimOrders],
    comparisonGuide: surface.comparisonGuide,
    fadedPracticePrompt: surface.fadedPracticePrompt,
    fadedPracticeGuide: surface.fadedPracticeGuide,
  }))
  const releasedClaimOrders = new Set<number>(surfaces.flatMap(surface => surface.claimOrders))
  const claims = projection.claims
    .filter(claim => releasedClaimOrders.has(claim.order))
    .map(claim => ({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier,
      evidenceGroup: claim.evidenceGroup,
      targetObjectiveId: claim.targetObjectiveId,
      sourceCount: claim.sourceCount,
      t1Attribution: claim.t1Attribution
        ? {
            canonicalLocator: claim.t1Attribution.canonicalLocator,
            attributionLabel: claim.t1Attribution.attributionLabel,
          }
        : null,
    }))
  const retrievalState = projection.retrievalState.status === 'selected'
    ? { status: 'selected' as const, targetObjectiveId: projection.retrievalState.targetObjectiveId }
    : projection.retrievalState.status === 'not_applicable_no_prior_teaching'
      ? {
          status: 'not_applicable_no_prior_teaching' as const,
          briefMarker: projection.retrievalState.marker === 'entry_recall'
            ? 'entry_recall' as const
            : 'no_prior_target' as const,
        }
      : { status: 'retrieval_target_unknown' as const }

  return {
    version: LEARN_V2_TEACHING_API_VERSION,
    status: 'available' as const,
    contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    sessionContentId: projection.sessionContentId,
    contentRevision: projection.contentRevision,
    purpose: projection.purpose,
    workload: projection.workload.treatment,
    teachingAvailability: projection.teachingAvailability,
    assessmentEligibility: projection.assessmentEligibility,
    objectiveMetadata: {
      objectiveId: projection.objectiveMetadata.objectiveId,
      title: projection.objectiveMetadata.title.slice(0, 240),
      capability: projection.objectiveMetadata.capability.slice(0, 600),
    },
    scheduleMetadata: {
      nextReviewAt: sessionStatus === 'completed' ? null : projection.scheduleMetadata.scheduledStartAt,
      reviewState: sessionStatus === 'completed' ? 'completed' as const : 'scheduled' as const,
    },
    retrievalState,
    stageState,
    surfaces,
    withheldSurfaces: projection.withheldSurfaces.map(withheld => ({
      role: withheld.role,
      releaseBoundary: withheld.releaseBoundary,
      reasonCode: withheld.reasonCode,
    })),
    claims,
  }
}

/**
 * Builds and validates D14's frozen `LearnCanvasTeachingProjection` (`status: 'available'`)
 * from the already-verified shared Phase D session projection. Returns null (fail-closed)
 * if any schema or stage-release invariant does not hold.
 */
export function buildCanvasTeachingProjection(
  projection: PhaseDCanvasTeachingProjection,
  context: {
    threadId: Id<'learningThreads'>
    activityId: string
    sessionStatus: Doc<'studySessions'>['status']
  },
): Extract<LearnCanvasTeachingProjection, { status: 'available' }> | null {
  const candidate = {
    ...buildSharedTeachingApiBase(projection, context.sessionStatus),
    player: 'canvas' as const,
    threadId: context.threadId,
    activityId: context.activityId,
    rendererVersion: 'learn-adaptive.renderer.rich.v1' as const,
  }
  const parsed = learnCanvasTeachingProjectionSchema.safeParse(candidate)
  if (!parsed.success || parsed.data.status !== 'available') {
    return null
  }
  return parsed.data
}

/**
 * Builds and validates D14's frozen `LearnTodayTeachingProjection` (`status: 'available'`)
 * from the already-verified shared Phase D session projection. Returns null (fail-closed)
 * if any schema or stage-release invariant does not hold.
 */
export function buildTodayTeachingProjection(
  projection: PhaseDCanvasTeachingProjection,
  context: {
    studySessionId: Id<'studySessions'>
    sessionStatus: Doc<'studySessions'>['status']
  },
): Extract<LearnTodayTeachingProjection, { status: 'available' }> | null {
  const candidate = {
    ...buildSharedTeachingApiBase(projection, context.sessionStatus),
    player: 'today' as const,
    studySessionId: context.studySessionId,
  }
  const parsed = learnTodayTeachingProjectionSchema.safeParse(candidate)
  if (!parsed.success || parsed.data.status !== 'available') {
    return null
  }
  return parsed.data
}

/**
 * Shared projection adapter for Phase D v2 sessions across Today and Canvas.
 * Recovers stage, surfaces (rich segments + Mermaid descriptions + plainText),
 * withheld surfaces, per-surface public claims, canonical formative responses
 * and delivery grants, retrieval target, workload/duration treatment, and epoch
 * strictly from the single V2 authorities (D10 + D11 + response/exposure tables).
 */
async function resolveDistinctRetrievalRubricsForProjection(
  ctx: ReadCtx,
  userId: string,
  primaryObjectiveId: Id<'learnObjectives'>,
  candidateObjectiveIds: ReadonlyArray<Id<'learnObjectives'> | null | undefined>,
  precomputedRubrics?: ReadonlyArray<unknown>,
): Promise<unknown[]> {
  if (precomputedRubrics !== undefined) {
    return [...precomputedRubrics]
  }
  const distinctIds: Id<'learnObjectives'>[] = []
  const seen = new Set<string>([String(primaryObjectiveId)])
  for (const id of candidateObjectiveIds) {
    if (!id) continue
    const key = String(id)
    if (seen.has(key)) continue
    seen.add(key)
    distinctIds.push(id)
    if (distinctIds.length >= 2) break
  }
  if (distinctIds.length === 0) return []
  const rubrics: unknown[] = []
  for (const id of distinctIds) {
    const obj = await ctx.db.get(id)
    if (obj && obj.userId === userId && obj.assessmentContract !== undefined) {
      rubrics.push(obj.assessmentContract)
    }
  }
  return rubrics
}

export async function loadPhaseDSessionProjectionForOwner(
  ctx: ReadCtx,
  userId: string,
  params: {
    flow: Flow
    owner: Doc<'users'>
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    content: Doc<'sessionContent'>
    includeSavedResponse?: boolean
    precomputed?: {
      readyProjection: NonNullable<Awaited<ReturnType<typeof projectPhaseDV2SessionContentForOwner>>> | null
      internals: PhaseDV2ProjectionInternals
    }
  },
): Promise<PhaseDCanvasTeachingProjection | null> {
  const { flow, owner, session, plan, learningVoid, blueprint, objective, content, precomputed } = params
  if (content.contentVersion !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) return null
  if (shouldFailClosedOnPhaseDRecord(owner, flow, session, content)) return null
  if (!resolveCallerPhaseDEligibility(owner, flow).phaseDEnabled) return null

  const includeSavedResponse = params.includeSavedResponse !== false
  const teachingEpoch = session.teachingExecutionRef
    ? { epochId: session.teachingExecutionRef.epochId, digest: session.teachingExecutionRef.digest }
    : null

  if (session.status === 'ready') {
    const readyProjection = precomputed?.readyProjection ?? await projectPhaseDV2SessionContentForOwner(ctx, userId, {
      session,
      plan,
      learningVoid,
      blueprint,
      content,
    })
    if (!readyProjection) return null

    const needsT1BlockAttribution = readyProjection.surfaces.some(surface => surface.provenanceTier === 'T1_fetched_attributed')
      || readyProjection.claims.some(claim => claim.provenanceTier === 'T1_fetched_attributed')
    const blockByRole = new Map<LearnTeachingSurfaceRole, Doc<'sessionContentBlocks'>>()
    if (needsT1BlockAttribution) {
      const rawBlocks = precomputed?.internals.rawBlocks ?? await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', content._id))
        .take(MAX_SESSION_BLOCKS_READ + 1)
      if (rawBlocks.length === 0 || rawBlocks.length > MAX_SESSION_BLOCKS_READ) return null
      const roleCounts = new Map<LearnTeachingSurfaceRole, number>()
      for (const block of rawBlocks) {
        if (block.surfaceRole) {
          roleCounts.set(block.surfaceRole, (roleCounts.get(block.surfaceRole) ?? 0) + 1)
        }
      }
      for (const block of rawBlocks) {
        if (block.surfaceRole && roleCounts.get(block.surfaceRole) === 1) {
          blockByRole.set(block.surfaceRole, block)
        }
      }
    }

    const readyPracticePromptBlock = precomputed?.internals.rawBlocks.find(block => block.surfaceRole === 'practice_prompt')
    const readyPracticePromptSurface = readyProjection.surfaces.find(surface => surface.role === 'practice_prompt')
    let readyPracticePromptDigest: string | null = readyPracticePromptBlock?.canonicalTextDigest?.trim()
      || (readyPracticePromptBlock?.content ? sha256LearnDigest(readyPracticePromptBlock.content) : null)
    if (!readyPracticePromptDigest && readyPracticePromptSurface) {
      try {
        readyPracticePromptDigest = sha256LearnDigest(
          canonicalLearnV2SurfaceText(readyPracticePromptSurface.body, readyPracticePromptSurface.comparisonGuide),
        )
      }
      catch {
        return null
      }
    }

    const parsedT1ByRole = new Map<LearnTeachingSurfaceRole, ParsedBlockT1Attribution>()
    const surfaces: PhaseDProjectedSurface[] = []
    for (const surface of readyProjection.surfaces) {
      let surfaceCanonicalDigest: string
      try {
        surfaceCanonicalDigest = sha256LearnDigest(
          canonicalLearnV2SurfaceText(surface.body, surface.comparisonGuide),
        )
      }
      catch {
        return null
      }
      if (!hasExactServerIssuedLearnV2SurfaceIds({
        role: surface.role,
        surfaceId: surface.surfaceId,
        caseAlias: surface.caseAlias,
        canonicalTextDigest: surfaceCanonicalDigest,
        practicePromptCanonicalTextDigest: readyPracticePromptDigest,
      })) {
        return null
      }
      let t1Attribution: PhaseDPublicT1Attribution | null = null
      if (surface.provenanceTier === 'T1_fetched_attributed') {
        const parsedT1 = parseBlockT1Attribution(blockByRole.get(surface.role))
        if (!parsedT1) return null
        parsedT1ByRole.set(surface.role, parsedT1)
        t1Attribution = parsedT1.publicAttribution
      }
      surfaces.push({
        surfaceId: surface.surfaceId,
        role: surface.role,
        path: surface.path,
        targetObjectiveId: surface.targetObjectiveId,
        caseRole: surface.caseRole,
        ...(surface.caseAlias ? { caseAlias: surface.caseAlias } : {}),
        releaseBoundary: surface.releaseBoundary,
        provenanceTier: surface.provenanceTier,
        provenanceLabel: surface.provenanceLabel,
        t1Attribution,
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
        body: surface.body,
        plainText: surface.plainText,
        claimOrders: [...surface.claimOrders],
        comparisonGuide: surface.comparisonGuide,
        fadedPracticePrompt: surface.fadedPracticePrompt ?? null,
        fadedPracticeGuide: surface.fadedPracticeGuide ?? null,
      })
    }
    const releasedRoles = new Set(surfaces.map(surface => surface.role))
    const rolesByOrder = buildSurfaceRolesByClaimOrder(surfaces)
    const releasedOrderSet = new Set(rolesByOrder.keys())
    const supportsByClaimId = new Map<string, Set<string>>()
    for (const support of readyProjection.supports) {
      const key = String(support.sessionContentClaimId)
      const set = supportsByClaimId.get(key) ?? new Set<string>()
      if (support.sourceSnapshotId) set.add(String(support.sourceSnapshotId))
      supportsByClaimId.set(key, set)
    }
    const claims: PhaseDPublicClaim[] = []
    for (const claim of readyProjection.claims) {
      const provenanceTier = claim.provenanceTier ?? 'T0_accepted_evidence'
      let t1Attribution: PhaseDPublicT1Attribution | null = null
      if (provenanceTier === 'T1_fetched_attributed') {
        t1Attribution = resolveReleasedT1ClaimAttribution(
          claim.order,
          claim.t1AttributionDigest,
          rolesByOrder,
          parsedT1ByRole,
        )
        if (!t1Attribution) return null
      }
      claims.push({
        order: claim.order,
        claim: claim.claim,
        provenanceTier,
        evidenceGroup: claim.evidenceGroup ?? 'primary',
        targetObjectiveId: claim.targetObjectiveId ?? session.primaryObjectiveId,
        sourceCount: supportsByClaimId.get(String(claim._id))?.size ?? 0,
        t1Attribution,
        surfaceRoles: rolesByOrder.get(claim.order) ?? [],
      })
    }
    const releasedSourceSnapshotIds = await resolveReleasedSourceSnapshotIds(
      ctx,
      userId,
      content._id,
      releasedOrderSet,
      readyProjection.claims,
      precomputed?.internals.rawSupportsByClaimId,
    )
    if (releasedSourceSnapshotIds === null) return null
    const formativeSlots = await loadCanonicalFormativeSlotsForSession(ctx, userId, {
      session,
      learningVoidId: learningVoid._id,
      releasedSurfaceRoles: releasedRoles,
      includeSavedResponse,
    })
    if (formativeSlots === null) return null

    const readyEchoTexts: LearnRubricEchoTextEntry[] = []
    for (const surface of surfaces) {
      readyEchoTexts.push({ label: `surface:${surface.role}:plain`, text: surface.plainText })
      if (surface.comparisonGuide?.essentialPoints) {
        for (let i = 0; i < surface.comparisonGuide.essentialPoints.length; i++) {
          readyEchoTexts.push({ label: `surface:${surface.role}:guidePoint:${i}`, text: surface.comparisonGuide.essentialPoints[i]! })
        }
      }
      if (surface.fadedPracticeGuide?.finalStepSummary) {
        readyEchoTexts.push({ label: `surface:${surface.role}:finalStepSummary`, text: surface.fadedPracticeGuide.finalStepSummary })
      }
    }
    for (const claim of claims) {
      readyEchoTexts.push({ label: `claim:${claim.order}`, text: claim.claim })
    }
    const readyRetrievalRubrics = await resolveDistinctRetrievalRubricsForProjection(
      ctx,
      userId,
      session.primaryObjectiveId,
      [
        readyProjection.retrievalState.status === 'selected' ? readyProjection.retrievalState.targetObjectiveId : null,
        ...surfaces.map(surface => surface.targetObjectiveId),
        ...claims.map(claim => claim.targetObjectiveId),
      ],
      precomputed?.internals.retrievalObjectiveRubrics,
    )
    if (detectPrivateRubricEcho({
      rubrics: [content.assessmentRubricSnapshot, objective.assessmentContract, ...readyRetrievalRubrics],
      texts: readyEchoTexts,
    }).leaked) {
      return null
    }

    return {
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      sessionContentId: content._id,
      contentRevision: content.revision,
      purpose: readyProjection.purpose,
      workload: readyProjection.workload,
      teachingAvailability: readyProjection.teachingAvailability,
      assessmentEligibility: readyProjection.assessmentEligibility,
      retrievalState: readyProjection.retrievalState,
      objectiveMetadata: readyProjection.objectiveMetadata,
      scheduleMetadata: readyProjection.scheduleMetadata,
      formativeStage: {
        ...readyProjection.formativeStage,
        compactStageState: session.formativeStageState ?? null,
      },
      teachingEpoch,
      applicationSubmissionId: null,
      surfaces,
      withheldSurfaces: readyProjection.withheldSurfaces,
      claims,
      formativeSlots,
      releasedSourceSnapshotIds,
    }
  }

  if (session.status !== 'in_progress' && session.status !== 'completed') {
    return null
  }

  const precomputedInProgress = flow === 'today'
    && (session.status === 'in_progress' || session.status === 'completed')
    && precomputed?.internals.stageState
    ? precomputed.internals
    : null

  let stageState: Extract<Awaited<ReturnType<typeof readFormativeStageStateForOwner>>, { status: 'available' }>
  let briefSnapshot: Doc<'learnLearnerBriefSnapshots'> | null
  let rawBlocks: Doc<'sessionContentBlocks'>[]

  if (precomputedInProgress && precomputedInProgress.stageState) {
    // Immediate deletion, live-folder, evidence-readiness, and formative stage state
    // were already verified in the same read transaction by projectPhaseDV2SessionContentForOwner.
    stageState = precomputedInProgress.stageState
    briefSnapshot = precomputedInProgress.briefSnapshot
    rawBlocks = precomputedInProgress.rawBlocks
  }
  else {
    // Immediate deletion & evidence-readiness recheck matching Today's projection.
    if (
      learningVoid.status === 'archived'
      || !await getLiveFolder(ctx, userId, learningVoid.folderId)
    ) {
      return null
    }
    if (content.teachingAvailability !== 'teaching_only_t1_t2') {
      const evidenceReady = await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, true, undefined, false, blueprint, learningVoid)
      if (!evidenceReady) return null
    }
    else if (
      isContentPublicSourceAuthorityRequired(content, blueprint, learningVoid)
      && !(await verifySessionContentPublicSourcesLive(ctx, userId, content, learningVoid._id, {
        blueprint,
        learningVoid,
      })).ok
    ) {
      return null
    }

    const loadedStageState = await readFormativeStageStateForOwner(
      ctx as QueryCtx,
      userId,
      {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: session._id,
        flow,
      },
    )
    if (loadedStageState.status !== 'available') return null
    stageState = loadedStageState

    const loaded = await Promise.all([
      content.briefSnapshotId ? ctx.db.get(content.briefSnapshotId) : Promise.resolve(null),
      ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', content._id))
        .take(MAX_SESSION_BLOCKS_READ + 1),
    ])
    briefSnapshot = loaded[0]
    rawBlocks = loaded[1]
  }
  if (rawBlocks.length === 0 || rawBlocks.length > MAX_SESSION_BLOCKS_READ) return null
  if (content.briefSnapshotId && (!briefSnapshot || briefSnapshot.userId !== userId || briefSnapshot.studySessionId !== session._id)) {
    return null
  }

  const roleCounts = new Map<LearnTeachingSurfaceRole, number>()
  for (const block of rawBlocks) {
    if (block.surfaceRole) {
      roleCounts.set(block.surfaceRole, (roleCounts.get(block.surfaceRole) ?? 0) + 1)
    }
  }
  const blockByRole = new Map<LearnTeachingSurfaceRole, Doc<'sessionContentBlocks'>>()
  for (const block of rawBlocks) {
    if (block.surfaceRole && roleCounts.get(block.surfaceRole) === 1) {
      blockByRole.set(block.surfaceRole, block)
    }
  }

  const practicePromptBlock = blockByRole.get('practice_prompt')
  const practicePromptCanonicalDigest = practicePromptBlock?.canonicalTextDigest?.trim()
    || (practicePromptBlock?.content ? sha256LearnDigest(practicePromptBlock.content) : null)
  for (const [role, block] of blockByRole.entries()) {
    const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
    const tier = block.provenanceTier ?? 'T0_accepted_evidence'
    if (!(descriptor.allowedTiers as readonly string[]).includes(tier)) continue
    const blockDigest = block.canonicalTextDigest?.trim()
      || (block.content ? sha256LearnDigest(block.content) : null)
    if (!hasExactServerIssuedLearnV2SurfaceIds({
      role,
      surfaceId: block.surfaceId,
      caseAlias: block.caseAlias,
      canonicalTextDigest: blockDigest,
      practicePromptCanonicalTextDigest: practicePromptCanonicalDigest,
    })) {
      return null
    }
  }

  const parsedT1ByRole = new Map<LearnTeachingSurfaceRole, ParsedBlockT1Attribution>()
  const surfaces: PhaseDProjectedSurface[] = []
  for (const surface of stageState.surfaces) {
    const sourceBlock = blockByRole.get(surface.role)
    const blockDigest = sourceBlock?.canonicalTextDigest?.trim()
      || (sourceBlock?.content ? sha256LearnDigest(sourceBlock.content) : null)
    if (
      !sourceBlock
      || surface.surfaceId !== sourceBlock.surfaceId
      || !hasExactServerIssuedLearnV2SurfaceIds({
        role: surface.role,
        surfaceId: surface.surfaceId,
        caseAlias: sourceBlock.caseAlias,
        canonicalTextDigest: blockDigest,
        practicePromptCanonicalTextDigest: practicePromptCanonicalDigest,
      })
    ) {
      return null
    }
    let t1Attribution: PhaseDPublicT1Attribution | null = null
    if (surface.provenanceTier === 'T1_fetched_attributed') {
      const parsedT1 = parseBlockT1Attribution(sourceBlock)
      if (!parsedT1) return null
      parsedT1ByRole.set(surface.role, parsedT1)
      t1Attribution = parsedT1.publicAttribution
    }
    surfaces.push({
      surfaceId: surface.surfaceId,
      role: surface.role,
      path: sourceBlock?.surfacePath ?? LEARN_V2_SURFACE_REGISTRY[surface.role].path,
      targetObjectiveId: surface.targetObjectiveId,
      caseRole: surface.caseRole,
      ...(sourceBlock?.caseAlias ? { caseAlias: sourceBlock.caseAlias } : {}),
      releaseBoundary: surface.releaseBoundary,
      provenanceTier: surface.provenanceTier,
      provenanceLabel: surface.provenanceLabel,
      t1Attribution,
      richContentVersion: surface.richContentVersion,
      body: surface.body as LearnRichContentBody,
      plainText: surface.plainText,
      claimOrders: [...surface.claimOrders],
      comparisonGuide: surface.comparisonGuide,
      fadedPracticePrompt: surface.fadedPracticePrompt,
      fadedPracticeGuide: surface.fadedPracticeGuide,
    })
  }

  const releasedRoles = new Set(surfaces.map(surface => surface.role))
  const rolesByOrder = buildSurfaceRolesByClaimOrder(surfaces)
  const releasedOrderSet = new Set(rolesByOrder.keys())
  const hasT1Claim = stageState.claims.some(claim => claim.provenanceTier === 'T1_fetched_attributed')
  let preloadedClaims: Doc<'sessionContentClaims'>[] | undefined = precomputedInProgress?.rawClaims
  const t1DigestByClaimOrder = new Map<number, string | undefined>()
  if (hasT1Claim) {
    const rawClaims = preloadedClaims ?? await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_SESSION_CLAIMS_READ + 1)
    if (rawClaims.length > MAX_SESSION_CLAIMS_READ) return null
    preloadedClaims = rawClaims
    for (const rawClaim of rawClaims) {
      t1DigestByClaimOrder.set(rawClaim.order, rawClaim.t1AttributionDigest)
    }
  }
  const claims: PhaseDPublicClaim[] = []
  for (const claim of stageState.claims) {
    let t1Attribution: PhaseDPublicT1Attribution | null = null
    if (claim.provenanceTier === 'T1_fetched_attributed') {
      t1Attribution = resolveReleasedT1ClaimAttribution(
        claim.order,
        t1DigestByClaimOrder.get(claim.order),
        rolesByOrder,
        parsedT1ByRole,
      )
      if (!t1Attribution) return null
    }
    claims.push({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier,
      evidenceGroup: claim.evidenceGroup,
      targetObjectiveId: claim.targetObjectiveId,
      sourceCount: claim.sourceCount,
      t1Attribution,
      surfaceRoles: rolesByOrder.get(claim.order) ?? [],
    })
  }

  const releasedSourceSnapshotIds = await resolveReleasedSourceSnapshotIds(
    ctx,
    userId,
    content._id,
    releasedOrderSet,
    preloadedClaims,
    precomputedInProgress?.rawSupportsByClaimId,
  )
  if (releasedSourceSnapshotIds === null) return null

  const formativeSlots = await loadCanonicalFormativeSlotsForSession(ctx, userId, {
    session,
    learningVoidId: learningVoid._id,
    releasedSurfaceRoles: releasedRoles,
    includeSavedResponse,
  })
  if (formativeSlots === null) return null

  let applicationSubmissionId: Id<'learnResponses'> | null = null
  if (stageState.applicationSealed) {
    const sealed = await loadSealedApplicationSubmissionId(ctx, userId, session, learningVoid)
    if (sealed.overflow) return null
    applicationSubmissionId = sealed.submissionId
  }

  const retrievalApplicability = stageState.retrievalApplicability
  const retrievalState: PhaseDCanvasTeachingProjection['retrievalState'] =
    retrievalApplicability === 'selected' && briefSnapshot?.retrievalObjectiveId
      ? { status: 'selected', targetObjectiveId: briefSnapshot.retrievalObjectiveId }
      : retrievalApplicability === 'not_applicable_no_prior_teaching'
        ? { status: 'not_applicable_no_prior_teaching', marker: briefSnapshot?.retrievalMarker ?? 'no_prior_target' }
        : retrievalApplicability === 'retrieval_evidence_unavailable'
          ? { status: 'retrieval_evidence_unavailable' }
          : { status: 'retrieval_target_unknown' }

  const inProgressEchoTexts: LearnRubricEchoTextEntry[] = []
  for (const surface of surfaces) {
    inProgressEchoTexts.push({ label: `surface:${surface.role}:plain`, text: surface.plainText })
    if (surface.comparisonGuide?.essentialPoints) {
      for (let i = 0; i < surface.comparisonGuide.essentialPoints.length; i++) {
        inProgressEchoTexts.push({ label: `surface:${surface.role}:guidePoint:${i}`, text: surface.comparisonGuide.essentialPoints[i]! })
      }
    }
    if (surface.fadedPracticeGuide?.finalStepSummary) {
      inProgressEchoTexts.push({ label: `surface:${surface.role}:finalStepSummary`, text: surface.fadedPracticeGuide.finalStepSummary })
    }
  }
  for (const claim of claims) {
    inProgressEchoTexts.push({ label: `claim:${claim.order}`, text: claim.claim })
  }
  const inProgressRetrievalRubrics = await resolveDistinctRetrievalRubricsForProjection(
    ctx,
    userId,
    session.primaryObjectiveId,
    [
      briefSnapshot?.retrievalObjectiveId,
      ...surfaces.map(surface => surface.targetObjectiveId),
      ...claims.map(claim => claim.targetObjectiveId),
    ],
    precomputed?.internals.retrievalObjectiveRubrics,
  )
  if (detectPrivateRubricEcho({
    rubrics: [content.assessmentRubricSnapshot, objective.assessmentContract, ...inProgressRetrievalRubrics],
    texts: inProgressEchoTexts,
  }).leaked) {
    return null
  }

  return {
    contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    sessionContentId: content._id,
    contentRevision: content.revision,
    purpose: session.teachingPurpose ?? briefSnapshot?.purpose ?? 'first_lesson',
    workload: {
      treatment: session.workloadTreatment ?? briefSnapshot?.workload ?? 'standard',
      effectiveDurationMinutes: session.effectiveDurationMinutes
        ?? briefSnapshot?.effectiveScheduledMinutes
        ?? Math.max(15, Math.min(480, objective.estimatedMinutes ?? 30)),
      originalEstimatedMinutes: session.originalEstimatedMinutes
        ?? Math.max(15, Math.min(480, objective.estimatedMinutes ?? 30)),
    },
    teachingAvailability: content.teachingAvailability ?? 't0_backed',
    assessmentEligibility: content.assessmentEligibility ?? 'eligible_t0',
    retrievalState,
    objectiveMetadata: {
      objectiveId: objective._id,
      title: objective.title,
      capability: objective.capability ?? objective.title,
      depth: objective.depth ?? 'working',
    },
    scheduleMetadata: {
      studySessionId: session._id,
      scheduledStartAt: session.scheduledStartAt,
      ...(session.scheduledEndAt !== undefined ? { scheduledEndAt: session.scheduledEndAt } : {}),
      timezone: session.timezone ?? plan.timezone ?? 'UTC',
      ...(session.placementKind ? { placementKind: session.placementKind } : {}),
      followUpReason: session.followUpReason ?? briefSnapshot?.followUpReason ?? 'none',
    },
    formativeStage: {
      currentStage: stageState.compactStageState.stage,
      retrievalApplicability,
      applicationReady: stageState.applicationReady,
      applicationBlockingReasons: stageState.applicationBlockingReasons,
      applicationSealed: stageState.applicationSealed,
      activeTestOpen: stageState.activeTestOpen,
      compactStageState: stageState.compactStageState,
    },
    teachingEpoch,
    applicationSubmissionId,
    surfaces,
    withheldSurfaces: stageState.withheldSurfaces,
    claims,
    formativeSlots,
    releasedSourceSnapshotIds,
  }
}

export async function loadPhaseDCanvasProjectionForOwner(
  ctx: ReadCtx,
  userId: string,
  params: {
    owner: Doc<'users'>
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    content: Doc<'sessionContent'>
    includeSavedResponse?: boolean
  },
): Promise<PhaseDCanvasTeachingProjection | null> {
  return await loadPhaseDSessionProjectionForOwner(ctx, userId, {
    ...params,
    flow: 'canvas',
  })
}
