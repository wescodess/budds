import {
  FSRSVersion,
  Rating,
  State,
  dateChrono,
  defineScheduler,
  schedulerDesiredRetentionMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
} from 'ts-fsrs'
import type { StepUnit } from 'ts-fsrs'
import {
  FSRS7Model,
  FSRS7_DEFAULT_WEIGHTS as LIB_FSRS7_DEFAULT_WEIGHTS,
  FSRS7_MODEL_BOUNDS,
  checkFSRS7Parameters,
} from 'ts-fsrs/models/fsrs-7'
import { sha256Hex } from './learnV2TeachingEpochContract'

export const FSRS7_POLICY_VERSION = 'learn.review-clock.fsrs7.v1' as const
export const FSRS7_PACKAGE_NAME = 'ts-fsrs' as const
export const FSRS7_PACKAGE_VERSION = '6.0.0' as const
export const FSRS7_ALGORITHM_VERSION = 'FSRS-7' as const
export const FSRS7_MODEL_NAME = 'fsrs-7' as const
export const FSRS7_WEIGHTS_LENGTH = 34 as const
export const FSRS7_MS_PER_DAY = 86_400_000 as const

export const FSRS7_GRADES = Object.freeze({
  Again: 1,
  Hard: 2,
  Good: 3,
  Easy: 4,
} as const)

export type Fsrs7Grade = (typeof FSRS7_GRADES)[keyof typeof FSRS7_GRADES]

export const FSRS7_STATES = Object.freeze({
  New: 0,
  Learning: 1,
  Review: 2,
  Relearning: 3,
} as const)

export type Fsrs7State = (typeof FSRS7_STATES)[keyof typeof FSRS7_STATES]
export type Fsrs7ScheduleStatus = 'new' | 'learning' | 'review'
export type Fsrs7EvidenceStream = 'self_rated_recall' | 'concept_assessment'
export type SelfRatedRecallQuality = 0 | 3 | 4 | 5
export type ConceptAssessmentOutcome = 'pass' | 'fail'

export type FsrsReviewClockErrorCode =
  | 'INVALID_POLICY'
  | 'POLICY_MISMATCH'
  | 'WEIGHTS_MISMATCH'
  | 'INVALID_TIMESTAMP'
  | 'NEGATIVE_ELAPSED_TIME'
  | 'OUT_OF_ORDER_EVENT'
  | 'DUPLICATE_EVENT_ID'
  | 'INVALID_EVENT_ID'
  | 'INVALID_GRADE'
  | 'INVALID_CLOCK_STATE'
  | 'INVALID_QUALITY'
  | 'INVALID_ASSESSMENT_OUTCOME'

export class FsrsReviewClockError extends Error {
  readonly code: FsrsReviewClockErrorCode

  constructor(code: FsrsReviewClockErrorCode, message: string) {
    super(message)
    this.name = 'FsrsReviewClockError'
    this.code = code
  }
}

export interface Fsrs7SchedulerConfig {
  readonly desiredRetention: 0.9
  readonly maximumInterval: 36500
  readonly enableFuzz: false
  readonly fractionalDays: true
  readonly enableShortTerm: false
  readonly learningSteps: readonly []
  readonly relearningSteps: readonly []
  readonly graduatingInterval: 1
  readonly allowModelOverride: true
}

export interface Fsrs7PolicySpec {
  readonly policyVersion: typeof FSRS7_POLICY_VERSION
  readonly packageName: typeof FSRS7_PACKAGE_NAME
  readonly packageVersion: typeof FSRS7_PACKAGE_VERSION
  readonly algorithm: typeof FSRS7_ALGORITHM_VERSION
  readonly modelName: typeof FSRS7_MODEL_NAME
  readonly weights: readonly number[]
  readonly weightsDigest: string
  readonly config: Fsrs7SchedulerConfig
  readonly policyDigest: string
}

export interface Fsrs7PolicyInput {
  readonly policyVersion?: string
  readonly packageName?: string
  readonly packageVersion?: string
  readonly algorithm?: string
  readonly modelName?: string
  readonly weights?: readonly number[]
  readonly weightsDigest?: string
  readonly policyDigest?: string
  readonly config?: {
    readonly desiredRetention?: number
    readonly maximumInterval?: number
    readonly enableFuzz?: boolean
    readonly fractionalDays?: boolean
    readonly enableShortTerm?: boolean
    readonly learningSteps?: readonly StepUnit[]
    readonly relearningSteps?: readonly StepUnit[]
    readonly graduatingInterval?: number
    readonly allowModelOverride?: boolean
  }
}

export interface InitializeReviewClockInput {
  readonly initializedAtUtcMs: number
}

export interface Fsrs7ReviewClockState {
  readonly stability: number
  readonly stabilityFast: number
  readonly difficulty: number
  readonly state: Fsrs7State
  readonly scheduleStatus: Fsrs7ScheduleStatus
  readonly lastReviewAtUtcMs: number | null
  readonly dueAtUtcMs: number
  readonly reps: number
  readonly lapses: number
  readonly scheduledDays: number
  readonly step: number
  readonly policyVersion: typeof FSRS7_POLICY_VERSION
  readonly weightsDigest: string
}

