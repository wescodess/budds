import { v, type Infer } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { query } from './lib/pilotSpaceFunctions'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LearnAccessError } from '../shared/learn-v2-errors'
import {
  buildMasteryLadderReportV1,
  formatMasteryLadderPolicyVersion,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  toMasteryLadderAuditOutcomeStatus,
  type MasteryLadderAuditSlotInput,
  type MasteryLadderProgressionInput,
  type MasteryLadderReportResponseKind,
  type MasteryLadderReportScorerKind,
} from '../shared/learn-v2-mastery-ladder-report'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { extractScorerVersionFromResponse } from './lib/learnV2MasteryLadderAudit'
import { REPORT_MAX_OWNERS, requireReportGrant } from './lib/learnV2MeasurementReportAccess'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

const MAX_REPORT_OWNERS = 64
const MAX_AUDIT_SLOTS_PER_OWNER = 64
const MAX_TOTAL_AUDIT_SLOTS = 512
const MAX_LADDER_RECORDS_PER_OWNER = 64
const MAX_TOTAL_LADDER_RECORDS = 512
const MAX_DECISIONS_PER_RECORD = 64
const MAX_TOTAL_DECISIONS = 1024

const manskiBoundsValidator = v.object({
  lower: v.number(),
  upper: v.number(),
})

const masteryLadderFalseReadinessCellValidator = v.object({
  metricVersion: v.literal(LEARN_V2_FALSE_READINESS_METRIC_VERSION),
  publicationPolicyVersion: v.literal(LEARN_REPORT_PUBLICATION_POLICY_VERSION),
  claimKind: v.literal('first_independent'),
  causalComparisonSupported: v.literal(false),
  observationalOnly: v.literal(true),
  suppressed: v.boolean(),
  status: v.union(
    v.literal('observed_complete'),
    v.literal('partial_observed'),
    v.literal('no_checked_outcomes'),
    v.literal('no_eligible_population'),
    v.literal('insufficient_data'),
  ),
  outcomeCoverage: v.union(
    v.literal('none'),
    v.literal('partial'),
    v.literal('complete'),
    v.literal('unknown'),
  ),
  insufficientCoverage: v.boolean(),
  distinctLearners: v.union(v.number(), v.null()),
  eligibleCount: v.union(v.number(), v.null()),
  checkedCount: v.union(v.number(), v.null()),
  passedCount: v.union(v.number(), v.null()),
  observedFailures: v.union(v.number(), v.null()),
  uncheckedCount: v.union(v.number(), v.null()),
  missingOrInvalidCount: v.union(v.number(), v.null()),
  missingInventoryCount: v.union(v.number(), v.null()),
  expiredUncheckedCount: v.union(v.number(), v.null()),
  invalidatedCount: v.union(v.number(), v.null()),
  observedRate: v.union(v.number(), v.null()),
  coverage: v.union(v.number(), v.null()),
  manskiBounds: v.union(manskiBoundsValidator, v.null()),
  reasonCodes: v.array(v.string()),
})

const masteryLadderStratifiedEntryValidator = v.object({
  dimension: v.union(
    v.literal('policyVersion'),
    v.literal('flow'),
    v.literal('assessmentDemand'),
    v.literal('responseKind'),
    v.literal('scorerKind'),
    v.literal('familyValidity'),
  ),
  key: v.string(),
  causalComparisonSupported: v.literal(false),
  observationalOnly: v.literal(true),
  cell: masteryLadderFalseReadinessCellValidator,
})

const masteryLadderNumericSummaryValidator = v.object({
  count: v.number(),
  mean: v.number(),
  median: v.number(),
  p90: v.number(),
})

const masteryLadderProgressionSummaryValidator = v.object({
  publicationPolicyVersion: v.literal(LEARN_REPORT_PUBLICATION_POLICY_VERSION),
  causalComparisonSupported: v.literal(false),
  observationalOnly: v.literal(true),
  suppressed: v.boolean(),
  distinctLearners: v.union(v.number(), v.null()),
  trackedCapabilityCount: v.union(v.number(), v.null()),
  attainedIndependentCount: v.union(v.number(), v.null()),
  attritionToAwardCount: v.union(v.number(), v.null()),
  attritionToAwardRate: v.union(v.number(), v.null()),
  inventoryExhaustionCount: v.union(v.number(), v.null()),
  notYetMaturedFirstClaimCount: v.union(v.number(), v.null()),
  timeToAwardMs: v.union(masteryLadderNumericSummaryValidator, v.null()),
  attemptsToAward: v.union(masteryLadderNumericSummaryValidator, v.null()),
  reasonCodes: v.array(v.string()),
})

