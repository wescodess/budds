import { api } from '../../convex/_generated/api'
import { learnV2CanvasMeasurementApi } from '../../convex/learnV2ApiAdapters'
import { assessmentAddress } from './learn-session-requests'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '#shared/learn-v2-assessment-disclosure'
import { LEARN_V2_ASSESSMENT_PHASES, type LearnAssessmentPhase } from '#shared/learn-v2-delayed-check'
import { LEARN_CANVAS_CHECK_TIMING_VERSION, LEARN_TODAY_CHECK_TIMINGS, isLearnCanvasAssessmentPurpose, learnCanvasCheckReceiptSchema, type LearnCanvasCheckReceipt } from '#shared/learn-v2-today-check'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

export const LEARN_CANVAS_CHECK_API_VERSION = 'learn-v2.public-api.v1' as const

export const canvasCheckEndpoints = {
  start: api.learnAdaptiveCanvas.attachReadySession,
  submit: learnV2CanvasMeasurementApi.compatibility.stageResponse,
  score: learnV2CanvasMeasurementApi.compatibility.submitResponse,
  responseState: learnV2CanvasMeasurementApi.getResponseState,
  submitPractice: learnV2CanvasMeasurementApi.acceptResponse,
  teaching: learnV2CanvasMeasurementApi.getPostSealTeaching,
  openPractice: learnV2CanvasMeasurementApi.openPostSealPractice,
  publishFeedback: learnV2CanvasMeasurementApi.publishPostSealFeedback,
  authorizeHelp: learnV2CanvasMeasurementApi.authorizePracticeAssistance,
  citationSource: api.learnV2PostSealTeaching.getPostSealCitationSource,
} as const

export type CanvasCheckTiming = typeof LEARN_TODAY_CHECK_TIMINGS[number]
export type CanvasCheckStart = { studySessionId: string, expectedSessionRevision: number }
export type CanvasCheckSubmit = { studySessionId: string, expectedSessionRevision: number, expectedRevision: number }
export type CanvasCheckBinding = {
  threadId: string
  activityId: string
  checkReference: string | null
  assessmentOpportunityId: string | null
  assessmentSubmissionId: string | null
  submissionId: string | null
  phase: LearnAssessmentPhase | null
  currentEligibility: string | null
  receipt: LearnCanvasCheckReceipt | null
  timing: CanvasCheckTiming | null
  start: CanvasCheckStart | null
  question: string | null
  submit: CanvasCheckSubmit | null
}
export type CanvasCheckProjection = {
  status?: string
  thread: { id: string, revision: number }
  activity: { id: string }
  session?: { studySessionId: string, revision: number } | null
  responsePrompt?: string | null
  declaredStimulus?: string | null
  responseSpec?: { kind: string } | null
  assessment?: {
    assessmentOpportunityId: string, phase: string, submissionId?: string | null, currentEligibility?: string,
    checkReference?: string | null, checkTiming?: unknown, assessmentPurpose?: unknown, reasonCode?: string | null, observations?: unknown
  } | null
  checkReceipt?: unknown
} | null | undefined

export type CanvasCheckReceiptKind = 'saved' | 'scoring_failed' | 'unconfirmed' | 'invalid' | 'passed' | 'not_yet'
export type CanvasCheckStage =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'entry' }
  | { kind: 'open', question: string }
  | { kind: 'receipt', receipt: CanvasCheckReceiptKind }
export type CanvasCheckWork = {
  submissionId: string
  currentEligibility: string
  validitySnapshot: { status: string }
}

const TERMINAL_PHASES: readonly string[] = ['cancelled', 'abandoned']

function assessmentPhase(value: unknown): LearnAssessmentPhase | null {
  return typeof value === 'string' && (LEARN_V2_ASSESSMENT_PHASES as readonly string[]).includes(value) ? value as LearnAssessmentPhase : null
}

function checkTiming(value: unknown): CanvasCheckTiming | null {
  if (!value || typeof value !== 'object') return null
  const { version, timing } = value as { version?: unknown, timing?: unknown }
  if (version !== LEARN_CANVAS_CHECK_TIMING_VERSION || typeof timing !== 'string') return null
  return (LEARN_TODAY_CHECK_TIMINGS as readonly string[]).includes(timing) ? timing as CanvasCheckTiming : 'earlier'
}

