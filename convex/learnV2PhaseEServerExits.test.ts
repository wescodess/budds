/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_PHASE_E_COLLECTIONS,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
  type LearnPhaseECollection,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_LEARNER_MODEL_LIMITS } from '../shared/learn-v2-learner-model'
import {
  LEARN_OFFLINE_EVAL_LIMITS,
  LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
  evaluateLearnerModelOfflineShadow,
  type OfflineEvalObservationInput,
  type OfflineEvalTargetInput,
} from '../shared/learn-v2-learner-model-eval'
import { LEARNER_MODEL_MS_PER_UTC_DAY } from '../shared/learn-v2-learner-model-math'
import { buildPublishedLearningMeasurementReport } from '../shared/learn-v2-measurement-report'
import {
  conceptProofDetailPayloadSchema,
  freshConceptCheckResultPayloadSchema,
  howYoureLearningIndexResponsePayloadSchema,
  LEARN_V2_PROOF_OF_LEARNING_VERSION,
  preferencesAndControlsViewPayloadSchema,
  PROOF_OF_LEARNING_DISABLED_RESPONSE,
  supportObservationsViewPayloadSchema,
} from '../shared/learn-v2-proof-of-learning'
import {
  approveConceptMappingInTx,
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
} from './lib/learnConceptIdentity'
import {
  bindCommittedBlueprintConceptLineageInTx,
  computeObjectiveSubjectDigest,
} from './lib/learnConceptLineage'
import { projectPhaseERow } from './lib/learnPhaseEExport'
import { deletePhaseEVoidBatch } from './lib/learnPhaseERetention'
import {
  applyReviewClockEvidenceInTx,
  computeClockRetrievabilityAt,
  ensureReviewClockPolicyInTx,
  replayClockFromLedgerInTx,
} from './lib/learnReviewClock'
import { resolveBriefModelContextForOwnerInTx } from './lib/learnV2LearnerBrief'
import {
  recordKnowledgeObservationInTx,
  recordSupportObservationInTx,
} from './lib/learnV2LearnerModelIngestion'
import {
  completeAuthorityFenceInTx,
  rebuildLearnerModelProjectionInTx,
} from './lib/learnV2LearnerModelReplay'
import {
  getMasteryLadderStateForScope,
  recordMasteryLadderEvent,
} from './lib/learnV2MasteryLadder'
import { LEARN_REPORT_APPROVALS } from './lib/learnV2MeasurementReportAccess'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'
import {
  LEARNER_MODEL_EVAL_DISABLED_RESPONSE,
  runOfflineShadowEvaluationInTx,
} from './learnV2LearnerModelEval'
import { computationEpisode, computationInput } from '../tests/fixtures/learn-v2-measurement-computation'
import { buildHowYoureLearningDataset, HYL_HARNESS_STATES } from '../tests/fixtures/learn-v2-how-youre-learning'
import { seedMeasurementStorage, STORAGE_CANARIES } from '../tests/fixtures/learn-v2-measurement-storage'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const HOUR = 3_600_000
const NOW = Date.UTC(2027, 4, 20, 15, 0, 0)
const OWNER_IDENTITY = {
  tokenIdentifier: 'https://phase-e-exits.example|owner-1',
  name: 'Phase E Exit Owner',
  email: 'phase-e-exit-owner@example.com',
}
const REPORT_VIEWER_IDENTITY = {
  tokenIdentifier: 'https://phase-e-exits.example|report-viewer',
  subject: 'phase-e-report-viewer',
  name: 'Phase E Report Viewer',
}
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`
const PRIVATE_CANARIES = {
  rubricCriterion: 'CANARY_PHASE_E16_PRIVATE_RUBRIC_9901',
  rubricSnapshot: 'CANARY_PHASE_E16_RUBRIC_SNAPSHOT_9902',
  siblingPrompt: 'CANARY_PHASE_E16_SIBLING_FORM_9903',
  undeliveredPrompt: 'CANARY_PHASE_E16_UNDELIVERED_PROMPT_9905',
  referenceSolution: 'CANARY_PHASE_E16_REFERENCE_SOLUTION_9904',
} as const

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const runtimeFlags = vi.hoisted(() => ({
  // Dynamic test-only toggles (default strictly false)
  conceptIdentity: false,
  fsrsReviewClock: false,
  masteryLadder: false,
  learnerModel: false,
  learnerBriefModelContext: false,
  proofOfLearningUi: false,
  hasEpochs: false,
  phaseEAdmission: false,
  approvedEpochs: new Map<string, LearnTeachingEpoch>(),
  // Captured unmocked production constants for Exit Invariant 1
  actualPhaseE: {} as Record<string, boolean>,
  actualPhaseEFrozen: false,
  actualHasPhaseE: true,
  actualHasApprovedEpochs: true,
  actualApprovedEpochCount: -1,
  actualAdmissionControls: {} as Record<string, boolean>,
  actualMeasurementCapabilities: {} as Record<string, boolean>,
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  runtimeFlags.actualPhaseE = { ...actual.LEARN_PHASE_E_CAPABILITIES }
  runtimeFlags.actualPhaseEFrozen = Object.isFrozen(actual.LEARN_PHASE_E_CAPABILITIES)
  runtimeFlags.actualHasPhaseE = actual.HAS_PHASE_E_CAPABILITIES
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return runtimeFlags.conceptIdentity
        || runtimeFlags.fsrsReviewClock
        || runtimeFlags.masteryLadder
        || runtimeFlags.learnerModel
        || runtimeFlags.learnerBriefModelContext
        || runtimeFlags.proofOfLearningUi
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get conceptIdentity() { return runtimeFlags.conceptIdentity },
      get fsrsReviewClock() { return runtimeFlags.fsrsReviewClock },
      get masteryLadder() { return runtimeFlags.masteryLadder },
      get learnerModel() { return runtimeFlags.learnerModel },
      get learnerBriefModelContext() { return runtimeFlags.learnerBriefModelContext },
      get proofOfLearningUi() { return runtimeFlags.proofOfLearningUi },
    }),
  }
})

vi.mock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
  runtimeFlags.actualHasApprovedEpochs = actual.HAS_APPROVED_LEARN_TEACHING_EPOCHS
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return runtimeFlags.hasEpochs
    },
  }
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  runtimeFlags.actualApprovedEpochCount = actual.APPROVED_LEARN_TEACHING_EPOCHS.length
  runtimeFlags.actualAdmissionControls = { ...actual.LEARN_TEACHING_ADMISSION_CONTROLS }
  return {
    ...actual,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      const mocked = runtimeFlags.approvedEpochs.get(`${epochId}:${digest}`)
      return mocked ?? actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
    LEARN_TEACHING_ADMISSION_CONTROLS: Object.freeze({
      get phaseDAdmission() { return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission },
      get phaseDCanvasAdmission() { return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission },
      get phaseEAdmission() { return runtimeFlags.phaseEAdmission },
    }),
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  runtimeFlags.actualMeasurementCapabilities = { ...actual.LEARN_MEASUREMENT_CAPABILITIES }
  return actual
})

function resetAllFlagsOff() {
  runtimeFlags.conceptIdentity = false
  runtimeFlags.fsrsReviewClock = false
  runtimeFlags.masteryLadder = false
  runtimeFlags.learnerModel = false
  runtimeFlags.learnerBriefModelContext = false
  runtimeFlags.proofOfLearningUi = false
  runtimeFlags.hasEpochs = false
  runtimeFlags.phaseEAdmission = false
  runtimeFlags.approvedEpochs.clear()
}

function enableAllPhaseEFlags(epoch: LearnTeachingEpoch) {
  runtimeFlags.conceptIdentity = true
  runtimeFlags.fsrsReviewClock = true
  runtimeFlags.masteryLadder = true
  runtimeFlags.learnerModel = true
  runtimeFlags.learnerBriefModelContext = true
  runtimeFlags.proofOfLearningUi = true
  runtimeFlags.hasEpochs = true
  runtimeFlags.phaseEAdmission = true
  runtimeFlags.approvedEpochs.set(`${epoch.epochId}:${epoch.digest}`, epoch)
}

function buildPhaseEEpoch(epochId = 'phase-e16-exit.epoch.1'): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm: 'treatment',
    supportedContracts: ['learn-v2.teaching.v1'],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'prerequisite.v1',
      calibration: 'calibration.v1',
      learnerBrief: 'learner-brief.v1',
      practiceExposure: 'practice-exposure.v1',
      candidateCoverage: 'candidate-coverage.v1',
      generator: 'generator.v1',
      verifier: 'verifier.v1',
      content: 'content.v1',
      sourceLineage: 'source-lineage.v1',
      help: 'help.v1',
      scheduling: 'scheduling.v1',
      reflow: 'reflow.v1',
      replacement: 'replacement.v1',
      transition: 'transition.v1',
      scorer: 'scorer.v1',
      renderer: 'renderer.v1',
    },
    phaseEPolicies: {
      conceptMapping: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      reviewClock: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
      assessment: LEARN_V2_ASSESSMENT_V2_VERSION,
      masteryLadderThreshold: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      masteryLadderTransition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      learnerModel: LEARN_V2_LEARNER_MODEL_VERSION,
      knowledgeEstimate: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
      supportEstimate: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
      explicitPreferences: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      learnerBriefModelContext: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
    },
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

async function countAllPhaseERows(
  t: ReturnType<typeof convexTest>,
): Promise<Record<LearnPhaseECollection, number>> {
  return await t.run(async (ctx) => {
    const counts = {} as Record<LearnPhaseECollection, number>
    for (const table of LEARN_PHASE_E_COLLECTIONS) {
      const rows = await ctx.db.query(table).take(256)
      counts[table] = rows.length
    }
    return counts
  })
}

function makeOfflineEvalObservation(
  id: string,
  passed: boolean,
  ageDays: number,
  sourceKind: OfflineEvalObservationInput['sourceKind'] = 'instructional',
): OfflineEvalObservationInput {
  const acceptedAtUtcMs = NOW - ageDays * DAY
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
    availableAtUtcMs: acceptedAtUtcMs + 1_000,
    knowledgeResetEpoch: 0,
    sourceKind,
  }
}

function buildSyntheticPredictiveTargets(): OfflineEvalTargetInput[] {
  const targets: OfflineEvalTargetInput[] = []
  const populations = ['today', 'canvas'] as const
  const horizons = ['day_7', 'day_30'] as const
  const learnersPerStratum = LEARN_OFFLINE_EVAL_LIMITS.minContributingLearners

  for (const population of populations) {
    for (const horizon of horizons) {
      for (let i = 0; i < learnersPerStratum; i++) {
        const learnerKey = `learner_${population}_${horizon}_${String(i).padStart(3, '0')}`
        const willPass = i % 2 === 0
        targets.push({
          targetId: `target_${learnerKey}`,
          learnerKey,
          targetKey: 'concept:c1:capability:cap1',
          population,
          horizon,
          forecastAtUtcMs: NOW,
          activeKnowledgeResetEpoch: 0,
          targetSubmissionId: `sub_target_${learnerKey}`,
          startingLevel: i % 2 === 0 ? 'foundational' : 'working',
          formId: i % 2 === 0 ? 'form_a' : 'form_b',
          pasteOrFocusFlagged: i % 6 === 0,
          outcomeStatus: 'observed',
          outcomePassed: willPass,
          observations: [
            makeOfflineEvalObservation(`${learnerKey}-i1`, willPass, 4, 'instructional'),
            makeOfflineEvalObservation(`${learnerKey}-i2`, willPass, 2, 'instructional'),
            makeOfflineEvalObservation(`${learnerKey}-c1`, willPass, 10, 'measurement_cold'),
            makeOfflineEvalObservation(`${learnerKey}-d1`, i % 3 === 0, 20, 'measurement_delayed'),
          ],
        })
      }
    }
  }
  return targets
}

async function computeSealedPhaseCBaselineReport() {
  const episodes = await Promise.all([
    computationEpisode(1, { owner: 1, cold: 40, delayed: 90, horizon: 7 }),
    computationEpisode(2, { owner: 2, cold: 50, delayed: 85, horizon: 7 }),
    computationEpisode(3, { owner: 3, cold: 35, delayed: 80, horizon: 7 }),
    computationEpisode(4, { owner: 4, cold: 45, delayed: 95, horizon: 7 }),
    computationEpisode(5, { owner: 5, cold: 55, delayed: 88, horizon: 7 }),
    computationEpisode(6, { owner: 6, cold: 40, delayed: 82, horizon: 7 }),
    computationEpisode(7, { owner: 7, cold: 30, delayed: 78, horizon: 7 }),
    computationEpisode(8, { owner: 8, cold: 60, delayed: 92, horizon: 7 }),
    computationEpisode(9, { owner: 9, cold: 50, delayed: 86, horizon: 7 }),
    computationEpisode(10, { owner: 10, cold: 45, delayed: 90, horizon: 7 }),
  ])
  const rows = episodes.flatMap(entry => [entry.episode, entry.watermark])
  const input = await computationInput(rows)
  return await buildPublishedLearningMeasurementReport(input)
}

async function seedPhaseECrossSliceGraph(
  ctx: MutationCtx,
  userId: string,
  epoch: LearnTeachingEpoch,
) {
  await ctx.db.insert('users', {
    tokenIdentifier: userId,
    name: 'Phase E Exit Owner',
    learnV2Entitlement: { enabled: true, updatedAt: NOW - 45 * DAY },
    learnTeachingMembership: {
      version: LEARN_TEACHING_MEMBERSHIP_VERSION,
      arm: epoch.arm,
      epochId: epoch.epochId,
      digest: epoch.digest,
      boundAt: NOW - 45 * DAY,
    },
  })

  const measurement = await seedMeasurementStorage(ctx, userId)
  const { learningVoidId, blueprintRevisionId, objectiveId } = measurement.scope

  const teachingExecutionRef = {
    kind: 'treatment',
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    epochId: epoch.epochId,
    digest: epoch.digest,
  } as const

  await ctx.db.patch(learningVoidId, {
    title: 'Biology 201 — Enzyme Kinetics',
    teachingExecutionRef,
  })
  await ctx.db.patch(blueprintRevisionId, {
    teachingExecutionRef,
  })
  await ctx.db.patch(measurement.studySessionId, {
    teachingExecutionRef,
  })

  await ctx.db.patch(objectiveId, {
    title: 'Predict Km and Vmax shifts under competitive and non-competitive inhibition',
    assessmentContract: {
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Solve without external hints.',
      passingScorePercent: 80,
      criteria: [
        {
          key: 'boundary',
          description: PRIVATE_CANARIES.rubricCriterion,
          weightPercent: 50,
        },
        {
          key: 'conservation',
          description: `${PRIVATE_CANARIES.rubricCriterion}-mechanism`,
          weightPercent: 50,
        },
      ],
      essentialCriterionKeys: ['boundary', 'conservation'],
    },
  })

  await ctx.db.patch(measurement.scope.contextPins.sessionContentId, {
    assessmentRubricSnapshot: JSON.stringify({
      secretRubric: PRIVATE_CANARIES.rubricSnapshot,
      referenceSolution: PRIVATE_CANARIES.referenceSolution,
      passingPercent: 80,
    }),
  })

  await ctx.db.patch(measurement.rows.learnAssessmentOpportunities, {
    phase: 'scored_pass',
  })

  await ctx.db.insert('learnObjectiveSources', {
    userId,
    objectiveId,
    sourceSnapshotId: measurement.sourceSnapshotId,
    coverage: 'strong',
  })

  const objective = (await ctx.db.get(objectiveId))!

  // Seed 4 separated sealed checks across distinct days (1 calibration cold + 3 independent passes)
  // so E7 attains `independent`, E9 Knowledge reaches `ready`, and E12 has cold vs later proof.
  const attemptDates = [NOW - 10 * DAY, NOW - 7 * DAY, NOW - 5 * DAY, NOW - 3 * DAY]
  const sealedChecks: Array<{
    caseId: Id<'learnAssessmentCases'>
    opportunityId: Id<'learnAssessmentOpportunities'>
    submissionId: Id<'learnResponses'>
    attemptId: Id<'masteryAttempts'>
    scoringExecutionId: Id<'learnScoringExecutions'>
    acceptedAt: number
    passed: boolean
  }> = []

  // Seed a separately delivered test-only session for the 3rd independent pass
  // (E7 requires the 3rd independent pass to be separately delivered test-only).
  const testOnlySessionId = await ctx.db.insert('studySessions', {
    userId,
    studyPlanRevisionId: measurement.scope.contextPins.studyPlanRevisionId,
    primaryObjectiveId: objectiveId,
    scheduledStartAt: NOW - 3 * DAY - HOUR,
    scheduledEndAt: NOW - 3 * DAY,
    status: 'completed',
    revision: 1,
    placementKind: 'retained_review',
    timezone: 'UTC',
    teachingExecutionRef,
  })

  for (let idx = 0; idx < attemptDates.length; idx++) {
    const acceptedAt = attemptDates[idx]!
    const isCold = idx === 0
    const isThirdIndependentPass = idx === 3
    const passed = !isCold
    const key = `e16-check-${idx}`
    const checkStudySessionId = isThirdIndependentPass ? testOnlySessionId : measurement.studySessionId
    const checkScope = {
      ...measurement.scope,
      contextPins: {
        ...measurement.scope.contextPins,
        studySessionId: checkStudySessionId,
      },
    }
    const responseText = isCold
      ? 'Cold sealed explanation: both inhibitors slow the enzyme.'
      : `Verified independent response #${idx + 1}: competitive raises apparent Km while preserving Vmax; non-competitive lowers Vmax.`

    const caseId = await ctx.db.insert('learnAssessmentCases', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: acceptedAt - HOUR,
      caseKey: `case-${key}`,
      scenarioFingerprint: `sha256:${key.padEnd(64, '1').slice(0, 64)}`,
      solutionFingerprint: `sha256:${key.padEnd(64, '2').slice(0, 64)}`,
      identityPolicyVersion: 'identity.v1',
      usageClass: 'unknown',
      pilotSpaceId: learningVoidId,
    })
    const caseValidationId = await ctx.db.insert('learnMeasurementValidations', {
      ...measurement.base,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      assessmentContractDigest: DIGEST_A,
      depth: 'working',
      evidenceStatus: 'available',
      subject: { kind: 'case', caseId },
      subjectRevision: 1,
      subjectDigest: DIGEST_A,
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'novel',
      validatorVersion: 'val.v1',
      validatorModel: null,
      promptVersion: 'prompt.v1',
      harnessArtifactDigest: DIGEST_A,
      comparedCatalogRevision: 1,
      corpusDigest: DIGEST_A,
      coverageWatermark: `wm-${key}`,
      createdAt: acceptedAt - HOUR,
    })
    await ctx.db.patch(caseId, {
      usageClass: 'instructional',
      identityValidationId: caseValidationId,
    })

    const assessmentPins = isCold
      ? {
          kind: 'calibration' as const,
          caseId,
          promptDigest: `digest-${key}`,
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          assessmentContractDigest: 'assessment-digest',
          supportManifestDigest: 'support-hash',
        }
      : {
          kind: 'session_application' as const,
          caseId,
          promptDigest: `digest-${key}`,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: 'rubric-digest',
          supportManifestDigest: 'support-hash',
        }

    const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
      ...measurement.base,
      ...checkScope,
      teachingExecutionRef,
      evidenceStatus: 'available',
      delayedCheckId: `opp-${key}`,
      purpose: isCold ? { kind: 'calibration' as const } : { kind: 'independent_application' as const },
      assessmentPins,
      scoringBinding: measurement.scoringBinding,
      phase: passed ? 'scored_pass' : 'scored_fail',
      revision: 1,
      eligibilityPolicyVersion: 'eligibility.v1',
      operationalEligibility: 'eligible',
      dueAt: acceptedAt - HOUR,
      openAt: acceptedAt - HOUR,
      closeAt: acceptedAt + 6 * HOUR,
      checkSequence: idx,
      originalSlot: true,
      createdAt: acceptedAt - HOUR,
    })

    const exposureId = await ctx.db.insert('learnAssessmentExposures', {
      ...measurement.base,
      caseId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      studySessionId: checkStudySessionId,
      assessmentOpportunityId: opportunityId,
      teachingExecutionRef,
      purpose: isCold ? 'calibration' : 'retained_check',
      status: 'granted',
      projectionDigest: `proj-${key}`,
      deliveryReceiptHash: `rcpt-${key}`,
      serverTime: acceptedAt - 10 * 60_000,
      policyVersion: 'disclosure.v1',
      provenanceVersion: 'grant.v1',
      createdAt: acceptedAt - 10 * 60_000,
    })

    const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
      ...measurement.base,
      learningVoidId,
      idempotencyKeyHash: `idem-${key}`,
      requestDigest: `req-${key}`,
      commandVersion: 'accept.v1',
      result: { kind: 'rejected', reasonCode: 'prep' },
      expiresAt: acceptedAt + 90 * DAY,
      createdAt: acceptedAt,
    })

    const payload = { kind: 'text' as const, text: responseText }
    const payloadDigest = await privacyDigest(payload)

    const submissionId = await ctx.db.insert('learnResponses', {
      ...measurement.base,
      ...checkScope,
      teachingExecutionRef,
      evidenceStatus: 'available',
      acceptedAt,
      payloadDigest,
      confidence: 4,
      assistanceSnapshot: {
        ...measurement.assistanceSnapshot,
        state: 'unassisted',
        substantiveHintUsedAt: null,
        outsideHelp: 'not_reported',
      },
      validitySnapshot: {
        ...measurement.validitySnapshot,
        masteryEligible: true,
      },
      bodyAvailability: 'available',
      currentEligibility: 'eligible',
      responseContractVersion: 'response.v1',
      disclosurePolicyVersion: 'disclosure.v1',
      receiptId,
      assessmentOpportunityId: opportunityId,
      assessmentPins,
      scoringBinding: measurement.scoringBinding,
      deliveryGrantId: exposureId,
      baselineEpoch: 'fixture-epoch',
      flow: 'v2_today',
      createdAt: acceptedAt,
    })

    await ctx.db.insert('learnResponseBodies', {
      ...measurement.base,
      learningVoidId,
      submissionId,
      payload,
      payloadDigest,
      payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
      createdAt: acceptedAt,
    })

    await ctx.db.patch(receiptId, {
      result: { kind: 'accepted', submissionId, acceptedAt },
      expiresAt: undefined,
    })

    const criterionResults = [
      { key: 'boundary', awarded: passed },
      { key: 'conservation', awarded: passed },
    ]
    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId,
      objectiveId,
      studySessionId: checkStudySessionId,
      kind: isCold ? 'calibration' : 'independent_application',
      attemptedAt: acceptedAt,
      scoreCommittedAt: acceptedAt + 5_000,
      idempotencyKey: `attempt-${key}-${acceptedAt}`,
      submissionId,
      assessmentOpportunityId: opportunityId,
      serverScorePercent: passed ? 100 : 0,
      criterionResultsJson: JSON.stringify(criterionResults),
      usedHint: false,
      usedReveal: false,
    })

    const jobId = await ctx.db.insert('learnJobs', {
      userId,
      learningVoidId,
      type: 'score_check',
      status: 'succeeded',
      revision: 1,
      idempotencyKey: `score-job-${key}-${acceptedAt}`,
    })

    const scoringExecutionId = await ctx.db.insert('learnScoringExecutions', {
      ...measurement.base,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'assessment.v1',
      assessmentContractDigest: 'assessment-digest',
      depth: 'working',
      evidenceStatus: 'available',
      assessmentOpportunityId: opportunityId,
      submissionId,
      jobId,
      dispatchOrdinal: 1,
      leaseIdentityHash: `lease-${key}`,
      dispatchedAt: acceptedAt,
      responseDigest: DIGEST_B,
      assessmentPins,
      scoringBinding: measurement.scoringBinding,
      frozenConfiguration: { digest: 'config-digest', snapshot: STORAGE_CANARIES.configuration },
      requestDigest: 'request-hash',
      requestBytes: 128,
      transportSettingsDigest: 'transport-hash',
      observedIdentity: {
        status: 'verified',
        requestedScorerModel: 'fixture-model',
        returnedScorerModel: 'fixture-model',
        generationId: null,
        servingProvider: null,
        upstreamRequestId: null,
        endpoint: null,
        revision: null,
        fingerprint: null,
        observationSource: 'fixture',
        observationVersion: 'observation.v1',
        observedAt: acceptedAt + 100,
      },
      outcome: 'validated',
      verdict: {
        criterionResults,
        misconceptionTags: isCold ? ['confused_concepts'] : [],
        scorePercent: passed ? 100 : 0,
        verdictDigest: DIGEST_A,
        responseDigest: DIGEST_B,
      },
      usage: null,
      integrityResult: 'verified',
    })

    await ctx.db.patch(opportunityId, {
      phase: passed ? 'scored_pass' : 'scored_fail',
      deliveryGrantId: exposureId,
      submissionId,
      authoritativeAttemptId: attemptId,
    })

    await ctx.db.insert('learnResponseEvidenceLinks', {
      ...measurement.base,
      evidenceStatus: 'available',
      submissionId,
      learningVoidId,
      aggregate: { learningVoidId },
      dependency: {
        kind: 'snapshot',
        sourceSnapshotId: measurement.sourceSnapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        supportManifestDigest: 'support-hash',
      },
      createdAt: acceptedAt,
    })

    sealedChecks.push({
      caseId,
      opportunityId,
      submissionId,
      attemptId,
      scoringExecutionId,
      acceptedAt,
      passed,
    })
  }

  // Seed an undelivered sibling reserve form containing PRIVATE_CANARIES.siblingPrompt
  // and PRIVATE_CANARIES.undeliveredPrompt so zero-leak canary scans are non-tautological.
  const siblingCaseId = await ctx.db.insert('learnAssessmentCases', {
    userId,
    storageVersion: 'learn-v2.measurement-storage.v1',
    createdAt: NOW - 20 * DAY,
    caseKey: 'case-e16-sibling-reserve-canary',
    scenarioFingerprint: `sha256:${'sibling'.padEnd(64, '3').slice(0, 64)}`,
    solutionFingerprint: `sha256:${'sibling'.padEnd(64, '4').slice(0, 64)}`,
    identityPolicyVersion: 'identity.v1',
    identityValidationId: measurement.rows.learnMeasurementValidations,
    usageClass: 'measurement_reserved',
    pilotSpaceId: learningVoidId,
    reservedAt: NOW - 20 * DAY,
  })
  const siblingGenJobId = await ctx.db.insert('learnJobs', {
    userId,
    learningVoidId,
    type: 'generate_blueprint',
    status: 'succeeded',
    revision: 1,
    idempotencyKey: 'e16-sibling-item-gen-job',
  })
  await ctx.db.insert('learnMeasurementItems', {
    ...measurement.base,
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: 'assessment.v1',
    assessmentContractDigest: 'assessment-digest',
    depth: 'working',
    evidenceStatus: 'available',
    familyId: measurement.rows.learnMeasurementFamilies,
    familyRevision: 1,
    itemKey: 'item-e16-sibling-canary',
    revision: 1,
    caseId: siblingCaseId,
    formLabel: 'D',
    reserve: true,
    prompt: PRIVATE_CANARIES.undeliveredPrompt,
    declaredStimulus: PRIVATE_CANARIES.siblingPrompt,
    promptDigest: DIGEST_A,
    responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
    scoringSpecId: measurement.rows.learnMeasurementScoringSpecs,
    scoringSpecRevision: 1,
    scoringSpecDigest: DIGEST_B,
    publicationValidationId: measurement.rows.learnMeasurementValidations,
    generatorVersion: 'generator.v1',
    generationJobId: siblingGenJobId,
    inputDigest: 'input-e16-d',
    catalogRevision: 1,
    supportManifestDigest: 'support-e16-d',
    status: 'published',
    createdAt: NOW - 20 * DAY,
  })

  // Seed one unseen validated instructional case so requestFreshConceptCheck evaluates `eligible`.
  const unseenCaseId = await ctx.db.insert('learnAssessmentCases', {
    userId,
    storageVersion: 'learn-v2.measurement-storage.v1',
    createdAt: NOW - 2 * DAY,
    caseKey: 'case-e16-unseen-fresh-check',
    scenarioFingerprint: `sha256:${'unseen'.padEnd(64, '5').slice(0, 64)}`,
    solutionFingerprint: `sha256:${'unseen'.padEnd(64, '6').slice(0, 64)}`,
    identityPolicyVersion: 'identity.v1',
    usageClass: 'unknown',
    pilotSpaceId: learningVoidId,
  })
  const unseenValidationId = await ctx.db.insert('learnMeasurementValidations', {
    ...measurement.base,
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_A,
    depth: 'working',
    evidenceStatus: 'available',
    subject: { kind: 'case', caseId: unseenCaseId },
    subjectRevision: 1,
    subjectDigest: DIGEST_A,
    check: 'same_case_novelty',
    decision: 'pass',
    reasonCode: 'novel',
    validatorVersion: 'val.v1',
    validatorModel: null,
    promptVersion: 'prompt.v1',
    harnessArtifactDigest: DIGEST_A,
    comparedCatalogRevision: 1,
    corpusDigest: DIGEST_A,
    coverageWatermark: 'wm-unseen-fresh-check',
    createdAt: NOW - 2 * DAY,
  })
  await ctx.db.patch(unseenCaseId, {
    usageClass: 'instructional',
    identityValidationId: unseenValidationId,
  })

  return {
    measurement,
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    objective,
    sealedChecks,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  resetAllFlagsOff()
  LEARN_REPORT_APPROVALS.splice(0)
})

