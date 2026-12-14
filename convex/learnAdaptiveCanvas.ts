import { closePilotCheckForSeparation } from './lib/learnV2MeasurementDueWork'
import { recordPilotDeliveryDenial } from './lib/learnV2PilotCheckDisposition'
import { recordPilotDeliveryWitness } from './lib/learnV2PilotDeliveryWindow'
import { pilotCanvasManifestAllows, writePilotCanvasManifest } from './lib/learnV2PilotCanvasManifest'
import { makeFunctionReference } from 'convex/server'
import { advanceLearnSessionBinding, deleteLearnSession, getLearnSession, insertLearnSession, legacyLearnSessionReads, patchLearnSession } from './lib/learnV2SessionStates'
import { MeasurementItemBoundsError } from '../shared/learn-v2-measurement-item-limits'
import { getLiveFolder } from './lib/folderAncestry'
import { LearnAccessError, LearnInputValidationError, LearnScoringInputError } from '../shared/learn-v2-errors'
import { ZodError } from 'zod'
import { MeasurementValidationError, getValidatedMeasurementFamily, isTestOnlyMeasurementSession } from './lib/learnV2MeasurementItems'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { budgetLearnMutation, isLearnReadIncomplete, learnReadContext, throwLearnReadBudgetExceeded, withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { pilotCheckSeparationStatus, readPilotSessionProofs } from './lib/learnV2ArtifactLineage'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './lib/learnV2SeparationPolicy'
import { assertPilotGenerationAllowed, hasObservedPilotCanvasChecks, hasStoredPilotScope, isRetiringPilot, withPilotMembership, withStoredPilotMembership } from './lib/learnV2PilotBoundary'
import { hasUnresolvedPilotDeliveryLoss } from './lib/learnV2CheckActionability'
import { hasOpenLearnHelp, inspectLearnHelpForOwner, relevantOpenLearnCheck } from './lib/learnV2HelpAdmission'
import { helpAdmissionKey, LEARN_HELP_ADMISSION_VERSION } from './lib/learnV2HelpContract'
import { canReadAssessmentTeaching } from './lib/learnV2AssessmentDisclosure'
import { createVersionedTeachingTxGuard, type VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { resolveLearnBaselineMasteryScorerModel } from '../server/utils/learn-model-router'
import { createResponsePrivacyReadContext, privacyRead, responsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import { ConvexError, v, type Infer } from 'convex/values'
import { mutation, query, pilotInternalMutation, pilotInternalQuery, pilotMutation, pilotQuery, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import type { Doc, Id } from './_generated/dataModel'
import { hasAdaptiveExperienceAccess, requireAdaptiveMutationAccess, requireAdaptiveQueryAccess } from './lib/adaptiveLearnAccess'
import { requireAdaptiveRootAccess, type AdaptiveRootAccess } from './lib/learnV2TeachingRootAccess'
import { agreeingTeachingRef, isLegacyTeachingAllowed, LEGACY_TEACHING_REGISTRATION, resolveExistingTeaching, resolveRootTeaching, sameTeachingExecutionRef, toStoredLearnTeachingExecutionRef, type LearnTeachingRegistrationMode } from './lib/learnV2TeachingExecution'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { observedTodayAdmission } from './lib/learnV2Access'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { findCurrentAdaptiveActivityForSessionContent, hasLearnActivityEvent, writeLearnActivityEvent } from './lib/learnAdaptiveEvents'
import { loadAdaptiveClaimProjection } from './lib/adaptiveClaimProjection'
import { isLearnV2ContentEvidenceReady, readLearnV2ContentEvidenceSources } from './lib/learnV2ContentEvidenceReady'
import { isContentPublicSourceAuthorityRequired, verifySessionContentPublicSourcesLive } from './lib/learnPhaseGDownstreamAuthority'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { validateLearnRichContent } from '../shared/learn-rich-content'
import { boundedAdaptiveCommandReference, prepareAdaptiveCommand } from '../shared/adaptive-command-authority'
import { ADAPTIVE_ACTIVITY_PLAN_VERSION, ADAPTIVE_ACTIVITY_REPLAY_VERSION, ADAPTIVE_ASSESSMENT_PLAN_VERSION, canonicalAdaptiveActivityJson, composeAdaptiveActivityPlan, readAdaptiveAssessmentReference, replayAdaptiveActivityPlan, type AdaptiveEvidenceState, type ComposedAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { localDateAt } from '../shared/learn-v2-mastery'
import { detectPrivateRubricEcho } from '../shared/learn-v2-rubric-echo-guard'
import { adaptiveRecoveryCopy } from '../shared/learn-adaptive-recovery'
import { executeAdaptiveThreadCommand } from './learnAdaptiveCommands'
import { liveEvidenceState } from './learnAdaptiveRecovery'
import { storedPlan, readVerifiedCanvasAssessmentReference } from './lib/learnAdaptiveActivityPlan'
import { projectAdaptiveControls, reasonTextForActivity } from '../shared/learn-adaptive-controls'
import {
  ADAPTIVE_ACTIVITY_CONTRACT_VERSION,
  ADAPTIVE_ACTIVITY_FALLBACK_VERSION,
  ADAPTIVE_ACTIVITY_RENDERER_VERSION,
  ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION,
  ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION,
  validateAdaptiveActivityPrimitive,
} from '../shared/learn-adaptive-activity-registry'
import { decodeSourceComparisonResponse, encodeSourceComparisonResponse } from '../shared/learn-adaptive-source-comparison-response'
import { activityResponseAvailable, canonicalPrivacyJson, privacyDigest, retainedSourceExcerpt } from './lib/learnV2ResponsePrivacy'
import { messageSigningSecret } from './lib/learnV2MessageProvenance'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { hasLearnReflowPlanAuthority, hasLearnSessionReflowAuthority, readLearnSessionPlanAuthority, readLearnDedicatedCheckCapacity, LEARN_DELAYED_DELIVERY_VERSION, requireLearnActiveWorkPlan, readLearnOrdinaryPlanSessions } from './lib/learnV2FixedChecks'
import { matchesEndedSealedCanvasThread, readLearnSessionAssessment } from './lib/learnV2PlanPins'
import { resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { carriedLearnCanvasThreadRevision, isLearnCanvasAssessmentPaused, matchesLearnCanvasThreadRevision } from './lib/learnV2CanvasBinding'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision } from '../shared/adaptive-v2-pilot-policy'
import type { LearnV2AssessmentDelivery } from './lib/learnV2PublicContract'
import { canvasCheckReadArgs, disabledResponseReceipt, responseReceiptValidator, retryableResponseReceipt } from './lib/learnV2PublicContract'
import { grantLearnAssessmentDeliveryForOwner, readLearnAssessmentForOwner, readLearnAssessmentStateForOwner, readLearnAssessmentGrantReason } from './lib/learnV2AssessmentDelivery'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, type LearnResponsePayload, type LearnResponseReceipt } from '../shared/learn-v2-responses'
import { getLearnResponseStateForOwner } from './lib/learnV2Responses'
import { acceptMasterySubmissionForOwner } from './learnV2Mastery'
import { enrollLearnMeasurementForOwner, measurementCanvasReason, measurementFlowReason, measurementItemReason, measurementScopeReason, recordLearnMeasurementInstructionForOwner, requireMeasurementSession } from './lib/learnV2Measurement'
import { LEARN_CHECK_SURFACE_VERSION, learnMeasurementItemPinsSchema, learnAssessmentBoundSurface } from '../shared/learn-v2-measurement'
import { bindLearnDelayedCheck } from './lib/learnV2DelayedDelivery'
import { getFrozenLearnMeasurementProtocol, learnMeasurementProtocolSchema } from './lib/learnV2MeasurementAssignment'
import { getLearnMeasurementScorer } from './lib/learnV2MeasurementScorerInventory'
import { readSavedLearnScoringState } from './lib/learnV2MeasurementScoring'
import { readMeasurementClaims } from './lib/learnV2MeasurementEvidenceReads'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { LEARN_CANVAS_CHECK_RECEIPT_VERSION, LEARN_TODAY_CHECK_POINTER_LEGACY_VERSION, LEARN_TODAY_CHECK_POINTER_VERSION, isFrozenTodayCanvasAssignment, isLearnCanvasAssessmentPurpose, learnCanvasCheckReceiptSchema, learnTodayCheckPointerSchema, learnTodayCheckRoute, todayCanvasChecksEnabled, type LearnCanvasCheckReceipt, type LearnCanvasCheckTiming, type LearnTodayCheckPointer } from '../shared/learn-v2-today-check'
import { canvasCheckTiming, todayCheckLabel } from './lib/learnV2TodayCheckLabel'
import { canvasPilotDecision as todayCanvasPilotDecision, hasTodayReadRoom, isTodayDeliveryRefusal, queueTodayDeliveryInterruption, readTodayAdmission, recordTodayDeliveryInterruption, recordTodayResponseRefusal, requireTodayDeliveryMutation,
  todayDeliveryAccessDenied, TODAY_PLAYABILITY_READ_LIMIT, usesTodayAdmission } from './lib/learnV2TodayAdmission'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { bindSessionApplication } from './lib/learnV2SessionApplication'
import { postSealApplicationAdmissionForOwner, readPostSealTeachingForOwner } from './lib/learnV2PostSealTeaching'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import {
  learnAdmissionAuthorityBlockedValidator,
  learnCompactWorkloadBlockedValidator,
  learnPrerequisiteReadinessBlockedValidator,
  learnPrerequisiteReadinessGraphInvalidValidator,
  learnStaleBriefBlockedValidator,
  type LearnSessionAdmissionBlock,
} from '../shared/learn-v2-prerequisites'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  isMeasurementOnlyPurpose,
  persistAdmittedSessionFacts,
  readSessionPrerequisiteReadiness,
  resolveEffectiveSessionDurationMinutes,
  type SessionAdmissionEvaluation,
} from './lib/learnV2PrerequisiteReadiness'
import { isProspectivePhaseDSession } from './lib/learnV2ApplicationAuthority'
import { isPhaseDProgressionEnabled } from './lib/learnV2RevisionReplacement'
import { sameStoredTeachingRef } from './lib/learnV2TeachingErrors'
import type { LearnCanvasTeachingProjection } from '../shared/learn-v2-teaching-api'
import {
  buildCanvasTeachingProjection,
  buildTodayTeachingProjection,
  isPhaseDTeachingRuntimeActive,
  loadPhaseDCanvasProjectionForOwner,
  resolveCallerPhaseDEligibility,
  shouldFailClosedOnPhaseDRecord,
  type PhaseDCanvasTeachingProjection,
} from './lib/learnV2PhaseDCanvasProjection'
import { observeRootTeachingAccount } from './lib/learnV2TeachingExecution'

const RECEIPT_TTL_MS = 30 * 24 * 60 * 60_000
const MAX_CANVAS_INSTRUCTIONAL_SESSIONS = 600

type CanvasAttachmentRequest = { studySessionId: Id<'studySessions'>, expectedSessionRevision: number, idempotencyKey: string,
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'> }
const canvasAttachmentArgs = { studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), idempotencyKey: v.string(),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')) }
const canvasUnavailable = (reasonCode: string) => ({ kind: 'not_admitted' as const, reasonCode, observations: 'no_observations' as const })
const canvasAdmissionBlocked = (block: LearnSessionAdmissionBlock) => ({ kind: 'blocked' as const, ...block })
const canvasReadLimit = canvasUnavailable('assessment_unavailable')
const canvasNotAdmitted = v.object({ kind: v.literal('not_admitted'), reasonCode: v.string(), observations: v.literal('no_observations') })
const canvasAdmissionBlockedValidator = v.union(
  v.object({ kind: v.literal('blocked'), ...learnPrerequisiteReadinessBlockedValidator.fields }),
  v.object({ kind: v.literal('blocked'), ...learnPrerequisiteReadinessGraphInvalidValidator.fields }),
  v.object({ kind: v.literal('blocked'), ...learnCompactWorkloadBlockedValidator.fields }),
  v.object({ kind: v.literal('blocked'), ...learnStaleBriefBlockedValidator.fields }),
  v.object({ kind: v.literal('blocked'), ...learnAdmissionAuthorityBlockedValidator.fields }),
)

async function observeCanvasSessionRefusal(ctx: MutationCtx, args: CanvasAttachmentRequest, result?: { kind?: string, status?: string, reasonCode?: string }, error?: unknown) {
  const refused = todayDeliveryAccessDenied(error) || error instanceof Error && error.message === 'Learn Canvas delivery authority changed'
    || result?.kind === 'not_admitted' && result.reasonCode !== undefined && isTodayDeliveryRefusal(result.reasonCode)
  return refused && await queueTodayDeliveryInterruption(ctx, { surface: 'canvas', sessionId: args.studySessionId,
    sessionRevision: args.expectedSessionRevision, idempotencyKey: args.idempotencyKey, opportunityId: args.assessmentOpportunityId }, error)
}

async function canvasInstructionMatches(ctx: QueryCtx | MutationCtx, userId: string, cold: Doc<'learnAssessmentOpportunities'>,
  checkContent: Doc<'sessionContent'>, session: Doc<'studySessions'>, content: Doc<'sessionContent'>) {
  if (cold.contextPins.kind !== 'session' || session.primaryObjectiveId !== cold.objectiveId || content.objectiveId !== cold.objectiveId
    || content.blueprintRevisionId !== cold.blueprintRevisionId) return false
  if (checkContent.inputDigest === await privacyDigest(['learn-v2.canvas-preparation.v1', content._id, content.inputDigest])) return true
  const sourcePlan = await ctx.db.get(cold.contextPins.studyPlanRevisionId)
  if (!sourcePlan || sourcePlan._id === session.studyPlanRevisionId || !session.placementId
    || !await hasLearnReflowPlanAuthority(ctx, userId, sourcePlan, cold.contextPins.planRecordRevision)) return false
  const active = await requireLearnActiveWorkPlan(ctx, userId, sourcePlan)
  if (active._id !== session.studyPlanRevisionId) return false
  const sessions = await readLearnOrdinaryPlanSessions(ctx, userId, sourcePlan._id, MAX_CANVAS_INSTRUCTIONAL_SESSIONS)
  const origins = sessions.filter(row => row.placementId === session.placementId && row.primaryObjectiveId === cold.objectiveId && !row.assessmentPurpose)
  if (sessions.length > MAX_CANVAS_INSTRUCTIONAL_SESSIONS || origins.length !== 1) return false
  const publications = await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
    q.eq('userId', userId).eq('studySessionId', origins[0]!._id)).take(2)
  return publications.length === 1 && publications[0]!.status === 'published' && !publications[0]!.assessmentPurpose
    && publications[0]!.studyPlanRevisionId === sourcePlan._id && publications[0]!.blueprintRevisionId === cold.blueprintRevisionId
    && publications[0]!.objectiveId === cold.objectiveId && checkContent.inputDigest === await privacyDigest([
      'learn-v2.canvas-preparation.v1', publications[0]!._id, publications[0]!.inputDigest])
}

export async function prepareCanvasSessionForOwner(ctx: MutationCtx, args: CanvasAttachmentRequest, entryPoint: 'today' | 'session_deep_link' | 'canvas' = 'canvas') {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) ctx = learnReadContext(ctx)
  const access = await requireAdaptiveRootAccess(ctx)
  if (observeRootTeachingAccount(access.owner) === 'invalid') return canvasUnavailable('unavailable')
  const userId = access.userId
  ctx = measurementReadContext(ctx, userId)
  const prepared = await prepareAdaptiveCommand({ userId, commandName: 'prepareCanvasSession', targetId: String(args.studySessionId),
    expectedRevision: args.expectedSessionRevision, idempotencyKey: args.idempotencyKey, payload: { studySessionId: String(args.studySessionId), ...(entryPoint === 'canvas' ? {} : { entryPoint }) } })
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return canvasUnavailable('disabled')
  const prior = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash)).unique()
  if (prior && !isLegacyTeachingAllowed([prior.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
  if (prior && (prior.commandName !== 'prepareCanvasSession' || prior.requestFingerprint !== prepared.requestFingerprint)) throw new Error('Idempotency key was already used for a different request')
  if (!prior && resolveRootTeaching({ operation: 'start_canvas_thread', owner: access.owner, registration: LEGACY_TEACHING_REGISTRATION }).kind !== 'dev') return canvasUnavailable('unavailable')
  const complete = async (threadId: Id<'learningThreads'>, assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, sessionContentId: Id<'sessionContent'>) => {
    if (!prior) await ctx.db.insert('learnActivityCommandReceipts', { userId, threadId, idempotencyKeyHash: prepared.idempotencyKeyHash,
      requestFingerprint: prepared.requestFingerprint, commandName: 'prepareCanvasSession', targetRevision: args.expectedSessionRevision,
      resultKind: 'ok', resultReference: boundedAdaptiveCommandReference({ assessmentOpportunityId, sessionContentId }), errorReference: null,
      createdAt: Date.now(), resultExpiresAt: Date.now() + RECEIPT_TTL_MS, redactionStatus: 'pending' })
    return { kind: 'prepared' as const, assessmentOpportunityId, sessionContentId }
  }
  const frozen = getFrozenLearnMeasurementProtocol()
  if (!frozen) return canvasUnavailable('protocol_not_frozen')
  const protocol = learnMeasurementProtocolSchema.parse(frozen)
  const { session, revision, plan, learningVoid, objective, blueprint } = await requireMeasurementSession(ctx, userId, { studySessionId: args.studySessionId, entryPoint: 'canvas' })
  if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, plan.teachingExecutionRef, revision.teachingExecutionRef, session.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
  const pilotTeaching = hasStoredPilotScope(learningVoid)
  if (pilotTeaching) {
    if (await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)) return canvasUnavailable('evidence_unavailable')
    ctx = await withPilotMembership(ctx, userId, learningVoid._id)
  }
  if (session.assessmentOpportunityId) {
    const opportunity = await ctx.db.get(session.assessmentOpportunityId)
    if (opportunity?.userId !== userId || opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas) return canvasUnavailable('flow_mismatch')
    const existingContent = await ctx.db.get(opportunity.contextPins.sessionContentId)
    if (existingContent && !isLegacyTeachingAllowed([existingContent.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
    if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, existingContent)) return canvasUnavailable('unavailable')
    if (opportunity.todayAdmission !== 'open') {
      const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
      if (await measurementScopeReason(ctx, userId, opportunity)
        || assignment?.checkSurface && learnAssessmentBoundSurface(assignment.status === 'admitted' ? assignment : null, opportunity.contextPins) !== 'canvas'
        || await measurementFlowReason(ctx, userId, assignment?.flow ?? 'v2_canvas', opportunity, protocol)) return canvasUnavailable('flow_mismatch')
    }
    const state = await readLearnAssessmentStateForOwner(ctx, userId, opportunity._id, 'canvas')
    if (state.status !== 'available') return canvasUnavailable(state.status === 'disabled' ? 'disabled' : state.reasonCodes[0] ?? 'assessment_unavailable')
    return await complete(opportunity.contextPins.canvas.threadId, opportunity._id, opportunity.contextPins.sessionContentId)
  }
  if (session.status !== 'ready' || session.revision !== args.expectedSessionRevision) return canvasUnavailable('session_unavailable')
  const now = Date.now()
  const timezone = session.timezone ?? revision.timezone ?? 'UTC'
  if (session.scheduledStartAt > now && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(now, timezone)
    || session.scheduledEndAt !== undefined && session.scheduledEndAt < now) return canvasUnavailable('outside_window')
  const content = await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (content && !isLegacyTeachingAllowed([content.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
  if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, content)) return canvasUnavailable('unavailable')
  if (!content || content.status !== 'published' || content.studyPlanRevisionId !== revision._id || content.blueprintRevisionId !== blueprint._id
    || content.objectiveId !== objective._id || !content.inputDigest || !content.generatorVersion
    || !await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid)) return canvasUnavailable('evidence_unavailable')
  if (entryPoint === 'canvas') {
    const assignmentKey = await privacyDigest(['learn-v2.measurement-episode.v1', await masteryScopeKey(userId, blueprint._id, objective._id), protocol.epoch])
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_assignmentKey', q =>
      q.eq('userId', userId).eq('assignmentKey', assignmentKey)).unique()
    if (assignment?.status === 'admitted') {
      const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
      const checkContent = cold?.contextPins.kind === 'session' ? await ctx.db.get(cold.contextPins.sessionContentId) : null
      if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, checkContent)) return canvasUnavailable('unavailable')
      if (assignment.flow !== 'v2_canvas' || !cold || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas
        || !checkContent || !await canvasInstructionMatches(ctx, userId, cold, checkContent, session, content)
        || await measurementScopeReason(ctx, userId, cold) || await measurementFlowReason(ctx, userId, assignment.flow, cold, protocol)) return canvasUnavailable('flow_mismatch')
      const state = await readLearnAssessmentStateForOwner(ctx, userId, cold._id, 'canvas')
      if (state.status !== 'available') return canvasUnavailable(state.status === 'disabled' ? 'disabled' : state.reasonCodes[0] ?? 'assessment_unavailable')
      return await complete(cold.contextPins.canvas.threadId, cold._id, checkContent._id)
    }
  }
  const families = await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
    q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id)).take(7)
  const available = families.filter(row => ['provisional_equivalent', 'empirically_supported'].includes(row.status) && row.evidenceStatus === 'available' && row.invalidatedAt === undefined)
  if (families.length > 6 || available.length !== 1) return canvasUnavailable('novel_item_unavailable')
  const manifest = await getValidatedMeasurementFamily(ctx, userId, available[0]!._id).catch(error => {
    if (!(error instanceof MeasurementValidationError) && !(error instanceof MeasurementItemBoundsError) && !(error instanceof ZodError)) throw error
    return null
  })
  if (!manifest) return canvasUnavailable('assessment_unavailable')
  for (const member of manifest.members) {
    const item = await ctx.db.get(member.pins.itemId)
    if (!item || item.responseSpec.kind !== 'bounded_rubric' || !assessmentPrimitive(item.prompt).ok) return canvasUnavailable('response_format_unavailable')
  }
  const proofs = pilotTeaching && content.pilotSpaceId === learningVoid._id ? await readPilotSessionProofs(ctx, userId, content) : null
  if (proofs === 'incomplete') return canvasUnavailable(SEPARATION_VERIFICATION_INCOMPLETE)
  const baselineCanvasModel = resolveLearnBaselineMasteryScorerModel(content.providerModel, undefined, content.modelRoutingVersion)
  const teachingAdmitted = pilotTeaching
    ? !!proofs
    : adaptiveV2PilotDecision(process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST, { model: baselineCanvasModel ?? '', now,
      activityContractVersion: 'learn-adaptive.activity-contract.v1', evaluationContractVersion: 'learn-adaptive.evaluation.v1',
      learnerHash: await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId]) }).allowed
  const pilotVoid = pilotTeaching ? learningVoid._id : undefined
  const configurationVersion = pilotTeaching ? ADAPTIVE_V2_PILOT_MANIFEST.version : process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
  if (teachingAdmitted && pilotVoid) await writePilotCanvasManifest(ctx, { userId, learningVoidId: pilotVoid }, true)
  if (!teachingAdmitted || !await canvasPilotDecision(ctx, userId, protocol.scoringBinding, 'learn-adaptive.activity-contract.v1', 'learn-adaptive.evaluation.v1', configurationVersion, pilotVoid))
    return canvasUnavailable(entryPoint === 'canvas' ? 'canvas_not_admitted' : 'pilot_not_admitted')
  if (protocol.scoringBinding.kind !== 'model') return canvasUnavailable('scorer_unavailable')
  const scorer = await getLearnMeasurementScorer(protocol.scoringBinding)
  if (!scorer.saved || await privacyDigest((await scorer.registry.verifySaved(scorer.saved)).binding) !== await privacyDigest(protocol.scoringBinding)) return canvasUnavailable('scorer_unavailable')
  const providerModel = pilotTeaching ? protocol.scoringBinding.requestedModel : baselineCanvasModel
  if (entryPoint !== 'canvas') {
    const enrolled = await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, familyId: manifest.familyId, entryPoint,
      checkSurface: { version: LEARN_CHECK_SURFACE_VERSION, surface: 'canvas', measurementFlow: 'v2_today' } })
    if (enrolled.status !== 'admitted' || !enrolled.assignmentId) return canvasUnavailable(enrolled.reasonCodes[0] ?? 'not_admitted')
    const assignment = (await ctx.db.get(enrolled.assignmentId))!
    const opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique()
    if (assignment.status !== 'admitted' || !opportunity) throw new Error('Learn Canvas preparation conflicts')
    const binding = await bindLearnDelayedCheck(ctx, assignment, opportunity, undefined, { providerModel,
      pilotConfigurationVersion: configurationVersion ?? '' })
    if (binding.kind !== 'ready') {
      if (['system_check_capacity', 'novel_item_unavailable', SEPARATION_VERIFICATION_INCOMPLETE].includes(binding.reasonCode)) return canvasUnavailable(binding.reasonCode)
      throw new LearnScoringInputError(`Learn Canvas preparation unavailable: ${binding.reasonCode}`)
    }
    const bound = (await ctx.db.get(opportunity._id))!
    if (bound.contextPins.kind !== 'session' || !bound.contextPins.canvas) throw new Error('Learn Canvas preparation conflicts')
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner) throw new Error('Learn Canvas owner unavailable')
    if (!owner.learnTodayCheckSurfaceVersion) await ctx.db.patch(owner._id, { learnTodayCheckSurfaceVersion: LEARN_CHECK_SURFACE_VERSION })
    return await complete(bound.contextPins.canvas.threadId, bound._id, bound.contextPins.sessionContentId)
  }
  const capacity = await readLearnDedicatedCheckCapacity(ctx, userId, revision)
  if (capacity === 'plan_unavailable') return canvasUnavailable('pins_mismatch')
  if (capacity === 'at_capacity') {
    await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, familyId: manifest.familyId,
      entryPoint, exclusionReason: 'system_check_capacity' })
    return canvasUnavailable('system_check_capacity')
  }
  const checkSessionId = await insertLearnSession(ctx, { userId, studyPlanRevisionId: revision._id,
    primaryObjectiveId: objective._id, status: 'ready', revision: session.revision, scheduledStartAt: now,
    scheduledEndAt: now + protocol.coldWindowMs, timezone, assistanceRevision: session.assistanceRevision ?? 0,
    substantiveHintUsedAt: session.substantiveHintUsedAt, answerRevealedAt: session.answerRevealedAt,
    placementKind: 'review', schedulingPriority: 'due_review', schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION })
  const sessionContentId = await ctx.db.insert('sessionContent', { userId, studySessionId: checkSessionId, studyPlanRevisionId: revision._id,
    blueprintRevisionId: blueprint._id, objectiveId: objective._id, revision: content.revision + 1, status: 'published',
    ...(content.publicSourceSnapshotIds?.length
      ? { publicSourceSnapshotIds: content.publicSourceSnapshotIds, publicSourceAuditStatus: 'web_tracked' as const }
      : content.publicSourceAuditStatus === 'incomplete_lineage'
        ? { publicSourceAuditStatus: 'incomplete_lineage' as const }
        : HAS_PHASE_G_CAPABILITIES
          ? { publicSourceAuditStatus: 'folder_only' as const }
          : {}),
    inputDigest: await privacyDigest(['learn-v2.canvas-preparation.v1', content._id, content.inputDigest]), generatorVersion: 'learn-v2.canvas-preparation.v1',
    providerModel, assessmentPurpose: 'measurement_cold', createdAt: now, publishedAt: now })
  const evidenceReferences: Doc<'learningThreadActivities'>['evidenceReferences'] = []
  const isPhaseDV2Prepared = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  const rawTeachingClaims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', userId).eq('sessionContentId', content._id)).take(isPhaseDV2Prepared ? 33 : 17)
  if (!rawTeachingClaims.length || rawTeachingClaims.length > (isPhaseDV2Prepared ? 32 : 16)) throw new Error('Learn Canvas evidence unavailable')
  const teachingClaims = isPhaseDV2Prepared
    ? rawTeachingClaims.filter(claim => claim.provenanceTier === undefined || claim.provenanceTier === 'T0_accepted_evidence').slice(0, 16)
    : rawTeachingClaims
  if (!teachingClaims.length) throw new Error('Learn Canvas evidence unavailable')
  for (const claim of teachingClaims) {
    const support = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).first()
    const sourceId = support?.sourceSnapshotId
    const source = sourceId ? await ctx.db.get(sourceId) : null
    if (!support || !source || !support.verifierVersion) throw new Error('Learn Canvas evidence unavailable')
    evidenceReferences.push({ claimId: claim._id, supportId: support._id, sourceSnapshotId: source._id,
      sourceSnapshotRevision: source.revision, sourceRecordRevision: source.recordRevision ?? 1, sourceEffectiveStatus: 'user_accepted',
      verifierVersion: support.verifierVersion, integrityState: 'accepted' })
  }
  const threadId = await ctx.db.insert('learningThreads', { userId, originalNeed: 'Complete the assigned check.', outcome: 'Assigned check',
    outcomeProvenance: 'explicit', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: learningVoid._id,
    sourceScope: { kind: 'none' }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
  const provisional = await composeAdaptiveActivityPlan({ activityId: `preparation:${session._id}`, threadId, boundaryOrdinal: 1, planRevision: 1,
    activityClass: 'factual', intent: 'master', objectiveId: objective._id, purpose: 'Complete the assigned check.', reasonCode: 'assessment_check',
    primitiveSequence: [{ type: 'independent_application', action: 'submit_response', props: { prompt: 'Complete the assigned check.', responseFormat: 'short_text', draftPersistence: false } }],
    requiredAction: { kind: 'submit_response', label: 'Submit response' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
    accessibilityMetadata: { heading: 'Assigned check', instructions: 'Submit your response.', focusTargetTestId: 'learn-primitive-independent-application', liveRegionMode: 'polite' },
    pins: { learningVoidId: learningVoid._id, blueprintRevisionId: blueprint._id, objectiveId: objective._id, sessionContentId }, evidenceReferences,
    generationInputs: { sessionContentRevision: content.revision + 1, sessionContentInputDigest: (await ctx.db.get(sessionContentId))!.inputDigest!, generatorVersion: 'learn-v2.canvas-preparation.v1' },
    decisionInputs: { intentRevision: 1, routerVersion: ADAPTIVE_ASSESSMENT_PLAN_VERSION, availableTime: '15', sourceState: 'ready',
      sourceInputs: evidenceReferences.map(ref => ({ sourceSnapshotId: ref.sourceSnapshotId, effectiveStatus: ref.sourceEffectiveStatus, recordRevision: ref.sourceRecordRevision })),
      priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null } })
  const { pins: _pins, threadId: _thread, objectiveId: _objective, evidenceReferences: _evidence, ...fields } = provisional
  const activityId = await ctx.db.insert('learningThreadActivities', { ...fields, status: 'eligible', userId, threadId, learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id, objectiveId: objective._id, sessionContentId, evidenceReferences, createdAt: now, updatedAt: now })
  await ctx.db.patch(threadId, { currentActivityId: activityId })
  const enrolled = await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: checkSessionId, familyId: manifest.familyId, entryPoint, canvasActivityId: activityId }, session)
  if (enrolled.status !== 'admitted' || !enrolled.assignmentId) {
    await ctx.db.delete(activityId)
    await ctx.db.delete(threadId)
    await ctx.db.delete(sessionContentId)
    await deleteLearnSession(ctx, checkSessionId)
    return canvasUnavailable(enrolled.reasonCodes[0] ?? 'canvas_not_admitted')
  }
  const opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique()
  if (!opportunity || opportunity.assessmentPins.kind !== 'measurement' || opportunity.contextPins.kind !== 'session'
    || opportunity.contextPins.canvas?.activityId !== activityId) throw new Error('Learn Canvas preparation conflicts')
  const item = (await ctx.db.get(opportunity.assessmentPins.itemPins.itemId))!
  if (item.responseSpec.kind !== 'bounded_rubric') throw new Error('Learn Canvas response format unavailable')
  const claims = await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id)).take(33)
  const final = await composeAdaptiveActivityPlan({ ...provisional, replacesActivityId: undefined, activityId: `assessment:${opportunity._id}`, primitiveSequence: [], evidenceReferences: [],
    decisionInputs: { ...provisional.decisionInputs, sourceInputs: [] },
    assessmentReference: { version: ADAPTIVE_ASSESSMENT_PLAN_VERSION, assessmentOpportunityId: opportunity._id, deliveryGrantId: null,
      item: { itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest }, responseSpec: item.responseSpec,
      claims: claims.map(claim => ({ claimId: claim._id, revision: claim.revision, claimDigest: claim.claimDigest })) } })
  const { pins: _finalPins, threadId: _finalThread, objectiveId: _finalObjective, evidenceReferences: _finalEvidence, ...finalFields } = final
  await ctx.db.patch(activityId, { ...finalFields, evidenceReferences: [] })
  await ctx.db.patch(opportunity._id, { deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true } })
  await ctx.db.patch(sessionContentId, { assessmentOpportunityId: opportunity._id })
  await patchLearnSession(ctx, checkSessionId, { assessmentOpportunityId: opportunity._id, assessmentPurpose: 'measurement_cold' })
  await recordPilotDeliveryWitness(ctx, opportunity)
  return await complete(threadId, opportunity._id, sessionContentId)
}