const masteryLadderReattainmentSummaryValidator = v.object({
  publicationPolicyVersion: v.literal(LEARN_REPORT_PUBLICATION_POLICY_VERSION),
  claimKind: v.literal('reattainment'),
  excludedFromPrimaryFalseReadiness: v.literal(true),
  causalComparisonSupported: v.literal(false),
  observationalOnly: v.literal(true),
  suppressed: v.boolean(),
  distinctLearners: v.union(v.number(), v.null()),
  revocationCount: v.union(v.number(), v.null()),
  reattainmentCount: v.union(v.number(), v.null()),
  reattainmentSlotsTotal: v.union(v.number(), v.null()),
  maturedReattainmentSlots: v.union(v.number(), v.null()),
  checkedCount: v.union(v.number(), v.null()),
  observedFailures: v.union(v.number(), v.null()),
  uncheckedCount: v.union(v.number(), v.null()),
  observedFailureRate: v.union(v.number(), v.null()),
  reasonCodes: v.array(v.string()),
})

const masteryLadderReportV1Validator = v.object({
  reportVersion: v.literal(LEARN_V2_MASTERY_LADDER_REPORT_VERSION),
  metricVersion: v.literal(LEARN_V2_FALSE_READINESS_METRIC_VERSION),
  publicationPolicyVersion: v.literal(LEARN_REPORT_PUBLICATION_POLICY_VERSION),
  epochId: v.string(),
  cutoffUtcMs: v.number(),
  causalComparisonSupported: v.literal(false),
  observationalOnly: v.literal(true),
  overall: masteryLadderFalseReadinessCellValidator,
  stratifications: v.object({
    causalComparisonSupported: v.literal(false),
    observationalOnly: v.literal(true),
    byPolicyVersion: v.array(masteryLadderStratifiedEntryValidator),
    byFlow: v.array(masteryLadderStratifiedEntryValidator),
    byAssessmentDemand: v.array(masteryLadderStratifiedEntryValidator),
    byResponseKind: v.array(masteryLadderStratifiedEntryValidator),
    byScorerKind: v.array(masteryLadderStratifiedEntryValidator),
    byFamilyValidity: v.array(masteryLadderStratifiedEntryValidator),
  }),
  progression: masteryLadderProgressionSummaryValidator,
  reattainments: masteryLadderReattainmentSummaryValidator,
  inputDigest: v.string(),
  digest: v.string(),
})

export const masteryLadderReportQueryResultValidator = v.union(
  v.object({
    version: v.literal(LEARN_V2_MASTERY_LADDER_REPORT_VERSION),
    status: v.literal('disabled'),
    reasonCodes: v.array(v.string()),
  }),
  v.object({
    version: v.literal(LEARN_V2_MASTERY_LADDER_REPORT_VERSION),
    status: v.literal('unavailable'),
    reasonCodes: v.array(v.string()),
  }),
  v.object({
    version: v.literal(LEARN_V2_MASTERY_LADDER_REPORT_VERSION),
    status: v.literal('available'),
    report: masteryLadderReportV1Validator,
  }),
)

export type MasteryLadderReportQueryResult = Infer<typeof masteryLadderReportQueryResultValidator>

function inferScorerKindFromVersion(scorerVersion: string | undefined): MasteryLadderReportScorerKind {
  if (!scorerVersion) return 'unknown'
  if (scorerVersion.startsWith('deterministic:')) return 'deterministic'
  if (scorerVersion.startsWith('model:')) return 'model'
  return 'unknown'
}

