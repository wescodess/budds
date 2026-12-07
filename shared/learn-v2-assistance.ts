import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import { learnAssessmentPhaseSchema, type LEARN_V2_ASSESSMENT_PHASES } from './learn-v2-delayed-check'
import {
  LEARN_V2_ASSISTANCE_POLICY_VERSION,
  learnCodeSchema,
  learnIdSchema,
  learnReasonCodesSchema,
  learnResponseIdempotencyKeySchema,
  learnRevisionSchema,
  learnSequenceSchema,
  learnTimestampSchema,
  learnVersionSchema,
  parseLearnContract,
} from './learn-v2-responses'

export const LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION = LEARN_V2_ASSISTANCE_POLICY_VERSION
export const LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION = 'learn-v2.assistance.opportunity-scoped.v2' as const
export const LEARN_V2_OPEN_APPLICATION_VERSION = 'learn-v2.open-independent-application.v1' as const
export const LEARN_V2_ASSISTANCE_DELIVERY_VERSION = 'learn-v2.assistance-delivery.v1' as const
export const LEARN_V2_TERMINALITY_VERSION = 'learn-v2.opportunity-terminality.v1' as const

export const LEARN_V2_TERMINAL_ASSESSMENT_PHASES = [
  'scored_pass',
  'scored_fail',
  'invalid',
  'cancelled',
  'abandoned',
] as const

export const LEARN_V2_NON_TERMINAL_ASSESSMENT_PHASES = [
  'preparing',
  'ready',
  'test_open',
  'submitted_sealed',
  'scoring_pending',
  'retryable_failure',
  'reconciliation_required',
] as const

export const LEARN_V2_TERMINAL_DISPOSITIONS = [
  'scored_pass',
  'scored_fail',
  'final_unscored_excluded',
  'invalid',
  'cancelled',
  'abandoned',
] as const

export const LEARN_V2_SCORING_STATES = [
  'not_submitted',
  'pending',
  'queued',
  'leased',
  'running',
  'retryable_failure',
  'reconciliation_required',
  'scored_pass',
  'scored_fail',
  'final_unscored_excluded',
  'invalid',
  'cancelled',
  'abandoned',
  'unknown',
] as const

export const LEARN_V2_SUBSTANTIVE_SUPPORT_KINDS = [
  'worked_example',
  'faded_example',
  'progressive_hint',
  'solution_step',
  'answer_reveal',
  'corrective_feedback',
  'evidence_explanation',
  'chat_answer',
  'redisplayed_teaching',
  'outside_help',
] as const

export const LEARN_V2_NON_ASSISTING_EVENT_KINDS = [
  'neutral_navigation',
  'accessibility_presentation',
  'declared_test_stimulus',
] as const

export const learnAssistancePolicyVersionValidator = v.union(
  v.literal(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION),
  v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
)

export const learnTerminalDispositionValidator = v.union(
  v.literal('scored_pass'),
  v.literal('scored_fail'),
  v.literal('final_unscored_excluded'),
  v.literal('invalid'),
  v.literal('cancelled'),
  v.literal('abandoned'),
)

export const learnSubstantiveSupportKindValidator = v.union(
  v.literal('worked_example'),
  v.literal('faded_example'),
  v.literal('progressive_hint'),
  v.literal('solution_step'),
  v.literal('answer_reveal'),
  v.literal('corrective_feedback'),
  v.literal('evidence_explanation'),
  v.literal('chat_answer'),
  v.literal('redisplayed_teaching'),
  v.literal('outside_help'),
)

export type LearnAssistancePolicyVersion = Infer<typeof learnAssistancePolicyVersionValidator>
export type LearnTerminalDisposition = Infer<typeof learnTerminalDispositionValidator>
export type LearnSubstantiveSupportKind = Infer<typeof learnSubstantiveSupportKindValidator>
export type LearnTerminalAssessmentPhase = (typeof LEARN_V2_TERMINAL_ASSESSMENT_PHASES)[number]
export type LearnScoringState = (typeof LEARN_V2_SCORING_STATES)[number]