export interface Fsrs7ReviewEvent {
  readonly eventId?: string
  readonly grade: Fsrs7Grade
  readonly reviewedAtUtcMs: number
}

export interface Fsrs7ReviewLog {
  readonly grade: Fsrs7Grade
  readonly priorState: Fsrs7State
  readonly priorScheduleStatus: Fsrs7ScheduleStatus
  readonly priorStability: number
  readonly priorStabilityFast: number
  readonly priorDifficulty: number
  readonly priorScheduledDays: number
  readonly priorStep: number
  readonly priorDueAtUtcMs: number
  readonly priorLastReviewAtUtcMs: number | null
  readonly reviewedAtUtcMs: number
  readonly elapsedDays: number
  readonly nextScheduledDays: number
  readonly nextDueAtUtcMs: number
}

export interface Fsrs7AdvanceResult {
  readonly previousClock: Fsrs7ReviewClockState
  readonly nextClock: Fsrs7ReviewClockState
  readonly revlog: Fsrs7ReviewLog
  readonly policyVersion: typeof FSRS7_POLICY_VERSION
  readonly weightsDigest: string
  readonly policyDigest: string
}

export interface Fsrs7ReplayResult {
  readonly initialClock: Fsrs7ReviewClockState
  readonly finalClock: Fsrs7ReviewClockState
  readonly revlogs: readonly Fsrs7ReviewLog[]
  readonly appliedCount: number
  readonly policyVersion: typeof FSRS7_POLICY_VERSION
  readonly weightsDigest: string
  readonly policyDigest: string
}

export interface Fsrs7ReviewScheduler {
  readonly policy: Fsrs7PolicySpec
  readonly initializeClock: (input: InitializeReviewClockInput) => Fsrs7ReviewClockState
  readonly advanceClock: (clock: Fsrs7ReviewClockState, event: Fsrs7ReviewEvent) => Fsrs7AdvanceResult
  readonly replayClock: (
    initialClock: Fsrs7ReviewClockState,
    events: readonly Fsrs7ReviewEvent[],
  ) => Fsrs7ReplayResult
  readonly computeRetrievabilityAt: (clock: Fsrs7ReviewClockState, asOfUtcMs: number) => number | null
}

// Frozen 34-element FSRS-7 population defaults pinned to ts-fsrs@6.0.0
// (commit b69d6ca2dca55579198c913fd55a43d6bf703b34).
export const FSRS7_DEFAULT_WEIGHTS: readonly number[] = Object.freeze([
  0.1104,
  2.2395,
  3.9221,
  11.7841,
  6.1686,
  0.6457,
  3.6807,
  1.9795,
  0,
  1.3826,
  0.7024,
  0.5999,
  0.8146,
  0.6398,
  1,
  1.3207,
  0.6707,
  3.8668,
  0.4416,
  0.0934,
  1.8631,
  0.6162,
  1.0869,
  0.1567,
  0.0801,
  0.2421,
  0.9464,
  0.1433,
  0.7145,
  0,
  0.5667,
  0.3734,
  0.5333,
  0.3048,
])

const EMPTY_STEPS: readonly [] = Object.freeze([])

export const FSRS7_DEFAULT_CONFIG: Fsrs7SchedulerConfig = Object.freeze({
  desiredRetention: 0.9,
  maximumInterval: 36500,
  enableFuzz: false,
  fractionalDays: true,
  enableShortTerm: false,
  learningSteps: EMPTY_STEPS,
  relearningSteps: EMPTY_STEPS,
  graduatingInterval: 1,
  allowModelOverride: true,
})

const MAX_DATE_EPOCH_MS = 8_640_000_000_000_000
const MAX_SAFE_UTC_EPOCH_MS = MAX_DATE_EPOCH_MS - FSRS7_DEFAULT_CONFIG.maximumInterval * FSRS7_MS_PER_DAY
const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/

function canonicalJson(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new FsrsReviewClockError('INVALID_POLICY', 'Canonical JSON cannot serialize non-finite numbers')
    }
    return JSON.stringify(value === 0 ? 0 : value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function assertPinnedLibraryConstants(): void {
  if (FSRSVersion !== `v${FSRS7_PACKAGE_VERSION}`) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Expected ts-fsrs v${FSRS7_PACKAGE_VERSION}, found ${FSRSVersion}`,
    )
  }
  if (FSRS7Model.name !== FSRS7_MODEL_NAME) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Expected FSRS7Model name "${FSRS7_MODEL_NAME}", found "${FSRS7Model.name}"`,
    )
  }
  if (
    !Array.isArray(LIB_FSRS7_DEFAULT_WEIGHTS)
    || LIB_FSRS7_DEFAULT_WEIGHTS.length !== FSRS7_WEIGHTS_LENGTH
    || !FSRS7_DEFAULT_WEIGHTS.every((value, index) => Object.is(LIB_FSRS7_DEFAULT_WEIGHTS[index], value))
  ) {
    throw new FsrsReviewClockError(
      'WEIGHTS_MISMATCH',
      'Installed ts-fsrs FSRS7_DEFAULT_WEIGHTS drifted from pinned learn.review-clock.fsrs7.v1 weights',
    )
  }
  checkFSRS7Parameters(FSRS7_DEFAULT_WEIGHTS)
}

