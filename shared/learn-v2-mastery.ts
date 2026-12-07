import { v, type Infer } from 'convex/values'
import { z } from 'zod'

export const LEARN_V2_MASTERY_SCORER_VERSION = 'learn-v2.mastery-scorer.v1'
export const LEARN_V2_MASTERY_THRESHOLD = 80
export const LEARN_V2_MASTERY_TRANSITION_VERSION = 'learn-v2.mastery-transition.v1'
export const LEARN_V2_MASTERY_TRANSITION_V2_VERSION = 'learn-v2.mastery-transition.v2' as const
export const LEARN_V2_REMEDIAL_CAUSE_VERSION = 'learn-v2.remedial-cause.v1' as const
export const LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION = 'learn-v2.prior-instruction-pin.v1' as const

export const masteryStateValidator = v.union(v.literal('unseen'), v.literal('learning'), v.literal('guided'), v.literal('independent'), v.literal('retained'), v.literal('needs_review'), v.literal('blocked'), v.literal('provisionally_known'))
export const masteryTransitionReasonValidator = v.union(v.literal('calibration_provisional'), v.literal('calibration_learning'), v.literal('calibration_mastery_preserved'), v.literal('assisted_pass_guided'), v.literal('assisted_mastery_preserved'), v.literal('unassisted_pass_independent'), v.literal('eligible_delayed_pass_retained'), v.literal('failed_check_needs_review'), v.literal('eligible_delayed_failure_needs_review'), v.literal('retained_mastery_preserved'))
export const masteryTransitionVersionValidator = v.union(
  v.literal(LEARN_V2_MASTERY_TRANSITION_VERSION),
  v.literal(LEARN_V2_MASTERY_TRANSITION_V2_VERSION),
)
export const masteryTransitionReasonV2Validator = v.union(
  v.literal('calibration_provisional'),
  v.literal('calibration_learning'),
  v.literal('calibration_mastery_preserved'),
  v.literal('assisted_pass_guided'),
  v.literal('assisted_mastery_preserved'),
  v.literal('unassisted_pass_independent'),
  v.literal('eligible_delayed_pass_retained'),
  v.literal('failed_check_needs_review'),
  v.literal('eligible_delayed_failure_needs_review'),
  v.literal('retained_mastery_preserved'),
  v.literal('unassisted_failure_needs_review'),
  v.literal('assisted_failure_needs_review'),
)
export const masteryEventV2Validator = v.union(
  v.literal('calibration_pass'),
  v.literal('calibration_nonqualifying'),
  v.literal('guided_pass'),
  v.literal('guided_fail'),
  v.literal('assisted_pass'),
  v.literal('assisted_application_fail'),
  v.literal('independent_pass'),
  v.literal('unassisted_application_fail'),
  v.literal('delayed_assisted'),
  v.literal('delayed_pass'),
  v.literal('delayed_fail'),
)
export const readinessAttemptActionValidator = v.union(
  v.literal('establish'),
  v.literal('preserve'),
  v.literal('clear'),
)
export const masteryTransitionV2RecordValidator = v.object({
  version: v.literal(LEARN_V2_MASTERY_TRANSITION_V2_VERSION),
  event: masteryEventV2Validator,
  reason: masteryTransitionReasonV2Validator,
  readinessAttemptAction: readinessAttemptActionValidator,
  revokesReadiness: v.boolean(),
})
export const masteryRemedialCauseKindValidator = v.union(
  v.literal('unassisted_application_failure'),
  v.literal('eligible_delayed_failure'),
  v.literal('assisted_application_failure'),
  v.literal('guided_application_failure'),
  v.literal('calibration_nonqualifying'),
)
export const masteryRemedialCauseValidator = v.object({
  version: v.literal(LEARN_V2_REMEDIAL_CAUSE_VERSION),
  kind: masteryRemedialCauseKindValidator,
  attemptId: v.optional(v.id('masteryAttempts')),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  submissionId: v.optional(v.id('learnResponses')),
  scorePercent: v.number(),
  assisted: v.boolean(),
  failedCriterionKeys: v.array(v.string()),
  misconceptionTags: v.optional(v.array(v.string())),
  recordedAt: v.number(),
})
export const masteryPriorInstructionPinValidator = v.object({
  version: v.literal(LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION),
  studySessionId: v.id('studySessions'),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  teachingCaseRefs: v.optional(v.array(v.string())),
  applicationCaseRef: v.optional(v.string()),
  pinnedAt: v.number(),
})
export type MasteryState = Infer<typeof masteryStateValidator>
export type MasteryTransitionVersion = Infer<typeof masteryTransitionVersionValidator>
export type MasteryTransitionReason = Infer<typeof masteryTransitionReasonValidator>
export type MasteryTransitionReasonV2 = Infer<typeof masteryTransitionReasonV2Validator>
export type MasteryTransitionV2Record = Infer<typeof masteryTransitionV2RecordValidator>
export type MasteryRemedialCauseKind = Infer<typeof masteryRemedialCauseKindValidator>
export type MasteryRemedialCause = Infer<typeof masteryRemedialCauseValidator>
export type MasteryPriorInstructionPin = Infer<typeof masteryPriorInstructionPinValidator>
export type MasteryClock = { now: () => number }
export type MasteryEvent = 'calibration_pass' | 'calibration_nonqualifying' | 'guided_pass' | 'guided_fail' | 'assisted_pass' | 'independent_pass' | 'independent_fail' | 'delayed_assisted' | 'delayed_pass' | 'delayed_fail'
export type MasteryEventV2 = Infer<typeof masteryEventV2Validator>
export type ReadinessAttemptAction = Infer<typeof readinessAttemptActionValidator>
type TransitionRule = { state: MasteryState, reason: MasteryTransitionReason, remediation: boolean }
type TransitionRuleV2 = { state: MasteryState, reason: MasteryTransitionReasonV2, remediation: boolean, readinessAttemptAction: ReadinessAttemptAction }

