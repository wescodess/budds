import { hasStoredPilotScope, isRetiringPilot, pilotMarkerReadContext, withPilotMembership, withStoredPilotMembership } from './learnV2PilotBoundary'
import { pilotCheckSeparationStatus } from './learnV2ArtifactLineage'
import { pilotEvidenceWithdrawnAt, pilotWithdrawalAffectsWindow } from './learnV2SeparationEvidence'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { PILOT_STIMULUS_VERIFICATION_GRACE_MS, readPilotCheckDisposition, pilotStimulusExposureStatus } from './learnV2PilotStimulusExposure'
import { isCheckFailurePhase, patchLearnCheckProgress, patchOrdinaryLearnCheckClosure, recordPilotDeliveryDenial, writePilotCheckDisposition, type PilotCheckFact } from './learnV2PilotCheckDisposition'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { LEARN_SYSTEM_DUE_WORK_LATE, LEARN_SYSTEM_CHECK_CAPACITY, LEARN_TODAY_SYSTEM_MISSING, todaySystemMissingForBlocker } from '../../shared/learn-v2-delayed-check'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  getFrozenLearnMeasurementProtocol, learnMeasurementProtocolSchema, measurementClock,
  matchesLearnMeasurementWindowPolicy, LEARN_MEASUREMENT_ELIGIBILITY_VERSION, type LearnMeasurementProtocol,
} from './learnV2MeasurementAssignment'
import {
  measurementScopeReason, measurementFlowAccessReason, measurementFlowReason, measurementItemReason, measurementCaseExposed,
  writeMeasurementOpportunityFact, registerLearnFirstSlotForOwner, linkFirstIndependentClaimForOwner, type AdmittedAssignment,
} from './learnV2Measurement'
import { privacyDigest, liveResponseAggregate } from './learnV2ResponsePrivacy'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { observePilotTodayRouteLoss, pilotDeliveryWindowLoss, recordPilotDeliveryWitness } from './learnV2PilotDeliveryWindow'
import { getScopedMasteryRecord } from './learnV2MasteryScope'
import { writeLearnMeasurementEnrollmentFact, nextLearnMeasurementSourceSequence } from './learnV2MeasurementFacts'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { parseLearnContract } from '../../shared/learn-v2-responses'
import { learnMeasurementAllocationSchema, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { isFrozenTodayCanvasAssignment } from '../../shared/learn-v2-today-check'
import { learnMeasurementEventInputSchema, LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION } from '../../shared/learn-adaptive-events'
import { bindLearnDelayedCheck, finalizeLearnDelayedCheckSession, isPilotDelayedCanvasCheck, learnCheckUsesCanvasSurface, learnDelayedCheckBindingBlock,
  plannedLearnDelayedCheckPins } from './learnV2DelayedDelivery'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { enqueueLearnDueWork, enqueueLearnOpportunityEdges, hasUnresolvedLearnDueWork, LEARN_DUE_WORK_LEASE_MS, learnDueWorkEnabled, learnOpportunityFaultedInWindow, retainTodayCloseWork, retireLearnAssignmentFault, retireLearnOwnerFault } from './learnV2DueWorkQueue'
import { captureTodayTeachingScope, collectNonLedgerOpenChecks } from './learnV2HelpAdmission'
import { LEARN_HELP_LIMITS } from './learnV2HelpContract'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { TODAY_WRITE_HEADROOM, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { hasTodayReadRoom, isTodayDelayedAssignment, MAX_TODAY_ADMISSIONS, readTodayAdmissionInventory, readTodayAdmission, readTodayAdmissionLedger,
  isFrozenTodayMiss, readTodayCloseKind, setTodayAvailability, todayAdmissionEnabled, todayAdmissionOrder, todayCapacityAuthorityDigest, transitionTodayAdmission, usesTodayAdmission, usesTodayAdmissionClose,
  wakeTodayAdmission, TODAY_PLAYABILITY_READ_LIMIT, TODAY_QUEUE_PAGE_SIZE } from './learnV2TodayAdmission'
import { readTodayFamilyBlocker, readTodayOffSample, readTodayWindowOutcome, todayCanvasSubjectHash } from './learnV2TodayWindow'
import { insertLearnPinnedAssessment } from './learnV2PlanPins'
import { resolveStoredMeasurementWork, type StoredMeasurementWork } from './learnV2StoredWork'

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
  patch: Partial<Pick<Doc<'learnAssessmentOpportunities'>, 'phase' | 'operationalEligibility' | 'eligibleAt' | 'reasonCode' | 'replacementBinding' | 'todayAdmission' | 'todayCapacityWaited' | 'todayWindowOutcome'>>) {
  if (Object.entries(patch).every(([key, value]) => row[key as keyof typeof row] === value)) return
  ctx = pilotMarkerReadContext(ctx)
  if (hasStoredPilotScope(row) && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  const { phase, ...state } = patch
  const fields = { ...state, revision: row.revision + 1 }
  if (isCheckFailurePhase(phase)) {
    await patchOrdinaryLearnCheckClosure(ctx, row, { ...fields, phase })
    await finalizeLearnDelayedCheckSession(ctx, assignment.userId, { ...row, ...patch })
    if (row.todayAdmission === undefined) await wakeTodayAdmission(ctx, assignment.userId, false)
  } else {
    if (patch.operationalEligibility === 'blocked' && patch.reasonCode && patch.reasonCode !== SEPARATION_VERIFICATION_INCOMPLETE)
      await recordPilotDeliveryDenial(ctx, row)
    await patchLearnCheckProgress(ctx, row, { ...fields, ...(phase ? { phase } : {}) })
  }
  await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(row._id))!)
}

