import { hasStoredPilotScope, isRetiringPilot, withStoredPilotMembership } from './learnV2PilotBoundary'
import { ConvexError } from 'convex/values'
import { deleteLearnSession, getLearnSession, insertLearnSession, legacyLearnSessionReads, patchLearnSession, promoteLearnSession } from './learnV2SessionStates'
import { deleteLearnPlanPin, readLearnAssessmentPlanPin, releaseLearnPlanPin, retainLearnAssessmentPlanPin } from './learnV2PlanPins'
import { MeasurementValidationError, requireMeasurementCapability } from './learnV2MeasurementItems'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { classifyMeasurementItemPublicSources } from './learnPhaseGDownstreamAuthority'
import { ADAPTIVE_ASSESSMENT_PLAN_VERSION, composeAdaptiveActivityPlan } from '../../shared/learn-adaptive-activity-plan'
import { pilotCanvasManifestAllows } from './learnV2PilotCanvasManifest'
import { isLearnRetainedPromotionTimeEligible, isLearnSystemMissingReason, LEARN_SYSTEM_CHECK_CAPACITY } from '../../shared/learn-v2-delayed-check'
import { learnMeasurementItemPinsSchema, learnAssessmentBoundSurface } from '../../shared/learn-v2-measurement'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../../shared/learn-v2-responses'
import { getFrozenLearnMeasurementProtocol, matchesLearnMeasurementWindowPolicy } from './learnV2MeasurementAssignment'
import { resolveLearnBaselineMasteryScorerModel } from '../../server/utils/learn-model-router'
import { measurementCanvasReason, measurementCaseExposed, measurementFlowAccessReason, measurementFlowReason, measurementItemReason, measurementPromptMatches, measurementScopeReason,
  todayMeasurementCaseExposed, writeMeasurementOpportunityFact, type AdmittedAssignment } from './learnV2Measurement'
import { finalizeExpiredTodayAdmission, materializeLearnMeasurementAssignment, recordPilotCheckDenial, settlePilotCheck } from './learnV2MeasurementDueWork'
import { isCheckFailurePhase, patchOrdinaryLearnCheckClosure, pilotCheckDisposition } from './learnV2PilotCheckDisposition'
import { readPilotCheckDisposition } from './learnV2PilotStimulusExposure'
import { observePilotTodayRouteLoss, recordPilotDeliveryWitness } from './learnV2PilotDeliveryWindow'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { masteryScopeKey } from './learnV2MasteryScope'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { hasLearnReflowPlanAuthority, readLearnDedicatedCheckCapacity, isDedicatedLearnCheck, LEARN_DELAYED_DELIVERY_VERSION } from './learnV2FixedChecks'
import { canvasPilotDecision, hasTodayReadRoom, isFrozenTodayMiss, readTodayAdmission, readTodayPreparationRows, TODAY_PLAYABILITY_READ_LIMIT, transitionTodayAdmission, usesTodayAdmission, usesTodayAdmissionClose } from './learnV2TodayAdmission'
import { isLearnReadIncomplete, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { resolveStoredMeasurementWork } from './learnV2StoredWork'
import { validateAdaptiveActivityPrimitive } from '../../shared/learn-adaptive-activity-registry'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'

const VERSION = LEARN_DELAYED_DELIVERY_VERSION
type Binding = { kind: 'ready', sessionId: Id<'studySessions'>, scheduledStartAt: number } | { kind: 'blocked', reasonCode: string }

async function readDelayedCheckSession(ctx: MutationCtx | QueryCtx, id: Id<'studySessions'>) {
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  const session = await getLearnSession(ctx, id, legacy)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  return session
}

async function readPinnedDelayedSession(ctx: MutationCtx | QueryCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  current?: Doc<'studySessions'>) {
  const canvasCold = row.purpose.kind === 'measurement_cold' && row.contextPins.kind === 'session'
    && row.contextPins.canvas && row.contextPins.generatorVersion === 'learn-v2.canvas-preparation.v1'
  const cold = row.purpose.kind === 'measurement_cold' && row.contextPins.kind === 'session' && (row.contextPins.checkSurface?.surface === 'canvas' || canvasCold)
  if (row.userId !== userId || row.purpose.kind !== 'measurement_delayed' && !cold
    || row.contextPins.kind !== 'session' || row.contextPins.generatorVersion !== VERSION && !canvasCold) return null
  const session = current ?? await readDelayedCheckSession(ctx, row.contextPins.studySessionId)
  if (!session || session.userId !== userId || session._id !== row.contextPins.studySessionId
    || session.assessmentOpportunityId !== row._id || session.assessmentPurpose !== row.purpose.kind
    || canvasCold && session.schedulerVersion !== VERSION
    || session.studyPlanRevisionId !== row.contextPins.studyPlanRevisionId || session.primaryObjectiveId !== row.objectiveId
    || session.startedSessionContentId !== undefined && (session.startedSessionContentId !== row.contextPins.sessionContentId
      || session.startedSessionContentRevision !== row.contextPins.contentRevision)
    || session.revision !== row.contextPins.sessionRevision) return null
  return { session, pins: row.contextPins }
}

export async function readLearnDelayedCheckBinding(ctx: MutationCtx | QueryCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  current?: Doc<'studySessions'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const binding = await readPinnedDelayedSession(ctx, userId, row, current)
  if (!binding) return null
  const { session, pins } = binding
  const content = await ctx.db.get(pins.sessionContentId)
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.assessmentOpportunityId !== row._id
    || content.studyPlanRevisionId !== pins.studyPlanRevisionId || content.blueprintRevisionId !== row.blueprintRevisionId || content.objectiveId !== row.objectiveId
    || content.assessmentPurpose !== row.purpose.kind || content.generatorVersion !== pins.generatorVersion
    || content.revision !== pins.contentRevision || content.inputDigest !== pins.contentInputDigest) return null
  return { session, content }
}

