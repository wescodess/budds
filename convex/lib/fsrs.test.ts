/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { DefaultScheduler, FSRSVersion, Rating } from 'ts-fsrs'
import {
  FSRS7Model,
  FSRS7_DEFAULT_WEIGHTS as LIB_FSRS7_DEFAULT_WEIGHTS,
  FSRS7_MODEL_BOUNDS,
  curve as fsrs7Curve,
} from 'ts-fsrs/models/fsrs-7'
import { describe, expect, it } from 'vitest'
import schema from '../schema'
import {
  FSRS7_ALGORITHM_VERSION,
  FSRS7_DEFAULT_CONFIG,
  FSRS7_DEFAULT_POLICY,
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_DEFAULT_WEIGHTS_DIGEST,
  FSRS7_GRADES,
  FSRS7_MODEL_NAME,
  FSRS7_MS_PER_DAY,
  FSRS7_PACKAGE_NAME,
  FSRS7_PACKAGE_VERSION,
  FSRS7_POLICY_DIGEST,
  FSRS7_POLICY_VERSION,
  FSRS7_STATES,
  FSRS7_WEIGHTS_LENGTH,
  FsrsReviewClockError,
  advanceReviewClock,
  computeFsrs7PolicyDigest,
  computeFsrs7WeightsDigest,
  computeRetrievabilityAt,
  createReviewScheduler,
  initializeReviewClock,
  mapConceptAssessmentOutcome,
  mapSelfRatedRecallQuality,
  replayReviewClock,
  type Fsrs7Grade,
  type Fsrs7PolicyInput,
  type Fsrs7ReviewClockState,
  type Fsrs7ReviewEvent,
  type InitializeReviewClockInput,
} from './fsrs'
import { computeSM2 } from './sm2'

const modules = import.meta.glob('../**/*.ts')

const HOUR_MS = 3_600_000
const DAY_MS = FSRS7_MS_PER_DAY
const BASE_UTC_MS = Date.UTC(2026, 5, 15, 12, 0, 0)

async function webCryptoSha256Digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(hashBuffer))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
  return `sha256:${hex}`
}

function expectClockError(fn: () => unknown, expectedCode: FsrsReviewClockError['code']): void {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(FsrsReviewClockError)
  expect((caught as FsrsReviewClockError).code).toBe(expectedCode)
}