type SeparationStatus = Awaited<ReturnType<typeof pilotCheckSeparationStatus>>

export async function finalizeExpiredTodayAdmission(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>, verificationExhausted = false,
  stored?: StoredMeasurementWork | null) {
  if (row.userId !== userId || Date.now() < row.closeAt) return false
  if (row.phase === 'abandoned' && row.todayAdmission === 'closed') return isFrozenTodayMiss(row)
  if (row.submissionId || !LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === row.phase)) return false
  const assignment = stored?.assignment ?? (row.assignmentId ? await ctx.db.get(row.assignmentId) : null)
  if (!assignment || assignment.userId !== userId || assignment.status !== 'admitted') return false
  const closeKind = await readTodayCloseKind(ctx, row, assignment, stored)
  if (!closeKind) return false
  let reasonCode = row.todayWindowOutcome?.closedAt === row.closeAt ? row.todayWindowOutcome.reasonCode : undefined
  if (!reasonCode && verificationExhausted) reasonCode = LEARN_TODAY_SYSTEM_MISSING.unavailable
  if (!reasonCode && (row.todayAdmission === 'open' || closeKind === 'pinned' || closeKind === 'legacy')) reasonCode = await readTodayWindowOutcome(ctx, row)
  if (!reasonCode) {
    const faulted = !row.todayCapacityWaited && row.todayAdmission !== 'waiting' && await learnOpportunityFaultedInWindow(ctx, row, false)
    const blocker = faulted ? null : todaySystemMissingForBlocker(row.reasonCode) ?? todaySystemMissingForBlocker(await readTodayFamilyBlocker(ctx, row))
    reasonCode = faulted ? LEARN_SYSTEM_DUE_WORK_LATE : blocker ?? undefined
    if (!reasonCode && row.todayCapacityWaited && row.reasonCode !== TODAY_PLAYABILITY_READ_LIMIT) reasonCode = LEARN_TODAY_SYSTEM_MISSING.capacity
    if (!reasonCode) {
      const subject = learnCheckUsesCanvasSurface(assignment) ? await todayCanvasSubjectHash(userId) : undefined
      const interrupted = row.eligibleAt !== undefined && row.eligibleAt < row.closeAt
        || await readTodayOffSample(ctx, row.openAt, row.closeAt, subject)
      reasonCode = interrupted ? LEARN_TODAY_SYSTEM_MISSING.authorityLost : LEARN_TODAY_SYSTEM_MISSING.neverPresented
    }
  }
  const todayWindowOutcome = row.todayWindowOutcome ?? { closedAt: row.closeAt, reasonCode }
  await updateOpportunity(ctx, assignment, row, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode, todayWindowOutcome,
    ...(row.todayAdmission !== 'open' ? { todayAdmission: 'closed' as const } : {}) })
  return isFrozenTodayMiss({ closeAt: row.closeAt, todayWindowOutcome })
}

async function closeExpiredLegacyCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  protocol: LearnMeasurementProtocol | null, stored?: StoredMeasurementWork | null) {
  let reasonCode = row.purpose.kind === 'measurement_cold' ? 'missing_cold' : LEARN_SYSTEM_DUE_WORK_LATE
  if (row.purpose.kind === 'measurement_delayed' && row.operationalEligibility === 'blocked' && row.reasonCode
    && !stored && row.reasonCode !== 'missed_window') {
    if (!protocol || !learnDueWorkEnabled()) reasonCode = row.reasonCode
    else if (!await learnOpportunityFaultedInWindow(ctx, row)) reasonCode = await closingBlockReason(ctx, assignment, protocol, row) ?? reasonCode
  }
  if (reasonCode === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
  await updateOpportunity(ctx, assignment, row, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode })
}

