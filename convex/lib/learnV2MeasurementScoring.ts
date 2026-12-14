import { matchesEndedSealedCanvasThread } from './learnV2PlanPins'
import { matchesLearnCanvasThreadRevision } from './learnV2CanvasBinding'
import { requireLearnActiveWorkPlan } from './learnV2FixedChecks'
import { readLearnAssessmentScoringInput } from './learnV2AssessmentScoringInput'
import { measurementLearnerResponse } from './learnV2MeasurementItemContract'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { z } from 'zod'
import { LearnInputValidationError, LearnScoringInputError, LearnScoringProtocolError } from '../../shared/learn-v2-errors'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../../shared/learn-v2-blueprint'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLearnMeasurementScorer } from './learnV2MeasurementScorerInventory'
import { getLearnResponseStateForOwner } from './learnV2Responses'
import { LEARN_MEASUREMENT_RUBRIC_SCORER_VERSION, learnMeasurementRubricScoringProtocol } from '../../server/utils/learn-v2-measurement-rubric-scorer'
import { learnCalibrationScoringProtocol } from './learnV2MeasurementCalibrationScorer'
import { hasLearnV2Access } from './learnV2Access'
import { requireAuth } from './auth'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { isLearnScoringReceiptCommittable, LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, learnAssessmentPinsSchema, learnScoringExecutionReceiptSchema, type LearnScoringExecutionReceipt } from '../../shared/learn-v2-measurement'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision } from '../../shared/adaptive-v2-pilot-policy'
import { serializeCompletionRequest } from '../../server/utils/ai-gateway'
import { buildBaselineMasteryScoringPayload, buildBaselineMasteryScoringRequest, createLearnMasteryScorerService, parseMasteryScoringResponseV2, scorerCanonicalJson, scorerDigest, type LearnScoringExecutionResult, type PreparedLearnScoringExecution } from '../../server/utils/learn-v2-mastery-scorer'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  createOpenWeightR5SealedScorerService,
  evaluateEssentialMasteryPass,
  isOpenWeightR5ScorerEnabled,
  resolveCertifiedOpenWeightR5Pair,
  sealOpenWeightR5ScorerConfiguration,
  sealOpenWeightR5ScorerConfigurationForPair,
  toEssentialCriteriaSpecs,
  type OpenWeightR5SealedExecutionResult,
  type PreparedOpenWeightR5ScoringExecution,
  type SealedOpenWeightR5ScorerConfiguration,
} from '../../server/utils/learn-open-weight-scorer'
import { LEARN_MODEL_ROUTING_VERSION } from '../../shared/learn-model-routing'
import { LEARN_V2_PUBLIC_API_VERSION, type LearnV2SubmissionScore } from './learnV2PublicContract'
import type { requireOwnedSubmission } from './learnV2PublicAccess'
import { resolveStoredMeasurementWork } from './learnV2StoredWork'
import { learnSafeAssessmentResultSchema } from '../../shared/learn-v2-assessment-disclosure'
import { assertStoredOrdinaryScope, hasStoredPilotScope, isRetiringPilot, withStoredPilotMembership } from './learnV2PilotBoundary'
import { settlePilotCheck } from './learnV2MeasurementDueWork'
import { patchLearnCheckProgress, patchOrdinaryLearnCheckClosure } from './learnV2PilotCheckDisposition'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef } from './learnV2TeachingErrors'
import { verifyTreatmentResponseScope } from './learnV2PublicAccess'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

type ReadCtx = QueryCtx | MutationCtx
type OwnedSubmission = Awaited<ReturnType<typeof requireOwnedSubmission>>
const limits = ADAPTIVE_V2_PILOT_MANIFEST.limits

export interface RequireSavedLearnScoringInputOptions {
  canvasR5AuthMode?: 'admission' | 'settle' | 'read'
}

type SealedV2LearnResponse = Extract<Doc<'learnResponses'>, { scopeKind: 'v2', assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }>

async function assertCanvasScoringAdmission(
  ctx: ReadCtx,
  userId: string,
  response: SealedV2LearnResponse,
  opportunity: Doc<'learnAssessmentOpportunities'>,
  job: Doc<'learnJobs'>,
  canvasR5AuthMode: 'admission' | 'settle' | 'read',
) {
  if (response.contextPins.kind !== 'session' || !response.contextPins.canvas) return
  const canvas = response.contextPins.canvas
  const thread = await ctx.db.get(canvas.threadId)
  const activity = await ctx.db.get(canvas.activityId)
  const pinnedR5Models = job.providerModel?.trim() && job.providerGuardModel?.trim()
    ? [
        job.providerModel.trim(),
        job.providerGuardModel.trim(),
        ...(job.providerTieBreakerModel?.trim() ? [job.providerTieBreakerModel.trim()] : []),
      ]
    : null
  const learnerHash = await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId])
  const now = Date.now()
  let modelsToAuthorize: string[] | null
  if (response.scoringBinding.kind === 'model' && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
    if (canvasR5AuthMode === 'admission') {
      if (opportunity.authoritativeAttemptId && pinnedR5Models) {
        modelsToAuthorize = pinnedR5Models
      } else {
        const r5Pair = resolveCertifiedOpenWeightR5Pair()
        modelsToAuthorize = r5Pair
          ? [r5Pair.primaryModel, r5Pair.guardModel, ...(r5Pair.tieBreakerModel ? [r5Pair.tieBreakerModel] : [])]
          : null
      }
    } else if (pinnedR5Models) {
      modelsToAuthorize = pinnedR5Models
    } else {
      const r5Pair = resolveCertifiedOpenWeightR5Pair()
      modelsToAuthorize = r5Pair
        ? [r5Pair.primaryModel, r5Pair.guardModel, ...(r5Pair.tieBreakerModel ? [r5Pair.tieBreakerModel] : [])]
        : [response.scoringBinding.requestedModel]
    }
  } else {
    modelsToAuthorize = [response.scoringBinding.kind === 'model' ? response.scoringBinding.requestedModel : '']
  }
  if (!thread || !activity || thread.currentActivityId !== activity._id
    || !matchesLearnCanvasThreadRevision(thread, canvas) && !matchesEndedSealedCanvasThread(opportunity, thread, response)
    || activity.planRevision !== canvas.activityRevision || ['ended', 'replaced', 'blocked'].includes(activity.status)
    || process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST !== canvas.pilotConfigurationVersion
    || !modelsToAuthorize
    || modelsToAuthorize.some(model => !adaptiveV2PilotDecision(canvas.pilotConfigurationVersion, {
      model,
      now,
      activityContractVersion: activity.contractVersion,
      evaluationContractVersion: activity.evaluationContract.version,
      learnerHash,
    }).allowed)) throw new LearnScoringInputError('Adaptive scoring admission unavailable')
}

function opportunityContextPinsMatchResponse(
  opportunityPins: Doc<'learnAssessmentOpportunities'>['contextPins'],
  responsePins: SealedV2LearnResponse['contextPins'],
): boolean {
  if (opportunityPins.kind !== responsePins.kind) return false
  if (opportunityPins.kind === 'calibration' && responsePins.kind === 'calibration') {
    return opportunityPins.origin === undefined || opportunityPins.origin === responsePins.origin
  }
  if (opportunityPins.kind === 'session' && responsePins.kind === 'session') {
    return opportunityPins.sessionRevision >= responsePins.sessionRevision
      && scorerCanonicalJson({ ...opportunityPins, sessionRevision: responsePins.sessionRevision })
      === scorerCanonicalJson(responsePins)
  }
  return scorerCanonicalJson(opportunityPins) === scorerCanonicalJson(responsePins)
}

