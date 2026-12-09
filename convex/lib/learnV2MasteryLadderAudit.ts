import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  evaluateLearnV2AssessmentV2Pass,
  type LearnV2AssessmentContractV2,
} from '../../shared/learn-v2-blueprint'
import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import {
  LEARN_V2_MASTERY_LADDER_LIMITS,
  type EvaluateMasteryLadderResult,
  type LearnMasteryLadderAuditStatus,
  type MasteryLadderAssessmentKind,
  type MasteryLadderAssessmentResultEvent,
  type MasteryLadderEventInput,
} from '../../shared/learn-v2-mastery-ladder'
import {
  computeMasteryLadderReportDigest,
  toMasteryLadderAuditOutcomeStatus,
  toStoredMasteryLadderAuditStatus,
  type MasteryLadderAuditOutcomeStatus,
} from '../../shared/learn-v2-mastery-ladder-report'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { masteryScopeKey } from './learnV2MasteryScope'
import { getFrozenLearnTeachingEpoch } from './learnV2TeachingEpochRegistry'
import {
  agreeingTeachingRef,
  toStoredLearnTeachingExecutionRef,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'

type ReadDbCtx = Pick<QueryCtx, 'db'> | Pick<MutationCtx, 'db'>
type WriteDbCtx = Pick<MutationCtx, 'db'>

const DAY_MS = 24 * 60 * 60 * 1000

export const MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS = LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
export const MASTERY_LADDER_AUDIT_WINDOW_DURATION_MS = 7 * DAY_MS

const MAX_AUDIT_SLOTS_PER_SCOPE_READ = 8
const MAX_PLANNED_OPPORTUNITIES_READ = 64
const MAX_MEASUREMENT_FAMILIES_READ = 8
const MAX_MEASUREMENT_ITEMS_READ = 16
const MAX_EXPOSURES_FOR_INVENTORY_READ = 128

const DELAYED_AUDIT_ASSESSMENT_KINDS = new Set<MasteryLadderAssessmentKind>([
  'retained_transfer',
  'retained_check',
  'independent_delayed_check',
  'measurement_delayed',
])

function isApprovedPhaseEMasteryLadderEpoch(rawRefs: readonly unknown[]): {
  readonly active: true
  readonly ref: StoredLearnTeachingExecutionRef
} | { readonly active: false } {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { active: false }
  }
  const agreed = agreeingTeachingRef(rawRefs)
  if (agreed.kind !== 'present') return { active: false }
  const epoch = getFrozenLearnTeachingEpoch(agreed.ref.epochId, agreed.ref.digest)
  if (
    !epoch
    || epoch.arm !== 'treatment'
    || !epoch.phaseEPolicies
    || epoch.phaseEPolicies.masteryLadderTransition !== LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION
    || epoch.phaseEPolicies.masteryLadderThreshold !== LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
    || epoch.phaseEPolicies.assessment !== LEARN_V2_ASSESSMENT_V2_VERSION
  ) {
    return { active: false }
  }
  return {
    active: true,
    ref: toStoredLearnTeachingExecutionRef(agreed.ref),
  }
}

function extractOpportunityCaseId(
  opportunity: Doc<'learnAssessmentOpportunities'> | null | undefined,
): Id<'learnAssessmentCases'> | undefined {
  if (!opportunity) return undefined
  if (opportunity.assessmentPins.kind === 'measurement') {
    return opportunity.assessmentPins.itemPins.caseId
  }
  if (opportunity.assessmentPins.kind === 'session_application') {
    return opportunity.assessmentPins.caseId
  }
  return undefined
}

function extractScorerVersionFromResponse(
  response: Doc<'learnResponses'> | null | undefined,
  attempt: Doc<'masteryAttempts'> | null | undefined,
): string | undefined {
  if (response && response.scopeKind === 'v2' && 'scoringBinding' in response && response.scoringBinding) {
    if (response.scoringBinding.kind === 'deterministic') {
      return `deterministic:${response.scoringBinding.engineVersion}`
    }
    return `model:${response.scoringBinding.scorerVersion}`
  }
  if (attempt && 'scorerVersion' in attempt && typeof attempt.scorerVersion === 'string' && attempt.scorerVersion.length > 0) {
    return attempt.scorerVersion
  }
  return undefined
}

function extractFlowFromResponse(
  response: Doc<'learnResponses'> | null | undefined,
  opportunity: Doc<'learnAssessmentOpportunities'> | null | undefined,
): 'today' | 'canvas' {
  if (opportunity) {
    if (opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas) return 'canvas'
    if (
      (opportunity.contextPins.kind === 'session' || opportunity.contextPins.kind === 'planned_measurement')
      && opportunity.contextPins.checkSurface?.surface === 'canvas'
    ) {
      return 'canvas'
    }
  }
  if (response && response.scopeKind === 'v2') {
    if (response.contextPins.kind === 'session' && response.contextPins.canvas) return 'canvas'
    if (
      (response.contextPins.kind === 'session' || response.contextPins.kind === 'planned_measurement')
      && response.contextPins.checkSurface?.surface === 'canvas'
    ) {
      return 'canvas'
    }
  }
  return 'today'
}