describe('FSRS-7 pinned policy, weights, and digest validation (#475 / #780)', () => {
  it('pins ts-fsrs@6.0.0, FSRS7Model, 34 frozen default weights, and exact config', async () => {
    expect(FSRS7_POLICY_VERSION).toBe('learn.review-clock.fsrs7.v1')
    expect(FSRS7_PACKAGE_NAME).toBe('ts-fsrs')
    expect(FSRS7_PACKAGE_VERSION).toBe('6.0.0')
    expect(FSRSVersion).toBe('v6.0.0')
    expect(FSRS7_ALGORITHM_VERSION).toBe('FSRS-7')
    expect(FSRS7_MODEL_NAME).toBe('fsrs-7')
    expect(FSRS7Model.name).toBe('fsrs-7')

    expect(FSRS7_DEFAULT_WEIGHTS).toHaveLength(FSRS7_WEIGHTS_LENGTH)
    expect(FSRS7_DEFAULT_WEIGHTS).toHaveLength(34)
    expect(Object.isFrozen(FSRS7_DEFAULT_WEIGHTS)).toBe(true)
    expect(FSRS7_DEFAULT_WEIGHTS.every(Number.isFinite)).toBe(true)
    expect([...FSRS7_DEFAULT_WEIGHTS]).toStrictEqual([...LIB_FSRS7_DEFAULT_WEIGHTS])

    expect(() => {
      ;(FSRS7_DEFAULT_WEIGHTS as number[])[0] = 99
    }).toThrow(TypeError)

    expect(FSRS7_DEFAULT_CONFIG).toStrictEqual({
      desiredRetention: 0.9,
      maximumInterval: 36500,
      enableFuzz: false,
      fractionalDays: true,
      enableShortTerm: false,
      learningSteps: [],
      relearningSteps: [],
      graduatingInterval: 1,
      allowModelOverride: true,
    })

    const expectedWeightsDigest = await webCryptoSha256Digest(JSON.stringify(FSRS7_DEFAULT_WEIGHTS))
    expect(FSRS7_DEFAULT_WEIGHTS_DIGEST).toBe(expectedWeightsDigest)
    expect(FSRS7_DEFAULT_WEIGHTS_DIGEST).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(computeFsrs7WeightsDigest(FSRS7_DEFAULT_WEIGHTS)).toBe(FSRS7_DEFAULT_WEIGHTS_DIGEST)

    const recomputedPolicyDigest = computeFsrs7PolicyDigest({
      policyVersion: FSRS7_POLICY_VERSION,
      packageName: FSRS7_PACKAGE_NAME,
      packageVersion: FSRS7_PACKAGE_VERSION,
      algorithm: FSRS7_ALGORITHM_VERSION,
      modelName: FSRS7_MODEL_NAME,
      weights: FSRS7_DEFAULT_WEIGHTS,
      weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
      config: FSRS7_DEFAULT_CONFIG,
    })
    expect(FSRS7_POLICY_DIGEST).toBe(recomputedPolicyDigest)
    expect(FSRS7_DEFAULT_POLICY.policyDigest).toBe(FSRS7_POLICY_DIGEST)
    expect(FSRS7_POLICY_DIGEST).toMatch(/^sha256:[a-f0-9]{64}$/)
  })

  it('accepts matching pinned policy inputs and rejects version, weight, digest, or config mismatches', () => {
    const scheduler = createReviewScheduler(FSRS7_DEFAULT_POLICY)
    expect(scheduler.policy).toStrictEqual(FSRS7_DEFAULT_POLICY)

    expectClockError(
      () => createReviewScheduler({ policyVersion: 'learn.review-clock.fsrs6.v1' }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ packageVersion: '5.2.3' }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ algorithm: 'FSRS-6' }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ modelName: 'fsrs-6' }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ weights: FSRS7_DEFAULT_WEIGHTS.slice(0, 21) }),
      'INVALID_POLICY',
    )
    expectClockError(
      () => createReviewScheduler({ weights: [...FSRS7_DEFAULT_WEIGHTS, 0.5] }),
      'INVALID_POLICY',
    )

    const withNaN = [...FSRS7_DEFAULT_WEIGHTS]
    withNaN[5] = Number.NaN
    expectClockError(() => createReviewScheduler({ weights: withNaN }), 'INVALID_POLICY')

    const withOutOfBounds = [...FSRS7_DEFAULT_WEIGHTS]
    withOutOfBounds[0] = 999
    expectClockError(() => createReviewScheduler({ weights: withOutOfBounds }), 'INVALID_POLICY')

    const tweakedValidWeights = [...FSRS7_DEFAULT_WEIGHTS]
    tweakedValidWeights[3] = 12
    expectClockError(() => createReviewScheduler({ weights: tweakedValidWeights }), 'WEIGHTS_MISMATCH')
    expectClockError(
      () => createReviewScheduler({
        weights: tweakedValidWeights,
        weightsDigest: computeFsrs7WeightsDigest(tweakedValidWeights),
      }),
      'WEIGHTS_MISMATCH',
    )

    expectClockError(
      () => createReviewScheduler({ weightsDigest: `sha256:${'0'.repeat(64)}` }),
      'WEIGHTS_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ weightsDigest: 'not-a-digest' }),
      'WEIGHTS_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ policyDigest: `sha256:${'f'.repeat(64)}` }),
      'POLICY_MISMATCH',
    )

    expectClockError(
      () => createReviewScheduler({ config: { desiredRetention: 0.85 } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { maximumInterval: 365 } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { enableFuzz: true } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { fractionalDays: false } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { enableShortTerm: true } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { learningSteps: ['1m'] } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { relearningSteps: ['10m'] } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { graduatingInterval: 2 } }),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => createReviewScheduler({ config: { allowModelOverride: false } }),
      'POLICY_MISMATCH',
    )
  })
})

