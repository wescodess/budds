import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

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
}>

export type PhaseEPostCommitEvent =
  | PhaseEMasteryAttemptPostCommitEvent
  | PhaseEAssessmentAcceptancePostCommitEvent
  | PhaseEPracticeActivityPostCommitEvent
  | PhaseEReviewItemPostCommitEvent

export type PhaseEPostCommitResult =
  | { readonly status: 'disabled', readonly dispatched: false }
  | { readonly status: 'noop', readonly dispatched: false }

const DISABLED_RESULT: PhaseEPostCommitResult = Object.freeze({
  status: 'disabled',
  dispatched: false,
})

const NOOP_RESULT: PhaseEPostCommitResult = Object.freeze({
  status: 'noop',
  dispatched: false,
})

/**
 * Inert Phase E post-commit dispatcher seam.
 * Short-circuits before touching `ctx.db` or `ctx.scheduler` when
 * `HAS_PHASE_E_CAPABILITIES` is `false`, guaranteeing zero-read `#642` parity.
 * Downstream tickets (`E6`, `E7`, `E9`) attach guarded handlers behind their
 * respective `LEARN_PHASE_E_CAPABILITIES` flags.
 */
export async function dispatchPhaseEPostCommit(
  _ctx: Pick<MutationCtx, 'db' | 'scheduler'>,
  event: PhaseEPostCommitEvent,
): Promise<PhaseEPostCommitResult> {
  if (!HAS_PHASE_E_CAPABILITIES) return DISABLED_RESULT

  switch (event.kind) {
    case 'mastery_attempt_committed':
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      return NOOP_RESULT
    case 'assessment_submission_accepted':
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      return NOOP_RESULT
    case 'practice_activity_accepted':
      if (!LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && !LEARN_PHASE_E_CAPABILITIES.learnerModel) {
        return DISABLED_RESULT
      }
      return NOOP_RESULT
    case 'review_item_submitted':
      if (!LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock) {
        return DISABLED_RESULT
      }
      return NOOP_RESULT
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