async function resolveSlotAtCutoff(
  ctx: QueryCtx,
  slot: Doc<'learnMasteryLadderAuditSlots'>,
  cutoffUtcMs: number,
  objectiveCache: Map<string, Doc<'learnObjectives'> | null>,
): Promise<{
  responseKind: MasteryLadderReportResponseKind
  scorerKind: MasteryLadderReportScorerKind
  scorerVersion: string | null
  outcomeOccurredAfterCutoff: boolean
}> {
  let outcomeOccurredAfterCutoff = false
  let responseKind: MasteryLadderReportResponseKind = 'unknown'
  const outcomeResponse = slot.outcomeSubmissionId ? await ctx.db.get(slot.outcomeSubmissionId) : null

  if (outcomeResponse && outcomeResponse.userId === slot.userId) {
    if (outcomeResponse.acceptedAt > cutoffUtcMs) {
      outcomeOccurredAfterCutoff = true
    } else if (outcomeResponse.scopeKind === 'v2') {
      if ('assessmentPins' in outcomeResponse && outcomeResponse.assessmentPins?.kind === 'measurement') {
        const item = await ctx.db.get(outcomeResponse.assessmentPins.itemPins.itemId)
        if (item && item.userId === slot.userId) {
          responseKind = item.responseSpec.kind
        }
      }
    }
  } else if (!slot.outcomeSubmissionId && slot.outcomeAttemptId) {
    const attempt = await ctx.db.get(slot.outcomeAttemptId)
    if (attempt && attempt.userId === slot.userId && (attempt.acceptedAt ?? attempt.attemptedAt) > cutoffUtcMs) {
      outcomeOccurredAfterCutoff = true
    }
  }

  let scorerVersion: string | null = slot.scorerVersion ?? null
  if (outcomeOccurredAfterCutoff) {
    const thirdBasisAttemptId = slot.independentBasisAttemptIds[2]
    const thirdAttempt = thirdBasisAttemptId ? await ctx.db.get(thirdBasisAttemptId) : null
    const thirdResponse = thirdAttempt
      && thirdAttempt.userId === slot.userId
      && 'submissionId' in thirdAttempt
      && thirdAttempt.submissionId
      ? await ctx.db.get(thirdAttempt.submissionId)
      : null
    scorerVersion = extractScorerVersionFromResponse(thirdResponse, thirdAttempt) ?? null
  }

  let scorerKind: MasteryLadderReportScorerKind = inferScorerKindFromVersion(scorerVersion ?? undefined)

  if (
    !outcomeOccurredAfterCutoff
    && outcomeResponse
    && outcomeResponse.userId === slot.userId
    && outcomeResponse.scopeKind === 'v2'
    && 'scoringBinding' in outcomeResponse
    && outcomeResponse.scoringBinding
  ) {
    scorerKind = outcomeResponse.scoringBinding.kind
  }

  if ((responseKind === 'unknown' || scorerKind === 'unknown') && slot.firstCheckOpportunityId) {
    const opportunity = await ctx.db.get(slot.firstCheckOpportunityId)
    const opportunityCutoff = outcomeOccurredAfterCutoff ? slot.createdAt : cutoffUtcMs
    if (opportunity && opportunity.userId === slot.userId && opportunity.createdAt <= opportunityCutoff) {
      if (responseKind === 'unknown' && opportunity.assessmentPins.kind === 'measurement') {
        const item = await ctx.db.get(opportunity.assessmentPins.itemPins.itemId)
        if (item && item.userId === slot.userId) {
          responseKind = item.responseSpec.kind
        }
      }
      if (scorerKind === 'unknown') {
        scorerKind = opportunity.scoringBinding.kind
      }
    }
  }

  if (responseKind === 'unknown' || scorerKind === 'unknown') {
    const objectiveKey = String(slot.objectiveId)
    if (!objectiveCache.has(objectiveKey)) {
      objectiveCache.set(objectiveKey, await ctx.db.get(slot.objectiveId))
    }
    const objective = objectiveCache.get(objectiveKey) ?? null
    if (
      objective
      && objective.userId === slot.userId
      && objective.assessmentContract
      && typeof objective.assessmentContract === 'object'
      && objective.assessmentContract.version === LEARN_V2_ASSESSMENT_V2_VERSION
    ) {
      if (responseKind === 'unknown') {
        responseKind = objective.assessmentContract.kind === 'bounded_rubric'
          ? 'bounded_rubric'
          : objective.assessmentContract.responseFormat
      }
      if (scorerKind === 'unknown') {
        scorerKind = objective.assessmentContract.kind === 'machine_checkable'
          ? 'deterministic'
          : 'model'
      }
    }
  }

  return { responseKind, scorerKind, scorerVersion, outcomeOccurredAfterCutoff }
}

