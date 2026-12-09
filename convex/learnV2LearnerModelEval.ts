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

function extractOpportunityCaseId(opp: Doc<'learnAssessmentOpportunities'>): string {
  return opp.assessmentPins.kind === 'measurement'
    ? String(opp.assessmentPins.itemPins.caseId)
    : String(opp.assessmentPins.caseId)
}

function extractOpportunityFormId(opp: Doc<'learnAssessmentOpportunities'>): string | null {
  return opp.assessmentPins.kind === 'measurement'
    ? `${String(opp.assessmentPins.itemPins.familyId)}:${opp.assessmentPins.itemPins.formLabel}`
    : null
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
      .take(MAX_OWNER_MAPPINGS_SCAN + 1),
    ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(MAX_OWNER_OPPORTUNITIES_SCAN + 1),
  ])

  if (mappings.length > MAX_OWNER_MAPPINGS_SCAN) {
    throw new LearnInputValidationError(
      `Offline shadow evaluation exceeded bounded concept mappings cap (${MAX_OWNER_MAPPINGS_SCAN})`,
    )
  }
  if (opportunities.length > MAX_OWNER_OPPORTUNITIES_SCAN) {
    throw new LearnInputValidationError(
      `Offline shadow evaluation exceeded bounded assessment opportunities cap (${MAX_OWNER_OPPORTUNITIES_SCAN})`,
    )
  }

  // Group objective mappings by objectiveId so each delayed opportunity can be scoped strictly
  // to its blueprintRevisionId (or unscoped mappings) and checked for disputes, ambiguity, and active concept.
  const mappingsByObjective = new Map<string, Doc<'learnConceptMappings'>[]>()
  for (const mapping of mappings) {
    if (!mapping.objectiveId) continue
    const objKey = String(mapping.objectiveId)
    const list = mappingsByObjective.get(objKey) ?? []
    list.push(mapping)
    mappingsByObjective.set(objKey, list)
  }

  const conceptActiveCache = new Map<string, boolean>()
  const isActiveConceptCapability = async (mapping: Doc<'learnConceptMappings'>): Promise<boolean> => {
    if (!mapping.capabilityId) return false
    const cacheKey = `${String(mapping.conceptId)}:${String(mapping.capabilityId)}`
    const cached = conceptActiveCache.get(cacheKey)
    if (cached !== undefined) return cached
    const [concept, capability] = await Promise.all([
      ctx.db.get(mapping.conceptId),
      ctx.db.get(mapping.capabilityId),
    ])
    const active = Boolean(
      concept
      && concept.userId === userId
      && concept.status === 'active'
      && capability
      && capability.userId === userId
      && capability.conceptId === concept._id,
    )
    conceptActiveCache.set(cacheKey, active)
    return active
  }

  const oppBySubmissionId = new Map<string, Doc<'learnAssessmentOpportunities'>>()
  for (const opp of opportunities) {
    if (opp.submissionId) {
      oppBySubmissionId.set(String(opp.submissionId), opp)
    }
  }

  // Resolve exact, unambiguous, non-disputed, active-concept targetKey per eligible delayed opportunity.
  const eligibleDelayedOpps: Array<{
    opp: Doc<'learnAssessmentOpportunities'>
    horizon: LearnOfflineEvalHorizon
    forecastAtUtcMs: number
    targetKey: string
  }> = []
  for (const opp of opportunities) {
    if (opp.purpose.kind !== 'measurement_delayed') continue
    const horizon: LearnOfflineEvalHorizon = opp.purpose.horizonDays === 30 ? 'day_30' : 'day_7'
    const forecastAtUtcMs = opp.purpose.clock.openAt
    if (forecastAtUtcMs > cutoffUtcMs) continue

    const objMappings = mappingsByObjective.get(String(opp.objectiveId)) ?? []
    const scopedMappings = objMappings.filter(
      mapping => mapping.blueprintRevisionId === undefined || mapping.blueprintRevisionId === opp.blueprintRevisionId,
    )
    if (scopedMappings.some(mapping => mapping.state === 'disputed')) {
      continue
    }
    const approvedExact = scopedMappings.filter(
      mapping => mapping.state === 'approved' && mapping.relation === 'exact' && mapping.capabilityId !== undefined,
    )
    if (approvedExact.length !== 1) {
      continue
    }
    const exactMapping = approvedExact[0]!
    if (!(await isActiveConceptCapability(exactMapping))) {
      continue
    }
    const targetKey = buildConceptTargetKey(exactMapping.conceptId, exactMapping.capabilityId!)
    eligibleDelayedOpps.push({ opp, horizon, forecastAtUtcMs, targetKey })
  }

  // Load bounded observation links and open dispute state per referenced targetKey (fail closed on cap overflow).
  const linksByTargetKey = new Map<string, Doc<'learnConceptObservationLinks'>[]>()
  const openDisputeCountByTargetKey = new Map<string, number>()
  const uniqueTargetKeys = [...new Set(eligibleDelayedOpps.map(item => item.targetKey))]
  for (const targetKey of uniqueTargetKeys) {
    const [links, projection, openDisputeEvents] = await Promise.all([
      ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
          q.eq('userId', userId)
            .eq('targetKey', targetKey)
            .eq('useKind', 'knowledge')
            .eq('status', 'admitted')
            .lte('acceptedAt', cutoffUtcMs),
        )
        .order('desc')
        .take(MAX_OWNER_LINKS_PER_TARGET + 1),
      ctx.db
        .query('learnLearnerModelProjections')
        .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
        .first(),
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
          q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', targetKey),
        )
        .take(1),
    ])
    if (links.length > MAX_OWNER_LINKS_PER_TARGET) {
      throw new LearnInputValidationError(
        `Offline shadow evaluation exceeded bounded observation links cap (${MAX_OWNER_LINKS_PER_TARGET})`,
      )
    }
    linksByTargetKey.set(targetKey, links)
    openDisputeCountByTargetKey.set(
      targetKey,
      Math.max(projection?.openDisputeCount ?? 0, openDisputeEvents.length),
    )
  }

  const targets: OfflineEvalTargetInput[] = []
  for (const { opp, horizon, forecastAtUtcMs, targetKey } of eligibleDelayedOpps) {
    const rawLinks = linksByTargetKey.get(targetKey) ?? []
    const observations: OfflineEvalObservationInput[] = []
    for (const link of rawLinks) {
      if (typeof link.passed !== 'boolean') continue
      const obsOpp = oppBySubmissionId.get(String(link.submissionId))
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
        formId: obsOpp ? extractOpportunityFormId(obsOpp) : null,
      })
    }

    let outcomeStatus: OfflineEvalOutcomeStatus = 'missing'
    let outcomePassed: boolean | null = null
    let outcomeAuthorized = false
    let outcomeRetained = false
    let outcomeCaseNovel = false
    let outcomeUnassisted = false
    let outcomeT0Backed = false
    let pasteOrFocusFlagged = false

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
          pasteOrFocusFlagged = response.assistanceSnapshot.pasteObserved === true
            || response.assistanceSnapshot.focusLossObserved === true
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

    const formId = extractOpportunityFormId(opp)
    targets.push({
      targetId: String(opp._id),
      learnerKey: userId,
      targetKey,
      population: mapOpportunityPopulation(opp),
      horizon,
      forecastAtUtcMs,
      activeKnowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
      targetSubmissionId: opp.submissionId ? String(opp.submissionId) : null,
      targetCaseId: extractOpportunityCaseId(opp),
      targetFormId: formId,
      formId,
      startingLevel: opp.depth,
      pasteOrFocusFlagged,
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
      openDisputeCount: openDisputeCountByTargetKey.get(targetKey) ?? 0,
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