describe('FSRS-7 initialization and first-review transitions across all 4 grades', () => {
  it('initializes an unreviewed New clock with zero memory, null lastReviewAtUtcMs, and no retrievability field', () => {
    const clock = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })

    expect(clock).toStrictEqual({
      stability: 0,
      stabilityFast: 0,
      difficulty: 0,
      state: FSRS7_STATES.New,
      scheduleStatus: 'new',
      lastReviewAtUtcMs: null,
      dueAtUtcMs: BASE_UTC_MS,
      reps: 0,
      lapses: 0,
      scheduledDays: 0,
      step: 0,
      policyVersion: FSRS7_POLICY_VERSION,
      weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
    })
    expect('retrievability' in clock).toBe(false)
    expect(Object.isFrozen(clock)).toBe(true)
  })

  it('initializes all 3 FSRS-7 memory fields on first review across Again/Hard/Good/Easy without persisting retrievability', () => {
    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    const reviewedAtUtcMs = BASE_UTC_MS + 2 * HOUR_MS
    const grades: readonly Fsrs7Grade[] = [
      FSRS7_GRADES.Again,
      FSRS7_GRADES.Hard,
      FSRS7_GRADES.Good,
      FSRS7_GRADES.Easy,
    ]

    const results = grades.map(grade => advanceReviewClock(initial, { grade, reviewedAtUtcMs }))

    for (const [index, result] of results.entries()) {
      const next = result.nextClock
      expect(Number.isFinite(next.stability)).toBe(true)
      expect(Number.isFinite(next.stabilityFast)).toBe(true)
      expect(Number.isFinite(next.difficulty)).toBe(true)
      expect(next.stability).toBeGreaterThanOrEqual(FSRS7_MODEL_BOUNDS.sMin)
      expect(next.stabilityFast).toBeGreaterThanOrEqual(FSRS7_MODEL_BOUNDS.stabilityFastMin)
      expect(next.difficulty).toBeGreaterThanOrEqual(FSRS7_MODEL_BOUNDS.dMin)
      expect(next.difficulty).toBeLessThanOrEqual(FSRS7_MODEL_BOUNDS.dMax)
      expect('retrievability' in next).toBe(false)
      expect('retrievability' in result.revlog).toBe(false)

      expect(next.lastReviewAtUtcMs).toBe(reviewedAtUtcMs)
      expect(next.dueAtUtcMs).toBeGreaterThanOrEqual(reviewedAtUtcMs)
      expect(next.reps).toBe(1)
      expect(next.lapses).toBe(0)
      expect(next.step).toBe(0)
      expect(next.policyVersion).toBe(FSRS7_POLICY_VERSION)
      expect(next.weightsDigest).toBe(FSRS7_DEFAULT_WEIGHTS_DIGEST)

      expect(result.revlog.grade).toBe(grades[index])
      expect(result.revlog.priorState).toBe(FSRS7_STATES.New)
      expect(result.revlog.priorScheduleStatus).toBe('new')
      expect(result.revlog.priorLastReviewAtUtcMs).toBeNull()
      expect(result.revlog.priorDueAtUtcMs).toBe(BASE_UTC_MS)
      expect(result.revlog.reviewedAtUtcMs).toBe(reviewedAtUtcMs)
      expect(result.revlog.elapsedDays).toBe(0)
      expect(result.revlog.nextScheduledDays).toBe(next.scheduledDays)
      expect(result.revlog.nextDueAtUtcMs).toBe(next.dueAtUtcMs)
    }

    const [againRes, hardRes, goodRes, easyRes] = results
    // Again yields sub-day interval (< graduatingInterval 1d) -> Learning state.
    expect(againRes!.nextClock.scheduledDays).toBeLessThan(1)
    expect(againRes!.nextClock.state).toBe(FSRS7_STATES.Learning)
    expect(againRes!.nextClock.scheduleStatus).toBe('learning')

    // Hard/Good/Easy graduate cleanly to Review state with monotonic intervals.
    expect(goodRes!.nextClock.state).toBe(FSRS7_STATES.Review)
    expect(goodRes!.nextClock.scheduleStatus).toBe('review')
    expect(easyRes!.nextClock.state).toBe(FSRS7_STATES.Review)
    expect(easyRes!.nextClock.scheduleStatus).toBe('review')

    expect(againRes!.nextClock.stability).toBeLessThan(hardRes!.nextClock.stability)
    expect(hardRes!.nextClock.stability).toBeLessThan(goodRes!.nextClock.stability)
    expect(goodRes!.nextClock.stability).toBeLessThan(easyRes!.nextClock.stability)

    expect(againRes!.nextClock.scheduledDays).toBeLessThan(hardRes!.nextClock.scheduledDays)
    expect(hardRes!.nextClock.scheduledDays).toBeLessThan(goodRes!.nextClock.scheduledDays)
    expect(goodRes!.nextClock.scheduledDays).toBeLessThan(easyRes!.nextClock.scheduledDays)

    expect(againRes!.nextClock.dueAtUtcMs).toBeLessThan(hardRes!.nextClock.dueAtUtcMs)
    expect(hardRes!.nextClock.dueAtUtcMs).toBeLessThan(goodRes!.nextClock.dueAtUtcMs)
    expect(goodRes!.nextClock.dueAtUtcMs).toBeLessThan(easyRes!.nextClock.dueAtUtcMs)
  })
})

