import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  applyLearnModelRouteToGenerateParams,
  emitLearnModelCostTelemetry,
  isObservedLearnModelCompatibleWithRequested,
  reconstructLearnModelRouteFromDispatchSnapshot,
  resolveLearnBaselineMasteryScorerModel,
  resolveLearnJobProviderModel,
  resolveLearnModelRoute,
  snapshotLearnModelRouteForDispatch,
  type ResolvedLearnModelRoute,
} from '../../server/utils/learn-model-router'
import { generateCompletion, type GenerateResponse } from '../../server/utils/ai-gateway'
import { resolveCertifiedOpenWeightR5Pair } from '../../server/utils/learn-open-weight-scorer'
import {
  LearnFolderEvidenceError,
  retrieveLearnV2TargetedFolderEvidence,
} from '../../server/utils/learn-v2-folder-evidence'
import { assertMeasurementScoringContract } from '../../server/utils/learn-v2-measurement-item-contract'
import {
  isLearnOpenWeightRoutingEnabled,
  LEARN_MODEL_ROUTING_VERSION,
  type LearnDispatchSlotRouteSnapshot,
} from '../../shared/learn-model-routing'
import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  validateLearnV2AssessmentContractV2,
  type LearnV2AssessmentContractV2,
} from '../../shared/learn-v2-blueprint'
import { learnCasePromptsMatch } from '../../shared/learn-v2-case-prompt'
import { learnAssessmentClockSchema } from '../../shared/learn-v2-delayed-check'
import { LearnBlueprintAuthorityError, LearnSessionContentInputError } from '../../shared/learn-v2-errors'
import { GENERATION_RESPONSE_INSTRUCTIONS, sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import { LEARN_V2_MASTERY_LADDER_LIMITS } from '../../shared/learn-v2-mastery-ladder'
import { localDateAt } from '../../shared/learn-v2-mastery'
import { MeasurementItemBoundsError } from '../../shared/learn-v2-measurement-item-limits'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../../shared/learn-v2-responses'
import { deriveDelayedCheckBudgetMinutes } from '../../shared/learn-v2-scheduling'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
  LEARN_V2_GENERATOR_VERSION_V2,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  computeSurfaceManifestDigest,
  normalizeAndValidateHeldOutApplicationOutput,
  validateLearnV2EntailmentDecisions,
  type LearnV2HeldOutApplicationCandidate,
} from '../../shared/learn-v2-session-content'
import { getLiveFolder } from './folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { patchOrdinaryLearnCheckClosure } from './learnV2PilotCheckDisposition'
import { defaultFollowUpWorkloadCapacityHook } from './learnV2ApplicationAuthority'
import {
  isLivePhaseDSessionContentProviderEnabled,
  materializeEarnedObligation,
  registerEarnedObligation,
} from './learnV2RevisionReplacement'
import { advancePublicationCatalog, normalizedInstructionalCaseFingerprints } from './learnV2ArtifactLineage'
import { grantLearnAssessmentDeliveryForOwner, readLearnAssessmentStateForOwner } from './learnV2AssessmentDelivery'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import type { LearnTodayTeachingProjection } from '../../shared/learn-v2-teaching-api'
import {
  buildTodayTeachingProjection,
  loadPhaseDSessionProjectionForOwner,
  resolveCallerPhaseDEligibility,
  shouldFailClosedOnPhaseDRecord,
} from './learnV2PhaseDCanvasProjection'
import { observeRootTeachingAccount } from './learnV2TeachingExecution'
import { computeLearnV2SupportManifestDigest } from './learnV2ContentEvidenceReady'
import { equalGroupsTeachingSolution } from './learnV2EqualGroupsPack'
import { hasLearnSessionReflowAuthority, readLearnSessionPlanAuthority, requireLearnActiveWorkPlan } from './learnV2FixedChecks'
import {
  buildFrozenHeldOutApplicationRequest,
  classifyProviderDispatchFailure,
  extractObservedProviderExecution,
} from './learnV2GenerationPayload'
import {
  getMasteryLadderStateForScope,
  resolvePhaseEMasteryLadderEpoch,
} from './learnV2MasteryLadder'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  MeasurementValidationError,
  computeMeasurementCorpusDigest,
  isTestOnlyMeasurementSession,
  measurementDigest,
  measurementItemAdapters,
  rebindUnaffectedSiblingInstructionalValidations,
  requireMeasurementCapability,
  sessionMeasurementScope,
} from './learnV2MeasurementItems'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { resolveApplicationScorerBinding } from './learnV2SessionApplication'
import { advanceLearnSessionBinding, getLearnSession, patchLearnSession } from './learnV2SessionStates'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { VersionedTeachingTxGuard } from './learnV2TeachingSlice4Guards'

const DELAYED_CHECK_PROVIDER_TIMEOUT_MS = 90_000
const DELAYED_CHECK_SCHEDULING_POLICY_VERSION = 'learn-v2.phase-e-delayed-schedule.v1'
const DELAYED_CHECK_PROTOCOL_VERSION = 'learn-v2.phase-e-mastery-ladder.v1'
const DELAYED_CHECK_ELIGIBILITY_POLICY_VERSION = 'learn-v2.phase-e-delayed-check.v1'
const MAX_EXISTING_CASES_READ = 256
const MAX_PRIOR_PLAN_SESSIONS_READ = 64
const MAX_PUBLISHED_HISTORY_READ = 64
const MAX_SESSION_CONTENT_REVISIONS_READ = 16
const MAX_CONTENT_BLOCKS_READ = 16

