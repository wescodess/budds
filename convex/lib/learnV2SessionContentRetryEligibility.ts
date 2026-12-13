import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { resolveLearnJobProviderModel } from '../../server/utils/learn-model-router'
import { LearnBlueprintAuthorityError } from '../../shared/learn-v2-errors'
import {
  canonicalLearnerBriefDigest,
  evaluateGenerationReconciliationPolicy,
} from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_GENERATOR_VERSION_V2,
  LEARN_V2_PROSE_COVERAGE_VERSION,
} from '../../shared/learn-v2-session-content'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import { resolveAuthoritativeSessionWorkloadForOwner } from './learnV2CalibrationWorkload'
import { readLearnActiveWorkPlan } from './learnV2FixedChecks'
import {
  LEARN_V2_GENERATOR_PROMPT_VERSION,
  LEARN_V2_GENERATOR_SCHEMA_VERSION,
} from './learnV2GenerationPayload'
import {
  assembleLearnerBriefForOwner,
  assertLearnerBriefCurrent,
  computeScopedHistoryWatermarkForOwner,
  isPhaseDTeachingEnabled,
} from './learnV2LearnerBrief'
import { isTestOnlyMeasurementSession } from './learnV2MeasurementItems'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { isLivePhaseDSessionContentProviderEnabled } from './learnV2RevisionReplacement'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import type { VersionedTeachingTxGuard } from './learnV2TeachingSlice4Guards'

const SESSION_CONTENT_JOB_TYPE = 'session_content_generation' as const

export function isPhaseDTrackedSessionContentJob(job: Doc<'learnJobs'>): boolean {
  return (
    job.briefSnapshotId !== undefined
    || job.reconciliationState !== undefined
    || job.providerRequestDigest !== undefined
    || job.verifierRequestDigest !== undefined
  )
}

export function isLivePhaseDSessionContentProviderReady(
  job: Pick<Doc<'learnJobs'>, 'providerEnabled'>,
): boolean {
  return job.providerEnabled === true && isLivePhaseDSessionContentProviderEnabled()
}

export function evaluatePhaseDJobRetryPolicy(
  priorJob: Doc<'learnJobs'>,
  attemptsUsed: number,
) {
  const isAmbiguousFailure =
    priorJob.reconciliationState === 'required'
    || Boolean(priorJob.reconciliationRequestDigest)
    || priorJob.terminalReason === 'reconciliation_required'
    || priorJob.terminalReason === 'provider_outcome_unknown'
    || priorJob.terminalReason === 'verifier_outcome_unknown'

  const isDefiniteCall1PreDispatchFailure =
    (priorJob.status === 'failed'
      || (priorJob.status === 'blocked' && priorJob.terminalReason === 'provider_unavailable' && !priorJob.providerRequestDigest))
    && priorJob.reconciliationState === 'not_required'
    && !isAmbiguousFailure
    && !priorJob.verifierRequestDigest
    && !priorJob.heldOutApplicationRequestDigest
    && !priorJob.providerResponseId
    && (priorJob.terminalReason === 'provider_unavailable' || !priorJob.providerRequestDigest)

  const isDefiniteCall2PreDispatchFailure =
    priorJob.status === 'failed'
    && priorJob.reconciliationState === 'not_required'
    && !isAmbiguousFailure
    && !priorJob.verifierRequestDigest
    && Boolean(priorJob.heldOutApplicationRequestDigest)
    && !priorJob.heldOutApplicationResponseId
    && priorJob.terminalReason === 'provider_unavailable'

  const isDefinitePreCall2RoutingOrProviderRefusal =
    (priorJob.status === 'blocked' || priorJob.status === 'failed')
    && priorJob.reconciliationState === 'not_required'
    && !isAmbiguousFailure
    && !priorJob.verifierRequestDigest
    && !priorJob.heldOutApplicationRequestDigest
    && !priorJob.heldOutApplicationResponseId
    && Boolean(priorJob.providerResponseId)
    && priorJob.terminalReason === 'provider_unavailable'

  const isDefinitePreVerifierRoutingOrProviderRefusal =
    (priorJob.status === 'blocked' || priorJob.status === 'failed')
    && priorJob.reconciliationState === 'not_required'
    && !isAmbiguousFailure
    && !priorJob.verifierRequestDigest
    && Boolean(priorJob.providerResponseId)
    && Boolean(priorJob.heldOutApplicationRequestDigest)
    && Boolean(priorJob.heldOutApplicationResponseId)
    && priorJob.terminalReason === 'provider_unavailable'

  const isDefiniteMalformedGeneratorOutput =
    priorJob.status === 'failed'
    && priorJob.reconciliationState === 'not_required'
    && !isAmbiguousFailure
    && !priorJob.verifierRequestDigest
    && (Boolean(priorJob.heldOutApplicationResponseId)
      || (Boolean(priorJob.providerResponseId) && !priorJob.heldOutApplicationRequestDigest))

  const isRetryableDefiniteFailure =
    isDefiniteCall1PreDispatchFailure
    || isDefiniteCall2PreDispatchFailure
    || isDefinitePreCall2RoutingOrProviderRefusal
    || isDefinitePreVerifierRoutingOrProviderRefusal
    || isDefiniteMalformedGeneratorOutput

  const stage = isRetryableDefiniteFailure
    ? 'pre_dispatch' as const
    : priorJob.verifierRequestDigest
      ? 'verifier_dispatched' as const
      : (priorJob.heldOutApplicationRequestDigest || priorJob.providerRequestDigest)
          ? 'generator_dispatched' as const
          : 'pre_dispatch' as const

  const outcome = priorJob.reconciliationState === 'reconciled_candidate'
    ? 'reconciled_candidate' as const
    : priorJob.reconciliationState === 'reconciled_no_candidate'
      ? 'reconciled_no_candidate' as const
      : isAmbiguousFailure
        || (priorJob.status === 'blocked' && stage !== 'pre_dispatch')
        ? 'unknown_outcome' as const
        : 'definitive_failure' as const

  return evaluateGenerationReconciliationPolicy({
    stage,
    outcome,
    attemptsUsed,
    reconciliationRecordDigest: priorJob.reconciliationRecordDigest ?? null,
    requestedNewIdempotencyKey: true,
    requestedShortcutReason: stage !== 'pre_dispatch' && priorJob.status === 'blocked' && !priorJob.reconciliationRecordDigest
      ? 'provider_outcome_reviewed_no_candidate'
      : null,
  })
}

