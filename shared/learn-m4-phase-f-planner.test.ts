import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { normalizeMicroLabCanonicalUrl } from './learn-m4-microlabs'
import { LearnInputValidationError } from './learn-v2-errors'
import { LEARN_MASTERY_LADDER_RUNGS } from './learn-v2-mastery-ladder'
import {
  HAS_M4_PHASE_F_CAPABILITIES,
  LEARN_M4_PHASE_F_CAPABILITIES,
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
  LEARN_M4_PHASE_F_SUPPORTED_REPLAY_POLICY_VERSIONS,
  PHASE_F_EVIDENCE_AVAILABILITIES,
  PHASE_F_EXPOSURE_STATUSES,
  PHASE_F_MASTERY_LADDER_RUNGS,
  PHASE_F_NEXT_MOVES,
  PHASE_F_SEQUENCING_ARMS,
  assertPhaseFPlannerStandard20Clean,
  assignMilestoneSequencingArm,
  computePhaseFPlannerSnapshotDigest,
  derivePhaseFNextMove,
  derivePhaseFNextMoveDecision,
  detectPhaseFPlannerForbiddenDisclosureKeys,
  evaluatePhaseFDecisionAtPointOfUse,
  evaluatePhaseFNextMovePolicy,
  isPhaseFMilestoneSequencingExperimentEnabled,
  isPhaseFNextMovePlannerEnabled,
  isValidPhaseFSourceHttpsUrl,
  linkGraphSuccessorAssignment,
  normalizePhaseFCanonicalUrl,
  phaseFDeliveredExposureSchema,
  phaseFMilestoneAssignmentSchema,
  phaseFPlannerSnapshotSchema,
  replayPhaseFNextMoveDecision,
  serializeCanonicalPhaseFJson,
  summarizeClusteredVerifiedLearningGain,
  validateExperimentPreregistration,
  validatePhaseFDeliveredExposure,
  type PhaseFExperimentPreregistration,
  type PhaseFMilestoneAssignment,
  type PhaseFPlannedMoveDecision,
  type PhaseFPlannerSnapshot,
} from './learn-m4-phase-f-planner'

const REPO_ROOT = resolve(import.meta.dirname, '..')

const BASE_TIMESTAMP_MS = 1_765_800_000_000

function makeSnapshot(overrides: Partial<PhaseFPlannerSnapshot> = {}): PhaseFPlannerSnapshot {
  return {
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
    teachingEpochId: 'epoch-2026-12-15-a',
    opportunityId: 'opp-alg-quadratics-01',
    conceptId: 'concept-quadratics-vertex',
    masteryRung: 'practising',
    evidenceAvailability: 'available',
    recentUnassistedAttempts: 0,
    recentAssistedAttempts: 0,
    daysSinceLastPractice: 2,
    hasActiveMisconception: false,
    activeInteractiveLabAvailable: false,
    evidenceDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    capturedAtMs: BASE_TIMESTAMP_MS,
    sourceDependencies: [
      {
        canonicalUrl: 'https://open-math.example.org/algebra/quadratics/',
        sourceSnapshotId: 'src-snap-01',
      },
      {
        canonicalUrl: 'https://open-math.example.org/algebra/parabolas?lang=en&v=2',
        sourceSnapshotId: 'src-snap-02',
      },
    ],
    ...overrides,
  }
}

function makePreregistration(
  overrides: Partial<PhaseFExperimentPreregistration> = {},
): PhaseFExperimentPreregistration {
  return {
    preregistrationId: 'prereg-phase-f-today-v1',
    analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
    frozen: true,
    approvedAtMs: BASE_TIMESTAMP_MS - 86_400_000,
    protocolSurface: 'today',
    primaryOutcomeMetric: 'day_30_verified_learning_gain',
    minSampleSizePerArm: 4,
    maxAccrualCap: 40,
    minOutcomeCoverageRatio: 0.75,
    maxClusterStandardError: 0.15,
    minPracticalGainDelta: 0.05,
    ...overrides,
  }
}

function makeAssignedRecord(options: {
  learnerKey: string
  milestoneRevisionId: string
  blueprintRevisionId?: string
  measurementObjectiveId?: string
  preregistrationId?: string
  salt?: string
  assignedAtMs?: number
  forceArm?: 'fixed' | 'adaptive'
}): PhaseFMilestoneAssignment {
  const baseSalt = options.salt ?? 'phase-f-salt-2026-12'
  let attempt = 0
  while (attempt < 500) {
    const salt = options.forceArm ? `${baseSalt}-${attempt}` : baseSalt
    const res = assignMilestoneSequencingArm(
      {
        learnerKey: options.learnerKey,
        milestoneRevisionId: options.milestoneRevisionId,
        blueprintRevisionId: options.blueprintRevisionId ?? 'bp-rev-01',
        measurementObjectiveId: options.measurementObjectiveId ?? 'obj-measure-01',
        preregistrationId: options.preregistrationId ?? 'prereg-phase-f-today-v1',
        assignedAtMs: options.assignedAtMs ?? BASE_TIMESTAMP_MS,
        randomizationSalt: salt,
      },
      { bypassDefaultOffForReplayOrTest: true },
    )
    if (res.status === 'assigned' && (!options.forceArm || res.assignment.arm === options.forceArm)) {
      return res.assignment
    }
    attempt += 1
  }
  throw new Error('Failed to generate assignment for requested arm')
}