export async function requireSavedLearnScoringInput(
  ctx: ReadCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
  owned?: OwnedSubmission,
  teachingGuard?: AnyTeachingTxGuard,
  options?: RequireSavedLearnScoringInputOptions,
) {
  ctx = measurementReadContext(ctx, userId)
  if (!owned && !teachingGuard && (await requireAuth(ctx) !== userId || !await hasLearnV2Access(ctx, userId))) throw new LearnScoringInputError('Learn scoring access denied')
  if (teachingGuard && !await hasLearnV2Access(ctx, userId)) throw new LearnTeachingUnavailableError()
  const response = owned?.submission ?? await ctx.db.get(submissionId)
  if (!response || response._id !== submissionId || response.userId !== userId || response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new LearnScoringInputError('Learn scoring submission unavailable')
  }
  if (!teachingGuard && !isLegacyTeachingAllowed([response.teachingExecutionRef])) throw new LearnScoringInputError('Learn scoring submission unavailable')
  if (hasStoredPilotScope(response) && await isRetiringPilot(ctx, { learningVoidId: response.learningVoidId }, userId)) throw new LearnScoringInputError('Learn scoring evidence unavailable')
  if (response.scoringBinding.kind === 'model' && process.env.NODE_ENV !== 'test')
    assertStoredOrdinaryScope(response)
  if (!teachingGuard && !response.masteryAtAcceptance) throw new LearnScoringInputError('Learn acceptance-time mastery snapshot unavailable')
  const opportunity = owned?.opportunity ?? await ctx.db.get(response.assessmentOpportunityId)
  const job = opportunity?.scoringJobId ? await ctx.db.get(opportunity.scoringJobId) : null
  if (!teachingGuard) {
    if ((opportunity && !isLegacyTeachingAllowed([opportunity.teachingExecutionRef]))
      || (job && !isLegacyTeachingAllowed([job.teachingExecutionRef]))) {
      throw new LearnScoringInputError('Learn scoring submission unavailable')
    }
  }
  let teachingRef: StoredLearnTeachingExecutionRef | undefined
  if (teachingGuard) {
    if (!opportunity || !job) throw new LearnTeachingUnavailableError()
    const responseRef = await verifyTreatmentResponseScope(ctx, userId, response, teachingGuard)
    const opportunityRef = await verifyTreatmentResponseScope(ctx, userId, opportunity, teachingGuard)
    teachingRef = requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [responseRef, opportunityRef, response.teachingExecutionRef, opportunity.teachingExecutionRef, job.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(response) && !hasStoredPilotScope(opportunity) && !hasStoredPilotScope(job),
      surface: response.contextPins.kind === 'session' && response.contextPins.canvas ? 'canvas' : 'other',
    })
    if (!response.masteryAtAcceptance) throw new LearnTeachingUnavailableError()
  }
  const work = await resolveStoredMeasurementWork(ctx, { userId, assessment: opportunity, response })
  if (!work || !opportunity
    || !job || job.userId !== userId || job.submissionId !== response._id || job.assessmentOpportunityId !== opportunity._id
    || job.type !== 'sealed_response_scoring' || job.requestFingerprint !== response.payloadDigest
    || scorerCanonicalJson(job.scoringBinding) !== scorerCanonicalJson(response.scoringBinding)
    || opportunity.assessmentContractDigest !== response.assessmentContractDigest
    || opportunity.assessmentContractVersion !== response.assessmentContractVersion || opportunity.depth !== response.depth
    || opportunity.learningVoidId !== response.learningVoidId || opportunity.objectiveId !== response.objectiveId
    || opportunity.blueprintRevisionId !== response.blueprintRevisionId || opportunity.blueprintRecordRevision !== response.blueprintRecordRevision
    || scorerCanonicalJson(opportunity.scoringBinding) !== scorerCanonicalJson(response.scoringBinding)
    || scorerCanonicalJson(opportunity.assessmentPins) !== scorerCanonicalJson(response.assessmentPins)
    || !opportunityContextPinsMatchResponse(opportunity.contextPins, response.contextPins)) throw new LearnScoringInputError('Learn scoring pins mismatch')
  const state = await getLearnResponseStateForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id }, response._id, teachingGuard)
  if (state.status !== 'available' || state.work?.body.bodyAvailability !== 'available'
    || response.currentEligibility === 'unknown' || response.invalidatedAt !== undefined || opportunity.invalidatedAt !== undefined) throw new LearnScoringInputError('Learn scoring evidence unavailable')
  const pinned = opportunity.assessmentPins.kind === 'measurement' ? opportunity : { ...opportunity, contextPins: response.contextPins }
  const { scoringInput, scoringSpec, rubricSnapshot, calibrationSnapshot } = await readLearnAssessmentScoringInput(ctx, userId, pinned, 'recovery', measurementLearnerResponse(state.work.body.payload), teachingGuard)
  await assertCanvasScoringAdmission(ctx, userId, response, opportunity, job, options?.canvasR5AuthMode ?? 'admission')
  return { response, opportunity, job, payload: state.work.body.payload, scoringSpec, scoringInput, rubricSnapshot, calibrationSnapshot, teachingRef }
}
export type SavedLearnScoringInput = Awaited<ReturnType<typeof requireSavedLearnScoringInput>>

export async function readSavedLearnScoringState(
  ctx: ReadCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
  owned?: OwnedSubmission,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnV2SubmissionScore> {
  const input = await requireSavedLearnScoringInput(ctx, userId, submissionId, owned, teachingGuard, { canvasR5AuthMode: 'read' })
  const { opportunity, response, teachingRef } = input
  if (opportunity.authoritativeAttemptId) {
    const attempt = await ctx.db.get(opportunity.authoritativeAttemptId)
    if (
      !attempt
      || attempt.userId !== userId
      || attempt.submissionId !== submissionId
      || attempt.assessmentOpportunityId !== opportunity._id
      || attempt.blueprintRevisionId !== response.blueprintRevisionId
      || attempt.objectiveId !== response.objectiveId
      || attempt.requestFingerprint !== response.payloadDigest
      || typeof attempt.serverScorePercent !== 'number'
      || !Number.isFinite(attempt.serverScorePercent)
      || (opportunity.phase !== 'scored_pass'
        && opportunity.phase !== 'scored_fail'
        && opportunity.phase !== 'retryable_failure')
    ) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([attempt.teachingExecutionRef])) throw new LearnScoringInputError('Learn scored result unavailable')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, attempt.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(attempt),
      })
    }
    const expectedScorerVersion = response.scoringBinding.kind === 'model'
      ? response.scoringBinding.scorerVersion
      : response.scoringBinding.engineVersion
    if (attempt.scorerVersion !== expectedScorerVersion) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    const isR5Binding = response.scoringBinding.kind === 'model'
      && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    const isV2ModelAssessment = response.scoringBinding.kind === 'model'
      && (response.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || (response.assessmentPins.kind === 'session_application'
          && response.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION))
    const requiresEssentialEvidence = isV2ModelAssessment || isR5Binding
    if (requiresEssentialEvidence && typeof attempt.allEssentialCriteriaMet !== 'boolean') {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    const passed = attempt.serverScorePercent >= 80
      && (requiresEssentialEvidence ? attempt.allEssentialCriteriaMet === true : attempt.allEssentialCriteriaMet !== false)
    if (
      (opportunity.phase === 'scored_pass' && !passed)
      || (opportunity.phase === 'scored_fail' && passed)
    ) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    if (!attempt.scoringExecutionId) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    const execution = await ctx.db.get(attempt.scoringExecutionId)
    if (!execution) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([execution.teachingExecutionRef])) {
        throw new LearnScoringInputError('Learn scored result unavailable')
      }
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, execution.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(execution),
      })
    }
    const receiptVerified = await verifyCommittedLearnScoringReceipt({
      attempt,
      execution,
      job: input.job,
      binding: response.scoringBinding,
      response,
      opportunity,
      deterministic: response.scoringBinding.kind === 'deterministic'
        ? {
            scoringSpec: input.scoringSpec,
            payload: input.payload,
            responseDigest: response.payloadDigest,
          }
        : undefined,
      modelRequest: response.scoringBinding.kind === 'model'
        ? {
            scoringInput: input.scoringInput,
            rubricSnapshot: input.rubricSnapshot,
            calibrationSnapshot: input.calibrationSnapshot,
            scoringSpec: input.scoringSpec,
          }
        : undefined,
    })
    if (!receiptVerified || !execution.verdict) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    if (requiresEssentialEvidence) {
      if (
        typeof execution.allEssentialCriteriaMet !== 'boolean'
        || execution.allEssentialCriteriaMet !== attempt.allEssentialCriteriaMet
      ) {
        throw new LearnScoringInputError('Learn scored result unavailable')
      }
      let parsedRubric: Parameters<typeof toEssentialCriteriaSpecs>[0]
      try {
        parsedRubric = JSON.parse(input.rubricSnapshot) as Parameters<typeof toEssentialCriteriaSpecs>[0]
      }
      catch {
        throw new LearnScoringInputError('Learn scored result unavailable')
      }
      const specs = toEssentialCriteriaSpecs(parsedRubric)
      if (isV2ModelAssessment && !specs.some(spec => spec.essential === true)) {
        throw new LearnScoringInputError('Learn scored result unavailable')
      }
      const essentialEval = evaluateEssentialMasteryPass(specs, execution.verdict.criterionResults, 80)
      if (
        essentialEval.allEssentialCriteriaMet !== attempt.allEssentialCriteriaMet
        || essentialEval.allEssentialCriteriaMet !== execution.allEssentialCriteriaMet
        || essentialEval.passed !== passed
      ) {
        throw new LearnScoringInputError('Learn scored result unavailable')
      }
    }
    else if (
      (execution.allEssentialCriteriaMet !== undefined || attempt.allEssentialCriteriaMet !== undefined)
      && execution.allEssentialCriteriaMet !== attempt.allEssentialCriteriaMet
    ) {
      throw new LearnScoringInputError('Learn scored result unavailable')
    }
    return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'scored', submissionId,
      result: learnSafeAssessmentResultSchema.parse({ attemptId: attempt._id, scorePercent: attempt.serverScorePercent, thresholdPercent: 80,
        scoreCommittedAt: attempt.scoreCommittedAt, feedbackCodes: [response.validitySnapshot.status !== 'valid' || response.currentEligibility !== 'eligible' ? 'excluded_result'
          : response.assistanceSnapshot.state === 'assisted' ? 'assisted_result' : passed ? 'pass' : 'needs_review'] }) }
  }
  const status = ['retryable_failure', 'reconciliation_required', 'invalid'].includes(opportunity.phase)
    ? opportunity.phase as 'retryable_failure' | 'reconciliation_required' | 'invalid' : 'scoring_pending'
  return { version: LEARN_V2_PUBLIC_API_VERSION, status, submissionId, reasonCodes: opportunity.reasonCode ? [opportunity.reasonCode] : [] }
}