export async function computeAssessmentDemandDigest(
  objective: Doc<'learnObjectives'>,
  contractV2?: LearnV2AssessmentContractV2,
): Promise<string> {
  if (contractV2) {
    return await computeMasteryLadderReportDigest({
      version: contractV2.version,
      kind: contractV2.kind,
      responseFormat: contractV2.responseFormat,
      passingScorePercent: contractV2.passingScorePercent,
      criteria: contractV2.criteria.map(criterion => ({
        key: criterion.key,
        weightPercent: criterion.weightPercent,
      })),
      essentialCriterionKeys: [...contractV2.essentialCriterionKeys].sort(),
    })
  }
  return await computeMasteryLadderReportDigest({
    objectiveId: String(objective._id),
    depth: objective.depth,
    assessmentContract: objective.assessmentContract ?? null,
  })
}

async function findExistingAuditSlotForScopeAndEpoch(
  ctx: ReadDbCtx,
  userId: string,
  scopeKey: string,
  epochId: string,
): Promise<Doc<'learnMasteryLadderAuditSlots'> | null> {
  const slots = await ctx.db.query('learnMasteryLadderAuditSlots')
    .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
    .take(MAX_AUDIT_SLOTS_PER_SCOPE_READ)
  return slots.find(slot => slot.epochId === epochId) ?? null
}

async function inspectPostIndependentInventory(
  ctx: ReadDbCtx,
  params: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    firstIndependentAttainedAtUtcMs: number
    basisCaseIds: ReadonlySet<string>
    explicitOpportunityId?: Id<'learnAssessmentOpportunities'>
    explicitInventoryDisposition?: 'available' | 'missing_inventory'
  },
): Promise<{
  firstCheckOpportunityId?: Id<'learnAssessmentOpportunities'>
  plannedWindowOpenAtUtcMs: number
  plannedWindowCloseAtUtcMs: number
  status: 'planned' | 'missing_inventory'
  familyValidityStatus: 'valid' | 'invalid' | 'missing_inventory'
  outcomeReasonCode?: string
  linkedOpportunity: Doc<'learnAssessmentOpportunities'> | null
}> {
  const defaultOpenAt = params.firstIndependentAttainedAtUtcMs + MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS
  const defaultCloseAt = defaultOpenAt + MASTERY_LADDER_AUDIT_WINDOW_DURATION_MS

  if (params.explicitInventoryDisposition === 'missing_inventory') {
    return {
      plannedWindowOpenAtUtcMs: defaultOpenAt,
      plannedWindowCloseAtUtcMs: defaultCloseAt,
      status: 'missing_inventory',
      familyValidityStatus: 'missing_inventory',
      outcomeReasonCode: 'missing_inventory',
      linkedOpportunity: null,
    }
  }

  // 1. Check explicitly provided planned opportunity if present.
  if (params.explicitOpportunityId) {
    const explicitOpp = await ctx.db.get(params.explicitOpportunityId)
    if (
      explicitOpp
      && explicitOpp.userId === params.userId
      && explicitOpp.learningVoidId === params.learningVoidId
      && explicitOpp.blueprintRevisionId === params.blueprintRevisionId
      && explicitOpp.objectiveId === params.objectiveId
      && explicitOpp.originalSlot !== false
      && isLearnAssessmentTestOnly(explicitOpp.purpose)
      && explicitOpp.evidenceStatus === 'available'
      && explicitOpp.invalidatedAt === undefined
      && explicitOpp.openAt > params.firstIndependentAttainedAtUtcMs
      && explicitOpp.closeAt >= explicitOpp.openAt
    ) {
      const oppCaseId = extractOpportunityCaseId(explicitOpp)
      if (oppCaseId && !params.basisCaseIds.has(String(oppCaseId))) {
        let familyValidityStatus: 'valid' | 'invalid' | 'missing_inventory' = 'valid'
        if (explicitOpp.assessmentPins.kind === 'measurement') {
          const family = await ctx.db.get(explicitOpp.assessmentPins.itemPins.familyId)
          if (
            !family
            || family.userId !== params.userId
            || family.evidenceStatus !== 'available'
            || family.invalidatedAt !== undefined
            || (family.status !== 'provisional_equivalent' && family.status !== 'empirically_supported')
          ) {
            familyValidityStatus = 'invalid'
          }
        }
        return {
          firstCheckOpportunityId: explicitOpp._id,
          plannedWindowOpenAtUtcMs: explicitOpp.openAt,
          plannedWindowCloseAtUtcMs: explicitOpp.closeAt,
          status: 'planned',
          familyValidityStatus,
          linkedOpportunity: explicitOpp,
        }
      }
    }
  }

  // 2. Look for an already-planned future post-Independent test-only opportunity in this scope.
  const opportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', params.userId).eq('learningVoidId', params.learningVoidId))
    .take(MAX_PLANNED_OPPORTUNITIES_READ)

  const candidateOpps = opportunities
    .filter(opp =>
      opp.blueprintRevisionId === params.blueprintRevisionId
      && opp.objectiveId === params.objectiveId
      && opp.originalSlot !== false
      && opp.purpose.kind === 'retained_transfer'
      && opp.evidenceStatus === 'available'
      && opp.invalidatedAt === undefined
      && opp.phase !== 'invalid'
      && opp.phase !== 'cancelled'
      && opp.phase !== 'abandoned'
      && opp.openAt >= defaultOpenAt
      && opp.closeAt >= opp.openAt,
    )
    .sort((left, right) => left.openAt - right.openAt)

  for (const opp of candidateOpps) {
    const oppCaseId = extractOpportunityCaseId(opp)
    if (!oppCaseId || params.basisCaseIds.has(String(oppCaseId))) continue
    const caseRow = await ctx.db.get(oppCaseId)
    if (
      !caseRow
      || caseRow.userId !== params.userId
      || (caseRow.identityValidationId === undefined && caseRow.artifactIdentityValidationId === undefined)
    ) {
      continue
    }
    return {
      firstCheckOpportunityId: opp._id,
      plannedWindowOpenAtUtcMs: opp.openAt,
      plannedWindowCloseAtUtcMs: opp.closeAt,
      status: 'planned',
      familyValidityStatus: 'valid',
      linkedOpportunity: opp,
    }
  }

  // 3. Check objective measurement families for unseen test-only reserve availability.
  const families = await ctx.db.query('learnMeasurementFamilies')
    .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
      q.eq('userId', params.userId)
        .eq('blueprintRevisionId', params.blueprintRevisionId)
        .eq('objectiveId', params.objectiveId))
    .take(MAX_MEASUREMENT_FAMILIES_READ)

  if (families.length > 0) {
    const validFamilies = families.filter(family =>
      family.evidenceStatus === 'available'
      && family.invalidatedAt === undefined
      && (family.status === 'provisional_equivalent' || family.status === 'empirically_supported'),
    )
    if (validFamilies.length === 0) {
      return {
        plannedWindowOpenAtUtcMs: defaultOpenAt,
        plannedWindowCloseAtUtcMs: defaultCloseAt,
        status: 'missing_inventory',
        familyValidityStatus: 'invalid',
        outcomeReasonCode: 'family_invalid_no_unseen_inventory',
        linkedOpportunity: null,
      }
    }

    const usedCaseIds = new Set<string>(params.basisCaseIds)
    const exposures = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', params.userId).eq('learningVoidId', params.learningVoidId))
      .order('desc')
      .take(MAX_EXPOSURES_FOR_INVENTORY_READ)
    for (const exposure of exposures) {
      if (exposure.caseId && exposure.status !== 'requested_denied') {
        usedCaseIds.add(String(exposure.caseId))
      }
    }

    let hasUnseenPublishedItem = false
    for (const family of validFamilies) {
      const items = await ctx.db.query('learnMeasurementItems')
        .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', params.userId)
            .eq('familyId', family._id)
            .eq('familyRevision', family.revision))
        .take(MAX_MEASUREMENT_ITEMS_READ)
      if (items.some(item =>
        item.status === 'published'
        && item.evidenceStatus === 'available'
        && item.invalidatedAt === undefined
        && !usedCaseIds.has(String(item.caseId)),
      )) {
        hasUnseenPublishedItem = true
        break
      }
    }

    if (!hasUnseenPublishedItem) {
      return {
        plannedWindowOpenAtUtcMs: defaultOpenAt,
        plannedWindowCloseAtUtcMs: defaultCloseAt,
        status: 'missing_inventory',
        familyValidityStatus: 'missing_inventory',
        outcomeReasonCode: 'missing_inventory',
        linkedOpportunity: null,
      }
    }
  }

  return {
    plannedWindowOpenAtUtcMs: defaultOpenAt,
    plannedWindowCloseAtUtcMs: defaultCloseAt,
    status: 'planned',
    familyValidityStatus: 'valid',
    linkedOpportunity: null,
  }
}