export async function finalizeLearnDelayedCheckSession(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  current?: Doc<'studySessions'>): Promise<'completed' | 'missed' | 'cancelled' | null> {
  if (row.userId !== userId) return null
  const pilot = hasStoredPilotScope(row)
  if (pilot && !row.submissionId && !isCheckFailurePhase(row.phase)) return null
  if (pilot && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, userId)) return null
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (row.assignmentId && assignment?.userId !== userId) return null
  const work = !pilot ? await resolveStoredMeasurementWork(ctx, { userId, assessment: row, session: current, assignment }) : null
  const now = Date.now()
  const systemLate = row.reasonCode === 'missing_cold' || isLearnSystemMissingReason(row.reasonCode)
  const terminal = isCheckFailurePhase(row.phase)
  if (terminal) await releaseLearnPlanPin(ctx, row.workPlanPinId, userId, { assessmentOpportunityId: row._id, teachingExecutionRef: row.teachingExecutionRef })
  let observedRouteLoss = false
  if (row.todayAdmission === 'open' && (row.submissionId || terminal)) {
    if (!pilot) {
      await observePilotTodayRouteLoss(ctx, userId)
      observedRouteLoss = true
    }
    await transitionTodayAdmission(ctx, userId, { kind: 'release', id: row._id })
    await ctx.db.patch(row._id, { todayAdmission: 'closed' })
  }
  if (!pilot && !row.submissionId && !terminal && await usesTodayAdmissionClose(ctx, row)) return null
  const storedToday = !pilot && row.todayAdmission !== undefined
  const missed = storedToday && isFrozenTodayMiss(row, now)
  const status = row.submissionId ? 'completed'
    : systemLate || ['invalid', 'cancelled'].includes(row.phase) || pilot && row.reasonCode === 'abandoned' ? 'cancelled'
    : pilot ? (row.phase === 'abandoned' || now >= row.closeAt ? 'missed' : null)
    : missed ? 'missed' : row.phase === 'abandoned' ? 'cancelled' : null
  if (!status) return null
  const binding = storedToday || work?.fixed || systemLate
    ? await readPinnedDelayedSession(ctx, userId, row, current) : await readLearnDelayedCheckBinding(ctx, userId, row, current)
  const correctMiss = systemLate || pilot && status === 'cancelled'
  if (!binding || !['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', ...(correctMiss ? ['missed'] : [])].includes(binding.session.status)) return null
  const { session } = binding
  if (isDedicatedLearnCheck(session) && !session.hasCompactState) await promoteLearnSession(ctx, session)
  if (!pilot && !observedRouteLoss) await observePilotTodayRouteLoss(ctx, userId)
  // Operational closure keeps the accepted content and assistance revision pinned.
  await patchLearnSession(ctx, session._id, { status, ...(status === 'missed' ? { missedAt: storedToday ? row.closeAt : now, auditReasonCode: 'session_expired' }
    : status === 'cancelled' ? { auditReasonCode: row.reasonCode ?? 'assessment_unavailable', ...(correctMiss ? { missedAt: undefined } : {}) } : {}) })
  return status
}