const DELAYED_ENTAILMENT_VERIFIER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'decisions'],
  properties: {
    version: { type: 'string', const: LEARN_V2_ENTAILMENT_VERIFIER_VERSION },
    decisions: {
      type: 'array',
      minItems: 1,
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['claimOrder', 'sourceSnapshotId', 'sourceExcerptId', 'decision', 'verifierVersion', 'confidence'],
        properties: {
          claimOrder: { type: 'integer', minimum: 0, maximum: 31 },
          sourceSnapshotId: { type: 'string', minLength: 1, maxLength: 200 },
          sourceExcerptId: { type: 'string', minLength: 1, maxLength: 200 },
          decision: { type: 'string', enum: ['entailed', 'not_entailed'] },
          verifierVersion: { type: 'string', const: LEARN_V2_ENTAILMENT_VERIFIER_VERSION },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const

export type PhaseEDelayedTestOnlyFolderSource = {
  alias: string
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  sourceExcerptId: Id<'learnSourceExcerpts'>
  documentId: string
  contentHash: string
  sourceRevision: string
}

export type PhaseEDelayedTestOnlySerializedInput = {
  delayedTestOnly: true
  primaryObjective: {
    alias: string
    objectiveId: string
    title: string
    capability: string
    depth: 'foundational' | 'working' | 'advanced'
  }
  assessmentContract: LearnV2AssessmentContractV2
  primarySources: Array<{
    alias: string
    sourceSnapshotId: string
    sourceExcerptId: string
    excerpt?: string
    excerptDigest: string
  }>
  folderSources: PhaseEDelayedTestOnlyFolderSource[]
  sourceAliases: Record<string, string>
  objectiveAliases: Record<string, string>
  forbiddenRawIds: string[]
  verifierModel: string
  attemptsUsed: number
  r2RouteSnapshot?: LearnDispatchSlotRouteSnapshot
}

export interface PhaseEDelayedPipelineBridge {
  leaseUnavailableStatus?: 'blocked' | 'unavailable'
  isLeaseUnavailable?: (error: unknown) => boolean
  markDispatch: (args: {
    providerRequestDigest: string
    briefPayloadDigest: string
    providerRequestBytes: number
    providerMaxRequestBytes: number
    providerMaxResponseBytes: number
    providerTimeoutMs: number
    providerPayloadPolicyVersion: string
    dispatchProtocolVersion?: 2
    dispatchRouteSnapshotR2?: LearnDispatchSlotRouteSnapshot
    providerModel?: string
  }) => Promise<
    | { status: 'ok' }
    | { status: 'stale', reason: string }
    | { status: 'blocked', reason?: string }
    | { status: 'unavailable' }
    | { status: 'route_changed', r2RouteSnapshot: LearnDispatchSlotRouteSnapshot, executionInputDigest?: string }
  >
  recordResponse: (args: {
    providerResponseId: string
    providerResponseModel: string
    providerRequestDigest: string
  }) => Promise<{ status: 'ok' | 'blocked' | 'unavailable' } | undefined>
  markVerifierDispatch: (args: {
    providerRequestDigest: string
    candidateDigest: string
    verifierRequestDigest: string
    verifierModel: string
    dispatchProtocolVersion?: 2
    dispatchRouteSnapshotR4?: LearnDispatchSlotRouteSnapshot
    verifierRouted?: boolean
  }) => Promise<
    | { status: 'ok' }
    | { status: 'stale', reason: string }
    | { status: 'blocked', reason?: string }
    | { status: 'unavailable' }
    | { status: 'route_changed', r4RouteSnapshot: LearnDispatchSlotRouteSnapshot }
  >
  commit: (args: {
    candidateJson: string
    verifierDecisionsJson: string
    providerRequestDigest: string
    candidateDigest: string
    verifierRequestDigest: string
    verifierResponseEnvelopeJson: string
    transientFolderEvidenceJson?: string
    verifierObservedModel?: string
  }) => Promise<{ status: string, sessionContentId?: Id<'sessionContent'> }>
  terminalize: (args: {
    reason: string
    sessionStatus: 'blocked' | 'generation_failed'
    reconciliationState: 'not_required' | 'required'
    providerRequestDigest?: string
    reconciliationRequestDigest?: string
    verifierRequestDigest?: string
    candidateDigest?: string
    verifierModel?: string
  }) => Promise<void>
}

export function isPhaseEDelayedTestOnlyJob(
  session: Pick<Doc<'studySessions'>, 'placementKind' | 'assessmentPurpose' | 'basisAttemptId' | 'teachingExecutionRef' | 'pilotScoped'>,
  job: Pick<Doc<'learnJobs'>, 'assessmentPurpose' | 'teachingExecutionRef' | 'pilotScoped'>,
): boolean {
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
  ) {
    return false
  }
  if (hasStoredPilotScope(session) || hasStoredPilotScope(job)) return false
  if (
    session.placementKind !== 'retained_review'
    || session.assessmentPurpose !== 'retained_transfer'
    || job.assessmentPurpose !== 'retained_transfer'
    || session.basisAttemptId === undefined
  ) {
    return false
  }
  return resolvePhaseEMasteryLadderEpoch([session.teachingExecutionRef, job.teachingExecutionRef]).active
}

export function isPhaseEDelayedTestOnlySession(
  session: Pick<Doc<'studySessions'>, 'placementKind' | 'assessmentPurpose' | 'assessmentOpportunityId' | 'basisAttemptId' | 'teachingExecutionRef' | 'pilotScoped'>,
): boolean {
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
    || !LEARN_MEASUREMENT_CAPABILITIES.delivery
  ) {
    return false
  }
  if (hasStoredPilotScope(session)) return false
  if (
    session.placementKind !== 'retained_review'
    || session.assessmentPurpose !== 'retained_transfer'
    || session.assessmentOpportunityId === undefined
    || session.basisAttemptId === undefined
  ) {
    return false
  }
  return resolvePhaseEMasteryLadderEpoch([session.teachingExecutionRef]).active
}

/**
 * After a Phase E Mastery Ladder pass commits, ensures a real scheduled delayed
 * test-only `retained_review` follow-up session exists at or after the required
 * UTC spacing window (24h after Pass 2 for the 3rd Independent check, or 7d/7d/30d
 * for Retained checks) and queues its isolated held-out generation job.
 * Short-circuits with zero DB reads when Phase E Mastery Ladder is inactive.
 */
export async function schedulePhaseEMasteryLadderDelayedFollowUpInTx(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    opportunity: Doc<'learnAssessmentOpportunities'>
    attemptId: Id<'masteryAttempts'>
    sourceIds: Id<'learnSourceSnapshots'>[]
    now: number
    timezone: string
    teachingRef?: StoredLearnTeachingExecutionRef
    scheduleContentGeneration: (args: {
      sessionId: Id<'studySessions'>
      expectedSessionRevision: number
      idempotencyKey: string
      plan: Doc<'studyPlanRevisions'>
      objective: Doc<'learnObjectives'>
      blueprint: Doc<'learnBlueprintRevisions'>
      voidRow: Doc<'learningVoids'>
    }) => Promise<void>
  },
): Promise<{ sessionId: Id<'studySessions'>, scheduledStartAt: number } | null> {
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
  ) {
    return null
  }
  const epoch = resolvePhaseEMasteryLadderEpoch([input.opportunity.teachingExecutionRef])
  if (!epoch.active) return null

  const ladder = await getMasteryLadderStateForScope(
    ctx,
    input.userId,
    input.blueprintRevisionId,
    input.objectiveId,
  )
  const record = ladder.record
  if (!record || record.evidenceAvailability !== 'available') return null

  let earliestStartAt: number | null = null
  let horizonDays: 7 | 30 = 7
  if (
    record.rung !== 'independent'
    && record.rung !== 'retained'
    && record.independentBasis.length === 2
  ) {
    earliestStartAt = record.independentBasis[1]!.acceptedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs
  }
  else if (
    record.rung === 'independent'
    && record.liveReadiness === true
    && record.independentAttainedAtUtcMs !== undefined
    && record.retainedBasis.length < 3
  ) {
    if (record.retainedBasis.length === 0) {
      earliestStartAt = record.independentAttainedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
    }
    else if (record.retainedBasis.length === 1) {
      earliestStartAt = record.retainedBasis[0]!.acceptedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
    }
    else {
      earliestStartAt = Math.max(
        record.retainedBasis[1]!.acceptedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs,
        record.retainedBasis[0]!.acceptedAtUtcMs + LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs,
      )
      horizonDays = 30
    }
  }
  if (earliestStartAt === null) return null

  const [plan, objective, blueprint, voidRow] = await Promise.all([
    ctx.db.get(input.studyPlanRevisionId),
    ctx.db.get(input.objectiveId),
    ctx.db.get(input.blueprintRevisionId),
    ctx.db.get(input.learningVoidId),
  ])
  if (
    !plan || !objective || !blueprint || !voidRow
    || plan.userId !== input.userId || objective.userId !== input.userId
    || blueprint.userId !== input.userId || voidRow.userId !== input.userId
    || !objective.assessmentContract || typeof objective.assessmentContract !== 'object'
    || objective.assessmentContract.version !== LEARN_V2_ASSESSMENT_V2_VERSION
  ) {
    return null
  }
  const activePlan = await requireLearnActiveWorkPlan(ctx, input.userId, plan, input.opportunity)
  const planSessions = await ctx.db.query('studySessions')
    .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', input.userId).eq('studyPlanRevisionId', activePlan._id))
    .take(256)

  const matchingRetained = planSessions.filter(row =>
    row.primaryObjectiveId === objective._id
    && row.placementKind === 'retained_review'
    && (row.status === 'planned' || row.status === 'ready')
    && row.scheduledStartAt >= earliestStartAt
    && sameStoredTeachingRef(row.teachingExecutionRef, input.teachingRef),
  ).sort((a, b) => a.scheduledStartAt - b.scheduledStartAt)

  const alreadyReady = matchingRetained.find(row => row.status === 'ready' && row.assessmentOpportunityId !== undefined)
  if (alreadyReady) {
    return { sessionId: alreadyReady._id, scheduledStartAt: alreadyReady.scheduledStartAt }
  }

  let targetSession = matchingRetained.find(row => row.status === 'planned') ?? null
  let expectedSessionRevision: number
  if (targetSession) {
    expectedSessionRevision = targetSession.revision
    if (targetSession.assessmentPurpose !== 'retained_transfer' || targetSession.basisAttemptId !== input.attemptId) {
      expectedSessionRevision = targetSession.revision + 1
      await patchLearnSession(ctx, targetSession._id, {
        assessmentPurpose: 'retained_transfer',
        basisAttemptId: input.attemptId,
        revision: expectedSessionRevision,
      })
      targetSession = (await getLearnSession(ctx, targetSession._id))!
    }
    const closeAt = Math.max(
      earliestStartAt + 14 * 86_400_000,
      targetSession.scheduledEndAt ?? (targetSession.scheduledStartAt + 60 * 60_000),
    )
    const [materializedObligations, unmaterializedObligations] = await Promise.all([
      ctx.db.query('learnEarnedObligations')
        .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
          q.eq('userId', input.userId).eq('blueprintRevisionId', blueprint._id).eq('status', 'materialized'))
        .take(64),
      ctx.db.query('learnEarnedObligations')
        .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
          q.eq('userId', input.userId).eq('blueprintRevisionId', blueprint._id).eq('status', 'earned_unmaterialized'))
        .take(64),
    ])
    const existingBound = materializedObligations.find(row =>
      row.objectiveId === objective._id
      && row.obligationKind === 'retained_check'
      && (row.studySessionId === targetSession!._id || row.basisAttemptId === input.attemptId),
    )
    if (existingBound) {
      if (existingBound.studySessionId !== targetSession._id) {
        await materializeEarnedObligation(ctx, {
          userId: input.userId,
          obligationId: existingBound._id,
          studySessionId: targetSession._id,
          openAt: targetSession.scheduledStartAt,
          closeAt,
          now: input.now,
        })
      }
      else if (existingBound.basisAttemptId !== input.attemptId || existingBound.openAt !== targetSession.scheduledStartAt || existingBound.closeAt !== closeAt) {
        await ctx.db.patch(existingBound._id, {
          basisAttemptId: input.attemptId,
          openAt: targetSession.scheduledStartAt,
          closeAt,
          updatedAt: input.now,
        })
      }
    }
    else {
      const existingUnmaterialized = unmaterializedObligations.find(row =>
        row.objectiveId === objective._id
        && row.obligationKind === 'retained_check'
        && row.basisAttemptId === input.attemptId,
      )
      if (existingUnmaterialized) {
        await materializeEarnedObligation(ctx, {
          userId: input.userId,
          obligationId: existingUnmaterialized._id,
          studySessionId: targetSession._id,
          openAt: targetSession.scheduledStartAt,
          closeAt,
          now: input.now,
        })
      }
      else {
        const { obligationId } = await registerEarnedObligation(ctx, {
          userId: input.userId,
          learningVoidId: voidRow._id,
          blueprintRevisionId: blueprint._id,
          objectiveId: objective._id,
          studyPlanId: activePlan.studyPlanId,
          obligationKind: 'retained_check',
          status: 'earned_unmaterialized',
          basisAttemptId: input.attemptId,
          firstIndependentLocalDate: localDateAt(input.now, input.timezone),
          timezone: input.timezone,
          horizonDays,
          openAt: earliestStartAt,
          closeAt,
          ...(input.teachingRef ? { teachingEpochPin: input.teachingRef } : {}),
          now: input.now,
        })
        await materializeEarnedObligation(ctx, {
          userId: input.userId,
          obligationId,
          studySessionId: targetSession._id,
          openAt: targetSession.scheduledStartAt,
          closeAt,
          now: input.now,
        })
      }
    }
  }
  else {
    const durationMinutes = deriveDelayedCheckBudgetMinutes(objective.estimatedMinutes)
    const earliestLocalDate = localDateAt(earliestStartAt, input.timezone)
    const closeAt = earliestStartAt + 14 * 86_400_000
    const { obligationId } = await registerEarnedObligation(ctx, {
      userId: input.userId,
      learningVoidId: voidRow._id,
      blueprintRevisionId: blueprint._id,
      objectiveId: objective._id,
      studyPlanId: activePlan.studyPlanId,
      obligationKind: 'retained_check',
      status: 'earned_unmaterialized',
      basisAttemptId: input.attemptId,
      firstIndependentLocalDate: localDateAt(input.now, input.timezone),
      timezone: input.timezone,
      horizonDays,
      openAt: earliestStartAt,
      closeAt,
      ...(input.teachingRef ? { teachingEpochPin: input.teachingRef } : {}),
      now: input.now,
    })
    const decision = await defaultFollowUpWorkloadCapacityHook(ctx, {
      userId: input.userId,
      kind: 'retained_review',
      followUpReason: 'retained_check',
      plan: activePlan,
      objective,
      blueprint,
      voidRow,
      earliestStartAt,
      earliestLocalDate,
      timezone: input.timezone,
      durationMinutes,
      now: input.now,
    })
    if (!decision.feasible) return null
    const teachingPatch = input.teachingRef ? { teachingExecutionRef: input.teachingRef } : {}
    const sessionId = await ctx.db.insert('studySessions', {
      userId: input.userId,
      studyPlanRevisionId: activePlan._id,
      primaryObjectiveId: objective._id,
      status: 'planned',
      revision: 1,
      scheduledStartAt: decision.startUtcMs,
      scheduledEndAt: decision.endUtcMs,
      timezone: input.timezone,
      placementKind: 'retained_review',
      schedulingPriority: 'overdue_retained_review',
      schedulerVersion: 'learn-v2.mastery-followup.v2',
      effectiveDurationMinutes: decision.durationMinutes,
      originalEstimatedMinutes: objective.estimatedMinutes ?? 30,
      workloadTreatment: 'standard',
      teachingPurpose: 'review',
      followUpReason: 'scheduled_review',
      basisAttemptId: input.attemptId,
      assessmentPurpose: 'retained_transfer',
      placementId: `mastery-ladder-followup:${input.attemptId}`,
      auditReasonCode: `mastery_ladder_followup:${input.attemptId}`,
      ...teachingPatch,
    })
    await materializeEarnedObligation(ctx, {
      userId: input.userId,
      obligationId,
      studySessionId: sessionId,
      openAt: decision.startUtcMs,
      closeAt: Math.max(closeAt, decision.endUtcMs),
      now: input.now,
    })
    targetSession = (await getLearnSession(ctx, sessionId))!
    expectedSessionRevision = 1
  }

  const idempotencyKey = `phase-e-delayed-check:${targetSession._id}:${expectedSessionRevision}`
  const existingJobs = await ctx.db.query('learnJobs')
    .withIndex('by_userId_and_idempotencyKey', q =>
      q.eq('userId', input.userId).eq('idempotencyKey', idempotencyKey))
    .take(2)
  const existingJob = existingJobs.find(row => row.type === 'session_content_generation') ?? null
  if (!existingJob) {
    await input.scheduleContentGeneration({
      sessionId: targetSession._id,
      expectedSessionRevision,
      idempotencyKey,
      plan: activePlan,
      objective,
      blueprint,
      voidRow,
    })
  }
  return { sessionId: targetSession._id, scheduledStartAt: targetSession.scheduledStartAt }
}

export async function verifyPhaseEDelayedTestOnlyBasisAttempt(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
  blueprint: Doc<'learnBlueprintRevisions'>,
): Promise<Doc<'masteryAttempts'>> {
  if (!session.basisAttemptId) {
    throw new LearnSessionContentInputError('assessment_opportunity_unavailable')
  }
  const basis = await ctx.db.get(session.basisAttemptId)
  if (
    !basis
    || basis.userId !== userId
    || basis.blueprintRevisionId !== blueprint._id
    || basis.objectiveId !== session.primaryObjectiveId
    || !sameStoredTeachingRef(session.teachingExecutionRef, basis.teachingExecutionRef)
  ) {
    throw new LearnSessionContentInputError('assessment_opportunity_unavailable')
  }
  return basis
}