const lowerStateRules = {
  calibration_pass: { state: 'provisionally_known', reason: 'calibration_provisional', remediation: false },
  calibration_nonqualifying: { state: 'learning', reason: 'calibration_learning', remediation: true },
  guided_pass: { state: 'guided', reason: 'assisted_pass_guided', remediation: false },
  guided_fail: { state: 'needs_review', reason: 'failed_check_needs_review', remediation: true },
  assisted_pass: { state: 'guided', reason: 'assisted_pass_guided', remediation: false },
  independent_pass: { state: 'independent', reason: 'unassisted_pass_independent', remediation: false },
  independent_fail: { state: 'needs_review', reason: 'failed_check_needs_review', remediation: true },
  delayed_assisted: { state: 'guided', reason: 'assisted_pass_guided', remediation: false },
  delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false },
  delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true },
} as const satisfies Record<MasteryEvent, TransitionRule>

const independentRules = {
  calibration_pass: { state: 'independent', reason: 'calibration_mastery_preserved', remediation: false },
  calibration_nonqualifying: { state: 'independent', reason: 'calibration_mastery_preserved', remediation: false },
  guided_pass: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false },
  guided_fail: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false },
  assisted_pass: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false },
  independent_pass: { state: 'independent', reason: 'unassisted_pass_independent', remediation: false },
  independent_fail: { state: 'needs_review', reason: 'failed_check_needs_review', remediation: true },
  delayed_assisted: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false },
  delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false },
  delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true },
} as const satisfies Record<MasteryEvent, TransitionRule>

const retainedRules = {
  calibration_pass: { state: 'retained', reason: 'calibration_mastery_preserved', remediation: false },
  calibration_nonqualifying: { state: 'retained', reason: 'calibration_mastery_preserved', remediation: false },
  guided_pass: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false },
  guided_fail: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false },
  assisted_pass: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false },
  independent_pass: { state: 'retained', reason: 'retained_mastery_preserved', remediation: false },
  independent_fail: { state: 'retained', reason: 'retained_mastery_preserved', remediation: false },
  delayed_assisted: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false },
  delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false },
  delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true },
} as const satisfies Record<MasteryEvent, TransitionRule>