export async function finalizeExpiredPinnedCheck(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>, verificationExhausted = false,
  stored?: StoredMeasurementWork | null) {
  if (row.userId !== userId || !row.assignmentId || row.submissionId || Date.now() < row.closeAt) return null
  if (row.phase === 'abandoned' && row.todayAdmission === 'closed') return isFrozenTodayMiss(row) ? 'missed' : 'closed'
  if (!LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === row.phase)) return null
  const assignment = stored?.assignment ?? await ctx.db.get(row.assignmentId)
  if (!assignment || assignment.userId !== userId || assignment.learningVoidId !== row.learningVoidId || assignment.status !== 'admitted') return null
  if (hasStoredPilotScope(row)) return (await settlePilotCheck(ctx, assignment, row, { kind: 'expiry' }))?.kind === 'closed' ? 'closed' : null
  const work = stored === undefined ? await resolveStoredMeasurementWork(ctx, { userId, assessment: row, assignment }) : stored
  if (await readTodayCloseKind(ctx, row, assignment, work)) return await finalizeExpiredTodayAdmission(ctx, userId, row, verificationExhausted, work) ? 'missed' : 'closed'
  await closeExpiredLegacyCheck(ctx, assignment, row, getFrozenLearnMeasurementProtocol(), work)
  return 'closed'
}

export async function closeUnplayableLearnCheck(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>, reasonCode: string,
  separation?: SeparationStatus) {
  if (row.userId !== assignment.userId || row.assignmentId !== assignment._id
    || row.submissionId || !['preparing', 'ready', 'test_open'].includes(row.phase)) return
  if (hasStoredPilotScope(row)) return await settlePilotCheck(ctx, assignment, row, { kind: 'unplayable', separation })
  if (reasonCode === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
  if (await usesTodayAdmissionClose(ctx, row, assignment)) {
    if (Date.now() >= row.closeAt) { await finalizeExpiredTodayAdmission(ctx, row.userId, row); return }
    const blocker = row.todayAdmission === 'open' ? null : todaySystemMissingForBlocker(reasonCode) ?? todaySystemMissingForBlocker(row.reasonCode)
    await updateOpportunity(ctx, assignment, row, { phase: 'cancelled', operationalEligibility: 'blocked',
      reasonCode: blocker ?? LEARN_TODAY_SYSTEM_MISSING.authorityLost, ...(row.todayAdmission !== 'open' ? { todayAdmission: 'closed' as const } : {}) })
    return
  }
  await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode })
  await updateOpportunity(ctx, assignment, (await ctx.db.get(row._id))!, { phase: 'cancelled' })
}

type ReportScope = Pick<AdmittedAssignment, 'userId' | 'learningVoidId' | 'epoch'>
type CheckSettlement = { kind: 'expiry' | 'terminalization_request' } | { kind: 'unplayable' | 'replace', separation?: SeparationStatus }
  | { kind: 'withdrawn', effectiveAt: number } | { kind: 'capacity_exhausted' | 'scoring_exhausted' }

export async function closePilotCheckForSeparation(ctx: MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>,
  effectiveAt = Date.now()) {
  await settlePilotCheck(ctx, assignment, row, { kind: 'withdrawn', effectiveAt })
}

