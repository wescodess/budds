/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  LEARN_V2_LEARNER_BRIEF_LIMITS,
  assertNoModelContextOrInterestsInRestrictedPayload,
  buildLearnGenerationProviderPayload,
  buildLearnerBrief,
  canonicalLearnBriefModelContextDigest,
  canonicalLearnJson,
  canonicalLearnerBriefDigest,
  parseLearnLearnerBriefModelContextV1,
  sha256LearnDigest,
  type BuildLearnerBriefInput,
} from '../shared/learn-v2-learner-brief'
import { LEARNER_MODEL_MS_PER_UTC_DAY } from '../shared/learn-v2-learner-model-math'
import { LEARN_V2_RESPONSE_CONTEXT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from '../shared/learn-v2-scheduling'
import {
  approveConceptMappingInTx,
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  disputeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { buildFrozenGenerationRequest } from './lib/learnV2GenerationPayload'
import { retrySessionContentGenerationInTx } from './learnV2SessionContent'
import type { VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import {
  assembleLearnerBriefForOwner,
  assertLearnerBriefCurrent,
  computeScopedHistoryWatermarkForOwner,
  freezeAssembledLearnerBriefForOwner,
  invalidateLearnerBriefDependenciesBatch,
  isLearnerBriefModelContextEnabled,
  pinBriefProviderRequestDigestForOwner,
  reconstructFrozenLearnerBriefPayloadForOwner,
} from './lib/learnV2LearnerBrief'
import {
  clearExplicitPreferenceInTx,
  setExplicitPreferenceInTx,
} from './lib/learnV2LearnerModelPreferences'
import { setPersonalizationEnabledInTx } from './lib/learnV2LearnerModelControls'
import {
  recordKnowledgeObservationInTx,
  recordSupportObservationInTx,
} from './lib/learnV2LearnerModelIngestion'
import { rebuildLearnerModelProjectionInTx } from './lib/learnV2LearnerModelReplay'
import { evaluateSessionAdmissionForOwner } from './lib/learnV2PrerequisiteReadiness'
import {
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LEARN_TEACHING_EXECUTION_REF_VERSION,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const NOW = 1_800_000_000_000
const OWNER = 'https://brief-model-context.example|owner-1'
const HELD_OUT_CANARY = 'HELD_OUT_CANARY_9911_DO_NOT_LEAK'
const UNTRUSTED_INTEREST_CANARY = 'Competitive Underwater Basket Weaving'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const testFlags = vi.hoisted(() => ({
  learnerModel: false,
  conceptIdentity: false,
  learnerBriefModelContext: false,
  phaseDAdmission: false,
  phaseEAdmission: false,
  approvedEpochs: new Map<string, LearnTeachingEpoch>(),
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return testFlags.learnerModel || testFlags.conceptIdentity || testFlags.learnerBriefModelContext
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get learnerModel() {
        return testFlags.learnerModel
      },
      get conceptIdentity() {
        return testFlags.conceptIdentity
      },
      get learnerBriefModelContext() {
        return testFlags.learnerBriefModelContext
      },
    }),
  }
})

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return testFlags.phaseDAdmission || testFlags.phaseEAdmission
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      const epoch = testFlags.approvedEpochs.get(`${epochId}::${digest}`)
      return epoch ?? actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
    LEARN_TEACHING_ADMISSION_CONTROLS: Object.freeze({
      get phaseDAdmission() {
        return testFlags.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return testFlags.phaseDAdmission
      },
      get phaseEAdmission() {
        return testFlags.phaseEAdmission
      },
    }),
  }
})

function buildPhaseEEpoch(): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: 'phase-e11-brief.epoch.1',
    arm: 'treatment',
    supportedContracts: ['learn-v2.teaching.v1'],
    convexAdapterVersion: 'learn-v2.teaching-adapter.v1',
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
  const digest = computeLearnTeachingEpochDigest(snapshot)
  return learnTeachingEpochSchema.parse({ ...snapshot, digest })
}

function makeBasePureBriefInput(overrides: Partial<BuildLearnerBriefInput> = {}): BuildLearnerBriefInput {
  return {
    asOfUtcMs: NOW,
    purpose: 'continuing_lesson',
    followUpReason: 'continuation',
    workload: {
      treatment: 'standard',
      effectiveScheduledMinutes: 25,
      calibrationProof: {
        status: 'none',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        reasonCode: 'standard_workload',
      },
    },
    goal: {
      desiredOutcome: 'Master vector dot products for geometric projections',
      voidTitle: 'Linear Algebra Foundations',
      mode: 'apply',
      desiredDepth: 'working',
      primaryObjective: {
        objectiveId: 'obj_primary_id',
        title: 'Compute dot products',
        capability: 'Compute and interpret dot products for projections',
        depth: 'working',
      },
      originatingThread: null,
    },
    prerequisites: [],
    observations: [],
    retrievalTarget: { status: 'not_applicable_no_prior_teaching' },
    remediation: null,
    preferences: null,
    caseHistory: [],
    allSourceSnapshotIds: ['src_primary_01'],
    ...overrides,
  }
}

type SeededBriefEnv = {
  epoch: LearnTeachingEpoch
  epochRef: {
    version: typeof LEARN_TEACHING_EXECUTION_REF_VERSION
    kind: 'treatment'
    epochId: string
    digest: string
  }
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  primaryObjectiveId: Id<'learnObjectives'>
  retrievalObjectiveId: Id<'learnObjectives'>
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  sourceExcerptId: Id<'learnSourceExcerpts'>
  sessionContentId: Id<'sessionContent'>
  threadId: Id<'learningThreads'>
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  mappingId: Id<'learnConceptMappings'>
  targetKey: string
  projectionId: Id<'learnLearnerModelProjections'>
}