function parseReceipt(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const raw = value as { checkTiming?: unknown }
  const timing = checkTiming(raw.checkTiming)
  const parsed = learnCanvasCheckReceiptSchema.safeParse(timing ? { ...raw, checkTiming: { version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing } } : raw)
  return parsed.success ? parsed.data : null
}

export function canvasCheckBinding(canvas: CanvasCheckProjection): CanvasCheckBinding | null {
  return LEARN_MEASUREMENT_CAPABILITIES.responses ? bindCanvasCheckProjection(canvas) : null
}

export function bindCanvasCheckProjection(canvas: CanvasCheckProjection): CanvasCheckBinding | null {
  if (!canvas) return null
  const receipt = canvas.checkReceipt === undefined ? null : parseReceipt(canvas.checkReceipt)
  if (canvas.checkReceipt !== undefined && !receipt) return null
  const assessment = canvas.assessment ?? null
  if (!isLearnCanvasAssessmentPurpose(assessment?.assessmentPurpose ?? receipt?.assessmentPurpose)) return null
  const awaitingStart = !receipt && assessment?.reasonCode === 'awaiting_start' && assessment.observations === undefined
  const delivered = Boolean(receipt) || (assessment !== null && !awaitingStart && assessment.reasonCode !== 'not_admitted' && assessment.observations === undefined)
  const terminal = !receipt && !delivered && !awaitingStart && TERMINAL_PHASES.includes(assessment?.phase ?? '')
  if (!delivered && !awaitingStart && !terminal) return null
  const assessmentOpportunityId = assessment?.assessmentOpportunityId ?? null
  if (!assessmentOpportunityId && !receipt) return null
  const phase = assessment ? assessmentPhase(assessment.phase) : null
  if (assessment && !phase) return null
  const session = canvas.session ?? null
  const question = !receipt && phase === 'test_open' && canvas.status !== 'blocked' && canvas.responseSpec?.kind === 'bounded_rubric' && canvas.responsePrompt?.trim()
    ? [canvas.declaredStimulus, canvas.responsePrompt].filter(Boolean).join('\n\n') : null
  const assessmentSubmissionId = assessment?.submissionId ?? null
  const assessmentCheckReference = typeof assessment?.checkReference === 'string'
    && assessment.checkReference.length > 0 && assessment.checkReference.length <= 256
    ? assessment.checkReference : null
  return {
    threadId: canvas.thread.id,
    activityId: canvas.activity.id,
    checkReference: receipt?.reference ?? assessmentCheckReference,
    assessmentOpportunityId,
    assessmentSubmissionId,
    submissionId: receipt?.submissionId ?? assessmentSubmissionId,
    phase,
    currentEligibility: assessment?.currentEligibility ?? null,
    receipt,
    timing: checkTiming(assessment?.checkTiming) ?? receipt?.checkTiming?.timing ?? null,
    start: awaitingStart && phase === 'ready' && session ? { studySessionId: session.studySessionId, expectedSessionRevision: session.revision } : null,
    question,
    submit: question && session ? { studySessionId: session.studySessionId, expectedSessionRevision: session.revision, expectedRevision: canvas.thread.revision } : null,
  }
}

export function canvasCheckPostSealId(binding: CanvasCheckBinding) {
  return binding.assessmentOpportunityId ?? binding.receipt?.postSealReference?.assessmentOpportunityId ?? null
}

export function canvasCheckLocked(binding: CanvasCheckBinding | null | undefined) {
  return Boolean(binding?.assessmentOpportunityId) && !binding!.receipt && (binding!.phase === null || ['preparing', 'ready', 'test_open'].includes(binding!.phase))
}

export function canvasCheckStartArgs(binding: CanvasCheckBinding, idempotencyKey: string) {
  const start = binding.start
  return start ? { studySessionId: start.studySessionId as never, expectedSessionRevision: start.expectedSessionRevision,
    idempotencyKey, ...assessmentAddress(binding.assessmentOpportunityId) } : null
}