async function settlementFact(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, event: CheckSettlement): Promise<PilotCheckFact | null> {
  if (event.kind === 'withdrawn') return pilotWithdrawalAffectsWindow(row, event.effectiveAt, Date.now()) ? 'evidence_lost' : null
  if (event.kind === 'scoring_exhausted' || event.kind === 'capacity_exhausted') return event.kind
  const now = Date.now()
  const expired = now >= row.closeAt
  if (event.kind === 'unplayable' || event.kind === 'replace') {
    if (expired) return null
    const separation = event.separation ?? await pilotCheckSeparationStatus(ctx, row.userId, row)
    if (separation === 'incomplete') return 'verification_pending'
    if (separation === 'unavailable') return 'evidence_lost'
  } else {
    if (!expired) return null
    const withdrawnAt = await pilotEvidenceWithdrawnAt(ctx, row.userId, row.learningVoidId)
    if (pilotWithdrawalAffectsWindow(row, withdrawnAt, now)) return 'evidence_lost'
  }
  const cancelledAt = row.pilotLearnerCancelledAt
  const novelty = await readPilotCheckDisposition(ctx, row)
  if (novelty?.reasonCode === 'novel_item_unavailable') return 'stimulus_exposed'
  if (novelty?.reasonCode === 'evidence_unavailable') return 'evidence_lost'
  const cancelled = cancelledAt !== undefined && row.openAt <= cancelledAt && cancelledAt < row.closeAt
  const window = cancelled ? await pilotDeliveryWindowLoss(ctx, row, 'cancellation')
    : expired ? await pilotDeliveryWindowLoss(ctx, row) : null
  if (cancelled && window === 'evidence_lost') return window
  if (novelty?.kind === 'retry' || window === 'verification_pending') {
    if (event.kind !== 'expiry' || now < row.closeAt + PILOT_STIMULUS_VERIFICATION_GRACE_MS) return 'verification_pending'
    return 'delivery_window_unavailable'
  }
  if (event.kind === 'unplayable') return 'evidence_lost'
  if (cancelled) return 'learner_ended'
  if (event.kind === 'replace') return row.phase === 'abandoned' && row.reasonCode === 'abandoned' ? 'learner_ended' : null
  return window ?? (row.purpose.kind === 'measurement_cold' ? 'cold_window_ended' : 'playable_window_ended')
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
  if (catalogs && (catalogs.length !== 1 || catalogs[0]?.measurementCapability?.enabled !== true)) return 'not_admitted'
  if (assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return 'evidence_unavailable'
  if (isPilotDelayedCanvasCheck(assignment, row) && LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery) return null
  return await measurementScopeReason(ctx, assignment.userId, row)
    ?? await measurementFlowReason(ctx, assignment.userId, assignment.flow, row, protocol)
    ?? (row.assessmentPins.kind !== 'measurement' ? 'pins_mismatch'
      : await measurementItemReason(ctx, assignment.userId, parseLearnContract(learnMeasurementItemPinsSchema, row.assessmentPins.itemPins), row, assignment.scoringBinding)
        ?? (!hasStoredPilotScope(row) && await measurementCaseExposed(ctx, assignment.userId, row.assessmentPins.itemPins.caseId, row._id) ? 'novel_item_unavailable' : null))
}

async function closingBlockReason(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, row: Doc<'learnAssessmentOpportunities'>) {
  return await openingBlockReason(ctx, assignment, protocol, row)
    ?? (LEARN_MEASUREMENT_CAPABILITIES.delivery ? await learnDelayedCheckBindingBlock(ctx, assignment, row, undefined, true) : null)
}

async function readTodayQueueHead(ctx: MutationCtx, userId: string, now: number) {
  const scheduled = ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_openAt', q =>
    q.eq('userId', userId).eq('todayAdmission', 'scheduled').lte('openAt', now))
  const iterator = scheduled[Symbol.asyncIterator]()
  const reserve = 2 * TODAY_WRITE_HEADROOM
  let complete = false
  try {
    for (let promoted = 0; promoted < TODAY_QUEUE_PAGE_SIZE; promoted++) {
      if (!await hasTodayReadRoom(ctx, 2, reserve)) break
      const next = await iterator.next()
      if (next.done) { complete = true; break }
      await ctx.db.patch(next.value._id, { todayAdmission: 'queued' })
    }
  } finally {
    await iterator.return?.()
  }
  if (!complete || !await hasTodayReadRoom(ctx, 2, reserve)) {
    await wakeTodayAdmission(ctx, userId)
    return { head: null, complete: false }
  }
  const heads = (await Promise.all((['queued', 'waiting'] as const).map(state =>
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('todayAdmission', state).gt('closeAt', now)).first()))).filter(row => row !== null)
  const closed = heads.filter(row => row.phase !== 'preparing' || row.submissionId !== undefined)
  if (closed.length) {
    for (const row of closed) await ctx.db.patch(row._id, { todayAdmission: 'closed' })
    await wakeTodayAdmission(ctx, userId)
    return { head: null, complete: false }
  }
  return { head: heads.sort(todayAdmissionOrder)[0] ?? null, complete: true }
}

export async function retryTodayAdmissionForOwner(ctx: MutationCtx, userId: string) {
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!todayAdmissionEnabled() || !protocol || await hasAccountDeletionTombstone(ctx, userId)) return
  const { head } = await readTodayQueueHead(ctx, userId, Date.now())
  if (!head) return
  const assignment = head.assignmentId ? await ctx.db.get(head.assignmentId) : null
  if (assignment?.userId !== userId || assignment.status !== 'admitted' || !isTodayDelayedAssignment(assignment, head)) {
    await ctx.db.patch(head._id, { todayAdmission: 'deferred' })
    await wakeTodayAdmission(ctx, userId)
    return
  }
  await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, head, Date.now())
}

export async function reconcileTodayAdmissions(ctx: MutationCtx, userId: string, inventory?: Awaited<ReturnType<typeof readTodayAdmissionInventory>>, afterRevision = 0) {
  if (!todayAdmissionEnabled()) return
  const { live, limited, lastRevision } = inventory ?? await readTodayAdmissionInventory(ctx, userId)
  if (limited && !inventory) return
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  for (const entry of ledger?.entries ?? []) {
    if (entry.revision <= afterRevision || entry.revision > lastRevision) continue
    if (live.some(value => value.entry.opportunityId === entry.opportunityId)) continue
    const row = await ctx.db.get(entry.opportunityId)
    if (row?.userId === userId && row.assignmentId === entry.assignmentId) {
      const assignment = await ctx.db.get(entry.assignmentId)
      if (assignment?.userId === userId && assignment.status === 'admitted')
        await closeUnplayableLearnCheck(ctx, assignment, row, 'assessment_unavailable')
    }
    if (entry.surface === 'today') await observePilotTodayRouteLoss(ctx, userId)
    await transitionTodayAdmission(ctx, userId, { kind: 'release', id: entry.opportunityId })
  }
}

