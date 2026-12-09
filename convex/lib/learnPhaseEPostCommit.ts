import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  qualifyConceptClockEvidence,
  type LearnConceptClockEvidenceInput,
} from '../../shared/learn-review-clock'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { resolveApprovedConceptMappingInTx } from './learnConceptIdentity'
import {
  LearnReviewClockError,
  applyReviewClockEvidenceInTx,
  buildSelfRatedRecallEvidenceKey,
  normalizeReviewClockTimezone,
} from './learnReviewClock'
import { recordMasteryLadderEvent } from './learnV2MasteryLadder'

export type PhaseEMasteryAttemptPostCommitEvent = Readonly<{
  kind: 'mastery_attempt_committed'
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  submissionId?: Id<'learnResponses'>
  attemptId: Id<'masteryAttempts'>
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  caseId?: Id<'learnAssessmentCases'>
  acceptedAtUtcMs: number
  scoreCommittedAtUtcMs: number
  passed: boolean
  assessmentKind?: LearnConceptClockEvidenceInput['assessmentKind']
  outcome?: LearnConceptClockEvidenceInput['outcome']
  t0SourceBound?: boolean
  unassisted?: boolean | 'unknown'
  caseNoveltyKnownClean?: boolean | 'unknown'
  repeatedCasePractice?: boolean
  validityDigest?: string
  timezone?: string
  subjectKey?: string
}>

export type PhaseEAssessmentAcceptancePostCommitEvent = Readonly<{
  kind: 'assessment_submission_accepted'
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  submissionId: Id<'learnResponses'>
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  acceptedAtUtcMs: number
}>

export type PhaseEPracticeActivityPostCommitEvent = Readonly<{
  kind: 'practice_activity_accepted'
  userId: string
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  submissionId: Id<'learnResponses'>
  acceptedAtUtcMs: number
}>

export type PhaseEReviewItemPostCommitEvent = Readonly<{
  kind: 'review_item_submitted'
  userId: string
  reviewItemId: Id<'reviewItems'>
  quality: number
  reviewedAtUtcMs: number
  idempotencyKey?: string
  canonicalEvidenceKey?: string
  priorRepetitions?: number
  priorLastReviewedAt?: number | null
  timezone?: string
}>

export type PhaseEPostCommitEvent =
  | PhaseEMasteryAttemptPostCommitEvent
  | PhaseEAssessmentAcceptancePostCommitEvent
  | PhaseEPracticeActivityPostCommitEvent
  | PhaseEReviewItemPostCommitEvent

export type PhaseEReviewClockPostCommitOutcome =
  | Readonly<{
    status: 'applied' | 'deduplicated'
    clockId: Id<'learnReviewClocks'>
    eventId: Id<'learnReviewClockEvents'>
    targetKey: string
    mappedGrade: 1 | 3
    replayed: boolean
  }>
  | Readonly<{
    status: 'excluded'
    reasonCode: string
  }>

export type PhaseEPostCommitResult =
  | { readonly status: 'disabled', readonly dispatched: false }
  | { readonly status: 'noop', readonly dispatched: false }
  | {
    readonly status: 'dispatched'
    readonly dispatched: true
    readonly reviewClock?: PhaseEReviewClockPostCommitOutcome
  }

const DISABLED_RESULT: PhaseEPostCommitResult = Object.freeze({
  status: 'disabled',
  dispatched: false,
})

const NOOP_RESULT: PhaseEPostCommitResult = Object.freeze({
  status: 'noop',
  dispatched: false,
})

const DISPATCHED_RESULT: PhaseEPostCommitResult = Object.freeze({
  status: 'dispatched',
  dispatched: true,
})

const MAX_RESPONSE_EVIDENCE_LINKS = 64

function mapOpportunityPurposeToAssessmentKind(
  purpose: Doc<'learnAssessmentOpportunities'>['purpose'] | undefined,
): LearnConceptClockEvidenceInput['assessmentKind'] | null {
  if (!purpose) return null
  switch (purpose.kind) {
    case 'independent_application':
      return 'independent_application'
    case 'retained_transfer':
    case 'measurement_delayed':
      return 'delayed_transfer'
    case 'measurement_cold':
      return 'transfer'
    case 'calibration':
      return 'calibration'
  }
}

