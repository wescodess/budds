import { v } from 'convex/values'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_LEARNER_MODEL_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LearnAccessError, LearnInputValidationError } from '../shared/learn-v2-errors'
import {
  LEARN_OFFLINE_EVAL_LIMITS,
  LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
  evaluateLearnerModelOfflineShadow,
  type LearnerModelOfflineShadowEvaluationReport,
  type OfflineEvalEvidenceOrigin,
  type LearnOfflineEvalHorizon,
  type OfflineEvalObservationInput,
  type OfflineEvalObservationSourceKind,
  type OfflineEvalOutcomeStatus,
  type LearnOfflineEvalPopulation,
  type OfflineEvalTargetInput,
} from '../shared/learn-v2-learner-model-eval'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { buildConceptTargetKey } from './lib/learnConceptIdentity'
import { hasLearnV2Access } from './lib/learnV2Access'
import { assertOwnerIdentityMatchInTx } from './lib/learnV2LearnerModelIngestion'
import { isAuthorityFenceActive } from './lib/learnV2LearnerModelReplay'
import { internalQuery } from './lib/pilotSpaceFunctions'

const MAX_OWNER_MAPPINGS_SCAN = 32
const MAX_OWNER_OPPORTUNITIES_SCAN = 64
const MAX_OWNER_LINKS_PER_TARGET = 64

export const LEARNER_MODEL_EVAL_DISABLED_RESPONSE = Object.freeze({
  version: LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
  modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
  status: 'disabled' as const,
  readinessStatus: 'insufficient_data' as const,
  liveProviderSpendUsd: 0 as const,
  reasonCodes: ['disabled' as const],
})

export function isLearnerModelOfflineEvalEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.learnerModel
}

export type RunOfflineShadowEvaluationResult =
  | typeof LEARNER_MODEL_EVAL_DISABLED_RESPONSE
  | Readonly<{
    version: typeof LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION
    modelPolicyVersion: typeof LEARN_V2_LEARNER_MODEL_VERSION
    status: 'ok'
    report: LearnerModelOfflineShadowEvaluationReport
  }>

function mapOpportunityPopulation(opp: Doc<'learnAssessmentOpportunities'>): LearnOfflineEvalPopulation {
  if (opp.contextPins.kind === 'calibration') {
    return opp.contextPins.origin === 'canvas' ? 'canvas' : 'today'
  }
  if (opp.contextPins.kind === 'planned_measurement') {
    return opp.contextPins.checkSurface?.surface === 'canvas' ? 'canvas' : 'today'
  }
  return opp.contextPins.canvas !== undefined || opp.contextPins.checkSurface?.surface === 'canvas'
    ? 'canvas'
    : 'today'
}

function mapObservationSourceKind(
  link: Doc<'learnConceptObservationLinks'>,
  oppBySubmissionId: ReadonlyMap<string, Doc<'learnAssessmentOpportunities'>>,
): OfflineEvalObservationSourceKind {
  const opp = oppBySubmissionId.get(String(link.submissionId))
  if (opp) {
    if (opp.purpose.kind === 'measurement_delayed') return 'measurement_delayed'
    if (opp.purpose.kind === 'measurement_cold') return 'measurement_cold'
    if (opp.purpose.kind === 'calibration') return 'calibration'
  }
  if (link.heldOutMeasurement) return 'measurement_delayed'
  return 'instructional'
}

/**
 * Bounded owner-scoped offline shadow evaluation runner (`#474` §7).
 *
 * Guarantees:
 * - Strictly gated behind `HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.learnerModel`
 *   (zero DB reads when off -> `#642` parity).
 * - Owner-only: enforces `assertOwnerIdentityMatchInTx`, `!hasAccountDeletionTombstone`, and `hasLearnV2Access`.
 * - Zero live provider calls (`liveProviderSpendUsd: 0`), zero `.collect()`, zero `for await`.
 */