export type RetryablePriorSessionContentJob = Doc<'learnJobs'> & {
  dispatchSupportingSourceSnapshotIds: NonNullable<Doc<'learnJobs'>['dispatchSupportingSourceSnapshotIds']>
}

export type SessionContentRetryEligibilityResult =
  | {
    eligible: true
    isPhaseDRetry: false
    priorJob: RetryablePriorSessionContentJob
  }
  | {
    eligible: true
    isPhaseDRetry: true
    priorJob: RetryablePriorSessionContentJob
    attemptsUsed: number
    policyDecision: ReturnType<typeof evaluatePhaseDJobRetryPolicy>
    replacementProviderEnabled: boolean
    primaryObjective: Doc<'learnObjectives'>
    workloadContract: Awaited<ReturnType<typeof resolveAuthoritativeSessionWorkloadForOwner>>
    priorBrief: Doc<'learnLearnerBriefSnapshots'> | null
    reuseBriefSnapshot: Doc<'learnLearnerBriefSnapshots'> | null
    supersedePriorBrief: Doc<'learnLearnerBriefSnapshots'> | null
  }
  | {
    eligible: false
    kind: 'unavailable' | 'input_error' | 'active_plan_error' | 'blueprint_error'
    message: string
    blueprintError?: LearnBlueprintAuthorityError
  }