export type PreparedSavedLearnModelScoring = PreparedLearnScoringExecution | PreparedOpenWeightR5ScoringExecution

export interface SavedLearnModelScorerService {
  dispatch: (prepared: PreparedSavedLearnModelScoring) => Promise<LearnScoringExecutionResult>
  isConsumable: (prepared: PreparedSavedLearnModelScoring, result: LearnScoringExecutionResult) => Promise<boolean>
}

export async function prepareSavedLearnModelScoring(
  input: SavedLearnScoringInput,
  receipt: Pick<LearnScoringExecutionReceipt, 'dispatchedAt' | 'dispatchOrdinal' | 'leaseIdentityHash'>,
  options?: { sealedR5?: SealedOpenWeightR5ScorerConfiguration },
): Promise<{ service: SavedLearnModelScorerService, prepared: PreparedSavedLearnModelScoring }> {
  const binding = input.response.scoringBinding
  if (binding.kind !== 'model') throw new LearnScoringInputError('Learn model binding required')
  const calibration = input.calibrationSnapshot ? JSON.parse(input.calibrationSnapshot) as { objective: { title: string, capability?: string, assessmentContract?: unknown }, evidence: Array<{ alias: string, excerpt?: string, locator: string }> } : null
  if (binding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
    if (calibration) throw new LearnScoringInputError('Calibration scorer configuration required')
    let sealed: SealedOpenWeightR5ScorerConfiguration | null
    if (options?.sealedR5) {
      sealed = options.sealedR5
    } else {
      if (!isOpenWeightR5ScorerEnabled()) throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
      sealed = await sealOpenWeightR5ScorerConfiguration()
    }
    if (!sealed || scorerCanonicalJson(sealed.binding) !== scorerCanonicalJson(binding)) {
      throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
    }
    const payloadBuilder = input.scoringSpec?.kind === 'bounded_rubric'
      ? (scoringInput: typeof input.scoringInput) => JSON.stringify({
          rubric: scoringInput.rubric,
          challenge: scoringInput.challenge,
          declaredStimulus: scoringInput.declaredStimulus,
          evidence: scoringInput.evidence.map(({ alias, claim, excerpt }) => ({ alias, claim, excerpt })),
          learnerResponse: scoringInput.learnerResponse,
        })
      : undefined
    const r5Service = createOpenWeightR5SealedScorerService(sealed, { payloadBuilder })
    const prepared = await r5Service.prepare({
      saved: sealed,
      inputAdmission: 'sealed_response',
      scoringInput: { ...input.scoringInput, rubric: JSON.parse(input.rubricSnapshot) },
      leaseExpiresAt: input.job.leaseExpiresAt!,
      context: {
        assessmentOpportunityId: input.opportunity._id,
        submissionId: input.response._id,
        jobId: input.job._id,
        dispatchedAt: receipt.dispatchedAt,
        dispatchOrdinal: receipt.dispatchOrdinal,
        leaseIdentityHash: receipt.leaseIdentityHash,
        responseDigest: input.response.payloadDigest,
        assessmentPins: learnAssessmentPinsSchema.parse(input.opportunity.assessmentPins),
      },
    })
    const service: SavedLearnModelScorerService = {
      dispatch: item => r5Service.dispatch(item as PreparedOpenWeightR5ScoringExecution),
      isConsumable: (item, result) => r5Service.isConsumable(item as PreparedOpenWeightR5ScoringExecution, result),
    }
    return { service, prepared }
  }
  const { registry, saved } = await getLearnMeasurementScorer(binding)
  if (!saved || scorerCanonicalJson(saved.binding) !== scorerCanonicalJson(binding)) throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
  if (calibration && binding.scorerVersion !== 'learn-v2.calibration-scorer.v1') throw new LearnScoringInputError('Calibration scorer configuration required')
  if (!calibration && !input.scoringSpec && binding.scorerVersion !== 'learn-v2.mastery-scorer.v1') throw new LearnScoringInputError('Learn application scorer configuration required')
  const protocol = calibration ? learnCalibrationScoringProtocol(calibration.objective, calibration.evidence)
    : input.scoringSpec?.kind === 'bounded_rubric' ? { ...learnMeasurementRubricScoringProtocol, parse: parseMasteryScoringResponseV2 } : undefined
  const baselineService = createLearnMasteryScorerService(registry, undefined, Date.now, protocol)
  const prepared = await baselineService.prepare({ saved, inputAdmission: 'sealed_response', scoringInput: { ...input.scoringInput, rubric: JSON.parse(input.rubricSnapshot) }, leaseExpiresAt: input.job.leaseExpiresAt!,
    context: { assessmentOpportunityId: input.opportunity._id, submissionId: input.response._id, jobId: input.job._id,
      dispatchedAt: receipt.dispatchedAt, dispatchOrdinal: receipt.dispatchOrdinal, leaseIdentityHash: receipt.leaseIdentityHash, responseDigest: input.response.payloadDigest, assessmentPins: learnAssessmentPinsSchema.parse(input.opportunity.assessmentPins) } })
  const service: SavedLearnModelScorerService = {
    dispatch: item => baselineService.dispatch(item as PreparedLearnScoringExecution),
    isConsumable: (item, result) => baselineService.isConsumable(item as PreparedLearnScoringExecution, result),
  }
  return { service, prepared }
}

export async function deterministicLearnScoringVerdict(args: {
  scoringSpec: SavedLearnScoringInput['scoringSpec']
  payload: SavedLearnScoringInput['payload']
  responseDigest: string
}) {
  const { scoringSpec: spec, payload, responseDigest } = args
  if (!spec || spec.kind === 'bounded_rubric') throw new LearnScoringInputError('Learn deterministic scoring unavailable')
  let correct: boolean
  if (spec.kind === 'keyed' && payload.kind === 'keyed') correct = spec.acceptedSets.some(set => scorerCanonicalJson([...set].sort()) === scorerCanonicalJson([...payload.keys].sort()))
  else if (spec.kind === 'ordered' && payload.kind === 'ordered') correct = scorerCanonicalJson(spec.expected) === scorerCanonicalJson(payload.entries)
  else if (spec.kind === 'numeric' && payload.kind === 'numeric') correct = payload.unit === spec.unit && Math.abs(payload.value - spec.expected) <= Math.max(spec.absoluteTolerance, Math.abs(spec.expected) * spec.relativeTolerance)
  else throw new LearnScoringInputError('Learn response format mismatch')
  return {
    criterionResults: [{ key: 'answer', awarded: correct }],
    misconceptionTags: [] as string[],
    scorePercent: correct ? 100 : 0,
    responseDigest,
    verdictDigest: await privacyDigest([spec.kind, correct]),
  }
}

export async function deterministicLearnScoringReceipt(input: SavedLearnScoringInput, context: Pick<LearnScoringExecutionReceipt, 'dispatchedAt' | 'dispatchOrdinal' | 'leaseIdentityHash'>) {
  const binding = input.response.scoringBinding
  if (binding.kind !== 'deterministic') throw new LearnScoringInputError('Learn deterministic scoring unavailable')
  const verdict = await deterministicLearnScoringVerdict({
    scoringSpec: input.scoringSpec,
    payload: input.payload,
    responseDigest: input.response.payloadDigest,
  })
  const snapshot = scorerCanonicalJson(binding)
  return learnScoringExecutionReceiptSchema.parse({ ...context, assessmentOpportunityId: input.opportunity._id,
    submissionId: input.response._id, jobId: input.job._id, responseDigest: input.response.payloadDigest,
    assessmentPins: input.opportunity.assessmentPins, scoringBinding: binding,
    frozenConfiguration: { digest: await privacyDigest(binding), snapshot }, requestDigest: await privacyDigest([input.response.payloadDigest, input.opportunity.assessmentPins]),
    requestBytes: new TextEncoder().encode(scorerCanonicalJson(input.payload)).byteLength, transportSettingsDigest: await privacyDigest(binding),
    observedIdentity: { status: 'deterministic', engineVersion: binding.engineVersion }, outcome: 'validated', verdict, usage: null, integrityResult: 'verified' })
}

