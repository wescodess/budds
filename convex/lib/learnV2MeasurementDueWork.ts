import { hasStoredPilotScope, isRetiringPilot, pilotMarkerReadContext, withPilotMembership } from './learnV2PilotBoundary'
import { pilotCheckSeparationStatus } from './learnV2ArtifactLineage'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { PILOT_STIMULUS_VERIFICATION_GRACE_MS, readPilotCheckDisposition, pilotStimulusExposureStatus } from './learnV2PilotStimulusExposure'
import { isCheckFailurePhase, patchLearnCheckProgress, patchOrdinaryLearnCheckClosure, recordPilotDeliveryDenial, writePilotCheckDisposition, type PilotCheckFact } from './learnV2PilotCheckDisposition'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { LEARN_SYSTEM_DUE_WORK_LATE, LEARN_SYSTEM_CHECK_CAPACITY } from '../../shared/learn-v2-delayed-check'
import { localDateAt } from '../../shared/learn-v2-mastery'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  getFrozenLearnMeasurementProtocol, learnMeasurementProtocolSchema, measurementClock,
  measurementWindowPolicyDigest, LEARN_MEASUREMENT_ELIGIBILITY_VERSION, type LearnMeasurementProtocol,
} from './learnV2MeasurementAssignment'
import {
  measurementScopeReason, measurementFlowReason, measurementCanvasReason, measurementItemReason, measurementCaseExposed,
  writeMeasurementOpportunityFact, registerLearnFirstSlotForOwner, linkFirstIndependentClaimForOwner, type AdmittedAssignment,
} from './learnV2Measurement'
import { privacyDigest, liveResponseAggregate } from './learnV2ResponsePrivacy'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { pilotHadDeliveryAccess } from './learnV2PilotAccess'
import { getScopedMasteryRecord } from './learnV2MasteryScope'
import { writeLearnMeasurementEnrollmentFact, nextLearnMeasurementSourceSequence } from './learnV2MeasurementFacts'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { parseLearnContract } from '../../shared/learn-v2-responses'
import { learnAssessmentBoundSurface, learnMeasurementAllocationSchema, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { learnMeasurementEventInputSchema, LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION } from '../../shared/learn-adaptive-events'
import { bindLearnDelayedCheck, finalizeLearnDelayedCheckSession, learnDelayedCheckBindingBlock, readLearnDelayedCheckBinding } from './learnV2DelayedDelivery'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { enqueueLearnDueWork, enqueueLearnOpportunityEdges, hasUnresolvedLearnDueWork, learnDueWorkEnabled, learnOpportunityFaultedInWindow, retireLearnAssignmentFault, retireLearnOwnerFault } from './learnV2DueWorkQueue'

export { learnDueWorkEnabled } from './learnV2DueWorkQueue'

export const LEARN_DUE_WORK_EDGE_PHASES = ['preparing', 'ready', 'test_open'] as const
// Archived Voids are terminal, deleted Void/folder ids never return, an assignment's protocol pins are immutable and its
// cold slot is written with it. These results cannot change without a deployment or operator requeue.
const LEARN_DUE_WORK_SETTLED_ASSIGNMENT_RESULTS: string[] = ['aggregate_unavailable', 'protocol_pins_mismatch', 'missing_cold_opportunity']

// A complete owner sweep through `dueWorkThrough` applied every edge at or before it. Coverage extends to the
// cutoff only when no open or close edge in between is still unapplied.
export async function extendLearnDueWorkCoverage(ctx: MutationCtx, watermark: Doc<'learnMeasurementSourceWatermarks'>, cutoff: number) {
  const from = watermark.dueWorkThrough
  if (from === null || from >= cutoff || !learnDueWorkEnabled()) return
  if (await hasUnresolvedLearnDueWork(ctx, watermark.userId, cutoff)) return
  const opening = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_phase_and_openAt', q =>
    q.eq('userId', watermark.userId).eq('phase', 'preparing').gt('openAt', from).lte('openAt', cutoff)).first()
  if (opening) return
  for (const phase of LEARN_DUE_WORK_EDGE_PHASES) {
    const closing = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_phase_and_closeAt', q =>
      q.eq('userId', watermark.userId).eq('phase', phase).gt('closeAt', from).lte('closeAt', cutoff)).first()
    if (closing) return
  }
  await ctx.db.patch(watermark._id, { dueWorkThrough: cutoff, updatedAt: Date.now() })
}

