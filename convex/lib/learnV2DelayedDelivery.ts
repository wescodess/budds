import { hasStoredPilotScope, isRetiringPilot, withStoredPilotMembership } from './learnV2PilotBoundary'
import { ConvexError } from 'convex/values'
import { MeasurementValidationError, requireMeasurementCapability } from './learnV2MeasurementItems'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { ADAPTIVE_ASSESSMENT_PLAN_VERSION, composeAdaptiveActivityPlan } from '../../shared/learn-adaptive-activity-plan'
import { adaptiveV2PilotDecision } from '../../shared/adaptive-v2-pilot-policy'
import { pilotCanvasManifestAllows } from './learnV2PilotCanvasManifest'
import { isLearnRetainedPromotionTimeEligible, isLearnSystemMissingReason, LEARN_SYSTEM_CHECK_CAPACITY } from '../../shared/learn-v2-delayed-check'
import { learnMeasurementItemPinsSchema, learnAssessmentBoundSurface } from '../../shared/learn-v2-measurement'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../../shared/learn-v2-responses'
import { getFrozenLearnMeasurementProtocol, measurementWindowPolicyDigest } from './learnV2MeasurementAssignment'
import { measurementCanvasReason, measurementCaseExposed, measurementFlowAccessReason, measurementFlowReason, measurementItemReason, measurementScopeReason, writeMeasurementOpportunityFact, type AdmittedAssignment } from './learnV2Measurement'
import { materializeLearnMeasurementAssignment, recordPilotCheckDenial, settlePilotCheck } from './learnV2MeasurementDueWork'
import { isCheckFailurePhase, patchOrdinaryLearnCheckClosure, pilotCheckDisposition } from './learnV2PilotCheckDisposition'
import { readPilotCheckDisposition } from './learnV2PilotStimulusExposure'
import { recordPilotDeliveryWitness } from './learnV2PilotDeliveryWindow'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { masteryScopeKey } from './learnV2MasteryScope'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { hasLearnReflowPlanAuthority, hasLearnDedicatedCheckCapacity, LEARN_DELAYED_DELIVERY_VERSION } from './learnV2FixedChecks'

const VERSION = LEARN_DELAYED_DELIVERY_VERSION
type Binding = { kind: 'ready', sessionId: Id<'studySessions'>, scheduledStartAt: number } | { kind: 'blocked', reasonCode: string }

export async function readLearnDelayedCheckBinding(ctx: MutationCtx | QueryCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  current?: Doc<'studySessions'>) {
  const canvasCold = row.purpose.kind === 'measurement_cold' && row.contextPins.kind === 'session'
    && row.contextPins.canvas && row.contextPins.generatorVersion === 'learn-v2.canvas-preparation.v1'
  const cold = row.purpose.kind === 'measurement_cold' && row.contextPins.kind === 'session' && (row.contextPins.checkSurface?.surface === 'canvas' || canvasCold)
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || row.userId !== userId || row.purpose.kind !== 'measurement_delayed' && !cold
    || row.contextPins.kind !== 'session' || row.contextPins.generatorVersion !== VERSION && !canvasCold) return null
  const session = current ?? await ctx.db.get(row.contextPins.studySessionId)
  if (!session || session.userId !== userId || session._id !== row.contextPins.studySessionId
    || session.assessmentOpportunityId !== row._id || session.assessmentPurpose !== row.purpose.kind
    || canvasCold && session.schedulerVersion !== VERSION
    || session.studyPlanRevisionId !== row.contextPins.studyPlanRevisionId || session.primaryObjectiveId !== row.objectiveId
    || session.startedSessionContentId !== undefined && (session.startedSessionContentId !== row.contextPins.sessionContentId
      || session.startedSessionContentRevision !== row.contextPins.contentRevision)
    || session.revision !== row.contextPins.sessionRevision) return null
  const content = await ctx.db.get(row.contextPins.sessionContentId)
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.assessmentOpportunityId !== row._id
    || content.studyPlanRevisionId !== row.contextPins.studyPlanRevisionId || content.blueprintRevisionId !== row.blueprintRevisionId || content.objectiveId !== row.objectiveId
    || content.assessmentPurpose !== row.purpose.kind || content.generatorVersion !== row.contextPins.generatorVersion
    || content.revision !== row.contextPins.contentRevision || content.inputDigest !== row.contextPins.contentInputDigest) return null
  return { session, content }
}