export async function reserveSavedLearnScoring(
  ctx: MutationCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
  teachingGuard?: AnyTeachingTxGuard,
) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.scoring) return { kind: 'disabled' as const }
  const input = await requireSavedLearnScoringInput(ctx, userId, submissionId, undefined, teachingGuard, { canvasR5AuthMode: 'settle' })
  const { job, opportunity, response, teachingRef } = input
  if (opportunity.authoritativeAttemptId) return { kind: 'completed' as const }
  if (opportunity.workPlanPinId && response.validitySnapshot.masteryEligible && opportunity.purpose.kind !== 'measurement_cold'
    && response.contextPins.kind === 'session') {
    const source = await ctx.db.get(response.contextPins.studyPlanRevisionId)
    if (!source) throw new LearnScoringInputError('Learn follow-up active plan unavailable')
    const activePlan = await requireLearnActiveWorkPlan(ctx, userId, source, opportunity)
    if (teachingGuard) {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, source.teachingExecutionRef, activePlan.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(source) && !hasStoredPilotScope(activePlan),
      })
    }
  }
  const executions = await ctx.db.query('learnScoringExecutions').withIndex('by_userId_and_jobId_and_dispatchOrdinal', q => q.eq('userId', userId).eq('jobId', job._id)).take(limits.maxDispatchAttemptsPerJob + 1)
  if (executions.length > limits.maxDispatchAttemptsPerJob) throw new LearnScoringInputError('Learn execution inventory exceeds its bound')
  if (!teachingGuard) {
    if (executions.some(row => !isLegacyTeachingAllowed([row.teachingExecutionRef]))) throw new LearnScoringInputError('Learn scoring submission unavailable')
  } else if (executions.length > 0) {
    requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [teachingRef, ...executions.map(row => row.teachingExecutionRef)],
      pilotAllows: executions.every(row => !hasStoredPilotScope(row)),
    })
  }
  const verified = executions.find(row => row.outcome === 'validated' && !row.authoritativeAttemptId)
  if (verified) {
    if (!await verifyUncommittedLearnScoringReceipt({ input, execution: verified })) {
      throw new LearnScoringInputError('Learn verified receipt required')
    }
    return { kind: 'receipt' as const, executionId: verified._id }
  }
  if (job.status === 'blocked' || opportunity.phase === 'invalid') return { kind: 'blocked' as const }
  if (job.status === 'running') {
    if ((job.leaseExpiresAt ?? 0) > Date.now()) return { kind: 'pending' as const }
    await ctx.db.patch(job._id, { status: 'blocked', terminalReason: 'provider_outcome_requires_reconciliation', revision: job.revision + 1, updatedAt: Date.now() })
    await patchLearnCheckProgress(ctx, opportunity, { phase: 'reconciliation_required', reasonCode: 'provider_outcome_requires_reconciliation', revision: opportunity.revision + 1 })
    return { kind: 'blocked' as const }
  }
  if (job.status === 'leased' && (job.leaseExpiresAt ?? 0) > Date.now()) return { kind: 'pending' as const }
  if ((job.attempts ?? 0) >= limits.maxDispatchAttemptsPerJob) {
    await ctx.db.patch(job._id, { status: 'failed', terminalReason: 'scoring_attempt_limit', revision: job.revision + 1, updatedAt: Date.now() })
    if (hasStoredPilotScope(opportunity)) {
      const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
      await settlePilotCheck(ctx, assignment?.status === 'admitted' ? assignment : null, opportunity, { kind: 'scoring_exhausted' })
    } else await patchOrdinaryLearnCheckClosure(ctx, opportunity, { phase: 'invalid', reasonCode: 'scoring_attempt_limit', revision: opportunity.revision + 1 })
    return { kind: 'blocked' as const }
  }
  if (response.scoringBinding.kind === 'model' && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
    const isCanvasResponse = response.contextPins.kind === 'session' && Boolean(response.contextPins.canvas)
    if (isCanvasResponse) {
      await assertCanvasScoringAdmission(ctx, userId, response, opportunity, job, 'admission')
    }
    const sealed = await sealOpenWeightR5ScorerConfiguration()
    if (!sealed || scorerCanonicalJson(sealed.binding) !== scorerCanonicalJson(response.scoringBinding)) {
      throw new LearnScoringInputError(isCanvasResponse ? 'Adaptive scoring admission unavailable' : 'Learn bound scorer configuration unavailable')
    }
  }
  const leaseToken = crypto.randomUUID()
  const clearStaleResponseIds = job.providerResponseId !== undefined
    || job.guardResponseId !== undefined
    || job.tieBreakerResponseId !== undefined
    ? {
        ...(job.providerResponseId !== undefined ? { providerResponseId: undefined } : {}),
        ...(job.guardResponseId !== undefined ? { guardResponseId: undefined } : {}),
        ...(job.tieBreakerResponseId !== undefined ? { tieBreakerResponseId: undefined } : {}),
      }
    : {}
  await ctx.db.patch(job._id, { ...clearStaleResponseIds, status: 'leased', leaseToken, leaseExpiresAt: Date.now() + limits.leaseMs, revision: job.revision + 1, updatedAt: Date.now() })
  return { kind: 'acquired' as const, leaseToken }
}

export async function saveLearnScoringExecution(ctx: MutationCtx, userId: string, input: SavedLearnScoringInput, candidate: LearnScoringExecutionReceipt) {
  const receipt = learnScoringExecutionReceiptSchema.parse(candidate)
  const { job, response, opportunity } = input
  if (job.status !== 'leased' || !job.leaseToken || (job.leaseExpiresAt ?? 0) <= Date.now()
    || receipt.leaseIdentityHash !== await privacyDigest(job.leaseToken) || receipt.dispatchOrdinal !== (job.attempts ?? 0) + 1
    || receipt.dispatchOrdinal > limits.maxDispatchAttemptsPerJob || receipt.dispatchedAt > Date.now()
    || receipt.submissionId !== response._id || receipt.jobId !== job._id || receipt.assessmentOpportunityId !== opportunity._id
    || receipt.responseDigest !== response.payloadDigest || scorerCanonicalJson(receipt.scoringBinding) !== scorerCanonicalJson(response.scoringBinding)
    || scorerCanonicalJson(receipt.assessmentPins) !== scorerCanonicalJson(response.assessmentPins)
    || receipt.authoritativeAttemptId) throw new LearnScoringInputError('Learn scoring execution conflicts')
  const isR5SealedModel = response.scoringBinding.kind === 'model'
    && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
  const r5Pair = isR5SealedModel ? resolveCertifiedOpenWeightR5Pair() : null
  const callCount = isR5SealedModel ? (r5Pair?.tieBreakerModel ? 3 : 2) : 1
  if (response.scoringBinding.kind === 'model') {
    if (isR5SealedModel && !r5Pair) throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
    const running = await ctx.db.query('learnJobs').withIndex('by_userId_and_status_and_leaseExpiresAt', q =>
      q.eq('userId', userId).eq('status', 'running').gt('leaseExpiresAt', Date.now())).take(limits.maxConcurrentPerLearner + 1)
    const recent = await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId_and_createdAt', q =>
      q.eq('userId', userId).gt('createdAt', Date.now() - limits.quotaWindowMs)).take(limits.maxProviderDispatchesPerWindow + 1)
    if (running.length >= limits.maxConcurrentPerLearner || recent.length + callCount > limits.maxProviderDispatchesPerWindow) throw new LearnScoringInputError('Learn scoring admission limit reached')
    const { prepared } = await prepareSavedLearnModelScoring(input, receipt)
    if (scorerCanonicalJson(prepared.receipt) !== scorerCanonicalJson(receipt)) throw new LearnScoringInputError('Learn scoring request conflicts')
  } else if (scorerCanonicalJson(await deterministicLearnScoringReceipt(input, receipt)) !== scorerCanonicalJson(receipt)) throw new LearnScoringInputError('Learn deterministic result conflicts')
  const { scopeKind: _kind, contextPins: _pins, ...capability } = response
  ctx = await withStoredPilotMembership(ctx, response)
  const r5ExecutionFields = r5Pair
    ? {
        scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
        scorerPrimaryModel: r5Pair.primaryModel,
        scorerGuardModel: r5Pair.guardModel,
      }
    : {}
  const executionId = await ctx.db.insert('learnScoringExecutions', { userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: Date.now(),
    evidenceStatus: 'available', learningVoidId: capability.learningVoidId, blueprintRevisionId: capability.blueprintRevisionId,
    objectiveId: capability.objectiveId, blueprintRecordRevision: capability.blueprintRecordRevision,
    assessmentContractVersion: capability.assessmentContractVersion, assessmentContractDigest: capability.assessmentContractDigest, depth: capability.depth, ...receipt,
    ...r5ExecutionFields,
    ...(input.teachingRef ? { teachingExecutionRef: input.teachingRef } : {}) })
  if (response.scoringBinding.kind === 'model') {
    const rateNow = Date.now()
    for (let index = 0; index < callCount; index += 1) {
      await ctx.db.insert('learnMasteryScoringRateEvents', { userId, jobId: job._id,
        createdAt: rateNow, expiresAt: rateNow + limits.dailyQuotaWindowMs })
    }
  }
  await ctx.db.patch(job._id, {
    status: 'running',
    attempts: receipt.dispatchOrdinal,
    revision: job.revision + 1,
    updatedAt: Date.now(),
        ...(r5Pair
          ? {
              providerModel: r5Pair.primaryModel,
              providerGuardModel: r5Pair.guardModel,
              providerTieBreakerModel: r5Pair.tieBreakerModel ?? undefined,
              scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
              scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
              modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
            }
          : {}),
  })
  await ctx.db.patch(opportunity._id, { phase: 'scoring_pending', revision: opportunity.revision + 1 })
  return executionId
}

