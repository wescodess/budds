import { describe, expect, test } from 'vitest'
import {
  LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
  classifyOpportunityTerminality,
  deriveApplicationAssistance,
  learnOpenIndependentApplicationRequestSchema,
  learnOpenIndependentApplicationResultSchema,
  learnOpportunityAssistanceResultSchema,
} from './learn-v2-assistance'
import { LEARN_V2_CONTRACT, validateLearnV2Contract } from './learn-v2-contract'
import {
  LEARN_V2_MASTERY_THRESHOLD,
  LEARN_V2_MASTERY_TRANSITION_VERSION,
  deriveMastery,
  deriveMasteryTransition,
} from './learn-v2-mastery'
import {
  LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
  deriveMasteryTransitionV2,
  deriveMasteryV2,
  parseLearnMasteryPriorInstructionPin,
  parseLearnMasteryRemedialCause,
} from './learn-v2-mastery-v2'
import {
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  evaluatePrerequisiteReadiness,
  learnReadinessAdmissionSnapshotSchema,
  learnSessionAdmissionBlockSchema,
} from './learn-v2-prerequisites'
import {
  LEARN_PROGRESSION_COLLECTIONS,
  LEARN_PROGRESSION_STORAGE_MANIFEST,
} from './learn-v2-progression-storage-manifest'
import {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
  LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
  LEARN_V2_SESSION_REFLOW_INPUT_V2_VERSION,
  LEARN_V2_SESSION_REFLOW_V2_VERSION,
  deriveCalibrationRestorationMinutes,
  deriveDelayedCheckBudgetMinutes,
  deriveObjectiveWorkload,
  projectSafeWorkloadSummary,
  rebuildStudyPlanObligationsV2,
  scheduleStudyPlan,
  scheduleStudyPlanV2,
} from './learn-v2-scheduling'