async function updateOpportunity(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  patch: Partial<Pick<Doc<'learnAssessmentOpportunities'>, 'phase' | 'operationalEligibility' | 'eligibleAt' | 'reasonCode' | 'replacementBinding'>>) {
  if (Object.entries(patch).every(([key, value]) => row[key as keyof typeof row] === value)) return
  ctx = pilotMarkerReadContext(ctx)
  if (await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  const { phase, ...state } = patch
  const fields = { ...state, revision: row.revision + 1 }
  if (isCheckFailurePhase(phase)) {
    await patchOrdinaryLearnCheckClosure(ctx, row, { ...fields, phase })
    await finalizeLearnDelayedCheckSession(ctx, assignment.userId, { ...row, ...patch })
  } else {
    if (patch.operationalEligibility === 'blocked' && patch.reasonCode && patch.reasonCode !== SEPARATION_VERIFICATION_INCOMPLETE)
      await recordPilotDeliveryDenial(ctx, row)
    await patchLearnCheckProgress(ctx, row, { ...fields, ...(phase ? { phase } : {}) })
  }
  await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(row._id))!)
}

type SeparationStatus = Awaited<ReturnType<typeof pilotCheckSeparationStatus>>

export async function closeUnplayableLearnCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>, reasonCode: string,
  separation?: SeparationStatus) {
  if (row.submissionId || !['preparing', 'ready', 'test_open'].includes(row.phase)) return
  if (hasStoredPilotScope(row)) return await settlePilotCheck(ctx, assignment, row, { kind: 'unplayable', separation })
  await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode })
  await updateOpportunity(ctx, assignment, (await ctx.db.get(row._id))!, { phase: 'cancelled' })
}

type ReportScope = Pick<AdmittedAssignment, 'userId' | 'learningVoidId' | 'epoch'>
type CheckSettlement = { kind: 'expiry' | 'terminalization_request' | 'unplayable' | 'replace', separation?: SeparationStatus }
  | { kind: 'withdrawn' | 'capacity_exhausted' | 'scoring_exhausted' }

export async function closePilotCheckForSeparation(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  await settlePilotCheck(ctx, assignment, row, { kind: 'withdrawn' })
}

async function pilotDeliveryLoss(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>): Promise<PilotCheckFact | null> {
  const { userId, contextPins: pins, openAt, closeAt } = row
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery
    || row.operationalEligibility === 'blocked' || pins.kind === 'calibration'
    || row.pilotDeliveryDeniedAt !== undefined && row.pilotDeliveryDeniedAt >= openAt && row.pilotDeliveryDeniedAt < closeAt) return 'evidence_lost'
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (assignment?.status !== 'admitted' || assignment.userId !== userId || assignment.learningVoidId !== row.learningVoidId
    || assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return 'evidence_lost'
  const surface = learnAssessmentBoundSurface(assignment, pins)
  const asOf = Math.min(Date.now(), closeAt - 1)
  if (!surface || !await pilotHadDeliveryAccess(ctx, row, surface, openAt, asOf)) return 'evidence_lost'
  if (surface === 'canvas' && (pins.kind !== 'session' || !pins.canvas
    || await measurementCanvasReason(ctx, userId, row, { asOf, availableSince: openAt, accessVerified: true }))) return 'evidence_lost'
  const eligibleAt = row.eligibleAt ?? (row.purpose.kind === 'measurement_cold' ? openAt : undefined)
  if (row.operationalEligibility !== 'eligible' || eligibleAt === undefined || eligibleAt > openAt) return 'delivery_window_unavailable'
  if (await measurementScopeReason(ctx, userId, row)) return 'evidence_lost'
  const sessionId = pins.kind === 'session' ? pins.studySessionId : row.pilotDeliverySessionId
  const session = sessionId ? await ctx.db.get(sessionId) : null
  if (!session || session.userId !== userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId
    || session.primaryObjectiveId !== row.objectiveId || !['ready', 'in_progress'].includes(session.status)
    || session.scheduledEndAt !== undefined && session.scheduledEndAt < closeAt - 1
    || session.assessmentOpportunityId !== undefined && session.assessmentOpportunityId !== row._id) return 'evidence_lost'
  const timezone = session.timezone ?? assignment.enrollmentTimezone
  if (session.scheduledStartAt > openAt && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(openAt, timezone)) return 'evidence_lost'
  const content = pins.kind === 'session' ? await ctx.db.get(pins.sessionContentId)
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content.objectiveId !== row.objectiveId || content.blueprintRevisionId !== row.blueprintRevisionId
    || content.status !== 'published' || (content.publishedAt ?? content.createdAt) > openAt
    || pins.kind === 'session' && (session.revision !== pins.sessionRevision || content.revision !== pins.contentRevision
      || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion)) return 'evidence_lost'
  if (row.deliveryGrantId) {
    const grant = await ctx.db.get(row.deliveryGrantId)
    const canvas = pins.kind === 'session' ? pins.canvas : undefined
    if (!grant || grant.userId !== userId || grant.assessmentOpportunityId !== row._id || grant.status !== 'granted'
      || grant.serverTime < openAt || grant.serverTime >= closeAt || grant.threadId !== canvas?.threadId || grant.activityId !== canvas?.activityId)
      return 'evidence_lost'
  }
  return null
}