assertPinnedLibraryConstants()

export function validateFsrs7Weights(weights: readonly number[]): readonly number[] {
  if (!Array.isArray(weights) || weights.length !== FSRS7_WEIGHTS_LENGTH) {
    throw new FsrsReviewClockError(
      'INVALID_POLICY',
      `FSRS-7 requires exactly ${FSRS7_WEIGHTS_LENGTH} weights`,
    )
  }
  for (let index = 0; index < weights.length; index++) {
    const value = weights[index]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new FsrsReviewClockError(
        'INVALID_POLICY',
        `FSRS-7 weight at index ${index} must be a finite number`,
      )
    }
  }
  try {
    checkFSRS7Parameters(weights)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new FsrsReviewClockError('INVALID_POLICY', `Invalid FSRS-7 weights: ${detail}`)
  }
  return Object.freeze(weights.map(value => (value === 0 ? 0 : value)))
}

export function computeFsrs7WeightsDigest(weights: readonly number[]): string {
  const validated = validateFsrs7Weights(weights)
  return `sha256:${sha256Hex(canonicalJson(validated))}`
}

export const FSRS7_DEFAULT_WEIGHTS_DIGEST = computeFsrs7WeightsDigest(FSRS7_DEFAULT_WEIGHTS)

function buildPolicyDigestPayload(
  policy: Omit<Fsrs7PolicySpec, 'policyDigest'>,
): Record<string, unknown> {
  return {
    policyVersion: policy.policyVersion,
    packageName: policy.packageName,
    packageVersion: policy.packageVersion,
    algorithm: policy.algorithm,
    modelName: policy.modelName,
    weightsDigest: policy.weightsDigest,
    weights: policy.weights,
    config: policy.config,
  }
}

export function computeFsrs7PolicyDigest(
  policy: Omit<Fsrs7PolicySpec, 'policyDigest'>,
): string {
  return `sha256:${sha256Hex(canonicalJson(buildPolicyDigestPayload(policy)))}`
}

export const FSRS7_POLICY_DIGEST = computeFsrs7PolicyDigest({
  policyVersion: FSRS7_POLICY_VERSION,
  packageName: FSRS7_PACKAGE_NAME,
  packageVersion: FSRS7_PACKAGE_VERSION,
  algorithm: FSRS7_ALGORITHM_VERSION,
  modelName: FSRS7_MODEL_NAME,
  weights: FSRS7_DEFAULT_WEIGHTS,
  weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
  config: FSRS7_DEFAULT_CONFIG,
})

export const FSRS7_DEFAULT_POLICY: Fsrs7PolicySpec = Object.freeze({
  policyVersion: FSRS7_POLICY_VERSION,
  packageName: FSRS7_PACKAGE_NAME,
  packageVersion: FSRS7_PACKAGE_VERSION,
  algorithm: FSRS7_ALGORITHM_VERSION,
  modelName: FSRS7_MODEL_NAME,
  weights: FSRS7_DEFAULT_WEIGHTS,
  weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
  config: FSRS7_DEFAULT_CONFIG,
  policyDigest: FSRS7_POLICY_DIGEST,
})

// Synchronous FSRS-7 scheduler definition with explicit model and standard
// retention, statistics, scheduled-days, learning-step, maximum-interval, and
// monotonic-interval policies. Fuzzing middleware is intentionally omitted
// because enableFuzz is pinned to false and fuzzing generates random cardIds.
const FSRS7_SCHEDULER_DEFINITION = defineScheduler({
  model: FSRS7Model,
  chrono: dateChrono,
}).use(
  schedulerDesiredRetentionMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
)

type LibraryFsrs7Scheduler = ReturnType<typeof FSRS7_SCHEDULER_DEFINITION.create>
type LibraryFsrs7Card = ReturnType<LibraryFsrs7Scheduler['newCard']>

function createLibraryScheduler(policy: Fsrs7PolicySpec): LibraryFsrs7Scheduler {
  return FSRS7_SCHEDULER_DEFINITION.create({
    config: {
      weights: [...policy.weights],
      fractionalDays: policy.config.fractionalDays,
      desiredRetention: policy.config.desiredRetention,
      clearStatsOnForget: true,
      learningSteps: [...policy.config.learningSteps],
      relearningSteps: [...policy.config.relearningSteps],
      enableShortTerm: policy.config.enableShortTerm,
      graduatingInterval: policy.config.graduatingInterval,
      allowModelOverride: policy.config.allowModelOverride,
      maximumInterval: policy.config.maximumInterval,
    },
  })
}

function isPlainRecordObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveFsrs7Policy(policy?: Fsrs7PolicyInput): Fsrs7PolicySpec {
  if (policy === undefined) {
    return FSRS7_DEFAULT_POLICY
  }
  if (!isPlainRecordObject(policy)) {
    throw new FsrsReviewClockError('INVALID_POLICY', 'FSRS-7 policy must be an object when provided')
  }

  if (policy.policyVersion !== undefined && policy.policyVersion !== FSRS7_POLICY_VERSION) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Unsupported FSRS policy version "${policy.policyVersion}"; expected "${FSRS7_POLICY_VERSION}"`,
    )
  }
  if (policy.packageName !== undefined && policy.packageName !== FSRS7_PACKAGE_NAME) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Unsupported FSRS package "${policy.packageName}"; expected "${FSRS7_PACKAGE_NAME}"`,
    )
  }
  if (policy.packageVersion !== undefined && policy.packageVersion !== FSRS7_PACKAGE_VERSION) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Unsupported ts-fsrs package version "${policy.packageVersion}"; expected "${FSRS7_PACKAGE_VERSION}"`,
    )
  }
  if (policy.algorithm !== undefined && policy.algorithm !== FSRS7_ALGORITHM_VERSION) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Unsupported FSRS algorithm "${policy.algorithm}"; expected "${FSRS7_ALGORITHM_VERSION}"`,
    )
  }
  if (policy.modelName !== undefined && policy.modelName !== FSRS7_MODEL_NAME) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Unsupported FSRS model "${policy.modelName}"; expected "${FSRS7_MODEL_NAME}"`,
    )
  }

  const validatedWeights = policy.weights !== undefined
    ? validateFsrs7Weights(policy.weights)
    : FSRS7_DEFAULT_WEIGHTS
  const computedWeightsDigest = computeFsrs7WeightsDigest(validatedWeights)

  if (policy.weightsDigest !== undefined) {
    if (!SHA256_DIGEST_PATTERN.test(policy.weightsDigest)) {
      throw new FsrsReviewClockError(
        'WEIGHTS_MISMATCH',
        `Invalid weightsDigest format "${policy.weightsDigest}"`,
      )
    }
    if (policy.weightsDigest !== computedWeightsDigest) {
      throw new FsrsReviewClockError(
        'WEIGHTS_MISMATCH',
        `Weights digest mismatch: expected ${policy.weightsDigest}, computed ${computedWeightsDigest}`,
      )
    }
  }

  if (computedWeightsDigest !== FSRS7_DEFAULT_WEIGHTS_DIGEST) {
    throw new FsrsReviewClockError(
      'WEIGHTS_MISMATCH',
      `Policy "${FSRS7_POLICY_VERSION}" requires pinned default FSRS-7 weights digest ${FSRS7_DEFAULT_WEIGHTS_DIGEST}, received ${computedWeightsDigest}`,
    )
  }

  if (policy.config !== undefined) {
    if (!isPlainRecordObject(policy.config)) {
      throw new FsrsReviewClockError('INVALID_POLICY', 'FSRS-7 policy config must be an object')
    }
    const cfg = policy.config
    if (cfg.desiredRetention !== undefined && cfg.desiredRetention !== FSRS7_DEFAULT_CONFIG.desiredRetention) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires desiredRetention=${FSRS7_DEFAULT_CONFIG.desiredRetention}`,
      )
    }
    if (cfg.maximumInterval !== undefined && cfg.maximumInterval !== FSRS7_DEFAULT_CONFIG.maximumInterval) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires maximumInterval=${FSRS7_DEFAULT_CONFIG.maximumInterval}`,
      )
    }
    if (cfg.enableFuzz !== undefined && cfg.enableFuzz !== FSRS7_DEFAULT_CONFIG.enableFuzz) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires enableFuzz=false`,
      )
    }
    if (cfg.fractionalDays !== undefined && cfg.fractionalDays !== FSRS7_DEFAULT_CONFIG.fractionalDays) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires fractionalDays=true`,
      )
    }
    if (cfg.enableShortTerm !== undefined && cfg.enableShortTerm !== FSRS7_DEFAULT_CONFIG.enableShortTerm) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires enableShortTerm=false`,
      )
    }
    if (cfg.learningSteps !== undefined && (!Array.isArray(cfg.learningSteps) || cfg.learningSteps.length !== 0)) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires empty learningSteps`,
      )
    }
    if (cfg.relearningSteps !== undefined && (!Array.isArray(cfg.relearningSteps) || cfg.relearningSteps.length !== 0)) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires empty relearningSteps`,
      )
    }
    if (cfg.graduatingInterval !== undefined && cfg.graduatingInterval !== FSRS7_DEFAULT_CONFIG.graduatingInterval) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires graduatingInterval=${FSRS7_DEFAULT_CONFIG.graduatingInterval}`,
      )
    }
    if (cfg.allowModelOverride !== undefined && cfg.allowModelOverride !== FSRS7_DEFAULT_CONFIG.allowModelOverride) {
      throw new FsrsReviewClockError(
        'POLICY_MISMATCH',
        `Policy "${FSRS7_POLICY_VERSION}" requires allowModelOverride=true`,
      )
    }
  }

  if (policy.policyDigest !== undefined && policy.policyDigest !== FSRS7_POLICY_DIGEST) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Policy digest mismatch: expected ${FSRS7_POLICY_DIGEST}, received ${policy.policyDigest}`,
    )
  }

  return FSRS7_DEFAULT_POLICY
}