async function loadDelayedTestOnlyPrimaryEvidence(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
  sourceIds: readonly Id<'learnSourceSnapshots'>[],
  transientPrimaryExcerpts?: ReadonlyMap<string, string>,
) {
  if (!sourceIds.length || sourceIds.length > 64 || new Set(sourceIds.map(String)).size !== sourceIds.length) {
    throw new LearnSessionContentInputError('evidence_unavailable')
  }
  const primarySources: PhaseEDelayedTestOnlySerializedInput['primarySources'] = []
  const folderSources: PhaseEDelayedTestOnlyFolderSource[] = []
  const sourceAliases: Record<string, string> = {}
  const evidenceBySnapshotId = new Map<string, { sourceExcerptId: Id<'learnSourceExcerpts'>, excerptText: string }>()

  for (const sourceId of sourceIds) {
    const [source, linked, excerpt] = await Promise.all([
      ctx.db.get(sourceId),
      ctx.db.query('learnObjectiveSources')
        .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
          q.eq('userId', userId).eq('objectiveId', objectiveId).eq('sourceSnapshotId', sourceId))
        .first(),
      ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
          q.eq('userId', userId).eq('sourceSnapshotId', sourceId).eq('evidencePurgedAt', undefined))
        .first(),
    ])
    if (
      !source
      || source.userId !== userId
      || source.learningVoidId !== learningVoidId
      || !linked
      || linked.coverage === 'gap'
      || source.status !== 'user_accepted'
      || source.effectiveStatus !== 'user_accepted'
      || source.conflictStatus !== 'clear'
      || source.evidencePurgedAt !== undefined
      || source.rightsStatus === 'prohibited'
      || !excerpt
      || excerpt.userId !== userId
      || excerpt.evidencePurgedAt !== undefined
      || excerpt.rightsStatus === 'prohibited'
    ) {
      throw new LearnSessionContentInputError('evidence_unavailable')
    }
    const identity = await ctx.db.get(source.sourceIdentityId)
    if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId || identity.tombstonedAt !== undefined) {
      throw new LearnSessionContentInputError('evidence_unavailable')
    }
    if (source.rightsStatus === 'permitted' && await isDownstreamPublicSourceWithdrawn(ctx, source, identity)) {
      throw new LearnSessionContentInputError('evidence_unavailable')
    }
    if (!await sourceBodyAvailable(ctx, userId, source._id)) {
      throw new LearnSessionContentInputError('evidence_unavailable')
    }

    const alias = `src_${String(primarySources.length + 1).padStart(2, '0')}`
    sourceAliases[alias] = String(sourceId)
    const storedText = source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted'
      ? excerpt.excerpt?.trim() || ''
      : ''
    if (storedText) {
      primarySources.push({
        alias,
        sourceSnapshotId: String(sourceId),
        sourceExcerptId: String(excerpt._id),
        excerpt: storedText,
        excerptDigest: sha256LearnDigest(storedText),
      })
      evidenceBySnapshotId.set(String(sourceId), { sourceExcerptId: excerpt._id, excerptText: storedText })
      continue
    }
    if (
      identity.origin !== 'folder_document'
      || !identity.folderDocumentId
      || typeof source.contentHash !== 'string'
      || !source.contentHash.trim()
      || typeof source.sourceRevision !== 'string'
      || !source.sourceRevision.trim()
    ) {
      throw new LearnSessionContentInputError('evidence_unavailable')
    }
    const transientText = transientPrimaryExcerpts?.get(alias)?.trim() || ''
    folderSources.push({
      alias,
      sourceSnapshotId: sourceId,
      sourceExcerptId: excerpt._id,
      documentId: String(identity.folderDocumentId),
      contentHash: source.contentHash,
      sourceRevision: source.sourceRevision,
    })
    primarySources.push({
      alias,
      sourceSnapshotId: String(sourceId),
      sourceExcerptId: String(excerpt._id),
      ...(transientText ? { excerpt: transientText, excerptDigest: sha256LearnDigest(transientText) } : { excerptDigest: '' }),
    })
    evidenceBySnapshotId.set(String(sourceId), { sourceExcerptId: excerpt._id, excerptText: transientText })
  }

  return { primarySources, folderSources, sourceAliases, evidenceBySnapshotId }
}

export async function loadPhaseEDelayedTestOnlyInputForOwner(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  input: {
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    learningVoid: Doc<'learningVoids'>
  },
  job: Doc<'learnJobs'>,
): Promise<{
  serialized: PhaseEDelayedTestOnlySerializedInput
  compatSources: Array<{
    alias: string
    sourceSnapshotId: Id<'learnSourceSnapshots'>
    sourceExcerptId: Id<'learnSourceExcerpts'>
    excerpt?: string
    folderEvidence?: { documentId: string, contentHash: string, sourceRevision: string }
  }>
}> {
  if (!isPhaseEDelayedTestOnlyJob(input.session, job)) {
    throw new LearnSessionContentInputError('assessment_opportunity_unavailable')
  }
  await verifyPhaseEDelayedTestOnlyBasisAttempt(ctx, userId, input.session, input.blueprint)
  try {
    await requireMeasurementCapability(ctx, userId)
  }
  catch {
    throw new LearnSessionContentInputError('unknown_history')
  }

  const objective = await ctx.db.get(input.session.primaryObjectiveId)
  if (!objective || objective.userId !== userId || objective.blueprintRevisionId !== input.blueprint._id || !objective.assessmentContract) {
    throw new LearnSessionContentInputError('objective_rubric_unavailable')
  }
  let v2Contract: LearnV2AssessmentContractV2
  try {
    v2Contract = validateLearnV2AssessmentContractV2(objective.assessmentContract, 'delayed_check')
  }
  catch {
    throw new LearnSessionContentInputError('objective_rubric_unavailable')
  }

  const { primarySources, folderSources, sourceAliases } = await loadDelayedTestOnlyPrimaryEvidence(
    ctx,
    userId,
    input.learningVoid._id,
    objective._id,
    job.dispatchSupportingSourceSnapshotIds ?? [],
  )
  const objectiveAlias = 'obj_01'
  const objectiveAliases: Record<string, string> = { [objectiveAlias]: String(objective._id) }
  const forbiddenRawIds = [
    userId,
    String(input.learningVoid._id),
    String(input.blueprint._id),
    String(input.plan._id),
    String(input.session._id),
    String(objective._id),
    ...primarySources.flatMap(src => [src.sourceSnapshotId, src.sourceExcerptId]),
  ]

  const r2Route = isLearnOpenWeightRoutingEnabled()
    ? resolveLearnModelRoute('R2_session_content', { legacyModel: job.providerModel ?? '' })
    : null
  const r2RouteSnapshot = r2Route?.mode === 'open_weight_default'
    ? snapshotLearnModelRouteForDispatch(r2Route)
    : undefined

  const serialized: PhaseEDelayedTestOnlySerializedInput = {
    delayedTestOnly: true,
    primaryObjective: {
      alias: objectiveAlias,
      objectiveId: String(objective._id),
      title: objective.title,
      capability: objective.capability ?? '',
      depth: objective.depth ?? 'working',
    },
    assessmentContract: v2Contract,
    primarySources,
    folderSources,
    sourceAliases,
    objectiveAliases,
    forbiddenRawIds,
    verifierModel: (
      process.env.LEARN_V2_ENTAILMENT_VERIFIER_MODEL?.trim()
      || process.env.LEARN_V2_SESSION_CONTENT_MODEL?.trim()
      || job.providerModel?.trim()
      || ''
    ),
    attemptsUsed: job.attempts ?? 0,
    ...(r2RouteSnapshot ? { r2RouteSnapshot } : {}),
  }

  const folderByAlias = new Map(folderSources.map(item => [item.alias, item]))
  const compatSources = primarySources.map((src) => {
    const folderItem = folderByAlias.get(src.alias)
    return {
      alias: src.alias,
      sourceSnapshotId: src.sourceSnapshotId as Id<'learnSourceSnapshots'>,
      sourceExcerptId: src.sourceExcerptId as Id<'learnSourceExcerpts'>,
      ...(src.excerpt ? { excerpt: src.excerpt } : {}),
      ...(folderItem
        ? {
            folderEvidence: {
              documentId: folderItem.documentId,
              contentHash: folderItem.contentHash,
              sourceRevision: folderItem.sourceRevision,
            },
          }
        : {}),
    }
  })

  return { serialized, compatSources }
}

/**
 * Live pre-dispatch authority check for Phase E delayed test-only jobs at BOTH Call 2
 * (held-out prompt generation) and Call 3 (R4 entailment verification). Rechecks live
 * Phase E capability policy, active void/folder/blueprint/plan, basis attempt, v2 rubric,
 * measurement capability, and live T0 source rights/excerpts before ANY provider call.
 */
export async function verifyPhaseEDelayedTestOnlyDispatchAuthorityInTx(
  ctx: MutationCtx,
  args: {
    userId: string
    job: Doc<'learnJobs'>
  },
): Promise<{ ok: true } | { ok: false, reason: string }> {
  const { userId, job } = args
  if (!job.studySessionId) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  const session = await getLearnSession(ctx, job.studySessionId)
  if (!session || session.userId !== userId) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  if (!isPhaseEDelayedTestOnlyJob(session, job)) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== userId || !plan.blueprintRevisionId) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  const [stable, blueprint, learningVoid] = await Promise.all([
    ctx.db.get(plan.studyPlanId),
    ctx.db.get(plan.blueprintRevisionId),
    ctx.db.get(plan.learningVoidId),
  ])
  if (
    !stable || stable.userId !== userId
    || !blueprint || blueprint.userId !== userId
    || !learningVoid || learningVoid.userId !== userId
    || learningVoid.status === 'archived'
  ) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder) {
    return { ok: false, reason: 'evidence_unavailable' }
  }
  if (
    (stable.activeRevisionId !== plan._id || plan.status !== 'accepted')
    && !(await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
  ) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  if (blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision) {
    return { ok: false, reason: 'assessment_opportunity_unavailable' }
  }
  try {
    await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  }
  catch (error) {
    if (error instanceof LearnBlueprintAuthorityError) {
      return { ok: false, reason: 'assessment_opportunity_unavailable' }
    }
    throw error
  }
  try {
    await verifyPhaseEDelayedTestOnlyBasisAttempt(ctx, userId, session, blueprint)
  }
  catch (error) {
    if (error instanceof LearnSessionContentInputError) {
      return { ok: false, reason: error.message }
    }
    throw error
  }
  try {
    await requireMeasurementCapability(ctx, userId)
  }
  catch (error) {
    if (error instanceof MeasurementValidationError) {
      return { ok: false, reason: 'unknown_history' }
    }
    throw error
  }
  const objective = await ctx.db.get(session.primaryObjectiveId)
  if (!objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprint._id || !objective.assessmentContract) {
    return { ok: false, reason: 'objective_rubric_unavailable' }
  }
  try {
    validateLearnV2AssessmentContractV2(objective.assessmentContract, 'delayed_check')
  }
  catch {
    return { ok: false, reason: 'objective_rubric_unavailable' }
  }
  try {
    await loadDelayedTestOnlyPrimaryEvidence(
      ctx,
      userId,
      learningVoid._id,
      objective._id,
      job.dispatchSupportingSourceSnapshotIds ?? [],
    )
  }
  catch (error) {
    if (error instanceof LearnSessionContentInputError) {
      return { ok: false, reason: error.message }
    }
    throw error
  }
  return { ok: true }
}