async function settlementFact(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, event: CheckSettlement): Promise<PilotCheckFact | null> {
  if (event.kind === 'withdrawn') return 'evidence_lost'
  if (event.kind === 'scoring_exhausted' || event.kind === 'capacity_exhausted') return event.kind
  const now = Date.now()
  const expired = now >= row.closeAt
  if ((event.kind === 'expiry' || event.kind === 'terminalization_request') && !expired) return null
  const separation = ('separation' in event ? event.separation : undefined) ?? await pilotCheckSeparationStatus(ctx, row.userId, row)
  if (separation === 'incomplete') return 'verification_pending'
  if (separation === 'unavailable') return 'evidence_lost'
  const learnerCancelled = row.pilotLearnerCancelledAt !== undefined && row.openAt <= row.pilotLearnerCancelledAt && row.pilotLearnerCancelledAt < row.closeAt
  if (learnerCancelled && await pilotDeliveryLoss(ctx, row)) return 'evidence_lost'
  const novelty = await readPilotCheckDisposition(ctx, row)
  if (novelty?.kind === 'retry') {
    if (event.kind !== 'expiry' || now < row.closeAt + PILOT_STIMULUS_VERIFICATION_GRACE_MS) return 'verification_pending'
    return learnerCancelled ? 'evidence_lost' : 'delivery_window_unavailable'
  }
  if (novelty?.reasonCode === 'novel_item_unavailable') return learnerCancelled ? 'evidence_lost' : 'stimulus_exposed'
  if (novelty?.reasonCode === 'evidence_unavailable' || event.kind === 'unplayable') return 'evidence_lost'
  if (event.kind === 'replace') return row.phase === 'abandoned' && row.reasonCode === 'abandoned' ? 'learner_ended' : null
  if (learnerCancelled) return 'learner_ended'
  return await pilotDeliveryLoss(ctx, row) ?? (row.purpose.kind === 'measurement_cold' ? 'cold_window_ended' : 'playable_window_ended')
}

export async function settlePilotCheck(ctx: MutationCtx, scope: ReportScope | null, row: Doc<'learnAssessmentOpportunities'>, event: CheckSettlement) {
  if (!hasStoredPilotScope(row) && event.kind !== 'withdrawn' || scope && (scope.userId !== row.userId || scope.learningVoidId !== row.learningVoidId))
    throw new Error('Pilot check scope conflicts')
  ctx = pilotMarkerReadContext(ctx)
  if (await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return null
  if (row.submissionId ? event.kind !== 'withdrawn' && event.kind !== 'scoring_exhausted' : !LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === row.phase)) return null
  if (row.pilotLearnerCancelledAt !== undefined && Date.now() < row.closeAt) {
    if (event.kind === 'withdrawn' || event.kind === 'unplayable' && event.separation !== 'incomplete') await recordPilotDeliveryDenial(ctx, row)
    return null
  }
  const fact = await settlementFact(ctx, row, event).catch((error: unknown) => {
    if (error instanceof PrivacyReadBudgetExceeded) return 'verification_pending' as const
    throw error
  })
  if (!fact) return null
  return await applyPilotCheckSettlement(ctx, scope, row, fact)
}

async function applyPilotCheckSettlement(ctx: MutationCtx, scope: ReportScope | null, row: Doc<'learnAssessmentOpportunities'>, fact: PilotCheckFact,
  replacementBinding?: Doc<'learnAssessmentOpportunities'>['replacementBinding']) {
  const result = await writePilotCheckDisposition(ctx, row, fact, true, replacementBinding)
  if (!result || result.kind === 'retry') return result
  const writer = await withPilotMembership(ctx, row.userId, row.learningVoidId)
  await finalizeLearnDelayedCheckSession(writer, row.userId, result.row)
  if (scope) await writeMeasurementOpportunityFact(writer, scope, result.row)
  return result
}