export async function evaluateSessionContentRetryEligibilityForOwner(
  ctx: QueryCtx,
  args: {
    userId: string
    session: Doc<'studySessions'>
    plan: Doc<'studyPlanRevisions'>
    root: Doc<'studyPlans'>
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    primaryObjective?: Doc<'learnObjectives'> | null
    now: number
    guard?: VersionedTeachingTxGuard
    expectedTeachingExecutionRef?: Doc<'studySessions'>['teachingExecutionRef']
  },
): Promise<SessionContentRetryEligibilityResult> {
  const { userId, session, plan, root, learningVoid, blueprint, now, guard, expectedTeachingExecutionRef } = args

  if (isTestOnlyMeasurementSession(session)) {
    return { eligible: false, kind: 'input_error', message: 'Assessment generation cannot be retried' }
  }
  if (!['blocked', 'generation_failed'].includes(session.status)) {
    return { eligible: false, kind: 'input_error', message: 'Study session is not retryable' }
  }
  if (
    root.activeRevisionId !== plan._id
    || plan.status !== 'accepted'
    || blueprint.status !== 'accepted'
    || plan.blueprintRecordRevision !== blueprint.recordRevision
  ) {
    return { eligible: false, kind: 'input_error', message: 'Study session is not current' }
  }
  const activeWorkPlan = await readLearnActiveWorkPlan(ctx, userId, plan)
  if (!activeWorkPlan) {
    return { eligible: false, kind: 'active_plan_error', message: 'Learn follow-up active plan unavailable' }
  }
  try {
    await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  }
  catch (error) {
    if (error instanceof LearnBlueprintAuthorityError) {
      return { eligible: false, kind: 'blueprint_error', message: error.message, blueprintError: error }
    }
    throw error
  }

  const terminalJobs = (await Promise.all((['blocked', 'failed'] as const).map(status => ctx.db.query('learnJobs')
    .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
      q.eq('userId', userId).eq('studySessionId', session._id).eq('type', SESSION_CONTENT_JOB_TYPE).eq('status', status),
    )
    .order('desc')
    .take(8)))).flat().sort((a, b) => (b.updatedAt ?? b._creationTime) - (a.updatedAt ?? a._creationTime))
  const priorJobDoc = terminalJobs[0]
  if (
    !priorJobDoc
    || (!guard && !isLegacyTeachingAllowed([priorJobDoc.teachingExecutionRef]))
    || priorJobDoc.studyPlanRevisionId !== plan._id
    || priorJobDoc.blueprintRevisionId !== blueprint._id
    || !priorJobDoc.dispatchSupportingSourceSnapshotIds?.length
  ) {
    return { eligible: false, kind: 'input_error', message: 'Session generation cannot be retried safely' }
  }
  const priorJob: RetryablePriorSessionContentJob = {
    ...priorJobDoc,
    dispatchSupportingSourceSnapshotIds: priorJobDoc.dispatchSupportingSourceSnapshotIds,
  }
  if (guard) {
    const priorJobDecision = guard.resolveContinue({
      rawRefs: [session.teachingExecutionRef, priorJob.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(priorJob),
    })
    if (!priorJobDecision.allowed) {
      return { eligible: false, kind: 'unavailable', message: 'unavailable' }
    }
  }

  const activeJobs = (await Promise.all((['queued', 'leased', 'running'] as const).map(status => ctx.db.query('learnJobs')
    .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
      q.eq('userId', userId).eq('studySessionId', session._id).eq('type', SESSION_CONTENT_JOB_TYPE).eq('status', status),
    )
    .take(1)))).flat()
  if (!guard && activeJobs.some(activeJob => !isLegacyTeachingAllowed([activeJob.teachingExecutionRef]))) {
    return { eligible: false, kind: 'input_error', message: 'Study session is not retryable' }
  }
  if (activeJobs.length > 0) {
    return { eligible: false, kind: 'input_error', message: 'Session generation is already in progress' }
  }

  const isPhaseDRetry = !hasStoredPilotScope(session)
    && !hasStoredPilotScope(priorJob)
    && (isPhaseDTrackedSessionContentJob(priorJob) || priorJob.commandIntentDigest !== undefined || isPhaseDTeachingEnabled('today'))

  if (!isPhaseDRetry) {
    return { eligible: true, isPhaseDRetry: false, priorJob }
  }

  const attemptsUsed = Math.max(priorJob.attempts ?? 0, terminalJobs.length)
  const policyDecision = evaluatePhaseDJobRetryPolicy(priorJob, attemptsUsed)
  if (policyDecision.action !== 'retry_same_frozen_input' && policyDecision.action !== 'allow_linked_replacement') {
    return { eligible: false, kind: 'input_error', message: policyDecision.reasonCode }
  }

  const replacementProviderEnabled = isLivePhaseDSessionContentProviderEnabled()
  if (!isLivePhaseDSessionContentProviderReady({ providerEnabled: replacementProviderEnabled })) {
    return { eligible: false, kind: 'input_error', message: 'provider_unavailable' }
  }

  const primaryObjective = args.primaryObjective !== undefined
    ? args.primaryObjective
    : await ctx.db.get(session.primaryObjectiveId)
  if (!primaryObjective || primaryObjective.userId !== userId || primaryObjective.blueprintRevisionId !== blueprint._id) {
    return { eligible: false, kind: 'input_error', message: 'Study session is not current' }
  }

  const workloadContract = await resolveAuthoritativeSessionWorkloadForOwner(ctx, userId, {
    learningVoid,
    blueprintRevision: blueprint,
    studyPlanRevision: plan,
    studySession: session,
    primaryObjective,
    asOfUtcMs: now,
    ...(expectedTeachingExecutionRef !== undefined ? { expectedTeachingExecutionRef } : {}),
  })
  if (!workloadContract.validAtAsOf) {
    return {
      eligible: false,
      kind: 'input_error',
      message: workloadContract.blockReasonCodes[0] ?? 'stale_brief_input',
    }
  }

  const priorBrief = priorJob.briefSnapshotId ? await ctx.db.get(priorJob.briefSnapshotId) : null
  let reuseBriefSnapshot: Doc<'learnLearnerBriefSnapshots'> | null = null
  let supersedePriorBrief: Doc<'learnLearnerBriefSnapshots'> | null = null
  if (priorJob.briefSnapshotId) {
    if (!priorBrief || priorBrief.userId !== userId || priorBrief.studySessionId !== session._id || priorBrief.status !== 'frozen') {
      if (policyDecision.action === 'retry_same_frozen_input') {
        return { eligible: false, kind: 'input_error', message: 'stale_brief_input' }
      }
    }
    else {
      const providerModel = priorJob.dispatchRouteSnapshot?.r2?.model.trim()
        || resolveLearnJobProviderModel(
          'R2_session_content',
          priorJob.providerModel?.trim() || process.env.LEARN_V2_SESSION_CONTENT_MODEL,
          undefined,
          process.env.LEARN_V2_SESSION_CONTENT_MODEL,
          priorJob.modelRoutingVersion,
        )
        || 'learn-v2.unconfigured-model'
      const precheckWatermark = await computeScopedHistoryWatermarkForOwner(ctx, userId, {
        learningVoidId: priorBrief.learningVoidId,
        blueprintRevisionId: priorBrief.blueprintRevisionId,
        studyPlanRevisionId: priorBrief.studyPlanRevisionId,
        studySessionId: priorBrief.studySessionId,
        primaryObjectiveId: priorBrief.primaryObjectiveId,
        retrievalObjectiveId: priorBrief.retrievalObjectiveId,
        originatingThreadId: priorBrief.originatingThreadId,
      })
      const depFreshness = await assertLearnerBriefCurrent(ctx, userId, priorBrief._id, {
        catalogRevision: precheckWatermark.catalogRevision,
        historyCoverageWatermark: priorBrief.historyCoverageWatermark,
        nowUtcMs: now,
      })
      const precheckAssembled = depFreshness.status === 'current'
        ? await assembleLearnerBriefForOwner(ctx, userId, {
            learningVoidId: priorBrief.learningVoidId,
            blueprintRevisionId: priorBrief.blueprintRevisionId,
            studyPlanRevisionId: priorBrief.studyPlanRevisionId,
            studySessionId: priorBrief.studySessionId,
            generationJobId: priorBrief.generationJobId,
            purpose: priorBrief.purpose,
            followUpReason: priorBrief.followUpReason,
            basisAttemptId: priorBrief.basisAttemptId,
            originatingThreadId: priorBrief.originatingThreadId,
            originatingActivityId: priorBrief.originatingActivityId,
            asOfUtcMs: priorBrief.asOfUtcMs,
            generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
            schemaVersion: LEARN_V2_GENERATOR_SCHEMA_VERSION,
            promptVersion: LEARN_V2_GENERATOR_PROMPT_VERSION,
            verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
            providerModel,
            teachingEpochPin: priorBrief.teachingEpochPin,
            skipModelContext: priorBrief.modelContextDigest === undefined,
            pinnedModelContextOverflow: priorBrief.modelContextDigest === undefined
              && priorBrief.modelContextReasonCode === 'byte_budget_overflow',
            now: priorBrief.createdAt,
          })
        : null
      const briefStillMatches = Boolean(
        depFreshness.status === 'current'
        && precheckAssembled?.status === 'assembled'
        && canonicalLearnerBriefDigest(precheckAssembled.built.brief) === priorBrief.briefDigest
        && precheckAssembled.snapshotInput.modelContextDigest === priorBrief.modelContextDigest
        && precheckAssembled.snapshotInput.catalogRevision === priorBrief.catalogRevision
        && precheckAssembled.snapshotInput.commandIntentDigest === priorBrief.commandIntentDigest,
      )
      if (briefStillMatches) {
        reuseBriefSnapshot = priorBrief
      }
      else if (policyDecision.action === 'retry_same_frozen_input') {
        return { eligible: false, kind: 'input_error', message: 'stale_brief_input' }
      }
      else {
        supersedePriorBrief = priorBrief
      }
    }
  }

  return {
    eligible: true,
    isPhaseDRetry: true,
    priorJob,
    attemptsUsed,
    policyDecision,
    replacementProviderEnabled,
    primaryObjective,
    workloadContract,
    priorBrief,
    reuseBriefSnapshot,
    supersedePriorBrief,
  }
}