export async function executePhaseEDelayedTestOnlyPipeline(input: {
  tokenIdentifier: string
  delayedInput: PhaseEDelayedTestOnlySerializedInput
  sessionContentRoute: ResolvedLearnModelRoute
  bridge: PhaseEDelayedPipelineBridge
}): Promise<{ status: string, sessionContentId?: Id<'sessionContent'> }> {
  const { delayedInput, bridge } = input
  let sessionContentRoute = delayedInput.r2RouteSnapshot
    ? reconstructLearnModelRouteFromDispatchSnapshot(delayedInput.r2RouteSnapshot)
    : input.sessionContentRoute
  const leaseUnavailableStatus = bridge.leaseUnavailableStatus ?? 'blocked'
  const checkLeaseUnavailable = bridge.isLeaseUnavailable ?? (() => false)

  let primarySources = delayedInput.primarySources
  let transientFolderEvidenceJson: string | undefined
  if (delayedInput.folderSources.length > 0) {
    const existingExcerptChars = primarySources.reduce((sum, item) => sum + (item.excerpt?.length ?? 0), 0)
    try {
      const targeted = await retrieveLearnV2TargetedFolderEvidence({
        userId: input.tokenIdentifier,
        primary: {
          objective: {
            title: delayedInput.primaryObjective.title,
            capability: delayedInput.primaryObjective.capability,
          },
          sources: delayedInput.folderSources.map(({ alias, documentId, contentHash, sourceRevision }) => ({
            alias,
            documentId,
            contentHash,
            sourceRevision,
          })),
        },
        retrieval: null,
        existingExcerptChars,
        signal: AbortSignal.timeout(DELAYED_CHECK_PROVIDER_TIMEOUT_MS),
      })
      if (!targeted.ok) {
        await bridge.terminalize({
          reason: targeted.errorCode,
          sessionStatus: 'blocked',
          reconciliationState: 'not_required',
        })
        return { status: 'blocked' }
      }
      const primaryFolderMap: Record<string, string> = {}
      primarySources = primarySources.map((src) => {
        if (src.excerpt?.trim()) return src
        const fetched = targeted.primaryExcerpts.get(src.alias)?.trim() ?? ''
        if (fetched) {
          primaryFolderMap[src.alias] = fetched
          return { ...src, excerpt: fetched, excerptDigest: sha256LearnDigest(fetched) }
        }
        return src
      })
      transientFolderEvidenceJson = JSON.stringify({ primary: primaryFolderMap, retrieval: {} })
    }
    catch (error) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnFolderEvidenceError)) throw error
      await bridge.terminalize({
        reason: 'evidence_unavailable',
        sessionStatus: 'blocked',
        reconciliationState: 'not_required',
      })
      return { status: 'blocked' }
    }
  }

  if (primarySources.some(src => !src.excerpt?.trim())) {
    await bridge.terminalize({
      reason: 'evidence_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
    })
    return { status: 'blocked' }
  }

  // Isolated Call 2 ONLY: ZERO teaching blocks, ZERO Learner Brief, ZERO private rubric criteria.
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
  ) {
    await bridge.terminalize({
      reason: 'assessment_opportunity_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
    })
    return { status: 'blocked' }
  }
  let frozenAppGenResult: Extract<ReturnType<typeof buildFrozenHeldOutApplicationRequest>, { ok: true }> | null = null
  for (let routeAttempt = 0; routeAttempt < 4; routeAttempt++) {
    const providerModel = sessionContentRoute.model.trim()
    if (!providerModel) {
      await bridge.terminalize({
        reason: 'provider_unavailable',
        sessionStatus: 'generation_failed',
        reconciliationState: 'not_required',
      })
      return { status: 'generation_failed' }
    }
    const frozenAttempt = buildFrozenHeldOutApplicationRequest({
      requestedModel: providerModel,
      modelRoute: sessionContentRoute,
      purpose: 'review',
      workload: 'standard',
      primaryObjective: {
        alias: delayedInput.primaryObjective.alias,
        title: delayedInput.primaryObjective.title,
        capability: delayedInput.primaryObjective.capability,
        depth: delayedInput.primaryObjective.depth,
      },
      assessmentContract: {
        version: LEARN_V2_ASSESSMENT_V2_VERSION,
        kind: delayedInput.assessmentContract.kind,
        responseFormat: delayedInput.assessmentContract.responseFormat,
        instructions: GENERATION_RESPONSE_INSTRUCTIONS[delayedInput.assessmentContract.responseFormat],
      },
      primarySources: primarySources.map(src => ({
        alias: src.alias,
        excerpt: src.excerpt!,
        excerptDigest: src.excerptDigest,
      })),
      remediationConstraint: null,
      forbiddenRawIds: delayedInput.forbiddenRawIds,
      signal: AbortSignal.timeout(DELAYED_CHECK_PROVIDER_TIMEOUT_MS),
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenAttempt.ok) {
      await bridge.terminalize({
        reason: frozenAttempt.failureReason,
        sessionStatus: 'blocked',
        reconciliationState: 'not_required',
      })
      return { status: 'blocked' }
    }
    const r2DispatchSnapshot = sessionContentRoute.mode === 'open_weight_default'
      ? snapshotLearnModelRouteForDispatch(sessionContentRoute)
      : undefined
    let dispatchMark: Awaited<ReturnType<PhaseEDelayedPipelineBridge['markDispatch']>>
    try {
      dispatchMark = await bridge.markDispatch({
        providerRequestDigest: frozenAttempt.frozen.requestDigest,
        briefPayloadDigest: frozenAttempt.frozen.requestDigest,
        providerRequestBytes: frozenAttempt.frozen.wireRequestBytes,
        providerMaxRequestBytes: frozenAttempt.frozen.maxRequestBytes,
        providerMaxResponseBytes: frozenAttempt.frozen.requestedExecution.maxResponseBytes,
        providerTimeoutMs: frozenAttempt.frozen.requestedExecution.timeoutMs,
        providerPayloadPolicyVersion: frozenAttempt.frozen.policyVersion,
        dispatchProtocolVersion: 2,
        ...(r2DispatchSnapshot !== undefined ? { dispatchRouteSnapshotR2: r2DispatchSnapshot } : {}),
        ...(sessionContentRoute.mode !== 'legacy_passthrough' ? { providerModel } : {}),
      })
    }
    catch (error) {
      if (checkLeaseUnavailable(error)) return { status: leaseUnavailableStatus }
      throw error
    }
    if (dispatchMark.status === 'ok') {
      frozenAppGenResult = frozenAttempt
      break
    }
    if (dispatchMark.status === 'route_changed') {
      sessionContentRoute = reconstructLearnModelRouteFromDispatchSnapshot(dispatchMark.r2RouteSnapshot)
      continue
    }
    if (dispatchMark.status === 'unavailable') return { status: 'unavailable' }
    return { status: 'blocked' }
  }
  if (!frozenAppGenResult) {
    await bridge.terminalize({
      reason: 'provider_unavailable',
      sessionStatus: 'generation_failed',
      reconciliationState: 'not_required',
    })
    return { status: 'generation_failed' }
  }

  let appGenResponse: GenerateResponse
  try {
    appGenResponse = await generateCompletion(frozenAppGenResult.frozen.generateParams)
    emitLearnModelCostTelemetry(sessionContentRoute, appGenResponse)
  }
  catch (error) {
    const classified = classifyProviderDispatchFailure({
      stage: 'generator_dispatched',
      error,
      frozenRequestDigest: frozenAppGenResult.frozen.requestDigest,
      requestedExecution: frozenAppGenResult.frozen.requestedExecution,
      attemptsUsed: delayedInput.attemptsUsed,
    })
    await bridge.terminalize({
      reason: classified.gatewayFailureKind === 'not_dispatched' ? 'provider_unavailable' : classified.failureReason,
      sessionStatus: classified.sessionStatus,
      reconciliationState: classified.reconciliationState,
      providerRequestDigest: classified.preservedRequestDigest,
      ...(classified.reconciliationState === 'required' ? { reconciliationRequestDigest: classified.preservedRequestDigest } : {}),
    })
    return { status: classified.sessionStatus }
  }

  const observedAppGen = extractObservedProviderExecution('generator', appGenResponse, Date.now())
  if (!observedAppGen.ok) {
    await bridge.terminalize({
      reason: 'reconciliation_required',
      sessionStatus: 'blocked',
      reconciliationState: 'required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      reconciliationRequestDigest: frozenAppGenResult.frozen.requestDigest,
    })
    return { status: 'blocked' }
  }
  if (!isObservedLearnModelCompatibleWithRequested(sessionContentRoute.model.trim(), observedAppGen.observed.observedModel)) {
    await bridge.terminalize({
      reason: 'protected_payload_blocked',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
    })
    return { status: 'blocked' }
  }

  try {
    const rec = await bridge.recordResponse({
      providerResponseId: observedAppGen.observed.responseId,
      providerResponseModel: observedAppGen.observed.observedModel,
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
    })
    if (rec && rec.status !== 'ok') return { status: rec.status }
  }
  catch (error) {
    if (checkLeaseUnavailable(error)) return { status: leaseUnavailableStatus }
    throw error
  }

  let heldOut: LearnV2HeldOutApplicationCandidate
  let rawHeldOutJson: unknown
  try {
    rawHeldOutJson = JSON.parse(appGenResponse.choices?.[0]?.message?.content ?? '') as unknown
    heldOut = normalizeAndValidateHeldOutApplicationOutput(rawHeldOutJson, {
      primaryObjectiveId: delayedInput.primaryObjective.objectiveId,
      sourceAliases: new Map(Object.entries(delayedInput.sourceAliases)),
      objectiveAliases: new Map(Object.entries(delayedInput.objectiveAliases)),
      acceptedPrimarySourceSnapshotIds: primarySources.map(src => src.sourceSnapshotId),
      expectedPurpose: 'review',
      failedCaseAlias: null,
    })
  }
  catch {
    await bridge.terminalize({
      reason: 'candidate_invalid',
      sessionStatus: 'generation_failed',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
    })
    return { status: 'generation_failed' }
  }

  const candidateDigest = sha256LearnDigest(heldOut)
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
  ) {
    await bridge.terminalize({
      reason: 'assessment_opportunity_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      candidateDigest,
    })
    return { status: 'blocked' }
  }
  if (sessionContentRoute.mode !== 'legacy_passthrough' && !isLearnOpenWeightRoutingEnabled()) {
    await bridge.terminalize({
      reason: 'provider_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      candidateDigest,
    })
    return { status: 'blocked' }
  }

  // Isolated Call 3: Entailment verification of every T0 claim in the held-out delayed prompt.
  let verifierRoute = resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: delayedInput.verifierModel })
  let verifierRequestDigest = ''
  let verifierParams: Parameters<typeof generateCompletion>[0] | null = null
  for (let routeAttempt = 0; routeAttempt < 4; routeAttempt++) {
    const verifierModel = verifierRoute.model.trim()
    if (!verifierModel) {
      await bridge.terminalize({
        reason: 'provider_unavailable',
        sessionStatus: 'blocked',
        reconciliationState: 'not_required',
        providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
        candidateDigest,
      })
      return { status: 'blocked' }
    }
    const verifierPayload = {
      version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
      objective: {
        title: delayedInput.primaryObjective.title,
        capability: delayedInput.primaryObjective.capability,
      },
      prompt: heldOut.surface.canonicalText,
      claims: heldOut.claims.map(claim => ({
        order: claim.order,
        claim: claim.claim,
        supportSourceSnapshotIds: claim.supportSourceSnapshotIds,
      })),
      sources: primarySources.map(src => ({
        sourceSnapshotId: src.sourceSnapshotId,
        sourceExcerptId: src.sourceExcerptId,
        excerpt: src.excerpt!,
      })),
    }
    verifierRequestDigest = sha256LearnDigest({
      verifierModel,
      version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
      verifierPayload,
    })
    const r4DispatchSnapshot = verifierRoute.mode === 'open_weight_default'
      ? snapshotLearnModelRouteForDispatch(verifierRoute)
      : undefined
    let verifierMark: Awaited<ReturnType<PhaseEDelayedPipelineBridge['markVerifierDispatch']>>
    try {
      verifierMark = await bridge.markVerifierDispatch({
        providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
        candidateDigest,
        verifierRequestDigest,
        verifierModel,
        dispatchProtocolVersion: 2,
        ...(r4DispatchSnapshot !== undefined ? { dispatchRouteSnapshotR4: r4DispatchSnapshot } : {}),
        ...(verifierRoute.mode !== 'legacy_passthrough' ? { verifierRouted: true } : {}),
      })
    }
    catch (error) {
      if (checkLeaseUnavailable(error)) return { status: leaseUnavailableStatus }
      throw error
    }
    if (verifierMark.status === 'ok') {
      verifierParams = applyLearnModelRouteToGenerateParams({
        model: verifierModel,
        temperature: 0,
        max_tokens: 4_000,
        maxAttempts: 1,
        allowProviderFallbacks: false,
        jsonSchema: {
          name: 'learn_v2_delayed_entailment_v1',
          strict: true,
          schema: DELAYED_ENTAILMENT_VERIFIER_SCHEMA,
        },
        signal: AbortSignal.timeout(DELAYED_CHECK_PROVIDER_TIMEOUT_MS),
        messages: [
          {
            role: 'system',
            content: 'Verify whether each delayed assessment claim is entailed by its cited source excerpt. Return strict JSON matching the schema.',
          },
          {
            role: 'user',
            content: JSON.stringify(verifierPayload),
          },
        ],
      }, verifierRoute)
      break
    }
    if (verifierMark.status === 'route_changed') {
      verifierRoute = reconstructLearnModelRouteFromDispatchSnapshot(verifierMark.r4RouteSnapshot)
      continue
    }
    if (verifierMark.status === 'unavailable') return { status: 'unavailable' }
    return { status: 'blocked' }
  }

  if (!verifierParams) {
    await bridge.terminalize({
      reason: 'provider_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      candidateDigest,
    })
    return { status: 'blocked' }
  }

  let verifierResponse: GenerateResponse
  try {
    verifierResponse = await generateCompletion(verifierParams)
    emitLearnModelCostTelemetry(verifierRoute, verifierResponse)
  }
  catch {
    await bridge.terminalize({
      reason: 'entailment_verification_failed',
      sessionStatus: 'generation_failed',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      verifierRequestDigest,
      candidateDigest,
      verifierModel: verifierRoute.model.trim(),
    })
    return { status: 'generation_failed' }
  }

  const observedVerifier = extractObservedProviderExecution('verifier', verifierResponse, Date.now())
  const verifierContent = verifierResponse.choices?.[0]?.message?.content
  if (
    !observedVerifier.ok
    || typeof verifierContent !== 'string'
    || !verifierContent.trim()
    || observedVerifier.observed.responseId === observedAppGen.observed.responseId
    || !isObservedLearnModelCompatibleWithRequested(verifierRoute.model.trim(), observedVerifier.observed.observedModel)
  ) {
    await bridge.terminalize({
      reason: 'entailment_verification_failed',
      sessionStatus: 'generation_failed',
      reconciliationState: 'not_required',
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      verifierRequestDigest,
      candidateDigest,
      verifierModel: verifierRoute.model.trim(),
    })
    return { status: 'generation_failed' }
  }

  const verifierResponseEnvelopeJson = JSON.stringify({
    id: observedVerifier.observed.responseId,
    model: observedVerifier.observed.observedModel,
    verifiedAt: Date.now(),
  })

  try {
    return await bridge.commit({
      candidateJson: JSON.stringify({ delayedTestOnly: true, rawHeldOut: rawHeldOutJson }),
      verifierDecisionsJson: verifierContent,
      providerRequestDigest: frozenAppGenResult.frozen.requestDigest,
      candidateDigest,
      verifierRequestDigest,
      verifierResponseEnvelopeJson,
      ...(transientFolderEvidenceJson !== undefined ? { transientFolderEvidenceJson } : {}),
      verifierObservedModel: observedVerifier.observed.observedModel,
    })
  }
  catch (error) {
    if (checkLeaseUnavailable(error)) return { status: leaseUnavailableStatus }
    throw error
  }
}