function assertValidUtcEpochMs(
  value: number,
  label: string,
  maxUtcEpochMs: number = MAX_SAFE_UTC_EPOCH_MS,
): number {
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
    || !Number.isSafeInteger(value)
    || value <= 0
    || value > maxUtcEpochMs
  ) {
    throw new FsrsReviewClockError(
      'INVALID_TIMESTAMP',
      `${label} must be a finite positive UTC epoch millisecond integer within valid Date bounds`,
    )
  }
  return value
}

function assertValidGrade(grade: number): Fsrs7Grade {
  if (
    grade !== Rating.Again
    && grade !== Rating.Hard
    && grade !== Rating.Good
    && grade !== Rating.Easy
  ) {
    throw new FsrsReviewClockError(
      'INVALID_GRADE',
      `Expected FSRS grade 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy); received ${String(grade)}`,
    )
  }
  return grade
}

function isFsrs7State(value: number): value is Fsrs7State {
  return (
    value === State.New
    || value === State.Learning
    || value === State.Review
    || value === State.Relearning
  )
}

function isFsrs7ScheduleStatus(value: string): value is Fsrs7ScheduleStatus {
  return value === 'new' || value === 'learning' || value === 'review'
}

function assertNonNegativeSafeInteger(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      `${label} must be a non-negative safe integer`,
    )
  }
  return value === 0 ? 0 : value
}

function validateClockState(
  clock: Fsrs7ReviewClockState,
  policy: Fsrs7PolicySpec,
): Fsrs7ReviewClockState {
  if (!isPlainRecordObject(clock)) {
    throw new FsrsReviewClockError('INVALID_CLOCK_STATE', 'Review clock state must be an object')
  }
  if (clock.policyVersion !== policy.policyVersion) {
    throw new FsrsReviewClockError(
      'POLICY_MISMATCH',
      `Clock policyVersion "${clock.policyVersion}" does not match scheduler policy "${policy.policyVersion}"`,
    )
  }
  if (clock.weightsDigest !== policy.weightsDigest) {
    throw new FsrsReviewClockError(
      'WEIGHTS_MISMATCH',
      `Clock weightsDigest "${clock.weightsDigest}" does not match scheduler weightsDigest "${policy.weightsDigest}"`,
    )
  }
  if (!isFsrs7State(clock.state)) {
    throw new FsrsReviewClockError('INVALID_CLOCK_STATE', `Invalid FSRS-7 state: ${String(clock.state)}`)
  }
  if (!isFsrs7ScheduleStatus(clock.scheduleStatus)) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      `Invalid FSRS-7 scheduleStatus: ${String(clock.scheduleStatus)}`,
    )
  }

  const dueAtUtcMs = assertValidUtcEpochMs(clock.dueAtUtcMs, 'dueAtUtcMs', MAX_DATE_EPOCH_MS)
  const reps = assertNonNegativeSafeInteger(clock.reps, 'reps')
  const lapses = assertNonNegativeSafeInteger(clock.lapses, 'lapses')
  const step = assertNonNegativeSafeInteger(clock.step, 'step')

  if (lapses > reps) {
    throw new FsrsReviewClockError('INVALID_CLOCK_STATE', 'lapses cannot exceed reps')
  }
  if (
    typeof clock.scheduledDays !== 'number'
    || !Number.isFinite(clock.scheduledDays)
    || clock.scheduledDays < 0
    || clock.scheduledDays > policy.config.maximumInterval
  ) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      `scheduledDays must be a finite number in [0, ${policy.config.maximumInterval}]`,
    )
  }

  if (
    typeof clock.stability !== 'number'
    || !Number.isFinite(clock.stability)
    || typeof clock.stabilityFast !== 'number'
    || !Number.isFinite(clock.stabilityFast)
    || typeof clock.difficulty !== 'number'
    || !Number.isFinite(clock.difficulty)
  ) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      'FSRS-7 memory fields (stability, stabilityFast, difficulty) must be finite numbers',
    )
  }

  if (clock.lastReviewAtUtcMs === null) {
    if (
      clock.state !== State.New
      || clock.scheduleStatus !== 'new'
      || reps !== 0
      || lapses !== 0
      || clock.scheduledDays !== 0
      || step !== 0
      || clock.stability !== 0
      || clock.stabilityFast !== 0
      || clock.difficulty !== 0
    ) {
      throw new FsrsReviewClockError(
        'INVALID_CLOCK_STATE',
        'Unreviewed clock (lastReviewAtUtcMs === null) must have New state, zero reps/lapses/scheduledDays/step, and zero memory fields',
      )
    }
    return Object.freeze({
      stability: 0,
      stabilityFast: 0,
      difficulty: 0,
      state: FSRS7_STATES.New,
      scheduleStatus: 'new',
      lastReviewAtUtcMs: null,
      dueAtUtcMs,
      reps: 0,
      lapses: 0,
      scheduledDays: 0,
      step: 0,
      policyVersion: policy.policyVersion,
      weightsDigest: policy.weightsDigest,
    })
  }

  const lastReviewAtUtcMs = assertValidUtcEpochMs(clock.lastReviewAtUtcMs, 'lastReviewAtUtcMs')
  if (clock.state === State.New || clock.scheduleStatus === 'new' || reps === 0) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      'Reviewed clock cannot have New state, scheduleStatus "new", or reps === 0',
    )
  }
  const expectedScheduleStatus: Fsrs7ScheduleStatus = clock.state === State.Review ? 'review' : 'learning'
  if (clock.scheduleStatus !== expectedScheduleStatus) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      `Reviewed clock state ${clock.state} requires scheduleStatus "${expectedScheduleStatus}", received "${clock.scheduleStatus}"`,
    )
  }
  if (dueAtUtcMs < lastReviewAtUtcMs) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      'Reviewed clock dueAtUtcMs cannot precede lastReviewAtUtcMs',
    )
  }
  if (
    clock.stability < FSRS7_MODEL_BOUNDS.sMin
    || clock.stability > FSRS7_MODEL_BOUNDS.sMax
    || clock.stabilityFast < FSRS7_MODEL_BOUNDS.stabilityFastMin
    || clock.stabilityFast > FSRS7_MODEL_BOUNDS.stabilityFastMax
    || clock.difficulty < FSRS7_MODEL_BOUNDS.dMin
    || clock.difficulty > FSRS7_MODEL_BOUNDS.dMax
  ) {
    throw new FsrsReviewClockError(
      'INVALID_CLOCK_STATE',
      'Reviewed clock FSRS-7 memory fields are outside model bounds',
    )
  }

  return Object.freeze({
    stability: clock.stability,
    stabilityFast: clock.stabilityFast,
    difficulty: clock.difficulty,
    state: clock.state,
    scheduleStatus: clock.scheduleStatus,
    lastReviewAtUtcMs,
    dueAtUtcMs,
    reps,
    lapses,
    scheduledDays: clock.scheduledDays === 0 ? 0 : clock.scheduledDays,
    step,
    policyVersion: policy.policyVersion,
    weightsDigest: policy.weightsDigest,
  })
}