async function openTodayAdmission(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
  row: Doc<'learnAssessmentOpportunities'>, observedAt: number) {
  if (row.todayAdmission === 'open') {
    const decision = await readTodayAdmission(ctx, row.userId, row)
    if (decision.reason === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
    if (!decision.entry) await closeUnplayableLearnCheck(ctx, assignment, row, 'assessment_unavailable')
    return
  }
  if (!row.todayAdmission && (row.eligibleAt !== undefined || row.phase !== 'preparing' || row.deliveryGrantId !== undefined)) {
    await closeUnplayableLearnCheck(ctx, assignment, row, 'assessment_unavailable')
    return
  }
  if (!row.todayAdmission) {
    await retainTodayCloseWork(ctx, row, assignment._id)
    await ctx.db.patch(row._id, { todayAdmission: 'queued' })
    row = { ...row, todayAdmission: 'queued' }
  }
  const ledger = await readTodayAdmissionLedger(ctx, row.userId)
  const held = ledger?.entries.length ?? 0
  if (held > MAX_TODAY_ADMISSIONS) throwLearnReadBudgetExceeded()
  const block = async (reasonCode: string, waiting = false) => {
    const savedBlocker = todaySystemMissingForBlocker(reasonCode) ? null : todaySystemMissingForBlocker(row.reasonCode)
    await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: savedBlocker ? row.reasonCode : reasonCode,
      todayAdmission: waiting ? 'waiting' : reasonCode === 'today_admission_pending' ? 'queued' : 'deferred',
      ...(waiting && reasonCode === LEARN_TODAY_SYSTEM_MISSING.capacity ? { todayCapacityWaited: true as const } : {}) })
    if (!waiting && reasonCode !== 'today_admission_pending') await wakeTodayAdmission(ctx, row.userId)
  }
  const others = await collectNonLedgerOpenChecks(ctx, row.userId, observedAt, null)
  if (others.kind === 'incomplete') throwLearnReadBudgetExceeded()
  if (others.kind === 'capacity' || others.open.length >= LEARN_HELP_LIMITS.openOpportunities) {
    await block(LEARN_TODAY_SYSTEM_MISSING.capacity, true)
    return
  }
  if (ledger && (held >= MAX_TODAY_ADMISSIONS || held + others.open.length >= LEARN_HELP_LIMITS.openOpportunities)) {
    const authorityDigest = await todayCapacityAuthorityDigest(ctx, ledger, observedAt)
    const previous = ledger.capacityVerification
    const resumable = previous?.ledgerRevision === ledger.revision && previous.authorityDigest === authorityDigest
      && observedAt >= previous.startedAt && observedAt - previous.startedAt <= LEARN_DUE_WORK_LEASE_MS
    const afterRevision = resumable ? previous.afterRevision : 0
    const inventory = await readTodayAdmissionInventory(ctx, row.userId, { afterRevision, at: observedAt })
    const checked = ledger.entries.filter(entry => entry.revision > afterRevision && entry.revision <= inventory.lastRevision)
    if (inventory.live.length !== checked.length) {
      await reconcileTodayAdmissions(ctx, row.userId, inventory, afterRevision)
      return
    }
    if (inventory.limited && inventory.lastRevision === afterRevision) throwLearnReadBudgetExceeded()
    if (inventory.lastRevision > afterRevision) await transitionTodayAdmission(ctx, row.userId, { kind: 'capacity_verification', verification: {
      ledgerRevision: ledger.revision, authorityDigest, afterRevision: inventory.lastRevision, startedAt: resumable ? previous.startedAt : observedAt,
    } })
    if (inventory.limited) await wakeTodayAdmission(ctx, row.userId)
    else await block(LEARN_TODAY_SYSTEM_MISSING.capacity, true)
    return
  }
  const { head, complete } = await readTodayQueueHead(ctx, row.userId, observedAt)
  if (!complete) return
  if (head && todayAdmissionOrder(head, row) < 0) {
    await block('today_admission_pending', row.todayAdmission === 'waiting')
    return
  }
  const availabilityGenerationId = await setTodayAvailability(ctx, true)
  if (!availabilityGenerationId) { await block('not_admitted'); return }
  const catalogs = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', row.userId)).take(2)
  if (catalogs.length !== 1 || catalogs[0]?.measurementCapability?.enabled !== true) { await block('not_admitted'); return }
  const instruction = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', q =>
    q.eq('userId', row.userId).eq('assignmentId', assignment._id).eq('purpose', 'teaching').eq('status', 'granted')
      .gte('serverTime', row.openAt).lte('serverTime', observedAt)).first()
  const helpHash = await privacyDigest(['learn-v2.intervening-learning.window.v1', row._id])
  const help = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_deliveryReceiptHash', q =>
    q.eq('userId', row.userId).eq('deliveryReceiptHash', helpHash)).first()
  if (instruction?.objectiveId === row.objectiveId && instruction.learningVoidId === row.learningVoidId
    && instruction.blueprintRevisionId === row.blueprintRevisionId && Number.isFinite(instruction.serverTime)
    || help && help.serverTime >= row.openAt && help.serverTime <= observedAt) {
    await closeUnplayableLearnCheck(ctx, assignment, row, 'contaminated')
    await wakeTodayAdmission(ctx, row.userId)
    return
  }
  const dependencies = new Set<string>([assignment._id])
  const teachingScope = await captureTodayTeachingScope(ctx, row.userId, row.learningVoidId)
  if (!teachingScope) { await block('disclosure_unknown'); return }
  const binding = await bindLearnDelayedCheck(ctx, assignment, row, undefined, undefined, dependencies)
  if (binding.kind === 'blocked') {
    if (binding.reasonCode === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
    if (binding.reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) await wakeTodayAdmission(ctx, row.userId)
    else await block(binding.reasonCode)
    return
  }
  row = (await ctx.db.get(row._id))!
  if (row.contextPins.kind !== 'session') throw new Error('Learn Today binding is unavailable')
  const root = await ctx.db.get(row.contextPins.studyPlanId)
  const activePlan = root?.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : null
  if (!activePlan || activePlan.userId !== row.userId) throw new Error('Learn Today plan authority is unavailable')
  await updateOpportunity(ctx, assignment, row, { phase: 'ready', todayAdmission: 'open', operationalEligibility: 'eligible',
    reasonCode: undefined, eligibleAt: observedAt })
  const ready = (await ctx.db.get(row._id))!
  const surface = learnCheckUsesCanvasSurface(assignment) ? 'canvas' : 'today'
  await transitionTodayAdmission(ctx, row.userId, { kind: 'open', row: ready, assignment, protocol, dependencies,
    surface, activePlan, teachingScope, availabilityGenerationId })
  if (surface === 'today') await observePilotTodayRouteLoss(ctx, row.userId)
  await emitEligibility(ctx, assignment, ready)
  await wakeTodayAdmission(ctx, row.userId)
}