export async function finalizeLearnDelayedCheckSession(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  current?: Doc<'studySessions'>): Promise<'completed' | 'missed' | 'cancelled' | null> {
  const pilot = hasStoredPilotScope(row)
  if (pilot && !row.submissionId && !isCheckFailurePhase(row.phase)) return null
  const now = Date.now()
  const systemLate = isLearnSystemMissingReason(row.reasonCode)
  const status = row.submissionId ? 'completed' : systemLate || ['invalid', 'cancelled'].includes(row.phase)
    || pilot && row.reasonCode === 'abandoned' ? 'cancelled'
    : row.phase === 'abandoned' || now >= row.closeAt ? 'missed' : null
  if (!status || pilot && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, userId)) return null
  const binding = await readLearnDelayedCheckBinding(ctx, userId, row, current)
  const correctMiss = systemLate || pilot && status === 'cancelled'
  if (!binding || !['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', ...(correctMiss ? ['missed'] : [])].includes(binding.session.status)) return null
  const { session } = binding
  // Operational closure keeps the accepted content and assistance revision pinned.
  await ctx.db.patch(session._id, { status, ...(status === 'missed' ? { missedAt: now, auditReasonCode: 'session_expired' }
    : status === 'cancelled' ? { auditReasonCode: row.reasonCode ?? 'assessment_unavailable', ...(correctMiss ? { missedAt: undefined } : {}) } : {}) })
  return status
}

type CanvasPreparation = { providerModel?: string, pilotConfigurationVersion: string }

async function recordCheckCapacityMissing(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  if (row.userId !== assignment.userId || row.assignmentId !== assignment._id) throw new Error('Learn check capacity scope conflicts')
  if (row.submissionId || row.authoritativeAttemptId || !['preparing', 'ready', 'test_open'].includes(row.phase)
    || await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  if (hasStoredPilotScope(row)) return await settlePilotCheck(ctx, assignment, row, { kind: 'capacity_exhausted' })
  await patchOrdinaryLearnCheckClosure(ctx, row, { phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: LEARN_SYSTEM_CHECK_CAPACITY,
    eligibleAt: undefined, revision: row.revision + 1 })
  const closed = (await ctx.db.get(row._id))!
  await finalizeLearnDelayedCheckSession(ctx, assignment.userId, closed)
  await writeMeasurementOpportunityFact(ctx, assignment, closed)
}

export function learnCheckUsesCanvasSurface(assignment: Pick<AdmittedAssignment, 'flow' | 'checkSurface'>) {
  return assignment.checkSurface ? assignment.checkSurface.surface === 'canvas' : assignment.flow === 'v2_canvas'
}

export function isPilotDelayedCanvasCheck(assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  return hasStoredPilotScope(row) && row.purpose.kind === 'measurement_delayed' && learnCheckUsesCanvasSurface(assignment)
}

type PlanPins = Exclude<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'calibration' }>
export function plannedLearnDelayedCheckPins(pins: PlanPins) {
  const { studyPlanId, studyPlanRevisionId, planRevision, planRecordRevision, checkSurface } = pins
  return { kind: 'planned_measurement' as const, studyPlanId, studyPlanRevisionId, planRevision, planRecordRevision, checkSurface }
}

function canvasConfigurationVersion(assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>, preparation?: CanvasPreparation) {
  return assignment.pilotCanvasConfigurationVersion ?? preparation?.pilotConfigurationVersion
    ?? (row.contextPins.kind === 'session' ? row.contextPins.canvas?.pilotConfigurationVersion : undefined)
}