function toLibraryCard(clock: Fsrs7ReviewClockState): LibraryFsrs7Card {
  return {
    stability: clock.stability,
    stabilityFast: clock.stabilityFast,
    difficulty: clock.difficulty,
    state: clock.state,
    scheduleStatus: clock.scheduleStatus,
    dueAt: new Date(clock.dueAtUtcMs),
    lastReviewAt: clock.lastReviewAtUtcMs === null ? null : new Date(clock.lastReviewAtUtcMs),
    reps: clock.reps,
    lapses: clock.lapses,
    scheduledDays: clock.scheduledDays,
    learningStep: clock.step,
  }
}

function fromLibraryCard(
  card: LibraryFsrs7Card,
  policy: Fsrs7PolicySpec,
): Fsrs7ReviewClockState {
  const dueAtUtcMs = assertValidUtcEpochMs(card.dueAt.getTime(), 'next dueAtUtcMs', MAX_DATE_EPOCH_MS)
  const lastReviewAtUtcMs = card.lastReviewAt === null
    ? null
    : assertValidUtcEpochMs(card.lastReviewAt.getTime(), 'next lastReviewAtUtcMs')

  if (!isFsrs7State(card.state) || !isFsrs7ScheduleStatus(card.scheduleStatus)) {
    throw new FsrsReviewClockError('INVALID_CLOCK_STATE', 'Scheduler returned an unsupported state or scheduleStatus')
  }

  // Deliberately omit retrievability: retrievability is computed on demand only.
  return validateClockState({
    stability: card.stability,
    stabilityFast: card.stabilityFast,
    difficulty: card.difficulty,
    state: card.state,
    scheduleStatus: card.scheduleStatus,
    lastReviewAtUtcMs,
    dueAtUtcMs,
    reps: card.reps,
    lapses: card.lapses,
    scheduledDays: card.scheduledDays,
    step: card.learningStep,
    policyVersion: policy.policyVersion,
    weightsDigest: policy.weightsDigest,
  }, policy)
}