export async function commitPhaseEDelayedTestOnlyAtomically(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    job: Doc<'learnJobs'>
    input: {
      session: Doc<'studySessions'>
      plan: Doc<'studyPlanRevisions'>
      blueprint: Doc<'learnBlueprintRevisions'>
      learningVoid: Doc<'learningVoids'>
    }
    candidateJson: string
    verifierDecisionsJson: string
    providerRequestDigest?: string
    verifierRequestDigest?: string
    verifierResponseEnvelopeJson?: string
    transientFolderEvidenceJson?: string
    verifierObservedModel?: string
    teachingPatch: { teachingExecutionRef?: StoredLearnTeachingExecutionRef }
    isLiveProviderEnabled: (job: Pick<Doc<'learnJobs'>, 'providerEnabled'>) => boolean
    insertPublishedSessionContentRow: (ctx: MutationCtx, row: Record<string, unknown>) => Promise<Id<'sessionContent'>>
    failAndTerminalize: (reason: string, sessionStatus: 'blocked' | 'generation_failed') => Promise<{ status: 'blocked' | 'generation_failed' }>
  },
): Promise<{ status: 'ready', sessionContentId: Id<'sessionContent'> } | { status: 'blocked' | 'generation_failed' }> {
  const { job, input } = args
  const now = Date.now()
  if (!isPhaseEDelayedTestOnlyJob(input.session, job)) {
    return await args.failAndTerminalize('assessment_opportunity_unavailable', 'blocked')
  }
  if (!args.isLiveProviderEnabled(job)) {
    return await args.failAndTerminalize('provider_unavailable', 'blocked')
  }
  if (!job.providerResponseId?.trim() || !job.providerResponseModel?.trim()) {
    return await args.failAndTerminalize('provider_unavailable', 'blocked')
  }

  let basisAttempt: Doc<'masteryAttempts'>
  try {
    basisAttempt = await verifyPhaseEDelayedTestOnlyBasisAttempt(ctx, args.tokenIdentifier, input.session, input.blueprint)
  }
  catch {
    return await args.failAndTerminalize('assessment_opportunity_unavailable', 'blocked')
  }

  let catalog: Doc<'learnAssessmentCatalogs'>
  try {
    catalog = await requireMeasurementCapability(ctx, args.tokenIdentifier)
  }
  catch {
    return await args.failAndTerminalize('unknown_history', 'blocked')
  }

  const objective = await ctx.db.get(input.session.primaryObjectiveId)
  if (!objective || objective.userId !== args.tokenIdentifier || objective.blueprintRevisionId !== input.blueprint._id || !objective.assessmentContract) {
    return await args.failAndTerminalize('objective_rubric_unavailable', 'blocked')
  }
  let v2Contract: LearnV2AssessmentContractV2
  try {
    v2Contract = validateLearnV2AssessmentContractV2(objective.assessmentContract, 'delayed_check')
  }
  catch {
    return await args.failAndTerminalize('objective_rubric_unavailable', 'blocked')
  }

  const existingContent = await ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', args.tokenIdentifier).eq('studySessionId', input.session._id))
    .take(MAX_SESSION_CONTENT_REVISIONS_READ + 1)
  if (
    existingContent.length > MAX_SESSION_CONTENT_REVISIONS_READ
    || existingContent.some(row => row.status !== 'superseded')
  ) {
    throw new LearnSessionContentInputError('Session content revision already exists')
  }
  const nextContentRevision = existingContent.reduce((max, row) => Math.max(max, row.revision), 0) + 1

  let transientPrimary: Map<string, string> | undefined
  if (args.transientFolderEvidenceJson) {
    try {
      const parsed = JSON.parse(args.transientFolderEvidenceJson) as { primary?: Record<string, string> }
      if (parsed?.primary) transientPrimary = new Map(Object.entries(parsed.primary))
    }
    catch {
      return await args.failAndTerminalize('evidence_unavailable', 'blocked')
    }
  }

  let primaryEvidence: Awaited<ReturnType<typeof loadDelayedTestOnlyPrimaryEvidence>>
  try {
    primaryEvidence = await loadDelayedTestOnlyPrimaryEvidence(
      ctx,
      args.tokenIdentifier,
      input.learningVoid._id,
      objective._id,
      job.dispatchSupportingSourceSnapshotIds ?? [],
      transientPrimary,
    )
  }
  catch {
    return await args.failAndTerminalize('evidence_unavailable', 'blocked')
  }

  let heldOut: LearnV2HeldOutApplicationCandidate
  try {
    const parsedWrapper = JSON.parse(args.candidateJson) as { delayedTestOnly?: boolean, rawHeldOut?: unknown }
    if (parsedWrapper?.delayedTestOnly !== true) {
      return await args.failAndTerminalize('candidate_invalid', 'generation_failed')
    }
    heldOut = normalizeAndValidateHeldOutApplicationOutput(parsedWrapper.rawHeldOut, {
      primaryObjectiveId: String(objective._id),
      sourceAliases: new Map(Object.entries(primaryEvidence.sourceAliases)),
      objectiveAliases: new Map([['obj_01', String(objective._id)]]),
      acceptedPrimarySourceSnapshotIds: primaryEvidence.primarySources.map(src => src.sourceSnapshotId),
      expectedPurpose: 'review',
      failedCaseAlias: null,
    })
  }
  catch {
    return await args.failAndTerminalize('candidate_invalid', 'generation_failed')
  }

  const sourceEvidenceMap = new Map<string, { sourceExcerptId: string }>()
  for (const [snapId, info] of primaryEvidence.evidenceBySnapshotId.entries()) {
    sourceEvidenceMap.set(snapId, { sourceExcerptId: String(info.sourceExcerptId) })
  }
  let verifierDecisions: ReturnType<typeof validateLearnV2EntailmentDecisions>
  try {
    verifierDecisions = validateLearnV2EntailmentDecisions(
      JSON.parse(args.verifierDecisionsJson),
      { claims: heldOut.claims },
      sourceEvidenceMap,
    )
  }
  catch {
    return await args.failAndTerminalize('entailment_verification_failed', 'generation_failed')
  }

  let verifierEnvelope: { id: string, model: string, verifiedAt: number }
  try {
    const parsedEnv = JSON.parse(args.verifierResponseEnvelopeJson ?? '') as { id?: unknown, model?: unknown, verifiedAt?: unknown }
    if (
      typeof parsedEnv?.id !== 'string' || !parsedEnv.id.trim()
      || typeof parsedEnv?.model !== 'string' || !parsedEnv.model.trim()
      || typeof parsedEnv?.verifiedAt !== 'number' || !Number.isFinite(parsedEnv.verifiedAt)
      || parsedEnv.id.trim() === job.providerResponseId.trim()
    ) {
      return await args.failAndTerminalize('entailment_verification_failed', 'generation_failed')
    }
    verifierEnvelope = {
      id: parsedEnv.id.trim(),
      model: parsedEnv.model.trim(),
      verifiedAt: parsedEnv.verifiedAt,
    }
  }
  catch {
    return await args.failAndTerminalize('entailment_verification_failed', 'generation_failed')
  }

  const expectedVerifierModel = job.dispatchRouteSnapshot?.r4?.model.trim() || job.verifierModel?.trim() || ''
  if (expectedVerifierModel && !isObservedLearnModelCompatibleWithRequested(expectedVerifierModel, verifierEnvelope.model)) {
    return await args.failAndTerminalize('entailment_verification_failed', 'generation_failed')
  }

  const promptText = heldOut.surface.canonicalText
  const scoringEvidence = heldOut.claims.flatMap(claim =>
    claim.supportSourceSnapshotIds.map(srcId => ({
      claim: claim.claim,
      excerpt: primaryEvidence.evidenceBySnapshotId.get(srcId)?.excerptText ?? '',
    })),
  ).map((row, index) => ({ ...row, alias: `S${index + 1}` }))
  try {
    assertMeasurementScoringContract(
      { rubric: v2Contract, challenge: promptText, evidence: scoringEvidence, learnerResponse: 'x' },
      { kind: 'model', requestedModel: job.providerResponseModel.trim(), routingMode: 'legacy_auto' },
    )
  }
  catch (error) {
    if (!(error instanceof MeasurementItemBoundsError)) throw error
    return await args.failAndTerminalize(error.code, 'blocked')
  }

  // Novelty & unseen-case separation check across all existing owner cases (fail-closed on collision or overflow).
  const existingCases = await ctx.db.query('learnAssessmentCases')
    .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', args.tokenIdentifier).eq('pilotSpaceId', undefined))
    .take(MAX_EXISTING_CASES_READ + 1)
  if (existingCases.length + 1 > MAX_EXISTING_CASES_READ || !Number.isSafeInteger(catalog.catalogRevision + 1)) {
    return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
  }
  const fingerprints = await normalizedInstructionalCaseFingerprints(
    promptText,
    equalGroupsTeachingSolution(LEARN_V2_GENERATOR_VERSION_V2, promptText),
  )
  if (existingCases.some(row =>
    row.scenarioFingerprint === fingerprints.scenarioFingerprint
    || row.solutionFingerprint === fingerprints.solutionFingerprint
    || (heldOut.surface.caseAlias !== null && row.caseKey === heldOut.surface.caseAlias),
  )) {
    return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
  }
  // Cross-check prior published session prompts for this objective with fail-closed overflow caps
  // so delayed prompts never duplicate prior teaching/application cases and novelty is never
  // certified when relevant published history exceeds the read cap.
  const [priorPlanSessions, ownerPublishedContents] = await Promise.all([
    ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', args.tokenIdentifier).eq('studyPlanRevisionId', input.plan._id))
      .take(MAX_PRIOR_PLAN_SESSIONS_READ + 1),
    ctx.db.query('sessionContent')
      .withIndex('by_userId_and_status', q =>
        q.eq('userId', args.tokenIdentifier).eq('status', 'published'))
      .take(MAX_PUBLISHED_HISTORY_READ + 1),
  ])
  if (
    priorPlanSessions.length > MAX_PRIOR_PLAN_SESSIONS_READ
    || ownerPublishedContents.length > MAX_PUBLISHED_HISTORY_READ
  ) {
    return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
  }
  const priorContentIds = new Set<Id<'sessionContent'>>()
  for (const row of ownerPublishedContents) {
    if (row.objectiveId === objective._id && row.studySessionId !== input.session._id) {
      priorContentIds.add(row._id)
    }
  }
  for (const priorSession of priorPlanSessions) {
    if (priorSession._id === input.session._id || priorSession.primaryObjectiveId !== objective._id) continue
    const priorRevisions = await ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', args.tokenIdentifier).eq('studySessionId', priorSession._id))
      .take(MAX_SESSION_CONTENT_REVISIONS_READ + 1)
    if (priorRevisions.length > MAX_SESSION_CONTENT_REVISIONS_READ) {
      return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
    }
    for (const priorContent of priorRevisions) {
      if (priorContent.status === 'published' || priorContent.status === 'superseded') {
        priorContentIds.add(priorContent._id)
      }
    }
  }
  for (const priorContentId of priorContentIds) {
    const priorBlocks = await ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', args.tokenIdentifier).eq('sessionContentId', priorContentId))
      .take(MAX_CONTENT_BLOCKS_READ + 1)
    if (priorBlocks.length > MAX_CONTENT_BLOCKS_READ) {
      return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
    }
    for (const block of priorBlocks) {
      if (
        (block.caseAlias && heldOut.surface.caseAlias && block.caseAlias === heldOut.surface.caseAlias)
        || (block.content?.trim() && learnCasePromptsMatch(block.content, promptText))
      ) {
        return await args.failAndTerminalize('novel_item_unavailable', 'blocked')
      }
    }
  }
  let measuredScope: Awaited<ReturnType<typeof sessionMeasurementScope>>
  try {
    measuredScope = await sessionMeasurementScope(ctx, args.tokenIdentifier, input.session)
  }
  catch (error) {
    if (error instanceof MeasurementValidationError) {
      return await args.failAndTerminalize(error.message, 'blocked')
    }
    throw error
  }

  const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
  const scorerModel = certifiedR5?.primaryModel
    ?? resolveLearnBaselineMasteryScorerModel(job.providerResponseModel, undefined, job.modelRoutingVersion)
    ?? ''
  const scoringBinding = await resolveApplicationScorerBinding(certifiedR5, scorerModel)
  if (!scoringBinding) {
    return await args.failAndTerminalize('provider_unavailable', 'blocked')
  }

  // Reserve unseen delayed assessment case with live catalog validation pin bound to the committed corpus.
  const priorCorpusDigest = await computeMeasurementCorpusDigest(catalog, existingCases)
  const priorHarnessArtifactDigest = await measurementDigest({
    policy: MEASUREMENT_NOVELTY_VERSION,
    corpus: priorCorpusDigest,
  })
  const caseKey = await privacyDigest(['phase-e-delayed-case.v1', input.session._id, fingerprints.scenarioFingerprint])
  const caseId = await ctx.db.insert('learnAssessmentCases', {
    userId: args.tokenIdentifier,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now,
    caseKey,
    scenarioFingerprint: fingerprints.scenarioFingerprint,
    solutionFingerprint: fingerprints.solutionFingerprint,
    identityPolicyVersion: MEASUREMENT_NOVELTY_VERSION,
    usageClass: 'unknown',
  })
  const nextCatalogRevision = await advancePublicationCatalog(ctx.db, catalog)
  const committedCatalog = { ...catalog, catalogRevision: nextCatalogRevision }
  const committedCorpusDigest = await computeMeasurementCorpusDigest(committedCatalog, [
    ...existingCases,
    {
      _id: caseId,
      scenarioFingerprint: fingerprints.scenarioFingerprint,
      solutionFingerprint: fingerprints.solutionFingerprint,
      identityPolicyVersion: MEASUREMENT_NOVELTY_VERSION,
      usageClass: 'instructional',
      reservedAt: undefined,
    },
  ])
  const harnessArtifactDigest = await measurementDigest({
    policy: MEASUREMENT_NOVELTY_VERSION,
    corpus: committedCorpusDigest,
  })
  const identityValidationId = await ctx.db.insert('learnMeasurementValidations', {
    userId: args.tokenIdentifier,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    ...measuredScope.scope,
    evidenceStatus: 'available',
    createdAt: now,
    subject: { kind: 'case', caseId },
    subjectRevision: 1,
    subjectDigest: await measurementDigest(fingerprints),
    check: 'same_case_novelty',
    decision: 'pass',
    reasonCode: 'instructional_holdout_checked',
    validatorVersion: measurementItemAdapters.version,
    validatorModel: null,
    promptVersion: MEASUREMENT_PUBLICATION_VERSION,
    harnessArtifactDigest,
    comparedCatalogRevision: nextCatalogRevision,
    corpusDigest: committedCorpusDigest,
    coverageWatermark: committedCatalog.historyCoverageWatermark,
  })
  await ctx.db.patch(caseId, {
    usageClass: 'instructional',
    identityValidationId,
  })
  await rebindUnaffectedSiblingInstructionalValidations(ctx, args.tokenIdentifier, {
    priorCases: existingCases,
    priorCatalog: catalog,
    priorCorpusDigest,
    priorHarnessArtifactDigest,
    committedCatalog,
    committedCorpusDigest,
    harnessArtifactDigest,
    excludeCaseIds: new Set<Id<'learnAssessmentCases'>>([caseId]),
    newFingerprints: [fingerprints],
  })

  const surfaceManifestDigest = computeSurfaceManifestDigest([heldOut.surface])
  const verifierRequestDigest = args.verifierRequestDigest?.trim() || job.verifierRequestDigest?.trim() || sha256LearnDigest({
    jobId: String(job._id),
    surfaceManifestDigest,
    verifierResponseId: verifierEnvelope.id,
  })
  const entailmentPairCount = verifierDecisions.length
  const verificationReceipt = {
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    verifierModel: verifierEnvelope.model,
    verifierRequestDigest,
    verifierResponseId: verifierEnvelope.id,
    verifiedAt: verifierEnvelope.verifiedAt,
    entailmentPairCount,
    surfaceVerdictCount: 1,
    retrievalTargetVerified: false,
    remediationChangeVerified: false,
    receiptDigest: sha256LearnDigest({
      version: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierModel: verifierEnvelope.model,
      verifierRequestDigest,
      verifierResponseId: verifierEnvelope.id,
      verifiedAt: verifierEnvelope.verifiedAt,
      entailmentPairCount,
      surfaceVerdictCount: 1,
      retrievalTargetVerified: false,
      remediationChangeVerified: false,
      surfaceManifestDigest,
    }),
  }

  const effectiveModelRoutingVersion = job.modelRoutingVersion
    ?? (job.dispatchRouteSnapshot?.r2?.mode === 'open_weight_default' || job.dispatchRouteSnapshot?.r4?.mode === 'open_weight_default'
      ? LEARN_MODEL_ROUTING_VERSION
      : undefined)
  const rawJobInputDigest = job.inputDigest?.trim() ?? ''
  const contentInputDigest = /^(?:sha256:)?[a-f0-9]{64}$/.test(rawJobInputDigest)
    ? rawJobInputDigest
    : sha256LearnDigest({
        jobId: String(job._id),
        sessionId: String(input.session._id),
        surfaceManifestDigest,
      })
  const contentId = await args.insertPublishedSessionContentRow(ctx, {
    userId: args.tokenIdentifier,
    studySessionId: input.session._id,
    studyPlanRevisionId: input.plan._id,
    blueprintRevisionId: input.blueprint._id,
    objectiveId: input.session.primaryObjectiveId,
    revision: nextContentRevision,
    status: 'published',
    contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    surfaceManifestDigest,
    verifierRequestDigest,
    verificationReceipt,
    teachingAvailability: 't0_backed',
    assessmentEligibility: 'eligible_t0',
    assessmentPurpose: 'retained_transfer',
    inputDigest: contentInputDigest,
    providerModel: job.providerResponseModel.trim(),
    ...(effectiveModelRoutingVersion ? { modelRoutingVersion: effectiveModelRoutingVersion } : {}),
    providerRequestId: job.providerResponseId.trim(),
    assessmentRubricSnapshot: JSON.stringify(v2Contract),
    generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
    ...args.teachingPatch,
    createdAt: now,
    publishedAt: now,
  })

  const descriptor = LEARN_V2_SURFACE_REGISTRY[heldOut.surface.role]
  await ctx.db.insert('sessionContentBlocks', {
    userId: args.tokenIdentifier,
    sessionContentId: contentId,
    order: 0,
    kind: descriptor.blockKind,
    content: heldOut.surface.canonicalText,
    claimOrdersJson: JSON.stringify(heldOut.surface.claimOrders),
    surfaceId: heldOut.surface.surfaceId,
    surfaceRole: heldOut.surface.role,
    surfacePath: heldOut.surface.path,
    targetObjectiveId: heldOut.surface.targetObjectiveId as Id<'learnObjectives'>,
    caseRole: heldOut.surface.caseRole,
    ...(heldOut.surface.caseAlias ? { caseAlias: heldOut.surface.caseAlias } : {}),
    releaseBoundary: heldOut.surface.releaseBoundary,
    provenanceTier: heldOut.surface.provenanceTier,
    richBodyJson: JSON.stringify(heldOut.surface.body),
    canonicalTextDigest: heldOut.surface.canonicalTextDigest,
    bindingManifestJson: JSON.stringify({
      ranges: heldOut.surface.ranges,
    }),
  })

  const insertedClaims: Doc<'sessionContentClaims'>[] = []
  const supportExcerptPairs: Array<{ support: Doc<'learnClaimSupports'>, excerpt: Doc<'learnSourceExcerpts'> }> = []
  for (const claim of heldOut.claims) {
    const claimDecisions = verifierDecisions.filter(dec => dec.claimOrder === claim.order)
    const minConfidence = Math.min(...claimDecisions.map(dec => dec.confidence))
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: args.tokenIdentifier,
      sessionContentId: contentId,
      order: claim.order,
      claim: claim.claim,
      verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
      confidence: minConfidence,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: objective._id,
    })
    insertedClaims.push((await ctx.db.get(claimId))!)
    for (const sourceId of claim.supportSourceSnapshotIds) {
      const decision = claimDecisions.find(dec => dec.sourceSnapshotId === sourceId)
      const ev = primaryEvidence.evidenceBySnapshotId.get(sourceId)
      if (!decision || !ev) {
        throw new LearnSessionContentInputError('Entailment verification disappeared')
      }
      const supportId = await ctx.db.insert('learnClaimSupports', {
        userId: args.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceExcerptId: ev.sourceExcerptId,
        sourceSnapshotId: sourceId as Id<'learnSourceSnapshots'>,
        entailment: 'entailed',
        verifierVersion: decision.verifierVersion,
        confidence: decision.confidence,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      const [supportDoc, excerptDoc] = await Promise.all([
        ctx.db.get(supportId),
        ctx.db.get(ev.sourceExcerptId),
      ])
      if (!supportDoc || !excerptDoc) throw new LearnSessionContentInputError('Evidence support disappeared')
      supportExcerptPairs.push({ support: supportDoc, excerpt: excerptDoc })
    }
  }

  const contentDoc = (await ctx.db.get(contentId))!
  const supportManifestDigest = await computeLearnV2SupportManifestDigest(contentDoc, insertedClaims, supportExcerptPairs)
  const promptDigest = await privacyDigest(promptText)
  const rubricDigest = await privacyDigest(v2Contract)

  const anchorAt = basisAttempt.acceptedAt ?? basisAttempt.attemptedAt
  const openAt = Math.max(input.session.scheduledStartAt, anchorAt)
  const closeAt = Math.max(input.session.scheduledEndAt ?? (openAt + 60 * 60_000), openAt + 60_000)
  const timezone = input.session.timezone ?? input.plan.timezone ?? 'UTC'
  const horizonDays: 7 | 30 = openAt - anchorAt >= 25 * 86_400_000 ? 30 : 7
  const clock = learnAssessmentClockSchema.parse({
    protocolVersion: DELAYED_CHECK_PROTOCOL_VERSION,
    schedulingPolicyVersion: DELAYED_CHECK_SCHEDULING_POLICY_VERSION,
    anchorKind: 'mastery_attempt',
    anchorEventId: String(basisAttempt._id),
    anchorAt,
    horizonDays,
    timezone,
    dueLocalDate: localDateAt(openAt, timezone),
    dueAt: openAt,
    openAt,
    closeAt,
  })

  const nextSessionRevision = input.session.revision + 1
  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    userId: args.tokenIdentifier,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now,
    ...measuredScope.scope,
    scopeKind: 'v2',
    evidenceStatus: 'available',
    contextPins: {
      kind: 'session',
      studyPlanId: input.plan.studyPlanId,
      studyPlanRevisionId: input.plan._id,
      planRevision: input.plan.revision,
      planRecordRevision: input.plan.recordRevision!,
      studySessionId: input.session._id,
      sessionRevision: nextSessionRevision,
      sessionContentId: contentId,
      contentRevision: nextContentRevision,
      contentInputDigest,
      generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
    },
    delayedCheckId: await privacyDigest(['phase-e-delayed-check.v1', input.session._id, contentId, caseId]),
    purpose: {
      kind: 'retained_transfer',
      basisAttemptId: basisAttempt._id,
      clock,
    },
    assessmentPins: {
      kind: 'session_application',
      caseId,
      promptDigest,
      rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      rubricDigest,
      supportManifestDigest,
    },
    scoringBinding,
    phase: 'ready',
    revision: 1,
    eligibilityPolicyVersion: DELAYED_CHECK_ELIGIBILITY_POLICY_VERSION,
    operationalEligibility: 'eligible',
    dueAt: openAt,
    openAt,
    closeAt,
    checkSequence: 0,
    originalSlot: true,
    deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
    ...args.teachingPatch,
  })

  await ctx.db.patch(contentId, { assessmentOpportunityId: opportunityId })
  await patchLearnSession(ctx, input.session._id, {
    status: 'ready',
    revision: nextSessionRevision,
    assessmentPurpose: 'retained_transfer',
    assessmentOpportunityId: opportunityId,
    assistanceRevision: input.session.assistanceRevision ?? 0,
    auditReasonCode: undefined,
  })

  const obligations = await ctx.db.query('learnEarnedObligations')
    .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
      q.eq('userId', args.tokenIdentifier).eq('blueprintRevisionId', input.blueprint._id).eq('status', 'materialized'))
    .take(64)
  for (const obligation of obligations) {
    if (obligation.studySessionId === input.session._id && obligation.assessmentOpportunityId === undefined) {
      await ctx.db.patch(obligation._id, {
        assessmentOpportunityId: opportunityId,
        openAt,
        closeAt,
        updatedAt: now,
      })
    }
  }

  await ctx.db.patch(job._id, {
    status: 'succeeded',
    revision: job.revision + 1,
    verifierModel: expectedVerifierModel || verifierEnvelope.model,
    ...(job.dispatchRouteSnapshot?.r4?.mode === 'open_weight_default'
      ? { verifierObservedModel: verifierEnvelope.model }
      : {}),
    ...(effectiveModelRoutingVersion && !job.modelRoutingVersion
      ? { modelRoutingVersion: effectiveModelRoutingVersion }
      : {}),
    verifierResponseId: verifierEnvelope.id,
    verifierRequestDigest,
    reconciliationState: 'not_required',
    ...(job.followUpJobId ? { followUpJobId: undefined } : {}),
    ...(job.fallbackScheduledId ? { fallbackScheduledId: undefined } : {}),
    leaseToken: undefined,
    leaseExpiresAt: undefined,
    checkpoint: undefined,
    terminalReason: undefined,
    updatedAt: now,
  })

  return { status: 'ready' as const, sessionContentId: contentId }
}