export async function deleteLearnCheckBatch(ctx: MutationCtx, userId: string, rows: Doc<'learnAssessmentOpportunities'>[],
  reasonCode: 'void_deleted' | 'account_deleted') {
  for (const row of rows) {
    if (row.userId !== userId) throw new Error('Learn check deletion ownership mismatch')
    const admitted = row.todayAdmission === 'open'
    if (!hasStoredPilotScope(row) && (admitted || LEARN_MEASUREMENT_CAPABILITIES.responses)) {
      if (!await hasTodayReadRoom(ctx, 4)) break
      try {
        if (admitted && reasonCode === 'void_deleted' && Date.now() >= row.closeAt)
          await finalizeExpiredTodayAdmission(ctx, userId, row)
        else await finalizeLearnDelayedCheckSession(ctx, userId, { ...row, todayAdmission: admitted ? 'closed' : row.todayAdmission,
          phase: 'cancelled', reasonCode })
      } catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        break
      }
    }
    if (admitted) {
      if (!hasStoredPilotScope(row)) await observePilotTodayRouteLoss(ctx, userId)
      await transitionTodayAdmission(ctx, userId,
        { kind: 'release', id: row._id, wake: reasonCode === 'account_deleted' ? false : undefined })
    }
    await deleteLearnPlanPin(ctx, row.workPlanPinId, userId, { assessmentOpportunityId: row._id, teachingExecutionRef: row.teachingExecutionRef })
    await ctx.db.delete(row._id)
  }
  return rows.length > 0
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
  row: Doc<'learnAssessmentOpportunities'>, canvasPreparation?: CanvasPreparation, dependenciesOrNovelty?: Set<string> | boolean,
  sourceSnapshotIds?: Set<Id<'learnSourceSnapshots'>>): Promise<string | null> {
  const dependencies = dependenciesOrNovelty instanceof Set ? dependenciesOrNovelty : undefined
  const noveltyVerified = dependenciesOrNovelty === true
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return 'disabled'
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!protocol) return 'protocol_not_frozen'
  if (assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return 'evidence_unavailable'
  if (assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
    || !await matchesLearnMeasurementWindowPolicy(protocol, assignment.windowPolicyDigest)) return 'protocol_not_frozen'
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
  const reason = await measurementScopeReason(ctx, userId, row, dependencies)
    ?? (pilotCanvas ? await measurementFlowAccessReason(ctx, userId, assignment.flow, protocol)
      : await measurementFlowReason(ctx, userId, assignment.flow, row, protocol))
    ?? await measurementItemReason(ctx, userId, learnMeasurementItemPinsSchema.parse(row.assessmentPins.itemPins), row, row.scoringBinding,
      { dependencies, checkContents: dependencies !== undefined, sourceSnapshotIds, requireCanvasPayload: pilotCanvas })
    ?? (hasStoredPilotScope(row) ? (noveltyVerified ? null : (await readPilotCheckDisposition(ctx, row))?.reasonCode ?? null)
      : await (dependencies ? todayMeasurementCaseExposed : measurementCaseExposed)(ctx, userId, row.assessmentPins.itemPins.caseId, row._id) ? 'novel_item_unavailable' : null)
  if (reason) return reason
  if (row.submissionId || row.pilotLearnerCancelledAt !== undefined || ['invalid', 'abandoned', 'cancelled'].includes(row.phase)) return row.reasonCode ?? 'assessment_unavailable'
  const existing = row.contextPins.kind === 'session' ? await readDelayedCheckSession(ctx, row.contextPins.studySessionId) : null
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
  if (dependencies && !await measurementPromptMatches(item, row.assessmentPins.itemPins.promptDigest)) return 'evidence_unavailable'
  if (dependencies && canvasSurface && !validateAdaptiveActivityPrimitive({ type: 'independent_application', action: 'submit_response',
    props: { prompt: item.prompt, responseFormat: 'short_text', draftPersistence: false } }).ok) return 'response_format_unavailable'
  if (canvasSurface && (item.responseSpec.kind !== 'bounded_rubric' || !pilotCanvas && !canvasPreparation && (row.contextPins.kind !== 'session' || !row.contextPins.canvas))) return 'response_format_unavailable'
  if (canvasSurface) {
    const pilotConfigurationVersion = canvasConfigurationVersion(assignment, row, canvasPreparation)
    const model = row.scoringBinding.kind === 'model' ? row.scoringBinding.requestedModel : ''
    const contract = 'learn-adaptive.activity-contract.v1', evaluation = 'learn-adaptive.evaluation.v1'
    const allowed = hasStoredPilotScope(row)
      ? await pilotCanvasManifestAllows(ctx, row, model, { version: pilotConfigurationVersion, contract, evaluation })
      : await canvasPilotDecision(userId, row.scoringBinding, contract, evaluation, pilotConfigurationVersion)
    if (!allowed) return assignment.checkSurface ? 'pilot_not_admitted' : 'canvas_not_admitted'
  }
  return null
}