async function seedPhaseEBriefEnvironment(
  ctx: MutationCtx,
  options: {
    userId?: string
    withReadyProjection?: boolean
    withSupportSignals?: boolean
    withHeldOutCanary?: boolean
    withThreadOverrides?: boolean
    withRetrievalMapping?: boolean
    epochBound?: boolean
  } = {},
): Promise<SeededBriefEnv> {
  const userId = options.userId ?? OWNER
  const epoch = buildPhaseEEpoch()
  testFlags.approvedEpochs.set(`${epoch.epochId}::${epoch.digest}`, epoch)
  const epochRef = {
    version: 'learn-v2.teaching-execution.v1' as const,
    kind: 'treatment' as const,
    epochId: epoch.epochId,
    digest: epoch.digest,
  }

  const seeded = await seedMeasurementStorage(ctx, userId)
  const { learningVoidId, scope, sourceSnapshotId, sourceExcerptId } = seeded
  const { blueprintRevisionId, objectiveId: primaryObjectiveId } = scope
  const { studyPlanId, studyPlanRevisionId, sessionContentId } = scope.contextPins
  const studySessionId = seeded.studySessionId

  const existingUser = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  const membershipPatch = options.epochBound === false
    ? {}
    : {
        learnTeachingMembership: {
          version: 'learn-v2.teaching-membership.v1' as const,
          arm: 'treatment' as const,
          epochId: epoch.epochId,
          digest: epoch.digest,
          boundAt: NOW - 10 * DAY,
        },
      }
  if (existingUser) {
    await ctx.db.patch(existingUser._id, {
      learnV2Entitlement: { enabled: true, updatedAt: NOW - 10 * DAY },
      ...membershipPatch,
    })
  }
  else {
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: 'Brief Model Context Learner',
      learnV2Entitlement: { enabled: true, updatedAt: NOW - 10 * DAY },
      ...membershipPatch,
    })
  }

  // Ensure live authority & structured assessment contract on primary objective + sources.
  await ctx.db.patch(learningVoidId, {
    status: 'active',
    activeBlueprintRevisionId: blueprintRevisionId,
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
  })
  await ctx.db.patch(blueprintRevisionId, {
    status: 'accepted',
    desiredOutcome: 'Apply linear algebra projections to geometric decomposition problems',
    mode: 'apply',
    desiredDepth: 'working',
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
  })
  await ctx.db.patch(studyPlanId, {
    activeRevisionId: studyPlanRevisionId,
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
  })
  await ctx.db.patch(studyPlanRevisionId, {
    status: 'accepted',
    blueprintRevisionId,
    blueprintRecordRevision: 1,
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
  })
  await ctx.db.patch(studySessionId, {
    status: 'ready',
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
  })
  await ctx.db.patch(primaryObjectiveId, {
    title: 'Compute orthogonal projections',
    capability: 'Compute orthogonal projections onto unit and non-unit vectors',
    depth: 'working',
    assessmentContract: {
      version: 'learn-v2.assessment.v1',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Compute the projection vector and verify orthogonality of the residual.',
      passingScorePercent: 80,
      criteria: [
        { key: 'dot-product', description: 'Compute inner product accurately', weightPercent: 50 },
        { key: 'scaling', description: 'Scale unit direction properly', weightPercent: 50 },
      ],
    },
  })
  await ctx.db.patch(sourceSnapshotId, {
    blueprintRevisionId,
    status: 'user_accepted',
    effectiveStatus: 'user_accepted',
    conflictStatus: 'clear',
    rightsStatus: 'permitted',
  })
  await ctx.db.patch(sourceExcerptId, {
    rightsStatus: 'permitted',
    excerpt: 'The orthogonal projection of u onto v equals ((u dot v) / (v dot v)) times v.',
  })

  // Ensure learnObjectiveSources links primary objective to accepted source snapshot.
  const existingObjSource = await ctx.db
    .query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', primaryObjectiveId).eq('sourceSnapshotId', sourceSnapshotId),
    )
    .first()
  if (!existingObjSource) {
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId: primaryObjectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
  }

  // Create a second objective for retrieval testing.
  const retrievalObjectiveId = await ctx.db.insert('learnObjectives', {
    userId,
    blueprintRevisionId,
    order: 2,
    title: 'Verify vector orthogonality',
    capability: 'Verify whether two vectors are orthogonal using inner products',
    depth: 'foundational',
    assessmentContract: {
      version: 'learn-v2.assessment.v1',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Test whether two vectors have zero dot product.',
      passingScorePercent: 80,
      criteria: [
        { key: 'zero-dot', description: 'Compute dot product and interpret zero', weightPercent: 100 },
      ],
    },
  })
  await ctx.db.insert('learnObjectiveSources', {
    userId,
    objectiveId: retrievalObjectiveId,
    sourceSnapshotId,
    coverage: 'strong',
  })

  // Create originating Canvas thread.
  const threadId = await ctx.db.insert('learningThreads', {
    userId,
    learningVoidId,
    authorityKind: 'standalone',
    originalNeed: 'Explain geometric projections clearly',
    outcomeProvenance: 'need_fallback',
    intent: 'understand',
    availableTime: '25',
    sourceScope: { kind: 'none' },
    evidenceState: 'none',
    lifecycle: 'ready',
    revision: 1,
    ...(options.epochBound === false ? {} : { teachingExecutionRef: epochRef }),
    createdAt: NOW - 5 * DAY,
    updatedAt: NOW - 5 * DAY,
  })

  if (options.withThreadOverrides) {
    await ctx.db.insert('learningThreadPreferences', {
      userId,
      threadId,
      key: 'representation',
      value: 'thread_geometric_diagrams',
      state: 'active',
      revision: 1,
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - 2 * DAY,
    })
    await ctx.db.insert('learningThreadPreferences', {
      userId,
      threadId,
      key: 'practice_style',
      value: 'suppressed_by_thread',
      state: 'disabled',
      revision: 2,
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - 2 * DAY,
    })
  }

  // Create Concept Identity + Capability + Approved Exact Mapping.
  const prevConceptFlag = testFlags.conceptIdentity
  const prevModelFlag = testFlags.learnerModel
  const prevPhaseE = testFlags.phaseEAdmission
  testFlags.conceptIdentity = true
  testFlags.learnerModel = true
  testFlags.phaseEAdmission = true

  const createdConcept = await createOrUpdateConceptInTx(ctx, userId, {
    mode: 'create',
    label: 'Orthogonal Vector Projection',
    canonicalDefinition: 'Decomposing a vector into parallel and orthogonal components.',
    learningVoidId,
    initialCapability: {
      operation: 'compute_projection',
      depth: 'working',
      transferDemand: 'near',
      permittedSupport: 'unassisted',
      criterionKeys: ['dot-product', 'scaling'],
    },
    now: NOW - 8 * DAY,
  })
  const conceptId = createdConcept.conceptId
  const capabilityId = createdConcept.capabilityId!
  const targetKey = buildConceptTargetKey(conceptId, capabilityId)

  const approvedMapping = await approveConceptMappingInTx(ctx, userId, {
    mode: 'direct',
    subjectKind: 'blueprint_objective',
    subjectKey: `objective:${primaryObjectiveId}`,
    subjectRevision: 1,
    subjectDigest: sha256LearnDigest({ objectiveId: primaryObjectiveId }),
    learningVoidId,
    blueprintRevisionId,
    objectiveId: primaryObjectiveId,
    conceptId,
    capabilityId,
    relation: 'exact',
    coveredCriterionKeys: ['dot-product', 'scaling'],
    equivalenceBasis: 'Matches orthogonal vector projection criteria.',
    reasonCode: 'owner_approved_exact',
    idempotencyKey: `approve-primary-${userId}`,
    now: NOW - 7 * DAY,
  })
  const mappingId = approvedMapping.mappingId

  // Seed 2 fresh unassisted passing observations -> `ready` with `more_passes`.
  const insertObservationSubmission = async (
    suffix: string,
    acceptedAt: number,
    passed: boolean,
    opts: { heldOut?: boolean, usedHelp?: boolean, misconceptionTags?: string[], rawBody?: string } = {},
  ) => {
    const caseId = await ctx.db.insert('learnAssessmentCases', {
      ...seeded.base,
      caseKey: `case-${suffix}-${acceptedAt}`,
      scenarioFingerprint: sha256LearnDigest({ scenario: suffix, acceptedAt }),
      solutionFingerprint: sha256LearnDigest({ solution: suffix, acceptedAt }),
      identityPolicyVersion: 'identity.v1',
      identityValidationId: seeded.rows.learnMeasurementValidations,
      usageClass: opts.heldOut ? 'measurement_reserved' : 'instructional',
      ...(opts.heldOut ? { reservedAt: acceptedAt - 2 * DAY } : {}),
    })

    const assisted = opts.usedHelp === true
    const assessmentPins = opts.heldOut
      ? {
          kind: 'measurement' as const,
          itemPins: {
            ...seeded.itemPins,
            caseId,
          },
        }
      : {
          kind: 'session_application' as const,
          caseId,
          promptDigest: sha256LearnDigest({ prompt: suffix }),
          rubricVersion: 'rubric.v1',
          rubricDigest: sha256LearnDigest({ rubric: suffix }),
          supportManifestDigest: sha256LearnDigest({ support: suffix }),
        }

    const oppId = seeded.rows.learnAssessmentOpportunities
    const subId = await ctx.db.insert('learnResponses', {
      ...seeded.base,
      ...seeded.scope,
      evidenceStatus: 'available',
      assessmentOpportunityId: oppId,
      deliveryGrantId: seeded.rows.learnAssessmentExposures,
      receiptId: seeded.rows.learnResponseCommandReceipts,
      responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
      flow: 'today',
      contextPins: { kind: 'calibration', origin: 'today' },
      measurementContext: { status: 'not_enrolled' },
      assessmentPins,
      scoringBinding: seeded.scoringBinding,
      acceptedAt,
      payloadDigest: sha256LearnDigest({ body: opts.rawBody ?? `answer-${suffix}` }),
      bodyAvailability: 'available',
      currentEligibility: assisted ? 'excluded' : 'eligible',
      validitySnapshot: {
        ...seeded.validitySnapshot,
        status: 'valid',
        measurementEligible: true,
        masteryEligible: !assisted,
        exclusionReasons: assisted ? ['assisted'] : [],
      },
      assistanceSnapshot: {
        ...seeded.assistanceSnapshot,
        state: assisted ? 'assisted' : 'unassisted',
        substantiveHintUsedAt: assisted ? acceptedAt - 500 : null,
        answerRevealedAt: null,
        outsideHelp: 'not_reported',
        priorExposure: 'prospectively_unexposed',
      },
      responseContractVersion: 'learn-v2.response.v1',
      disclosurePolicyVersion: 'disclosure.v1',
    })

    const scoreJobId = await ctx.db.insert('learnJobs', {
      userId,
      learningVoidId,
      type: 'calibration_score',
      status: 'succeeded',
      revision: 1,
      idempotencyKey: `score-job-${suffix}-${acceptedAt}`,
    })

    const scoringExecutionId = await ctx.db.insert('learnScoringExecutions', {
      ...seeded.base,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'assessment.v1',
      assessmentContractDigest: 'assessment-digest',
      depth: 'working',
      evidenceStatus: 'available',
      assessmentOpportunityId: oppId,
      submissionId: subId,
      jobId: scoreJobId,
      dispatchOrdinal: 1,
      leaseIdentityHash: `lease-${suffix}-${acceptedAt}`,
      dispatchedAt: acceptedAt,
      responseDigest: sha256LearnDigest({ body: opts.rawBody ?? `answer-${suffix}` }),
      assessmentPins,
      scoringBinding: seeded.scoringBinding,
      frozenConfiguration: { digest: 'config-digest', snapshot: 'scorer-config' },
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
        observedAt: acceptedAt + 50,
      },
      outcome: 'validated',
      verdict: {
        criterionResults: [{ key: 'dot-product', awarded: passed }],
        misconceptionTags: [...(opts.misconceptionTags ?? [])],
        scorePercent: passed ? 95 : 40,
        verdictDigest: sha256LearnDigest({ verdict: suffix, passed }),
        responseDigest: sha256LearnDigest({ body: opts.rawBody ?? `answer-${suffix}` }),
      },
      usage: null,
      integrityResult: 'verified',
    })

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      objectiveId: primaryObjectiveId,
      blueprintRevisionId,
      studySessionId,
      submissionId: subId,
      assessmentOpportunityId: oppId,
      kind: 'independent_application',
      idempotencyKey: `attempt-${suffix}-${acceptedAt}`,
      serverScorePercent: passed ? 95 : 40,
      usedHint: assisted,
      usedReveal: false,
      attemptedAt: acceptedAt,
      scorerVersion: 'learn-v2.scorer.v1',
    })

    return { oppId, subId, caseId, scoringExecutionId, attemptId }
  }

  if (options.withReadyProjection !== false) {
    const obs1 = await insertObservationSubmission('obs-1', NOW - 5 * DAY, true)
    const obs2 = await insertObservationSubmission('obs-2', NOW - 2 * DAY, true)

    const k1 = await recordKnowledgeObservationInTx(ctx, userId, {
      signalKind: 'canonical_scored_assessment',
      mappingId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      submissionId: obs1.subId,
      scoringExecutionId: obs1.scoringExecutionId,
      attemptId: obs1.attemptId,
      caseId: obs1.caseId,
      componentKey: 'main',
      componentRosterSize: 1,
      passed: true,
      t0Backed: true,
      assessedCapability: true,
      completePins: true,
      heldOutMeasurement: false,
      availableAtUtcMs: NOW - 5 * DAY + 1000,
      now: NOW - 5 * DAY + 1000,
    })
    if (k1.status !== 'admitted') {
      throw new Error(`Expected obs-1 admitted, got ${k1.status} (${k1.reasonCode})`)
    }
    const k2 = await recordKnowledgeObservationInTx(ctx, userId, {
      signalKind: 'canonical_scored_assessment',
      mappingId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      submissionId: obs2.subId,
      scoringExecutionId: obs2.scoringExecutionId,
      attemptId: obs2.attemptId,
      caseId: obs2.caseId,
      componentKey: 'main',
      componentRosterSize: 1,
      passed: true,
      t0Backed: true,
      assessedCapability: true,
      completePins: true,
      heldOutMeasurement: false,
      availableAtUtcMs: NOW - 2 * DAY + 1000,
      now: NOW - 2 * DAY + 1000,
    })
    if (k2.status !== 'admitted') {
      throw new Error(`Expected obs-2 admitted, got ${k2.status} (${k2.reasonCode})`)
    }
  }

  if (options.withSupportSignals) {
    for (let i = 0; i < 4; i++) {
      const supp = await insertObservationSubmission(`supp-${i}`, NOW - (4 - i) * DAY, false, {
        usedHelp: true,
        misconceptionTags: ['missing_required_step'],
      })
      await recordSupportObservationInTx(ctx, userId, {
        mappingId,
        learningVoidId,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        submissionId: supp.subId,
        scoringExecutionId: supp.scoringExecutionId,
        attemptId: supp.attemptId,
        caseId: supp.caseId,
        componentKey: 'main',
        componentRosterSize: 1,
        usedSubstantiveHelp: true,
        passed: false,
        misconceptionTags: ['missing_required_step'],
        heldOutMeasurement: false,
        availableAtUtcMs: NOW - (4 - i) * DAY + 1000,
        now: NOW - (4 - i) * DAY + 1000,
      })
    }
  }

  if (options.withHeldOutCanary) {
    // Inject a held-out measurement FAILURE with canary text — MUST NEVER flip live_teaching
    // from `ready/more_passes` to `mixed` OR leak into Brief / provider payload!
    const heldOut = await insertObservationSubmission('held-out-canary', NOW - DAY, false, {
      heldOut: true,
      rawBody: HELD_OUT_CANARY,
    })
    const kh = await recordKnowledgeObservationInTx(ctx, userId, {
      signalKind: 'canonical_scored_assessment',
      mappingId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      submissionId: heldOut.subId,
      scoringExecutionId: heldOut.scoringExecutionId,
      attemptId: heldOut.attemptId,
      caseId: heldOut.caseId,
      componentKey: 'main',
      componentRosterSize: 1,
      passed: false,
      t0Backed: true,
      assessedCapability: true,
      completePins: true,
      heldOutMeasurement: true,
      availableAtUtcMs: NOW - DAY + 1000,
      now: NOW - DAY + 1000,
    })
    if (kh.status !== 'admitted') {
      throw new Error(`Expected held-out canary admitted, got ${kh.status} (${kh.reasonCode})`)
    }
  }

  const stateBeforeRebuild = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  const rebuilt = await rebuildLearnerModelProjectionInTx(ctx, userId, {
    conceptId,
    capabilityId,
    expectedInvalidationEpoch: stateBeforeRebuild?.invalidationEpoch,
    asOfUtcMs: NOW,
    now: NOW,
  })
  if (rebuilt.status !== 'published' || !rebuilt.projectionId) {
    throw new Error(`Expected published projection, got ${rebuilt.status}`)
  }

  testFlags.conceptIdentity = prevConceptFlag
  testFlags.learnerModel = prevModelFlag
  testFlags.phaseEAdmission = prevPhaseE

  return {
    epoch,
    epochRef,
    userId,
    learningVoidId,
    blueprintRevisionId,
    studyPlanId,
    studyPlanRevisionId,
    studySessionId,
    primaryObjectiveId,
    retrievalObjectiveId,
    sourceSnapshotId,
    sourceExcerptId,
    sessionContentId,
    threadId,
    conceptId,
    capabilityId,
    mappingId,
    targetKey,
    projectionId: rebuilt.projectionId,
  }
}