afterEach(() => {
  resetAllFlagsOff()
  LEARN_REPORT_APPROVALS.splice(0)
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Phase E16 Exit Invariant 1 — M1 closed-beta production flags are explicitly enabled', { timeout: 20_000 }, () => {
  test('all Phase E, teaching epoch, admission, and measurement flags ship enabled for M1 closed beta', () => {
    expect(runtimeFlags.actualPhaseEFrozen).toBe(true)
    expect(runtimeFlags.actualPhaseE).toEqual({
      conceptIdentity: true,
      fsrsReviewClock: true,
      masteryLadder: true,
      learnerModel: true,
      learnerBriefModelContext: true,
      proofOfLearningUi: true,
    })
    expect(runtimeFlags.actualHasPhaseE).toBe(true)
    expect(runtimeFlags.actualHasApprovedEpochs).toBe(true)
    expect(runtimeFlags.actualApprovedEpochCount).toBe(1)
    expect(runtimeFlags.actualAdmissionControls).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      phaseEAdmission: true,
    })
    const measurementEntries = Object.entries(runtimeFlags.actualMeasurementCapabilities)
    expect(measurementEntries.length).toBeGreaterThan(0)
    for (const [key, value] of measurementEntries) {
      expect(value, `Expected LEARN_MEASUREMENT_CAPABILITIES.${key} to ship true for M1 closed beta`).toBe(true)
    }
    expect(LEARN_PHASE_E_COLLECTIONS).toHaveLength(18)
    for (const state of HYL_HARNESS_STATES) {
      const built = buildHowYoureLearningDataset(state)
      expect(built.dataset.index.status).toBe('ok')
      expect(built.dataset.support.status).toBe('ok')
      expect(built.dataset.preferences.status).toBe('ok')
    }
  })
})