export async function bindLearnDelayedCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  target?: Doc<'studySessions'>, canvasPreparation?: CanvasPreparation, dependenciesOrNovelty?: Set<string> | boolean): Promise<Binding> {
  const dependencies = dependenciesOrNovelty instanceof Set ? dependenciesOrNovelty : undefined
  const blocked = (reasonCode: string): Binding => ({ kind: 'blocked', reasonCode })
  if (!dependencies && !hasStoredPilotScope(row) && await usesTodayAdmission(ctx, row, assignment)) {
    const { entry, reason } = await readTodayAdmission(ctx, assignment.userId, row)
    if (entry) return { kind: 'ready', sessionId: entry.studySessionId, scheduledStartAt: entry.openAt }
    if (row.todayAdmission !== 'scheduled' || Date.now() >= row.openAt) return blocked(reason ?? 'assessment_unavailable')
  }
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  const reason = await learnDelayedCheckBindingBlock(ctx, assignment, row, canvasPreparation, dependenciesOrNovelty, sourceSnapshotIds)
  if (reason) {
    if (reason === 'novel_item_unavailable' && hasStoredPilotScope(row))
      await recordPilotCheckDenial(ctx, assignment, row, 'stimulus_exposed')
    return blocked(reason)
  }
  if (row.userId !== assignment.userId || row.contextPins.kind === 'calibration') return blocked('pins_mismatch')
  const existing = row.contextPins.kind === 'session' ? await readDelayedCheckSession(ctx, row.contextPins.studySessionId) : null
  const priorContent = row.contextPins.kind === 'session' ? await ctx.db.get(row.contextPins.sessionContentId) : null
  if (existing?.userId !== assignment.userId || existing.assessmentOpportunityId !== row._id || priorContent?.assessmentOpportunityId !== row._id) {
    if (dependencies && !await hasTodayReadRoom(ctx, 3)) throwLearnReadBudgetExceeded()
    const source = await ctx.db.get(row.contextPins.studyPlanRevisionId)
    const root = source && dependencies ? await ctx.db.get(source.studyPlanId) : null
    const active = root?.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : null
    if (dependencies && !active) return blocked('pins_mismatch')
    if (source) {
      const capacity = await readLearnDedicatedCheckCapacity(ctx, assignment.userId, source, active ?? undefined)
      if (capacity === 'plan_unavailable') return blocked('pins_mismatch')
      if (capacity === 'at_capacity') {
        await recordCheckCapacityMissing(ctx, assignment, row)
        return blocked(LEARN_SYSTEM_CHECK_CAPACITY)
      }
    }
  }
  const cold = row.purpose.kind === 'measurement_cold' && assignment.checkSurface?.surface === 'canvas'
  if (row.purpose.kind !== 'measurement_delayed' && !cold || row.assessmentPins.kind !== 'measurement') return blocked('pins_mismatch')
  const userId = assignment.userId
  const canvasSurface = learnCheckUsesCanvasSurface(assignment)
  const pilotCanvas = isPilotDelayedCanvasCheck(assignment, row)
  if (row.contextPins.kind === 'session' && existing?.userId === userId && existing.assessmentOpportunityId === row._id && priorContent?.assessmentOpportunityId === row._id) {
    await recordPilotDeliveryWitness(ctx, row)
    await retainLearnAssessmentPlanPin(ctx, row, { sourceSnapshotIds: [...sourceSnapshotIds] })
    if (row.todayAdmission !== undefined) await promoteLearnSession(ctx, existing)
    return { kind: 'ready', sessionId: existing._id, scheduledStartAt: existing.scheduledStartAt }
  }
  const item = (await ctx.db.get(row.assessmentPins.itemPins.itemId))!
  const canvasClaims = canvasSurface && item.responseSpec.kind === 'bounded_rubric'
    ? ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id)) : null
  const claims = canvasClaims ? dependencies ? await readTodayPreparationRows(ctx, canvasClaims, 33) : await canvasClaims.take(33) : []
  if (!claims) throwLearnReadBudgetExceeded()
  const timezone = row.purpose.kind === 'measurement_delayed' ? row.purpose.clock.timezone : assignment.enrollmentTimezone
  const purpose = cold ? 'measurement_cold' as const : 'measurement_delayed' as const
  const pilotConfigurationVersion = canvasConfigurationVersion(assignment, row, canvasPreparation)
  const providerModel = pilotCanvas && assignment.scoringBinding.kind === 'model' ? assignment.scoringBinding.requestedModel
    : canvasPreparation?.providerModel ?? resolveLearnBaselineMasteryScorerModel(priorContent?.providerModel, undefined, priorContent?.modelRoutingVersion)
  if (target && (target.userId !== userId || target.primaryObjectiveId !== row.objectiveId
    || target.placementKind !== 'retained_review' || !['planned', 'blocked'].includes(target.status))) return blocked('pins_mismatch')
  if (target && target.studyPlanRevisionId !== row.contextPins.studyPlanRevisionId) {
    const [sourcePlan, targetPlan] = await Promise.all([ctx.db.get(row.contextPins.studyPlanRevisionId), ctx.db.get(target.studyPlanRevisionId)])
    const root = targetPlan && await ctx.db.get(targetPlan.studyPlanId)
    if (!sourcePlan || !targetPlan || targetPlan.userId !== userId || targetPlan.status !== 'accepted'
      || sourcePlan.studyPlanId !== targetPlan.studyPlanId || root?.activeRevisionId !== targetPlan._id
      || !(await readLearnAssessmentPlanPin(ctx, row, sourcePlan, true)
        || await hasLearnReflowPlanAuthority(ctx, userId, sourcePlan, row.contextPins.planRecordRevision))) return blocked('pins_mismatch')
    target = undefined
  }
  const now = Date.now()
  ctx = await withStoredPilotMembership(ctx, row)
  const sessionId = target?._id ?? await insertLearnSession(ctx, { userId, studyPlanRevisionId: row.contextPins.studyPlanRevisionId,
    primaryObjectiveId: row.objectiveId, status: 'ready', revision: 1, scheduledStartAt: row.openAt, scheduledEndAt: row.closeAt,
    timezone, placementKind: 'review', schedulingPriority: 'due_review', schedulerVersion: VERSION })
  const sessionRevision = target ? target.revision + 1 : 1
  const inputDigest = await privacyDigest([VERSION, row._id, row.assessmentPins.itemPins, sessionId, assignment.flow])
  const delayedPublicAudit = HAS_PHASE_G_CAPABILITIES
    ? await classifyMeasurementItemPublicSources(ctx, userId, row.assessmentPins.itemPins.itemId, sourceSnapshotIds)
    : {}
  const contentId = await ctx.db.insert('sessionContent', { userId, studySessionId: sessionId, studyPlanRevisionId: row.contextPins.studyPlanRevisionId,
    blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, revision: 1, status: 'published',
    ...delayedPublicAudit,
    inputDigest,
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
  await patchLearnSession(ctx, sessionId, { status: 'ready', revision: sessionRevision, scheduledStartAt: row.openAt, scheduledEndAt: row.closeAt,
    timezone, assistanceRevision: 0, assessmentOpportunityId: row._id, assessmentPurpose: purpose,
    schedulerVersion: VERSION, auditReasonCode: undefined })
  const boundPins = { ...contextPins, ...(canvasPins ? { canvas: canvasPins } : {}) }
  await ctx.db.patch(row._id, { contextPins: boundPins, revision: row.revision + 1,
    ...(assignment.checkSurface ? { deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true } } : {}) })
  const bound = (await ctx.db.get(row._id))!
  if (pilotCanvas && (learnAssessmentBoundSurface(assignment, bound.contextPins) !== 'canvas'
    || await measurementCanvasReason(ctx, userId, bound, true))) throw new Error('New pilot Canvas binding is unavailable')
  await recordPilotDeliveryWitness(ctx, bound)
  await retainLearnAssessmentPlanPin(ctx, { ...row, contextPins: boundPins }, { sourceSnapshotIds: [...sourceSnapshotIds] })
  await writeMeasurementOpportunityFact(ctx, assignment, bound)
  if (!hasStoredPilotScope(bound) && !canvasSurface) await observePilotTodayRouteLoss(ctx, userId)
  return { kind: 'ready', sessionId, scheduledStartAt: row.openAt }
}