describe('M4-07A module purity, default-off capabilities, and ladder alignment', () => {
  test('ships literal false default-off capabilities and exact policy/analysis version constants', () => {
    expect(LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION).toBe('learn-v2.m4-phase-f-planner.v1')
    expect(LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION).toBe('learn-v2.m4-sequencing-exp.v1')
    expect(LEARN_M4_PHASE_F_SUPPORTED_REPLAY_POLICY_VERSIONS).toEqual([LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION])
    expect(LEARN_M4_PHASE_F_CAPABILITIES).toEqual({
      nextMovePlanner: false,
      milestoneSequencingExperiment: false,
    })
    expect(Object.isFrozen(LEARN_M4_PHASE_F_CAPABILITIES)).toBe(true)
    expect(HAS_M4_PHASE_F_CAPABILITIES).toBe(false)
    expect(isPhaseFNextMovePlannerEnabled()).toBe(false)
    expect(isPhaseFMilestoneSequencingExperimentEnabled()).toBe(false)
    expect(PHASE_F_EVIDENCE_AVAILABILITIES).toEqual([
      'available',
      'stale',
      'evidence_unavailable',
      'source_withdrawn_suppressed',
    ])
    expect(PHASE_F_NEXT_MOVES).toHaveLength(7)
    expect(PHASE_F_SEQUENCING_ARMS).toEqual(['fixed', 'adaptive'])
    expect(PHASE_F_EXPOSURE_STATUSES).toEqual([
      'delivered',
      'partial',
      'not_delivered',
      'withdrawn_suppressed',
    ])
  })

  test('aligns PHASE_F_MASTERY_LADDER_RUNGS verbatim with LEARN_MASTERY_LADDER_RUNGS', () => {
    expect(PHASE_F_MASTERY_LADDER_RUNGS).toEqual(LEARN_MASTERY_LADDER_RUNGS)
    expect(Object.isFrozen(PHASE_F_MASTERY_LADDER_RUNGS)).toBe(true)
  })

  test('module source is strictly pure (zero convex/values, Convex, Nitro, Vue, DOM, Node, eval, or Math.random)', () => {
    const rawSource = readFileSync(resolve(REPO_ROOT, 'shared/learn-m4-phase-f-planner.ts'), 'utf8')
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')

    expect(codeOnly).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
    expect(codeOnly).not.toMatch(/(?<![A-Za-z0-9_])eval\s*\(/u)
    expect(codeOnly).not.toMatch(/\bnew\s+Function\s*\(/u)
    expect(codeOnly).not.toMatch(/from\s+['"](?:convex|vue|nuxt|h3|nitropack|node:|crypto\b|fs\b|path\b)/u)
    expect(codeOnly).not.toMatch(/from\s+['"]\.\/learn-v2-mastery-ladder['"]/u)
    expect(codeOnly).not.toMatch(/\b(?:window|document|globalThis\.crypto|crypto\.subtle)\b/u)
  })

  test('canonical URL normalization matches shared/learn-m4-microlabs.ts identically', () => {
    const samples = [
      'https://OPEN-MATH.EXAMPLE.ORG/Algebra/Quadratics/',
      'https://open-math.example.org/Algebra/Quadratics///',
      'HTTPS://Open.Example.Edu:443/chapter?page=2&lang=en',
      '  https://example.org/  ',
      'not-a-valid-url/Path',
    ]
    for (const sample of samples) {
      expect(normalizePhaseFCanonicalUrl(sample)).toBe(normalizeMicroLabCanonicalUrl(sample))
    }
    expect(normalizePhaseFCanonicalUrl('not-a-valid-url/Path')).toBe('not-a-valid-url/Path')

    expect(isValidPhaseFSourceHttpsUrl('https://open-math.example.org/algebra')).toBe(true)
    expect(isValidPhaseFSourceHttpsUrl('http://open-math.example.org/algebra')).toBe(false)
    expect(isValidPhaseFSourceHttpsUrl('https://localhost/algebra')).toBe(false)
    expect(isValidPhaseFSourceHttpsUrl('https://127.0.0.1/algebra')).toBe(false)
    expect(isValidPhaseFSourceHttpsUrl('https://user:pass@example.org/algebra')).toBe(false)
    expect(isValidPhaseFSourceHttpsUrl('https://example.org/algebra#frag')).toBe(false)
  })
})

describe('Part A: Frozen Next-Move Planner (ADR-0015)', () => {
  test('computePhaseFPlannerSnapshotDigest matches FIPS 180-4 SHA-256 and is key-insertion-order invariant', () => {
    const snapA = makeSnapshot()
    const snapB = {
      sourceDependencies: [
        { sourceSnapshotId: 'src-snap-01', canonicalUrl: 'https://open-math.example.org/algebra/quadratics/' },
        { sourceSnapshotId: 'src-snap-02', canonicalUrl: 'https://open-math.example.org/algebra/parabolas?lang=en&v=2' },
      ],
      capturedAtMs: snapA.capturedAtMs,
      evidenceDigest: snapA.evidenceDigest,
      activeInteractiveLabAvailable: snapA.activeInteractiveLabAvailable,
      hasActiveMisconception: snapA.hasActiveMisconception,
      daysSinceLastPractice: snapA.daysSinceLastPractice,
      recentAssistedAttempts: snapA.recentAssistedAttempts,
      recentUnassistedAttempts: snapA.recentUnassistedAttempts,
      evidenceAvailability: snapA.evidenceAvailability,
      masteryRung: snapA.masteryRung,
      conceptId: snapA.conceptId,
      opportunityId: snapA.opportunityId,
      teachingEpochId: snapA.teachingEpochId,
      policyVersion: snapA.policyVersion,
    }

    const digestA = computePhaseFPlannerSnapshotDigest(snapA)
    const digestB = computePhaseFPlannerSnapshotDigest(snapB)

    expect(digestA).toMatch(/^[0-9a-f]{64}$/u)
    expect(digestA).toBe(digestB)

    // Verify exact FIPS 180-4 SHA-256 parity with Node's crypto implementation.
    const expectedNodeSha = createHash('sha256')
      .update(`phase-f-snapshot:v1:${serializeCanonicalPhaseFJson(snapA)}`, 'utf8')
      .digest('hex')
    expect(digestA).toBe(expectedNodeSha)

    // Mutating any single snapshot fact changes the digest.
    const modified = makeSnapshot({ recentUnassistedAttempts: 1 })
    expect(computePhaseFPlannerSnapshotDigest(modified)).not.toBe(digestA)
  })

  test('fails closed with disabled status by default when capability flag is false', () => {
    const snap = makeSnapshot()
    const defaultResult = derivePhaseFNextMove(snap)
    expect(defaultResult).toEqual({
      status: 'disabled',
      policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
      move: null,
      reasonCode: 'capability_disabled',
      snapshotDigest: null,
      teachingEpochId: snap.teachingEpochId,
      opportunityId: snap.opportunityId,
      conceptId: snap.conceptId,
      withdrawnSourceCount: 0,
      awardsMastery: false,
    })
    expect(derivePhaseFNextMoveDecision(snap, { enabled: false })).toEqual(defaultResult)
  })

  test('deterministically derives all 7 typed moves across mastery, misconception, lab, and recency states', () => {
    const cases: ReadonlyArray<{
      readonly name: string
      readonly overrides: Partial<PhaseFPlannerSnapshot>
      readonly expectedMove: typeof PHASE_F_NEXT_MOVES[number]
      readonly expectedReason: string
    }> = [
      {
        name: 'active misconception takes highest priority even on independent rung',
        overrides: { masteryRung: 'independent', hasActiveMisconception: true, activeInteractiveLabAvailable: true },
        expectedMove: 'remediation_targeted',
        expectedReason: 'active_misconception_remediation',
      },
      {
        name: 'needs_review triggers targeted remediation',
        overrides: { masteryRung: 'needs_review', hasActiveMisconception: false },
        expectedMove: 'remediation_targeted',
        expectedReason: 'needs_review_remediation',
      },
      {
        name: 'retained rung schedules spaced retrieval check',
        overrides: { masteryRung: 'retained', daysSinceLastPractice: 2 },
        expectedMove: 'spaced_retrieval_check',
        expectedReason: 'retained_spaced_retrieval',
      },
      {
        name: 'independent rung with recent practice triggers held_out_transfer_check',
        overrides: { masteryRung: 'independent', daysSinceLastPractice: 3 },
        expectedMove: 'held_out_transfer_check',
        expectedReason: 'independent_held_out_transfer',
      },
      {
        name: 'independent rung overdue (>= 7 days) triggers spaced_retrieval_check',
        overrides: { masteryRung: 'independent', daysSinceLastPractice: 7 },
        expectedMove: 'spaced_retrieval_check',
        expectedReason: 'independent_spaced_retrieval',
      },
      {
        name: 'unseen concept with no prior assisted attempts gets guided_explanation',
        overrides: { masteryRung: 'unseen', recentAssistedAttempts: 0, daysSinceLastPractice: null, activeInteractiveLabAvailable: true },
        expectedMove: 'guided_explanation',
        expectedReason: 'unseen_concept_introduction',
      },
      {
        name: 'unseen concept after assisted introduction with lab available gets interactive_microlab',
        overrides: { masteryRung: 'unseen', recentAssistedAttempts: 1, daysSinceLastPractice: 0, activeInteractiveLabAvailable: true },
        expectedMove: 'interactive_microlab',
        expectedReason: 'unseen_interactive_exploration',
      },
      {
        name: 'practising with zero attempts and no lab gets worked_example',
        overrides: { masteryRung: 'practising', recentUnassistedAttempts: 0, recentAssistedAttempts: 0, activeInteractiveLabAvailable: false },
        expectedMove: 'worked_example',
        expectedReason: 'practising_worked_example_scaffold',
      },
      {
        name: 'practising with interactive lab available and <2 unassisted gets interactive_microlab',
        overrides: { masteryRung: 'practising', recentUnassistedAttempts: 1, recentAssistedAttempts: 1, activeInteractiveLabAvailable: true },
        expectedMove: 'interactive_microlab',
        expectedReason: 'practising_interactive_microlab',
      },
      {
        name: 'practising with >=1 assisted attempt and no lab progresses to independent_practice',
        overrides: { masteryRung: 'practising', recentUnassistedAttempts: 0, recentAssistedAttempts: 1, activeInteractiveLabAvailable: false },
        expectedMove: 'independent_practice',
        expectedReason: 'practising_assisted_to_independent',
      },
      {
        name: 'practising with >=2 unassisted attempts progresses to independent_practice even when lab exists',
        overrides: { masteryRung: 'practising', recentUnassistedAttempts: 2, activeInteractiveLabAvailable: true },
        expectedMove: 'independent_practice',
        expectedReason: 'practising_ready_for_independent',
      },
      {
        name: 'practising overdue (>= 7 days) with prior unassisted attempts triggers spaced_retrieval_check',
        overrides: { masteryRung: 'practising', recentUnassistedAttempts: 1, daysSinceLastPractice: 10, activeInteractiveLabAvailable: true },
        expectedMove: 'spaced_retrieval_check',
        expectedReason: 'practising_spaced_retrieval',
      },
    ]

    const observedMoves = new Set<string>()
    for (const c of cases) {
      const snap = makeSnapshot(c.overrides)
      const result = derivePhaseFNextMove(snap, { bypassDefaultOffForReplayOrTest: true })
      expect(result.status, c.name).toBe('planned')
      if (result.status !== 'planned') continue
      expect(result.move, c.name).toBe(c.expectedMove)
      expect(result.reasonCode, c.name).toBe(c.expectedReason)
      expect(result.policyVersion).toBe(LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION)
      expect(result.snapshotDigest).toBe(computePhaseFPlannerSnapshotDigest(snap))
      expect(result.evidenceDigest).toBe(snap.evidenceDigest)
      expect(result.teachingEpochId).toBe(snap.teachingEpochId)
      expect(result.awardsMastery).toBe(false)
      expect(detectPhaseFPlannerForbiddenDisclosureKeys(result)).toEqual([])
      observedMoves.add(result.move)
    }

    // Confirm every single move in the closed 7-move set was covered.
    expect(observedMoves).toEqual(new Set(PHASE_F_NEXT_MOVES))
  })

  test('fails closed on non-available evidence and canonical rights-withdrawal URL variants', () => {
    const staleDecision = evaluatePhaseFNextMovePolicy(makeSnapshot({ evidenceAvailability: 'stale' }))
    expect(staleDecision.status).toBe('unavailable')
    expect(staleDecision.move).toBeNull()
    expect(staleDecision.reasonCode).toBe('evidence_unavailable')
    expect(staleDecision.awardsMastery).toBe(false)

    const unavailableDecision = evaluatePhaseFNextMovePolicy(makeSnapshot({ evidenceAvailability: 'evidence_unavailable' }))
    expect(unavailableDecision.status).toBe('unavailable')
    expect(unavailableDecision.reasonCode).toBe('evidence_unavailable')

    const snapshotWithdrawnFlag = evaluatePhaseFNextMovePolicy(
      makeSnapshot({ evidenceAvailability: 'source_withdrawn_suppressed' }),
    )
    expect(snapshotWithdrawnFlag.status).toBe('unavailable')
    expect(snapshotWithdrawnFlag.reasonCode).toBe('source_withdrawn_suppressed')
    expect(snapshotWithdrawnFlag.withdrawnSourceCount).toBe(1)

    // Canonical URL normalization variants: uppercase host, trailing slash difference,
    // reordered query params, and queryless path withdrawal suppressing parameterized URL.
    const urlVariants = [
      'HTTPS://OPEN-MATH.EXAMPLE.ORG/algebra/quadratics',
      'https://open-math.example.org/algebra/quadratics///',
      'https://open-math.example.org/algebra/parabolas?v=2&lang=en',
      'https://open-math.example.org/algebra/parabolas',
    ]
    for (const withdrawnUrl of urlVariants) {
      const suppressed = derivePhaseFNextMove(makeSnapshot(), {
        enabled: true,
        withdrawnCanonicalUrls: [withdrawnUrl],
      })
      expect(suppressed.status, withdrawnUrl).toBe('unavailable')
      expect(suppressed.move, withdrawnUrl).toBeNull()
      expect(suppressed.reasonCode, withdrawnUrl).toBe('source_withdrawn_suppressed')
      expect(suppressed.withdrawnSourceCount, withdrawnUrl).toBeGreaterThanOrEqual(1)
    }

    // Non-matching URL on the same host does not suppress.
    const unaffected = derivePhaseFNextMove(makeSnapshot(), {
      enabled: true,
      withdrawnCanonicalUrls: ['https://open-math.example.org/calculus/integrals'],
    })
    expect(unaffected.status).toBe('planned')
  })

  test('enforces strict .strict() schema separation and Learn Standard #20 structural isolation', () => {
    // Reject extra Learner Brief or generated activity content keys structurally.
    expect(() =>
      phaseFPlannerSnapshotSchema.parse({
        ...makeSnapshot(),
        learnerBrief: 'Learner prefers visual explanations',
      }),
    ).toThrow()

    expect(() =>
      computePhaseFPlannerSnapshotDigest({
        ...makeSnapshot(),
        activityContent: 'Solve x^2 - 4 = 0',
      }),
    ).toThrow(LearnInputValidationError)

    // Reject Learn Standard #20 forbidden disclosure keys, nested JSON, embedded strings,
    // singular/standalone grading terms, underscore-delimited IDs, and split cross-field payloads.
    const forbiddenPayloads: unknown[] = [
      { ...makeSnapshot(), answerKey: 'x = 2' },
      { ...makeSnapshot(), answerKeys: ['x = 2'] },
      { ...makeSnapshot(), expectedAnswer: 'x = 2' },
      { ...makeSnapshot(), expectedAnswers: ['x = 2'] },
      { ...makeSnapshot(), correctAnswer: 'x = 2' },
      { ...makeSnapshot(), correctAnswers: ['x = 2'] },
      { ...makeSnapshot(), modelAnswer: 'x = 2' },
      { ...makeSnapshot(), modelAnswers: ['x = 2'] },
      { ...makeSnapshot(), gradingCriteria: ['must show vertex'] },
      { ...makeSnapshot(), gradingCriterion: 'must show vertex' },
      { ...makeSnapshot(), scoringCriterion: 'complete the square' },
      { ...makeSnapshot(), scoringCriteria: ['complete the square'] },
      { ...makeSnapshot(), rubricCriterion: 'states axis' },
      { ...makeSnapshot(), rubricCriteria: ['states axis'] },
      { ...makeSnapshot(), criterion: 'exact match' },
      { ...makeSnapshot(), criteria: ['exact match'] },
      { ...makeSnapshot(), criterionResult: 'pass' },
      { ...makeSnapshot(), criterionWeight: 25 },
      { ...makeSnapshot(), criterionKey: 'crit-1' },
      { ...makeSnapshot(), criteriaKey: 'crit-1' },
      { ...makeSnapshot(), essentialCriterionKey: 'crit-1' },
      { ...makeSnapshot(), weight: 0.5 },
      { ...makeSnapshot(), weights: [0.5, 0.5] },
      { ...makeSnapshot(), tolerance: 0.01 },
      { ...makeSnapshot(), tolerances: [0.01] },
      { ...makeSnapshot(), rubric: { pass: 80 } },
      { ...makeSnapshot(), rubrics: [{ pass: 80 }] },
      { ...makeSnapshot(), heldOutPrompt: 'Unseen exam item' },
      { ...makeSnapshot(), modelSolution: 'Complete the square' },
      { conceptId: 'concept-1', note: 'answer_key: x=4' },
      { conceptId: 'concept-1', note: 'Embedded {"rubricCriteria": ["step1"]}' },
      { conceptId: 'concept-1', note: 'The correct answer is 42' },
      { conceptId: 'concept-1', note: 'The correct answers are A and B' },
      { conceptId: 'concept-1', note: 'Use criterion and weight with tolerance 0.05' },
      { conceptId: 'concept-1', note: 'Check criteria, weights, and tolerances for answerKeys' },
      // Underscore-, camelCase-, hyphen-, and colon-delimited valid IDs containing singular & plural forbidden tokens.
      { ...makeSnapshot({ conceptId: 'correctAnswers:42' }) },
      { ...makeSnapshot({ conceptId: 'correct_answers:42' }) },
      { ...makeSnapshot({ conceptId: 'expectedAnswers:07' }) },
      { ...makeSnapshot({ conceptId: 'expected_answers:07' }) },
      { ...makeSnapshot({ conceptId: 'modelAnswers:03' }) },
      { ...makeSnapshot({ conceptId: 'model_answers:03' }) },
      { ...makeSnapshot({ conceptId: 'concept-correct-answers-42' }) },
      { ...makeSnapshot({ conceptId: 'concept-grading-criteria-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-scoring-criteria-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-rubric-criteria-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-rubrics-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-tolerances-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-weight-01' }) },
      { ...makeSnapshot({ conceptId: 'concept-weights-01' }) },
      { ...makeSnapshot({ opportunityId: 'opp_answer_key_01' }) },
      { ...makeSnapshot({ opportunityId: 'opp_answer_keys_01' }) },
      { ...makeSnapshot({ conceptId: 'concept_criterion_01' }) },
      { learnerKey: 'lrn_rubric_001' },
      // Cross-field split payloads (space-joined & tightly joined).
      { opportunityId: 'answer', conceptId: 'key' },
      { opportunityId: 'correct', conceptId: 'answers' },
      { a: 'the correct', b: 'answer is 42' },
      { a: 'rub', b: 'ric' },
      { ...makeSnapshot({ opportunityId: 'answer', conceptId: 'key' }) },
    ]

    for (const payload of forbiddenPayloads) {
      expect(detectPhaseFPlannerForbiddenDisclosureKeys(payload).length).toBeGreaterThan(0)
      expect(() => assertPhaseFPlannerStandard20Clean(payload)).toThrow(LearnInputValidationError)
    }

    // Underscore-delimited IDs in real entrypoints fail closed under #20.
    expect(() =>
      derivePhaseFNextMove(makeSnapshot({ opportunityId: 'opp_answer_key_01' }), { enabled: true }),
    ).toThrow(LearnInputValidationError)
    expect(() =>
      assignMilestoneSequencingArm(
        {
          learnerKey: 'lrn_rubric_001',
          milestoneRevisionId: 'ms-rev-01',
          blueprintRevisionId: 'bp-rev-01',
          measurementObjectiveId: 'obj-m-01',
          preregistrationId: 'prereg-v1',
          assignedAtMs: BASE_TIMESTAMP_MS,
          randomizationSalt: 'salt-2026-phase-f',
        },
        { enabled: true },
      ),
    ).toThrow(LearnInputValidationError)

    // Reject circular references fail-closed.
    const circular: Record<string, unknown> = { ok: true }
    circular.self = circular
    const circularViolations = detectPhaseFPlannerForbiddenDisclosureKeys(circular)
    expect(circularViolations.some(v => v.kind === 'circular_reference')).toBe(true)

    // Even in default-off mode, #20-violating snapshots (including plural colon-delimited
    // identifiers like `correctAnswers:42` and `correct_answers:42`) are rejected fail-closed
    // on BOTH disabled (`undefined` / `false`) AND enabled paths before any output is emitted.
    expect(() =>
      derivePhaseFNextMove({
        ...makeSnapshot(),
        answerKey: 'secret',
      }),
    ).toThrow(LearnInputValidationError)

    for (const forbiddenConceptId of [
      'correctAnswers:42',
      'correct_answers:42',
      'expectedAnswers:42',
      'model_answers:42',
      'grading_criteria:42',
      'weights:42',
      'weight:42',
    ]) {
      const taintedSnapshot = makeSnapshot({ conceptId: forbiddenConceptId })
      // Disabled default (options omitted / capabilities false)
      expect(() => derivePhaseFNextMove(taintedSnapshot), `disabled default: ${forbiddenConceptId}`)
        .toThrow(LearnInputValidationError)
      // Explicitly disabled
      expect(() => derivePhaseFNextMove(taintedSnapshot, { enabled: false }), `disabled explicit: ${forbiddenConceptId}`)
        .toThrow(LearnInputValidationError)
      // Enabled
      expect(() => derivePhaseFNextMove(taintedSnapshot, { enabled: true }), `enabled: ${forbiddenConceptId}`)
        .toThrow(LearnInputValidationError)
    }

    // Benign compound words containing 'weight' as a non-bounded substring stay clean.
    const benignLightweight = derivePhaseFNextMove(
      makeSnapshot({ conceptId: 'concept-lightweight-graphs-01' }),
      { enabled: true },
    )
    expect(benignLightweight.status).toBe('planned')
  })

  test('point-of-use live-authority validation separates unstarted invalidation, admitted resume, and withdrawn fail-closed', () => {
    const snap = makeSnapshot({ masteryRung: 'practising', activeInteractiveLabAvailable: true })
    const planned = evaluatePhaseFNextMovePolicy(snap)
    expect(planned.status).toBe('planned')
    if (planned.status !== 'planned') return
    expect(planned.evidenceDigest).toBe(snap.evidenceDigest)
    expect(planned.evidenceDigest).not.toBe(planned.snapshotDigest)

    // 1. Unstarted + matching live evidenceDigest (NOT snapshotDigest), availability, epoch, and authority -> admit_decision.
    const admit = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: snap.evidenceDigest,
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
      originalActivityPinId: 'act-pin-01',
    })
    expect(admit.action).toBe('admit_decision')
    expect(admit.reasonCode).toBe('live_authority_and_snapshot_valid')
    expect(admit.requiresLinkedReplacementDecision).toBe(false)

    // 1b. Optional liveSnapshotDigest also matching admits cleanly; changed liveSnapshotDigest invalidates.
    const admitWithSnapshotDigest = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: snap.evidenceDigest,
      liveSnapshotDigest: planned.snapshotDigest,
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
    })
    expect(admitWithSnapshotDigest.action).toBe('admit_decision')
    expect(admitWithSnapshotDigest.reasonCode).toBe('live_authority_and_snapshot_valid')

    const snapshotDigestChanged = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: snap.evidenceDigest,
      liveSnapshotDigest: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
    })
    expect(snapshotDigestChanged.action).toBe('invalidate_and_replan')
    expect(snapshotDigestChanged.reasonCode).toBe('snapshot_digest_changed')
    expect(snapshotDigestChanged.requiresLinkedReplacementDecision).toBe(true)

    // 2. Unstarted + changed live evidence digest (or mismatched snapshotDigest passed as liveEvidenceDigest) -> invalidate_and_replan.
    const digestChanged = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
    })
    expect(digestChanged.action).toBe('invalidate_and_replan')
    expect(digestChanged.reasonCode).toBe('evidence_digest_changed')
    expect(digestChanged.requiresLinkedReplacementDecision).toBe(true)

    const wrongDomainDigest = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: planned.snapshotDigest,
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
    })
    expect(wrongDomainDigest.action).toBe('invalidate_and_replan')
    expect(wrongDomainDigest.reasonCode).toBe('evidence_digest_changed')

    // 3. Unstarted + changed teaching epoch -> invalidate_and_replan.
    const epochChanged = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'available',
      liveEvidenceDigest: snap.evidenceDigest,
      liveTeachingEpochId: 'epoch-2026-12-16-b',
      sourceDependencies: snap.sourceDependencies,
    })
    expect(epochChanged.action).toBe('invalidate_and_replan')
    expect(epochChanged.reasonCode).toBe('teaching_epoch_changed')

    // 4. Unstarted + stale evidence -> invalidate_and_replan.
    const staleUnstarted = evaluatePhaseFDecisionAtPointOfUse({
      decision: planned,
      workState: 'unstarted',
      liveAuthorityValid: true,
      liveEvidenceAvailability: 'stale',
      liveEvidenceDigest: snap.evidenceDigest,
      liveTeachingEpochId: planned.teachingEpochId,
      sourceDependencies: snap.sourceDependencies,
    })
    expect(staleUnstarted.action).toBe('invalidate_and_replan')
    expect(staleUnstarted.reasonCode).toBe('evidence_stale')

    // 5. Admitted or submitted + new evidence arrived, live authority still valid -> resume_original_pins.
    for (const workState of ['admitted', 'submitted'] as const) {
      const resume = evaluatePhaseFDecisionAtPointOfUse({
        decision: planned,
        workState,
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'stale',
        liveEvidenceDigest: '0000000000000000000000000000000000000000000000000000000000000000',
        liveTeachingEpochId: 'epoch-2026-12-17-c',
        sourceDependencies: snap.sourceDependencies,
        originalActivityPinId: 'act-pin-original-99',
        originalSubmissionPinId: workState === 'submitted' ? 'sub-pin-original-42' : null,
      })
      expect(resume.action).toBe('resume_original_pins')
      expect(resume.preserveOriginalPins).toBe(true)
      expect(resume.originalActivityPinId).toBe('act-pin-original-99')
      expect(resume.originalSubmissionPinId).toBe(workState === 'submitted' ? 'sub-pin-original-42' : null)
    }

    // 5b. Admitted/submitted require non-null pins before returning resume_original_pins.
    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: planned,
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: snap.sourceDependencies,
        originalActivityPinId: null,
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: planned,
        workState: 'submitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: snap.sourceDependencies,
        originalActivityPinId: 'act-pin-original-99',
        originalSubmissionPinId: null,
      }),
    ).toThrow(LearnInputValidationError)

    // 6. Withdrawn source or revoked live authority ALWAYS fails closed even on admitted/submitted work.
    for (const workState of ['unstarted', 'admitted', 'submitted'] as const) {
      const withdrawn = evaluatePhaseFDecisionAtPointOfUse(
        {
          decision: planned,
          workState,
          liveAuthorityValid: true,
          liveEvidenceAvailability: 'available',
          liveEvidenceDigest: snap.evidenceDigest,
          liveTeachingEpochId: planned.teachingEpochId,
          sourceDependencies: snap.sourceDependencies,
          originalActivityPinId: 'act-pin-original-99',
          originalSubmissionPinId: 'sub-pin-original-42',
        },
        {
          withdrawnCanonicalUrls: ['https://OPEN-MATH.EXAMPLE.ORG/algebra/quadratics'],
        },
      )
      expect(withdrawn.action).toBe('withhold_unavailable')
      expect(withdrawn.reasonCode).toBe('source_withdrawn_suppressed')
      expect(withdrawn.preserveOriginalPins).toBe(false)
      expect(withdrawn.originalActivityPinId).toBeNull()
      expect(withdrawn.originalSubmissionPinId).toBeNull()

      const revoked = evaluatePhaseFDecisionAtPointOfUse({
        decision: planned,
        workState,
        liveAuthorityValid: false,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: snap.sourceDependencies,
      })
      expect(revoked.action).toBe('withhold_unavailable')
      expect(revoked.reasonCode).toBe('live_authority_revoked')
    }

    // 7. Original frozen sourceDependencies are cryptographically bound into PhaseFPlannedMoveDecision:
    // (a) Withdrawing original source A while caller passes ONLY replacement source B or [] as live
    //     sourceDependencies MUST fail closed to source_withdrawn_suppressed (NEVER resume_original_pins).
    const replacementSourceB = [
      {
        canonicalUrl: 'https://open-math.example.org/algebra/replacement-source-b',
        sourceSnapshotId: 'src-snap-replacement-b',
      },
    ]
    for (const workState of ['unstarted', 'admitted', 'submitted'] as const) {
      for (const liveDeps of [replacementSourceB, [] as const]) {
        const suppressedViaOriginalBinding = evaluatePhaseFDecisionAtPointOfUse(
          {
            decision: planned,
            workState,
            liveAuthorityValid: true,
            liveEvidenceAvailability: 'available',
            liveEvidenceDigest: snap.evidenceDigest,
            liveTeachingEpochId: planned.teachingEpochId,
            sourceDependencies: [...liveDeps],
            originalActivityPinId: 'act-pin-original-99',
            originalSubmissionPinId: workState === 'submitted' ? 'sub-pin-original-42' : null,
          },
          {
            withdrawnCanonicalUrls: ['https://OPEN-MATH.EXAMPLE.ORG/algebra/quadratics'],
          },
        )
        expect(suppressedViaOriginalBinding.action).toBe('withhold_unavailable')
        expect(suppressedViaOriginalBinding.reasonCode).toBe('source_withdrawn_suppressed')
        expect(suppressedViaOriginalBinding.preserveOriginalPins).toBe(false)
        expect(suppressedViaOriginalBinding.originalActivityPinId).toBeNull()
        expect(suppressedViaOriginalBinding.originalSubmissionPinId).toBeNull()
        expect(suppressedViaOriginalBinding.withdrawnSourceCount).toBe(1)
      }
    }

    // (b) Tampering with decision.sourceDependencies or decision.sourceDependenciesDigest fails closed.
    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: {
          ...planned,
          sourceDependencies: replacementSourceB,
        },
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: replacementSourceB,
        originalActivityPinId: 'act-pin-original-99',
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: {
          ...planned,
          sourceDependencies: [],
        },
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: [],
        originalActivityPinId: 'act-pin-original-99',
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: {
          ...planned,
          sourceDependenciesDigest: '0000000000000000000000000000000000000000000000000000000000000000',
        },
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: snap.sourceDependencies,
        originalActivityPinId: 'act-pin-original-99',
      }),
    ).toThrow(LearnInputValidationError)

    // Mismatched optional frozenSnapshot also fails closed.
    expect(() =>
      evaluatePhaseFDecisionAtPointOfUse({
        decision: planned,
        frozenSnapshot: makeSnapshot({
          masteryRung: 'practising',
          activeInteractiveLabAvailable: true,
          sourceDependencies: replacementSourceB,
        }),
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'available',
        liveEvidenceDigest: snap.evidenceDigest,
        liveTeachingEpochId: planned.teachingEpochId,
        sourceDependencies: snap.sourceDependencies,
        originalActivityPinId: 'act-pin-original-99',
      }),
    ).toThrow(LearnInputValidationError)

    // (c) Non-withdrawn original dependencies still resume cleanly when pins and frozenSnapshot are valid.
    const cleanResumeWithSnapshot = evaluatePhaseFDecisionAtPointOfUse(
      {
        decision: planned,
        frozenSnapshot: snap,
        workState: 'admitted',
        liveAuthorityValid: true,
        liveEvidenceAvailability: 'stale',
        liveEvidenceDigest: '0000000000000000000000000000000000000000000000000000000000000000',
        liveTeachingEpochId: 'epoch-2026-12-18-d',
        sourceDependencies: replacementSourceB,
        originalActivityPinId: 'act-pin-original-99',
      },
      {
        withdrawnCanonicalUrls: ['https://open-math.example.org/calculus/unrelated'],
      },
    )
    expect(cleanResumeWithSnapshot.action).toBe('resume_original_pins')
    expect(cleanResumeWithSnapshot.preserveOriginalPins).toBe(true)
    expect(cleanResumeWithSnapshot.originalActivityPinId).toBe('act-pin-original-99')
    expect(cleanResumeWithSnapshot.withdrawnSourceCount).toBe(0)
  })

  test('exact replay verifies matching frozen snapshot/policy and fails closed on unsupported version, tamper, or drift', () => {
    const snap = makeSnapshot({ masteryRung: 'independent', daysSinceLastPractice: 2 })
    const planned = evaluatePhaseFNextMovePolicy(snap) as PhaseFPlannedMoveDecision
    expect(planned.status).toBe('planned')
    expect(planned.move).toBe('held_out_transfer_check')

    // Exact match succeeds.
    const verified = replayPhaseFNextMoveDecision(snap, planned)
    expect(verified.status).toBe('verified')
    expect(verified.exactMatch).toBe(true)
    if (verified.status === 'verified') {
      expect(verified.move).toBe('held_out_transfer_check')
      expect(verified.reasonCode).toBe('independent_held_out_transfer')
      expect(verified.actualSnapshotDigest).toBe(planned.snapshotDigest)
      expect(verified.awardsMastery).toBe(false)
    }

    // Unsupported policy version (including future v2 move/reason strings) -> unavailable cleanly without throwing.
    const unsupportedVersion = replayPhaseFNextMoveDecision(
      { ...snap, policyVersion: 'learn-v2.m4-phase-f-planner.v99' },
      {
        ...planned,
        policyVersion: 'learn-v2.m4-phase-f-planner.v99',
        move: 'socratic_dialogue_v99',
        reasonCode: 'v99_future_policy_reason',
      },
    )
    expect(unsupportedVersion.status).toBe('unavailable')
    expect(unsupportedVersion.exactMatch).toBe(false)
    expect(unsupportedVersion.move).toBeNull()
    expect(unsupportedVersion.reasonCode).toBe('unsupported_policy_version')

    // Supported v1 policy with invalid v1 move enum still fails closed with LearnInputValidationError.
    expect(() =>
      replayPhaseFNextMoveDecision(snap, {
        ...planned,
        move: 'unknown_v1_move',
      }),
    ).toThrow(LearnInputValidationError)

    // Supported v1 policy MUST include recorded evidenceDigest (omitting it fails closed).
    const { evidenceDigest: _omittedEvidenceDigest, ...plannedWithoutEvidenceDigest } = planned
    expect(() =>
      replayPhaseFNextMoveDecision(snap, plannedWithoutEvidenceDigest),
    ).toThrow(LearnInputValidationError)

    // Tampered sourceDependencies on v1 recorded decision fails closed (snapshot_digest_mismatch).
    const tamperedRecordedDeps = replayPhaseFNextMoveDecision(snap, {
      ...planned,
      sourceDependencies: [],
    })
    expect(tamperedRecordedDeps.status).toBe('unavailable')
    expect(tamperedRecordedDeps.exactMatch).toBe(false)
    expect(tamperedRecordedDeps.move).toBeNull()
    expect(tamperedRecordedDeps.reasonCode).toBe('snapshot_digest_mismatch')

    // Snapshot tampered after recording -> snapshot_digest_mismatch.
    const tamperedSnap = makeSnapshot({
      masteryRung: 'independent',
      daysSinceLastPractice: 14,
    })
    const digestMismatch = replayPhaseFNextMoveDecision(tamperedSnap, planned)
    expect(digestMismatch.status).toBe('unavailable')
    expect(digestMismatch.exactMatch).toBe(false)
    expect(digestMismatch.move).toBeNull()
    expect(digestMismatch.reasonCode).toBe('snapshot_digest_mismatch')

    // Recorded move diverged from policy output for identical digest -> replay_divergence.
    const driftedDecision: PhaseFPlannedMoveDecision = {
      ...planned,
      move: 'worked_example',
      reasonCode: 'practising_worked_example_scaffold',
    }
    const diverged = replayPhaseFNextMoveDecision(snap, driftedDecision)
    expect(diverged.status).toBe('unavailable')
    expect(diverged.exactMatch).toBe(false)
    expect(diverged.move).toBeNull()
    expect(diverged.reasonCode).toBe('replay_divergence')

    // Withdrawn source at replay time -> source_withdrawn_suppressed.
    const withdrawnReplay = replayPhaseFNextMoveDecision(snap, planned, {
      withdrawnCanonicalUrls: ['https://open-math.example.org/algebra/quadratics'],
    })
    expect(withdrawnReplay.status).toBe('unavailable')
    expect(withdrawnReplay.exactMatch).toBe(false)
    expect(withdrawnReplay.move).toBeNull()
    expect(withdrawnReplay.reasonCode).toBe('source_withdrawn_suppressed')
  })
})