const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`
const VOID_ID = 'void_1' as never
const BP_ID = 'bp_rev_1' as never
const FOREIGN_BP_ID = 'bp_rev_foreign' as never
const SESSION_ID = 'session_1' as never
const PLAN_REV_ID = 'plan_rev_1' as never
const CONTENT_ID = 'content_1' as never

function objId(name: string) {
  return name as never
}

function attemptId(name: string) {
  return name as never
}

function snapId(name: string) {
  return name as never
}

function qualifyingProof(objectiveName: string, attemptName = `att_${objectiveName}`) {
  return {
    attemptId: attemptId(attemptName),
    blueprintRevisionId: BP_ID,
    objectiveId: objId(objectiveName),
    kind: 'independent_application' as const,
    scorePercent: 80,
    passingScorePercent: LEARN_V2_MASTERY_THRESHOLD,
    assisted: false as const,
    serverScored: true,
    rubricPinned: true,
    scorerPinned: true,
    acceptedT0: true,
    contentEvidenceReady: true,
    evidenceAvailability: 'available' as const,
    claimCount: 4,
    maxSupportsPerClaim: 2,
    sourceSnapshotIds: [snapId(`src_${objectiveName}`)],
    proofSource: 'readiness_pointer' as const,
    proofRevision: 1,
  }
}

describe('D2 mastery transition v2 and v1 replay preservation', () => {
  test('preserves v1 retainedRules.independent_fail replay semantics unchanged', () => {
    const v1 = deriveMastery({
      scorePercent: 70,
      assisted: false,
      kind: 'independent_application',
      previousState: 'retained',
    })
    expect(v1).toMatchObject({
      previousState: 'retained',
      state: 'retained',
      reason: 'retained_mastery_preserved',
      remediation: false,
      transitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
    })
    expect(deriveMasteryTransition('retained', 'independent_fail').state).toBe('retained')
  })

  test('v2 distinguishes valid unassisted failure from assisted failure and revokes readiness from retained', () => {
    const unassistedFromRetained = deriveMasteryV2({
      scorePercent: 79,
      assisted: false,
      kind: 'independent_application',
      previousState: 'retained',
      firstIndependentLocalDate: '2026-10-01',
    })
    expect(unassistedFromRetained).toMatchObject({
      previousState: 'retained',
      event: 'unassisted_application_fail',
      state: 'needs_review',
      reason: 'unassisted_failure_needs_review',
      remediation: true,
      readinessAttemptAction: 'clear',
      revokesReadiness: true,
      remedialCauseKind: 'unassisted_application_failure',
      setFirstIndependent: false,
      transitionVersion: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
    })

    const assistedFromRetained = deriveMasteryV2({
      scorePercent: 50,
      assisted: true,
      kind: 'independent_application',
      previousState: 'retained',
      firstIndependentLocalDate: '2026-10-01',
    })
    expect(assistedFromRetained).toMatchObject({
      previousState: 'retained',
      event: 'assisted_application_fail',
      state: 'retained',
      reason: 'assisted_mastery_preserved',
      remediation: false,
      readinessAttemptAction: 'preserve',
      revokesReadiness: false,
      remedialCauseKind: null,
      transitionVersion: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
    })

    const assistedFromIndependent = deriveMasteryV2({
      scorePercent: 60,
      assisted: true,
      kind: 'independent_application',
      previousState: 'independent',
      firstIndependentLocalDate: '2026-10-01',
    })
    expect(assistedFromIndependent).toMatchObject({
      state: 'independent',
      reason: 'assisted_mastery_preserved',
      readinessAttemptAction: 'preserve',
      revokesReadiness: false,
    })

    const unassistedFromIndependent = deriveMasteryV2({
      scorePercent: 79,
      assisted: false,
      kind: 'independent_application',
      previousState: 'independent',
      firstIndependentLocalDate: '2026-10-01',
    })
    expect(unassistedFromIndependent).toMatchObject({
      state: 'needs_review',
      reason: 'unassisted_failure_needs_review',
      readinessAttemptAction: 'clear',
      revokesReadiness: true,
      remedialCauseKind: 'unassisted_application_failure',
    })

    const assistedFromLearning = deriveMasteryV2({
      scorePercent: 65,
      assisted: true,
      kind: 'independent_application',
      previousState: 'learning',
    })
    expect(assistedFromLearning).toMatchObject({
      event: 'assisted_application_fail',
      state: 'needs_review',
      reason: 'assisted_failure_needs_review',
      remediation: true,
      readinessAttemptAction: 'clear',
      remedialCauseKind: 'assisted_application_failure',
    })
  })

  test('keeps 80% threshold, immutable first-independent anchor, and 7-calendar-day retained window unchanged', () => {
    const passAt80 = deriveMasteryV2({
      scorePercent: 80,
      assisted: false,
      kind: 'independent_application',
      previousState: 'learning',
    })
    expect(passAt80).toMatchObject({
      state: 'independent',
      readinessAttemptAction: 'establish',
      setFirstIndependent: true,
    })

    const assistedPassAfterIndependent = deriveMasteryV2({
      scorePercent: 100,
      assisted: true,
      kind: 'independent_application',
      previousState: 'independent',
      firstIndependentLocalDate: '2026-11-06',
    })
    expect(assistedPassAfterIndependent).toMatchObject({
      state: 'independent',
      readinessAttemptAction: 'preserve',
      setFirstIndependent: false,
    })

    expect(() => deriveMasteryV2({
      scorePercent: 95,
      assisted: false,
      kind: 'retained_transfer',
      previousState: 'independent',
      firstIndependentLocalDate: '2026-11-06',
      attemptLocalDate: '2026-11-12',
    })).toThrow(/seven calendar days/i)

    const retainedAtDay7 = deriveMasteryV2({
      scorePercent: 80,
      assisted: false,
      kind: 'retained_transfer',
      previousState: 'independent',
      firstIndependentLocalDate: '2026-11-06',
      attemptLocalDate: '2026-11-13',
    })
    expect(retainedAtDay7).toMatchObject({
      state: 'retained',
      readinessAttemptAction: 'establish',
      setFirstIndependent: false,
    })

    // Calibration never establishes readinessAttemptId.
    expect(deriveMasteryTransitionV2('unseen', 'calibration_pass')).toMatchObject({
      state: 'provisionally_known',
      readinessAttemptAction: 'clear',
    })
    expect(deriveMasteryTransitionV2('independent', 'calibration_pass')).toMatchObject({
      state: 'independent',
      readinessAttemptAction: 'preserve',
    })
  })

  test('validates remedial cause and prior-instruction pins strictly and rejects unknown fields', () => {
    const cause = parseLearnMasteryRemedialCause({
      version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
      kind: 'unassisted_application_failure',
      scorePercent: 72,
      assisted: false,
      failedCriterionKeys: ['explain-causal-link'],
      misconceptionTags: ['confused_concepts'],
      recordedAt: 1_800_000_000_000,
    })
    expect(cause.kind).toBe('unassisted_application_failure')

    expect(() => parseLearnMasteryRemedialCause({
      ...cause,
      assisted: true,
    })).toThrow(/cannot be marked assisted/i)

    expect(() => parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'eligible_delayed_failure',
      assisted: true,
    })).toThrow(/cannot be marked assisted/i)

    expect(parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'eligible_delayed_failure',
      assisted: false,
    }).kind).toBe('eligible_delayed_failure')

    expect(() => parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'assisted_application_failure',
      assisted: false,
    })).toThrow(/must be marked assisted/i)

    expect(parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'assisted_application_failure',
      assisted: true,
    }).kind).toBe('assisted_application_failure')

    expect(() => parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'guided_application_failure',
      assisted: false,
    })).toThrow(/must be marked assisted/i)

    expect(parseLearnMasteryRemedialCause({
      ...cause,
      kind: 'guided_application_failure',
      assisted: true,
    }).kind).toBe('guided_application_failure')

    expect(() => parseLearnMasteryRemedialCause({
      ...cause,
      unexpected: 'nope',
    })).toThrow()

    const pin = parseLearnMasteryPriorInstructionPin({
      version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
      studySessionId: 'session_1',
      sessionContentId: 'content_1',
      contentRevision: 2,
      blueprintRevisionId: 'bp_1',
      objectiveId: 'obj_1',
      teachingCaseRefs: ['case-a'],
      applicationCaseRef: 'case-b',
      pinnedAt: 1_800_000_000_000,
    })
    expect(pin.applicationCaseRef).toBe('case-b')
    expect(() => parseLearnMasteryPriorInstructionPin({ ...pin, extra: true })).toThrow()
    expect(() => parseLearnMasteryPriorInstructionPin({ ...pin, teachingCaseRefs: ['case-a', 'case-a'] })).toThrow()
  })
})

describe('D2 prerequisite readiness predicate (#368)', () => {
  test('enforces transitive A -> B -> C regression, diamond deduplication, and root remediation', () => {
    const objectives = ['obj_a', 'obj_b', 'obj_c'].map(id => ({ objectiveId: objId(id), blueprintRevisionId: BP_ID }))
    const edges = [
      { objectiveId: objId('obj_b'), prerequisiteObjectiveId: objId('obj_a'), blueprintRevisionId: BP_ID },
      { objectiveId: objId('obj_c'), prerequisiteObjectiveId: objId('obj_b'), blueprintRevisionId: BP_ID },
    ]

    // Root objective A in needs_review is still admissible for its own remediation.
    const rootResult = evaluatePrerequisiteReadiness({
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      blueprintRevisionId: BP_ID,
      primaryObjectiveId: objId('obj_a'),
      objectives,
      edges,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'needs_review',
        readinessAttemptId: null,
        lastAttemptId: attemptId('att_fail'),
        proof: null,
      }],
    })
    expect(rootResult).toMatchObject({
      status: 'ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      ancestorObjectiveIds: [],
    })

    // Transitive regression: A is needs_review while B still says independent -> C is blocked on A.
    const blockedC = evaluatePrerequisiteReadiness({
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      blueprintRevisionId: BP_ID,
      primaryObjectiveId: objId('obj_c'),
      objectives,
      edges,
      records: [
        {
          objectiveId: objId('obj_a'),
          blueprintRevisionId: BP_ID,
          recordRevision: 3,
          state: 'needs_review',
          readinessAttemptId: null,
          lastAttemptId: attemptId('att_fail'),
          proof: null,
        },
        {
          objectiveId: objId('obj_b'),
          blueprintRevisionId: BP_ID,
          recordRevision: 1,
          state: 'independent',
          readinessAttemptId: attemptId('att_obj_b'),
          lastAttemptId: attemptId('att_obj_b'),
          proof: qualifyingProof('obj_b'),
        },
      ],
    })
    expect(blockedC).toEqual({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: SESSION_ID,
      blueprintRevisionId: BP_ID,
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'needs_review', reason: 'state_insufficient' }],
      canRetryGeneration: false,
    })

    // Diamond DAG: A -> B, A -> C, B -> D, C -> D deduplicates A cleanly.
    const diamond = evaluatePrerequisiteReadiness({
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      blueprintRevisionId: BP_ID,
      primaryObjectiveId: objId('obj_d'),
      objectives: ['obj_a', 'obj_b', 'obj_c', 'obj_d'].map(id => ({ objectiveId: objId(id), blueprintRevisionId: BP_ID })),
      edges: [
        { objectiveId: objId('obj_b'), prerequisiteObjectiveId: objId('obj_a'), blueprintRevisionId: BP_ID },
        { objectiveId: objId('obj_c'), prerequisiteObjectiveId: objId('obj_a'), blueprintRevisionId: BP_ID },
        { objectiveId: objId('obj_d'), prerequisiteObjectiveId: objId('obj_b'), blueprintRevisionId: BP_ID },
        { objectiveId: objId('obj_d'), prerequisiteObjectiveId: objId('obj_c'), blueprintRevisionId: BP_ID },
      ],
      records: [
        { objectiveId: objId('obj_a'), blueprintRevisionId: BP_ID, recordRevision: 1, state: 'provisionally_known', readinessAttemptId: null, lastAttemptId: null, proof: null },
        { objectiveId: objId('obj_b'), blueprintRevisionId: BP_ID, recordRevision: 1, state: 'independent', readinessAttemptId: attemptId('att_obj_b'), lastAttemptId: attemptId('att_obj_b'), proof: qualifyingProof('obj_b') },
        { objectiveId: objId('obj_c'), blueprintRevisionId: BP_ID, recordRevision: 1, state: 'retained', readinessAttemptId: attemptId('att_obj_c'), lastAttemptId: attemptId('att_obj_c'), proof: qualifyingProof('obj_c') },
      ],
    })
    expect(diamond).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'provisionally_known', reason: 'state_insufficient' }],
      canRetryGeneration: false,
    })
  })

  test('enforces proof verification, legacy pointer fallback, evidence loss, due-review admissibility, and graph bounds', () => {
    const baseInput = {
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      blueprintRevisionId: BP_ID,
      primaryObjectiveId: objId('obj_b'),
      objectives: [
        { objectiveId: objId('obj_a'), blueprintRevisionId: BP_ID },
        { objectiveId: objId('obj_b'), blueprintRevisionId: BP_ID },
      ],
      edges: [{ objectiveId: objId('obj_b'), prerequisiteObjectiveId: objId('obj_a'), blueprintRevisionId: BP_ID }],
    }

    // Review due alone without failure or evidence loss remains admissible.
    const dueReviewReady = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'retained',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_later_assisted'),
        reviewDue: true,
        proof: qualifyingProof('obj_a'),
      }],
    })
    expect(dueReviewReady.status).toBe('ready')

    // Legacy row without readinessAttemptId passes only if lastAttemptId directly proves qualification.
    const legacyOk = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 1,
        state: 'independent',
        readinessAttemptId: null,
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), proofSource: 'legacy_last_attempt' },
      }],
    })
    expect(legacyOk.status).toBe('ready')

    // Legacy row whose lastAttemptId was assisted fails closed with proof_unavailable.
    const legacyAssisted = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'independent',
        readinessAttemptId: null,
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), assisted: true, proofSource: 'legacy_last_attempt' },
      }],
    })
    expect(legacyAssisted).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'independent', reason: 'proof_unavailable' }],
    })

    // Explicit readinessAttemptId requires proofSource === 'readiness_pointer' (never legacy_last_attempt).
    const mismatchedProofSource = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'independent',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), proofSource: 'legacy_last_attempt' },
      }],
    })
    expect(mismatchedProofSource).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'independent', reason: 'proof_unavailable' }],
    })

    // Purged source blocks with evidence_unavailable even while state still says independent.
    const purgedEvidence = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 1,
        state: 'independent',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), evidenceAvailability: 'purged' },
      }],
    })
    expect(purgedEvidence).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'independent', reason: 'evidence_unavailable' }],
    })

    // Foreign blueprint revision record supplies zero credit.
    const foreignRecord = evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: FOREIGN_BP_ID,
        recordRevision: 1,
        state: 'retained',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), blueprintRevisionId: FOREIGN_BP_ID },
      }],
    })
    expect(foreignRecord).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'unseen', reason: 'state_insufficient' }],
    })

    // Graph overflow, cycle, and proof overflow fail closed with prerequisite_graph_invalid.
    expect(evaluatePrerequisiteReadiness({ ...baseInput, objectivesOverflowed: true, records: [] })).toMatchObject({
      status: 'blocked',
      code: 'prerequisite_graph_invalid',
      graphReasonCodes: ['objective_limit_exceeded'],
      canRetryGeneration: false,
    })
    expect(evaluatePrerequisiteReadiness({
      ...baseInput,
      edges: [
        { objectiveId: objId('obj_b'), prerequisiteObjectiveId: objId('obj_a'), blueprintRevisionId: BP_ID },
        { objectiveId: objId('obj_a'), prerequisiteObjectiveId: objId('obj_b'), blueprintRevisionId: BP_ID },
      ],
      records: [],
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisite_graph_invalid',
      graphReasonCodes: ['cycle_detected'],
    })
    // Proof overflow (>32 claims) fails closed with prerequisite_graph_invalid.
    expect(evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 1,
        state: 'independent',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), claimCount: 33 },
      }],
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisite_graph_invalid',
      graphReasonCodes: ['proof_limit_exceeded'],
    })

    // measurement_delayed qualifies ONLY when explicitly marked masteryAwarding=true; measurement_cold & calibration never qualify.
    expect(evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'retained',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), kind: 'measurement_delayed', masteryAwarding: true },
      }],
    })).toMatchObject({ status: 'ready', ancestorObjectiveIds: [objId('obj_a')] })
    expect(evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'retained',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), kind: 'measurement_delayed', masteryAwarding: false },
      }],
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'retained', reason: 'proof_unavailable' }],
    })
    expect(evaluatePrerequisiteReadiness({
      ...baseInput,
      records: [{
        objectiveId: objId('obj_a'),
        blueprintRevisionId: BP_ID,
        recordRevision: 2,
        state: 'independent',
        readinessAttemptId: attemptId('att_obj_a'),
        lastAttemptId: attemptId('att_obj_a'),
        proof: { ...qualifyingProof('obj_a'), kind: 'measurement_cold', masteryAwarding: true },
      }],
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: objId('obj_a'), state: 'independent', reason: 'proof_unavailable' }],
    })

    // Closed admission blocked union validates compact_workload_invalid, stale_brief_input, and admission_authority_invalid strictly.
    expect(learnSessionAdmissionBlockSchema.parse({
      status: 'blocked',
      code: 'compact_workload_invalid',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: SESSION_ID,
      blueprintRevisionId: BP_ID,
      blockingPrerequisites: [],
      reasonCodes: ['calibration_credit_expired'],
      canRetryGeneration: false,
    }).code).toBe('compact_workload_invalid')
    expect(learnSessionAdmissionBlockSchema.parse({
      status: 'blocked',
      code: 'stale_brief_input',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: SESSION_ID,
      blueprintRevisionId: BP_ID,
      blockingPrerequisites: [],
      staleReasonCodes: ['brief_snapshot_missing'],
      canRetryGeneration: false,
    }).code).toBe('stale_brief_input')
    expect(learnSessionAdmissionBlockSchema.parse({
      status: 'blocked',
      code: 'admission_authority_invalid',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: SESSION_ID,
      blueprintRevisionId: BP_ID,
      blockingPrerequisites: [],
      authorityReasonCodes: ['rubric_invalid'],
      canRetryGeneration: false,
    }).code).toBe('admission_authority_invalid')

    // Bounded admission snapshot rejects >14 ancestors, duplicate ancestors, primaryObjectiveId in observedAncestors, or unknown fields.
    const validAdmissionSnapshot = {
      version: 'learn-v2.readiness-snapshot.v1' as const,
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      learningVoidId: VOID_ID,
      blueprintRevisionId: BP_ID,
      blueprintRecordRevision: 1,
      studyPlanRevisionId: PLAN_REV_ID,
      studySessionId: SESSION_ID,
      primaryObjectiveId: objId('obj_b'),
      sessionContentId: CONTENT_ID,
      contentRevision: 1,
      graphDigest: DIGEST_A,
      observedAncestors: [{
        objectiveId: objId('obj_a'),
        state: 'independent' as const,
        recordRevision: 1,
        proofAttemptId: attemptId('att_a'),
        proofRevision: 1,
      }],
      sourceSnapshotIds: [],
      evidenceStatus: 'available' as const,
      admittedAt: 1_800_000_000_000,
    }
    expect(learnReadinessAdmissionSnapshotSchema.parse(validAdmissionSnapshot).observedAncestors).toHaveLength(1)
    expect(() => learnReadinessAdmissionSnapshotSchema.parse({
      ...validAdmissionSnapshot,
      observedAncestors: Array.from({ length: 15 }, (_, index) => ({
        objectiveId: objId(`obj_${index}`),
        state: 'independent' as const,
        recordRevision: 1,
        proofAttemptId: attemptId(`att_${index}`),
        proofRevision: 1,
      })),
    })).toThrow()
    expect(() => learnReadinessAdmissionSnapshotSchema.parse({
      ...validAdmissionSnapshot,
      observedAncestors: [
        { objectiveId: objId('obj_a'), state: 'independent' as const, recordRevision: 1, proofAttemptId: attemptId('att_a'), proofRevision: 1 },
        { objectiveId: objId('obj_a'), state: 'independent' as const, recordRevision: 1, proofAttemptId: attemptId('att_a'), proofRevision: 1 },
      ],
    })).toThrow(/duplicate observed ancestor/i)
    expect(() => learnReadinessAdmissionSnapshotSchema.parse({
      ...validAdmissionSnapshot,
      observedAncestors: [
        { objectiveId: objId('obj_b'), state: 'independent' as const, recordRevision: 1, proofAttemptId: attemptId('att_b'), proofRevision: 1 },
      ],
    })).toThrow(/primary objective cannot appear/i)
  })
})

describe('D2 opportunity-scoped assistance, clean opening, and typed terminality (#370, #375)', () => {
  test('covers every row of the #370 assistance transition table', () => {
    // 1. Teaching case A studied, no assessment open.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'teaching_only',
      phase: 'teaching',
      caseNovelty: 'same_case_exposed',
      historyComplete: true,
    })).toMatchObject({
      classification: 'teaching_exposure_only',
      independentCreditEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
    })

    // 2. Faded/worked formative steps never award independent credit.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'faded_formative',
      phase: 'test_open',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
    })).toMatchObject({
      classification: 'formative_guided',
      independentCreditEligible: false,
      guidedCreditEligible: false,
    })

    // 3. Teaching A + prior guided work on A -> clean distinct B -> unassisted independent eligible, NOT retained/delayed.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'test_open',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      priorTeachingExposureCount: 3,
      priorOpportunityGuidedWork: true,
      events: [
        { kind: 'substantive_support', supportKind: 'worked_example', occurredAt: 1_000, targetScope: 'prior_teaching_distinct_case', deliveryRef: 'teach-a' },
        { kind: 'help_requested_denied', occurredAt: 2_000, reasonCode: 'not_available' },
        { kind: 'neutral_event', neutralKind: 'accessibility_presentation', occurredAt: 2_100 },
      ],
      legacySessionHelpFlags: { substantiveHintUsedAt: 1_000, answerRevealedAt: 1_000 },
    })).toMatchObject({
      classification: 'unassisted_independent_eligible',
      assistanceState: 'unassisted',
      independentCreditEligible: true,
      retainedPromotionEligible: false,
      deniedHelpCount: 1,
      assistingDeliveryRefs: [],
    })

    // 4. Same-case exposed, paraphrase exposed, uncertain novelty, or early prompt disclosure cannot earn independent credit.
    for (const novelty of ['same_case_exposed', 'paraphrase_exposed', 'unknown'] as const) {
      const derived = deriveApplicationAssistance({
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        opportunityPurpose: 'independent_application',
        phase: 'test_open',
        caseNovelty: novelty,
        historyComplete: true,
      })
      expect(derived.independentCreditEligible).toBe(false)
      expect(derived.measurementEligible).toBe(false)
    }
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'test_open',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      promptDisclosedBeforeGrant: true,
    })).toMatchObject({
      classification: 'ineligible_exposed',
      independentCreditEligible: false,
    })

    // 5. Pre-seal support during open B makes B monotonically assisted without downgrading earned mastery.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      sealedAt: 5_000,
      events: [
        { kind: 'substantive_support', supportKind: 'progressive_hint', occurredAt: 3_000, targetScope: 'this_opportunity', deliveryRef: 'hint-b-1' },
      ],
    })).toMatchObject({
      classification: 'assisted_guided_cap',
      assistanceState: 'assisted',
      independentCreditEligible: false,
      guidedCreditEligible: true,
      preservesEarnedMastery: true,
      assistingDeliveryRefs: ['hint-b-1'],
    })

    // 6. Post-seal teaching on separate practice case NEVER retroactively assists a sealed answer.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      sealedAt: 5_000,
      events: [
        { kind: 'substantive_support', supportKind: 'worked_example', occurredAt: 6_000, targetScope: 'post_seal_separate_practice', deliveryRef: 'post-seal-1' },
        { kind: 'substantive_support', supportKind: 'answer_reveal', occurredAt: 6_500, targetScope: 'this_opportunity', deliveryRef: 'late-callback' },
      ],
    })).toMatchObject({
      classification: 'unassisted_independent_eligible',
      assistanceState: 'unassisted',
      independentCreditEligible: true,
      assistingDeliveryRefs: [],
    })

    // 7. Test-only delayed check contamination excludes measurement/retained and is NOT a valid failure.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'measurement_delayed',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      sealedAt: 5_000,
      events: [
        { kind: 'substantive_support', supportKind: 'evidence_explanation', occurredAt: 4_000, targetScope: 'this_opportunity', deliveryRef: 'contaminated-1' },
      ],
    })).toMatchObject({
      classification: 'test_only_contaminated',
      assistanceState: 'assisted',
      contaminated: true,
      measurementEligible: false,
      retainedPromotionEligible: false,
      countsAsValidFailure: false,
      preservesEarnedMastery: true,
    })

    // 8. Abandoned opportunity invents neither failure nor mastery.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'abandoned',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
    })).toMatchObject({
      classification: 'abandoned_preserved',
      countsAsValidFailure: false,
      independentCreditEligible: false,
      preservesEarnedMastery: true,
    })

    // 9. Missing legacy fields stay unknown, never unassisted.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: false,
    })).toMatchObject({
      classification: 'ineligible_unknown',
      assistanceState: 'unknown',
      independentCreditEligible: false,
    })

    // 10. Legacy session-wide v1 policy honors legacy session help flags without upgrading, and fails closed when flags are missing.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      legacySessionHelpFlags: { substantiveHintUsedAt: 2_000, answerRevealedAt: null },
    })).toMatchObject({
      classification: 'assisted_guided_cap',
      assistanceState: 'assisted',
      independentCreditEligible: false,
    })

    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      legacySessionHelpFlags: null,
    })).toMatchObject({
      classification: 'ineligible_unknown',
      assistanceState: 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      reasonCodes: ['legacy_assistance_flags_missing'],
    })

    // Legacy v1 early-return phases ('abandoned', 'cancelled', 'teaching', 'ready') honor missing/assisted legacy flags.
    for (const phase of ['abandoned', 'cancelled', 'teaching', 'ready'] as const) {
      expect(deriveApplicationAssistance({
        policyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
        opportunityPurpose: 'independent_application',
        phase,
        caseNovelty: 'distinct_unexposed',
        historyComplete: true,
        legacySessionHelpFlags: null,
      }), `legacy missing flags in ${phase}`).toMatchObject({
        assistanceState: 'unknown',
        independentCreditEligible: false,
      })

      expect(deriveApplicationAssistance({
        policyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
        opportunityPurpose: 'independent_application',
        phase,
        caseNovelty: 'distinct_unexposed',
        historyComplete: true,
        legacySessionHelpFlags: { substantiveHintUsedAt: 1_500, answerRevealedAt: null },
      }), `legacy assisted flags in ${phase}`).toMatchObject({
        assistanceState: 'assisted',
        independentCreditEligible: false,
      })
    }

    // 11. Invalid or not-yet-opened ('teaching' / 'ready') phases fail closed and never grant credit.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'independent_application',
      phase: 'invalid',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
    })).toMatchObject({
      classification: 'ineligible_unknown',
      assistanceState: 'unknown',
      independentCreditEligible: false,
      guidedCreditEligible: false,
      measurementEligible: false,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
      reasonCodes: ['opportunity_invalid'],
    })

    for (const phase of ['teaching', 'ready'] as const) {
      for (const opportunityPurpose of ['independent_application', 'measurement_delayed', 'retained_transfer'] as const) {
        expect(deriveApplicationAssistance({
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          opportunityPurpose,
          phase,
          caseNovelty: 'distinct_unexposed',
          historyComplete: true,
        }), `${opportunityPurpose}:${phase}`).toMatchObject({
          classification: 'ineligible_unknown',
          independentCreditEligible: false,
          guidedCreditEligible: false,
          measurementEligible: false,
          retainedPromotionEligible: false,
          preservesEarnedMastery: true,
          countsAsValidFailure: false,
          reasonCodes: ['opportunity_not_opened_for_credit', `phase_${phase}`],
        })
      }
    }

    // 12. Cold measurement checks never revoke earned mastery or count as a valid mastery-revoking failure.
    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'measurement_cold',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      sealedAt: 5_000,
    })).toMatchObject({
      classification: 'test_only_unassisted',
      assistanceState: 'unassisted',
      measurementEligible: true,
      retainedPromotionEligible: false,
      preservesEarnedMastery: true,
      countsAsValidFailure: false,
    })

    expect(deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: 'measurement_delayed',
      phase: 'submitted_sealed',
      caseNovelty: 'distinct_unexposed',
      historyComplete: true,
      sealedAt: 5_000,
    })).toMatchObject({
      classification: 'test_only_unassisted',
      measurementEligible: true,
      retainedPromotionEligible: true,
      preservesEarnedMastery: false,
      countsAsValidFailure: true,
    })
  })

  test('enforces typed terminality and strict closed schemas for openIndependentApplication and assistance delivery', () => {
    expect(classifyOpportunityTerminality({
      phase: 'scored_pass',
      scoringState: 'scored_pass',
      sessionStatus: 'completed',
    })).toMatchObject({ isTerminal: true, disposition: 'scored_pass', blocksRevisionReplacement: false })

    // Completed session label with pending/reconciliation scoring is NEVER terminal.
    for (const scoringState of ['pending', 'queued', 'leased', 'running', 'retryable_failure', 'reconciliation_required'] as const) {
      expect(classifyOpportunityTerminality({
        phase: 'scoring_pending',
        scoringState,
        sessionStatus: 'completed',
      })).toMatchObject({ isTerminal: false, disposition: null, blocksRevisionReplacement: true })
    }

    // Pausing, lease expiry, unknown phase, or unfenced non-scored dispositions are NEVER terminal.
    expect(classifyOpportunityTerminality({ phase: 'test_open', paused: true })).toMatchObject({ isTerminal: false, blocksRevisionReplacement: true })
    expect(classifyOpportunityTerminality({ phase: 'scoring_pending', leaseExpired: true })).toMatchObject({ isTerminal: false, blocksRevisionReplacement: true })
    expect(classifyOpportunityTerminality({ phase: 'unknown' })).toMatchObject({ isTerminal: false, blocksRevisionReplacement: true })
    for (const nonScored of [
      { phase: 'invalid' as const },
      { phase: 'cancelled' as const },
      { phase: 'abandoned' as const },
      { phase: 'scored_fail' as const, scoringState: 'final_unscored_excluded' as const },
    ]) {
      expect(classifyOpportunityTerminality({ ...nonScored, callbacksFenced: false })).toMatchObject({
        isTerminal: false,
        disposition: null,
        blocksRevisionReplacement: true,
        reasonCodes: expect.arrayContaining(['callbacks_not_fenced']),
      })
      expect(classifyOpportunityTerminality({ ...nonScored, hasSealedSubmission: true })).toMatchObject({
        isTerminal: false,
        disposition: null,
        blocksRevisionReplacement: true,
        reasonCodes: expect.arrayContaining(['callbacks_not_fenced']),
      })
      expect(classifyOpportunityTerminality({ ...nonScored, hasSealedSubmission: true, callbacksFenced: true })).toMatchObject({
        isTerminal: true,
        blocksRevisionReplacement: false,
      })
    }
    // final_unscored_excluded without explicit hasSealedSubmission still implies a scoring pipeline entry and requires callbacksFenced: true.
    expect(classifyOpportunityTerminality({
      phase: 'scored_fail',
      scoringState: 'final_unscored_excluded',
    })).toMatchObject({
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: ['callbacks_not_fenced'],
    })
    expect(classifyOpportunityTerminality({
      phase: 'scored_fail',
      scoringState: 'final_unscored_excluded',
      callbacksFenced: true,
    })).toMatchObject({
      isTerminal: true,
      disposition: 'final_unscored_excluded',
      blocksRevisionReplacement: false,
    })
    expect(classifyOpportunityTerminality({
      phase: 'scoring_pending',
      scoringState: 'final_unscored_excluded',
      callbacksFenced: true,
    })).toMatchObject({
      isTerminal: false,
      disposition: null,
      blocksRevisionReplacement: true,
      reasonCodes: ['phase_scoring_pending'],
    })

    // Strict request/result validation rejects unknown fields.
    expect(learnOpenIndependentApplicationRequestSchema.safeParse({
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open-app-idempotency-key-1234',
      studySessionId: SESSION_ID,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'teach-ep-1',
      candidateCaseRef: 'case-b-1',
      flow: 'today',
    }).success).toBe(true)
    expect(learnOpenIndependentApplicationRequestSchema.safeParse({
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open-app-idempotency-key-1234',
      studySessionId: SESSION_ID,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'teach-ep-1',
      candidateCaseRef: 'case-b-1',
      flow: 'today',
      clientSaysClean: true,
    }).success).toBe(false)

    expect(learnOpenIndependentApplicationResultSchema.safeParse({
      status: 'unavailable',
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      studySessionId: SESSION_ID,
      code: 'phase_d_progression_disabled',
      reasonCodes: ['phase_d_progression_disabled'],
    }).success).toBe(true)
    expect(learnOpportunityAssistanceResultSchema.safeParse({
      status: 'denied',
      version: 'learn-v2.assistance-delivery.v1',
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: 'opp_1',
      kind: 'requested_denied',
      reasonCode: 'test_only_check',
      assistancePenaltyApplied: false,
      requestedAt: 1_800_000_000_000,
    }).success).toBe(true)
  })
})

describe('D2 calibration workload, v2 scheduling/reflow, and safe public projections (#369)', () => {
  const NOV_5_UTC = Date.UTC(2026, 10, 5, 14, 0, 0)
  const NOV_6_UTC = Date.UTC(2026, 10, 6, 14, 0, 0)

  function validCalibrationProof(objectiveId: string, acceptedAtUtcMs = NOV_5_UTC) {
    return {
      attemptId: `cal_${objectiveId}`,
      blueprintRevisionId: 'bp_1',
      objectiveId,
      proofDigest: DIGEST_A,
      completedCalibrationItemCount: 5,
      scorePercent: 80,
      serverScored: true,
      coversAssessmentContract: true,
      assisted: false as const,
      priorExposure: 'unexposed' as const,
      validityStatus: 'valid' as const,
      acceptedT0EvidenceCurrent: true,
      rubricMatchesCurrent: true,
      acceptedAtUtcMs,
    }
  }

  test('compresses qualifying calibration pass from 90 min to 15 min, keeps delayed budget, and rejects non-qualifying cases', () => {
    const compact = deriveObjectiveWorkload({
      objectiveId: 'obj_a',
      blueprintRevisionId: 'bp_1',
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: NOV_6_UTC,
      masteryState: 'provisionally_known',
      schedulingPriorityHint: 'deprioritized',
      calibrationProof: validCalibrationProof('obj_a'),
    })
    expect(compact).toMatchObject({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      originalEstimatedMinutes: 90,
      effectiveMinutes: LEARN_V2_CALIBRATION_COMPACT_MINUTES,
      treatment: 'calibration_compact',
      supportingAttemptId: 'cal_obj_a',
      proofDigest: DIGEST_A,
      expiresAtUtcMs: NOV_5_UTC + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      delayedCheckDurationMinutes: 60,
    })

    // Delayed check budget formula: max(15, min(60, storedEstimate ?? 30)).
    expect(deriveDelayedCheckBudgetMinutes(undefined)).toBe(30)
    expect(deriveDelayedCheckBudgetMinutes(15)).toBe(15)
    expect(deriveDelayedCheckBudgetMinutes(90)).toBe(60)

    // 79%, assisted, unknown validity, missing proof (deprioritized hint alone), or exact 30-day expiry -> standard 90 min.
    const disqualifyingCases: Array<[string, Partial<Parameters<typeof deriveObjectiveWorkload>[0]>]> = [
      ['79%', { calibrationProof: { ...validCalibrationProof('obj_a'), scorePercent: 79 } }],
      ['assisted', { calibrationProof: { ...validCalibrationProof('obj_a'), assisted: true } }],
      ['unknown validity', { calibrationProof: { ...validCalibrationProof('obj_a'), validityStatus: 'unknown' } }],
      ['hint without proof', { calibrationProof: null }],
      ['exact 30-day expiry', { asOfUtcMs: NOV_5_UTC + LEARN_V2_CALIBRATION_CREDIT_TTL_MS }],
      ['ordinary teaching started', { hasStartedOrdinaryLearning: true }],
      ['<3 calibration items', { calibrationProof: { ...validCalibrationProof('obj_a'), completedCalibrationItemCount: 2 } }],
      ['remediation scheduling priority', { schedulingPriorityHint: 'remediation' }],
    ]
    for (const [label, overrides] of disqualifyingCases) {
      const result = deriveObjectiveWorkload({
        objectiveId: 'obj_a',
        blueprintRevisionId: 'bp_1',
        storedEstimateMinutes: 90,
        preferredSessionMinutes: 30,
        asOfUtcMs: NOV_6_UTC,
        masteryState: 'provisionally_known',
        schedulingPriorityHint: 'deprioritized',
        calibrationProof: validCalibrationProof('obj_a'),
        ...overrides,
      })
      expect(result.treatment, label).toBe('standard')
      expect(result.effectiveMinutes, label).toBe(90)
      if (label === 'remediation scheduling priority') {
        expect(result.priority).toBe('prerequisite_remediation')
        expect(result.reasonCodes).toContain('scheduling_priority_remediation')
      }
    }

    // Restoration after 15-min compact failure/assisted outcome: max(15, 90 - 15) = 75 min at remediation priority.
    expect(deriveCalibrationRestorationMinutes(90, 15)).toBe(75)
    expect(deriveCalibrationRestorationMinutes(15, 15)).toBe(15)
    const restored = deriveObjectiveWorkload({
      objectiveId: 'obj_a',
      blueprintRevisionId: 'bp_1',
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: NOV_6_UTC,
      masteryState: 'needs_review',
      hasRevokingOutcome: true,
      completedLearningMinutesInBlueprint: 15,
      calibrationProof: validCalibrationProof('obj_a'),
    })
    expect(restored).toMatchObject({
      treatment: 'standard',
      effectiveMinutes: 75,
      priority: 'prerequisite_remediation',
    })

    // Proven independent mastery supersedes calibration to 0 teaching minutes.
    const superseded = deriveObjectiveWorkload({
      objectiveId: 'obj_a',
      blueprintRevisionId: 'bp_1',
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: NOV_6_UTC,
      masteryState: 'independent',
      hasProvenIndependentOrRetained: true,
      calibrationProof: validCalibrationProof('obj_a'),
    })
    expect(superseded).toMatchObject({
      effectiveMinutes: 0,
      supersededByMastery: true,
      treatment: 'standard',
    })
  })

  test('schedules v2 compact vs standard workloads, drops expired compact credits monotonically, separates contingent vs earned delayed checks, and preserves v1', () => {
    const dailyAvailability = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, start: '09:00', end: '13:00' }))

    // v1 scheduler baseline still produces 210 minutes (5 learning + 4 reviews).
    const v1 = scheduleStudyPlan({
      version: 'learn-v2.schedule-input.v1',
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [
        { id: 'obj_a', order: 0, estimatedMinutes: 90, prerequisiteIds: [], priority: 'new_learning' },
        { id: 'obj_b', order: 1, estimatedMinutes: 60, prerequisiteIds: ['obj_a'], priority: 'new_learning' },
      ],
      retainedReviews: [],
    })
    expect(v1.version).toBe(LEARN_V2_SCHEDULER_VERSION)
    expect(v1.capacity.requiredMinutes).toBe(210)

    // v2 compact A (15m) + standard B (60m) + 4x15m reviews = 135m + 2x30m contingent delayed reservations = 195m.
    const v2 = scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [
        {
          id: 'obj_a',
          order: 0,
          originalEstimatedMinutes: 90,
          effectiveMinutes: 15,
          treatment: 'calibration_compact',
          supportingAttemptId: 'cal_obj_a',
          proofDigest: DIGEST_A,
          expiresAtUtcMs: NOV_5_UTC + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
          workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          prerequisiteIds: [],
          priority: 'new_learning',
          delayedCheckDurationMinutes: 30,
        },
        {
          id: 'obj_b',
          order: 1,
          originalEstimatedMinutes: 60,
          effectiveMinutes: 60,
          treatment: 'standard',
          supportingAttemptId: null,
          proofDigest: null,
          expiresAtUtcMs: null,
          workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          prerequisiteIds: ['obj_a'],
          priority: 'new_learning',
          delayedCheckDurationMinutes: 30,
        },
      ],
      retainedReviews: [],
      contingentDelayedObligations: [
        { objectiveId: 'obj_a', horizonDays: 7, durationMinutes: 30 },
        { objectiveId: 'obj_b', horizonDays: 7, durationMinutes: 30 },
      ],
    })
    expect(v2.version).toBe(LEARN_V2_SCHEDULER_V2_VERSION)
    expect(v2.status).toBe('feasible')
    expect(v2.capacity.requiredMinutes).toBe(195)
    expect(v2.placements.filter(p => p.kind === 'learning' && p.objectiveId === 'obj_a')).toHaveLength(1)
    expect(v2.placements.filter(p => p.kind === 'contingent_delayed_reservation').every(p => !p.grantsEligibility)).toBe(true)

    // Monotonic expiry: compact A whose startUtcMs >= expiresAtUtcMs is dropped back to 90 min standard.
    const expiredCompact = scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [{
        id: 'obj_a',
        order: 0,
        originalEstimatedMinutes: 90,
        effectiveMinutes: 15,
        treatment: 'calibration_compact',
        supportingAttemptId: 'cal_obj_a',
        proofDigest: DIGEST_B,
        expiresAtUtcMs: NOV_6_UTC, // strictly before fails when startUtcMs >= expiresAtUtcMs
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        prerequisiteIds: [],
        priority: 'new_learning',
      }],
      retainedReviews: [],
      contingentDelayedObligations: [],
    })
    expect(expiredCompact.droppedExpiredCompactObjectiveIds).toEqual(['obj_a'])
    expect(expiredCompact.workloadPins[0]).toMatchObject({ treatment: 'standard', effectiveMinutes: 90 })
    expect(expiredCompact.placements.filter(p => p.kind === 'learning')).toHaveLength(3)

    // Earned retained review reconciles contingent delayed obligation without duplication, anchored 7 days after real pass Nov 6 -> Nov 13.
    const reconciled = scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [{
        id: 'obj_a',
        order: 0,
        originalEstimatedMinutes: 90,
        effectiveMinutes: 0,
        treatment: 'standard',
        supersededByMastery: true,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        prerequisiteIds: [],
        priority: 'new_learning',
      }],
      retainedReviews: [{ objectiveId: 'obj_a', independentLocalDate: '2026-11-06', durationMinutes: 30 }],
      contingentDelayedObligations: [{ objectiveId: 'obj_a', horizonDays: 7, durationMinutes: 30 }],
    })
    expect(reconciled.reconciledContingentObjectiveIds).toEqual(['obj_a'])
    const earnedPlacement = reconciled.placements.find(p => p.obligationKind === 'earned_retained_review')
    expect(earnedPlacement?.localDate).toBe('2026-11-13')
    expect(earnedPlacement?.grantsEligibility).toBe(true)
    expect(reconciled.placements.filter(p => p.kind === 'contingent_delayed_reservation')).toHaveLength(0)

    // Earned retained review uses objective.delayedCheckDurationMinutes when retained.durationMinutes is omitted,
    // and contingent delayed reservations on superseded 0-minute objectives are reconciled out of requiredMinutes.
    const omittedDurationAndSuperseded = scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [
        {
          id: 'obj_a',
          order: 0,
          originalEstimatedMinutes: 90,
          effectiveMinutes: 0,
          treatment: 'standard',
          supersededByMastery: true,
          supportingAttemptId: null,
          proofDigest: null,
          expiresAtUtcMs: null,
          workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          prerequisiteIds: [],
          priority: 'new_learning',
          delayedCheckDurationMinutes: 45,
        },
        {
          id: 'obj_b',
          order: 1,
          originalEstimatedMinutes: 90,
          effectiveMinutes: 0,
          treatment: 'standard',
          supersededByMastery: true,
          supportingAttemptId: null,
          proofDigest: null,
          expiresAtUtcMs: null,
          workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          prerequisiteIds: [],
          priority: 'new_learning',
          delayedCheckDurationMinutes: 30,
        },
      ],
      retainedReviews: [{ objectiveId: 'obj_a', independentLocalDate: '2026-11-06' }],
      contingentDelayedObligations: [{ objectiveId: 'obj_b', horizonDays: 7, durationMinutes: 30 }],
    })
    expect(omittedDurationAndSuperseded.reconciledContingentObjectiveIds).toEqual(['obj_b'])
    expect(omittedDurationAndSuperseded.placements.filter(p => p.kind === 'contingent_delayed_reservation')).toHaveLength(0)
    expect(omittedDurationAndSuperseded.placements).toEqual([
      expect.objectContaining({
        objectiveId: 'obj_a',
        obligationKind: 'earned_retained_review',
      }),
    ])
    const retainedPlacement = omittedDurationAndSuperseded.placements[0]!
    expect((retainedPlacement.endUtcMs - retainedPlacement.startUtcMs) / 60_000).toBe(45)
    expect(omittedDurationAndSuperseded.capacity.requiredMinutes).toBe(45)

    // Duplicate contingentDelayedObligations are rejected even when reconciled by retainedReviews or supersededByMastery.
    expect(() => scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [{
        id: 'obj_a',
        order: 0,
        originalEstimatedMinutes: 90,
        effectiveMinutes: 0,
        treatment: 'standard',
        supersededByMastery: true,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        prerequisiteIds: [],
        priority: 'new_learning',
      }],
      retainedReviews: [{ objectiveId: 'obj_a', independentLocalDate: '2026-11-06', durationMinutes: 30 }],
      contingentDelayedObligations: [
        { objectiveId: 'obj_a', horizonDays: 7, durationMinutes: 30 },
        { objectiveId: 'obj_a', horizonDays: 7, durationMinutes: 30 },
      ],
    })).toThrow(/identities must be unique/i)

    // Zero teaching budget without supersededByMastery is rejected.
    expect(() => scheduleStudyPlanV2({
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: null,
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: dailyAvailability,
      blackoutDates: [],
      reviewIntervalsDays: [1],
      objectives: [{
        id: 'obj_a',
        order: 0,
        originalEstimatedMinutes: 90,
        effectiveMinutes: 0,
        treatment: 'standard',
        supersededByMastery: false,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        prerequisiteIds: [],
        priority: 'new_learning',
      }],
      retainedReviews: [],
      contingentDelayedObligations: [],
    })).toThrow(/proven mastery/i)
  })

  test('v2 reflow defers when in_progress/unresolved scoring exists, reports infeasible without dropping assessments, and projects safe public summaries', () => {
    const schedulingInput = {
      version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      timezone: 'America/Toronto',
      startLocalDate: '2026-11-06',
      targetLocalDate: '2026-11-06',
      sessionMinutes: 30,
      minRestMinutes: 5,
      availability: [{ weekday: 5, start: '09:00', end: '09:45' }],
      blackoutDates: [],
      reviewIntervalsDays: [1],
      objectives: [{
        id: 'obj_a',
        order: 0,
        originalEstimatedMinutes: 90,
        effectiveMinutes: 75,
        treatment: 'standard' as const,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        prerequisiteIds: [],
        priority: 'prerequisite_remediation' as const,
      }],
      retainedReviews: [],
      contingentDelayedObligations: [{ objectiveId: 'obj_a', horizonDays: 7, durationMinutes: 30 }],
    }

    const deferred = rebuildStudyPlanObligationsV2({
      version: LEARN_V2_SESSION_REFLOW_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      schedulingInput,
      existingSessions: [
        { id: 'sess_done', objectiveId: 'obj_a', status: 'completed' },
        { id: 'sess_live', objectiveId: 'obj_a', status: 'in_progress' },
      ],
    })
    expect(deferred).toMatchObject({
      version: LEARN_V2_SESSION_REFLOW_V2_VERSION,
      status: 'deferred',
      code: 'revision_replacement_deferred',
      blockingSessionIds: ['sess_live'],
      activePlanPreserved: true,
    })

    const infeasible = rebuildStudyPlanObligationsV2({
      version: LEARN_V2_SESSION_REFLOW_INPUT_V2_VERSION,
      nowUtcMs: NOV_6_UTC,
      schedulingInput,
      existingSessions: [
        { id: 'sess_done', objectiveId: 'obj_a', status: 'completed' },
        { id: 'sess_future', objectiveId: 'obj_a', status: 'planned' },
      ],
    })
    expect(infeasible).toMatchObject({
      version: LEARN_V2_SESSION_REFLOW_V2_VERSION,
      status: 'infeasible',
      activePlanPreserved: true,
    })

    // Public projection exposes safe duration & status, never proof digests or attempt secrets.
    const workload = deriveObjectiveWorkload({
      objectiveId: 'obj_a',
      blueprintRevisionId: 'bp_1',
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: NOV_6_UTC,
      masteryState: 'provisionally_known',
      calibrationProof: validCalibrationProof('obj_a'),
    })
    const publicSummary = projectSafeWorkloadSummary({ workload, status: 'deferred', extraReasonCodes: ['in_progress_session_active'] })
    expect(publicSummary).toEqual({
      version: 'learn-v2.public-workload.v1',
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      objectiveId: 'obj_a',
      originalEstimatedMinutes: 90,
      effectiveMinutes: 15,
      treatment: 'calibration_compact',
      status: 'deferred',
      expiresAtUtcMs: NOV_5_UTC + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      reasonCodes: ['calibration_compact_qualified', 'in_progress_session_active'],
    })
    expect(JSON.stringify(publicSummary)).not.toContain(DIGEST_A)
    expect(JSON.stringify(publicSummary)).not.toContain('cal_obj_a')
  })
})

describe('D2 storage manifest and LEARN_V2_CONTRACT integrity', () => {
  test('validateLearnV2Contract succeeds with all 6 D2 progression tables registered and bounded', () => {
    expect(validateLearnV2Contract(LEARN_V2_CONTRACT)).toEqual([])
    expect(LEARN_PROGRESSION_COLLECTIONS).toHaveLength(6)
    const contractTables = new Set(LEARN_V2_CONTRACT.persistence.tables.map(table => table.name))
    for (const entry of LEARN_PROGRESSION_STORAGE_MANIFEST) {
      expect(contractTables.has(entry.table)).toBe(true)
      expect(entry.export).toBe('metadata_only')
      expect(entry.voidDeletion).toBe('delete')
      expect(entry.accountDeletion).toBe('delete')
    }
    const snapshotSourcesEntry = LEARN_PROGRESSION_STORAGE_MANIFEST.find(entry => entry.table === 'learnReadinessSnapshotSources')
    expect(snapshotSourcesEntry?.withheldFields).toContain('sourceSnapshotId')
  })
})