export async function resolveLearnRetainedShell(ctx: MutationCtx, userId: string, sessionId: Id<'studySessions'> | null, basisAttemptId: Id<'masteryAttempts'>) {
  const session = sessionId ? (await getLearnSession(ctx, sessionId))! : null
  const basis = (await ctx.db.get(basisAttemptId))!
  const protocol = getFrozenLearnMeasurementProtocol()
  let reasonCode = 'no_item'
  if (!isLegacyTeachingAllowed([basis.teachingExecutionRef, session?.teachingExecutionRef])) reasonCode = 'no_item'
  else if (!protocol) reasonCode = 'protocol_not_frozen'
  else if (basis.blueprintRevisionId && basis.attemptLocalDate && basis.attemptTimezone && basis.acceptedAt !== undefined) {
    const assignmentKey = await privacyDigest(['learn-v2.measurement-episode.v1', await masteryScopeKey(userId, basis.blueprintRevisionId, basis.objectiveId), protocol.epoch])
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_assignmentKey', q => q.eq('userId', userId).eq('assignmentKey', assignmentKey)).unique()
    if (assignment?.status === 'admitted') {
      if (assignment.protocolVersion !== protocol.version || !await matchesLearnMeasurementWindowPolicy(protocol, assignment.windowPolicyDigest)) reasonCode = 'protocol_not_frozen'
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
            if (hasStoredPilotScope(first)) {
              const disposition = pilotCheckDisposition(first.reasonCode, first.purpose.kind)
              reasonCode = disposition?.reasonCode ?? 'missed_window'
            } else {
              const closed = (await ctx.db.get(first._id))!
              if (await usesTodayAdmissionClose(ctx, closed, assignment) && !closed.todayWindowOutcome) return null
              reasonCode = closed.todayWindowOutcome?.reasonCode ?? closed.reasonCode ?? 'system_due_work_late'
            }
          }
          else {
            const bound = await bindLearnDelayedCheck(ctx, assignment, first, session ?? undefined)
            if (bound.kind === 'ready') {
              if (sessionId && bound.sessionId !== sessionId) await deleteLearnSession(ctx, sessionId)
              return { sessionId: bound.sessionId, scheduledStartAt: bound.scheduledStartAt }
            }
            reasonCode = bound.reasonCode
            if (reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) throw new ConvexError(reasonCode)
            if (reasonCode === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
            if (reasonCode === LEARN_SYSTEM_CHECK_CAPACITY || await usesTodayAdmission(ctx, first, assignment)) {
              if (sessionId) await deleteLearnSession(ctx, sessionId)
              return null
            }
          }
        }
      }
    }
  }
  if (!sessionId || !session) return null
  await patchLearnSession(ctx, sessionId, { status: 'blocked', assessmentPurpose: 'retained_transfer', auditReasonCode: reasonCode, revision: session.revision + 1 })
  return { sessionId, scheduledStartAt: session.scheduledStartAt }
}