describe('Phase E16 Exit Invariant 2 — #642 capability-off parity with zero Phase E side-effects', { timeout: 20_000 }, () => {
  test('all Phase E endpoints fail closed/disabled with zero Phase E table writes when flags are off', async () => {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER_IDENTITY)
    const viewer = t.withIdentity(REPORT_VIEWER_IDENTITY)

    const seeded = await t.run(async ctx =>
      await seedMeasurementStorage(ctx, OWNER_IDENTITY.tokenIdentifier),
    )

    const indexOff = await owner.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})
    expect(indexOff).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)

    const supportOff = await owner.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})
    expect(supportOff).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)

    const prefsOff = await owner.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})
    expect(prefsOff).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)

    const modelStateOff = await owner.query(api.learnV2LearnerModelControls.getLearnerModelState, {})
    expect(modelStateOff).toMatchObject({ status: 'disabled' })

    const modelProjOff = await owner.query(api.learnV2LearnerModelControls.getLearnerModelProjections, {})
    expect(modelProjOff).toMatchObject({ status: 'disabled' })

    const setPrefOff = await owner.mutation(api.learnV2LearnerModelControls.setPreference, {
      key: 'pace',
      paceValue: 'shorter_steps',
      expectedRevision: 0,
      idempotencyKey: 'e16-off-pref-1',
    })
    expect(setPrefOff).toMatchObject({ status: 'disabled' })

    const disablePrefOff = await owner.mutation(api.learnV2LearnerModelControls.disablePreference, {
      key: 'pace',
      expectedRevision: 0,
      idempotencyKey: 'e16-off-disable-pref-1',
    })
    expect(disablePrefOff).toMatchObject({ status: 'disabled' })

    const clearPrefOff = await owner.mutation(api.learnV2LearnerModelControls.clearPreference, {
      key: 'pace',
      expectedRevision: 0,
      idempotencyKey: 'e16-off-clear-pref-1',
    })
    expect(clearPrefOff).toMatchObject({ status: 'disabled' })

    const openDisputeOff = await owner.mutation(api.learnV2LearnerModelControls.openEvidenceDispute, {
      disputeKind: 'result',
      disputeLayer: 'both',
      expectedStateRevision: 0,
      reasonCode: 'owner_dispute_result',
      idempotencyKey: 'e16-off-open-dispute-1',
    })
    expect(openDisputeOff).toMatchObject({ status: 'disabled' })

    const createConceptOff = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Off-state concept should not persist',
      canonicalDefinition: 'Disabled Phase E must never write concept rows.',
    })
    expect(createConceptOff).toEqual({
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'disabled',
      reasonCodes: ['disabled'],
    })

    const clearKnowledgeOff = await owner.mutation(api.learnV2LearnerModelControls.clearKnowledgeEstimates, {
      expectedStateRevision: 0,
      idempotencyKey: 'e16-off-clear-k-1',
    })
    expect(clearKnowledgeOff).toMatchObject({ status: 'disabled' })

    const clearSupportOff = await owner.mutation(api.learnV2LearnerModelControls.clearSupportObservations, {
      expectedStateRevision: 0,
      idempotencyKey: 'e16-off-clear-s-1',
    })
    expect(clearSupportOff).toMatchObject({ status: 'disabled' })

    const togglePersonalizationOff = await owner.mutation(api.learnV2LearnerModelControls.setPersonalizationEnabled, {
      enabled: false,
      expectedStateRevision: 0,
      idempotencyKey: 'e16-off-pause-1',
    })
    expect(togglePersonalizationOff).toMatchObject({ status: 'disabled' })

    const conceptsOff = await owner.query(api.learnConcepts.listOwnerConcepts, {})
    expect(conceptsOff).toEqual({
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'disabled',
      reasonCodes: ['disabled'],
    })

    const viewerGrantIdOff = await t.run(async ctx =>
      await ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: REPORT_VIEWER_IDENTITY.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: NOW,
        cohortVersion: 'phase-e16-exit.cohort.v1',
        epoch: 'phase-e16-exit.epoch.1',
        principalBindingVersion: 'e16.binding.v1',
        grantVersion: 'e16.grant.v1',
        status: 'active',
        grantedAt: NOW - DAY,
        expiresAt: NOW + 7 * DAY,
      }),
    )

    const ladderReportOff = await viewer.query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: viewerGrantIdOff,
      cutoffUtcMs: NOW,
    })
    expect(ladderReportOff).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'disabled',
      reasonCodes: ['phase_e_mastery_ladder_disabled'],
    })

    const evalOff = await t.query(internal.learnV2LearnerModelEval.runOfflineShadowEvaluation, {
      userId: OWNER_IDENTITY.tokenIdentifier,
      evaluationId: 'e16-off-eval',
      bootstrapSeed: 'e16-seed',
    })
    expect(evalOff).toEqual(LEARNER_MODEL_EVAL_DISABLED_RESPONSE)

    const briefContextOff = await t.run(async ctx =>
      await resolveBriefModelContextForOwnerInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        learningVoidId: seeded.scope.learningVoidId,
        blueprintRevisionId: seeded.scope.blueprintRevisionId,
        primaryObjectiveId: seeded.scope.objectiveId,
        asOfUtcMs: NOW,
      }),
    )
    expect(briefContextOff).toEqual({ active: false })

    // Zero writes to ANY of the 18 additive Phase E tables while flags are off.
    const countsAfterOffCalls = await countAllPhaseERows(t)
    for (const table of LEARN_PHASE_E_COLLECTIONS) {
      expect(countsAfterOffCalls[table], `Expected 0 rows in ${table} while Phase E flags are off`).toBe(0)
    }
  })
})

