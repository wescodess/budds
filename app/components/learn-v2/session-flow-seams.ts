import type { Component } from 'vue'
import { api } from '#convex/api'
import type { LEARN_V2_PUBLIC_API_VERSION, LearnV2ResponseState } from '~~/convex/lib/learnV2PublicContract'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
  type LearnOpenIndependentApplicationRequest,
  type LearnOpenIndependentApplicationResult,
  type LearnOpportunityAssistanceResult,
  type LearnSubstantiveSupportKind,
} from '#shared/learn-v2-assistance'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  type LearnSessionStageDeliveryState,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '#shared/learn-v2-formative'
import type { LearnRichContentBody } from '#shared/learn-rich-content'
import type { z } from 'zod'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  type learnAcceptResponseRequestSchema,
  type learnFinalResponseBundleSchema,
  type LearnResponseReceipt,
} from '#shared/learn-v2-responses'
import { LEARN_V2_CALIBRATION_COMPACT_MINUTES } from '#shared/learn-v2-scheduling'
import {
  learnCanvasTeachingProjectionSchema,
  learnTodayTeachingProjectionSchema,
  type LearnCanvasTeachingProjection,
  type LearnPublicClaim,
  type LearnPublicTeachingSurface,
  type LearnTodayTeachingProjection,
} from '#shared/learn-v2-teaching-api'
import { isTeachingMutationDenied } from '#shared/learn-v2-teaching-mutation'
import type { LearnRichCitationClaim } from '~/utils/render-learn-mermaid'
import { LearnTeachingRouteUnavailableError, readTeachingContract, unwrapTeachingResult, type LearnTeachingContractSource } from '~/utils/learn-v2-teaching-router'

export const LEARN_SESSION_PUBLIC_API_VERSION: typeof LEARN_V2_PUBLIC_API_VERSION = 'learn-v2.public-api.v1'

export type LearnAcceptResponseRequest = z.infer<typeof learnAcceptResponseRequestSchema>
export type LearnFinalResponseBundle = z.infer<typeof learnFinalResponseBundleSchema>

// ============================================================================
// Stable, inactive-until-approved host seams for D16 (#465) and D17 (#466).
// D16 (PrerequisiteRecovery.vue) and D17 (RevisionReplacementRecovery.vue)
// mount through these props or matching named slots without editing
// TodaySession.vue or ReadySessionCanvas.vue.
// ============================================================================

export type LearnSessionHostKind = 'today' | 'canvas'

export interface LearnSessionPrerequisiteRecoveryContext {
  host: LearnSessionHostKind
  studySessionId: string
  sessionRevision: number
  contentRevision: number
  payload: unknown
  onRetry: () => void
  onLeave: () => void
}

export interface LearnSessionReplacementRecoveryContext {
  host: LearnSessionHostKind
  studySessionId: string
  sessionRevision: number
  contentRevision: number
  assessmentOpportunityId: string | null
  submissionId: string | null
  payload: unknown
  onResume: () => void
  onRetry: () => void
  onLeave: () => void
}

export interface LearnSessionPrerequisiteRecoverySeam {
  active: boolean
  payload: unknown
  component?: Component | null
}

export interface LearnSessionReplacementRecoverySeam {
  active: boolean
  payload: unknown
  component?: Component | null
}

// ============================================================================
// Server command & grant contracts for Phase D session flow
// ============================================================================

export type LearnSessionApplicationGrant = Extract<LearnOpenIndependentApplicationResult, { status: 'opened' }>

export type LearnSessionHelpSupportPayload = {
  result: LearnOpportunityAssistanceResult
  content?: {
    kind: 'worked_example' | 'progressive_hint'
    body?: LearnRichContentBody | null
    plainText?: string | null
    claims?: readonly LearnRichCitationClaim[]
    allowedClaimOrders?: readonly number[]
  } | null
}

export type LearnSessionScoreOutcome =
  | {
    status: 'scored'
    submissionId: string
    result: {
      attemptId: string
      scorePercent: number
      thresholdPercent: 80
      scoreCommittedAt: number
      feedbackCodes: readonly string[]
    }
  }
  | {
    status: 'scoring_pending' | 'retryable_failure' | 'reconciliation_required' | 'invalid'
    submissionId: string
    reasonCodes: readonly string[]
  }
  | {
    status: 'disabled' | 'unavailable'
    reasonCodes: readonly string[]
  }

