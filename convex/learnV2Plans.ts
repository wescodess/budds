import { makeFunctionReference } from 'convex/server'
import { getLiveFolder, isFolderAncestryLive } from './lib/folderAncestry'
import { getLearnSession, legacyLearnSessionReads, patchLearnSession, promoteLearnSession, promoteReadLearnLegacySessions } from './lib/learnV2SessionStates'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { hasAnyRetainedPublicSourceAuthority, hasPublicEvidence, hasStoredPublicSourceProvenance, isIdentityOnlyLegacyPublicSnapshot } from './lib/learnPhaseGSourceAuthority'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../shared/learn-phase-e-capabilities'
import {
  getMasteryLadderStateForScope,
  isPhaseEMasteryLadderEpochRef,
} from './lib/learnV2MasteryLadder'
import { finalizeLearnDelayedCheckSession } from './lib/learnV2DelayedDelivery'
import { assertPilotGenerationAllowed, assertStoredOrdinaryScope, assertUnloadedPilotRoots, hasStoredPilotScope, withStoredPilotMembership } from './lib/learnV2PilotBoundary'
import { finalizeExpiredPinnedCheck, finalizeExpiredTodayAdmission } from './lib/learnV2MeasurementDueWork'
import { hasStoredMeasurementPlanPin, resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { finalizePinnedPlanWork } from './lib/learnV2PlanWorkExpiry'
import { invalidateTodayAuthority, MAX_TODAY_ADMISSIONS, readTodayAdmissionLedger, usesTodayAdmissionClose } from './lib/learnV2TodayAdmission'
import { advanceLearnReflowAuthority, checkpointLearnPlanLineage, hasLearnReflowPlanAuthority, isDedicatedLearnCheck, isStoredLearnApplication, isStoredDedicatedLearnCheck,
  readLearnOrdinaryPlanSessions, readLearnExpiringCarries, readLearnFixedPlanChecks, readLearnStartedSessionBinding,
  requireLearnActiveWorkPlan, learnSessionReadLimit, readLearnPlanLineage } from './lib/learnV2FixedChecks'
import { activeLearnVoidPlanPins, readLearnAssessmentPlanPin, readLearnSessionPlanPin } from './lib/learnV2PlanPins'
import { patchOrdinaryLearnCheckClosure, writePilotCheckDisposition } from './lib/learnV2PilotCheckDisposition'
import { observePilotTodayRouteLoss } from './lib/learnV2PilotDeliveryWindow'
import { convertLegacyCarries, mayHaveLegacyWork, shouldConvertLegacyCarries } from './lib/learnV2LegacyCarries'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { budgetLearnMutation, isLearnReadIncomplete, learnReadContext, throwLearnReadBudgetExceeded } from './lib/learnV2AuthorityReads'
import { readReflowSchedulingSnapshot } from './lib/learnV2SchedulingProjection'
import { ConvexError, v, type Infer } from 'convex/values'
import { z } from 'zod'
import { learnIdSchema } from '../shared/learn-v2-responses'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, pilotInternalMutation, pilotMutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { resolveLearnJobProviderModel } from '../server/utils/learn-model-router'
import { isLearnOpenWeightRoutingEnabled, LEARN_MODEL_ROUTING_VERSION } from '../shared/learn-model-routing'
import {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
  rebuildStudyPlanObligationsV2,
  rescheduleStudySessions,
  scheduleStudyPlan,
  scheduleStudyPlanV2,
  studyPlanSchedulingInputV2Schema,
  type ObjectiveWorkloadPinV2,
  type OccupiedIntervalV2,
  type SchedulingPriority,
  type StudyPlacementV2,
  type StudyPlanSchedulingInput,
} from '../shared/learn-v2-scheduling'
import type { LearnV2FollowUpReason, LearnV2TeachingPurpose } from '../shared/learn-v2-learner-brief'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { getScopedMasteryRecord } from './lib/learnV2MasteryScope'
import { matchesLegacyFingerprint } from './lib/learnV2ResponsePrivacy'
import { sourceSupportsGeneration } from './lib/learnV2BackingSource'
import { disclosureLiterals, planSummary, projectFields, projectPlan } from './lib/learnV2AssessmentDisclosure'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import type { StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import type { VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import {
  assertRevisionReplacementQuiescent,
  buildRevisionReplacementDeferredDecision,
  digestRevisionHandoffRequest,
  fenceSessionContentGenerationJobs,
  hashRevisionHandoffIdempotencyKey,
  isPhaseDProgressionEnabled,
  isRevisionReplacementGuardActive,
  materializeEarnedObligation,
  readRevisionHandoffReceipt,
  recordRevisionHandoffReceipt,
  retireUnstartedPlanAuthority,
  type RevisionReplacementBlockerReference,
} from './lib/learnV2RevisionReplacement'
import {
  assertCalibrationWorkloadCurrent,
  buildSessionGenerationQueueBinding,
  buildV2SchedulingInputFromDerivation,
  computeWorkloadPinsDigest,
  createCalibratedFollowUpCapacityHook,
  deriveCalibrationWorkloadForOwner,
  didObjectiveWorkloadPinChange,
  isMaterializableSessionPlacement,
  isV2CalibratedPlanRevision,
  matchesExpectedObligationScope,
  parseStoredV2ScheduleResult,
  projectSafeV2PlanSnapshot,
  readBlueprintCompletedSessionCoverageForOwner,
  readStoredPlanSchedulingPreferences,
  resolveAuthoritativeSessionWorkloadForOwner,
  validatePinnedCompactWorkloadAgainstLive,
  verifySessionGenerationQueueBinding,
  type BlueprintCalibrationWorkloadDerivation,
  type DerivedObjectiveCalibrationWorkload,
} from './lib/learnV2CalibrationWorkload'

const MAX_IDEMPOTENCY_KEY_LENGTH = 128
const MAX_OBJECTIVES = 15
const MAX_SESSIONS = 600
const MAX_AVAILABILITY_WINDOWS = 28
const MAX_BLACKOUT_DATES = 90
const MAX_REVIEW_INTERVALS = 4
const INITIAL_SESSION_GENERATION_FALLBACK_MS = 5 * 60_000
const MAX_GUARDED_REFLOW_ANCESTORS = 8
const TERMINAL_PIN_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'scored_pass',
  'scored_fail',
  'abandoned',
  'cancelled',
  'invalid',
])

function isMeasurementProtocolOpportunity(opportunity: Doc<'learnAssessmentOpportunities'> | null | undefined): boolean {
  return opportunity?.purpose.kind === 'measurement_cold' || opportunity?.purpose.kind === 'measurement_delayed'
}

function inspectProtectedNonFixedPinWork(input: {
  pin: Doc<'learnPlanWorkPins'>
  session: Doc<'studySessions'> | null
  opportunity: Doc<'learnAssessmentOpportunities'> | null
}): { blocked: boolean, reasonCodes: string[], blockingReferences: RevisionReplacementBlockerReference[] } {
  if (input.pin.fixed || isMeasurementProtocolOpportunity(input.opportunity)) {
    return { blocked: false, reasonCodes: [], blockingReferences: [] }
  }
  const reasonCodes: string[] = []
  const blockingReferences: RevisionReplacementBlockerReference[] = []
  if (input.session?.status === 'in_progress') {
    reasonCodes.push('active_in_progress_session')
    blockingReferences.push({
      kind: 'live_session',
      studySessionId: input.session._id,
      studyPlanRevisionId: input.session.studyPlanRevisionId,
      status: input.session.status,
    })
  }
  if (
    input.opportunity
    && (input.opportunity.phase === 'test_open' || input.opportunity.deliveryGrantId !== undefined)
    && !TERMINAL_PIN_OPPORTUNITY_PHASES.has(input.opportunity.phase)
  ) {
    reasonCodes.push(input.opportunity.phase === 'test_open' ? 'active_assessment_open' : 'active_assessment_delivered')
    blockingReferences.push({
      kind: 'assessment_opportunity',
      assessmentOpportunityId: input.opportunity._id,
      blueprintRevisionId: input.opportunity.blueprintRevisionId,
      objectiveId: input.opportunity.objectiveId,
      phase: input.opportunity.phase,
      purposeKind: input.opportunity.purpose.kind,
      ...(input.opportunity.contextPins.kind === 'session' ? { studySessionId: input.opportunity.contextPins.studySessionId } : {}),
      ...(input.opportunity.submissionId ? { submissionId: input.opportunity.submissionId } : {}),
    })
  }
  return { blocked: reasonCodes.length > 0, reasonCodes, blockingReferences }
}

function hasStoredNonWorkloadProgressionField(session: Doc<'studySessions'>): boolean {
  return session.basisAttemptId !== undefined
    || session.teachingPurpose !== undefined
    || session.followUpReason !== undefined
}

function localDateAtTimezone(instantMs: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instantMs)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(row => row.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

type SessionWorkloadQueueBinding = {
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workloadTreatment: 'standard' | 'calibration_compact'
  effectiveDurationMinutes: number
  originalEstimatedMinutes: number
  workloadProofAttemptId: Id<'masteryAttempts'> | null
  workloadProofDigest: string | null
  workloadExpiresAt: number | null
  basisAttemptId: Id<'masteryAttempts'> | null
}

function buildV2MaterializedSessionFields(params: {
  placement: StudyPlacementV2 & { kind: 'learning' | 'review' | 'retained_review' }
  pin: ObjectiveWorkloadPinV2
  derived?: DerivedObjectiveCalibrationWorkload
  learningSequenceIndex: number
}) {
  const { placement, pin, derived, learningSequenceIndex } = params
  const placementDuration = Math.max(15, Math.round((placement.endUtcMs - placement.startUtcMs) / 60_000))
  const isLearning = placement.kind === 'learning'
  const isCompact = isLearning && pin.treatment === 'calibration_compact' && placement.workloadTreatment === 'calibration_compact'
  const isRemediation = isLearning && (pin.priority === 'prerequisite_remediation' || placement.priority === 'prerequisite_remediation')
  const workloadTreatment: 'standard' | 'calibration_compact' = isCompact ? 'calibration_compact' : 'standard'
  const effectiveDurationMinutes = isCompact ? LEARN_V2_CALIBRATION_COMPACT_MINUTES : placementDuration
  const originalEstimatedMinutes = pin.originalEstimatedMinutes
  const workloadProofAttemptId = isCompact
    ? (derived?.supportingAttemptId ?? (pin.supportingAttemptId as Id<'masteryAttempts'> | null) ?? null)
    : null
  const workloadProofDigest = isCompact ? pin.proofDigest : null
  const workloadExpiresAt = isCompact ? pin.expiresAtUtcMs : null
  const basisAttemptId = isRemediation
    ? (
        derived?.revokingAttemptId
        ?? derived?.masteryRecord?.remediationAttemptId
        ?? derived?.masteryRecord?.remedialCause?.attemptId
        ?? null
      )
    : null
  const isAuthoritativeRemediation = isRemediation && basisAttemptId !== null
  const teachingPurpose: LearnV2TeachingPurpose = !isLearning
    ? 'review'
    : isAuthoritativeRemediation
      ? 'remediation'
      : ((derived?.completedLearningMinutesInBlueprint ?? 0) > 0 || learningSequenceIndex > 0)
          ? 'continuing_lesson'
          : 'first_lesson'
  const followUpReason: LearnV2FollowUpReason = !isLearning
    ? 'scheduled_review'
    : isAuthoritativeRemediation
      ? (derived?.hasRevokingOutcome ? 'scored_remediation' : 'prerequisite_remediation')
      : teachingPurpose === 'continuing_lesson'
        ? 'continuation'
        : 'initial_sequence'

  return {
    sessionFields: {
      ...(basisAttemptId !== null ? { basisAttemptId } : {}),
      teachingPurpose,
      followUpReason,
      effectiveDurationMinutes,
      originalEstimatedMinutes,
      workloadTreatment,
      ...(workloadProofAttemptId !== null ? { workloadProofAttemptId } : {}),
      ...(workloadExpiresAt !== null ? { workloadExpiresAt } : {}),
    },
    workloadBinding: {
      purpose: teachingPurpose,
      followUpReason,
      workloadTreatment,
      effectiveDurationMinutes,
      originalEstimatedMinutes,
      workloadProofAttemptId,
      workloadProofDigest,
      workloadExpiresAt,
      basisAttemptId,
    } satisfies SessionWorkloadQueueBinding,
  }
}

function projectPlanPreviewRow(row: Doc<'studyPlanRevisions'>) {
  if (!isV2CalibratedPlanRevision(row)) return projectPlan(row)
  const safe = projectFields(planSummary.fields, row)
  delete safe.inputSnapshot
  delete safe.resultSnapshot
  const input = projectSafeV2PlanSnapshot(row.inputSnapshot, 'input')
  const result = projectSafeV2PlanSnapshot(row.resultSnapshot, 'result')
  if (input !== undefined) safe.inputSnapshot = input
  if (result !== undefined) safe.resultSnapshot = result
  return safe
}

function preservedProgressionSessionFields(session: Doc<'studySessions'>) {
  return {
    ...(session.basisAttemptId !== undefined ? { basisAttemptId: session.basisAttemptId } : {}),
    ...(session.teachingPurpose !== undefined ? { teachingPurpose: session.teachingPurpose } : {}),
    ...(session.followUpReason !== undefined ? { followUpReason: session.followUpReason } : {}),
    ...(session.effectiveDurationMinutes !== undefined ? { effectiveDurationMinutes: session.effectiveDurationMinutes } : {}),
    ...(session.originalEstimatedMinutes !== undefined ? { originalEstimatedMinutes: session.originalEstimatedMinutes } : {}),
    ...(session.workloadTreatment !== undefined ? { workloadTreatment: session.workloadTreatment } : {}),
    ...(session.workloadProofAttemptId !== undefined ? { workloadProofAttemptId: session.workloadProofAttemptId } : {}),
    ...(session.workloadExpiresAt !== undefined ? { workloadExpiresAt: session.workloadExpiresAt } : {}),
  }
}

function assertRemappedObligationWindow(input: {
  learningVoidId: Id<'learningVoids'>
  expectedGuardRevision: number | undefined
  obligation: Doc<'learnEarnedObligations'>
  window: { startAt: number, endAt: number } | undefined
}) {
  const { obligation, window } = input
  if (!window) return
  if (
    (obligation.openAt !== undefined && window.startAt < obligation.openAt)
    || (obligation.closeAt !== undefined && (window.endAt > obligation.closeAt || window.startAt > obligation.closeAt))
  ) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: input.learningVoidId,
      replacementKind: 'plan_reflow',
      guardRevision: input.expectedGuardRevision ?? null,
      reasonCodes: ['obligation_window_violation'],
      blockingReferences: [{
        kind: 'earned_obligation',
        obligationId: obligation._id,
        obligationKind: obligation.obligationKind,
        status: obligation.status === 'earned_unmaterialized' ? 'earned_unmaterialized' : 'materialized',
        blueprintRevisionId: obligation.blueprintRevisionId,
        objectiveId: obligation.objectiveId,
        ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
        ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
      }],
    }))
  }
}

function resolveNextReflowAuthority(input: {
  guardActive: boolean
  hasUnopenedCheckShells: boolean
  planRoot: Doc<'studyPlans'>
  plan: Doc<'studyPlanRevisions'>
  successorId: Id<'studyPlanRevisions'>
  learningVoidId: Id<'learningVoids'>
  expectedGuardRevision: number | undefined
}): Doc<'studyPlans'>['reflowAuthority'] {
  let nextReflowAuthority = advanceLearnReflowAuthority(input.planRoot, input.plan, input.successorId)
  if (!input.guardActive) {
    return nextReflowAuthority
  }
  if (!input.hasUnopenedCheckShells) {
    if (
      nextReflowAuthority
      && (
        nextReflowAuthority.ancestors.length > MAX_GUARDED_REFLOW_ANCESTORS
        || nextReflowAuthority.legacyParentRevisionId !== undefined
      )
    ) {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: input.learningVoidId,
        replacementKind: 'plan_reflow',
        guardRevision: input.expectedGuardRevision ?? null,
        reasonCodes: ['carried_session_tracking_overflow'],
      }))
    }
    return nextReflowAuthority
  }
  if (
    !nextReflowAuthority
    && input.plan.blueprintRevisionId !== undefined
    && input.plan.blueprintRecordRevision !== undefined
    && input.plan.recordRevision !== undefined
    && input.plan.acceptedAt !== undefined
  ) {
    const existing = input.planRoot.reflowAuthority
    const existingMatches = existing !== undefined
      && existing.headRevisionId === input.plan._id
      && existing.blueprintRevisionId === input.plan.blueprintRevisionId
      && existing.blueprintRecordRevision === input.plan.blueprintRecordRevision
    const ancestors = [
      ...(existingMatches ? existing.ancestors : []),
      { id: input.plan._id, revision: input.plan.revision, acceptedRecordRevision: input.plan.recordRevision },
    ]
    const legacyParentRevisionId = existingMatches
      ? existing.legacyParentRevisionId
      : input.plan.changeReason === 'future_incomplete_reflow'
        ? input.plan.parentRevisionId
        : undefined
    nextReflowAuthority = {
      headRevisionId: input.successorId,
      blueprintRevisionId: input.plan.blueprintRevisionId,
      blueprintRecordRevision: input.plan.blueprintRecordRevision,
      ancestors,
      legacyParentRevisionId,
    }
  }
  if (
    !nextReflowAuthority
    || nextReflowAuthority.ancestors.length > MAX_GUARDED_REFLOW_ANCESTORS
    || nextReflowAuthority.legacyParentRevisionId !== undefined
  ) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: input.learningVoidId,
      replacementKind: 'plan_reflow',
      guardRevision: input.expectedGuardRevision ?? null,
      reasonCodes: ['unopened_check_reflow_authority_unavailable'],
    }))
  }
  return nextReflowAuthority
}
const schedulingReceipt = v.object({
  _id: v.optional(v.union(v.id('studyPlanRevisions'), v.id('studySessions'))), status: v.optional(disclosureLiterals(['draft', 'accepted', 'missed', 'unavailable'])),
  reasonCode: v.optional(disclosureLiterals(['evidence_unavailable', 'live_measurement_work'])),
  revision: v.optional(v.number()), recordRevision: v.optional(v.number()), feasibility: v.optional(disclosureLiterals(['feasible', 'infeasible'])),
  schedulerVersion: v.optional(v.string()), reasonCodes: v.optional(v.array(v.string())), parentRevisionId: v.optional(v.id('studyPlanRevisions')),
  voidStatus: v.optional(v.literal('scheduled')), sessionCount: v.optional(v.number()), missedSessionIds: v.optional(v.array(v.id('studySessions'))),
  successorPlanRevisionId: v.optional(v.id('studyPlanRevisions')), changedSessionIds: v.optional(v.array(v.string())), preservedSessionIds: v.optional(v.array(v.string())),
})
const schedulingUnavailable: Infer<typeof schedulingReceipt> = { status: 'unavailable', reasonCode: 'evidence_unavailable' }
const reflowDeferred: Infer<typeof schedulingReceipt> = { status: 'unavailable', reasonCode: 'live_measurement_work' }
const schedulingReceiptSchema = z.union([
  z.object({ status: z.literal('unavailable'), reasonCode: z.enum(['evidence_unavailable', 'live_measurement_work']) }),
  z.object({
    _id: learnIdSchema<'studyPlanRevisions'>(),
    status: z.literal('draft'),
    revision: z.number().int().positive(),
    recordRevision: z.number().int().positive(),
    feasibility: z.enum(['feasible', 'infeasible']),
    schedulerVersion: z.enum([LEARN_V2_SCHEDULER_VERSION, LEARN_V2_SCHEDULER_V2_VERSION]).optional(),
    reasonCodes: z.array(z.enum([
      'capacity_available',
      'prerequisites_ordered',
      'reviews_spaced',
      'buffer_reserved',
      'insufficient_capacity',
      'final_buffer_missing',
      'retained_review_capacity_unmet',
      'contingent_delayed_capacity_unmet',
      'expired_compact_credit_dropped',
    ])).max(12).optional(),
    parentRevisionId: learnIdSchema<'studyPlanRevisions'>().optional(),
  }),
  z.object({ _id: learnIdSchema<'studyPlanRevisions'>(), status: z.literal('accepted'), voidStatus: z.literal('scheduled'), sessionCount: z.number().int().min(0).max(MAX_SESSIONS), recordRevision: z.number().int().positive() }),
  z.object({ _id: learnIdSchema<'studySessions'>(), status: z.literal('missed'), revision: z.number().int().positive() }),
  z.object({ missedSessionIds: z.array(learnIdSchema<'studySessions'>()).max(learnSessionReadLimit(MAX_SESSIONS) - 1) }),
  z.object({ successorPlanRevisionId: learnIdSchema<'studyPlanRevisions'>(), changedSessionIds: z.array(z.string().max(200)).max(MAX_SESSIONS), preservedSessionIds: z.array(z.string().max(200)).max(learnSessionReadLimit(MAX_SESSIONS) - 1), recordRevision: z.number().int().positive() }),
])

async function digest(value: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

async function supportedSourceIds(ctx: MutationCtx, userId: string, objectiveId: Id<'learnObjectives'>) {
  const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objectiveId)).take(65)
  if (links.length > 64) throw new Error('Session content source scope is outside the bounded contract')
  const sourceIds: Id<'learnSourceSnapshots'>[] = []
  let hasPublicSource = false
  let hasCandidatePublicSource = false
  for (const link of links) {
    if (link.coverage !== 'gap' && await sourceSupportsGeneration(ctx, userId, link.sourceSnapshotId, (source) => {
      if (hasStoredPublicSourceProvenance(source) || (HAS_PHASE_G_CAPABILITIES && hasPublicEvidence(source))) {
        hasPublicSource = true
      }
      else if (hasPublicEvidence(source) || isIdentityOnlyLegacyPublicSnapshot(source)) {
        hasCandidatePublicSource = true
      }
    })) sourceIds.push(link.sourceSnapshotId)
  }
  if (!hasPublicSource && hasCandidatePublicSource && await hasAnyRetainedPublicSourceAuthority(ctx)) {
    hasPublicSource = true
  }
  const unique = [...new Map(sourceIds.map(id => [String(id), id])).values()].sort((a, b) => String(a).localeCompare(String(b)))
  return { sourceIds: unique, hasPublicSource }
}