export async function recordPilotCheckDenial(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  fact: 'stimulus_exposed' | 'evidence_lost') {
  if (assignment._id !== row.assignmentId || assignment.userId !== row.userId || assignment.learningVoidId !== row.learningVoidId)
    throw new Error('Pilot check scope conflicts')
  if (!LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === row.phase) || await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  if (row.pilotLearnerCancelledAt !== undefined) return await recordPilotDeliveryDenial(ctx, row)
  const result = await writePilotCheckDisposition(ctx, row, fact, false)
  if (result?.kind === 'closed')
    await writeMeasurementOpportunityFact(await withPilotMembership(ctx, assignment.userId, assignment.learningVoidId), assignment, result.row)
}

async function emitEligibility(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  const semanticKey = `opportunity:${row._id}:eligible`
  const dedupeKeyHash = await privacyDigest([LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION, assignment.userId, semanticKey])
  const prior = await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_dedupeKeyHash', q => q.eq('userId', assignment.userId).eq('dedupeKeyHash', dedupeKeyHash)).unique()
  if (prior) {
    if (prior.taxonomyVersion !== LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION || prior.assessmentOpportunityId !== row._id) throw new Error('Learn eligibility event identity conflicts')
    return
  }
  const canvas = row.contextPins.kind === 'session' ? row.contextPins.canvas : null
  const { record } = await getScopedMasteryRecord(ctx, assignment.userId, row.blueprintRevisionId, row.objectiveId)
  const event = parseLearnContract(learnMeasurementEventInputSchema, {
    taxonomyVersion: LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION, eventType: 'delayed_check_eligible', eventVersion: 'delayed_check_eligible.v2',
    sourceVersion: LEARN_MEASUREMENT_ELIGIBILITY_VERSION, contractVersion: row.eligibilityPolicyVersion,
    occurredAt: row.eligibleAt, learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId,
    assessmentOpportunityId: row._id, horizonDays: row.horizonDays, measurementEligible: true, masteryEligible: false,
    semanticKey, metadata: { masteryState: record?.state ?? 'unseen' }, ...(canvas ? { threadId: canvas.threadId, activityId: canvas.activityId } : {}),
  })
  const { semanticKey: _semanticKey, ...fields } = event
  await ctx.db.insert('learnActivityEvents', { userId: assignment.userId, ...fields, dedupeKeyHash })
}

async function openingBlockReason(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, row: Doc<'learnAssessmentOpportunities'>) {
  const catalogs = learnDueWorkEnabled()
    ? await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', assignment.userId)).take(2) : null
  return catalogs && (catalogs.length !== 1 || catalogs[0]?.measurementCapability?.enabled !== true) ? 'not_admitted'
    : assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined ? 'evidence_unavailable'
    : await measurementScopeReason(ctx, assignment.userId, row)
      ?? await measurementFlowReason(ctx, assignment.userId, assignment.flow, row, protocol)
      ?? (row.assessmentPins.kind !== 'measurement' ? 'pins_mismatch'
        : await measurementItemReason(ctx, assignment.userId, parseLearnContract(learnMeasurementItemPinsSchema, row.assessmentPins.itemPins), row, assignment.scoringBinding)
          ?? (!hasStoredPilotScope(row) && await measurementCaseExposed(ctx, assignment.userId, row.assessmentPins.itemPins.caseId, row._id) ? 'novel_item_unavailable' : null))
}

async function closingBlockReason(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, row: Doc<'learnAssessmentOpportunities'>) {
  return await openingBlockReason(ctx, assignment, protocol, row)
    ?? (LEARN_MEASUREMENT_CAPABILITIES.delivery ? await learnDelayedCheckBindingBlock(ctx, assignment, row, undefined, true) : null)
}