const TERMINAL_PHASE_SET = new Set<string>(LEARN_V2_TERMINAL_ASSESSMENT_PHASES)
const TERMINAL_SCORING_SET = new Set<string>([
  'scored_pass',
  'scored_fail',
  'final_unscored_excluded',
  'invalid',
  'cancelled',
  'abandoned',
])
const NON_TERMINAL_SCORING_SET = new Set<string>([
  'pending',
  'queued',
  'leased',
  'running',
  'retryable_failure',
  'reconciliation_required',
  'unknown',
])

export const learnTerminalDispositionSchema = z.enum(LEARN_V2_TERMINAL_DISPOSITIONS)
export const learnSubstantiveSupportKindSchema = z.enum(LEARN_V2_SUBSTANTIVE_SUPPORT_KINDS)

export const learnOpportunityTerminalityInputSchema = z.strictObject({
  phase: z.union([learnAssessmentPhaseSchema, z.literal('unknown')]),
  scoringState: z.enum(LEARN_V2_SCORING_STATES).optional(),
  hasSealedSubmission: z.boolean().optional(),
  sessionStatus: z.enum([
    'planned',
    'ready',
    'in_progress',
    'completed',
    'missed',
    'cancelled',
    'blocked',
    'generation_failed',
    'needs_reschedule',
  ]).optional(),
  paused: z.boolean().optional(),
  leaseExpired: z.boolean().optional(),
  callbacksFenced: z.boolean().optional(),
})

export const learnOpportunityTerminalitySchema = z.strictObject({
  version: z.literal(LEARN_V2_TERMINALITY_VERSION),
  isTerminal: z.boolean(),
  disposition: learnTerminalDispositionSchema.nullable(),
  blocksRevisionReplacement: z.boolean(),
  reasonCodes: learnReasonCodesSchema,
})

export type LearnOpportunityTerminalityInput = z.input<typeof learnOpportunityTerminalityInputSchema>
export type LearnOpportunityTerminality = z.infer<typeof learnOpportunityTerminalitySchema>

export function isDurableTerminalPhase(phase: (typeof LEARN_V2_ASSESSMENT_PHASES)[number]): phase is LearnTerminalAssessmentPhase {
  return TERMINAL_PHASE_SET.has(phase)
}

export function classifyOpportunityTerminality(
  input: LearnOpportunityTerminalityInput,
): LearnOpportunityTerminality {
  const value = parseLearnContract(learnOpportunityTerminalityInputSchema, input)
  const reasons: string[] = []

  if (value.phase === 'unknown') {
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: ['incomplete_terminality_evidence'],
    })
  }

  // Pausing, navigating away, and lease expiry never terminalize an opportunity.
  if (value.paused) reasons.push('paused_not_terminal')
  if (value.leaseExpired) reasons.push('lease_expiry_not_terminal')

  const hasSealed = value.hasSealedSubmission === true
    || ['submitted_sealed', 'scoring_pending', 'retryable_failure', 'reconciliation_required'].includes(value.phase)
    || (value.scoringState !== undefined && value.scoringState !== 'not_submitted')

  if (value.scoringState && NON_TERMINAL_SCORING_SET.has(value.scoringState)) {
    reasons.push(`scoring_${value.scoringState}`)
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: [...new Set(reasons)],
    })
  }

  if (hasSealed && value.scoringState === undefined && !TERMINAL_PHASE_SET.has(value.phase)) {
    reasons.push('sealed_submission_unresolved')
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: [...new Set(reasons)],
    })
  }

  if (!TERMINAL_PHASE_SET.has(value.phase)) {
    reasons.push(`phase_${value.phase}`)
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: [...new Set(reasons)],
    })
  }

  const isNonScoredTerminal = value.phase === 'invalid'
    || value.phase === 'cancelled'
    || value.phase === 'abandoned'
    || value.scoringState === 'final_unscored_excluded'

  if (isNonScoredTerminal && (value.callbacksFenced === false || (hasSealed && value.callbacksFenced !== true))) {
    reasons.push('callbacks_not_fenced')
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: [...new Set(reasons)],
    })
  }

  if (value.scoringState && !TERMINAL_SCORING_SET.has(value.scoringState) && value.scoringState !== 'not_submitted') {
    reasons.push('incomplete_terminality_evidence')
    return learnOpportunityTerminalitySchema.parse({
      version: LEARN_V2_TERMINALITY_VERSION,
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: [...new Set(reasons)],
    })
  }

  const disposition: LearnTerminalDisposition = value.scoringState === 'final_unscored_excluded'
    ? 'final_unscored_excluded'
    : value.phase as LearnTerminalAssessmentPhase

  return learnOpportunityTerminalitySchema.parse({
    version: LEARN_V2_TERMINALITY_VERSION,
    isTerminal: true,
    disposition,
    blocksRevisionReplacement: false,
    reasonCodes: [`terminal_${disposition}`],
  })
}