describe('Phase E11: Learner Brief Model Context (`learn-v2.learner-brief-model-context.v1`)', () => {
  beforeEach(() => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    testFlags.learnerModel = false
    testFlags.conceptIdentity = false
    testFlags.learnerBriefModelContext = false
    testFlags.phaseDAdmission = false
    testFlags.phaseEAdmission = false
    testFlags.approvedEpochs.clear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('pure Brief contract enforces <= 2 KiB cap, closed schema, direction only when ready, and drop-first overflow preserving Phase D canonical fields', () => {
    // 1. Valid ready target + preferences fits strictly within 2,048 bytes and strips raw IDs.
    const built = buildLearnerBrief(makeBasePureBriefInput({
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'raw_concept_id_secret',
          capabilityId: 'raw_capability_id_secret',
          availability: 'ready',
          direction: 'more_passes',
          supportAvailability: 'ready',
          supportReasonCodes: ['high_help_rate', 'recurring_misconception'],
          recurringMisconceptionTags: ['missing_required_step'],
        }],
        preferences: {
          representation: 'worked_examples.v1',
          practiceStyle: 'faded_steps.v1',
          pace: 'shorter_steps',
          exampleInterests: ['Robotics', 'Music Theory'],
        },
      },
    }))
    expect(built.ok).toBe(true)
    if (!built.ok) return

    expect(built.brief.modelContext).toBeDefined()
    const mc = built.brief.modelContext!
    expect(mc.schemaVersion).toBe(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION)
    expect(mc.targets).toHaveLength(1)
    expect(mc.targets[0]!.availability).toBe('ready')
    expect(mc.targets[0]!.direction).toBe('more_passes')
    expect(mc.targets[0]!.supportReasonCodes).toEqual(['high_help_dependence', 'recurring_misconception'])
    expect(mc.targets[0]!.recurringMisconceptionTags).toEqual(['missing_required_step'])
    expect(mc.preferences.pace).toBe('shorter_steps')
    expect(mc.preferences.exampleInterests).toEqual(['Robotics', 'Music Theory'])

    const mcJson = canonicalLearnJson(mc)
    expect(new TextEncoder().encode(mcJson).byteLength).toBeLessThanOrEqual(LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextUtf8Bytes)
    expect(mcJson).not.toContain('raw_concept_id_secret')
    expect(mcJson).not.toContain('raw_capability_id_secret')
    expect(mcJson).not.toContain('obj_primary_id')

    // 2. Non-ready availability strictly omits `direction`.
    for (const nonReady of ['sparse', 'mixed', 'stale', 'unknown', 'unavailable'] as const) {
      const res = buildLearnerBrief(makeBasePureBriefInput({
        modelContext: {
          targets: [{
            targetRole: 'primary',
            objectiveId: 'obj_primary_id',
            conceptId: 'con_1',
            capabilityId: 'cap_1',
            availability: nonReady,
            direction: 'more_passes', // MUST be stripped for non-ready!
            supportAvailability: 'sparse',
            supportReasonCodes: [],
            recurringMisconceptionTags: [],
          }],
        },
      }))
      expect(res.ok).toBe(true)
      if (!res.ok) continue
      expect(res.brief.modelContext?.targets[0]?.availability).toBe(nonReady)
      expect(res.brief.modelContext?.targets[0]?.direction).toBeUndefined()
      expect('direction' in res.brief.modelContext!.targets[0]!).toBe(false)
    }

    // 3. Direct schema rejects direction on non-ready, extra numeric fields, or > 2048 bytes.
    expect(() => parseLearnLearnerBriefModelContextV1({
      schemaVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
      targets: [{
        targetRole: 'primary',
        objectiveAlias: 'obj_01',
        conceptAlias: 'con_123456789012',
        capabilityAlias: 'cap_123456789012',
        availability: 'sparse',
        direction: 'more_passes',
        supportAvailability: 'unknown',
        supportReasonCodes: [],
        recurringMisconceptionTags: [],
      }],
      preferences: {},
    })).toThrow()

    expect(() => parseLearnLearnerBriefModelContextV1({
      schemaVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
      targets: [],
      preferences: {},
      posteriorMean: 0.75, // Forbidden numeric posterior!
    })).toThrow()

    // 4. Drop-first overflow rule: when Brief exceeds byte ceiling, `modelContext` drops FIRST
    // BEFORE `prior_lesson_excerpts`, `preference_text`, or `goal_excerpt`!
    const withGoalAndModel = buildLearnerBrief(makeBasePureBriefInput({
      goal: {
        desiredOutcome: 'Understand vector projections deeply across geometric applications and orthogonal decompositions',
        voidTitle: 'Linear Algebra',
        mode: 'apply',
        desiredDepth: 'working',
        primaryObjective: {
          objectiveId: 'obj_primary_id',
          title: 'Compute dot products',
          capability: 'Compute and interpret dot products',
          depth: 'working',
        },
        originatingThread: null,
      },
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'con_1',
          capabilityId: 'cap_1',
          availability: 'ready',
          direction: 'balanced',
          supportAvailability: 'ready',
          supportReasonCodes: ['high_help_dependence'],
          recurringMisconceptionTags: ['missing_required_step'],
        }],
        preferences: {
          representation: 'worked_examples.v1',
          practiceStyle: 'faded_steps.v1',
          pace: 'more_detail',
          exampleInterests: ['Signal Processing', 'Computer Graphics', 'Audio Synthesis'],
        },
      },
    }))
    expect(withGoalAndModel.ok).toBe(true)
    if (!withGoalAndModel.ok) return

    const withoutModel = buildLearnerBrief(makeBasePureBriefInput({
      goal: {
        desiredOutcome: 'Understand vector projections deeply across geometric applications and orthogonal decompositions',
        voidTitle: 'Linear Algebra',
        mode: 'apply',
        desiredDepth: 'working',
        primaryObjective: {
          objectiveId: 'obj_primary_id',
          title: 'Compute dot products',
          capability: 'Compute and interpret dot products',
          depth: 'working',
        },
        originatingThread: null,
      },
    }))
    expect(withoutModel.ok).toBe(true)
    if (!withoutModel.ok) return

    // Choose a tight budget strictly between `withoutModel.utf8Bytes + 60` and `withGoalAndModel.utf8Bytes - 10`
    // so ONLY `model_context` needs to drop while `goal_excerpt` MUST survive!
    const tightLimit = Math.min(withGoalAndModel.utf8Bytes - 10, withoutModel.utf8Bytes + 80)
    expect(tightLimit).toBeGreaterThan(withoutModel.utf8Bytes + 40)

    const overflowed = buildLearnerBrief(makeBasePureBriefInput({
      goal: {
        desiredOutcome: 'Understand vector projections deeply across geometric applications and orthogonal decompositions',
        voidTitle: 'Linear Algebra',
        mode: 'apply',
        desiredDepth: 'working',
        primaryObjective: {
          objectiveId: 'obj_primary_id',
          title: 'Compute dot products',
          capability: 'Compute and interpret dot products',
          depth: 'working',
        },
        originatingThread: null,
      },
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'con_1',
          capabilityId: 'cap_1',
          availability: 'ready',
          direction: 'balanced',
          supportAvailability: 'ready',
          supportReasonCodes: ['high_help_dependence'],
          recurringMisconceptionTags: ['missing_required_step'],
        }],
        preferences: {
          representation: 'worked_examples.v1',
          practiceStyle: 'faded_steps.v1',
          pace: 'more_detail',
          exampleInterests: ['Signal Processing', 'Computer Graphics', 'Audio Synthesis'],
        },
      },
    }), { maxBriefUtf8Bytes: tightLimit })
    expect(overflowed.ok).toBe(true)
    if (!overflowed.ok) return

    expect(overflowed.brief.modelContext).toBeUndefined()
    expect(overflowed.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })
    // Phase D canonical goal_excerpt was preserved!
    expect(overflowed.brief.goal.desiredOutcome.status).toBe('explicit')
    expect(overflowed.brief.omissions.some(o => o.field === 'goal_excerpt')).toBe(false)
    expect(overflowed.utf8Bytes).toBeLessThanOrEqual(tightLimit)

    // 5. Strict 2 KiB modelContext ceiling check (when modelContext alone exceeds maxModelContextUtf8Bytes).
    const modelOverflow = buildLearnerBrief(makeBasePureBriefInput({
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'con_1',
          capabilityId: 'cap_1',
          availability: 'ready',
          direction: 'more_passes',
          supportAvailability: 'ready',
          supportReasonCodes: ['high_help_dependence'],
          recurringMisconceptionTags: ['missing_required_step'],
        }],
        preferences: {
          exampleInterests: ['Signal Processing', 'Computer Graphics', 'Audio Synthesis'],
        },
      },
    }), { maxModelContextUtf8Bytes: 120 })
    expect(modelOverflow.ok).toBe(true)
    if (!modelOverflow.ok) return
    expect(modelOverflow.brief.modelContext).toBeUndefined()
    expect(modelOverflow.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })
  })

  test('byte-for-byte Phase D parity when capability off, non-Phase-E epoch, paused, or target unmapped/disputed/ambiguous/stale', async () => {
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withSupportSignals: true }))

    const assembleArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }

    // 1. Baseline Phase D assembly with learnerBriefModelContext = false (#642 parity).
    testFlags.learnerBriefModelContext = false
    testFlags.learnerModel = false
    testFlags.phaseEAdmission = false
    const phaseDOff = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(phaseDOff.status).toBe('assembled')
    if (phaseDOff.status !== 'assembled') return
    expect(phaseDOff.built.brief.modelContext).toBeUndefined()
    expect(phaseDOff.snapshotInput.modelContextVersion).toBeUndefined()
    expect(phaseDOff.snapshotInput.modelContextDigest).toBeUndefined()
    expect(phaseDOff.snapshotInput.modelContextReasonCode).toBeUndefined()
    const phaseDJson = canonicalLearnJson(phaseDOff.built.brief)
    const phaseDDigest = phaseDOff.built.digest

    // 2. learnerBriefModelContext = true, but Phase E admission off -> byte-for-byte Phase D parity!
    testFlags.learnerBriefModelContext = true
    testFlags.learnerModel = true
    testFlags.phaseEAdmission = false
    const admissionOff = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(admissionOff.status).toBe('assembled')
    if (admissionOff.status !== 'assembled') return
    expect(canonicalLearnJson(admissionOff.built.brief)).toBe(phaseDJson)
    expect(admissionOff.built.digest).toBe(phaseDDigest)
    expect(admissionOff.snapshotInput.modelContextVersion).toBeUndefined()

    // 3. Phase E active + ready projection -> modelContext IS included!
    testFlags.phaseEAdmission = true
    const activeIncluded = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(activeIncluded.status).toBe('assembled')
    if (activeIncluded.status !== 'assembled') return
    expect(activeIncluded.built.brief.modelContext).toBeDefined()
    expect(activeIncluded.built.brief.modelContext!.targets[0]!.availability).toBe('ready')
    expect(activeIncluded.built.brief.modelContext!.targets[0]!.direction).toBe('more_passes')
    expect(activeIncluded.built.brief.modelContext!.targets[0]!.supportReasonCodes).toContain('high_help_dependence')
    expect(activeIncluded.built.brief.modelContext!.targets[0]!.recurringMisconceptionTags).toContain('missing_required_step')
    expect(activeIncluded.snapshotInput.modelContextVersion).toBe(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION)
    expect(activeIncluded.snapshotInput.modelContextReasonCode).toBe('included')
    expect(activeIncluded.snapshotInput.modelContextDigest).toBe(
      canonicalLearnBriefModelContextDigest(activeIncluded.built.brief.modelContext!),
    )
    expect(activeIncluded.snapshotInput.modelContextExpiryAt).toBeDefined()
    expect(activeIncluded.built.digest).not.toBe(phaseDDigest)

    // 4. Personalization paused (`state.enabled === false`) -> byte-for-byte Phase D parity + `model_disabled`!
    await t.run(ctx => setPersonalizationEnabledInTx(ctx, env.userId, {
      enabled: false,
      expectedStateRevision: 1,
      idempotencyKey: 'pause-for-parity',
      now: NOW + 1000,
    }))
    const pausedRes = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(pausedRes.status).toBe('assembled')
    if (pausedRes.status !== 'assembled') return
    expect(canonicalLearnJson(pausedRes.built.brief)).toBe(phaseDJson)
    expect(pausedRes.built.digest).toBe(phaseDDigest)
    expect(pausedRes.snapshotInput.modelContextVersion).toBe(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION)
    expect(pausedRes.snapshotInput.modelContextReasonCode).toBe('model_disabled')
    expect(pausedRes.snapshotInput.modelContextDigest).toBeUndefined()

    // Re-enable personalization and verify stale projection fallback -> `projection_stale` + byte-for-byte Phase D parity!
    await t.run(async (ctx) => {
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.patch(state._id, {
        enabled: true,
        invalidationEpoch: state.appliedInvalidationEpoch,
      })
      await ctx.db.patch(env.projectionId, { stale: true })
    })
    const staleRes = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(staleRes.status).toBe('assembled')
    if (staleRes.status !== 'assembled') return
    expect(canonicalLearnJson(staleRes.built.brief)).toBe(phaseDJson)
    expect(staleRes.built.digest).toBe(phaseDDigest)
    expect(staleRes.snapshotInput.modelContextReasonCode).toBe('projection_stale')

    // 5. Disputed mapping -> `dispute_open` + byte-for-byte Phase D parity!
    await t.run(async (ctx) => {
      await ctx.db.patch(env.projectionId, { stale: false })
      testFlags.conceptIdentity = true
      await disputeConceptMappingInTx(ctx, env.userId, {
        mappingId: env.mappingId,
        expectedMappingRevision: 1,
        reasonCode: 'owner_disputed_mapping',
        idempotencyKey: 'dispute-mapping-e11',
        now: NOW + 2000,
      })
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.patch(state._id, { appliedInvalidationEpoch: state.invalidationEpoch })
    })
    const disputedRes = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(disputedRes.status).toBe('assembled')
    if (disputedRes.status !== 'assembled') return
    expect(canonicalLearnJson(disputedRes.built.brief)).toBe(phaseDJson)
    expect(disputedRes.built.digest).toBe(phaseDDigest)
    expect(disputedRes.snapshotInput.modelContextReasonCode).toBe('dispute_open')

    // 6. Ambiguous mapping (two approved exact mappings on same objective) -> `ambiguous_mapping`!
    await t.run(async (ctx) => {
      await ctx.db.patch(env.mappingId, { state: 'approved' })
      await ctx.db.patch(env.projectionId, { stale: false, openDisputeCount: 0 })
      const secondConcept = await createOrUpdateConceptInTx(ctx, env.userId, {
        mode: 'create',
        label: 'Second Competing Concept',
        canonicalDefinition: 'Competing capability contract for ambiguity test.',
        learningVoidId: env.learningVoidId,
        initialCapability: {
          operation: 'alt_projection',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          criterionKeys: ['dot-product'],
        },
        now: NOW + 3000,
      })
      await ctx.db.insert('learnConceptMappings', {
        userId: env.userId,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${env.primaryObjectiveId}:alt`,
        subjectRevision: 1,
        subjectDigest: sha256LearnDigest({ alt: true }),
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        objectiveId: env.primaryObjectiveId,
        conceptId: secondConcept.conceptId,
        conceptRevision: 1,
        capabilityId: secondConcept.capabilityId!,
        capabilityDemandDigest: secondConcept.capabilityDemandDigest!,
        relation: 'exact',
        coveredCriterionKeys: ['dot-product'],
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        lastEventSequence: 1,
        createdAt: NOW + 3000,
        updatedAt: NOW + 3000,
      })
    })
    const ambiguousRes = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, assembleArgs))
    expect(ambiguousRes.status).toBe('assembled')
    if (ambiguousRes.status !== 'assembled') return
    expect(canonicalLearnJson(ambiguousRes.built.brief)).toBe(phaseDJson)
    expect(ambiguousRes.built.digest).toBe(phaseDDigest)
    expect(ambiguousRes.snapshotInput.modelContextReasonCode).toBe('ambiguous_mapping')
  })

  test('respects active Void/thread preference overrides and suppresses owner fallback when disabled by thread', async () => {
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, {
      withReadyProjection: true,
      withThreadOverrides: true,
    }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseEAdmission = true

    // Set owner profile preferences across all 4 keys.
    await t.run(async (ctx) => {
      await setExplicitPreferenceInTx(ctx, env.userId, {
        key: 'representation',
        cataloguePreferenceId: 'owner_text_first.v1',
        expectedRevision: 0,
        idempotencyKey: 'pref-rep-1',
        now: NOW - 1000,
      })
      await setExplicitPreferenceInTx(ctx, env.userId, {
        key: 'practice_style',
        cataloguePreferenceId: 'owner_drills.v1',
        expectedRevision: 0,
        idempotencyKey: 'pref-prac-1',
        now: NOW - 900,
      })
      await setExplicitPreferenceInTx(ctx, env.userId, {
        key: 'pace',
        paceValue: 'shorter_steps',
        expectedRevision: 0,
        idempotencyKey: 'pref-pace-1',
        now: NOW - 800,
      })
      await setExplicitPreferenceInTx(ctx, env.userId, {
        key: 'example_interests',
        exampleInterests: ['Astrophysics', 'Architecture'],
        expectedRevision: 0,
        idempotencyKey: 'pref-int-1',
        now: NOW - 700,
      })
      // Lift fence after preference writes so projections are aligned with current invalidationEpoch.
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.patch(env.projectionId, { appliedInvalidationEpoch: state.invalidationEpoch })
      await ctx.db.patch(state._id, { appliedInvalidationEpoch: state.invalidationEpoch })
    })

    const assembled = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      originatingThreadId: env.threadId,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }))
    expect(assembled.status).toBe('assembled')
    if (assembled.status !== 'assembled') return

    const prefs = assembled.built.brief.modelContext!.preferences
    // Thread active override wins for `representation`!
    expect(prefs.representation).toBe('thread_geometric_diagrams')
    // Thread disabled choice suppresses owner fallback for `practice_style`!
    expect(prefs.practiceStyle).toBeUndefined()
    // Non-overridden owner profile preferences apply!
    expect(prefs.pace).toBe('shorter_steps')
    expect(prefs.exampleInterests).toEqual(['Astrophysics', 'Architecture'])

    // Verify legacy thread value was NEVER copied into owner `learnLearnerModelPreferences`.
    const ownerRepRow = await t.run(ctx =>
      ctx.db
        .query('learnLearnerModelPreferences')
        .withIndex('by_userId_and_key', q => q.eq('userId', env.userId).eq('key', 'representation'))
        .first(),
    )
    expect(ownerRepRow?.cataloguePreferenceId).toBe('owner_text_first.v1')
  })

  test('freshness rechecks at dispatch, publication, and ready/start detect age_transition_elapsed, invalidationEpoch, pause, preference change/clear, and mapping/projection changes', async () => {
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    // Add owner preference `pace` and align fence.
    await t.run(async (ctx) => {
      await setExplicitPreferenceInTx(ctx, env.userId, {
        key: 'pace',
        paceValue: 'more_detail',
        expectedRevision: 0,
        idempotencyKey: 'pref-freshness-pace',
        now: NOW - 500,
      })
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.patch(env.projectionId, { appliedInvalidationEpoch: state.invalidationEpoch })
      await ctx.db.patch(state._id, { appliedInvalidationEpoch: state.invalidationEpoch })
    })

    const freezeArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }

    const frozen = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, freezeArgs))
    expect(frozen.status).toBe('frozen')
    if (frozen.status !== 'frozen') return

    // Confirm reverse dependency rows exist in `learnLearnerBriefDependencies` for mapping, projection, and owner preference.
    const depKinds = await t.run(async (ctx) => {
      const deps = await ctx.db
        .query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', env.userId).eq('briefSnapshotId', frozen.briefSnapshotId))
        .take(32)
      return deps.map(d => d.dependencyKind)
    })
    expect(depKinds).toContain('concept_mapping')
    expect(depKinds).toContain('model_projection')
    expect(depKinds).toContain('model_preference')

    // 1. Fresh at `NOW`: dispatch reconstruction succeeds!
    const reconstructed = await t.run(ctx => reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
      briefSnapshotId: frozen.briefSnapshotId,
      generatorVersion: freezeArgs.generatorVersion,
      schemaVersion: freezeArgs.schemaVersion,
      promptVersion: freezeArgs.promptVersion,
      verifierVersion: freezeArgs.verifierVersion,
      providerModel: freezeArgs.providerModel,
      nowUtcMs: NOW + 1000,
    }))
    expect(reconstructed.status).toBe('ready')
    if (reconstructed.status !== 'ready') return
    expect(reconstructed.brief.modelContext?.preferences.pace).toBe('more_detail')

    // 2. Recheck at `modelContextExpiryAt` elapsed -> `age_transition_elapsed` at dispatch, publication, AND ready/start!
    const snapshot = (await t.run(ctx => ctx.db.get(frozen.briefSnapshotId)))!
    expect(snapshot.modelContextExpiryAt).toBeDefined()
    const afterExpiry = snapshot.modelContextExpiryAt! + 1

    const dispatchAfterExpiry = await t.run(ctx => reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
      briefSnapshotId: frozen.briefSnapshotId,
      generatorVersion: freezeArgs.generatorVersion,
      schemaVersion: freezeArgs.schemaVersion,
      promptVersion: freezeArgs.promptVersion,
      verifierVersion: freezeArgs.verifierVersion,
      providerModel: freezeArgs.providerModel,
      nowUtcMs: afterExpiry,
    }))
    expect(dispatchAfterExpiry.status).toBe('stale')
    if (dispatchAfterExpiry.status === 'stale') {
      expect(dispatchAfterExpiry.reasonCodes).toContain('age_transition_elapsed')
    }

    const pinAfterExpiry = await t.run(ctx => pinBriefProviderRequestDigestForOwner(ctx, env.userId, {
      briefSnapshotId: frozen.briefSnapshotId,
      providerRequestDigest: reconstructed.providerRequestDigest,
      nowUtcMs: afterExpiry,
    }))
    expect(pinAfterExpiry.status).toBe('stale')
    if (pinAfterExpiry.status === 'stale') {
      expect(pinAfterExpiry.reasonCodes).toContain('age_transition_elapsed')
    }

    // Ready/start admission seam (`evaluateSessionAdmissionForOwner`) also blocks with `age_transition_elapsed`!
    const readyStartAfterExpiry = await t.run(async (ctx) => {
      const primaryObjDoc = (await ctx.db.get(env.primaryObjectiveId))!
      await ctx.db.patch(env.sessionContentId, {
        status: 'published',
        contentVersion: 'learn-v2.session-content.v2',
        studyPlanRevisionId: env.studyPlanRevisionId,
        blueprintRevisionId: env.blueprintRevisionId,
        objectiveId: env.primaryObjectiveId,
        assessmentRubricSnapshot: JSON.stringify(primaryObjDoc.assessmentContract),
        briefSnapshotId: frozen.briefSnapshotId,
        teachingAvailability: 't0_backed',
        teachingExecutionRef: env.epochRef,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: env.userId,
        sessionContentId: env.sessionContentId,
        order: 0,
        claim: 'Projection formula is T0 backed.',
        provenanceTier: 'T0_accepted_evidence',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: env.userId,
        sessionContentClaimId: claimId,
        sourceSnapshotId: env.sourceSnapshotId,
        sourceExcerptId: env.sourceExcerptId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
        verifierVersion: 'learn-v2.prose-coverage.v1',
        confidence: 0.95,
      })
      const [learningVoid, blueprintRevision, studyPlan, studyPlanRevision, studySession, primaryObjective, sessionContent] = await Promise.all([
        ctx.db.get(env.learningVoidId),
        ctx.db.get(env.blueprintRevisionId),
        ctx.db.get(env.studyPlanId),
        ctx.db.get(env.studyPlanRevisionId),
        ctx.db.get(env.studySessionId),
        ctx.db.get(env.primaryObjectiveId),
        ctx.db.get(env.sessionContentId),
      ])
      return await evaluateSessionAdmissionForOwner(ctx, env.userId, {
        flow: 'today',
        learningVoid: learningVoid!,
        blueprintRevision: blueprintRevision!,
        studyPlan: studyPlan!,
        studyPlanRevision: studyPlanRevision!,
        studySession: studySession!,
        primaryObjective: primaryObjective!,
        sessionContent: sessionContent!,
        expectedTeachingExecutionRef: env.epochRef,
        now: afterExpiry,
      })
    })
    expect(readyStartAfterExpiry.status).toBe('blocked')
    if (readyStartAfterExpiry.status === 'blocked' && readyStartAfterExpiry.block.code === 'stale_brief_input') {
      expect(readyStartAfterExpiry.block.staleReasonCodes).toContain('age_transition_elapsed')
    }
    else {
      throw new Error(`Expected stale_brief_input block at ready/start, got ${JSON.stringify(readyStartAfterExpiry)}`)
    }

    // 3. Clearing preference invalidates frozen Brief & triggers `preference_dependency_changed` + `model_context_invalidated`!
    await t.run(ctx => clearExplicitPreferenceInTx(ctx, env.userId, {
      key: 'pace',
      expectedRevision: 1,
      idempotencyKey: 'clear-pace-freshness',
      now: NOW + 2000,
    }))
    const afterPrefClear = await t.run(async (ctx) => {
      const wm = await computeScopedHistoryWatermarkForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        primaryObjectiveId: env.primaryObjectiveId,
      })
      return await assertLearnerBriefCurrent(ctx, env.userId, frozen.briefSnapshotId, {
        catalogRevision: wm.catalogRevision,
        historyCoverageWatermark: wm.historyCoverageWatermark,
        nowUtcMs: NOW + 2000,
      })
    })
    expect(afterPrefClear.status).toBe('stale')
    if (afterPrefClear.status === 'stale') {
      expect(afterPrefClear.reasonCodes).toEqual(expect.arrayContaining([
        'snapshot_invalidated',
        'preference_dependency_changed',
        'model_context_invalidated',
      ]))
    }

    // 4. Reverse invalidation helper directly invalidates a fresh Brief via `concept_mapping` dependency index!
    await t.run(async (ctx) => {
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.patch(env.projectionId, { appliedInvalidationEpoch: state.invalidationEpoch })
      await ctx.db.patch(state._id, { appliedInvalidationEpoch: state.invalidationEpoch })
    })
    const frozen2 = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, freezeArgs))
    expect(frozen2.status).toBe('frozen')
    if (frozen2.status !== 'frozen') return
    const invalidated = await t.run(ctx =>
      invalidateLearnerBriefDependenciesBatch(
        ctx,
        env.userId,
        { kind: 'concept_mapping', id: env.mappingId },
        'concept_mapping_changed',
        NOW + 3000,
      ),
    )
    expect(invalidated).toBe(true)
    const snap2 = await t.run(ctx => ctx.db.get(frozen2.briefSnapshotId))
    expect(snap2?.status).toBe('invalidated')
    expect(snap2?.invalidationReason).toBe('concept_mapping_changed')
  })

  test('held-out measurement outcome canary NEVER alters live Brief modelContext or leaks into provider payload', async () => {
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, {
      withReadyProjection: true,
      withHeldOutCanary: true,
    }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    const frozen = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }))
    expect(frozen.status).toBe('frozen')
    if (frozen.status !== 'frozen') return

    // Held-out measurement failure did NOT flip `ready / more_passes` to `mixed`!
    expect(frozen.built.brief.modelContext?.targets[0]?.availability).toBe('ready')
    expect(frozen.built.brief.modelContext?.targets[0]?.direction).toBe('more_passes')

    const reconstructed = await t.run(ctx => reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
      briefSnapshotId: frozen.briefSnapshotId,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      nowUtcMs: NOW,
    }))
    expect(reconstructed.status).toBe('ready')
    if (reconstructed.status !== 'ready') return

    const wirePayload = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openai/gpt-4.1-mini',
      payload: reconstructed.payload,
      forbiddenRawIds: [
        env.userId,
        String(env.conceptId),
        String(env.capabilityId),
        String(env.mappingId),
        String(env.projectionId),
      ],
    })
    expect(wirePayload.ok).toBe(true)

    const serializedBrief = canonicalLearnJson(reconstructed.brief)
    const serializedPayload = canonicalLearnJson(reconstructed.payload)
    const snapshotDoc = await t.run(ctx => ctx.db.get(frozen.briefSnapshotId))
    expect(serializedBrief).not.toContain(HELD_OUT_CANARY)
    expect(serializedPayload).not.toContain(HELD_OUT_CANARY)
    expect(JSON.stringify(snapshotDoc)).not.toContain(HELD_OUT_CANARY)
    expect(serializedPayload).not.toContain(String(env.conceptId))
    expect(serializedPayload).not.toContain(String(env.capabilityId))
    expect(serializedPayload).not.toContain(String(env.mappingId))
    expect(serializedPayload).not.toContain(String(env.projectionId))
  })

  test('hard-asserts exclusion of modelContext and untrusted example_interests from assessment generation, delivery, scoring, and public search', () => {
    const built = buildLearnerBrief(makeBasePureBriefInput({
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'con_1',
          capabilityId: 'cap_1',
          availability: 'ready',
          direction: 'more_passes',
          supportAvailability: 'sparse',
          supportReasonCodes: [],
          recurringMisconceptionTags: [],
        }],
        preferences: {
          exampleInterests: [UNTRUSTED_INTEREST_CANARY],
        },
      },
    }))
    expect(built.ok).toBe(true)
    if (!built.ok) return

    // Instruction generation payload IS allowed to include frozen Brief modelContext.
    const instructionPayload = buildLearnGenerationProviderPayload({
      brief: built.brief,
      primarySources: [{
        alias: 'src_01',
        excerpt: 'Dot product equals the sum of component-wise products.',
        excerptDigest: sha256LearnDigest('Dot product equals the sum of component-wise products.'),
      }],
      retrievalSources: [],
      assessmentContract: {
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: 'Compute the dot product.',
        passingScorePercent: 80,
        criteriaKeys: ['dot_product'],
      },
    })
    expect(instructionPayload.allowed).toBe(true)

    // Restricted surfaces MUST reject any payload carrying `modelContext`, `exampleInterests`, or untrusted interest text!
    for (const surface of ['assessment_generation', 'assessment_delivery', 'assessment_scoring', 'public_search'] as const) {
      expect(() =>
        assertNoModelContextOrInterestsInRestrictedPayload(surface, {
          prompt: 'Compute the dot product of (1, 2) and (3, 4).',
          modelContext: built.brief.modelContext,
        }),
      ).toThrow(/forbidden/u)

      expect(() =>
        assertNoModelContextOrInterestsInRestrictedPayload(
          surface,
          { prompt: `Use ${UNTRUSTED_INTEREST_CANARY} to score this rubric.` },
          [UNTRUSTED_INTEREST_CANARY],
        ),
      ).toThrow(/forbidden/u)

      expect(() =>
        assertNoModelContextOrInterestsInRestrictedPayload(
          surface,
          { prompt: 'Compute the dot product of (1, 2) and (3, 4).', rubric: { passingScorePercent: 80 } },
          [UNTRUSTED_INTEREST_CANARY],
        ),
      ).not.toThrow()
    }
  })

  test('Phase D digest parity invariant: buildLearnerBrief with omitted vs null modelContext matches pure Phase D byte-for-byte', () => {
    const base = makeBasePureBriefInput()
    const a = buildLearnerBrief(base)
    const b = buildLearnerBrief({ ...base, modelContext: undefined })
    const c = buildLearnerBrief({ ...base, modelContext: null })
    expect(a.ok && b.ok && c.ok).toBe(true)
    if (!a.ok || !b.ok || !c.ok) return
    expect(canonicalLearnJson(a.brief)).toBe(canonicalLearnJson(b.brief))
    expect(canonicalLearnJson(a.brief)).toBe(canonicalLearnJson(c.brief))
    expect(canonicalLearnerBriefDigest(a.brief)).toBe(canonicalLearnerBriefDigest(b.brief))
    expect(canonicalLearnerBriefDigest(a.brief)).toBe(canonicalLearnerBriefDigest(c.brief))
  })

  test('[P1-1] overflow-shed Briefs (both 2 KiB modelContext overflow and 16 KiB Brief overflow) freeze and reconstruct bit-for-bit without leaking model-preference omissions', async () => {
    // 1. Pure check: buffered modelContext preference protected-content omissions do NOT leak when modelContext overflows.
    const base = makeBasePureBriefInput()
    const shedPure = buildLearnerBrief(
      {
        ...base,
        modelContext: {
          targets: [{
            targetRole: 'primary',
            objectiveId: 'obj_primary_id',
            conceptId: 'con_1',
            capabilityId: 'cap_1',
            availability: 'ready',
            direction: 'more_passes',
            supportAvailability: 'ready',
            supportReasonCodes: ['high_help_dependence'],
            recurringMisconceptionTags: ['missing_required_step'],
          }],
          preferences: {
            // Contains protected email content that would otherwise emit preference_text protected_content_omitted.
            exampleInterests: ['contact learner@example.com for details', 'Astrophysics'],
          },
        },
      },
      { maxModelContextUtf8Bytes: 120 },
    )
    expect(shedPure.ok).toBe(true)
    if (!shedPure.ok) return
    expect(shedPure.brief.modelContext).toBeUndefined()
    expect(shedPure.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })
    expect(shedPure.brief.omissions).not.toContainEqual({ field: 'preference_text', reason: 'protected_content_omitted' })

    // 2. End-to-end Convex freeze -> reconstruct under BOTH 2 KiB cap overflow AND 16 KiB Brief cap overflow!
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withSupportSignals: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    const baseFreezeArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }

    // 2a. 2 KiB modelContext overflow -> freeze & reconstruct cleanly!
    const frozen2k = await t.run(ctx =>
      freezeAssembledLearnerBriefForOwner(ctx, env.userId, {
        ...baseFreezeArgs,
        maxModelContextUtf8Bytes: 80,
      }),
    )
    expect(frozen2k.status).toBe('frozen')
    if (frozen2k.status !== 'frozen') return
    expect(frozen2k.built.brief.modelContext).toBeUndefined()
    expect(frozen2k.built.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })

    const snap2k = (await t.run(ctx => ctx.db.get(frozen2k.briefSnapshotId)))!
    expect(snap2k.modelContextDigest).toBeUndefined()
    expect(snap2k.modelContextReasonCode).toBe('byte_budget_overflow')

    const reconstructed2k = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: frozen2k.briefSnapshotId,
        generatorVersion: baseFreezeArgs.generatorVersion,
        schemaVersion: baseFreezeArgs.schemaVersion,
        promptVersion: baseFreezeArgs.promptVersion,
        verifierVersion: baseFreezeArgs.verifierVersion,
        providerModel: baseFreezeArgs.providerModel,
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(reconstructed2k.status).toBe('ready')
    if (reconstructed2k.status !== 'ready') return
    expect(reconstructed2k.briefDigest).toBe(snap2k.briefDigest)
    expect(reconstructed2k.brief.modelContext).toBeUndefined()
    expect(reconstructed2k.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })

    // 2b. 16 KiB Brief overflow (modelContext fits 2 KiB, but Brief + modelContext exceeds Brief ceiling) -> freeze & reconstruct!
    const fullWithModel = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, baseFreezeArgs))
    expect(fullWithModel.status).toBe('assembled')
    if (fullWithModel.status !== 'assembled') return
    expect(fullWithModel.built.brief.modelContext).toBeDefined()
    const fullBytes = new TextEncoder().encode(canonicalLearnJson(fullWithModel.built.brief)).byteLength
    const tightBriefBudget = fullBytes - 20

    const frozen16k = await t.run(ctx =>
      freezeAssembledLearnerBriefForOwner(ctx, env.userId, {
        ...baseFreezeArgs,
        maxBriefUtf8Bytes: tightBriefBudget,
      }),
    )
    expect(frozen16k.status).toBe('frozen')
    if (frozen16k.status !== 'frozen') return
    expect(frozen16k.built.brief.modelContext).toBeUndefined()
    expect(frozen16k.built.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })

    const snap16k = (await t.run(ctx => ctx.db.get(frozen16k.briefSnapshotId)))!
    expect(snap16k.modelContextDigest).toBeUndefined()
    expect(snap16k.modelContextReasonCode).toBe('byte_budget_overflow')

    const reconstructed16k = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: frozen16k.briefSnapshotId,
        generatorVersion: baseFreezeArgs.generatorVersion,
        schemaVersion: baseFreezeArgs.schemaVersion,
        promptVersion: baseFreezeArgs.promptVersion,
        verifierVersion: baseFreezeArgs.verifierVersion,
        providerModel: baseFreezeArgs.providerModel,
        maxBriefUtf8Bytes: tightBriefBudget,
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(reconstructed16k.status).toBe('ready')
    if (reconstructed16k.status !== 'ready') return
    expect(reconstructed16k.briefDigest).toBe(snap16k.briefDigest)
    expect(reconstructed16k.brief.modelContext).toBeUndefined()
  })

  test('[P1-2] restricted payload guard prevents false positives on short substrings (art/AI) & authorized T0 evidence while blocking structural or verbatim injected leaks', () => {
    const authorizedEvidence = [
      {
        alias: 'S1',
        claim: 'Start by computing the orthogonal part of each vector.',
        excerpt: 'In linear algebra and fine art perspective, explain each part from the start.',
      },
    ]
    const scoringContractInput = {
      rubric: {
        criteria: [
          { key: 'dot-product', description: 'Explain how to start the inner product and isolate each part.', weightPercent: 100 },
        ],
      },
      challenge: 'Start with vectors u and v, explain each part of the orthogonal projection.',
      evidence: authorizedEvidence,
      learnerResponse: 'x',
    }
    const allowedReferenceTexts = [
      ...authorizedEvidence.map(e => e.excerpt),
      'Compute orthogonal projections',
    ]

    // Short interests ('art', 'AI') MUST NOT false-positive on 'start', 'part', 'explain', or authorized T0 evidence!
    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        scoringContractInput,
        ['art', 'AI', 'Quantum Origami'],
        {
          allowedReferenceTexts,
          excludeKeysFromInterestTextCheck: ['evidence'],
        },
      ),
    ).not.toThrow()

    // Structural leakage (forbidden key or version token) even inside `evidence` MUST still fail closed!
    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          ...scoringContractInput,
          evidence: [{ ...authorizedEvidence[0]!, modelContext: { targets: [] } }],
        },
        ['art', 'AI'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['evidence'] },
      ),
    ).toThrow(/forbidden/u)

    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          ...scoringContractInput,
          evidence: [{ ...authorizedEvidence[0]!, excerpt: `Leaked ${LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION}` }],
        },
        ['art', 'AI'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['evidence'] },
      ),
    ).toThrow(/forbidden/u)

    // Verbatim injected non-source interest ('Quantum Origami' or standalone 'AI') in challenge/rubric MUST still fail closed!
    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          ...scoringContractInput,
          challenge: 'Use Quantum Origami folds to compute the projection.',
        },
        ['art', 'AI', 'Quantum Origami'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['evidence'] },
      ),
    ).toThrow(/forbidden/u)

    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          ...scoringContractInput,
          challenge: 'Apply this projection formula to an AI model.',
        },
        ['art', 'AI', 'Quantum Origami'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['evidence'] },
      ),
    ).toThrow(/forbidden/u)
  })

  test('[P1-3] 48,000-byte complete serialized request overflow drops modelContext first at both freeze and provider payload construction', async () => {
    // 1. Pure provider payload check: Brief <= 16 KiB + sources exceeds maxRequestBytes -> drops modelContext first and succeeds!
    const built = buildLearnerBrief({
      ...makeBasePureBriefInput(),
      modelContext: {
        targets: [{
          targetRole: 'primary',
          objectiveId: 'obj_primary_id',
          conceptId: 'con_1',
          capabilityId: 'cap_1',
          availability: 'ready',
          direction: 'more_passes',
          supportAvailability: 'ready',
          supportReasonCodes: ['high_help_dependence'],
          recurringMisconceptionTags: ['missing_required_step'],
        }],
        preferences: {
          representation: 'worked_examples.v1',
          pace: 'shorter_steps',
          exampleInterests: ['Signal Processing', 'Orbital Mechanics'],
        },
      },
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.brief.modelContext).toBeDefined()

    const primarySources = [{
      alias: 'src_01',
      excerpt: 'Projection of u onto v is ((u dot v) / (v dot v)) times v.',
      excerptDigest: sha256LearnDigest('Projection of u onto v is ((u dot v) / (v dot v)) times v.'),
    }]
    const assessmentContract = {
      version: 'learn-v2.assessment.v1' as const,
      kind: 'bounded_rubric' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Compute the orthogonal projection.',
      passingScorePercent: 80 as const,
      criteriaKeys: ['dot-product'],
    }
    const baseline = buildLearnGenerationProviderPayload({
      brief: built.brief,
      primarySources,
      retrievalSources: [],
      assessmentContract,
    })
    expect(baseline.allowed).toBe(true)
    if (!baseline.allowed) return

    const tightRequestCeiling = baseline.requestBytes - 20
    const dropped = buildLearnGenerationProviderPayload(
      {
        brief: built.brief,
        primarySources,
        retrievalSources: [],
        assessmentContract,
      },
      { maxRequestBytes: tightRequestCeiling },
    )
    expect(dropped.allowed).toBe(true)
    if (!dropped.allowed) return
    expect(dropped.requestBytes).toBeLessThanOrEqual(tightRequestCeiling)
    expect(dropped.payload.brief.modelContext).toBeUndefined()
    expect(dropped.payload.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })

    // 2. End-to-end Convex freeze -> reconstruct with tight maxRequestBytes drops modelContext at freeze time!
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withSupportSignals: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    const baseArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }
    const unfettered = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, baseArgs))
    expect(unfettered.status).toBe('frozen')
    if (unfettered.status !== 'frozen') return
    const unfetteredPayload = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: unfettered.briefSnapshotId,
        generatorVersion: baseArgs.generatorVersion,
        schemaVersion: baseArgs.schemaVersion,
        promptVersion: baseArgs.promptVersion,
        verifierVersion: baseArgs.verifierVersion,
        providerModel: baseArgs.providerModel,
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(unfetteredPayload.status).toBe('ready')
    if (unfetteredPayload.status !== 'ready') return
    const requestCap = unfetteredPayload.requestBytes - 20

    const frozenShed = await t.run(ctx =>
      freezeAssembledLearnerBriefForOwner(ctx, env.userId, {
        ...baseArgs,
        maxRequestBytes: requestCap,
      }),
    )
    expect(frozenShed.status).toBe('frozen')
    if (frozenShed.status !== 'frozen') return
    expect(frozenShed.built.brief.modelContext).toBeUndefined()
    expect(frozenShed.built.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })

    const shedSnap = (await t.run(ctx => ctx.db.get(frozenShed.briefSnapshotId)))!
    expect(shedSnap.modelContextDigest).toBeUndefined()
    expect(shedSnap.modelContextReasonCode).toBe('byte_budget_overflow')

    const reconstructedShed = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: frozenShed.briefSnapshotId,
        generatorVersion: baseArgs.generatorVersion,
        schemaVersion: baseArgs.schemaVersion,
        promptVersion: baseArgs.promptVersion,
        verifierVersion: baseArgs.verifierVersion,
        providerModel: baseArgs.providerModel,
        maxRequestBytes: requestCap,
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(reconstructedShed.status).toBe('ready')
    if (reconstructedShed.status !== 'ready') return
    expect(reconstructedShed.briefDigest).toBe(shedSnap.briefDigest)
    expect(reconstructedShed.requestBytes).toBeLessThanOrEqual(requestCap)
    expect(reconstructedShed.brief.modelContext).toBeUndefined()
  })

  test('[P1-4 & P2-1] gates on learnerModel, returns stale instead of throwing on deleted originatingThread, and fails closed on inactive concept or >16 objective mappings', async () => {
    // 1. P1-4: learnerBriefModelContext = true with learnerModel = false MUST stay disabled!
    testFlags.learnerModel = false
    testFlags.learnerBriefModelContext = true
    expect(isLearnerBriefModelContextEnabled()).toBe(false)

    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withThreadOverrides: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    const freezeArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      originatingThreadId: env.threadId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }
    const frozen = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, freezeArgs))
    expect(frozen.status).toBe('frozen')
    if (frozen.status !== 'frozen') return

    // 2. P1-4: Soft-deleting originatingThread (deletionStartedAt) causes assertLearnerBriefCurrent
    // to return `{ status: 'stale', reasonCodes: [... 'thread_dependency_deleted'] }` cleanly (never throwing!).
    await t.run(async (ctx) => {
      await ctx.db.patch(env.threadId, { deletionStartedAt: NOW + 500 })
    })
    const staleAfterThreadDelete = await t.run(async (ctx) => {
      const wm = await computeScopedHistoryWatermarkForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        primaryObjectiveId: env.primaryObjectiveId,
        originatingThreadId: env.threadId,
      })
      return await assertLearnerBriefCurrent(ctx, env.userId, frozen.briefSnapshotId, {
        catalogRevision: wm.catalogRevision,
        historyCoverageWatermark: wm.historyCoverageWatermark,
        nowUtcMs: NOW + 1000,
      })
    })
    expect(staleAfterThreadDelete.status).toBe('stale')
    if (staleAfterThreadDelete.status === 'stale') {
      expect(staleAfterThreadDelete.reasonCodes).toContain('thread_dependency_deleted')
    }

    // Restore thread and verify P2-1: archiving pinned concept marks snapshot stale (`concept_mapping_changed`).
    await t.run(async (ctx) => {
      await ctx.db.patch(env.threadId, { deletionStartedAt: undefined })
      await ctx.db.patch(env.conceptId, { status: 'archived' })
    })
    const staleAfterConceptArchive = await t.run(async (ctx) => {
      const wm = await computeScopedHistoryWatermarkForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        primaryObjectiveId: env.primaryObjectiveId,
        originatingThreadId: env.threadId,
      })
      return await assertLearnerBriefCurrent(ctx, env.userId, frozen.briefSnapshotId, {
        catalogRevision: wm.catalogRevision,
        historyCoverageWatermark: wm.historyCoverageWatermark,
        nowUtcMs: NOW + 1000,
      })
    })
    expect(staleAfterConceptArchive.status).toBe('stale')
    if (staleAfterConceptArchive.status === 'stale') {
      expect(staleAfterConceptArchive.reasonCodes).toContain('concept_mapping_changed')
    }

    // 3. P2-1: > 16 mappings on the same objective fails closed with `ambiguous_mapping` / `concept_mapping_changed`!
    await t.run(async (ctx) => {
      await ctx.db.patch(env.conceptId, { status: 'active' })
      for (let i = 0; i < 16; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: env.userId,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${env.primaryObjectiveId}:overflow-${i}`,
          subjectRevision: 1,
          subjectDigest: sha256LearnDigest({ overflow: i }),
          learningVoidId: env.learningVoidId,
          blueprintRevisionId: env.blueprintRevisionId,
          objectiveId: env.primaryObjectiveId,
          conceptId: env.conceptId,
          conceptRevision: 1,
          capabilityId: env.capabilityId,
          capabilityDemandDigest: sha256LearnDigest({ capOverflow: i }),
          relation: 'exact',
          coveredCriterionKeys: ['dot-product'],
          state: 'rejected',
          authority: 'learner_rejection',
          mappingRevision: 1,
          mappingEpoch: 1,
          lastEventSequence: 1,
          createdAt: NOW + 100 + i,
          updatedAt: NOW + 100 + i,
        })
      }
    })
    const overflowAssembly = await t.run(ctx => assembleLearnerBriefForOwner(ctx, env.userId, freezeArgs))
    expect(overflowAssembly.status).toBe('assembled')
    if (overflowAssembly.status !== 'assembled') return
    expect(overflowAssembly.built.brief.modelContext).toBeUndefined()
    expect(overflowAssembly.snapshotInput.modelContextReasonCode).toBe('ambiguous_mapping')

    const staleAfterMappingOverflow = await t.run(async (ctx) => {
      const wm = await computeScopedHistoryWatermarkForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        primaryObjectiveId: env.primaryObjectiveId,
        originatingThreadId: env.threadId,
      })
      return await assertLearnerBriefCurrent(ctx, env.userId, frozen.briefSnapshotId, {
        catalogRevision: wm.catalogRevision,
        historyCoverageWatermark: wm.historyCoverageWatermark,
        nowUtcMs: NOW + 1000,
      })
    })
    expect(staleAfterMappingOverflow.status).toBe('stale')
    if (staleAfterMappingOverflow.status === 'stale') {
      expect(staleAfterMappingOverflow.reasonCodes).toContain('concept_mapping_changed')
    }
  })

  test('[Round 2 P2 & P3] retry_same_frozen_input reconstructs overflow-shed priorBrief cleanly and guard matches punctuation-wrapped interests', async () => {
    // 1. P3: Punctuation-bounded interests wrapped in quotes, backticks, parens, and slashes MUST match cleanly!
    for (const leakedPrompt of [
      'Implement this algorithm in `C++` for performance.',
      'Explain how "C++" manages vectors.',
      'Compare C++/Rust memory layouts.',
      'Build a service using (.NET) libraries.',
    ]) {
      expect(() =>
        assertNoModelContextOrInterestsInRestrictedPayload(
          'assessment_scoring',
          { challenge: leakedPrompt },
          ['C++', '.NET'],
        ),
      ).toThrow(/forbidden/u)
    }
    // Non-matching unrelated text remains clean.
    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        { challenge: 'Compute the orthogonal projection of vector u onto v.' },
        ['C++', '.NET'],
      ),
    ).not.toThrow()

    // 2. P2: `retry_same_frozen_input` through `retrySessionContentGenerationInTx` when `priorBrief`
    //    was frozen with `modelContextDigest === undefined` and `modelContextReasonCode === 'byte_budget_overflow'`.
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withSupportSignals: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    const providerModel = 'openai/gpt-4.1-mini'
    const frozenOverflow = await t.run(ctx =>
      freezeAssembledLearnerBriefForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        purpose: 'continuing_lesson',
        followUpReason: 'continuation',
        asOfUtcMs: NOW,
        generatorVersion: 'learn-v2.session-generator.v2',
        schemaVersion: 'learn-v2.session-content.v2',
        promptVersion: 'learn-v2.session-prompt.v2',
        verifierVersion: 'learn-v2.prose-coverage.v1',
        providerModel,
        teachingEpochPin: env.epochRef,
        maxModelContextUtf8Bytes: 80,
        now: NOW,
      }),
    )
    expect(frozenOverflow.status).toBe('frozen')
    if (frozenOverflow.status !== 'frozen') return

    const priorSnap = (await t.run(ctx => ctx.db.get(frozenOverflow.briefSnapshotId)))!
    expect(priorSnap.modelContextDigest).toBeUndefined()
    expect(priorSnap.modelContextReasonCode).toBe('byte_budget_overflow')

    // Put the session into retryable `generation_failed` state with a pre-dispatch `failed` Phase D job
    // linked to `frozenOverflow.briefSnapshotId` (triggers `policyDecision.action === 'retry_same_frozen_input'`).
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    const priorJobId = await t.run(async (ctx) => {
      const jobId = await ctx.db.insert('learnJobs', {
        userId: env.userId,
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        type: 'session_content_generation',
        status: 'failed',
        revision: 2,
        attempts: 1,
        idempotencyKey: 'retry-overflow-prior-job-1',
        providerEnabled: true,
        providerModel,
        briefSnapshotId: frozenOverflow.briefSnapshotId,
        commandIntentDigest: priorSnap.commandIntentDigest,
        inputDigest: priorSnap.executionInputDigest,
        requestFingerprint: priorSnap.executionInputDigest,
        reconciliationState: 'not_required',
        terminalReason: 'provider_unavailable',
        dispatchSupportingSourceSnapshotIds: [env.sourceSnapshotId],
        teachingExecutionRef: env.epochRef,
        createdAt: NOW,
        updatedAt: NOW + 100,
      })
      await ctx.db.patch(frozenOverflow.briefSnapshotId, { generationJobId: jobId })
      await ctx.db.patch(env.studySessionId, {
        status: 'generation_failed',
        revision: 2,
        activeBriefSnapshotId: frozenOverflow.briefSnapshotId,
      })
      return jobId
    })

    const versionedGuard: VersionedTeachingTxGuard = {
      resolveContinue: () => ({ allowed: true, patch: { teachingExecutionRef: env.epochRef } }),
      hasPilotScope: () => false,
    }

    const retryRes = await t.run(ctx =>
      retrySessionContentGenerationInTx(
        ctx,
        {
          studySessionId: env.studySessionId,
          expectedSessionRevision: 2,
          idempotencyKey: 'retry-same-frozen-overflow-1',
        },
        env.userId,
        versionedGuard,
      ),
    )
    expect(retryRes).not.toBeNull()
    if (!retryRes) return
    expect(retryRes.status).toBe('pending')

    // Confirm the frozen overflow-shed Brief snapshot was REUSED cleanly (re-pointed to the new retry job)
    // rather than rejected with `stale_brief_input`!
    const afterRetry = await t.run(async (ctx) => ({
      brief: (await ctx.db.get(frozenOverflow.briefSnapshotId))!,
      newJob: (await ctx.db.get(retryRes.jobId))!,
      priorJob: (await ctx.db.get(priorJobId))!,
    }))
    expect(afterRetry.brief.status).toBe('frozen')
    expect(afterRetry.brief.generationJobId).toBe(retryRes.jobId)
    expect(afterRetry.brief.modelContextDigest).toBeUndefined()
    expect(afterRetry.brief.modelContextReasonCode).toBe('byte_budget_overflow')
    expect(afterRetry.newJob.briefSnapshotId).toBe(frozenOverflow.briefSnapshotId)
    expect(afterRetry.priorJob._id).toBe(priorJobId)
  })

  test('[Stage B P2-1, P2-2 & P3-2] keeps brief/briefDigest consistent on dispatch 48 KiB shed, checks LLM claims inside evidence, and detects deleted modelState with non-initial epochs', async () => {
    // 1. P2-2: With `excludeKeysFromInterestTextCheck: ['excerpt']`, authorized T0 excerpt text stays exempted
    //    while an LLM-generated `claim` inside `evidence[]` injecting an untrusted non-source interest FAILS CLOSED!
    const allowedReferenceTexts = [
      'In fine art perspective, orthogonal projection isolates each part from the start.',
    ]
    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          rubric: { criteria: [{ key: 'dot-product', description: 'Explain each part from the start.', weightPercent: 100 }] },
          challenge: 'Start by computing the orthogonal part.',
          evidence: [{
            alias: 'S1',
            claim: 'Orthogonal projection isolates the parallel component.',
            excerpt: 'In fine art perspective, orthogonal projection isolates each part from the start.',
          }],
          learnerResponse: 'x',
        },
        ['art', 'Quantum Origami'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['excerpt'] },
      ),
    ).not.toThrow()

    expect(() =>
      assertNoModelContextOrInterestsInRestrictedPayload(
        'assessment_scoring',
        {
          rubric: { criteria: [{ key: 'dot-product', description: 'Explain each part.', weightPercent: 100 }] },
          challenge: 'Compute the projection.',
          evidence: [{
            alias: 'S1',
            claim: 'Quantum Origami folds illustrate the projection vector.',
            excerpt: 'In fine art perspective, orthogonal projection isolates each part from the start.',
          }],
          learnerResponse: 'x',
        },
        ['art', 'Quantum Origami'],
        { allowedReferenceTexts, excludeKeysFromInterestTextCheck: ['excerpt'] },
      ),
    ).toThrow(/forbidden/u)

    // 2. P2-1: When a Brief is frozen WITH `modelContext` and dispatch-time `maxRequestBytes` forces
    //    `buildLearnGenerationProviderPayload` to shed `modelContext`, `reconstructFrozenLearnerBriefPayloadForOwner`
    //    returns a `briefDigest` that matches `canonicalLearnerBriefDigest(result.brief)`!
    const t = convexTest(schema, modules)
    const env = await t.run(ctx => seedPhaseEBriefEnvironment(ctx, { withReadyProjection: true, withSupportSignals: true }))

    testFlags.learnerModel = true
    testFlags.conceptIdentity = true
    testFlags.learnerBriefModelContext = true
    testFlags.phaseDAdmission = true
    testFlags.phaseEAdmission = true

    // Clear stored excerpt BEFORE freezing so the folder-backed source resolves via transientFolderExcerpts at dispatch!
    await t.run(async (ctx) => {
      await ctx.db.patch(env.sourceExcerptId, { excerpt: undefined })
    })

    const baseArgs = {
      learningVoidId: env.learningVoidId,
      blueprintRevisionId: env.blueprintRevisionId,
      studyPlanRevisionId: env.studyPlanRevisionId,
      studySessionId: env.studySessionId,
      purpose: 'continuing_lesson' as const,
      followUpReason: 'continuation' as const,
      asOfUtcMs: NOW,
      generatorVersion: 'learn-v2.session-content-generator.v2',
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: 'learn-v2.prose-coverage.v1',
      providerModel: 'openai/gpt-4.1-mini',
      teachingEpochPin: env.epochRef,
      now: NOW,
    }
    const frozenWithModel = await t.run(ctx => freezeAssembledLearnerBriefForOwner(ctx, env.userId, baseArgs))
    expect(frozenWithModel.status).toBe('frozen')
    if (frozenWithModel.status !== 'frozen') return
    expect(frozenWithModel.built.brief.modelContext).toBeDefined()

    const alias = Object.values(frozenWithModel.built.sourceAliases)[0]!
    const shortTransientExcerpt = 'Projection formula rule.'
    const baselineRec = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: frozenWithModel.briefSnapshotId,
        generatorVersion: baseArgs.generatorVersion,
        schemaVersion: baseArgs.schemaVersion,
        promptVersion: baseArgs.promptVersion,
        verifierVersion: baseArgs.verifierVersion,
        providerModel: baseArgs.providerModel,
        transientFolderExcerpts: {
          primary: new Map([[alias, shortTransientExcerpt]]),
        },
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(baselineRec.status).toBe('ready')
    if (baselineRec.status !== 'ready') return
    expect(baselineRec.brief.modelContext).toBeDefined()

    // Supply a larger transient folder excerpt at dispatch so the complete serialized request
    // exceeds `transientTightCap` -> triggers `omitBriefModelContextForOverflow` at dispatch!
    const snapshotBeforeDispatch = (await t.run(ctx => ctx.db.get(frozenWithModel.briefSnapshotId)))!
    const largeTransientExcerpt = 'Projection formula rule: '.padEnd(900, 'x')
    const transientTightCap = baselineRec.requestBytes + 500
    const shedAtDispatch = await t.run(ctx =>
      reconstructFrozenLearnerBriefPayloadForOwner(ctx, env.userId, {
        briefSnapshotId: frozenWithModel.briefSnapshotId,
        generatorVersion: baseArgs.generatorVersion,
        schemaVersion: baseArgs.schemaVersion,
        promptVersion: baseArgs.promptVersion,
        verifierVersion: baseArgs.verifierVersion,
        providerModel: baseArgs.providerModel,
        transientFolderExcerpts: {
          primary: new Map([[alias, largeTransientExcerpt]]),
        },
        maxRequestBytes: transientTightCap,
        nowUtcMs: NOW + 1000,
      }),
    )
    expect(shedAtDispatch.status).toBe('ready')
    if (shedAtDispatch.status !== 'ready') return
    expect(shedAtDispatch.brief.modelContext).toBeUndefined()
    expect(shedAtDispatch.brief.omissions).toContainEqual({ field: 'model_context', reason: 'byte_budget_overflow' })
    // Self-consistency invariant: `briefDigest` MUST equal `canonicalLearnerBriefDigest(brief)` (NOT pre-shed `snapshot.briefDigest`)!
    expect(shedAtDispatch.briefDigest).toBe(canonicalLearnerBriefDigest(shedAtDispatch.brief))
    expect(shedAtDispatch.briefDigest).not.toBe(snapshotBeforeDispatch.briefDigest)

    // 3. P3-2: Deleted `learnLearnerModelState` row when `modelContextPins` pinned `useEpoch > 1` or `knowledgeResetEpoch > 0`
    //    (even with `invalidationEpoch === 0`) MUST mark snapshot stale with `model_context_invalidated`!
    await t.run(async (ctx) => {
      const state = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', env.userId)).first())!
      await ctx.db.delete(state._id)
      await ctx.db.patch(frozenWithModel.briefSnapshotId, {
        modelContextPins: {
          ...snapshotBeforeDispatch.modelContextPins!,
          invalidationEpoch: 0,
          useEpoch: 2,
          knowledgeResetEpoch: 1,
        },
      })
    })
    const staleAfterStateDelete = await t.run(async (ctx) => {
      const wm = await computeScopedHistoryWatermarkForOwner(ctx, env.userId, {
        learningVoidId: env.learningVoidId,
        blueprintRevisionId: env.blueprintRevisionId,
        studyPlanRevisionId: env.studyPlanRevisionId,
        studySessionId: env.studySessionId,
        primaryObjectiveId: env.primaryObjectiveId,
      })
      return await assertLearnerBriefCurrent(ctx, env.userId, frozenWithModel.briefSnapshotId, {
        catalogRevision: wm.catalogRevision,
        historyCoverageWatermark: wm.historyCoverageWatermark,
        nowUtcMs: NOW + 1000,
      })
    })
    expect(staleAfterStateDelete.status).toBe('stale')
    if (staleAfterStateDelete.status === 'stale') {
      expect(staleAfterStateDelete.reasonCodes).toContain('model_context_invalidated')
    }
  })
})