const prepareCanvas = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnAdaptiveCanvas:prepareCanvasWithinBudget'), args), {
  args: canvasAttachmentArgs,
  handler: async (ctx, args) => await prepareCanvasSessionForOwner(ctx, args),
}, canvasReadLimit, observeCanvasSessionRefusal)
const prepareCanvasResult = v.union(canvasNotAdmitted,
  v.object({ kind: v.literal('prepared'), assessmentOpportunityId: v.id('learnAssessmentOpportunities'), sessionContentId: v.id('sessionContent') }))
export const prepareCanvasWithinBudget = pilotInternalMutation({ ...prepareCanvas.internal, returns: prepareCanvasResult })
export const prepareCanvasSession = pilotMutation({ ...prepareCanvas.public, returns: prepareCanvasResult })

const startCanvas = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnAdaptiveCanvas:startCanvasWithinBudget'), args), {
  args: { studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), expectedContentRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAdaptiveRootAccess(ctx)
    if (observeRootTeachingAccount(access.owner) === 'invalid') return canvasUnavailable('unavailable')
    const userId = access.userId
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return canvasUnavailable('disabled')
    ctx = measurementReadContext(ctx, userId)
    const prepared = await prepareAdaptiveCommand({ userId, commandName: 'startCanvasSession', targetId: String(args.studySessionId),
      expectedRevision: args.expectedSessionRevision, idempotencyKey: args.idempotencyKey,
      payload: { studySessionId: String(args.studySessionId), expectedContentRevision: args.expectedContentRevision } })
    const prior = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash)).unique()
    if (prior && !isLegacyTeachingAllowed([prior.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
    if (prior && (prior.commandName !== 'startCanvasSession' || prior.requestFingerprint !== prepared.requestFingerprint)) throw new Error('Idempotency key was already used for a different request')
    if (!prior && resolveRootTeaching({ operation: 'start_canvas_thread', owner: access.owner, registration: LEGACY_TEACHING_REGISTRATION }).kind !== 'dev') return canvasUnavailable('unavailable')
    const { session, revision, plan, learningVoid, objective, blueprint } = await requireMeasurementSession(ctx, userId, { studySessionId: args.studySessionId, entryPoint: 'canvas' })
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, plan.teachingExecutionRef, revision.teachingExecutionRef, session.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
    const pilotTeaching = hasStoredPilotScope(learningVoid)
    if (pilotTeaching) {
      if (await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)) return canvasUnavailable('evidence_unavailable')
      ctx = await withPilotMembership(ctx, userId, learningVoid._id)
    }
    const phaseDCanvasEnabled = resolveCallerPhaseDEligibility(access.owner, 'canvas').phaseDEnabled
    if (prior) {
      const scope = await canvasAssessmentScope(ctx, userId, prior.threadId)
      if (scope && shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', scope.session, scope.content)) {
        return canvasUnavailable('unavailable')
      }
      if (!prior.resultReference || prior.resultRedactedAt !== undefined || Date.now() >= prior.resultExpiresAt
        || !scope || scope.session._id !== session._id || scope.content.revision !== args.expectedContentRevision
        || scope.opportunity.purpose.kind !== 'independent_application' || scope.opportunity.assessmentPins.kind !== 'session_application'
        || await measurementScopeReason(ctx, userId, scope.opportunity) || !await canvasPilotAllowed(ctx, userId, scope)
        || !await isLearnV2ContentEvidenceReady(ctx, userId, scope.content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid)
        || !(await replayAdaptiveActivityPlan(storedPlan(scope.activity))).ok) return canvasUnavailable('session_unavailable')
      if (phaseDCanvasEnabled && !await isAdmittedSessionContinuationValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: plan,
        studyPlanRevision: revision,
        studySession: session,
        sessionContent: scope.content,
        expectedContentId: scope.content._id,
        expectedContentRevision: args.expectedContentRevision,
        allowCompleted: true,
      })) return canvasUnavailable('session_unavailable')
      const saved = JSON.parse(prior.resultReference) as { threadId: string, activityId: string }
      if (saved.threadId !== scope.thread._id || saved.activityId !== scope.activity.activityId) return canvasUnavailable('receipt_conflict')
      const cold = session.canvasColdCheckId ? await ctx.db.get(session.canvasColdCheckId) : null
      if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold'
        || !cold.submissionId || !cold.deliveryGrantId
        || ['cancelled', 'abandoned', 'invalid'].includes(cold.phase)
        || cold.evidenceStatus !== 'available' || cold.invalidatedAt !== undefined
        || (HAS_APPROVED_LEARN_TEACHING_EPOCHS && !isLegacyTeachingAllowed([cold.teachingExecutionRef], { surface: 'canvas' }))) return canvasUnavailable('session_unavailable')
      if (pilotTeaching !== hasStoredPilotScope(cold) || hasStoredPilotScope(scope.opportunity) !== hasStoredPilotScope(cold)) return canvasUnavailable('pins_mismatch')
      const coldResponse = await ctx.db.get(cold.submissionId)
      if (HAS_APPROVED_LEARN_TEACHING_EPOCHS && coldResponse && !isLegacyTeachingAllowed([coldResponse.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('session_unavailable')
      const coldResponseRequired = pilotTeaching || hasStoredPilotScope(cold) || cold.phase === 'reconciliation_required' || !cold.authoritativeAttemptId
      if (coldResponse
        ? coldResponse.userId !== userId || coldResponse.scopeKind !== 'v2'
          || !('assessmentOpportunityId' in coldResponse) || coldResponse.assessmentOpportunityId !== cold._id
          || coldResponse.deliveryGrantId !== cold.deliveryGrantId
          || coldResponse.evidenceStatus !== 'available' || coldResponse.invalidatedAt !== undefined
        : coldResponseRequired) return canvasUnavailable('evidence_unavailable')
      const coldGrant = await ctx.db.get(cold.deliveryGrantId)
      if (!coldGrant || coldGrant.userId !== userId || coldGrant.assessmentOpportunityId !== cold._id
        || !['granted', 'acknowledged'].includes(coldGrant.status)
        || (HAS_APPROVED_LEARN_TEACHING_EPOCHS && !isLegacyTeachingAllowed([coldGrant.teachingExecutionRef], { surface: 'canvas' }))) return canvasUnavailable('disclosure_unknown')
      if (pilotTeaching || hasStoredPilotScope(cold) || cold.phase === 'reconciliation_required') {
        const reason = await postSealApplicationAdmissionForOwner(ctx, userId, cold._id, scope.content._id,
          { replay: true, applicationOpportunityId: scope.opportunity._id })
        if (reason) return canvasUnavailable(reason)
      } else {
        const openCheck = await relevantOpenLearnCheck(ctx, userId, cold, scope.opportunity._id, true)
        if (openCheck !== 'no') return canvasUnavailable(openCheck === 'yes' ? 'test_open' : 'disclosure_unknown')
      }
      return { kind: 'attached' as const, threadId: scope.thread._id, activityId: scope.activity.activityId, replayed: true }
    }
    if (session.status !== 'ready' || session.revision !== args.expectedSessionRevision || session.assessmentPurpose || session.assessmentOpportunityId) return canvasUnavailable('session_unavailable')
    const now = Date.now()
    const timezone = session.timezone ?? revision.timezone ?? 'UTC'
    if (session.scheduledStartAt > now && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(now, timezone)
      || session.scheduledEndAt !== undefined && session.scheduledEndAt < now) return canvasUnavailable('outside_window')
    const content = await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
    if (content && !isLegacyTeachingAllowed([content.teachingExecutionRef], { surface: 'canvas' })) return canvasUnavailable('unavailable')
    if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, content)) return canvasUnavailable('unavailable')
    if (!content || content.status !== 'published' || content.revision !== args.expectedContentRevision || content.assessmentPurpose || content.assessmentOpportunityId
      || content.studyPlanRevisionId !== revision._id || content.blueprintRevisionId !== blueprint._id || content.objectiveId !== objective._id
      || !content.inputDigest || !content.generatorVersion || !await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid)) return canvasUnavailable('evidence_unavailable')
    const protocol = getFrozenLearnMeasurementProtocol()
    if (!protocol) return canvasUnavailable('protocol_not_frozen')
    const assignmentKey = await privacyDigest(['learn-v2.measurement-episode.v1', await masteryScopeKey(userId, blueprint._id, objective._id), protocol.epoch])
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_assignmentKey', q =>
      q.eq('userId', userId).eq('assignmentKey', assignmentKey)).unique()
    if (assignment?.status !== 'admitted' || assignment.flow !== 'v2_canvas') return canvasUnavailable('flow_mismatch')
    const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
    const checkContent = cold?.contextPins.kind === 'session' ? await ctx.db.get(cold.contextPins.sessionContentId) : null
    if (!cold || cold.purpose.kind !== 'measurement_cold' || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas
      || cold.contextPins.studySessionId === session._id || !checkContent
      || (HAS_APPROVED_LEARN_TEACHING_EPOCHS && !isLegacyTeachingAllowed([cold.teachingExecutionRef, checkContent.teachingExecutionRef], { surface: 'canvas' }))
      || !await canvasInstructionMatches(ctx, userId, cold, checkContent, session, content)) return canvasUnavailable('pins_mismatch')
    let admittedCanvasEvaluation: Extract<SessionAdmissionEvaluation, { status: 'ready' }> | null = null
    if (phaseDCanvasEnabled) {
      const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
        flow: 'canvas',
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: plan,
        studyPlanRevision: revision,
        studySession: session,
        primaryObjective: objective,
        sessionContent: content,
        expectedTeachingExecutionRef: session.teachingExecutionRef,
        now,
      })
      if (admission.status === 'blocked') return canvasAdmissionBlocked(admission.block)
      admittedCanvasEvaluation = admission
    }
    if (cold.contextPins.studyPlanRevisionId === session.studyPlanRevisionId && cold.phase !== 'reconciliation_required' && !pilotTeaching) {
      const teaching = await readPostSealTeachingForOwner(ctx, userId, cold._id)
      if (teaching.status !== 'available') return canvasUnavailable(teaching.reasonCode)
    } else {
      const reason = await postSealApplicationAdmissionForOwner(ctx, userId, cold._id, content._id)
      if (reason) return canvasUnavailable(reason)
    }
    if (['cancelled', 'abandoned', 'invalid'].includes(cold.phase)) return canvasUnavailable('disclosure_unknown')
    let admittedSnapshotId: Id<'learnReadinessSnapshots'> | undefined
    if (admittedCanvasEvaluation) {
      const persisted = await persistAdmittedSessionFacts(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlanId: plan._id,
        studyPlanRevisionId: revision._id,
        studySession: session,
        sessionContent: content,
        graphDigest: admittedCanvasEvaluation.graphDigest,
        observedAncestors: admittedCanvasEvaluation.observedAncestors,
        sourceSnapshotIds: admittedCanvasEvaluation.sourceSnapshotIds,
        ...(session.teachingExecutionRef ? { teachingEpochPin: session.teachingExecutionRef } : {}),
        now,
      })
      admittedSnapshotId = persisted.snapshotId
    }
    await patchLearnSession(ctx, session._id, { status: 'in_progress', revision: session.revision + 1,
      startedSessionContentId: content._id, startedSessionContentRevision: content.revision, canvasColdCheckId: cold._id,
      ...(admittedSnapshotId ? { readinessSnapshotId: admittedSnapshotId } : {}) })
    const applicationId = await bindSessionApplication(ctx, userId, (await getLearnSession(ctx, session._id))!, content, 'canvas')
    if (!applicationId) throw new Error('Learn Canvas application unavailable')
    const attached = await attachAssessmentCanvas(ctx, { studySessionId: session._id, expectedSessionRevision: session.revision + 1,
      idempotencyKey: (await privacyDigest(['learn-v2.canvas-start-attachment.v1', prepared.idempotencyKeyHash])).slice(7) })
    if (attached.kind !== 'attached') throw new Error(`Learn Canvas continuation unavailable: ${attached.kind === 'not_admitted' ? attached.reasonCode : attached.code}`)
    const thread = (await ctx.db.get(attached.threadId))!
    await recordLearnMeasurementInstructionForOwner(ctx, userId, { assignmentId: assignment._id, studySessionId: session._id,
      flow: 'v2_canvas', canvasActivityId: thread.currentActivityId!, projectionDigest: await privacyDigest([content._id, content.revision, content.inputDigest]),
      deliveryReceiptHash: await privacyDigest(['learn-v2.canvas-instruction.v1', assignment._id, session._id, content._id, content.revision, content.inputDigest]) })
    await ctx.db.insert('learnActivityCommandReceipts', { userId, threadId: attached.threadId, idempotencyKeyHash: prepared.idempotencyKeyHash,
      requestFingerprint: prepared.requestFingerprint, commandName: 'startCanvasSession', targetRevision: args.expectedSessionRevision,
      resultKind: 'ok', resultReference: boundedAdaptiveCommandReference({ threadId: attached.threadId, activityId: attached.activityId }), errorReference: null,
      createdAt: now, resultExpiresAt: now + RECEIPT_TTL_MS, redactionStatus: 'pending' })
    return { kind: 'attached' as const, threadId: attached.threadId, activityId: attached.activityId, replayed: false }
  },
}, canvasReadLimit)
const startCanvasResult = v.union(canvasNotAdmitted,
  v.object({ kind: v.literal('attached'), threadId: v.id('learningThreads'), activityId: v.string(), replayed: v.boolean() }),
  canvasAdmissionBlockedValidator)
export const startCanvasWithinBudget = pilotInternalMutation({ ...startCanvas.internal, returns: startCanvasResult })
export const startCanvasSession = pilotMutation({ ...startCanvas.public, returns: startCanvasResult })

const canvasDuePhases = ['ready', 'test_open'] as const
const CANVAS_DUE_CURSOR_VERSION = 'learn-v2.canvas-due-cursor.v1' as const
const CANVAS_DUE_CURSOR_TTL_MS = 3_600_000
const CANVAS_DUE_PAGE_LIMIT = 32
type CanvasDuePosition = { openAt: number, reference: string }
type CanvasDueProgress = { startedAt: number, position: CanvasDuePosition | null }

function timingSafeEqualString(left: string, right: string) {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index++) diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return diff === 0
}

function compareCanvasDuePosition(left: CanvasDuePosition, right: CanvasDuePosition) {
  if (left.openAt !== right.openAt) return left.openAt < right.openAt ? -1 : 1
  return left.reference === right.reference ? 0 : left.reference < right.reference ? -1 : 1
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactRecordKeys(record: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(record)
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(record, key))
}

async function canvasDueCursorOwner(userId: string) {
  return await privacyDigest(['learn-v2.canvas-due-cursor-owner.v1', userId])
}

async function canvasDueCursorTag(secret: string, userId: string, progress: CanvasDueProgress) {
  const payload = [CANVAS_DUE_CURSOR_VERSION, userId, progress.startedAt, progress.position]
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(canonicalPrivacyJson(payload)))
  return `hmac-sha256:${Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('')}`
}

async function writeCanvasDueCursor(userId: string, progress: CanvasDueProgress) {
  const secret = messageSigningSecret()
  if (!secret) return undefined
  return JSON.stringify({
    version: CANVAS_DUE_CURSOR_VERSION,
    owner: await canvasDueCursorOwner(userId),
    startedAt: progress.startedAt,
    position: progress.position,
    tag: await canvasDueCursorTag(secret, userId, progress),
  })
}

async function readCanvasDueCursor(userId: string, cursor: string | undefined, now: number): Promise<CanvasDueProgress> {
  if (cursor === undefined) return { startedAt: now, position: null }
  const secret = messageSigningSecret()
  if (!secret || cursor.length > 2048) throw new Error('Invalid Canvas due continuation')
  let parsed: unknown
  try { parsed = JSON.parse(cursor) }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Invalid Canvas due continuation', { cause: error })
  }
  if (!isPlainRecord(parsed) || !hasExactRecordKeys(parsed, ['version', 'owner', 'startedAt', 'position', 'tag'])
    || parsed.version !== CANVAS_DUE_CURSOR_VERSION
    || typeof parsed.owner !== 'string'
    || typeof parsed.startedAt !== 'number' || !Number.isSafeInteger(parsed.startedAt)
    || parsed.startedAt < 0 || parsed.startedAt > now || now - parsed.startedAt > CANVAS_DUE_CURSOR_TTL_MS
    || typeof parsed.tag !== 'string') throw new Error('Invalid Canvas due continuation')
  let position: CanvasDuePosition | null = null
  if (parsed.position !== null) {
    if (!isPlainRecord(parsed.position) || !hasExactRecordKeys(parsed.position, ['openAt', 'reference'])
      || typeof parsed.position.openAt !== 'number' || !Number.isFinite(parsed.position.openAt) || parsed.position.openAt < 0
      || typeof parsed.position.reference !== 'string' || !parsed.position.reference.length || parsed.position.reference.length > 256)
      throw new Error('Invalid Canvas due continuation')
    position = { openAt: parsed.position.openAt, reference: parsed.position.reference }
  }
  const expectedOwner = await canvasDueCursorOwner(userId)
  const expectedTag = await canvasDueCursorTag(secret, userId, { startedAt: parsed.startedAt, position })
  if (!timingSafeEqualString(parsed.owner, expectedOwner) || !timingSafeEqualString(parsed.tag, expectedTag))
    throw new Error('Invalid Canvas due continuation')
  return { startedAt: parsed.startedAt, position }
}

function openCanvasDueStream(
  ctx: QueryCtx, userId: string, phase: typeof canvasDuePhases[number], position: CanvasDuePosition | null, now: number,
) {
  const queries: Array<() => AsyncIterable<Doc<'learnAssessmentOpportunities'>>> = []
  if (position === null) {
    queries.push(() => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_owner_pilot_cancelled_phase_openAt_delayedCheckId', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('pilotLearnerCancelledAt', undefined).eq('phase', phase).lte('openAt', now)))
  } else {
    if (position.openAt <= now) {
      queries.push(() => ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_owner_pilot_cancelled_phase_openAt_delayedCheckId', q =>
          q.eq('userId', userId).eq('pilotScoped', undefined).eq('pilotLearnerCancelledAt', undefined).eq('phase', phase).eq('openAt', position.openAt).gt('delayedCheckId', position.reference)))
    }
    if (position.openAt < now) {
      queries.push(() => ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_owner_pilot_cancelled_phase_openAt_delayedCheckId', q =>
          q.eq('userId', userId).eq('pilotScoped', undefined).eq('pilotLearnerCancelledAt', undefined).eq('phase', phase).gt('openAt', position.openAt).lte('openAt', now)))
    }
  }
  let queryIndex = 0
  let iterator: AsyncIterator<Doc<'learnAssessmentOpportunities'>> | null = null
  let current: Doc<'learnAssessmentOpportunities'> | null | undefined
  return {
    async peek() {
      if (current !== undefined) return current
      while (queryIndex < queries.length) {
        if (!iterator) iterator = queries[queryIndex]!()[Symbol.asyncIterator]()
        if (!await hasTodayReadRoom(ctx, 1)) throwLearnReadBudgetExceeded()
        const next = await iterator.next()
        if (!next.done) {
          current = next.value
          return current
        }
        await iterator.return?.()
        iterator = null
        queryIndex++
      }
      current = null
      return null
    },
    consume() {
      current = undefined
    },
    async close() {
      await iterator?.return?.()
      iterator = null
    },
  }
}

const canvasDueChecksResult = v.object({ status: v.union(v.literal('available'), v.literal('disabled'), v.literal('unavailable')),
  reasonCode: v.union(v.string(), v.null()), continueCursor: v.optional(v.string()),
  checks: v.array(v.object({ assessmentOpportunityId: v.id('learnAssessmentOpportunities'), studySessionId: v.id('studySessions'),
    sessionRevision: v.number(), contentRevision: v.number(), horizonDays: v.union(v.literal(7), v.literal(30)), dueAt: v.number(), closeAt: v.number() })) })

export const listDueChecks = query({
  args: { cursor: v.optional(v.string()) }, returns: canvasDueChecksResult,
  handler: async (ctx, args): Promise<Infer<typeof canvasDueChecksResult>> => await withLearnReadBudget(ctx, async ctx => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return { status: 'disabled' as const, reasonCode: 'disabled', checks: [] }
    const now = Date.now()
    const checks: Array<{ assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, studySessionId: Id<'studySessions'>,
      sessionRevision: number, contentRevision: number, horizonDays: 7 | 30, dueAt: number, closeAt: number }> = []
    const order = () => checks.sort((a, b) => a.dueAt - b.dueAt || String(a.assessmentOpportunityId).localeCompare(String(b.assessmentOpportunityId)))
    let progress = await readCanvasDueCursor(userId, args.cursor, now)
    const unavailable = async (reasonCode: string, partial = false) => {
      const continueCursor = partial ? await writeCanvasDueCursor(userId, progress) : undefined
      return { status: 'unavailable' as const, reasonCode, checks: order(),
        ...(continueCursor !== undefined ? { continueCursor } : {}) }
    }
    let blocker: string | undefined
    const project = async (row: Doc<'learnAssessmentOpportunities'>) => {
      if (hasStoredPilotScope(row) || !isLegacyTeachingAllowed([row.teachingExecutionRef], { surface: 'canvas' }) || row.pilotLearnerCancelledAt !== undefined
        || row.purpose.kind !== 'measurement_delayed' || row.submissionId || !Number.isFinite(row.openAt) || now < row.openAt || now >= row.closeAt
        || row.contextPins.kind !== 'session' || !row.contextPins.canvas) return
      let withheld = false
      const scope = await canvasAssessmentScope(ctx, userId, row.contextPins.canvas.threadId, true, undefined, () => { withheld = true })
      if (withheld) return
      if (!scope || scope.opportunity._id !== row._id || row.dueAt === undefined || !Number.isFinite(row.dueAt)) return 'pins_mismatch'
      const work = await resolveStoredMeasurementWork(ctx, { userId, assessment: row, session: scope.session, canvas: scope })
      if (work?.phase === 'paused' || isLearnCanvasAssessmentPaused(scope.thread, row)) return
      if (!work || !await canvasPilotAllowed(ctx, userId, scope)) return 'canvas_not_admitted'
      const state = await readLearnAssessmentStateForOwner(ctx, userId, row._id, 'canvas')
      if (state.status !== 'available') return state.status === 'disabled' ? 'disabled' : state.reasonCodes[0] ?? 'assessment_unavailable'
      checks.push({ assessmentOpportunityId: row._id, studySessionId: scope.session._id, sessionRevision: scope.session.revision,
        contentRevision: scope.content.revision, horizonDays: row.purpose.horizonDays, dueAt: row.dueAt, closeAt: row.closeAt })
    }
    const streams = canvasDuePhases.map(phase => openCanvasDueStream(ctx, userId, phase, progress.position, now))
    try {
      let visited = 0
      for (;;) {
        const readyHead = await streams[0]!.peek()
        if (readyHead && (visited === CANVAS_DUE_PAGE_LIMIT || checks.length === CANVAS_DUE_PAGE_LIMIT))
          return await unavailable('discovery_limit', true)
        const openHead = await streams[1]!.peek()
        if (openHead && (visited === CANVAS_DUE_PAGE_LIMIT || checks.length === CANVAS_DUE_PAGE_LIMIT))
          return await unavailable('discovery_limit', true)
        const pick = !readyHead ? (openHead ? 1 : -1)
          : !openHead ? 0
            : compareCanvasDuePosition({ openAt: readyHead.openAt, reference: readyHead.delayedCheckId },
              { openAt: openHead.openAt, reference: openHead.delayedCheckId }) <= 0 ? 0 : 1
        if (pick === -1) break
        const row = pick === 0 ? readyHead! : openHead!
        streams[pick]!.consume()
        const reason = await project(row)
        if (reason === TODAY_PLAYABILITY_READ_LIMIT) return await unavailable(reason, true)
        blocker ??= reason
        if (Number.isFinite(row.openAt) && row.openAt >= 0 && row.delayedCheckId.length > 0 && row.delayedCheckId.length <= 256) {
          progress = { ...progress, position: { openAt: row.openAt, reference: row.delayedCheckId } }
        }
        visited++
      }
      if (hasObservedPilotCanvasChecks(ctx, userId)) {
        const now = Date.now()
        const scoped = measurementReadContext(ctx, userId)
        for (const phase of ['ready', 'test_open'] as const) {
          const rows = await scoped.db.query('learnAssessmentOpportunities').withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q =>
            q.eq('userId', userId).eq('pilotScoped', true).eq('contextPins.canvas.planVersion', ADAPTIVE_ACTIVITY_PLAN_VERSION)
              .eq('purpose.kind', 'measurement_delayed').eq('phase', phase).gt('closeAt', now)).take(8)
          for (const row of rows) {
            if (row.purpose.kind !== 'measurement_delayed' || row.submissionId || now < row.openAt
              || row.contextPins.kind !== 'session' || !row.contextPins.canvas) continue
            if ((await readCanvasCheckPointerForOwner(scoped, userId, row))?.state !== 'ready') continue
            checks.push({ assessmentOpportunityId: row._id, studySessionId: row.contextPins.studySessionId, sessionRevision: row.contextPins.sessionRevision,
              contentRevision: row.contextPins.contentRevision, horizonDays: row.purpose.horizonDays, dueAt: row.purpose.clock.dueAt, closeAt: row.closeAt })
          }
        }
      }
    } catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      return await unavailable(TODAY_PLAYABILITY_READ_LIMIT, true)
    } finally {
      await Promise.all(streams.map(stream => stream.close()))
    }
    return !checks.length && blocker ? await unavailable(blocker) : { status: 'available' as const, reasonCode: null, checks: order() }
  }, { status: 'unavailable' as const, reasonCode: TODAY_PLAYABILITY_READ_LIMIT, checks: [] }),
})