export async function processLearnMeasurementDueOpportunity(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
  row: Doc<'learnAssessmentOpportunities'>, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  const observedAt = Date.now()
  if (await isRetiringPilot(ctx, { learningVoidId: assignment.learningVoidId }, assignment.userId)) return
  const separation = await pilotCheckSeparationStatus(ctx, assignment.userId, row)
  if (separation === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
  if (separation === 'unavailable') {
    await closePilotCheckForSeparation(ctx, assignment, row)
    return
  }
  ctx = await withPilotMembership(ctx, assignment.userId, assignment.learningVoidId)
  if (row.submissionId || ['cancelled', 'abandoned', 'invalid', 'scored_pass', 'scored_fail'].includes(row.phase)) {
    if (learnDueWorkEnabled()) await writeMeasurementOpportunityFact(ctx, assignment, row)
    return
  }
  if (through < row.openAt || observedAt < row.openAt) return
  if (observedAt >= row.closeAt) {
    if (hasStoredPilotScope(row)) {
      const result = await settlePilotCheck(ctx, assignment, row, { kind: 'expiry', separation })
      return result?.kind === 'retry' ? result.reasonCode : undefined
    }
    const playable = !LEARN_MEASUREMENT_CAPABILITIES.responses || row.deliveryGrantId !== undefined || row.eligibleAt !== undefined && row.eligibleAt < row.closeAt
      && await readLearnDelayedCheckBinding(ctx, assignment.userId, row) !== null
    const unblocked = playable ? 'missed_window' : LEARN_SYSTEM_DUE_WORK_LATE
    const blocked = LEARN_MEASUREMENT_CAPABILITIES.responses && row.operationalEligibility === 'blocked' && row.reasonCode
    const reasonCode = !blocked ? unblocked : !learnDueWorkEnabled() ? row.reasonCode!
      : await learnOpportunityFaultedInWindow(ctx, row) ? unblocked : await closingBlockReason(ctx, assignment, protocol, row) ?? unblocked
    await updateOpportunity(ctx, assignment, row, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode })
    return
  }
  if (row.pilotLearnerCancelledAt !== undefined) return
  const disposition = await readPilotCheckDisposition(ctx, row)
  if (disposition?.kind === 'retry') return disposition.reasonCode
  const reason = disposition?.reasonCode ?? await openingBlockReason(ctx, assignment, protocol, row)
  if (reason) {
    if (hasStoredPilotScope(row) && (reason === 'novel_item_unavailable' || reason === 'evidence_unavailable'))
      await recordPilotCheckDenial(ctx, assignment, row, reason === 'novel_item_unavailable' ? 'stimulus_exposed' : 'evidence_lost')
    else await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: reason })
    await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: assignment._id,
      assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
    return
  }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery) {
    const binding = await bindLearnDelayedCheck(ctx, assignment, row, undefined, undefined, true)
    if (binding.kind === 'blocked') {
      if (binding.reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return
      if (hasStoredPilotScope(row) && binding.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return binding.reasonCode
      if (hasStoredPilotScope(row) && (binding.reasonCode === 'novel_item_unavailable' || binding.reasonCode === 'evidence_unavailable'))
        await recordPilotCheckDenial(ctx, assignment, row, binding.reasonCode === 'novel_item_unavailable' ? 'stimulus_exposed' : 'evidence_lost')
      else await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: binding.reasonCode })
      await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: assignment._id,
        assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
      return
    }
    row = (await ctx.db.get(row._id))!
  }
  await updateOpportunity(ctx, assignment, row, { phase: row.phase === 'preparing' ? 'ready' : row.phase,
    operationalEligibility: 'eligible', reasonCode: undefined, eligibleAt: row.eligibleAt ?? observedAt })
  await emitEligibility(ctx, assignment, (await ctx.db.get(row._id))!)
}