export const learnOpenIndependentApplicationRequestSchema = z.strictObject({
  version: z.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
  idempotencyKey: learnResponseIdempotencyKeySchema,
  studySessionId: learnIdSchema<'studySessions'>(),
  expectedSessionRevision: learnRevisionSchema,
  expectedContentRevision: learnRevisionSchema,
  teachingEpisodeId: learnVersionSchema,
  candidateCaseRef: learnVersionSchema,
  flow: z.enum(['today', 'canvas']),
})

export const learnOpenIndependentApplicationResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('opened'),
    version: z.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    policyVersion: z.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: learnIdSchema<'studySessions'>(),
    assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>(),
    deliveryGrantId: learnIdSchema<'learnAssessmentExposures'>(),
    phase: z.literal('test_open'),
    openedAt: learnTimestampSchema,
    revision: learnRevisionSchema,
    priorTeachingExposureIds: z.array(learnIdSchema<'learnAssessmentExposures'>()).max(32),
    replayed: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('blocked'),
    version: z.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: learnIdSchema<'studySessions'>(),
    code: z.enum([
      'case_exposed',
      'case_paraphrase_exposed',
      'novelty_uncertain',
      'prerequisites_not_ready',
      'evidence_unavailable',
      'teaching_not_closed',
      'stale_revision',
      'already_sealed',
      'test_only_prohibited',
    ]),
    reasonCodes: learnReasonCodesSchema,
    canRetryCleanApplication: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    version: z.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: learnIdSchema<'studySessions'>(),
    code: z.enum([
      'phase_d_progression_disabled',
      'novel_case_unavailable',
      'legacy_session_frozen',
    ]),
    reasonCodes: learnReasonCodesSchema,
  }),
])

export const learnOpportunityAssistanceResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('delivered'),
    version: z.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: z.enum([
      LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
      LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    ]),
    assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>(),
    deliveryExposureId: learnIdSchema<'learnAssessmentExposures'>(),
    supportKind: learnSubstantiveSupportKindSchema,
    assistanceState: z.literal('assisted'),
    assistanceRevision: learnRevisionSchema,
    deliveredAt: learnTimestampSchema,
    contaminated: z.boolean(),
    replayed: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('denied'),
    version: z.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: z.enum([
      LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
      LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    ]),
    assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>(),
    kind: z.literal('requested_denied'),
    reasonCode: z.enum([
      'test_only_check',
      'already_sealed',
      'phase_not_open',
      'evidence_unavailable',
      'phase_d_progression_disabled',
    ]),
    assistancePenaltyApplied: z.literal(false),
    requestedAt: learnTimestampSchema,
  }),
  z.strictObject({
    status: z.literal('teaching_exposure_only'),
    version: z.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: z.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: learnIdSchema<'studySessions'>(),
    teachingExposureId: learnIdSchema<'learnAssessmentExposures'>(),
    caseRef: learnVersionSchema,
    deliveredAt: learnTimestampSchema,
    affectsLaterDistinctApplication: z.literal(false),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    version: z.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    reasonCode: z.enum([
      'phase_d_progression_disabled',
      'legacy_session_frozen',
      'assistance_history_unknown',
    ]),
  }),
])

const assistanceEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('substantive_support'),
    supportKind: learnSubstantiveSupportKindSchema,
    occurredAt: learnTimestampSchema,
    targetScope: z.enum(['this_opportunity', 'prior_teaching_distinct_case', 'post_seal_separate_practice']),
    deliveryRef: learnVersionSchema,
  }),
  z.strictObject({
    kind: z.literal('help_requested_denied'),
    occurredAt: learnTimestampSchema,
    reasonCode: learnCodeSchema,
  }),
  z.strictObject({
    kind: z.literal('neutral_event'),
    neutralKind: z.enum(LEARN_V2_NON_ASSISTING_EVENT_KINDS),
    occurredAt: learnTimestampSchema,
  }),
])

export const learnDeriveApplicationAssistanceInputSchema = z.strictObject({
  policyVersion: z.enum([
    LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
    LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    'unknown',
  ]),
  opportunityPurpose: z.enum([
    'teaching_only',
    'faded_formative',
    'guided_application',
    'independent_application',
    'retained_transfer',
    'measurement_cold',
    'measurement_delayed',
  ]),
  phase: z.enum([
    'teaching',
    'ready',
    'test_open',
    'submitted_sealed',
    'scoring_pending',
    'scored_pass',
    'scored_fail',
    'abandoned',
    'cancelled',
    'invalid',
  ]),
  caseNovelty: z.enum(['distinct_unexposed', 'same_case_exposed', 'paraphrase_exposed', 'unknown']),
  historyComplete: z.boolean(),
  priorTeachingExposureCount: learnSequenceSchema.default(0),
  priorOpportunityGuidedWork: z.boolean().default(false),
  promptDisclosedBeforeGrant: z.boolean().default(false),
  sealedAt: learnTimestampSchema.nullable().default(null),
  events: z.array(assistanceEventSchema).max(64).default([]),
  legacySessionHelpFlags: z.strictObject({
    substantiveHintUsedAt: learnTimestampSchema.nullable(),
    answerRevealedAt: learnTimestampSchema.nullable(),
  }).nullable().default(null),
})

export const learnDerivedApplicationAssistanceSchema = z.strictObject({
  policyVersion: z.enum([
    LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
    LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    'unknown',
  ]),
  classification: z.enum([
    'teaching_exposure_only',
    'formative_guided',
    'unassisted_independent_eligible',
    'assisted_guided_cap',
    'test_only_unassisted',
    'test_only_contaminated',
    'ineligible_exposed',
    'ineligible_unknown',
    'abandoned_preserved',
  ]),
  assistanceState: z.enum(['unassisted', 'assisted', 'unknown']),
  independentCreditEligible: z.boolean(),
  guidedCreditEligible: z.boolean(),
  measurementEligible: z.boolean(),
  retainedPromotionEligible: z.boolean(),
  preservesEarnedMastery: z.boolean(),
  countsAsValidFailure: z.boolean(),
  contaminated: z.boolean(),
  deniedHelpCount: learnSequenceSchema,
  assistingDeliveryRefs: z.array(learnVersionSchema).max(64),
  reasonCodes: learnReasonCodesSchema,
})

export type LearnOpenIndependentApplicationRequest = z.input<typeof learnOpenIndependentApplicationRequestSchema>
export type LearnOpenIndependentApplicationResult = z.infer<typeof learnOpenIndependentApplicationResultSchema>
export type LearnOpportunityAssistanceResult = z.infer<typeof learnOpportunityAssistanceResultSchema>
export type LearnDeriveApplicationAssistanceInput = z.input<typeof learnDeriveApplicationAssistanceInputSchema>
export type LearnDerivedApplicationAssistance = z.infer<typeof learnDerivedApplicationAssistanceSchema>