export async function saveLearnModelScoringResult(
  ctx: MutationCtx,
  userId: string,
  executionId: Id<'learnScoringExecutions'>,
  result: LearnScoringExecutionResult,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const execution = await ctx.db.get(executionId)
  if (!execution || execution.userId !== userId || execution.outcome !== 'pending') {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new LearnScoringInputError('Learn scoring receipt unavailable')
  }
  if (!teachingGuard && !isLegacyTeachingAllowed([execution.teachingExecutionRef])) throw new LearnScoringInputError('Learn scoring receipt unavailable')
  const input = await requireSavedLearnScoringInput(ctx, userId, execution.submissionId, undefined, teachingGuard, { canvasR5AuthMode: 'settle' })
  if (teachingGuard) {
    requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [input.teachingRef, execution.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(execution),
    })
  }
  const { job, opportunity } = input
  if (job.status !== 'running' || !job.leaseToken || execution.leaseIdentityHash !== await privacyDigest(job.leaseToken)) throw new LearnScoringInputError('Learn scoring receipt conflicts')
  const isR5ModelBinding = input.response.scoringBinding.kind === 'model'
    && input.response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
  const r5RequestedModel = input.response.scoringBinding.kind === 'model'
    ? input.response.scoringBinding.requestedModel
    : null
  const isR5DisabledRollbackReceipt = isR5ModelBinding
    && result.receipt.outcome === 'error'
    && result.receipt.integrityResult === 'r5_scorer_disabled'
    && result.terminal.failure === 'not_dispatched'
  const r5Provenance = (result as Partial<OpenWeightR5SealedExecutionResult>).r5Provenance
  let savedRequestReceipt: LearnScoringExecutionReceipt
  if (isR5DisabledRollbackReceipt) {
    savedRequestReceipt = receiptFields(execution)
    if (
      result.receipt.verdict !== undefined
      || result.receipt.usage !== null
      || result.receipt.observedIdentity.status !== 'unknown'
      || result.receipt.observedIdentity.requestedScorerModel !== r5RequestedModel
      || result.terminal.generationId !== null
      || result.terminal.returnedModel !== null
      || result.terminal.verdict !== null
      || result.terminal.outputDigest !== null
      || (r5Provenance !== undefined && (
        r5Provenance.epoch !== execution.scorerEpoch
        || r5Provenance.primaryModel !== execution.scorerPrimaryModel
        || r5Provenance.guardModel !== execution.scorerGuardModel
        || r5Provenance.primaryResponseId !== null
        || r5Provenance.guardResponseId !== null
        || r5Provenance.tieBreakerModel !== null
        || r5Provenance.tieBreakerResponseId !== null
        || r5Provenance.allEssentialCriteriaMet !== null
      ))
    ) {
      throw new LearnScoringInputError('Learn scoring receipt is not verified')
    }
  } else if (isR5ModelBinding) {
    const binding = input.response.scoringBinding
    const primaryModel = job.providerModel?.trim() ?? ''
    const guardModel = job.providerGuardModel?.trim() ?? ''
    const tieBreakerModel = job.providerTieBreakerModel?.trim() || null
    if (
      !primaryModel
      || !guardModel
      || job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
      || job.scorerVersion !== OPEN_WEIGHT_R5_SCORER_VERSION
      || execution.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
      || execution.scorerPrimaryModel !== primaryModel
      || execution.scorerGuardModel !== guardModel
    ) {
      throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
    }
    const sealed = await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel,
      guardModel,
      tieBreakerModel,
    })
    if (
      !sealed
      || scorerCanonicalJson(sealed.binding) !== scorerCanonicalJson(binding)
      || sealed.frozenConfiguration.digest !== execution.frozenConfiguration.digest
    ) {
      throw new LearnScoringInputError('Learn bound scorer configuration unavailable')
    }
    const { service, prepared } = await prepareSavedLearnModelScoring(input, execution, { sealedR5: sealed })
    if (scorerCanonicalJson(prepared.receipt) !== scorerCanonicalJson(receiptFields(execution))) throw new LearnScoringInputError('Learn scoring request conflicts')
    if (result.receipt.outcome === 'validated' && !await service.isConsumable(prepared, result)) throw new LearnScoringInputError('Learn scoring receipt is not verified')
    savedRequestReceipt = prepared.receipt
  } else {
    const { service, prepared } = await prepareSavedLearnModelScoring(input, execution)
    if (scorerCanonicalJson(prepared.receipt) !== scorerCanonicalJson(receiptFields(execution))) throw new LearnScoringInputError('Learn scoring request conflicts')
    if (result.receipt.outcome === 'validated' && !await service.isConsumable(prepared, result)) throw new LearnScoringInputError('Learn scoring receipt is not verified')
    savedRequestReceipt = prepared.receipt
  }
  const receipt = learnScoringExecutionReceiptSchema.parse(result.receipt)
  const { observedIdentity: _identity, outcome: _outcome, verdict: _verdict, usage: _usage, integrityResult: _integrity, ...request } = receipt
  const { observedIdentity: _oldIdentity, outcome: _oldOutcome, verdict: _oldVerdict, usage: _oldUsage, integrityResult: _oldIntegrity, ...savedRequest } = savedRequestReceipt
  if (scorerCanonicalJson(request) !== scorerCanonicalJson(savedRequest)) throw new LearnScoringInputError('Learn scoring result pins mismatch')
  const r5Patch = r5Provenance && isR5ModelBinding
    ? {
        scorerEpoch: r5Provenance.epoch,
        scorerPrimaryModel: r5Provenance.primaryModel,
        scorerGuardModel: r5Provenance.guardModel,
        guardResponseId: r5Provenance.guardResponseId ?? undefined,
        scorerTieBreakerModel: r5Provenance.tieBreakerModel ?? undefined,
        tieBreakerResponseId: r5Provenance.tieBreakerResponseId ?? undefined,
        ...(r5Provenance.allEssentialCriteriaMet !== null ? { allEssentialCriteriaMet: r5Provenance.allEssentialCriteriaMet } : {}),
      }
    : {}
  await ctx.db.patch(executionId, { observedIdentity: receipt.observedIdentity, outcome: receipt.outcome, verdict: receipt.verdict, usage: receipt.usage, integrityResult: receipt.integrityResult, ...r5Patch })
  if (r5Provenance && isR5ModelBinding) {
    await ctx.db.patch(job._id, {
      providerResponseId: r5Provenance.primaryResponseId ?? undefined,
      guardResponseId: r5Provenance.guardResponseId ?? undefined,
      tieBreakerResponseId: r5Provenance.tieBreakerResponseId ?? undefined,
      ...(r5Provenance.tieBreakerModel ? { providerTieBreakerModel: r5Provenance.tieBreakerModel } : {}),
    })
  }
  if (receipt.outcome !== 'validated') {
    const isR5RetryableCascadeOutcome = receipt.outcome === 'error'
      && (receipt.integrityResult === 'r5_cascade_tie_break_required' || receipt.integrityResult === 'r5_cascade_invalid_verdict')
    const retryable = isR5DisabledRollbackReceipt
      || isR5RetryableCascadeOutcome
      || (receipt.outcome === 'error' && ['not_dispatched', 'definitive_failure'].includes(result.terminal.failure ?? ''))
    const terminalReason = isR5DisabledRollbackReceipt
      ? 'r5_scorer_disabled'
      : isR5RetryableCascadeOutcome
        ? receipt.integrityResult
        : retryable
          ? 'provider_definitive_failure'
          : 'provider_outcome_requires_reconciliation'
    await ctx.db.patch(job._id, { status: retryable ? 'queued' : 'blocked', leaseToken: undefined, leaseExpiresAt: undefined,
      terminalReason, revision: job.revision + 1, updatedAt: Date.now() })
    await patchLearnCheckProgress(ctx, opportunity, { phase: retryable ? 'retryable_failure' : 'reconciliation_required', reasonCode: receipt.integrityResult, revision: opportunity.revision + 1 })
  }
  return receipt.outcome === 'validated'
}