export async function processLearnMeasurementDueOpportunity(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
  row: Doc<'learnAssessmentOpportunities'>, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  const observedAt = Date.now()
  const pilot = hasStoredPilotScope(row)
  if (pilot && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  const separation = observedAt < row.closeAt ? await pilotCheckSeparationStatus(ctx, assignment.userId, row) : 'available'
  if (separation === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
  if (separation === 'unavailable') {
    await closePilotCheckForSeparation(ctx, assignment, row)
    return
  }
  ctx = await withStoredPilotMembership(ctx, row)
  if (row.submissionId || ['cancelled', 'abandoned', 'invalid', 'scored_pass', 'scored_fail'].includes(row.phase)) {
    if (learnDueWorkEnabled()) await writeMeasurementOpportunityFact(ctx, assignment, row)
    return
  }
  if (through < row.openAt || observedAt < row.openAt) return
  if (observedAt >= row.closeAt) {
    if (pilot) {
      const result = await settlePilotCheck(ctx, assignment, row, { kind: 'expiry' })
      return result?.kind === 'retry' ? result.reasonCode : undefined
    }
    await finalizeExpiredPinnedCheck(ctx, row.userId, row)
    return
  }
  if (!pilot && await usesTodayAdmissionClose(ctx, row, assignment)) {
    if (todayAdmissionEnabled() && await usesTodayAdmission(ctx, row, assignment)) await openTodayAdmission(ctx, assignment, protocol, row, observedAt)
    return
  }
  if (row.pilotLearnerCancelledAt !== undefined) return
  const disposition = await readPilotCheckDisposition(ctx, row)
  if (disposition?.kind === 'retry') return disposition.reasonCode
  const reason = disposition?.reasonCode ?? await openingBlockReason(ctx, assignment, protocol, row)
  if (reason) {
    if (pilot && (reason === 'novel_item_unavailable' || reason === 'evidence_unavailable'))
      await recordPilotCheckDenial(ctx, assignment, row, reason === 'novel_item_unavailable' ? 'stimulus_exposed' : 'evidence_lost')
    else await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: reason })
    await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, pilotScoped: pilot ? true : undefined, assignmentId: assignment._id,
      assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
    return
  }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery) {
    const binding = await bindLearnDelayedCheck(ctx, assignment, row, undefined, undefined, true)
    if (binding.kind === 'blocked') {
      if (binding.reasonCode === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
      if (binding.reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return
      if (pilot && binding.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return binding.reasonCode
      if (pilot && (binding.reasonCode === 'novel_item_unavailable' || binding.reasonCode === 'evidence_unavailable'))
        await recordPilotCheckDenial(ctx, assignment, row, binding.reasonCode === 'novel_item_unavailable' ? 'stimulus_exposed' : 'evidence_lost')
      else await updateOpportunity(ctx, assignment, row, { operationalEligibility: 'blocked', reasonCode: binding.reasonCode })
      await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, pilotScoped: pilot ? true : undefined, assignmentId: assignment._id,
        assessmentOpportunityId: row._id, key: `${row._id}:open`, kind: 'open', dueAt: Date.now() })
      return
    }
    row = (await ctx.db.get(row._id))!
  }
  await updateOpportunity(ctx, assignment, row, { phase: row.phase === 'preparing' ? 'ready' : row.phase,
    operationalEligibility: 'eligible', reasonCode: undefined, eligibleAt: row.eligibleAt ?? observedAt })
  const eligible = (await ctx.db.get(row._id))!
  await recordPilotDeliveryWitness(ctx, eligible)
  await emitEligibility(ctx, assignment, eligible)
}