function buildReviewScheduler(policy: Fsrs7PolicySpec): Fsrs7ReviewScheduler {
  const libScheduler = createLibraryScheduler(policy)

  const initializeClock = (input: InitializeReviewClockInput): Fsrs7ReviewClockState => {
    if (!isPlainRecordObject(input)) {
      throw new FsrsReviewClockError('INVALID_TIMESTAMP', 'initializeReviewClock input must be an object')
    }
    const initializedAtUtcMs = assertValidUtcEpochMs(input.initializedAtUtcMs, 'initializedAtUtcMs')
    const card = libScheduler.newCard({ now: new Date(initializedAtUtcMs) })
    return fromLibraryCard(card, policy)
  }

  const advanceClock = (
    clock: Fsrs7ReviewClockState,
    event: Fsrs7ReviewEvent,
  ): Fsrs7AdvanceResult => {
    const previousClock = validateClockState(clock, policy)
    if (!isPlainRecordObject(event)) {
      throw new FsrsReviewClockError('INVALID_GRADE', 'Review event must be an object')
    }
    if (event.eventId !== undefined) {
      if (typeof event.eventId !== 'string' || event.eventId.trim().length === 0) {
        throw new FsrsReviewClockError('INVALID_EVENT_ID', 'eventId must be a non-empty string when provided')
      }
    }
    const grade = assertValidGrade(event.grade)
    const reviewedAtUtcMs = assertValidUtcEpochMs(event.reviewedAtUtcMs, 'reviewedAtUtcMs')

    if (previousClock.lastReviewAtUtcMs !== null && reviewedAtUtcMs < previousClock.lastReviewAtUtcMs) {
      throw new FsrsReviewClockError(
        'NEGATIVE_ELAPSED_TIME',
        `Review timestamp ${reviewedAtUtcMs} precedes previous review timestamp ${previousClock.lastReviewAtUtcMs}`,
      )
    }

    const elapsedDays = previousClock.lastReviewAtUtcMs === null
      ? 0
      : (reviewedAtUtcMs - previousClock.lastReviewAtUtcMs) / FSRS7_MS_PER_DAY

    const { card, revlog } = libScheduler.review({
      card: toLibraryCard(previousClock),
      now: new Date(reviewedAtUtcMs),
      grade,
    })

    const nextClock = fromLibraryCard(card, policy)

    const serializedRevlog: Fsrs7ReviewLog = Object.freeze({
      grade,
      priorState: previousClock.state,
      priorScheduleStatus: previousClock.scheduleStatus,
      priorStability: revlog.stability,
      priorStabilityFast: revlog.stabilityFast,
      priorDifficulty: revlog.difficulty,
      priorScheduledDays: revlog.scheduledDays,
      priorStep: revlog.learningStep,
      priorDueAtUtcMs: assertValidUtcEpochMs(revlog.dueAt.getTime(), 'revlog priorDueAtUtcMs', MAX_DATE_EPOCH_MS),
      priorLastReviewAtUtcMs: revlog.lastReviewAt === null
        ? null
        : assertValidUtcEpochMs(revlog.lastReviewAt.getTime(), 'revlog priorLastReviewAtUtcMs'),
      reviewedAtUtcMs: assertValidUtcEpochMs(revlog.reviewTime.getTime(), 'revlog reviewedAtUtcMs'),
      elapsedDays,
      nextScheduledDays: nextClock.scheduledDays,
      nextDueAtUtcMs: nextClock.dueAtUtcMs,
    })

    return Object.freeze({
      previousClock,
      nextClock,
      revlog: serializedRevlog,
      policyVersion: policy.policyVersion,
      weightsDigest: policy.weightsDigest,
      policyDigest: policy.policyDigest,
    })
  }

  const replayClock = (
    initialClock: Fsrs7ReviewClockState,
    events: readonly Fsrs7ReviewEvent[],
  ): Fsrs7ReplayResult => {
    const validatedInitialClock = validateClockState(initialClock, policy)
    if (!Array.isArray(events)) {
      throw new FsrsReviewClockError('OUT_OF_ORDER_EVENT', 'Replay events must be an array')
    }

    const seenEventIds = new Set<string>()
    let currentClock = validatedInitialClock
    let previousReviewedAtUtcMs = validatedInitialClock.lastReviewAtUtcMs
    const revlogs: Fsrs7ReviewLog[] = []

    for (let index = 0; index < events.length; index++) {
      const event = events[index]
      if (!event || !isPlainRecordObject(event)) {
        throw new FsrsReviewClockError('INVALID_GRADE', `Replay event at index ${index} must be an object`)
      }
      if (event.eventId !== undefined) {
        if (typeof event.eventId !== 'string' || event.eventId.trim().length === 0) {
          throw new FsrsReviewClockError(
            'INVALID_EVENT_ID',
            `Replay event at index ${index} has an invalid eventId`,
          )
        }
        if (seenEventIds.has(event.eventId)) {
          throw new FsrsReviewClockError(
            'DUPLICATE_EVENT_ID',
            `Duplicate replay eventId "${event.eventId}" at index ${index}`,
          )
        }
        seenEventIds.add(event.eventId)
      }

      const reviewedAtUtcMs = assertValidUtcEpochMs(
        event.reviewedAtUtcMs,
        `events[${index}].reviewedAtUtcMs`,
      )
      if (previousReviewedAtUtcMs !== null && reviewedAtUtcMs < previousReviewedAtUtcMs) {
        throw new FsrsReviewClockError(
          'OUT_OF_ORDER_EVENT',
          `Out-of-order replay event at index ${index}: ${reviewedAtUtcMs} < ${previousReviewedAtUtcMs}`,
        )
      }

      const stepResult = advanceClock(currentClock, event)
      currentClock = stepResult.nextClock
      previousReviewedAtUtcMs = reviewedAtUtcMs
      revlogs.push(stepResult.revlog)
    }

    return Object.freeze({
      initialClock: validatedInitialClock,
      finalClock: currentClock,
      revlogs: Object.freeze(revlogs),
      appliedCount: revlogs.length,
      policyVersion: policy.policyVersion,
      weightsDigest: policy.weightsDigest,
      policyDigest: policy.policyDigest,
    })
  }

  const computeRetrievabilityAt = (
    clock: Fsrs7ReviewClockState,
    asOfUtcMs: number,
  ): number | null => {
    const validatedClock = validateClockState(clock, policy)
    const validatedAsOfUtcMs = assertValidUtcEpochMs(asOfUtcMs, 'asOfUtcMs', MAX_DATE_EPOCH_MS)

    if (validatedClock.lastReviewAtUtcMs === null) {
      return null
    }
    if (validatedAsOfUtcMs < validatedClock.lastReviewAtUtcMs) {
      throw new FsrsReviewClockError(
        'NEGATIVE_ELAPSED_TIME',
        `asOfUtcMs ${validatedAsOfUtcMs} precedes lastReviewAtUtcMs ${validatedClock.lastReviewAtUtcMs}`,
      )
    }

    const elapsedDays = (validatedAsOfUtcMs - validatedClock.lastReviewAtUtcMs) / FSRS7_MS_PER_DAY
    const retrievability = libScheduler.model.forgettingCurve(
      {
        stability: validatedClock.stability,
        stabilityFast: validatedClock.stabilityFast,
        difficulty: validatedClock.difficulty,
      },
      elapsedDays,
    )
    if (!Number.isFinite(retrievability) || retrievability <= 0 || retrievability > 1) {
      throw new FsrsReviewClockError(
        'INVALID_CLOCK_STATE',
        `Computed non-finite or out-of-range retrievability: ${String(retrievability)}`,
      )
    }
    return retrievability
  }

  return Object.freeze({
    policy,
    initializeClock,
    advanceClock,
    replayClock,
    computeRetrievabilityAt,
  })
}