export async function learnDelayedCheckBindingBlock(ctx: MutationCtx | QueryCtx, assignment: AdmittedAssignment,
  row: Doc<'learnAssessmentOpportunities'>, canvasPreparation?: CanvasPreparation, noveltyVerified = false): Promise<string | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return 'disabled'
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!protocol) return 'protocol_not_frozen'
  if (assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return 'evidence_unavailable'
  if (assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
    || assignment.windowPolicyDigest !== await measurementWindowPolicyDigest(protocol)) return 'protocol_not_frozen'
  const cold = row.purpose.kind === 'measurement_cold' && assignment.checkSurface?.surface === 'canvas'
  if (row.userId !== assignment.userId || row.assignmentId !== assignment._id || row.purpose.kind !== 'measurement_delayed' && !cold
    || row.assessmentPins.kind !== 'measurement' || row.contextPins.kind === 'calibration') return 'pins_mismatch'
  if (row.purpose.kind === 'measurement_delayed' && (row.horizonDays !== row.purpose.horizonDays || row.openAt !== row.purpose.clock.openAt
    || row.closeAt !== row.purpose.clock.closeAt || row.dueAt !== row.purpose.clock.dueAt)
    || !await measurementAllocationMatches(ctx, assignment.userId, row, assignment)) return 'pins_mismatch'
  const userId = assignment.userId
  const canvasSurface = learnCheckUsesCanvasSurface(assignment)
  const pilotCanvas = isPilotDelayedCanvasCheck(assignment, row)
  if (pilotCanvas && (assignment.baselineSha !== protocol.baselineSha || assignment.cohortVersion !== protocol.cohortVersion)) return 'protocol_not_frozen'
  const admissionPins = pilotCanvas ? plannedLearnDelayedCheckPins(row.contextPins) : row.contextPins
  if (assignment.checkSurface && learnAssessmentBoundSurface(assignment, admissionPins) !== assignment.checkSurface.surface) return 'flow_mismatch'
  if (canvasSurface && (assignment.checkSurface || pilotCanvas) && !await hasAdaptiveExperienceAccess(ctx, userId)) return 'canvas_not_admitted'
  try { await requireMeasurementCapability(ctx, userId) } catch (error) {
    if (!(error instanceof MeasurementValidationError)) throw error
    return 'unknown_history'
  }
  const reason = await measurementScopeReason(ctx, userId, row)
    ?? (pilotCanvas ? await measurementFlowAccessReason(ctx, userId, assignment.flow, protocol)
      : await measurementFlowReason(ctx, userId, assignment.flow, row, protocol))
    ?? await measurementItemReason(ctx, userId, learnMeasurementItemPinsSchema.parse(row.assessmentPins.itemPins), row, row.scoringBinding, pilotCanvas)
    ?? (hasStoredPilotScope(row) ? (noveltyVerified ? null : (await readPilotCheckDisposition(ctx, row))?.reasonCode ?? null)
      : await measurementCaseExposed(ctx, userId, row.assessmentPins.itemPins.caseId, row._id) ? 'novel_item_unavailable' : null)
  if (reason) return reason
  if (row.submissionId || row.pilotLearnerCancelledAt !== undefined || ['invalid', 'abandoned', 'cancelled'].includes(row.phase)) return row.reasonCode ?? 'assessment_unavailable'
  const existing = row.contextPins.kind === 'session' ? await ctx.db.get(row.contextPins.studySessionId) : null
  const priorContent = row.contextPins.kind === 'session' ? await ctx.db.get(row.contextPins.sessionContentId) : null
  const bound = existing?.userId === userId && existing.assessmentOpportunityId === row._id && priorContent?.assessmentOpportunityId === row._id
  const wasBound = pilotCanvas && (assignment.pilotCanvasConfigurationVersion !== undefined || row.pilotDeliveryWitness !== undefined
    || existing?.assessmentOpportunityId === row._id || priorContent?.assessmentOpportunityId === row._id)
  if (row.contextPins.kind === 'session' && (bound || wasBound)) {
    if (!bound || !['ready', 'in_progress'].includes(existing.status) || priorContent.status !== 'published'
      || existing.revision !== row.contextPins.sessionRevision || priorContent.revision !== row.contextPins.contentRevision
      || priorContent.inputDigest !== row.contextPins.contentInputDigest || priorContent.generatorVersion !== row.contextPins.generatorVersion) return 'pins_mismatch'
    if (pilotCanvas && learnAssessmentBoundSurface(assignment, row.contextPins) !== 'canvas') return 'flow_mismatch'
    return canvasSurface && (assignment.checkSurface || pilotCanvas) ? await measurementCanvasReason(ctx, userId, row, pilotCanvas) : null
  }
  if (row.deliveryGrantId) return 'disclosure_unknown'
  const item = (await ctx.db.get(row.assessmentPins.itemPins.itemId))!
  if (canvasSurface && (item.responseSpec.kind !== 'bounded_rubric' || !pilotCanvas && !canvasPreparation && (row.contextPins.kind !== 'session' || !row.contextPins.canvas))) return 'response_format_unavailable'
  if (canvasSurface) {
    const pilotConfigurationVersion = canvasConfigurationVersion(assignment, row, canvasPreparation)
    const model = row.scoringBinding.kind === 'model' ? row.scoringBinding.requestedModel : ''
    const contract = 'learn-adaptive.activity-contract.v1', evaluation = 'learn-adaptive.evaluation.v1'
    const allowed = hasStoredPilotScope(row)
      ? await pilotCanvasManifestAllows(ctx, row, model, { version: pilotConfigurationVersion, contract, evaluation })
      : pilotConfigurationVersion !== undefined && pilotConfigurationVersion === process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
        && adaptiveV2PilotDecision(pilotConfigurationVersion, { model, now: Date.now(), activityContractVersion: contract,
          evaluationContractVersion: evaluation, learnerHash: await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId]) }).allowed
    if (!allowed) return assignment.checkSurface ? 'pilot_not_admitted' : 'canvas_not_admitted'
  }
  return null
}