function preserveCalibration(state: MasteryState, rules: typeof lowerStateRules): Record<MasteryEvent, TransitionRule> {
  return {
    ...rules,
    calibration_pass: { state, reason: 'calibration_mastery_preserved', remediation: false },
    calibration_nonqualifying: { state, reason: 'calibration_mastery_preserved', remediation: false },
  }
}

const guidedRules = preserveCalibration('guided', lowerStateRules)
const needsReviewRules = preserveCalibration('needs_review', lowerStateRules)
const blockedRules = preserveCalibration('blocked', lowerStateRules)
const provisionallyKnownRules = preserveCalibration('provisionally_known', lowerStateRules)

const MASTERY_TRANSITION_TABLE = {
  unseen: lowerStateRules,
  learning: lowerStateRules,
  guided: guidedRules,
  independent: independentRules,
  retained: retainedRules,
  needs_review: needsReviewRules,
  blocked: blockedRules,
  provisionally_known: provisionallyKnownRules,
} as const satisfies Record<MasteryState, Record<MasteryEvent, TransitionRule>>

export function deriveMasteryTransition(previousState: MasteryState, event: MasteryEvent, firstIndependentLocalDate?: string) {
  const rule = MASTERY_TRANSITION_TABLE[previousState][event]
  return {
    previousState,
    ...rule,
    setFirstIndependent: event === 'independent_pass' && rule.state === 'independent' && !firstIndependentLocalDate,
    transitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION as typeof LEARN_V2_MASTERY_TRANSITION_VERSION,
  }
}

export function localDateAt(utcMs: number, timeZone: string) {
  if (!Number.isFinite(utcMs)) throw new Error('Mastery clock returned an invalid instant')
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(utcMs)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function masteryAttemptTime(timeZone: string, clock: MasteryClock = { now: () => Date.now() }) {
  const attemptedAt = clock.now()
  return { attemptedAt, localDate: localDateAt(attemptedAt, timeZone) }
}

// Calendar arithmetic intentionally uses ISO dates, rather than 24-hour
// intervals, so the seven-day rule is stable through DST transitions.
export function addCalendarDays(localDate: string, days: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !Number.isSafeInteger(days)) throw new Error('Mastery local date is invalid')
  const [year, month, day] = localDate.split('-').map(Number)
  const value = new Date(Date.UTC(year!, month! - 1, day! + days))
  const source = new Date(Date.UTC(year!, month! - 1, day!)).toISOString().slice(0, 10)
  if (source !== localDate) throw new Error('Mastery local date is invalid')
  return value.toISOString().slice(0, 10)
}

export function scoreCriteria(criteria: Array<{ key: string, weightPercent: number }>, awarded: Array<{ key: string, awarded: boolean }>) {
  const byKey = new Map(awarded.map(row => [row.key, row.awarded]))
  if (byKey.size !== awarded.length || criteria.some(row => !byKey.has(row.key)) || awarded.some(row => !criteria.some(criterion => criterion.key === row.key))) throw new Error('Criterion results do not match the pinned rubric')
  const total = criteria.reduce((sum, row) => sum + row.weightPercent, 0)
  if (total !== 100) throw new Error('Pinned rubric weights are invalid')
  return criteria.reduce((sum, row) => sum + (byKey.get(row.key) ? row.weightPercent : 0), 0)
}