function evaluateDelayedAuditEventOutcome(
  event: MasteryLadderAssessmentResultEvent,
  fallbackContract: LearnV2AssessmentContractV2 | undefined,
): { ok: true, passed: boolean, reasonCode: string } | { ok: false, reasonCode: string } {
  const contract = event.scoringMode === 'deterministic'
    ? undefined
    : (event.contract ?? fallbackContract)
  if (contract !== undefined) {
    if (event.criterionResults !== undefined) {
      try {
        const result = evaluateLearnV2AssessmentV2Pass({
          contract,
          criterionResults: event.criterionResults,
          ...(event.scorePercent !== undefined ? { scorePercent: event.scorePercent } : {}),
        })
        return {
          ok: true,
          passed: result.passed,
          reasonCode: result.passed
            ? 'passed_assessment_v2'
            : result.missingEssentialCriterionKeys.length > 0
              ? 'failed_essential_criterion'
              : 'failed_score_threshold',
        }
      }
      catch {
        return { ok: false, reasonCode: 'criterion_results_invalid' }
      }
    }
    if (event.awardedCriterionKeys !== undefined && event.scorePercent !== undefined) {
      try {
        const result = evaluateLearnV2AssessmentV2Pass({
          contract,
          scorePercent: event.scorePercent,
          awardedCriterionKeys: event.awardedCriterionKeys,
        })
        return {
          ok: true,
          passed: result.passed,
          reasonCode: result.passed
            ? 'passed_assessment_v2'
            : result.missingEssentialCriterionKeys.length > 0
              ? 'failed_essential_criterion'
              : 'failed_score_threshold',
        }
      }
      catch {
        return { ok: false, reasonCode: 'criterion_results_invalid' }
      }
    }
    return { ok: false, reasonCode: 'criterion_results_missing' }
  }

  if (typeof event.scorePercent !== 'number' || !Number.isFinite(event.scorePercent)) {
    return { ok: false, reasonCode: 'score_missing' }
  }
  if (event.scorePercent < 0 || event.scorePercent > 100) {
    return { ok: false, reasonCode: 'score_invalid' }
  }
  const meetsScore = event.scorePercent >= LEARN_V2_MASTERY_LADDER_LIMITS.passingScorePercent
  const passed = event.passed === undefined ? meetsScore : (event.passed && meetsScore)
  return {
    ok: true,
    passed,
    reasonCode: passed ? 'passed_assessment_v2' : 'failed_score_threshold',
  }
}