export async function bindLearnDelayedCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  target?: Doc<'studySessions'>, canvasPreparation?: CanvasPreparation, noveltyVerified = false): Promise<Binding> {
  const blocked = (reasonCode: string): Binding => ({ kind: 'blocked', reasonCode })
  const reason = await learnDelayedCheckBindingBlock(ctx, assignment, row, canvasPreparation, noveltyVerified)
  if (reason) {
    if (reason === 'novel_item_unavailable' && hasStoredPilotScope(row))
      await recordPilotCheckDenial(ctx, assignment, row, 'stimulus_exposed')
    return blocked(reason)
  }
  if (row.userId !== assignment.userId || row.contextPins.kind === 'calibration') return blocked('pins_mismatch')
  const existing = row.contextPins.kind === 'session' ? await ctx.db.get(row.contextPins.studySessionId) : null
  const priorContent = row.contextPins.kind === 'session' ? await ctx.db.get(row.contextPins.sessionContentId) : null
  if (existing?.userId !== assignment.userId || existing.assessmentOpportunityId !== row._id || priorContent?.assessmentOpportunityId !== row._id) {
    const source = await ctx.db.get(row.contextPins.studyPlanRevisionId)
    if (source && !await hasLearnDedicatedCheckCapacity(ctx, assignment.userId, source)) {
      await recordCheckCapacityMissing(ctx, assignment, row)
      return blocked(LEARN_SYSTEM_CHECK_CAPACITY)
    }
  }
  const cold = row.purpose.kind === 'measurement_cold' && assignment.checkSurface?.surface === 'canvas'
  if (row.purpose.kind !== 'measurement_delayed' && !cold || row.assessmentPins.kind !== 'measurement') return blocked('pins_mismatch')
  const userId = assignment.userId
  const canvasSurface = learnCheckUsesCanvasSurface(assignment)
  const pilotCanvas = isPilotDelayedCanvasCheck(assignment, row)
  if (row.contextPins.kind === 'session' && existing?.userId === userId && existing.assessmentOpportunityId === row._id && priorContent?.assessmentOpportunityId === row._id) {
    await recordPilotDeliveryWitness(ctx, row)
    return { kind: 'ready', sessionId: existing._id, scheduledStartAt: existing.scheduledStartAt }
  }
  const item = (await ctx.db.get(row.assessmentPins.itemPins.itemId))!
  const timezone = row.purpose.kind === 'measurement_delayed' ? row.purpose.clock.timezone : assignment.enrollmentTimezone
  const purpose = cold ? 'measurement_cold' as const : 'measurement_delayed' as const
  const pilotConfigurationVersion = canvasConfigurationVersion(assignment, row, canvasPreparation)
  const providerModel = pilotCanvas && assignment.scoringBinding.kind === 'model' ? assignment.scoringBinding.requestedModel
    : canvasPreparation?.providerModel ?? priorContent?.providerModel
  if (target && (target.userId !== userId || target.primaryObjectiveId !== row.objectiveId
    || target.placementKind !== 'retained_review' || !['planned', 'blocked'].includes(target.status))) return blocked('pins_mismatch')
  if (target && target.studyPlanRevisionId !== row.contextPins.studyPlanRevisionId) {
    const [sourcePlan, targetPlan] = await Promise.all([ctx.db.get(row.contextPins.studyPlanRevisionId), ctx.db.get(target.studyPlanRevisionId)])
    const root = targetPlan && await ctx.db.get(targetPlan.studyPlanId)
    if (!sourcePlan || !targetPlan || targetPlan.userId !== userId || targetPlan.status !== 'accepted'
      || sourcePlan.studyPlanId !== targetPlan.studyPlanId || root?.activeRevisionId !== targetPlan._id
      || !await hasLearnReflowPlanAuthority(ctx, userId, sourcePlan, row.contextPins.planRecordRevision)) return blocked('pins_mismatch')
    target = undefined
  }
  const now = Date.now()
  ctx = await withStoredPilotMembership(ctx, row)
  const sessionId = target?._id ?? await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: row.contextPins.studyPlanRevisionId,
    primaryObjectiveId: row.objectiveId, status: 'ready', revision: 1, scheduledStartAt: row.openAt, scheduledEndAt: row.closeAt,
    timezone, placementKind: 'review', schedulingPriority: 'due_review', schedulerVersion: VERSION })
  const sessionRevision = target ? target.revision + 1 : 1
  const inputDigest = await privacyDigest([VERSION, row._id, row.assessmentPins.itemPins, sessionId, assignment.flow])
  const contentId = await ctx.db.insert('sessionContent', { userId, studySessionId: sessionId, studyPlanRevisionId: row.contextPins.studyPlanRevisionId,
    blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, revision: 1, status: 'published', inputDigest,
    generatorVersion: VERSION, providerModel, assessmentPurpose: purpose, assessmentOpportunityId: row._id,
    createdAt: now, publishedAt: now })
  const contextPins = { kind: 'session' as const, studyPlanId: row.contextPins.studyPlanId, studyPlanRevisionId: row.contextPins.studyPlanRevisionId,
    planRevision: row.contextPins.planRevision, planRecordRevision: row.contextPins.planRecordRevision, studySessionId: sessionId, sessionRevision,
    sessionContentId: contentId, contentRevision: 1, contentInputDigest: inputDigest, generatorVersion: VERSION,
    ...(row.contextPins.checkSurface ? { checkSurface: row.contextPins.checkSurface } : {}) }
  let canvasPins: Extract<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'session' }>['canvas']
  if (canvasSurface && item.responseSpec.kind === 'bounded_rubric') {
    const threadId = await ctx.db.insert('learningThreads', { userId, originalNeed: 'Complete the assigned check.', outcome: 'Assigned check', outcomeProvenance: 'explicit',
      intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: row.learningVoidId, sourceScope: { kind: 'none' },
      evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
    const claims = await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id)).take(33)
    const plan = await composeAdaptiveActivityPlan({ activityId: `assessment:${row._id}`, threadId, boundaryOrdinal: 1, planRevision: 1,
      activityClass: 'factual', intent: 'master', objectiveId: row.objectiveId, purpose: 'Complete the assigned check.', reasonCode: 'assessment_check', primitiveSequence: [],
      requiredAction: { kind: 'submit_response', label: 'Submit response' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
      accessibilityMetadata: { heading: 'Assigned check', instructions: 'Submit your response.', focusTargetTestId: 'learn-primitive-independent-application', liveRegionMode: 'polite' },
      pins: { learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, sessionContentId: contentId }, evidenceReferences: [],
      generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: inputDigest, generatorVersion: VERSION },
      decisionInputs: { intentRevision: 1, routerVersion: ADAPTIVE_ASSESSMENT_PLAN_VERSION, availableTime: '15', sourceState: 'ready', sourceInputs: [],
        priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      assessmentReference: { version: ADAPTIVE_ASSESSMENT_PLAN_VERSION, assessmentOpportunityId: row._id, deliveryGrantId: null,
        item: { itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest }, responseSpec: item.responseSpec,
        claims: claims.map(claim => ({ claimId: claim._id, revision: claim.revision, claimDigest: claim.claimDigest })) } })
    const { pins: _pins, threadId: _threadId, objectiveId: _objectiveId, evidenceReferences: _evidenceReferences, ...fields } = plan
    const activityId = await ctx.db.insert('learningThreadActivities', { ...fields, userId, threadId, status: 'eligible', learningVoidId: row.learningVoidId,
      blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, sessionContentId: contentId, evidenceReferences: [], createdAt: now, updatedAt: now })
    await ctx.db.patch(threadId, { currentActivityId: activityId })
    canvasPins = { threadId, threadRevision: 1, activityId, activityRevision: plan.planRevision, planVersion: plan.planVersion,
      replayVersion: plan.replayVersion, rendererVersion: plan.rendererVersion, evaluationVersion: plan.evaluationContract.version,
      pilotConfigurationVersion: pilotConfigurationVersion! }
  }
  await ctx.db.patch(sessionId, { status: 'ready', revision: sessionRevision, scheduledStartAt: row.openAt, scheduledEndAt: row.closeAt,
    timezone, assistanceRevision: 0, assessmentOpportunityId: row._id, assessmentPurpose: purpose,
    schedulerVersion: VERSION, auditReasonCode: undefined })
  await ctx.db.patch(row._id, { contextPins: { ...contextPins, ...(canvasPins ? { canvas: canvasPins } : {}) }, revision: row.revision + 1,
    ...(assignment.checkSurface ? { deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true } } : {}) })
  const bound = (await ctx.db.get(row._id))!
  if (pilotCanvas && (learnAssessmentBoundSurface(assignment, bound.contextPins) !== 'canvas'
    || await measurementCanvasReason(ctx, userId, bound, true))) throw new Error('New pilot Canvas binding is unavailable')
  await recordPilotDeliveryWitness(ctx, bound)
  await writeMeasurementOpportunityFact(ctx, assignment, bound)
  return { kind: 'ready', sessionId, scheduledStartAt: row.openAt }
}