async function verifyLearnScoringReceiptIntegrity(args: {
  execution: Doc<'learnScoringExecutions'>
  job: Doc<'learnJobs'>
  binding: Doc<'learnAssessmentOpportunities'>['scoringBinding']
  receipt: Omit<LearnScoringExecutionReceipt, 'authoritativeAttemptId' | 'committedAt'>
  attempt?: Doc<'masteryAttempts'>
  deterministic?: {
    scoringSpec: SavedLearnScoringInput['scoringSpec']
    payload?: SavedLearnScoringInput['payload'] | null
    responseDigest: string
  }
  modelRequest?: {
    scoringInput?: SavedLearnScoringInput['scoringInput'] | null
    rubricSnapshot?: string | null
    calibrationSnapshot?: string | null
    scoringSpec?: SavedLearnScoringInput['scoringSpec'] | null
  }
}): Promise<boolean> {
  const { execution, job, binding, receipt, attempt } = args
  const bindingJson = scorerCanonicalJson(binding)
  if (!receipt.verdict) {
    return false
  }
  if (binding.kind === 'deterministic') {
    if (
      !args.deterministic
      || !args.deterministic.scoringSpec
      || args.deterministic.scoringSpec.kind === 'bounded_rubric'
      || args.deterministic.responseDigest !== receipt.responseDigest
      || (attempt && (
        attempt.scorerVersion !== binding.engineVersion
        || (attempt.requestedScorerModel !== null && attempt.requestedScorerModel !== undefined)
        || (attempt.returnedScorerModel !== null && attempt.returnedScorerModel !== undefined)
      ))
    ) {
      return false
    }
    const snapshot = scorerCanonicalJson(binding)
    const digest = await privacyDigest(binding)
    const expectedRequestDigest = await privacyDigest([receipt.responseDigest, receipt.assessmentPins])
    if (
      receipt.frozenConfiguration.snapshot !== snapshot
      || receipt.frozenConfiguration.digest !== digest
      || receipt.requestDigest !== expectedRequestDigest
      || receipt.transportSettingsDigest !== digest
    ) {
      return false
    }
    let expectedVerdict: Awaited<ReturnType<typeof deterministicLearnScoringVerdict>>
    if (args.deterministic.payload !== undefined && args.deterministic.payload !== null) {
      const expectedRequestBytes = new TextEncoder().encode(scorerCanonicalJson(args.deterministic.payload)).byteLength
      if (receipt.requestBytes !== expectedRequestBytes) {
        return false
      }
      try {
        expectedVerdict = await deterministicLearnScoringVerdict({
          scoringSpec: args.deterministic.scoringSpec,
          payload: args.deterministic.payload,
          responseDigest: args.deterministic.responseDigest,
        })
      }
      catch (error) {
        if (error instanceof LearnScoringInputError || error instanceof z.ZodError) return false
        throw error
      }
    }
    else {
      if (receipt.verdict.scorePercent !== 0 && receipt.verdict.scorePercent !== 100) {
        return false
      }
      const correct = receipt.verdict.scorePercent === 100
      expectedVerdict = {
        criterionResults: [{ key: 'answer', awarded: correct }],
        misconceptionTags: [],
        scorePercent: correct ? 100 : 0,
        responseDigest: receipt.responseDigest,
        verdictDigest: await privacyDigest([args.deterministic.scoringSpec.kind, correct]),
      }
    }
    return scorerCanonicalJson(expectedVerdict) === scorerCanonicalJson(receipt.verdict)
      && isLearnScoringReceiptCommittable(receipt, {
        version: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION,
        verifiedModelAliases: [],
      })
  }

  if (
    receipt.observedIdentity.status !== 'verified'
    || (attempt && (
      attempt.scorerVersion !== binding.scorerVersion
      || attempt.requestedScorerModel !== binding.requestedModel
      || attempt.returnedScorerModel !== receipt.observedIdentity.returnedScorerModel
    ))
    || receipt.verdict.verdictDigest !== await privacyDigest({
      criterionResults: receipt.verdict.criterionResults,
      misconceptionTags: receipt.verdict.misconceptionTags,
    })
  ) {
    return false
  }

  const preparedContext = {
    assessmentOpportunityId: receipt.assessmentOpportunityId,
    submissionId: receipt.submissionId,
    jobId: receipt.jobId,
    dispatchedAt: receipt.dispatchedAt,
    dispatchOrdinal: receipt.dispatchOrdinal,
    leaseIdentityHash: receipt.leaseIdentityHash,
    responseDigest: receipt.responseDigest,
    assessmentPins: receipt.assessmentPins,
  }

  if (binding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
    if (
      job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
      || job.scorerVersion !== binding.scorerVersion
      || !job.providerModel
      || !job.providerGuardModel
      || execution.scorerEpoch !== job.scorerEpoch
      || execution.scorerPrimaryModel !== job.providerModel
      || execution.scorerGuardModel !== job.providerGuardModel
      || !execution.guardResponseId?.trim()
      || job.guardResponseId !== execution.guardResponseId
      || job.providerResponseId !== receipt.observedIdentity.generationId
      || execution.guardResponseId === receipt.observedIdentity.generationId
      || job.tieBreakerResponseId !== execution.tieBreakerResponseId
      || (attempt && (
        attempt.scorerEpoch !== job.scorerEpoch
        || attempt.scorerModel !== job.providerModel
        || attempt.scorerGuardModel !== job.providerGuardModel
        || attempt.guardResponseId !== execution.guardResponseId
        || attempt.scorerTieBreakerModel !== execution.scorerTieBreakerModel
        || attempt.tieBreakerResponseId !== execution.tieBreakerResponseId
      ))
    ) {
      return false
    }
    if (
      (execution.scorerTieBreakerModel !== undefined || execution.tieBreakerResponseId !== undefined)
      && (
        !execution.tieBreakerResponseId?.trim()
        || !execution.scorerTieBreakerModel
        || execution.scorerTieBreakerModel !== job.providerTieBreakerModel
        || execution.tieBreakerResponseId === execution.guardResponseId
        || execution.tieBreakerResponseId === receipt.observedIdentity.generationId
      )
    ) {
      return false
    }
    const sealed = await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: job.scorerEpoch,
      scorerVersion: binding.scorerVersion,
      primaryModel: job.providerModel,
      guardModel: job.providerGuardModel,
      tieBreakerModel: job.providerTieBreakerModel ?? null,
    })
    if (
      !sealed
      || scorerCanonicalJson(sealed.binding) !== bindingJson
      || scorerCanonicalJson(sealed.frozenConfiguration) !== scorerCanonicalJson(receipt.frozenConfiguration)
      || !isLearnScoringReceiptCommittable(receipt, sealed.identityPolicy)
    ) {
      return false
    }
    try {
      const hasFullInput = Boolean(args.modelRequest?.scoringInput)
      const parsedRubric = args.modelRequest?.rubricSnapshot
        ? JSON.parse(args.modelRequest.rubricSnapshot)
        : (args.modelRequest?.scoringInput?.rubric ?? {
            version: LEARN_V2_ASSESSMENT_V2_VERSION,
            criteria: [{ key: 'c', description: 'Check criterion', weightPercent: 100 }],
            essentialCriterionKeys: ['c'],
          })
      const payloadBuilder = args.modelRequest?.scoringSpec?.kind === 'bounded_rubric'
        ? (scoringInput: SavedLearnScoringInput['scoringInput']) => JSON.stringify({
            rubric: scoringInput.rubric,
            challenge: scoringInput.challenge,
            declaredStimulus: scoringInput.declaredStimulus,
            evidence: scoringInput.evidence.map(({ alias, claim, excerpt }) => ({ alias, claim, excerpt })),
            learnerResponse: scoringInput.learnerResponse,
          })
        : undefined
      const r5Service = createOpenWeightR5SealedScorerService(sealed, {
        payloadBuilder,
        clock: () => receipt.dispatchedAt,
      })
      const prepared = await r5Service.prepare({
        saved: sealed,
        inputAdmission: 'sealed_response',
        scoringInput: hasFullInput
          ? { ...args.modelRequest!.scoringInput!, rubric: parsedRubric }
          : { rubric: parsedRubric, challenge: 'c', declaredStimulus: null, evidence: [], learnerResponse: 'r' },
        leaseExpiresAt: receipt.dispatchedAt + 1,
        context: preparedContext,
      })
      if (prepared.receipt.transportSettingsDigest !== receipt.transportSettingsDigest) {
        return false
      }
      if (
        hasFullInput
        && (prepared.receipt.requestDigest !== receipt.requestDigest
          || prepared.receipt.requestBytes !== receipt.requestBytes)
      ) {
        return false
      }
      return true
    }
    catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
      throw error
    }
  }

  try {
    if (
      receipt.frozenConfiguration.digest !== binding.configurationDigest
      || await scorerDigest(receipt.frozenConfiguration.snapshot) !== binding.configurationDigest
    ) {
      return false
    }
    const { registry, saved } = await getLearnMeasurementScorer(binding)
    const verifiedSaved = saved && saved.binding.configurationId === binding.configurationId
      ? saved
      : { binding, frozenConfiguration: receipt.frozenConfiguration }
    if (saved && saved.binding.configurationId === binding.configurationId) {
      if (
        scorerCanonicalJson(saved.binding) !== bindingJson
        || scorerCanonicalJson(saved.frozenConfiguration) !== scorerCanonicalJson(receipt.frozenConfiguration)
      ) {
        return false
      }
    }
    else {
      await registry.verifySaved(verifiedSaved)
    }
    if (!isLearnScoringReceiptCommittable(receipt, registry.identityPolicy)) {
      return false
    }
    const hasFullInput = Boolean(args.modelRequest?.scoringInput)
    const calibration = args.modelRequest?.calibrationSnapshot
      ? JSON.parse(args.modelRequest.calibrationSnapshot) as {
          objective: { title: string, capability?: string, assessmentContract?: unknown }
          evidence: Array<{ alias: string, excerpt?: string, locator: string }>
        }
      : null
    if (hasFullInput && binding.scorerVersion === 'learn-v2.calibration-scorer.v1' && !calibration) {
      return false
    }
    if (calibration && binding.scorerVersion !== 'learn-v2.calibration-scorer.v1') {
      return false
    }
    const protocol = calibration
      ? learnCalibrationScoringProtocol(calibration.objective, calibration.evidence)
      : binding.scorerVersion === 'learn-v2.calibration-scorer.v1'
        ? learnCalibrationScoringProtocol({ title: 'c' }, [])
        : (args.modelRequest?.scoringSpec?.kind === 'bounded_rubric'
            || binding.scorerVersion === LEARN_MEASUREMENT_RUBRIC_SCORER_VERSION)
            ? { ...learnMeasurementRubricScoringProtocol, parse: parseMasteryScoringResponseV2 }
            : undefined
    const parsedRubric = args.modelRequest?.rubricSnapshot
      ? JSON.parse(args.modelRequest.rubricSnapshot)
      : (args.modelRequest?.scoringInput?.rubric ?? {
          version: 'learn-v2.assessment.v1',
          criteria: [{ key: 'c', description: 'Check criterion', weightPercent: 100 }],
        })
    const effectiveInput = hasFullInput
      ? { ...args.modelRequest!.scoringInput!, rubric: parsedRubric }
      : { rubric: parsedRubric, challenge: 'c', declaredStimulus: null, evidence: [], learnerResponse: 'r' }
    const signal = new AbortController().signal
    const request = protocol
      ? protocol.request(binding.requestedModel, effectiveInput, signal)
      : buildBaselineMasteryScoringRequest(binding.requestedModel, buildBaselineMasteryScoringPayload(effectiveInput), signal)
    request.captureScoringProvenance = true
    if (binding.routingMode === 'strict') request.providerOrder = [binding.endpoint!]
    const settings = Object.fromEntries(Object.entries(request).filter(([key]) => !['model', 'messages', 'signal'].includes(key)))
    const expectedTransportSettingsDigest = await scorerDigest(scorerCanonicalJson(settings))
    if (expectedTransportSettingsDigest !== receipt.transportSettingsDigest) {
      return false
    }
    if (hasFullInput) {
      const serialized = serializeCompletionRequest(request)
      const expectedRequestBytes = new TextEncoder().encode(serialized).byteLength
      const expectedRequestDigest = await scorerDigest(serialized)
      if (expectedRequestDigest !== receipt.requestDigest || expectedRequestBytes !== receipt.requestBytes) {
        return false
      }
    }
    return true
  }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
}