export async function runOfflineShadowEvaluationInTx(
  ctx: QueryCtx,
  userId: string,
  args: {
    evaluationId: string
    bootstrapSeed: string
    bootstrapReplicates?: number
    evidenceOrigin?: OfflineEvalEvidenceOrigin
    cutoffUtcMs?: number
    frozenTargets?: readonly OfflineEvalTargetInput[]
  },
): Promise<RunOfflineShadowEvaluationResult> {
  if (!isLearnerModelOfflineEvalEnabled()) {
    return LEARNER_MODEL_EVAL_DISABLED_RESPONSE
  }

  await assertOwnerIdentityMatchInTx(ctx, userId)
  if (await hasAccountDeletionTombstone(ctx, userId)) {
    throw new LearnAccessError('Account deletion is in progress')
  }
  if (!(await hasLearnV2Access(ctx, userId))) {
    throw new LearnAccessError('Learn V2 access denied')
  }

  const replicates = args.bootstrapReplicates ?? LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates
  if (!Number.isSafeInteger(replicates) || replicates < 1 || replicates > LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates) {
    throw new LearnInputValidationError(
      `bootstrapReplicates must be an integer between 1 and ${LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates}`,
    )
  }

  if (args.frozenTargets !== undefined) {
    const report = evaluateLearnerModelOfflineShadow({
      evaluationId: args.evaluationId,
      bootstrapSeed: args.bootstrapSeed,
      bootstrapReplicates: replicates,
      evidenceOrigin: args.evidenceOrigin ?? 'synthetic_fixture',
      cutoffUtcMs: args.cutoffUtcMs,
      targets: args.frozenTargets,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
      modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok',
      report,
    }
  }

  const cutoffUtcMs = args.cutoffUtcMs ?? Date.now()
  const [state, mappings, opportunities] = await Promise.all([
    ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first(),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(MAX_OWNER_MAPPINGS_SCAN),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(MAX_OWNER_OPPORTUNITIES_SCAN),
  ])

  // Map approved exact objective mappings to `(conceptId, capabilityId)` targetKeys.
  // Exclude any objective with ambiguous approved exact mappings OR any open disputed mapping.
  const exactTargetByObjective = new Map<string, string>()
  const ambiguousObjectives = new Set<string>()
  const disputedObjectives = new Set<string>()
  for (const mapping of mappings) {
    if (!mapping.objectiveId) continue
    const objKey = String(mapping.objectiveId)
    if (mapping.state === 'disputed') {
      disputedObjectives.add(objKey)
      continue
    }
    if (mapping.state !== 'approved' || mapping.relation !== 'exact' || !mapping.capabilityId) {
      continue
    }
    const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)
    const existing = exactTargetByObjective.get(objKey)
    if (existing && existing !== targetKey) {
      ambiguousObjectives.add(objKey)
    }
    else {
      exactTargetByObjective.set(objKey, targetKey)
    }
  }
  for (const objKey of ambiguousObjectives) {
    exactTargetByObjective.delete(objKey)
  }
  for (const objKey of disputedObjectives) {
    exactTargetByObjective.delete(objKey)
  }

  const oppBySubmissionId = new Map<string, Doc<'learnAssessmentOpportunities'>>()
  for (const opp of opportunities) {
    if (opp.submissionId) {
      oppBySubmissionId.set(String(opp.submissionId), opp)
    }
  }

  // Load bounded observation links per referenced targetKey.
  const linksByTargetKey = new Map<string, Doc<'learnConceptObservationLinks'>[]>()
  const uniqueTargetKeys = [...new Set(exactTargetByObjective.values())].slice(0, MAX_OWNER_MAPPINGS_SCAN)
  for (const targetKey of uniqueTargetKeys) {
    const links = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
        q.eq('userId', userId)
          .eq('targetKey', targetKey)
          .eq('useKind', 'knowledge')
          .eq('status', 'admitted')
          .lte('acceptedAt', cutoffUtcMs),
      )
      .order('desc')
      .take(MAX_OWNER_LINKS_PER_TARGET)
    linksByTargetKey.set(targetKey, links)
  }

  const targets: OfflineEvalTargetInput[] = []
  for (const opp of opportunities) {
    if (opp.purpose.kind !== 'measurement_delayed') continue
    const horizon: LearnOfflineEvalHorizon = opp.purpose.horizonDays === 30 ? 'day_30' : 'day_7'
    const forecastAtUtcMs = opp.purpose.clock.openAt
    if (forecastAtUtcMs > cutoffUtcMs) continue

    const targetKey = exactTargetByObjective.get(String(opp.objectiveId))
    if (!targetKey) continue

    const rawLinks = linksByTargetKey.get(targetKey) ?? []
    const observations: OfflineEvalObservationInput[] = []
    for (const link of rawLinks) {
      if (typeof link.passed !== 'boolean') continue
      observations.push({
        observationId: String(link._id),
        submissionId: String(link.submissionId),
        caseId: link.caseId ? String(link.caseId) : null,
        componentKey: link.componentKey,
        componentRosterSize: link.componentRosterSize,
        passed: link.passed,
        status: link.status,
        heldOutMeasurement: link.heldOutMeasurement,
        acceptedAtUtcMs: link.acceptedAt,
        availableAtUtcMs: link.availableAt,
        knowledgeResetEpoch: link.knowledgeResetEpoch,
        sourceKind: mapObservationSourceKind(link, oppBySubmissionId),
      })
    }

    let outcomeStatus: OfflineEvalOutcomeStatus = 'missing'
    let outcomePassed: boolean | null = null
    let outcomeAuthorized = false
    let outcomeRetained = false
    let outcomeCaseNovel = false
    let outcomeUnassisted = false
    let outcomeT0Backed = false

    if (opp.phase === 'scored_pass' || opp.phase === 'scored_fail') {
      const response = opp.submissionId ? await ctx.db.get(opp.submissionId) : null
      if (response && response.userId === userId) {
        if (response.acceptedAt > cutoffUtcMs) {
          // Do not leak outcomes accepted after cutoffUtcMs into an evaluation snapshot.
          outcomeStatus = 'missing'
          outcomePassed = null
        }
        else {
          outcomeAuthorized = response.evidenceStatus === 'available' && response.invalidatedAt === undefined
          outcomeRetained = response.evidenceStatus === 'available'
          outcomeCaseNovel = response.assistanceSnapshot.priorExposure === 'prospectively_unexposed'
          outcomeUnassisted = response.assistanceSnapshot.state === 'unassisted'
          outcomeT0Backed = response.currentEligibility === 'eligible' && response.validitySnapshot.status === 'valid'
          outcomeStatus = 'observed'
          outcomePassed = opp.phase === 'scored_pass'
        }
      }
      else {
        outcomeStatus = 'unscored'
      }
    }
    else if (
      opp.phase === 'submitted_sealed'
      || opp.phase === 'scoring_pending'
      || opp.phase === 'retryable_failure'
      || opp.phase === 'reconciliation_required'
    ) {
      outcomeStatus = 'unscored'
    }
    else if (
      opp.phase === 'preparing'
      || opp.phase === 'ready'
      || opp.phase === 'test_open'
      || opp.phase === 'abandoned'
    ) {
      outcomeStatus = 'missing'
    }
    else if (opp.phase === 'cancelled' || opp.phase === 'invalid') {
      outcomeStatus = 'ineligible'
    }

    targets.push({
      targetId: String(opp._id),
      learnerKey: userId,
      targetKey,
      population: mapOpportunityPopulation(opp),
      horizon,
      forecastAtUtcMs,
      activeKnowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
      targetSubmissionId: opp.submissionId ? String(opp.submissionId) : null,
      outcomeStatus,
      outcomePassed,
      outcomeAuthorized,
      outcomeRetained,
      outcomeCaseNovel,
      outcomeUnassisted,
      outcomeT0Backed,
      observations,
      authorityFenceActive: state ? isAuthorityFenceActive(state) : false,
      personalizationEnabled: state?.enabled ?? true,
    })
  }

  const report = evaluateLearnerModelOfflineShadow({
    evaluationId: args.evaluationId,
    bootstrapSeed: args.bootstrapSeed,
    bootstrapReplicates: replicates,
    evidenceOrigin: args.evidenceOrigin ?? 'synthetic_fixture',
    cutoffUtcMs,
    targets,
  })

  return {
    version: LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    status: 'ok',
    report,
  }
}

export const runOfflineShadowEvaluation = internalQuery({
  args: {
    userId: v.string(),
    evaluationId: v.string(),
    bootstrapSeed: v.string(),
    bootstrapReplicates: v.optional(v.number()),
    evidenceOrigin: v.optional(v.union(v.literal('synthetic_fixture'), v.literal('real_production_shadow'))),
    cutoffUtcMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<RunOfflineShadowEvaluationResult> => {
    return await runOfflineShadowEvaluationInTx(ctx, args.userId, {
      evaluationId: args.evaluationId,
      bootstrapSeed: args.bootstrapSeed,
      bootstrapReplicates: args.bootstrapReplicates,
      evidenceOrigin: args.evidenceOrigin,
      cutoffUtcMs: args.cutoffUtcMs,
    })
  },
})
