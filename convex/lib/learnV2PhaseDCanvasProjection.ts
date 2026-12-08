import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  LEARN_RICH_CONTENT_VERSION,
  type LearnRichContentBody,
} from '../../shared/learn-rich-content'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  LEARN_V2_FORMATIVE_STAGES,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '../../shared/learn-v2-formative'
import {
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  type LearnV2CaseRole,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../../shared/learn-v2-session-content'
import { learnWorkloadTreatmentValidator } from '../../shared/learn-v2-scheduling'
import {
  learnRetrievalStatusValidator,
  learnSurfaceRoleValidator,
  learnTeachingPurposeValidator,
} from '../../shared/learn-v2-teaching-storage-manifest'
import { projectPhaseDV2SessionContentForOwner } from '../learnV2SessionContent'
import { getLiveFolder } from './folderAncestry'
import { isProspectivePhaseDSession } from './learnV2ApplicationAuthority'
import { isLearnV2ContentEvidenceReady } from './learnV2ContentEvidenceReady'
import { readFormativeStageStateForOwner } from './learnV2FormativeFeedback'
import { retainedResponsePayload } from './learnV2ResponsePrivacy'
import { isPhaseDProgressionEnabled } from './learnV2RevisionReplacement'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import {
  observeRootTeachingAccount,
  sameTeachingExecutionRef,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'
import { getFrozenLearnTeachingEpoch } from './learnV2TeachingEpochRegistry'

type ReadCtx = QueryCtx | MutationCtx
type Flow = 'today' | 'canvas'

const MAX_FORMATIVE_SLOTS_READ = 16
const MAX_SESSION_BLOCKS_READ = 16
const MAX_SESSION_CLAIMS_READ = 32
const MAX_SUPPORTS_PER_CLAIM = 8

const FORMATIVE_STAGE_SET = new Set<string>(LEARN_V2_FORMATIVE_STAGES)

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
  const eligibility = resolveCallerPhaseDEligibility(owner, flow)
  if (eligibility.kind === 'corrupt_membership') return true
  if (!session || !isProspectivePhaseDSession(session, content)) {
    return false
  }
  if (!eligibility.phaseDEnabled) return true
  if (eligibility.treatmentRef) {
    if (session.teachingExecutionRef && !sameTeachingExecutionRef(session.teachingExecutionRef, eligibility.treatmentRef)) {
      return true
    }
    if (content?.teachingExecutionRef && !sameTeachingExecutionRef(content.teachingExecutionRef, eligibility.treatmentRef)) {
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
  surfaces: PhaseDProjectedSurface[]
  withheldSurfaces: PhaseDWithheldSurface[]
  claims: PhaseDPublicClaim[]
  formativeSlots: PhaseDProjectedFormativeSlot[]
  releasedSourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}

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
): Promise<Id<'learnSourceSnapshots'>[] | null> {
  if (releasedClaimOrders.size === 0) return []
  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId))
    .take(MAX_SESSION_CLAIMS_READ + 1)
  if (claims.length > MAX_SESSION_CLAIMS_READ) return null
  const snapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const claim of claims) {
    if (!releasedClaimOrders.has(claim.order)) continue
    const supports = await ctx.db.query('learnClaimSupports')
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

/**
 * Shared Canvas projection adapter for Phase D v2 sessions.
 * Recovers stage, surfaces (rich segments + Mermaid descriptions + plainText),
 * withheld surfaces, per-surface public claims, canonical formative responses
 * and delivery grants, retrieval target, workload/duration treatment, and epoch
 * strictly from the single V2 authorities (D10 + D11 + response/exposure tables).
 */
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
  const { owner, session, plan, learningVoid, blueprint, objective, content } = params
  if (content.contentVersion !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) return null
  if (shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) return null
  if (!resolveCallerPhaseDEligibility(owner, 'canvas').phaseDEnabled) return null

  const includeSavedResponse = params.includeSavedResponse !== false
  const teachingEpoch = session.teachingExecutionRef
    ? { epochId: session.teachingExecutionRef.epochId, digest: session.teachingExecutionRef.digest }
    : null

  if (session.status === 'ready') {
    const readyProjection = await projectPhaseDV2SessionContentForOwner(ctx, userId, {
      session,
      plan,
      learningVoid,
      blueprint,
      content,
    })
    if (!readyProjection) return null

    const surfaces: PhaseDProjectedSurface[] = readyProjection.surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      path: surface.path,
      targetObjectiveId: surface.targetObjectiveId,
      caseRole: surface.caseRole,
      ...(surface.caseAlias ? { caseAlias: surface.caseAlias } : {}),
      releaseBoundary: surface.releaseBoundary,
      provenanceTier: surface.provenanceTier,
      provenanceLabel: surface.provenanceLabel,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      body: surface.body,
      plainText: surface.plainText,
      claimOrders: [...surface.claimOrders],
      comparisonGuide: surface.comparisonGuide,
      fadedPracticePrompt: surface.fadedPracticePrompt ?? null,
      fadedPracticeGuide: surface.fadedPracticeGuide ?? null,
    }))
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
    const claims: PhaseDPublicClaim[] = readyProjection.claims.map(claim => ({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier ?? 'T0_accepted_evidence',
      evidenceGroup: claim.evidenceGroup ?? 'primary',
      targetObjectiveId: claim.targetObjectiveId ?? session.primaryObjectiveId,
      sourceCount: supportsByClaimId.get(String(claim._id))?.size ?? 0,
      surfaceRoles: rolesByOrder.get(claim.order) ?? [],
    }))
    const releasedSourceSnapshotIds = await resolveReleasedSourceSnapshotIds(ctx, userId, content._id, releasedOrderSet)
    if (releasedSourceSnapshotIds === null) return null
    const formativeSlots = await loadCanonicalFormativeSlotsForSession(ctx, userId, {
      session,
      learningVoidId: learningVoid._id,
      releasedSurfaceRoles: releasedRoles,
      includeSavedResponse,
    })
    if (formativeSlots === null) return null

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

  // Immediate deletion & evidence-readiness recheck matching Today's projection.
  if (
    learningVoid.status === 'archived'
    || !await getLiveFolder(ctx, userId, learningVoid.folderId)
  ) {
    return null
  }
  if (content.teachingAvailability !== 'teaching_only_t1_t2') {
    const evidenceReady = await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, true)
    if (!evidenceReady) return null
  }

  const stageState = await readFormativeStageStateForOwner(
    ctx as QueryCtx,
    userId,
    {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: session._id,
      flow: 'canvas',
    },
  )
  if (stageState.status !== 'available') return null

  const [briefSnapshot, rawBlocks] = await Promise.all([
    content.briefSnapshotId ? ctx.db.get(content.briefSnapshotId) : Promise.resolve(null),
    ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_SESSION_BLOCKS_READ + 1),
  ])
  if (rawBlocks.length === 0 || rawBlocks.length > MAX_SESSION_BLOCKS_READ) return null
  if (content.briefSnapshotId && (!briefSnapshot || briefSnapshot.userId !== userId || briefSnapshot.studySessionId !== session._id)) {
    return null
  }

  const blockByRole = new Map<LearnTeachingSurfaceRole, Doc<'sessionContentBlocks'>>()
  for (const block of rawBlocks) {
    if (block.surfaceRole && !blockByRole.has(block.surfaceRole)) {
      blockByRole.set(block.surfaceRole, block)
    }
  }

  const surfaces: PhaseDProjectedSurface[] = stageState.surfaces.map((surface) => {
    const sourceBlock = blockByRole.get(surface.role)
    return {
      surfaceId: surface.surfaceId,
      role: surface.role,
      path: sourceBlock?.surfacePath ?? LEARN_V2_SURFACE_REGISTRY[surface.role].path,
      targetObjectiveId: surface.targetObjectiveId,
      caseRole: surface.caseRole,
      ...(sourceBlock?.caseAlias ? { caseAlias: sourceBlock.caseAlias } : {}),
      releaseBoundary: surface.releaseBoundary,
      provenanceTier: surface.provenanceTier,
      provenanceLabel: surface.provenanceLabel,
      richContentVersion: surface.richContentVersion,
      body: surface.body as LearnRichContentBody,
      plainText: surface.plainText,
      claimOrders: [...surface.claimOrders],
      comparisonGuide: surface.comparisonGuide,
      fadedPracticePrompt: surface.fadedPracticePrompt,
      fadedPracticeGuide: surface.fadedPracticeGuide,
    }
  })

  const releasedRoles = new Set(surfaces.map(surface => surface.role))
  const rolesByOrder = buildSurfaceRolesByClaimOrder(surfaces)
  const releasedOrderSet = new Set(rolesByOrder.keys())
  const claims: PhaseDPublicClaim[] = stageState.claims.map(claim => ({
    order: claim.order,
    claim: claim.claim,
    provenanceTier: claim.provenanceTier,
    evidenceGroup: claim.evidenceGroup,
    targetObjectiveId: claim.targetObjectiveId,
    sourceCount: claim.sourceCount,
    surfaceRoles: rolesByOrder.get(claim.order) ?? [],
  }))

  const releasedSourceSnapshotIds = await resolveReleasedSourceSnapshotIds(ctx, userId, content._id, releasedOrderSet)
  if (releasedSourceSnapshotIds === null) return null

  const formativeSlots = await loadCanonicalFormativeSlotsForSession(ctx, userId, {
    session,
    learningVoidId: learningVoid._id,
    releasedSurfaceRoles: releasedRoles,
    includeSavedResponse,
  })
  if (formativeSlots === null) return null

  const retrievalApplicability = stageState.retrievalApplicability
  const retrievalState: PhaseDCanvasTeachingProjection['retrievalState'] =
    retrievalApplicability === 'selected' && briefSnapshot?.retrievalObjectiveId
      ? { status: 'selected', targetObjectiveId: briefSnapshot.retrievalObjectiveId }
      : retrievalApplicability === 'not_applicable_no_prior_teaching'
        ? { status: 'not_applicable_no_prior_teaching', marker: briefSnapshot?.retrievalMarker ?? 'no_prior_target' }
        : retrievalApplicability === 'retrieval_evidence_unavailable'
          ? { status: 'retrieval_evidence_unavailable' }
          : { status: 'retrieval_target_unknown' }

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
    surfaces,
    withheldSurfaces: stageState.withheldSurfaces,
    claims,
    formativeSlots,
    releasedSourceSnapshotIds,
  }
}