export type LearnIndependentApplicationPromptResult =
  | {
    status: 'available'
    studySessionId: string
    assessmentOpportunityId: string
    deliveryGrantId: string
    policyVersion: string
    phase: string
    revision: number
    caseId: string
    prompt: string
    promptDigest: string
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
  }
  | {
    status: 'withheld' | 'unavailable'
    reasonCode: string
  }

export type LearnEnsureSessionStartedResult =
  | { started: true, sessionRevision?: number, contentRevision?: number }
  | { started: false, reason?: string }

export interface LearnDeliverFormativeFeedbackRequest {
  version: typeof LEARN_V2_FORMATIVE_FEEDBACK_VERSION
  idempotencyKey: string
  responseSlotId: string
  expectedSlotRevision: number
  flow: LearnSessionHostKind
}

export type LearnDeliverFormativeFeedbackResult =
  | { status: 'granted', receipt?: unknown, replayed?: boolean }
  | { status: 'denied' | 'disabled' | 'unavailable', reasonCode: string }

export class LearnFormativeFeedbackDeliveryError extends Error {
  readonly receipt: LearnResponseReceipt
  readonly status: string
  readonly reasonCode: string
  readonly responseSlotId: string | null
  readonly expectedSlotRevision: number | null
  readonly feedbackIdempotencyKey: string | null

  constructor(
    receipt: LearnResponseReceipt,
    status: string,
    reasonCode: string,
    context?: {
      responseSlotId?: string
      expectedSlotRevision?: number
      feedbackIdempotencyKey?: string
    },
  ) {
    super(`Formative feedback delivery failed (${status}: ${reasonCode})`)
    this.name = 'LearnFormativeFeedbackDeliveryError'
    this.receipt = receipt
    this.status = status
    this.reasonCode = reasonCode
    this.responseSlotId = context?.responseSlotId ?? null
    this.expectedSlotRevision = context?.expectedSlotRevision ?? null
    this.feedbackIdempotencyKey = context?.feedbackIdempotencyKey ?? null
  }
}

export interface LearnSessionFlowCommands {
  ensureSessionStarted?: () => Promise<LearnEnsureSessionStartedResult>
  commitFormativeResponse?: (request: LearnAcceptResponseRequest) => Promise<LearnResponseReceipt>
  deliverFormativeFeedback?: (request: LearnDeliverFormativeFeedbackRequest) => Promise<LearnDeliverFormativeFeedbackResult>
  openIndependentApplication?: (request: LearnOpenIndependentApplicationRequest) => Promise<LearnOpenIndependentApplicationResult>
  readIndependentApplicationPrompt?: (input: {
    studySessionId: string
    assessmentOpportunityId?: string
    flow: LearnSessionHostKind
  }) => Promise<LearnIndependentApplicationPromptResult>
  requestApplicationHelp?: (input: {
    assessmentOpportunityId: string
    studySessionId: string
    expectedSessionRevision: number
    supportKind: Extract<LearnSubstantiveSupportKind, 'worked_example' | 'progressive_hint'>
    idempotencyKey: string
  }) => Promise<LearnSessionHelpSupportPayload>
  submitFinalBundle?: (submission: LearnFinalResponseBundle | LearnAcceptResponseRequest) => Promise<LearnResponseReceipt>
  scoreSubmission?: (input: {
    version: typeof LEARN_V2_PUBLIC_API_VERSION
    submissionId: string
    idempotencyKey: string
  }) => Promise<LearnSessionScoreOutcome>
  readResponseState?: (input: {
    version: typeof LEARN_V2_PUBLIC_API_VERSION
    target: { responseSlotId: string } | { assessmentOpportunityId: string }
  }) => Promise<LearnV2ResponseState>
  refreshProjection?: () => Promise<void> | void
}

export type LearnTeachingProjection = LearnTodayTeachingProjection | LearnCanvasTeachingProjection
export type LearnAvailableTeachingProjection =
  | Extract<LearnTodayTeachingProjection, { status: 'available' }>
  | Extract<LearnCanvasTeachingProjection, { status: 'available' }>
export type LearnUnavailableTeachingProjection =
  | Extract<LearnTodayTeachingProjection, { status: 'unavailable' }>
  | Extract<LearnCanvasTeachingProjection, { status: 'unavailable' }>

export type LearnSessionStudyStepId = 'retrieval' | 'prediction' | 'explanation' | 'worked_example' | 'practice'
export type LearnSessionViewStep =
  | LearnSessionStudyStepId
  | 'threshold'
  | 'look_back'
  | 'opening'
  | 'case'
  | 'submitted'
  | 'no_case'
  | 'teaching_only_done'