export function canvasCheckSubmitArgs(binding: CanvasCheckBinding, input: { response: string, confidence: number, idempotencyKey: string }) {
  const submit = binding.submit
  return submit ? {
    threadId: binding.threadId as never, activityId: binding.activityId, studySessionId: submit.studySessionId as never,
    expectedSessionRevision: submit.expectedSessionRevision, expectedRevision: submit.expectedRevision, ...input, ...assessmentAddress(binding.assessmentOpportunityId),
  } : null
}

export function canvasCheckScoreArgs(binding: CanvasCheckBinding, submissionId: string) {
  return { threadId: binding.threadId as never, activityId: binding.activityId, submissionId: submissionId as never, idempotencyKey: `adaptive-canvas-check-score-${submissionId}` }
}

export function canvasCheckResponseTarget(assessmentOpportunityId: string) {
  return { version: LEARN_CANVAS_CHECK_API_VERSION, target: { assessmentOpportunityId: assessmentOpportunityId as never } }
}

export function canvasCheckTeachingReference(assessmentOpportunityId: string) {
  return { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: assessmentOpportunityId as never }
}

function resultKind(receipt: Extract<LearnCanvasCheckReceipt, { state: 'result_ready' }>, binding: CanvasCheckBinding, work: CanvasCheckWork | null): CanvasCheckReceiptKind {
  const codes = receipt.result.feedbackCodes
  if (binding.assessmentSubmissionId && binding.assessmentSubmissionId !== receipt.submissionId) return 'unconfirmed'
  if (work && work.submissionId !== receipt.submissionId) return 'unconfirmed'
  if (codes.includes('assisted_result') || codes.includes('excluded_result')) return 'invalid'
  if (binding.currentEligibility === 'excluded' || work?.currentEligibility === 'excluded' || work?.validitySnapshot.status === 'excluded') return 'invalid'
  if (binding.currentEligibility !== null && binding.currentEligibility !== 'eligible') return 'unconfirmed'
  if (work && (work.currentEligibility !== 'eligible' || work.validitySnapshot.status !== 'valid')) return 'unconfirmed'
  if (codes.includes('pass') && (binding.phase === null || binding.phase === 'scored_pass')) return 'passed'
  if (codes.includes('needs_review') && (binding.phase === null || binding.phase === 'scored_fail')) return 'not_yet'
  return 'unconfirmed'
}

export function canvasCheckStage(binding: CanvasCheckBinding, input: { work: CanvasCheckWork | null, localSubmissionId: string | null, scoreFailed: boolean }): CanvasCheckStage {
  const receipt = (kind: CanvasCheckReceiptKind): CanvasCheckStage => ({ kind: 'receipt', receipt: kind })
  const { phase } = binding
  if (binding.receipt) {
    switch (binding.receipt.state) {
      case 'closed': return receipt('invalid')
      case 'result_unconfirmed': return receipt('unconfirmed')
      case 'saved_scoring': return receipt(phase === 'retryable_failure' || input.scoreFailed ? 'scoring_failed' : 'saved')
      default: return receipt(resultKind(binding.receipt, binding, input.work))
    }
  }
  if (!binding.assessmentOpportunityId) return { kind: 'unavailable' }
  if (input.localSubmissionId && (phase === 'test_open' || phase === 'ready')) return receipt('saved')
  const sealed = Boolean(binding.submissionId ?? input.localSubmissionId)
  switch (phase) {
    case 'ready': return binding.start ? { kind: 'entry' } : { kind: 'unavailable' }
    case 'test_open': return binding.question && binding.submit ? { kind: 'open', question: binding.question } : { kind: 'unavailable' }
    case 'submitted_sealed':
    case 'scoring_pending': return sealed ? receipt(input.scoreFailed ? 'scoring_failed' : 'saved') : { kind: 'loading' }
    case 'retryable_failure': return sealed ? receipt('scoring_failed') : { kind: 'loading' }
    case 'reconciliation_required':
    case 'scored_pass':
    case 'scored_fail': return sealed ? receipt('unconfirmed') : { kind: 'loading' }
    case 'invalid': return receipt('invalid')
    default: return { kind: 'unavailable' }
  }
}
