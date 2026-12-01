import { insertBoundedLearn, patchBoundedLearn } from './learnV2StorageBounds'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT, LEARN_SYSTEM_DUE_WORK_LATE, LEARN_SYSTEM_CHECK_CAPACITY } from '../../shared/learn-v2-delayed-check'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  getFrozenLearnMeasurementProtocol, learnMeasurementProtocolSchema, measurementClock,
  measurementWindowPolicyDigest, LEARN_MEASUREMENT_ELIGIBILITY_VERSION, type LearnMeasurementProtocol,
} from './learnV2MeasurementAssignment'
import {
  measurementScopeReason, measurementFlowReason, measurementItemReason, measurementCaseExposed,
  writeMeasurementOpportunityFact, registerLearnFirstSlotForOwner, linkFirstIndependentClaimForOwner, type AdmittedAssignment,
} from './learnV2Measurement'
import { privacyDigest, liveResponseAggregate } from './learnV2ResponsePrivacy'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { getScopedMasteryRecord } from './learnV2MasteryScope'
import { writeLearnMeasurementEnrollmentFact, nextLearnMeasurementSourceSequence } from './learnV2MeasurementFacts'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { parseLearnContract } from '../../shared/learn-v2-responses'
import { learnMeasurementAllocationSchema, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { learnMeasurementEventInputSchema, LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION } from '../../shared/learn-adaptive-events'
import { bindLearnDelayedCheck, finalizeLearnDelayedCheckSession, learnCheckUsesCanvasSurface, learnDelayedCheckBindingBlock, readLearnDelayedCheckBinding } from './learnV2DelayedDelivery'
import { hasLearnTodayAdmission, hasLearnTodayDelayedCheckRoom, isLearnTodayDelayedCheck, learnTodayAdmissionBlock, learnTodayCheckInvalidated,
  learnTodayCheckReadUnits, readLearnTodayDelayedChecks } from './learnV2FixedChecks'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { readTodayGrantBlock } from './learnV2AssessmentGrant'
import { readPublishedMeasurementPinsBlock } from './learnV2MeasurementItems'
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
  await patchBoundedLearn(ctx.db, 'learnMeasurementSourceWatermarks', watermark._id, { dueWorkThrough: cutoff, updatedAt: Date.now() })
}

async function updateOpportunity(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  patch: Partial<Pick<Doc<'learnAssessmentOpportunities'>, 'phase' | 'operationalEligibility' | 'eligibleAt' | 'reasonCode' | 'replacementBinding' | 'todayAdmission'>>) {
  if (Object.entries(patch).every(([key, value]) => row[key as keyof typeof row] === value)) return
  await patchBoundedLearn(ctx.db, 'learnAssessmentOpportunities', row._id, { ...patch, revision: row.revision + 1 })
  if (patch.phase && ['invalid', 'cancelled', 'abandoned'].includes(patch.phase))
    await finalizeLearnDelayedCheckSession(ctx, assignment.userId, { ...row, ...patch })
  await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(row._id))!)
}

export async function closeUnplayableLearnCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>, reasonCode: string) {
  if (row.submissionId || !['preparing', 'ready', 'test_open'].includes(row.phase)) return
  await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode })
  await updateOpportunity(ctx, assignment, (await ctx.db.get(row._id))!, { phase: 'cancelled' })
}

async function reserveTodayCheckRoom(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, readUnits: number, now: number) {
  const slots = (await readLearnTodayDelayedChecks(ctx, row.userId, now)).filter(slot => slot._id !== row._id)
  const remaining = []
  for (const slot of slots) {
    const reason = await learnTodayCheckInvalidated(ctx, slot) ? 'evidence_unavailable' : await readTodayGrantBlock(ctx, slot)
    if (!reason || !await releaseTodayReservation(ctx, slot, reason)) remaining.push(slot)
  }
  return hasLearnTodayDelayedCheckRoom(remaining, readUnits)
}