describe('FSRS-7 multi-review transitions, fractional days, ceiling, determinism, and library parity', () => {
  it('exercises all 4 states (New -> Learning -> Review -> Relearning -> Review) and tracks lapses accurately', () => {
    const t0 = BASE_UTC_MS
    let clock = initializeReviewClock({ initializedAtUtcMs: t0 })
    expect(clock.state).toBe(FSRS7_STATES.New)

    // New -> Learning via Again (not a lapse because prior state was New)
    const step1 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Again, reviewedAtUtcMs: t0 })
    clock = step1.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Learning)
    expect(clock.scheduleStatus).toBe('learning')
    expect(clock.reps).toBe(1)
    expect(clock.lapses).toBe(0)

    // Learning -> Learning on short same-day Easy while interval stays below graduatingInterval (1d)
    const t1 = t0 + 2 * HOUR_MS
    const step2 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Easy, reviewedAtUtcMs: t1 })
    clock = step2.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Learning)
    expect(clock.scheduleStatus).toBe('learning')
    expect(clock.scheduledDays).toBeLessThan(1)
    expect(clock.reps).toBe(2)
    expect(clock.lapses).toBe(0)

    // Learning -> Review via Easy after 1 day once scheduledDays >= graduatingInterval (1d)
    const t2 = t1 + DAY_MS
    const step3 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Easy, reviewedAtUtcMs: t2 })
    clock = step3.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Review)
    expect(clock.scheduleStatus).toBe('review')
    expect(clock.scheduledDays).toBeGreaterThanOrEqual(1)
    expect(clock.reps).toBe(3)
    expect(clock.lapses).toBe(0)

    // Review -> Relearning via Again after 5 days (increments lapses!)
    const t3 = t2 + 5 * DAY_MS
    const step4 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Again, reviewedAtUtcMs: t3 })
    clock = step4.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Relearning)
    expect(clock.scheduleStatus).toBe('learning')
    expect(clock.reps).toBe(4)
    expect(clock.lapses).toBe(1)
    expect(clock.scheduledDays).toBeLessThan(1)

    // Relearning -> Relearning while interval stays below graduatingInterval (1d)
    const t4 = t3 + DAY_MS
    const step5 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Easy, reviewedAtUtcMs: t4 })
    clock = step5.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Relearning)
    expect(clock.scheduleStatus).toBe('learning')
    expect(clock.scheduledDays).toBeLessThan(1)
    expect(clock.reps).toBe(5)
    expect(clock.lapses).toBe(1)

    // Relearning -> Review via Easy once scheduledDays >= graduatingInterval (1d)
    const t5 = t4 + 2 * DAY_MS
    const step6 = advanceReviewClock(clock, { grade: FSRS7_GRADES.Easy, reviewedAtUtcMs: t5 })
    clock = step6.nextClock
    expect(clock.state).toBe(FSRS7_STATES.Review)
    expect(clock.scheduleStatus).toBe('review')
    expect(clock.scheduledDays).toBeGreaterThanOrEqual(1)
    expect(clock.reps).toBe(6)
    expect(clock.lapses).toBe(1)
  })

  it('uses fractional-day elapsed time for same-day and overdue reviews', () => {
    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    const first = advanceReviewClock(initial, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS,
    }).nextClock

    // Same-day reviews at +0h, +2h, +12h produce distinct memory states (not floored to 0 days).
    const at0h = advanceReviewClock(first, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS,
    })
    const at2h = advanceReviewClock(first, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS + 2 * HOUR_MS,
    })
    const at12h = advanceReviewClock(first, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS + 12 * HOUR_MS,
    })

    expect(at0h.revlog.elapsedDays).toBe(0)
    expect(at2h.revlog.elapsedDays).toBeCloseTo(2 / 24, 12)
    expect(at12h.revlog.elapsedDays).toBeCloseTo(0.5, 12)
    expect(at2h.nextClock.stability).not.toBe(at0h.nextClock.stability)
    expect(at12h.nextClock.stability).toBeGreaterThan(at2h.nextClock.stability)

    // Overdue review (+10.5 days beyond initial review) yields higher stability than on-time review.
    const onTime = advanceReviewClock(first, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: first.dueAtUtcMs,
    })
    const overdue = advanceReviewClock(first, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: first.dueAtUtcMs + Math.round(10.5 * DAY_MS),
    })

    expect(overdue.revlog.elapsedDays).toBeGreaterThan(onTime.revlog.elapsedDays)
    expect(overdue.nextClock.stability).toBeGreaterThan(onTime.nextClock.stability)
    expect(overdue.nextClock.scheduledDays).toBeGreaterThan(onTime.nextClock.scheduledDays)
  })

  it('caps intervals at maximumInterval = 36500 days', () => {
    let clock = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    let now = BASE_UTC_MS

    for (let i = 0; i < 25; i++) {
      const result = advanceReviewClock(clock, {
        grade: FSRS7_GRADES.Easy,
        reviewedAtUtcMs: now,
      })
      clock = result.nextClock
      expect(clock.scheduledDays).toBeLessThanOrEqual(36500)
      now = clock.dueAtUtcMs
    }

    expect(clock.scheduledDays).toBe(36500)
  })

  it('is bit-for-bit deterministic with zero fuzz and matches ts-fsrs DefaultScheduler(FSRS-7)', async () => {
    const events: readonly Fsrs7ReviewEvent[] = [
      { eventId: 'evt-1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      { eventId: 'evt-2', grade: FSRS7_GRADES.Hard, reviewedAtUtcMs: BASE_UTC_MS + Math.round(3.25 * DAY_MS) },
      { eventId: 'evt-3', grade: FSRS7_GRADES.Easy, reviewedAtUtcMs: BASE_UTC_MS + Math.round(9.75 * DAY_MS) },
      { eventId: 'evt-4', grade: FSRS7_GRADES.Again, reviewedAtUtcMs: BASE_UTC_MS + Math.round(30.5 * DAY_MS) },
      { eventId: 'evt-5', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + Math.round(30.75 * DAY_MS) },
      { eventId: 'evt-6', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + Math.round(36.125 * DAY_MS) },
    ]

    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    const runA = replayReviewClock(initial, events)
    const runB = replayReviewClock(initial, events)
    expect(runA).toStrictEqual(runB)

    // Cross-check against ts-fsrs DefaultScheduler configured with the exact #475 policy.
    const refScheduler = await DefaultScheduler({
      version: 'FSRS-7',
      weights: FSRS7_DEFAULT_WEIGHTS,
      desiredRetention: 0.9,
      maximumInterval: 36500,
      enableFuzz: false,
      enableShortTerm: false,
      learningSteps: [],
      relearningSteps: [],
      graduatingInterval: 1,
      allowModelOverride: true,
    })

    let refCard = refScheduler.newCard({ now: new Date(BASE_UTC_MS) })
    let incrementalClock = initial

    for (const [index, event] of events.entries()) {
      const refResult = refScheduler.review({
        card: refCard,
        now: new Date(event.reviewedAtUtcMs),
        grade: event.grade,
      })
      refCard = refResult.card

      const step = advanceReviewClock(incrementalClock, event)
      incrementalClock = step.nextClock

      expect(incrementalClock.stability).toBe(refCard.stability)
      expect(incrementalClock.stabilityFast).toBe(refCard.stabilityFast)
      expect(incrementalClock.difficulty).toBe(refCard.difficulty)
      expect(incrementalClock.state).toBe(refCard.state)
      expect(incrementalClock.scheduleStatus).toBe(refCard.scheduleStatus)
      expect(incrementalClock.reps).toBe(refCard.reps)
      expect(incrementalClock.lapses).toBe(refCard.lapses)
      expect(incrementalClock.scheduledDays).toBe(refCard.scheduledDays)
      expect(incrementalClock.step).toBe(refCard.learningStep)
      expect(incrementalClock.lastReviewAtUtcMs).toBe(refCard.lastReviewAt?.getTime() ?? null)
      expect(incrementalClock.dueAtUtcMs).toBe(refCard.dueAt.getTime())

      expect(runA.revlogs[index]).toStrictEqual(step.revlog)
    }

    expect(runA.finalClock).toStrictEqual(incrementalClock)
  })
})

