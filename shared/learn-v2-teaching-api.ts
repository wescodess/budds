import { z } from 'zod'
import {
  LEARN_RICH_CONTENT_LIMITS,
  LEARN_RICH_CONTENT_VERSION,
  hasProhibitedRichTextChars,
  hasUnpairedUtf16Surrogate,
  learnRichContentToPlainText,
  validateLearnLink,
  validateLearnRichContent,
  type LearnRichContentBody,
} from './learn-rich-content'
import {
  LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS,
  LEARN_V2_TEACHING_PURPOSES,
  type LearnV2PublicTeachingUnavailableReason,
} from './learn-v2-learner-brief'
import {
  learnIdSchema,
  learnRevisionSchema,
  learnTextSchema,
  learnTimestampSchema,
  parseLearnContract,
} from './learn-v2-responses'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  canReleaseSurfaceAtStage,
  learnSessionStageDeliveryStateSchema,
  type LearnSessionStageDeliveryState,
  type LearnTeachingSurfaceRole,
} from './learn-v2-formative'
import type { LearnWorkloadTreatment } from './learn-v2-scheduling'
import {
  LEARN_V2_MASTERY_LOOP_BLOCKS,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  type LearnV2SessionContentCandidate,
  type LearnV2TeachingCandidateV2,
} from './learn-v2-session-content'

const LEARN_V2_WORKLOAD_TREATMENTS = ['standard', 'calibration_compact'] as const satisfies readonly LearnWorkloadTreatment[]

export const LEARN_V2_TEACHING_API_VERSION = 'learn-v2.teaching-api.v1' as const

export const learnPublicSurfaceRoleSchema = z.enum([
  'retrieval_prompt',
  'retrieval_guide',
  'prediction_prompt',
  'prediction_guide',
  'explanation_body',
  'worked_example_body',
  'practice_prompt',
  'practice_guide',
  'independent_application_prompt',
  'teach_back_prompt',
  'teach_back_guide',
])

export const learnPublicUnavailableReasonSchema = z.enum(LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS)

const learnRichContentDocumentSchema = z.custom<LearnRichContentBody>((value) => {
  const result = validateLearnRichContent(value)
  return result.ok
}, 'Invalid rich content document')

export const learnPublicT1AttributionSchema = z.strictObject({
  canonicalLocator: learnTextSchema(512).refine(url => validateLearnLink(url).ok, 'T1 canonicalLocator must be a valid safe external URL'),
  attributionLabel: learnTextSchema(200),
})

const safePublicPlainTextSchema = (maxCodeUnits: number) => learnTextSchema(maxCodeUnits).refine(
  value => !hasUnpairedUtf16Surrogate(value) && !hasProhibitedRichTextChars(value),
  'Text contains prohibited control, format, or unpaired surrogate characters',
)

export const learnPublicComparisonGuideSchema = z.strictObject({
  feedbackMode: z.literal('reference_comparison'),
  evaluationStatus: z.literal('not_evaluated'),
  essentialPoints: z.array(safePublicPlainTextSchema(800)).min(1).max(4),
})

function refineFadedPracticeSteps(
  fp: { totalSteps: number, suppliedStepCount: number, omittedStepIndexes: number[] },
  ctx: z.RefinementCtx,
) {
  if (fp.suppliedStepCount >= fp.totalSteps) {
    ctx.addIssue({ code: 'custom', message: 'Faded practice suppliedStepCount must be less than totalSteps' })
    return
  }
  const expectedOmitted = Array.from({ length: fp.totalSteps - fp.suppliedStepCount }, (_, offset) => fp.suppliedStepCount + offset)
  if (
    fp.suppliedStepCount + fp.omittedStepIndexes.length !== fp.totalSteps
    || fp.omittedStepIndexes.some((stepIdx, idx) => stepIdx !== expectedOmitted[idx])
  ) {
    ctx.addIssue({
      code: 'custom',
      message: `Faded practice omittedStepIndexes must exactly equal ${fp.suppliedStepCount}..${fp.totalSteps - 1}`,
    })
  }
}

export const learnPublicFadedPracticePromptSchema = z.strictObject({
  totalSteps: z.number().int().min(2).max(8),
  suppliedStepCount: z.number().int().min(1).max(7),
  omittedStepIndexes: z.array(z.number().int().min(0).max(7)).min(1).max(7),
}).superRefine(refineFadedPracticeSteps)