function assessmentContentBound(session: Doc<'studySessions'>, content: Doc<'sessionContent'>, opportunity: Doc<'learnAssessmentOpportunities'>) {
  if (content.assessmentOpportunityId !== undefined) return content.assessmentOpportunityId === opportunity._id
  const pins = opportunity.contextPins
  const boundWithoutContentOpportunityId = session.canvasColdCheckId !== undefined
    || (isPhaseDProgressionEnabled('canvas') && isProspectivePhaseDSession(session, content))
  return boundWithoutContentOpportunityId && content.assessmentPurpose === undefined && opportunity.purpose.kind === 'independent_application'
    && opportunity.assessmentPins.kind === 'session_application' && pins.kind === 'session'
    && pins.studySessionId === content.studySessionId && pins.sessionContentId === content._id
    && pins.contentRevision === content.revision && pins.contentInputDigest === content.inputDigest && pins.generatorVersion === content.generatorVersion
}

async function isCompletedPhaseDCanvasSessionValid(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlan: Doc<'studyPlans'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    sessionContent: Doc<'sessionContent'>
    preverified?: {
      liveFolder?: boolean
      planAuthority?: boolean
      contentEvidenceReady?: boolean
    }
  },
): Promise<boolean> {
  const {
    learningVoid,
    blueprintRevision,
    studyPlan,
    studyPlanRevision,
    studySession,
    sessionContent,
    preverified,
  } = args
  if (studySession.status !== 'completed') return false
  if (learningVoid.userId !== userId || learningVoid.status === 'archived' || learningVoid.status === 'failed') return false
  if (hasStoredPilotScope(learningVoid) && await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)) return false
  if (!preverified?.liveFolder && !await getLiveFolder(ctx, userId, learningVoid.folderId)) return false
  if (
    blueprintRevision.userId !== userId
    || blueprintRevision.learningVoidId !== learningVoid._id
    || blueprintRevision.status !== 'accepted'
    || learningVoid.activeBlueprintRevisionId !== blueprintRevision._id
    || studyPlan.userId !== userId
    || studyPlan.learningVoidId !== learningVoid._id
    || studyPlanRevision.userId !== userId
    || studyPlanRevision.learningVoidId !== learningVoid._id
    || studyPlanRevision.studyPlanId !== studyPlan._id
    || studyPlanRevision.blueprintRevisionId !== blueprintRevision._id
    || studyPlanRevision.blueprintRecordRevision !== blueprintRevision.recordRevision
    || !isLegacyTeachingAllowed([studyPlan.teachingExecutionRef, studyPlanRevision.teachingExecutionRef], { surface: 'canvas' })
  ) {
    return false
  }
  if (!preverified?.planAuthority && !await readLearnSessionPlanAuthority(ctx, userId, studySession, studyPlanRevision, studyPlan)) {
    return false
  }
  if (
    sessionContent.userId !== userId
    || sessionContent.status !== 'published'
    || sessionContent.studySessionId !== studySession._id
    || sessionContent.studyPlanRevisionId !== studyPlanRevision._id
    || sessionContent.blueprintRevisionId !== blueprintRevision._id
    || sessionContent.objectiveId !== studySession.primaryObjectiveId
    || studySession.startedSessionContentId !== sessionContent._id
    || studySession.startedSessionContentRevision !== sessionContent.revision
  ) {
    return false
  }
  if (
    isProspectivePhaseDSession(studySession, sessionContent)
    && (
      sessionContent.contentVersion !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      || (sessionContent.teachingAvailability !== undefined && sessionContent.teachingAvailability !== 't0_backed')
    )
  ) {
    return false
  }
  if (
    !preverified?.contentEvidenceReady
    && !await isLearnV2ContentEvidenceReady(ctx, userId, sessionContent, learningVoid._id, undefined, true, undefined, false, undefined, learningVoid)
  ) {
    return false
  }
  return true
}

async function verifyPhaseDCanvasOpportunityAuthority(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  args: {
    session: Doc<'studySessions'>
    content: Doc<'sessionContent'>
    opportunity: Doc<'learnAssessmentOpportunities'>
    studyPlan: Doc<'studyPlans'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    phaseDTeaching: PhaseDCanvasTeachingProjection
  },
): Promise<boolean> {
  const {
    session,
    content,
    opportunity,
    studyPlan,
    studyPlanRevision,
    learningVoid,
    blueprint,
    objective,
    phaseDTeaching,
  } = args
  if (
    opportunity.purpose.kind !== 'independent_application'
    || opportunity.assessmentPins.kind !== 'session_application'
    || opportunity.contextPins.kind !== 'session'
    || !opportunity.contextPins.canvas
    || opportunity.contextPins.studyPlanId !== studyPlan._id
    || opportunity.contextPins.studyPlanRevisionId !== studyPlanRevision._id
    || opportunity.contextPins.planRevision !== studyPlanRevision.revision
    || opportunity.pilotLearnerCancelledAt !== undefined
    || opportunity.evidenceStatus !== 'available'
    || opportunity.invalidatedAt !== undefined
    || opportunity.deliveryGrantId === undefined
    || opportunity.blueprintRecordRevision !== blueprint.recordRevision
    || opportunity.depth !== (objective.depth ?? 'working')
    || !sameStoredTeachingRef(session.teachingExecutionRef, opportunity.teachingExecutionRef)
    || hasStoredPilotScope(opportunity) !== hasStoredPilotScope(learningVoid)
  ) {
    return false
  }
  if (hasStoredPilotScope(opportunity)) {
    const proofs = await readPilotSessionProofs(ctx, userId, content)
    if (proofs === 'incomplete' || !proofs) return false
  }
  const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, session, studyPlanRevision, studyPlan)
  if (!planAuthority || opportunity.contextPins.planRecordRevision !== planAuthority.recordRevision) {
    return false
  }
  if (
    !objective.assessmentContract
    || typeof objective.assessmentContract !== 'object'
    || objective.assessmentContract.version !== opportunity.assessmentContractVersion
    || opportunity.assessmentPins.rubricVersion !== objective.assessmentContract.version
    || await privacyDigest(objective.assessmentContract) !== opportunity.assessmentContractDigest
  ) {
    return false
  }
  let rubric: unknown
  try {
    rubric = JSON.parse(content.assessmentRubricSnapshot ?? '')
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return false
  }
  if (!rubric || await privacyDigest(rubric) !== opportunity.assessmentPins.rubricDigest) {
    return false
  }
  const verifiedEvidenceSources = await readLearnV2ContentEvidenceSources(
    ctx,
    userId,
    content,
    learningVoid._id,
    opportunity.assessmentPins.supportManifestDigest,
    true,
    undefined,
    false,
    undefined,
    learningVoid,
  )
  if (!verifiedEvidenceSources) {
    return false
  }
  const expectedCasePilotSpaceId = hasStoredPilotScope(opportunity) ? learningVoid._id : undefined
  const caseRow = await ctx.db.get(opportunity.assessmentPins.caseId)
  if (
    !caseRow
    || caseRow.userId !== userId
    || caseRow.usageClass !== 'instructional'
    || caseRow.reservedAt !== undefined
    || Boolean(caseRow.pilotSpaceId) !== hasStoredPilotScope(opportunity)
    || caseRow.pilotSpaceId !== expectedCasePilotSpaceId
  ) {
    return false
  }
  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(17)
  const prompts = blocks.filter(block =>
    (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && Boolean(block.content),
  )
  const promptBlock = prompts.length === 1 ? prompts[0]! : null
  if (
    blocks.length > 16
    || !promptBlock
    || !promptBlock.content?.trim()
    || await privacyDigest(promptBlock.content) !== opportunity.assessmentPins.promptDigest
  ) {
    return false
  }
  if (detectPrivateRubricEcho({
    rubrics: [rubric, objective.assessmentContract],
    texts: [{ label: `assessment:${promptBlock.kind}`, text: promptBlock.content }],
  }).leaked) {
    return false
  }
  if (promptBlock.richBodyJson !== undefined) {
    let parsedRichBody: unknown
    try {
      parsedRichBody = JSON.parse(promptBlock.richBodyJson)
    }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return false
    }
    if (!validateLearnRichContent(parsedRichBody).ok) {
      return false
    }
  }
  const grant = await ctx.db.get(opportunity.deliveryGrantId)
  if (
    !grant
    || grant.userId !== userId
    || grant.assessmentOpportunityId !== opportunity._id
    || grant.learningVoidId !== opportunity.learningVoidId
    || grant.blueprintRevisionId !== opportunity.blueprintRevisionId
    || grant.objectiveId !== opportunity.objectiveId
    || grant.studySessionId !== session._id
    || grant.threadId !== opportunity.contextPins.canvas.threadId
    || grant.activityId !== opportunity.contextPins.canvas.activityId
    || grant.caseId !== opportunity.assessmentPins.caseId
    || grant.itemId !== undefined
    || grant.projectionDigest !== opportunity.assessmentPins.promptDigest
    || grant.purpose !== 'practice'
    || !['granted', 'acknowledged'].includes(grant.status)
    || grant.policyVersion !== LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION
    || grant.provenanceVersion !== 'learn-v2.assessment-delivery.canvas.v1'
    || !isLegacyTeachingAllowed([grant.teachingExecutionRef], { surface: 'canvas' })
    || !sameStoredTeachingRef(session.teachingExecutionRef, grant.teachingExecutionRef)
    || hasStoredPilotScope(grant) !== hasStoredPilotScope(opportunity)
  ) {
    return false
  }
  if (opportunity.phase === 'test_open') {
    const now = Date.now()
    return opportunity.submissionId === undefined
      && opportunity.authoritativeAttemptId === undefined
      && !session.formativeStageState?.sealed
      && !phaseDTeaching.formativeStage.applicationSealed
      && phaseDTeaching.applicationSubmissionId === null
      && session.status === 'in_progress'
      && session.revision === opportunity.contextPins.sessionRevision
      && opportunity.operationalEligibility === 'eligible'
      && now >= opportunity.openAt
      && now < opportunity.closeAt
  }
  const isScoredPhase = opportunity.phase === 'scored_pass' || opportunity.phase === 'scored_fail'
  const isNonScoredSealedPhase = opportunity.phase === 'submitted_sealed'
    || opportunity.phase === 'scoring_pending'
    || opportunity.phase === 'retryable_failure'
    || opportunity.phase === 'reconciliation_required'
  if (
    (!isScoredPhase && !isNonScoredSealedPhase)
    || opportunity.submissionId === undefined
  ) {
    return false
  }
  if (isNonScoredSealedPhase && opportunity.authoritativeAttemptId !== undefined) {
    return false
  }
  const submission = await ctx.db.get(opportunity.submissionId)
  if (
    !submission
    || submission.userId !== userId
    || submission.scopeKind !== 'v2'
    || !('assessmentOpportunityId' in submission)
    || submission.assessmentOpportunityId !== opportunity._id
    || submission.deliveryGrantId !== opportunity.deliveryGrantId
    || submission.learningVoidId !== opportunity.learningVoidId
    || submission.blueprintRevisionId !== opportunity.blueprintRevisionId
    || submission.objectiveId !== opportunity.objectiveId
    || submission.blueprintRecordRevision !== opportunity.blueprintRecordRevision
    || submission.flow !== 'canvas'
    || submission.evidenceStatus !== 'available'
    || submission.invalidatedAt !== undefined
    || submission.contextPins.kind !== 'session'
    || submission.contextPins.studySessionId !== session._id
    || submission.contextPins.sessionContentId !== content._id
    || submission.contextPins.contentRevision !== content.revision
    || canonicalPrivacyJson(submission.assessmentPins) !== canonicalPrivacyJson(opportunity.assessmentPins)
    || canonicalPrivacyJson(submission.scoringBinding) !== canonicalPrivacyJson(opportunity.scoringBinding)
    || !isLegacyTeachingAllowed([submission.teachingExecutionRef], { surface: 'canvas' })
    || !sameStoredTeachingRef(session.teachingExecutionRef, submission.teachingExecutionRef)
    || hasStoredPilotScope(submission) !== hasStoredPilotScope(opportunity)
  ) {
    return false
  }
  const acceptedSessionRevision = submission.contextPins.sessionRevision
  if (
    canonicalPrivacyJson({ ...opportunity.contextPins, sessionRevision: acceptedSessionRevision })
    !== canonicalPrivacyJson(submission.contextPins)
  ) {
    return false
  }
  const revisionMatches = isNonScoredSealedPhase
    ? session.status === 'in_progress'
      && session.revision === acceptedSessionRevision
      && opportunity.contextPins.sessionRevision === acceptedSessionRevision
    : session.status === 'completed'
      ? session.revision === acceptedSessionRevision + 1
        && (opportunity.contextPins.sessionRevision === acceptedSessionRevision
          || opportunity.contextPins.sessionRevision === session.revision)
      : session.status === 'in_progress'
        && session.revision === acceptedSessionRevision
        && opportunity.contextPins.sessionRevision === acceptedSessionRevision
  if (!revisionMatches) return false
  if (!phaseDTeaching.formativeStage.applicationSealed || phaseDTeaching.applicationSubmissionId !== submission._id) {
    return false
  }
  if (isScoredPhase) {
    if (opportunity.authoritativeAttemptId === undefined || opportunity.scoringJobId === undefined) return false
    const attempt = await ctx.db.get(opportunity.authoritativeAttemptId)
    if (
      !attempt
      || attempt.userId !== userId
      || attempt.kind !== 'independent_application'
      || attempt.submissionId !== submission._id
      || attempt.assessmentOpportunityId !== opportunity._id
      || attempt.studySessionId !== session._id
      || attempt.sessionContentId !== content._id
      || attempt.studyPlanRevisionId !== opportunity.contextPins.studyPlanRevisionId
      || attempt.blueprintRevisionId !== opportunity.blueprintRevisionId
      || attempt.objectiveId !== opportunity.objectiveId
      || attempt.scoringExecutionId === undefined
      || attempt.acceptedAt !== submission.acceptedAt
      || typeof attempt.scoreCommittedAt !== 'number'
      || !Number.isFinite(attempt.scoreCommittedAt)
      || attempt.scoreCommittedAt < submission.acceptedAt
      || attempt.scoreCommittedAt > Date.now()
      || typeof attempt.serverScorePercent !== 'number'
      || !Number.isFinite(attempt.serverScorePercent)
      || attempt.serverScorePercent < 0
      || attempt.serverScorePercent > 100
      || (attempt.serverScorePercent >= 80 && attempt.allEssentialCriteriaMet !== false) !== (opportunity.phase === 'scored_pass')
      || canonicalPrivacyJson(attempt.assistanceSnapshot ?? null) !== canonicalPrivacyJson(submission.assistanceSnapshot)
      || canonicalPrivacyJson(attempt.validitySnapshot ?? null) !== canonicalPrivacyJson(submission.validitySnapshot)
      || !isLegacyTeachingAllowed([attempt.teachingExecutionRef], { surface: 'canvas' })
      || !sameStoredTeachingRef(session.teachingExecutionRef, attempt.teachingExecutionRef)
      || hasStoredPilotScope(attempt) !== hasStoredPilotScope(opportunity)
    ) {
      return false
    }
    const [execution, job] = await Promise.all([
      ctx.db.get(attempt.scoringExecutionId),
      ctx.db.get(opportunity.scoringJobId),
    ])
    if (
      !execution
      || !job
      || execution.userId !== userId
      || job.userId !== userId
      || execution.assessmentOpportunityId !== opportunity._id
      || execution.submissionId !== submission._id
      || execution.authoritativeAttemptId !== attempt._id
      || execution.committedAt !== attempt.scoreCommittedAt
      || execution.jobId !== job._id
      || execution.responseDigest !== submission.payloadDigest
      || job.type !== 'sealed_response_scoring'
      || job.status !== 'succeeded'
      || job.assessmentOpportunityId !== opportunity._id
      || job.submissionId !== submission._id
      || job.requestFingerprint !== submission.payloadDigest
      || !isLegacyTeachingAllowed([execution.teachingExecutionRef, job.teachingExecutionRef], { surface: 'canvas' })
      || !sameStoredTeachingRef(session.teachingExecutionRef, execution.teachingExecutionRef)
      || !sameStoredTeachingRef(session.teachingExecutionRef, job.teachingExecutionRef)
      || hasStoredPilotScope(execution) !== hasStoredPilotScope(opportunity)
      || hasStoredPilotScope(job) !== hasStoredPilotScope(opportunity)
    ) {
      return false
    }
  }
  return true
}

async function canvasAssessmentAttachmentScope(ctx: QueryCtx | MutationCtx, userId: string, studySessionId: Id<'studySessions'>) {
  const denied = (reasonCode: string) => ({ ok: false as const, reasonCode })
  const session = await getLearnSession(ctx, studySessionId)
  if (!session || session.userId !== userId || !isLegacyTeachingAllowed([session.teachingExecutionRef], { surface: 'canvas' })) return denied('unavailable')
  const opportunity = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
  if (!opportunity || opportunity.userId !== userId || opportunity.contextPins.kind === 'calibration') return denied('assessment_unavailable')
  let admittedThreadId: Id<'learningThreads'> | undefined
  if (!opportunity.submissionId && await usesTodayAdmission(ctx, opportunity)) {
    const { entry, reason } = await readTodayAdmission(ctx, userId, opportunity)
    if (!entry) return denied(reason ?? 'assessment_unavailable')
    if (entry.surface !== 'canvas' || opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas) return denied('flow_mismatch')
    admittedThreadId = opportunity.contextPins.canvas.threadId
  }
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const content = session.startedSessionContentId ? await ctx.db.get(session.startedSessionContentId)
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  const [learningVoid, blueprint] = await Promise.all([ctx.db.get(opportunity.learningVoidId), ctx.db.get(opportunity.blueprintRevisionId)])
  if ((plan?.userId === userId && !isLegacyTeachingAllowed([plan.teachingExecutionRef], { surface: 'canvas' }))
    || (content?.userId === userId && !isLegacyTeachingAllowed([content.teachingExecutionRef], { surface: 'canvas' }))
    || (learningVoid?.userId === userId && !isLegacyTeachingAllowed([learningVoid.teachingExecutionRef], { surface: 'canvas' }))
    || (blueprint?.userId === userId && !isLegacyTeachingAllowed([blueprint.teachingExecutionRef], { surface: 'canvas' }))) return denied('unavailable')
  if (!plan || !content || !learningVoid || [plan, content, learningVoid].some(row => row.userId !== userId)
    || content.studySessionId !== session._id || content.studyPlanRevisionId !== plan._id
    || content.status !== 'published' || session.primaryObjectiveId !== opportunity.objectiveId
    || !assessmentContentBound(session, content, opportunity) || content.objectiveId !== opportunity.objectiveId
    || content.blueprintRevisionId !== opportunity.blueprintRevisionId || plan.learningVoidId !== opportunity.learningVoidId
    || !content.inputDigest || !content.generatorVersion || !admittedThreadId && await measurementScopeReason(ctx, userId, opportunity)) return denied('pins_mismatch')
  const itemPins = opportunity.assessmentPins.kind === 'measurement' ? learnMeasurementItemPinsSchema.parse(opportunity.assessmentPins.itemPins) : null
  const item = itemPins ? await ctx.db.get(itemPins.itemId) : null
  if (itemPins && (!item || item.userId !== userId || item.responseSpec.kind !== 'bounded_rubric')) return denied('response_format_unavailable')
  if (item && !assessmentPrimitive(item.prompt).ok) return denied('response_format_unavailable')
  const responseSpec = item?.responseSpec.kind === 'bounded_rubric' ? item.responseSpec : null
  const claims = item ? await readMeasurementClaims(ctx, userId, item._id, 32) : []
  const evidenceReferences: Doc<'learningThreadActivities'>['evidenceReferences'] = []
  if (itemPins) {
    const reason = admittedThreadId ? null : await measurementItemReason(ctx, userId, itemPins, opportunity, opportunity.scoringBinding)
    if (reason) return denied(reason)
    if (!claims.length || claims.length > 32) return denied('evidence_unavailable')
  } else {
    if (!await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, undefined, learningVoid)) return denied('evidence_unavailable')
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
    const prompts = blocks.filter(block => block.kind === (opportunity.purpose.kind === 'independent_application' ? 'independent_application' : 'transfer_challenge'))
    if (blocks.length > 16 || prompts.length !== 1 || !assessmentPrimitive(prompts[0]?.content).ok) return denied('response_format_unavailable')
    const canvasAttachmentRubrics: unknown[] = []
    if (content.assessmentRubricSnapshot !== undefined) {
      canvasAttachmentRubrics.push(content.assessmentRubricSnapshot)
    }
    else {
      const fallbackObjective = await ctx.db.get(content.objectiveId ?? opportunity.objectiveId)
      if (fallbackObjective && fallbackObjective.userId === userId && fallbackObjective.assessmentContract !== undefined) {
        canvasAttachmentRubrics.push(fallbackObjective.assessmentContract)
      }
    }
    if (detectPrivateRubricEcho({
      rubrics: canvasAttachmentRubrics,
      texts: [{ label: `assessment:${prompts[0]!.kind}`, text: prompts[0]!.content! }],
    }).leaked) {
      return denied('evidence_unavailable')
    }
    const isPhaseDV2Content = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
    const rawTeachingClaims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(isPhaseDV2Content ? 33 : 17)
    if (!rawTeachingClaims.length || rawTeachingClaims.length > (isPhaseDV2Content ? 32 : 16)) return denied('evidence_unavailable')
    const teachingClaims = isPhaseDV2Content
      ? (() => {
          const t0Claims = rawTeachingClaims.filter(claim => claim.provenanceTier === undefined || claim.provenanceTier === 'T0_accepted_evidence')
          const explanationBlock = blocks.find(block => block.surfaceRole === 'explanation_body' || block.kind === 'explanation')
          const explanationOrderSet = new Set<number>(
            explanationBlock?.claimOrdersJson
              ? (() => {
                  try {
                    const parsed = JSON.parse(explanationBlock.claimOrdersJson)
                    return Array.isArray(parsed) ? parsed.filter((n): n is number => Number.isSafeInteger(n)) : []
                  }
                  catch { return [] }
                })()
              : [],
          )
          const explanationFirst = t0Claims.filter(claim => explanationOrderSet.has(claim.order))
          return (explanationFirst.length > 0 ? explanationFirst : t0Claims).slice(0, 16)
        })()
      : rawTeachingClaims
    if (!teachingClaims.length) return denied('evidence_unavailable')
    for (const claim of teachingClaims) {
      const support = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).first()
      const source = support?.sourceSnapshotId ? await ctx.db.get(support.sourceSnapshotId) : null
      if (!support || !source || source.userId !== userId || !support.verifierVersion) return denied('evidence_unavailable')
      evidenceReferences.push({ claimId: claim._id, supportId: support._id, sourceSnapshotId: source._id,
        sourceSnapshotRevision: source.revision, sourceRecordRevision: source.recordRevision ?? 1, sourceEffectiveStatus: 'user_accepted',
        verifierVersion: support.verifierVersion, integrityState: 'accepted' })
    }
  }
  return { ok: true as const, session, opportunity: { ...opportunity, contextPins: opportunity.contextPins },
    content: { ...content, inputDigest: content.inputDigest, generatorVersion: content.generatorVersion },
    learningVoid, item, responseSpec, claims, evidenceReferences, admittedThreadId }
}