export async function verifyUncommittedLearnScoringReceipt(args: {
  input: SavedLearnScoringInput
  execution: Doc<'learnScoringExecutions'>
}): Promise<boolean> {
  const { input, execution } = args
  const { response, opportunity, job } = input
  const binding = response.scoringBinding
  const bindingJson = scorerCanonicalJson(binding)
  const responsePinsJson = scorerCanonicalJson(response.assessmentPins)
  if (
    execution.userId !== response.userId
    || job.userId !== response.userId
    || execution.outcome !== 'validated'
    || execution.evidenceStatus !== 'available'
    || execution.invalidatedAt !== undefined
    || execution.authoritativeAttemptId !== undefined
    || execution.committedAt !== undefined
    || execution.submissionId !== response._id
    || execution.assessmentOpportunityId !== opportunity._id
    || execution.jobId !== job._id
    || execution.responseDigest !== response.payloadDigest
    || execution.learningVoidId !== response.learningVoidId
    || execution.blueprintRevisionId !== response.blueprintRevisionId
    || execution.objectiveId !== response.objectiveId
    || execution.blueprintRecordRevision !== response.blueprintRecordRevision
    || execution.depth !== response.depth
    || execution.assessmentContractVersion !== response.assessmentContractVersion
    || execution.assessmentContractDigest !== response.assessmentContractDigest
    || job.status !== 'running'
    || job.type !== 'sealed_response_scoring'
    || !job.leaseToken
    || job.submissionId !== execution.submissionId
    || job.assessmentOpportunityId !== execution.assessmentOpportunityId
    || job.requestFingerprint !== execution.responseDigest
    || job.learningVoidId !== execution.learningVoidId
    || job.blueprintRevisionId !== execution.blueprintRevisionId
    || scorerCanonicalJson(job.scoringBinding) !== bindingJson
    || scorerCanonicalJson(execution.scoringBinding) !== bindingJson
    || scorerCanonicalJson(execution.assessmentPins) !== responsePinsJson
  ) {
    return false
  }
  let receipt: Omit<LearnScoringExecutionReceipt, 'authoritativeAttemptId' | 'committedAt'>
  try {
    const { authoritativeAttemptId: _attempt, committedAt: _committed, ...parsed } = receiptFields(execution)
    receipt = parsed
  }
  catch (error) {
    if (error instanceof z.ZodError || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
  if (
    !receipt.verdict
    || !Number.isSafeInteger(receipt.dispatchOrdinal)
    || receipt.dispatchOrdinal < 1
    || receipt.dispatchOrdinal > limits.maxDispatchAttemptsPerJob
    || job.attempts !== receipt.dispatchOrdinal
    || receipt.leaseIdentityHash !== await privacyDigest(job.leaseToken)
    || receipt.verdict.responseDigest !== receipt.responseDigest
  ) {
    return false
  }
  return await verifyLearnScoringReceiptIntegrity({
    execution,
    job,
    binding,
    receipt,
    deterministic: binding.kind === 'deterministic'
      ? {
          scoringSpec: input.scoringSpec,
          payload: input.payload,
          responseDigest: response.payloadDigest,
        }
      : undefined,
    modelRequest: binding.kind === 'model'
      ? {
          scoringInput: input.scoringInput,
          rubricSnapshot: input.rubricSnapshot,
          calibrationSnapshot: input.calibrationSnapshot,
          scoringSpec: input.scoringSpec,
        }
      : undefined,
  })
}

export async function verifyCommittedLearnScoringReceipt(args: {
  attempt: Doc<'masteryAttempts'>
  execution: Doc<'learnScoringExecutions'>
  job: Doc<'learnJobs'>
  binding: Doc<'learnAssessmentOpportunities'>['scoringBinding']
  response?: SealedV2LearnResponse
  opportunity?: Doc<'learnAssessmentOpportunities'>
  deterministic?: {
    scoringSpec: SavedLearnScoringInput['scoringSpec']
    payload?: SavedLearnScoringInput['payload'] | null
    responseDigest: string
  }
  modelRequest?: {
    scoringInput?: SavedLearnScoringInput['scoringInput'] | null
    rubricSnapshot?: string | null
    calibrationSnapshot?: string | null
    scoringSpec?: SavedLearnScoringInput['scoringSpec'] | null
  }
}): Promise<boolean> {
  const { attempt, execution, job, binding, response, opportunity } = args
  const bindingJson = scorerCanonicalJson(binding)
  const executionPinsJson = scorerCanonicalJson(execution.assessmentPins)
  if (
    execution.userId !== attempt.userId
    || job.userId !== attempt.userId
    || execution.outcome !== 'validated'
    || execution.evidenceStatus !== 'available'
    || execution.invalidatedAt !== undefined
    || execution.committedAt === undefined
    || execution.committedAt !== attempt.scoreCommittedAt
    || execution.authoritativeAttemptId !== attempt._id
    || attempt.scoringExecutionId !== execution._id
    || attempt.submissionId !== execution.submissionId
    || attempt.assessmentOpportunityId !== execution.assessmentOpportunityId
    || attempt.requestFingerprint !== execution.responseDigest
    || attempt.blueprintRevisionId !== execution.blueprintRevisionId
    || attempt.objectiveId !== execution.objectiveId
    || job.status !== 'succeeded'
    || job.type !== 'sealed_response_scoring'
    || job.submissionId !== execution.submissionId
    || job.assessmentOpportunityId !== execution.assessmentOpportunityId
    || job.requestFingerprint !== execution.responseDigest
    || job.learningVoidId !== execution.learningVoidId
    || job.blueprintRevisionId !== execution.blueprintRevisionId
    || execution.jobId !== job._id
    || scorerCanonicalJson(job.scoringBinding) !== bindingJson
    || scorerCanonicalJson(execution.scoringBinding) !== bindingJson
    || attempt.scoringBinding === undefined
    || scorerCanonicalJson(attempt.scoringBinding) !== bindingJson
    || attempt.assessmentPins === undefined
    || scorerCanonicalJson(attempt.assessmentPins) !== executionPinsJson
  ) {
    return false
  }
  if (response) {
    if (
      response.userId !== attempt.userId
      || response._id !== execution.submissionId
      || response.assessmentOpportunityId !== execution.assessmentOpportunityId
      || response.payloadDigest !== execution.responseDigest
      || response.learningVoidId !== execution.learningVoidId
      || response.blueprintRevisionId !== execution.blueprintRevisionId
      || response.objectiveId !== execution.objectiveId
      || response.blueprintRecordRevision !== execution.blueprintRecordRevision
      || response.depth !== execution.depth
      || response.assessmentContractVersion !== execution.assessmentContractVersion
      || response.assessmentContractDigest !== execution.assessmentContractDigest
      || scorerCanonicalJson(response.scoringBinding) !== bindingJson
      || scorerCanonicalJson(response.assessmentPins) !== executionPinsJson
      || attempt.acceptedAt !== response.acceptedAt
      || scorerCanonicalJson(attempt.assistanceSnapshot) !== scorerCanonicalJson(response.assistanceSnapshot)
      || scorerCanonicalJson(attempt.validitySnapshot) !== scorerCanonicalJson(response.validitySnapshot)
    ) {
      return false
    }
  }
  if (opportunity) {
    if (
      opportunity.userId !== attempt.userId
      || opportunity._id !== execution.assessmentOpportunityId
      || opportunity.submissionId !== execution.submissionId
      || opportunity.scoringJobId !== job._id
      || opportunity.authoritativeAttemptId !== attempt._id
      || opportunity.evidenceStatus !== 'available'
      || opportunity.invalidatedAt !== undefined
      || opportunity.learningVoidId !== execution.learningVoidId
      || opportunity.blueprintRevisionId !== execution.blueprintRevisionId
      || opportunity.objectiveId !== execution.objectiveId
      || opportunity.blueprintRecordRevision !== execution.blueprintRecordRevision
      || opportunity.depth !== execution.depth
      || opportunity.assessmentContractVersion !== execution.assessmentContractVersion
      || opportunity.assessmentContractDigest !== execution.assessmentContractDigest
      || scorerCanonicalJson(opportunity.scoringBinding) !== bindingJson
      || scorerCanonicalJson(opportunity.assessmentPins) !== executionPinsJson
      || (response !== undefined && !opportunityContextPinsMatchResponse(opportunity.contextPins, response.contextPins))
    ) {
      return false
    }
  }
  if (attempt.kind === 'measurement_cold' || attempt.kind === 'measurement_delayed') {
    if (!attempt.measurementStorage) return false
  }
  if (attempt.measurementStorage) {
    const ms = attempt.measurementStorage
    if (
      ms.executionId !== execution._id
      || ms.submissionId !== execution.submissionId
      || ms.assessmentOpportunityId !== execution.assessmentOpportunityId
      || scorerCanonicalJson(ms.scoringBinding) !== bindingJson
      || execution.assessmentPins.kind !== 'measurement'
      || scorerCanonicalJson(ms.itemPins) !== scorerCanonicalJson(execution.assessmentPins.itemPins)
      || ms.scope.learningVoidId !== execution.learningVoidId
      || ms.scope.blueprintRevisionId !== execution.blueprintRevisionId
      || ms.scope.objectiveId !== execution.objectiveId
      || ms.scope.blueprintRecordRevision !== execution.blueprintRecordRevision
      || ms.scope.assessmentContractVersion !== execution.assessmentContractVersion
      || ms.scope.assessmentContractDigest !== execution.assessmentContractDigest
      || ms.scope.depth !== execution.depth
      || ms.scoreCommittedAt !== attempt.scoreCommittedAt
      || ms.acceptedAt !== attempt.acceptedAt
      || ms.requestedScorerModel !== attempt.requestedScorerModel
      || ms.returnedScorerModel !== attempt.returnedScorerModel
      || (response && (
        scorerCanonicalJson(ms.scope.contextPins) !== scorerCanonicalJson(response.contextPins)
        || scorerCanonicalJson(ms.assistanceSnapshot) !== scorerCanonicalJson(response.assistanceSnapshot)
        || scorerCanonicalJson(ms.validitySnapshot) !== scorerCanonicalJson(response.validitySnapshot)
      ))
    ) {
      return false
    }
  }
  let receipt: Omit<LearnScoringExecutionReceipt, 'authoritativeAttemptId' | 'committedAt'>
  try {
    const { authoritativeAttemptId: _attempt, committedAt: _committed, ...parsed } = receiptFields(execution)
    receipt = parsed
  }
  catch (error) {
    if (error instanceof z.ZodError || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
  if (
    !receipt.verdict
    || !Number.isSafeInteger(receipt.dispatchOrdinal)
    || receipt.dispatchOrdinal < 1
    || receipt.dispatchOrdinal > limits.maxDispatchAttemptsPerJob
    || job.attempts !== receipt.dispatchOrdinal
    || receipt.verdict.scorePercent !== attempt.serverScorePercent
    || receipt.verdict.responseDigest !== receipt.responseDigest
  ) {
    return false
  }
  if (typeof attempt.criterionResultsJson !== 'string') {
    return false
  }
  try {
    const parsedCriterionResults: unknown = JSON.parse(attempt.criterionResultsJson)
    if (scorerCanonicalJson(parsedCriterionResults) !== scorerCanonicalJson(receipt.verdict.criterionResults)) {
      return false
    }
    if (attempt.misconceptionTagsJson !== undefined) {
      const parsedMisconceptions: unknown = JSON.parse(attempt.misconceptionTagsJson)
      if (scorerCanonicalJson(parsedMisconceptions) !== scorerCanonicalJson(receipt.verdict.misconceptionTags)) {
        return false
      }
    }
  }
  catch {
    return false
  }

  return await verifyLearnScoringReceiptIntegrity({
    execution,
    job,
    binding,
    receipt,
    attempt,
    deterministic: args.deterministic,
    modelRequest: args.modelRequest,
  })
}

export function receiptFields(row: Doc<'learnScoringExecutions'>) {
  const { _id: _id, _creationTime: _time, userId: _user, storageVersion: _version, createdAt: _created,
    evidenceStatus: _evidence, invalidatedAt: _invalidated, pilotScoped: _pilotScoped,
    teachingExecutionRef: _teachingExecutionRef,
    scorerEpoch: _scorerEpoch, scorerPrimaryModel: _scorerPrimaryModel, scorerGuardModel: _scorerGuardModel,
    guardResponseId: _guardResponseId, scorerTieBreakerModel: _scorerTieBreakerModel,
    tieBreakerResponseId: _tieBreakerResponseId, allEssentialCriteriaMet: _allEssentialCriteriaMet,
    learningVoidId: _void, blueprintRevisionId: _blueprint, objectiveId: _objective, blueprintRecordRevision: _revision,
    assessmentContractVersion: _contract, assessmentContractDigest: _digest, depth: _depth, ...receipt } = row
  return learnScoringExecutionReceiptSchema.parse(receipt)
}

export { getLearnMeasurementScorer } from './learnV2MeasurementScorerInventory'