export async function replaceLearnMeasurementOpportunityForOwner(ctx: MutationCtx, userId: string, input: {
  assessmentOpportunityId: Id<'learnAssessmentOpportunities'>,
  reason: 'novel_item_unavailable' | 'evidence_unavailable' | 'contaminated' | 'abandoned',
}) {
  ctx = measurementReadContext(ctx, userId)
  const original = await ctx.db.get(input.assessmentOpportunityId)
  const assignment = original?.assignmentId ? await ctx.db.get(original.assignmentId) : null
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!original || original.userId !== userId || !assignment || assignment.userId !== userId || assignment.status !== 'admitted') throw new Error('Learn replacement scope unavailable')
  if (!protocol || !LEARN_MEASUREMENT_CAPABILITIES.enrollment || protocol.version !== assignment.protocolVersion
    || await measurementWindowPolicyDigest(protocol) !== assignment.windowPolicyDigest) return { status: 'protocol_not_frozen' as const }
  const delayedCheckId = await privacyDigest([original._id, 'reserve'])
  const previous = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', userId).eq('delayedCheckId', delayedCheckId)).unique()
  if (previous) {
    if (previous.replacementReason !== input.reason) throw new Error('Learn replacement reason conflicts')
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !await measurementAllocationMatches(ctx, userId, previous, assignment)) return { status: 'replacement_not_allowed' as const }
    return { status: 'replaced' as const, assessmentOpportunityId: previous._id }
  }
  if (!original.originalSlot || original.submissionId || original.authoritativeAttemptId || original.pilotLearnerCancelledAt !== undefined
    || ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required'].includes(original.phase)
    || original.purpose.kind !== 'measurement_delayed' || original.assessmentPins.kind !== 'measurement'
    || !protocol.replacementReasons.includes(input.reason) || original.reasonCode !== input.reason
    || Date.now() < original.openAt || Date.now() >= original.closeAt) return { status: 'replacement_not_allowed' as const }
  const separation = await pilotCheckSeparationStatus(ctx, userId, original)
  if (separation === 'incomplete') return { status: 'blocked' as const, reasonCode: SEPARATION_VERIFICATION_INCOMPLETE }
  if (separation === 'unavailable') return { status: 'replacement_not_allowed' as const }
  const scopeReason = await measurementScopeReason(ctx, userId, original) ?? await measurementFlowReason(ctx, userId, assignment.flow, original, protocol)
  if (scopeReason) return { status: 'blocked' as const, reasonCode: scopeReason }
  const pilot = hasStoredPilotScope(original)
  const originalLoss = pilot ? await settlementFact(ctx, original, { kind: 'replace', separation }) : null
  if (originalLoss === 'verification_pending') return { status: SEPARATION_VERIFICATION_INCOMPLETE } as const
  if (pilot && !originalLoss) return { status: 'replacement_not_allowed' as const }
  ctx = await withPilotMembership(ctx, userId, assignment.learningVoidId)
  const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q => q.eq('userId', userId).eq('familyId', assignment.familyId).eq('familyRevision', assignment.familyRevision)).take(7)
  if (items.length > 6) return { status: 'novel_item_unavailable' as const }
  for (const item of items.filter(row => row.reserve)) {
    const caseRow = await ctx.db.get(item.caseId)
    const parsed = learnMeasurementItemPinsSchema.safeParse({ itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest,
      caseId: item.caseId, familyId: item.familyId, familyRevision: item.familyRevision, formLabel: item.formLabel,
      equivalenceVersion: original.assessmentPins.itemPins.equivalenceVersion, noveltyPolicyVersion: caseRow?.identityPolicyVersion,
      scoringSpecId: item.scoringSpecId, scoringSpecRevision: item.scoringSpecRevision, scoringSpecDigest: item.scoringSpecDigest,
      supportManifestDigest: item.supportManifestDigest, publicationValidationId: item.publicationValidationId })
    if (!parsed.success || await measurementCaseExposed(ctx, userId, item.caseId)
      || await measurementItemReason(ctx, userId, parsed.data, original, assignment.scoringBinding)) continue
    if (assignment.pilotSpaceId && caseRow) {
      const exposure = await pilotStimulusExposureStatus(ctx, userId, caseRow.scenarioFingerprint)
      if (exposure === 'incomplete') return { status: SEPARATION_VERIFICATION_INCOMPLETE } as const
      if (exposure === 'exposed') continue
    }
    const assigned = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId).eq('assignmentId', assignment._id)).take(9)
    if (assigned.length > 8) return { status: 'novel_item_unavailable' as const }
    if (assigned.some(row => row.assessmentPins.kind === 'measurement' && row.assessmentPins.itemPins.caseId === item.caseId)) continue
    const { _id, _creationTime, deliveryGrantId: _grant, submissionId: _submission, scoringJobId: _job,
      authoritativeAttemptId: _attempt, firstCheckClaim: _claim, eligibleAt: _eligible, replacementBinding: _replacement, ...fields } = original
    const id = await ctx.db.insert('learnAssessmentOpportunities', { ...fields, createdAt: Date.now(), delayedCheckId,
      assessmentPins: { kind: 'measurement', itemPins: parsed.data }, phase: 'ready', revision: 1, operationalEligibility: 'eligible', eligibleAt: Date.now(),
      reasonCode: undefined, replacesOpportunityId: original._id, replacementReason: input.reason, originalSlot: false, checkSequence: 0 })
    const replacementBinding = LEARN_MEASUREMENT_CAPABILITIES.responses ? { assessmentOpportunityId: id, itemPinsDigest: await privacyDigest(parsed.data) } : undefined
    if (originalLoss) await applyPilotCheckSettlement(ctx, assignment, original, originalLoss, replacementBinding)
    else await updateOpportunity(ctx, assignment, original, { phase: original.phase === 'abandoned' ? 'abandoned' : 'invalid', operationalEligibility: 'blocked', reasonCode: input.reason,
      ...(replacementBinding ? { replacementBinding } : {}) })
    const replacement = (await ctx.db.get(id))!
    await enqueueLearnOpportunityEdges(ctx, replacement)
    await writeMeasurementOpportunityFact(ctx, assignment, replacement)
    await emitEligibility(ctx, assignment, replacement)
    return { status: 'replaced' as const, assessmentOpportunityId: id }
  }
  return { status: 'novel_item_unavailable' as const }
}