/**
 * Handles registered delayed start for a bound Phase E `retained_review` test-only session.
 * Strictly fails closed with `Assessment delivery is unavailable` for ANY fixture, unbound,
 * pre-due, revoked-evidence, or non-Phase-E test-only session.
 */
export async function startPhaseEDelayedTestOnlySessionInTx(
  ctx: MutationCtx,
  args: {
    userId: string
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    stable: Doc<'studyPlans'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    expectedSessionRevision: number
    expectedContentRevision: number
    idempotencyKey: string
    requestFingerprint: string
    teachingExecutionRef: StoredLearnTeachingExecutionRef
    guard: VersionedTeachingTxGuard
  },
): Promise<{ status: 'in_progress', sessionContentId: Id<'sessionContent'>, sessionContentRevision: number } | null> {
  const { userId, session, plan, stable, learningVoid, blueprint, guard, teachingExecutionRef } = args
  if (!isPhaseEDelayedTestOnlySession(session)) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }
  if (!resolvePhaseEMasteryLadderEpoch([teachingExecutionRef, session.teachingExecutionRef]).active) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }
  if (
    (stable.activeRevisionId !== plan._id || plan.status !== 'accepted')
    && !(await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
  ) {
    throw new LearnSessionContentInputError('Study session is not current')
  }
  if (blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision) {
    throw new LearnSessionContentInputError('Active Blueprint pointer is unavailable')
  }
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  if (session.status !== 'ready' || session.revision !== args.expectedSessionRevision) {
    throw new LearnSessionContentInputError('Study session is not ready')
  }

  const content = await ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', args.expectedContentRevision))
    .unique()
  if (
    !content
    || content.status !== 'published'
    || content.revision !== args.expectedContentRevision
    || content.studyPlanRevisionId !== plan._id
    || content.blueprintRevisionId !== blueprint._id
    || content.objectiveId !== session.primaryObjectiveId
    || content.assessmentPurpose !== 'retained_transfer'
    || content.assessmentOpportunityId !== session.assessmentOpportunityId
  ) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }
  const opportunity = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
  if (
    !opportunity
    || opportunity.userId !== userId
    || opportunity.objectiveId !== session.primaryObjectiveId
    || opportunity.blueprintRevisionId !== blueprint._id
    || opportunity.learningVoidId !== learningVoid._id
    || opportunity.purpose.kind !== 'retained_transfer'
    || opportunity.purpose.clock.protocolVersion !== DELAYED_CHECK_PROTOCOL_VERSION
    || opportunity.eligibilityPolicyVersion !== DELAYED_CHECK_ELIGIBILITY_POLICY_VERSION
    || opportunity.assessmentPins.kind !== 'session_application'
    || opportunity.contextPins.kind !== 'session'
    || opportunity.contextPins.studySessionId !== session._id
    || opportunity.contextPins.sessionContentId !== content._id
    || opportunity.contextPins.sessionRevision !== session.revision
    || opportunity.contextPins.contentRevision !== content.revision
    || opportunity.submissionId !== undefined
  ) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }
  const boundDecision = guard.resolveContinue({
    rawRefs: [session.teachingExecutionRef, content.teachingExecutionRef, opportunity.teachingExecutionRef],
    pilotAllows: !hasStoredPilotScope(content) && !hasStoredPilotScope(opportunity),
  })
  if (!boundDecision.allowed) return null

  const now = Date.now()
  if (
    learningVoid.status === 'archived'
    || !(await getLiveFolder(ctx, userId, learningVoid.folderId))
  ) {
    return null
  }
  // Strict due-time check: delayed test-only checks never open before openAt or after closeAt/scheduledEndAt.
  if (
    now < opportunity.openAt
    || now >= opportunity.closeAt
    || (session.scheduledEndAt !== undefined && session.scheduledEndAt < now)
  ) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }

  if (opportunity.phase === 'ready' && opportunity.deliveryGrantId === undefined) {
    const grant = await grantLearnAssessmentDeliveryForOwner(
      ctx,
      userId,
      {
        assessmentOpportunityId: opportunity._id,
        expectedRevision: opportunity.revision,
        idempotencyKey: (await privacyDigest(['start-delayed-check.v1', args.idempotencyKey, session._id, opportunity._id])).slice(7),
        flow: 'today',
      },
      undefined,
      undefined,
      guard,
    )
    if (grant.status !== 'granted') {
      throw new LearnSessionContentInputError('Assessment delivery is unavailable')
    }
  }
  else if (opportunity.phase === 'test_open' && opportunity.deliveryGrantId !== undefined) {
    const state = await readLearnAssessmentStateForOwner(ctx, userId, opportunity._id, 'today', undefined, undefined, guard)
    if (state.status !== 'available') {
      throw new LearnSessionContentInputError('Assessment delivery is unavailable')
    }
  }
  else {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }

  const refreshedOpportunity = await ctx.db.get(opportunity._id)
  if (!refreshedOpportunity || refreshedOpportunity.phase !== 'test_open' || !refreshedOpportunity.deliveryGrantId) {
    throw new LearnSessionContentInputError('Assessment delivery is unavailable')
  }

  await advanceLearnSessionBinding(
    ctx,
    session,
    {
      status: 'in_progress',
      startedSessionContentId: content._id,
      startedSessionContentRevision: content.revision,
    },
    [refreshedOpportunity],
  )

  const response = {
    status: 'in_progress' as const,
    sessionContentId: content._id,
    sessionContentRevision: content.revision,
  }
  await ctx.db.insert('learnPlanCommandReceipts', {
    userId,
    learningVoidId: plan.learningVoidId,
    idempotencyKey: args.idempotencyKey,
    command: 'startStudySession',
    requestFingerprint: args.requestFingerprint,
    response: JSON.stringify(response),
    teachingExecutionRef,
    createdAt: now,
  })
  return response
}