async function releaseTodayReservation(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, reasonCode: string) {
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (assignment?.userId !== row.userId || assignment.status !== 'admitted') return false
  await closeUnplayableLearnCheck(ctx, assignment, row, reasonCode)
  return true
}

export async function releaseLearnTodayFamilyReservations(ctx: MutationCtx, family: Doc<'learnMeasurementFamilies'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
  for (const row of await readLearnTodayDelayedChecks(ctx, family.userId, Date.now())) {
    if (row.assessmentPins.kind === 'measurement' && row.assessmentPins.itemPins.familyId === family._id)
      await releaseTodayReservation(ctx, row, 'evidence_unavailable')
  }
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
  await insertBoundedLearn(ctx.db, 'learnActivityEvents', { userId: assignment.userId, ...fields, dedupeKeyHash })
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
          ?? (await measurementCaseExposed(ctx, assignment.userId, row.assessmentPins.itemPins.caseId, row._id) ? 'novel_item_unavailable' : null))
}

async function closingBlockReason(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, row: Doc<'learnAssessmentOpportunities'>) {
  return await openingBlockReason(ctx, assignment, protocol, row)
    ?? (LEARN_MEASUREMENT_CAPABILITIES.delivery ? await learnDelayedCheckBindingBlock(ctx, assignment, row) : null)
}