async function attachAssessmentCanvas(ctx: MutationCtx, args: CanvasAttachmentRequest) {
  const access = await requireAdaptiveRootAccess(ctx)
  if (observeRootTeachingAccount(access.owner) === 'invalid') return canvasUnavailable('unavailable')
  const userId = access.userId
  const prepared = await prepareAdaptiveCommand({ userId, commandName: 'attachReadySession', targetId: String(args.studySessionId),
    expectedRevision: args.expectedSessionRevision, idempotencyKey: args.idempotencyKey, payload: { studySessionId: String(args.studySessionId) } })
  const unavailable = (reasonCode: string) => ({ kind: 'not_admitted' as const, reasonCode, observations: 'no_observations' as const })
  const prior = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash)).unique()
  if (prior && !isLegacyTeachingAllowed([prior.teachingExecutionRef], { surface: 'canvas' })) return unavailable('unavailable')
  if (prior && (prior.commandName !== 'attachReadySession' || prior.requestFingerprint !== prepared.requestFingerprint)) throw new Error('Idempotency key was already used for a different request')
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return unavailable('disabled')
  if (!prior && resolveRootTeaching({ operation: 'start_canvas_thread', owner: access.owner, registration: LEGACY_TEACHING_REGISTRATION }).kind !== 'dev') return unavailable('unavailable')
  const attachment = await canvasAssessmentAttachmentScope(ctx, userId, args.studySessionId)
  if (!attachment.ok) return unavailable(attachment.reasonCode)
  const { session, opportunity, content, learningVoid, item, responseSpec, claims, evidenceReferences, admittedThreadId } = attachment
  if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, content)) return unavailable('unavailable')
  const phaseDCanvasEnabled = resolveCallerPhaseDEligibility(access.owner, 'canvas').phaseDEnabled
  let admittedCanvasReady: {
    admission: Extract<SessionAdmissionEvaluation, { status: 'ready' }>
    planRev: Doc<'studyPlanRevisions'>
    stablePlan: Doc<'studyPlans'>
    blueprint: Doc<'learnBlueprintRevisions'>
  } | null = null
  if (
    phaseDCanvasEnabled
    && !isMeasurementOnlyPurpose(opportunity.purpose.kind)
  ) {
    const planRev = await ctx.db.get(session.studyPlanRevisionId)
    const stablePlan = planRev ? await ctx.db.get(planRev.studyPlanId) : null
    const blueprint = planRev?.blueprintRevisionId ? await ctx.db.get(planRev.blueprintRevisionId) : null
    if (!planRev || !stablePlan || !blueprint
      || planRev.userId !== userId || stablePlan.userId !== userId || blueprint.userId !== userId) {
      return unavailable('session_unavailable')
    }
    if (session.status === 'ready') {
      const objective = await ctx.db.get(session.primaryObjectiveId)
      if (!objective || objective.userId !== userId) {
        return unavailable('session_unavailable')
      }
      const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
        flow: 'canvas',
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: planRev,
        studySession: session,
        primaryObjective: objective,
        sessionContent: content,
        expectedTeachingExecutionRef: session.teachingExecutionRef,
      })
      if (admission.status === 'blocked') return canvasAdmissionBlocked(admission.block)
      admittedCanvasReady = { admission, planRev, stablePlan, blueprint }
    }
    else if (session.status === 'in_progress') {
      if (!await isAdmittedSessionContinuationValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: planRev,
        studySession: session,
        sessionContent: content,
      })) {
        return unavailable('evidence_unavailable')
      }
    }
    else {
      return unavailable('session_unavailable')
    }
  }
  const separation = opportunity.assignmentId ? await pilotCheckSeparationStatus(ctx, userId, opportunity) : 'available'
  if (separation === 'incomplete') return unavailable(SEPARATION_VERIFICATION_INCOMPLETE)
  if (separation === 'unavailable' && opportunity.assignmentId) {
    const assignment = await ctx.db.get(opportunity.assignmentId)
    if (assignment?.userId === userId && assignment.status === 'admitted' && assignment.learningVoidId === opportunity.learningVoidId) {
      await closePilotCheckForSeparation(ctx, assignment, opportunity)
    }
    return unavailable('evidence_unavailable')
  }
  const attemptedAt = Date.now()
  if (hasStoredPilotScope(opportunity) && opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas
    && !opportunity.submissionId && ['ready', 'test_open'].includes(opportunity.phase) && attemptedAt >= opportunity.openAt && attemptedAt < opportunity.closeAt) {
    const reason = await measurementCanvasReason(ctx, userId, opportunity, true)
    if (reason) {
      await recordPilotDeliveryDenial(ctx, opportunity)
      return unavailable(reason)
    }
  }
  ctx = await withStoredPilotMembership(ctx, opportunity)
  const linkedThreadId = admittedThreadId ?? (await findCurrentAdaptiveActivityForSessionContent(ctx, userId, content._id))?.thread._id
  if (linkedThreadId) {
    const scope = await canvasAssessmentScope(ctx, userId, linkedThreadId)
    if (!scope) return unavailable('canvas_not_admitted')
    const ungranted = canvasAssessmentUngranted(opportunity)
    if (ungranted) {
      const reason = await canvasAssessmentStartReason(ctx, userId, scope, args.expectedSessionRevision, attachment)
      if (reason) return unavailable(reason)
    } else if (!admittedThreadId) {
      if (!await canvasPilotAllowed(ctx, userId, scope)) return unavailable('canvas_not_admitted')
      if (!await canvasAssessmentReplayAllowed(scope)) return unavailable('disclosure_unknown')
    }
    let granted = false
    if (ungranted) {
      const receipt = await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id,
        expectedRevision: opportunity.revision, idempotencyKey: args.idempotencyKey, flow: 'canvas' })
      if (receipt.status !== 'granted') return unavailable(receipt.status === 'unavailable' ? receipt.reasonCodes[0] ?? 'canvas_not_admitted' : 'disabled')
      granted = true
      const reference = readAdaptiveAssessmentReference(scope.activity)
      if (!reference || opportunity.contextPins.kind !== 'session') throw new Error('Learn Canvas preparation unavailable')
      const plan = await composeAdaptiveActivityPlan({ ...storedPlan(scope.activity), replacesActivityId: undefined, primitiveSequence: [],
        assessmentReference: { ...reference, deliveryGrantId: receipt.deliveryGrantId } })
      await ctx.db.patch(scope.activity._id, { canonicalInputSnapshot: plan.canonicalInputSnapshot, inputDigest: plan.inputDigest, status: 'started', updatedAt: Date.now() })
      let admittedSnapshotId: Id<'learnReadinessSnapshots'> | undefined
      if (admittedCanvasReady && session.status === 'ready') {
        const persisted = await persistAdmittedSessionFacts(ctx, userId, {
          learningVoid,
          blueprintRevision: admittedCanvasReady.blueprint,
          studyPlanId: admittedCanvasReady.stablePlan._id,
          studyPlanRevisionId: admittedCanvasReady.planRev._id,
          studySession: session,
          sessionContent: content,
          graphDigest: admittedCanvasReady.admission.graphDigest,
          observedAncestors: admittedCanvasReady.admission.observedAncestors,
          sourceSnapshotIds: admittedCanvasReady.admission.sourceSnapshotIds,
          ...(session.teachingExecutionRef ? { teachingEpochPin: session.teachingExecutionRef } : {}),
          now: Date.now(),
        })
        admittedSnapshotId = persisted.snapshotId
      }
      await advanceLearnSessionBinding(ctx, session, {
        status: 'in_progress', startedSessionContentId: content._id, startedSessionContentRevision: content.revision,
        ...(admittedSnapshotId ? { readinessSnapshotId: admittedSnapshotId } : {}),
      }, [opportunity])
    }
    const delivery = await readLearnAssessmentForOwner(ctx, userId, opportunity._id, 'canvas')
    if (delivery.status !== 'delivered') {
      if (granted) throw new Error('Learn Canvas delivery authority changed')
      return unavailable('assessment_unavailable')
    }
    if (prior?.resultReference && prior.resultRedactedAt === undefined) {
      const saved = JSON.parse(prior.resultReference) as { threadId: string, activityId: string }
      if (saved.threadId !== scope.thread._id || saved.activityId !== scope.activity.activityId) return unavailable('receipt_conflict')
    }
    if (!prior) await ctx.db.insert('learnActivityCommandReceipts', { userId, threadId: scope.thread._id, idempotencyKeyHash: prepared.idempotencyKeyHash,
      requestFingerprint: prepared.requestFingerprint, commandName: 'attachReadySession', targetRevision: args.expectedSessionRevision,
      resultKind: 'ok', resultReference: boundedAdaptiveCommandReference({ threadId: scope.thread._id, activityId: scope.activity.activityId }), errorReference: null,
      createdAt: Date.now(), resultExpiresAt: Date.now() + RECEIPT_TTL_MS, redactionStatus: 'pending' })
    return { kind: 'attached' as const, threadId: scope.thread._id, activityId: scope.activity.activityId, replayed: !ungranted }
  }
  if (session.revision !== args.expectedSessionRevision || !['ready', 'in_progress'].includes(session.status)
    || opportunity.deliveryGrantId || opportunity.submissionId || opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas) return unavailable('flow_already_bound')
  const candidates = await ctx.db.query('learningThreadActivities').withIndex('by_userId_and_sessionContentId_and_updatedAt', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(1)
  if (candidates.length) return unavailable('canvas_unavailable')
  const pilotVoid = hasStoredPilotScope(opportunity) ? opportunity.learningVoidId : undefined
  const configurationVersion = pilotVoid ? ADAPTIVE_V2_PILOT_MANIFEST.version : process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
  if (!await canvasPilotDecision(ctx, userId, opportunity.scoringBinding, 'learn-adaptive.activity-contract.v1', 'learn-adaptive.evaluation.v1', configurationVersion, pilotVoid)) return unavailable('canvas_not_admitted')
  const now = Date.now()
  const threadId = await ctx.db.insert('learningThreads', { userId, originalNeed: 'Complete the assigned check.', outcome: 'Assigned check',
    outcomeProvenance: 'explicit', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: learningVoid._id,
    sourceScope: { kind: 'none' }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
  const compose = async (deliveryGrantId: Id<'learnAssessmentExposures'> | null) => await composeAdaptiveActivityPlan({
    activityId: `assessment:${String(opportunity._id)}`, threadId: String(threadId), boundaryOrdinal: 1, planRevision: 1,
    activityClass: 'factual', intent: 'master', objectiveId: String(opportunity.objectiveId), purpose: 'Complete the assigned check.', reasonCode: 'assessment_check',
    primitiveSequence: item ? [] : [{ type: 'independent_application', action: 'submit_response', props: { prompt: 'Complete the assigned application.', responseFormat: 'short_text', draftPersistence: false } }],
    ...(item && responseSpec ? { assessmentReference: { version: ADAPTIVE_ASSESSMENT_PLAN_VERSION, assessmentOpportunityId: opportunity._id, deliveryGrantId,
      item: { itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest }, responseSpec,
      claims: claims.map(claim => ({ claimId: claim._id, revision: claim.revision, claimDigest: claim.claimDigest })) } } : {}),
    requiredAction: { kind: 'submit_response', label: 'Submit response' },
    evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
    accessibilityMetadata: { heading: 'Assigned check', instructions: 'Submit your response.', focusTargetTestId: 'learn-primitive-independent-application', liveRegionMode: 'polite' },
    pins: { learningVoidId: String(learningVoid._id), blueprintRevisionId: String(opportunity.blueprintRevisionId), objectiveId: String(opportunity.objectiveId), sessionContentId: String(content._id) },
    evidenceReferences, generationInputs: { sessionContentRevision: content.revision, sessionContentInputDigest: content.inputDigest!, generatorVersion: content.generatorVersion! },
    decisionInputs: { intentRevision: 1, routerVersion: ADAPTIVE_ASSESSMENT_PLAN_VERSION, availableTime: '15', sourceState: 'ready', sourceInputs: evidenceReferences.map(ref => ({ sourceSnapshotId: ref.sourceSnapshotId, effectiveStatus: ref.sourceEffectiveStatus, recordRevision: ref.sourceRecordRevision })),
      priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null } })
  const composed = await compose(null)
  const { pins: _pins, threadId: _threadId, objectiveId: _objectiveId, evidenceReferences: _references, ...fields } = composed
  const activityId = await ctx.db.insert('learningThreadActivities', { ...fields, userId, threadId, status: 'started',
    objectiveId: opportunity.objectiveId, learningVoidId: learningVoid._id, blueprintRevisionId: opportunity.blueprintRevisionId,
    sessionContentId: content._id, evidenceReferences, createdAt: now, updatedAt: now })
  await ctx.db.patch(threadId, { currentActivityId: activityId })
  const contextPins = { ...opportunity.contextPins, kind: 'session' as const, studySessionId: session._id, sessionRevision: session.revision,
    sessionContentId: content._id, contentRevision: content.revision, contentInputDigest: content.inputDigest, generatorVersion: content.generatorVersion,
    canvas: { threadId, threadRevision: 1, activityId, activityRevision: 1, planVersion: composed.planVersion, replayVersion: composed.replayVersion,
      rendererVersion: composed.rendererVersion, evaluationVersion: composed.evaluationContract.version,
      pilotConfigurationVersion: configurationVersion ?? '' } }
  await ctx.db.patch(opportunity._id, { contextPins })
  const receipt = await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id, expectedRevision: opportunity.revision,
    idempotencyKey: args.idempotencyKey, flow: 'canvas' })
  if (receipt.status !== 'granted') {
    await ctx.db.patch(opportunity._id, { contextPins: opportunity.contextPins })
    await ctx.db.delete(activityId)
    await ctx.db.delete(threadId)
    return unavailable(receipt.status === 'unavailable' ? receipt.reasonCodes[0] ?? 'canvas_not_admitted' : 'disabled')
  }
  if (session.status === 'ready') {
    let admittedSnapshotId: Id<'learnReadinessSnapshots'> | undefined
    if (admittedCanvasReady) {
      const persisted = await persistAdmittedSessionFacts(ctx, userId, {
        learningVoid,
        blueprintRevision: admittedCanvasReady.blueprint,
        studyPlanId: admittedCanvasReady.stablePlan._id,
        studyPlanRevisionId: admittedCanvasReady.planRev._id,
        studySession: session,
        sessionContent: content,
        graphDigest: admittedCanvasReady.admission.graphDigest,
        observedAncestors: admittedCanvasReady.admission.observedAncestors,
        sourceSnapshotIds: admittedCanvasReady.admission.sourceSnapshotIds,
        ...(session.teachingExecutionRef ? { teachingEpochPin: session.teachingExecutionRef } : {}),
        now,
      })
      admittedSnapshotId = persisted.snapshotId
    }
    await advanceLearnSessionBinding(ctx, session, {
      status: 'in_progress', startedSessionContentId: content._id, startedSessionContentRevision: content.revision,
      ...(admittedSnapshotId ? { readinessSnapshotId: admittedSnapshotId } : {}),
    }, [{ ...opportunity, contextPins }])
  }
  const sealedPlan = await compose(receipt.deliveryGrantId)
  await ctx.db.patch(activityId, { canonicalInputSnapshot: sealedPlan.canonicalInputSnapshot, inputDigest: sealedPlan.inputDigest })
  if ((await readLearnAssessmentForOwner(ctx, userId, opportunity._id, 'canvas')).status !== 'delivered') throw new Error('Learn Canvas delivery authority changed')
  const receiptId = await ctx.db.insert('learnActivityCommandReceipts', { userId, threadId, idempotencyKeyHash: prepared.idempotencyKeyHash,
    requestFingerprint: prepared.requestFingerprint, commandName: 'attachReadySession', targetRevision: args.expectedSessionRevision,
    resultKind: 'ok', resultReference: boundedAdaptiveCommandReference({ threadId, activityId: composed.activityId }), errorReference: null,
    createdAt: now, resultExpiresAt: now + RECEIPT_TTL_MS, redactionStatus: 'pending' })
  return { kind: 'attached' as const, threadId, activityId: composed.activityId, receiptId: String(receiptId), replayed: false }
}

function referencedClaimOrders(raw: string | undefined): number[] {
  let parsed: unknown
  try { parsed = raw && JSON.parse(raw) } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Ready Canvas evidence is unavailable', { cause: error })
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 16
    || parsed.some(order => !Number.isSafeInteger(order) || order < 0)
    || new Set(parsed).size !== parsed.length) throw new Error('Ready Canvas evidence is unavailable')
  return parsed as number[]
}

async function storedCanvasDuringRollback(ctx: MutationCtx, session: Doc<'studySessions'>) {
  const work = await resolveStoredMeasurementWork(ctx, { userId: session.userId, session })
  return work?.assessment.contextPins.kind === 'session' && !!work.assessment.contextPins.canvas
}

async function attachReadySessionLegacyCore(
  ctx: MutationCtx,
  args: CanvasAttachmentRequest,
  access: AdaptiveRootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  const userId = access.userId
  if (observeRootTeachingAccount(access.owner) === 'invalid') {
    return registration.kind === 'versioned' ? null : canvasUnavailable('unavailable')
  }
  const phaseDCanvasEnabled = resolveCallerPhaseDEligibility(access.owner, 'canvas').phaseDEnabled
  const teachingGuard = registration.kind === 'versioned' ? createVersionedTeachingTxGuard(registration.contract) : undefined
  if (registration.kind === 'versioned' && LEARN_MEASUREMENT_CAPABILITIES.responses) {
    ctx = createResponsePrivacyReadContext(ctx, userId).ctx
  }
  const checkVersionedCanvasDisclosure = async (
    learningVoid: Doc<'learningVoids'>,
    sessionId: Id<'studySessions'>,
    contentId: Id<'sessionContent'>,
    key: string,
  ): Promise<boolean> => {
    if (!teachingGuard || !LEARN_MEASUREMENT_CAPABILITIES.responses) return true
    if (!await canReadAssessmentTeaching(ctx, learningVoid._id, teachingGuard)) return false
    if (await hasOpenLearnHelp(ctx, userId)) {
      const admission = await inspectLearnHelpForOwner(
        ctx,
        userId,
        {
          version: LEARN_HELP_ADMISSION_VERSION,
          kind: 'replay',
          scope: { references: [{ kind: 'learning_void', id: learningVoid._id }, { kind: 'folder', id: learningVoid.folderId }] },
          idempotencyKey: await helpAdmissionKey(`learnV2Teaching.attachReadySession:${sessionId}`, key),
        },
        contentId,
        teachingGuard,
      )
      if (admission.status === 'denied') return false
    }
    return true
  }
  if (registration.kind === 'legacy') {
    await assertPilotGenerationAllowed(ctx, [{ table: 'studySessions', id: args.studySessionId }], userId)
  }
  const prepared = await prepareAdaptiveCommand({
    userId, commandName: 'attachReadySession', targetId: String(args.studySessionId),
    expectedRevision: args.expectedSessionRevision, idempotencyKey: args.idempotencyKey,
    payload: { studySessionId: String(args.studySessionId) },
  })
  const prior = await ctx.db.query('learnActivityCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash))
    .unique()
  if (prior) {
    const priorDecision = resolveExistingTeaching({
      surface: 'canvas',
      rawRefs: [prior.teachingExecutionRef],
      registration,
    })
    if (registration.kind === 'legacy') {
      if (priorDecision.kind !== 'dev') return canvasUnavailable('unavailable')
    }
    else if (priorDecision.kind !== 'treatment') {
      return null
    }
    if (prior.commandName !== 'attachReadySession' || prior.requestFingerprint !== prepared.requestFingerprint) throw new Error('Idempotency key was already used for a different request')
    if (!prior.resultReference || prior.resultRedactedAt !== undefined) throw new Error('Attachment receipt has expired')
    const saved = JSON.parse(prior.resultReference) as { threadId: Id<'learningThreads'>, activityId: string }
    const thread = await ctx.db.get(saved.threadId)
    if (!thread || thread.userId !== userId || thread.currentActivityId === undefined) throw new Error('Attached thread is unavailable')
    const activity = await ctx.db.get(thread.currentActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== thread._id
      || activity.activityId !== saved.activityId || activity.status === 'ended' || activity.status === 'replaced') throw new Error('Attached activity is unavailable')
    const content = activity.sessionContentId && await ctx.db.get(activity.sessionContentId)
    const session = content && await getLearnSession(ctx, content.studySessionId)
    const plan = session && await ctx.db.get(session.studyPlanRevisionId)
    const learningVoid = plan && await ctx.db.get(plan.learningVoidId)
    if (!content || !session || !plan || !learningVoid || content.studySessionId !== args.studySessionId
      || content.userId !== userId || session.userId !== userId || plan.userId !== userId
      || thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== learningVoid._id
      || activity.learningVoidId !== learningVoid._id || learningVoid.userId !== userId
      || activity.blueprintRevisionId !== content.blueprintRevisionId || activity.objectiveId !== content.objectiveId
      || activity.generationInputs.sessionContentRevision !== content.revision) throw new Error('Attached V2 anchor is unavailable')
    if (registration.kind === 'versioned' && (session.assessmentOpportunityId !== undefined || isTestOnlyMeasurementSession(session))) return null
    const replayDecision = resolveExistingTeaching({
      surface: 'canvas',
      rawRefs: [prior.teachingExecutionRef, thread.teachingExecutionRef, activity.teachingExecutionRef, learningVoid.teachingExecutionRef, plan.teachingExecutionRef, session.teachingExecutionRef, content.teachingExecutionRef],
      registration,
      pilotAllows: !hasStoredPilotScope(thread) && !hasStoredPilotScope(learningVoid),
    })
    if (registration.kind === 'legacy') {
      if (replayDecision.kind !== 'dev') return canvasUnavailable('unavailable')
    }
    else if (replayDecision.kind !== 'treatment') {
      return null
    }
    if (await storedCanvasDuringRollback(ctx, session)) return canvasUnavailable('disabled')
    if (registration.kind === 'versioned' && !await checkVersionedCanvasDisclosure(learningVoid, session._id, content._id, args.idempotencyKey)) {
    return null
  }
  if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, content)) {
      return registration.kind === 'versioned' ? null : canvasUnavailable('unavailable')
    }
    if (phaseDCanvasEnabled) {
      const replayStablePlan = await ctx.db.get(plan.studyPlanId)
      const replayBlueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
      const replayObjective = await ctx.db.get(session.primaryObjectiveId)
      if (!replayStablePlan || !replayBlueprint || !replayObjective
        || replayStablePlan.userId !== userId || replayBlueprint.userId !== userId || replayObjective.userId !== userId) {
        return registration.kind === 'versioned' ? null : canvasUnavailable('session_unavailable')
      }
      if (session.status === 'ready') {
        const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
          flow: 'canvas',
          learningVoid,
          blueprintRevision: replayBlueprint,
          studyPlan: replayStablePlan,
          studyPlanRevision: plan,
          studySession: session,
          primaryObjective: replayObjective,
          sessionContent: content,
          expectedTeachingExecutionRef: session.teachingExecutionRef,
          requireRubricSnapshot: false,
        })
        if (admission.status === 'blocked') {
          return registration.kind === 'versioned' ? null : canvasAdmissionBlocked(admission.block)
        }
      }
      else if (session.status === 'in_progress') {
        if (!await isAdmittedSessionContinuationValid(ctx, userId, {
          learningVoid,
          blueprintRevision: replayBlueprint,
          studyPlan: replayStablePlan,
          studyPlanRevision: plan,
          studySession: session,
          sessionContent: content,
        })) {
          return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
        }
      }
      else {
        return registration.kind === 'versioned' ? null : canvasUnavailable('session_unavailable')
      }
    }
    if (registration.kind === 'versioned' && !await checkVersionedCanvasDisclosure(learningVoid, session._id, content._id, args.idempotencyKey)) {
      return null
    }
    if (!(await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, undefined, learningVoid))) throw new Error('Attached Canvas evidence is unavailable')
    return { kind: 'attached' as const, ...saved, replayed: true as const }
  }

  const rootDecision = resolveRootTeaching({
    operation: 'start_canvas_thread',
    owner: access.owner,
    registration,
  })
  if (registration.kind === 'legacy') {
    if (rootDecision.kind !== 'dev') return canvasUnavailable('unavailable')
  }
  else if (rootDecision.kind !== 'treatment') {
    return null
  }

  const session = await getLearnSession(ctx, args.studySessionId)
  if (!session || session.userId !== userId) {
    if (registration.kind === 'versioned') return null
    throw new Error('Ready study session is unavailable')
  }
  if (registration.kind === 'legacy') {
    if (!isLegacyTeachingAllowed([session.teachingExecutionRef], { surface: 'canvas' })) {
      return canvasUnavailable('unavailable')
    }
  }
  else if (rootDecision.kind === 'treatment') {
    const sessionRef = agreeingTeachingRef([session.teachingExecutionRef])
    if (sessionRef.kind !== 'present' || !sameTeachingExecutionRef(sessionRef.ref, rootDecision.ref) || hasStoredPilotScope(session)) {
      return null
    }
  }
  if (registration.kind === 'versioned' && (session.assessmentOpportunityId !== undefined || isTestOnlyMeasurementSession(session))) return null
  let preLoaded: {
    plan: Doc<'studyPlanRevisions'> | null
    stablePlan: Doc<'studyPlans'> | null
    learningVoid: Doc<'learningVoids'> | null
    blueprint: Doc<'learnBlueprintRevisions'> | null
    folder?: Doc<'folders'> | null
  } | undefined
  if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
    const prePlan = await ctx.db.get(session.studyPlanRevisionId)
    const preStablePlan = prePlan ? await ctx.db.get(prePlan.studyPlanId) : null
    const preLearningVoid = prePlan ? await ctx.db.get(prePlan.learningVoidId) : null
    const preBlueprint = prePlan?.blueprintRevisionId ? await ctx.db.get(prePlan.blueprintRevisionId) : null
    let preFolder: Doc<'folders'> | null | undefined
    if (registration.kind === 'legacy') {
      if (!isLegacyTeachingAllowed([preLearningVoid?.teachingExecutionRef, preBlueprint?.teachingExecutionRef, preStablePlan?.teachingExecutionRef, prePlan?.teachingExecutionRef, session.teachingExecutionRef], { surface: 'canvas' })) {
        return canvasUnavailable('unavailable')
      }
    }
    else if (rootDecision.kind === 'treatment') {
      if (!prePlan || !preStablePlan || !preLearningVoid || !preBlueprint
        || prePlan.userId !== userId || preStablePlan.userId !== userId || preLearningVoid.userId !== userId || preBlueprint.userId !== userId) {
        return null
      }
      preFolder = await getLiveFolder(ctx, userId, preLearningVoid.folderId)
      if (!preFolder || hasStoredPilotScope(preFolder)) return null
      const parent = agreeingTeachingRef([preLearningVoid.teachingExecutionRef, preBlueprint.teachingExecutionRef, preStablePlan.teachingExecutionRef, prePlan.teachingExecutionRef, session.teachingExecutionRef])
      if (parent.kind !== 'present' || !sameTeachingExecutionRef(parent.ref, rootDecision.ref)
        || hasStoredPilotScope(preLearningVoid) || hasStoredPilotScope(preBlueprint)
        || hasStoredPilotScope(preStablePlan) || hasStoredPilotScope(prePlan) || hasStoredPilotScope(session)) {
        return null
      }
    }
    preLoaded = { plan: prePlan, stablePlan: preStablePlan, learningVoid: preLearningVoid, blueprint: preBlueprint, folder: preFolder }
  }
  if (!['ready', 'in_progress'].includes(session.status) || session.revision !== args.expectedSessionRevision) {
    if (registration.kind === 'versioned') return null
    throw new Error('Ready study session is unavailable')
  }
  if (await storedCanvasDuringRollback(ctx, session)) return canvasUnavailable('disabled')
  const plan = preLoaded ? preLoaded.plan : await ctx.db.get(session.studyPlanRevisionId)
  const stablePlan = preLoaded ? preLoaded.stablePlan : (plan ? await ctx.db.get(plan.studyPlanId) : null)
  const learningVoid = preLoaded ? preLoaded.learningVoid : (plan ? await ctx.db.get(plan.learningVoidId) : null)
  const blueprint = preLoaded ? preLoaded.blueprint : (plan?.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null)
  const objective = await ctx.db.get(session.primaryObjectiveId)
  let preCheckedFolder = preLoaded?.folder
  if (!preLoaded) {
    if (registration.kind === 'legacy') {
      if (!isLegacyTeachingAllowed([learningVoid?.teachingExecutionRef, blueprint?.teachingExecutionRef, stablePlan?.teachingExecutionRef, plan?.teachingExecutionRef, session.teachingExecutionRef], { surface: 'canvas' })) {
        return canvasUnavailable('unavailable')
      }
    }
    else if (rootDecision.kind === 'treatment') {
      if (!plan || !stablePlan || !learningVoid || !blueprint
        || plan.userId !== userId || stablePlan.userId !== userId || learningVoid.userId !== userId || blueprint.userId !== userId) {
        return null
      }
      preCheckedFolder = await getLiveFolder(ctx, userId, learningVoid.folderId)
      if (!preCheckedFolder || hasStoredPilotScope(preCheckedFolder)) return null
      const parent = agreeingTeachingRef([learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, stablePlan.teachingExecutionRef, plan.teachingExecutionRef, session.teachingExecutionRef])
      if (parent.kind !== 'present' || !sameTeachingExecutionRef(parent.ref, rootDecision.ref)
        || hasStoredPilotScope(learningVoid) || hasStoredPilotScope(blueprint)
        || hasStoredPilotScope(stablePlan) || hasStoredPilotScope(plan) || hasStoredPilotScope(session)) {
        return null
      }
    }
  }
  const currentPlan = plan && stablePlan && (stablePlan.activeRevisionId === plan._id && plan.status === 'accepted'
    || await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
  if (!plan || !stablePlan || !learningVoid || !blueprint || !objective
    || plan.userId !== userId || learningVoid.userId !== userId || blueprint.userId !== userId || objective.userId !== userId
    || !currentPlan || blueprint.status !== 'accepted'
    || plan.blueprintRecordRevision !== blueprint.recordRevision || objective.blueprintRevisionId !== blueprint._id) throw new Error('Ready study session is not current')
  const folder = preCheckedFolder !== undefined ? preCheckedFolder : await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder || typeof objective.assessmentContract !== 'object') throw new Error('Ready study session is not current')
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  const now = Date.now()
  const timezone = session.timezone ?? plan.timezone ?? 'UTC'
  if (session.scheduledStartAt > now && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(now, timezone)) throw new Error('Study session is not scheduled for today')
  if (session.scheduledEndAt !== undefined && session.scheduledEndAt < now) throw new Error('Study session window has expired')
  const content = session.status === 'in_progress' && session.startedSessionContentRevision !== undefined
    ? await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', session.startedSessionContentRevision!)).unique()
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.status !== 'published' || content.studyPlanRevisionId !== plan._id
    || content.blueprintRevisionId !== blueprint._id || content.objectiveId !== objective._id
    || !content.inputDigest || !content.generatorVersion
    || (session.status === 'in_progress' && (session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision))) throw new Error('Published study content is unavailable')
  if (registration.kind === 'legacy') {
    if (!isLegacyTeachingAllowed([content.teachingExecutionRef], { surface: 'canvas' })) {
      return canvasUnavailable('unavailable')
    }
  }
  else if (rootDecision.kind === 'treatment') {
    const contentRef = agreeingTeachingRef([content.teachingExecutionRef])
    if (contentRef.kind !== 'present' || !sameTeachingExecutionRef(contentRef.ref, rootDecision.ref) || hasStoredPilotScope(content)) {
      return null
    }
  }
  if (registration.kind === 'versioned' && !await checkVersionedCanvasDisclosure(learningVoid, session._id, content._id, args.idempotencyKey)) {
    return null
  }
  if (shouldFailClosedOnPhaseDRecord(access.owner, 'canvas', session, content)) {
    return registration.kind === 'versioned' ? null : canvasUnavailable('unavailable')
  }
  const isPhaseDV2Content = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  if (isPhaseDV2Content && !phaseDCanvasEnabled) {
    return registration.kind === 'versioned' ? null : canvasUnavailable('unavailable')
  }
  const isTeachingOnlyPhaseDV2 = isPhaseDV2Content
    && phaseDCanvasEnabled
    && content.teachingAvailability === 'teaching_only_t1_t2'
  if (!isTeachingOnlyPhaseDV2 && !(await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid))) throw new Error('Ready Canvas evidence is unavailable')
  if (
    isTeachingOnlyPhaseDV2
    && isContentPublicSourceAuthorityRequired(content, blueprint, learningVoid)
    && !(await verifySessionContentPublicSourcesLive(ctx, userId, content, learningVoid._id, {
      blueprint,
      learningVoid,
    })).ok
  ) {
    return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
  }
  if (phaseDCanvasEnabled) {
    if (isTeachingOnlyPhaseDV2) {
      const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, stablePlan)
      if (
        !planAuthority
        || learningVoid.status === 'archived'
        || learningVoid.status === 'failed'
        || !await getLiveFolder(ctx, userId, learningVoid.folderId)
        || blueprint.status !== 'accepted'
        || plan.blueprintRecordRevision !== blueprint.recordRevision
        || learningVoid.activeBlueprintRevisionId !== blueprint._id
        || content.assessmentEligibility !== 'ineligible_no_t0'
      ) {
        return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
      }
      if (session.status === 'ready') {
        const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
          studySessionId: session._id,
          learningVoidId: learningVoid._id,
          blueprintRevisionId: blueprint._id,
          primaryObjectiveId: objective._id,
          expectedTeachingExecutionRef: rootDecision.kind === 'treatment'
            ? toStoredLearnTeachingExecutionRef(rootDecision.ref)
            : session.teachingExecutionRef,
          now,
        })
        if (prereq.readiness.status !== 'ready') {
          return registration.kind === 'versioned' ? null : canvasAdmissionBlocked(prereq.readiness)
        }
      }
      else if (session.status !== 'in_progress') {
        return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
      }
      if (!access.owner) {
        return registration.kind === 'versioned' ? null : canvasUnavailable('unavailable')
      }
      const preflight = await loadPhaseDCanvasProjectionForOwner(ctx, userId, {
        owner: access.owner,
        session,
        plan,
        learningVoid,
        blueprint,
        objective,
        content,
        includeSavedResponse: false,
        ...(teachingGuard ? { guard: teachingGuard } : {}),
      })
      if (
        !preflight
        || preflight.teachingAvailability !== 'teaching_only_t1_t2'
        || preflight.assessmentEligibility !== 'ineligible_no_t0'
        || !buildTodayTeachingProjection(preflight, { studySessionId: session._id, sessionStatus: session.status })
      ) {
        return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
      }
    }
    else if (session.status === 'ready') {
      const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
        flow: 'canvas',
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: plan,
        studySession: session,
        primaryObjective: objective,
        sessionContent: content,
        expectedTeachingExecutionRef: rootDecision.kind === 'treatment'
          ? toStoredLearnTeachingExecutionRef(rootDecision.ref)
          : session.teachingExecutionRef,
        requireRubricSnapshot: false,
        now,
      })
      if (admission.status === 'blocked') {
        return registration.kind === 'versioned' ? null : canvasAdmissionBlocked(admission.block)
      }
    }
    else if (session.status === 'in_progress') {
      if (!await isAdmittedSessionContinuationValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: plan,
        studySession: session,
        sessionContent: content,
      })) {
        return registration.kind === 'versioned' ? null : canvasUnavailable('evidence_unavailable')
      }
    }
  }
  const linked = await findCurrentAdaptiveActivityForSessionContent(ctx, userId, content._id)
  if (linked) {
    if (linked.thread.authorityKind !== 'v2_mission' || linked.thread.learningVoidId !== learningVoid._id
      || linked.activity.learningVoidId !== learningVoid._id || linked.activity.blueprintRevisionId !== blueprint._id
      || linked.activity.objectiveId !== objective._id || linked.activity.sessionContentId !== content._id
      || linked.activity.generationInputs.sessionContentRevision !== content.revision) throw new Error('Attached V2 anchor is unavailable')
    if (registration.kind === 'legacy') {
      if (!isLegacyTeachingAllowed([linked.thread.teachingExecutionRef, linked.activity.teachingExecutionRef], { surface: 'canvas' })) {
        return canvasUnavailable('unavailable')
      }
    }
    else if (rootDecision.kind === 'treatment') {
      const linkedRef = agreeingTeachingRef([linked.thread.teachingExecutionRef, linked.activity.teachingExecutionRef])
      if (linkedRef.kind !== 'present' || !sameTeachingExecutionRef(linkedRef.ref, rootDecision.ref)) return null
    }
    return { kind: 'attached' as const, threadId: linked.thread._id, activityId: linked.activity.activityId, replayed: true as const }
  }
  if (session.status !== 'ready') {
    if (registration.kind === 'versioned') return null
    throw new Error('This started session has no adaptive thread')
  }
  const attachedRows = await ctx.db.query('learningThreadActivities')
    .withIndex('by_userId_and_sessionContentId_and_updatedAt', q => q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(9)
  if (attachedRows.length) throw new Error('This session already has an adaptive activity')

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
  if (blocks.length > 16) throw new Error('Published study content exceeds Canvas bounds')
  const explanation = blocks.find(block =>
    (isPhaseDV2Content && block.surfaceRole === 'explanation_body' || block.kind === 'explanation') && block.content?.trim())
  const application = blocks.find(block =>
    (isPhaseDV2Content && block.surfaceRole === 'independent_application_prompt' || block.kind === 'independent_application') && block.content?.trim())
  if (!isTeachingOnlyPhaseDV2 && (!explanation || !application)) throw new Error('Ready Canvas content is unavailable')
  if (!isPhaseDV2Content && explanation && application) {
    const attachRubrics = [content.assessmentRubricSnapshot, objective.assessmentContract]
    if (detectPrivateRubricEcho({
      rubrics: attachRubrics,
      texts: [
        { label: 'block:explanation', text: explanation.content ?? '' },
        { label: 'block:independent_application', text: application.content ?? '' },
      ],
    }).leaked) {
      throw new Error('Ready Canvas content is unavailable')
    }
  }
  const evidenceReferences = [] as Array<{
    claimId: Id<'sessionContentClaims'>, supportId: Id<'learnClaimSupports'>, sourceSnapshotId: Id<'learnSourceSnapshots'>,
    sourceSnapshotRevision: number, sourceRecordRevision: number, sourceEffectiveStatus: 'user_accepted', verifierVersion: string, integrityState: 'accepted'
  }>
  const sourceInputs = [] as Array<{ sourceSnapshotId: string, effectiveStatus: 'user_accepted', recordRevision: number }>
  const sourceIds = new Set<string>()
  const explanationSourceIds = new Set<string>()
  if (!isTeachingOnlyPhaseDV2) {
    const explanationOrders = referencedClaimOrders(explanation!.claimOrdersJson)
    // For Phase D v2 sessions, never pin unreleased independent_application or guide claims
    // onto activity.evidenceReferences at attach time.
    const claimOrders = isPhaseDV2Content
      ? [...new Set(explanationOrders)].sort((a, b) => a - b)
      : [...new Set([...explanationOrders, ...referencedClaimOrders(application!.claimOrdersJson)])].sort((a, b) => a - b)
    if (claimOrders.length > 16) throw new Error('Ready Canvas evidence is unavailable')
    for (const order of claimOrders) {
      const claim = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id).eq('order', order)).unique()
      if (!claim || !claim.verifierVersion || (claim.confidence ?? 0) < 0.8) throw new Error('Ready Canvas evidence is unavailable')
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)
      if (!supports.length || supports.length > 8) throw new Error('Ready Canvas evidence is unavailable')
      let pinned = false
      for (const support of supports) {
        if (support.entailment !== 'entailed' || support.evidenceStatus !== 'evidence_available' || support.conflictStatus !== 'clear' || (support.confidence ?? 0) < 0.8 || !support.verifierVersion) continue
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        const sourceSnapshotId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
        const source = sourceSnapshotId && await ctx.db.get(sourceSnapshotId)
        if (!excerpt || !source || excerpt.sourceSnapshotId !== source._id || source.userId !== userId || source.learningVoidId !== learningVoid._id || source.effectiveStatus !== 'user_accepted') continue
        evidenceReferences.push({ claimId: claim._id, supportId: support._id, sourceSnapshotId: source._id,
          sourceSnapshotRevision: source.revision, sourceRecordRevision: source.recordRevision ?? 1,
          sourceEffectiveStatus: 'user_accepted', verifierVersion: support.verifierVersion, integrityState: 'accepted' })
        sourceIds.add(String(source._id))
        sourceInputs.push({ sourceSnapshotId: String(source._id), effectiveStatus: 'user_accepted', recordRevision: source.recordRevision ?? 1 })
        if (explanationOrders.includes(order)) explanationSourceIds.add(String(source._id))
        pinned = true
        break
      }
      if (!pinned) throw new Error('Ready Canvas evidence is unavailable')
    }
    if (sourceIds.size > 8) throw new Error('Ready Canvas evidence is unavailable')
    const evidence = await loadAdaptiveClaimProjection(ctx, {
      userId, historical: false, learningVoidId: learningVoid._id, learningVoid, blueprint, sessionContentId: content._id, sessionContentRevision: content.revision, evidenceReferences,
    })
    if (evidence.integrityState !== 'accepted') throw new Error('Ready Canvas evidence is unavailable')
  }

  const teachingExecutionRef = rootDecision.kind === 'treatment' ? toStoredLearnTeachingExecutionRef(rootDecision.ref) : undefined
  if (isProspectivePhaseDSession(session, content) && !learningVoid.hasProgressionRecords) {
    await ctx.db.patch(learningVoid._id, { hasProgressionRecords: true })
  }
  const effectiveDuration = phaseDCanvasEnabled
    ? resolveEffectiveSessionDurationMinutes(session, objective)
    : (objective.estimatedMinutes ?? null)
  const availableTime = effectiveDuration && effectiveDuration <= 15 ? '15' as const
    : effectiveDuration && effectiveDuration <= 25 ? '25' as const
      : effectiveDuration && effectiveDuration <= 45 ? '45' as const : '60' as const
  const threadId = await ctx.db.insert('learningThreads', {
    userId, originalNeed: objective.title, outcome: objective.capability ?? objective.title,
    outcomeProvenance: 'explicit', intent: 'understand', availableTime,
    authorityKind: 'v2_mission', learningVoidId: learningVoid._id,
    sourceScope: { kind: 'folder', sourceId: String(learningVoid.folderId) },
    evidenceState: 'ready', lifecycle: 'ready', unresolvedPoint: objective.title.slice(0, 240), revision: 2,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now, updatedAt: now,
  })
  const activityId = `ready-session:${String(session._id)}`
  const composed: ComposedAdaptiveActivityPlan = isTeachingOnlyPhaseDV2
    ? (() => {
        const core = {
          planVersion: ADAPTIVE_ACTIVITY_PLAN_VERSION,
          replayVersion: ADAPTIVE_ACTIVITY_REPLAY_VERSION,
          contractVersion: ADAPTIVE_ACTIVITY_CONTRACT_VERSION,
          rendererVersion: ADAPTIVE_ACTIVITY_RENDERER_VERSION,
          validationVersion: ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION,
          sequenceValidationVersion: ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION,
          fallbackVersion: ADAPTIVE_ACTIVITY_FALLBACK_VERSION,
          activityId,
          threadId: String(threadId),
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual' as const,
          intent: 'understand' as const,
          objectiveId: String(objective._id),
          purpose: 'Review attributed teaching material.',
          reasonCode: 'ready_v2_session',
          primitivePlan: [],
          requiredAction: { kind: 'continue', label: 'Continue' },
          evaluationContract: {
            version: 'learn-adaptive.evaluation.v1',
            kind: 'acknowledgement' as const,
            responseFormat: 'none' as const,
            passingScorePercent: null,
          },
          fallback: {
            version: ADAPTIVE_ACTIVITY_FALLBACK_VERSION,
            kind: 'text_card' as const,
            title: 'Activity unavailable',
            body: 'This activity could not be replayed safely.',
            primaryAction: { type: 'continue_safe' as const, label: 'Continue safely' },
            testId: 'learn-activity-fallback' as const,
          },
          accessibilityMetadata: {
            heading: objective.title.slice(0, 200),
            instructions: 'Review the attributed teaching material.',
            focusTargetTestId: 'learn-primitive-cited-explanation',
            liveRegionMode: 'polite' as const,
          },
          pins: {
            learningVoidId: String(learningVoid._id),
            blueprintRevisionId: String(blueprint._id),
            objectiveId: String(objective._id),
            sessionContentId: String(content._id),
          },
          evidenceReferences: [],
          generationInputs: {
            sessionContentRevision: content.revision,
            sessionContentInputDigest: content.inputDigest,
            generatorVersion: content.generatorVersion,
          },
          decisionInputs: {
            intentRevision: 1,
            routerVersion: 'learn-adaptive.router.v1',
            availableTime,
            sourceState: 'ready' as const,
            sourceInputs: [],
            priorActivityId: null,
            priorAttemptId: null,
            priorOutcome: null,
            assistance: 'none' as const,
            confidence: null,
          },
          replacesActivityId: null,
        }
        const canonicalInputSnapshot = canonicalAdaptiveActivityJson(core)
        return {
          ...core,
          canonicalInputSnapshot,
          inputDigest: sha256LearnDigest(canonicalInputSnapshot),
        }
      })()
    : await composeAdaptiveActivityPlan({
        activityId, threadId: String(threadId), boundaryOrdinal: 1, planRevision: 1,
        activityClass: 'factual', intent: 'understand', objectiveId: String(objective._id),
        purpose: 'Study the supported explanation, then apply it independently.',
        reasonCode: 'ready_v2_session',
        primitiveSequence: [{ type: 'cited_explanation', action: 'continue', props: {
          heading: objective.title,
          // Phase D v2 withholds explanation_body until prior formative stages complete;
          // never persist unreleased teaching prose inside primitivePlan or fallback.body.
          explanation: isPhaseDV2Content ? (objective.capability ?? objective.title).trim().slice(0, 4000) : explanation!.content!,
          sourceRefs: [...explanationSourceIds],
        } }],
        requiredAction: { kind: 'continue', label: 'Continue' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: objective.assessmentContract.passingScorePercent },
        accessibilityMetadata: { heading: objective.title, instructions: 'Read the explanation, then continue to the independent response.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
        pins: { learningVoidId: String(learningVoid._id), blueprintRevisionId: String(blueprint._id), objectiveId: String(objective._id), sessionContentId: String(content._id) },
        evidenceReferences: evidenceReferences.map(row => ({ ...row, claimId: String(row.claimId), supportId: String(row.supportId), sourceSnapshotId: String(row.sourceSnapshotId) })),
        generationInputs: { sessionContentRevision: content.revision, sessionContentInputDigest: content.inputDigest, generatorVersion: content.generatorVersion },
        decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime, sourceState: 'ready', sourceInputs, priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      })
  const activityDocumentId = await ctx.db.insert('learningThreadActivities', {
    userId, threadId, activityId, boundaryOrdinal: 1, planRevision: 1, activityClass: 'factual', status: 'eligible',
    planVersion: composed.planVersion, replayVersion: composed.replayVersion, contractVersion: composed.contractVersion,
    rendererVersion: composed.rendererVersion, validationVersion: composed.validationVersion,
    sequenceValidationVersion: composed.sequenceValidationVersion, fallbackVersion: composed.fallbackVersion,
    intent: composed.intent, objectiveId: objective._id, purpose: composed.purpose, reasonCode: composed.reasonCode,
    reasonText: reasonTextForActivity({ activityClass: 'factual', purpose: composed.purpose, reasonCode: composed.reasonCode, sourceState: 'ready' }),
    primitivePlan: composed.primitivePlan, requiredAction: composed.requiredAction,
    evaluationContract: composed.evaluationContract, fallback: composed.fallback,
    accessibilityMetadata: composed.accessibilityMetadata,
    learningVoidId: learningVoid._id, blueprintRevisionId: blueprint._id, sessionContentId: content._id,
    evidenceReferences, generationInputs: composed.generationInputs, decisionInputs: composed.decisionInputs,
    replacesActivityId: composed.replacesActivityId, canonicalInputSnapshot: composed.canonicalInputSnapshot,
    inputDigest: composed.inputDigest,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now, updatedAt: now,
  })
  await ctx.db.patch(threadId, { currentActivityId: activityDocumentId })
  for (const sourceSnapshotId of sourceIds) await ctx.db.insert('learnActivityEvidenceLinks', { userId, threadId, activityId: activityDocumentId, sourceSnapshotId: sourceSnapshotId as Id<'learnSourceSnapshots'>, boundaryOrdinal: 1, createdAt: now })
  await writeLearnActivityEvent(ctx, { userId, threadId, activityId: activityDocumentId, eventType: 'activity_eligible', eventVersion: 'activity_eligible.v1', sourceVersion: composed.planVersion, contractVersion: composed.contractVersion, semanticKey: `activity:${activityId}:eligible`, occurredAt: now, reasonCode: 'ready_session_attached', outcomeCode: 'eligible', metadata: { activityClass: 'factual', boundaryOrdinal: 1, planRevision: 1 } })
  const receiptId = await ctx.db.insert('learnActivityCommandReceipts', {
    userId, threadId, idempotencyKeyHash: prepared.idempotencyKeyHash,
    requestFingerprint: prepared.requestFingerprint, commandName: 'attachReadySession', targetRevision: args.expectedSessionRevision,
    resultKind: 'ok', resultReference: boundedAdaptiveCommandReference({ threadId, activityId }), errorReference: null,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now, resultExpiresAt: now + RECEIPT_TTL_MS, redactionStatus: 'pending',
  })
  return { kind: 'attached' as const, threadId, activityId, receiptId: String(receiptId), replayed: false as const }
}