export function deriveMastery(input: { scorePercent: number, assisted: boolean, kind: 'calibration' | 'guided_application' | 'independent_application' | 'retained_transfer', previousState?: MasteryState, firstIndependentLocalDate?: string, attemptLocalDate?: string }) {
  const previousState = input.previousState ?? 'unseen'
  if (input.kind === 'retained_transfer') {
    if ((previousState !== 'independent' && previousState !== 'retained') || !input.firstIndependentLocalDate || !input.attemptLocalDate || input.attemptLocalDate < addCalendarDays(input.firstIndependentLocalDate, 7)) throw new Error('Retained transfer is not eligible until seven calendar days after the first independent pass')
  }
  const passed = input.scorePercent >= LEARN_V2_MASTERY_THRESHOLD
  const event: MasteryEvent = input.kind === 'calibration'
    ? (passed && !input.assisted ? 'calibration_pass' : 'calibration_nonqualifying')
    : input.kind === 'guided_application'
      ? (passed ? 'guided_pass' : 'guided_fail')
      : input.kind === 'retained_transfer' && input.assisted
        ? 'delayed_assisted'
        : !passed
          ? (input.kind === 'retained_transfer' ? 'delayed_fail' : 'independent_fail')
          : input.assisted
            ? 'assisted_pass'
            : input.kind === 'retained_transfer' ? 'delayed_pass' : 'independent_pass'
  return deriveMasteryTransition(previousState, event, input.firstIndependentLocalDate)
}

export const LEARN_V2_MEASUREMENT_MASTERY_CONTRACT_VERSION = 'learn-v2.measurement-mastery.v1' as const
const measurementMasteryDateSchema = z.string().length(10).refine(value => {
  try { addCalendarDays(value, 0); return true }
  catch { return false }
})
export const learnMeasurementMasteryInputSchema = z.strictObject({
  kind: z.enum(['measurement_cold', 'measurement_delayed']), scorePercent: z.number().finite().min(0).max(100),
  measurementEligible: z.boolean(), masteryEligible: z.boolean(),
  previousState: z.enum(['unseen', 'learning', 'guided', 'independent', 'retained', 'needs_review', 'blocked', 'provisionally_known']),
  firstIndependentLocalDate: measurementMasteryDateSchema.optional(), attemptLocalDate: measurementMasteryDateSchema.optional(),
})

export function deriveEligibleMeasurementMastery(input: {
  kind: 'measurement_cold' | 'measurement_delayed', scorePercent: number, measurementEligible: boolean, masteryEligible: boolean,
  previousState: MasteryState, firstIndependentLocalDate?: string, attemptLocalDate?: string,
}) {
  const value = learnMeasurementMasteryInputSchema.parse(input)
  if (value.kind === 'measurement_cold' || !value.measurementEligible || !value.masteryEligible) return null
  return deriveMastery({ ...value, kind: 'retained_transfer', assisted: false })
}