export const learnPublicFadedPracticeGuideSchema = z.strictObject({
  totalSteps: z.number().int().min(2).max(8),
  suppliedStepCount: z.number().int().min(1).max(7),
  omittedStepIndexes: z.array(z.number().int().min(0).max(7)).min(1).max(7),
  finalStepSummary: safePublicPlainTextSchema(400),
}).superRefine(refineFadedPracticeSteps)

export const learnPublicTeachingSurfaceSchema = z.strictObject({
  surfaceId: learnTextSchema(128),
  role: learnPublicSurfaceRoleSchema,
  path: learnTextSchema(128),
  targetObjectiveId: learnIdSchema<'learnObjectives'>(),
  caseRole: z.enum(['none', 'worked_example_a', 'faded_practice_p', 'independent_application_b', 'remediation_replacement']),
  releaseBoundary: z.enum([
    'immediate',
    'after_retrieval_response',
    'after_prediction_response',
    'after_practice_response',
    'after_application_sealed_and_teach_back_response',
  ]),
  provenanceTier: z.enum(['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis']),
  provenanceLabel: z.enum(['source_checked', 'fetched_attributed', 'not_source_checked']),
  t1Attribution: learnPublicT1AttributionSchema.nullable(),
  richContentVersion: z.literal(LEARN_RICH_CONTENT_VERSION),
  body: learnRichContentDocumentSchema,
  plainText: learnTextSchema(LEARN_RICH_CONTENT_LIMITS.maxPlainTextCodeUnits),
  claimOrders: z.array(z.number().int().min(0).max(31)).max(8),
  comparisonGuide: learnPublicComparisonGuideSchema.nullable(),
  fadedPracticePrompt: learnPublicFadedPracticePromptSchema.nullable(),
  fadedPracticeGuide: learnPublicFadedPracticeGuideSchema.nullable(),
}).superRefine((surface, ctx) => {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[surface.role]
  if (surface.path !== descriptor.path) {
    ctx.addIssue({ code: 'custom', message: `Surface path must match registry path ${descriptor.path}` })
  }
  if (surface.releaseBoundary !== descriptor.releaseBoundary) {
    ctx.addIssue({ code: 'custom', message: `Surface releaseBoundary must match registry ${descriptor.releaseBoundary}` })
  }
  if (descriptor.isGuide && surface.comparisonGuide === null) {
    ctx.addIssue({ code: 'custom', message: `Released guide surface ${surface.role} must include comparisonGuide` })
  }
  if (!descriptor.isGuide && surface.comparisonGuide !== null) {
    ctx.addIssue({ code: 'custom', message: `Non-guide surface ${surface.role} must not include comparisonGuide` })
  }
  if (surface.role === 'practice_prompt' && (surface.fadedPracticePrompt === null || surface.fadedPracticeGuide !== null)) {
    ctx.addIssue({ code: 'custom', message: 'practice_prompt must expose fadedPracticePrompt only (never finalStepSummary)' })
  }
  if (surface.role === 'practice_guide' && (surface.fadedPracticeGuide === null || surface.fadedPracticePrompt !== null)) {
    ctx.addIssue({ code: 'custom', message: 'practice_guide must expose fadedPracticeGuide only' })
  }
  if (surface.role !== 'practice_prompt' && surface.role !== 'practice_guide' && (surface.fadedPracticePrompt !== null || surface.fadedPracticeGuide !== null)) {
    ctx.addIssue({ code: 'custom', message: `Non-practice surface ${surface.role} must not carry fadedPractice fields` })
  }
  if (!descriptor.allowedTiers.includes(surface.provenanceTier)) {
    ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} does not allow provenanceTier ${surface.provenanceTier}` })
  }
  const expectedProvenanceLabel = surface.provenanceTier === 'T0_accepted_evidence'
    ? 'source_checked'
    : surface.provenanceTier === 'T1_fetched_attributed'
      ? 'fetched_attributed'
      : 'not_source_checked'
  if (surface.provenanceLabel !== expectedProvenanceLabel) {
    ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} provenanceLabel must match provenanceTier (${expectedProvenanceLabel})` })
  }
  if (surface.provenanceTier === 'T1_fetched_attributed' && surface.t1Attribution === null) {
    ctx.addIssue({ code: 'custom', message: `T1 surface ${surface.role} requires t1Attribution` })
  }
  if (surface.provenanceTier !== 'T1_fetched_attributed' && surface.t1Attribution !== null) {
    ctx.addIssue({ code: 'custom', message: `Non-T1 surface ${surface.role} must not include t1Attribution` })
  }
  if (surface.plainText !== learnRichContentToPlainText(surface.body)) {
    ctx.addIssue({ code: 'custom', message: 'Public surface plainText must equal deterministic accessible plain-text projection' })
  }
  const surfaceClaimSet = new Set(surface.claimOrders)
  if (surfaceClaimSet.size !== surface.claimOrders.length) {
    ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} claimOrders must be unique` })
  }
  const segmentClaimSet = new Set(surface.body.segments.flatMap(segment => segment.claimOrders))
  if (segmentClaimSet.size !== surfaceClaimSet.size || [...segmentClaimSet].some(id => !surfaceClaimSet.has(id))) {
    ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} claimOrders must exactly match body segment claimOrders union` })
  }
})
export type LearnPublicTeachingSurface = z.infer<typeof learnPublicTeachingSurfaceSchema>