function delayedContextPins(assignment: AdmittedAssignment, pins: Doc<'learnAssessmentOpportunities'>['contextPins']) {
  return assignment.pilotCanvasConfigurationVersion !== undefined && pins.kind !== 'calibration' ? plannedLearnDelayedCheckPins(pins) : pins
}

export async function replaceLearnMeasurementOpportunityForOwner(ctx: MutationCtx, userId: string, input: {
  assessmentOpportunityId: Id<'learnAssessmentOpportunities'>,
  reason: 'novel_item_unavailable' | 'evidence_unavailable' | 'contaminated' | 'abandoned',
}) {
  ctx = measurementReadContext(ctx, userId)
  const original = await ctx.db.get(input.assessmentOpportunityId)
  const assignment = original?.assignmentId ? await ctx.db.get(original.assignmentId) : null
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!original || original.userId !== userId || !isLegacyTeachingAllowed([original.teachingExecutionRef]) || !assignment || assignment.userId !== userId || assignment.status !== 'admitted') throw new Error('Learn replacement scope unavailable')
  if (!protocol || !LEARN_MEASUREMENT_CAPABILITIES.enrollment || protocol.version !== assignment.protocolVersion
    || !await matchesLearnMeasurementWindowPolicy(protocol, assignment.windowPolicyDigest)) return { status: 'protocol_not_frozen' as const }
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
  const pilotCanvas = isPilotDelayedCanvasCheck(assignment, original)
  const scopeReason = await measurementScopeReason(ctx, userId, original) ?? (pilotCanvas
    ? await measurementFlowAccessReason(ctx, userId, assignment.flow, protocol) : await measurementFlowReason(ctx, userId, assignment.flow, original, protocol))
  if (scopeReason) return { status: 'blocked' as const, reasonCode: scopeReason }
  const pilot = hasStoredPilotScope(original)
  const originalLoss = pilot ? await settlementFact(ctx, original, { kind: 'replace', separation }) : null
  if (originalLoss === 'verification_pending') return { status: SEPARATION_VERIFICATION_INCOMPLETE } as const
  if (pilot && !originalLoss) return { status: 'replacement_not_allowed' as const }
  ctx = await withStoredPilotMembership(ctx, original)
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
      || await measurementItemReason(ctx, userId, parsed.data, original, assignment.scoringBinding, pilotCanvas)) continue
    if (assignment.pilotSpaceId && caseRow) {
      const exposure = await pilotStimulusExposureStatus(ctx, userId, caseRow.scenarioFingerprint)
      if (exposure === 'incomplete') return { status: SEPARATION_VERIFICATION_INCOMPLETE } as const
      if (exposure === 'exposed') continue
    }
    const assigned = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId).eq('assignmentId', assignment._id)).take(9)
    if (assigned.length > 8) return { status: 'novel_item_unavailable' as const }
    if (assigned.some(row => row.assessmentPins.kind === 'measurement' && row.assessmentPins.itemPins.caseId === item.caseId)) continue
    const { _id, _creationTime, deliveryGrantId: _grant, submissionId: _submission, scoringJobId: _job,
      authoritativeAttemptId: _attempt, firstCheckClaim: _claim, eligibleAt: _eligible, replacementBinding: _replacement,
      todayAdmission: _admission, todayCapacityWaited: _capacity, workPlanPinId: _pin,
      pilotDeliveryWitness: _witness, pilotDeliverySessionId: _pilotSession,
      pilotDeliveryDeniedAt: _denied, pilotSurfaceLostAt: _surfaceLost, pilotDeliveryInterruptedAt: _interrupted, ...fields } = original
    const today = !pilot && todayAdmissionEnabled() && isTodayDelayedAssignment(assignment, original)
    const id = await insertLearnPinnedAssessment(ctx, { ...fields, createdAt: Date.now(), delayedCheckId,
      assessmentPins: { kind: 'measurement', itemPins: parsed.data }, phase: today || pilotCanvas ? 'preparing' : 'ready', revision: 1,
      ...(today ? { todayAdmission: 'queued' as const, operationalEligibility: 'pending' as const }
        : pilotCanvas ? { contextPins: delayedContextPins(assignment, original.contextPins),
          operationalEligibility: 'pending' as const, eligibleAt: undefined }
        : { operationalEligibility: 'eligible' as const, eligibleAt: Date.now() }),
      reasonCode: undefined, replacesOpportunityId: original._id, replacementReason: input.reason, originalSlot: false, checkSequence: 0 })
    const replacementBinding = LEARN_MEASUREMENT_CAPABILITIES.responses ? { assessmentOpportunityId: id, itemPinsDigest: await privacyDigest(parsed.data) } : undefined
    if (originalLoss) await applyPilotCheckSettlement(ctx, assignment, original, originalLoss, replacementBinding)
    else await updateOpportunity(ctx, assignment, original, { phase: original.phase === 'abandoned' ? 'abandoned' : 'invalid', operationalEligibility: 'blocked', reasonCode: input.reason,
      ...(replacementBinding ? { replacementBinding } : {}) })
    const replacement = (await ctx.db.get(id))!
    await enqueueLearnOpportunityEdges(ctx, replacement)
    await writeMeasurementOpportunityFact(ctx, assignment, replacement)
    if (today) await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, replacement, Date.now())
    else if (!pilotCanvas) await emitEligibility(ctx, assignment, replacement)
    return { status: 'replaced' as const, assessmentOpportunityId: id }
  }
  return { status: 'novel_item_unavailable' as const }
}