export function deriveApplicationAssistance(
  input: LearnDeriveApplicationAssistanceInput,
): LearnDerivedApplicationAssistance {
  const value = parseLearnContract(learnDeriveApplicationAssistanceInputSchema, input)
  const deniedHelpCount = value.events.filter(event => event.kind === 'help_requested_denied').length

  // Pre-seal substantive support events bound to THIS opportunity.
  // Prior teaching on distinct case A and post-seal practice on a separate case never assist this opportunity.
  const preSealAssistingEvents = value.events.filter((event): event is Extract<typeof event, { kind: 'substantive_support' }> => {
    if (event.kind !== 'substantive_support') return false
    if (event.targetScope !== 'this_opportunity') return false
    if (value.sealedAt !== null && event.occurredAt > value.sealedAt) return false
    return true
  })
  const assistingDeliveryRefs = preSealAssistingEvents.map(event => event.deliveryRef)

  // Missing legacy fields or unknown policy always remain unknown, never unassisted.
  const missingLegacyFlags = value.policyVersion === LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION
    && value.legacySessionHelpFlags === null
  // Legacy session-wide v1 policy preserves legacy session-wide help flags without upgrading or reinterpreting.
  const legacySessionAssisted = value.policyVersion === LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION
    && value.legacySessionHelpFlags !== null
    && (value.legacySessionHelpFlags.substantiveHintUsedAt !== null
      || value.legacySessionHelpFlags.answerRevealedAt !== null)
  const deliveredAssistance = assistingDeliveryRefs.length > 0 || legacySessionAssisted

  if (value.phase === 'invalid') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'ineligible_unknown',
      assistanceState: 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: ['opportunity_invalid'],
    })
  }

  if (value.phase === 'abandoned' || value.phase === 'cancelled') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'abandoned_preserved',
      assistanceState: !value.historyComplete || value.policyVersion === 'unknown' || missingLegacyFlags
        ? 'unknown'
        : deliveredAssistance ? 'assisted' : 'unassisted',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: [`opportunity_${value.phase}_preserved`],
    })
  }

  if (value.opportunityPurpose === 'teaching_only') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'teaching_exposure_only',
      assistanceState: value.historyComplete && value.policyVersion !== 'unknown' ? 'unassisted' : 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs: [],
      reasonCodes: ['teaching_exposure_only'],
    })
  }

  if (value.opportunityPurpose === 'faded_formative') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'formative_guided',
      assistanceState: value.historyComplete && value.policyVersion !== 'unknown' ? 'assisted' : 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: ['formative_guided_steps'],
    })
  }

  if (value.phase === 'teaching' || value.phase === 'ready') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'ineligible_unknown',
      assistanceState: !value.historyComplete || value.policyVersion === 'unknown' || missingLegacyFlags
        ? 'unknown'
        : deliveredAssistance ? 'assisted' : 'unassisted',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: ['opportunity_not_opened_for_credit', `phase_${value.phase}`],
    })
  }

  if (!value.historyComplete || value.policyVersion === 'unknown' || missingLegacyFlags) {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'ineligible_unknown',
      assistanceState: 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: [
        ...(!value.historyComplete ? ['assistance_history_unknown'] : []),
        ...(value.policyVersion === 'unknown' ? ['assistance_policy_unknown'] : []),
        ...(missingLegacyFlags ? ['legacy_assistance_flags_missing'] : []),
      ],
    })
  }

  const isTestOnly = value.opportunityPurpose === 'retained_transfer'
    || value.opportunityPurpose === 'measurement_cold'
    || value.opportunityPurpose === 'measurement_delayed'

  if (isTestOnly) {
    if (deliveredAssistance) {
      return learnDerivedApplicationAssistanceSchema.parse({
        policyVersion: value.policyVersion,
        classification: 'test_only_contaminated',
        assistanceState: 'assisted',
        independentCreditEligible: false,
        guidedCreditEligible: false,
        measurementEligible: false,
        retainedPromotionEligible: false,
        preservesEarnedMastery: true,
        countsAsValidFailure: false,
        contaminated: true,
        deniedHelpCount,
        assistingDeliveryRefs,
        reasonCodes: ['test_only_help_contaminated'],
      })
    }
    if (value.promptDisclosedBeforeGrant || value.caseNovelty !== 'distinct_unexposed') {
      const unknown = value.caseNovelty === 'unknown' && !value.promptDisclosedBeforeGrant
      return learnDerivedApplicationAssistanceSchema.parse({
        policyVersion: value.policyVersion,
        classification: unknown ? 'ineligible_unknown' : 'ineligible_exposed',
        assistanceState: 'unassisted',
        independentCreditEligible: false,
        guidedCreditEligible: false,
        measurementEligible: false,
        retainedPromotionEligible: false,
        preservesEarnedMastery: true,
        countsAsValidFailure: false,
        contaminated: false,
        deniedHelpCount,
        assistingDeliveryRefs: [],
        reasonCodes: [
          ...(value.promptDisclosedBeforeGrant ? ['prompt_disclosed_before_grant'] : []),
          ...(value.caseNovelty !== 'distinct_unexposed' ? [`case_novelty_${value.caseNovelty}`] : []),
        ],
      })
    }
    const isColdMeasurement = value.opportunityPurpose === 'measurement_cold'
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'test_only_unassisted',
      assistanceState: 'unassisted',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: isColdMeasurement || value.opportunityPurpose === 'measurement_delayed',
      retainedPromotionEligible: value.opportunityPurpose === 'retained_transfer' || value.opportunityPurpose === 'measurement_delayed',
      preservesEarnedMastery: isColdMeasurement,
      countsAsValidFailure: !isColdMeasurement,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs: [],
      reasonCodes: [
        'test_only_unassisted_valid',
        ...(deniedHelpCount > 0 ? ['denied_help_no_penalty'] : []),
      ],
    })
  }

  if (value.opportunityPurpose === 'guided_application') {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'assisted_guided_cap',
      assistanceState: 'assisted',
      independentCreditEligible: false,
      guidedCreditEligible: true,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: true,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: ['guided_application_cap'],
    })
  }

  // Ordinary independent_application:
  if (deliveredAssistance) {
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: 'assisted_guided_cap',
      assistanceState: 'assisted',
      independentCreditEligible: false,
      guidedCreditEligible: true,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: true,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs,
      reasonCodes: [
        ...(legacySessionAssisted ? ['legacy_session_wide_assisted'] : ['opportunity_substantive_support_delivered']),
      ],
    })
  }

  if (value.promptDisclosedBeforeGrant || value.caseNovelty !== 'distinct_unexposed') {
    const unknown = value.caseNovelty === 'unknown' && !value.promptDisclosedBeforeGrant
    return learnDerivedApplicationAssistanceSchema.parse({
      policyVersion: value.policyVersion,
      classification: unknown ? 'ineligible_unknown' : 'ineligible_exposed',
      assistanceState: 'unassisted',
      independentCreditEligible: false,
      guidedCreditEligible: !unknown,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      contaminated: false,
      deniedHelpCount,
      assistingDeliveryRefs: [],
      reasonCodes: [
        ...(value.promptDisclosedBeforeGrant ? ['prompt_disclosed_before_grant'] : []),
        ...(value.caseNovelty !== 'distinct_unexposed' ? [`case_novelty_${value.caseNovelty}`] : []),
      ],
    })
  }

  // Clean unassisted ordinary application on genuinely distinct, unexposed case B:
  // Prior teaching exposure or prior guided work on distinct case A does NOT cap B.
  return learnDerivedApplicationAssistanceSchema.parse({
    policyVersion: value.policyVersion,
    classification: 'unassisted_independent_eligible',
    assistanceState: 'unassisted',
    independentCreditEligible: true,
    guidedCreditEligible: true,
    measurementEligible: false,
    retainedPromotionEligible: false,
    preservesEarnedMastery: false,
    countsAsValidFailure: true,
    contaminated: false,
    deniedHelpCount,
    assistingDeliveryRefs: [],
    reasonCodes: [
      'clean_distinct_application',
      ...(value.priorTeachingExposureCount > 0 ? ['prior_teaching_distinct_case_linked'] : []),
      ...(value.priorOpportunityGuidedWork ? ['prior_guided_work_non_lifetime_cap'] : []),
      ...(deniedHelpCount > 0 ? ['denied_help_no_penalty'] : []),
    ],
  })
}
