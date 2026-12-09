/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { internal } from './_generated/api'
import schema from './schema'
import {
  LEARN_OFFLINE_EVAL_LIMITS,
  LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
  computeBrierLoss,
  computeExactRocAuc,
  evaluateLearnerModelOfflineShadow,
  runPairedLearnerClusterBootstrap,
  type OfflineEvalObservationInput,
  type OfflineEvalTargetInput,
} from '../shared/learn-v2-learner-model-eval'
import { LEARNER_MODEL_MS_PER_UTC_DAY } from '../shared/learn-v2-learner-model-math'
import { buildConceptTargetKey } from './lib/learnConceptIdentity'
import {
  LEARNER_MODEL_EVAL_DISABLED_RESPONSE,
  runOfflineShadowEvaluationInTx,
} from './learnV2LearnerModelEval'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const BASE_TIME = 1_800_000_000_000
const OWNER = 'https://learner-model-eval.example|owner-1'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const testFlags = vi.hoisted(() => ({
  learnerModel: false,
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return testFlags.learnerModel
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get learnerModel() {
        return testFlags.learnerModel
      },
    }),
  }
})

function makeObservation(
  id: string,
  passed: boolean,
  ageDays: number,
  sourceKind: OfflineEvalObservationInput['sourceKind'] = 'instructional',
  overrides: Partial<OfflineEvalObservationInput> = {},
): OfflineEvalObservationInput {
  const acceptedAtUtcMs = BASE_TIME - ageDays * DAY
  return {
    observationId: `obs-${id}`,
    submissionId: `sub-${id}`,
    caseId: `case-${id}`,
    componentKey: 'main',
    componentRosterSize: 1,
    passed,
    status: 'admitted',
    heldOutMeasurement: sourceKind === 'measurement_cold' || sourceKind === 'measurement_delayed',
    acceptedAtUtcMs,
    availableAtUtcMs: acceptedAtUtcMs + 1000,
    knowledgeResetEpoch: 0,
    sourceKind,
    ...overrides,
  }
}

function buildPredictiveStratumTargets(args: {
  population: 'today' | 'canvas'
  horizon: 'day_7' | 'day_30'
  learnerCount: number
  allPasses?: boolean
  includeMissing?: number
  includeUnscored?: number
  includeSparse?: number
}): OfflineEvalTargetInput[] {
  const targets: OfflineEvalTargetInput[] = []
  for (let i = 0; i < args.learnerCount; i++) {
    const learnerKey = `learner_${args.population}_${args.horizon}_${String(i).padStart(3, '0')}`
    const willPass = args.allPasses === true ? true : i % 2 === 0
    const observations: OfflineEvalObservationInput[] = [
      // Strong instructional history matching outcome (ready estimate: 2 fresh cases of same outcome).
      makeObservation(`${learnerKey}-i1`, willPass, 4, 'instructional'),
      makeObservation(`${learnerKey}-i2`, willPass, 2, 'instructional'),
      // Earlier cold check available before forecast window.
      makeObservation(`${learnerKey}-c1`, willPass, 10, 'measurement_cold'),
      // Earlier delayed check with noisier signal so exact_teaching beats delayed baseline.
      makeObservation(`${learnerKey}-d1`, i % 3 === 0, 20, 'measurement_delayed'),
    ]
    targets.push({
      targetId: `target_${learnerKey}`,
      learnerKey,
      targetKey: 'concept:c1:capability:cap1',
      population: args.population,
      horizon: args.horizon,
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      targetSubmissionId: `sub_target_${learnerKey}`,
      startingLevel: i % 2 === 0 ? 'foundational' : 'working',
      formId: i % 2 === 0 ? 'form_a' : 'form_b',
      pasteOrFocusFlagged: i % 5 === 0,
      outcomeStatus: 'observed',
      outcomePassed: willPass,
      observations,
    })
  }

  for (let m = 0; m < (args.includeMissing ?? 0); m++) {
    targets.push({
      targetId: `missing_${args.population}_${args.horizon}_${m}`,
      learnerKey: `learner_missing_${m}`,
      targetKey: 'concept:c1:capability:cap1',
      population: args.population,
      horizon: args.horizon,
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      outcomeStatus: 'missing',
      outcomePassed: null,
      observations: [],
    })
  }

  for (let u = 0; u < (args.includeUnscored ?? 0); u++) {
    targets.push({
      targetId: `unscored_${args.population}_${args.horizon}_${u}`,
      learnerKey: `learner_unscored_${u}`,
      targetKey: 'concept:c1:capability:cap1',
      population: args.population,
      horizon: args.horizon,
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      outcomeStatus: 'unscored',
      outcomePassed: null,
      observations: [],
    })
  }

  for (let s = 0; s < (args.includeSparse ?? 0); s++) {
    const learnerKey = `learner_sparse_${args.population}_${args.horizon}_${s}`
    targets.push({
      targetId: `sparse_${learnerKey}`,
      learnerKey,
      targetKey: 'concept:c1:capability:cap1',
      population: args.population,
      horizon: args.horizon,
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      outcomeStatus: 'observed',
      outcomePassed: s % 2 === 0,
      // Only 1 fresh observation -> `sparse` -> MUST abstain with pinned neutral 0.5!
      observations: [makeObservation(`${learnerKey}-s1`, true, 3, 'instructional')],
    })
  }

  return targets
}