async function verifySubmissionT0SourceBoundInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  submissionId: Id<'learnResponses'>,
): Promise<boolean> {
  const links = await ctx.db
    .query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', submissionId),
    )
    .take(MAX_RESPONSE_EVIDENCE_LINKS + 1)

  if (links.length === 0 || links.length > MAX_RESPONSE_EVIDENCE_LINKS) {
    return false
  }

  let hasValidSnapshot = false
  for (const link of links) {
    if (link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) {
      return false
    }
    if (link.dependency.kind !== 'snapshot') continue
    const snapshot = await ctx.db.get(link.dependency.sourceSnapshotId)
    if (
      !snapshot
      || snapshot.userId !== userId
      || snapshot.status !== 'user_accepted'
      || snapshot.effectiveStatus !== 'user_accepted'
      || snapshot.conflictStatus !== 'clear'
      || snapshot.rightsStatus === 'prohibited'
      || snapshot.evidencePurgedAt !== undefined
      || snapshot.revision !== link.dependency.sourceSnapshotRevision
      || (snapshot.recordRevision ?? 1) !== link.dependency.sourceRecordRevision
    ) {
      return false
    }
    hasValidSnapshot = true
  }

  return hasValidSnapshot
}

function combineKnownClean(
  fromResponse: boolean | 'unknown',
  override?: boolean | 'unknown',
): boolean | 'unknown' {
  if (fromResponse === false || override === false) return false
  if (fromResponse === 'unknown' || override === 'unknown') return 'unknown'
  return true
}

/**
 * Advisory prospective FSRS-7 `concept_assessment` hook (#475).
 * Admits only valid T0-backed unassisted sealed `acceptedAt` assessments that
 * resolve to an approved exact assessed capability (`pass -> Good(3)`,
 * `fail -> Again(1)`). Never grants mastery credit or alters Phase C windows.
 */