describe('FSRS-7 DST-transition invariance (exact UTC elapsed time)', () => {
  it('produces identical memory state and interval across US spring-forward, fall-back, and non-DST boundaries', () => {
    // 2026 US Eastern DST transitions:
    // Spring forward: 2026-03-08 07:00 UTC (02:00 EST -> 03:00 EDT)
    // Fall back:      2026-11-01 06:00 UTC (02:00 EDT -> 01:00 EST)
    const anchors = [
      Date.UTC(2026, 2, 8, 5, 30, 0), // 90m before spring-forward
      Date.UTC(2026, 10, 1, 4, 30, 0), // 90m before fall-back
      Date.UTC(2026, 5, 15, 5, 30, 0), // Non-DST reference
    ]
    const offsetsMs = [0, 3 * HOUR_MS, 24 * HOUR_MS, 5 * DAY_MS + 6 * HOUR_MS]
    const grades: readonly Fsrs7Grade[] = [
      FSRS7_GRADES.Good,
      FSRS7_GRADES.Good,
      FSRS7_GRADES.Hard,
      FSRS7_GRADES.Easy,
    ]

    const outputs = anchors.map((anchor) => {
      const initial = initializeReviewClock({ initializedAtUtcMs: anchor })
      const events: Fsrs7ReviewEvent[] = offsetsMs.map((offset, index) => ({
        eventId: `dst-${index}`,
        grade: grades[index]!,
        reviewedAtUtcMs: anchor + offset,
      }))
      const replay = replayReviewClock(initial, events)
      return {
        anchor,
        final: replay.finalClock,
        revlogs: replay.revlogs,
      }
    })

    const reference = outputs[2]!
    for (const candidate of [outputs[0]!, outputs[1]!]) {
      expect(candidate.final.stability).toBe(reference.final.stability)
      expect(candidate.final.stabilityFast).toBe(reference.final.stabilityFast)
      expect(candidate.final.difficulty).toBe(reference.final.difficulty)
      expect(candidate.final.state).toBe(reference.final.state)
      expect(candidate.final.scheduleStatus).toBe(reference.final.scheduleStatus)
      expect(candidate.final.reps).toBe(reference.final.reps)
      expect(candidate.final.lapses).toBe(reference.final.lapses)
      expect(candidate.final.scheduledDays).toBe(reference.final.scheduledDays)
      expect(candidate.final.dueAtUtcMs - candidate.final.lastReviewAtUtcMs!).toBe(
        reference.final.dueAtUtcMs - reference.final.lastReviewAtUtcMs!,
      )
      expect(candidate.revlogs.map(r => r.elapsedDays)).toStrictEqual(
        reference.revlogs.map(r => r.elapsedDays),
      )
    }
  })
})