export async function materializeLearnMeasurementAssignment(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  if (await isRetiringPilot(ctx, { learningVoidId: assignment.learningVoidId }, assignment.userId)) return 'pilot_retiring'
  const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', assignment.userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!cold || cold.purpose.kind !== 'measurement_cold') return 'missing_cold_opportunity'
  if (!await liveResponseAggregate(ctx, assignment.userId, cold)) return 'aggregate_unavailable'
  if (assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
    || assignment.baselineSha !== protocol.baselineSha || assignment.cohortVersion !== protocol.cohortVersion
    || assignment.windowPolicyDigest !== await measurementWindowPolicyDigest(protocol)) return 'protocol_pins_mismatch'
  const separation = await pilotCheckSeparationStatus(ctx, assignment.userId, cold)
  if (separation === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
  if (separation === 'unavailable') {
    await closePilotCheckForSeparation(ctx, assignment, cold)
    return 'processed'
  }
  ctx = await withPilotMembership(ctx, assignment.userId, assignment.learningVoidId)
  const pilot = hasStoredPilotScope(cold)
  let coldClosed = pilot && !LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === cold.phase)
  if (Date.now() >= cold.closeAt && !cold.submissionId && !coldClosed) {
    if (pilot) {
      const result = await settlePilotCheck(ctx, assignment, cold, { kind: 'expiry', separation })
      if (result?.kind === 'retry') return result.reasonCode
      coldClosed = result?.kind === 'closed'
    } else if (assignment.anchorKind === 'enrollment') {
      await updateOpportunity(ctx, assignment, cold, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode: 'missing_cold' })
    }
  }
  if (assignment.anchorAt === null && assignment.anchorKind === 'sealed_cold' && cold.submissionId) {
    const response = await ctx.db.get(cold.submissionId)
    if (!response || response.userId !== assignment.userId || !('assessmentOpportunityId' in response) || response.assessmentOpportunityId !== cold._id
      || response.acceptedAt < cold.openAt || response.acceptedAt >= cold.closeAt || response.acceptedAt > through) return 'anchor_not_started'
    await ctx.db.patch(assignment._id, { anchorAt: response.acceptedAt, anchorEventId: response._id })
    assignment = (await ctx.db.get(assignment._id))! as AdmittedAssignment
    await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, assignment)
  }
  if (assignment.anchorAt === null || assignment.anchorEventId === null) {
    if (!coldClosed) await updateOpportunity(ctx, assignment, cold, { reasonCode: 'anchor_not_started', ...(through >= cold.closeAt && !cold.submissionId ? { phase: 'abandoned' as const, operationalEligibility: 'blocked' as const } : {}) })
    return 'anchor_not_started'
  }
  const allocation = parseLearnContract(learnMeasurementAllocationSchema, assignment.allocation)
  const slots = allocation.kind === 'three_case'
    ? [{ horizonDays: 7 as const, pins: allocation.day7 }, { horizonDays: 30 as const, pins: allocation.day30 }]
    : [{ horizonDays: allocation.horizonDays, pins: allocation.delayed }]
  for (const slot of slots) {
    const delayedCheckId = await privacyDigest([assignment._id, slot.horizonDays, 'original'])
    let row = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', assignment.userId).eq('delayedCheckId', delayedCheckId)).unique()
    if (!row) {
      const clock = measurementClock(protocol, { at: assignment.anchorAt, eventId: assignment.anchorEventId }, assignment.enrollmentTimezone, slot.horizonDays)
      const id = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: assignment.userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: Date.now(),
        scopeKind: 'v2', learningVoidId: assignment.learningVoidId, blueprintRevisionId: assignment.blueprintRevisionId,
        objectiveId: assignment.objectiveId, blueprintRecordRevision: assignment.blueprintRecordRevision,
        assessmentContractVersion: assignment.assessmentContractVersion, assessmentContractDigest: assignment.assessmentContractDigest,
        depth: assignment.depth, contextPins: cold.contextPins, evidenceStatus: assignment.evidenceStatus, delayedCheckId,
        purpose: { kind: 'measurement_delayed', assignmentId: assignment._id, horizonDays: slot.horizonDays, clock },
        assessmentPins: { kind: 'measurement', itemPins: slot.pins }, scoringBinding: assignment.scoringBinding,
        assignmentId: assignment._id, horizonDays: slot.horizonDays, phase: 'preparing', revision: 1,
        eligibilityPolicyVersion: LEARN_MEASUREMENT_ELIGIBILITY_VERSION, operationalEligibility: 'pending',
        dueAt: clock.dueAt, openAt: clock.openAt, closeAt: clock.closeAt, checkSequence: 0, originalSlot: true, firstSlotEpoch: assignment.epoch,
      })
      row = (await ctx.db.get(id))!
      await enqueueLearnOpportunityEdges(ctx, row)
      await writeMeasurementOpportunityFact(ctx, assignment, row)
    }
    if (row.assignmentId !== assignment._id || row.assessmentPins.kind !== 'measurement'
      || row.assessmentPins.itemPins.itemId !== slot.pins.itemId || row.horizonDays !== slot.horizonDays || !row.originalSlot) throw new Error('Learn original opportunity identity conflicts')
    await registerLearnFirstSlotForOwner(ctx, row, assignment.epoch, false)
    if (await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, row, through) === SEPARATION_VERIFICATION_INCOMPLETE)
      return SEPARATION_VERIFICATION_INCOMPLETE
    const replacementKey = await privacyDigest([row._id, 'reserve'])
    const replacement = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', assignment.userId).eq('delayedCheckId', replacementKey)).unique()
    if (replacement && await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, replacement, through) === SEPARATION_VERIFICATION_INCOMPLETE)
      return SEPARATION_VERIFICATION_INCOMPLETE
  }
  await linkFirstIndependentClaimForOwner(ctx, assignment.userId, assignment.blueprintRevisionId, assignment.objectiveId, assignment.epoch)
  await retireLearnAssignmentFault(ctx, assignment)
  return 'processed'
}