/**
 * Re-prepares a Phase E delayed test-only `retained_review` session when its generation
 * failed/blocked OR when its prepared opportunity's `#850` novelty proof became genuinely
 * stale (`novel_item_unavailable`, ungranted & unsubmitted). Never resets an already-valid,
 * granted, or submitted delayed check.
 */
export async function retryPhaseEDelayedTestOnlySessionInTx(
  ctx: MutationCtx,
  args: {
    userId: string
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    root: Doc<'studyPlans'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    expectedSessionRevision: number
    idempotencyKey: string
    requestFingerprint: string
    teachingExecutionRef: StoredLearnTeachingExecutionRef
    guard: VersionedTeachingTxGuard
    scheduleDelayedJob: (jobId: Id<'learnJobs'>) => Promise<void>
  },
): Promise<{ status: 'pending', sessionRevision: number, jobId: Id<'learnJobs'> }> {
  const { userId, session, plan, root, learningVoid, blueprint, teachingExecutionRef, guard } = args
  if (
    !HAS_PHASE_E_CAPABILITIES
    || !LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || !LEARN_MEASUREMENT_CAPABILITIES.responses
    || hasStoredPilotScope(session)
    || session.placementKind !== 'retained_review'
    || session.assessmentPurpose !== 'retained_transfer'
    || session.basisAttemptId === undefined
    || !resolvePhaseEMasteryLadderEpoch([teachingExecutionRef, session.teachingExecutionRef]).active
  ) {
    throw new LearnSessionContentInputError('Assessment generation cannot be retried')
  }
  if (session.revision !== args.expectedSessionRevision) {
    throw new LearnSessionContentInputError('Study session is not retryable')
  }
  if (
    (root.activeRevisionId !== plan._id || plan.status !== 'accepted')
    && !(await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
  ) {
    throw new LearnSessionContentInputError('Study session is not current')
  }
  if (blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision) {
    throw new LearnSessionContentInputError('Active Blueprint pointer is unavailable')
  }
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  await verifyPhaseEDelayedTestOnlyBasisAttempt(ctx, userId, session, blueprint)
  try {
    await requireMeasurementCapability(ctx, userId)
  }
  catch {
    throw new LearnSessionContentInputError('unknown_history')
  }
  if (!isLivePhaseDSessionContentProviderEnabled()) {
    throw new LearnSessionContentInputError('provider_unavailable')
  }

  const now = Date.now()
  let staleOpportunity: Doc<'learnAssessmentOpportunities'> | null = null
  if (session.status === 'ready') {
    if (!session.assessmentOpportunityId) {
      throw new LearnSessionContentInputError('Study session is not retryable')
    }
    const opp = await ctx.db.get(session.assessmentOpportunityId)
    if (
      !opp
      || opp.userId !== userId
      || opp.purpose.kind !== 'retained_transfer'
      || opp.phase !== 'ready'
      || opp.deliveryGrantId !== undefined
      || opp.submissionId !== undefined
    ) {
      throw new LearnSessionContentInputError('Study session is not retryable')
    }
    const state = await readLearnAssessmentStateForOwner(ctx, userId, opp._id, 'today', undefined, undefined, guard)
    if (state.status !== 'unavailable' || !state.reasonCodes.includes('novel_item_unavailable')) {
      throw new LearnSessionContentInputError('Study session is not retryable')
    }
    staleOpportunity = opp
  }
  else if (session.status !== 'blocked' && session.status !== 'generation_failed') {
    throw new LearnSessionContentInputError('Study session is not retryable')
  }

  const objective = await ctx.db.get(session.primaryObjectiveId)
  if (!objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprint._id || !objective.assessmentContract) {
    throw new LearnSessionContentInputError('objective_rubric_unavailable')
  }
  validateLearnV2AssessmentContractV2(objective.assessmentContract, 'delayed_check')

  const priorJobs = await ctx.db.query('learnJobs')
    .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
      q.eq('userId', userId).eq('studySessionId', session._id).eq('type', 'session_content_generation'))
    .order('desc')
    .take(8)
  if (priorJobs.some(row => ['queued', 'leased', 'running'].includes(row.status))) {
    throw new LearnSessionContentInputError('Study session generation is already active')
  }
  let sourceIds: Id<'learnSourceSnapshots'>[] = priorJobs.find(row => (row.dispatchSupportingSourceSnapshotIds?.length ?? 0) > 0)?.dispatchSupportingSourceSnapshotIds ?? []
  if (sourceIds.length === 0) {
    const links = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
        q.eq('userId', userId).eq('objectiveId', objective._id))
      .take(16)
    sourceIds = links.filter(link => link.coverage !== 'gap').map(link => link.sourceSnapshotId)
  }
  await loadDelayedTestOnlyPrimaryEvidence(ctx, userId, learningVoid._id, objective._id, sourceIds)

  if (staleOpportunity) {
    const existingContents = await ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', userId).eq('studySessionId', session._id))
      .take(MAX_SESSION_CONTENT_REVISIONS_READ)
    for (const contentRow of existingContents) {
      if (contentRow.status !== 'superseded') {
        await ctx.db.patch(contentRow._id, { status: 'superseded' })
      }
    }
    await patchOrdinaryLearnCheckClosure(ctx, staleOpportunity, {
      phase: 'invalid',
      revision: staleOpportunity.revision + 1,
      reasonCode: 'novel_item_unavailable',
    })
    const obligations = await ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('status', 'materialized'))
      .take(64)
    for (const obligation of obligations) {
      if (obligation.studySessionId === session._id && obligation.assessmentOpportunityId === staleOpportunity._id) {
        await ctx.db.patch(obligation._id, {
          assessmentOpportunityId: undefined,
          updatedAt: now,
        })
      }
    }
  }

  const sessionRevision = session.revision + 1
  await patchLearnSession(ctx, session._id, {
    status: 'planned',
    revision: sessionRevision,
    assessmentOpportunityId: undefined,
    auditReasonCode: undefined,
  })
  const idempotencyKey = `phase-e-delayed-check:${session._id}:${sessionRevision}`
  const inputDigest = sha256LearnDigest({
    sessionId: String(session._id),
    objectiveId: String(objective._id),
    sourceIds: sourceIds.map(String).sort(),
    assessmentPurpose: 'retained_transfer',
    sessionRevision,
  })
  const jobId = await ctx.db.insert('learnJobs', {
    userId,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    studyPlanRevisionId: plan._id,
    studySessionId: session._id,
    assessmentPurpose: 'retained_transfer',
    type: 'session_content_generation',
    status: 'queued',
    revision: 1,
    idempotencyKey,
    requestFingerprint: inputDigest,
    inputDigest,
    expectedVoidRevision: learningVoid.revision,
    expectedBlueprintRecordRevision: blueprint.recordRevision,
    expectedSessionRevision: sessionRevision,
    attempts: 0,
    dispatchSupportingSourceSnapshotIds: sourceIds,
    providerEnabled: true,
    providerModel: resolveLearnJobProviderModel('R2_session_content', process.env.LEARN_V2_SESSION_CONTENT_MODEL),
    ...(isLearnOpenWeightRoutingEnabled() ? { modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION } : {}),
    providerPolicyVersion: 'learn-v2.session-content-provider.v1',
    reconciliationState: 'not_required',
    teachingExecutionRef,
    createdAt: now,
    updatedAt: now,
  })
  await args.scheduleDelayedJob(jobId)
  const response = { status: 'pending' as const, sessionRevision, jobId }
  await ctx.db.insert('learnPlanCommandReceipts', {
    userId,
    learningVoidId: plan.learningVoidId,
    idempotencyKey: args.idempotencyKey,
    command: 'retrySessionContentGeneration',
    requestFingerprint: args.requestFingerprint,
    response: JSON.stringify(response),
    teachingExecutionRef,
    createdAt: now,
  })
  return response
}