describe('FSRS-7 replay, negative elapsed time, and input validation', () => {
  it('handles empty replay cleanly and allows zero-elapsed same-instant reviews', () => {
    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    const emptyReplay = replayReviewClock(initial, [])
    expect(emptyReplay.finalClock).toStrictEqual(initial)
    expect(emptyReplay.appliedCount).toBe(0)
    expect(emptyReplay.revlogs).toStrictEqual([])

    const sameInstant = replayReviewClock(initial, [
      { eventId: 'same-1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      { eventId: 'same-2', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
    ])
    expect(sameInstant.appliedCount).toBe(2)
    expect(sameInstant.revlogs[1]!.elapsedDays).toBe(0)
    expect(sameInstant.finalClock.reps).toBe(2)
  })

  it('rejects negative elapsed intervals, out-of-order events, duplicate eventIds, invalid grades, and non-finite timestamps', () => {
    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    const afterFirst = advanceReviewClock(initial, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS + DAY_MS,
    }).nextClock

    // Negative elapsed time in advanceReviewClock must throw, never clamp.
    expectClockError(
      () => advanceReviewClock(afterFirst, {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_UTC_MS + DAY_MS - 1,
      }),
      'NEGATIVE_ELAPSED_TIME',
    )

    // Out-of-order events in replayReviewClock.
    expectClockError(
      () => replayReviewClock(initial, [
        { eventId: 'e1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + 2 * DAY_MS },
        { eventId: 'e2', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + DAY_MS },
      ]),
      'OUT_OF_ORDER_EVENT',
    )

    // Out-of-order relative to already-reviewed initialClock.
    expectClockError(
      () => replayReviewClock(afterFirst, [
        { eventId: 'e1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      ]),
      'OUT_OF_ORDER_EVENT',
    )

    // Duplicate eventId and empty eventId.
    expectClockError(
      () => replayReviewClock(initial, [
        { eventId: 'dup-1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
        { eventId: 'dup-1', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + DAY_MS },
      ]),
      'DUPLICATE_EVENT_ID',
    )
    expectClockError(
      () => replayReviewClock(initial, [
        { eventId: '   ', grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      ]),
      'INVALID_EVENT_ID',
    )
    expectClockError(
      () => advanceReviewClock(initial, {
        eventId: '',
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_UTC_MS,
      }),
      'INVALID_EVENT_ID',
    )

    // Invalid grades (including Rating.Manual = 0).
    for (const badGrade of [Rating.Manual, -1, 5, 2.5, Number.NaN]) {
      expectClockError(
        () => advanceReviewClock(initial, {
          grade: badGrade as Fsrs7Grade,
          reviewedAtUtcMs: BASE_UTC_MS,
        }),
        'INVALID_GRADE',
      )
    }

    // Invalid timestamps (including 0 and -0, which srs-kit dateSchema rejects).
    for (const badTs of [0, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 1700000000000.5, 8_640_000_000_000_000]) {
      expectClockError(
        () => initializeReviewClock({ initializedAtUtcMs: badTs }),
        'INVALID_TIMESTAMP',
      )
      expectClockError(
        () => advanceReviewClock(initial, { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: badTs }),
        'INVALID_TIMESTAMP',
      )
      expectClockError(
        () => replayReviewClock(initial, [{ grade: FSRS7_GRADES.Good, reviewedAtUtcMs: badTs }]),
        'INVALID_TIMESTAMP',
      )
    }
    expectClockError(() => computeRetrievabilityAt(initial, 0), 'INVALID_TIMESTAMP')
    expectClockError(() => computeRetrievabilityAt(afterFirst, 0), 'INVALID_TIMESTAMP')

    // Reject arrays in all object validators instead of treating them as empty objects.
    expectClockError(
      () => createReviewScheduler([] as unknown as Fsrs7PolicyInput),
      'INVALID_POLICY',
    )
    expectClockError(
      () => createReviewScheduler({ config: [] } as unknown as Fsrs7PolicyInput),
      'INVALID_POLICY',
    )
    expectClockError(
      () => initializeReviewClock([] as unknown as InitializeReviewClockInput),
      'INVALID_TIMESTAMP',
    )
    expectClockError(
      () => advanceReviewClock(
        [] as unknown as Fsrs7ReviewClockState,
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      ),
      'INVALID_CLOCK_STATE',
    )
    expectClockError(
      () => advanceReviewClock(initial, [] as unknown as Fsrs7ReviewEvent),
      'INVALID_GRADE',
    )
    expectClockError(
      () => replayReviewClock(initial, [[] as unknown as Fsrs7ReviewEvent]),
      'INVALID_GRADE',
    )

    // Corrupted clock state & policy/digest mismatch.
    expectClockError(
      () => advanceReviewClock(
        { ...afterFirst, policyVersion: 'learn.review-clock.fsrs6.v1' as typeof FSRS7_POLICY_VERSION },
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + 2 * DAY_MS },
      ),
      'POLICY_MISMATCH',
    )
    expectClockError(
      () => advanceReviewClock(
        { ...afterFirst, weightsDigest: `sha256:${'1'.repeat(64)}` },
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + 2 * DAY_MS },
      ),
      'WEIGHTS_MISMATCH',
    )
    expectClockError(
      () => advanceReviewClock(
        { ...afterFirst, stabilityFast: Number.NaN } as Fsrs7ReviewClockState,
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + 2 * DAY_MS },
      ),
      'INVALID_CLOCK_STATE',
    )
    expectClockError(
      () => advanceReviewClock(
        { ...afterFirst, scheduleStatus: 'learning' },
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS + 2 * DAY_MS },
      ),
      'INVALID_CLOCK_STATE',
    )
    expectClockError(
      () => advanceReviewClock(
        { ...initial, step: 1 },
        { grade: FSRS7_GRADES.Good, reviewedAtUtcMs: BASE_UTC_MS },
      ),
      'INVALID_CLOCK_STATE',
    )
  })

  it('handles MAX_SAFE_UTC_EPOCH_MS input ceiling cleanly while allowing dueAtUtcMs and asOfUtcMs up to MAX_DATE_EPOCH_MS', () => {
    const maxDateEpochMs = 8_640_000_000_000_000
    const maxSafeUtcEpochMs = maxDateEpochMs - FSRS7_DEFAULT_CONFIG.maximumInterval * DAY_MS

    const initial = initializeReviewClock({ initializedAtUtcMs: maxSafeUtcEpochMs })
    expect(initial.dueAtUtcMs).toBe(maxSafeUtcEpochMs)

    const first = advanceReviewClock(initial, {
      grade: FSRS7_GRADES.Easy,
      reviewedAtUtcMs: maxSafeUtcEpochMs,
    })
    expect(first.nextClock.dueAtUtcMs).toBeGreaterThan(maxSafeUtcEpochMs)
    expect(first.nextClock.dueAtUtcMs).toBeLessThanOrEqual(maxDateEpochMs)
    expect(first.revlog.nextDueAtUtcMs).toBe(first.nextClock.dueAtUtcMs)

    // Subsequent review whose priorDueAtUtcMs exceeds MAX_SAFE_UTC_EPOCH_MS also succeeds.
    const second = advanceReviewClock(first.nextClock, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: maxSafeUtcEpochMs,
    })
    expect(second.revlog.priorDueAtUtcMs).toBe(first.nextClock.dueAtUtcMs)
    expect(second.nextClock.dueAtUtcMs).toBeGreaterThan(maxSafeUtcEpochMs)
    expect(second.nextClock.dueAtUtcMs).toBeLessThanOrEqual(maxDateEpochMs)

    // On-read retrievability accepts asOfUtcMs up to MAX_DATE_EPOCH_MS and rejects MAX_DATE_EPOCH_MS + 1.
    const retrievabilityAtDue = computeRetrievabilityAt(first.nextClock, first.nextClock.dueAtUtcMs)
    expect(retrievabilityAtDue).not.toBeNull()
    expect(Math.abs(retrievabilityAtDue! - 0.9)).toBeLessThan(0.002)
    expect(computeRetrievabilityAt(first.nextClock, maxDateEpochMs)).not.toBeNull()

    expectClockError(
      () => initializeReviewClock({ initializedAtUtcMs: maxSafeUtcEpochMs + 1 }),
      'INVALID_TIMESTAMP',
    )
    expectClockError(
      () => advanceReviewClock(initial, {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: maxSafeUtcEpochMs + 1,
      }),
      'INVALID_TIMESTAMP',
    )
    expectClockError(
      () => computeRetrievabilityAt(first.nextClock, maxDateEpochMs + 1),
      'INVALID_TIMESTAMP',
    )
  })
})

describe('FSRS-7 on-read retrievability calculation', () => {
  it('returns null for unreviewed clocks, decays monotonically with elapsed time, and matches FSRS-7 dual-trace curve', () => {
    const initial = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
    expect(computeRetrievabilityAt(initial, BASE_UTC_MS)).toBeNull()
    expect(computeRetrievabilityAt(initial, BASE_UTC_MS + DAY_MS)).toBeNull()

    const reviewed = advanceReviewClock(initial, {
      grade: FSRS7_GRADES.Good,
      reviewedAtUtcMs: BASE_UTC_MS,
    }).nextClock

    const rAt0 = computeRetrievabilityAt(reviewed, BASE_UTC_MS)!
    const rAt1h = computeRetrievabilityAt(reviewed, BASE_UTC_MS + HOUR_MS)!
    const rAt1d = computeRetrievabilityAt(reviewed, BASE_UTC_MS + DAY_MS)!
    const rAtDue = computeRetrievabilityAt(reviewed, reviewed.dueAtUtcMs)!
    const rAt30d = computeRetrievabilityAt(reviewed, BASE_UTC_MS + 30 * DAY_MS)!

    expect(rAt0).toBeGreaterThan(rAt1h)
    expect(rAt1h).toBeGreaterThan(rAt1d)
    expect(rAt1d).toBeGreaterThan(rAtDue)
    expect(rAtDue).toBeGreaterThan(rAt30d)
    expect(rAt30d).toBeGreaterThan(0)
    expect(rAt0).toBeLessThanOrEqual(1)

    // At dueAtUtcMs, predicted retrievability aligns with desiredRetention = 0.9.
    expect(Math.abs(rAtDue - 0.9)).toBeLessThan(0.002)

    // Matches direct FSRS-7 curve evaluation bit-for-bit.
    const elapsedDays = 7.5
    const asOf = BASE_UTC_MS + Math.round(elapsedDays * DAY_MS)
    const expectedCurve = fsrs7Curve(FSRS7_DEFAULT_WEIGHTS, (asOf - BASE_UTC_MS) / DAY_MS, {
      stability: reviewed.stability,
      stabilityFast: reviewed.stabilityFast,
      difficulty: reviewed.difficulty,
    })
    expect(computeRetrievabilityAt(reviewed, asOf)).toBe(expectedCurve.retrievability)

    // Rejects asOf < lastReviewAtUtcMs and invalid timestamps.
    expectClockError(
      () => computeRetrievabilityAt(reviewed, BASE_UTC_MS - 1),
      'NEGATIVE_ELAPSED_TIME',
    )
    expectClockError(
      () => computeRetrievabilityAt(reviewed, Number.NaN),
      'INVALID_TIMESTAMP',
    )
    expectClockError(
      () => computeRetrievabilityAt(initial, -100),
      'INVALID_TIMESTAMP',
    )
  })
})

describe('Pure evidence-stream grade mappers (#475)', () => {
  it('maps self-rated recall qualities 0/3/4/5 -> 1/2/3/4 and rejects invalid qualities', () => {
    expect(mapSelfRatedRecallQuality(0)).toBe(FSRS7_GRADES.Again)
    expect(mapSelfRatedRecallQuality(3)).toBe(FSRS7_GRADES.Hard)
    expect(mapSelfRatedRecallQuality(4)).toBe(FSRS7_GRADES.Good)
    expect(mapSelfRatedRecallQuality(5)).toBe(FSRS7_GRADES.Easy)

    for (const invalid of [-1, 1, 2, 6, 3.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectClockError(() => mapSelfRatedRecallQuality(invalid), 'INVALID_QUALITY')
    }
  })

  it('maps concept assessment outcomes pass -> Good(3), fail -> Again(1) and rejects invalid outcomes', () => {
    expect(mapConceptAssessmentOutcome('pass')).toBe(FSRS7_GRADES.Good)
    expect(mapConceptAssessmentOutcome('fail')).toBe(FSRS7_GRADES.Again)

    for (const invalid of ['', 'PASS', 'FAIL', 'partial', 'good', 'again', 'unknown']) {
      expectClockError(() => mapConceptAssessmentOutcome(invalid), 'INVALID_ASSESSMENT_OUTCOME')
    }
  })
})

describe('Legacy SM-2 isolation and Convex default-runtime compatibility', () => {
  it('keeps legacy computeSM2 behavior untouched and loads cleanly in convex-test edge-runtime', async () => {
    const sm2 = computeSM2({ easeFactor: 2.5, interval: 1, repetitions: 0 }, 4, '2026-06-15')
    expect(sm2).toStrictEqual({
      easeFactor: 2.5,
      interval: 3,
      repetitions: 1,
      nextReviewDate: '2026-06-18',
    })

    const t = convexTest(schema, modules)
    const reviewed = await t.run(async () => {
      const clock = initializeReviewClock({ initializedAtUtcMs: BASE_UTC_MS })
      return advanceReviewClock(clock, {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_UTC_MS,
      })
    })
    expect(reviewed.nextClock.state).toBe(FSRS7_STATES.Review)
    expect(reviewed.nextClock.policyVersion).toBe(FSRS7_POLICY_VERSION)
  })
})