describe('Phase E16 Exit Invariant 3 & 4 — Phase C baseline replay determinism + Offline Eval honest status', { timeout: 20_000 }, () => {
  test('Phase C baseline report replays identically and offline Learner Model eval reports ready_to_run (never passed)', async () => {
    // 1. Capture Phase C baseline report BEFORE any Phase E activity.
    const phaseCBefore = await computeSealedPhaseCBaselineReport()

    // 2. Run offline Learner Model shadow evaluation on synthetic predictive strata across all 4 cells.
    const t = convexTest(schema, modules)
    const epoch = buildPhaseEEpoch('phase-e16-eval.epoch.1')
    enableAllPhaseEFlags(epoch)

    // Seed entitled owner so owner-scoped offline eval passes access check.
    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER_IDENTITY.tokenIdentifier,
        name: 'Phase E Eval Owner',
        learnV2Entitlement: { enabled: true, updatedAt: NOW - DAY },
      })
    })

    const syntheticTargets = buildSyntheticPredictiveTargets()
    const directReport = evaluateLearnerModelOfflineShadow({
      evaluationId: 'e16-offline-eval-synthetic',
      bootstrapSeed: 'e16-deterministic-seed-v1',
      bootstrapReplicates: 20,
      evidenceOrigin: 'synthetic_fixture',
      cutoffUtcMs: NOW,
      targets: syntheticTargets,
    })

    expect(directReport.version).toBe(LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION)
    expect(directReport.readinessStatus).toBe('ready_to_run')
    expect(directReport.readinessStatus).not.toBe('passed')
    expect(directReport.livePredictiveValidationStatus).toBe('not_passed_synthetic_only')
    expect(directReport.modelAdvicePermitted).toBe(false)
    expect(directReport.liveProviderSpendUsd).toBe(0)
    expect(directReport.strata).toHaveLength(4)

    // Verify Convex internal runner honors identical ready_to_run / not_passed_synthetic_only contract.
    const runnerResult = await t.run(async ctx =>
      await runOfflineShadowEvaluationInTx(
        {
          ...ctx,
          auth: {
            getUserIdentity: async () => OWNER_IDENTITY,
          },
        } as unknown as Parameters<typeof runOfflineShadowEvaluationInTx>[0],
        OWNER_IDENTITY.tokenIdentifier,
        {
          evaluationId: 'e16-offline-eval-synthetic',
          bootstrapSeed: 'e16-deterministic-seed-v1',
          bootstrapReplicates: 20,
          evidenceOrigin: 'synthetic_fixture',
          cutoffUtcMs: NOW,
          frozenTargets: syntheticTargets,
        },
      ),
    )
    expect(runnerResult.status).toBe('ok')
    if (runnerResult.status !== 'ok') throw new Error('Expected ok offline eval result')
    expect(runnerResult.report.readinessStatus).toBe('ready_to_run')
    expect(runnerResult.report.livePredictiveValidationStatus).toBe('not_passed_synthetic_only')
    expect(runnerResult.report.modelAdvicePermitted).toBe(false)
    expect(runnerResult.report.liveProviderSpendUsd).toBe(0)
    expect(runnerResult.report.reportDigest).toBe(directReport.reportDigest)

    // Verify real-DB empty/sparse shadow eval reports insufficient_data (never passed).
    const emptyShadowResult = await t.run(async ctx =>
      await runOfflineShadowEvaluationInTx(
        {
          ...ctx,
          auth: {
            getUserIdentity: async () => OWNER_IDENTITY,
          },
        } as unknown as Parameters<typeof runOfflineShadowEvaluationInTx>[0],
        OWNER_IDENTITY.tokenIdentifier,
        {
          evaluationId: 'e16-offline-eval-empty-db',
          bootstrapSeed: 'e16-deterministic-seed-v1',
          bootstrapReplicates: 10,
          evidenceOrigin: 'real_production_shadow',
          cutoffUtcMs: NOW,
        },
      ),
    )
    expect(emptyShadowResult.status).toBe('ok')
    if (emptyShadowResult.status !== 'ok') throw new Error('Expected ok empty shadow eval')
    expect(emptyShadowResult.report.readinessStatus).toBe('insufficient_data')
    expect(emptyShadowResult.report.livePredictiveValidationStatus).toBe('not_passed_insufficient_data')
    expect(emptyShadowResult.report.modelAdvicePermitted).toBe(false)
    expect(emptyShadowResult.report.liveProviderSpendUsd).toBe(0)

    // 3. Recompute Phase C baseline report AFTER Phase E execution and prove byte-for-byte replay parity.
    const phaseCAfter = await computeSealedPhaseCBaselineReport()
    expect(phaseCAfter).toEqual(phaseCBefore)

    // 4. Confirm real production flags match M1 closed-beta shipped state (evaluation does not mutate them).
    expect(runtimeFlags.actualHasPhaseE).toBe(true)
    expect(runtimeFlags.actualPhaseE.learnerModel).toBe(true)
    expect(runtimeFlags.actualPhaseE.learnerBriefModelContext).toBe(true)
  })
})