const DEFAULT_REVIEW_SCHEDULER = buildReviewScheduler(FSRS7_DEFAULT_POLICY)

export function createReviewScheduler(policy?: Fsrs7PolicyInput): Fsrs7ReviewScheduler {
  resolveFsrs7Policy(policy)
  return DEFAULT_REVIEW_SCHEDULER
}

export function initializeReviewClock(
  input: InitializeReviewClockInput,
  policy?: Fsrs7PolicyInput,
): Fsrs7ReviewClockState {
  return createReviewScheduler(policy).initializeClock(input)
}

export function advanceReviewClock(
  clock: Fsrs7ReviewClockState,
  event: Fsrs7ReviewEvent,
  policy?: Fsrs7PolicyInput,
): Fsrs7AdvanceResult {
  return createReviewScheduler(policy).advanceClock(clock, event)
}

export function replayReviewClock(
  initialClock: Fsrs7ReviewClockState,
  events: readonly Fsrs7ReviewEvent[],
  policy?: Fsrs7PolicyInput,
): Fsrs7ReplayResult {
  return createReviewScheduler(policy).replayClock(initialClock, events)
}

export function computeRetrievabilityAt(
  clock: Fsrs7ReviewClockState,
  asOfUtcMs: number,
  policy?: Fsrs7PolicyInput,
): number | null {
  return createReviewScheduler(policy).computeRetrievabilityAt(clock, asOfUtcMs)
}

export function mapSelfRatedRecallQuality(quality: number): Fsrs7Grade {
  switch (quality) {
    case 0:
      return FSRS7_GRADES.Again
    case 3:
      return FSRS7_GRADES.Hard
    case 4:
      return FSRS7_GRADES.Good
    case 5:
      return FSRS7_GRADES.Easy
    default:
      throw new FsrsReviewClockError(
        'INVALID_QUALITY',
        `Unsupported self-rated recall quality "${String(quality)}"; expected 0, 3, 4, or 5`,
      )
  }
}

export function mapConceptAssessmentOutcome(outcome: string): Fsrs7Grade {
  switch (outcome) {
    case 'pass':
      return FSRS7_GRADES.Good
    case 'fail':
      return FSRS7_GRADES.Again
    default:
      throw new FsrsReviewClockError(
        'INVALID_ASSESSMENT_OUTCOME',
        `Unsupported concept assessment outcome "${String(outcome)}"; expected "pass" or "fail"`,
      )
  }
}