export type TreatmentTodayResult =
  | {
    kind: 'ready'
    learningVoidId?: Id<'learningVoids'>
    sessionId: Id<'studySessions'>
    sessionRevision: number
    sessionStatus: 'ready' | 'in_progress'
    contentRevision: number
    placementKind: 'learning' | 'retained_review'
    assessmentPurpose?: 'calibration' | 'independent_application' | 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    objectiveId: Id<'learnObjectives'>
    objectiveTitle: string
    objectiveCapability: string | null
    estimatedMinutes: number | null
    planRecordRevision: number
    blueprintRecordRevision: number
    scheduledStartAt: number
    scheduledEndAt: number | null
    timezone: string
    nextScheduledAt: number | null
    teachingProjection?: Extract<LearnTodayTeachingProjection, { status: 'available' }>
  }
  | {
    kind: 'blocked'
    reason: string
    sessionId: Id<'studySessions'>
    sessionRevision: number
    canRetryGeneration: boolean
    nextScheduledAt: number | null
  }
  | {
    kind: 'empty'
    nextScheduledAt: number | null
  }

/**
 * Versioned treatment Today discovery query backing `learnV2Teaching:getToday`.
 * Keeps stamped treatment rows strictly isolated from ordinary `learnV2Today:getToday`
 * while letting treatment learners discover due instructional and Phase E delayed
 * test-only sessions (and surface retryable stale delayed preparations cleanly).
 */
export async function getTreatmentTodayInTx(
  ctx: QueryCtx,
  userId: string,
  guard: VersionedTeachingTxGuard,
): Promise<TreatmentTodayResult> {
  const now = Date.now()
  const owner = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!owner || observeRootTeachingAccount(owner) === 'invalid') {
    return { kind: 'empty', nextScheduledAt: null }
  }
  const rawSessions: Doc<'studySessions'>[] = []
  for (const status of ['in_progress', 'ready', 'blocked', 'generation_failed'] as const) {
    const rows = await ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_scheduledStartAt', q => q.eq('userId', userId).eq('status', status))
      .take(64)
    for (const row of rows) {
      const current = row.hasCompactState ? await getLearnSession(ctx, row._id) : row
      if (current && current.status === status && !hasStoredPilotScope(current)) {
        rawSessions.push(current)
      }
    }
  }

  type ReadyCandidate = {
    priority: number
    session: Doc<'studySessions'>
    content: Doc<'sessionContent'>
    contentRevision: number
    objective: Doc<'learnObjectives'>
    plan: Doc<'studyPlanRevisions'>
    root: Doc<'studyPlans'>
    voidRow: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    timezone: string
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  }
  const readyCandidates: ReadyCandidate[] = []
  let blockedCandidate: {
    priority: number
    reason: string
    session: Doc<'studySessions'>
    canRetryGeneration: boolean
  } | null = null
  let nextScheduledAt: number | null = null
  const recordNext = (ts: number) => {
    if (ts > now && (nextScheduledAt === null || ts < nextScheduledAt)) {
      nextScheduledAt = ts
    }
  }

  for (const session of rawSessions) {
    const plan = await ctx.db.get(session.studyPlanRevisionId)
    if (!plan || plan.userId !== userId || !plan.blueprintRevisionId) continue
    const [root, blueprint, objective, voidRow] = await Promise.all([
      ctx.db.get(plan.studyPlanId),
      ctx.db.get(plan.blueprintRevisionId),
      ctx.db.get(session.primaryObjectiveId),
      ctx.db.get(plan.learningVoidId),
    ])
    if (
      !root || root.userId !== userId
      || !blueprint || blueprint.userId !== userId
      || !objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprint._id
      || !voidRow || voidRow.userId !== userId || voidRow.status === 'archived'
    ) {
      continue
    }
    const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
    if (!folder) continue
    const decision = guard.resolveContinue({
      rawRefs: [
        voidRow.teachingExecutionRef,
        blueprint.teachingExecutionRef,
        root.teachingExecutionRef,
        plan.teachingExecutionRef,
        session.teachingExecutionRef,
      ],
      pilotAllows: !hasStoredPilotScope(voidRow)
        && !hasStoredPilotScope(blueprint)
        && !hasStoredPilotScope(root)
        && !hasStoredPilotScope(plan)
        && !hasStoredPilotScope(session)
        && !hasStoredPilotScope(folder),
    })
    if (!decision.allowed) continue
    if (
      (root.activeRevisionId !== plan._id || plan.status !== 'accepted')
      && !(await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
    ) {
      continue
    }
    if (blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision) continue
    try {
      await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id)
    }
    catch {
      continue
    }

    const timezone = session.timezone ?? plan.timezone ?? 'UTC'
    if (session.status === 'blocked' || session.status === 'generation_failed') {
      if (isTestOnlyMeasurementSession(session) && !isPhaseEDelayedTestOnlySession(session)) continue
      if (session.scheduledEndAt !== undefined && session.scheduledEndAt < now) continue
      const isDelayed = session.placementKind === 'retained_review' && session.assessmentPurpose === 'retained_transfer'
      const candidatePriority = isDelayed ? 1 : 2
      if (!blockedCandidate || candidatePriority < blockedCandidate.priority || session.scheduledStartAt < blockedCandidate.session.scheduledStartAt) {
        blockedCandidate = {
          priority: candidatePriority,
          reason: session.auditReasonCode ?? 'generation_failed',
          session,
          canRetryGeneration: true,
        }
      }
      continue
    }

    const content = session.status === 'in_progress' && session.startedSessionContentRevision !== undefined
      ? await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', session.startedSessionContentRevision!))
        .unique()
      : await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', userId).eq('studySessionId', session._id))
        .order('desc')
        .first()
    if (!content || content.status !== 'published'
      || (session.status === 'in_progress' && (session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision))) {
      continue
    }
    const contentDecision = guard.resolveContinue({
      rawRefs: [session.teachingExecutionRef, content.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(content),
    })
    if (!contentDecision.allowed) continue

    if (isTestOnlyMeasurementSession(session) || isTestOnlyMeasurementSession(content)) {
      if (!isPhaseEDelayedTestOnlySession(session)) continue
      const opp = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
      if (!opp || opp.userId !== userId || opp.submissionId !== undefined) continue
      const oppDecision = guard.resolveContinue({
        rawRefs: [session.teachingExecutionRef, opp.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(opp),
      })
      if (!oppDecision.allowed) continue
      if (now < opp.openAt) {
        recordNext(opp.openAt)
        continue
      }
      if (now >= opp.closeAt || (session.scheduledEndAt !== undefined && session.scheduledEndAt < now)) continue
      const state = await readLearnAssessmentStateForOwner(ctx, userId, opp._id, 'today', undefined, undefined, guard)
      if (state.status !== 'available' || (session.status !== 'in_progress' && !state.capabilities.canDeliver && !state.capabilities.canSubmit)) {
        const canRetry = session.status === 'ready'
          && opp.phase === 'ready'
          && opp.deliveryGrantId === undefined
          && state.status === 'unavailable'
          && state.reasonCodes.includes('novel_item_unavailable')
        const reason = state.status === 'unavailable' ? (state.reasonCodes[0] ?? 'assessment_unavailable') : 'assessment_unavailable'
        if (!blockedCandidate || 1 < blockedCandidate.priority) {
          blockedCandidate = {
            priority: 1,
            reason,
            session,
            canRetryGeneration: canRetry,
          }
        }
        continue
      }
      readyCandidates.push({
        priority: session.status === 'in_progress' ? 0 : 1,
        session,
        content,
        contentRevision: content.revision,
        objective,
        plan,
        root,
        voidRow,
        blueprint,
        timezone,
        assessmentOpportunityId: opp._id,
      })
      continue
    }

    if (shouldFailClosedOnPhaseDRecord(owner, 'today', session, content)) continue
    if (session.status !== 'in_progress') {
      if (session.scheduledEndAt !== undefined && session.scheduledEndAt < now) continue
      const isDueToday = session.scheduledStartAt <= now
        || localDateAt(session.scheduledStartAt, timezone) === localDateAt(now, timezone)
      if (!isDueToday) {
        recordNext(session.scheduledStartAt)
        continue
      }
    }
    readyCandidates.push({
      priority: session.status === 'in_progress' ? 0 : 2,
      session,
      content,
      contentRevision: content.revision,
      objective,
      plan,
      root,
      voidRow,
      blueprint,
      timezone,
      ...(session.assessmentOpportunityId ? { assessmentOpportunityId: session.assessmentOpportunityId } : {}),
    })
  }

  if (readyCandidates.length > 0) {
    readyCandidates.sort((a, b) =>
      a.priority - b.priority
      || a.session.scheduledStartAt - b.session.scheduledStartAt
      || String(a.session._id).localeCompare(String(b.session._id)),
    )
    const phaseDEnabled = resolveCallerPhaseDEligibility(owner, 'today').phaseDEnabled
    for (const best of readyCandidates) {
      let teachingProjection: Extract<LearnTodayTeachingProjection, { status: 'available' }> | undefined
      let estimatedMinutes: number | null = best.objective.estimatedMinutes ?? null
      if (
        phaseDEnabled
        && !isTestOnlyMeasurementSession(best.session)
        && best.content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      ) {
        const projected = await loadPhaseDSessionProjectionForOwner(ctx, userId, {
          flow: 'today',
          owner,
          session: best.session,
          plan: best.plan,
          learningVoid: best.voidRow,
          blueprint: best.blueprint,
          objective: best.objective,
          content: best.content,
          includeSavedResponse: false,
          guard,
        })
        const apiProjection = projected
          ? buildTodayTeachingProjection(projected, {
              studySessionId: best.session._id,
              sessionStatus: best.session.status,
            })
          : null
        if (!projected || !apiProjection) continue
        teachingProjection = apiProjection
        estimatedMinutes = projected.workload.effectiveDurationMinutes
      }
      // Revision pins the shipped Today session needs to start and submit work.
      const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, best.session, best.plan, best.root)
      return {
        kind: 'ready',
        learningVoidId: best.voidRow._id,
        sessionId: best.session._id,
        sessionRevision: best.session.revision,
        sessionStatus: best.session.status === 'in_progress' ? 'in_progress' : 'ready',
        contentRevision: best.contentRevision,
        placementKind: best.session.placementKind === 'retained_review' ? 'retained_review' : 'learning',
        ...(best.session.assessmentPurpose ? { assessmentPurpose: best.session.assessmentPurpose } : {}),
        ...(best.assessmentOpportunityId ? { assessmentOpportunityId: best.assessmentOpportunityId } : {}),
        objectiveId: best.objective._id,
        objectiveTitle: best.objective.title,
        objectiveCapability: best.objective.capability ?? null,
        estimatedMinutes,
        planRecordRevision: planAuthority?.recordRevision ?? best.plan.recordRevision ?? 1,
        blueprintRecordRevision: best.blueprint.recordRevision,
        scheduledStartAt: best.session.scheduledStartAt,
        scheduledEndAt: best.session.scheduledEndAt ?? null,
        timezone: best.timezone,
        nextScheduledAt,
        ...(teachingProjection ? { teachingProjection } : {}),
      }
    }
  }
  if (blockedCandidate) {
    return {
      kind: 'blocked',
      reason: blockedCandidate.reason,
      sessionId: blockedCandidate.session._id,
      sessionRevision: blockedCandidate.session.revision,
      canRetryGeneration: blockedCandidate.canRetryGeneration,
      nextScheduledAt,
    }
  }
  return { kind: 'empty', nextScheduledAt }
}