export async function materializeLearnMeasurementAssignment(ctx: MutationCtx, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol, through: number) {
  ctx = measurementReadContext(ctx, assignment.userId)
  if (hasStoredPilotScope(assignment) && await isRetiringPilot(ctx, { learningVoidId: assignment.learningVoidId }, assignment.userId)) return 'pilot_retiring'
  const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', assignment.userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!cold || !isLegacyTeachingAllowed([cold.teachingExecutionRef]) || cold.purpose.kind !== 'measurement_cold') return 'missing_cold_opportunity'
  if (!await liveResponseAggregate(ctx, assignment.userId, cold)) return 'aggregate_unavailable'
  if (assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
    || assignment.baselineSha !== protocol.baselineSha || assignment.cohortVersion !== protocol.cohortVersion
    || !await matchesLearnMeasurementWindowPolicy(protocol, assignment.windowPolicyDigest)) return 'protocol_pins_mismatch'
  const separation = Date.now() < cold.closeAt ? await pilotCheckSeparationStatus(ctx, assignment.userId, cold) : 'available'
  if (separation === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
  if (separation === 'unavailable') {
    await closePilotCheckForSeparation(ctx, assignment, cold)
    return 'processed'
  }
  ctx = await withStoredPilotMembership(ctx, assignment)
  const pilot = hasStoredPilotScope(cold)
  let coldClosed = pilot && !LEARN_DUE_WORK_EDGE_PHASES.some(phase => phase === cold.phase)
  if (Date.now() >= cold.closeAt && !cold.submissionId && !coldClosed) {
    if (pilot) {
      const result = await settlePilotCheck(ctx, assignment, cold, { kind: 'expiry' })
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
      const id = await insertLearnPinnedAssessment(ctx, {
        userId: assignment.userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: Date.now(),
        scopeKind: 'v2', learningVoidId: assignment.learningVoidId, blueprintRevisionId: assignment.blueprintRevisionId,
        objectiveId: assignment.objectiveId, blueprintRecordRevision: assignment.blueprintRecordRevision,
        assessmentContractVersion: assignment.assessmentContractVersion, assessmentContractDigest: assignment.assessmentContractDigest,
        depth: assignment.depth, contextPins: delayedContextPins(assignment, cold.contextPins), evidenceStatus: assignment.evidenceStatus, delayedCheckId,
        purpose: { kind: 'measurement_delayed', assignmentId: assignment._id, horizonDays: slot.horizonDays, clock },
        assessmentPins: { kind: 'measurement', itemPins: slot.pins }, scoringBinding: assignment.scoringBinding,
        assignmentId: assignment._id, horizonDays: slot.horizonDays, phase: 'preparing', revision: 1,
        ...(todayAdmissionEnabled() && !hasStoredPilotScope(assignment) && (assignment.flow === 'v2_today' || isFrozenTodayCanvasAssignment(assignment)) ? { todayAdmission: 'scheduled' as const } : {}),
        eligibilityPolicyVersion: LEARN_MEASUREMENT_ELIGIBILITY_VERSION, operationalEligibility: 'pending',
        dueAt: clock.dueAt, openAt: clock.openAt, closeAt: clock.closeAt, checkSequence: 0, originalSlot: true, firstSlotEpoch: assignment.epoch,
      })
      row = (await ctx.db.get(id))!
      await enqueueLearnOpportunityEdges(ctx, row)
      await writeMeasurementOpportunityFact(ctx, assignment, row)
    }
    if (row && !isLegacyTeachingAllowed([row.teachingExecutionRef])) return 'aggregate_unavailable'
    if (row.assignmentId !== assignment._id || row.assessmentPins.kind !== 'measurement'
      || row.assessmentPins.itemPins.itemId !== slot.pins.itemId || row.horizonDays !== slot.horizonDays || !row.originalSlot) throw new Error('Learn original opportunity identity conflicts')
    await registerLearnFirstSlotForOwner(ctx, row, assignment.epoch, false)
    if (await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, row, through) === SEPARATION_VERIFICATION_INCOMPLETE)
      return SEPARATION_VERIFICATION_INCOMPLETE
    const replacementKey = await privacyDigest([row._id, 'reserve'])
    const replacement = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', assignment.userId).eq('delayedCheckId', replacementKey)).unique()
    if (replacement && isLegacyTeachingAllowed([replacement.teachingExecutionRef]) && await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, replacement, through) === SEPARATION_VERIFICATION_INCOMPLETE)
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