async function applyConceptAssessmentReviewClockHookInTx(
  ctx: Pick<MutationCtx, 'db'>,
  event: PhaseEMasteryAttemptPostCommitEvent,
): Promise<PhaseEReviewClockPostCommitOutcome> {
  if (!event.submissionId) {
    return { status: 'excluded', reasonCode: 'missing_sealed_submission' }
  }

  const [response, opportunity] = await Promise.all([
    ctx.db.get(event.submissionId),
    event.assessmentOpportunityId ? ctx.db.get(event.assessmentOpportunityId) : Promise.resolve(null),
  ])

  if (!response || response.userId !== event.userId) {
    return { status: 'excluded', reasonCode: 'missing_sealed_submission' }
  }
  if (!('assessmentOpportunityId' in response)) {
    return { status: 'excluded', reasonCode: 'excluded_assessment_kind_practice' }
  }
  if (
    event.assessmentOpportunityId
    && (!opportunity || opportunity.userId !== event.userId || response.assessmentOpportunityId !== opportunity._id)
  ) {
    return { status: 'excluded', reasonCode: 'opportunity_mismatch' }
  }

  const assessmentKind = event.assessmentKind ?? mapOpportunityPurposeToAssessmentKind(opportunity?.purpose)
  if (!assessmentKind) {
    return { status: 'excluded', reasonCode: 'missing_assessment_kind' }
  }

  const responseClean = response.validitySnapshot.status === 'valid'
    && response.currentEligibility === 'eligible'
    && response.evidenceStatus === 'available'
    && response.invalidatedAt === undefined
  const outcome: LearnConceptClockEvidenceInput['outcome'] = !responseClean
    ? 'invalid'
    : (event.outcome ?? (event.passed ? 'pass' : 'fail'))

  const unassisted: boolean | 'unknown' = event.unassisted !== undefined
    ? event.unassisted
    : response.assistanceSnapshot.state === 'unassisted'
      ? true
      : response.assistanceSnapshot.state === 'assisted'
        ? false
        : 'unknown'

  const baseClean = responseClean && response.validitySnapshot.exclusionReasons.length === 0
  const priorExposure = response.assistanceSnapshot.priorExposure
  const repeatedCasePractice = (event.repeatedCasePractice ?? false) || priorExposure === 'known'
  const responseNoveltyClean: boolean | 'unknown' = !baseClean || priorExposure === 'known'
    ? false
    : priorExposure === 'prospectively_unexposed'
      ? true
      : 'unknown'
  const caseNoveltyKnownClean = combineKnownClean(
    responseNoveltyClean,
    event.caseNoveltyKnownClean,
  )

  const subjectKey = event.subjectKey ?? `objective:${event.objectiveId}`
  const resolved = await resolveApprovedConceptMappingInTx(ctx as MutationCtx, event.userId, { subjectKey })
  const approvedExactMapping = resolved.status === 'resolved'
    && resolved.mapping.subjectKind !== 'cross_feature_contribution'

  const t0SourceBound = event.t0SourceBound === false
    ? false
    : await verifySubmissionT0SourceBoundInTx(ctx, event.userId, response._id)

  const sealedAcceptedAtUtcMs = Number.isSafeInteger(response.acceptedAt) && response.acceptedAt > 0
    ? response.acceptedAt
    : null
  const timezone = normalizeReviewClockTimezone(
    event.timezone ?? response.masteryAtAcceptance?.performanceTimezone,
  )

  const qualified = qualifyConceptClockEvidence({
    prospectivePhaseE: true,
    outcome,
    assessmentKind,
    t0SourceBound,
    serverScored: true,
    unassisted,
    caseNoveltyKnownClean,
    repeatedCasePractice,
    approvedExactMapping,
    sealedAcceptedAtUtcMs,
    timezone,
  })

  if (!qualified.eligible || resolved.status !== 'resolved') {
    return {
      status: 'excluded',
      reasonCode: qualified.eligible ? 'unapproved_concept_mapping' : qualified.reasonCode,
    }
  }

  try {
    const applied = await applyReviewClockEvidenceInTx(ctx, event.userId, {
      evidenceKind: 'concept_assessment',
      target: {
        targetKind: 'concept_capability',
        conceptId: resolved.concept._id,
        capabilityId: resolved.capability._id,
      },
      grade: qualified.grade,
      timeBasis: qualified.timeBasis,
      performedAtUtcMs: qualified.performedAtUtcMs,
      committedAtUtcMs: event.scoreCommittedAtUtcMs,
      canonicalEvidenceKey: `concept_assessment:submission:${response._id}:target:${resolved.targetKey}`,
      submissionId: response._id,
      attemptId: event.attemptId,
      validityDigest: event.validityDigest,
      timezone,
    })

    return {
      status: applied.status,
      clockId: applied.clock._id,
      eventId: applied.event._id,
      targetKey: resolved.targetKey,
      mappedGrade: qualified.grade,
      replayed: applied.replayed,
    }
  } catch (error) {
    if (error instanceof LearnReviewClockError) {
      if (error.code === 'CLOCK_SUSPENDED') {
        return { status: 'excluded', reasonCode: 'clock_suspended' }
      }
      if (error.code === 'REPLAY_LIMIT_EXCEEDED') {
        return { status: 'excluded', reasonCode: 'replay_limit_exceeded' }
      }
    }
    throw error
  }
}

/**
 * Guarded Phase E post-commit dispatcher seam.
 * Short-circuits before touching `ctx.db` or `ctx.scheduler` when
 * `HAS_PHASE_E_CAPABILITIES` is `false`, guaranteeing zero-read `#642` parity.
 * Downstream tickets (`E6`, `E7`, `E9`) attach guarded handlers behind their
 * respective `LEARN_PHASE_E_CAPABILITIES` flags.
 */