/**
 * Owner-only aggregate Mastery Ladder report query (`learn-v2.mastery-ladder-report.v1`,
 * `false_readiness_next_delayed.v1`, #476).
 *
 * - Strictly gated behind `HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.masteryLadder`
 *   (0 DB reads when disabled).
 * - Respects the #564 owner-only disclosure hold via `requireReportGrant` (active, unexpired,
 *   server-approved `learnMeasurementReportViewerGrants` required; non-grant learners and
 *   unapproved callers are denied with zero data).
 * - Uses strictly bounded indexed queries and fails closed on overflow or account deletion.
 */
export const getMasteryLadderReport = query({
  args: {
    viewerGrantId: v.id('learnMeasurementReportViewerGrants'),
    cutoffUtcMs: v.number(),
  },
  returns: masteryLadderReportQueryResultValidator,
  handler: async (ctx, args): Promise<MasteryLadderReportQueryResult> => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) {
      throw new LearnAccessError('Unauthenticated')
    }
    if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
      return {
        version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
        status: 'disabled',
        reasonCodes: ['phase_e_mastery_ladder_disabled'],
      }
    }

    const { approval } = await requireReportGrant(ctx, args.viewerGrantId)
    const now = Date.now()
    if (
      !Number.isSafeInteger(args.cutoffUtcMs)
      || args.cutoffUtcMs < 0
      || args.cutoffUtcMs > now
      || args.cutoffUtcMs < approval.frozenAt
    ) {
      return {
        version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
        status: 'unavailable',
        reasonCodes: ['invalid_cutoff'],
      }
    }

    if (approval.owners.length > MAX_REPORT_OWNERS || approval.owners.length > REPORT_MAX_OWNERS) {
      return {
        version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
        status: 'unavailable',
        reasonCodes: ['roster_capacity_exceeded'],
      }
    }

    const owners = [...approval.owners].sort()
    const auditSlots: MasteryLadderAuditSlotInput[] = []
    const progressionRecords: MasteryLadderProgressionInput[] = []
    const objectiveCache = new Map<string, Doc<'learnObjectives'> | null>()
    let totalAuditSlotsRead = 0
    let totalLadderRecordsRead = 0
    let totalDecisionsRead = 0

    for (const owner of owners) {
      if (await hasAccountDeletionTombstone(ctx, owner)) {
        return {
          version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
          status: 'unavailable',
          reasonCodes: ['source_invalidated'],
        }
      }

      const learnerKey = await privacyDigest([
        'learn-v2.mastery-ladder-report-keys.v1',
        'learner',
        approval.epoch,
        args.cutoffUtcMs,
        owner,
      ])

      const rawSlots = await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId_and_epochId_and_status', q =>
          q.eq('userId', owner).eq('epochId', approval.epoch))
        .take(MAX_AUDIT_SLOTS_PER_OWNER + 1)

      if (rawSlots.length > MAX_AUDIT_SLOTS_PER_OWNER) {
        return {
          version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
          status: 'unavailable',
          reasonCodes: ['audit_slot_inventory_overflow'],
        }
      }
      totalAuditSlotsRead += rawSlots.length
      if (totalAuditSlotsRead > MAX_TOTAL_AUDIT_SLOTS) {
        return {
          version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
          status: 'unavailable',
          reasonCodes: ['audit_slot_inventory_overflow'],
        }
      }

      const slotByScopeKey = new Map<string, Doc<'learnMasteryLadderAuditSlots'>>()
      const slotCutoffOutcomeByScopeKey = new Map<string, ReturnType<typeof toMasteryLadderAuditOutcomeStatus>>()
      for (const slot of rawSlots) {
        if (slot.firstIndependentAttainedAtUtcMs > args.cutoffUtcMs) continue
        slotByScopeKey.set(slot.scopeKey, slot)

        const [capabilityKey, slotId, resolved] = await Promise.all([
          privacyDigest([
            'learn-v2.mastery-ladder-report-keys.v1',
            'capability',
            approval.epoch,
            args.cutoffUtcMs,
            slot.scopeKey,
          ]),
          privacyDigest([
            'learn-v2.mastery-ladder-report-keys.v1',
            'slot',
            approval.epoch,
            args.cutoffUtcMs,
            String(slot._id),
          ]),
          resolveSlotAtCutoff(ctx, slot, args.cutoffUtcMs, objectiveCache),
        ])

        const transitionedAfterCutoffWithoutSubmission = !slot.outcomeSubmissionId
          && !slot.outcomeAttemptId
          && slot.status !== 'planned'
          && slot.status !== 'invalidated'
          && slot.updatedAt > args.cutoffUtcMs
          && slot.updatedAt > slot.createdAt
        const expiredAfterCutoff = slot.status === 'expired_unchecked'
          && slot.plannedWindowCloseAtUtcMs > args.cutoffUtcMs
        const maskOutcome = resolved.outcomeOccurredAfterCutoff
          || expiredAfterCutoff
          || transitionedAfterCutoffWithoutSubmission
        const rawOutcomeStatus = maskOutcome
          ? 'pending'
          : toMasteryLadderAuditOutcomeStatus(slot.status)
        const canonicalizedExpired = rawOutcomeStatus === 'pending'
          && slot.plannedWindowCloseAtUtcMs <= args.cutoffUtcMs
        const outcomeStatus = canonicalizedExpired ? 'unchecked_expired' : rawOutcomeStatus
        const outcomeReasonCode = canonicalizedExpired
          ? 'window_expired_unchecked'
          : maskOutcome
            ? null
            : (slot.outcomeReasonCode ?? null)
        const scorerVersion = resolved.scorerVersion
        const familyValidity = transitionedAfterCutoffWithoutSubmission
          && slot.status === 'missing_inventory'
          && slot.familyValidityStatus === 'missing_inventory'
          ? 'valid'
          : slot.familyValidityStatus
        slotCutoffOutcomeByScopeKey.set(slot.scopeKey, outcomeStatus)

        auditSlots.push({
          slotId,
          learnerKey,
          capabilityKey,
          epochId: slot.epochId,
          epochDigest: slot.epochDigest,
          claimKind: 'first_independent',
          isFirstIndependentClaim: true,
          proofSequenceEpoch: 0,
          policyVersion: formatMasteryLadderPolicyVersion({
            assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
            thresholdPolicyVersion: slot.thresholdPolicyVersion,
            transitionPolicyVersion: slot.transitionPolicyVersion,
          }),
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          thresholdPolicyVersion: slot.thresholdPolicyVersion,
          transitionPolicyVersion: slot.transitionPolicyVersion,
          flow: slot.flow,
          assessmentDemand: slot.assessmentDemandDigest,
          responseKind: resolved.responseKind,
          scorerKind: resolved.scorerKind,
          scorerVersion,
          familyValidity,
          firstIndependentAttainedAtUtcMs: slot.firstIndependentAttainedAtUtcMs,
          independentBasisAttemptCount: slot.independentBasisAttemptIds.length,
          plannedWindowOpenAtUtcMs: slot.plannedWindowOpenAtUtcMs,
          plannedWindowCloseAtUtcMs: slot.plannedWindowCloseAtUtcMs,
          outcomeStatus,
          outcomeReasonCode,
        })
      }

      const rawRecords = await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId', q => q.eq('userId', owner))
        .take(MAX_LADDER_RECORDS_PER_OWNER + 1)
      if (rawRecords.length > MAX_LADDER_RECORDS_PER_OWNER) {
        return {
          version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
          status: 'unavailable',
          reasonCodes: ['ladder_record_inventory_overflow'],
        }
      }
      totalLadderRecordsRead += rawRecords.length
      if (totalLadderRecordsRead > MAX_TOTAL_LADDER_RECORDS) {
        return {
          version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
          status: 'unavailable',
          reasonCodes: ['ladder_record_inventory_overflow'],
        }
      }

      for (const record of rawRecords) {
        if (record.teachingEpochPin?.epochId !== approval.epoch) continue
        if (record.createdAt > args.cutoffUtcMs && !slotByScopeKey.has(record.scopeKey)) continue

        const rawDecisions = await ctx.db.query('learnMasteryLadderDecisions')
          .withIndex('by_userId_and_ladderRecordId_and_sequence', q =>
            q.eq('userId', owner).eq('ladderRecordId', record._id))
          .take(MAX_DECISIONS_PER_RECORD + 1)
        if (rawDecisions.length > MAX_DECISIONS_PER_RECORD) {
          return {
            version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
            status: 'unavailable',
            reasonCodes: ['decision_inventory_overflow'],
          }
        }
        totalDecisionsRead += rawDecisions.length
        if (totalDecisionsRead > MAX_TOTAL_DECISIONS) {
          return {
            version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
            status: 'unavailable',
            reasonCodes: ['decision_inventory_overflow'],
          }
        }

        const decisionsAtCutoff = rawDecisions.filter(
          decision => (decision.acceptedAtUtcMs ?? decision.createdAt) <= args.cutoffUtcMs,
        )

        const capabilityKey = await privacyDigest([
          'learn-v2.mastery-ladder-report-keys.v1',
          'capability',
          approval.epoch,
          args.cutoffUtcMs,
          record.scopeKey,
        ])

        const slot = slotByScopeKey.get(record.scopeKey)
        const attainedDecisions = decisionsAtCutoff.filter(
          decision => decision.decisionKind === 'independent_attained',
        )
        const attainedEpochs = [...new Set(attainedDecisions.map(decision => decision.proofSequenceEpoch))]
          .sort((left, right) => left - right)
        const firstAttainedEpoch = attainedEpochs[0]
        const firstAttainedDecision = firstAttainedEpoch === undefined
          ? undefined
          : attainedDecisions.find(decision => decision.proofSequenceEpoch === firstAttainedEpoch)
        const recordFirstAttainedAt = record.independentAttainedAtUtcMs !== undefined
          && record.independentAttainedAtUtcMs <= args.cutoffUtcMs
          ? record.independentAttainedAtUtcMs
          : null
        const firstAttainedAt = slot?.firstIndependentAttainedAtUtcMs
          ?? firstAttainedDecision?.acceptedAtUtcMs
          ?? firstAttainedDecision?.createdAt
          ?? recordFirstAttainedAt

        const activityTimes = decisionsAtCutoff
          .map(decision => decision.acceptedAtUtcMs ?? decision.createdAt)
          .filter(value => Number.isFinite(value))
        if (record.practisingAtUtcMs !== undefined && record.practisingAtUtcMs <= args.cutoffUtcMs) {
          activityTimes.push(record.practisingAtUtcMs)
        }
        if (record.createdAt <= args.cutoffUtcMs) {
          activityTimes.push(record.createdAt)
        }
        if (firstAttainedAt !== null) {
          activityTimes.push(firstAttainedAt)
        }
        const startedAtUtcMs = Math.min(...activityTimes)

        const distinctAttemptIdsToAward = firstAttainedAt === null
          ? null
          : new Set(
              decisionsAtCutoff
                .filter(decision =>
                  decision.attemptId !== undefined
                  && (decision.acceptedAtUtcMs ?? decision.createdAt) <= firstAttainedAt,
                )
                .map(decision => String(decision.attemptId)),
            )
        const attemptsToAward = firstAttainedAt === null
          ? null
          : (distinctAttemptIdsToAward && distinctAttemptIdsToAward.size > 0
              ? distinctAttemptIdsToAward.size
              : (slot ? slot.independentBasisAttemptIds.length : record.independentBasis.length))

        const revocationCount = new Set(
          decisionsAtCutoff
            .filter(decision =>
              decision.decisionKind === 'revoked_needs_review'
              && (decision.rungBefore === 'independent' || decision.rungBefore === 'retained'),
            )
            .map(decision => decision.proofSequenceEpoch),
        ).size
        const reattainmentCount = Math.max(0, attainedEpochs.length - 1)

        progressionRecords.push({
          learnerKey,
          capabilityKey,
          epochId: approval.epoch,
          startedAtUtcMs,
          firstIndependentAttainedAtUtcMs: firstAttainedAt,
          attemptsToAward,
          attainedIndependent: firstAttainedAt !== null,
          inventoryExhausted: slotCutoffOutcomeByScopeKey.get(record.scopeKey) === 'missing_inventory'
            || decisionsAtCutoff.some(
              decision => decision.reasonCode === 'inventory_unavailable' || decision.reasonCode === 'missing_inventory',
            ),
          revocationCount,
          reattainmentCount,
        })
      }
    }

    const report = await buildMasteryLadderReportV1({
      epochId: approval.epoch,
      cutoffUtcMs: args.cutoffUtcMs,
      auditSlots,
      progressionRecords,
    })

    // Return plain JSON-safe objects matching the Convex validator cleanly.
    return {
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'available',
      report: JSON.parse(JSON.stringify(report)) as Infer<typeof masteryLadderReportV1Validator>,
    }
  },
})