export async function materializeLearnMeasurementDueBatch(ctx: MutationCtx, userId: string, input: {
  cursor: string | null, through: number, expectedSequence?: number, coverageComplete?: boolean,
}) {
  ctx = measurementReadContext(ctx, userId)
  const frozen = getFrozenLearnMeasurementProtocol()
  if (!frozen) return { status: 'protocol_not_frozen' as const, cursor: null, processed: 0, sequence: 0, complete: false }
  if (!LEARN_MEASUREMENT_CAPABILITIES.enrollment) return { status: 'disabled' as const, cursor: null, processed: 0, sequence: 0, complete: false }
  if (await hasAccountDeletionTombstone(ctx, userId)) return { status: 'unavailable' as const, cursor: null, processed: 0, sequence: 0, complete: false }
  if (!Number.isSafeInteger(input.through) || input.through < 0 || input.through > Date.now()) throw new Error('Learn due-work cutoff is invalid')
  const protocol = parseLearnContract(learnMeasurementProtocolSchema, frozen)
  const initial = await nextLearnMeasurementSourceSequence(ctx, userId)
  const restarted = input.expectedSequence !== undefined && input.expectedSequence !== initial.sequence - 1
  const cursor = restarted ? null : input.cursor
  const page = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).paginate({ cursor, numItems: 1 })
  let complete = restarted ? true : input.coverageComplete ?? true
  for (const assignment of page.page) {
    if (assignment.status !== 'admitted') continue
    const result = await materializeLearnMeasurementAssignment(ctx, assignment, protocol, input.through)
    if (result === SEPARATION_VERIFICATION_INCOMPLETE) {
      const { sequence } = await nextLearnMeasurementSourceSequence(ctx, userId)
      return { status: SEPARATION_VERIFICATION_INCOMPLETE, cursor, processed: 0, sequence: sequence - 1, complete: false, coverageComplete: complete }
    }
    if (!learnDueWorkEnabled() && LEARN_DUE_WORK_SETTLED_ASSIGNMENT_RESULTS.includes(result)) complete = false
  }
  const { watermark, sequence } = await nextLearnMeasurementSourceSequence(ctx, userId)
  // Completeness is established only by a full sweep. Unknown history stays unknown.
  if (page.isDone && complete && watermark && (!LEARN_MEASUREMENT_CAPABILITIES.responses || watermark.dueWorkThrough === null || watermark.dueWorkThrough < input.through))
    await ctx.db.patch(watermark._id, { dueWorkThrough: Math.max(watermark.dueWorkThrough ?? 0, input.through), updatedAt: Date.now() })
  if (page.isDone && complete) await retireLearnOwnerFault(ctx, userId)
  return { status: 'processed' as const, cursor: page.isDone ? null : page.continueCursor, processed: page.page.length,
    sequence: sequence - 1, complete: page.isDone && complete, coverageComplete: complete }
}