async function scheduleOrderedSessionContentJobs(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    expectedVoidRevision: number
    expectedBlueprintRecordRevision: number | undefined
    now: number
    teachingExecutionRef?: StoredLearnTeachingExecutionRef
    sessions: Array<{
      id: Id<'studySessions'>
      objectiveId: Id<'learnObjectives'>
      revision: number
      idempotencyKey: string
      workloadBinding?: SessionWorkloadQueueBinding
    }>
  },
) {
  const created: Id<'learnJobs'>[] = []
  for (const session of params.sessions) {
    const { sourceIds: supportIds, hasPublicSource } = await supportedSourceIds(ctx, params.userId, session.objectiveId)
    let inputDigest: string
    let commandIntentDigest: string | undefined
    if (session.workloadBinding) {
      const binding = buildSessionGenerationQueueBinding({
        studySessionId: session.id,
        blueprintRevisionId: params.blueprintRevisionId,
        studyPlanRevisionId: params.studyPlanRevisionId,
        primaryObjectiveId: session.objectiveId,
        sessionRevision: session.revision,
        sourceSnapshotIds: supportIds,
        purpose: session.workloadBinding.purpose,
        followUpReason: session.workloadBinding.followUpReason,
        workloadTreatment: session.workloadBinding.workloadTreatment,
        effectiveDurationMinutes: session.workloadBinding.effectiveDurationMinutes,
        originalEstimatedMinutes: session.workloadBinding.originalEstimatedMinutes,
        workloadProofAttemptId: session.workloadBinding.workloadProofAttemptId,
        workloadProofDigest: session.workloadBinding.workloadProofDigest,
        workloadExpiresAt: session.workloadBinding.workloadExpiresAt,
        basisAttemptId: session.workloadBinding.basisAttemptId,
      })
      inputDigest = binding.queueInputDigest
      commandIntentDigest = binding.commandIntentDigest
    }
    else {
      inputDigest = await digest({
        planRevisionId: String(params.studyPlanRevisionId),
        sessionId: String(session.id),
        sessionRevision: session.revision,
        objectiveId: String(session.objectiveId),
        sourceIds: supportIds.map(String).sort(),
      })
    }
    const jobId = await ctx.db.insert('learnJobs', {
      userId: params.userId,
      learningVoidId: params.learningVoidId,
      blueprintRevisionId: params.blueprintRevisionId,
      studyPlanRevisionId: params.studyPlanRevisionId,
      studySessionId: session.id,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: session.idempotencyKey,
      requestFingerprint: inputDigest,
      inputDigest,
      ...(commandIntentDigest !== undefined ? { commandIntentDigest } : {}),
      expectedVoidRevision: params.expectedVoidRevision,
      expectedBlueprintRecordRevision: params.expectedBlueprintRecordRevision,
      expectedSessionRevision: session.revision,
      attempts: 0,
      ...(hasPublicSource ? { hasPublicEvidence: true as const } : {}),
      dispatchSupportingSourceSnapshotIds: supportIds,
      providerEnabled: process.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED === 'true',
      providerModel: isLearnOpenWeightRoutingEnabled()
        ? resolveLearnJobProviderModel('R2_session_content', process.env.LEARN_V2_SESSION_CONTENT_MODEL)
        : (process.env.LEARN_V2_SESSION_CONTENT_MODEL?.trim() || undefined),
      ...(isLearnOpenWeightRoutingEnabled() ? { modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION } : {}),
      providerPolicyVersion: 'learn-v2.session-content-provider.v1',
      ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
      createdAt: params.now,
      updatedAt: params.now,
    })
    created.push(jobId)
  }
  const [firstJobId, secondJobId] = created
  if (!firstJobId) return
  const targetAction = params.teachingExecutionRef
    ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
    : internal.learnV2SessionContent.executeSessionContentGeneration
  await ctx.scheduler.runAfter(0, targetAction, {
    tokenIdentifier: params.userId,
    jobId: firstJobId,
    expectedRevision: 1,
  })
  if (secondJobId) {
    const fallbackScheduledId = await ctx.scheduler.runAfter(
      INITIAL_SESSION_GENERATION_FALLBACK_MS,
      targetAction,
      {
        tokenIdentifier: params.userId,
        jobId: secondJobId,
        expectedRevision: 1,
        fallback: true,
      },
    )
    await ctx.db.patch(firstJobId, { followUpJobId: secondJobId })
    await ctx.db.patch(secondJobId, { fallbackScheduledId })
  }
}

const schedulingInputValidator = v.object({
  version: v.literal('learn-v2.schedule-input.v1'), timezone: v.string(), startLocalDate: v.string(), targetLocalDate: v.union(v.string(), v.null()),
  sessionMinutes: v.number(), minRestMinutes: v.number(),
  availability: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string() })), blackoutDates: v.array(v.string()), reviewIntervalsDays: v.array(v.number()),
})