describe('Part B: Milestone-Bound Sequencing Experiment (ADR-0016)', () => {
  test('stays default-off until explicitly enabled and rejects raw email PII or missing measurementObjectiveId', () => {
    const disabled = assignMilestoneSequencingArm({
      learnerKey: 'learner-0001',
      milestoneRevisionId: 'ms-rev-01',
      blueprintRevisionId: 'bp-rev-01',
      measurementObjectiveId: 'obj-m-01',
      preregistrationId: 'prereg-v1',
      assignedAtMs: BASE_TIMESTAMP_MS,
      randomizationSalt: 'salt-2026-phase-f',
    })
    expect(disabled).toEqual({
      status: 'disabled',
      reasonCode: 'capability_disabled',
      assignment: null,
    })

    // Raw email / PII in learnerKey fails closed.
    expect(() =>
      assignMilestoneSequencingArm(
        {
          learnerKey: 'alice@example.com',
          milestoneRevisionId: 'ms-rev-01',
          blueprintRevisionId: 'bp-rev-01',
          measurementObjectiveId: 'obj-m-01',
          preregistrationId: 'prereg-v1',
          assignedAtMs: BASE_TIMESTAMP_MS,
          randomizationSalt: 'salt-2026-phase-f',
        },
        { enabled: true },
      ),
    ).toThrow(LearnInputValidationError)

    // Missing or empty single pre-named measurementObjectiveId fails closed.
    expect(() =>
      assignMilestoneSequencingArm(
        {
          learnerKey: 'learner-0001',
          milestoneRevisionId: 'ms-rev-01',
          blueprintRevisionId: 'bp-rev-01',
          measurementObjectiveId: '',
          preregistrationId: 'prereg-v1',
          assignedAtMs: BASE_TIMESTAMP_MS,
          randomizationSalt: 'salt-2026-phase-f',
        },
        { enabled: true },
      ),
    ).toThrow(LearnInputValidationError)
  })

  test('deterministic randomization is 100% retry-immutable, timestamp-independent, and ~50/50 balanced over 1,000 pairs', () => {
    const first = assignMilestoneSequencingArm(
      {
        learnerKey: 'learner-0002',
        milestoneRevisionId: 'ms-rev-101',
        blueprintRevisionId: 'bp-rev-10',
        measurementObjectiveId: 'obj-pre-named-01',
        preregistrationId: 'prereg-phase-f-today-v1',
        assignedAtMs: BASE_TIMESTAMP_MS,
        randomizationSalt: 'salt-2026-12-stable',
      },
      { enabled: true },
    )
    const retryLater = assignMilestoneSequencingArm(
      {
        learnerKey: 'learner-0002',
        milestoneRevisionId: 'ms-rev-101',
        blueprintRevisionId: 'bp-rev-10',
        measurementObjectiveId: 'obj-pre-named-01',
        preregistrationId: 'prereg-phase-f-today-v1',
        assignedAtMs: BASE_TIMESTAMP_MS + 999_999,
        randomizationSalt: 'salt-2026-12-stable',
      },
      { enabled: true },
    )

    expect(first.status).toBe('assigned')
    expect(retryLater.status).toBe('assigned')
    if (first.status !== 'assigned' || retryLater.status !== 'assigned') return

    expect(first.assignment.arm).toBe(retryLater.assignment.arm)
    expect(first.assignment.assignmentId).toBe(retryLater.assignment.assignmentId)
    expect(first.assignment.assignmentDigest).toBe(retryLater.assignment.assignmentDigest)
    expect(first.assignment.predecessorAssignmentId).toBeNull()
    expect(phaseFMilestoneAssignmentSchema.parse(first.assignment)).toEqual(first.assignment)
    expect(detectPhaseFPlannerForbiddenDisclosureKeys(first.assignment)).toEqual([])

    // Empirical ~50/50 balance across 1,000 synthetic learner x milestone pairs.
    let fixedCount = 0
    let adaptiveCount = 0
    for (let learnerIdx = 0; learnerIdx < 100; learnerIdx++) {
      for (let msIdx = 0; msIdx < 10; msIdx++) {
        const res = assignMilestoneSequencingArm(
          {
            learnerKey: `lrn_synth_${String(learnerIdx).padStart(4, '0')}`,
            milestoneRevisionId: `ms-rev-${String(msIdx).padStart(3, '0')}`,
            blueprintRevisionId: 'bp-rev-2026-q4',
            measurementObjectiveId: `obj-measure-${msIdx}`,
            preregistrationId: 'prereg-phase-f-today-v1',
            assignedAtMs: BASE_TIMESTAMP_MS + learnerIdx * 1000 + msIdx,
            randomizationSalt: 'phase-f-balance-salt-v1',
          },
          { enabled: true },
        )
        expect(res.status).toBe('assigned')
        if (res.status === 'assigned') {
          if (res.assignment.arm === 'fixed') fixedCount += 1
          else adaptiveCount += 1
        }
      }
    }
    expect(fixedCount + adaptiveCount).toBe(1000)
    // 1,000 i.i.d. Bernoulli(0.5) trials: 99.99% confidence interval is ~[438, 562].
    expect(fixedCount).toBeGreaterThanOrEqual(440)
    expect(fixedCount).toBeLessThanOrEqual(560)
    expect(adaptiveCount).toBeGreaterThanOrEqual(440)
    expect(adaptiveCount).toBeLessThanOrEqual(560)
  })

  test('linkGraphSuccessorAssignment preserves original arm without re-randomizing and rejects invalid links', () => {
    const salt = 'phase-f-successor-salt-v1'
    const originalRes = assignMilestoneSequencingArm(
      {
        learnerKey: 'lrn_graph_user_01',
        milestoneRevisionId: 'ms-rev-root-01',
        blueprintRevisionId: 'bp-rev-01',
        measurementObjectiveId: 'obj-root-01',
        preregistrationId: 'prereg-phase-f-today-v1',
        assignedAtMs: BASE_TIMESTAMP_MS,
        randomizationSalt: salt,
      },
      { enabled: true },
    )
    expect(originalRes.status).toBe('assigned')
    if (originalRes.status !== 'assigned') return
    const original = originalRes.assignment

    // Find a successor milestone ID whose standalone hash would assign the OPPOSITE arm,
    // proving linkGraphSuccessorAssignment never re-randomizes.
    let oppositeSuccessorId = ''
    for (let i = 1; i <= 100; i++) {
      const candidateId = `ms-rev-succ-${i}`
      const standalone = assignMilestoneSequencingArm(
        {
          learnerKey: 'lrn_graph_user_01',
          milestoneRevisionId: candidateId,
          blueprintRevisionId: 'bp-rev-02',
          measurementObjectiveId: 'obj-succ-01',
          preregistrationId: 'prereg-phase-f-today-v1',
          assignedAtMs: BASE_TIMESTAMP_MS + 10_000,
          randomizationSalt: salt,
        },
        { enabled: true },
      )
      if (standalone.status === 'assigned' && standalone.assignment.arm !== original.arm) {
        oppositeSuccessorId = candidateId
        break
      }
    }
    expect(oppositeSuccessorId).not.toBe('')

    const linked = linkGraphSuccessorAssignment(original, {
      learnerKey: original.learnerKey,
      successorMilestoneRevisionId: oppositeSuccessorId,
      successorBlueprintRevisionId: 'bp-rev-02',
      measurementObjectiveId: 'obj-succ-01',
      linkedAtMs: BASE_TIMESTAMP_MS + 10_000,
    })

    expect(linked.arm).toBe(original.arm)
    expect(linked.predecessorAssignmentId).toBe(original.assignmentId)
    expect(linked.milestoneRevisionId).toBe(oppositeSuccessorId)
    expect(linked.assignmentId).not.toBe(original.assignmentId)

    // Cross-learner linkage rejected fail-closed.
    expect(() =>
      linkGraphSuccessorAssignment(original, {
        learnerKey: 'lrn_other_user_99',
        successorMilestoneRevisionId: oppositeSuccessorId,
        successorBlueprintRevisionId: 'bp-rev-02',
        measurementObjectiveId: 'obj-succ-01',
        linkedAtMs: BASE_TIMESTAMP_MS + 10_000,
      }),
    ).toThrow(LearnInputValidationError)

    // Self-linkage rejected fail-closed.
    expect(() =>
      linkGraphSuccessorAssignment(original, {
        learnerKey: original.learnerKey,
        successorMilestoneRevisionId: original.milestoneRevisionId,
        successorBlueprintRevisionId: 'bp-rev-02',
        measurementObjectiveId: 'obj-succ-01',
        linkedAtMs: BASE_TIMESTAMP_MS + 10_000,
      }),
    ).toThrow(LearnInputValidationError)

    // Tampered original arm or digest fails closed against computeAssignmentIdentity.
    expect(() =>
      linkGraphSuccessorAssignment(
        {
          ...original,
          arm: original.arm === 'fixed' ? 'adaptive' : 'fixed',
        },
        {
          learnerKey: original.learnerKey,
          successorMilestoneRevisionId: oppositeSuccessorId,
          successorBlueprintRevisionId: 'bp-rev-02',
          measurementObjectiveId: 'obj-succ-01',
          linkedAtMs: BASE_TIMESTAMP_MS + 10_000,
        },
      ),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      linkGraphSuccessorAssignment(
        {
          ...original,
          assignmentDigest: '0000000000000000000000000000000000000000000000000000000000000000',
        },
        {
          learnerKey: original.learnerKey,
          successorMilestoneRevisionId: oppositeSuccessorId,
          successorBlueprintRevisionId: 'bp-rev-02',
          measurementObjectiveId: 'obj-succ-01',
          linkedAtMs: BASE_TIMESTAMP_MS + 10_000,
        },
      ),
    ).toThrow(LearnInputValidationError)
  })

  test('validates separate delivered-exposure schema and enforces cross-field invariants', () => {
    const assignment = makeAssignedRecord({
      learnerKey: 'lrn_exposure_001',
      milestoneRevisionId: 'ms-rev-exp-01',
      forceArm: 'adaptive',
    })

    const delivered = validatePhaseFDeliveredExposure({
      exposureId: 'exp-01',
      assignmentId: assignment.assignmentId,
      assignmentDigest: assignment.assignmentDigest,
      learnerKey: assignment.learnerKey,
      milestoneRevisionId: assignment.milestoneRevisionId,
      analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
      exposureStatus: 'delivered',
      deliveredMove: 'interactive_microlab',
      recordedAtMs: BASE_TIMESTAMP_MS + 1_000,
      outcomeWindowClosedAtMs: BASE_TIMESTAMP_MS + 30 * 86_400_000,
    })
    expect(phaseFDeliveredExposureSchema.parse(delivered)).toEqual(delivered)

    // `not_delivered` must have `deliveredMove: null`.
    expect(() =>
      validatePhaseFDeliveredExposure({
        exposureId: 'exp-02',
        assignmentId: assignment.assignmentId,
        assignmentDigest: assignment.assignmentDigest,
        learnerKey: assignment.learnerKey,
        milestoneRevisionId: assignment.milestoneRevisionId,
        analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
        exposureStatus: 'not_delivered',
        deliveredMove: 'worked_example',
        recordedAtMs: BASE_TIMESTAMP_MS + 1_000,
        outcomeWindowClosedAtMs: null,
      }),
    ).toThrow(LearnInputValidationError)

    // `delivered` must specify a non-null `deliveredMove`.
    expect(() =>
      validatePhaseFDeliveredExposure({
        exposureId: 'exp-03',
        assignmentId: assignment.assignmentId,
        assignmentDigest: assignment.assignmentDigest,
        learnerKey: assignment.learnerKey,
        milestoneRevisionId: assignment.milestoneRevisionId,
        analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
        exposureStatus: 'delivered',
        deliveredMove: null,
        recordedAtMs: BASE_TIMESTAMP_MS + 1_000,
        outcomeWindowClosedAtMs: null,
      }),
    ).toThrow(LearnInputValidationError)
  })

  test('validateExperimentPreregistration rejects unfrozen, out-of-range, and non-finite bounds fail-closed', () => {
    const valid = validateExperimentPreregistration(makePreregistration())
    expect(valid.frozen).toBe(true)
    expect(Object.isFrozen(valid)).toBe(true)

    expect(() =>
      validateExperimentPreregistration({
        ...makePreregistration(),
        frozen: false,
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      validateExperimentPreregistration({
        ...makePreregistration(),
        minSampleSizePerArm: 20,
        maxAccrualCap: 30, // < 2 * 20
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      validateExperimentPreregistration({
        ...makePreregistration(),
        minOutcomeCoverageRatio: Number.NaN,
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      validateExperimentPreregistration({
        ...makePreregistration(),
        maxClusterStandardError: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      validateExperimentPreregistration({
        ...makePreregistration(),
        minPracticalGainDelta: 0,
      }),
    ).toThrow(LearnInputValidationError)
  })

  test('retains untreated and missing-outcome assignments in ITT denominator and verifies learner-clustered Day-30 VLG math & CR1 SE', () => {
    const prereg = makePreregistration({
      minSampleSizePerArm: 4,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.75,
      maxClusterStandardError: 0.2,
      minPracticalGainDelta: 0.1,
    })

    // 4 learners in adaptive, 4 learners in fixed; each arm has 4 assigned rows:
    // 3 delivered with observed outcomes + 1 not_delivered with missing outcome (75% coverage).
    const fixedValues: ReadonlyArray<{ learner: string, ms: string, gain: number | null, status: 'delivered' | 'not_delivered' | 'withdrawn_suppressed' }> = [
      { learner: 'lrn_fixed_001', ms: 'ms-f-1', gain: 0.20, status: 'delivered' },
      { learner: 'lrn_fixed_001', ms: 'ms-f-2', gain: 0.24, status: 'delivered' },
      { learner: 'lrn_fixed_002', ms: 'ms-f-3', gain: 0.34, status: 'delivered' },
      { learner: 'lrn_fixed_003', ms: 'ms-f-4', gain: null, status: 'not_delivered' },
    ]
    const adaptiveValues: ReadonlyArray<{ learner: string, ms: string, gain: number | null, status: 'delivered' | 'not_delivered' | 'withdrawn_suppressed' }> = [
      { learner: 'lrn_adapt_001', ms: 'ms-a-1', gain: 0.42, status: 'delivered' },
      { learner: 'lrn_adapt_001', ms: 'ms-a-2', gain: 0.46, status: 'delivered' },
      { learner: 'lrn_adapt_002', ms: 'ms-a-3', gain: 0.56, status: 'delivered' },
      { learner: 'lrn_adapt_003', ms: 'ms-a-4', gain: null, status: 'withdrawn_suppressed' },
    ]

    const records = [
      ...fixedValues.map((row, idx) => {
        const assignment = makeAssignedRecord({
          learnerKey: row.learner,
          milestoneRevisionId: row.ms,
          forceArm: 'fixed',
        })
        return {
          assignment,
          exposure: {
            exposureId: `exp-f-${idx}`,
            assignmentId: assignment.assignmentId,
            assignmentDigest: assignment.assignmentDigest,
            learnerKey: assignment.learnerKey,
            milestoneRevisionId: assignment.milestoneRevisionId,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            exposureStatus: row.status,
            deliveredMove: row.status === 'delivered' ? ('worked_example' as const) : null,
            recordedAtMs: BASE_TIMESTAMP_MS + 1000,
            outcomeWindowClosedAtMs: BASE_TIMESTAMP_MS + 30 * 86_400_000,
          },
          day30VerifiedLearningGain: row.gain,
          outcomeWindowClosed: true,
        }
      }),
      ...adaptiveValues.map((row, idx) => {
        const assignment = makeAssignedRecord({
          learnerKey: row.learner,
          milestoneRevisionId: row.ms,
          forceArm: 'adaptive',
        })
        return {
          assignment,
          exposure: {
            exposureId: `exp-a-${idx}`,
            assignmentId: assignment.assignmentId,
            assignmentDigest: assignment.assignmentDigest,
            learnerKey: assignment.learnerKey,
            milestoneRevisionId: assignment.milestoneRevisionId,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            exposureStatus: row.status,
            deliveredMove: row.status === 'delivered' ? ('interactive_microlab' as const) : null,
            recordedAtMs: BASE_TIMESTAMP_MS + 1000,
            outcomeWindowClosedAtMs: BASE_TIMESTAMP_MS + 30 * 86_400_000,
          },
          day30VerifiedLearningGain: row.gain,
          outcomeWindowClosed: true,
        }
      }),
    ]

    const summary = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records,
    })

    // ITT denominator retains not_delivered and withdrawn_suppressed missing-outcome rows.
    expect(summary.totalAssignedCount).toBe(8)
    expect(summary.totalObservedOutcomeCount).toBe(6)
    expect(summary.totalMissingOutcomeCount).toBe(2)
    expect(summary.overallOutcomeCoverageRatio).toBeCloseTo(0.75, 10)
    expect(summary.totalLearnerClusterCount).toBe(6)
    expect(summary.observedLearnerClusterCount).toBe(4)

    expect(summary.arms.fixed.assignedCount).toBe(4)
    expect(summary.arms.fixed.observedOutcomeCount).toBe(3)
    expect(summary.arms.fixed.missingOutcomeCount).toBe(1)
    expect(summary.arms.fixed.notDeliveredCount).toBe(1)
    expect(summary.arms.fixed.outcomeCoverageRatio).toBeCloseTo(0.75, 10)
    expect(summary.arms.fixed.learnerClusterCount).toBe(3)
    expect(summary.arms.fixed.observedLearnerClusterCount).toBe(2)

    expect(summary.arms.adaptive.assignedCount).toBe(4)
    expect(summary.arms.adaptive.observedOutcomeCount).toBe(3)
    expect(summary.arms.adaptive.missingOutcomeCount).toBe(1)
    expect(summary.arms.adaptive.withdrawnSuppressedCount).toBe(1)
    expect(summary.arms.adaptive.outcomeCoverageRatio).toBeCloseTo(0.75, 10)

    // Hand-verified math:
    // fixed observed: [0.20, 0.24, 0.34] -> mean = 0.78 / 3 = 0.26
    // adaptive observed: [0.42, 0.46, 0.56] -> mean = 1.44 / 3 = 0.48
    // meanGainDifference = 0.48 - 0.26 = 0.22
    expect(summary.arms.fixed.meanVerifiedLearningGain).toBeCloseTo(0.26, 10)
    expect(summary.arms.adaptive.meanVerifiedLearningGain).toBeCloseTo(0.48, 10)
    expect(summary.meanGainDifference).toBeCloseTo(0.22, 10)

    // Hand-verified Liang-Zeger CR1 cluster scores (G = 4 observed clusters):
    // lrn_adapt_001: ((0.42 - 0.48) + (0.46 - 0.48)) / 3 = -0.08 / 3
    // lrn_adapt_002: (0.56 - 0.48) / 3 = +0.08 / 3
    // lrn_fixed_001: -((0.20 - 0.26) + (0.24 - 0.26)) / 3 = +0.08 / 3
    // lrn_fixed_002: -(0.34 - 0.26) / 3 = -0.08 / 3
    // sum(psi^2) = 4 * (0.08 / 3)^2
    // var = (4 / 3) * 4 * (0.08 / 3)^2 = (16 / 3) * (0.0064 / 9) = 0.1024 / 27
    const expectedClusterSe = Math.sqrt((4 / 3) * 4 * ((0.08 / 3) ** 2))
    expect(summary.clusterStandardError).toBeCloseTo(expectedClusterSe, 10)

    // Confirm all preregistration gates pass -> practical_gain_met.
    expect(summary.gates).toEqual({
      meetsMinSampleSizePerArm: true,
      withinAccrualCap: true,
      meetsOutcomeCoverageFloor: true,
      meetsPrecisionFloor: true,
      meetsMinimumPracticalGain: true,
    })
    expect(summary.readinessStatus).toBe('practical_gain_met')
  })

  test('cluster-robust SE is invariant to within-learner replication and enforces every preregistration gate', () => {
    const prereg = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 100,
      minOutcomeCoverageRatio: 0.8,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.05,
    })

    // Build 1x vs 3x repeated identical milestone outcomes per learner:
    // cluster-robust SE must remain IDENTICAL (proving clustering by learnerKey rather than naive unclustered SE).
    const buildReplicatedRecords = (reps: number) => {
      const specs: ReadonlyArray<{ learner: string, arm: 'fixed' | 'adaptive', gain: number }> = [
        { learner: 'lrn_rep_f1', arm: 'fixed', gain: 0.10 },
        { learner: 'lrn_rep_f2', arm: 'fixed', gain: 0.30 },
        { learner: 'lrn_rep_a1', arm: 'adaptive', gain: 0.25 },
        { learner: 'lrn_rep_a2', arm: 'adaptive', gain: 0.45 },
      ]
      const out = []
      for (const spec of specs) {
        for (let r = 0; r < reps; r++) {
          const assignment = makeAssignedRecord({
            learnerKey: spec.learner,
            milestoneRevisionId: `ms-${spec.learner}-${r}`,
            forceArm: spec.arm,
          })
          out.push({
            assignment,
            exposure: null,
            day30VerifiedLearningGain: spec.gain,
            outcomeWindowClosed: true,
          })
        }
      }
      return out
    }

    const once = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: buildReplicatedRecords(1),
    })
    const tripled = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: buildReplicatedRecords(3),
    })

    expect(once.meanGainDifference).toBeCloseTo(0.15, 10)
    expect(tripled.meanGainDifference).toBeCloseTo(0.15, 10)
    expect(once.clusterStandardError).not.toBeNull()
    expect(tripled.clusterStandardError).toBeCloseTo(once.clusterStandardError!, 10)

    // Gate check 1: insufficient_coverage when missing ITT outcomes drop ratio below floor.
    const highCoveragePrereg = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.9,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.05,
    })
    const recordsWithMissing = buildReplicatedRecords(1).map((rec, idx) =>
      idx === 0 ? { ...rec, day30VerifiedLearningGain: null } : rec,
    )
    const coverageFailed = summarizeClusteredVerifiedLearningGain({
      preregistration: highCoveragePrereg,
      records: recordsWithMissing,
    })
    expect(coverageFailed.gates.meetsOutcomeCoverageFloor).toBe(false)
    expect(coverageFailed.readinessStatus).toBe('insufficient_coverage')

    // Gate check 2: accrual_cap_exceeded.
    const tightCap = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 4,
      minOutcomeCoverageRatio: 0.5,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.05,
    })
    const capExceeded = summarizeClusteredVerifiedLearningGain({
      preregistration: tightCap,
      records: buildReplicatedRecords(2), // 8 > 4
    })
    expect(capExceeded.gates.withinAccrualCap).toBe(false)
    expect(capExceeded.readinessStatus).toBe('accrual_cap_exceeded')

    // Gate check 3: insufficient_precision when SE exceeds ceiling.
    const tightPrecision = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.5,
      maxClusterStandardError: 0.01,
      minPracticalGainDelta: 0.05,
    })
    const precisionFailed = summarizeClusteredVerifiedLearningGain({
      preregistration: tightPrecision,
      records: buildReplicatedRecords(1),
    })
    expect(precisionFailed.gates.meetsPrecisionFloor).toBe(false)
    expect(precisionFailed.readinessStatus).toBe('insufficient_precision')

    // Gate check 4: practical_gain_not_met when mean difference < minPracticalGainDelta.
    const highDelta = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.5,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.25,
    })
    const gainNotMet = summarizeClusteredVerifiedLearningGain({
      preregistration: highDelta,
      records: buildReplicatedRecords(1),
    })
    expect(gainNotMet.gates.meetsMinimumPracticalGain).toBe(false)
    expect(gainNotMet.readinessStatus).toBe('practical_gain_not_met')

    // Finite numeric guard: rejects NaN / Infinity / out-of-range VLG fail-closed.
    const badRecord = { ...buildReplicatedRecords(1)[0]!, day30VerifiedLearningGain: Number.NaN }
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: prereg,
        records: [badRecord],
      }),
    ).toThrow(LearnInputValidationError)

    // Duplicate assignmentId rejected fail-closed.
    const sample = buildReplicatedRecords(1)[0]!
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: prereg,
        records: [sample, sample],
      }),
    ).toThrow(LearnInputValidationError)
  })

  test('handles cross-arm within-learner clustering, empty population, and single-cluster boundary with finite guards', () => {
    const prereg = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.5,
      maxClusterStandardError: 0.1,
      minPracticalGainDelta: 0.1,
    })

    // Empty population fails closed to insufficient_sample with zero NaN/Infinity.
    const emptySummary = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: [],
    })
    expect(emptySummary.totalAssignedCount).toBe(0)
    expect(emptySummary.overallOutcomeCoverageRatio).toBe(0)
    expect(emptySummary.meanGainDifference).toBeNull()
    expect(emptySummary.clusterStandardError).toBeNull()
    expect(emptySummary.readinessStatus).toBe('insufficient_sample')

    // Single learner contributing all observations across both arms (G = 1):
    // cannot divide by G - 1 = 0, so clusterStandardError is null and precision gate is false.
    const singleLearnerRecords = [
      {
        assignment: makeAssignedRecord({ learnerKey: 'lrn_solo_001', milestoneRevisionId: 'ms-s-1', forceArm: 'fixed' }),
        exposure: null,
        day30VerifiedLearningGain: 0.2,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'lrn_solo_001', milestoneRevisionId: 'ms-s-2', forceArm: 'fixed' }),
        exposure: null,
        day30VerifiedLearningGain: 0.3,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'lrn_solo_001', milestoneRevisionId: 'ms-s-3', forceArm: 'adaptive' }),
        exposure: null,
        day30VerifiedLearningGain: 0.5,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'lrn_solo_001', milestoneRevisionId: 'ms-s-4', forceArm: 'adaptive' }),
        exposure: null,
        day30VerifiedLearningGain: 0.6,
        outcomeWindowClosed: true,
      },
    ]
    const singleSummary = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: singleLearnerRecords,
    })
    expect(singleSummary.observedLearnerClusterCount).toBe(1)
    expect(singleSummary.meanGainDifference).toBeCloseTo(0.3, 10)
    expect(singleSummary.clusterStandardError).toBeNull()
    expect(singleSummary.gates.meetsPrecisionFloor).toBe(false)
    expect(singleSummary.readinessStatus).toBe('insufficient_precision')

    // Cross-arm within-learner paired contrast: each learner has baseline u_c on fixed
    // and u_c + 0.12 on adaptive. CR1 estimator captures within-learner cross-arm covariance -> SE = 0.
    const baselines = [0.1, 0.35, 0.6]
    const pairedRecords = baselines.flatMap((u, idx) => [
      {
        assignment: makeAssignedRecord({
          learnerKey: `lrn_paired_${String(idx).padStart(3, '0')}`,
          milestoneRevisionId: `ms-pair-f-${idx}`,
          forceArm: 'fixed',
        }),
        exposure: null,
        day30VerifiedLearningGain: u,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({
          learnerKey: `lrn_paired_${String(idx).padStart(3, '0')}`,
          milestoneRevisionId: `ms-pair-a-${idx}`,
          forceArm: 'adaptive',
        }),
        exposure: null,
        day30VerifiedLearningGain: u + 0.12,
        outcomeWindowClosed: true,
      },
    ])
    const pairedSummary = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: pairedRecords,
    })
    expect(pairedSummary.observedLearnerClusterCount).toBe(3)
    expect(pairedSummary.meanGainDifference).toBeCloseTo(0.12, 10)
    expect(pairedSummary.clusterStandardError).toBeCloseTo(0, 10)
    expect(pairedSummary.readinessStatus).toBe('practical_gain_met')
  })

  test('prevents CR1 false-zero SE with 1 learner per arm, enforces ITT open-window/dedup invariants, and guards outer wrapper #20', () => {
    const prereg = makePreregistration({
      minSampleSizePerArm: 4,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.75,
      maxClusterStandardError: 0.15,
      minPracticalGainDelta: 0.05,
    })

    // 1. Regression for CR1 false-zero SE: 1 learner (4 milestones) in fixed and 1 different learner (4 milestones) in adaptive.
    // Even with 2 total observed clusters and a +0.30 mean gain difference, each arm has only 1 observed cluster,
    // so clusterStandardError MUST be null and readinessStatus MUST NEVER be 'practical_gain_met'.
    const oneLearnerPerArmRecords = [
      ...[0.18, 0.20, 0.22, 0.20].map((gain, idx) => ({
        assignment: makeAssignedRecord({
          learnerKey: 'learner-fixed-01',
          milestoneRevisionId: `ms-one-f-${idx}`,
          forceArm: 'fixed',
        }),
        exposure: null,
        day30VerifiedLearningGain: gain,
        outcomeWindowClosed: true,
      })),
      ...[0.48, 0.50, 0.52, 0.50].map((gain, idx) => ({
        assignment: makeAssignedRecord({
          learnerKey: 'learner-adapt-01',
          milestoneRevisionId: `ms-one-a-${idx}`,
          forceArm: 'adaptive',
        }),
        exposure: null,
        day30VerifiedLearningGain: gain,
        outcomeWindowClosed: true,
      })),
    ]
    const onePerArmSummary = summarizeClusteredVerifiedLearningGain({
      preregistration: prereg,
      records: oneLearnerPerArmRecords,
    })
    expect(onePerArmSummary.observedLearnerClusterCount).toBe(2)
    expect(onePerArmSummary.arms.fixed.observedLearnerClusterCount).toBe(1)
    expect(onePerArmSummary.arms.adaptive.observedLearnerClusterCount).toBe(1)
    expect(onePerArmSummary.meanGainDifference).toBeCloseTo(0.30, 10)
    expect(onePerArmSummary.clusterStandardError).toBeNull()
    expect(onePerArmSummary.gates.meetsPrecisionFloor).toBe(false)
    expect(onePerArmSummary.readinessStatus).toBe('insufficient_precision')
    expect(onePerArmSummary.readinessStatus).not.toBe('practical_gain_met')

    // 2. Cross-field consistency between outcomeWindowClosed and exposure.outcomeWindowClosedAtMs.
    const openAssign = makeAssignedRecord({
      learnerKey: 'learner-open-001',
      milestoneRevisionId: 'ms-open-01',
      forceArm: 'adaptive',
    })
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: prereg,
        records: [{
          assignment: openAssign,
          exposure: {
            exposureId: 'exp-open-bad-1',
            assignmentId: openAssign.assignmentId,
            assignmentDigest: openAssign.assignmentDigest,
            learnerKey: openAssign.learnerKey,
            milestoneRevisionId: openAssign.milestoneRevisionId,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            exposureStatus: 'delivered',
            deliveredMove: 'interactive_microlab',
            recordedAtMs: BASE_TIMESTAMP_MS + 1000,
            outcomeWindowClosedAtMs: BASE_TIMESTAMP_MS + 30 * 86_400_000,
          },
          day30VerifiedLearningGain: null,
          outcomeWindowClosed: false,
        }],
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: prereg,
        records: [{
          assignment: openAssign,
          exposure: {
            exposureId: 'exp-closed-bad-1',
            assignmentId: openAssign.assignmentId,
            assignmentDigest: openAssign.assignmentDigest,
            learnerKey: openAssign.learnerKey,
            milestoneRevisionId: openAssign.milestoneRevisionId,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            exposureStatus: 'delivered',
            deliveredMove: 'interactive_microlab',
            recordedAtMs: BASE_TIMESTAMP_MS + 1000,
            outcomeWindowClosedAtMs: null,
          },
          day30VerifiedLearningGain: 0.4,
          outcomeWindowClosed: true,
        }],
      }),
    ).toThrow(LearnInputValidationError)

    // 3. Open-window records (outcomeWindowClosed === false) are segregated into openWindowExcludedCount
    // and NEVER folded into closed-window ITT assignedCount, denominator, or mean VLG.
    const closedPrereg = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 20,
      minOutcomeCoverageRatio: 0.75,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.05,
    })
    const closedRecords = [
      {
        assignment: makeAssignedRecord({ learnerKey: 'learner-f-0001', milestoneRevisionId: 'ms-cl-f1', forceArm: 'fixed' }),
        exposure: null,
        day30VerifiedLearningGain: 0.20,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'learner-f-0002', milestoneRevisionId: 'ms-cl-f2', forceArm: 'fixed' }),
        exposure: null,
        day30VerifiedLearningGain: 0.30,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'learner-a-0001', milestoneRevisionId: 'ms-cl-a1', forceArm: 'adaptive' }),
        exposure: null,
        day30VerifiedLearningGain: 0.40,
        outcomeWindowClosed: true,
      },
      {
        assignment: makeAssignedRecord({ learnerKey: 'learner-a-0002', milestoneRevisionId: 'ms-cl-a2', forceArm: 'adaptive' }),
        exposure: null,
        day30VerifiedLearningGain: 0.50,
        outcomeWindowClosed: true,
      },
    ]
    const openFixedAssign = makeAssignedRecord({
      learnerKey: 'learner-open-f01',
      milestoneRevisionId: 'ms-open-f1',
      forceArm: 'fixed',
    })
    const openAdaptiveAssign = makeAssignedRecord({
      learnerKey: 'learner-open-a01',
      milestoneRevisionId: 'ms-open-a1',
      forceArm: 'adaptive',
    })
    const withOpenWindows = summarizeClusteredVerifiedLearningGain({
      preregistration: closedPrereg,
      records: [
        ...closedRecords,
        {
          assignment: openFixedAssign,
          exposure: {
            exposureId: 'exp-open-f1',
            assignmentId: openFixedAssign.assignmentId,
            assignmentDigest: openFixedAssign.assignmentDigest,
            learnerKey: openFixedAssign.learnerKey,
            milestoneRevisionId: openFixedAssign.milestoneRevisionId,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            exposureStatus: 'delivered',
            deliveredMove: 'worked_example',
            recordedAtMs: BASE_TIMESTAMP_MS + 1000,
            outcomeWindowClosedAtMs: null,
          },
          day30VerifiedLearningGain: 0.99,
          outcomeWindowClosed: false,
        },
        {
          assignment: openAdaptiveAssign,
          exposure: null,
          day30VerifiedLearningGain: null,
          outcomeWindowClosed: false,
        },
      ],
    })
    expect(withOpenWindows.totalEnrolledAssignmentCount).toBe(6)
    expect(withOpenWindows.totalAssignedCount).toBe(4)
    expect(withOpenWindows.openWindowExcludedCount).toBe(2)
    expect(withOpenWindows.arms.fixed.assignedCount).toBe(2)
    expect(withOpenWindows.arms.fixed.openWindowExcludedCount).toBe(1)
    expect(withOpenWindows.arms.adaptive.assignedCount).toBe(2)
    expect(withOpenWindows.arms.adaptive.openWindowExcludedCount).toBe(1)
    expect(withOpenWindows.arms.fixed.meanVerifiedLearningGain).toBeCloseTo(0.25, 10)
    expect(withOpenWindows.arms.adaptive.meanVerifiedLearningGain).toBeCloseTo(0.45, 10)
    expect(withOpenWindows.meanGainDifference).toBeCloseTo(0.20, 10)
    expect(withOpenWindows.overallOutcomeCoverageRatio).toBeCloseTo(1, 10)

    // 3b. Open-window assignments STILL count against preregistration maxAccrualCap:
    // Cap = 4, 4 closed assignments + 1 open assignment = 5 total enrolled > 4 -> withinAccrualCap === false
    // and readinessStatus === 'accrual_cap_exceeded' (NEVER 'practical_gain_met'), while closed-window
    // ITT denominators and means still exclude the open assignment.
    const capFourPrereg = makePreregistration({
      minSampleSizePerArm: 2,
      maxAccrualCap: 4,
      minOutcomeCoverageRatio: 0.75,
      maxClusterStandardError: 0.5,
      minPracticalGainDelta: 0.05,
    })
    const baselineFourClosed = summarizeClusteredVerifiedLearningGain({
      preregistration: capFourPrereg,
      records: closedRecords,
    })
    expect(baselineFourClosed.totalEnrolledAssignmentCount).toBe(4)
    expect(baselineFourClosed.gates.withinAccrualCap).toBe(true)
    expect(baselineFourClosed.readinessStatus).toBe('practical_gain_met')

    const fourClosedPlusOneOpen = summarizeClusteredVerifiedLearningGain({
      preregistration: capFourPrereg,
      records: [
        ...closedRecords,
        {
          assignment: openAdaptiveAssign,
          exposure: null,
          day30VerifiedLearningGain: null,
          outcomeWindowClosed: false,
        },
      ],
    })
    expect(fourClosedPlusOneOpen.totalEnrolledAssignmentCount).toBe(5)
    expect(fourClosedPlusOneOpen.totalAssignedCount).toBe(4)
    expect(fourClosedPlusOneOpen.openWindowExcludedCount).toBe(1)
    expect(fourClosedPlusOneOpen.arms.fixed.assignedCount).toBe(2)
    expect(fourClosedPlusOneOpen.arms.adaptive.assignedCount).toBe(2)
    expect(fourClosedPlusOneOpen.arms.fixed.meanVerifiedLearningGain).toBeCloseTo(0.25, 10)
    expect(fourClosedPlusOneOpen.arms.adaptive.meanVerifiedLearningGain).toBeCloseTo(0.45, 10)
    expect(fourClosedPlusOneOpen.overallOutcomeCoverageRatio).toBeCloseTo(1, 10)
    expect(fourClosedPlusOneOpen.gates.withinAccrualCap).toBe(false)
    expect(fourClosedPlusOneOpen.readinessStatus).toBe('accrual_cap_exceeded')
    expect(fourClosedPlusOneOpen.readinessStatus).not.toBe('practical_gain_met')

    // 3c. ITT rejects any assignment whose arm contradicts its deterministic (assignmentId, assignmentDigest)
    // identity — both with exposure: null AND with non-null exposure (and even on open-window rows).
    const legitimateFixed = makeAssignedRecord({
      learnerKey: 'learner-tamper-01',
      milestoneRevisionId: 'ms-tamper-01',
      forceArm: 'fixed',
    })
    const flippedArmAssignment: PhaseFMilestoneAssignment = {
      ...legitimateFixed,
      arm: 'adaptive',
    }
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: [
          {
            assignment: flippedArmAssignment,
            exposure: null,
            day30VerifiedLearningGain: 0.45,
            outcomeWindowClosed: true,
          },
        ],
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: [
          {
            assignment: flippedArmAssignment,
            exposure: {
              exposureId: 'exp-tamper-01',
              assignmentId: legitimateFixed.assignmentId,
              assignmentDigest: legitimateFixed.assignmentDigest,
              learnerKey: legitimateFixed.learnerKey,
              milestoneRevisionId: legitimateFixed.milestoneRevisionId,
              analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
              exposureStatus: 'delivered',
              deliveredMove: 'interactive_microlab',
              recordedAtMs: BASE_TIMESTAMP_MS + 1000,
              outcomeWindowClosedAtMs: BASE_TIMESTAMP_MS + 30 * 86_400_000,
            },
            day30VerifiedLearningGain: 0.45,
            outcomeWindowClosed: true,
          },
        ],
      }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: [
          {
            assignment: {
              ...legitimateFixed,
              assignmentDigest: '0000000000000000000000000000000000000000000000000000000000000000',
            },
            exposure: null,
            day30VerifiedLearningGain: null,
            outcomeWindowClosed: false,
          },
        ],
      }),
    ).toThrow(LearnInputValidationError)

    // 4. Duplicate (learnerKey, milestoneRevisionId, analysisVersion) randomization unit with distinct assignmentIds fails closed.
    const dupUnitA = makeAssignedRecord({
      learnerKey: 'learner-dup-0001',
      milestoneRevisionId: 'ms-dup-01',
      blueprintRevisionId: 'bp-rev-01',
      forceArm: 'fixed',
    })
    const dupUnitB = makeAssignedRecord({
      learnerKey: 'learner-dup-0001',
      milestoneRevisionId: 'ms-dup-01',
      blueprintRevisionId: 'bp-rev-02',
      forceArm: 'adaptive',
    })
    expect(dupUnitA.assignmentId).not.toBe(dupUnitB.assignmentId)
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: [
          { assignment: dupUnitA, exposure: null, day30VerifiedLearningGain: 0.2, outcomeWindowClosed: true },
          { assignment: dupUnitB, exposure: null, day30VerifiedLearningGain: 0.5, outcomeWindowClosed: true },
        ],
      }),
    ).toThrow(LearnInputValidationError)

    // 5. Outer wrapper strict schema & Learn Standard #20 guard on summarizeClusteredVerifiedLearningGain.
    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: closedRecords,
        answerKey: 'leaked-on-wrapper',
      } as unknown as { preregistration: unknown, records: readonly unknown[] }),
    ).toThrow(LearnInputValidationError)

    expect(() =>
      summarizeClusteredVerifiedLearningGain({
        preregistration: closedPrereg,
        records: closedRecords,
        unexpectedOuterField: true,
      } as unknown as { preregistration: unknown, records: readonly unknown[] }),
    ).toThrow(LearnInputValidationError)
  })
})