export type SyncMasteryLadderAuditSlotResult =
  | { readonly status: 'disabled' }
  | { readonly status: 'inactive_epoch' }
  | { readonly status: 'noop' }
  | { readonly status: 'reattainment_excluded', readonly claimKind: 'reattainment' }
  | {
    readonly status: 'pinned' | 'already_pinned' | 'updated'
    readonly auditSlotId: Id<'learnMasteryLadderAuditSlots'>
    readonly outcomeStatus: MasteryLadderAuditOutcomeStatus
    readonly claimKind: 'first_independent'
  }

export async function syncMasteryLadderAuditSlotAfterRecompute(
  ctx: WriteDbCtx,
  params: {
    userId: string
    scopeKey: string
    ladderRecordId: Id<'learnMasteryLadderRecords'>
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    objective: Doc<'learnObjectives'>
    contractV2?: LearnV2AssessmentContractV2
    epochRef: StoredLearnTeachingExecutionRef
    evaluation: EvaluateMasteryLadderResult
    replayEvents: readonly MasteryLadderEventInput[]
    invalidatedSubmissionIds: readonly string[]
    invalidatedAttemptIds: readonly string[]
    now: number
  },
): Promise<SyncMasteryLadderAuditSlotResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled' }
  }
  const epochCheck = isApprovedPhaseEMasteryLadderEpoch([params.epochRef])
  if (!epochCheck.active) {
    return { status: 'inactive_epoch' }
  }

  const existing = await findExistingAuditSlotForScopeAndEpoch(
    ctx,
    params.userId,
    params.scopeKey,
    epochCheck.ref.epochId,
  )

  const invalidatedAttemptSet = new Set(params.invalidatedAttemptIds)
  const invalidatedSubmissionSet = new Set(params.invalidatedSubmissionIds)
  const excludedEventSet = new Set(params.evaluation.excludedEventIds)

  const assessmentEvents = params.replayEvents.filter(
    (event): event is MasteryLadderAssessmentResultEvent => event.kind === 'assessment_result',
  )
  const eventByAttemptId = new Map<string, MasteryLadderAssessmentResultEvent>()
  const eventBySubmissionId = new Map<string, MasteryLadderAssessmentResultEvent>()
  for (const event of assessmentEvents) {
    if (event.attemptId) eventByAttemptId.set(event.attemptId, event)
    eventBySubmissionId.set(event.submissionId, event)
  }

  // Case A: First-Independent audit slot already pinned — preserve immutability and update outcome only when appropriate.
  if (existing) {
    // 1. Check if any of the 3 pinned basis attempts was invalidated.
    const basisInvalidated = existing.independentBasisAttemptIds.length !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
      || existing.independentBasisAttemptIds.some(attemptId => {
        const key = String(attemptId)
        if (invalidatedAttemptSet.has(key)) return true
        const event = eventByAttemptId.get(key)
        if (!event) return false
        return event.evidenceInvalidated === true
          || !event.verdictValid
          || excludedEventSet.has(event.eventId)
          || invalidatedSubmissionSet.has(event.submissionId)
      })
    if (basisInvalidated) {
      if (existing.status !== 'invalidated') {
        await ctx.db.patch(existing._id, {
          status: 'invalidated',
          outcomeReasonCode: 'independent_basis_invalidated',
          updatedAt: params.now,
        })
        return {
          status: 'updated',
          auditSlotId: existing._id,
          outcomeStatus: 'invalidated',
          claimKind: 'first_independent',
        }
      }
      return {
        status: 'already_pinned',
        auditSlotId: existing._id,
        outcomeStatus: 'invalidated',
        claimKind: 'first_independent',
      }
    }

    // 2. If already scored (checked_pass / checked_fail), ONLY allow transition to invalidated if its own outcome evidence was lost.
    // Subsequent revocations or reattainments NEVER overwrite the first-claim outcome.
    if (existing.status === 'checked_pass' || existing.status === 'checked_fail') {
      const outcomeInvalidated = (existing.outcomeSubmissionId !== undefined && invalidatedSubmissionSet.has(String(existing.outcomeSubmissionId)))
        || (existing.outcomeAttemptId !== undefined && invalidatedAttemptSet.has(String(existing.outcomeAttemptId)))
        || (() => {
          const event = existing.outcomeSubmissionId
            ? eventBySubmissionId.get(String(existing.outcomeSubmissionId))
            : existing.outcomeAttemptId
              ? eventByAttemptId.get(String(existing.outcomeAttemptId))
              : undefined
          if (!event) return false
          return event.evidenceInvalidated === true || !event.verdictValid || excludedEventSet.has(event.eventId)
        })()
      if (outcomeInvalidated) {
        await ctx.db.patch(existing._id, {
          status: 'invalidated',
          outcomeReasonCode: 'outcome_evidence_invalidated',
          updatedAt: params.now,
        })
        return {
          status: 'updated',
          auditSlotId: existing._id,
          outcomeStatus: 'invalidated',
          claimKind: 'first_independent',
        }
      }
      return {
        status: 'already_pinned',
        auditSlotId: existing._id,
        outcomeStatus: toMasteryLadderAuditOutcomeStatus(existing.status),
        claimKind: 'first_independent',
      }
    }

    // 3. Terminal non-scored dispositions are immutable.
    if (
      existing.status === 'missing_inventory'
      || existing.status === 'expired_unchecked'
      || existing.status === 'invalidated'
    ) {
      return {
        status: 'already_pinned',
        auditSlotId: existing._id,
        outcomeStatus: toMasteryLadderAuditOutcomeStatus(existing.status),
        claimKind: 'first_independent',
      }
    }

    // 4. Slot is still 'planned': look for the matching post-Independent delayed check outcome.
    const basisAttemptSet = new Set(existing.independentBasisAttemptIds.map(String))
    const candidateEvents = assessmentEvents
      .filter(event => {
        if ((event.origin ?? 'phase_e') !== 'phase_e') return false
        if (event.inScope === false) return false
        if (event.attemptId !== undefined && basisAttemptSet.has(event.attemptId)) return false
        if (existing.firstCheckOpportunityId !== undefined) {
          return event.assessmentOpportunityId === String(existing.firstCheckOpportunityId)
        }
        return event.separatelyDeliveredTestOnly === true
          && DELAYED_AUDIT_ASSESSMENT_KINDS.has(event.assessmentKind)
          && event.acceptedAtUtcMs > existing.firstIndependentAttainedAtUtcMs
          && event.acceptedAtUtcMs >= existing.plannedWindowOpenAtUtcMs
          && event.acceptedAtUtcMs <= existing.plannedWindowCloseAtUtcMs
      })
      .sort((left, right) => left.acceptedAtUtcMs - right.acceptedAtUtcMs || left.sequence - right.sequence)

    const matchingEvent = candidateEvents[0]
    if (matchingEvent) {
      if (matchingEvent.scoringStatus === 'pending') {
        return {
          status: 'already_pinned',
          auditSlotId: existing._id,
          outcomeStatus: 'pending',
          claimKind: 'first_independent',
        }
      }

      const outcomeSubmissionId = matchingEvent.submissionId as Id<'learnResponses'>
      const outcomeAttemptId = matchingEvent.attemptId as Id<'masteryAttempts'> | undefined
      const linkedOpportunityId = existing.firstCheckOpportunityId
        ?? (matchingEvent.assessmentOpportunityId as Id<'learnAssessmentOpportunities'> | undefined)

      if (matchingEvent.scoringStatus === 'failed') {
        await ctx.db.patch(existing._id, {
          status: 'invalidated',
          outcomeSubmissionId,
          ...(outcomeAttemptId ? { outcomeAttemptId } : {}),
          ...(linkedOpportunityId ? { firstCheckOpportunityId: linkedOpportunityId } : {}),
          outcomeReasonCode: 'scoring_failed',
          updatedAt: params.now,
        })
        return {
          status: 'updated',
          auditSlotId: existing._id,
          outcomeStatus: 'invalidated',
          claimKind: 'first_independent',
        }
      }

      const eventValid = matchingEvent.evidenceInvalidated !== true
        && matchingEvent.verdictValid === true
        && matchingEvent.t0Backed === true
        && matchingEvent.assistance === 'unassisted'
        && matchingEvent.caseNovelty === 'unseen'
        && !excludedEventSet.has(matchingEvent.eventId)
        && !invalidatedSubmissionSet.has(matchingEvent.submissionId)
        && (matchingEvent.attemptId === undefined || !invalidatedAttemptSet.has(matchingEvent.attemptId))

      if (!eventValid) {
        await ctx.db.patch(existing._id, {
          status: 'invalidated',
          outcomeSubmissionId,
          ...(outcomeAttemptId ? { outcomeAttemptId } : {}),
          ...(linkedOpportunityId ? { firstCheckOpportunityId: linkedOpportunityId } : {}),
          outcomeReasonCode: 'delayed_check_invalidated',
          updatedAt: params.now,
        })
        return {
          status: 'updated',
          auditSlotId: existing._id,
          outcomeStatus: 'invalidated',
          claimKind: 'first_independent',
        }
      }

      const verdict = evaluateDelayedAuditEventOutcome(matchingEvent, params.contractV2)
      const [responseDoc, attemptDoc] = await Promise.all([
        ctx.db.get(outcomeSubmissionId),
        outcomeAttemptId ? ctx.db.get(outcomeAttemptId) : Promise.resolve(null),
      ])
      const scorerVersion = extractScorerVersionFromResponse(responseDoc, attemptDoc) ?? existing.scorerVersion

      if (!verdict.ok) {
        await ctx.db.patch(existing._id, {
          status: 'invalidated',
          outcomeSubmissionId,
          ...(outcomeAttemptId ? { outcomeAttemptId } : {}),
          ...(linkedOpportunityId ? { firstCheckOpportunityId: linkedOpportunityId } : {}),
          ...(scorerVersion ? { scorerVersion } : {}),
          outcomeReasonCode: verdict.reasonCode,
          updatedAt: params.now,
        })
        return {
          status: 'updated',
          auditSlotId: existing._id,
          outcomeStatus: 'invalidated',
          claimKind: 'first_independent',
        }
      }

      const nextStatus: LearnMasteryLadderAuditStatus = verdict.passed ? 'checked_pass' : 'checked_fail'
      await ctx.db.patch(existing._id, {
        status: nextStatus,
        outcomeSubmissionId,
        ...(outcomeAttemptId ? { outcomeAttemptId } : {}),
        ...(linkedOpportunityId ? { firstCheckOpportunityId: linkedOpportunityId } : {}),
        ...(scorerVersion ? { scorerVersion } : {}),
        outcomeReasonCode: verdict.reasonCode,
        updatedAt: params.now,
      })
      return {
        status: 'updated',
        auditSlotId: existing._id,
        outcomeStatus: toMasteryLadderAuditOutcomeStatus(nextStatus),
        claimKind: 'first_independent',
      }
    }

    // No matching delayed check event: expire if past planned window close.
    if (params.now > existing.plannedWindowCloseAtUtcMs) {
      await ctx.db.patch(existing._id, {
        status: 'expired_unchecked',
        outcomeReasonCode: 'window_expired_unchecked',
        updatedAt: params.now,
      })
      return {
        status: 'updated',
        auditSlotId: existing._id,
        outcomeStatus: 'unchecked_expired',
        claimKind: 'first_independent',
      }
    }

    return {
      status: 'already_pinned',
      auditSlotId: existing._id,
      outcomeStatus: 'pending',
      claimKind: 'first_independent',
    }
  }

  // Case B: No audit slot exists yet — pin ONLY for the first Phase E Independent attainment (proofSequenceEpoch === 0).
  if (params.evaluation.proofSequenceEpoch > 0) {
    return { status: 'reattainment_excluded', claimKind: 'reattainment' }
  }
  if (
    params.evaluation.rung !== 'independent'
    || params.evaluation.independentBasis.length !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || params.evaluation.independentAttainedAtUtcMs === undefined
  ) {
    return { status: 'noop' }
  }

  const basisAttemptIds = params.evaluation.independentBasis.map(entry => entry.attemptId as Id<'masteryAttempts'>)
  const basisSubmissionIds = params.evaluation.independentBasis.map(entry => entry.submissionId as Id<'learnResponses'>)
  const basisCaseIds = new Set(params.evaluation.independentBasis.map(entry => entry.caseId))

  if (
    new Set(basisAttemptIds.map(String)).size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || new Set(basisSubmissionIds.map(String)).size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || basisCaseIds.size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
  ) {
    return { status: 'noop' }
  }

  const thirdBasisSubmissionId = basisSubmissionIds[2]!
  const thirdBasisAttemptId = basisAttemptIds[2]!
  const [thirdResponse, thirdAttempt, inventory, assessmentDemandDigest] = await Promise.all([
    ctx.db.get(thirdBasisSubmissionId),
    ctx.db.get(thirdBasisAttemptId),
    inspectPostIndependentInventory(ctx, {
      userId: params.userId,
      learningVoidId: params.learningVoidId,
      blueprintRevisionId: params.blueprintRevisionId,
      objectiveId: params.objectiveId,
      firstIndependentAttainedAtUtcMs: params.evaluation.independentAttainedAtUtcMs,
      basisCaseIds,
    }),
    computeAssessmentDemandDigest(params.objective, params.contractV2),
  ])

  const flow = extractFlowFromResponse(thirdResponse, inventory.linkedOpportunity)
  const scorerVersion = extractScorerVersionFromResponse(thirdResponse, thirdAttempt)

  const auditSlotId = await ctx.db.insert('learnMasteryLadderAuditSlots', {
    userId: params.userId,
    ladderRecordId: params.ladderRecordId,
    scopeKey: params.scopeKey,
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    epochId: epochCheck.ref.epochId,
    epochDigest: epochCheck.ref.digest,
    reportVersion: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
    metricVersion: LEARN_V2_FALSE_READINESS_METRIC_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    firstIndependentAttainedAtUtcMs: params.evaluation.independentAttainedAtUtcMs,
    independentBasisAttemptIds: basisAttemptIds,
    ...(inventory.firstCheckOpportunityId ? { firstCheckOpportunityId: inventory.firstCheckOpportunityId } : {}),
    plannedWindowOpenAtUtcMs: inventory.plannedWindowOpenAtUtcMs,
    plannedWindowCloseAtUtcMs: inventory.plannedWindowCloseAtUtcMs,
    status: inventory.status,
    ...(inventory.outcomeReasonCode ? { outcomeReasonCode: inventory.outcomeReasonCode } : {}),
    flow,
    assessmentDemandDigest,
    ...(scorerVersion ? { scorerVersion } : {}),
    familyValidityStatus: inventory.familyValidityStatus,
    createdAt: params.now,
    updatedAt: params.now,
  })

  return {
    status: 'pinned',
    auditSlotId,
    outcomeStatus: toMasteryLadderAuditOutcomeStatus(inventory.status),
    claimKind: 'first_independent',
  }
}