export async function attachReadySessionLegacyInTx(
  ctx: MutationCtx,
  args: CanvasAttachmentRequest,
  access: AdaptiveRootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  const result = await attachReadySessionLegacyCore(ctx, args, access, registration)
  if (!result || result.kind === 'blocked') return null
  return result
}

// This is the existing V2-session entry path. It creates a fresh V2-backed
// thread from an owned ready session; need-first draft promotion is a separate
// continuation and must not be inferred from the matching title or folder.
// The client chooses a session, never a plan, evidence reference, provider, or score.
async function hasCanvasMeasurementScope(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
): Promise<boolean> {
  if (session.assessmentOpportunityId !== undefined || session.assessmentPurpose !== undefined || hasStoredPilotScope(session)) {
    return true
  }
  const boundOpportunity = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .first()
  if (boundOpportunity) return true
  const revision = await ctx.db.get(session.studyPlanRevisionId)
  if (!revision || revision.userId !== userId || !revision.blueprintRevisionId) return true
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(revision.learningVoidId),
    ctx.db.get(revision.blueprintRevisionId),
    ctx.db.get(session.primaryObjectiveId),
  ])
  if (!learningVoid || learningVoid.userId !== userId
    || !blueprint || blueprint.userId !== userId
    || !objective || objective.userId !== userId) {
    return true
  }
  if (hasStoredPilotScope(learningVoid) || hasStoredPilotScope(blueprint)
    || (typeof objective.assessmentContract === 'object' && objective.assessmentContract !== null && objective.assessmentContract.version === 'learn-v2.assessment.v2')) {
    return true
  }
  const [family, assignment] = await Promise.all([
    ctx.db.query('learnMeasurementFamilies')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id))
      .first(),
    ctx.db.query('learnMeasurementAssignments')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id))
      .first(),
  ])
  return Boolean(family || assignment)
}

const attachCanvas = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnAdaptiveCanvas:attachWithinBudget'), args), {
  args: canvasAttachmentArgs,
  handler: async (ctx, args) => {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const access = await requireAdaptiveRootAccess(ctx)
      const userId = access.userId
      const rawCtx = ctx
      ctx = measurementReadContext(ctx, userId)
      const session = await getLearnSession(ctx, args.studySessionId)
      if (session?.userId === userId && !isLegacyTeachingAllowed([session.teachingExecutionRef], { surface: 'canvas' })) {
        return canvasUnavailable('unavailable')
      }
      if (session?.userId === userId && !session.assessmentOpportunityId) {
        if (!await hasCanvasMeasurementScope(ctx, userId, session)) {
          return (await attachReadySessionLegacyCore(rawCtx, args, access, LEGACY_TEACHING_REGISTRATION))!
        }
        const prepared = await prepareCanvasSessionForOwner(ctx, { ...args, idempotencyKey: `canvas_prepare_${(await privacyDigest(args.idempotencyKey)).slice(7)}` })
        if (prepared.kind !== 'prepared') return prepared
        const opportunity = await ctx.db.get(prepared.assessmentOpportunityId)
        if (opportunity?.contextPins.kind !== 'session') return canvasUnavailable('assessment_unavailable')
        return await attachAssessmentCanvas(ctx, { ...args, studySessionId: opportunity.contextPins.studySessionId })
      }
      return await attachAssessmentCanvas(ctx, args)
    }
    const access = await requireAdaptiveRootAccess(ctx)
    return (await attachReadySessionLegacyCore(ctx, args, access, LEGACY_TEACHING_REGISTRATION))!
  },
}, canvasReadLimit, observeCanvasSessionRefusal)
export const attachWithinBudget = pilotInternalMutation(attachCanvas.internal)
export const attachReadySession = pilotMutation(attachCanvas.public)

async function loadLegacyReadyCanvas(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  threadId: Id<'learningThreads'>,
  options: { includeSavedResponse?: boolean, onPhaseDFailClosed?: () => void, teachingGuard?: VersionedTeachingTxGuard } = {},
) {
    ctx = responsePrivacyReadContext(ctx, userId)
    const guard = options.teachingGuard
    const allowsCanvas = (rawRefs: readonly unknown[], pilotAllows: boolean) => guard
      ? guard.resolveContinue({ rawRefs, pilotAllows, surface: 'canvas' }).allowed
      : isLegacyTeachingAllowed(rawRefs, { surface: 'canvas' })
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    const thread = await ctx.db.get(threadId)
    if (!owner || observeRootTeachingAccount(owner) === 'invalid' || !thread || thread.userId !== userId || thread.authorityKind !== 'v2_mission' || thread.deletionStartedAt !== undefined || !thread.currentActivityId || !allowsCanvas([thread.teachingExecutionRef], !hasStoredPilotScope(thread))) return null
    const activity = await ctx.db.get(thread.currentActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== thread._id || !activity.sessionContentId || !activity.learningVoidId
      || thread.learningVoidId !== activity.learningVoidId || !allowsCanvas([thread.teachingExecutionRef, activity.teachingExecutionRef], !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity))) return null
    const content = await ctx.db.get(activity.sessionContentId)
    const session = content && await getLearnSession(ctx, content.studySessionId)
    const learningVoid = await ctx.db.get(activity.learningVoidId)
    if (!content || !session || !learningVoid || content.userId !== userId || session.userId !== userId || learningVoid.userId !== userId) return null
    if (guard && (isTestOnlyMeasurementSession(session) || isTestOnlyMeasurementSession(content))) return null
    const plan = await ctx.db.get(session.studyPlanRevisionId)
    const stablePlan = plan && await ctx.db.get(plan.studyPlanId)
    const blueprint = activity.blueprintRevisionId && await ctx.db.get(activity.blueprintRevisionId)
    const objective = activity.objectiveId && await ctx.db.get(activity.objectiveId)
    if (!plan || !stablePlan || !blueprint || !objective || plan.userId !== userId || stablePlan.userId !== userId || blueprint.userId !== userId || objective.userId !== userId
      || !allowsCanvas(
        [thread.teachingExecutionRef, activity.teachingExecutionRef, learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, stablePlan.teachingExecutionRef, plan.teachingExecutionRef, session.teachingExecutionRef, content.teachingExecutionRef],
        !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(stablePlan) && !hasStoredPilotScope(plan) && !hasStoredPilotScope(session) && !hasStoredPilotScope(content),
      )) return null
    const isPhaseDV2Record = isProspectivePhaseDSession(session, content)
    if (isPhaseDV2Record && shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
      options.onPhaseDFailClosed?.()
      return null
    }
    const isPhaseDV2 = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
    const phaseDCanvasEnabled = resolveCallerPhaseDEligibility(owner, 'canvas').phaseDEnabled
    const isTeachingOnlyPhaseDV2 = isPhaseDV2
      && phaseDCanvasEnabled
      && content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      && content.teachingAvailability === 'teaching_only_t1_t2'
    const replay = await replayAdaptiveActivityPlan({
      planVersion: activity.planVersion, replayVersion: activity.replayVersion, contractVersion: activity.contractVersion,
      rendererVersion: activity.rendererVersion, validationVersion: activity.validationVersion,
      sequenceValidationVersion: activity.sequenceValidationVersion, fallbackVersion: activity.fallbackVersion,
      activityId: activity.activityId, threadId: String(thread._id), boundaryOrdinal: activity.boundaryOrdinal,
      planRevision: activity.planRevision, activityClass: activity.activityClass, intent: activity.intent,
      objectiveId: activity.objectiveId ? String(activity.objectiveId) : null,
      purpose: activity.purpose, reasonCode: activity.reasonCode, primitivePlan: activity.primitivePlan,
      requiredAction: activity.requiredAction, evaluationContract: activity.evaluationContract,
      fallback: activity.fallback, accessibilityMetadata: activity.accessibilityMetadata,
      pins: { learningVoidId: activity.learningVoidId ? String(activity.learningVoidId) : null, blueprintRevisionId: activity.blueprintRevisionId ? String(activity.blueprintRevisionId) : null, objectiveId: activity.objectiveId ? String(activity.objectiveId) : null, sessionContentId: activity.sessionContentId ? String(activity.sessionContentId) : null },
      evidenceReferences: activity.evidenceReferences.map(reference => ({ ...reference, claimId: String(reference.claimId), supportId: String(reference.supportId), sourceSnapshotId: String(reference.sourceSnapshotId) })),
      generationInputs: activity.generationInputs, decisionInputs: activity.decisionInputs,
      replacesActivityId: activity.replacesActivityId, canonicalInputSnapshot: activity.canonicalInputSnapshot, inputDigest: activity.inputDigest,
    })
    const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
    if (guard && (!folder || hasStoredPilotScope(folder))) return null
    if (guard && LEARN_MEASUREMENT_CAPABILITIES.responses) {
      if (!await canReadAssessmentTeaching(ctx, learningVoid._id, guard)) return null
      if (await hasOpenLearnHelp(ctx, userId)) {
        const admission = await inspectLearnHelpForOwner(
          ctx,
          userId,
          {
            version: LEARN_HELP_ADMISSION_VERSION,
            kind: 'replay',
            scope: { references: [{ kind: 'thread', id: thread._id }, { kind: 'learning_void', id: learningVoid._id }, { kind: 'folder', id: learningVoid.folderId }] },
            idempotencyKey: await helpAdmissionKey(`learnV2Teaching.getCanvas:${thread._id}`, 'query_read_admission'),
          },
          content._id,
          guard,
        )
        if (admission.status === 'denied') return null
      }
    }
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
    const scoredAttempt = activity.masteryAttemptId && await ctx.db.get(activity.masteryAttemptId)
    if (guard && scoredAttempt && !allowsCanvas([thread.teachingExecutionRef, scoredAttempt.teachingExecutionRef], !hasStoredPilotScope(scoredAttempt))) return null
    const selectedOverride = await ctx.db.query('learnActivityOverrides')
      .withIndex('by_userId_and_activityId_and_createdAt', q => q.eq('userId', userId).eq('activityId', activity._id))
      .order('desc').first()
    const evidence = !isTeachingOnlyPhaseDV2 && activity.evidenceReferences.length > 0 && activity.generationInputs.sessionContentRevision !== null
      ? await privacyRead(ctx, userId, ['canvas-evidence', activity._id], null, async ctx => await loadAdaptiveClaimProjection(ctx, { userId, historical: false, learningVoidId: learningVoid._id, learningVoid, blueprint, sessionContentId: content._id, sessionContentRevision: activity.generationInputs.sessionContentRevision!, evidenceReferences: activity.evidenceReferences }))
      : null
    const contentEvidenceReady = isTeachingOnlyPhaseDV2
      ? true
      : await privacyRead(ctx, userId, ['canvas-content', content._id], false, async ctx => await isLearnV2ContentEvidenceReady(ctx, userId, content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid))
    const sourceReady = await privacyRead(ctx, userId, ['canvas-scope', thread._id], false, async ctx => (await liveEvidenceState(ctx, thread)) === 'ready')
    let bodyAuthority = sourceReady && learningVoid.status !== 'archived' && folder?.userId === userId
      && (isTeachingOnlyPhaseDV2
        ? content.assessmentEligibility === 'ineligible_no_t0'
        : contentEvidenceReady && activity.evidenceReferences.length > 0 && activity.evidenceReferences.length <= 64)
    if (bodyAuthority && !isTeachingOnlyPhaseDV2) for (const reference of activity.evidenceReferences) {
      if (!await retainedSourceExcerpt(ctx, userId, reference.sourceSnapshotId)) { bodyAuthority = false; break }
    }
    const savedBodyAvailable = options.includeSavedResponse !== false && bodyAuthority && await activityResponseAvailable(ctx, userId, activity)
    const completedFeedback = activity.status === 'feedback' && session.status === 'completed' && scoredAttempt
      && scoredAttempt.userId === userId && scoredAttempt.studySessionId === session._id
      && scoredAttempt.sessionContentId === content._id && scoredAttempt.blueprintRevisionId === blueprint._id
      && scoredAttempt.objectiveId === objective._id && scoredAttempt.contentRevision === content.revision
      && session.startedSessionContentId === content._id && session.startedSessionContentRevision === content.revision
    const planCurrent = await readLearnSessionPlanAuthority(ctx, userId, session, plan, stablePlan)
    const current = planCurrent && blueprint.status === 'accepted' && content.status === 'published'
      && bodyAuthority
      && activity.sessionContentId === content._id && activity.objectiveId === objective._id
      && activity.blueprintRevisionId === blueprint._id && plan.blueprintRecordRevision === blueprint.recordRevision
      && session.studyPlanRevisionId === plan._id && content.studyPlanRevisionId === plan._id
      && content.blueprintRevisionId === blueprint._id && content.objectiveId === objective._id
      && learningVoid.activeBlueprintRevisionId === blueprint._id
      && (session.status === 'ready' || session.status === 'in_progress' || Boolean(completedFeedback))
      && (session.status !== 'in_progress' || session.startedSessionContentId === content._id && session.startedSessionContentRevision === content.revision)
    let readinessBlock: LearnSessionAdmissionBlock | undefined
    let continuationBlocked = false
    if (phaseDCanvasEnabled && current) {
      if (isTeachingOnlyPhaseDV2) {
        if (session.status === 'ready') {
          const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
            studySessionId: session._id,
            learningVoidId: learningVoid._id,
            blueprintRevisionId: blueprint._id,
            primaryObjectiveId: objective._id,
            expectedTeachingExecutionRef: session.teachingExecutionRef,
          })
          if (prereq.readiness.status !== 'ready') {
            readinessBlock = prereq.readiness
          }
        }
      }
      else if (session.status === 'ready') {
        const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
          flow: 'canvas',
          learningVoid,
          blueprintRevision: blueprint,
          studyPlan: stablePlan,
          studyPlanRevision: plan,
          studySession: session,
          primaryObjective: objective,
          sessionContent: content,
          expectedTeachingExecutionRef: session.teachingExecutionRef,
          requireRubricSnapshot: false,
        })
        if (admission.status === 'blocked') {
          readinessBlock = admission.block
        }
      }
      else if (session.status === 'in_progress') {
        if (!await isAdmittedSessionContinuationValid(ctx, userId, {
          learningVoid,
          blueprintRevision: blueprint,
          studyPlan: stablePlan,
          studyPlanRevision: plan,
          studySession: session,
          sessionContent: content,
        })) {
          continuationBlocked = true
        }
      }
      else if (isPhaseDV2 && session.status === 'completed') {
        if (!await isCompletedPhaseDCanvasSessionValid(ctx, userId, {
          learningVoid,
          blueprintRevision: blueprint,
          studyPlan: stablePlan,
          studyPlanRevision: plan,
          studySession: session,
          sessionContent: content,
          preverified: {
            liveFolder: true,
            planAuthority: true,
            contentEvidenceReady: content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION && contentEvidenceReady,
          },
        })) {
          continuationBlocked = true
        }
      }
    }
    const pausedPhaseD = isPhaseDV2 && thread.lifecycle === 'paused'
    let phaseDTeaching: PhaseDCanvasTeachingProjection | undefined
    let canvasTeachingProjection: Extract<LearnCanvasTeachingProjection, { status: 'available' }> | undefined
    let phaseDProjectionFailed = false
    if (isPhaseDV2 && phaseDCanvasEnabled && current && !continuationBlocked && readinessBlock === undefined && !pausedPhaseD) {
      const projected = await loadPhaseDCanvasProjectionForOwner(ctx, userId, {
        owner,
        session,
        plan,
        learningVoid,
        blueprint,
        objective,
        content,
        includeSavedResponse: options.includeSavedResponse,
        ...(guard ? { guard } : {}),
      })
      const apiProjection = projected
        ? buildCanvasTeachingProjection(projected, {
            threadId: thread._id,
            activityId: activity.activityId,
            sessionStatus: session.status,
          })
        : null
      if (!projected || !apiProjection) {
        phaseDProjectionFailed = true
      }
      else {
        phaseDTeaching = projected
        canvasTeachingProjection = apiProjection
      }
    }
    const rawPrompt = blocks.length <= 16 ? blocks.find(block => block.kind === 'independent_application')?.content : undefined
    const legacyCanvasEchoLeaked = !isPhaseDV2 && detectPrivateRubricEcho({
      rubrics: [content.assessmentRubricSnapshot, objective.assessmentContract],
      texts: [
        ...blocks.flatMap(block => block.content ? [{ label: `block:${block.kind}:${block.order}`, text: block.content }] : []),
        ...(activity.primitivePlan[0]?.type === 'cited_explanation'
          ? [
              { label: 'primitive:heading', text: activity.primitivePlan[0].props.heading },
              { label: 'primitive:explanation', text: activity.primitivePlan[0].props.explanation },
            ]
          : []),
        ...(activity.fallback?.body
          ? [{ label: 'fallback:body', text: activity.fallback.body }]
          : []),
      ],
    }).leaked
    const prompt = legacyCanvasEchoLeaked ? undefined : rawPrompt
    const evidenceAccepted = isTeachingOnlyPhaseDV2
      ? Boolean(phaseDTeaching && canvasTeachingProjection)
      : evidence?.integrityState === 'accepted'
    const status = pausedPhaseD
      ? 'paused' as const
      : !current || continuationBlocked || readinessBlock !== undefined || phaseDProjectionFailed || legacyCanvasEchoLeaked || !replay.ok || !evidenceAccepted || (!isPhaseDV2 && !prompt?.trim())
        ? 'blocked' as const
        : activity.status === 'eligible' && session.status === 'ready' ? 'ready' as const
          : activity.status === 'started' && session.status === 'in_progress' ? 'started' as const
            : activity.status === 'submitted' || activity.status === 'scoring' || activity.status === 'feedback' || activity.status === 'reconciling'
              ? activity.status
              : 'blocked' as const
    const recoveryState: AdaptiveEvidenceState = readinessBlock !== undefined ? 'blocked'
      : thread.evidenceState === 'invalidated' || evidence?.integrityState === 'deleted' || !replay.ok ? 'invalidated'
        : evidence?.integrityState === 'unavailable' || thread.evidenceState === 'unavailable' || continuationBlocked || phaseDProjectionFailed ? 'unavailable'
          : evidence?.integrityState === 'stale' || thread.evidenceState === 'stale' ? 'stale'
            : thread.evidenceState === 'preparing' ? 'preparing'
            : thread.evidenceState === 'blocked' || evidence?.integrityState === 'insufficient' || evidence?.integrityState === 'conflicting' ? 'blocked'
              : !current ? 'stale' : 'blocked'
    const phaseDExplanationSurface = phaseDTeaching?.surfaces.find(surface => surface.role === 'explanation_body')
    const phaseDPrimarySurface = phaseDTeaching?.surfaces[0]
    const phaseDSourceRefs = phaseDTeaching
      ? phaseDTeaching.releasedSourceSnapshotIds.map(id => String(id))
      : []
    const projectedPrimitive = (() => {
      if (status === 'blocked' || status === 'paused' || !replay.ok) return null
      if (!isPhaseDV2) return activity.primitivePlan[0]
      if (!phaseDExplanationSurface) return null
      const basePrimitive = activity.primitivePlan[0]
      if (basePrimitive?.type === 'cited_explanation') {
        return {
          ...basePrimitive,
          props: {
            ...basePrimitive.props,
            explanation: phaseDExplanationSurface.plainText.slice(0, 4000),
            sourceRefs: phaseDSourceRefs,
          },
        }
      }
      return null
    })()
    const projectedFallback = (() => {
      if (status === 'paused') {
        return { ...activity.fallback, title: 'Session paused', body: '', primaryAction: { type: 'continue_safe' as const, label: 'Resume' } }
      }
      if (!bodyAuthority || readinessBlock !== undefined || continuationBlocked || phaseDProjectionFailed || status === 'blocked') {
        return { ...activity.fallback, title: readinessBlock ? 'Prerequisites required' : 'Evidence unavailable', body: '', primaryAction: { type: 'continue_safe' as const, label: 'Continue' } }
      }
      if (isPhaseDV2) {
        return {
          ...activity.fallback,
          body: phaseDPrimarySurface ? phaseDPrimarySurface.plainText.slice(0, 4000) : '',
        }
      }
      return activity.fallback
    })()
    return {
      status, ownerId: owner._id, thread: { id: thread._id, outcome: thread.outcome ?? thread.originalNeed, intent: thread.intent, revision: thread.revision },
      recoveryState: status === 'blocked' ? recoveryState : null,
      recoveryEvidenceIssue: status === 'blocked' && readinessBlock === undefined && evidence?.integrityState === 'conflicting' ? 'conflict' as const
        : status === 'blocked' && readinessBlock === undefined && evidence?.integrityState === 'insufficient' ? 'gap' as const : null,
      recovery: status === 'blocked' ? adaptiveRecoveryCopy(recoveryState) : null,
      ...(readinessBlock ? { readiness: readinessBlock } : {}),
      ...(phaseDTeaching && canvasTeachingProjection && status !== 'blocked' && status !== 'paused'
        ? { phaseDTeaching, teachingProjection: canvasTeachingProjection }
        : {}),
      activity: { id: activity.activityId, status: activity.status, purpose: activity.purpose, reasonCode: activity.reasonCode,
        planRevision: activity.planRevision,
        draftKind: replay.ok && activity.primitivePlan.length === 1 && activity.primitivePlan[0]?.type === 'source_comparison' ? 'source_comparison' as const : null,
        evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1' as const,
          integrityState: status === 'blocked' || status === 'paused' ? 'blocked' as const : 'accepted' as const,
          sourceRefs: status === 'blocked' || status === 'paused'
            ? []
            : isPhaseDV2
              ? phaseDSourceRefs
              : [...new Set(activity.evidenceReferences.map(reference => String(reference.sourceSnapshotId)))].sort() },
        controls: projectAdaptiveControls({ activityClass: 'factual', activityStatus: status === 'blocked' || !sourceReady ? 'blocked' : activity.status, lifecycle: thread.lifecycle,
          evidenceReady: status !== 'blocked' && status !== 'paused' && sourceReady, sourceCount: isPhaseDV2 ? phaseDSourceRefs.length : new Set(activity.evidenceReferences.map(reference => String(reference.sourceSnapshotId))).size,
          currentTime: thread.availableTime,
          selected: selectedOverride?.option, fixedNextPlan: selectedOverride?.fixedNextPlan, reasonText: activity.reasonText,
          purpose: activity.purpose, reasonCode: activity.reasonCode, sourceState: activity.decisionInputs.sourceState }),
        primitive: projectedPrimitive,
        fallback: projectedFallback, requiredAction: activity.requiredAction },
      session: { studySessionId: session._id, revision: session.revision, contentRevision: content.revision,
        planRecordRevision: planCurrent?.recordRevision ?? plan.recordRevision, blueprintRecordRevision: blueprint.recordRevision,
        scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt ?? null,
        timezone: session.timezone ?? plan.timezone ?? 'UTC' },
      responsePrompt: isPhaseDV2 || status === 'blocked' || status === 'paused' ? null : prompt ?? null,
      savedResponse: !isPhaseDV2 && savedBodyAvailable && readinessBlock === undefined && !continuationBlocked && activity.submittedResponse !== undefined && activity.submittedConfidence !== undefined
        ? { response: activity.submittedResponse, confidence: activity.submittedConfidence }
        : null,
    }
}

export async function loadTreatmentReadyCanvasInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  threadId: Id<'learningThreads'>,
  teachingGuard: VersionedTeachingTxGuard,
  options: { includeSavedResponse?: boolean, onPhaseDFailClosed?: () => void } = {},
) {
  const scoped = createResponsePrivacyReadContext(ctx, userId).ctx
  return await privacyRead(
    scoped,
    userId,
    ['treatment-canvas-projection', threadId],
    null,
    readCtx => loadLegacyReadyCanvas(readCtx, userId, threadId, { ...options, teachingGuard }),
  )
}

export async function getTreatmentCanvasInTx(
  ctx: QueryCtx,
  userId: string,
  threadId: Id<'learningThreads'>,
  teachingGuard: VersionedTeachingTxGuard,
) {
  const projected = await loadTreatmentReadyCanvasInTx(ctx, userId, threadId, teachingGuard)
  if (!projected) return null
  const { phaseDTeaching: _internalPhaseDTeaching, activity, session, ...rest } = projected
  const rawPrimitive = activity.primitive
  const factualPrimitive = rawPrimitive && (
    rawPrimitive.type === 'cited_explanation'
    || rawPrimitive.type === 'worked_example'
    || rawPrimitive.type === 'independent_application'
    || rawPrimitive.type === 'source_comparison'
  )
    ? rawPrimitive
    : null
  return {
    ...rest,
    activity: {
      ...activity,
      primitive: factualPrimitive,
    },
    session: {
      ...session,
      planRecordRevision: session.planRecordRevision ?? 1,
    },
  }
}

const resolvedTodayCanvas = new WeakMap<QueryCtx['meta'], { threadId: Id<'learningThreads'>, opportunityId: Id<'learnAssessmentOpportunities'>, reference: string }>()

async function canvasAssessmentScope(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>, validateClaims = true,
  scoringSubmissionId?: Id<'learnResponses'>, onTeachingWithheld?: () => void) {
  const thread = await ctx.db.get(threadId)
  const activity = thread?.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
  if ((thread?.userId === userId && !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' }))
    || (activity?.userId === userId && !isLegacyTeachingAllowed([activity.teachingExecutionRef], { surface: 'canvas' }))) {
    onTeachingWithheld?.()
    return null
  }
  const content = activity?.sessionContentId ? await ctx.db.get(activity.sessionContentId) : null
  const legacy = legacyLearnSessionReads(ctx)
  const priorIncomplete = legacy.incomplete
  const session = content ? await getLearnSession(ctx, content.studySessionId, legacy) : null
  if (legacy.incomplete !== priorIncomplete) throwLearnReadBudgetExceeded()
  const opportunityId = session?.assessmentOpportunityId ?? content?.assessmentOpportunityId
  const opportunity = opportunityId ? await ctx.db.get(opportunityId) : null
  if ((content?.userId === userId && !isLegacyTeachingAllowed([content.teachingExecutionRef], { surface: 'canvas' }))
    || (session?.userId === userId && !isLegacyTeachingAllowed([session.teachingExecutionRef], { surface: 'canvas' }))
    || (opportunity?.userId === userId && !isLegacyTeachingAllowed([opportunity.teachingExecutionRef], { surface: 'canvas' }))) {
    onTeachingWithheld?.()
    return null
  }
  const endedAfterSeal = opportunity?.userId === userId && thread?.userId === userId && thread.lifecycle === 'ended'
    && scoringSubmissionId !== undefined && opportunity.submissionId === scoringSubmissionId
    && matchesEndedSealedCanvasThread(opportunity, thread, await ctx.db.get(scoringSubmissionId))
  if (thread?.userId === userId && activity?.userId === userId
    && activity.threadId === threadId && opportunity?.userId === userId
    && opportunity.todayAdmission === 'open' && opportunity.contextPins.kind === 'session'
    && opportunity.contextPins.canvas?.threadId === threadId && opportunity.contextPins.canvas.activityId === activity._id) {
    resolvedTodayCanvas.set(ctx.meta, { threadId, opportunityId: opportunity._id, reference: opportunity.delayedCheckId })
  }
  if (!thread || !activity || !content || !session || !opportunity
    || [thread, activity, content, session, opportunity].some(row => row.userId !== userId)
    || thread.authorityKind !== 'v2_mission' || thread.deletionStartedAt !== undefined
    || thread.currentActivityId !== activity._id || activity.threadId !== thread._id || activity.activityClass !== 'factual'
    || ['ended', 'replaced', 'blocked'].includes(activity.status) || thread.lifecycle === 'rollback' || thread.lifecycle === 'ended' && !endedAfterSeal
    || thread.learningVoidId !== opportunity.learningVoidId || activity.learningVoidId !== opportunity.learningVoidId
    || activity.blueprintRevisionId !== opportunity.blueprintRevisionId || activity.objectiveId !== opportunity.objectiveId
    || !assessmentContentBound(session, content, opportunity) || session.assessmentOpportunityId !== opportunity._id
    || content.objectiveId !== opportunity.objectiveId || content.blueprintRevisionId !== opportunity.blueprintRevisionId
    || opportunity.contextPins.kind !== 'session' || !await hasAdaptiveExperienceAccess(ctx, userId)) return null
  if ((hasStoredPilotScope(thread) || hasStoredPilotScope(opportunity)) && await isRetiringPilot(ctx, { learningVoidId: opportunity.learningVoidId }, userId)) return null
  const [learningVoid, blueprint] = await Promise.all([ctx.db.get(opportunity.learningVoidId), ctx.db.get(opportunity.blueprintRevisionId)])
  if ((learningVoid?.userId === userId && !isLegacyTeachingAllowed([learningVoid.teachingExecutionRef], { surface: 'canvas' }))
    || (blueprint?.userId === userId && !isLegacyTeachingAllowed([blueprint.teachingExecutionRef], { surface: 'canvas' }))) {
    onTeachingWithheld?.()
    return null
  }
  const pins = opportunity.contextPins
  const canvas = pins.canvas
  if (!canvas || canvas.activityId !== activity._id
    || !matchesLearnCanvasThreadRevision(thread, canvas) && !endedAfterSeal || canvas.activityRevision !== activity.planRevision
    || canvas.planVersion !== activity.planVersion || canvas.replayVersion !== activity.replayVersion
    || canvas.rendererVersion !== activity.rendererVersion || canvas.evaluationVersion !== activity.evaluationContract.version
    || pins.studySessionId !== session._id || pins.sessionContentId !== content._id
    || pins.contentRevision !== content.revision || pins.contentInputDigest !== content.inputDigest
    || pins.generatorVersion !== content.generatorVersion || pins.studyPlanRevisionId !== session.studyPlanRevisionId
    || pins.studyPlanRevisionId !== content.studyPlanRevisionId) return null
  if (!opportunity.submissionId && await usesTodayAdmission(ctx, opportunity)) {
    const { entry } = await readTodayAdmission(ctx, userId, opportunity)
    return entry?.surface === 'canvas' ? { thread, activity, content, session, opportunity } : null
  }
  if (opportunity.assessmentPins.kind === 'measurement') {
    const reference = readAdaptiveAssessmentReference(activity)
    const itemPins = opportunity.assessmentPins.itemPins
    const item = await ctx.db.get(itemPins.itemId)
    if (!reference || reference.assessmentOpportunityId !== opportunity._id || reference.deliveryGrantId !== (opportunity.deliveryGrantId ?? null)
      || reference.item.itemId !== itemPins.itemId || reference.item.itemRevision !== itemPins.itemRevision
      || reference.item.promptDigest !== itemPins.promptDigest || !item || item.userId !== userId
      || await privacyDigest(reference.responseSpec) !== await privacyDigest(item.responseSpec)) return null
    if (!validateClaims) return { thread, activity, content, session, opportunity }
    const claims = await readMeasurementClaims(ctx, userId, itemPins.itemId, 32)
    if (!claims.length || claims.length > 32 || reference.claims.length !== claims.length
      || claims.some((claim, index) => claim.evidenceStatus !== 'available' || claim.invalidatedAt !== undefined
        || reference.claims[index]?.claimId !== claim._id || reference.claims[index]?.revision !== claim.revision
        || reference.claims[index]?.claimDigest !== claim.claimDigest)) return null
  }
  return { thread, activity, content, session, opportunity }
}

async function canvasPilotAllowed(ctx: QueryCtx | MutationCtx, userId: string, scope: NonNullable<Awaited<ReturnType<typeof canvasAssessmentScope>>>) {
  const { opportunity, activity } = scope
  const pins = opportunity.contextPins
  const canvas = pins.kind === 'session' ? pins.canvas : null
  return Boolean(canvas && await canvasPilotDecision(ctx, userId, opportunity.scoringBinding, activity.contractVersion,
    activity.evaluationContract.version, canvas.pilotConfigurationVersion, hasStoredPilotScope(opportunity) ? opportunity.learningVoidId : undefined))
}

function canvasAssessmentUngranted(opportunity: Doc<'learnAssessmentOpportunities'>) {
  return !opportunity.deliveryGrantId && !opportunity.submissionId && opportunity.pilotLearnerCancelledAt === undefined && opportunity.phase === 'ready'
}

async function canvasAssessmentReplayAllowed(scope: NonNullable<Awaited<ReturnType<typeof canvasAssessmentScope>>>) {
  if (scope.opportunity.assessmentPins.kind !== 'measurement' && !canvasAssessmentUngranted(scope.opportunity))
    return (await replayAdaptiveActivityPlan(storedPlan(scope.activity))).ok
  return !!await readVerifiedCanvasAssessmentReference(scope.activity, scope.opportunity.deliveryGrantId ?? null)
}

async function canvasAssessmentStartReason(ctx: QueryCtx | MutationCtx, userId: string,
  scope: NonNullable<Awaited<ReturnType<typeof canvasAssessmentScope>>>, expectedSessionRevision = scope.session.revision,
  attachment?: Awaited<ReturnType<typeof canvasAssessmentAttachmentScope>>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return 'disabled'
  if (isLearnCanvasAssessmentPaused(scope.thread, scope.opportunity)) return 'lifecycle_unavailable'
  if (!canvasAssessmentUngranted(scope.opportunity)) return 'assessment_unavailable'
  const ready = attachment ?? await canvasAssessmentAttachmentScope(ctx, userId, scope.session._id)
  if (!ready.ok) return ready.reasonCode
  if (ready.admittedThreadId) {
    if (ready.admittedThreadId !== scope.thread._id) return 'canvas_not_admitted'
  } else {
    const linked = await findCurrentAdaptiveActivityForSessionContent(ctx, userId, ready.content._id)
    if (linked?.thread._id !== scope.thread._id || linked.activity._id !== scope.activity._id) return 'canvas_not_admitted'
    if (!await canvasPilotAllowed(ctx, userId, scope)) return 'canvas_not_admitted'
    if (!await canvasAssessmentReplayAllowed(scope)) return 'disclosure_unknown'
  }
  if (scope.session.revision !== expectedSessionRevision || scope.session.status !== 'ready') return 'session_unavailable'
  return await readLearnAssessmentGrantReason(ctx, userId, scope.opportunity._id, 'canvas', scope.opportunity.revision)
}

function canvasAssessmentPurpose(opportunity: Doc<'learnAssessmentOpportunities'>, stored = false) {
  const kind = opportunity.purpose.kind
  if ((stored || LEARN_MEASUREMENT_CAPABILITIES.responses) && isLearnCanvasAssessmentPurpose(kind)) {
    return { assessmentPurpose: kind }
  }
  return {}
}

function canvasAssessmentReference(opportunity: Doc<'learnAssessmentOpportunities'>, stored = false) {
  if ((stored || LEARN_MEASUREMENT_CAPABILITIES.responses) && isLearnCanvasAssessmentPurpose(opportunity.purpose.kind)) {
    return { checkReference: opportunity.delayedCheckId }
  }
  return {}
}

async function savedCanvasCheckForOwner(ctx: QueryCtx | MutationCtx, userId: string, opportunity: Doc<'learnAssessmentOpportunities'>,
  surface: 'canvas' | 'today_pointer') {
  if (opportunity.userId !== userId || !isLegacyTeachingAllowed([opportunity.teachingExecutionRef], { surface: 'canvas' }) || !opportunity.submissionId
    || opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas
    || !isLearnCanvasAssessmentPurpose(opportunity.purpose.kind)) return null
  ctx = measurementReadContext(ctx, userId)
  return await privacyRead(ctx, userId, ['saved-canvas-check', opportunity._id, opportunity.revision, surface], null, async ctx => {
    if (hasStoredPilotScope(opportunity) && await isRetiringPilot(ctx, { learningVoidId: opportunity.learningVoidId }, userId)) return null
    const response = await ctx.db.get(opportunity.submissionId!)
    if (!response || response.userId !== userId || !isLegacyTeachingAllowed([response.teachingExecutionRef], { surface: 'canvas' }) || response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)
      || response.assessmentOpportunityId !== opportunity._id || response.flow !== 'canvas'
      || response.contextPins.kind !== 'session' || !response.contextPins.canvas
      || opportunity.contextPins.kind !== 'session' || response.contextPins.canvas.threadId !== opportunity.contextPins.canvas?.threadId) return null
    if (!await resolveStoredMeasurementWork(ctx, { userId, assessment: opportunity, response })) return null
    const pins = response.contextPins
    const thread = await ctx.db.get(pins.canvas!.threadId)
    if (!thread || thread.userId !== userId || thread.authorityKind !== 'v2_mission' || thread.deletionStartedAt !== undefined
      || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
    const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
    const canvasNativeReceipt = surface === 'canvas' && assignment?.flow === 'v2_canvas' && assignment.entryPoint === 'canvas'
    if (!canvasNativeReceipt && !todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return null
    let body: LearnCanvasCheckReceipt['body'] = { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }
    let confidence: number | undefined
    try {
      const own = await getLearnResponseStateForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id }, response._id)
      if (own.status === 'available' && own.work?.submissionId === response._id) { body = own.work.body; confidence = own.work.confidence }
    } catch (error) {
      if (!(error instanceof LearnAccessError)) throw error
    }
    const terminal = ['invalid', 'cancelled', 'abandoned'].includes(opportunity.phase)
    const separation = terminal ? 'unavailable' : await pilotCheckSeparationStatus(ctx, userId, opportunity)
    if (separation === 'incomplete') return null
    const revoked = separation === 'unavailable'
      || !assignment || assignment.userId !== userId || assignment.status !== 'admitted'
      || learnAssessmentBoundSurface(assignment.status === 'admitted' ? assignment : null, opportunity.contextPins) !== 'canvas'
      || assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined
      || opportunity.evidenceStatus !== 'available' || opportunity.invalidatedAt !== undefined
      || response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined
      || response.currentEligibility !== 'eligible' || response.validitySnapshot.status !== 'valid' || !response.validitySnapshot.measurementEligible
      || thread.evidenceState === 'invalidated' || ['ended', 'rollback'].includes(thread.lifecycle)
      || !await hasAdaptiveExperienceAccess(ctx, userId)
    const itemPins = opportunity.assessmentPins.kind === 'measurement' ? learnMeasurementItemPinsSchema.safeParse(opportunity.assessmentPins.itemPins) : null
    const reason = revoked ? 'closed' : await measurementScopeReason(ctx, userId, opportunity)
      ?? (itemPins?.success ? await measurementItemReason(ctx, userId, itemPins.data, opportunity, opportunity.scoringBinding) : 'pins_mismatch')
    let state: LearnCanvasCheckReceipt['state'] = 'closed'
    let result: Extract<LearnCanvasCheckReceipt, { state: 'result_ready' }>['result'] | undefined
    if (!reason) {
      const claimedResult = !!opportunity.authoritativeAttemptId || ['scored_pass', 'scored_fail'].includes(opportunity.phase)
      const attempt = opportunity.authoritativeAttemptId ? await ctx.db.get(opportunity.authoritativeAttemptId) : null
      const committed = attempt?.userId === userId && attempt.submissionId === response._id
        && isLegacyTeachingAllowed([attempt.teachingExecutionRef], { surface: 'canvas' })
        && typeof attempt.scoreCommittedAt === 'number' && Number.isFinite(attempt.scoreCommittedAt) && attempt.scoreCommittedAt >= 0
        && typeof attempt.serverScorePercent === 'number' && Number.isFinite(attempt.serverScorePercent)
        && attempt.serverScorePercent >= 0 && attempt.serverScorePercent <= 100
      let saved: Awaited<ReturnType<typeof readSavedLearnScoringState>> | null = null
      if (!claimedResult || committed) {
        try { saved = await readSavedLearnScoringState(ctx, userId, response._id) }
        catch (error) {
          if (error instanceof ConvexError && error.data === SEPARATION_VERIFICATION_INCOMPLETE) return null
          if (!(error instanceof LearnScoringInputError) && !(error instanceof MeasurementItemBoundsError) && !(error instanceof LearnAccessError)) throw error
        }
      }
      state = opportunity.phase === 'reconciliation_required' ? 'result_unconfirmed'
        : saved?.status === 'scored' ? 'result_ready'
          : claimedResult ? 'result_unconfirmed'
            : saved?.status === 'reconciliation_required' ? 'result_unconfirmed'
              : saved?.status === 'scoring_pending' || saved?.status === 'retryable_failure' ? 'saved_scoring' : 'closed'
      if (state === 'saved_scoring' && opportunity.scoringJobId) {
        const job = await ctx.db.get(opportunity.scoringJobId)
        const limit = ADAPTIVE_V2_PILOT_MANIFEST.limits.maxDispatchAttemptsPerJob
        if (job && (job.attempts ?? 0) >= limit) {
          const executions = await ctx.db.query('learnScoringExecutions').withIndex('by_userId_and_jobId_and_dispatchOrdinal', q =>
            q.eq('userId', userId).eq('jobId', job._id)).take(limit + 1)
          if (executions.length > limit) throw new LearnScoringInputError('Learn execution inventory exceeds its bound')
          const verified = executions.some(row => row.outcome === 'validated' && !row.authoritativeAttemptId)
          if (!verified && job.status !== 'running') state = 'closed'
        }
      }
      if (state === 'result_ready' && saved?.status === 'scored') result = saved.result
    }
    const receipt = learnCanvasCheckReceiptSchema.parse({ version: LEARN_CANVAS_CHECK_RECEIPT_VERSION,
      ...canvasAssessmentPurpose(opportunity, true),
      reference: opportunity.delayedCheckId, state, submissionId: response._id, acceptedAt: response.acceptedAt,
      ...(confidence === undefined ? {} : { confidence }), ...(result === undefined ? {} : { result }), body })
    return { thread, response, opportunity, receipt, canvasNativeReceipt }
  })
}

async function savedCanvasCheckForThread(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>, reference?: string) {
  if (reference !== undefined && (!reference.length || reference.length > 256)) return null
  const thread = await ctx.db.get(threadId)
  if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || thread.authorityKind !== 'v2_mission'
    || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
  if (thread.learningVoidId && hasStoredPilotScope(thread) && await isRetiringPilot(ctx, { learningVoidId: thread.learningVoidId }, userId)) return null
  if (reference !== undefined) {
    const opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('delayedCheckId', reference)).unique()
    if (!opportunity || !isLegacyTeachingAllowed([opportunity.teachingExecutionRef], { surface: 'canvas' })
      || opportunity.contextPins.kind !== 'session' || opportunity.contextPins.canvas?.threadId !== threadId) return null
    const refActivity = await ctx.db.get(opportunity.contextPins.canvas.activityId)
    if (refActivity?.userId === userId && !isLegacyTeachingAllowed([thread.teachingExecutionRef, refActivity.teachingExecutionRef], { surface: 'canvas' })) return null
    return await savedCanvasCheckForOwner(ctx, userId, opportunity, 'canvas')
  }
  const activity = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
  if (activity && activity.userId === userId && !isLegacyTeachingAllowed([activity.teachingExecutionRef], { surface: 'canvas' })) return null
  const content = activity?.userId === userId && activity.sessionContentId ? await ctx.db.get(activity.sessionContentId) : null
  const opportunity = content?.userId === userId && content.assessmentOpportunityId ? await ctx.db.get(content.assessmentOpportunityId) : null
  if (opportunity?.submissionId) return await savedCanvasCheckForOwner(ctx, userId, opportunity, 'canvas')
  const responses = await ctx.db.query('learnResponses').withIndex('by_userId_and_contextPins_canvas_threadId_and_acceptedAt', q =>
    q.eq('userId', userId).eq('contextPins.canvas.threadId', threadId)).order('desc').take(4)
  for (const response of responses) {
    if (!('assessmentOpportunityId' in response) || !isLegacyTeachingAllowed([response.teachingExecutionRef], { surface: 'canvas' })) continue
    const previous = await ctx.db.get(response.assessmentOpportunityId)
    const saved = previous && await savedCanvasCheckForOwner(ctx, userId, previous, 'canvas')
    if (saved) return saved
  }
  return null
}