function fingerprint(command: string, args: Record<string, unknown>) { return JSON.stringify({ command, ...args }) }
function assertIdempotencyKey(key: string) {
  if (!key.trim()) throw new Error('Idempotency key must not be blank')
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new Error(`Idempotency key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`)
}
function assertPositiveInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a safe positive integer`)
}
function assertSchedulingPreferences(input: { availability: unknown[], blackoutDates: unknown[], reviewIntervalsDays: unknown[] }) {
  if (input.availability.length > MAX_AVAILABILITY_WINDOWS) throw new Error('Availability exceeds its bounded plan contract')
  if (input.blackoutDates.length > MAX_BLACKOUT_DATES) throw new Error('Blackout dates exceed their bounded plan contract')
  if (input.reviewIntervalsDays.length > MAX_REVIEW_INTERVALS) throw new Error('Review intervals exceed their bounded plan contract')
}
async function readOwnedVoidScope(ctx: MutationCtx, userId: string, id: Id<'learningVoids'>) {
  const row = await ctx.db.get(id)
  if (!row || row.userId !== userId) throw new Error('Learning Void not found')
  const rawFolder = await ctx.db.get(row.folderId)
  if (rawFolder && rawFolder.userId !== userId) throw new Error('Learning Void folder not found')
  const folder = rawFolder && (await isFolderAncestryLive(ctx, userId, rawFolder)) ? rawFolder : null
  return { row, folder }
}
async function requireLiveVoid(ctx: MutationCtx, userId: string, id: Id<'learningVoids'>) {
  const { row, folder } = await readOwnedVoidScope(ctx, userId, id)
  if (!folder) throw new Error('Learning Void folder not found')
  return row
}
type ReplayOutcome =
  | { unavailable: true }
  | { unavailable: false, value: Infer<typeof schedulingReceipt> }

async function replay(
  ctx: MutationCtx,
  userId: string,
  key: string,
  requestFingerprint: string,
  guard?: VersionedTeachingTxGuard,
): Promise<ReplayOutcome | null> {
  const row = await ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', key)).unique()
  if (!row) return null
  if (!guard) {
    if (!isLegacyTeachingAllowed([row.teachingExecutionRef])) return { unavailable: true }
  }
  else {
    const priorDecision = guard.resolveContinue({
      rawRefs: [row.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(row),
    })
    if (!priorDecision.allowed) return { unavailable: true }
  }
  if (!await matchesLegacyFingerprint(row.requestFingerprint, requestFingerprint)) throw new Error('Idempotency key was already used for a different request')
  if (!guard) {
    const scope = await readOwnedVoidScope(ctx, userId, row.learningVoidId)
    if (!scope.folder && !(scope.row.hasTodayAuthorities && ['markExpiredSessionsMissed', 'markStudySessionMissed'].includes(row.command)))
      throw new Error('Learning Void folder not found')
    if (!isLegacyTeachingAllowed([scope.row.teachingExecutionRef])) return { unavailable: true }
  }
  else {
    const voidRow = await ctx.db.get(row.learningVoidId)
    const folder = voidRow && voidRow.userId === userId ? await getLiveFolder(ctx, userId, voidRow.folderId) : null
    if (!voidRow || voidRow.userId !== userId
      || (!folder && !(voidRow.hasTodayAuthorities && ['markExpiredSessionsMissed', 'markStudySessionMissed'].includes(row.command)))) {
      return { unavailable: true }
    }
    const replayDecision = guard.resolveContinue({
      rawRefs: [row.teachingExecutionRef, voidRow.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(voidRow)
        && (!folder || !hasStoredPilotScope(folder)),
    })
    if (!replayDecision.allowed) return { unavailable: true }
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { unavailable: false, value: projectFields(schedulingReceipt.fields, JSON.parse(row.response)) }
  if (row.response.length > 128_000) throw new Error('Scheduling receipt is unavailable')
  try {
    const result = schedulingReceiptSchema.safeParse(JSON.parse(row.response))
    if (!result.success) throw new Error('Scheduling receipt is unavailable')
    return { unavailable: false, value: projectFields(schedulingReceipt.fields, result.data) }
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Scheduling receipt is unavailable', { cause: error })
  }
}
async function receipt(ctx: MutationCtx, data: { userId: string, learningVoidId: Id<'learningVoids'>, idempotencyKey: string, command: string, requestFingerprint: string, response: Record<string, unknown>, nowUtcMs: number, teachingExecutionRef?: StoredLearnTeachingExecutionRef }) {
  await ctx.db.insert('learnPlanCommandReceipts', { userId: data.userId, learningVoidId: data.learningVoidId, idempotencyKey: data.idempotencyKey, command: data.command, requestFingerprint: data.requestFingerprint, response: JSON.stringify(data.response), ...(data.teachingExecutionRef ? { teachingExecutionRef: data.teachingExecutionRef } : {}), createdAt: data.nowUtcMs })
}
async function audit(ctx: MutationCtx, data: { userId: string, learningVoidId: Id<'learningVoids'>, studyPlanRevisionId?: Id<'studyPlanRevisions'>, studySessionId?: Id<'studySessions'>, reasonCode: string, details: Record<string, unknown>, nowUtcMs: number }) {
  await ctx.db.insert('learnPlanAuditEvents', { userId: data.userId, learningVoidId: data.learningVoidId, studyPlanRevisionId: data.studyPlanRevisionId, studySessionId: data.studySessionId, reasonCode: data.reasonCode, details: JSON.stringify(data.details), createdAt: data.nowUtcMs })
}
async function currentBlueprint(ctx: MutationCtx, userId: string, blueprintRevisionId: Id<'learnBlueprintRevisions'>, learningVoidId: Id<'learningVoids'>) {
  const blueprint = await ctx.db.get(blueprintRevisionId)
  if (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoidId || blueprint.status !== 'accepted') throw new Error('Accepted Blueprint revision not found')
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) throw new Error('Learning Void not found')
  return await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
}
async function planForVoid(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>, now: number, teachingExecutionRef?: StoredLearnTeachingExecutionRef) {
  const existing = await ctx.db.query('studyPlans').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(2)
  if (existing.length > 1) throw new Error('Study plan identity is ambiguous')
  return existing[0] ?? { _id: await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, ...(teachingExecutionRef ? { teachingExecutionRef } : {}), createdAt: now }) }
}

async function resolvePlanPreviewRoot(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    now: number
    teachingExecutionRef?: StoredLearnTeachingExecutionRef
    guard?: VersionedTeachingTxGuard
  },
): Promise<{
  unavailable?: true
  studyPlanId?: Id<'studyPlans'>
  revision?: number
  parentRevisionId?: Id<'studyPlanRevisions'>
  progressionChangeReason?: 'blueprint_replacement'
}> {
  const existingPlans = await ctx.db.query('studyPlans')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', params.userId).eq('learningVoidId', params.learningVoid._id))
    .take(2)
  if (existingPlans.length > 1) throw new Error('Study plan identity is ambiguous')
  if (!params.guard) {
    if (existingPlans.some(row => !isLegacyTeachingAllowed([row.teachingExecutionRef]))) {
      throw new Error('Learning Void not found')
    }
  }
  else if (existingPlans.length === 1) {
    const planDecision = params.guard.resolveContinue({
      rawRefs: [existingPlans[0]!.teachingExecutionRef, params.learningVoid.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(existingPlans[0]!),
    })
    if (!planDecision.allowed) return { unavailable: true }
  }
  if (existingPlans.length === 0) {
    const plan = await planForVoid(ctx, params.userId, params.learningVoid._id, params.now, params.teachingExecutionRef)
    const latest = await ctx.db.query('studyPlanRevisions')
      .withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', params.userId).eq('studyPlanId', plan._id))
      .order('desc')
      .first()
    return {
      studyPlanId: plan._id,
      revision: (latest?.revision ?? 0) + 1,
    }
  }
  const existingPlan = existingPlans[0]!
  const latest = await ctx.db.query('studyPlanRevisions')
    .withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', params.userId).eq('studyPlanId', existingPlan._id))
    .order('desc')
    .first()
  if (
    existingPlan.activeRevisionId === undefined
    && (!latest || (latest.status === 'superseded' && latest.blueprintRevisionId !== params.blueprint._id))
  ) {
    return {
      studyPlanId: existingPlan._id,
      revision: (latest?.revision ?? 0) + 1,
      ...(latest ? { parentRevisionId: latest._id, progressionChangeReason: 'blueprint_replacement' as const } : {}),
    }
  }
  throw new Error('Initial plan preview already exists; use editPlanPreview')
}

async function readActiveEarnedObligationsForReflow(
  ctx: MutationCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'> | undefined,
  expectedTeachingExecutionRef?: StoredLearnTeachingExecutionRef,
): Promise<Doc<'learnEarnedObligations'>[]> {
  if (!blueprintRevisionId) return []
  const limit = 64
  const [unmaterialized, materialized] = await Promise.all([
    ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('status', 'earned_unmaterialized'))
      .take(limit + 1),
    ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('status', 'materialized'))
      .take(limit + 1),
  ])
  if (unmaterialized.length > limit || materialized.length > limit) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      guardRevision: learningVoid.replacementGuardRevision ?? null,
      reasonCodes: ['earned_obligation_tracking_overflow'],
    }))
  }
  return [...unmaterialized, ...materialized].filter(row =>
    row.learningVoidId === learningVoid._id
    && matchesExpectedObligationScope(row, learningVoid, expectedTeachingExecutionRef),
  )
}

function mergeObligationRetainedReviews(
  storedInput: StudyPlanSchedulingInput,
  obligations: Doc<'learnEarnedObligations'>[],
): StudyPlanSchedulingInput {
  const byObjective = new Map<string, string>()
  for (const row of storedInput.retainedReviews ?? []) {
    byObjective.set(row.objectiveId, row.independentLocalDate)
  }
  for (const obligation of obligations) {
    if (obligation.obligationKind !== 'retained_check' || !obligation.firstIndependentLocalDate) continue
    const key = String(obligation.objectiveId)
    if (!byObjective.has(key)) {
      byObjective.set(key, obligation.firstIndependentLocalDate)
    }
  }
  if (byObjective.size === (storedInput.retainedReviews?.length ?? 0)) return storedInput
  return {
    ...storedInput,
    retainedReviews: [...byObjective.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([objectiveId, independentLocalDate]) => ({ objectiveId, independentLocalDate })),
  }
}
async function buildSchedulingInput(ctx: MutationCtx, userId: string, blueprint: Doc<'learnBlueprintRevisions'>, input: Omit<StudyPlanSchedulingInput, 'objectives'>): Promise<StudyPlanSchedulingInput> {
  const objectives = await ctx.db.query('learnObjectives').withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id)).take(MAX_OBJECTIVES + 1)
  if (objectives.length === 0 || objectives.length > MAX_OBJECTIVES) throw new Error('Blueprint objectives are outside the bounded plan contract')
  const scheduledObjectives: StudyPlanSchedulingInput['objectives'] = []
  const retainedReviews: StudyPlanSchedulingInput['retainedReviews'] = []
  const phaseELadderActive = HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
    && isPhaseEMasteryLadderEpochRef(blueprint.teachingExecutionRef)
  for (const objective of objectives) {
    const prerequisites = await ctx.db.query('learnObjectivePrerequisites').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id)).take(MAX_OBJECTIVES + 1)
    if (prerequisites.length > MAX_OBJECTIVES) throw new Error('Objective prerequisite set is outside the bounded plan contract')
    // Older/provider-produced maps may predate the scheduler's 15-minute floor.
    // Preserve their reachability while all newly validated maps enforce the floor.
    const estimatedMinutes = Math.max(15, objective.estimatedMinutes ?? input.sessionMinutes)
    if (phaseELadderActive) {
      const ladderState = await getMasteryLadderStateForScope(ctx, userId, blueprint._id, objective._id)
      const ladderRecord = ladderState.record
      scheduledObjectives.push({
        id: String(objective._id),
        order: objective.order,
        estimatedMinutes,
        prerequisiteIds: prerequisites.map(row => String(row.prerequisiteObjectiveId)),
        priority: ladderRecord?.rung === 'needs_review' ? 'prerequisite_remediation' : 'new_learning',
      })
      continue
    }
    const record = (await getScopedMasteryRecord(ctx, userId, blueprint._id, objective._id)).record
    scheduledObjectives.push({ id: String(objective._id), order: objective.order, estimatedMinutes, prerequisiteIds: prerequisites.map(row => String(row.prerequisiteObjectiveId)), priority: record?.schedulingPriority === 'remediation' ? 'prerequisite_remediation' : 'new_learning' })
    if (record?.state === 'independent' && record.firstIndependentPassAt !== undefined) {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(record.firstIndependentPassAt)
      const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(row => row.type === type)?.value
      retainedReviews.push({ objectiveId: String(objective._id), independentLocalDate: `${value('year')}-${value('month')}-${value('day')}` })
    }
  }
  return { ...input, objectives: scheduledObjectives, retainedReviews }
}

async function computeV2PlanDraft(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    schedulingInput: Infer<typeof schedulingInputValidator>
    now: number
    inheritedProgressionChangeReason?: Doc<'studyPlanRevisions'>['progressionChangeReason']
    expectedTeachingExecutionRef?: StoredLearnTeachingExecutionRef
  },
) {
  const derivation = await deriveCalibrationWorkloadForOwner(ctx, params.userId, {
    learningVoid: params.learningVoid,
    blueprint: params.blueprint,
    preferredSessionMinutes: params.schedulingInput.sessionMinutes,
    timezone: params.schedulingInput.timezone,
    asOfUtcMs: params.now,
    expectedTeachingExecutionRef: params.expectedTeachingExecutionRef,
  })
  const v2Input = buildV2SchedulingInputFromDerivation(derivation, params.schedulingInput, params.now)
  const v2Result = scheduleStudyPlanV2(v2Input)
  const workloadProofDigest = computeWorkloadPinsDigest(v2Result.workloadPins)
  const compactObjectiveCount = v2Result.workloadPins.filter(pin => pin.treatment === 'calibration_compact').length
  const hasWorkloadChange = compactObjectiveCount > 0
    || v2Result.workloadPins.some(pin => pin.priority === 'prerequisite_remediation')
    || v2Result.droppedExpiredCompactObjectiveIds.length > 0
  const progressionChangeReason = params.inheritedProgressionChangeReason
    ?? (hasWorkloadChange ? 'calibration_workload_changed' as const : undefined)
  const persistedV2Input = {
    ...v2Input,
    objectives: v2Result.workloadPins,
  }
  return {
    derivation,
    v2Input: persistedV2Input,
    v2Result,
    workloadProofDigest,
    compactObjectiveCount,
    progressionChangeReason,
  }
}

async function validateV2PlanForAcceptance(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    planRevision: Doc<'studyPlanRevisions'>
    currentObjectives: Doc<'learnObjectives'>[]
    now: number
    expectedTeachingExecutionRef?: StoredLearnTeachingExecutionRef
  },
) {
  let rawInput: unknown
  try {
    rawInput = JSON.parse(params.planRevision.inputSnapshot ?? '{}')
  }
  catch {
    throw new Error('Plan preview input is invalid')
  }
  const parsedInput = studyPlanSchedulingInputV2Schema.safeParse(rawInput)
  if (!parsedInput.success) throw new Error('Plan preview input is invalid')
  const pinnedInput = parsedInput.data
  if (
    params.currentObjectives.length === 0
    || params.currentObjectives.length > MAX_OBJECTIVES
    || new Set(pinnedInput.objectives.map(row => row.id)).size !== params.currentObjectives.length
    || params.currentObjectives.some(row => !pinnedInput.objectives.some(pinned => pinned.id === String(row._id)))
  ) {
    throw new Error('Plan preview objective scope conflict')
  }
  const v2Result = parseStoredV2ScheduleResult(params.planRevision.resultSnapshot)
  if (!v2Result || v2Result.status !== 'feasible' || v2Result.placements.length > MAX_SESSIONS) {
    throw new Error('Plan preview result is invalid')
  }
  const materializablePlacements = v2Result.placements.filter(isMaterializableSessionPlacement)
  if (materializablePlacements.length > MAX_SESSIONS) throw new Error('Plan preview result is invalid')
  if (materializablePlacements.some(placement => placement.startUtcMs <= params.now)) {
    throw new Error('Plan preview contains a past placement')
  }
  if (
    params.planRevision.workloadProofDigest !== undefined
    && computeWorkloadPinsDigest(v2Result.workloadPins) !== params.planRevision.workloadProofDigest
  ) {
    throw new ConvexError({
      status: 'blocked',
      code: 'compact_workload_invalid',
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      learningVoidId: params.learningVoid._id,
      studyPlanRevisionId: params.planRevision._id,
      reasonCodes: ['calibration_proof_mismatch'],
    })
  }
  const liveDerivation = await deriveCalibrationWorkloadForOwner(ctx, params.userId, {
    learningVoid: params.learningVoid,
    blueprint: params.blueprint,
    preferredSessionMinutes: pinnedInput.sessionMinutes,
    timezone: pinnedInput.timezone,
    asOfUtcMs: params.now,
    expectedTeachingExecutionRef: params.expectedTeachingExecutionRef,
  })
  const pinByObjectiveId = new Map<string, ObjectiveWorkloadPinV2>()
  for (const pin of v2Result.workloadPins) {
    pinByObjectiveId.set(pin.id, pin)
    const learningPlacements = materializablePlacements
      .filter(p => p.kind === 'learning' && p.objectiveId === pin.id)
      .sort((a, b) => a.startUtcMs - b.startUtcMs)
    const plannedStartUtcMs = learningPlacements[0]?.startUtcMs
    const check = validatePinnedCompactWorkloadAgainstLive(
      pin,
      liveDerivation.byObjectiveId.get(pin.id),
      { asOfUtcMs: params.now, plannedStartUtcMs },
    )
    if (!check.valid) {
      throw new ConvexError({
        status: 'blocked',
        code: 'compact_workload_invalid',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        learningVoidId: params.learningVoid._id,
        studyPlanRevisionId: params.planRevision._id,
        objectiveId: pin.id,
        reasonCodes: check.reasonCodes,
      })
    }
    if (pin.treatment === 'calibration_compact') {
      const totalLearningMinutes = learningPlacements.reduce(
        (sum, placement) => sum + Math.round((placement.endUtcMs - placement.startUtcMs) / 60_000),
        0,
      )
      const expiredPlacement = pin.expiresAtUtcMs !== null
        && learningPlacements.some(placement => placement.startUtcMs >= pin.expiresAtUtcMs!)
      if (
        learningPlacements.length !== 1
        || totalLearningMinutes !== LEARN_V2_CALIBRATION_COMPACT_MINUTES
        || pin.expiresAtUtcMs === null
        || expiredPlacement
      ) {
        throw new ConvexError({
          status: 'blocked',
          code: 'compact_workload_invalid',
          policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          learningVoidId: params.learningVoid._id,
          studyPlanRevisionId: params.planRevision._id,
          objectiveId: pin.id,
          reasonCodes: expiredPlacement ? ['calibration_credit_expired'] : ['compact_workload_not_qualified'],
        })
      }
    }
  }
  return { pinnedInput, v2Result, materializablePlacements, liveDerivation, pinByObjectiveId }
}

async function materializeV2AcceptedSessions(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    planRevision: Doc<'studyPlanRevisions'>
    materializablePlacements: Array<StudyPlacementV2 & { kind: 'learning' | 'review' | 'retained_review' }>
    liveDerivation: BlueprintCalibrationWorkloadDerivation
    pinByObjectiveId: Map<string, ObjectiveWorkloadPinV2>
    now: number
    teachingExecutionRef?: StoredLearnTeachingExecutionRef
  },
) {
  const orderedPlacements = [...params.materializablePlacements].sort(
    (a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id),
  )
  const learningCountByObjective = new Map<string, number>()
  const createdSessions: Array<{
    id: Id<'studySessions'>
    objectiveId: Id<'learnObjectives'>
    revision: number
    scheduledStartAt: number
    workloadBinding: SessionWorkloadQueueBinding
  }> = []

  for (const placement of orderedPlacements) {
    const pin = params.pinByObjectiveId.get(placement.objectiveId)
    if (!pin) throw new Error('Plan preview workload pin is missing')
    const derived = params.liveDerivation.byObjectiveId.get(placement.objectiveId)
    const seqIndex = placement.kind === 'learning' ? (learningCountByObjective.get(placement.objectiveId) ?? 0) : 0
    if (placement.kind === 'learning') {
      learningCountByObjective.set(placement.objectiveId, seqIndex + 1)
    }
    const { sessionFields, workloadBinding } = buildV2MaterializedSessionFields({
      placement,
      pin,
      derived,
      learningSequenceIndex: seqIndex,
    })
    const objectiveId = placement.objectiveId as Id<'learnObjectives'>
    const sessionId = await ctx.db.insert('studySessions', {
      userId: params.userId,
      studyPlanRevisionId: params.planRevision._id,
      primaryObjectiveId: objectiveId,
      placementId: placement.id,
      status: 'planned',
      revision: 1,
      scheduledStartAt: placement.startUtcMs,
      scheduledEndAt: placement.endUtcMs,
      timezone: params.planRevision.timezone,
      offsetMinutes: placement.offsetMinutes,
      placementKind: placement.kind,
      schedulingPriority: placement.priority,
      schedulerVersion: params.planRevision.schedulerVersion,
      ...sessionFields,
      ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
    })
    createdSessions.push({
      id: sessionId,
      objectiveId,
      revision: 1,
      scheduledStartAt: placement.startUtcMs,
      workloadBinding,
    })
  }

  const firstTwo = createdSessions
    .sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a.id).localeCompare(String(b.id)))
    .slice(0, 2)
  await scheduleOrderedSessionContentJobs(ctx, {
    userId: params.userId,
    learningVoidId: params.learningVoid._id,
    blueprintRevisionId: params.blueprint._id,
    studyPlanRevisionId: params.planRevision._id,
    expectedVoidRevision: params.learningVoid.revision + 1,
    expectedBlueprintRecordRevision: params.blueprint.recordRevision,
    now: params.now,
    ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
    sessions: firstTwo.map((session, index) => ({
      id: session.id,
      objectiveId: session.objectiveId,
      revision: session.revision,
      idempotencyKey: `session-content:${params.planRevision._id}:${index}`,
      workloadBinding: session.workloadBinding,
    })),
  })
  return createdSessions.length
}

async function executeV2ReflowPlan(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    plan: Doc<'studyPlanRevisions'>
    planRoot: Doc<'studyPlans'>
    blueprint: Doc<'learnBlueprintRevisions'>
    activeObligations: Doc<'learnEarnedObligations'>[]
    inventory: Doc<'studySessions'>[]
    sessions: Doc<'studySessions'>[]
    now: number
    guardActive: boolean
    expectedGuardRevision: number | undefined
    handoffKeyHash: string | undefined
    handoffRequestDigest: string | undefined
    conversionPatch?: { legacyCarriesConverted?: true, legacyCarryConversion: undefined }
    teachingExecutionRef?: StoredLearnTeachingExecutionRef
    observePilotRouteLoss: boolean
    requestFingerprint: string
    idempotencyKey: string
  },
): Promise<Infer<typeof schedulingReceipt>> {
  const { userId, learningVoid, plan, planRoot, blueprint, activeObligations, inventory, sessions, now, guardActive } = params
  let expectedGuardRevision = params.expectedGuardRevision
  const storedPrefs = readStoredPlanSchedulingPreferences(plan.inputSnapshot)
  if (!storedPrefs) {
    if (params.conversionPatch) await ctx.db.patch(planRoot._id, params.conversionPatch)
    return schedulingUnavailable
  }

  const todayLocalDate = localDateAtTimezone(now, storedPrefs.preferences.timezone)
  const effectiveStartLocalDate = storedPrefs.preferences.startLocalDate >= todayLocalDate
    ? storedPrefs.preferences.startLocalDate
    : todayLocalDate

  const liveDerivation = await deriveCalibrationWorkloadForOwner(ctx, userId, {
    learningVoid,
    blueprint,
    preferredSessionMinutes: storedPrefs.preferences.sessionMinutes,
    timezone: storedPrefs.preferences.timezone,
    asOfUtcMs: now,
    expectedTeachingExecutionRef: params.teachingExecutionRef,
  })

  const rawPriorCompletedCoverage = await readBlueprintCompletedSessionCoverageForOwner(ctx, userId, {
    learningVoid,
    blueprint,
    objectiveIds: liveDerivation.objectives.map(entry => entry.objective._id),
    excludePlanRevisionId: plan._id,
    expectedTeachingExecutionRef: params.teachingExecutionRef,
  })
  const sessionById = new Map(sessions.map(session => [session._id, session]))
  const activeRetainedObjectiveIdSet = new Set<string>()
  for (const obligation of activeObligations) {
    if (
      obligation.obligationKind === 'retained_check'
      && liveDerivation.byObjectiveId.has(String(obligation.objectiveId))
    ) {
      const boundSession = obligation.status === 'materialized' && obligation.studySessionId
        ? sessionById.get(obligation.studySessionId)
        : undefined
      if (boundSession && boundSession.placementKind !== 'retained_review') continue
      activeRetainedObjectiveIdSet.add(String(obligation.objectiveId))
    }
  }
  for (const entry of liveDerivation.objectives) {
    if (entry.earnedRetainedReviewAnchor !== null) {
      activeRetainedObjectiveIdSet.add(String(entry.objective._id))
    }
  }
  const priorCompletedCoverage = {
    ...rawPriorCompletedCoverage,
    completedRetainedObjectiveIds: rawPriorCompletedCoverage.completedRetainedObjectiveIds.filter((objectiveId) => {
      if (activeRetainedObjectiveIdSet.has(objectiveId)) return false
      const derivedObj = liveDerivation.byObjectiveId.get(objectiveId)
      if (derivedObj?.hasRevokingOutcome || derivedObj?.workloadPin.priority === 'prerequisite_remediation') {
        return false
      }
      return true
    }),
  }
  const priorCompletedRetainedSet = new Set(priorCompletedCoverage.completedRetainedObjectiveIds)

  const extraRetainedReviews: Array<{
    objectiveId: string
    independentLocalDate: string
    durationMinutes?: number
    earliestUtcMs?: number
    latestEndUtcMs?: number
  }> = []
  for (const obligation of activeObligations) {
    if (obligation.obligationKind === 'retained_check' && obligation.firstIndependentLocalDate) {
      const boundSession = obligation.status === 'materialized' && obligation.studySessionId
        ? sessionById.get(obligation.studySessionId)
        : undefined
      if (boundSession && boundSession.placementKind !== 'retained_review') continue
      extraRetainedReviews.push({
        objectiveId: String(obligation.objectiveId),
        independentLocalDate: obligation.firstIndependentLocalDate,
        ...(obligation.openAt !== undefined ? { earliestUtcMs: obligation.openAt } : {}),
        ...(obligation.closeAt !== undefined ? { latestEndUtcMs: obligation.closeAt } : {}),
      })
    }
  }
  // Never re-inject settled v2 retainedReviews from stale inputSnapshot; only carry forward
  // legacy v1 retainedReviews when the objective is still active and unsettled.
  if (storedPrefs.version === 'v1') {
    for (const storedRetained of storedPrefs.rawV1?.retainedReviews ?? []) {
      const derivedObj = liveDerivation.byObjectiveId.get(storedRetained.objectiveId)
      const masteryState = derivedObj?.masteryRecord?.state
      if (
        !derivedObj
        || masteryState === 'retained'
        || masteryState === 'needs_review'
        || derivedObj.hasRevokingOutcome
        || priorCompletedRetainedSet.has(storedRetained.objectiveId)
      ) {
        continue
      }
      extraRetainedReviews.push({
        objectiveId: storedRetained.objectiveId,
        independentLocalDate: storedRetained.independentLocalDate,
      })
    }
  }

  const baseV2Input = buildV2SchedulingInputFromDerivation(
    liveDerivation,
    { ...storedPrefs.preferences, startLocalDate: effectiveStartLocalDate },
    now,
    extraRetainedReviews,
  )
  // Carry forward previously contingent objectives so scheduleStudyPlanV2 explicitly reconciles
  // any objective that has since earned an authoritative retained check or mastery supersession.
  const contingentByObj = new Map((baseV2Input.contingentDelayedObligations ?? []).map(row => [row.objectiveId, row]))
  for (const prevContingent of storedPrefs.rawV2?.contingentDelayedObligations ?? []) {
    if (!contingentByObj.has(prevContingent.objectiveId) && liveDerivation.byObjectiveId.has(prevContingent.objectiveId)) {
      contingentByObj.set(prevContingent.objectiveId, prevContingent)
    }
  }
  const v2Input = {
    ...baseV2Input,
    contingentDelayedObligations: [...contingentByObj.values()].sort((a, b) => a.objectiveId.localeCompare(b.objectiveId)),
  }

  const includedSessionIds = new Set(sessions.map(row => row._id))
  const excludedSessions = inventory.filter(row => !includedSessionIds.has(row._id))
  const occupiedIntervals: OccupiedIntervalV2[] = []
  const excludedPlacementIds = new Set<string>()
  for (const excluded of excludedSessions) {
    if (excluded.placementId) excludedPlacementIds.add(excluded.placementId)
    if (excluded.status === 'completed' || excluded.status === 'cancelled' || excluded.status === 'missed') continue
    const endMs = excluded.scheduledEndAt ?? (excluded.scheduledStartAt + (excluded.effectiveDurationMinutes ?? 30) * 60_000)
    if (endMs <= now) continue
    occupiedIntervals.push({
      id: String(excluded._id),
      startUtcMs: excluded.scheduledStartAt,
      endUtcMs: endMs,
    })
  }

  const affectedObjectiveIds = new Set<string>()
  for (const pin of liveDerivation.workloadPins) {
    const prevPin = storedPrefs.previousWorkloadPinsByObjectiveId.get(pin.id)
    if (didObjectiveWorkloadPinChange(prevPin, pin)) {
      affectedObjectiveIds.add(pin.id)
    }
    if (pin.priority === 'prerequisite_remediation') {
      affectedObjectiveIds.add(pin.id)
    }
    if (storedPrefs.version === 'v1' && pin.treatment === 'calibration_compact') {
      affectedObjectiveIds.add(pin.id)
    }
  }
  const validPriorities = new Set<SchedulingPriority>([
    'overdue_retained_review',
    'prerequisite_remediation',
    'due_review',
    'new_learning',
    'optional_enrichment',
  ])
  for (const session of sessions) {
    const endAt = session.scheduledEndAt ?? session.scheduledStartAt
    if (
      session.status === 'missed'
      || session.status === 'needs_reschedule'
      || session.status === 'blocked'
      || session.status === 'generation_failed'
      || (session.status !== 'completed' && session.status !== 'cancelled' && endAt <= now)
    ) {
      affectedObjectiveIds.add(String(session.primaryObjectiveId))
    }
  }

  const rebuild = rebuildStudyPlanObligationsV2({
    version: 'learn-v2.session-reflow-input.v2',
    nowUtcMs: now,
    schedulingInput: v2Input,
    hasUnresolvedProtectedWork: false,
    existingSessions: sessions.map(session => ({
      id: String(session._id),
      objectiveId: String(session.primaryObjectiveId),
      ...(session.placementId ? { placementId: session.placementId } : {}),
      ...(session.placementKind ? { kind: session.placementKind } : {}),
      ...(session.schedulingPriority && validPriorities.has(session.schedulingPriority as SchedulingPriority)
        ? { priority: session.schedulingPriority as SchedulingPriority }
        : {}),
      status: session.status,
      scheduledStartAt: session.scheduledStartAt,
      ...(session.scheduledEndAt !== undefined ? { scheduledEndAt: session.scheduledEndAt } : {}),
      hasOpenAssessment: false,
      hasUnresolvedScoring: false,
    })),
    affectedObjectiveIds: [...affectedObjectiveIds].sort(),
    occupiedIntervals,
    priorCompletedCoverage,
    activeRetainedObjectiveIds: [...activeRetainedObjectiveIdSet].sort(),
  })

  if (rebuild.status === 'deferred') {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      guardRevision: expectedGuardRevision ?? null,
      reasonCodes: rebuild.reasonCodes,
    }))
  }
  if (rebuild.status === 'infeasible') {
    throw new ConvexError({
      status: 'infeasible',
      code: 'plan_reflow_infeasible',
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      learningVoidId: learningVoid._id,
      studyPlanRevisionId: plan._id,
      message: 'No collision-free replacement exists for the rebuilt study plan obligations',
      reasonCodes: rebuild.reasonCodes,
      alternatives: rebuild.alternatives,
      droppedExpiredCompactObjectiveIds: rebuild.droppedExpiredCompactObjectiveIds,
      activePlanPreserved: true,
    })
  }

  const materializablePlacements = rebuild.schedule.placements
    .filter((placement): placement is StudyPlacementV2 & { kind: 'learning' | 'review' | 'retained_review' } =>
      isMaterializableSessionPlacement(placement) && !excludedPlacementIds.has(placement.id))
    .sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))

  if (guardActive && materializablePlacements.length > MAX_SESSIONS) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      guardRevision: expectedGuardRevision ?? null,
      reasonCodes: ['session_inventory_overflow'],
    }))
  }

  const workloadProofDigest = computeWorkloadPinsDigest(rebuild.workloadPins)
  const droppedExpiredSet = new Set(rebuild.schedule.droppedExpiredCompactObjectiveIds)
  const workloadChanged = droppedExpiredSet.size > 0
    || rebuild.workloadPins.some(pin =>
      didObjectiveWorkloadPinChange(storedPrefs.previousWorkloadPinsByObjectiveId.get(pin.id), pin)
      || (storedPrefs.version === 'v1' && (pin.treatment === 'calibration_compact' || pin.priority === 'prerequisite_remediation')))

  if (params.observePilotRouteLoss) {
    await observePilotTodayRouteLoss(ctx, userId)
  }

  const successorId = await ctx.db.insert('studyPlanRevisions', {
    userId,
    studyPlanId: plan.studyPlanId,
    learningVoidId: learningVoid._id,
    revision: plan.revision + 1,
    recordRevision: 1,
    status: 'accepted',
    parentRevisionId: plan._id,
    changeReason: 'future_incomplete_reflow',
    ...(workloadChanged ? { progressionChangeReason: 'calibration_workload_changed' as const } : {}),
    workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    workloadProofDigest,
    ...(expectedGuardRevision !== undefined ? { replacementGuardRevision: expectedGuardRevision } : {}),
    blueprintRevisionId: plan.blueprintRevisionId,
    blueprintRecordRevision: plan.blueprintRecordRevision,
    schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
    timezone: v2Input.timezone,
    inputSnapshot: JSON.stringify({
      ...v2Input,
      objectives: rebuild.workloadPins,
      contingentDelayedObligations: baseV2Input.contingentDelayedObligations,
    }),
    resultSnapshot: JSON.stringify(rebuild),
    feasibility: 'feasible',
    ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
    createdAt: now,
    acceptedAt: now,
    updatedAt: now,
  })

  // Only eligible sessions (missed or future unstarted) may remap into successor shells;
  // expired unstarted shells (status !== 'missed' && endAt <= now) are never remapped.
  const oldByPlacementId = new Map<string, Doc<'studySessions'>>()
  const oldRetainedByObjectiveId = new Map<string, Doc<'studySessions'>>()
  for (const session of sessions) {
    const endAt = session.scheduledEndAt ?? session.scheduledStartAt
    const eligible = session.status === 'missed'
      || (endAt > now && ['planned', 'ready', 'blocked', 'generation_failed', 'needs_reschedule'].includes(session.status))
    if (!eligible) continue
    if (session.placementId && !oldByPlacementId.has(session.placementId)) {
      oldByPlacementId.set(session.placementId, session)
    }
    if (session.placementKind === 'retained_review' && !oldRetainedByObjectiveId.has(String(session.primaryObjectiveId))) {
      oldRetainedByObjectiveId.set(String(session.primaryObjectiveId), session)
    }
  }

  const pinByObjectiveId = new Map(rebuild.workloadPins.map(pin => [pin.id, pin]))
  const retainedUnaffectedSet = new Set(rebuild.retainedUnaffectedSessionIds)
  const learningCountByObjective = new Map<string, number>()
  const generationCandidates: Array<{
    id: Id<'studySessions'>
    objectiveId: Id<'learnObjectives'>
    revision: number
    scheduledStartAt: number
    workloadBinding: SessionWorkloadQueueBinding
  }> = []
  const sessionIdRemap = new Map<Id<'studySessions'>, Id<'studySessions'>>()
  const remappedSessionWindows = new Map<Id<'studySessions'>, { startAt: number, endAt: number }>()
  const newRetainedByObjective = new Map<string, { sessionId: Id<'studySessions'>, startAt: number, endAt: number }>()
  const changedSessionIds: string[] = []
  const preservedSessionIds: string[] = []
  const changedSessionIdSet = new Set<string>()
  const retainedSessionIdSet = new Set<string>()

  for (const placement of materializablePlacements) {
    const pin = pinByObjectiveId.get(placement.objectiveId)
    if (!pin) throw new Error('Reflow workload pin is missing')
    const derived = liveDerivation.byObjectiveId.get(placement.objectiveId)
    const seqIndex = placement.kind === 'learning' ? (learningCountByObjective.get(placement.objectiveId) ?? 0) : 0
    if (placement.kind === 'learning') {
      learningCountByObjective.set(placement.objectiveId, seqIndex + 1)
    }
    const derivedFields = buildV2MaterializedSessionFields({
      placement,
      pin,
      derived,
      learningSequenceIndex: seqIndex,
    })

    const matchingOld = oldByPlacementId.get(placement.id)
      ?? (placement.kind === 'retained_review' ? oldRetainedByObjectiveId.get(placement.objectiveId) : undefined)
    const isRetainedUnaffected = matchingOld !== undefined && retainedUnaffectedSet.has(String(matchingOld._id))
    const prevPin = storedPrefs.previousWorkloadPinsByObjectiveId.get(pin.id)
    const pinChanged = prevPin === undefined || didObjectiveWorkloadPinChange(prevPin, pin)
    const objectiveHasNewV2Override = pinChanged
      || pin.treatment === 'calibration_compact'
      || pin.priority === 'prerequisite_remediation'
      || droppedExpiredSet.has(pin.id)
      || Boolean(derived?.hasRevokingOutcome)
    const preserveStoredProgression = matchingOld !== undefined
      && !objectiveHasNewV2Override
      && hasStoredNonWorkloadProgressionField(matchingOld)

    const preservedBasisAttemptId = preserveStoredProgression
      ? (matchingOld!.basisAttemptId ?? derivedFields.workloadBinding.basisAttemptId)
      : derivedFields.workloadBinding.basisAttemptId
    const candidatePurpose = preserveStoredProgression
      ? (matchingOld!.teachingPurpose ?? derivedFields.workloadBinding.purpose)
      : derivedFields.workloadBinding.purpose
    const canUseRemediationPurpose = candidatePurpose === 'remediation'
      && preservedBasisAttemptId !== null
      && derivedFields.workloadBinding.workloadTreatment !== 'calibration_compact'
    const normalizedPurpose: LearnV2TeachingPurpose = candidatePurpose === 'remediation' && !canUseRemediationPurpose
      ? derivedFields.workloadBinding.purpose
      : candidatePurpose
    const normalizedFollowUpReason: LearnV2FollowUpReason = preserveStoredProgression && normalizedPurpose === candidatePurpose
      ? (matchingOld!.followUpReason ?? derivedFields.workloadBinding.followUpReason)
      : derivedFields.workloadBinding.followUpReason
    const normalizedBasisAttemptId = normalizedPurpose === 'remediation' || preserveStoredProgression
      ? preservedBasisAttemptId
      : derivedFields.workloadBinding.basisAttemptId

    const normalizedWorkloadBinding: SessionWorkloadQueueBinding = {
      ...derivedFields.workloadBinding,
      purpose: normalizedPurpose,
      followUpReason: normalizedFollowUpReason,
      basisAttemptId: normalizedBasisAttemptId,
    }
    const normalizedSessionFields = {
      ...derivedFields.sessionFields,
      teachingPurpose: normalizedWorkloadBinding.purpose,
      followUpReason: normalizedWorkloadBinding.followUpReason,
      ...(normalizedWorkloadBinding.basisAttemptId !== null
        ? { basisAttemptId: normalizedWorkloadBinding.basisAttemptId }
        : {}),
    }

    const retainedBlock = isRetainedUnaffected
      && matchingOld !== undefined
      && LEARN_MEASUREMENT_CAPABILITIES.responses
      && matchingOld.status === 'blocked'
      && matchingOld.assessmentPurpose === 'retained_transfer'
      && !matchingOld.assessmentOpportunityId

    const status = retainedBlock ? 'blocked' as const : 'planned' as const
    const revision = retainedBlock ? matchingOld!.revision : 1
    const auditReasonCode = isRetainedUnaffected
      ? (matchingOld!.status === 'ready'
          ? 'ready_content_regeneration_required'
          : retainedBlock
            ? matchingOld!.auditReasonCode
            : 'preserved_during_reflow')
      : 'future_incomplete_reflow'

    const objectiveId = placement.objectiveId as Id<'learnObjectives'>
    const successorSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: successorId,
      primaryObjectiveId: objectiveId,
      placementId: placement.id,
      status,
      revision,
      scheduledStartAt: placement.startUtcMs,
      scheduledEndAt: placement.endUtcMs,
      timezone: v2Input.timezone,
      offsetMinutes: placement.offsetMinutes,
      placementKind: placement.kind,
      schedulingPriority: placement.priority,
      schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
      auditReasonCode,
      ...(retainedBlock ? { assessmentPurpose: matchingOld!.assessmentPurpose } : {}),
      ...normalizedSessionFields,
      ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
    })

    if (placement.kind === 'retained_review' && !newRetainedByObjective.has(placement.objectiveId)) {
      newRetainedByObjective.set(placement.objectiveId, {
        sessionId: successorSessionId,
        startAt: placement.startUtcMs,
        endAt: placement.endUtcMs,
      })
    }

    if (matchingOld) {
      sessionIdRemap.set(matchingOld._id, successorSessionId)
      remappedSessionWindows.set(successorSessionId, { startAt: placement.startUtcMs, endAt: placement.endUtcMs })
      if (isRetainedUnaffected) {
        preservedSessionIds.push(String(matchingOld._id))
        retainedSessionIdSet.add(String(matchingOld._id))
      }
      else {
        changedSessionIds.push(String(matchingOld._id))
        changedSessionIdSet.add(String(matchingOld._id))
      }
    }

    if (status === 'planned') {
      generationCandidates.push({
        id: successorSessionId,
        objectiveId,
        revision,
        scheduledStartAt: placement.startUtcMs,
        workloadBinding: normalizedWorkloadBinding,
      })
    }
  }

  const carriedStatuses = guardActive
    ? new Set(['planned', 'ready', 'blocked', 'generation_failed', 'needs_reschedule'])
    : new Set(['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', 'needs_reschedule'])

  const retiredSessionIds = new Set<Id<'studySessions'>>()
  for (const session of sessions) {
    const key = String(session._id)
    if (session.status === 'completed' || session.status === 'cancelled') {
      preservedSessionIds.push(key)
      continue
    }
    if (session.status === 'missed') {
      retiredSessionIds.add(session._id)
      if (!changedSessionIdSet.has(key)) {
        changedSessionIds.push(key)
        changedSessionIdSet.add(key)
      }
      await audit(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        studyPlanRevisionId: plan._id,
        studySessionId: session._id,
        reasonCode: 'missed_session_replacement',
        details: { priorStatus: session.status, scheduledStartAt: session.scheduledStartAt },
        nowUtcMs: now,
      })
      continue
    }
    if (!carriedStatuses.has(session.status)) continue
    if (changedSessionIdSet.has(key) && !retainedSessionIdSet.has(key)) {
      await patchLearnSession(ctx, session, { status: 'needs_reschedule', revision: session.revision + 1, auditReasonCode: 'future_incomplete_reflow' })
      retiredSessionIds.add(session._id)
      await audit(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        studyPlanRevisionId: plan._id,
        studySessionId: session._id,
        reasonCode: 'future_incomplete_reflow',
        details: { priorStatus: session.status, scheduledStartAt: session.scheduledStartAt },
        nowUtcMs: now,
      })
    }
    else if (guardActive) {
      await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
      retiredSessionIds.add(session._id)
    }
    else {
      await patchLearnSession(ctx, session, { status: 'needs_reschedule', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
      retiredSessionIds.add(session._id)
    }
  }

  if (guardActive) {
    const supersededSessionIds = new Set(sessions.map(session => session._id))
    await fenceSessionContentGenerationJobs(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: plan.blueprintRevisionId,
      studyPlanRevisionId: plan._id,
      retiredSessionIds,
      reason: 'plan_reflow',
      now,
    })
    const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
    for (const obligation of activeObligations) {
      if (obligation.status === 'earned_unmaterialized' && obligation.obligationKind === 'retained_check') {
        const newRetained = newRetainedByObjective.get(String(obligation.objectiveId))
        if (!newRetained) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: learningVoid._id,
            replacementKind: 'plan_reflow',
            guardRevision: expectedGuardRevision ?? null,
            reasonCodes: ['obligation_remapping_unavailable'],
            blockingReferences: [{
              kind: 'earned_obligation',
              obligationId: obligation._id,
              obligationKind: obligation.obligationKind,
              status: 'earned_unmaterialized',
              blueprintRevisionId: obligation.blueprintRevisionId,
              objectiveId: obligation.objectiveId,
              ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
              ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
            }],
          }))
        }
        assertRemappedObligationWindow({
          learningVoidId: learningVoid._id,
          expectedGuardRevision,
          obligation,
          window: { startAt: newRetained.startAt, endAt: newRetained.endAt },
        })
        const rebound = await materializeEarnedObligation(pilotCtx, {
          userId,
          obligationId: obligation._id,
          studySessionId: newRetained.sessionId,
          now,
        })
        expectedGuardRevision = rebound.guardRevision
        continue
      }
      if (obligation.status !== 'materialized' || !obligation.studySessionId) continue
      const remappedSessionId = sessionIdRemap.get(obligation.studySessionId)
      const supersededBoundSession = sessionById.get(obligation.studySessionId)
      const fallbackRetained = !remappedSessionId
        && obligation.obligationKind === 'retained_check'
        && (!supersededBoundSession || supersededBoundSession.placementKind === 'retained_review')
        ? newRetainedByObjective.get(String(obligation.objectiveId))
        : undefined
      const targetSessionId = remappedSessionId ?? fallbackRetained?.sessionId
      const targetWindow = remappedSessionId
        ? remappedSessionWindows.get(remappedSessionId)
        : fallbackRetained
          ? { startAt: fallbackRetained.startAt, endAt: fallbackRetained.endAt }
          : undefined
      if (!targetSessionId) {
        if (supersededSessionIds.has(obligation.studySessionId)) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: learningVoid._id,
            replacementKind: 'plan_reflow',
            guardRevision: expectedGuardRevision ?? null,
            reasonCodes: ['obligation_remapping_unavailable'],
            blockingReferences: [{
              kind: 'earned_obligation',
              obligationId: obligation._id,
              obligationKind: obligation.obligationKind,
              status: 'materialized',
              blueprintRevisionId: obligation.blueprintRevisionId,
              objectiveId: obligation.objectiveId,
              ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
              ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
            }],
          }))
        }
        continue
      }
      assertRemappedObligationWindow({
        learningVoidId: learningVoid._id,
        expectedGuardRevision,
        obligation,
        window: targetWindow,
      })
      const rebound = await materializeEarnedObligation(pilotCtx, {
        userId,
        obligationId: obligation._id,
        studySessionId: targetSessionId,
        now,
      })
      expectedGuardRevision = rebound.guardRevision
    }
  }

  if (plan.blueprintRevisionId) {
    const ordered = generationCandidates
      .sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a.id).localeCompare(String(b.id)))
      .slice(0, 2)
    await scheduleOrderedSessionContentJobs(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: plan.blueprintRevisionId,
      studyPlanRevisionId: successorId,
      expectedVoidRevision: learningVoid.revision,
      expectedBlueprintRecordRevision: plan.blueprintRecordRevision,
      now,
      ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
      sessions: ordered.map(session => ({
        id: session.id,
        objectiveId: session.objectiveId,
        revision: session.revision,
        idempotencyKey: `session-content:${successorId}:${session.id}`,
        workloadBinding: session.workloadBinding,
      })),
    })
  }

  const nextReflowAuthority = resolveNextReflowAuthority({
    guardActive,
    hasUnopenedCheckShells: sessions.length !== inventory.length,
    planRoot,
    plan,
    successorId,
    learningVoidId: learningVoid._id,
    expectedGuardRevision,
  })
  await ctx.db.patch(plan._id, { status: 'superseded', recordRevision: (plan.recordRevision ?? 0) + 1, updatedAt: now })
  await ctx.db.patch(planRoot._id, {
    activeRevisionId: successorId,
    ...(params.conversionPatch ?? {}),
    reflowAuthority: nextReflowAuthority,
    updatedAt: now,
  })

  if (guardActive) {
    const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
    const handoff = await recordRevisionHandoffReceipt(pilotCtx, {
      userId,
      learningVoidId: learningVoid._id,
      command: 'plan_reflow',
      idempotencyKeyHash: params.handoffKeyHash!,
      requestDigest: params.handoffRequestDigest!,
      expectedGuardRevision: expectedGuardRevision!,
      ...(plan.blueprintRevisionId ? { previousBlueprintRevisionId: plan.blueprintRevisionId, nextBlueprintRevisionId: plan.blueprintRevisionId } : {}),
      previousPlanRevisionId: plan._id,
      nextPlanRevisionId: successorId,
      ...(params.teachingExecutionRef
        ? { teachingEpochPin: params.teachingExecutionRef }
        : learningVoid.teachingExecutionRef
          ? { teachingEpochPin: learningVoid.teachingExecutionRef }
          : {}),
      now,
    })
    if (handoff.status === 'conflict') {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        guardRevision: expectedGuardRevision ?? null,
        reasonCodes: [handoff.code],
      }))
    }
    if (handoff.status === 'committed') {
      await ctx.db.patch(successorId, { replacementGuardRevision: handoff.committedGuardRevision })
    }
  }

  if (params.observePilotRouteLoss) {
    await observePilotTodayRouteLoss(ctx, userId)
  }

  const response = {
    successorPlanRevisionId: successorId,
    changedSessionIds: [...new Set(changedSessionIds)].sort(),
    preservedSessionIds: [...new Set(preservedSessionIds)].sort(),
    recordRevision: 1,
  }
  await audit(ctx, {
    userId,
    learningVoidId: learningVoid._id,
    studyPlanRevisionId: successorId,
    reasonCode: 'future_incomplete_reflow_accepted',
    details: {
      ...response,
      parentRevisionId: plan._id,
      schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
      workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      droppedExpiredCompactCount: rebuild.schedule.droppedExpiredCompactObjectiveIds.length,
      retainedUnaffectedCount: rebuild.retainedUnaffectedSessionIds.length,
    },
    nowUtcMs: now,
  })
  await receipt(ctx, {
    userId,
    learningVoidId: learningVoid._id,
    idempotencyKey: params.idempotencyKey,
    command: 'reflowFutureIncomplete',
    requestFingerprint: params.requestFingerprint,
    response,
    nowUtcMs: now,
    ...(params.teachingExecutionRef ? { teachingExecutionRef: params.teachingExecutionRef } : {}),
  })
  return response
}

export const createPlanPreview = mutation({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), expectedVoidRevision: v.number(), expectedBlueprintRecordRevision: v.number(), idempotencyKey: v.string(), schedulingInput: schedulingInputValidator },
  returns: schedulingReceipt,
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision'); assertPositiveInteger(args.expectedBlueprintRecordRevision, 'Expected Blueprint record revision'); assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx); const requestFingerprint = fingerprint('createPlanPreview', args)
    const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
    if (prior) {
      if (prior.unavailable) throw new Error('Learning Void not found')
      return prior.value
    }
    const learningVoid = await requireLiveVoid(ctx, userId, args.learningVoidId)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Learning Void not found')
    if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision) throw new Error('Learning Void is not ready for plan preview')
    const blueprint = await currentBlueprint(ctx, userId, args.blueprintRevisionId, learningVoid._id)
    if (!isLegacyTeachingAllowed([blueprint.teachingExecutionRef])) throw new Error('Accepted Blueprint revision not found')
    if (blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Blueprint revision conflict')
    const now = Date.now()
    assertSchedulingPreferences(args.schedulingInput)
    const resolvedRoot = await resolvePlanPreviewRoot(ctx, { userId, learningVoid, blueprint, now })
    const studyPlanId = resolvedRoot.studyPlanId!
    const revision = resolvedRoot.revision!
    if (isPhaseDProgressionEnabled('today')) {
      const v2Draft = await computeV2PlanDraft(ctx, {
        userId,
        learningVoid,
        blueprint,
        schedulingInput: args.schedulingInput,
        now,
        inheritedProgressionChangeReason: resolvedRoot.progressionChangeReason,
      })
      const id = await ctx.db.insert('studyPlanRevisions', {
        userId, studyPlanId, learningVoidId: learningVoid._id, revision, recordRevision: 1, status: 'draft',
        ...(resolvedRoot.parentRevisionId ? { parentRevisionId: resolvedRoot.parentRevisionId } : {}),
        ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}),
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        workloadProofDigest: v2Draft.workloadProofDigest,
        ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
        blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
        timezone: v2Draft.v2Input.timezone, inputSnapshot: JSON.stringify(v2Draft.v2Input), resultSnapshot: JSON.stringify(v2Draft.v2Result),
        feasibility: v2Draft.v2Result.status, createdAt: now, updatedAt: now,
      })
      const response = { _id: id, status: 'draft' as const, revision, recordRevision: 1, feasibility: v2Draft.v2Result.status, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, reasonCodes: v2Draft.v2Result.reasonCodes }
      await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: v2Draft.v2Result.status === 'feasible' ? 'preview_feasible' : 'preview_infeasible', details: { schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, compactObjectiveCount: v2Draft.compactObjectiveCount, droppedExpiredCompactCount: v2Draft.v2Result.droppedExpiredCompactObjectiveIds.length, timezone: v2Draft.v2Input.timezone, offsetPolicy: 'placement_pinned', reasonCodes: v2Draft.v2Result.reasonCodes, ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}) }, nowUtcMs: now })
      await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'createPlanPreview', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    const schedulingInput = await buildSchedulingInput(ctx, userId, blueprint, { ...args.schedulingInput, nowUtcMs: now, retainedReviews: [] })
    const result = scheduleStudyPlan(schedulingInput)
    const id = await ctx.db.insert('studyPlanRevisions', {
      userId, studyPlanId, learningVoidId: learningVoid._id, revision, recordRevision: 1, status: 'draft',
      ...(resolvedRoot.parentRevisionId ? { parentRevisionId: resolvedRoot.parentRevisionId } : {}),
      ...(resolvedRoot.progressionChangeReason ? { progressionChangeReason: resolvedRoot.progressionChangeReason } : {}),
      ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
      blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_VERSION,
      timezone: schedulingInput.timezone, inputSnapshot: JSON.stringify(schedulingInput), resultSnapshot: JSON.stringify(result),
      feasibility: result.status, createdAt: now, updatedAt: now,
    })
    const response = { _id: id, status: 'draft' as const, revision, recordRevision: 1, feasibility: result.status, schedulerVersion: LEARN_V2_SCHEDULER_VERSION, reasonCodes: result.reasonCodes }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: result.status === 'feasible' ? 'preview_feasible' : 'preview_infeasible', details: { schedulerVersion: LEARN_V2_SCHEDULER_VERSION, timezone: schedulingInput.timezone, offsetPolicy: 'placement_pinned', reasonCodes: result.reasonCodes, ...(resolvedRoot.progressionChangeReason ? { progressionChangeReason: resolvedRoot.progressionChangeReason } : {}) }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'createPlanPreview', requestFingerprint, response, nowUtcMs: now })
    return response
  },
})

export const editPlanPreview = mutation({
  args: { studyPlanRevisionId: v.id('studyPlanRevisions'), expectedPlanRecordRevision: v.number(), expectedVoidRevision: v.number(), expectedBlueprintRecordRevision: v.number(), changeReason: v.union(v.literal('availability_changed'), v.literal('deadline_changed'), v.literal('session_length_changed')), idempotencyKey: v.string(), schedulingInput: schedulingInputValidator },
  returns: schedulingReceipt,
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision'); assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision'); assertPositiveInteger(args.expectedBlueprintRecordRevision, 'Expected Blueprint record revision'); assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx); const requestFingerprint = fingerprint('editPlanPreview', args)
    const source = await ctx.db.get(args.studyPlanRevisionId); if (!source || source.userId !== userId || !isLegacyTeachingAllowed([source.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
    if (prior) {
      if (prior.unavailable) throw new Error('Study-plan preview not found')
      return prior.value
    }
    const learningVoid = await requireLiveVoid(ctx, userId, source.learningVoidId)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      const studyPlan = await ctx.db.get(source.studyPlanId)
      if (studyPlan && !isLegacyTeachingAllowed([studyPlan.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    }
    if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision || source.status !== 'draft' || source.recordRevision !== args.expectedPlanRecordRevision) throw new Error('Plan preview is not ready for editing')
    const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', userId).eq('studyPlanId', source.studyPlanId)).order('desc').first()
    if (!latest || !isLegacyTeachingAllowed([latest.teachingExecutionRef]) || latest._id !== source._id) throw new Error('Plan preview is not the latest draft')
    if (!source.blueprintRevisionId) throw new Error('Plan preview is missing its Blueprint pin')
    const blueprint = await currentBlueprint(ctx, userId, source.blueprintRevisionId, learningVoid._id)
    if (!isLegacyTeachingAllowed([blueprint.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    if (blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Blueprint revision conflict')
    assertSchedulingPreferences(args.schedulingInput)
    const now = Date.now()
    if (isPhaseDProgressionEnabled('today') || isV2CalibratedPlanRevision(source)) {
      const v2Draft = await computeV2PlanDraft(ctx, {
        userId,
        learningVoid,
        blueprint,
        schedulingInput: args.schedulingInput,
        now,
        inheritedProgressionChangeReason: source.progressionChangeReason,
      })
      await ctx.db.patch(source._id, { status: 'superseded', recordRevision: (source.recordRevision ?? 0) + 1, updatedAt: now })
      const id = await ctx.db.insert('studyPlanRevisions', {
        userId, studyPlanId: source.studyPlanId, learningVoidId: learningVoid._id, revision: source.revision + 1, recordRevision: 1, status: 'draft',
        parentRevisionId: source._id, changeReason: args.changeReason,
        ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}),
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        workloadProofDigest: v2Draft.workloadProofDigest,
        ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
        blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
        timezone: v2Draft.v2Input.timezone, inputSnapshot: JSON.stringify(v2Draft.v2Input), resultSnapshot: JSON.stringify(v2Draft.v2Result),
        feasibility: v2Draft.v2Result.status, createdAt: now, updatedAt: now,
      })
      const response = { _id: id, status: 'draft' as const, revision: source.revision + 1, recordRevision: 1, feasibility: v2Draft.v2Result.status, parentRevisionId: source._id }
      await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: 'preview_edited', details: { parentRevisionId: source._id, changeReason: args.changeReason, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, compactObjectiveCount: v2Draft.compactObjectiveCount }, nowUtcMs: now })
      await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'editPlanPreview', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    const schedulingInput = await buildSchedulingInput(ctx, userId, blueprint, { ...args.schedulingInput, nowUtcMs: now, retainedReviews: [] }); const result = scheduleStudyPlan(schedulingInput)
    await ctx.db.patch(source._id, { status: 'superseded', recordRevision: (source.recordRevision ?? 0) + 1, updatedAt: now })
    const id = await ctx.db.insert('studyPlanRevisions', {
      userId, studyPlanId: source.studyPlanId, learningVoidId: learningVoid._id, revision: source.revision + 1, recordRevision: 1, status: 'draft',
      parentRevisionId: source._id, changeReason: args.changeReason,
      ...(source.progressionChangeReason ? { progressionChangeReason: source.progressionChangeReason } : {}),
      ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
      blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_VERSION,
      timezone: schedulingInput.timezone, inputSnapshot: JSON.stringify(schedulingInput), resultSnapshot: JSON.stringify(result),
      feasibility: result.status, createdAt: now, updatedAt: now,
    })
    const response = { _id: id, status: 'draft' as const, revision: source.revision + 1, recordRevision: 1, feasibility: result.status, parentRevisionId: source._id }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: 'preview_edited', details: { parentRevisionId: source._id, changeReason: args.changeReason, schedulerVersion: LEARN_V2_SCHEDULER_VERSION }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'editPlanPreview', requestFingerprint, response, nowUtcMs: now })
    return response
  },
})

export const acceptPlanPreview = mutation({
  args: { studyPlanRevisionId: v.id('studyPlanRevisions'), expectedVoidRevision: v.number(), expectedPlanRecordRevision: v.number(), idempotencyKey: v.string() },
  returns: schedulingReceipt,
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision'); assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision'); assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx); const requestFingerprint = fingerprint('acceptPlanPreview', args)
    const planRevision = await ctx.db.get(args.studyPlanRevisionId)
    if (!planRevision || planRevision.userId !== userId || !isLegacyTeachingAllowed([planRevision.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
    if (prior) {
      if (prior.unavailable) throw new Error('Study-plan preview not found')
      return prior.value
    }
    const learningVoid = await requireLiveVoid(ctx, userId, planRevision.learningVoidId)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      const studyPlan = await ctx.db.get(planRevision.studyPlanId)
      if (studyPlan && !isLegacyTeachingAllowed([studyPlan.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    }
    if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision || planRevision.status !== 'draft' || planRevision.feasibility !== 'feasible' || planRevision.recordRevision !== args.expectedPlanRecordRevision) throw new Error('Plan preview is not ready for acceptance')
    const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', userId).eq('studyPlanId', planRevision.studyPlanId)).order('desc').first()
    if (!latest || !isLegacyTeachingAllowed([latest.teachingExecutionRef]) || latest._id !== planRevision._id) throw new Error('Plan preview is not the latest plan revision')
    if (!planRevision.blueprintRevisionId) throw new Error('Plan preview is missing its Blueprint pin')
    const blueprint = await currentBlueprint(ctx, userId, planRevision.blueprintRevisionId, learningVoid._id)
    if (!isLegacyTeachingAllowed([blueprint.teachingExecutionRef])) throw new Error('Study-plan preview not found')
    if (blueprint.recordRevision !== planRevision.blueprintRecordRevision) throw new Error('Blueprint revision conflict')
    const currentObjectives = await ctx.db.query('learnObjectives').withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id)).take(MAX_OBJECTIVES + 1)
    const now = Date.now()
    const isV2Plan = isV2CalibratedPlanRevision(planRevision)
    let v2Validated: Awaited<ReturnType<typeof validateV2PlanForAcceptance>> | null = null
    let result: ReturnType<typeof scheduleStudyPlan> | null = null
    if (isV2Plan) {
      v2Validated = await validateV2PlanForAcceptance(ctx, {
        userId,
        learningVoid,
        blueprint,
        planRevision,
        currentObjectives,
        now,
      })
    }
    else {
      const pinnedInput = JSON.parse(planRevision.inputSnapshot ?? '{}') as StudyPlanSchedulingInput
      if (currentObjectives.length === 0 || currentObjectives.length > MAX_OBJECTIVES || new Set(pinnedInput.objectives?.map(row => row.id)).size !== currentObjectives.length || currentObjectives.some(row => !pinnedInput.objectives?.some(pinned => pinned.id === String(row._id)))) throw new Error('Plan preview objective scope conflict')
      result = JSON.parse(planRevision.resultSnapshot ?? '{}') as ReturnType<typeof scheduleStudyPlan>
      if (result.status !== 'feasible' || !Array.isArray(result.placements) || result.placements.length > MAX_SESSIONS) throw new Error('Plan preview result is invalid')
      if (result.placements.some(placement => placement.startUtcMs <= now)) throw new Error('Plan preview contains a past placement')
    }
    let acceptedGuardRevision: number | undefined
    if (isRevisionReplacementGuardActive(learningVoid)) {
      const guardDecision = await assertRevisionReplacementQuiescent(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        activeBlueprintRevisionId: blueprint._id,
        now,
      })
      acceptedGuardRevision = guardDecision.guardRevision
      const studyPlan = await ctx.db.get(planRevision.studyPlanId)
      if (studyPlan?.activeRevisionId && studyPlan.activeRevisionId !== planRevision._id) {
        const previousPlan = await ctx.db.get(studyPlan.activeRevisionId)
        if (previousPlan && previousPlan.userId === userId && previousPlan.learningVoidId === learningVoid._id) {
          const handoffKeyHash = await hashRevisionHandoffIdempotencyKey('plan_reflow', args.idempotencyKey)
          const handoffRequestDigest = await digestRevisionHandoffRequest({
            command: 'plan_reflow',
            learningVoidId: String(learningVoid._id),
            studyPlanRevisionId: String(planRevision._id),
            previousPlanRevisionId: String(previousPlan._id),
            expectedVoidRevision: args.expectedVoidRevision,
            expectedPlanRecordRevision: args.expectedPlanRecordRevision,
          })
          await retireUnstartedPlanAuthority(ctx, {
            userId,
            learningVoidId: learningVoid._id,
            planRevision: previousPlan,
            retirementStatus: 'cancelled',
            reason: 'plan_reflow',
            auditReasonCode: 'plan_superseded',
            now,
          })
          await ctx.db.patch(previousPlan._id, { status: 'superseded', recordRevision: (previousPlan.recordRevision ?? 0) + 1, updatedAt: now })
          const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
          const handoff = await recordRevisionHandoffReceipt(pilotCtx, {
            userId,
            learningVoidId: learningVoid._id,
            command: 'plan_reflow',
            idempotencyKeyHash: handoffKeyHash,
            requestDigest: handoffRequestDigest,
            expectedGuardRevision: guardDecision.guardRevision,
            ...(planRevision.blueprintRevisionId
              ? {
                  previousBlueprintRevisionId: previousPlan.blueprintRevisionId ?? planRevision.blueprintRevisionId,
                  nextBlueprintRevisionId: planRevision.blueprintRevisionId,
                }
              : {}),
            previousPlanRevisionId: previousPlan._id,
            nextPlanRevisionId: planRevision._id,
            ...(learningVoid.teachingExecutionRef ? { teachingEpochPin: learningVoid.teachingExecutionRef } : {}),
            now,
          })
          if (handoff.status === 'conflict') {
            throw new ConvexError(buildRevisionReplacementDeferredDecision({
              learningVoidId: learningVoid._id,
              replacementKind: 'plan_reflow',
              guardRevision: guardDecision.guardRevision,
              reasonCodes: [handoff.code],
            }))
          }
          acceptedGuardRevision = handoff.status === 'committed'
            ? handoff.committedGuardRevision
            : handoff.receipt.committedGuardRevision
        }
      }
    }
    await ctx.db.patch(planRevision._id, {
      status: 'accepted',
      recordRevision: (planRevision.recordRevision ?? 0) + 1,
      ...(acceptedGuardRevision !== undefined ? { replacementGuardRevision: acceptedGuardRevision } : {}),
      acceptedAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(learningVoid._id, { status: 'scheduled', revision: learningVoid.revision + 1, lastIdempotencyKey: args.idempotencyKey, updatedAt: now })
    if (learningVoid.hasTodayAuthorities) await invalidateTodayAuthority(ctx, userId, [planRevision.studyPlanId], now)
    await ctx.db.patch(planRevision.studyPlanId, { activeRevisionId: planRevision._id, reflowAuthority: undefined, hasCarriedApplications: undefined, updatedAt: now })
    let sessionCount: number
    if (v2Validated) {
      await observePilotTodayRouteLoss(ctx, userId)
      sessionCount = await materializeV2AcceptedSessions(ctx, {
        userId,
        learningVoid,
        blueprint,
        planRevision,
        materializablePlacements: v2Validated.materializablePlacements,
        liveDerivation: v2Validated.liveDerivation,
        pinByObjectiveId: v2Validated.pinByObjectiveId,
        now,
      })
    }
    else {
      const initialSessionIds: Id<'studySessions'>[] = []
      for (const placement of result!.placements) initialSessionIds.push(await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: planRevision._id, primaryObjectiveId: placement.objectiveId as Id<'learnObjectives'>, placementId: placement.id, status: 'planned', revision: 1, scheduledStartAt: placement.startUtcMs, scheduledEndAt: placement.endUtcMs, timezone: planRevision.timezone, offsetMinutes: placement.offsetMinutes, placementKind: placement.kind, schedulingPriority: placement.priority, schedulerVersion: planRevision.schedulerVersion }))
      await observePilotTodayRouteLoss(ctx, userId)
      const firstTwo = initialSessionIds.map((id, index) => ({ id, at: result!.placements[index]!.startUtcMs })).sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id))).slice(0, 2)
      const initialSessions: Array<{ id: Id<'studySessions'>, objectiveId: Id<'learnObjectives'>, revision: number, idempotencyKey: string }> = []
      for (const [index, item] of firstTwo.entries()) {
        const session = await ctx.db.get(item.id)
        if (!session) throw new Error('Session shell disappeared')
        initialSessions.push({ id: session._id, objectiveId: session.primaryObjectiveId, revision: session.revision, idempotencyKey: `session-content:${planRevision._id}:${index}` })
      }
      await scheduleOrderedSessionContentJobs(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        studyPlanRevisionId: planRevision._id,
        expectedVoidRevision: learningVoid.revision + 1,
        expectedBlueprintRecordRevision: blueprint.recordRevision,
        now,
        sessions: initialSessions,
      })
      sessionCount = result!.placements.length
    }
    const response = { _id: planRevision._id, status: 'accepted' as const, voidStatus: 'scheduled' as const, sessionCount, recordRevision: (planRevision.recordRevision ?? 0) + 1 }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: planRevision._id, reasonCode: 'preview_accepted', details: { blueprintRevisionId: planRevision.blueprintRevisionId, schedulerVersion: planRevision.schedulerVersion, timezone: planRevision.timezone }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'acceptPlanPreview', requestFingerprint, response, nowUtcMs: now })
    return response
  },
})

async function expireCarriedSession(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>, session: Doc<'studySessions'>, now: number) {
  if (session.userId !== userId || session.status !== 'in_progress' || !isStoredLearnApplication(session)
    || session.scheduledEndAt === undefined || session.scheduledEndAt >= now) return
  const opportunity = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
  if (opportunity?.userId === userId && opportunity.contextPins.kind === 'session' && opportunity.contextPins.studySessionId === session._id
    && opportunity.purpose.kind === 'independent_application' && !opportunity.submissionId && ['ready', 'test_open'].includes(opportunity.phase)) {
    if (hasStoredPilotScope(opportunity)) await writePilotCheckDisposition(ctx, opportunity, 'playable_window_ended', true)
    else await patchOrdinaryLearnCheckClosure(ctx, opportunity, { phase: 'abandoned', reasonCode: 'session_expired', operationalEligibility: 'blocked', revision: opportunity.revision + 1 })
  }
  if (!session.hasCompactState) await promoteLearnSession(ctx, session)
  const status = opportunity?.userId === userId && opportunity.contextPins.kind === 'session'
    && opportunity.contextPins.studySessionId === session._id && opportunity.submissionId ? 'completed' : 'cancelled'
  await observePilotTodayRouteLoss(ctx, userId)
  await patchLearnSession(ctx, session._id, { status, revision: session.revision + 1, carriedPlanRevisionId: undefined, auditReasonCode: 'session_expired' })
  await audit(ctx, { userId, learningVoidId, studyPlanRevisionId: session.studyPlanRevisionId, studySessionId: session._id, reasonCode: 'session_expired',
    details: { priorStatus: session.status, scheduledEndAt: session.scheduledEndAt }, nowUtcMs: now })
}

async function expireStoredTodayAdmissions(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>, now: number) {
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (ledger && ledger.entries.length > MAX_TODAY_ADMISSIONS) throwLearnReadBudgetExceeded()
  const missed: Id<'studySessions'>[] = []
  for (const entry of ledger?.entries ?? []) {
    if (entry.learningVoidId !== learningVoidId || entry.closeAt > now) continue
    const row = await ctx.db.get(entry.opportunityId)
    if (row?.userId !== userId || row.learningVoidId !== learningVoidId || row.assignmentId !== entry.assignmentId
      || row.todayAdmission !== 'open' || row.closeAt !== entry.closeAt || row.contextPins.kind !== 'session'
      || row.contextPins.studySessionId !== entry.studySessionId) continue
    if (await finalizeExpiredTodayAdmission(ctx, userId, row)) missed.push(entry.studySessionId)
  }
  return missed
}

const bulkExpiryOperation = {
  args: { learningVoidId: v.id('learningVoids'), idempotencyKey: v.string() },
  handler: async (ctx: MutationCtx, args: { learningVoidId: Id<'learningVoids'>, idempotencyKey: string }, bounded: boolean): Promise<Infer<typeof schedulingReceipt>> => {
    assertIdempotencyKey(args.idempotencyKey)
    const now = Date.now()
    const userId = await requireLearnV2MutationAccess(ctx); const requestFingerprint = fingerprint('markExpiredSessionsMissed', args)
    await assertUnloadedPilotRoots(ctx, userId, [{ table: 'learningVoids', id: args.learningVoidId }])
    const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
    if (prior) {
      if (prior.unavailable) throw new Error('Learning Void not found')
      return prior.value
    }
    let learningVoid: Doc<'learningVoids'>
    let folder: Doc<'folders'> | null
    try {
      ({ row: learningVoid, folder } = await readOwnedVoidScope(ctx, userId, args.learningVoidId))
    } catch (error) {
      if (error instanceof Error && error.message === 'Learning Void not found')
        await assertPilotGenerationAllowed(ctx, [{ table: 'learningVoids', id: args.learningVoidId }], userId)
      throw error
    }
    assertStoredOrdinaryScope(learningVoid)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Learning Void not found')
    if (!folder && !learningVoid.hasTodayAuthorities) throw new Error('Learning Void folder not found')
    if (!bounded && (learningVoid.hasTodayAuthorities || learningVoid.hasWorkPlanPins)) {
      try { return await ctx.runMutation(internal.learnV2Plans.markExpiredWithinBudget, args) }
      catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        return schedulingUnavailable
      }
    }
    if (!folder) {
      const response = { missedSessionIds: await expireStoredTodayAdmissions(ctx, userId, learningVoid._id, now) }
      await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markExpiredSessionsMissed', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    const plans = await ctx.db.query('studyPlans').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id)).take(2)
    const activeRevisionId = plans.length === 1 ? plans[0]!.activeRevisionId : undefined
    if (!activeRevisionId || !isLegacyTeachingAllowed([plans[0]!.teachingExecutionRef])) throw new Error('Current active Study Plan revision not found')
    const missedSessionIds: Id<'studySessions'>[] = []
    const revision = await ctx.db.get(activeRevisionId)
    if (!revision || revision.userId !== userId || revision.studyPlanId !== plans[0]!._id || !isLegacyTeachingAllowed([revision.teachingExecutionRef])) throw new Error('Current active Study Plan revision not found')
    const hasPins = learningVoid.hasWorkPlanPins === true || plans[0]!.hasWorkPlanPins === true
    if (!bounded && (hasPins || plans[0]!.hasCarriedApplications)) {
      try { return await ctx.runMutation(internal.learnV2Plans.markExpiredWithinBudget, args) }
      catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        return schedulingUnavailable
      }
    }
    const pinnedSessions = new Set<Id<'studySessions'>>()
    const expiryGuardActive = isRevisionReplacementGuardActive(learningVoid)
    if (hasPins) for await (const pin of activeLearnVoidPlanPins(ctx, userId, learningVoid._id)) {
      if (pin.studySessionId) pinnedSessions.add(pin.studySessionId)
      let pinnedSession: Doc<'studySessions'> | null = null
      let pinnedOpportunity: Doc<'learnAssessmentOpportunities'> | null = null
      if (expiryGuardActive && !pin.fixed) {
        pinnedSession = pin.studySessionId ? await getLearnSession(ctx, pin.studySessionId) : null
        pinnedOpportunity = pin.assessmentOpportunityId ? await ctx.db.get(pin.assessmentOpportunityId) : null
        if (inspectProtectedNonFixedPinWork({ pin, session: pinnedSession, opportunity: pinnedOpportunity }).blocked) {
          continue
        }
      }
      if (await finalizePinnedPlanWork(ctx, pin, now, {
        ...(pinnedSession ? { session: pinnedSession } : {}),
        ...(pinnedOpportunity ? { assessment: pinnedOpportunity } : {}),
      }) === 'missed' && pin.studySessionId) missedSessionIds.push(pin.studySessionId)
    }
    const currentSessions = await readLearnOrdinaryPlanSessions(ctx, userId, revision._id, MAX_SESSIONS)
    if (currentSessions.length > MAX_SESSIONS) throw new Error('Study plan session count is outside the bounded contract')
    const lineage = LEARN_MEASUREMENT_CAPABILITIES.responses || plans[0]!.hasCarriedApplications ? await readLearnPlanLineage(ctx, plans[0]!, revision) : null
    const legacy = legacyLearnSessionReads(ctx)
    const carries = lineage ? await readLearnExpiringCarries(ctx, userId, lineage, now, legacy, pinnedSessions) : { sessions: [], complete: true }
    const fixed = lineage ? await readLearnFixedPlanChecks(ctx, userId, lineage, legacy) : { checks: [], complete: true }
    if (!carries.complete || !fixed.complete) {
      if (lineage) {
        await promoteReadLearnLegacySessions(ctx, userId, lineage.revisions)
        if (lineage.legacyParentRevisionId) await checkpointLearnPlanLineage(ctx, plans[0]!, lineage)
      }
      return schedulingUnavailable
    }
    const carriedIds = new Set(carries.sessions.map(row => row._id))
    const sessions = [...new Map([...currentSessions, ...fixed.checks, ...carries.sessions].map(row => [row._id, row])).values()]
    for (const session of sessions) {
      if (pinnedSessions.has(session._id) || !isLegacyTeachingAllowed([session.teachingExecutionRef])) continue
      if (carriedIds.has(session._id)) {
        if (!isRevisionReplacementGuardActive(learningVoid)) {
          await expireCarriedSession(ctx, userId, learningVoid._id, session, now)
        }
        continue
      }
      if (shouldResolveFixedExpiry(session)
        && ['planned', 'ready', 'in_progress'].includes(session.status) && now >= (session.scheduledEndAt ?? session.scheduledStartAt)) {
        const opportunity = await ctx.db.get(session.assessmentOpportunityId!)
        if (opportunity && opportunity.userId !== userId || hasStoredPilotScope(opportunity)) continue
        const work = await resolveStoredMeasurementWork(ctx, { userId, session, assessment: opportunity })
        if (work?.fixed) {
          if (work.assessment.todayAdmission === 'open' && learningVoid.hasTodayAuthorities) continue
          if (await finalizeExpiredPinnedCheck(ctx, userId, work.assessment, false, work) === 'missed') missedSessionIds.push(session._id)
          continue
        }
        if (session.assessmentPurpose === 'measurement_cold') continue
        const measurement = opportunity && (LEARN_MEASUREMENT_CAPABILITIES.responses || opportunity.todayAdmission !== undefined) ? opportunity : null
        const assignment = measurement?.assignmentId ? await ctx.db.get(measurement.assignmentId) : null
        if (measurement?.assignmentId && assignment?.userId !== userId) continue
        if (measurement && await usesTodayAdmissionClose(ctx, measurement, assignment)) {
          if (measurement.todayAdmission !== 'open' || !learningVoid.hasTodayAuthorities) {
            if (await finalizeExpiredTodayAdmission(ctx, userId, measurement)) missedSessionIds.push(session._id)
          }
          continue
        }
        if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
          const terminal = opportunity && !opportunity.submissionId && await finalizeLearnDelayedCheckSession(ctx, userId, opportunity, session)
          if (terminal === 'missed') {
            missedSessionIds.push(session._id)
            await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: revision._id, studySessionId: session._id, reasonCode: 'session_expired', details: { priorStatus: session.status, scheduledEndAt: session.scheduledEndAt ?? session.scheduledStartAt }, nowUtcMs: now })
          }
          if (terminal || isDedicatedLearnCheck(session)) continue
        }
      }
      if ((session.status === 'planned' || session.status === 'ready') && (session.scheduledEndAt ?? session.scheduledStartAt) < now) {
        if (!missedSessionIds.length) await observePilotTodayRouteLoss(ctx, userId)
        await patchLearnSession(ctx, session, { status: 'missed', revision: session.revision + 1, missedAt: now, auditReasonCode: 'session_expired' }); missedSessionIds.push(session._id)
        await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: revision._id, studySessionId: session._id, reasonCode: 'session_expired', details: { priorStatus: session.status, scheduledEndAt: session.scheduledEndAt ?? session.scheduledStartAt }, nowUtcMs: now })
      }
    }
    if (learningVoid.hasTodayAuthorities) missedSessionIds.push(...await expireStoredTodayAdmissions(ctx, userId, learningVoid._id, now))
    const response = { missedSessionIds }
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markExpiredSessionsMissed', requestFingerprint, response, nowUtcMs: now })
    return response
  },
}
const bulkExpiry = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Plans:markExpiredWithinBudget'), args), {
  args: bulkExpiryOperation.args, handler: (ctx, args) => bulkExpiryOperation.handler(ctx, args, true),
}, schedulingUnavailable, undefined, { allowWhileResponsesOff: true })
export const markExpiredWithinBudget = pilotInternalMutation({ ...bulkExpiry.internal, returns: schedulingReceipt })
export const markExpiredSessionsMissed = mutation({
  args: bulkExpiryOperation.args, returns: schedulingReceipt,
  handler: (ctx, args): Promise<Infer<typeof schedulingReceipt>> => LEARN_MEASUREMENT_CAPABILITIES.responses
    ? bulkExpiry.public.handler(ctx, args) : bulkExpiryOperation.handler(ctx, args, false),
})

async function endedStudySession(ctx: MutationCtx, session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, now: number) {
  if (!session.workPlanPinId || session.assessmentOpportunityId || session.status !== 'in_progress' || !session.startedSessionContentId
    || session.scheduledEndAt === undefined || session.scheduledEndAt >= now
    || !await readLearnSessionPlanPin(ctx, session, plan, undefined, true)) return false
  const content = await ctx.db.get(session.startedSessionContentId)
  if (content?.userId !== session.userId || content.studyPlanRevisionId !== plan._id || content.studySessionId !== session._id
    || content.revision !== session.startedSessionContentRevision) return false
  const activities = await ctx.db.query('learningThreadActivities').withIndex('by_userId_and_sessionContentId_and_updatedAt', q =>
    q.eq('userId', session.userId).eq('sessionContentId', content._id)).take(9)
  if (activities.length > 8) return false
  for (const activity of activities) {
    const thread = await ctx.db.get(activity.threadId)
    if (thread?.userId === session.userId && thread.learningVoidId === plan.learningVoidId && thread.authorityKind === 'v2_mission'
      && thread.currentActivityId === activity._id && thread.lifecycle === 'ended') return true
  }
  return false
}

function shouldResolveFixedExpiry(session: Doc<'studySessions'>) {
  return isStoredDedicatedLearnCheck(session) && (LEARN_MEASUREMENT_CAPABILITIES.responses || session.hasCompactState
    || session.workPlanPinId !== undefined || session.status === 'in_progress' || session.assessmentPurpose === 'measurement_cold')
}

const sessionExpiryOperation = {
  args: { studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx: MutationCtx, args: { studySessionId: Id<'studySessions'>, expectedSessionRevision: number, idempotencyKey: string }, bounded: boolean): Promise<Infer<typeof schedulingReceipt>> => {
    assertPositiveInteger(args.expectedSessionRevision, 'Expected Study Session revision'); assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx); const requestFingerprint = fingerprint('markStudySessionMissed', args)
    const session = await getLearnSession(ctx, args.studySessionId)
    if (session?.userId === userId) assertStoredOrdinaryScope(session)
    if (!session || session.userId !== userId) {
      await assertPilotGenerationAllowed(ctx, [{ table: 'studySessions', id: args.studySessionId }], userId)
      throw new Error('Study Session not found')
    }
    if (!isLegacyTeachingAllowed([session.teachingExecutionRef])) throw new Error('Study Session not found')
    const storedFixed = (LEARN_MEASUREMENT_CAPABILITIES.responses || session.hasCompactState) && isStoredDedicatedLearnCheck(session)
    const addressedCheck = shouldResolveFixedExpiry(session)
    if (addressedCheck && !bounded) {
      try { return await ctx.runMutation(internal.learnV2Plans.markSessionMissedWithinBudget, args) }
      catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        return schedulingUnavailable
      }
    }
    const opportunity = addressedCheck ? await ctx.db.get(session.assessmentOpportunityId!) : null
    const work = await resolveStoredMeasurementWork(ctx, { userId, session, assessment: opportunity })
    if (work?.fixed) {
      const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
      if (prior) {
        if (prior.unavailable) throw new Error('Study Session not found')
        return prior.value
      }
      if (session.revision !== args.expectedSessionRevision) throw new Error('Study Session revision conflict')
      const now = Date.now()
      if (now < work.assessment.closeAt) throw new Error('Future Study Session cannot be marked missed')
      const outcome = await finalizeExpiredPinnedCheck(ctx, userId, work.assessment, false, work)
      const response = outcome === 'missed' ? { _id: session._id, status: 'missed' as const, revision: session.revision } : schedulingUnavailable
      await receipt(ctx, { userId, learningVoidId: work.assessment.learningVoidId, idempotencyKey: args.idempotencyKey, command: 'markStudySessionMissed', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    if (addressedCheck && (opportunity?.todayAdmission !== undefined || session.assessmentPurpose === 'measurement_cold')) return schedulingUnavailable
    const plan = await ctx.db.get(session.studyPlanRevisionId); if (!plan || plan.userId !== userId || !isLegacyTeachingAllowed([plan.teachingExecutionRef])) throw new Error('Study-plan revision not found')
    const fixed = storedFixed && LEARN_MEASUREMENT_CAPABILITIES.responses
    const legacy = !LEARN_MEASUREMENT_CAPABILITIES.responses && !fixed
    if (!legacy) {
      const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
      if (prior) {
        if (prior.unavailable) throw new Error('Study Session not found')
        return prior.value
      }
    }
    const planRoot = await ctx.db.get(plan.studyPlanId)
    if (!planRoot || planRoot.userId !== userId || !isLegacyTeachingAllowed([planRoot.teachingExecutionRef])) throw new Error('Study-plan revision is not current')
    const now = Date.now()
    const pinnedAssessment = opportunity ?? (planRoot.hasWorkPlanPins && session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null)
    const pin = pinnedAssessment?.userId === userId
      ? await readLearnAssessmentPlanPin(ctx, pinnedAssessment, plan, true)
      : session.workPlanPinId ? await readLearnSessionPlanPin(ctx, session, plan, undefined, true) : null
    if (pin?.studySessionId === session._id && (pin.assessmentOpportunityId || pin.releasedAt === undefined)) {
      if (!bounded) {
        try { return await ctx.runMutation(internal.learnV2Plans.markSessionMissedWithinBudget, args) }
        catch (error) {
          if (!isLearnReadIncomplete(error)) throw error
          return schedulingUnavailable
        }
      }
      const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
      if (prior) {
        if (prior.unavailable) throw new Error('Study Session not found')
        return prior.value
      }
      if (session.revision !== args.expectedSessionRevision) throw new Error('Study Session revision conflict')
      if (pinnedAssessment ? now < pinnedAssessment.closeAt : now <= (session.scheduledEndAt ?? session.scheduledStartAt))
        throw new Error('Future Study Session cannot be marked missed')
      const pinLearningVoid = await ctx.db.get(pin.learningVoidId)
      if (pinLearningVoid && pinLearningVoid.userId === userId && isRevisionReplacementGuardActive(pinLearningVoid)) {
        const pinOpportunity = pinnedAssessment ?? (pin.assessmentOpportunityId ? await ctx.db.get(pin.assessmentOpportunityId) : null)
        const protection = inspectProtectedNonFixedPinWork({ pin, session, opportunity: pinOpportunity })
        if (protection.blocked) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: pinLearningVoid._id,
            replacementKind: 'plan_reflow',
            guardRevision: pinLearningVoid.replacementGuardRevision ?? null,
            reasonCodes: protection.reasonCodes,
            blockingReferences: protection.blockingReferences,
          }))
        }
      }
      const expired = await finalizePinnedPlanWork(ctx, pin, now, { session, assessment: pinnedAssessment ?? undefined })
      if (!expired) return schedulingUnavailable
      const response = expired === 'missed' ? { _id: session._id, status: 'missed' as const, revision: session.revision } : schedulingUnavailable
      await receipt(ctx, { userId, learningVoidId: pin.learningVoidId, idempotencyKey: args.idempotencyKey, command: 'markStudySessionMissed', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    const inactivePlan = planRoot.activeRevisionId !== plan._id
    const ended = await endedStudySession(ctx, session, plan, now)
    const carried = (LEARN_MEASUREMENT_CAPABILITIES.responses || planRoot.hasCarriedApplications) && inactivePlan && isStoredLearnApplication(session)
      && session.status === 'in_progress' && session.carriedPlanRevisionId === planRoot.activeRevisionId
    if (carried) {
      const head = planRoot.activeRevisionId && await ctx.db.get(planRoot.activeRevisionId)
      const lineage = head && await readLearnPlanLineage(ctx, planRoot, head)
      if (!lineage || !await readLearnStartedSessionBinding(ctx, userId, session, lineage, plan)) return schedulingUnavailable
    }
    if (inactivePlan && !carried && !ended && !(fixed && (opportunity && await readLearnSessionPlanPin(ctx, session, plan)
      || await hasLearnReflowPlanAuthority(ctx, userId, plan)))) throw new Error('Study-plan revision is not current')
    if (legacy) {
      const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
      if (prior) {
        if (prior.unavailable) throw new Error('Study Session not found')
        return prior.value
      }
    }
    const learningVoid = await requireLiveVoid(ctx, userId, plan.learningVoidId)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Learning Void not found')
    const assignment = fixed && opportunity?.userId === userId && opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
    const unavailable = async () => {
      const response = { status: 'unavailable' as const, reasonCode: 'evidence_unavailable' as const }
      await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markStudySessionMissed', requestFingerprint, response, nowUtcMs: now })
      return response
    }
    if (fixed && opportunity && (opportunity.userId !== userId || opportunity.assignmentId && assignment?.userId !== userId)) return await unavailable()
    const todayAdmission = fixed && opportunity && await usesTodayAdmissionClose(ctx, opportunity, assignment) ? opportunity : null
    if (session.revision !== args.expectedSessionRevision || (!['planned', 'ready'].includes(session.status)
      && !(todayAdmission && session.status === 'in_progress') && !carried && !ended)) throw new Error('Study Session revision conflict')
    if (todayAdmission ? now < todayAdmission.closeAt : (session.scheduledEndAt ?? session.scheduledStartAt) >= now)
      throw new Error('Future Study Session cannot be marked missed')
    if (carried) {
      if (isRevisionReplacementGuardActive(learningVoid)) {
        throw new ConvexError(buildRevisionReplacementDeferredDecision({
          learningVoidId: learningVoid._id,
          replacementKind: 'plan_reflow',
          guardRevision: learningVoid.replacementGuardRevision ?? null,
          reasonCodes: ['active_in_progress_session'],
          blockingReferences: [{
            kind: 'live_session',
            studySessionId: session._id,
            studyPlanRevisionId: session.studyPlanRevisionId,
            status: session.status,
          }],
        }))
      }
      await expireCarriedSession(ctx, userId, learningVoid._id, session, now)
      return await unavailable()
    }
    let revision = session.revision + 1
    if (fixed) {
      if (hasStoredPilotScope(opportunity)) throw new Error('Fixed check window is unavailable')
      if (todayAdmission) {
        if (!await finalizeExpiredTodayAdmission(ctx, userId, todayAdmission)) return await unavailable()
      } else if (!opportunity || await finalizeLearnDelayedCheckSession(ctx, userId, opportunity, session) !== 'missed') throw new Error('Fixed check window is unavailable')
      revision = session.revision
    } else {
      await observePilotTodayRouteLoss(ctx, userId)
      await patchLearnSession(ctx, session, { status: 'missed', revision, missedAt: now, auditReasonCode: 'session_expired' })
    }
    const response = { _id: session._id, status: 'missed' as const, revision }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: plan._id, studySessionId: session._id, reasonCode: 'session_expired', details: { scheduledEndAt: session.scheduledEndAt ?? session.scheduledStartAt }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markStudySessionMissed', requestFingerprint, response, nowUtcMs: now })
    return response
  },
}
const sessionExpiry = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Plans:markSessionMissedWithinBudget'), args), {
  args: sessionExpiryOperation.args, handler: (ctx, args) => sessionExpiryOperation.handler(ctx, args, true),
}, schedulingUnavailable, undefined, { allowWhileResponsesOff: true })
export const markSessionMissedWithinBudget = pilotInternalMutation({ ...sessionExpiry.internal, returns: schedulingReceipt })
export const markStudySessionMissed = mutation({
  args: sessionExpiryOperation.args, returns: schedulingReceipt,
  handler: (ctx, args): Promise<Infer<typeof schedulingReceipt>> => LEARN_MEASUREMENT_CAPABILITIES.responses
    ? sessionExpiry.public.handler(ctx, args) : sessionExpiryOperation.handler(ctx, args, false),
})

const reflow = {
  args: { studyPlanRevisionId: v.id('studyPlanRevisions'), expectedPlanRecordRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx: MutationCtx, args: { studyPlanRevisionId: Id<'studyPlanRevisions'>, expectedPlanRecordRevision: number, idempotencyKey: string }): Promise<Infer<typeof schedulingReceipt>> => {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) ctx = learnReadContext(ctx)
    assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision'); assertIdempotencyKey(args.idempotencyKey)
    const now = Date.now()
    let hasStoredCanvasEntitlement = false
    const userId = await requireLearnV2MutationAccess(ctx, owner => { hasStoredCanvasEntitlement = owner?.learnAdaptiveExperienceEntitlement !== undefined })
    const requestFingerprint = fingerprint('reflowFutureIncomplete', args)
    ctx = measurementReadContext(ctx, userId)
    const plan = await ctx.db.get(args.studyPlanRevisionId)
    if (plan?.userId === userId) assertStoredOrdinaryScope(plan)
    if (!plan || plan.userId !== userId) {
      await assertPilotGenerationAllowed(ctx, [{ table: 'studyPlanRevisions', id: args.studyPlanRevisionId }], userId)
      throw new Error('Study-plan revision not found')
    }
    if (!isLegacyTeachingAllowed([plan.teachingExecutionRef])) throw new Error('Study-plan revision not found')
    const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint)
    if (prior) {
      if (prior.unavailable) throw new Error('Study-plan revision not found')
      return prior.value
    }
    const learningVoid = await requireLiveVoid(ctx, userId, plan.learningVoidId)
    if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) throw new Error('Learning Void not found')
    const guardActive = isRevisionReplacementGuardActive(learningVoid)
    let handoffKeyHash: string | undefined
    let handoffRequestDigest: string | undefined
    if (guardActive) {
      handoffKeyHash = await hashRevisionHandoffIdempotencyKey('plan_reflow', args.idempotencyKey)
      handoffRequestDigest = await digestRevisionHandoffRequest({
        command: 'plan_reflow',
        learningVoidId: String(learningVoid._id),
        studyPlanRevisionId: String(plan._id),
        expectedPlanRecordRevision: args.expectedPlanRecordRevision,
      })
      const handoffReplay = await readRevisionHandoffReceipt(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        command: 'plan_reflow',
        idempotencyKeyHash: handoffKeyHash,
        requestDigest: handoffRequestDigest,
      })
      if (handoffReplay.status === 'conflict') {
        throw new Error('Idempotency key was already used for a different request')
      }
      if (handoffReplay.status === 'replay') {
        if (!isLegacyTeachingAllowed([handoffReplay.receipt.teachingEpochPin])) throw new Error('Study-plan revision not found')
        return {
          ...(handoffReplay.receipt.nextPlanRevisionId ? { successorPlanRevisionId: handoffReplay.receipt.nextPlanRevisionId } : {}),
          changedSessionIds: [],
          preservedSessionIds: [],
          recordRevision: 1,
        }
      }
    }
    if (plan.recordRevision !== args.expectedPlanRecordRevision || !['accepted', 'active'].includes(plan.status)) throw new Error('Study-plan revision conflict')
    const planRoot = await ctx.db.get(plan.studyPlanId)
    if (!planRoot || planRoot.userId !== userId || planRoot.learningVoidId !== learningVoid._id
      || planRoot.activeRevisionId !== plan._id || !isLegacyTeachingAllowed([planRoot.teachingExecutionRef])) throw new Error('Study-plan revision is not current')
    const hasPins = learningVoid.hasWorkPlanPins === true || planRoot.hasWorkPlanPins === true
    const resumingConversion = !planRoot.legacyCarriesConverted && planRoot.legacyCarryConversion?.headRevisionId === plan._id
    if (learningVoid.status === 'archived' && (guardActive || LEARN_MEASUREMENT_CAPABILITIES.responses || hasPins || learningVoid.hasTodayAuthorities))
      throw new Error('Learning Void is archived')
    let expectedGuardRevision: number | undefined
    let activeObligations: Doc<'learnEarnedObligations'>[] = []
    if (guardActive) {
      const guardDecision = await assertRevisionReplacementQuiescent(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        activeBlueprintRevisionId: plan.blueprintRevisionId,
        now,
      })
      expectedGuardRevision = guardDecision.guardRevision
      activeObligations = await readActiveEarnedObligationsForReflow(ctx, userId, learningVoid, plan.blueprintRevisionId)
    }
    if (!guardActive && !resumingConversion && await hasStoredMeasurementPlanPin(learnReadContext(ctx), userId, learningVoid, planRoot)) return reflowDeferred
    if (!guardActive && learningVoid.hasTodayAuthorities) {
      const ledger = await readTodayAdmissionLedger(learnReadContext(ctx), userId)
      if (ledger?.entries.some(entry => entry.learningVoidId === learningVoid._id)) return reflowDeferred
    }
    const useV2Reflow = (isPhaseDProgressionEnabled('today') || isV2CalibratedPlanRevision(plan))
      && plan.blueprintRevisionId !== undefined
    const storedInput = useV2Reflow ? null : readReflowSchedulingSnapshot(plan.inputSnapshot)
    const storedV2Prefs = useV2Reflow ? readStoredPlanSchedulingPreferences(plan.inputSnapshot) : null
    const measurementPlan = hasPins || planRoot.hasCanvasContinuations === true || planRoot.hasCarriedApplications === true
    const readInventory = async () => {
      if (measurementPlan) ctx = learnReadContext(ctx)
      await requireLearnActiveWorkPlan(ctx, userId, plan)
      const sessions = await readLearnOrdinaryPlanSessions(ctx, userId, plan._id, MAX_SESSIONS, measurementPlan)
      if (sessions.length > MAX_SESSIONS) throw new Error('Study plan session count is outside the bounded contract')
      return sessions
    }
    let inventory: Doc<'studySessions'>[] | undefined
    let conversionPatch: { legacyCarriesConverted?: true, legacyCarryConversion: undefined } | undefined
    if (!guardActive && !planRoot.legacyCarriesConverted && (LEARN_MEASUREMENT_CAPABILITIES.responses
      || shouldConvertLegacyCarries(planRoot, plan, hasStoredCanvasEntitlement)
      || (storedInput || storedV2Prefs) && mayHaveLegacyWork(plan, inventory = await readInventory()))) {
      const conversion = await convertLegacyCarries(ctx, planRoot, plan, now)
      if (conversion === 'incomplete') return schedulingUnavailable
      if (conversion.verified) conversionPatch = { legacyCarriesConverted: true, legacyCarryConversion: undefined }
      else if (resumingConversion) conversionPatch = { legacyCarryConversion: undefined }
      if (conversion.pinned || resumingConversion && await hasStoredMeasurementPlanPin(learnReadContext(ctx), userId, learningVoid, planRoot)) {
        if (conversionPatch) await ctx.db.patch(planRoot._id, conversionPatch)
        return reflowDeferred
      }
    }
    if (!storedInput && !storedV2Prefs) {
      if (conversionPatch) await ctx.db.patch(planRoot._id, conversionPatch)
      return schedulingUnavailable
    }
    inventory ??= await readInventory()
    if (inventory.some(session => !isLegacyTeachingAllowed([session.teachingExecutionRef]))) throw new Error('Study-plan revision not found')
    if (guardActive && inventory.some(session => session.status === 'in_progress')) {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        guardRevision: expectedGuardRevision ?? null,
        reasonCodes: ['active_in_progress_session'],
      }))
    }
    // Verified live work defers reflow before scheduling.
    const sessions = inventory.filter(session => !isStoredDedicatedLearnCheck(session)
      && (session.status === 'completed' || !session.assessmentOpportunityId && !session.workPlanPinId))
    if (useV2Reflow) {
      const blueprint = await ctx.db.get(plan.blueprintRevisionId!)
      if (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id || !isLegacyTeachingAllowed([blueprint.teachingExecutionRef])) {
        throw new Error('Accepted Blueprint revision not found')
      }
      return await executeV2ReflowPlan(ctx, {
        userId,
        learningVoid,
        plan,
        planRoot,
        blueprint,
        activeObligations,
        inventory,
        sessions,
        now,
        guardActive,
        expectedGuardRevision,
        handoffKeyHash,
        handoffRequestDigest,
        conversionPatch,
        observePilotRouteLoss: true,
        requestFingerprint,
        idempotencyKey: args.idempotencyKey,
      })
    }
    const effectiveSchedulingInput = guardActive
      ? mergeObligationRetainedReviews(storedInput!, activeObligations)
      : storedInput!
    const validPriorities = new Set<SchedulingPriority>(['overdue_retained_review', 'prerequisite_remediation', 'due_review', 'new_learning', 'optional_enrichment'])
    const reflow = rescheduleStudySessions({
      version: 'learn-v2.session-reflow-input.v1',
      nowUtcMs: now,
      schedulingInput: effectiveSchedulingInput,
      ...(guardActive || measurementPlan || sessions.length !== inventory.length ? { preserveAcceptedReviewTiming: true } : {}),
      sessions: sessions.map((session, index) => {
        if (!session.placementId || !session.scheduledEndAt || !session.placementKind || !session.schedulingPriority || !validPriorities.has(session.schedulingPriority as SchedulingPriority)) throw new Error('Study Session is missing its scheduling pin')
        return { id: String(session._id), placementId: session.placementId, objectiveId: String(session.primaryObjectiveId), objectiveOrder: index, kind: session.placementKind, priority: session.schedulingPriority as SchedulingPriority, status: session.status, scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt }
      }),
    })
    const carriedStatuses = guardActive
      ? new Set(['planned', 'ready', 'blocked', 'generation_failed', 'needs_reschedule'])
      : new Set(['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', 'needs_reschedule'])
    const carriedPreservedSessions = reflow.preservedSessionIds
      .map(sessionId => sessions.find(row => String(row._id) === sessionId))
      .filter((session): session is Doc<'studySessions'> =>
        session !== undefined && session.scheduledEndAt !== undefined && session.scheduledEndAt > now && carriedStatuses.has(session.status))
    if (guardActive && reflow.replacedSessionIds.length + carriedPreservedSessions.length > MAX_SESSIONS) {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        guardRevision: expectedGuardRevision ?? null,
        reasonCodes: ['session_inventory_overflow'],
      }))
    }
    await observePilotTodayRouteLoss(ctx, userId)
    const retiredSessionIds = new Set<Id<'studySessions'>>()
    for (const sessionId of reflow.replacedSessionIds) {
      const session = sessions.find(row => String(row._id) === sessionId)
      if (!session) throw new Error('Reflow session disappeared')
      if (session.status !== 'missed') await patchLearnSession(ctx, session, { status: 'needs_reschedule', revision: session.revision + 1, auditReasonCode: 'future_incomplete_reflow' })
      retiredSessionIds.add(session._id)
      await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: plan._id, studySessionId: session._id, reasonCode: session.status === 'missed' ? 'missed_session_replacement' : 'future_incomplete_reflow', details: { priorStatus: session.status, scheduledStartAt: session.scheduledStartAt }, nowUtcMs: now })
    }
    const successorId = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId: plan.studyPlanId, learningVoidId: learningVoid._id, revision: plan.revision + 1, recordRevision: 1, status: 'accepted', parentRevisionId: plan._id, changeReason: 'future_incomplete_reflow', ...(expectedGuardRevision !== undefined ? { replacementGuardRevision: expectedGuardRevision } : {}), blueprintRevisionId: plan.blueprintRevisionId, blueprintRecordRevision: plan.blueprintRecordRevision, schedulerVersion: LEARN_V2_SCHEDULER_VERSION, timezone: effectiveSchedulingInput.timezone, inputSnapshot: JSON.stringify({ ...effectiveSchedulingInput, nowUtcMs: now }), resultSnapshot: JSON.stringify(reflow), feasibility: 'feasible', createdAt: now, acceptedAt: now, updatedAt: now })
    const generationCandidates: Array<{ id: Id<'studySessions'>, objectiveId: Id<'learnObjectives'>, revision: number, scheduledStartAt: number }> = []
    const sessionIdRemap = new Map<Id<'studySessions'>, Id<'studySessions'>>()
    const remappedSessionWindows = new Map<Id<'studySessions'>, { startAt: number, endAt: number }>()
    for (const sessionId of reflow.replacedSessionIds) {
      const session = sessions.find(row => String(row._id) === sessionId)
      if (!session) throw new Error('Reflow session disappeared')
      const placement = reflow.replacements.find(row => row.id === session.placementId)
      if (!placement) throw new Error('Future incomplete session has no replacement placement')
      const successorSessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: successorId, primaryObjectiveId: session.primaryObjectiveId, placementId: placement.id, status: 'planned', revision: 1, scheduledStartAt: placement.startUtcMs, scheduledEndAt: placement.endUtcMs, timezone: effectiveSchedulingInput.timezone, offsetMinutes: placement.offsetMinutes, placementKind: placement.kind, schedulingPriority: placement.priority, schedulerVersion: LEARN_V2_SCHEDULER_VERSION, auditReasonCode: 'future_incomplete_reflow', ...preservedProgressionSessionFields(session) })
      sessionIdRemap.set(session._id, successorSessionId)
      remappedSessionWindows.set(successorSessionId, { startAt: placement.startUtcMs, endAt: placement.endUtcMs })
      generationCandidates.push({ id: successorSessionId, objectiveId: session.primaryObjectiveId, revision: 1, scheduledStartAt: placement.startUtcMs })
    }
    for (const session of carriedPreservedSessions) {
      // Content belongs to the immutable old session identity. A successor
      // shell must regenerate rather than exposing `ready` without content.
      const retainedBlock = LEARN_MEASUREMENT_CAPABILITIES.responses && session.status === 'blocked'
        && session.assessmentPurpose === 'retained_transfer' && !session.assessmentOpportunityId
      const successorSessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: successorId, primaryObjectiveId: session.primaryObjectiveId, placementId: session.placementId, status: session.status === 'ready' ? 'planned' : session.status, revision: session.status === 'ready' ? 1 : session.revision, scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt, timezone: session.timezone, offsetMinutes: session.offsetMinutes, placementKind: session.placementKind, schedulingPriority: session.schedulingPriority, schedulerVersion: session.schedulerVersion, auditReasonCode: session.status === 'ready' ? 'ready_content_regeneration_required' : retainedBlock ? session.auditReasonCode : 'preserved_during_reflow',
        ...(retainedBlock ? { assessmentPurpose: session.assessmentPurpose } : {}),
        ...preservedProgressionSessionFields(session) })
      sessionIdRemap.set(session._id, successorSessionId)
      remappedSessionWindows.set(successorSessionId, { startAt: session.scheduledStartAt, endAt: session.scheduledEndAt ?? session.scheduledStartAt })
      if (guardActive) {
        await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
        retiredSessionIds.add(session._id)
      }
      if (session.status === 'ready' || session.status === 'planned') generationCandidates.push({ id: successorSessionId, objectiveId: session.primaryObjectiveId, revision: session.status === 'ready' ? 1 : session.revision, scheduledStartAt: session.scheduledStartAt })
    }
    if (guardActive) {
      const supersededSessionIds = new Set(sessions.map(session => session._id))
      for (const session of sessions) {
        if (retiredSessionIds.has(session._id)) continue
        if (!carriedStatuses.has(session.status)) continue
        await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
        retiredSessionIds.add(session._id)
      }
      await fenceSessionContentGenerationJobs(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: plan.blueprintRevisionId,
        studyPlanRevisionId: plan._id,
        retiredSessionIds,
        reason: 'plan_reflow',
        now,
      })
      const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
      for (const obligation of activeObligations) {
        if (obligation.status !== 'materialized' || !obligation.studySessionId) continue
        const remappedSessionId = sessionIdRemap.get(obligation.studySessionId)
        if (!remappedSessionId) {
          if (supersededSessionIds.has(obligation.studySessionId)) {
            throw new ConvexError(buildRevisionReplacementDeferredDecision({
              learningVoidId: learningVoid._id,
              replacementKind: 'plan_reflow',
              guardRevision: expectedGuardRevision ?? null,
              reasonCodes: ['obligation_remapping_unavailable'],
              blockingReferences: [{
                kind: 'earned_obligation',
                obligationId: obligation._id,
                obligationKind: obligation.obligationKind,
                status: 'materialized',
                blueprintRevisionId: obligation.blueprintRevisionId,
                objectiveId: obligation.objectiveId,
                ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
                ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
              }],
            }))
          }
          continue
        }
        assertRemappedObligationWindow({
          learningVoidId: learningVoid._id,
          expectedGuardRevision,
          obligation,
          window: remappedSessionWindows.get(remappedSessionId),
        })
        const rebound = await materializeEarnedObligation(pilotCtx, {
          userId,
          obligationId: obligation._id,
          studySessionId: remappedSessionId,
          now,
        })
        expectedGuardRevision = rebound.guardRevision
      }
    }
    if (plan.blueprintRevisionId) {
      const ordered = generationCandidates.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a.id).localeCompare(String(b.id))).slice(0, 2)
      await scheduleOrderedSessionContentJobs(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: plan.blueprintRevisionId,
        studyPlanRevisionId: successorId,
        expectedVoidRevision: learningVoid.revision,
        expectedBlueprintRecordRevision: plan.blueprintRecordRevision,
        now,
        sessions: ordered.map(session => ({
          id: session.id,
          objectiveId: session.objectiveId,
          revision: session.revision,
          idempotencyKey: `session-content:${successorId}:${session.id}`,
        })),
      })
    }
    const nextReflowAuthority = resolveNextReflowAuthority({
      guardActive,
      hasUnopenedCheckShells: sessions.length !== inventory.length,
      planRoot,
      plan,
      successorId,
      learningVoidId: learningVoid._id,
      expectedGuardRevision,
    })
    await ctx.db.patch(plan._id, { status: 'superseded', recordRevision: (plan.recordRevision ?? 0) + 1, updatedAt: now })
    await ctx.db.patch(planRoot._id, { activeRevisionId: successorId,
      ...conversionPatch,
      reflowAuthority: nextReflowAuthority,
      updatedAt: now })
    if (guardActive) {
      const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
      const handoff = await recordRevisionHandoffReceipt(pilotCtx, {
        userId,
        learningVoidId: learningVoid._id,
        command: 'plan_reflow',
        idempotencyKeyHash: handoffKeyHash!,
        requestDigest: handoffRequestDigest!,
        expectedGuardRevision: expectedGuardRevision!,
        ...(plan.blueprintRevisionId ? { previousBlueprintRevisionId: plan.blueprintRevisionId, nextBlueprintRevisionId: plan.blueprintRevisionId } : {}),
        previousPlanRevisionId: plan._id,
        nextPlanRevisionId: successorId,
        ...(learningVoid.teachingExecutionRef ? { teachingEpochPin: learningVoid.teachingExecutionRef } : {}),
        now,
      })
      if (handoff.status === 'conflict') {
        throw new ConvexError(buildRevisionReplacementDeferredDecision({
          learningVoidId: learningVoid._id,
          replacementKind: 'plan_reflow',
          guardRevision: expectedGuardRevision ?? null,
          reasonCodes: [handoff.code],
        }))
      }
      if (handoff.status === 'committed') {
        await ctx.db.patch(successorId, { replacementGuardRevision: handoff.committedGuardRevision })
      }
    }
    await observePilotTodayRouteLoss(ctx, userId)
    const response = { successorPlanRevisionId: successorId, changedSessionIds: reflow.replacedSessionIds,
      preservedSessionIds: reflow.preservedSessionIds, recordRevision: 1 }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: successorId, reasonCode: 'future_incomplete_reflow_accepted', details: { ...response, parentRevisionId: plan._id }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'reflowFutureIncomplete', requestFingerprint, response, nowUtcMs: now })
    return response
  },
}
export const reflowWithinBudget = pilotInternalMutation({
  args: reflow.args, returns: schedulingReceipt,
  handler: async (ctx, args) => {
    try { return await reflow.handler(ctx, args) }
    catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      throwLearnReadBudgetExceeded()
    }
  },
})
export const reflowFutureIncomplete = pilotMutation({
  args: reflow.args, returns: schedulingReceipt,
  handler: async (ctx, args): Promise<Infer<typeof schedulingReceipt>> => {
    try { return await ctx.runMutation(internal.learnV2Plans.reflowWithinBudget, args) }
    catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      return schedulingUnavailable
    }
  },
})

export const getPlanPreview = query({
  args: { studyPlanRevisionId: v.id('studyPlanRevisions') },
  returns: v.union(planSummary, v.null()),
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx); const row = await ctx.db.get(args.studyPlanRevisionId)
    if (!row || row.userId !== userId || !isLegacyTeachingAllowed([row.teachingExecutionRef])) return null
    const voidRow = await ctx.db.get(row.learningVoidId); const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
    if (!voidRow || voidRow.userId !== userId || !folder || !isLegacyTeachingAllowed([voidRow.teachingExecutionRef])) return null
    if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      const studyPlan = await ctx.db.get(row.studyPlanId)
      const blueprint = row.blueprintRevisionId ? await ctx.db.get(row.blueprintRevisionId) : null
      if (!isLegacyTeachingAllowed([studyPlan?.teachingExecutionRef, blueprint?.teachingExecutionRef])) return null
    }
    return projectPlanPreviewRow(row)
  },
})

export async function createPlanPreviewInTx(
  ctx: MutationCtx,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    expectedVoidRevision: number
    expectedBlueprintRecordRevision: number
    idempotencyKey: string
    schedulingInput: Infer<typeof schedulingInputValidator>
  },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertPositiveInteger(args.expectedBlueprintRecordRevision, 'Expected Blueprint record revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('createPlanPreview', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const learningVoid = await ctx.db.get(args.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = await ctx.db.get(args.blueprintRevisionId)
  if (!learningVoid || learningVoid.userId !== userId || !folder || !blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id) {
    return null
  }
  const decision = guard.resolveContinue({
    rawRefs: [learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef],
    pilotAllows: !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(folder),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  if (blueprint.status !== 'accepted') throw new Error('Accepted Blueprint revision not found')
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision) throw new Error('Learning Void is not ready for plan preview')
  if (blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Blueprint revision conflict')
  const now = Date.now()
  assertSchedulingPreferences(args.schedulingInput)
  const resolvedRoot = await resolvePlanPreviewRoot(ctx, { userId, learningVoid, blueprint, now, teachingExecutionRef, guard })
  if (resolvedRoot.unavailable) return null
  const studyPlanId = resolvedRoot.studyPlanId!
  const revision = resolvedRoot.revision!
  if (isPhaseDProgressionEnabled('today')) {
    const v2Draft = await computeV2PlanDraft(ctx, {
      userId,
      learningVoid,
      blueprint,
      schedulingInput: args.schedulingInput,
      now,
      inheritedProgressionChangeReason: resolvedRoot.progressionChangeReason,
      expectedTeachingExecutionRef: teachingExecutionRef,
    })
    const id = await ctx.db.insert('studyPlanRevisions', {
      userId, studyPlanId, learningVoidId: learningVoid._id, revision, recordRevision: 1, status: 'draft',
      ...(resolvedRoot.parentRevisionId ? { parentRevisionId: resolvedRoot.parentRevisionId } : {}),
      ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}),
      workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      workloadProofDigest: v2Draft.workloadProofDigest,
      ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
      blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION,
      timezone: v2Draft.v2Input.timezone, inputSnapshot: JSON.stringify(v2Draft.v2Input), resultSnapshot: JSON.stringify(v2Draft.v2Result),
      feasibility: v2Draft.v2Result.status, teachingExecutionRef, createdAt: now, updatedAt: now,
    })
    const response = { _id: id, status: 'draft' as const, revision, recordRevision: 1, feasibility: v2Draft.v2Result.status, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, reasonCodes: v2Draft.v2Result.reasonCodes }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: v2Draft.v2Result.status === 'feasible' ? 'preview_feasible' : 'preview_infeasible', details: { schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, compactObjectiveCount: v2Draft.compactObjectiveCount, droppedExpiredCompactCount: v2Draft.v2Result.droppedExpiredCompactObjectiveIds.length, timezone: v2Draft.v2Input.timezone, offsetPolicy: 'placement_pinned', reasonCodes: v2Draft.v2Result.reasonCodes, ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}) }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'createPlanPreview', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
    return response
  }
  const schedulingInput = await buildSchedulingInput(ctx, userId, blueprint, { ...args.schedulingInput, nowUtcMs: now, retainedReviews: [] })
  const result = scheduleStudyPlan(schedulingInput)
  const id = await ctx.db.insert('studyPlanRevisions', {
    userId, studyPlanId, learningVoidId: learningVoid._id, revision, recordRevision: 1, status: 'draft',
    ...(resolvedRoot.parentRevisionId ? { parentRevisionId: resolvedRoot.parentRevisionId } : {}),
    ...(resolvedRoot.progressionChangeReason ? { progressionChangeReason: resolvedRoot.progressionChangeReason } : {}),
    ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
    blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision, schedulerVersion: LEARN_V2_SCHEDULER_VERSION,
    timezone: schedulingInput.timezone, inputSnapshot: JSON.stringify(schedulingInput), resultSnapshot: JSON.stringify(result),
    feasibility: result.status, teachingExecutionRef, createdAt: now, updatedAt: now,
  })
  const response = { _id: id, status: 'draft' as const, revision, recordRevision: 1, feasibility: result.status, schedulerVersion: LEARN_V2_SCHEDULER_VERSION, reasonCodes: result.reasonCodes }
  await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: result.status === 'feasible' ? 'preview_feasible' : 'preview_infeasible', details: { schedulerVersion: LEARN_V2_SCHEDULER_VERSION, timezone: schedulingInput.timezone, offsetPolicy: 'placement_pinned', reasonCodes: result.reasonCodes, ...(resolvedRoot.progressionChangeReason ? { progressionChangeReason: resolvedRoot.progressionChangeReason } : {}) }, nowUtcMs: now })
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'createPlanPreview', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function editPlanPreviewInTx(
  ctx: MutationCtx,
  args: {
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    expectedPlanRecordRevision: number
    expectedVoidRevision: number
    expectedBlueprintRecordRevision: number
    changeReason: 'availability_changed' | 'deadline_changed' | 'session_length_changed'
    idempotencyKey: string
    schedulingInput: Infer<typeof schedulingInputValidator>
  },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision')
  assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertPositiveInteger(args.expectedBlueprintRecordRevision, 'Expected Blueprint record revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('editPlanPreview', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const source = await ctx.db.get(args.studyPlanRevisionId)
  if (!source || source.userId !== userId || !source.blueprintRevisionId) return null
  const studyPlan = await ctx.db.get(source.studyPlanId)
  const learningVoid = await ctx.db.get(source.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = await ctx.db.get(source.blueprintRevisionId)
  if (!studyPlan || studyPlan.userId !== userId || !learningVoid || learningVoid.userId !== userId
    || studyPlan.learningVoidId !== learningVoid._id || !folder
    || !blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id) return null
  const decision = guard.resolveContinue({
    rawRefs: [source.teachingExecutionRef, studyPlan.teachingExecutionRef, learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef],
    pilotAllows: !hasStoredPilotScope(source) && !hasStoredPilotScope(studyPlan)
      && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(folder),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision || source.status !== 'draft' || source.recordRevision !== args.expectedPlanRecordRevision) {
    throw new Error('Plan preview is not ready for editing')
  }
  const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', userId).eq('studyPlanId', source.studyPlanId)).order('desc').first()
  if (!latest || latest._id !== source._id) throw new Error('Plan preview is not the latest draft')
  if (blueprint.status !== 'accepted') throw new Error('Accepted Blueprint revision not found')
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  if (blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Blueprint revision conflict')
  assertSchedulingPreferences(args.schedulingInput)
  const now = Date.now()
  if (isPhaseDProgressionEnabled('today') || isV2CalibratedPlanRevision(source)) {
    const v2Draft = await computeV2PlanDraft(ctx, {
      userId,
      learningVoid,
      blueprint,
      schedulingInput: args.schedulingInput,
      now,
      inheritedProgressionChangeReason: source.progressionChangeReason,
      expectedTeachingExecutionRef: teachingExecutionRef,
    })
    await ctx.db.patch(source._id, { status: 'superseded', recordRevision: (source.recordRevision ?? 0) + 1, updatedAt: now })
    const id = await ctx.db.insert('studyPlanRevisions', {
      userId, studyPlanId: source.studyPlanId, learningVoidId: learningVoid._id, revision: source.revision + 1, recordRevision: 1, status: 'draft',
      parentRevisionId: source._id, changeReason: args.changeReason,
      ...(v2Draft.progressionChangeReason ? { progressionChangeReason: v2Draft.progressionChangeReason } : {}),
      workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      workloadProofDigest: v2Draft.workloadProofDigest,
      ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
      blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision,
      schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, timezone: v2Draft.v2Input.timezone, inputSnapshot: JSON.stringify(v2Draft.v2Input),
      resultSnapshot: JSON.stringify(v2Draft.v2Result), feasibility: v2Draft.v2Result.status, teachingExecutionRef, createdAt: now, updatedAt: now,
    })
    const response = { _id: id, status: 'draft' as const, revision: source.revision + 1, recordRevision: 1, feasibility: v2Draft.v2Result.status, parentRevisionId: source._id }
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: 'preview_edited', details: { parentRevisionId: source._id, changeReason: args.changeReason, schedulerVersion: LEARN_V2_SCHEDULER_V2_VERSION, workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, compactObjectiveCount: v2Draft.compactObjectiveCount }, nowUtcMs: now })
    await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'editPlanPreview', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
    return response
  }
  const schedulingInput = await buildSchedulingInput(ctx, userId, blueprint, { ...args.schedulingInput, nowUtcMs: now, retainedReviews: [] })
  const result = scheduleStudyPlan(schedulingInput)
  await ctx.db.patch(source._id, { status: 'superseded', recordRevision: (source.recordRevision ?? 0) + 1, updatedAt: now })
  const id = await ctx.db.insert('studyPlanRevisions', {
    userId, studyPlanId: source.studyPlanId, learningVoidId: learningVoid._id, revision: source.revision + 1, recordRevision: 1, status: 'draft',
    parentRevisionId: source._id, changeReason: args.changeReason,
    ...(source.progressionChangeReason ? { progressionChangeReason: source.progressionChangeReason } : {}),
    ...(learningVoid.replacementGuardRevision !== undefined ? { replacementGuardRevision: learningVoid.replacementGuardRevision } : {}),
    blueprintRevisionId: blueprint._id, blueprintRecordRevision: blueprint.recordRevision,
    schedulerVersion: LEARN_V2_SCHEDULER_VERSION, timezone: schedulingInput.timezone, inputSnapshot: JSON.stringify(schedulingInput),
    resultSnapshot: JSON.stringify(result), feasibility: result.status, teachingExecutionRef, createdAt: now, updatedAt: now,
  })
  const response = { _id: id, status: 'draft' as const, revision: source.revision + 1, recordRevision: 1, feasibility: result.status, parentRevisionId: source._id }
  await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: id, reasonCode: 'preview_edited', details: { parentRevisionId: source._id, changeReason: args.changeReason, schedulerVersion: LEARN_V2_SCHEDULER_VERSION }, nowUtcMs: now })
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'editPlanPreview', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function acceptPlanPreviewInTx(
  ctx: MutationCtx,
  args: {
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    expectedVoidRevision: number
    expectedPlanRecordRevision: number
    idempotencyKey: string
  },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('acceptPlanPreview', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const planRevision = await ctx.db.get(args.studyPlanRevisionId)
  if (!planRevision || planRevision.userId !== userId || !planRevision.blueprintRevisionId) return null
  const studyPlan = await ctx.db.get(planRevision.studyPlanId)
  const learningVoid = await ctx.db.get(planRevision.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = await ctx.db.get(planRevision.blueprintRevisionId)
  if (!studyPlan || studyPlan.userId !== userId || !learningVoid || learningVoid.userId !== userId
    || studyPlan.learningVoidId !== learningVoid._id || !folder
    || !blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id) return null
  const decision = guard.resolveContinue({
    rawRefs: [planRevision.teachingExecutionRef, studyPlan.teachingExecutionRef, learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef],
    pilotAllows: !hasStoredPilotScope(planRevision) && !hasStoredPilotScope(studyPlan)
      && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(folder),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  if (learningVoid.status !== 'plan_review' || learningVoid.revision !== args.expectedVoidRevision || planRevision.status !== 'draft' || planRevision.feasibility !== 'feasible' || planRevision.recordRevision !== args.expectedPlanRecordRevision) {
    throw new Error('Plan preview is not ready for acceptance')
  }
  const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', userId).eq('studyPlanId', planRevision.studyPlanId)).order('desc').first()
  if (!latest || latest._id !== planRevision._id) throw new Error('Plan preview is not the latest plan revision')
  if (blueprint.status !== 'accepted') throw new Error('Accepted Blueprint revision not found')
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  if (blueprint.recordRevision !== planRevision.blueprintRecordRevision) throw new Error('Blueprint revision conflict')
  const currentObjectives = await ctx.db.query('learnObjectives').withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id)).take(MAX_OBJECTIVES + 1)
  const now = Date.now()
  const isV2Plan = isV2CalibratedPlanRevision(planRevision)
  let v2Validated: Awaited<ReturnType<typeof validateV2PlanForAcceptance>> | null = null
  let result: ReturnType<typeof scheduleStudyPlan> | null = null
  if (isV2Plan) {
    v2Validated = await validateV2PlanForAcceptance(ctx, {
      userId,
      learningVoid,
      blueprint,
      planRevision,
      currentObjectives,
      now,
      expectedTeachingExecutionRef: teachingExecutionRef,
    })
  }
  else {
    const pinnedInput = JSON.parse(planRevision.inputSnapshot ?? '{}') as StudyPlanSchedulingInput
    if (currentObjectives.length === 0 || currentObjectives.length > MAX_OBJECTIVES || new Set(pinnedInput.objectives?.map(row => row.id)).size !== currentObjectives.length || currentObjectives.some(row => !pinnedInput.objectives?.some(pinned => pinned.id === String(row._id)))) {
      throw new Error('Plan preview objective scope conflict')
    }
    result = JSON.parse(planRevision.resultSnapshot ?? '{}') as ReturnType<typeof scheduleStudyPlan>
    if (result.status !== 'feasible' || !Array.isArray(result.placements) || result.placements.length > MAX_SESSIONS) throw new Error('Plan preview result is invalid')
    if (result.placements.some(placement => placement.startUtcMs <= now)) throw new Error('Plan preview contains a past placement')
  }
  let acceptedGuardRevision: number | undefined
  if (isRevisionReplacementGuardActive(learningVoid)) {
    const guardDecision = await assertRevisionReplacementQuiescent(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: blueprint._id,
      now,
    })
    acceptedGuardRevision = guardDecision.guardRevision
    if (studyPlan.activeRevisionId && studyPlan.activeRevisionId !== planRevision._id) {
      const previousPlan = await ctx.db.get(studyPlan.activeRevisionId)
      if (previousPlan && previousPlan.userId === userId && previousPlan.learningVoidId === learningVoid._id) {
        const handoffKeyHash = await hashRevisionHandoffIdempotencyKey('plan_reflow', args.idempotencyKey)
        const handoffRequestDigest = await digestRevisionHandoffRequest({
          command: 'plan_reflow',
          learningVoidId: String(learningVoid._id),
          studyPlanRevisionId: String(planRevision._id),
          previousPlanRevisionId: String(previousPlan._id),
          expectedVoidRevision: args.expectedVoidRevision,
          expectedPlanRecordRevision: args.expectedPlanRecordRevision,
        })
        await retireUnstartedPlanAuthority(ctx, {
          userId,
          learningVoidId: learningVoid._id,
          planRevision: previousPlan,
          retirementStatus: 'cancelled',
          reason: 'plan_reflow',
          auditReasonCode: 'plan_superseded',
          now,
        })
        await ctx.db.patch(previousPlan._id, { status: 'superseded', recordRevision: (previousPlan.recordRevision ?? 0) + 1, updatedAt: now })
        const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
        const handoff = await recordRevisionHandoffReceipt(pilotCtx, {
          userId,
          learningVoidId: learningVoid._id,
          command: 'plan_reflow',
          idempotencyKeyHash: handoffKeyHash,
          requestDigest: handoffRequestDigest,
          expectedGuardRevision: guardDecision.guardRevision,
          ...(planRevision.blueprintRevisionId
            ? {
                previousBlueprintRevisionId: previousPlan.blueprintRevisionId ?? planRevision.blueprintRevisionId,
                nextBlueprintRevisionId: planRevision.blueprintRevisionId,
              }
            : {}),
          previousPlanRevisionId: previousPlan._id,
          nextPlanRevisionId: planRevision._id,
          teachingEpochPin: teachingExecutionRef,
          now,
        })
        if (handoff.status === 'conflict') {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: learningVoid._id,
            replacementKind: 'plan_reflow',
            guardRevision: guardDecision.guardRevision,
            reasonCodes: [handoff.code],
          }))
        }
        acceptedGuardRevision = handoff.status === 'committed'
          ? handoff.committedGuardRevision
          : handoff.receipt.committedGuardRevision
      }
    }
  }
  await ctx.db.patch(planRevision._id, {
    status: 'accepted',
    recordRevision: (planRevision.recordRevision ?? 0) + 1,
    ...(acceptedGuardRevision !== undefined ? { replacementGuardRevision: acceptedGuardRevision } : {}),
    acceptedAt: now,
    updatedAt: now,
  })
  await ctx.db.patch(learningVoid._id, { status: 'scheduled', revision: learningVoid.revision + 1, lastIdempotencyKey: args.idempotencyKey, updatedAt: now })
  if (learningVoid.hasTodayAuthorities) await invalidateTodayAuthority(ctx, userId, [planRevision.studyPlanId], now)
  await ctx.db.patch(planRevision.studyPlanId, { activeRevisionId: planRevision._id, reflowAuthority: undefined, hasCarriedApplications: undefined, updatedAt: now })
  let sessionCount: number
  if (v2Validated) {
    sessionCount = await materializeV2AcceptedSessions(ctx, {
      userId,
      learningVoid,
      blueprint,
      planRevision,
      materializablePlacements: v2Validated.materializablePlacements,
      liveDerivation: v2Validated.liveDerivation,
      pinByObjectiveId: v2Validated.pinByObjectiveId,
      now,
      teachingExecutionRef,
    })
  }
  else {
    const initialSessionIds: Id<'studySessions'>[] = []
    for (const placement of result!.placements) {
      initialSessionIds.push(await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId: planRevision._id, primaryObjectiveId: placement.objectiveId as Id<'learnObjectives'>,
        placementId: placement.id, status: 'planned', revision: 1, scheduledStartAt: placement.startUtcMs, scheduledEndAt: placement.endUtcMs,
        timezone: planRevision.timezone, offsetMinutes: placement.offsetMinutes, placementKind: placement.kind,
        schedulingPriority: placement.priority, schedulerVersion: planRevision.schedulerVersion, teachingExecutionRef,
      }))
    }
    const firstTwo = initialSessionIds.map((id, index) => ({ id, at: result!.placements[index]!.startUtcMs })).sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id))).slice(0, 2)
    const initialSessions: Array<{ id: Id<'studySessions'>, objectiveId: Id<'learnObjectives'>, revision: number, idempotencyKey: string }> = []
    for (const [index, item] of firstTwo.entries()) {
      const session = await ctx.db.get(item.id)
      if (!session) throw new Error('Session shell disappeared')
      initialSessions.push({ id: session._id, objectiveId: session.primaryObjectiveId, revision: session.revision, idempotencyKey: `session-content:${planRevision._id}:${index}` })
    }
    await scheduleOrderedSessionContentJobs(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      studyPlanRevisionId: planRevision._id,
      expectedVoidRevision: learningVoid.revision + 1,
      expectedBlueprintRecordRevision: blueprint.recordRevision,
      now,
      teachingExecutionRef,
      sessions: initialSessions,
    })
    sessionCount = result!.placements.length
  }
  const response = { _id: planRevision._id, status: 'accepted' as const, voidStatus: 'scheduled' as const, sessionCount, recordRevision: (planRevision.recordRevision ?? 0) + 1 }
  await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: planRevision._id, reasonCode: 'preview_accepted', details: { blueprintRevisionId: planRevision.blueprintRevisionId, schedulerVersion: planRevision.schedulerVersion, timezone: planRevision.timezone }, nowUtcMs: now })
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'acceptPlanPreview', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function markStudySessionMissedInTx(
  ctx: MutationCtx,
  args: {
    studySessionId: Id<'studySessions'>
    expectedSessionRevision: number
    idempotencyKey: string
  },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertPositiveInteger(args.expectedSessionRevision, 'Expected Study Session revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('markStudySessionMissed', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const session = await getLearnSession(ctx, args.studySessionId)
  if (!session || session.userId !== userId) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== userId) return null
  const planRoot = await ctx.db.get(plan.studyPlanId)
  const learningVoid = await ctx.db.get(plan.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
  if (!planRoot || planRoot.userId !== userId || !learningVoid || learningVoid.userId !== userId
    || planRoot.learningVoidId !== learningVoid._id || !folder
    || (plan.blueprintRevisionId && (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id))) return null
  const decision = guard.resolveContinue({
    rawRefs: [session.teachingExecutionRef, plan.teachingExecutionRef, planRoot.teachingExecutionRef, learningVoid.teachingExecutionRef, ...(blueprint ? [blueprint.teachingExecutionRef] : [])],
    pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan)
      && !hasStoredPilotScope(planRoot) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  if (planRoot.activeRevisionId !== plan._id) throw new Error('Study-plan revision is not current')
  if (isStoredDedicatedLearnCheck(session)) return schedulingUnavailable
  if (session.revision !== args.expectedSessionRevision || !['planned', 'ready'].includes(session.status)) {
    throw new Error('Study Session revision conflict')
  }
  const now = Date.now()
  if ((session.scheduledEndAt ?? session.scheduledStartAt) >= now) throw new Error('Future Study Session cannot be marked missed')
  const revision = session.revision + 1
  await patchLearnSession(ctx, session, { status: 'missed', revision, missedAt: now, auditReasonCode: 'session_expired' })
  const response = { _id: session._id, status: 'missed' as const, revision }
  await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: plan._id, studySessionId: session._id, reasonCode: 'session_expired', details: { scheduledEndAt: session.scheduledEndAt ?? session.scheduledStartAt }, nowUtcMs: now })
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markStudySessionMissed', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function markExpiredSessionsMissedInTx(
  ctx: MutationCtx,
  args: { learningVoidId: Id<'learningVoids'>, idempotencyKey: string },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertIdempotencyKey(args.idempotencyKey)
  const now = Date.now()
  const requestFingerprint = fingerprint('markExpiredSessionsMissed', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const learningVoid = await ctx.db.get(args.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  if (!learningVoid || learningVoid.userId !== userId || !folder) return null
  const plans = await ctx.db.query('studyPlans').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id)).take(2)
  const planRoot = plans.length === 1 ? plans[0]! : null
  const revision = planRoot?.activeRevisionId ? await ctx.db.get(planRoot.activeRevisionId) : null
  const blueprint = revision?.blueprintRevisionId ? await ctx.db.get(revision.blueprintRevisionId) : null
  if (!planRoot || planRoot.learningVoidId !== learningVoid._id
    || !revision || revision.userId !== userId || revision.studyPlanId !== planRoot._id || revision.learningVoidId !== learningVoid._id
    || (revision.blueprintRevisionId && (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id))) return null
  const decision = guard.resolveContinue({
    rawRefs: [learningVoid.teachingExecutionRef, planRoot.teachingExecutionRef, revision.teachingExecutionRef, ...(blueprint ? [blueprint.teachingExecutionRef] : [])],
    pilotAllows: !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(planRoot)
      && !hasStoredPilotScope(revision) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  const currentSessions = await readLearnOrdinaryPlanSessions(ctx, userId, revision._id, MAX_SESSIONS)
  if (currentSessions.length > MAX_SESSIONS) throw new Error('Study plan session count is outside the bounded contract')
  const sessionDecision = guard.resolveContinue({
    rawRefs: [revision.teachingExecutionRef, ...currentSessions.map(session => session.teachingExecutionRef)],
    pilotAllows: currentSessions.every(session => !hasStoredPilotScope(session)),
  })
  if (!sessionDecision.allowed) return null
  const missedSessionIds: Id<'studySessions'>[] = []
  for (const session of currentSessions) {
    if (isStoredDedicatedLearnCheck(session)) continue
    if ((session.status === 'planned' || session.status === 'ready') && (session.scheduledEndAt ?? session.scheduledStartAt) < now) {
      await patchLearnSession(ctx, session, { status: 'missed', revision: session.revision + 1, missedAt: now, auditReasonCode: 'session_expired' })
      missedSessionIds.push(session._id)
      await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: revision._id, studySessionId: session._id, reasonCode: 'session_expired', details: { priorStatus: session.status, scheduledEndAt: session.scheduledEndAt ?? session.scheduledStartAt }, nowUtcMs: now })
    }
  }
  const response = { missedSessionIds }
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'markExpiredSessionsMissed', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function reflowFutureIncompleteInTx(
  ctx: MutationCtx,
  args: {
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    expectedPlanRecordRevision: number
    idempotencyKey: string
  },
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof schedulingReceipt> | null> {
  assertPositiveInteger(args.expectedPlanRecordRevision, 'Expected plan record revision')
  assertIdempotencyKey(args.idempotencyKey)
  const now = Date.now()
  const requestFingerprint = fingerprint('reflowFutureIncomplete', args)
  const prior = await replay(ctx, userId, args.idempotencyKey, requestFingerprint, guard)
  if (prior) return prior.unavailable ? null : prior.value
  const plan = await ctx.db.get(args.studyPlanRevisionId)
  if (!plan || plan.userId !== userId) return null
  const planRoot = await ctx.db.get(plan.studyPlanId)
  const learningVoid = await ctx.db.get(plan.learningVoidId)
  const folder = learningVoid && learningVoid.userId === userId ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
  if (!planRoot || planRoot.userId !== userId || !learningVoid || learningVoid.userId !== userId
    || planRoot.learningVoidId !== learningVoid._id || !folder
    || (plan.blueprintRevisionId && (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id))) return null
  const decision = guard.resolveContinue({
    rawRefs: [plan.teachingExecutionRef, planRoot.teachingExecutionRef, learningVoid.teachingExecutionRef, ...(blueprint ? [blueprint.teachingExecutionRef] : [])],
    pilotAllows: !hasStoredPilotScope(plan) && !hasStoredPilotScope(planRoot)
      && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  const teachingExecutionRef = decision.patch.teachingExecutionRef
  const guardActive = isRevisionReplacementGuardActive(learningVoid)
  let handoffKeyHash: string | undefined
  let handoffRequestDigest: string | undefined
  if (guardActive) {
    handoffKeyHash = await hashRevisionHandoffIdempotencyKey('plan_reflow', args.idempotencyKey)
    handoffRequestDigest = await digestRevisionHandoffRequest({
      command: 'plan_reflow',
      learningVoidId: String(learningVoid._id),
      studyPlanRevisionId: String(plan._id),
      expectedPlanRecordRevision: args.expectedPlanRecordRevision,
    })
    const handoffReplay = await readRevisionHandoffReceipt(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      command: 'plan_reflow',
      idempotencyKeyHash: handoffKeyHash,
      requestDigest: handoffRequestDigest,
    })
    if (handoffReplay.status === 'conflict') {
      throw new Error('Idempotency key was already used for a different request')
    }
    if (handoffReplay.status === 'replay') {
      const replayDecision = guard.resolveContinue({
        rawRefs: [handoffReplay.receipt.teachingEpochPin],
        pilotAllows: !hasStoredPilotScope(handoffReplay.receipt),
      })
      if (!replayDecision.allowed) return null
      return {
        ...(handoffReplay.receipt.nextPlanRevisionId ? { successorPlanRevisionId: handoffReplay.receipt.nextPlanRevisionId } : {}),
        changedSessionIds: [],
        preservedSessionIds: [],
        recordRevision: 1,
      }
    }
  }
  if (learningVoid.status === 'archived') throw new Error('Learning Void is archived')
  if (plan.recordRevision !== args.expectedPlanRecordRevision || !['accepted', 'active'].includes(plan.status)) throw new Error('Study-plan revision conflict')
  if (planRoot.activeRevisionId !== plan._id) throw new Error('Study-plan revision is not current')
  let expectedGuardRevision: number | undefined
  let activeObligations: Doc<'learnEarnedObligations'>[] = []
  if (guardActive) {
    const guardDecision = await assertRevisionReplacementQuiescent(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: plan.blueprintRevisionId,
      now,
    })
    expectedGuardRevision = guardDecision.guardRevision
    activeObligations = await readActiveEarnedObligationsForReflow(ctx, userId, learningVoid, plan.blueprintRevisionId, teachingExecutionRef)
  }
  const useV2Reflow = (isPhaseDProgressionEnabled('today') || isV2CalibratedPlanRevision(plan)) && blueprint !== null
  const storedInput = useV2Reflow ? null : readReflowSchedulingSnapshot(plan.inputSnapshot)
  const storedV2Prefs = useV2Reflow ? readStoredPlanSchedulingPreferences(plan.inputSnapshot) : null
  if (!storedInput && !storedV2Prefs) return schedulingUnavailable
  await requireLearnActiveWorkPlan(ctx, userId, plan)
  const inventory = await readLearnOrdinaryPlanSessions(ctx, userId, plan._id, MAX_SESSIONS, false)
  if (inventory.length > MAX_SESSIONS) throw new Error('Study plan session count is outside the bounded contract')
  const sessionDecision = guard.resolveContinue({
    rawRefs: [plan.teachingExecutionRef, ...inventory.map(session => session.teachingExecutionRef)],
    pilotAllows: inventory.every(session => !hasStoredPilotScope(session)),
  })
  if (!sessionDecision.allowed) return null
  if (guardActive && inventory.some(session => session.status === 'in_progress')) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      guardRevision: expectedGuardRevision ?? null,
      reasonCodes: ['active_in_progress_session'],
    }))
  }
  const sessions = inventory.filter(session => !isStoredDedicatedLearnCheck(session)
    && (session.status === 'completed' || !session.assessmentOpportunityId && !session.workPlanPinId))
  if (useV2Reflow) {
    return await executeV2ReflowPlan(ctx, {
      userId,
      learningVoid,
      plan,
      planRoot,
      blueprint: blueprint!,
      activeObligations,
      inventory,
      sessions,
      now,
      guardActive,
      expectedGuardRevision,
      handoffKeyHash,
      handoffRequestDigest,
      teachingExecutionRef,
      observePilotRouteLoss: false,
      requestFingerprint,
      idempotencyKey: args.idempotencyKey,
    })
  }
  const effectiveSchedulingInput = guardActive
    ? mergeObligationRetainedReviews(storedInput!, activeObligations)
    : storedInput!
  const validPriorities = new Set<SchedulingPriority>(['overdue_retained_review', 'prerequisite_remediation', 'due_review', 'new_learning', 'optional_enrichment'])
  const reflowResult = rescheduleStudySessions({
    version: 'learn-v2.session-reflow-input.v1',
    nowUtcMs: now,
    schedulingInput: effectiveSchedulingInput,
    ...(guardActive || sessions.length !== inventory.length ? { preserveAcceptedReviewTiming: true } : {}),
    sessions: sessions.map((session, index) => {
      if (!session.placementId || !session.scheduledEndAt || !session.placementKind || !session.schedulingPriority || !validPriorities.has(session.schedulingPriority as SchedulingPriority)) {
        throw new Error('Study Session is missing its scheduling pin')
      }
      return { id: String(session._id), placementId: session.placementId, objectiveId: String(session.primaryObjectiveId), objectiveOrder: index, kind: session.placementKind, priority: session.schedulingPriority as SchedulingPriority, status: session.status, scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt }
    }),
  })
  const carriedStatuses = guardActive
    ? new Set(['planned', 'ready', 'blocked', 'generation_failed', 'needs_reschedule'])
    : new Set(['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', 'needs_reschedule'])
  const carriedPreservedSessions = reflowResult.preservedSessionIds
    .map(sessionId => sessions.find(row => String(row._id) === sessionId))
    .filter((session): session is Doc<'studySessions'> =>
      session !== undefined && session.scheduledEndAt !== undefined && session.scheduledEndAt > now && carriedStatuses.has(session.status))
  if (guardActive && reflowResult.replacedSessionIds.length + carriedPreservedSessions.length > MAX_SESSIONS) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: learningVoid._id,
      replacementKind: 'plan_reflow',
      guardRevision: expectedGuardRevision ?? null,
      reasonCodes: ['session_inventory_overflow'],
    }))
  }
  const retiredSessionIds = new Set<Id<'studySessions'>>()
  for (const sessionId of reflowResult.replacedSessionIds) {
    const session = sessions.find(row => String(row._id) === sessionId)
    if (!session) throw new Error('Reflow session disappeared')
    if (session.status !== 'missed') await patchLearnSession(ctx, session, { status: 'needs_reschedule', revision: session.revision + 1, auditReasonCode: 'future_incomplete_reflow' })
    retiredSessionIds.add(session._id)
    await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: plan._id, studySessionId: session._id, reasonCode: session.status === 'missed' ? 'missed_session_replacement' : 'future_incomplete_reflow', details: { priorStatus: session.status, scheduledStartAt: session.scheduledStartAt }, nowUtcMs: now })
  }
  const successorId = await ctx.db.insert('studyPlanRevisions', {
    userId, studyPlanId: plan.studyPlanId, learningVoidId: learningVoid._id, revision: plan.revision + 1, recordRevision: 1,
    status: 'accepted', parentRevisionId: plan._id, changeReason: 'future_incomplete_reflow',
    ...(expectedGuardRevision !== undefined ? { replacementGuardRevision: expectedGuardRevision } : {}),
    blueprintRevisionId: plan.blueprintRevisionId, blueprintRecordRevision: plan.blueprintRecordRevision,
    schedulerVersion: LEARN_V2_SCHEDULER_VERSION, timezone: effectiveSchedulingInput.timezone,
    inputSnapshot: JSON.stringify({ ...effectiveSchedulingInput, nowUtcMs: now }), resultSnapshot: JSON.stringify(reflowResult),
    feasibility: 'feasible', teachingExecutionRef, createdAt: now, acceptedAt: now, updatedAt: now,
  })
  const generationCandidates: Array<{ id: Id<'studySessions'>, objectiveId: Id<'learnObjectives'>, revision: number, scheduledStartAt: number }> = []
  const sessionIdRemap = new Map<Id<'studySessions'>, Id<'studySessions'>>()
  const remappedSessionWindows = new Map<Id<'studySessions'>, { startAt: number, endAt: number }>()
  for (const sessionId of reflowResult.replacedSessionIds) {
    const session = sessions.find(row => String(row._id) === sessionId)
    if (!session) throw new Error('Reflow session disappeared')
    const placement = reflowResult.replacements.find(row => row.id === session.placementId)
    if (!placement) throw new Error('Future incomplete session has no replacement placement')
    const successorSessionId = await ctx.db.insert('studySessions', {
      userId, studyPlanRevisionId: successorId, primaryObjectiveId: session.primaryObjectiveId, placementId: placement.id,
      status: 'planned', revision: 1, scheduledStartAt: placement.startUtcMs, scheduledEndAt: placement.endUtcMs,
      timezone: effectiveSchedulingInput.timezone, offsetMinutes: placement.offsetMinutes, placementKind: placement.kind,
      schedulingPriority: placement.priority, schedulerVersion: LEARN_V2_SCHEDULER_VERSION,
      auditReasonCode: 'future_incomplete_reflow', teachingExecutionRef,
      ...preservedProgressionSessionFields(session),
    })
    sessionIdRemap.set(session._id, successorSessionId)
    remappedSessionWindows.set(successorSessionId, { startAt: placement.startUtcMs, endAt: placement.endUtcMs })
    generationCandidates.push({ id: successorSessionId, objectiveId: session.primaryObjectiveId, revision: 1, scheduledStartAt: placement.startUtcMs })
  }
  for (const session of carriedPreservedSessions) {
    const retainedBlock = LEARN_MEASUREMENT_CAPABILITIES.responses && session.status === 'blocked'
      && session.assessmentPurpose === 'retained_transfer' && !session.assessmentOpportunityId
    const successorSessionId = await ctx.db.insert('studySessions', {
      userId, studyPlanRevisionId: successorId, primaryObjectiveId: session.primaryObjectiveId, placementId: session.placementId,
      status: session.status === 'ready' ? 'planned' : session.status, revision: session.status === 'ready' ? 1 : session.revision,
      scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt, timezone: session.timezone,
      offsetMinutes: session.offsetMinutes, placementKind: session.placementKind, schedulingPriority: session.schedulingPriority,
      schedulerVersion: session.schedulerVersion,
      auditReasonCode: session.status === 'ready' ? 'ready_content_regeneration_required' : retainedBlock ? session.auditReasonCode : 'preserved_during_reflow',
      ...(retainedBlock ? { assessmentPurpose: session.assessmentPurpose } : {}),
      ...preservedProgressionSessionFields(session),
      teachingExecutionRef,
    })
    sessionIdRemap.set(session._id, successorSessionId)
    remappedSessionWindows.set(successorSessionId, { startAt: session.scheduledStartAt, endAt: session.scheduledEndAt ?? session.scheduledStartAt })
    if (guardActive) {
      await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
      retiredSessionIds.add(session._id)
    }
    if (session.status === 'ready' || session.status === 'planned') {
      generationCandidates.push({ id: successorSessionId, objectiveId: session.primaryObjectiveId, revision: session.status === 'ready' ? 1 : session.revision, scheduledStartAt: session.scheduledStartAt })
    }
  }
  if (guardActive) {
    const supersededSessionIds = new Set(sessions.map(session => session._id))
    for (const session of sessions) {
      if (retiredSessionIds.has(session._id)) continue
      if (!carriedStatuses.has(session.status)) continue
      await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, auditReasonCode: 'plan_superseded' })
      retiredSessionIds.add(session._id)
    }
    await fenceSessionContentGenerationJobs(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: plan.blueprintRevisionId,
      studyPlanRevisionId: plan._id,
      retiredSessionIds,
      reason: 'plan_reflow',
      now,
    })
    const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
    for (const obligation of activeObligations) {
      if (obligation.status !== 'materialized' || !obligation.studySessionId) continue
      const remappedSessionId = sessionIdRemap.get(obligation.studySessionId)
      if (!remappedSessionId) {
        if (supersededSessionIds.has(obligation.studySessionId)) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: learningVoid._id,
            replacementKind: 'plan_reflow',
            guardRevision: expectedGuardRevision ?? null,
            reasonCodes: ['obligation_remapping_unavailable'],
            blockingReferences: [{
              kind: 'earned_obligation',
              obligationId: obligation._id,
              obligationKind: obligation.obligationKind,
              status: 'materialized',
              blueprintRevisionId: obligation.blueprintRevisionId,
              objectiveId: obligation.objectiveId,
              ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
              ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
            }],
          }))
        }
        continue
      }
      assertRemappedObligationWindow({
        learningVoidId: learningVoid._id,
        expectedGuardRevision,
        obligation,
        window: remappedSessionWindows.get(remappedSessionId),
      })
      const rebound = await materializeEarnedObligation(pilotCtx, {
        userId,
        obligationId: obligation._id,
        studySessionId: remappedSessionId,
        now,
      })
      expectedGuardRevision = rebound.guardRevision
    }
  }
  if (plan.blueprintRevisionId) {
    const ordered = generationCandidates.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a.id).localeCompare(String(b.id))).slice(0, 2)
    await scheduleOrderedSessionContentJobs(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: plan.blueprintRevisionId,
      studyPlanRevisionId: successorId,
      expectedVoidRevision: learningVoid.revision,
      expectedBlueprintRecordRevision: plan.blueprintRecordRevision,
      now,
      teachingExecutionRef,
      sessions: ordered.map(session => ({
        id: session.id,
        objectiveId: session.objectiveId,
        revision: session.revision,
        idempotencyKey: `session-content:${successorId}:${session.id}`,
      })),
    })
  }
  const nextReflowAuthority = resolveNextReflowAuthority({
    guardActive,
    hasUnopenedCheckShells: sessions.length !== inventory.length,
    planRoot,
    plan,
    successorId,
    learningVoidId: learningVoid._id,
    expectedGuardRevision,
  })
  await ctx.db.patch(plan._id, { status: 'superseded', recordRevision: (plan.recordRevision ?? 0) + 1, updatedAt: now })
  await ctx.db.patch(planRoot._id, {
    activeRevisionId: successorId,
    reflowAuthority: nextReflowAuthority,
    updatedAt: now,
  })
  if (guardActive) {
    const pilotCtx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
    const handoff = await recordRevisionHandoffReceipt(pilotCtx, {
      userId,
      learningVoidId: learningVoid._id,
      command: 'plan_reflow',
      idempotencyKeyHash: handoffKeyHash!,
      requestDigest: handoffRequestDigest!,
      expectedGuardRevision: expectedGuardRevision!,
      ...(plan.blueprintRevisionId ? { previousBlueprintRevisionId: plan.blueprintRevisionId, nextBlueprintRevisionId: plan.blueprintRevisionId } : {}),
      previousPlanRevisionId: plan._id,
      nextPlanRevisionId: successorId,
      teachingEpochPin: teachingExecutionRef,
      now,
    })
    if (handoff.status === 'conflict') {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: learningVoid._id,
        replacementKind: 'plan_reflow',
        guardRevision: expectedGuardRevision ?? null,
        reasonCodes: [handoff.code],
      }))
    }
    if (handoff.status === 'committed') {
      await ctx.db.patch(successorId, { replacementGuardRevision: handoff.committedGuardRevision })
    }
  }
  const response = {
    successorPlanRevisionId: successorId,
    changedSessionIds: reflowResult.replacedSessionIds,
    preservedSessionIds: reflowResult.preservedSessionIds,
    recordRevision: 1,
  }
  await audit(ctx, { userId, learningVoidId: learningVoid._id, studyPlanRevisionId: successorId, reasonCode: 'future_incomplete_reflow_accepted', details: { ...response, parentRevisionId: plan._id }, nowUtcMs: now })
  await receipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'reflowFutureIncomplete', requestFingerprint, response, nowUtcMs: now, teachingExecutionRef })
  return response
}

export async function getPlanPreviewInTx(
  ctx: QueryCtx,
  studyPlanRevisionId: Id<'studyPlanRevisions'>,
  userId: string,
  guard: VersionedTeachingTxGuard,
) {
  const row = await ctx.db.get(studyPlanRevisionId)
  if (!row || row.userId !== userId) return null
  const studyPlan = await ctx.db.get(row.studyPlanId)
  const voidRow = await ctx.db.get(row.learningVoidId)
  const folder = voidRow ? await getLiveFolder(ctx, userId, voidRow.folderId) : null
  const blueprint = row.blueprintRevisionId ? await ctx.db.get(row.blueprintRevisionId) : null
  if (!studyPlan || studyPlan.userId !== userId || !voidRow || voidRow.userId !== userId
    || studyPlan.learningVoidId !== voidRow._id || !folder
    || (row.blueprintRevisionId && (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== voidRow._id))) return null
  const decision = guard.resolveContinue({
    rawRefs: [row.teachingExecutionRef, studyPlan.teachingExecutionRef, voidRow.teachingExecutionRef, ...(blueprint ? [blueprint.teachingExecutionRef] : [])],
    pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(studyPlan)
      && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  return decision.allowed ? projectPlanPreviewRow(row) : null
}

export {
  assertCalibrationWorkloadCurrent,
  buildSessionGenerationQueueBinding,
  createCalibratedFollowUpCapacityHook,
  deriveCalibrationWorkloadForOwner,
  resolveAuthoritativeSessionWorkloadForOwner,
  verifySessionGenerationQueueBinding,
}