export async function processLearnMeasurementDueOpportunity(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
  row: Doc<'learnAssessmentOpportunities'>, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  const observedAt = Date.now()
  if (row.submissionId || ['cancelled', 'abandoned', 'invalid', 'scored_pass', 'scored_fail'].includes(row.phase)) {
    if (learnDueWorkEnabled()) await writeMeasurementOpportunityFact(ctx, assignment, row)
    return
  }
  if (through < row.openAt || observedAt < row.openAt) return
  const legacyAdmissionBlock = learnTodayAdmissionBlock(row)
  if (observedAt >= row.closeAt) {
    const todayDelayed = LEARN_MEASUREMENT_CAPABILITIES.responses && isLearnTodayDelayedCheck(row)
    const binding = LEARN_MEASUREMENT_CAPABILITIES.responses && row.eligibleAt !== undefined && row.eligibleAt < row.closeAt
      ? await readLearnDelayedCheckBinding(ctx, assignment.userId, row) : null
    const playable = !LEARN_MEASUREMENT_CAPABILITIES.responses || row.deliveryGrantId !== undefined || binding !== null
    if (todayDelayed) {
      const unavailable = legacyAdmissionBlock ?? await readTodayGrantBlock(ctx, row)
        ?? (hasLearnTodayAdmission(row) ? await openingBlockReason(ctx, assignment, protocol, row)
          ?? (!binding || binding.content.status !== 'published' || !['ready', 'in_progress', 'missed'].includes(binding.session.status)
            || row.assessmentPins.kind !== 'measurement' || !await measurementAllocationMatches(ctx, assignment.userId, row, assignment)
            ? 'pins_mismatch' : await readPublishedMeasurementPinsBlock(ctx, assignment.userId,
              parseLearnContract(learnMeasurementItemPinsSchema, row.assessmentPins.itemPins)))
          : null)
      if (unavailable) {
        await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: unavailable })
        row = (await ctx.db.get(row._id))!
      }
      const reasonCode = unavailable ?? (hasLearnTodayAdmission(row) ? 'missed_window' : LEARN_SYSTEM_DUE_WORK_LATE)
      await updateOpportunity(ctx, assignment, row, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode })
      return
    }
    const unblocked = playable ? 'missed_window' : LEARN_SYSTEM_DUE_WORK_LATE
    const blocked = LEARN_MEASUREMENT_CAPABILITIES.responses && row.operationalEligibility === 'blocked' && row.reasonCode
    const reasonCode = !blocked ? unblocked : !learnDueWorkEnabled() ? row.reasonCode!
      : await learnOpportunityFaultedInWindow(ctx, row) ? unblocked : await closingBlockReason(ctx, assignment, protocol, row) ?? unblocked
    await updateOpportunity(ctx, assignment, row, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode })
    return
  }
  const reason = legacyAdmissionBlock ?? await openingBlockReason(ctx, assignment, protocol, row)
  if (reason) {
    if (legacyAdmissionBlock || reason === LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT) {
      await closeUnplayableLearnCheck(ctx, assignment, row, reason)
      return
    }
    await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: reason })
    await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: assignment._id,
      assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
    return
  }
  let todayAdmission: Doc<'learnAssessmentOpportunities'>['todayAdmission']
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery) {
    const binding = await bindLearnDelayedCheck(ctx, assignment, row)
    if (binding.kind === 'blocked') {
      if (binding.reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return
      await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: binding.reasonCode })
      await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: assignment._id,
        assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
      return
    }
    row = (await ctx.db.get(row._id))!
    if (isLearnTodayDelayedCheck(row) && !row.deliveryGrantId) {
      const readUnits = await learnTodayCheckReadUnits(ctx, row)
      if (!await reserveTodayCheckRoom(ctx, row, readUnits, observedAt)) {
        await updateOpportunity(ctx, assignment, row, { phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: LEARN_SYSTEM_CHECK_CAPACITY })
        return
      }
      todayAdmission = row.todayAdmission ?? { state: 'admitted', readUnits }
    }
  }
  await updateOpportunity(ctx, assignment, row, { phase: row.phase === 'preparing' ? 'ready' : row.phase,
    operationalEligibility: 'eligible', reasonCode: undefined, eligibleAt: row.eligibleAt ?? observedAt,
    ...(todayAdmission ? { todayAdmission } : {}) })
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
  if (!original.originalSlot || original.submissionId || original.authoritativeAttemptId
    || ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required'].includes(original.phase)
    || original.purpose.kind !== 'measurement_delayed' || original.assessmentPins.kind !== 'measurement'
    || !protocol.replacementReasons.includes(input.reason) || original.reasonCode !== input.reason
    || Date.now() < original.openAt || Date.now() >= original.closeAt) return { status: 'replacement_not_allowed' as const }
  const scopeReason = await measurementScopeReason(ctx, userId, original) ?? await measurementFlowReason(ctx, userId, assignment.flow, original, protocol)
  if (scopeReason) return { status: 'blocked' as const, reasonCode: scopeReason }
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
    const assigned = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId).eq('assignmentId', assignment._id)).take(9)
    if (assigned.length > 8) return { status: 'novel_item_unavailable' as const }
    if (assigned.some(row => row.assessmentPins.kind === 'measurement' && row.assessmentPins.itemPins.caseId === item.caseId)) continue
    const { _id, _creationTime, deliveryGrantId: _grant, submissionId: _submission, scoringJobId: _job,
      authoritativeAttemptId: _attempt, firstCheckClaim: _claim, eligibleAt: _eligible, replacementBinding: _replacement, todayAdmission: _admitted, ...fields } = original
    const bindToday = LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery
      && !learnCheckUsesCanvasSurface(assignment) && assignment.flow === 'v2_today'
    const id = await insertBoundedLearn(ctx.db, 'learnAssessmentOpportunities', { ...fields, createdAt: Date.now(), delayedCheckId,
      assessmentPins: { kind: 'measurement', itemPins: parsed.data }, phase: 'ready', revision: 1,
      operationalEligibility: bindToday ? 'pending' : 'eligible', ...(bindToday ? {} : { eligibleAt: Date.now() }),
      reasonCode: undefined, replacesOpportunityId: original._id, replacementReason: input.reason, originalSlot: false, checkSequence: 0 })
    await updateOpportunity(ctx, assignment, original, { phase: original.phase === 'abandoned' ? 'abandoned' : 'invalid', operationalEligibility: 'blocked', reasonCode: input.reason,
      ...(LEARN_MEASUREMENT_CAPABILITIES.responses ? { replacementBinding: { assessmentOpportunityId: id, itemPinsDigest: await privacyDigest(parsed.data) } } : {}) })
    const replacement = (await ctx.db.get(id))!
    await enqueueLearnOpportunityEdges(ctx, replacement)
    await writeMeasurementOpportunityFact(ctx, assignment, replacement)
    if (bindToday) await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, replacement, Date.now())
    else await emitEligibility(ctx, assignment, replacement)
    return { status: 'replaced' as const, assessmentOpportunityId: id }
  }
  return { status: 'novel_item_unavailable' as const }
}