export async function projectVerifiedTodayCanvasCheckPointer(ctx: QueryCtx | MutationCtx, userId: string,
  row: Doc<'learnAssessmentOpportunities'>, pointerVersion: string = LEARN_TODAY_CHECK_POINTER_LEGACY_VERSION) {
  const threadId = row.contextPins.kind === 'session' ? row.contextPins.canvas?.threadId : undefined
  if (!threadId) throw new Error('Verified Today Canvas check has no thread')
  const label = await todayCheckLabel(ctx, userId, row, pointerVersion, true).catch((error: unknown) => {
    if (!isLearnReadIncomplete(error)) throw error
    return todayCanvasChecksEnabled() && pointerVersion === LEARN_TODAY_CHECK_POINTER_VERSION
      ? { version: LEARN_TODAY_CHECK_POINTER_VERSION, timing: 'earlier' as const } : { version: LEARN_TODAY_CHECK_POINTER_LEGACY_VERSION }
  })
  return learnTodayCheckPointerSchema.parse({ ...label, reference: row.delayedCheckId, state: 'ready',
    destination: { kind: 'canvas', threadId, route: learnTodayCheckRoute(threadId, row.delayedCheckId) } })
}

export async function readCanvasCheckPointerForOwner(ctx: QueryCtx | MutationCtx, userId: string,
  opportunity: Doc<'learnAssessmentOpportunities'>,
  pointerVersion: typeof LEARN_TODAY_CHECK_POINTER_VERSION | typeof LEARN_TODAY_CHECK_POINTER_LEGACY_VERSION = LEARN_TODAY_CHECK_POINTER_LEGACY_VERSION): Promise<LearnTodayCheckPointer | null> {
  if (opportunity.pilotLearnerCancelledAt !== undefined || opportunity.userId !== userId || !isLegacyTeachingAllowed([opportunity.teachingExecutionRef], { surface: 'canvas' }) || opportunity.contextPins.kind !== 'session'
    || !opportunity.contextPins.canvas || !isLearnCanvasAssessmentPurpose(opportunity.purpose.kind)) return null
  ctx = measurementReadContext(ctx, userId)
  if (opportunity.submissionId) {
    const saved = await savedCanvasCheckForOwner(ctx, userId, opportunity, 'today_pointer')
    if (!saved) return null
    const threadId = saved.thread._id
    return learnTodayCheckPointerSchema.parse({ ...await todayCheckLabel(ctx, userId, opportunity, pointerVersion), reference: opportunity.delayedCheckId,
      state: saved.receipt.state, destination: { kind: 'canvas', threadId, route: learnTodayCheckRoute(threadId, opportunity.delayedCheckId) } })
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  if (await usesTodayAdmission(ctx, opportunity)) {
    const admission = await readTodayAdmission(ctx, userId, opportunity)
    if (admission.reason === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
    if (!admission.entry || admission.entry.surface !== 'canvas' || admission.paused) return null
    return await projectVerifiedTodayCanvasCheckPointer(ctx, userId, opportunity, pointerVersion)
  }
  const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
  const pilot = hasStoredPilotScope(opportunity)
  if (pilot) {
    if (assignment?.status !== 'admitted' || assignment.learningVoidId !== opportunity.learningVoidId
      || opportunity.contextPins.canvas.planVersion !== ADAPTIVE_ACTIVITY_PLAN_VERSION
      || hasUnresolvedPilotDeliveryLoss(opportunity, Date.now())) return null
  } else if (!todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return null
  const scope = await canvasAssessmentScope(ctx, userId, opportunity.contextPins.canvas.threadId, false)
  if (!scope || scope.opportunity._id !== opportunity._id || isLearnCanvasAssessmentPaused(scope.thread, scope.opportunity) || !await canvasPilotAllowed(ctx, userId, scope)
    || await measurementScopeReason(ctx, userId, opportunity)) return null
  if (opportunity.assignmentId && (!assignment || assignment.userId !== userId || assignment.status !== 'admitted'
    || learnAssessmentBoundSurface(assignment, opportunity.contextPins) !== 'canvas')) return null
  if (!await resolveStoredMeasurementWork(ctx, { userId, assessment: opportunity, session: scope.session, assignment, canvas: scope })) return null
  if (!await canvasAssessmentReplayAllowed(scope)) return null
  let available = opportunity.evidenceStatus === 'available' && opportunity.invalidatedAt === undefined
  if (opportunity.assessmentPins.kind === 'measurement') {
    const pins = opportunity.assessmentPins.itemPins
    const item = await ctx.db.get(pins.itemId)
    const family = await ctx.db.get(pins.familyId)
    const protocol = getFrozenLearnMeasurementProtocol()
    available &&= !!item?.prompt?.trim() && item.status === 'published' && item.evidenceStatus === 'available' && item.invalidatedAt === undefined
      && item.revision === pins.itemRevision && item.promptDigest === pins.promptDigest && item.familyId === pins.familyId
      && item.familyRevision === pins.familyRevision && family?.userId === userId && family.revision === pins.familyRevision
      && family.evidenceStatus === 'available' && family.invalidatedAt === undefined && ['provisional_equivalent', 'empirically_supported'].includes(family.status)
      && assignment?.status === 'admitted' && protocol !== null && assignment.protocolVersion === protocol.version && assignment.epoch === protocol.epoch
      && protocol.flows.includes(assignment.flow)
  }
  if (!available || opportunity.operationalEligibility !== 'eligible' || !['ready', 'test_open'].includes(opportunity.phase)
    || Date.now() < opportunity.openAt || Date.now() >= opportunity.closeAt) return null
  const phase = 'ready' as const
  if (phase === 'ready') {
    const playable = await privacyRead(ctx, userId, ['canvas-check-playable', opportunity._id, opportunity.revision], false, async ctx => {
      if (!LEARN_MEASUREMENT_CAPABILITIES.delivery) return false
      const current = await canvasAssessmentScope(ctx, userId, scope.thread._id)
      if (!current || current.content.status !== 'published' || !current.content.inputDigest || !current.content.generatorVersion
        || !opportunity.deliveryGrantId && current.session.status !== 'ready') return false
      if (opportunity.assessmentPins.kind === 'measurement') {
        const parsed = learnMeasurementItemPinsSchema.safeParse(opportunity.assessmentPins.itemPins)
        if (!parsed.success) return false
        const pins = parsed.data
        const item = await ctx.db.get(pins.itemId)
        if (!item || item.responseSpec.kind !== 'bounded_rubric' || !assessmentPrimitive(item.prompt).ok
          || await measurementItemReason(ctx, userId, pins, opportunity, opportunity.scoringBinding)) return false
      }
      const state = await readLearnAssessmentStateForOwner(ctx, userId, opportunity._id, 'canvas', pilot ? true : undefined)
      return state.status === 'available' && (opportunity.deliveryGrantId ? state.capabilities.canSubmit : state.capabilities.canDeliver)
    })
    if (!playable) return null
  }
  const threadId = scope.thread._id
  return learnTodayCheckPointerSchema.parse({ ...await todayCheckLabel(ctx, userId, opportunity, pointerVersion), reference: opportunity.delayedCheckId,
    state: phase, destination: { kind: 'canvas', threadId, route: learnTodayCheckRoute(threadId, opportunity.delayedCheckId) } })
}

async function canvasPilotDecision(ctx: QueryCtx | MutationCtx, userId: string, binding: Doc<'learnAssessmentOpportunities'>['scoringBinding'],
  contractVersion: string, evaluationVersion: string, manifestVersion: string | undefined, pilotVoid?: Id<'learningVoids'>) {
  if (pilotVoid) {
    const model = binding.kind === 'model' ? binding.requestedModel : ''
    return await pilotCanvasManifestAllows(ctx, { userId, learningVoidId: pilotVoid }, model,
      { version: manifestVersion, contract: contractVersion, evaluation: evaluationVersion })
  }
  return await todayCanvasPilotDecision(userId, binding, contractVersion, evaluationVersion, manifestVersion)
}

async function readCanvasAssessmentTarget(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>) {
  const thread = await ctx.db.get(threadId)
  if (thread?.userId !== userId) return null
  const activity = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
  const content = activity?.userId === userId && activity.sessionContentId ? await ctx.db.get(activity.sessionContentId) : null
  const session = content?.userId === userId ? await getLearnSession(ctx, content.studySessionId) : null
  return { thread, session, present: Boolean(session?.assessmentOpportunityId || content?.assessmentOpportunityId || session?.assessmentPurpose
    || content?.assessmentPurpose || activity?.reasonCode === 'assessment_check' || LEARN_MEASUREMENT_CAPABILITIES.responses && session?.placementKind === 'retained_review') }
}

async function hasCanvasAssessment(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>) {
  return (await readCanvasAssessmentTarget(ctx, userId, threadId))?.present === true
}

type LegacyCanvasProjection = NonNullable<Awaited<ReturnType<typeof loadLegacyReadyCanvas>>>
type CanvasProjection = Omit<LegacyCanvasProjection, 'session' | 'status'> & {
  status: LegacyCanvasProjection['status'] | 'paused',
  session: Omit<LegacyCanvasProjection['session'], 'scheduledStartAt' | 'timezone'> & { scheduledStartAt: number | null, timezone: string | null },
  phaseDTeaching?: PhaseDCanvasTeachingProjection,
  teachingProjection?: LearnCanvasTeachingProjection,
  checkReceipt?: LearnCanvasCheckReceipt,
  declaredStimulus?: string | null,
  responseSpec?: Extract<LearnV2AssessmentDelivery, { status: 'delivered' }>['responseSpec'] | null,
  assessment?: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, phase: Doc<'learnAssessmentOpportunities'>['phase'], revision: number,
    submissionId: Id<'learnResponses'> | null, bodyAvailability: string, currentEligibility: string,
    reasonCode: string | null, observations?: 'no_observations', checkTiming?: LearnCanvasCheckTiming,
    assessmentPurpose?: LearnCanvasCheckReceipt['assessmentPurpose'], checkReference?: string },
}

function assessmentPrimitive(prompt: string | undefined) {
  return validateAdaptiveActivityPrimitive({ type: 'independent_application', action: 'submit_response',
    props: { prompt, responseFormat: 'short_text', draftPersistence: false } })
}

async function loadSavedCheckCanvas(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>,
  options: { includeSavedResponse?: boolean, checkReference?: string, includeStartReason?: boolean, onPhaseDFailClosed?: () => void } = {}): Promise<CanvasProjection | null> {
  if (options.includeStartReason) ctx = measurementReadContext(ctx, userId)
  const saved = await savedCanvasCheckForThread(ctx, userId, threadId, options.checkReference)
  if (!saved) return null
  ctx = measurementReadContext(ctx, userId)
  const { thread, response, opportunity, canvasNativeReceipt } = saved
  if (response.contextPins.kind !== 'session' || !response.contextPins.canvas) return null
  const pins = response.contextPins
  const [owner, activity, session, content] = await Promise.all([
    ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique(),
    ctx.db.get(pins.canvas!.activityId), getLearnSession(ctx, pins.studySessionId),
    ctx.db.get(pins.sessionContentId),
  ])
  if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
  if (session && shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
    options.onPhaseDFailClosed?.()
    return null
  }
  const timing = await canvasCheckTiming(ctx, userId, opportunity)
  const assessmentPurpose = canvasAssessmentPurpose(opportunity, true)
  const baseReceipt = options.includeSavedResponse === false ? learnCanvasCheckReceiptSchema.parse({
    version: saved.receipt.version, reference: saved.receipt.reference, state: saved.receipt.state,
    ...assessmentPurpose,
    submissionId: response._id, acceptedAt: response.acceptedAt,
    ...(saved.receipt.state === 'result_ready' ? { result: saved.receipt.result } : {}),
    body: { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' },
  }) : saved.receipt
  const receipt = learnCanvasCheckReceiptSchema.parse({ ...baseReceipt, ...timing,
    ...(canvasNativeReceipt || todayCanvasChecksEnabled()
      ? { postSealReference: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: opportunity._id } } : {}) })
  const status = receipt.state === 'closed' ? 'blocked' as const
    : receipt.state === 'result_unconfirmed' ? 'reconciling' as const
      : receipt.state === 'result_ready' ? 'feedback' as const
        : opportunity.phase === 'scoring_pending' ? 'scoring' as const : 'submitted' as const
  const purpose = 'Complete the assigned check.'
  const ownedActivity = activity?.userId === userId && activity.threadId === threadId ? activity : null
  const ownedSession = session?.userId === userId ? session : null
  const payload = receipt.body.bodyAvailability === 'available' ? receipt.body.payload : null
  const recoverable = receipt.state === 'closed' || receipt.state === 'result_unconfirmed'
  return {
    status, ownerId: owner._id, checkReceipt: receipt,
    thread: { id: thread._id, outcome: 'Assigned check', intent: thread.intent, revision: thread.revision },
    recoveryState: receipt.state === 'closed' ? 'invalidated' : null, recoveryEvidenceIssue: null, recovery: null,
    activity: { id: ownedActivity?.activityId ?? String(pins.canvas!.activityId), status: 'blocked', purpose, reasonCode: 'assessment_check',
      planRevision: pins.canvas!.activityRevision, draftKind: null,
      evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1', integrityState: 'blocked', sourceRefs: [] },
      controls: projectAdaptiveControls({ activityClass: 'factual', activityStatus: 'blocked', lifecycle: thread.lifecycle,
        evidenceReady: false, sourceCount: 0, currentTime: thread.availableTime, purpose, reasonCode: 'assessment_check', sourceState: 'blocked' }),
      primitive: null,
      fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', testId: 'learn-activity-fallback',
        title: 'Assigned check', body: '', primaryAction: { type: 'continue_safe', label: 'Continue' } },
      requiredAction: { kind: 'submit_response', label: 'Submit response' } },
    session: { studySessionId: pins.studySessionId, revision: ownedSession?.revision ?? pins.sessionRevision,
      contentRevision: pins.contentRevision, planRecordRevision: pins.planRecordRevision, blueprintRecordRevision: response.blueprintRecordRevision,
      scheduledStartAt: ownedSession?.scheduledStartAt ?? null, scheduledEndAt: ownedSession?.scheduledEndAt ?? null, timezone: ownedSession?.timezone ?? null },
    responsePrompt: null, declaredStimulus: null, responseSpec: null,
    savedResponse: receipt.confidence !== undefined && (payload?.kind === 'text' || payload?.kind === 'source_comparison')
      ? { response: payload.kind === 'text' ? payload.text : encodeSourceComparisonResponse(payload.sourceRef, payload.comparison), confidence: receipt.confidence } : null,
    ...(!recoverable ? { assessment: { assessmentOpportunityId: opportunity._id, phase: opportunity.phase, revision: opportunity.revision,
      submissionId: response._id, bodyAvailability: receipt.body.bodyAvailability, currentEligibility: response.currentEligibility, reasonCode: null, ...timing, ...assessmentPurpose, ...canvasAssessmentReference(opportunity, true) } } : {}),
  }
}

async function loadAssessmentCanvas(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>, options: { includeSavedResponse?: boolean, includeStartReason?: boolean, onPhaseDFailClosed?: () => void }): Promise<CanvasProjection | null> {
  const scope = await canvasAssessmentScope(ctx, userId, threadId)
  if (!scope) return null
  const { thread, activity, session, content, opportunity } = scope
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
  if (shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
    options.onPhaseDFailClosed?.()
    return null
  }
  const phaseDCanvasEnabled = resolveCallerPhaseDEligibility(owner, 'canvas').phaseDEnabled
  const isPhaseDAssessmentSession = phaseDCanvasEnabled
    && !isMeasurementOnlyPurpose(opportunity.purpose.kind)
    && isProspectivePhaseDSession(session, content)
  const isOrdinaryPhaseDCanvasAssessment = isPhaseDAssessmentSession && session.canvasColdCheckId === undefined
  const replay = await replayAdaptiveActivityPlan(storedPlan(activity))
  const allowed = LEARN_MEASUREMENT_CAPABILITIES.responses && replay.ok
    && (!opportunity.submissionId && opportunity.todayAdmission === 'open' || await canvasPilotAllowed(ctx, userId, scope))
  const ungranted = canvasAssessmentUngranted(opportunity)
  const paused = isLearnCanvasAssessmentPaused(thread, opportunity) || (isPhaseDAssessmentSession && thread.lifecycle === 'paused')
  let readinessBlock: LearnSessionAdmissionBlock | undefined
  let continuationBlocked = false
  let phaseDScopeRecords: {
    planRev: Doc<'studyPlanRevisions'>
    stablePlan: Doc<'studyPlans'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
  } | null = null
  if (
    phaseDCanvasEnabled
    && !isMeasurementOnlyPurpose(opportunity.purpose.kind)
  ) {
    ctx = options.includeStartReason || !ungranted
      ? measurementReadContext(ctx, userId)
      : responsePrivacyReadContext(ctx, userId)
    const planRev = await ctx.db.get(session.studyPlanRevisionId)
    const stablePlan = planRev ? await ctx.db.get(planRev.studyPlanId) : null
    const learningVoid = await ctx.db.get(opportunity.learningVoidId)
    const blueprint = await ctx.db.get(opportunity.blueprintRevisionId)
    const objective = await ctx.db.get(session.primaryObjectiveId)
    if (!planRev || !stablePlan || !learningVoid || !blueprint || !objective
      || planRev.userId !== userId || stablePlan.userId !== userId || learningVoid.userId !== userId || blueprint.userId !== userId || objective.userId !== userId) {
      return null
    }
    phaseDScopeRecords = { planRev, stablePlan, learningVoid, blueprint, objective }
    if (session.status === 'ready') {
      const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
        flow: 'canvas',
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: planRev,
        studySession: session,
        primaryObjective: objective,
        sessionContent: content,
        expectedTeachingExecutionRef: session.teachingExecutionRef,
      })
      if (admission.status === 'blocked') {
        readinessBlock = admission.block
      }
    }
    else if (session.status === 'in_progress') {
      if (!await isAdmittedSessionContinuationValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: planRev,
        studySession: session,
        sessionContent: content,
      })) {
        continuationBlocked = true
      }
    }
    else if (session.status === 'completed') {
      if (!await isCompletedPhaseDCanvasSessionValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: planRev,
        studySession: session,
        sessionContent: content,
        preverified: allowed && !paused && isPhaseDAssessmentSession
          ? { contentEvidenceReady: true }
          : undefined,
      })) {
        continuationBlocked = true
      }
    }
    else {
      continuationBlocked = true
    }
  }
  const admissionDenied = readinessBlock !== undefined || continuationBlocked
  let phaseDTeaching: PhaseDCanvasTeachingProjection | undefined
  let canvasTeachingProjection: Extract<LearnCanvasTeachingProjection, { status: 'available' }> | undefined
  let phaseDProjectionFailed = false
  if (allowed && phaseDScopeRecords && !admissionDenied && !paused && isPhaseDAssessmentSession) {
    const projected = await loadPhaseDCanvasProjectionForOwner(ctx, userId, {
      owner,
      session,
      plan: phaseDScopeRecords.planRev,
      learningVoid: phaseDScopeRecords.learningVoid,
      blueprint: phaseDScopeRecords.blueprint,
      objective: phaseDScopeRecords.objective,
      content,
      includeSavedResponse: options.includeSavedResponse,
    })
    const apiProjection = projected
      ? buildCanvasTeachingProjection(projected, {
          threadId: thread._id,
          activityId: activity.activityId,
          sessionStatus: session.status,
        })
      : null
    if (!projected || !apiProjection) {
      phaseDProjectionFailed = true
    }
    else {
      phaseDTeaching = projected
      canvasTeachingProjection = apiProjection
    }
  }
  const phaseDAssessmentVerified = isOrdinaryPhaseDCanvasAssessment
    && allowed
    && phaseDScopeRecords !== null
    && !ungranted
    && !paused
    && !admissionDenied
    && !phaseDProjectionFailed
    && phaseDTeaching !== undefined
    && canvasTeachingProjection !== undefined
    ? await verifyPhaseDCanvasOpportunityAuthority(ctx, userId, {
        session,
        content,
        opportunity,
        studyPlan: phaseDScopeRecords.stablePlan,
        studyPlanRevision: phaseDScopeRecords.planRev,
        learningVoid: phaseDScopeRecords.learningVoid,
        blueprint: phaseDScopeRecords.blueprint,
        objective: phaseDScopeRecords.objective,
        phaseDTeaching,
      })
    : false
  const assessment: LearnV2AssessmentDelivery | null = !isOrdinaryPhaseDCanvasAssessment && allowed && !ungranted && !admissionDenied && !phaseDProjectionFailed
    ? await readLearnAssessmentForOwner(ctx, userId, opportunity._id, 'canvas')
    : null
  const startReason = options.includeStartReason && LEARN_MEASUREMENT_CAPABILITIES.responses && ungranted && !paused && !admissionDenied && !phaseDProjectionFailed
    ? await canvasAssessmentStartReason(ctx, userId, scope).catch(error => {
      if (error instanceof LearnInputValidationError || error instanceof ZodError || error instanceof SyntaxError) return 'disclosure_unknown'
      throw error
    }) : 'not_admitted'
  const awaitingStart = startReason === null
  const rawDelivered = !admissionDenied && !phaseDProjectionFailed && assessment?.status === 'delivered' && assessment.responseSpec.kind === 'bounded_rubric' ? assessment : null
  let delivered = rawDelivered
  if (rawDelivered && opportunity.assessmentPins.kind === 'session_application') {
    const deliveredRubrics: unknown[] = []
    if (content.assessmentRubricSnapshot !== undefined) {
      deliveredRubrics.push(content.assessmentRubricSnapshot)
    }
    else {
      const fallbackObjective = phaseDScopeRecords?.objective ?? await ctx.db.get(content.objectiveId ?? opportunity.objectiveId)
      if (fallbackObjective && fallbackObjective.userId === userId && fallbackObjective.assessmentContract !== undefined) {
        deliveredRubrics.push(fallbackObjective.assessmentContract)
      }
    }
    if (detectPrivateRubricEcho({
      rubrics: deliveredRubrics,
      texts: [{ label: 'assessment:session_application', text: rawDelivered.prompt }],
    }).leaked) {
      delivered = null
    }
  }
  const state = options.includeSavedResponse !== false && allowed && !admissionDenied && !phaseDProjectionFailed
    && (!isOrdinaryPhaseDCanvasAssessment || phaseDAssessmentVerified)
    && !(isPhaseDAssessmentSession && paused)
    ? await getLearnResponseStateForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id }) : null
  const work = state?.status === 'available' ? state.work : null
  const payload = work?.body.bodyAvailability === 'available' ? work.body.payload : null
  const primitive = delivered ? assessmentPrimitive(delivered.prompt) : null
  const deliveryReady = isOrdinaryPhaseDCanvasAssessment
    ? phaseDAssessmentVerified
    : Boolean(delivered && primitive?.ok)
  const status = admissionDenied || phaseDProjectionFailed ? 'blocked' as const
    : paused ? 'paused' as const : !deliveryReady ? 'blocked' as const
      : opportunity.phase === 'test_open' ? 'started' as const
        : opportunity.phase === 'scored_pass' || opportunity.phase === 'scored_fail' ? 'feedback' as const
          : opportunity.phase === 'reconciliation_required' ? 'reconciling' as const
            : opportunity.phase === 'scoring_pending' ? 'scoring' as const
              : opportunity.submissionId ? 'submitted' as const : 'blocked' as const
  const purpose = 'Complete the assigned check.'
  return {
    status, ownerId: owner._id,
    thread: { id: thread._id, outcome: isOrdinaryPhaseDCanvasAssessment ? (thread.outcome ?? thread.originalNeed) : 'Assigned check', intent: thread.intent, revision: thread.revision },
    recoveryState: status === 'blocked' ? 'blocked' as const : null, recoveryEvidenceIssue: null,
    recovery: status === 'blocked' ? adaptiveRecoveryCopy('blocked') : null,
    ...(readinessBlock ? { readiness: readinessBlock } : {}),
    ...(phaseDTeaching && canvasTeachingProjection && status !== 'blocked' && status !== 'paused'
      ? { phaseDTeaching, teachingProjection: canvasTeachingProjection }
      : {}),
    activity: { id: activity.activityId, status: activity.status, purpose, reasonCode: 'assessment_check', planRevision: activity.planRevision,
      draftKind: null,
      evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1' as const, integrityState: status === 'blocked' ? 'blocked' as const : 'accepted' as const, sourceRefs: [] as string[] },
      controls: projectAdaptiveControls({ activityClass: 'factual', activityStatus: 'blocked', lifecycle: thread.lifecycle,
        evidenceReady: false, sourceCount: 0, currentTime: thread.availableTime, purpose, reasonCode: 'assessment_check', sourceState: 'blocked' }),
      primitive: !isPhaseDAssessmentSession && status !== 'blocked' && !paused && primitive?.ok ? primitive.value : null,
      fallback: { version: 'learn-adaptive.text-card-fallback.v1' as const, kind: 'text_card' as const,
        testId: 'learn-activity-fallback' as const, title: 'Assigned check', body: '', primaryAction: { type: 'continue_safe' as const, label: 'Continue' } },
      requiredAction: paused ? { kind: 'resume_thread', label: 'Resume' } : { kind: 'submit_response', label: 'Submit response' } },
    session: { studySessionId: session._id, revision: session.revision, contentRevision: content.revision,
      planRecordRevision: opportunity.contextPins.kind === 'session' ? opportunity.contextPins.planRecordRevision : 1, blueprintRecordRevision: opportunity.blueprintRecordRevision,
      scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt ?? null, timezone: session.timezone ?? 'UTC' },
    responsePrompt: isPhaseDAssessmentSession ? null : delivered?.prompt ?? null,
    declaredStimulus: isPhaseDAssessmentSession ? null : delivered?.declaredStimulus ?? null,
    responseSpec: isPhaseDAssessmentSession || paused ? null : delivered?.responseSpec ?? null,
    savedResponse: !isPhaseDAssessmentSession && work?.confidence !== undefined && (payload?.kind === 'text' || payload?.kind === 'source_comparison')
      ? { response: payload.kind === 'text' ? payload.text : encodeSourceComparisonResponse(payload.sourceRef, payload.comparison), confidence: work.confidence } : null,
    assessment: { assessmentOpportunityId: opportunity._id, phase: opportunity.phase, revision: opportunity.revision,
      ...canvasAssessmentPurpose(opportunity),
      ...canvasAssessmentReference(opportunity),
      ...await canvasCheckTiming(ctx, userId, opportunity),
      submissionId: opportunity.submissionId ?? null, bodyAvailability: work?.body.bodyAvailability ?? 'unavailable',
      currentEligibility: work?.currentEligibility ?? 'unknown',
      reasonCode: paused ? 'paused' : deliveryReady ? opportunity.reasonCode ?? null : awaitingStart ? 'awaiting_start' : 'not_admitted',
      ...(deliveryReady || awaitingStart || paused ? {} : { observations: 'no_observations' as const }) },
  }
}

export async function loadReadyCanvas(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>, options: { includeSavedResponse?: boolean, checkReference?: string, includeStartReason?: boolean, onPhaseDFailClosed?: () => void } = {}): Promise<CanvasProjection | null> {
  const target = await readCanvasAssessmentTarget(ctx, userId, threadId)
  const stored = target?.session?.assessmentOpportunityId && await resolveStoredMeasurementWork(ctx, { userId, session: target.session })
  if (LEARN_MEASUREMENT_CAPABILITIES.responses || stored && (stored.phase === 'sealed' || stored.phase === 'scored')
    || options.checkReference !== undefined && target?.thread.hasTodayAuthorities) {
    let savedFailClosed = false
    const saved = await loadSavedCheckCanvas(ctx, userId, threadId, {
      ...options,
      onPhaseDFailClosed: () => {
        savedFailClosed = true
        options.onPhaseDFailClosed?.()
      },
    })
    if (savedFailClosed) return null
    if (saved) return saved
  }
  if (options.checkReference !== undefined) {
    const scope = await canvasAssessmentScope(ctx, userId, threadId, false)
    if (scope?.opportunity.delayedCheckId !== options.checkReference) return null
  }
  if (target?.present) return await loadAssessmentCanvas(ctx, userId, threadId, options)
  await assertPilotGenerationAllowed(ctx, [{ table: 'learningThreads', id: threadId }], userId)
  return await loadLegacyReadyCanvas(ctx, userId, threadId, options)
}