export type PinFirstIndependentAuditSlotInput = Readonly<{
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  firstCheckOpportunityId?: Id<'learnAssessmentOpportunities'>
  inventoryDisposition?: 'available' | 'missing_inventory'
  now?: number
}>

/**
 * Transactionally pins the first Phase E Independent attainment for a `(userId, scopeKey, epochId)`
 * into `learnMasteryLadderAuditSlots` with all 3 basis attempt pins and its fixed post-Independent
 * delayed audit window BEFORE any outcome occurs. Never overwrites an already-pinned slot and never
 * pins a reattainment (`proofSequenceEpoch > 0`).
 */
export async function pinFirstIndependentAuditSlot(
  ctx: WriteDbCtx,
  input: PinFirstIndependentAuditSlotInput,
): Promise<SyncMasteryLadderAuditSlotResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled' }
  }

  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(input.learningVoidId),
    ctx.db.get(input.blueprintRevisionId),
    ctx.db.get(input.objectiveId),
  ])
  if (
    !learningVoid || learningVoid.userId !== input.userId
    || !blueprint || blueprint.userId !== input.userId || blueprint.learningVoidId !== input.learningVoidId
    || !objective || objective.userId !== input.userId || objective.blueprintRevisionId !== input.blueprintRevisionId
  ) {
    return { status: 'inactive_epoch' }
  }

  const epochCheck = isApprovedPhaseEMasteryLadderEpoch([
    learningVoid.teachingExecutionRef,
    blueprint.teachingExecutionRef,
  ])
  if (!epochCheck.active) {
    return { status: 'inactive_epoch' }
  }

  const scopeKey = await masteryScopeKey(input.userId, input.blueprintRevisionId, input.objectiveId)
  const existing = await findExistingAuditSlotForScopeAndEpoch(ctx, input.userId, scopeKey, epochCheck.ref.epochId)
  if (existing) {
    return {
      status: 'already_pinned',
      auditSlotId: existing._id,
      outcomeStatus: toMasteryLadderAuditOutcomeStatus(existing.status),
      claimKind: 'first_independent',
    }
  }

  const ladderRecord = await ctx.db.query('learnMasteryLadderRecords')
    .withIndex('by_userId_and_scopeKey', q => q.eq('userId', input.userId).eq('scopeKey', scopeKey))
    .unique()
  if (!ladderRecord || ladderRecord.userId !== input.userId) {
    return { status: 'noop' }
  }
  if (ladderRecord.proofSequenceEpoch > 0) {
    return { status: 'reattainment_excluded', claimKind: 'reattainment' }
  }
  if (
    ladderRecord.rung !== 'independent'
    || ladderRecord.independentBasis.length !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || ladderRecord.independentAttainedAtUtcMs === undefined
  ) {
    return { status: 'noop' }
  }

  const basisAttemptIds = ladderRecord.independentBasis.map(entry => entry.attemptId)
  const basisSubmissionIds = ladderRecord.independentBasis.map(entry => entry.submissionId)
  const basisCaseIds = new Set(ladderRecord.independentBasis.map(entry => String(entry.caseId)))
  if (
    new Set(basisAttemptIds.map(String)).size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || new Set(basisSubmissionIds.map(String)).size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
    || basisCaseIds.size !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses
  ) {
    return { status: 'noop' }
  }

  const now = input.now ?? Date.now()
  const thirdResponse = await ctx.db.get(basisSubmissionIds[2]!)
  const thirdAttempt = await ctx.db.get(basisAttemptIds[2]!)
  const contractV2 = objective.assessmentContract && typeof objective.assessmentContract === 'object'
    && objective.assessmentContract.version === LEARN_V2_ASSESSMENT_V2_VERSION
    ? objective.assessmentContract
    : undefined

  const [inventory, assessmentDemandDigest] = await Promise.all([
    inspectPostIndependentInventory(ctx, {
      userId: input.userId,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objectiveId,
      firstIndependentAttainedAtUtcMs: ladderRecord.independentAttainedAtUtcMs,
      basisCaseIds,
      explicitOpportunityId: input.firstCheckOpportunityId,
      explicitInventoryDisposition: input.inventoryDisposition,
    }),
    computeAssessmentDemandDigest(objective, contractV2),
  ])

  const flow = extractFlowFromResponse(thirdResponse, inventory.linkedOpportunity)
  const scorerVersion = extractScorerVersionFromResponse(thirdResponse, thirdAttempt)

  const auditSlotId = await ctx.db.insert('learnMasteryLadderAuditSlots', {
    userId: input.userId,
    ladderRecordId: ladderRecord._id,
    scopeKey,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    epochId: epochCheck.ref.epochId,
    epochDigest: epochCheck.ref.digest,
    reportVersion: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
    metricVersion: LEARN_V2_FALSE_READINESS_METRIC_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    firstIndependentAttainedAtUtcMs: ladderRecord.independentAttainedAtUtcMs,
    independentBasisAttemptIds: basisAttemptIds,
    ...(inventory.firstCheckOpportunityId ? { firstCheckOpportunityId: inventory.firstCheckOpportunityId } : {}),
    plannedWindowOpenAtUtcMs: inventory.plannedWindowOpenAtUtcMs,
    plannedWindowCloseAtUtcMs: inventory.plannedWindowCloseAtUtcMs,
    status: inventory.status,
    ...(inventory.outcomeReasonCode ? { outcomeReasonCode: inventory.outcomeReasonCode } : {}),
    flow,
    assessmentDemandDigest,
    ...(scorerVersion ? { scorerVersion } : {}),
    familyValidityStatus: inventory.familyValidityStatus,
    createdAt: now,
    updatedAt: now,
  })

  return {
    status: 'pinned',
    auditSlotId,
    outcomeStatus: toMasteryLadderAuditOutcomeStatus(inventory.status),
    claimKind: 'first_independent',
  }
}