describe('Phase E11: Offline Shadow Evaluation Harness (#474 §7)', () => {
  beforeEach(() => {
    testFlags.learnerModel = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('computes exact ROC AUC (including midrank ties) and exact Brier loss deterministically', () => {
    // Classic tie check: Positives [0.8, 0.5], Negatives [0.5, 0.2] -> (1 + 1 + 0.5 + 1) / 4 = 0.875
    expect(computeExactRocAuc([0.8, 0.5, 0.5, 0.2], [1, 1, 0, 0])).toBe(0.875)
    // Perfect separation -> 1.0
    expect(computeExactRocAuc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0])).toBe(1)
    // All ties (neutral 0.5 prior) -> 0.5
    expect(computeExactRocAuc([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0])).toBe(0.5)
    // Single-class -> null
    expect(computeExactRocAuc([0.8, 0.7], [1, 1])).toBeNull()
    expect(computeExactRocAuc([0.2, 0.3], [0, 0])).toBeNull()
    // Exact Brier loss: ((0.75 - 1)^2 + (0.25 - 0)^2) / 2 = 0.0625
    expect(computeBrierLoss([0.75, 0.25], [1, 0])).toBe(0.0625)
  })

  test('10,000-replicate paired learner-cluster bootstrap is deterministic across runs & input shuffling and executes < 2s', () => {
    const targets = [
      ...buildPredictiveStratumTargets({
        population: 'today',
        horizon: 'day_7',
        learnerCount: 24,
        includeMissing: 3,
        includeUnscored: 2,
        includeSparse: 2,
      }),
      ...buildPredictiveStratumTargets({
        population: 'today',
        horizon: 'day_30',
        learnerCount: 22,
      }),
      ...buildPredictiveStratumTargets({
        population: 'canvas',
        horizon: 'day_7',
        learnerCount: 20,
      }),
    ]

    const startMs = Date.now()
    const run1 = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-determinism-1',
      bootstrapSeed: 'seed-e11-fixed-2026',
      evidenceOrigin: 'synthetic_fixture',
      targets,
    })
    const elapsedMs = Date.now() - startMs

    // Must run all 10,000 replicates well within 2 seconds.
    expect(elapsedMs).toBeLessThan(2000)

    // Reverse target order and re-run with same seed -> exact bit-for-bit identical report & digest!
    const run2 = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-determinism-1',
      bootstrapSeed: 'seed-e11-fixed-2026',
      evidenceOrigin: 'synthetic_fixture',
      targets: [...targets].reverse(),
    })
    expect(run1).toStrictEqual(run2)
    expect(run1.reportDigest).toBe(run2.reportDigest)
    expect(run1.bootstrapReplicates).toBe(LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates)
    expect(run1.liveProviderSpendUsd).toBe(0)

    // Honest status labeling: NEVER reports live predictive validation as 'passed' on synthetic fixtures!
    expect(run1.readinessStatus).toBe('ready_to_run')
    expect(run1.livePredictiveValidationStatus).toBe('not_passed_synthetic_only')
    expect(run1.modelAdvicePermitted).toBe(false)

    // Strict day-7 vs day-30 and Today vs Canvas separation across all 4 strata.
    const byKey = new Map(run1.strata.map(s => [s.stratumKey, s]))
    expect([...byKey.keys()]).toEqual(['today:day_7', 'today:day_30', 'canvas:day_7', 'canvas:day_30'])

    const todayD7 = byKey.get('today:day_7')!
    expect(todayD7.status).toBe('evaluated')
    expect(todayD7.floorPassed).toBe(true)
    expect(todayD7.counts.observedCount).toBe(26) // 24 ready + 2 sparse
    expect(todayD7.counts.missingCount).toBe(3)
    expect(todayD7.counts.unscoredCount).toBe(2)
    expect(todayD7.counts.eligibleCount).toBe(31) // missing + unscored stay in eligibleCount without imputed loss!
    expect(todayD7.estimators.exact_teaching.abstentionCount).toBe(2) // 2 sparse abstained at pinned 0.5
    expect(todayD7.estimators.exact_teaching.uncertaintyCounts.sparse).toBe(2)
    expect(todayD7.estimators.exact_teaching.uncertaintyCounts.ready).toBe(24)
    expect(todayD7.estimators.neutral_prior_baseline.brierLoss).toBe(0.25)
    expect(todayD7.estimators.neutral_prior_baseline.rocAuc).toBe(0.5)
    expect(todayD7.estimators.exact_teaching.brierLoss!).toBeLessThan(todayD7.estimators.neutral_prior_baseline.brierLoss!)
    expect(todayD7.estimators.exact_teaching.brierLoss!).toBeLessThan(todayD7.estimators.delayed_pass_rate_baseline.brierLoss!)

    // All 5 comparators/ablations present with 10,000-rep bootstrap intervals.
    for (const compId of [
      'delayed_pass_rate_baseline',
      'neutral_prior_baseline',
      'cold_only_ablation',
      'delayed_only_ablation',
      'protected_offline_ablation',
    ] as const) {
      const comp = todayD7.pairedComparisons[compId]
      expect(comp.bootstrap).not.toBeNull()
      expect(comp.bootstrap!.replicates).toBe(10_000)
      expect(comp.bootstrap!.learnerClusterCount).toBe(26)
      expect(comp.bootstrap!.lower95).toBeLessThanOrEqual(comp.bootstrap!.upper95)
    }

    // Exact teaching improves significantly over both neutral 0.5 prior and noisy delayed baseline.
    expect(todayD7.pairedComparisons.neutral_prior_baseline.bootstrap!.strictlyAboveZero).toBe(true)
    expect(todayD7.pairedComparisons.delayed_pass_rate_baseline.bootstrap!.strictlyAboveZero).toBe(true)

    // Reliability bands partition all 26 observed predictions cleanly.
    const bandCountSum = todayD7.estimators.exact_teaching.reliabilityBands.reduce((acc, b) => acc + b.count, 0)
    expect(bandCountSum).toBe(26)

    // Unpopulated canvas:day_30 stratum explicitly reports insufficient_data!
    const canvasD30 = byKey.get('canvas:day_30')!
    expect(canvasD30.status).toBe('insufficient_data')
    expect(canvasD30.floorPassed).toBe(false)
    expect(canvasD30.floorFailureReasons).toEqual(
      expect.arrayContaining(['below_learner_floor', 'missing_pass_outcomes', 'missing_fail_outcomes']),
    )
    expect(canvasD30.modelAdvicePermitted).toBe(false)

    // Verify learner-cluster bootstrap respects within-learner clustering:
    // 20 independent learners each with 1 observation vs 2 learners each with 10 correlated observations.
    const unclustered = runPairedLearnerClusterBootstrap({
      learnerKeys: Array.from({ length: 20 }, (_, i) => `l_${i}`),
      improvements: Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 0.2 : 0.0)),
      seed: 'cluster-check',
      replicates: 10_000,
    })!
    const clustered = runPairedLearnerClusterBootstrap({
      learnerKeys: Array.from({ length: 20 }, (_, i) => (i < 10 ? 'l_A' : 'l_B')),
      improvements: Array.from({ length: 20 }, (_, i) => (i < 10 ? 0.2 : 0.0)),
      seed: 'cluster-check',
      replicates: 10_000,
    })!
    expect(clustered.upper95 - clustered.lower95).toBeGreaterThan(unclustered.upper95 - unclustered.lower95)
  })

  test('enforces 20-learner floor and both-outcome-class requirement with explicit insufficient_data', () => {
    // 1. 19 learners (below 20-learner floor) -> insufficient_data!
    const belowFloor = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-floor-19',
      bootstrapSeed: 'seed-floor',
      targets: buildPredictiveStratumTargets({
        population: 'today',
        horizon: 'day_7',
        learnerCount: 19,
      }),
    })
    expect(belowFloor.readinessStatus).toBe('insufficient_data')
    expect(belowFloor.livePredictiveValidationStatus).toBe('not_passed_insufficient_data')
    expect(belowFloor.modelAdvicePermitted).toBe(false)
    const todayD7Below = belowFloor.strata.find(s => s.stratumKey === 'today:day_7')!
    expect(todayD7Below.status).toBe('insufficient_data')
    expect(todayD7Below.floorFailureReasons).toEqual(['below_learner_floor'])

    // 2. 25 learners but single outcome class (all passes) -> insufficient_data!
    const singleClass = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-single-class',
      bootstrapSeed: 'seed-single',
      targets: buildPredictiveStratumTargets({
        population: 'canvas',
        horizon: 'day_30',
        learnerCount: 25,
        allPasses: true,
      }),
    })
    expect(singleClass.readinessStatus).toBe('insufficient_data')
    expect(singleClass.modelAdvicePermitted).toBe(false)
    const canvasD30 = singleClass.strata.find(s => s.stratumKey === 'canvas:day_30')!
    expect(canvasD30.status).toBe('insufficient_data')
    expect(canvasD30.floorFailureReasons).toEqual(['missing_fail_outcomes'])
    expect(canvasD30.estimators.exact_teaching.rocAuc).toBeNull()
  })

  test('excludes target self-submission/form and future observations after forecastAtUtcMs from features', () => {
    const target: OfflineEvalTargetInput = {
      targetId: 't_leak_check',
      learnerKey: 'learner_01',
      targetKey: 'concept:c1:capability:cap1',
      population: 'today',
      horizon: 'day_7',
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      targetSubmissionId: 'sub_self',
      targetFormId: 'form_self',
      outcomeStatus: 'observed',
      outcomePassed: true,
      observations: [
        // Self submission (must be excluded)
        makeObservation('self', true, 1, 'instructional', { submissionId: 'sub_self' }),
        // Same form (must be excluded)
        makeObservation('same-form', true, 2, 'instructional', { formId: 'form_self' }),
        // Future availability after forecastAtUtcMs (must be excluded)
        makeObservation('future', true, 1, 'instructional', { availableAtUtcMs: BASE_TIME + 5000 }),
      ],
    }

    const report = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-leak-guard',
      bootstrapSeed: 'seed-leak',
      bootstrapReplicates: 100,
      targets: [target],
    })
    const todayD7 = report.strata.find(s => s.stratumKey === 'today:day_7')!
    // All 3 leaky observations were excluded -> exact_teaching sees `unknown` and abstains at 0.5!
    expect(todayD7.estimators.exact_teaching.uncertaintyCounts.unknown).toBe(1)
    expect(todayD7.estimators.exact_teaching.abstentionCount).toBe(1)
    expect(todayD7.estimators.exact_teaching.brierLoss).toBe(0.25)
  })

  test('Convex runner enforces #642 capability-off parity (0 DB reads) and owner-only bounded execution', async () => {
    const t = convexTest(schema, modules)

    // 1. Capability off -> returns disabled response with 0 DB reads (even without user seeded!).
    testFlags.learnerModel = false
    const disabledRes = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
      userId: OWNER,
      evaluationId: 'eval-off',
      bootstrapSeed: 'seed-off',
    })
    expect(disabledRes).toStrictEqual(LEARNER_MODEL_EVAL_DISABLED_RESPONSE)

    // 2. Capability on -> enforces Learn V2 access and runs bounded owner-scoped shadow eval with 0 live spend.
    const prevLearnV2Enabled = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      testFlags.learnerModel = true
      await expect(
        t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
          userId: OWNER,
          evaluationId: 'eval-no-access',
          bootstrapSeed: 'seed-1',
        }),
      ).rejects.toThrow(/Learn V2 access denied/u)

      await t.run(async (ctx) => {
        await seedMeasurementStorage(ctx, OWNER)
        const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER)).unique()
        if (user) {
          await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } })
        }
        else {
          await ctx.db.insert('users', {
            tokenIdentifier: OWNER,
            name: 'Eval Owner',
            learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
          })
        }
      })

      const ownerRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-owner-bounded',
        bootstrapSeed: 'seed-owner',
        bootstrapReplicates: 500,
        cutoffUtcMs: BASE_TIME,
      })
      expect(ownerRun.status).toBe('ok')
      if (ownerRun.status !== 'ok') return
      expect(ownerRun.version).toBe(LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION)
      expect(ownerRun.report.liveProviderSpendUsd).toBe(0)
      expect(ownerRun.report.readinessStatus).toBe('insufficient_data')
      expect(ownerRun.report.modelAdvicePermitted).toBe(false)

      // 3. Frozen dataset execution through `runOfflineShadowEvaluationInTx`.
      const frozenDatasetRun = await t.run(ctx =>
        runOfflineShadowEvaluationInTx(ctx, OWNER, {
          evaluationId: 'eval-frozen-tx',
          bootstrapSeed: 'seed-frozen',
          bootstrapReplicates: 1_000,
          evidenceOrigin: 'synthetic_fixture',
          frozenTargets: buildPredictiveStratumTargets({
            population: 'today',
            horizon: 'day_7',
            learnerCount: 20,
          }),
        }),
      )
      expect(frozenDatasetRun.status).toBe('ok')
      if (frozenDatasetRun.status !== 'ok') return
      expect(frozenDatasetRun.report.readinessStatus).toBe('ready_to_run')
      expect(frozenDatasetRun.report.livePredictiveValidationStatus).toBe('not_passed_synthetic_only')
      expect(frozenDatasetRun.report.modelAdvicePermitted).toBe(false)
      expect(frozenDatasetRun.report.liveProviderSpendUsd).toBe(0)
    }
    finally {
      if (prevLearnV2Enabled === undefined) {
        delete process.env.LEARN_V2_ENABLED
      }
      else {
        process.env.LEARN_V2_ENABLED = prevLearnV2Enabled
      }
    }
  })

  test('[P2-2] excludes same formId without targetFormId, requires beating neutral_prior_baseline for modelAdvicePermitted, and enforces cutoff/dispute/fence in DB runner', async () => {
    // 1. Pure harness: formId fallback excludes matching observation form even when targetFormId is omitted.
    const formTarget: OfflineEvalTargetInput = {
      targetId: 't_form_fallback',
      learnerKey: 'learner_form',
      targetKey: 'con_1:cap_1',
      population: 'today',
      horizon: 'day_7',
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      formId: 'form_B',
      outcomeStatus: 'observed',
      outcomePassed: true,
      observations: [
        makeObservation('same-form-via-formId', true, 1, 'instructional', { formId: 'form_B' }),
      ],
    }
    const formReport = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-form-fallback',
      bootstrapSeed: 'seed-form',
      bootstrapReplicates: 100,
      targets: [formTarget],
    })
    const formStratum = formReport.strata.find(s => s.stratumKey === 'today:day_7')!
    expect(formStratum.estimators.exact_teaching.uncertaintyCounts.unknown).toBe(1)
    expect(formStratum.estimators.exact_teaching.abstentionCount).toBe(1)

    // 2. Pure harness: `modelAdvicePermitted` MUST be false when beating delayed_pass_rate_baseline
    //    but NOT strictly beating neutral_prior_baseline (0.5)!
    // Construct 20 learners where delayed baseline is badly miscalibrated (predicts ~1.0 when actual is false
    // and ~0.0 when actual is true) while exact_teaching abstains (`unknown` -> 0.5, identical to neutral prior).
    const neutralTieTargets: OfflineEvalTargetInput[] = []
    for (let i = 0; i < 20; i++) {
      const passed = i % 2 === 0
      neutralTieTargets.push({
        targetId: `t_neutral_tie_${i}`,
        learnerKey: `learner_tie_${i}`,
        targetKey: 'con_tie:cap_tie',
        population: 'today',
        horizon: 'day_7',
        forecastAtUtcMs: BASE_TIME,
        activeKnowledgeResetEpoch: 0,
        outcomeStatus: 'observed',
        outcomePassed: passed,
        // Delayed observations contradict outcome (making delayed_pass_rate_baseline Brier > 0.25),
        // while exact_teaching is excluded from heldOutMeasurement -> abstains at 0.5 (ties neutral_prior_baseline)!
        observations: [
          makeObservation(`d1-${i}`, !passed, 3, 'measurement_delayed', { heldOutMeasurement: true }),
          makeObservation(`d2-${i}`, !passed, 2, 'measurement_delayed', { heldOutMeasurement: true }),
        ],
      })
    }
    const neutralTieReport = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-neutral-gate',
      bootstrapSeed: 'seed-neutral-gate',
      bootstrapReplicates: 500,
      evidenceOrigin: 'real_production_shadow',
      targets: neutralTieTargets,
    })
    const tieStratum = neutralTieReport.strata.find(s => s.stratumKey === 'today:day_7')!
    expect(tieStratum.floorPassed).toBe(true)
    expect(tieStratum.pairedComparisons.delayed_pass_rate_baseline.bootstrap?.strictlyAboveZero).toBe(true)
    expect(tieStratum.pairedComparisons.neutral_prior_baseline.bootstrap?.strictlyAboveZero).toBe(false)
    expect(tieStratum.modelAdvicePermitted).toBe(false)
    expect(neutralTieReport.modelAdvicePermitted).toBe(false)

    // 3. DB-backed runner: future response acceptedAt > cutoffUtcMs is NOT observed,
    //    disputed objectives are excluded, and active authority fence forces abstention!
    const t = convexTest(schema, modules)
    const prevLearnV2Enabled = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    testFlags.learnerModel = true
    try {
      await t.run(async (ctx) => {
        const m = await seedMeasurementStorage(ctx, OWNER)
        const existingUser = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER))
          .unique()
        if (existingUser) {
          await ctx.db.patch(existingUser._id, { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } })
        }
        else {
          await ctx.db.insert('users', {
            tokenIdentifier: OWNER,
            name: 'Eval Hardening Owner',
            learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
          })
        }

        // Seed learner model state with an active authority fence (invalidationEpoch > appliedInvalidationEpoch).
        await ctx.db.insert('learnLearnerModelState', {
          userId: OWNER,
          policyVersion: 'learn-v2.learner-model.v1',
          enabled: true,
          useEpoch: 1,
          invalidationEpoch: 3,
          appliedInvalidationEpoch: 1,
          knowledgeResetEpoch: 0,
          supportResetEpoch: 0,
          stateRevision: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - DAY,
        })

        // Seed concept + capability + approved exact mapping for primary objective.
        const conceptId = await ctx.db.insert('learnConcepts', {
          userId: OWNER,
          conceptKey: 'eval-hardening-concept',
          policyVersion: 'learn.concept-mapping.v1',
          status: 'active',
          currentRevision: 1,
          label: 'Eval Hardening Concept',
          aliases: [],
          canonicalDefinition: 'Concept for DB runner hardening verification.',
          disambiguators: [],
          inclusions: [],
          exclusions: [],
          definitionDigest: 'f'.repeat(64),
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - 10 * DAY,
        })
        const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
          userId: OWNER,
          conceptId,
          capabilityKey: 'eval-hardening-cap',
          policyVersion: 'learn.concept-mapping.v1',
          operation: 'apply',
          coverageSummary: 'Apply concept in novel context',
          exclusions: [],
          depth: 'working',
          assumptionsContext: 'standard',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          responseRequirement: 'short_text',
          scoringDemandDigest: 'a'.repeat(64),
          assessmentContractVersion: 'learn-v2.assessment.v1',
          criterionKeys: ['c1'],
          demandDigest: 'a'.repeat(64),
          createdAt: BASE_TIME - 10 * DAY,
        })
        const approvedMappingId = await ctx.db.insert('learnConceptMappings', {
          userId: OWNER,
          policyVersion: 'learn.concept-mapping.v1',
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${m.scope.objectiveId}`,
          subjectRevision: 1,
          subjectDigest: 'b'.repeat(64),
          learningVoidId: m.scope.learningVoidId,
          blueprintRevisionId: m.scope.blueprintRevisionId,
          objectiveId: m.scope.objectiveId,
          conceptId,
          conceptRevision: 1,
          capabilityId,
          capabilityDemandDigest: 'a'.repeat(64),
          relation: 'exact',
          coveredCriterionKeys: ['c1'],
          state: 'approved',
          authority: 'learner_approval',
          mappingRevision: 1,
          mappingEpoch: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - 10 * DAY,
        })

        // Seed a delayed opportunity whose response was accepted AFTER cutoffUtcMs!
        const futureResponseId = await ctx.db.insert('learnResponses', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
          deliveryGrantId: m.rows.learnAssessmentExposures,
          receiptId: m.rows.learnResponseCommandReceipts,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'today',
          contextPins: { kind: 'calibration', origin: 'today' },
          measurementContext: { status: 'not_enrolled' },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          acceptedAt: BASE_TIME + 5 * DAY,
          payloadDigest: 'c'.repeat(64),
          assistanceSnapshot: {
            ...m.assistanceSnapshot,
            state: 'unassisted',
            priorExposure: 'prospectively_unexposed',
          },
          validitySnapshot: {
            ...m.validitySnapshot,
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          currentEligibility: 'eligible',
          bodyAvailability: 'available',
          responseContractVersion: 'learn-v2.response.v1',
          disclosurePolicyVersion: 'disclosure.v1',
        })
        await ctx.db.insert('learnAssessmentOpportunities', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          delayedCheckId: 'delayed-future-accepted',
          purpose: {
            kind: 'measurement_delayed',
            assignmentId: m.rows.learnMeasurementAssignments,
            horizonDays: 7,
            clock: {
              protocolVersion: 'p.1',
              schedulingPolicyVersion: 's.1',
              anchorKind: 'sealed_cold',
              anchorEventId: 'e1',
              anchorAt: BASE_TIME - 8 * DAY,
              horizonDays: 7,
              timezone: 'UTC',
              dueLocalDate: '2026-12-01',
              dueAt: BASE_TIME - DAY,
              openAt: BASE_TIME - 2 * DAY,
              closeAt: BASE_TIME + 10 * DAY,
            },
          },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          assignmentId: m.rows.learnMeasurementAssignments,
          horizonDays: 7,
          phase: 'scored_pass',
          submissionId: futureResponseId,
          revision: 1,
          eligibilityPolicyVersion: 'eligibility.v1',
          operationalEligibility: 'eligible',
          dueAt: BASE_TIME - DAY,
          openAt: BASE_TIME - 2 * DAY,
          closeAt: BASE_TIME + 10 * DAY,
          checkSequence: 1,
          originalSlot: true,
        })

        // Also seed an earlier observed response + 2 historical knowledge observation links;
        // because the authority fence is active, exact_teaching MUST still abstain (`unavailable`)!
        const pastResponseId = await ctx.db.insert('learnResponses', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
          deliveryGrantId: m.rows.learnAssessmentExposures,
          receiptId: m.rows.learnResponseCommandReceipts,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'today',
          contextPins: { kind: 'calibration', origin: 'today' },
          measurementContext: { status: 'not_enrolled' },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          acceptedAt: BASE_TIME - DAY,
          payloadDigest: 'd'.repeat(64),
          assistanceSnapshot: {
            ...m.assistanceSnapshot,
            state: 'unassisted',
            priorExposure: 'prospectively_unexposed',
          },
          validitySnapshot: {
            ...m.validitySnapshot,
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          currentEligibility: 'eligible',
          bodyAvailability: 'available',
          responseContractVersion: 'learn-v2.response.v1',
          disclosurePolicyVersion: 'disclosure.v1',
        })
        await ctx.db.insert('learnAssessmentOpportunities', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          delayedCheckId: 'delayed-past-accepted',
          purpose: {
            kind: 'measurement_delayed',
            assignmentId: m.rows.learnMeasurementAssignments,
            horizonDays: 7,
            clock: {
              protocolVersion: 'p.1',
              schedulingPolicyVersion: 's.1',
              anchorKind: 'sealed_cold',
              anchorEventId: 'e2',
              anchorAt: BASE_TIME - 9 * DAY,
              horizonDays: 7,
              timezone: 'UTC',
              dueLocalDate: '2026-11-30',
              dueAt: BASE_TIME - 2 * DAY,
              openAt: BASE_TIME - 3 * DAY,
              closeAt: BASE_TIME + 2 * DAY,
            },
          },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          assignmentId: m.rows.learnMeasurementAssignments,
          horizonDays: 7,
          phase: 'scored_pass',
          submissionId: pastResponseId,
          revision: 1,
          eligibilityPolicyVersion: 'eligibility.v1',
          operationalEligibility: 'eligible',
          dueAt: BASE_TIME - 2 * DAY,
          openAt: BASE_TIME - 3 * DAY,
          closeAt: BASE_TIME + 2 * DAY,
          checkSequence: 2,
          originalSlot: true,
        })

        // Keep approvedMappingId referenced to test disputed exclusion right after.
        expect(approvedMappingId).toBeDefined()
      })

      const fencedRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-cutoff-fence',
        bootstrapSeed: 'seed-cutoff-fence',
        bootstrapReplicates: 100,
        cutoffUtcMs: BASE_TIME,
      })
      expect(fencedRun.status).toBe('ok')
      if (fencedRun.status !== 'ok') return
      const d7 = fencedRun.report.strata.find(s => s.stratumKey === 'today:day_7')!
      // Only the past-accepted opportunity is observed; the future-accepted one is missing!
      expect(d7.counts.totalInputCount).toBe(2)
      expect(d7.counts.observedCount).toBe(1)
      expect(d7.counts.missingCount).toBe(1)
      // Because authorityFenceActive is true, exact_teaching reports `unavailable` & abstains!
      expect(d7.estimators.exact_teaching.uncertaintyCounts.unavailable).toBe(1)
      expect(d7.estimators.exact_teaching.abstentionCount).toBe(1)

      // Now add a disputed mapping on the same objective -> objective MUST be excluded from DB runner!
      await t.run(async (ctx) => {
        const mappings = await ctx.db
          .query('learnConceptMappings')
          .withIndex('by_userId', q => q.eq('userId', OWNER))
          .take(8)
        const baseMap = mappings[0]!
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER,
          policyVersion: 'learn.concept-mapping.v1',
          subjectKind: 'blueprint_objective',
          subjectKey: `${baseMap.subjectKey}:disputed`,
          subjectRevision: 1,
          subjectDigest: 'e'.repeat(64),
          learningVoidId: baseMap.learningVoidId,
          blueprintRevisionId: baseMap.blueprintRevisionId,
          objectiveId: baseMap.objectiveId,
          conceptId: baseMap.conceptId,
          conceptRevision: 1,
          capabilityId: baseMap.capabilityId,
          capabilityDemandDigest: baseMap.capabilityDemandDigest,
          relation: 'exact',
          coveredCriterionKeys: ['c1'],
          state: 'disputed',
          authority: 'learner_dispute',
          mappingRevision: 1,
          mappingEpoch: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - DAY,
          updatedAt: BASE_TIME - DAY,
        })
      })
      const disputedRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-disputed-excluded',
        bootstrapSeed: 'seed-disputed',
        bootstrapReplicates: 100,
        cutoffUtcMs: BASE_TIME,
      })
      expect(disputedRun.status).toBe('ok')
      if (disputedRun.status !== 'ok') return
      const d7Disputed = disputedRun.report.strata.find(s => s.stratumKey === 'today:day_7')!
      expect(d7Disputed.counts.totalInputCount).toBe(0)
    }
    finally {
      if (prevLearnV2Enabled === undefined) {
        delete process.env.LEARN_V2_ENABLED
      }
      else {
        process.env.LEARN_V2_ENABLED = prevLearnV2Enabled
      }
    }
  })

  test('[Stage B P1-1 & P3-1] enforces strict < forecastAtUtcMs, targetCaseId exclusion, disputed delayed baseline abstention, historical clamp, and targetFormId formSplits', () => {
    // 1. Exact-boundary timestamps (`=== forecastAtUtcMs`) and matching `targetCaseId` are strictly excluded,
    //    and `historicalLatestEligibleAcceptedAtUtcMs >= forecastAtUtcMs` is clamped to null.
    const boundaryTarget: OfflineEvalTargetInput = {
      targetId: 't_boundary',
      learnerKey: 'learner_boundary',
      targetKey: 'con_b:cap_b',
      population: 'today',
      horizon: 'day_7',
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      targetCaseId: 'case_target_1',
      targetFormId: 'fam_1:B',
      historicalLatestEligibleAcceptedAtUtcMs: BASE_TIME,
      outcomeStatus: 'observed',
      outcomePassed: true,
      observations: [
        // Exact boundary availableAtUtcMs === forecastAtUtcMs (MUST be excluded!)
        makeObservation('eq-avail', true, 1, 'instructional', { availableAtUtcMs: BASE_TIME }),
        // Exact boundary acceptedAtUtcMs === forecastAtUtcMs (MUST be excluded!)
        makeObservation('eq-accept', true, 0, 'instructional', { acceptedAtUtcMs: BASE_TIME, availableAtUtcMs: BASE_TIME - 1000 }),
        // Same caseId as targetCaseId (MUST be excluded!)
        makeObservation('same-case', true, 2, 'instructional', { caseId: 'case_target_1' }),
      ],
    }
    const boundaryReport = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-stage-b-boundary',
      bootstrapSeed: 'seed-boundary',
      bootstrapReplicates: 100,
      targets: [boundaryTarget],
    })
    const boundaryD7 = boundaryReport.strata.find(s => s.stratumKey === 'today:day_7')!
    expect(boundaryD7.estimators.exact_teaching.uncertaintyCounts.unknown).toBe(1)
    expect(boundaryD7.estimators.exact_teaching.abstentionCount).toBe(1)
    // P3-1: `targetFormId` populates `formSplits` even when `formId` is omitted!
    expect(boundaryD7.formSplits.map(s => s.sliceKey)).toContain('fam_1:B')

    // 2. Disputed `measurement_delayed` observation in active reset epoch forces `delayed_pass_rate_baseline` to abstain (`unavailable`)!
    const disputedDelayedTarget: OfflineEvalTargetInput = {
      targetId: 't_disputed_delayed',
      learnerKey: 'learner_disputed_delayed',
      targetKey: 'con_dd:cap_dd',
      population: 'today',
      horizon: 'day_7',
      forecastAtUtcMs: BASE_TIME,
      activeKnowledgeResetEpoch: 0,
      outcomeStatus: 'observed',
      outcomePassed: true,
      observations: [
        makeObservation('valid-delayed', true, 5, 'measurement_delayed', { heldOutMeasurement: true }),
        makeObservation('disputed-delayed', false, 3, 'measurement_delayed', {
          heldOutMeasurement: true,
          status: 'disputed',
        }),
      ],
    }
    const disputedDelayedReport = evaluateLearnerModelOfflineShadow({
      evaluationId: 'eval-disputed-delayed',
      bootstrapSeed: 'seed-dd',
      bootstrapReplicates: 100,
      targets: [disputedDelayedTarget],
    })
    const ddStratum = disputedDelayedReport.strata.find(s => s.stratumKey === 'today:day_7')!
    expect(ddStratum.estimators.delayed_pass_rate_baseline.uncertaintyCounts.unavailable).toBe(1)
    expect(ddStratum.estimators.delayed_pass_rate_baseline.abstentionCount).toBe(1)
    expect(ddStratum.estimators.delayed_pass_rate_baseline.brierLoss).toBe(0.25)
  })

  test('[Stage B P1-2] DB runner fails closed on scan overflow, checks open disputes, scopes by blueprintRevisionId & active concept, and populates target metadata', async () => {
    const t = convexTest(schema, modules)
    const prevLearnV2Enabled = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    testFlags.learnerModel = true
    try {
      const seeded = await t.run(async (ctx) => {
        const m = await seedMeasurementStorage(ctx, OWNER)
        const existingUser = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER))
          .unique()
        if (existingUser) {
          await ctx.db.patch(existingUser._id, { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } })
        }
        else {
          await ctx.db.insert('users', {
            tokenIdentifier: OWNER,
            name: 'Stage B DB Eval Owner',
            learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
          })
        }

        await ctx.db.insert('learnLearnerModelState', {
          userId: OWNER,
          policyVersion: 'learn-v2.learner-model.v1',
          enabled: true,
          useEpoch: 1,
          invalidationEpoch: 1,
          appliedInvalidationEpoch: 1,
          knowledgeResetEpoch: 0,
          supportResetEpoch: 0,
          stateRevision: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - DAY,
        })

        // Active concept + capability + mapping scoped to `m.scope.blueprintRevisionId`.
        const conceptId = await ctx.db.insert('learnConcepts', {
          userId: OWNER,
          conceptKey: 'stage-b-concept',
          policyVersion: 'learn.concept-mapping.v1',
          status: 'active',
          currentRevision: 1,
          label: 'Stage B Concept',
          aliases: [],
          canonicalDefinition: 'Active concept for Stage B DB runner tests.',
          disambiguators: [],
          inclusions: [],
          exclusions: [],
          definitionDigest: 'a'.repeat(64),
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - 10 * DAY,
        })
        const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
          userId: OWNER,
          conceptId,
          capabilityKey: 'stage-b-cap',
          policyVersion: 'learn.concept-mapping.v1',
          operation: 'apply',
          coverageSummary: 'Apply concept',
          exclusions: [],
          depth: 'working',
          assumptionsContext: 'standard',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          responseRequirement: 'short_text',
          scoringDemandDigest: 'b'.repeat(64),
          assessmentContractVersion: 'learn-v2.assessment.v1',
          criterionKeys: ['c1'],
          demandDigest: 'b'.repeat(64),
          createdAt: BASE_TIME - 10 * DAY,
        })
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER,
          policyVersion: 'learn.concept-mapping.v1',
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${m.scope.objectiveId}`,
          subjectRevision: 1,
          subjectDigest: 'c'.repeat(64),
          learningVoidId: m.scope.learningVoidId,
          blueprintRevisionId: m.scope.blueprintRevisionId,
          objectiveId: m.scope.objectiveId,
          conceptId,
          conceptRevision: 1,
          capabilityId,
          capabilityDemandDigest: 'b'.repeat(64),
          relation: 'exact',
          coveredCriterionKeys: ['c1'],
          state: 'approved',
          authority: 'learner_approval',
          mappingRevision: 1,
          mappingEpoch: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 10 * DAY,
          updatedAt: BASE_TIME - 10 * DAY,
        })

        // Second blueprint revision with an ambiguous/different mapping on the SAME objectiveId
        // (must NOT pollute `m.scope.blueprintRevisionId`!).
        const bp = (await ctx.db.get(m.scope.blueprintRevisionId))!
        const otherBlueprintRevId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: OWNER,
          blueprintId: bp.blueprintId,
          learningVoidId: m.scope.learningVoidId,
          revision: 2,
          recordRevision: 1,
          status: 'draft',
          createdAt: BASE_TIME - 5 * DAY,
          updatedAt: BASE_TIME - 5 * DAY,
        })
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER,
          policyVersion: 'learn.concept-mapping.v1',
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${m.scope.objectiveId}:other-bp`,
          subjectRevision: 1,
          subjectDigest: 'd'.repeat(64),
          learningVoidId: m.scope.learningVoidId,
          blueprintRevisionId: otherBlueprintRevId,
          objectiveId: m.scope.objectiveId,
          conceptId,
          conceptRevision: 1,
          capabilityId,
          capabilityDemandDigest: 'b'.repeat(64),
          relation: 'exact',
          coveredCriterionKeys: ['c1'],
          state: 'disputed',
          authority: 'learner_dispute',
          mappingRevision: 1,
          mappingEpoch: 1,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 4 * DAY,
          updatedAt: BASE_TIME - 4 * DAY,
        })

        // Seed response with `pasteObserved: true` to test target metadata population.
        const respId = await ctx.db.insert('learnResponses', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
          deliveryGrantId: m.rows.learnAssessmentExposures,
          receiptId: m.rows.learnResponseCommandReceipts,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'today',
          contextPins: { kind: 'calibration', origin: 'today' },
          measurementContext: { status: 'not_enrolled' },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          acceptedAt: BASE_TIME - DAY,
          payloadDigest: 'e'.repeat(64),
          assistanceSnapshot: {
            ...m.assistanceSnapshot,
            state: 'unassisted',
            priorExposure: 'prospectively_unexposed',
            pasteObserved: true,
          },
          validitySnapshot: {
            ...m.validitySnapshot,
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          currentEligibility: 'eligible',
          bodyAvailability: 'available',
          responseContractVersion: 'learn-v2.response.v1',
          disclosurePolicyVersion: 'disclosure.v1',
        })
        await ctx.db.insert('learnAssessmentOpportunities', {
          ...m.base,
          ...m.scope,
          evidenceStatus: 'available',
          delayedCheckId: 'stage-b-delayed-meta',
          purpose: {
            kind: 'measurement_delayed',
            assignmentId: m.rows.learnMeasurementAssignments,
            horizonDays: 7,
            clock: {
              protocolVersion: 'p.1',
              schedulingPolicyVersion: 's.1',
              anchorKind: 'sealed_cold',
              anchorEventId: 'e-stage-b',
              anchorAt: BASE_TIME - 9 * DAY,
              horizonDays: 7,
              timezone: 'UTC',
              dueLocalDate: '2026-12-01',
              dueAt: BASE_TIME - 2 * DAY,
              openAt: BASE_TIME - 3 * DAY,
              closeAt: BASE_TIME + 2 * DAY,
            },
          },
          assessmentPins: { kind: 'measurement', itemPins: m.itemPins },
          scoringBinding: m.scoringBinding,
          assignmentId: m.rows.learnMeasurementAssignments,
          horizonDays: 7,
          phase: 'scored_pass',
          submissionId: respId,
          revision: 1,
          eligibilityPolicyVersion: 'eligibility.v1',
          operationalEligibility: 'eligible',
          dueAt: BASE_TIME - 2 * DAY,
          openAt: BASE_TIME - 3 * DAY,
          closeAt: BASE_TIME + 2 * DAY,
          checkSequence: 1,
          originalSlot: true,
        })

        return {
          conceptId,
          capabilityId,
          targetKey: buildConceptTargetKey(conceptId, capabilityId),
          expectedFormId: `${String(m.itemPins.familyId)}:${m.itemPins.formLabel}`,
          m,
        }
      })

      // 1. Disputed mapping on OTHER blueprint revision did NOT block this opportunity,
      //    AND target metadata (`startingLevel: 'working'`, `formId`, `pasteOrFocusFlagged: true`) is populated!
      const metaRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-stage-b-meta',
        bootstrapSeed: 'seed-meta',
        bootstrapReplicates: 100,
        cutoffUtcMs: BASE_TIME,
      })
      expect(metaRun.status).toBe('ok')
      if (metaRun.status !== 'ok') return
      const d7Meta = metaRun.report.strata.find(s => s.stratumKey === 'today:day_7')!
      expect(d7Meta.counts.observedCount).toBe(1)
      expect(d7Meta.startingLevelSplits.map(s => s.sliceKey)).toContain('working')
      expect(d7Meta.formSplits.map(s => s.sliceKey)).toContain(seeded.expectedFormId)
      expect(d7Meta.pasteOrFocusSensitivity.flagged.observedCount).toBe(1)
      expect(d7Meta.pasteOrFocusSensitivity.clean.observedCount).toBe(0)

      // 2. Open target dispute event causes `exact_teaching` AND `delayed_pass_rate_baseline` to abstain (`unavailable`)!
      await t.run(async (ctx) => {
        await ctx.db.insert('learnLearnerModelEvents', {
          userId: OWNER,
          policyVersion: 'learn-v2.learner-model.v1',
          sequence: 2,
          eventKind: 'evidence_disputed',
          actor: 'owner',
          reasonCode: 'learner_disputed_score',
          targetKey: seeded.targetKey,
          disputeLayer: 'knowledge',
          disputeStatus: 'open',
          idempotencyKeyHash: 'dispute-open-stage-b',
          requestDigest: 'f'.repeat(64),
          createdAt: BASE_TIME - 2 * DAY,
        })
      })
      const openDisputeRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-stage-b-dispute',
        bootstrapSeed: 'seed-dispute',
        bootstrapReplicates: 100,
        cutoffUtcMs: BASE_TIME,
      })
      expect(openDisputeRun.status).toBe('ok')
      if (openDisputeRun.status !== 'ok') return
      const d7Dispute = openDisputeRun.report.strata.find(s => s.stratumKey === 'today:day_7')!
      expect(d7Dispute.estimators.exact_teaching.uncertaintyCounts.unavailable).toBe(1)
      expect(d7Dispute.estimators.delayed_pass_rate_baseline.uncertaintyCounts.unavailable).toBe(1)

      // 3. Archiving the concept excludes the opportunity!
      await t.run(async (ctx) => {
        await ctx.db.patch(seeded.conceptId, { status: 'archived' })
      })
      const archivedConceptRun = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
        userId: OWNER,
        evaluationId: 'eval-stage-b-archived-concept',
        bootstrapSeed: 'seed-archived',
        bootstrapReplicates: 100,
        cutoffUtcMs: BASE_TIME,
      })
      expect(archivedConceptRun.status).toBe('ok')
      if (archivedConceptRun.status !== 'ok') return
      expect(archivedConceptRun.report.strata.find(s => s.stratumKey === 'today:day_7')!.counts.totalInputCount).toBe(0)

      // 4. Exceeding MAX_OWNER_MAPPINGS_SCAN (32) fails closed with LearnInputValidationError!
      await t.run(async (ctx) => {
        for (let i = 0; i < 32; i++) {
          await ctx.db.insert('learnConceptMappings', {
            userId: OWNER,
            policyVersion: 'learn.concept-mapping.v1',
            subjectKind: 'blueprint_objective',
            subjectKey: `objective:cap-overflow-${i}`,
            subjectRevision: 1,
            subjectDigest: 'b'.repeat(64),
            learningVoidId: seeded.m.scope.learningVoidId,
            blueprintRevisionId: seeded.m.scope.blueprintRevisionId,
            objectiveId: seeded.m.scope.objectiveId,
            conceptId: seeded.conceptId,
            conceptRevision: 1,
            capabilityId: seeded.capabilityId,
            capabilityDemandDigest: 'b'.repeat(64),
            relation: 'exact',
            coveredCriterionKeys: ['c1'],
            state: 'rejected',
            authority: 'learner_rejection',
            mappingRevision: 1,
            mappingEpoch: 1,
            lastEventSequence: 1,
            createdAt: BASE_TIME - DAY + i,
            updatedAt: BASE_TIME - DAY + i,
          })
        }
      })
      await expect(
        t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
          userId: OWNER,
          evaluationId: 'eval-stage-b-overflow',
          bootstrapSeed: 'seed-overflow',
          bootstrapReplicates: 100,
          cutoffUtcMs: BASE_TIME,
        }),
      ).rejects.toThrow(/exceeded bounded concept mappings cap/u)
    }
    finally {
      if (prevLearnV2Enabled === undefined) {
        delete process.env.LEARN_V2_ENABLED
      }
      else {
        process.env.LEARN_V2_ENABLED = prevLearnV2Enabled
      }
    }
  })
})