async function savedCanvasOwner(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity || await hasAccountDeletionTombstone(ctx, identity.tokenIdentifier)) return null
  return identity.tokenIdentifier
}

const getCanvasRead = defineTeachingRead({name:'learnAdaptiveCanvas.getCanvas',scope:async(ctx,userId,args)=>await teachingReadScope(ctx,userId,[{kind:'thread',id:args.threadId}]),
  args: canvasCheckReadArgs,
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const scoped = createResponsePrivacyReadContext(ctx, userId).ctx
    return await privacyRead(scoped, userId, ['canvas-projection', args], null, readCtx => loadReadyCanvas(readCtx, userId, args.threadId, { ...args, includeStartReason: true }))
  },
}, {hasContent:value=>Boolean(value && value.status !== 'blocked' && value.status !== 'paused' && (value.activity.primitive || value.phaseDTeaching?.surfaces.length || (value.teachingProjection?.status === 'available' && value.teachingProjection.surfaces.length > 0)))})
function canvasDeliveryTarget(ctx: QueryCtx | MutationCtx, args: { threadId: Id<'learningThreads'>, checkReference?: string,
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'> }) {
  const binding = resolvedTodayCanvas.get(ctx.meta)
  const bound = binding?.threadId === args.threadId && (args.checkReference === undefined || binding.reference === args.checkReference)
  return { surface: 'canvas' as const, threadId: args.threadId, reference: args.checkReference,
    opportunityId: args.assessmentOpportunityId ?? (bound ? binding.opportunityId : undefined) }
}

export const getCanvas = pilotQuery({ ...getCanvasRead.query, handler: (ctx, args) => withLearnReadBudget(ctx, async ctx => {
  const observe = () => requireTodayDeliveryMutation(ctx, canvasDeliveryTarget(ctx, args))
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    let value: Awaited<ReturnType<typeof getCanvasRead.query.handler>>
    try { value = await getCanvasRead.query.handler(ctx, args) }
    catch (error) {
      if (todayDeliveryAccessDenied(error)) await observe()
      throw error
    }
    if (!value || value.status === 'blocked' && value.readiness?.status !== 'blocked') await observe()
    return value
  }
  const ownerId = await savedCanvasOwner(ctx)
  const saved = ownerId ? await loadSavedCheckCanvas(ctx, ownerId, args.threadId, { ...args, includeStartReason: true }) : null
  if (saved) return saved
  let userId: string
  try { userId = await requireAdaptiveQueryAccess(ctx) }
  catch (error) {
    if (todayDeliveryAccessDenied(error)) await observe()
    throw error
  }
  if (!await hasCanvasAssessment(ctx, userId, args.threadId)) {
    await assertPilotGenerationAllowed(ctx, [{ table: 'learningThreads', id: args.threadId }], userId)
    return await getCanvasRead.query.handler(ctx, args)
  }
  const value = await loadReadyCanvas(ctx, userId, args.threadId, { ...args, includeStartReason: true })
  if (!value || value.status === 'blocked' && value.readiness?.status !== 'blocked') await observe()
  return value
}, null) })
const canvasDelivery = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnAdaptiveCanvas:deliverCanvasWithinBudget'), args), { ...getCanvasRead.delivery, handler: async (ctx, args) => {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await getCanvasRead.delivery.handler(ctx, args)
  const ownerId = await savedCanvasOwner(ctx)
  const saved = ownerId ? await loadSavedCheckCanvas(ctx, ownerId, args.threadId, { ...args, includeStartReason: true }) : null
  if (saved) return { admission: { version: 'learn-v2.help-admission.v1' as const, status: 'ordinary' as const }, value: saved }
  const userId = await requireAdaptiveMutationAccess(ctx)
  if (await hasCanvasAssessment(ctx, userId, args.threadId)) return {
    admission: { version: 'learn-v2.help-admission.v1' as const, status: 'ordinary' as const },
    value: await loadReadyCanvas(ctx, userId, args.threadId, { ...args, includeStartReason: true }),
  }
  await assertPilotGenerationAllowed(ctx, [{ table: 'learningThreads', id: args.threadId }], userId)
  return await getCanvasRead.delivery.handler(ctx, args)
} }, { admission: { version: 'learn-v2.help-admission.v1' as const, status: 'denied' as const, reasonCode: 'unavailable' as const }, value: null },
async (ctx, args, result, error) => {
  const refused = todayDeliveryAccessDenied(error)
    || result && (!result.value || result.value.status === 'blocked' && result.value.readiness?.status !== 'blocked')
  return Boolean(refused) && await queueTodayDeliveryInterruption(ctx, canvasDeliveryTarget(ctx, args), error)
})
export const deliverCanvasWithinBudget = pilotInternalMutation(canvasDelivery.internal)
export const getCanvasDelivery = pilotMutation(canvasDelivery.public)

const renderFailureReasonValidator = v.union(
  v.literal('unknown_primitive'), v.literal('unsupported_action'), v.literal('renderer_unavailable'), v.literal('oversized_prop'),
  v.literal('oversized_plan'), v.literal('unsafe_url'), v.literal('executable_content'),
  v.literal('invalid_props'), v.literal('invalid_evidence_link'),
)

export const reportRenderFailure = mutation({
  args: { threadId: v.id('learningThreads'), activityId: v.string(), expectedPlanRevision: v.number(), reasonCode: renderFailureReasonValidator },
  handler: async (ctx, args) => {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) ctx = learnReadContext(ctx)
    const userId = await requireAdaptiveMutationAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    const activity = thread?.currentActivityId && await ctx.db.get(thread.currentActivityId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined
      || !activity || activity.userId !== userId || activity.threadId !== thread._id
      || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })
      || activity.activityId !== args.activityId || activity.planRevision !== args.expectedPlanRevision) {
      throw new Error('Current Canvas render authority is unavailable')
    }
    if (thread.authorityKind === 'v2_mission' && activity.reasonCode === 'assessment_check') {
      ctx = learnReadContext(ctx)
      try { await recordTodayDeliveryInterruption(ctx, { surface: 'canvas', threadId: thread._id,
        activity: { id: activity._id, revision: activity.planRevision, threadRevision: thread.revision, boundRevision: carriedLearnCanvasThreadRevision(thread) } }) }
      catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        throwLearnReadBudgetExceeded()
      }
    }
    const result = await writeLearnActivityEvent(ctx, {
      userId, threadId: thread._id, activityId: activity._id,
      eventType: 'canvas_render_failure', eventVersion: 'canvas_render_failure.v1',
      sourceVersion: ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION,
      contractVersion: activity.contractVersion,
      semanticKey: `activity:${String(activity._id)}:plan:${activity.planRevision}:render:${args.reasonCode}`,
      occurredAt: Date.now(), reasonCode: args.reasonCode, outcomeCode: 'fallback_rendered',
      metadata: { activityClass: activity.activityClass, boundaryOrdinal: activity.boundaryOrdinal, planRevision: activity.planRevision },
    })
    return { recorded: !result.replayed }
  },
})

const canvasSubmission = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnAdaptiveCanvas:submitCanvasWithinBudget'), args), {
  args: { threadId: v.id('learningThreads'), activityId: v.string(), studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(),
    expectedRevision: v.number(), response: v.string(), confidence: v.number(), idempotencyKey: v.string(),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')) },
  handler: acceptCanvasSubmission,
}, retryableResponseReceipt)
export const submitCanvasWithinBudget = pilotInternalMutation({ ...canvasSubmission.internal, returns: responseReceiptValidator })

class StoredCanvasSubmission extends Error {
  constructor(readonly receipt: LearnResponseReceipt) { super('Stored Canvas submission') }
}

export const submitCanvasResponse = pilotMutation({
  args: canvasSubmission.public.args,
  handler: async (ctx, args) => {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
      if (args.assessmentOpportunityId !== undefined) return await canvasSubmission.public.handler(ctx, args)
      let userId: string
      try { userId = await requireAdaptiveMutationAccess(ctx) }
      catch { return await canvasSubmission.public.handler(ctx, args) }
      const session = await getLearnSession(ctx, args.studySessionId)
      const thread = await ctx.db.get(args.threadId)
      const activity = thread?.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
      const plan = session ? await ctx.db.get(session.studyPlanRevisionId) : null
      const stablePlan = plan ? await ctx.db.get(plan.studyPlanId) : null
      const planAuthorityValid = Boolean(
        session && plan && stablePlan && plan.userId === userId && stablePlan.userId === userId
        && (stablePlan.activeRevisionId === plan._id && plan.status === 'accepted'
          || await hasLearnSessionReflowAuthority(ctx, userId, session, plan)),
      )
      if (!session || session.userId !== userId || !thread || thread.userId !== userId
        || !activity || activity.userId !== userId || activity.reasonCode === 'assessment_check'
        || !planAuthorityValid
        || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef, session.teachingExecutionRef, plan?.teachingExecutionRef, stablePlan?.teachingExecutionRef], { surface: 'canvas' })
        || await hasCanvasAssessment(ctx, userId, args.threadId)
        || await hasCanvasMeasurementScope(ctx, userId, session)) {
        return await canvasSubmission.public.handler(ctx, args)
      }
    }
    const canonicalResponse = args.response.trim()
    if (!canonicalResponse || canonicalResponse.length > 12_000 || !Number.isInteger(args.confidence) || args.confidence < 1 || args.confidence > 5) throw new Error('Canvas response is invalid')
    const responseHash = `sha256:${Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalResponse)))).map(byte => byte.toString(16).padStart(2, '0')).join('')}`
    const storedResponse = async (userId: string, session?: Doc<'studySessions'> | null) => {
      const reference = observedTodayAdmission(ctx, userId, args)?.opportunityId ?? args.assessmentOpportunityId
      if (session === undefined && !reference || session !== undefined && !session?.assessmentOpportunityId) return null
      const scoped = learnReadContext(ctx)
      try {
        const resolved = session === undefined ? await getLearnSession(scoped, args.studySessionId) : session
        if (resolved?.userId !== userId || session === undefined && resolved.assessmentOpportunityId !== reference) return null
        const opportunity = await readLearnSessionAssessment(scoped, resolved)
        if (!opportunity || opportunity.contextPins.canvas?.threadId !== args.threadId) return null
        if (!isLegacyTeachingAllowed([opportunity.teachingExecutionRef, resolved.teachingExecutionRef], { surface: 'canvas' })) {
          return disabledResponseReceipt()
        }
        const work = await resolveStoredMeasurementWork(scoped, { userId, assessment: opportunity, session: resolved })
        if (!work) return null
        if (await hasAccountDeletionTombstone(scoped, userId)) return disabledResponseReceipt()
        const [storedThread, storedActivity, storedVoid, storedBlueprint] = await Promise.all([
          scoped.db.get(args.threadId),
          opportunity.contextPins.canvas ? scoped.db.get(opportunity.contextPins.canvas.activityId) : null,
          scoped.db.get(opportunity.learningVoidId),
          scoped.db.get(opportunity.blueprintRevisionId),
        ])
        if ((storedThread?.userId === userId && !isLegacyTeachingAllowed([storedThread.teachingExecutionRef], { surface: 'canvas' }))
          || (storedActivity?.userId === userId && !isLegacyTeachingAllowed([storedActivity.teachingExecutionRef], { surface: 'canvas' }))
          || (storedVoid?.userId === userId && !isLegacyTeachingAllowed([storedVoid.teachingExecutionRef], { surface: 'canvas' }))
          || (storedBlueprint?.userId === userId && !isLegacyTeachingAllowed([storedBlueprint.teachingExecutionRef], { surface: 'canvas' }))) {
          return disabledResponseReceipt()
        }
        if ((work.phase === 'sealed' || work.phase === 'scored') && await hasAdaptiveExperienceAccess(scoped, userId))
          return await acceptCanvasSubmission(scoped, args)
        if (opportunity.todayAdmission === 'open')
          await recordCanvasResponseRefusal(scoped, userId, args, resolved, opportunity)
        return disabledResponseReceipt()
      } catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        return retryableResponseReceipt
      }
    }
    const submit = () => executeAdaptiveThreadCommand(ctx, {
      threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
      commandName: 'submitCanvasResponse',
      ordinaryTargets: [{ table: 'learningThreads', id: args.threadId }, { table: 'studySessions', id: args.studySessionId }],
      payload: { activityId: args.activityId, studySessionId: String(args.studySessionId), expectedSessionRevision: args.expectedSessionRevision, responseHash, confidence: args.confidence },
      apply: async (commandCtx, thread, userId) => {
        if (isPhaseDTeachingRuntimeActive()) {
          const owner = await commandCtx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
          if (!owner || observeRootTeachingAccount(owner) === 'invalid') throw new Error('Started Canvas activity is unavailable')
        }
        const session = await getLearnSession(commandCtx, args.studySessionId)
        const stored = await storedResponse(userId, session)
        if (stored) throw new StoredCanvasSubmission(stored)
        const activity = thread.currentActivityId && await commandCtx.db.get(thread.currentActivityId)
        const content = activity?.sessionContentId && await commandCtx.db.get(activity.sessionContentId)
        if (session && (content?.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION || session.formativeStageState !== undefined)) {
          throw new Error('Phase D responses must use the canonical V2 response ledger')
        }
        const plan = session && await commandCtx.db.get(session.studyPlanRevisionId)
        const stablePlan = plan && await commandCtx.db.get(plan.studyPlanId)
        const learningVoid = plan && await commandCtx.db.get(plan.learningVoidId)
        const blueprint = plan?.blueprintRevisionId && await commandCtx.db.get(plan.blueprintRevisionId)
        if (!activity || activity.userId !== userId || activity.threadId !== thread._id || activity.activityId !== args.activityId
          || activity.status !== 'started' || activity.evaluationContract.kind !== 'server_scored'
          || !content || content.studySessionId !== args.studySessionId || !session || session.userId !== userId
          || session.status !== 'in_progress' || session.revision !== args.expectedSessionRevision
          || session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision
          || !plan || !stablePlan || !learningVoid || !blueprint
          || thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== learningVoid._id
          || activity.learningVoidId !== learningVoid._id
          || plan.userId !== userId || learningVoid.userId !== userId || blueprint.userId !== userId
          || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef, learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, stablePlan.teachingExecutionRef, plan.teachingExecutionRef, session.teachingExecutionRef, content.teachingExecutionRef], { surface: 'canvas' })
          || (stablePlan.activeRevisionId !== plan._id || plan.status !== 'accepted')
            && !await hasLearnSessionReflowAuthority(commandCtx, userId, session, plan)
          || blueprint.status !== 'accepted'
          || plan.blueprintRecordRevision !== blueprint.recordRevision || activity.blueprintRevisionId !== blueprint._id
          || content.studyPlanRevisionId !== plan._id || content.blueprintRevisionId !== blueprint._id
          || !(await hasLearnActivityEvent(commandCtx, userId, activity._id, 'activity_started'))) throw new Error('Started Canvas activity is unavailable')
        await requireActiveBlueprint(commandCtx, userId, learningVoid, blueprint._id)
        if (activity.evidenceReferences.length < 1 || activity.generationInputs.sessionContentRevision !== content.revision
          || (await loadAdaptiveClaimProjection(commandCtx, { userId, historical: false, learningVoidId: learningVoid._id, learningVoid, blueprint, sessionContentId: content._id, sessionContentRevision: content.revision, evidenceReferences: activity.evidenceReferences })).integrityState !== 'accepted'
          || !(await isLearnV2ContentEvidenceReady(commandCtx, userId, content, learningVoid._id, undefined, false, undefined, false, blueprint, learningVoid))) throw new Error('Started Canvas evidence is unavailable')
        const primitive = activity.primitivePlan[0]
        if (primitive?.type === 'source_comparison') {
          const pinnedSourceRefs = new Set(activity.evidenceReferences.map(reference => String(reference.sourceSnapshotId)))
          const evidenceContext = Object.fromEntries([...pinnedSourceRefs].map(sourceRef => [sourceRef, { integrityState: 'accepted' as const }]))
          const validated = validateAdaptiveActivityPrimitive({ type: primitive.type, action: primitive.action,
            props: { prompt: primitive.props.prompt, sources: primitive.props.sources.map(source => ({ sourceRef: source.sourceRef, label: source.label, summary: source.summary })) } }, evidenceContext)
          if (activity.primitivePlan.length !== 1 || !validated.ok || validated.value.type !== 'source_comparison'
            || primitive.props.sources.some(source => source.integrityState !== 'accepted')
            || validated.value.props.sources.some(source => !pinnedSourceRefs.has(source.sourceRef))
            || !decodeSourceComparisonResponse(canonicalResponse, validated.value.props.sources.map(source => source.sourceRef))) {
            throw new Error('Source comparison response is invalid')
          }
        }
        else if (primitive?.type === 'independent_application') {
          const validated = validateAdaptiveActivityPrimitive({ type: primitive.type, action: primitive.action, props: primitive.props })
          const blocks = await commandCtx.db.query('sessionContentBlocks')
            .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
          const prompt = blocks.length <= 16 ? blocks.find(block => block.kind === 'independent_application')?.content?.trim() : null
          if (activity.primitivePlan.length !== 1 || !validated.ok || validated.value.type !== 'independent_application'
            || validated.value.action !== 'submit_response' || activity.requiredAction.kind !== 'submit_response'
            || validated.value.props.prompt !== prompt) throw new Error('Independent application response is invalid')
        }
        const now = Date.now()
        await commandCtx.db.patch(activity._id, {
          status: 'submitted', submittedResponse: canonicalResponse, submittedConfidence: args.confidence, updatedAt: now,
        })
        const revision = thread.revision + 1
        await commandCtx.db.patch(thread._id, { revision, lifecycle: 'active', updatedAt: now })
        return { value: { status: 'submitted' as const, activityId: activity.activityId }, revision }
      },
    }, storedResponse)
    try { return await submit() }
    catch (error) {
      if (error instanceof StoredCanvasSubmission) return error.receipt
      if (!todayDeliveryAccessDenied(error)) throw error
      const identity = await ctx.auth.getUserIdentity()
      const refusal = identity && await storedResponse(identity.tokenIdentifier)
      if (refusal) return refusal
      throw error
    }
  },
})

type CanvasSubmissionRequest = {
  threadId: Id<'learningThreads'>, activityId: string, studySessionId: Id<'studySessions'>,
  expectedSessionRevision: number, expectedRevision: number, response: string, confidence: number, idempotencyKey: string,
}

async function recordCanvasResponseRefusal(ctx: MutationCtx, userId: string, args: CanvasSubmissionRequest, current?: Doc<'studySessions'>,
  knownOpportunity?: Doc<'learnAssessmentOpportunities'>) {
  if (!args.response.trim() || args.response.length > 12_000 || !Number.isInteger(args.confidence) || args.confidence < 1
    || args.confidence > 5 || !args.idempotencyKey.trim() || args.idempotencyKey.length > 128) return false
  ctx = learnReadContext(ctx)
  const session = current ?? await getLearnSession(ctx, args.studySessionId)
  if (session?.userId !== userId || session.revision !== args.expectedSessionRevision || !session.assessmentOpportunityId) return false
  const opportunity = knownOpportunity ?? await readLearnSessionAssessment(ctx, session)
  if (opportunity?.userId !== userId || !isLegacyTeachingAllowed([session.teachingExecutionRef, opportunity.teachingExecutionRef], { surface: 'canvas' }) || opportunity.contextPins.kind !== 'session' || opportunity.contextPins.studySessionId !== args.studySessionId
    || opportunity.contextPins.canvas?.threadId !== args.threadId) return false
  const canvas = opportunity.contextPins.canvas
  const thread = await ctx.db.get(args.threadId)
  if (!thread || thread.userId !== userId || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return false
  if (canvas.threadRevision !== args.expectedRevision && (thread.revision !== args.expectedRevision || !matchesLearnCanvasThreadRevision(thread, canvas))) return false
  const activity = await ctx.db.get(canvas.activityId)
  if (!activity || activity.userId !== userId || activity.threadId !== args.threadId || activity.activityId !== args.activityId
    || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })) return false
  return await recordTodayResponseRefusal(ctx, userId, opportunity, opportunity.revision, 'unavailable')
}

async function acceptCanvasSubmission(ctx: MutationCtx, args: CanvasSubmissionRequest): Promise<LearnResponseReceipt> {
  const unavailable = { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'unavailable' as const }
  let userId: string
  try {
    userId = await requireAdaptiveMutationAccess(ctx)
  } catch (error) {
    if (!(error instanceof ConvexError) || !error.data || typeof error.data !== 'object'
      || !('code' in error.data) || error.data.code !== 'adaptive_access_denied') throw error
    const owner = (await ctx.auth.getUserIdentity())?.tokenIdentifier
    if (!owner || await hasAccountDeletionTombstone(ctx, owner) || !await recordCanvasResponseRefusal(ctx, owner, args)) throw error
    return unavailable
  }
  ctx = measurementReadContext(ctx, userId)
  const owner = isPhaseDTeachingRuntimeActive()
    ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    : undefined
  if (owner === null || (owner !== undefined && observeRootTeachingAccount(owner) === 'invalid')) return unavailable
  await prepareAdaptiveCommand({ userId, commandName: 'submitCanvasResponse', targetId: String(args.threadId),
    expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey, payload: {} })
  let teachingWithheld = false
  const scope = await canvasAssessmentScope(ctx, userId, args.threadId, true, undefined, () => {
    teachingWithheld = true
  })
  if (scope && shouldFailClosedOnPhaseDRecord(owner, 'canvas', scope.session, scope.content)) {
    return unavailable
  }
  const prior = scope?.opportunity.submissionId ? await ctx.db.get(scope.opportunity.submissionId) : null
  const work = scope && await resolveStoredMeasurementWork(ctx, { userId, assessment: scope.opportunity, session: scope.session,
    canvas: scope, response: prior ?? undefined })
  const acceptedSessionRevision = prior?.scopeKind === 'v2' && prior.contextPins.kind === 'session'
    && prior.contextPins.canvas?.threadId === args.threadId ? prior.contextPins.sessionRevision : null
  if (scope && (scope.activity.activityId !== args.activityId || scope.session._id !== args.studySessionId
    || scope.thread.revision !== args.expectedRevision || scope.session.revision !== args.expectedSessionRevision && acceptedSessionRevision !== args.expectedSessionRevision)) return unavailable
  if (!scope) {
    if (!teachingWithheld) await recordCanvasResponseRefusal(ctx, userId, args)
    return unavailable
  }
  if (work?.phase === 'paused' || isLearnCanvasAssessmentPaused(scope.thread, scope.opportunity)) return unavailable
  const { opportunity, activity } = scope
  if (activity.evaluationContract.kind !== 'server_scored' || !await canvasPilotAllowed(ctx, userId, scope)
    || !(await replayAdaptiveActivityPlan(storedPlan(activity))).ok) {
    await recordTodayResponseRefusal(ctx, userId, opportunity, opportunity.revision, 'unavailable')
    return unavailable
  }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses || !work || !prior) {
    const delivery = await readLearnAssessmentForOwner(ctx, userId, opportunity._id, 'canvas')
    if (delivery.status !== 'delivered') {
      const retry = { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: SEPARATION_VERIFICATION_INCOMPLETE }
      if ('reasonCodes' in delivery && delivery.reasonCodes.includes(SEPARATION_VERIFICATION_INCOMPLETE)) return retry
      const separation = opportunity.assignmentId ? await pilotCheckSeparationStatus(ctx, userId, opportunity) : 'available'
      if (separation === 'incomplete') return retry
      if (separation === 'unavailable' && opportunity.assignmentId) {
        const assignment = await ctx.db.get(opportunity.assignmentId)
        if (assignment?.userId === userId && assignment.status === 'admitted' && assignment.learningVoidId === opportunity.learningVoidId) {
          await closePilotCheckForSeparation(ctx, assignment, opportunity)
        }
      }
      await recordTodayResponseRefusal(ctx, userId, opportunity, opportunity.revision, 'evidence_unavailable')
      return { ...unavailable, reasonCode: 'evidence_unavailable' as const }
    }
  }
  if (prior) {
    const state = await getLearnResponseStateForOwner(ctx, userId, { assessmentOpportunityId: opportunity._id }, prior._id)
    if (state.status !== 'available' || state.work?.body.bodyAvailability !== 'available') return { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'evidence_unavailable' as const }
  }
  let payload: LearnResponsePayload = { kind: 'text', text: args.response }
  const primitive = activity.primitivePlan[0]
  if (primitive?.type === 'source_comparison') {
    const sourceRefs = primitive.props.sources.map(source => source.sourceRef)
    const evidenceRefs = new Set(activity.evidenceReferences.map(row => String(row.sourceSnapshotId)))
    const decoded = decodeSourceComparisonResponse(args.response, sourceRefs)
    if (!decoded || activity.primitivePlan.length !== 1 || sourceRefs.some(ref => !evidenceRefs.has(ref))) {
      return { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'invalid_payload' as const }
    }
    payload = { kind: 'source_comparison', sourceRef: decoded.sourceRef, comparison: decoded.rationale }
  }
  if (opportunity.assessmentPins.kind === 'measurement') {
    const item = await ctx.db.get(opportunity.assessmentPins.itemPins.itemId)
    if (item?.responseSpec.kind !== 'bounded_rubric') return { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'invalid_payload' as const }
  }
  const receipt = await acceptMasterySubmissionForOwner(ctx, userId, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: args.idempotencyKey,
    response: { target: { assessmentOpportunityId: opportunity._id },
      expectedRevision: prior?.masteryAtAcceptance?.opportunityRevision ?? opportunity.revision,
      payload,
      ...(opportunity.deliveryPins?.confidenceRequested ? { confidence: args.confidence } : {}) },
  } })
  if (receipt.kind === 'accepted' && !opportunity.authoritativeAttemptId) {
    await ctx.db.patch(activity._id, { status: opportunity.phase === 'reconciliation_required' ? 'reconciling' : 'submitted',
      submittedResponse: undefined, submittedConfidence: undefined, updatedAt: Date.now() })
  }
  return receipt
}

const canvasSubmissionArgs = { threadId: v.id('learningThreads'), activityId: v.string(), submissionId: v.id('learnResponses') }

export const getCanvasSubmissionAuthority = pilotInternalQuery({
  args: canvasSubmissionArgs,
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Canvas submissions are disabled')
    const scope = await canvasAssessmentScope(ctx, userId, args.threadId, true, args.submissionId)
    if (!scope || scope.activity.activityId !== args.activityId || scope.opportunity.submissionId !== args.submissionId
      || !await canvasPilotAllowed(ctx, userId, scope) || !(await replayAdaptiveActivityPlan(storedPlan(scope.activity))).ok) throw new Error('Canvas submission is unavailable')
    if (isPhaseDTeachingRuntimeActive() || isProspectivePhaseDSession(scope.session, scope.content)) {
      const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner || shouldFailClosedOnPhaseDRecord(owner, 'canvas', scope.session, scope.content)) {
        throw new Error('Canvas submission is unavailable')
      }
    }
    return { phase: scope.opportunity.phase, replayed: Boolean(scope.opportunity.authoritativeAttemptId) }
  },
})

export const recordCanvasSubmissionOutcome = pilotInternalMutation({
  args: canvasSubmissionArgs,
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveMutationAccess(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Canvas submissions are disabled')
    const scope = await canvasAssessmentScope(ctx, userId, args.threadId, true, args.submissionId)
    if (!scope || scope.activity.activityId !== args.activityId || scope.opportunity.submissionId !== args.submissionId
      || !await canvasPilotAllowed(ctx, userId, scope)) throw new Error('Canvas submission is unavailable')
    if (isPhaseDTeachingRuntimeActive() || isProspectivePhaseDSession(scope.session, scope.content)) {
      const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner || shouldFailClosedOnPhaseDRecord(owner, 'canvas', scope.session, scope.content)) {
        throw new Error('Canvas submission is unavailable')
      }
    }
    const { opportunity, activity } = scope
    if (!isLegacyTeachingAllowed([opportunity.teachingExecutionRef], { surface: 'canvas' })) throw new Error('Canvas submission is unavailable')
    const attempt = opportunity.authoritativeAttemptId ? await ctx.db.get(opportunity.authoritativeAttemptId) : null
    if (attempt && (attempt.userId !== userId || !isLegacyTeachingAllowed([attempt.teachingExecutionRef], { surface: 'canvas' }) || attempt.submissionId !== args.submissionId
      || attempt.assessmentOpportunityId !== opportunity._id || attempt.studySessionId !== scope.session._id
      || attempt.sessionContentId !== scope.content._id)) throw new Error('Canvas result is unavailable')
    // Ordinary score commit completes the session once. Preserve the sealed
    // response's acceptance pins while keeping its current delivery anchor live.
    if (attempt && opportunity.contextPins.kind === 'session' && scope.session.status === 'completed'
      && scope.session.revision === opportunity.contextPins.sessionRevision + 1) {
      await ctx.db.patch(opportunity._id, { contextPins: { ...opportunity.contextPins, sessionRevision: scope.session.revision } })
    }
    await ctx.db.patch(activity._id, { status: attempt ? 'feedback' : opportunity.phase === 'reconciliation_required' ? 'reconciling'
      : opportunity.phase === 'scoring_pending' ? 'scoring' : 'submitted',
      ...(attempt ? { masteryAttemptId: attempt._id } : {}), updatedAt: Date.now() })
    return null
  },
})