export async function resolveLearnRetainedShell(ctx: MutationCtx, userId: string, sessionId: Id<'studySessions'> | null, basisAttemptId: Id<'masteryAttempts'>) {
  const session = sessionId ? (await ctx.db.get(sessionId))! : null
  const basis = (await ctx.db.get(basisAttemptId))!
  const protocol = getFrozenLearnMeasurementProtocol()
  let reasonCode = 'no_item'
  if (!protocol) reasonCode = 'protocol_not_frozen'
  else if (basis.blueprintRevisionId && basis.attemptLocalDate && basis.attemptTimezone && basis.acceptedAt !== undefined) {
    const assignmentKey = await privacyDigest(['learn-v2.measurement-episode.v1', await masteryScopeKey(userId, basis.blueprintRevisionId, basis.objectiveId), protocol.epoch])
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_assignmentKey', q => q.eq('userId', userId).eq('assignmentKey', assignmentKey)).unique()
    if (assignment?.status === 'admitted') {
      if (assignment.protocolVersion !== protocol.version || assignment.windowPolicyDigest !== await measurementWindowPolicyDigest(protocol)) reasonCode = 'protocol_not_frozen'
      else {
        if (await materializeLearnMeasurementAssignment(ctx, assignment, protocol, Date.now()) === SEPARATION_VERIFICATION_INCOMPLETE)
          throw new ConvexError(SEPARATION_VERIFICATION_INCOMPLETE)
        const originals = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId).eq('assignmentId', assignment._id)).take(9)
        const first = originals.length > 8 ? null : originals.filter(row => row.originalSlot && !row.replacesOpportunityId && row.purpose.kind === 'measurement_delayed'
          && row.openAt >= basis.acceptedAt! && isLearnRetainedPromotionTimeEligible({ previousState: 'independent', acceptedAt: row.openAt,
            firstIndependentLocalDate: basis.attemptLocalDate!, firstIndependentTimezone: basis.attemptTimezone! }))
          .sort((a, b) => a.openAt - b.openAt || a.delayedCheckId.localeCompare(b.delayedCheckId))[0]
        if (first) {
          if (Date.now() >= first.closeAt) {
            const disposition = hasStoredPilotScope(first) ? pilotCheckDisposition(first.reasonCode, first.purpose.kind) : null
            reasonCode = disposition?.reasonCode ?? 'missed_window'
          }
          else {
            const bound = await bindLearnDelayedCheck(ctx, assignment, first, session ?? undefined)
            if (bound.kind === 'ready') {
              if (sessionId && bound.sessionId !== sessionId) await ctx.db.delete(sessionId)
              return { sessionId: bound.sessionId, scheduledStartAt: bound.scheduledStartAt }
            }
            reasonCode = bound.reasonCode
            if (reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) throw new ConvexError(reasonCode)
            if (reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) {
              if (sessionId) await ctx.db.delete(sessionId)
              return null
            }
          }
        }
      }
    }
  }
  if (!sessionId || !session) return null
  await ctx.db.patch(sessionId, { status: 'blocked', assessmentPurpose: 'retained_transfer', auditReasonCode: reasonCode, revision: session.revision + 1 })
  return { sessionId, scheduledStartAt: session.scheduledStartAt }
}