export async function dispatchPhaseEPostCommit(
  ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  event: PhaseEPostCommitEvent,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT

  switch (event.kind) {
    case 'mastery_attempt_committed': {
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      let dispatched = false
      // E7 Mastery Ladder post-commit hook (#476)
      if (LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
        const ladderResult = await recordMasteryLadderEvent(ctx, event)
        if (ladderResult.updated) dispatched = true
      }

      // E6 FSRS-7 Review Clock post-commit hook (#475)
      let reviewClock: PhaseEReviewClockPostCommitOutcome | undefined
      if (LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock) {
        reviewClock = await applyConceptAssessmentReviewClockHookInTx(ctx, event)
        dispatched = true
      }

      // E9 Learner Model hook slot (#474) — reserved for E9

      if (reviewClock !== undefined) {
        return {
          status: 'dispatched',
          dispatched: true,
          reviewClock,
        }
      }
      return dispatched ? DISPATCHED_RESULT : NOOP_RESULT
    }
    case 'assessment_submission_accepted': {
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      let dispatched = false
      // E7 Mastery Ladder post-commit hook (#476)
      if (LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
        const ladderResult = await recordMasteryLadderEvent(ctx, event)
        if (ladderResult.updated) dispatched = true
      }
      // E9 Learner Model hook slot (#474) — reserved for E9
      return dispatched ? DISPATCHED_RESULT : NOOP_RESULT
    }
    case 'practice_activity_accepted': {
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      let dispatched = false
      // E7 Mastery Ladder post-commit hook (#476)
      if (
        LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && event.learningVoidId !== undefined
        && event.blueprintRevisionId !== undefined
        && event.objectiveId !== undefined
      ) {
        const ladderResult = await recordMasteryLadderEvent(ctx, {
          kind: 'practice_activity_accepted',
          userId: event.userId,
          learningVoidId: event.learningVoidId,
          blueprintRevisionId: event.blueprintRevisionId,
          objectiveId: event.objectiveId,
          submissionId: event.submissionId,
          acceptedAtUtcMs: event.acceptedAtUtcMs,
        })
        if (ladderResult.updated) dispatched = true
      }
      // E9 Learner Model hook slot (#474) — reserved for E9
      return dispatched ? DISPATCHED_RESULT : NOOP_RESULT
    }
    case 'review_item_submitted': {
      if (!LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock) {
        return DISABLED_RESULT
      }
      const item = await ctx.db.get(event.reviewItemId)
      if (!item || item.userId !== event.userId || item.reviewEngine !== 'fsrs7') {
        return NOOP_RESULT
      }
      const priorLastReviewedAt = 'priorLastReviewedAt' in event
        ? (event.priorLastReviewedAt ?? undefined)
        : item.lastReviewedAt
      const canonicalEvidenceKey = event.canonicalEvidenceKey ?? buildSelfRatedRecallEvidenceKey({
        reviewItemId: event.reviewItemId,
        idempotencyKey: event.idempotencyKey,
        performedAtUtcMs: event.reviewedAtUtcMs,
        repetitions: event.priorRepetitions ?? item.repetitions,
        lastReviewedAt: priorLastReviewedAt,
      })
      try {
        await applyReviewClockEvidenceInTx(ctx, event.userId, {
          evidenceKind: 'self_rated_recall',
          target: {
            targetKind: 'review_item',
            reviewItemId: event.reviewItemId,
          },
          existingClockId: item.reviewClockId,
          originalQuality: event.quality,
          timeBasis: 'server_received_self_rating',
          performedAtUtcMs: event.reviewedAtUtcMs,
          committedAtUtcMs: event.reviewedAtUtcMs,
          canonicalEvidenceKey,
          timezone: event.timezone,
        })
      } catch (error) {
        if (error instanceof LearnReviewClockError && error.code === 'CLOCK_SUSPENDED') {
          return {
            status: 'dispatched',
            dispatched: true,
            reviewClock: { status: 'excluded', reasonCode: 'clock_suspended' },
          }
        }
        throw error
      }
      return {
        status: 'dispatched',
        dispatched: true,
      }
    }
  }
}

export async function dispatchPhaseEMasteryAttemptPostCommit(
  ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  input: Omit<PhaseEMasteryAttemptPostCommitEvent, 'kind'>,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT
  return await dispatchPhaseEPostCommit(ctx, { kind: 'mastery_attempt_committed', ...input })
}

export async function dispatchPhaseEAssessmentAcceptancePostCommit(
  ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  input: Omit<PhaseEAssessmentAcceptancePostCommitEvent, 'kind'>,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT
  return await dispatchPhaseEPostCommit(ctx, { kind: 'assessment_submission_accepted', ...input })
}

export async function dispatchPhaseEPracticeActivityPostCommit(
  ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  input: Omit<PhaseEPracticeActivityPostCommitEvent, 'kind'>,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT
  return await dispatchPhaseEPostCommit(ctx, { kind: 'practice_activity_accepted', ...input })
}

export async function dispatchPhaseEReviewItemPostCommit(
  ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  input: Omit<PhaseEReviewItemPostCommitEvent, 'kind'>,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT
  return await dispatchPhaseEPostCommit(ctx, { kind: 'review_item_submitted', ...input })
}