export type LearnSessionProgressSegment = {
  id: 'retrieve' | 'predict' | 'learn' | 'practice'
  label: string
  completed: boolean
  current: boolean
}

export type LearnStudySummaryItem = {
  kind: 'worked_example' | 'practice'
  label: string
  title: string
}

export function parseTodayTeachingProjection(raw: unknown): LearnTodayTeachingProjection | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = 'teachingProjection' in raw && (raw as { teachingProjection?: unknown }).teachingProjection
    ? (raw as { teachingProjection: unknown }).teachingProjection
    : raw
  const parsed = learnTodayTeachingProjectionSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export function parseCanvasTeachingProjection(raw: unknown): LearnCanvasTeachingProjection | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = 'teachingProjection' in raw && (raw as { teachingProjection?: unknown }).teachingProjection
    ? (raw as { teachingProjection: unknown }).teachingProjection
    : raw
  const parsed = learnCanvasTeachingProjectionSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export function getSurfaceByRole(
  projection: LearnAvailableTeachingProjection,
  role: LearnTeachingSurfaceRole,
): LearnPublicTeachingSurface | null {
  return projection.surfaces.find(surface => surface.role === role) ?? null
}

export function isSurfaceWithheld(
  projection: LearnAvailableTeachingProjection,
  role: LearnTeachingSurfaceRole,
): { withheld: true, reasonCode: string } | { withheld: false } {
  const entry = projection.withheldSurfaces.find(surface => surface.role === role)
  return entry ? { withheld: true, reasonCode: entry.reasonCode } : { withheld: false }
}

/**
 * Project ONLY the claims referenced by a single authorized surface.
 * Unreferenced claims from other stages or withheld guides are never passed to RichContent.
 */
export function claimsForSurface(
  projection: LearnAvailableTeachingProjection,
  surface: LearnPublicTeachingSurface | null,
): LearnRichCitationClaim[] {
  if (!surface || surface.claimOrders.length === 0) return []
  const allowed = new Set(surface.claimOrders)
  return projection.claims
    .filter((claim: LearnPublicClaim) => allowed.has(claim.order))
    .map((claim: LearnPublicClaim): LearnRichCitationClaim => ({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: claim.provenanceTier,
      sourceCount: claim.sourceCount,
      t1Attribution: claim.t1Attribution
        ? {
            canonicalLocator: claim.t1Attribution.canonicalLocator,
            attributionLabel: claim.t1Attribution.attributionLabel,
          }
        : null,
    }))
}

/**
 * Extract a short, safe case label (name only, never full body/steps) for the threshold
 * "What you studied" list and Help drawer item subtitle.
 */