export type RecordMasteryLadderAuditSlotOutcomeInput = Readonly<{
  userId: string
  auditSlotId: Id<'learnMasteryLadderAuditSlots'>
  outcomeStatus: Exclude<MasteryLadderAuditOutcomeStatus, 'pending'>
  outcomeSubmissionId?: Id<'learnResponses'>
  outcomeAttemptId?: Id<'masteryAttempts'>
  firstCheckOpportunityId?: Id<'learnAssessmentOpportunities'>
  scorerVersion?: string
  outcomeReasonCode?: string
  now?: number
}>

export type RecordMasteryLadderAuditSlotOutcomeResult =
  | { readonly status: 'disabled', readonly updated: false }
  | { readonly status: 'not_found', readonly updated: false }
  | { readonly status: 'inactive_epoch', readonly updated: false }
  | { readonly status: 'terminal_preserved', readonly updated: false, readonly outcomeStatus: MasteryLadderAuditOutcomeStatus }
  | { readonly status: 'updated', readonly updated: true, readonly outcomeStatus: MasteryLadderAuditOutcomeStatus }

/**
 * Transitions a pinned first-Independent audit slot to its resolved outcome (`passed`, `failed`,
 * `missing_inventory`, `unchecked_expired`, or `invalidated`).
 * Enforces immutability of terminal outcomes: once scored (`passed`/`failed`), only evidence
 * invalidation (`invalidated`) may transition it; `missing_inventory`, `unchecked_expired`, and
 * `invalidated` are strictly terminal.
 */