function getMasteryTransitionV2Rule(previousState: MasteryState, event: MasteryEventV2): TransitionRuleV2 {
  const lowerStateV2Rules = {
    calibration_pass: { state: 'provisionally_known', reason: 'calibration_provisional', remediation: false, readinessAttemptAction: 'clear' },
    calibration_nonqualifying: { state: 'learning', reason: 'calibration_learning', remediation: true, readinessAttemptAction: 'clear' },
    guided_pass: { state: 'guided', reason: 'assisted_pass_guided', remediation: false, readinessAttemptAction: 'clear' },
    guided_fail: { state: 'needs_review', reason: 'assisted_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
    assisted_pass: { state: 'guided', reason: 'assisted_pass_guided', remediation: false, readinessAttemptAction: 'clear' },
    assisted_application_fail: { state: 'needs_review', reason: 'assisted_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
    independent_pass: { state: 'independent', reason: 'unassisted_pass_independent', remediation: false, readinessAttemptAction: 'establish' },
    unassisted_application_fail: { state: 'needs_review', reason: 'unassisted_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
    delayed_assisted: { state: 'guided', reason: 'assisted_pass_guided', remediation: false, readinessAttemptAction: 'clear' },
    delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false, readinessAttemptAction: 'establish' },
    delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
  } as const satisfies Record<MasteryEventV2, TransitionRuleV2>

  if (previousState === 'unseen' || previousState === 'learning') {
    return lowerStateV2Rules[event]
  }
  if (previousState === 'independent') {
    const independentV2Rules = {
      calibration_pass: { state: 'independent', reason: 'calibration_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      calibration_nonqualifying: { state: 'independent', reason: 'calibration_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      guided_pass: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      guided_fail: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      assisted_pass: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      assisted_application_fail: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      independent_pass: { state: 'independent', reason: 'unassisted_pass_independent', remediation: false, readinessAttemptAction: 'establish' },
      unassisted_application_fail: { state: 'needs_review', reason: 'unassisted_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
      delayed_assisted: { state: 'independent', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false, readinessAttemptAction: 'establish' },
      delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
    } as const satisfies Record<MasteryEventV2, TransitionRuleV2>
    return independentV2Rules[event]
  }
  if (previousState === 'retained') {
    const retainedV2Rules = {
      calibration_pass: { state: 'retained', reason: 'calibration_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      calibration_nonqualifying: { state: 'retained', reason: 'calibration_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      guided_pass: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      guided_fail: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      assisted_pass: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      assisted_application_fail: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      independent_pass: { state: 'retained', reason: 'retained_mastery_preserved', remediation: false, readinessAttemptAction: 'establish' },
      unassisted_application_fail: { state: 'needs_review', reason: 'unassisted_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
      delayed_assisted: { state: 'retained', reason: 'assisted_mastery_preserved', remediation: false, readinessAttemptAction: 'preserve' },
      delayed_pass: { state: 'retained', reason: 'eligible_delayed_pass_retained', remediation: false, readinessAttemptAction: 'establish' },
      delayed_fail: { state: 'needs_review', reason: 'eligible_delayed_failure_needs_review', remediation: true, readinessAttemptAction: 'clear' },
    } as const satisfies Record<MasteryEventV2, TransitionRuleV2>
    return retainedV2Rules[event]
  }
  if (event === 'calibration_pass' || event === 'calibration_nonqualifying') {
    return { state: previousState, reason: 'calibration_mastery_preserved', remediation: false, readinessAttemptAction: 'clear' }
  }
  return lowerStateV2Rules[event]
}

export const masteryTransitionVersionSchema = z.enum([
  LEARN_V2_MASTERY_TRANSITION_VERSION,
  LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
])
export const readinessAttemptActionSchema = z.enum(['establish', 'preserve', 'clear'])

export const learnMasteryRemedialCauseSchema = z.strictObject({
  version: z.literal(LEARN_V2_REMEDIAL_CAUSE_VERSION),
  kind: z.enum([
    'unassisted_application_failure',
    'eligible_delayed_failure',
    'assisted_application_failure',
    'guided_application_failure',
    'calibration_nonqualifying',
  ]),
  attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference').optional(),
  assessmentOpportunityId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference').optional(),
  submissionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference').optional(),
  scorePercent: z.number().finite().min(0).max(100),
  assisted: z.boolean(),
  failedCriterionKeys: z.array(z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,95}$/, 'Invalid key')).max(8),
  misconceptionTags: z.array(z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,95}$/, 'Invalid key')).max(8).optional(),
  recordedAt: z.number().int().min(0).max(8_640_000_000_000_000),
})

export const learnMasteryPriorInstructionPinSchema = z.strictObject({
  version: z.literal(LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION),
  studySessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference'),
  sessionContentId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference'),
  contentRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  blueprintRevisionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference'),
  objectiveId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'Invalid owned reference'),
  teachingCaseRefs: z.array(z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,95}$/, 'Invalid key')).max(8).optional(),
  applicationCaseRef: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,95}$/, 'Invalid key').optional(),
  pinnedAt: z.number().int().min(0).max(8_640_000_000_000_000),
})

export function parseLearnMasteryRemedialCause(input: unknown) {
  const parsed = learnMasteryRemedialCauseSchema.parse(input)
  if (new Set(parsed.failedCriterionKeys).size !== parsed.failedCriterionKeys.length) {
    throw new Error('Duplicate failed criterion keys')
  }
  if (parsed.misconceptionTags && new Set(parsed.misconceptionTags).size !== parsed.misconceptionTags.length) {
    throw new Error('Duplicate misconception tags')
  }
  if (parsed.kind === 'unassisted_application_failure' && parsed.assisted) {
    throw new Error('Unassisted application failure cannot be marked assisted')
  }
  return parsed
}