export const learnPublicWithheldSurfaceSchema = z.strictObject({
  role: learnPublicSurfaceRoleSchema,
  releaseBoundary: z.enum([
    'immediate',
    'after_retrieval_response',
    'after_prediction_response',
    'after_practice_response',
    'after_application_sealed_and_teach_back_response',
  ]),
  reasonCode: z.enum(['test_open', 'not_delivered', 'retrieval_target_unknown', 'retrieval_evidence_unavailable', 'unavailable']),
}).superRefine((withheld, ctx) => {
  const expectedBoundary = LEARN_V2_SURFACE_REGISTRY[withheld.role].releaseBoundary
  if (withheld.releaseBoundary !== expectedBoundary) {
    ctx.addIssue({ code: 'custom', message: `Withheld surface ${withheld.role} releaseBoundary must match registry ${expectedBoundary}` })
  }
})
export type LearnPublicWithheldSurface = z.infer<typeof learnPublicWithheldSurfaceSchema>

export const learnPublicClaimSchema = z.strictObject({
  order: z.number().int().min(0).max(31),
  claim: learnTextSchema(1_000),
  provenanceTier: z.enum(['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis']),
  evidenceGroup: z.enum(['primary', 'retrieval']),
  targetObjectiveId: learnIdSchema<'learnObjectives'>(),
  sourceCount: z.number().int().min(0).max(8),
  t1Attribution: learnPublicT1AttributionSchema.nullable(),
}).superRefine((claim, ctx) => {
  if (claim.provenanceTier === 'T0_accepted_evidence') {
    if (claim.sourceCount < 1) {
      ctx.addIssue({ code: 'custom', message: 'T0_accepted_evidence claim requires sourceCount >= 1' })
    }
    if (claim.t1Attribution !== null) {
      ctx.addIssue({ code: 'custom', message: 'T0_accepted_evidence claim must not include t1Attribution' })
    }
  }
  else if (claim.provenanceTier === 'T1_fetched_attributed') {
    if (claim.sourceCount !== 0) {
      ctx.addIssue({ code: 'custom', message: 'T1_fetched_attributed claim must have sourceCount 0' })
    }
    if (claim.t1Attribution === null) {
      ctx.addIssue({ code: 'custom', message: 'T1_fetched_attributed claim requires t1Attribution' })
    }
  }
  else {
    if (claim.sourceCount !== 0) {
      ctx.addIssue({ code: 'custom', message: 'T2_illustrative_synthesis claim must have sourceCount 0' })
    }
    if (claim.t1Attribution !== null) {
      ctx.addIssue({ code: 'custom', message: 'T2_illustrative_synthesis claim must not include t1Attribution' })
    }
  }
})
export type LearnPublicClaim = z.infer<typeof learnPublicClaimSchema>

export const learnPublicObjectiveMetadataSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  title: learnTextSchema(240),
  capability: learnTextSchema(600),
})

export const learnPublicScheduleMetadataSchema = z.strictObject({
  nextReviewAt: learnTimestampSchema.nullable(),
  reviewState: z.enum(['scheduled', 'not_scheduled', 'completed']),
})

export const learnPublicRetrievalStateSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('selected'),
    targetObjectiveId: learnIdSchema<'learnObjectives'>(),
  }),
  z.strictObject({
    status: z.literal('not_applicable_no_prior_teaching'),
    briefMarker: z.enum(['no_prior_target', 'entry_recall']),
  }),
  z.strictObject({
    status: z.literal('retrieval_target_unknown'),
  }),
])