export async function materializeLearnMeasurementAssignment(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', assignment.userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!cold || cold.purpose.kind !== 'measurement_cold') return 'missing_cold_opportunity'
  if (!await liveResponseAggregate(ctx, assignment.userId, cold)) return 'aggregate_unavailable'
  if (assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
    || assignment.baselineSha !== protocol.baselineSha || assignment.cohortVersion !== protocol.cohortVersion
    || assignment.windowPolicyDigest !== await measurementWindowPolicyDigest(protocol)) return 'protocol_pins_mismatch'
  if (assignment.anchorKind === 'enrollment' && Date.now() >= cold.closeAt && !cold.submissionId) {
    await updateOpportunity(ctx, assignment, cold, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode: 'missing_cold' })
  }
  if (assignment.anchorAt === null && assignment.anchorKind === 'sealed_cold' && cold.submissionId) {
    const response = await ctx.db.get(cold.submissionId)
    if (!response || response.userId !== assignment.userId || !('assessmentOpportunityId' in response) || response.assessmentOpportunityId !== cold._id
      || response.acceptedAt < cold.openAt || response.acceptedAt >= cold.closeAt || response.acceptedAt > through) return 'anchor_not_started'
    await patchBoundedLearn(ctx.db, 'learnMeasurementAssignments', assignment._id, { anchorAt: response.acceptedAt, anchorEventId: response._id })
    assignment = (await ctx.db.get(assignment._id))! as AdmittedAssignment
    await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, assignment)
  }
  if (assignment.anchorAt === null || assignment.anchorEventId === null) {
    await updateOpportunity(ctx, assignment, cold, { reasonCode: 'anchor_not_started', ...(through >= cold.closeAt && !cold.submissionId ? { phase: 'abandoned' as const, operationalEligibility: 'blocked' as const } : {}) })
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
      const id = await insertBoundedLearn(ctx.db, 'learnAssessmentOpportunities', {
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
    await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, row, through)
    const replacementKey = await privacyDigest([row._id, 'reserve'])
    const replacement = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', assignment.userId).eq('delayedCheckId', replacementKey)).unique()
    if (replacement) await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, replacement, through)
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
    if (!learnDueWorkEnabled() && LEARN_DUE_WORK_SETTLED_ASSIGNMENT_RESULTS.includes(result)) complete = false
  }
  const { watermark, sequence } = await nextLearnMeasurementSourceSequence(ctx, userId)
  // Completeness is established only by a full sweep. Unknown history stays unknown.
  if (page.isDone && complete && watermark && (!LEARN_MEASUREMENT_CAPABILITIES.responses || watermark.dueWorkThrough === null || watermark.dueWorkThrough < input.through))
    await patchBoundedLearn(ctx.db, 'learnMeasurementSourceWatermarks', watermark._id, { dueWorkThrough: Math.max(watermark.dueWorkThrough ?? 0, input.through), updatedAt: Date.now() })
  if (page.isDone && complete) await retireLearnOwnerFault(ctx, userId)
  return { status: 'processed' as const, cursor: page.isDone ? null : page.continueCursor, processed: page.page.length,
    sequence: sequence - 1, complete: page.isDone && complete, coverageComplete: complete }
}