export function extractSafeSurfaceTitle(
  surface: LearnPublicTeachingSurface | null,
  fallback: string,
): string {
  if (!surface) return fallback
  const firstSegment = surface.body.segments.find(segment => segment.kind === 'markdown')
  if (firstSegment && firstSegment.kind === 'markdown') {
    const lines = firstSegment.source.split('\n').map(line => line.trim()).filter(Boolean)
    const heading = lines.find(line => /^#{3,6}\s+/.test(line))
    if (heading) {
      const cleaned = heading.replace(/^#{3,6}\s+/, '').replace(/[*_`]/g, '').trim()
      if (cleaned) return truncateTitle(cleaned)
    }
  }
  const plainFirstLine = surface.plainText
    .split('\n')
    .map(line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^#{1,6}\s+/, '').trim())
    .find(Boolean)
  if (!plainFirstLine) return fallback
  const firstSentence = plainFirstLine.split(/(?<=[.?!])\s+/)[0] ?? plainFirstLine
  return truncateTitle(firstSentence)
}

function truncateTitle(text: string, maxLength = 96): string {
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength - 1).trimEnd()}…`
}

/**
 * Compute learner-safe provenance caption per approved design decisions:
 * - T0: "from your sources" (no warning mark)
 * - T1: "From the web, not yet verified" (text-foreground)
 * - T2: "Written by Budds, not source-checked" (text-foreground)
 */
export function surfaceProvenanceCaption(surface: LearnPublicTeachingSurface | null): {
  text: string
  emphasized: boolean
} {
  if (!surface || surface.provenanceTier === 'T0_accepted_evidence') {
    return { text: 'from your sources', emphasized: false }
  }
  if (surface.provenanceTier === 'T1_fetched_attributed') {
    return { text: 'From the web, not yet verified', emphasized: true }
  }
  return { text: 'Written by Budds, not source-checked', emphasized: true }
}

/**
 * Compact effective duration & purpose metadata for the Today header eyebrow.
 * Shows compact duration/purpose quietly only when applicable; never exposes raw enum codes.
 */
export function formatTodayEyebrow(options: {
  estimatedMinutes: number
  hideTimeGuidance: boolean
  workload: LearnAvailableTeachingProjection['workload']
  purpose: LearnAvailableTeachingProjection['purpose']
}): string {
  const parts: string[] = ['Today']
  if (options.purpose === 'review') {
    parts.push('Review')
  }
  else if (options.purpose === 'remediation') {
    parts.push('Different angle')
  }
  if (options.workload === 'calibration_compact') {
    parts.push('Shorter session')
  }
  if (!options.hideTimeGuidance) {
    const minutes = options.workload === 'calibration_compact'
      ? Math.min(options.estimatedMinutes, LEARN_V2_CALIBRATION_COMPACT_MINUTES)
      : options.estimatedMinutes
    parts.push(`about ${minutes} minutes`)
  }
  return parts.join(' · ')
}

/**
 * Determine which study stages apply for this projection.
 * Honors declared Canvas applicability: a direct Canvas application returns []
 * so it opens straight on the Canvas threshold without imposing fake study tasks.
 */
export function resolveApplicableStudySteps(
  projection: LearnAvailableTeachingProjection,
): LearnSessionStudyStepId[] {
  const { stageState } = projection
  const steps: LearnSessionStudyStepId[] = []

  const hasRetrieval =
    stageState.retrievalApplicability === 'selected'
    && stageState.stages.retrieval.status !== 'not_applicable'
    && stageState.stages.retrieval.status !== 'blocked_unknown_target'
    && (getSurfaceByRole(projection, 'retrieval_prompt') !== null || isSurfaceWithheld(projection, 'retrieval_prompt').withheld)
  if (hasRetrieval) steps.push('retrieval')

  const hasPrediction =
    stageState.stages.prediction.status !== 'not_applicable'
    && (getSurfaceByRole(projection, 'prediction_prompt') !== null || isSurfaceWithheld(projection, 'prediction_prompt').withheld)
  if (hasPrediction) steps.push('prediction')

  if (getSurfaceByRole(projection, 'explanation_body') !== null || isSurfaceWithheld(projection, 'explanation_body').withheld) {
    steps.push('explanation')
  }
  if (getSurfaceByRole(projection, 'worked_example_body') !== null || isSurfaceWithheld(projection, 'worked_example_body').withheld) {
    steps.push('worked_example')
  }

  const hasPractice =
    stageState.stages.practice.status !== 'not_applicable'
    && (getSurfaceByRole(projection, 'practice_prompt') !== null || isSurfaceWithheld(projection, 'practice_prompt').withheld)
  if (hasPractice) steps.push('practice')

  return steps
}

export function isDirectApplicationOnly(projection: LearnAvailableTeachingProjection): boolean {
  return resolveApplicableStudySteps(projection).length === 0
    && projection.assessmentEligibility === 'eligible_t0'
}

export function hasApplicableTeachBack(stageState: LearnSessionStageDeliveryState): boolean {
  return stageState.stages.teach_back.status !== 'not_applicable'
}

export function isFormativeStageSatisfied(
  stageState: LearnSessionStageDeliveryState,
  stage: LearnV2FormativeStage,
): boolean {
  const entry = stageState.stages[stage]
  if (stage === 'retrieval' && stageState.retrievalApplicability !== 'selected') {
    return true
  }
  return entry.status === 'not_applicable' || entry.status === 'response_accepted_guide_released'
}

export function deriveInitialViewStep(
  projection: LearnAvailableTeachingProjection,
  applicationGrant: LearnSessionApplicationGrant | null,
): LearnSessionViewStep {
  const { stageState } = projection
  if (stageState.applicationSealed) {
    return 'submitted'
  }
  if (applicationGrant) {
    return getSurfaceByRole(projection, 'independent_application_prompt') ? 'case' : 'opening'
  }

  const studySteps = resolveApplicableStudySteps(projection)
  if (studySteps.length === 0) {
    if (projection.assessmentEligibility === 'ineligible_no_t0') {
      return 'teaching_only_done'
    }
    return 'threshold'
  }

  if (stageState.currentStage === 'completed') {
    return projection.assessmentEligibility === 'ineligible_no_t0' ? 'teaching_only_done' : 'submitted'
  }

  if (stageState.currentStage === 'independent_application' || stageState.currentStage === 'teach_back') {
    return projection.assessmentEligibility === 'ineligible_no_t0' ? 'teaching_only_done' : 'threshold'
  }

  if (studySteps.includes(stageState.currentStage as LearnSessionStudyStepId)) {
    return stageState.currentStage as LearnSessionStudyStepId
  }

  return studySteps[0]!
}

export function buildStudyProgressSegments(
  projection: LearnAvailableTeachingProjection,
  viewStep: LearnSessionViewStep,
): LearnSessionProgressSegment[] {
  const steps = resolveApplicableStudySteps(projection)
  const segments: Array<{ id: LearnSessionProgressSegment['id'], label: string, members: LearnSessionStudyStepId[] }> = []

  if (steps.includes('retrieval')) {
    segments.push({ id: 'retrieve', label: 'Retrieve', members: ['retrieval'] })
  }
  if (steps.includes('prediction')) {
    segments.push({ id: 'predict', label: 'Predict', members: ['prediction'] })
  }
  if (steps.includes('explanation') || steps.includes('worked_example')) {
    segments.push({
      id: 'learn',
      label: 'Learn',
      members: steps.filter((s): s is 'explanation' | 'worked_example' => s === 'explanation' || s === 'worked_example'),
    })
  }
  if (steps.includes('practice')) {
    segments.push({ id: 'practice', label: 'Practice', members: ['practice'] })
  }

  const postStudy = viewStep === 'threshold' || viewStep === 'look_back' || viewStep === 'no_case'
    || viewStep === 'opening' || viewStep === 'case' || viewStep === 'submitted' || viewStep === 'teaching_only_done'

  const activeSegmentIndex = postStudy
    ? segments.length - 1
    : segments.findIndex(segment => segment.members.includes(viewStep as LearnSessionStudyStepId))

  return segments.map((segment, index) => ({
    id: segment.id,
    label: segment.label,
    completed: postStudy ? true : activeSegmentIndex >= 0 && index <= activeSegmentIndex,
    current: !postStudy && index === activeSegmentIndex,
  }))
}

export function buildStudySummaryItems(
  projection: LearnAvailableTeachingProjection,
): LearnStudySummaryItem[] {
  const items: LearnStudySummaryItem[] = []
  const workedExample = getSurfaceByRole(projection, 'worked_example_body')
  if (workedExample) {
    items.push({
      kind: 'worked_example',
      label: 'Worked example',
      title: extractSafeSurfaceTitle(workedExample, 'Worked example from your sources'),
    })
  }
  const practicePrompt = getSurfaceByRole(projection, 'practice_prompt')
  if (practicePrompt && projection.stageState.stages.practice.status !== 'not_applicable') {
    items.push({
      kind: 'practice',
      label: 'Your practice',
      title: extractSafeSurfaceTitle(practicePrompt, 'Practice case'),
    })
  }
  return items
}

export function createSessionCommandKey(prefix: string): string {
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  const sanitized = `${prefix}_${raw}`.replace(/[^A-Za-z0-9._~-]/g, '_')
  return sanitized.length >= 16 ? sanitized.slice(0, 128) : sanitized.padEnd(16, '0')
}

export function deriveFeedbackIdempotencyKey(baseKey: string): string {
  const sanitized = `fb_${baseKey}`.replace(/[^A-Za-z0-9._~-]/g, '_')
  return sanitized.length >= 16 ? sanitized.slice(0, 128) : sanitized.padEnd(16, '0')
}

/**
 * Default Convex-backed session commands. `treatmentContract` is read at call
 * time (never frozen at setup): when the server-authorized treatment contract
 * is present, commands address the versioned `learnV2Teaching.*` registrations;
 * otherwise they keep the exact ordinary `learnV2Responses.*` / `learnV2Mastery.*`
 * call path.
 */
export function createDefaultConvexFlowCommands(
  flow: LearnSessionHostKind = 'today',
  treatmentContract: LearnTeachingContractSource = null,
): LearnSessionFlowCommands {
  if (import.meta.server) return {}
  type Callable = { mutate: (args: never) => Promise<unknown> }
  let acceptResponseMutation: ReturnType<typeof useConvexMutation<typeof api.learnV2Responses.acceptResponse>> | null = null
  let deliverFormativeFeedbackMutation: ReturnType<typeof useConvexMutation<typeof api.learnV2Responses.deliverFormativeFeedback>> | null = null
  let acceptMasteryMutation: ReturnType<typeof useConvexMutation<typeof api.learnV2Mastery.acceptMasterySubmission>> | null = null
  let scoreMasteryAction: ReturnType<typeof useConvexAction<typeof api.learnV2Mastery.scoreMasterySubmission>> | null = null
  let deliverAssistanceMutation: ReturnType<typeof useConvexMutation<typeof api.learnV2Mastery.deliverOpportunityAssistance>> | null = null
  let openApplicationMutation: ReturnType<typeof useConvexMutation<typeof api.learnV2Mastery.openIndependentApplication>> | null = null
  let convex: ReturnType<typeof useConvex> | null = null
  let treatmentAcceptResponse: Callable | null = null
  let treatmentDeliverFeedback: Callable | null = null
  let treatmentAcceptMastery: Callable | null = null
  let treatmentScoreMastery: Callable | null = null
  let treatmentDeliverAssistance: Callable | null = null
  let treatmentOpenApplication: Callable | null = null

  try { acceptResponseMutation = useConvexMutation(api.learnV2Responses.acceptResponse) } catch { /* unavailable in isolated harness */ }
  try { deliverFormativeFeedbackMutation = useConvexMutation(api.learnV2Responses.deliverFormativeFeedback) } catch { /* unavailable in isolated harness */ }
  try { acceptMasteryMutation = useConvexMutation(api.learnV2Mastery.acceptMasterySubmission) } catch { /* unavailable in isolated harness */ }
  try { scoreMasteryAction = useConvexAction(api.learnV2Mastery.scoreMasterySubmission) } catch { /* unavailable in isolated harness */ }
  try { deliverAssistanceMutation = useConvexMutation(api.learnV2Mastery.deliverOpportunityAssistance) } catch { /* unavailable in isolated harness */ }
  try { openApplicationMutation = useConvexMutation(api.learnV2Mastery.openIndependentApplication) } catch { /* unavailable in isolated harness */ }
  try { convex = useConvex() } catch { /* unavailable in isolated harness */ }
  try { treatmentAcceptResponse = useConvexMutation(api.learnV2Teaching.acceptResponse) as Callable } catch { /* unavailable in isolated harness */ }
  try { treatmentDeliverFeedback = useConvexMutation(api.learnV2Teaching.deliverFormativeFeedback) as Callable } catch { /* unavailable in isolated harness */ }
  try { treatmentAcceptMastery = useConvexMutation(api.learnV2Teaching.acceptMasterySubmission) as Callable } catch { /* unavailable in isolated harness */ }
  try { treatmentScoreMastery = useConvexAction(api.learnV2Teaching.scoreMasterySubmission) as Callable } catch { /* unavailable in isolated harness */ }
  try { treatmentDeliverAssistance = useConvexMutation(api.learnV2Teaching.deliverOpportunityAssistance) as Callable } catch { /* unavailable in isolated harness */ }
  try { treatmentOpenApplication = useConvexMutation(api.learnV2Teaching.openIndependentApplication) as Callable } catch { /* unavailable in isolated harness */ }

  const activeContract = () => readTeachingContract(treatmentContract)
  const requireTreatment = (callable: Callable | null) => {
    if (!callable) throw new LearnTeachingRouteUnavailableError()
    return callable
  }
  const acceptResponse = async (request: LearnAcceptResponseRequest) => {
    const contract = activeContract()
    if (!contract) return await acceptResponseMutation!.mutate(request as never) as LearnResponseReceipt
    return unwrapTeachingResult<LearnResponseReceipt>(await requireTreatment(treatmentAcceptResponse).mutate({ contract, submission: request } as never), 'receipt')
  }
  const deliverFeedback = async (request: Record<string, unknown>) => {
    const contract = activeContract()
    if (!contract) return await deliverFormativeFeedbackMutation!.mutate(request as never) as { status?: string, reasonCode?: string, receipt?: unknown, replayed?: boolean } | null
    const envelope = await requireTreatment(treatmentDeliverFeedback).mutate({ contract, ...request } as never) as { status?: string, result?: unknown }
    // Treatment unavailability maps to the ordinary non-granted feedback outcome.
    return envelope?.status === 'ok'
      ? envelope.result as { status?: string, reasonCode?: string, receipt?: unknown, replayed?: boolean } | null
      : { status: 'unavailable', reasonCode: 'unavailable' }
  }

  return {
    ...(acceptResponseMutation
      ? {
          commitFormativeResponse: async (request) => {
            const receipt = await acceptResponse(request)
            if (
              receipt.kind === 'accepted'
              && 'responseSlotId' in receipt.target
              && deliverFormativeFeedbackMutation
            ) {
              const responseSlotId = String(receipt.target.responseSlotId)
              const expectedSlotRevision = typeof receipt.revision === 'number' && receipt.revision >= 1
                ? receipt.revision
                : request.response.expectedRevision + 1
              const feedbackIdempotencyKey = deriveFeedbackIdempotencyKey(request.idempotencyKey)
              let feedbackResult: { status?: string, reasonCode?: string } | null
              try {
                feedbackResult = await deliverFeedback({
                  version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
                  idempotencyKey: feedbackIdempotencyKey,
                  responseSlotId: responseSlotId as never,
                  expectedSlotRevision,
                  flow,
                })
              }
              catch {
                throw new LearnFormativeFeedbackDeliveryError(
                  receipt,
                  'unavailable',
                  'transport_error',
                  { responseSlotId, expectedSlotRevision, feedbackIdempotencyKey },
                )
              }
              if (!feedbackResult || feedbackResult.status !== 'granted') {
                throw new LearnFormativeFeedbackDeliveryError(
                  receipt,
                  feedbackResult?.status ?? 'unavailable',
                  feedbackResult?.reasonCode ?? 'unavailable',
                  { responseSlotId, expectedSlotRevision, feedbackIdempotencyKey },
                )
              }
            }
            return receipt
          },
        }
      : {}),
    ...(deliverFormativeFeedbackMutation
      ? {
          deliverFormativeFeedback: async (request) => {
            const result = await deliverFeedback(request as never)
            if (result?.status === 'granted') {
              return {
                status: 'granted',
                receipt: result.receipt,
                replayed: result.replayed,
              }
            }
            return {
              status: result?.status === 'denied' || result?.status === 'disabled' ? result.status : 'unavailable',
              reasonCode: result?.reasonCode ?? 'unavailable',
            }
          },
        }
      : {}),
    ...(openApplicationMutation
      ? {
          openIndependentApplication: async (request) => {
            const contract = activeContract()
            if (!contract) return await openApplicationMutation!.mutate(request as never) as LearnOpenIndependentApplicationResult
            return unwrapTeachingResult<LearnOpenIndependentApplicationResult>(
              await requireTreatment(treatmentOpenApplication).mutate({ contract, ...request } as never),
              'result',
            )
          },
        }
      : {}),
    ...(deliverAssistanceMutation
      ? {
          requestApplicationHelp: async ({ assessmentOpportunityId, studySessionId, expectedSessionRevision, supportKind, idempotencyKey }) => {
            const request = {
              version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
              studySessionId: studySessionId as never,
              expectedSessionRevision,
              assessmentOpportunityId: assessmentOpportunityId as never,
              supportKind,
              idempotencyKey,
              flow,
            }
            const contract = activeContract()
            let raw: unknown
            if (!contract) raw = await deliverAssistanceMutation!.mutate(request as never)
            else {
              const envelope = await requireTreatment(treatmentDeliverAssistance).mutate({ contract, ...request } as never) as { status?: string, result?: unknown }
              // Treatment unavailability takes the ordinary denied path below.
              raw = envelope?.status === 'ok' ? envelope.result : null
            }
            if (isTeachingMutationDenied(raw) || !raw || typeof raw !== 'object' || !('status' in raw)) {
              const reasonCode = isTeachingMutationDenied(raw) && raw.admission.reasonCode === 'unavailable'
                ? 'evidence_unavailable'
                : 'phase_not_open'
              return {
                result: {
                  status: 'denied',
                  version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
                  policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
                  assessmentOpportunityId: assessmentOpportunityId as never,
                  kind: 'requested_denied',
                  reasonCode,
                  assistancePenaltyApplied: false,
                  requestedAt: Date.now(),
                },
                content: null,
              }
            }
            return {
              result: raw as LearnOpportunityAssistanceResult,
              content: null,
            }
          },
        }
      : {}),
    ...(acceptMasteryMutation
      ? {
          submitFinalBundle: async (submission) => {
            const contract = activeContract()
            const receipt = contract
              ? unwrapTeachingResult<LearnResponseReceipt>(await requireTreatment(treatmentAcceptMastery).mutate({ contract, submission } as never), 'receipt')
              : await acceptMasteryMutation!.mutate({ submission } as never) as LearnResponseReceipt
            if (
              receipt.kind === 'accepted'
              && 'teachBack' in submission
              && 'responseSlotId' in submission.teachBack.target
              && deliverFormativeFeedbackMutation
            ) {
              try {
                await deliverFeedback({
                  version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
                  idempotencyKey: deriveFeedbackIdempotencyKey(submission.idempotencyKey),
                  responseSlotId: submission.teachBack.target.responseSlotId as never,
                  expectedSlotRevision: submission.teachBack.expectedRevision + 1,
                  flow,
                })
              }
              catch {
                // Application seal is already committed; teach-back guide release is non-blocking.
              }
            }
            return receipt
          },
        }
      : {}),
    ...(scoreMasteryAction
      ? {
          scoreSubmission: async (input) => {
            const contract = activeContract()
            if (!contract) return await scoreMasteryAction!.mutate(input as never) as LearnSessionScoreOutcome
            return unwrapTeachingResult<LearnSessionScoreOutcome>(await requireTreatment(treatmentScoreMastery).mutate({ contract, ...input } as never), 'scoring')
          },
        }
      : {}),
    ...(convex
      ? {
          readResponseState: async (input) => {
            const contract = activeContract()
            if (!contract) return await convex!.query(api.learnV2Responses.getResponseState, input as never) as LearnV2ResponseState
            const { target } = input as { target: unknown }
            return unwrapTeachingResult<LearnV2ResponseState>(await convex!.query(api.learnV2Teaching.getResponseState, { contract, target } as never), 'state')
          },
          readIndependentApplicationPrompt: async (input) => {
            const contract = activeContract()
            if (!contract) return await convex!.query(api.learnV2Mastery.getIndependentApplicationPrompt, input as never) as LearnIndependentApplicationPromptResult
            return unwrapTeachingResult<LearnIndependentApplicationPromptResult>(
              await convex!.query(api.learnV2Teaching.getIndependentApplicationPrompt, { contract, ...input } as never),
              'result',
            )
          },
        }
      : {}),
  }
}

export function buildOpenIndependentApplicationRequest(input: {
  idempotencyKey: string
  studySessionId: string
  expectedSessionRevision: number
  expectedContentRevision: number
  teachingEpisodeId: string
  candidateCaseRef: string
  flow: 'today' | 'canvas'
}): LearnOpenIndependentApplicationRequest {
  return {
    version: LEARN_V2_OPEN_APPLICATION_VERSION,
    idempotencyKey: input.idempotencyKey,
    studySessionId: input.studySessionId as never,
    expectedSessionRevision: input.expectedSessionRevision,
    expectedContentRevision: input.expectedContentRevision,
    teachingEpisodeId: input.teachingEpisodeId,
    candidateCaseRef: input.candidateCaseRef,
    flow: input.flow,
  }
}

export function buildFormativeAcceptRequest(input: {
  idempotencyKey: string
  responseSlotId: string
  expectedRevision: number
  text: string
}): LearnAcceptResponseRequest {
  return {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: input.idempotencyKey,
    response: {
      target: { responseSlotId: input.responseSlotId as never },
      expectedRevision: input.expectedRevision,
      payload: { kind: 'text', text: input.text },
    },
  }
}

export function buildFinalApplicationSubmission(input: {
  idempotencyKey: string
  assessmentOpportunityId: string
  expectedApplicationRevision: number
  applicationText: string
  confidence: number
  teachBack?: {
    responseSlotId: string
    expectedRevision: number
    text: string
  } | null
}): LearnFinalResponseBundle | LearnAcceptResponseRequest {
  if (input.teachBack) {
    return {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: input.idempotencyKey,
      teachBack: {
        target: { responseSlotId: input.teachBack.responseSlotId as never },
        expectedRevision: input.teachBack.expectedRevision,
        payload: { kind: 'text', text: input.teachBack.text },
      },
      application: {
        target: { assessmentOpportunityId: input.assessmentOpportunityId as never },
        expectedRevision: input.expectedApplicationRevision,
        payload: { kind: 'text', text: input.applicationText },
        confidence: input.confidence,
      },
    }
  }
  return {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: input.idempotencyKey,
    response: {
      target: { assessmentOpportunityId: input.assessmentOpportunityId as never },
      expectedRevision: input.expectedApplicationRevision,
      payload: { kind: 'text', text: input.applicationText },
      confidence: input.confidence,
    },
  }
}