describe('Phase E16 Integrated Cross-Slice Exit Pipeline (E3 -> E4 -> E5/E6 -> E7 -> E8 -> E9 -> E10 -> E11 -> E12 -> E2)', { timeout: 20_000 }, () => {
  test('executes all Phase E slices coherently with zero leaks and clean export/deletion boundaries', async () => {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER_IDENTITY)
    const viewer = t.withIdentity(REPORT_VIEWER_IDENTITY)
    const epoch = buildPhaseEEpoch('phase-e16-integrated.epoch.1')
    enableAllPhaseEFlags(epoch)

    const phaseCBefore = await computeSealedPhaseCBaselineReport()

    const graph = await t.run(async ctx =>
      await seedPhaseECrossSliceGraph(ctx, OWNER_IDENTITY.tokenIdentifier, epoch),
    )

    // --- E3: Concept Identity + Capability + Approved Exact Objective Mapping ---
    const { conceptId, capabilityId, mappingId, targetKey } = await t.run(async (ctx) => {
      const created = await createOrUpdateConceptInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        mode: 'create',
        label: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
        canonicalDefinition: 'Competitive inhibitors raise apparent Km; non-competitive inhibitors lower Vmax.',
        learningVoidId: graph.learningVoidId,
        initialCapability: {
          operation: 'Predict Km and Vmax shifts under inhibitor types',
          coverageSummary: 'Analyze kinetic curves for competitive vs non-competitive inhibition.',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          criterionKeys: ['boundary', 'conservation'],
        },
        now: NOW - 11 * DAY,
      })
      const capId = created.capabilityId!
      const mapping = await approveConceptMappingInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        mode: 'direct',
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${graph.objectiveId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_A,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.objectiveId,
        conceptId: created.conceptId,
        capabilityId: capId,
        relation: 'exact',
        coveredCriterionKeys: ['boundary', 'conservation'],
        equivalenceBasis: 'Owner confirmed exact objective mapping.',
        idempotencyKey: 'e16-mapping-approve-1',
        now: NOW - 11 * DAY,
      })
      return {
        conceptId: created.conceptId,
        capabilityId: capId,
        mappingId: mapping.mappingId,
        targetKey: buildConceptTargetKey(created.conceptId, capId),
      }
    })

    // --- E4: Blueprint & Contribution Concept Lineage ---
    const lineageResult = await t.run(async (ctx) => {
      const subjectDigest = await computeObjectiveSubjectDigest(graph.objective)
      expect(subjectDigest).toMatch(/^sha256:[a-f0-9]{64}$/u)
      return await bindCommittedBlueprintConceptLineageInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        blueprintRevisionId: graph.blueprintRevisionId,
        committedObjectiveIds: [graph.objectiveId],
        objectiveCount: 1,
        maxCriteriaCount: 2,
        now: NOW - 10 * DAY,
      })
    })
    expect(lineageResult.invalidatedCount).toBe(0)

    // --- E5/E6: FSRS-7 Review Clock Ledger + Deterministic Replay ---
    const clockOutcome = await t.run(async (ctx) => {
      const policy = await ensureReviewClockPolicyInTx(ctx, OWNER_IDENTITY.tokenIdentifier, NOW - 10 * DAY)
      const latestCheck = graph.sealedChecks[2]!
      const applied = await applyReviewClockEvidenceInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId,
          capabilityId,
        },
        grade: 3,
        performedAtUtcMs: latestCheck.acceptedAt,
        committedAtUtcMs: latestCheck.acceptedAt + 5_000,
        canonicalEvidenceKey: `e16-clock-ev-${String(latestCheck.submissionId)}`,
        submissionId: latestCheck.submissionId,
        attemptId: latestCheck.attemptId,
        timezone: 'UTC',
      })
      const replayed = await replayClockFromLedgerInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        clockId: applied.clock._id,
        now: NOW,
      })
      const retrievability = computeClockRetrievabilityAt(replayed.clock, NOW)
      return { policy, applied, replayed, retrievability }
    })
    expect(clockOutcome.applied.status).toBe('applied')
    expect(clockOutcome.replayed.clock.stability).toBeGreaterThan(0)
    expect(clockOutcome.retrievability).toBeGreaterThan(0)
    expect(clockOutcome.retrievability).toBeLessThanOrEqual(1)

    // --- E7: Mastery Ladder v2 Progression + E8: Observational False-Readiness Report ---
    const ladderOutcome = await t.run(async (ctx) => {
      let lastRes: Awaited<ReturnType<typeof recordMasteryLadderEvent>> | null = null
      for (const check of graph.sealedChecks) {
        lastRes = await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: OWNER_IDENTITY.tokenIdentifier,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectiveId,
          submissionId: check.submissionId,
          attemptId: check.attemptId,
          assessmentOpportunityId: check.opportunityId,
          caseId: check.caseId,
          acceptedAtUtcMs: check.acceptedAt,
          scoreCommittedAtUtcMs: check.acceptedAt + 5_000,
          passed: check.passed,
          now: check.acceptedAt + 5_000,
        })
      }
      const state = await getMasteryLadderStateForScope(
        ctx,
        OWNER_IDENTITY.tokenIdentifier,
        graph.blueprintRevisionId,
        graph.objectiveId,
      )
      return { lastRes, state }
    })
    expect(ladderOutcome.lastRes?.status).toBe('recorded')
    expect(ladderOutcome.state.status).toBe('ok')
    expect(ladderOutcome.state.record?.rung).toBe('independent')

    const viewerGrantId = await t.run(async ctx =>
      await ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: REPORT_VIEWER_IDENTITY.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: NOW,
        cohortVersion: 'phase-e16-exit.cohort.v1',
        epoch: epoch.epochId,
        principalBindingVersion: 'e16.binding.v1',
        grantVersion: 'e16.grant.v1',
        status: 'active',
        grantedAt: NOW - DAY,
        expiresAt: NOW + 7 * DAY,
      }),
    )
    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: REPORT_VIEWER_IDENTITY.tokenIdentifier,
      principalBindingVersion: 'e16.binding.v1',
      grantVersion: 'e16.grant.v1',
      cohortVersion: 'phase-e16-exit.cohort.v1',
      epoch: epoch.epochId,
      protocolVersion: 'protocol.v1',
      baselineSha: '0'.repeat(40),
      frozenAt: NOW - DAY,
      owners: [OWNER_IDENTITY.tokenIdentifier],
      replacementPolicy: { kind: 'secondary_only' },
    })
    const ladderReport = await viewer.query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId,
      cutoffUtcMs: NOW,
    })
    expect(ladderReport.status).toBe('available')
    if (ladderReport.status !== 'available') throw new Error('Expected available mastery ladder report')
    expect(ladderReport.report.reportVersion).toBe(LEARN_V2_MASTERY_LADDER_REPORT_VERSION)
    expect(ladderReport.report.metricVersion).toBe(LEARN_V2_FALSE_READINESS_METRIC_VERSION)
    expect(ladderReport.report.causalComparisonSupported).toBe(false)
    expect(ladderReport.report.observationalOnly).toBe(true)

    // --- E9: Knowledge & Support Estimators + Deterministic Replay ---
    const replaySummary = await t.run(async (ctx) => {
      for (const check of graph.sealedChecks) {
        await recordKnowledgeObservationInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
          signalKind: 'canonical_scored_assessment',
          mappingId,
          submissionId: check.submissionId,
          scoringExecutionId: check.scoringExecutionId,
          attemptId: check.attemptId,
          caseId: check.caseId,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectiveId,
          componentKey: 'main',
          componentRosterSize: 1,
          passed: check.passed,
          t0Backed: true,
          assessedCapability: true,
          completePins: true,
          heldOutMeasurement: false,
          availableAtUtcMs: check.acceptedAt + 5_000,
          now: check.acceptedAt + 5_000,
        })
      }
      for (const check of graph.sealedChecks) {
        await recordSupportObservationInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
          mappingId,
          submissionId: check.submissionId,
          scoringExecutionId: check.scoringExecutionId,
          attemptId: check.attemptId,
          caseId: check.caseId,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectiveId,
          componentKey: 'main',
          usedSubstantiveHelp: true,
          passed: check.passed,
          confidenceRating: 4,
          misconceptionTags: check.passed ? [] : ['confused_concepts'],
          heldOutMeasurement: false,
          availableAtUtcMs: check.acceptedAt + 5_000,
          now: check.acceptedAt + 5_000,
        })
      }
      const first = await rebuildLearnerModelProjectionInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        conceptId,
        capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      const second = await rebuildLearnerModelProjectionInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        conceptId,
        capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      return { first, second }
    })
    expect(replaySummary.first.status).toBe('published')
    expect(replaySummary.second.status).toBe('published')
    if (replaySummary.first.status !== 'published' || replaySummary.second.status !== 'published') {
      throw new Error('Expected published learner model projections')
    }
    expect(replaySummary.first.knowledge.uncertainty).toBe('ready')
    expect(replaySummary.second.inputDigest).toBe(replaySummary.first.inputDigest)

    // --- E10: Explicit Preferences, 3-topic cap, Pause/Re-enable ---
    const setRep = await owner.mutation(api.learnV2LearnerModelControls.setPreference, {
      key: 'representation',
      cataloguePreferenceId: 'rep.worked_examples_first.v1',
      expectedRevision: 0,
      idempotencyKey: 'e16-pref-rep-1',
    })
    expect(setRep.status).toBe('ok')

    const setInterests = await owner.mutation(api.learnV2LearnerModelControls.setPreference, {
      key: 'example_interests',
      exampleInterests: ['Clinical pharmacology', 'Urban transit', 'Renewable microgrids'],
      expectedRevision: 0,
      idempotencyKey: 'e16-pref-interests-1',
    })
    expect(setInterests.status).toBe('ok')

    // 4th topic exceeds LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests (3) and must be rejected.
    await expect(
      owner.mutation(api.learnV2LearnerModelControls.setPreference, {
        key: 'example_interests',
        exampleInterests: ['One', 'Two', 'Three', 'Four'],
        expectedRevision: 1,
        idempotencyKey: 'e16-pref-interests-overcap',
      }),
    ).rejects.toThrow()
    expect(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests).toBe(3)

    // Drain scheduled E10 preference-invalidation batches and complete the authority fence
    // so E9 projections are live, current, and unfenced for E11 Brief & E12 Proof reads.
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.run(async (ctx) => {
      const state = await ctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', OWNER_IDENTITY.tokenIdentifier))
        .first()
      if (!state) throw new Error('Expected materialized learner model state')
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        conceptId,
        capabilityId,
        expectedInvalidationEpoch: state.invalidationEpoch,
        asOfUtcMs: NOW,
        now: NOW,
      })
      await completeAuthorityFenceInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        expectedInvalidationEpoch: state.invalidationEpoch,
        now: NOW,
      })
    })

    // --- E11: Learner Brief Model Context Extension (unconditional live unfenced verification) ---
    const teachingEpochPin = {
      kind: 'treatment',
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      epochId: epoch.epochId,
      digest: epoch.digest,
    } as const

    const briefContextActive = await t.run(async ctx =>
      await resolveBriefModelContextForOwnerInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        primaryObjectiveId: graph.objectiveId,
        asOfUtcMs: NOW,
        teachingEpochPin,
      }),
    )
    expect(briefContextActive.active).toBe(true)
    if (!briefContextActive.active) throw new Error('Expected active Brief model context')
    expect(briefContextActive.included).toBe(true)
    if (!briefContextActive.included) throw new Error('Expected included Brief model context')
    expect(briefContextActive.briefModelContextInput.targets).toHaveLength(1)
    expect(briefContextActive.briefModelContextInput.targets[0]?.availability).toBe('ready')
    expect(briefContextActive.briefModelContextInput.targets[0]?.supportAvailability).toBe('ready')
    expect(briefContextActive.briefModelContextInput.preferences?.representation).toBe('rep.worked_examples_first.v1')
    expect(briefContextActive.briefModelContextInput.preferences?.exampleInterests).toEqual([
      'Clinical pharmacology',
      'Urban transit',
      'Renewable microgrids',
    ])
    const briefJson = JSON.stringify(briefContextActive.briefModelContextInput)
    for (const canary of [...Object.values(PRIVATE_CANARIES), ...Object.values(STORAGE_CANARIES)]) {
      expect(briefJson).not.toContain(canary)
    }

    // --- E12: Payload-Safe Proof of Learning & "How you're learning" Projections (while live & unfenced) ---
    const indexRes = await owner.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})
    expect(indexRes.status).toBe('ok')
    const parsedIndex = howYoureLearningIndexResponsePayloadSchema.parse(indexRes)
    expect(parsedIndex.version).toBe(LEARN_V2_PROOF_OF_LEARNING_VERSION)
    expect(parsedIndex.items.some(item => item.targetKey === targetKey)).toBe(true)

    const detailRes = await owner.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId,
      capabilityId,
    })
    expect(detailRes.status).toBe('ok')
    const parsedDetail = conceptProofDetailPayloadSchema.parse(detailRes)
    expect(parsedDetail.targetKey).toBe(targetKey)
    expect(parsedDetail.mapping.primaryMappingId).toBe(mappingId)
    expect(parsedDetail.knowledgeEstimate.uncertainty).toBe('ready')
    expect(parsedDetail.proofComparison).toMatchObject({
      availability: 'available',
      unavailableReason: null,
    })
    expect(parsedDetail.proofComparison.coldWork).not.toBeNull()
    expect(parsedDetail.proofComparison.laterWork).not.toBeNull()
    expect(parsedDetail.masteryLadder.rung).toBe('independent')

    const supportRes = await owner.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})
    expect(supportRes.status).toBe('ok')
    const parsedSupport = supportObservationsViewPayloadSchema.parse(supportRes)
    expect(parsedSupport.modelEnabled).toBe(true)
    expect(parsedSupport.availability).toBe('ready')
    expect(parsedSupport.items.length).toBeGreaterThan(0)

    const prefsRes = await owner.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {
      learningVoidId: graph.learningVoidId,
    })
    expect(prefsRes.status).toBe('ok')
    const parsedPrefs = preferencesAndControlsViewPayloadSchema.parse(prefsRes)
    expect(parsedPrefs.preferences).toHaveLength(4)

    const freshCheckRes = await owner.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId,
      capabilityId,
      learningVoidId: graph.learningVoidId,
    })
    expect(freshCheckRes.status).toBe('eligible')
    if (freshCheckRes.status !== 'disabled') {
      freshConceptCheckResultPayloadSchema.parse(freshCheckRes)
    }

    // Zero private canaries, rubrics, sibling forms, undelivered prompts, percentages, or foreign answers in ANY E12 projection!
    const allE12Payloads = JSON.stringify({
      index: parsedIndex,
      detail: parsedDetail,
      support: parsedSupport,
      preferences: parsedPrefs,
      freshCheck: freshCheckRes,
    })
    for (const canary of [...Object.values(PRIVATE_CANARIES), ...Object.values(STORAGE_CANARIES)]) {
      expect(allE12Payloads).not.toContain(canary)
    }
    expect(allE12Payloads).not.toContain('referenceSolution')
    expect(allE12Payloads).not.toContain('scoringSpecPayload')

    // --- E10 Pause -> E11 model_disabled fallback -> Re-enable ---
    const modelStateBeforePause = await owner.query(api.learnV2LearnerModelControls.getLearnerModelState, {})
    if (modelStateBeforePause.status !== 'ok') throw new Error('Expected ok learner model state')
    const pausedRes = await owner.mutation(api.learnV2LearnerModelControls.setPersonalizationEnabled, {
      enabled: false,
      expectedStateRevision: modelStateBeforePause.stateRevision,
      idempotencyKey: 'e16-pause-personalization',
    })
    expect(pausedRes.status).toBe('ok')

    const briefContextPaused = await t.run(async ctx =>
      await resolveBriefModelContextForOwnerInTx(ctx, OWNER_IDENTITY.tokenIdentifier, {
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        primaryObjectiveId: graph.objectiveId,
        asOfUtcMs: NOW,
        teachingEpochPin,
      }),
    )
    expect(briefContextPaused).toEqual({ active: true, included: false, reasonCode: 'model_disabled' })

    const resumedRes = await owner.mutation(api.learnV2LearnerModelControls.setPersonalizationEnabled, {
      enabled: true,
      expectedStateRevision: pausedRes.status === 'ok' ? pausedRes.receipt.stateRevision : modelStateBeforePause.stateRevision + 1,
      idempotencyKey: 'e16-resume-personalization',
    })
    expect(resumedRes.status).toBe('ok')

    // --- E2: Personal Export Projection Safety + Void-Scoped Deletion Drain ---
    const projectedConcept = await t.run(async (ctx) => {
      const conceptDoc = (await ctx.db.get(conceptId))!
      return projectPhaseERow('learnConcepts', conceptDoc)
    })
    const exportedJson = JSON.stringify(projectedConcept)
    for (const canary of Object.values(PRIVATE_CANARIES)) {
      expect(exportedJson).not.toContain(canary)
    }
    expect(exportedJson).not.toContain('definitionDigest')

    const deletionDrain = await t.run(async (ctx) => {
      let hasMore = true
      let iterations = 0
      while (hasMore && iterations < 20) {
        hasMore = await deletePhaseEVoidBatch(
          ctx,
          OWNER_IDENTITY.tokenIdentifier,
          graph.learningVoidId,
          { hasMasteryLadderRecords: true, hasConceptRecords: true },
          NOW,
        )
        iterations += 1
      }
      const leftoverMappings = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER_IDENTITY.tokenIdentifier).eq('learningVoidId', graph.learningVoidId),
        )
        .take(8)
      return { hasMore, leftoverMappings: leftoverMappings.length }
    })
    expect(deletionDrain.hasMore).toBe(false)
    expect(deletionDrain.leftoverMappings).toBe(0)

    // Phase C baseline report still replays identically after full Phase E lifecycle!
    const phaseCAfter = await computeSealedPhaseCBaselineReport()
    expect(phaseCAfter).toEqual(phaseCBefore)
  })
})