export async function recordMasteryLadderAuditSlotOutcome(
  ctx: WriteDbCtx,
  input: RecordMasteryLadderAuditSlotOutcomeInput,
): Promise<RecordMasteryLadderAuditSlotOutcomeResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', updated: false }
  }

  const slot = await ctx.db.get(input.auditSlotId)
  if (!slot || slot.userId !== input.userId) {
    return { status: 'not_found', updated: false }
  }

  const epochCheck = isApprovedPhaseEMasteryLadderEpoch([{
    version: 'learn-v2.teaching-execution.v1',
    kind: 'treatment',
    epochId: slot.epochId,
    digest: slot.epochDigest,
  }])
  if (!epochCheck.active) {
    return { status: 'inactive_epoch', updated: false }
  }

  const currentOutcome = toMasteryLadderAuditOutcomeStatus(slot.status)
  if (
    currentOutcome === 'missing_inventory'
    || currentOutcome === 'unchecked_expired'
    || currentOutcome === 'invalidated'
  ) {
    return { status: 'terminal_preserved', updated: false, outcomeStatus: currentOutcome }
  }
  if (
    (currentOutcome === 'passed' || currentOutcome === 'failed')
    && input.outcomeStatus !== 'invalidated'
  ) {
    return { status: 'terminal_preserved', updated: false, outcomeStatus: currentOutcome }
  }

  if (
    input.outcomeAttemptId !== undefined
    && slot.independentBasisAttemptIds.some(basisId => basisId === input.outcomeAttemptId)
  ) {
    throw new Error('Audit slot outcome attempt cannot reuse an Independent basis attempt')
  }

  const now = input.now ?? Date.now()
  const storedStatus = toStoredMasteryLadderAuditStatus(input.outcomeStatus)

  await ctx.db.patch(slot._id, {
    status: storedStatus,
    ...(input.outcomeSubmissionId ? { outcomeSubmissionId: input.outcomeSubmissionId } : {}),
    ...(input.outcomeAttemptId ? { outcomeAttemptId: input.outcomeAttemptId } : {}),
    ...(!slot.firstCheckOpportunityId && input.firstCheckOpportunityId
      ? { firstCheckOpportunityId: input.firstCheckOpportunityId }
      : {}),
    ...(input.scorerVersion ? { scorerVersion: input.scorerVersion } : {}),
    ...(input.outcomeReasonCode ? { outcomeReasonCode: input.outcomeReasonCode } : {}),
    ...(input.outcomeStatus === 'missing_inventory' ? { familyValidityStatus: 'missing_inventory' as const } : {}),
    updatedAt: now,
  })

  return {
    status: 'updated',
    updated: true,
    outcomeStatus: input.outcomeStatus,
  }
}

