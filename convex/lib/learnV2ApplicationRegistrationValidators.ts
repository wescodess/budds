import { v } from 'convex/values'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
  learnSubstantiveSupportKindValidator,
  learnTerminalDispositionValidator,
} from '../../shared/learn-v2-assistance'

import { LEARN_TEACHING_CONTRACTS } from './learnV2TeachingEpochContract'

const learnTeachingContractArgValidator = v.literal(LEARN_TEACHING_CONTRACTS[0])

export const openIndependentApplicationArgs = {
  contract: v.optional(learnTeachingContractArgValidator),
  version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
  idempotencyKey: v.string(),
  studySessionId: v.id('studySessions'),
  expectedSessionRevision: v.number(),
  expectedContentRevision: v.number(),
  teachingEpisodeId: v.string(),
  candidateCaseRef: v.string(),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const openIndependentApplicationResultValidator = v.union(
  v.object({
    status: v.literal('opened'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: v.id('studySessions'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryGrantId: v.id('learnAssessmentExposures'),
    phase: v.literal('test_open'),
    openedAt: v.number(),
    revision: v.number(),
    priorTeachingExposureIds: v.array(v.id('learnAssessmentExposures')),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('blocked'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: v.id('studySessions'),
    code: v.union(
      v.literal('case_exposed'),
      v.literal('case_paraphrase_exposed'),
      v.literal('novelty_uncertain'),
      v.literal('prerequisites_not_ready'),
      v.literal('evidence_unavailable'),
      v.literal('teaching_not_closed'),
      v.literal('stale_revision'),
      v.literal('already_sealed'),
      v.literal('test_only_prohibited'),
    ),
    reasonCodes: v.array(v.string()),
    canRetryCleanApplication: v.boolean(),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: v.id('studySessions'),
    code: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('novel_case_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
    reasonCodes: v.array(v.string()),
  }),
)

export const deliverOpportunityAssistanceArgs = {
  contract: v.optional(learnTeachingContractArgValidator),
  version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
  idempotencyKey: v.string(),
  studySessionId: v.id('studySessions'),
  expectedSessionRevision: v.number(),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  supportKind: learnSubstantiveSupportKindValidator,
  caseRef: v.optional(v.string()),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const deliverOpportunityAssistanceResultValidator = v.union(
  v.object({
    status: v.literal('delivered'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.union(
      v.literal(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION),
      v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    ),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryExposureId: v.id('learnAssessmentExposures'),
    supportKind: learnSubstantiveSupportKindValidator,
    assistanceState: v.literal('assisted'),
    assistanceRevision: v.number(),
    deliveredAt: v.number(),
    contaminated: v.boolean(),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('denied'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.union(
      v.literal(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION),
      v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    ),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    kind: v.literal('requested_denied'),
    reasonCode: v.union(
      v.literal('test_only_check'),
      v.literal('already_sealed'),
      v.literal('phase_not_open'),
      v.literal('evidence_unavailable'),
      v.literal('phase_d_progression_disabled'),
    ),
    assistancePenaltyApplied: v.literal(false),
    requestedAt: v.number(),
  }),
  v.object({
    status: v.literal('teaching_exposure_only'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: v.id('studySessions'),
    teachingExposureId: v.id('learnAssessmentExposures'),
    caseRef: v.string(),
    deliveredAt: v.number(),
    affectsLaterDistinctApplication: v.literal(false),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    reasonCode: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('legacy_session_frozen'),
      v.literal('assistance_history_unknown'),
    ),
  }),
)

export const getIndependentApplicationPromptArgs = {
  contract: v.optional(learnTeachingContractArgValidator),
  studySessionId: v.id('studySessions'),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const getIndependentApplicationPromptResultValidator = v.union(
  v.object({
    status: v.literal('available'),
    studySessionId: v.id('studySessions'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryGrantId: v.id('learnAssessmentExposures'),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    phase: v.string(),
    revision: v.number(),
    caseId: v.id('learnAssessmentCases'),
    prompt: v.string(),
    promptDigest: v.string(),
    assistanceState: v.optional(v.union(v.literal('unassisted'), v.literal('assisted'), v.literal('unknown'))),
  }),
  v.object({
    status: v.literal('withheld'),
    studySessionId: v.id('studySessions'),
    reasonCode: v.union(
      v.literal('delivery_grant_required'),
      v.literal('evidence_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
  }),
  v.object({
    status: v.literal('unavailable'),
    studySessionId: v.id('studySessions'),
    reasonCode: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('session_unavailable'),
    ),
  }),
)

export const terminalizeOpportunityAuthorityArgs = {
  contract: v.optional(learnTeachingContractArgValidator),
  assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
  expectedRevision: v.number(),
  disposition: v.union(
    v.literal('final_unscored_excluded'),
    v.literal('invalid'),
    v.literal('cancelled'),
    v.literal('abandoned'),
  ),
  reasonCode: v.string(),
  idempotencyKey: v.string(),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const terminalizeOpportunityAuthorityResultValidator = v.union(
  v.object({
    status: v.literal('terminalized'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    disposition: learnTerminalDispositionValidator,
    phase: v.string(),
    revision: v.number(),
    callbacksFenced: v.boolean(),
    settledProtectedLinks: v.number(),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('rejected'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    reasonCode: v.union(
      v.literal('already_scored'),
      v.literal('stale_revision'),
      v.literal('idempotency_conflict'),
      v.literal('opportunity_unavailable'),
    ),
  }),
  v.object({
    status: v.literal('unavailable'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    reasonCode: v.literal('phase_d_progression_disabled'),
  }),
)