export function parseLearnMasteryPriorInstructionPin(input: unknown) {
  const parsed = learnMasteryPriorInstructionPinSchema.parse(input)
  if (parsed.teachingCaseRefs && new Set(parsed.teachingCaseRefs).size !== parsed.teachingCaseRefs.length) {
    throw new Error('Duplicate teaching case refs')
  }
  return parsed
}

export const masteryDerivationV2InputSchema = z.strictObject({
  scorePercent: z.number().finite().min(0).max(100),
  assisted: z.boolean(),
  kind: z.enum(['calibration', 'guided_application', 'independent_application', 'retained_transfer']),
  previousState: z.enum(['unseen', 'learning', 'guided', 'independent', 'retained', 'needs_review', 'blocked', 'provisionally_known']).optional(),
  firstIndependentLocalDate: z.string().length(10).optional(),
  attemptLocalDate: z.string().length(10).optional(),
})

export function deriveRemedialCauseKind(event: MasteryEventV2): MasteryRemedialCauseKind | null {
  switch (event) {
    case 'unassisted_application_fail':
      return 'unassisted_application_failure'
    case 'delayed_fail':
      return 'eligible_delayed_failure'
    case 'assisted_application_fail':
      return 'assisted_application_failure'
    case 'guided_fail':
      return 'guided_application_failure'
    case 'calibration_nonqualifying':
      return 'calibration_nonqualifying'
    default:
      return null
  }
}

export function deriveMasteryTransitionV2(previousState: MasteryState, event: MasteryEventV2, firstIndependentLocalDate?: string) {
  const rule = getMasteryTransitionV2Rule(previousState, event)
  const wasQualifying = previousState === 'independent' || previousState === 'retained'
  return {
    previousState,
    event,
    ...rule,
    revokesReadiness: wasQualifying && rule.readinessAttemptAction === 'clear',
    setFirstIndependent: event === 'independent_pass' && rule.state === 'independent' && !firstIndependentLocalDate,
    remedialCauseKind: rule.remediation ? deriveRemedialCauseKind(event) : null,
    transitionVersion: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
  }
}

export function deriveMasteryV2(input: z.input<typeof masteryDerivationV2InputSchema>) {
  const value = masteryDerivationV2InputSchema.parse(input)
  if (value.firstIndependentLocalDate !== undefined) addCalendarDays(value.firstIndependentLocalDate, 0)
  if (value.attemptLocalDate !== undefined) addCalendarDays(value.attemptLocalDate, 0)
  const previousState = value.previousState ?? 'unseen'
  if (value.kind === 'retained_transfer') {
    if ((previousState !== 'independent' && previousState !== 'retained') || !value.firstIndependentLocalDate || !value.attemptLocalDate || value.attemptLocalDate < addCalendarDays(value.firstIndependentLocalDate, 7)) {
      throw new Error('Retained transfer is not eligible until seven calendar days after the first independent pass')
    }
  }
  const passed = value.scorePercent >= LEARN_V2_MASTERY_THRESHOLD
  const event: MasteryEventV2 = value.kind === 'calibration'
    ? (passed && !value.assisted ? 'calibration_pass' : 'calibration_nonqualifying')
    : value.kind === 'guided_application'
      ? (passed ? 'guided_pass' : 'guided_fail')
      : value.kind === 'retained_transfer'
        ? (value.assisted ? 'delayed_assisted' : (passed ? 'delayed_pass' : 'delayed_fail'))
        : !passed
            ? (value.assisted ? 'assisted_application_fail' : 'unassisted_application_fail')
            : (value.assisted ? 'assisted_pass' : 'independent_pass')
  return deriveMasteryTransitionV2(previousState, event, value.firstIndependentLocalDate)
}