/**
 * Expires a still-`planned` first-Independent audit slot once `now > plannedWindowCloseAtUtcMs`.
 */
export async function expireMasteryLadderAuditSlotIfPastWindow(
  ctx: WriteDbCtx,
  input: Readonly<{
    userId: string
    auditSlotId: Id<'learnMasteryLadderAuditSlots'>
    now?: number
  }>,
): Promise<RecordMasteryLadderAuditSlotOutcomeResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', updated: false }
  }
  const slot = await ctx.db.get(input.auditSlotId)
  if (!slot || slot.userId !== input.userId) {
    return { status: 'not_found', updated: false }
  }
  const now = input.now ?? Date.now()
  if (slot.status !== 'planned') {
    return {
      status: 'terminal_preserved',
      updated: false,
      outcomeStatus: toMasteryLadderAuditOutcomeStatus(slot.status),
    }
  }
  if (now <= slot.plannedWindowCloseAtUtcMs) {
    return { status: 'terminal_preserved', updated: false, outcomeStatus: 'pending' }
  }
  return await recordMasteryLadderAuditSlotOutcome(ctx, {
    userId: input.userId,
    auditSlotId: input.auditSlotId,
    outcomeStatus: 'unchecked_expired',
    outcomeReasonCode: 'window_expired_unchecked',
    now,
  })
}