const baseAvailableFields = {
  version: z.literal(LEARN_V2_TEACHING_API_VERSION),
  status: z.literal('available'),
  contentVersion: z.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION),
  sessionContentId: learnIdSchema<'sessionContent'>(),
  contentRevision: learnRevisionSchema,
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  workload: z.enum(LEARN_V2_WORKLOAD_TREATMENTS),
  teachingAvailability: z.enum(['t0_backed', 'teaching_only_t1_t2']),
  assessmentEligibility: z.enum(['eligible_t0', 'ineligible_no_t0']),
  objectiveMetadata: learnPublicObjectiveMetadataSchema,
  scheduleMetadata: learnPublicScheduleMetadataSchema,
  retrievalState: learnPublicRetrievalStateSchema,
  stageState: learnSessionStageDeliveryStateSchema,
  surfaces: z.array(learnPublicTeachingSurfaceSchema).max(16),
  withheldSurfaces: z.array(learnPublicWithheldSurfaceSchema).max(16),
  claims: z.array(learnPublicClaimSchema).max(32),
}

function refineAvailableProjection(
  projection: {
    teachingAvailability: 't0_backed' | 'teaching_only_t1_t2'
    assessmentEligibility: 'eligible_t0' | 'ineligible_no_t0'
    surfaces: LearnPublicTeachingSurface[]
    withheldSurfaces: LearnPublicWithheldSurface[]
    claims: LearnPublicClaim[]
    stageState: LearnSessionStageDeliveryState
  },
  ctx: z.RefinementCtx,
) {
  if (projection.teachingAvailability === 't0_backed' && projection.assessmentEligibility !== 'eligible_t0') {
    ctx.addIssue({ code: 'custom', message: 't0_backed teaching projection requires assessmentEligibility eligible_t0' })
  }
  if (projection.teachingAvailability === 'teaching_only_t1_t2' && projection.assessmentEligibility !== 'ineligible_no_t0') {
    ctx.addIssue({ code: 'custom', message: 'teaching_only_t1_t2 projection requires assessmentEligibility ineligible_no_t0' })
  }

  const releasedRoles = new Set<LearnTeachingSurfaceRole>()
  const seenSurfaceIds = new Set<string>()
  let totalDiagrams = 0
  for (const surface of projection.surfaces) {
    if (releasedRoles.has(surface.role)) {
      ctx.addIssue({ code: 'custom', message: `Duplicate released surface role ${surface.role}` })
    }
    releasedRoles.add(surface.role)
    if (seenSurfaceIds.has(surface.surfaceId)) {
      ctx.addIssue({ code: 'custom', message: `Duplicate released surfaceId ${surface.surfaceId}` })
    }
    seenSurfaceIds.add(surface.surfaceId)
    totalDiagrams += surface.body.segments.filter(segment => segment.kind === 'mermaid').length
    if (projection.teachingAvailability === 'teaching_only_t1_t2') {
      if (surface.provenanceTier === 'T0_accepted_evidence') {
        ctx.addIssue({ code: 'custom', message: `teaching_only_t1_t2 cannot emit T0 surface ${surface.role}` })
      }
      if (surface.role === 'independent_application_prompt') {
        ctx.addIssue({ code: 'custom', message: 'teaching_only_t1_t2 cannot emit independent_application_prompt' })
      }
    }
    const decision = canReleaseSurfaceAtStage(surface.role, projection.stageState)
    if (!decision.allowed) {
      ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} is not authorized for release (${decision.reasonCode})` })
    }
  }
  if (totalDiagrams > LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession) {
    ctx.addIssue({ code: 'custom', message: `Projected surfaces exceed maximum of ${LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession} diagrams` })
  }

  const seenWithheldRoles = new Set<LearnTeachingSurfaceRole>()
  for (const withheld of projection.withheldSurfaces) {
    const expectedBoundary = LEARN_V2_SURFACE_REGISTRY[withheld.role].releaseBoundary
    if (withheld.releaseBoundary !== expectedBoundary) {
      ctx.addIssue({ code: 'custom', message: `Withheld surface ${withheld.role} releaseBoundary must match registry ${expectedBoundary}` })
    }
    if (releasedRoles.has(withheld.role)) {
      ctx.addIssue({ code: 'custom', message: `Surface ${withheld.role} cannot be both released and withheld` })
    }
    if (seenWithheldRoles.has(withheld.role)) {
      ctx.addIssue({ code: 'custom', message: `Duplicate withheld surface role ${withheld.role}` })
    }
    seenWithheldRoles.add(withheld.role)
  }

  const claimsByOrder = new Map<number, LearnPublicClaim>()
  for (const claim of projection.claims) {
    if (claimsByOrder.has(claim.order)) {
      ctx.addIssue({ code: 'custom', message: `Duplicate claim order ${claim.order}` })
    }
    claimsByOrder.set(claim.order, claim)
    if (projection.teachingAvailability === 'teaching_only_t1_t2' && claim.provenanceTier === 'T0_accepted_evidence') {
      ctx.addIssue({ code: 'custom', message: `teaching_only_t1_t2 cannot emit T0 claim ${claim.order}` })
    }
  }

  // Claims MUST ONLY belong to released surfaces, every surface claimOrder must resolve, and tier & evidenceGroup must match.
  const releasedClaimOrders = new Set<number>()
  for (const surface of projection.surfaces) {
    const expectedEvidenceGroup = LEARN_V2_SURFACE_REGISTRY[surface.role].evidenceGroup
    for (const claimOrder of surface.claimOrders) {
      releasedClaimOrders.add(claimOrder)
      const claim = claimsByOrder.get(claimOrder)
      if (!claim) {
        ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} references dangling claim order ${claimOrder}` })
      }
      else {
        if (claim.provenanceTier !== surface.provenanceTier) {
          ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} (${surface.provenanceTier}) cannot reference claim ${claimOrder} (${claim.provenanceTier})` })
        }
        if (claim.evidenceGroup !== expectedEvidenceGroup) {
          ctx.addIssue({ code: 'custom', message: `Surface ${surface.role} (${expectedEvidenceGroup}) cannot reference claim ${claimOrder} from ${claim.evidenceGroup} evidence group` })
        }
      }
    }
  }
  for (const claim of projection.claims) {
    if (!releasedClaimOrders.has(claim.order)) {
      ctx.addIssue({ code: 'custom', message: `Claim ${claim.order} is not referenced by any released surface (hidden-guide claim leak)` })
    }
  }
}

const legacyBaselineBlockSchema = z.strictObject({
  order: z.number().int().min(0).max(9),
  kind: z.enum(LEARN_V2_MASTERY_LOOP_BLOCKS),
  content: learnTextSchema(4_000),
  claimOrders: z.array(z.number().int().min(0).max(31)).min(1).max(8),
})

const legacyBaselineClaimSchema = z.strictObject({
  order: z.number().int().min(0).max(31),
  claim: learnTextSchema(1_000),
  sourceCount: z.number().int().min(1).max(8),
})

const baseLegacyFields = {
  version: z.literal(LEARN_V2_TEACHING_API_VERSION),
  status: z.literal('legacy_baseline'),
  contentVersion: z.literal(LEARN_V2_SESSION_CONTENT_VERSION),
  sessionContentId: learnIdSchema<'sessionContent'>(),
  contentRevision: learnRevisionSchema,
  proseCoverageVerified: z.literal(false),
  blocks: z.array(legacyBaselineBlockSchema).min(1).max(10),
  claims: z.array(legacyBaselineClaimSchema).min(1).max(32),
}

const unavailableRecoveryActionSchema = z.enum([
  'wait',
  'retry_generation',
  'complete_open_test',
  'restore_evidence',
  'contact_support',
  'none',
])

const baseUnavailableFields = {
  version: z.literal(LEARN_V2_TEACHING_API_VERSION),
  status: z.literal('unavailable'),
  reasonCode: learnPublicUnavailableReasonSchema,
  retryable: z.boolean(),
  recoveryAction: unavailableRecoveryActionSchema,
}

export const learnTodayTeachingAvailableSchema = z.strictObject({
  ...baseAvailableFields,
  player: z.literal('today'),
  studySessionId: learnIdSchema<'studySessions'>(),
}).superRefine(refineAvailableProjection)

export const learnTodayTeachingLegacySchema = z.strictObject({
  ...baseLegacyFields,
  player: z.literal('today'),
  studySessionId: learnIdSchema<'studySessions'>(),
})

export const learnTodayTeachingUnavailableSchema = z.strictObject({
  ...baseUnavailableFields,
  player: z.literal('today'),
  studySessionId: learnIdSchema<'studySessions'>().nullable(),
})

export const learnTodayTeachingProjectionSchema = z.discriminatedUnion('status', [
  learnTodayTeachingAvailableSchema,
  learnTodayTeachingLegacySchema,
  learnTodayTeachingUnavailableSchema,
])
export type LearnTodayTeachingProjection = z.infer<typeof learnTodayTeachingProjectionSchema>

export const learnCanvasTeachingAvailableSchema = z.strictObject({
  ...baseAvailableFields,
  player: z.literal('canvas'),
  threadId: learnIdSchema<'learningThreads'>(),
  activityId: learnTextSchema(128),
  rendererVersion: z.literal('learn-adaptive.renderer.rich.v1'),
}).superRefine(refineAvailableProjection)

export const learnCanvasTeachingLegacySchema = z.strictObject({
  ...baseLegacyFields,
  player: z.literal('canvas'),
  threadId: learnIdSchema<'learningThreads'>(),
  activityId: learnTextSchema(128),
  rendererVersion: z.literal('learn-adaptive.renderer.v1'),
})

export const learnCanvasTeachingUnavailableSchema = z.strictObject({
  ...baseUnavailableFields,
  player: z.literal('canvas'),
  threadId: learnIdSchema<'learningThreads'>(),
  activityId: learnTextSchema(128).nullable(),
})

export const learnCanvasTeachingProjectionSchema = z.discriminatedUnion('status', [
  learnCanvasTeachingAvailableSchema,
  learnCanvasTeachingLegacySchema,
  learnCanvasTeachingUnavailableSchema,
])
export type LearnCanvasTeachingProjection = z.infer<typeof learnCanvasTeachingProjectionSchema>

export function defaultRecoveryForUnavailableReason(reasonCode: LearnV2PublicTeachingUnavailableReason): {
  retryable: boolean
  recoveryAction: z.infer<typeof unavailableRecoveryActionSchema>
} {
  switch (reasonCode) {
    case 'test_open':
      return { retryable: false, recoveryAction: 'complete_open_test' }
    case 'evidence_unavailable':
    case 'retrieval_evidence_unavailable':
      return { retryable: false, recoveryAction: 'restore_evidence' }
    case 'stale_brief_input':
    case 'prose_coverage_failed':
    case 'prose_coverage_unverified':
    case 'entailment_verification_failed':
    case 'remediation_change_unverified':
    case 'tier_policy_failed':
    case 'rich_content_invalid':
      return { retryable: true, recoveryAction: 'retry_generation' }
    case 'reconciliation_required':
    case 'not_delivered':
      return { retryable: true, recoveryAction: 'wait' }
    case 'phase_d_teaching_disabled':
    case 'generation_input_too_large':
    case 'verification_input_too_large':
    case 'retrieval_target_unknown':
    case 'remediation_context_unavailable':
    case 'disclosure_unknown':
    case 'unavailable':
      return { retryable: false, recoveryAction: 'none' }
  }
}

export function buildUnavailableTeachingProjection(
  player: 'today',
  reasonCode: LearnV2PublicTeachingUnavailableReason,
  ids: { studySessionId: z.infer<ReturnType<typeof learnIdSchema<'studySessions'>>> | null },
): LearnTodayTeachingProjection
export function buildUnavailableTeachingProjection(
  player: 'canvas',
  reasonCode: LearnV2PublicTeachingUnavailableReason,
  ids: { threadId: z.infer<ReturnType<typeof learnIdSchema<'learningThreads'>>>, activityId: string | null },
): LearnCanvasTeachingProjection
export function buildUnavailableTeachingProjection(
  player: 'today' | 'canvas',
  reasonCode: LearnV2PublicTeachingUnavailableReason,
  ids: { studySessionId?: string | null, threadId?: string, activityId?: string | null },
): LearnTodayTeachingProjection | LearnCanvasTeachingProjection {
  const recovery = defaultRecoveryForUnavailableReason(reasonCode)
  if (player === 'today') {
    return parseLearnContract(learnTodayTeachingUnavailableSchema, {
      version: LEARN_V2_TEACHING_API_VERSION,
      player: 'today',
      status: 'unavailable',
      studySessionId: ids.studySessionId ?? null,
      reasonCode,
      ...recovery,
    })
  }
  return parseLearnContract(learnCanvasTeachingUnavailableSchema, {
    version: LEARN_V2_TEACHING_API_VERSION,
    player: 'canvas',
    status: 'unavailable',
    threadId: ids.threadId,
    activityId: ids.activityId ?? null,
    reasonCode,
    ...recovery,
  })
}

export function projectLearnTeachingForPlayer(
  candidate: LearnV2TeachingCandidateV2,
  context: {
    player: 'today'
    studySessionId: string
    sessionContentId: string
    contentRevision: number
    objectiveMetadata: { objectiveId: string, title: string, capability: string }
    scheduleMetadata: { nextReviewAt: number | null, reviewState: 'scheduled' | 'not_scheduled' | 'completed' }
    stageState: LearnSessionStageDeliveryState
    allowedRoles?: readonly LearnTeachingSurfaceRole[]
  },
): LearnTodayTeachingProjection
export function projectLearnTeachingForPlayer(
  candidate: LearnV2TeachingCandidateV2,
  context: {
    player: 'canvas'
    threadId: string
    activityId: string
    sessionContentId: string
    contentRevision: number
    objectiveMetadata: { objectiveId: string, title: string, capability: string }
    scheduleMetadata: { nextReviewAt: number | null, reviewState: 'scheduled' | 'not_scheduled' | 'completed' }
    stageState: LearnSessionStageDeliveryState
    allowedRoles?: readonly LearnTeachingSurfaceRole[]
  },
): LearnCanvasTeachingProjection
export function projectLearnTeachingForPlayer(
  candidate: LearnV2TeachingCandidateV2,
  context: {
    player: 'today' | 'canvas'
    studySessionId?: string
    threadId?: string
    activityId?: string
    sessionContentId: string
    contentRevision: number
    objectiveMetadata: { objectiveId: string, title: string, capability: string }
    scheduleMetadata: { nextReviewAt: number | null, reviewState: 'scheduled' | 'not_scheduled' | 'completed' }
    stageState: LearnSessionStageDeliveryState
    allowedRoles?: readonly LearnTeachingSurfaceRole[]
  },
): LearnTodayTeachingProjection | LearnCanvasTeachingProjection {
  const stageState = parseLearnContract(learnSessionStageDeliveryStateSchema, context.stageState)
  const roleFilter = context.allowedRoles ? new Set<LearnTeachingSurfaceRole>(context.allowedRoles) : null

  const surfaces: LearnPublicTeachingSurface[] = []
  const withheldSurfaces: LearnPublicWithheldSurface[] = []
  const releasedClaimOrders = new Set<number>()

  for (const surface of candidate.surfaces) {
    if (roleFilter && !roleFilter.has(surface.role)) continue
    const release = canReleaseSurfaceAtStage(surface.role, stageState)
    if (!release.allowed) {
      withheldSurfaces.push({
        role: surface.role,
        releaseBoundary: surface.releaseBoundary,
        reasonCode: release.reasonCode,
      })
      continue
    }

    for (const claimOrder of surface.claimOrders) releasedClaimOrders.add(claimOrder)
    surfaces.push({
      surfaceId: surface.surfaceId,
      role: surface.role,
      path: surface.path,
      targetObjectiveId: surface.targetObjectiveId as z.infer<ReturnType<typeof learnIdSchema<'learnObjectives'>>>,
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
      comparisonGuide: surface.comparisonGuide
        ? {
            feedbackMode: surface.comparisonGuide.feedbackMode,
            evaluationStatus: surface.comparisonGuide.evaluationStatus,
            essentialPoints: [...surface.comparisonGuide.essentialPoints],
          }
        : null,
      fadedPracticePrompt: surface.role === 'practice_prompt' && surface.fadedPractice
        ? {
            totalSteps: surface.fadedPractice.totalSteps,
            suppliedStepCount: surface.fadedPractice.suppliedStepCount,
            omittedStepIndexes: [...surface.fadedPractice.omittedStepIndexes],
          }
        : null,
      fadedPracticeGuide: surface.role === 'practice_guide' && surface.fadedPractice
        ? {
            totalSteps: surface.fadedPractice.totalSteps,
            suppliedStepCount: surface.fadedPractice.suppliedStepCount,
            omittedStepIndexes: [...surface.fadedPractice.omittedStepIndexes],
            finalStepSummary: surface.fadedPractice.finalStepSummary,
          }
        : null,
    })
  }

  const claims: LearnPublicClaim[] = candidate.claims
    .filter(claim => releasedClaimOrders.has(claim.order))
    .map(claim => ({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier,
      evidenceGroup: claim.evidenceGroup,
      targetObjectiveId: claim.targetObjectiveId as z.infer<ReturnType<typeof learnIdSchema<'learnObjectives'>>>,
      sourceCount: claim.supportSourceSnapshotIds.length,
      t1Attribution: claim.t1Attribution
        ? {
            canonicalLocator: claim.t1Attribution.canonicalLocator,
            attributionLabel: claim.t1Attribution.attributionLabel,
          }
        : null,
    }))

  const retrievalState = candidate.retrievalState.status === 'selected'
    ? { status: 'selected' as const, targetObjectiveId: candidate.retrievalState.targetObjectiveId }
    : candidate.retrievalState.status === 'not_applicable_no_prior_teaching'
      ? { status: 'not_applicable_no_prior_teaching' as const, briefMarker: candidate.retrievalState.briefMarker }
      : { status: 'retrieval_target_unknown' as const }

  const base = {
    version: LEARN_V2_TEACHING_API_VERSION,
    status: 'available' as const,
    contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    sessionContentId: context.sessionContentId,
    contentRevision: context.contentRevision,
    purpose: candidate.purpose,
    workload: candidate.workload,
    teachingAvailability: candidate.teachingAvailability,
    assessmentEligibility: candidate.assessmentEligibility,
    objectiveMetadata: context.objectiveMetadata,
    scheduleMetadata: context.scheduleMetadata,
    retrievalState,
    stageState: {
      ...stageState,
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    },
    surfaces,
    withheldSurfaces,
    claims,
  }

  if (context.player === 'today') {
    return parseLearnContract(learnTodayTeachingAvailableSchema, {
      ...base,
      player: 'today',
      studySessionId: context.studySessionId,
    })
  }

  return parseLearnContract(learnCanvasTeachingAvailableSchema, {
    ...base,
    player: 'canvas',
    threadId: context.threadId,
    activityId: context.activityId,
    rendererVersion: 'learn-adaptive.renderer.rich.v1',
  })
}

export function projectLegacyBaselineForPlayer(
  candidate: LearnV2SessionContentCandidate,
  context: {
    player: 'today'
    studySessionId: string
    sessionContentId: string
    contentRevision: number
    releasedBlockKinds?: readonly (typeof LEARN_V2_MASTERY_LOOP_BLOCKS[number])[]
  },
): LearnTodayTeachingProjection
export function projectLegacyBaselineForPlayer(
  candidate: LearnV2SessionContentCandidate,
  context: {
    player: 'canvas'
    threadId: string
    activityId: string
    sessionContentId: string
    contentRevision: number
    releasedBlockKinds?: readonly (typeof LEARN_V2_MASTERY_LOOP_BLOCKS[number])[]
  },
): LearnCanvasTeachingProjection
export function projectLegacyBaselineForPlayer(
  candidate: LearnV2SessionContentCandidate,
  context: {
    player: 'today' | 'canvas'
    studySessionId?: string
    threadId?: string
    activityId?: string
    sessionContentId: string
    contentRevision: number
    releasedBlockKinds?: readonly (typeof LEARN_V2_MASTERY_LOOP_BLOCKS[number])[]
  },
): LearnTodayTeachingProjection | LearnCanvasTeachingProjection {
  const allowed = context.releasedBlockKinds ? new Set(context.releasedBlockKinds) : null
  const blocks = candidate.blocks
    .filter(block => !allowed || allowed.has(block.kind))
    .map(block => ({
      order: block.order,
      kind: block.kind,
      content: block.content,
      claimOrders: [...block.claimOrders],
    }))
  const claimOrderSet = new Set(blocks.flatMap(block => block.claimOrders))
  const claims = candidate.claims
    .filter(claim => claimOrderSet.has(claim.order))
    .map(claim => ({
      order: claim.order,
      claim: claim.claim,
      sourceCount: claim.supportSourceSnapshotIds.length,
    }))

  const base = {
    version: LEARN_V2_TEACHING_API_VERSION,
    status: 'legacy_baseline' as const,
    contentVersion: LEARN_V2_SESSION_CONTENT_VERSION,
    sessionContentId: context.sessionContentId,
    contentRevision: context.contentRevision,
    proseCoverageVerified: false as const,
    blocks,
    claims,
  }

  if (context.player === 'today') {
    return parseLearnContract(learnTodayTeachingLegacySchema, {
      ...base,
      player: 'today',
      studySessionId: context.studySessionId,
    })
  }
  return parseLearnContract(learnCanvasTeachingLegacySchema, {
    ...base,
    player: 'canvas',
    threadId: context.threadId,
    activityId: context.activityId,
    rendererVersion: 'learn-adaptive.renderer.v1',
  })
}

export function createLearnCommandIdempotencyKey(prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9._~-]/g, '_').slice(0, 64) || 'learn'
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  const sanitized = `${safePrefix}_${raw}`.replace(/[^A-Za-z0-9._~-]/g, '_')
  return sanitized.length >= 16 ? sanitized.slice(0, 128) : sanitized.padEnd(16, '0')
}
