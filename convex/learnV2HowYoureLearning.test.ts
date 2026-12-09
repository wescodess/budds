/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { api } from './_generated/api'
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
import { LEARNER_MODEL_MS_PER_UTC_DAY } from '../shared/learn-v2-learner-model-math'
import { LEARN_V2_MASTERY_LADDER_LIMITS } from '../shared/learn-v2-mastery-ladder'
import {
  ADAPTIVE_MISCONCEPTION_TAGS,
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
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import {
  assertProofOfLearningDisclosureSafe,
  PROOF_OF_LEARNING_DISCLOSURE_READS,
  sanitizeProofOfLearningText,
} from './lib/learnV2AssessmentDisclosure'
import {
  openEvidenceDisputeInTx,
  setPersonalizationEnabledInTx,
} from './lib/learnV2LearnerModelControls'
import {
  recordKnowledgeObservationInTx,
  recordSupportObservationInTx,
} from './lib/learnV2LearnerModelIngestion'
import { setExplicitPreferenceInTx } from './lib/learnV2LearnerModelPreferences'
import { rebuildLearnerModelProjectionInTx } from './lib/learnV2LearnerModelReplay'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { seedMeasurementStorage, STORAGE_CANARIES } from '../tests/fixtures/learn-v2-measurement-storage'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const HOUR = 3_600_000
const NOW = 1_800_000_000_000
const OWNER_A = 'https://proof-of-learning.example|owner-a'
const OWNER_B = 'https://proof-of-learning.example|owner-b'
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

const EXTRA_CANARIES = {
  privateRubricCriterion: 'CANARY_PRIVATE_RUBRIC_CRITERION_9911',
  privateRubricSnapshot: 'CANARY_SESSION_RUBRIC_SNAPSHOT_8822',
  undeliveredItemPrompt: 'CANARY_UNDELIVERED_ITEM_PROMPT_7733',
  siblingItemPrompt: 'CANARY_SIBLING_FORM_PROMPT_6644',
  foreignOwnerAnswer: 'CANARY_FOREIGN_OWNER_RESPONSE_BODY_5555',
  heldOutAnswerText: 'CANARY_HELD_OUT_MEASUREMENT_ANSWER_4466',
  ungrantedAnswerText: 'CANARY_UNGRANTED_RESPONSE_BODY_3377',
  unsealedAnswerText: 'CANARY_UNSEALED_RESPONSE_BODY_2288',
  purgedAnswerText: 'CANARY_PURGED_RAW_TEXT_SHOULD_NOT_EXIST_1199',
} as const

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const testFlags = vi.hoisted(() => ({
  proofOfLearningUi: false,
  learnerModel: false,
  conceptIdentity: false,
  masteryLadder: false,
  phaseEAdmission: false,
  approvedEpochs: new Map<string, LearnTeachingEpoch>(),
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return testFlags.proofOfLearningUi
        || testFlags.learnerModel
        || testFlags.conceptIdentity
        || testFlags.masteryLadder
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get proofOfLearningUi() {
        return testFlags.proofOfLearningUi
      },
      get learnerModel() {
        return testFlags.learnerModel
      },
      get conceptIdentity() {
        return testFlags.conceptIdentity
      },
      get masteryLadder() {
        return testFlags.masteryLadder
      },
    }),
  }
})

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
        return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission
      },
      get phaseEAdmission() {
        return testFlags.phaseEAdmission
      },
    }),
  }
})

function buildPhaseEEpoch(): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: 'phase-e12-proof.epoch.1',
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

function registerEpoch(epoch: LearnTeachingEpoch) {
  testFlags.approvedEpochs.set(`${epoch.epochId}::${epoch.digest}`, epoch)
}

function enableAllPhaseEFlags() {
  testFlags.proofOfLearningUi = true
  testFlags.learnerModel = true
  testFlags.conceptIdentity = true
  testFlags.masteryLadder = true
  testFlags.phaseEAdmission = true
}

function disableAllPhaseEFlags() {
  testFlags.proofOfLearningUi = false
  testFlags.learnerModel = false
  testFlags.conceptIdentity = false
  testFlags.masteryLadder = false
  testFlags.phaseEAdmission = false
}

type SeededOwner = Awaited<ReturnType<typeof seedOwnerBase>>

async function seedOwnerBase(
  ctx: MutationCtx,
  userId: string,
  epoch: LearnTeachingEpoch,
  options: {
    entitled?: boolean
    withT0SourceLink?: boolean
    conceptTitle?: string
    capabilityTitle?: string
    approveMapping?: boolean
  } = {},
) {
  const userDocId = await ctx.db.insert('users', {
    tokenIdentifier: userId,
    name: `Learner ${userId}`,
    ...(options.entitled === false
      ? {}
      : { learnV2Entitlement: { enabled: true, updatedAt: NOW - 45 * DAY } }),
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

  // Plant private rubric canaries on the objective and session content
  await ctx.db.patch(objectiveId, {
    title: options.capabilityTitle ?? 'Apply conservation of momentum to isolated collisions',
    assessmentContract: {
      version: 'learn-v2.assessment.v1',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Solve without external hints.',
      passingScorePercent: 80,
      criteria: [
        {
          key: 'boundary',
          description: EXTRA_CANARIES.privateRubricCriterion,
          weightPercent: 50,
        },
        {
          key: 'conservation',
          description: `${EXTRA_CANARIES.privateRubricCriterion}-conservation`,
          weightPercent: 50,
        },
      ],
    },
  })
  await ctx.db.patch(measurement.scope.contextPins.sessionContentId, {
    assessmentRubricSnapshot: JSON.stringify({
      secretRubric: EXTRA_CANARIES.privateRubricSnapshot,
      passingPercent: 80,
    }),
  })
  await ctx.db.patch(learningVoidId, {
    title: 'Classical Mechanics Void',
  })

  // Optional T0 objective source link
  let objectiveSourceId: Id<'learnObjectiveSources'> | null = null
  if (options.withT0SourceLink !== false) {
    objectiveSourceId = await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: measurement.sourceSnapshotId,
      coverage: 'strong',
    })
  }

  // Thread bound to this void for preference override testing
  const voidThreadId = await ctx.db.insert('learningThreads', {
    userId,
    learningVoidId,
    authorityKind: 'standalone',
    originalNeed: 'Work through momentum conservation',
    outcomeProvenance: 'need_fallback',
    intent: 'understand',
    availableTime: '25',
    sourceScope: { kind: 'none' },
    evidenceState: 'none',
    lifecycle: 'ready',
    revision: 1,
    createdAt: NOW - 20 * DAY,
    updatedAt: NOW - 20 * DAY,
  })

  // Create Concept & Capability
  const conceptResult = await createOrUpdateConceptInTx(ctx, userId, {
    mode: 'create',
    label: options.conceptTitle ?? 'Conservation of momentum',
    canonicalDefinition: 'Total linear momentum remains constant in an isolated system with zero net external force.',
    learningVoidId,
    initialCapability: {
      operation: options.capabilityTitle ?? 'Apply conservation of momentum to isolated collisions',
      coverageSummary: 'Compute post-collision velocities and justify isolated-system assumptions.',
      depth: 'working',
      transferDemand: 'near',
      permittedSupport: 'unassisted',
      criterionKeys: ['boundary', 'conservation'],
    },
    now: NOW - 30 * DAY,
  })
  const capabilityId = conceptResult.capabilityId!

  let mappingId: Id<'learnConceptMappings'>
  if (options.approveMapping !== false) {
    const mapping = await approveConceptMappingInTx(ctx, userId, {
      mode: 'direct',
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_A,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      conceptId: conceptResult.conceptId,
      capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['boundary', 'conservation'],
      equivalenceBasis: 'Matches isolated collision boundary and momentum conservation criteria.',
      idempotencyKey: `approve:${userId}:${String(objectiveId)}`,
      now: NOW - 29 * DAY,
    })
    mappingId = mapping.mappingId
  } else {
    const conceptDoc = (await ctx.db.get(conceptResult.conceptId))!
    const capabilityDoc = (await ctx.db.get(capabilityId))!
    const proposed = await proposeConceptMappingInTx(ctx, userId, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_A,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      conceptId: conceptResult.conceptId,
      capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['boundary', 'conservation'],
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_A,
        definitionDigest: conceptDoc.definitionDigest,
        demandDigest: capabilityDoc.demandDigest,
        confidence: 0.72,
      },
      idempotencyKey: `propose:${userId}:${String(objectiveId)}`,
      now: NOW - 29 * DAY,
    })
    mappingId = proposed.mappingId
  }

  const targetKey = buildConceptTargetKey(conceptResult.conceptId, capabilityId)

  return {
    userDocId,
    measurement,
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    objectiveSourceId,
    voidThreadId,
    conceptId: conceptResult.conceptId,
    capabilityId,
    mappingId,
    targetKey,
  }
}

async function seedInstructionalCase(
  ctx: MutationCtx,
  owner: SeededOwner,
  userId: string,
  options: {
    caseKey: string
    usageClass?: 'instructional' | 'measurement_reserved'
    reservedAt?: number
  },
) {
  const usageClass = options.usageClass ?? 'instructional'
  return await ctx.db.insert('learnAssessmentCases', {
    userId,
    storageVersion: 'learn-v2.measurement-storage.v1',
    createdAt: NOW - 25 * DAY,
    caseKey: options.caseKey,
    scenarioFingerprint: `sha256:${options.caseKey.padEnd(64, '1').slice(0, 64)}`,
    solutionFingerprint: `sha256:${options.caseKey.padEnd(64, '2').slice(0, 64)}`,
    identityPolicyVersion: 'identity.v1',
    identityValidationId: owner.measurement.rows.learnMeasurementValidations,
    usageClass,
    pilotSpaceId: owner.learningVoidId,
    ...(options.reservedAt !== undefined ? { reservedAt: options.reservedAt } : {}),
  })
}

async function seedSealedInstructionalCheck(
  ctx: MutationCtx,
  owner: SeededOwner,
  userId: string,
  options: {
    key: string
    kind: 'calibration' | 'session_application'
    acceptedAt: number
    phase?: 'submitted_sealed' | 'scored_pass' | 'scored_fail' | 'test_open' | 'ready'
    responseText: string
    assisted?: boolean
    withDeliveryGrant?: boolean
    grantStatus?: 'granted' | 'acknowledged' | 'requested_denied'
    purgeBody?: boolean
    usageClass?: 'instructional' | 'measurement_reserved'
    confidence?: 1 | 2 | 3 | 4 | 5
    serverScorePercent?: number
    delayedCheckId?: string
    misconceptionTags?: readonly string[]
  },
) {
  const caseId = await seedInstructionalCase(ctx, owner, userId, {
    caseKey: `case-${options.key}`,
    usageClass: options.usageClass ?? 'instructional',
  })

  const phase = options.phase ?? 'scored_pass'
  const purpose = options.kind === 'calibration'
    ? ({ kind: 'calibration' as const })
    : ({ kind: 'independent_application' as const })
  const assessmentPins = options.kind === 'calibration'
    ? ({
        kind: 'calibration' as const,
        caseId,
        promptDigest: `digest-${options.key}`,
        assessmentContractVersion: 'assessment.v1',
        assessmentContractDigest: 'assessment-digest',
        supportManifestDigest: 'support-hash',
      })
    : ({
        kind: 'session_application' as const,
        caseId,
        promptDigest: `digest-${options.key}`,
        rubricVersion: 'rubric.v1',
        rubricDigest: 'rubric-digest',
        supportManifestDigest: 'support-hash',
      })

  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    ...owner.measurement.base,
    ...owner.measurement.scope,
    evidenceStatus: 'available',
    delayedCheckId: options.delayedCheckId ?? `opp-${options.key}`,
    purpose,
    assessmentPins,
    scoringBinding: owner.measurement.scoringBinding,
    phase,
    revision: 1,
    eligibilityPolicyVersion: 'eligibility.v1',
    operationalEligibility: 'eligible',
    dueAt: options.acceptedAt - HOUR,
    openAt: options.acceptedAt - HOUR,
    closeAt: options.acceptedAt + 6 * HOUR,
    checkSequence: 0,
    originalSlot: true,
    createdAt: options.acceptedAt - HOUR,
  })

  const exposureId = await ctx.db.insert('learnAssessmentExposures', {
    ...owner.measurement.base,
    caseId,
    learningVoidId: owner.learningVoidId,
    blueprintRevisionId: owner.blueprintRevisionId,
    objectiveId: owner.objectiveId,
    studySessionId: owner.measurement.studySessionId,
    assessmentOpportunityId: options.withDeliveryGrant === false
      ? owner.measurement.rows.learnAssessmentOpportunities
      : opportunityId,
    purpose: options.kind === 'calibration' ? 'calibration' : 'retained_check',
    status: options.grantStatus ?? 'granted',
    projectionDigest: `proj-${options.key}`,
    deliveryReceiptHash: `rcpt-${options.key}`,
    serverTime: options.acceptedAt - 10 * 60_000,
    policyVersion: 'disclosure.v1',
    provenanceVersion: 'grant.v1',
    createdAt: options.acceptedAt - 10 * 60_000,
  })

  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
    ...owner.measurement.base,
    learningVoidId: owner.learningVoidId,
    idempotencyKeyHash: `idem-${options.key}`,
    requestDigest: `req-${options.key}`,
    commandVersion: 'accept.v1',
    result: { kind: 'rejected', reasonCode: 'prep' },
    expiresAt: options.acceptedAt + 90 * DAY,
    createdAt: options.acceptedAt,
  })

  const payload = { kind: 'text' as const, text: options.responseText }
  const payloadDigest = await privacyDigest(payload)
  const assistanceSnapshot = {
    ...owner.measurement.assistanceSnapshot,
    state: options.assisted ? ('assisted' as const) : ('unassisted' as const),
    substantiveHintUsedAt: options.assisted ? options.acceptedAt - 5 * 60_000 : null,
    outsideHelp: options.assisted ? ('unknown' as const) : ('not_reported' as const),
  }

  const submissionId = await ctx.db.insert('learnResponses', {
    ...owner.measurement.base,
    ...owner.measurement.scope,
    evidenceStatus: 'available',
    acceptedAt: options.acceptedAt,
    payloadDigest,
    confidence: options.confidence ?? 3,
    assistanceSnapshot,
    validitySnapshot: {
      ...owner.measurement.validitySnapshot,
      masteryEligible: !options.assisted,
    },
    bodyAvailability: options.purgeBody ? 'purged' : 'available',
    currentEligibility: 'eligible',
    responseContractVersion: 'response.v1',
    disclosurePolicyVersion: 'disclosure.v1',
    receiptId,
    assessmentOpportunityId: opportunityId,
    assessmentPins,
    scoringBinding: owner.measurement.scoringBinding,
    deliveryGrantId: exposureId,
    baselineEpoch: 'fixture-epoch',
    flow: 'v2_today',
    createdAt: options.acceptedAt,
  })

  await ctx.db.patch(receiptId, {
    result: { kind: 'accepted', submissionId, acceptedAt: options.acceptedAt },
    expiresAt: undefined,
  })

  const passed = phase === 'scored_pass' || (options.serverScorePercent ?? 0) >= 80
  const attemptId = await ctx.db.insert('masteryAttempts', {
    userId,
    blueprintRevisionId: owner.blueprintRevisionId,
    objectiveId: owner.objectiveId,
    studySessionId: owner.measurement.studySessionId,
    kind: options.kind === 'calibration' ? 'calibration' : 'independent_application',
    attemptedAt: options.acceptedAt,
    idempotencyKey: `attempt-${options.key}-${options.acceptedAt}`,
    submissionId,
    assessmentOpportunityId: opportunityId,
    ...(options.serverScorePercent !== undefined ? { serverScorePercent: options.serverScorePercent } : {}),
    usedHint: options.assisted ?? false,
    usedReveal: false,
  })

  const jobId = await ctx.db.insert('learnJobs', {
    userId,
    learningVoidId: owner.learningVoidId,
    type: 'score_check',
    status: 'succeeded',
    revision: 1,
    idempotencyKey: `score-job-${options.key}-${options.acceptedAt}`,
  })

  const scoringExecutionId = await ctx.db.insert('learnScoringExecutions', {
    ...owner.measurement.base,
    learningVoidId: owner.learningVoidId,
    blueprintRevisionId: owner.blueprintRevisionId,
    objectiveId: owner.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: 'assessment.v1',
    assessmentContractDigest: 'assessment-digest',
    depth: 'working',
    evidenceStatus: 'available',
    assessmentOpportunityId: opportunityId,
    submissionId,
    jobId,
    dispatchOrdinal: 1,
    leaseIdentityHash: `lease-${options.key}`,
    dispatchedAt: options.acceptedAt,
    responseDigest: DIGEST_B,
    assessmentPins,
    scoringBinding: owner.measurement.scoringBinding,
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
      observedAt: options.acceptedAt + 100,
    },
    outcome: 'validated',
    verdict: {
      criterionResults: [{ key: 'boundary', awarded: passed }],
      misconceptionTags: [...(options.misconceptionTags ?? [])],
      scorePercent: options.serverScorePercent ?? (passed ? 90 : 45),
      verdictDigest: DIGEST_A,
      responseDigest: DIGEST_B,
    },
    usage: null,
    integrityResult: 'verified',
  })

  await ctx.db.patch(opportunityId, {
    phase,
    ...(options.withDeliveryGrant === false ? {} : { deliveryGrantId: exposureId }),
    submissionId,
    authoritativeAttemptId: attemptId,
  })

  if (!options.purgeBody) {
    await ctx.db.insert('learnResponseBodies', {
      ...owner.measurement.base,
      learningVoidId: owner.learningVoidId,
      submissionId,
      payload,
      payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
      payloadDigest,
      createdAt: options.acceptedAt,
    })
  }

  await ctx.db.insert('learnResponseEvidenceLinks', {
    ...owner.measurement.base,
    evidenceStatus: 'available',
    submissionId,
    learningVoidId: owner.learningVoidId,
    aggregate: { learningVoidId: owner.learningVoidId },
    dependency: {
      kind: 'snapshot',
      sourceSnapshotId: owner.measurement.sourceSnapshotId,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      supportManifestDigest: 'support-hash',
    },
    createdAt: options.acceptedAt,
  })

  return { caseId, opportunityId, exposureId, submissionId, attemptId, scoringExecutionId }
}

async function seedLadderRecord(
  ctx: MutationCtx,
  owner: SeededOwner,
  userId: string,
  overrides: Partial<{
    rung: 'unseen' | 'practising' | 'independent' | 'retained' | 'needs_review'
    evidenceAvailability: 'available' | 'stale' | 'evidence_unavailable' | 'inventory_unavailable' | 'reconciliation_pending'
    practisingEvidenceSubmissionId: Id<'learnResponses'>
    practisingAtUtcMs: number
    independentBasis: Array<{
      submissionId: Id<'learnResponses'>
      attemptId: Id<'masteryAttempts'>
      caseId: Id<'learnAssessmentCases'>
      acceptedAtUtcMs: number
      scoreCommittedAtUtcMs: number
      sequence: number
    }>
    retainedBasis: Array<{
      submissionId: Id<'learnResponses'>
      attemptId: Id<'masteryAttempts'>
      caseId: Id<'learnAssessmentCases'>
      acceptedAtUtcMs: number
      scoreCommittedAtUtcMs: number
      sequence: number
    }>
    independentAttainedAtUtcMs: number
    retainedAttainedAtUtcMs: number
    lastVerifiedResultAtUtcMs: number
    revokedAtUtcMs: number
    lastTeachingOrHelpAtUtcMs: number
  }> = {},
) {
  return await ctx.db.insert('learnMasteryLadderRecords', {
    userId,
    scopeKey: `${userId}:${owner.blueprintRevisionId}:${owner.objectiveId}`,
    learningVoidId: owner.learningVoidId,
    blueprintRevisionId: owner.blueprintRevisionId,
    objectiveId: owner.objectiveId,
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rung: overrides.rung ?? 'practising',
    liveReadiness: true,
    evidenceAvailability: overrides.evidenceAvailability ?? 'available',
    proofSequenceEpoch: 1,
    recordRevision: 1,
    lastDecisionSequence: 1,
    practisingEvidenceSubmissionId: overrides.practisingEvidenceSubmissionId,
    practisingAtUtcMs: overrides.practisingAtUtcMs,
    independentBasis: overrides.independentBasis ?? [],
    retainedBasis: overrides.retainedBasis ?? [],
    independentAttainedAtUtcMs: overrides.independentAttainedAtUtcMs,
    retainedAttainedAtUtcMs: overrides.retainedAttainedAtUtcMs,
    lastVerifiedResultAtUtcMs: overrides.lastVerifiedResultAtUtcMs,
    revokedAtUtcMs: overrides.revokedAtUtcMs,
    lastTeachingOrHelpAtUtcMs: overrides.lastTeachingOrHelpAtUtcMs,
    createdAt: NOW - 20 * DAY,
    updatedAt: NOW - 1 * DAY,
  })
}

function assertZeroCanariesAndPolicyClean(payload: unknown, extraCanaries: readonly string[] = []) {
  const serialized = JSON.stringify(payload)

  const forbiddenStrings = [
    ...Object.values(STORAGE_CANARIES),
    ...Object.values(EXTRA_CANARIES),
    ...extraCanaries,
    OWNER_A,
    OWNER_B,
  ]
  for (const canary of forbiddenStrings) {
    expect(serialized, `Leaked canary string: ${canary}`).not.toContain(canary)
  }

  // Zero numeric percentages
  expect(serialized, 'Leaked numeric percentage').not.toMatch(/\b\d+(?:\.\d+)?%/)
  // Zero sha256 internal digests
  expect(serialized, 'Leaked sha256 digest').not.toMatch(/sha256:[a-f0-9]{16,}/i)
  // Zero gain scores
  expect(serialized, 'Leaked gain score terminology').not.toMatch(/\b(gain_score|gainScore|normalized_gain|delta_score)\b/i)
  // Zero learning-style labels
  expect(serialized, 'Leaked learning-style label').not.toMatch(
    /\b(visual learner|auditory learner|kinesthetic|reading\/writing learner|vark|learning_style|learningStyle)\b/i,
  )
  // Zero objective-level "mastered" strings
  expect(serialized, 'Leaked objective-level mastered label').not.toMatch(/\bmastered\b/i)
}

describe('Phase E12: Payload-safe Proof of Learning & "How you\'re learning" projections (#788)', () => {
  const epoch = buildPhaseEEpoch()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    process.env.LEARN_V2_ENABLED = 'true'
    disableAllPhaseEFlags()
    testFlags.approvedEpochs.clear()
    registerEpoch(epoch)
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.LEARN_V2_ENABLED
    disableAllPhaseEFlags()
  })

  // ==========================================================================
  // 1. #642 Capability-off parity (0 DB reads / 0 DB writes)
  // ==========================================================================
  test('#642 capability-off parity: all 5 endpoints return disabled with 0 DB reads/writes even unauthenticated or tombstoned', async () => {
    const t = convexTest(schema, modules)

    // Seed an owner + concept + deletion tombstone while flags are temporarily on for setup
    enableAllPhaseEFlags()
    const seeded = await t.run(async (ctx) => {
      const owner = await seedOwnerBase(ctx, OWNER_A, epoch)
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A,
        status: 'active',
        phase: 'documents',
        startedAt: NOW - 1000,
        updatedAt: NOW - 1000,
      })
      return owner
    })

    // Turn proofOfLearningUi OFF
    testFlags.proofOfLearningUi = false

    // Unauthenticated calls still short-circuit to disabled without reading DB
    const unauthIndex = await t.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})
    const unauthDetail = await t.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: seeded.conceptId,
      capabilityId: seeded.capabilityId,
    })
    const unauthSupport = await t.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})
    const unauthPrefs = await t.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})
    const unauthFresh = await t.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: seeded.conceptId,
      capabilityId: seeded.capabilityId,
    })

    for (const res of [unauthIndex, unauthDetail, unauthSupport, unauthPrefs, unauthFresh]) {
      expect(res).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
    }

    // Authenticated tombstoned owner also short-circuits before tombstone check
    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    expect(await asA.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {}))
      .toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
    expect(await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: seeded.conceptId,
      capabilityId: seeded.capabilityId,
    })).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
    expect(await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {}))
      .toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
    expect(await asA.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {}))
      .toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
    expect(await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: seeded.conceptId,
      capabilityId: seeded.capabilityId,
    })).toEqual(PROOF_OF_LEARNING_DISABLED_RESPONSE)
  })

  // ==========================================================================
  // 2. Auth, foreign-owner denial, entitlement, LEARN_V2_ENABLED rollback, tombstone
  // ==========================================================================
  test('enforces authentication, foreign-owner denial, entitlement, LEARN_V2_ENABLED rollback, and deletion tombstone across all 5 endpoints', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const { ownerA, ownerB } = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      const b = await seedOwnerBase(ctx, OWNER_B, epoch)
      return { ownerA: a, ownerB: b }
    })

    // 2a. Unauthenticated denied
    await expect(t.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})).rejects.toThrow()
    await expect(t.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    await expect(t.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})).rejects.toThrow()
    await expect(t.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})).rejects.toThrow()
    await expect(t.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()

    // 2b. Foreign-owner denial (OWNER_B accessing OWNER_A's concept, capability, void, thread)
    const asB = t.withIdentity({ tokenIdentifier: OWNER_B })
    await expect(asB.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {
      learningVoidId: ownerA.learningVoidId,
    })).rejects.toThrow()
    await expect(asB.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    await expect(asB.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerB.conceptId,
      capabilityId: ownerB.capabilityId,
      learningVoidId: ownerA.learningVoidId,
    })).rejects.toThrow()
    await expect(asB.query(api.learnV2HowYoureLearning.getSupportObservationsView, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    await expect(asB.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {
      learningVoidId: ownerA.learningVoidId,
    })).rejects.toThrow()
    await expect(asB.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {
      threadId: ownerA.voidThreadId,
    })).rejects.toThrow()
    await expect(asB.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()

    // 2c. LEARN_V2_ENABLED = 'false' rollback denial
    process.env.LEARN_V2_ENABLED = 'false'
    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    await expect(asA.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})).rejects.toThrow()
    await expect(asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    process.env.LEARN_V2_ENABLED = 'true'

    // 2d. Unentitled user denial
    const unentitledUser = 'https://proof-of-learning.example|unentitled'
    await t.run(async (ctx) => {
      await seedOwnerBase(ctx, unentitledUser, epoch, { entitled: false })
    })
    const asUnentitled = t.withIdentity({ tokenIdentifier: unentitledUser })
    await expect(asUnentitled.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})).rejects.toThrow()
    await expect(asUnentitled.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})).rejects.toThrow()
    await expect(asUnentitled.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})).rejects.toThrow()

    // 2e. Deletion tombstone denial
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A,
        status: 'active',
        phase: 'documents',
        startedAt: NOW - 500,
        updatedAt: NOW - 500,
      })
    })
    await expect(asA.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})).rejects.toThrow()
    await expect(asA.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {})).rejects.toThrow()
    await expect(asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })).rejects.toThrow()
  })

  // ==========================================================================
  // 3. Adversarial #373 Leak Canary Test + Post-seal own cold vs. later comparison
  // ==========================================================================
  test('adversarial #373 leak canaries & post-seal own cold vs. later Proof of learning comparison', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const { ownerA } = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      const b = await seedOwnerBase(ctx, OWNER_B, epoch)

      // Plant foreign-owner sealed check with canary text
      await seedSealedInstructionalCheck(ctx, b, OWNER_B, {
        key: 'foreign-sealed',
        kind: 'calibration',
        acceptedAt: NOW - 5 * DAY,
        responseText: EXTRA_CANARIES.foreignOwnerAnswer,
      })

      // Plant sibling undelivered measurement item with unique canary prompt
      const siblingCase = await seedInstructionalCase(ctx, a, OWNER_A, {
        caseKey: 'sibling-held-out',
        usageClass: 'measurement_reserved',
        reservedAt: NOW - 20 * DAY,
      })
      const genJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER_A,
        learningVoidId: a.learningVoidId,
        type: 'item_gen',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'item-gen-canary',
      })
      await ctx.db.insert('learnMeasurementItems', {
        ...a.measurement.base,
        learningVoidId: a.learningVoidId,
        blueprintRevisionId: a.blueprintRevisionId,
        objectiveId: a.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'assessment.v1',
        assessmentContractDigest: 'assessment-digest',
        depth: 'working',
        evidenceStatus: 'available',
        familyId: a.measurement.rows.learnMeasurementFamilies,
        familyRevision: 1,
        itemKey: 'item-undelivered-canary',
        revision: 1,
        caseId: siblingCase,
        formLabel: 'D',
        reserve: true,
        prompt: EXTRA_CANARIES.undeliveredItemPrompt,
        declaredStimulus: EXTRA_CANARIES.siblingItemPrompt,
        promptDigest: 'digest-d',
        responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
        scoringSpecId: a.measurement.rows.learnMeasurementScoringSpecs,
        scoringSpecRevision: 1,
        scoringSpecDigest: 'spec-d',
        publicationValidationId: a.measurement.rows.learnMeasurementValidations,
        generatorVersion: 'generator.v1',
        generationJobId: genJobId,
        inputDigest: 'input-d',
        catalogRevision: 1,
        supportManifestDigest: 'support-d',
        status: 'published',
      })

      // Seed own sealed COLD (calibration) check — 10 days ago
      const cold = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'cold-own',
        kind: 'calibration',
        acceptedAt: NOW - 10 * DAY,
        phase: 'scored_fail',
        responseText: 'Initial cold response: I think momentum depends only on mass.',
        assisted: false,
        confidence: 4,
        serverScorePercent: 55,
      })

      // Seed own sealed LATER (independent application) check — 2 days ago
      const later = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'later-own',
        kind: 'session_application',
        acceptedAt: NOW - 2 * DAY,
        phase: 'scored_pass',
        responseText: 'Later independent response: With zero net external impulse, total m*v before equals total m*v after collision.',
        assisted: false,
        confidence: 4,
        serverScorePercent: 92,
      })

      // Seed an UNGRANTED response, a DENIED-GRANT response, and a HELD-OUT response to prove strict rejection
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'ungranted-own',
        kind: 'session_application',
        acceptedAt: NOW - 1 * DAY,
        phase: 'scored_pass',
        responseText: EXTRA_CANARIES.ungrantedAnswerText,
        withDeliveryGrant: false,
      })
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'denied-grant-own',
        kind: 'session_application',
        acceptedAt: NOW - 1 * DAY,
        phase: 'scored_pass',
        responseText: EXTRA_CANARIES.unsealedAnswerText,
        grantStatus: 'requested_denied',
      })
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'held-out-own',
        kind: 'session_application',
        acceptedAt: NOW - 1 * DAY,
        phase: 'scored_pass',
        responseText: EXTRA_CANARIES.heldOutAnswerText,
        usageClass: 'measurement_reserved',
      })

      // Seed an unseen validated instructional case so requestFreshConceptCheck is eligible
      await seedInstructionalCase(ctx, a, OWNER_A, {
        caseKey: 'unseen-fresh-case',
        usageClass: 'instructional',
      })

      // Seed mastery ladder record (independent rung, 3 passes, no teaching within 24h)
      await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'independent',
        practisingEvidenceSubmissionId: cold.submissionId,
        practisingAtUtcMs: NOW - 10 * DAY,
        independentBasis: [
          { submissionId: later.submissionId, attemptId: later.attemptId, caseId: later.caseId, acceptedAtUtcMs: NOW - 6 * DAY, scoreCommittedAtUtcMs: NOW - 6 * DAY, sequence: 1 },
          { submissionId: later.submissionId, attemptId: later.attemptId, caseId: later.caseId, acceptedAtUtcMs: NOW - 4 * DAY, scoreCommittedAtUtcMs: NOW - 4 * DAY, sequence: 2 },
          { submissionId: later.submissionId, attemptId: later.attemptId, caseId: later.caseId, acceptedAtUtcMs: NOW - 2 * DAY, scoreCommittedAtUtcMs: NOW - 2 * DAY, sequence: 3 },
        ],
        independentAttainedAtUtcMs: NOW - 2 * DAY,
        lastVerifiedResultAtUtcMs: NOW - 2 * DAY,
        lastTeachingOrHelpAtUtcMs: NOW - 3 * DAY,
      })

      // Seed knowledge & support observations and rebuild projections
      await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: cold.submissionId,
        scoringExecutionId: cold.scoringExecutionId,
        caseId: cold.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: false,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 10 * DAY,
      })
      await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: later.submissionId,
        scoringExecutionId: later.scoringExecutionId,
        caseId: later.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 2 * DAY,
      })
      await recordSupportObservationInTx(ctx, OWNER_A, {
        mappingId: a.mappingId,
        submissionId: cold.submissionId,
        scoringExecutionId: cold.scoringExecutionId,
        caseId: cold.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        passed: false,
        usedSubstantiveHelp: true,
        misconceptionTags: [ADAPTIVE_MISCONCEPTION_TAGS[0]],
        heldOutMeasurement: false,
        now: NOW - 10 * DAY,
      })
      await recordSupportObservationInTx(ctx, OWNER_A, {
        mappingId: a.mappingId,
        submissionId: later.submissionId,
        scoringExecutionId: later.scoringExecutionId,
        caseId: later.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        passed: true,
        usedSubstantiveHelp: false,
        misconceptionTags: [],
        heldOutMeasurement: false,
        now: NOW - 2 * DAY,
      })
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        now: NOW,
      })

      return { ownerA: a }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const indexRes = await asA.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {})
    const detailRes = await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })
    const supportRes = await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {})
    const prefsRes = await asA.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {
      learningVoidId: ownerA.learningVoidId,
      threadId: ownerA.voidThreadId,
    })
    const freshRes = await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
      conceptId: ownerA.conceptId,
      capabilityId: ownerA.capabilityId,
    })

    // Strict closed Zod schema validation on EVERY response
    const parsedIndex = howYoureLearningIndexResponsePayloadSchema.parse(indexRes)
    const parsedDetail = conceptProofDetailPayloadSchema.parse(detailRes)
    const parsedSupport = supportObservationsViewPayloadSchema.parse(supportRes)
    const parsedPrefs = preferencesAndControlsViewPayloadSchema.parse(prefsRes)
    const parsedFresh = freshConceptCheckResultPayloadSchema.parse(freshRes)

    // Adversarial leak canary check across ALL 5 responses!
    for (const payload of [parsedIndex, parsedDetail, parsedSupport, parsedPrefs, parsedFresh]) {
      assertZeroCanariesAndPolicyClean(payload)
    }

    // Verify Index item
    expect(parsedIndex.items).toHaveLength(1)
    expect(parsedIndex.items[0]!.ladderRung).toBe('independent')
    expect(parsedIndex.items[0]!.badges.hasOpenCheck).toBe(false)
    expect(parsedIndex.items[0]!.badges.proofUnavailableReason).toBeNull()

    // Verify post-seal cold vs. later comparison
    expect(parsedDetail.sourceLineage).toMatchObject({
      hasT0Source: true,
      sourceRemoved: false,
      t2Only: false,
    })
    expect(parsedDetail.masteryLadder.rung).toBe('independent')
    expect(parsedDetail.masteryLadder.independentPassUtcDates).toHaveLength(3)
    expect(parsedDetail.proofComparison.availability).toBe('available')
    expect(parsedDetail.proofComparison.unavailableReason).toBeNull()
    expect(parsedDetail.proofComparison.coldWork?.checkKind).toBe('calibration')
    expect(parsedDetail.proofComparison.coldWork?.responseExcerpt).toContain('Initial cold response')
    expect(parsedDetail.proofComparison.coldWork?.verdict).toBe('did_not_meet_criteria')
    expect(parsedDetail.proofComparison.laterWork?.checkKind).toBe('independent_application')
    expect(parsedDetail.proofComparison.laterWork?.responseExcerpt).toContain('Later independent response')
    expect(parsedDetail.proofComparison.laterWork?.verdict).toBe('passed')

    // Verify fresh check handoff is eligible
    expect(parsedFresh.status).toBe('eligible')
    if (parsedFresh.status === 'eligible') {
      expect(parsedFresh.handoff.objectiveId).toBe(ownerA.objectiveId)
      expect(parsedFresh.handoff.ladderRung).toBe('independent')
    }
  })

  // ==========================================================================
  // 4. Open-Check Shield (#373 INVARIANT) — withhold during open check, reveal after seal
  // ==========================================================================
  test('Open-Check Shield: immediately withholds prior cold & later excerpts during an open check and reveals them once sealed', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const { ownerA, openOpportunityId, openCaseId } = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      const cold = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'shield-cold',
        kind: 'calibration',
        acceptedAt: NOW - 8 * DAY,
        phase: 'scored_fail',
        responseText: 'Cold prior response hidden while check is open.',
      })
      const later = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'shield-later',
        kind: 'session_application',
        acceptedAt: NOW - 3 * DAY,
        phase: 'scored_pass',
        responseText: 'Later prior response hidden while check is open.',
      })
      await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'practising',
        practisingEvidenceSubmissionId: cold.submissionId,
        practisingAtUtcMs: NOW - 8 * DAY,
        lastVerifiedResultAtUtcMs: NOW - 3 * DAY,
      })

      // Seed an active OPEN check (`phase: 'test_open'`)
      const openCase = await seedInstructionalCase(ctx, a, OWNER_A, {
        caseKey: 'active-open-check-case',
      })
      const openOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...a.measurement.base,
        ...a.measurement.scope,
        evidenceStatus: 'available',
        delayedCheckId: 'active-open-check',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: openCase,
          promptDigest: 'open-digest',
          rubricVersion: 'rubric.v1',
          rubricDigest: 'rubric-digest',
          supportManifestDigest: 'support-hash',
        },
        scoringBinding: a.measurement.scoringBinding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: NOW - 5 * 60_000,
        openAt: NOW - 5 * 60_000,
        closeAt: NOW + 60 * 60_000,
        checkSequence: 0,
        originalSlot: true,
        createdAt: NOW - 5 * 60_000,
      })

      await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: cold.submissionId,
        scoringExecutionId: cold.scoringExecutionId,
        caseId: cold.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 8 * DAY,
      })
      await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: later.submissionId,
        scoringExecutionId: later.scoringExecutionId,
        caseId: later.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 3 * DAY,
      })
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        now: NOW,
      })

      return { ownerA: a, openOpportunityId: openOppId, openCaseId: openCase }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })

    // While open: MUST withhold coldWork, laterWork, verdictIntactSummary, and directional hint!
    const whileOpen = conceptProofDetailPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(whileOpen.openCheck.isOpen).toBe(true)
    expect(whileOpen.openCheck.assessmentOpportunityId).toBe(openOpportunityId)
    expect(whileOpen.openCheck.learningVoidId).toBe(ownerA.learningVoidId)
    expect(whileOpen.proofComparison.availability).toBe('unavailable')
    expect(whileOpen.proofComparison.unavailableReason).toBe('open_check')
    expect(whileOpen.proofComparison.coldWork).toBeNull()
    expect(whileOpen.proofComparison.laterWork).toBeNull()
    expect(whileOpen.proofComparison.verdictIntactSummary).toBeNull()
    expect(whileOpen.knowledgeEstimate.withheldByOpenCheck).toBe(true)
    expect(whileOpen.knowledgeEstimate.direction).toBe('none')
    expect(JSON.stringify(whileOpen)).not.toContain('Cold prior response hidden')
    expect(JSON.stringify(whileOpen)).not.toContain('Later prior response hidden')

    // Index badge also reflects open check
    const indexWhileOpen = howYoureLearningIndexResponsePayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getHowYoureLearningIndex, {}),
    )
    expect(indexWhileOpen.items[0]!.badges.hasOpenCheck).toBe(true)
    expect(indexWhileOpen.items[0]!.badges.proofUnavailableReason).toBe('open_check')

    // requestFreshConceptCheck rejects while open check exists
    const freshWhileOpen = freshConceptCheckResultPayloadSchema.parse(
      await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(freshWhileOpen.status).toBe('unavailable')
    if (freshWhileOpen.status === 'unavailable') {
      expect(freshWhileOpen.reasonCode).toBe('open_check_exists')
      expect(freshWhileOpen.openCheck?.isOpen).toBe(true)
    }

    // Now SEAL the open check -> excerpts become visible immediately!
    await t.run(async (ctx) => {
      const exposureId = await ctx.db.insert('learnAssessmentExposures', {
        ...ownerA.measurement.base,
        caseId: openCaseId,
        learningVoidId: ownerA.learningVoidId,
        blueprintRevisionId: ownerA.blueprintRevisionId,
        objectiveId: ownerA.objectiveId,
        studySessionId: ownerA.measurement.studySessionId,
        assessmentOpportunityId: openOpportunityId,
        purpose: 'retained_check',
        status: 'acknowledged',
        projectionDigest: 'proj-open-sealed',
        deliveryReceiptHash: 'rcpt-open-sealed',
        serverTime: NOW - 4 * 60_000,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
        createdAt: NOW - 4 * 60_000,
      })
      const payload = { kind: 'text' as const, text: 'Newly sealed check answer.' }
      const payloadDigest = await privacyDigest(payload)
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...ownerA.measurement.base,
        learningVoidId: ownerA.learningVoidId,
        idempotencyKeyHash: 'idem-open-sealed',
        requestDigest: 'req-open-sealed',
        commandVersion: 'accept.v1',
        result: { kind: 'rejected', reasonCode: 'prep' },
        expiresAt: NOW + 90 * DAY,
        createdAt: NOW,
      })
      const subId = await ctx.db.insert('learnResponses', {
        ...ownerA.measurement.base,
        ...ownerA.measurement.scope,
        evidenceStatus: 'available',
        acceptedAt: NOW,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot: ownerA.measurement.assistanceSnapshot,
        validitySnapshot: ownerA.measurement.validitySnapshot,
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId,
        assessmentOpportunityId: openOpportunityId,
        assessmentPins: {
          kind: 'session_application',
          caseId: openCaseId,
          promptDigest: 'open-digest',
          rubricVersion: 'rubric.v1',
          rubricDigest: 'rubric-digest',
          supportManifestDigest: 'support-hash',
        },
        scoringBinding: ownerA.measurement.scoringBinding,
        deliveryGrantId: exposureId,
        baselineEpoch: 'fixture-epoch',
        flow: 'v2_today',
        createdAt: NOW,
      })
      await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId: subId, acceptedAt: NOW }, expiresAt: undefined })
      await ctx.db.patch(openOpportunityId, {
        phase: 'scored_pass',
        deliveryGrantId: exposureId,
        submissionId: subId,
      })
      await ctx.db.insert('learnResponseBodies', {
        ...ownerA.measurement.base,
        learningVoidId: ownerA.learningVoidId,
        submissionId: subId,
        payload,
        payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
        payloadDigest,
        createdAt: NOW,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...ownerA.measurement.base,
        evidenceStatus: 'available',
        submissionId: subId,
        learningVoidId: ownerA.learningVoidId,
        aggregate: { learningVoidId: ownerA.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: ownerA.measurement.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash',
        },
        createdAt: NOW,
      })
    })

    const afterSeal = conceptProofDetailPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(afterSeal.openCheck.isOpen).toBe(false)
    expect(afterSeal.proofComparison.availability).toBe('available')
    expect(afterSeal.proofComparison.coldWork?.responseExcerpt).toContain('Cold prior response')
    expect(afterSeal.proofComparison.laterWork?.responseExcerpt).toContain('Newly sealed check answer')
  })

  // ==========================================================================
  // 5. All remaining 7 honest unavailable states (total 8 with open_check above)
  // ==========================================================================
  test('honest unavailable state: body_purged_verdict_intact keeps sealed verdict & date intact after raw body purge', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const ownerA = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      const cold = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'purged-cold',
        kind: 'calibration',
        acceptedAt: NOW - 9 * DAY,
        phase: 'scored_fail',
        responseText: EXTRA_CANARIES.purgedAnswerText,
        purgeBody: true,
      })
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'purged-later',
        kind: 'session_application',
        acceptedAt: NOW - 2 * DAY,
        phase: 'scored_pass',
        responseText: EXTRA_CANARIES.purgedAnswerText,
        purgeBody: true,
      })
      await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'practising',
        practisingEvidenceSubmissionId: cold.submissionId,
        practisingAtUtcMs: NOW - 9 * DAY,
        lastVerifiedResultAtUtcMs: NOW - 2 * DAY,
      })
      return a
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const detail = conceptProofDetailPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )

    assertZeroCanariesAndPolicyClean(detail)
    expect(detail.proofComparison.availability).toBe('unavailable')
    expect(detail.proofComparison.unavailableReason).toBe('body_purged_verdict_intact')
    expect(detail.proofComparison.verdictIntactSummary).not.toBeNull()
    expect(detail.proofComparison.verdictIntactSummary?.coldVerdict).toBe('did_not_meet_criteria')
    expect(detail.proofComparison.verdictIntactSummary?.laterVerdict).toBe('passed')
    expect(detail.proofComparison.verdictIntactSummary?.laterUtcDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(detail.proofComparison.coldWork?.bodyStatus).toBe('purged')
    expect(detail.proofComparison.coldWork?.responseExcerpt).toBeNull()
    expect(detail.proofComparison.laterWork?.bodyStatus).toBe('purged')
    expect(detail.proofComparison.laterWork?.responseExcerpt).toBeNull()
  })

  test('honest unavailable states: open_dispute, source_removed, no_t0_source, sparse_unpaired, stale, model_paused', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    // 5a. sparse_unpaired (only 1 sealed check)
    const sparseOwner = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'sparse-only-cold',
        kind: 'calibration',
        acceptedAt: NOW - 5 * DAY,
        phase: 'scored_fail',
        responseText: 'Only one cold attempt so far.',
      })
      return a
    })
    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const sparseDetail = conceptProofDetailPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: sparseOwner.conceptId,
        capabilityId: sparseOwner.capabilityId,
      }),
    )
    expect(sparseDetail.proofComparison.availability).toBe('unavailable')
    expect(sparseDetail.proofComparison.unavailableReason).toBe('sparse_unpaired')
    expect(sparseDetail.proofComparison.coldWork?.responseExcerpt).toContain('Only one cold attempt')
    expect(sparseDetail.proofComparison.laterWork).toBeNull()

    // 5b. stale (latest check >= 30 days old)
    const tStale = convexTest(schema, modules)
    const staleOwner = await tStale.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'stale-cold',
        kind: 'calibration',
        acceptedAt: NOW - 45 * DAY,
        phase: 'scored_fail',
        responseText: 'Stale cold attempt.',
      })
      const later = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'stale-later',
        kind: 'session_application',
        acceptedAt: NOW - 35 * DAY,
        phase: 'scored_pass',
        responseText: 'Stale later attempt.',
      })
      await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'practising',
        lastVerifiedResultAtUtcMs: NOW - 35 * DAY,
      })
      const obsRes = await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: later.submissionId,
        scoringExecutionId: later.scoringExecutionId,
        caseId: later.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 35 * DAY,
      })
      void obsRes
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        now: NOW,
      })
      return a
    })
    const staleDetail = conceptProofDetailPayloadSchema.parse(
      await tStale.withIdentity({ tokenIdentifier: OWNER_A }).query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: staleOwner.conceptId,
        capabilityId: staleOwner.capabilityId,
      }),
    )
    expect(staleDetail.proofComparison.availability).toBe('unavailable')
    expect(staleDetail.proofComparison.unavailableReason).toBe('stale')
    expect(staleDetail.knowledgeEstimate.freshnessBucket).toBe('over_30_days')

    // 5c. open_dispute (withholds knowledge layer cleanly)
    const tDispute = convexTest(schema, modules)
    const disputeOwner = await tDispute.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'disp-cold',
        kind: 'calibration',
        acceptedAt: NOW - 7 * DAY,
        phase: 'scored_fail',
        responseText: 'Disputed cold attempt.',
      })
      const later = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'disp-later',
        kind: 'session_application',
        acceptedAt: NOW - 2 * DAY,
        phase: 'scored_pass',
        responseText: 'Disputed later attempt.',
      })
      await recordKnowledgeObservationInTx(ctx, OWNER_A, {
        signalKind: 'canonical_scored_assessment',
        mappingId: a.mappingId,
        submissionId: later.submissionId,
        scoringExecutionId: later.scoringExecutionId,
        caseId: later.caseId,
        learningVoidId: a.learningVoidId,
        componentKey: 'comp-1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 2 * DAY,
      })
      await openEvidenceDisputeInTx(ctx, OWNER_A, {
        disputeKind: 'result',
        disputeLayer: 'knowledge',
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        disputedSubmissionId: later.submissionId,
        expectedStateRevision: 1,
        idempotencyKey: 'disp-open-1',
        now: NOW - 1 * DAY,
      })
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        now: NOW,
      })
      return a
    })
    const disputeDetail = conceptProofDetailPayloadSchema.parse(
      await tDispute.withIdentity({ tokenIdentifier: OWNER_A }).query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: disputeOwner.conceptId,
        capabilityId: disputeOwner.capabilityId,
      }),
    )
    expect(disputeDetail.proofComparison.availability).toBe('unavailable')
    expect(disputeDetail.proofComparison.unavailableReason).toBe('open_dispute')
    expect(disputeDetail.knowledgeEstimate.withheldByOpenDispute).toBe(true)
    expect(disputeDetail.knowledgeEstimate.direction).toBe('none')
    expect(disputeDetail.openDisputes).toHaveLength(1)

    // 5d. model_paused (personalization disabled)
    const tPaused = convexTest(schema, modules)
    const pausedOwner = await tPaused.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'paused-cold',
        kind: 'calibration',
        acceptedAt: NOW - 6 * DAY,
        phase: 'scored_fail',
        responseText: 'Paused cold.',
      })
      await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
        key: 'paused-later',
        kind: 'session_application',
        acceptedAt: NOW - 2 * DAY,
        phase: 'scored_pass',
        responseText: 'Paused later.',
      })
      await setPersonalizationEnabledInTx(ctx, OWNER_A, {
        enabled: false,
        expectedStateRevision: 0,
        idempotencyKey: 'pause-model-1',
        now: NOW - 1 * DAY,
      })
      return a
    })
    const pausedDetail = conceptProofDetailPayloadSchema.parse(
      await tPaused.withIdentity({ tokenIdentifier: OWNER_A }).query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: pausedOwner.conceptId,
        capabilityId: pausedOwner.capabilityId,
      }),
    )
    expect(pausedDetail.proofComparison.availability).toBe('unavailable')
    expect(pausedDetail.proofComparison.unavailableReason).toBe('model_paused')
    expect(pausedDetail.knowledgeEstimate.withheldByModelPaused).toBe(true)

    // 5e. source_removed (T0 source tombstoned / removed)
    const tRemoved = convexTest(schema, modules)
    const removedOwner = await tRemoved.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      await ctx.db.patch(a.measurement.sourceIdentityId, {
        tombstonedAt: NOW - 1 * DAY,
      })
      return a
    })
    const removedDetail = conceptProofDetailPayloadSchema.parse(
      await tRemoved.withIdentity({ tokenIdentifier: OWNER_A }).query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: removedOwner.conceptId,
        capabilityId: removedOwner.capabilityId,
      }),
    )
    expect(removedDetail.sourceLineage.sourceRemoved).toBe(true)
    expect(removedDetail.proofComparison.availability).toBe('unavailable')
    expect(removedDetail.proofComparison.unavailableReason).toBe('source_removed')

    // 5f. no_t0_source (T2-only / no verified T0 source)
    const tNoT0 = convexTest(schema, modules)
    const noT0Owner = await tNoT0.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch, { withT0SourceLink: false })
      await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'unseen',
        evidenceAvailability: 'evidence_unavailable',
      })
      return a
    })
    const noT0Detail = conceptProofDetailPayloadSchema.parse(
      await tNoT0.withIdentity({ tokenIdentifier: OWNER_A }).query(api.learnV2HowYoureLearning.getConceptProofDetail, {
        conceptId: noT0Owner.conceptId,
        capabilityId: noT0Owner.capabilityId,
      }),
    )
    expect(noT0Detail.sourceLineage.hasT0Source).toBe(false)
    expect(noT0Detail.sourceLineage.t2Only).toBe(true)
    expect(noT0Detail.proofComparison.availability).toBe('unavailable')
    expect(noT0Detail.proofComparison.unavailableReason).toBe('no_t0_source')
  })

  // ==========================================================================
  // 6. Support Observations View (qualitative only, canonical tags, layer isolation)
  // ==========================================================================
  test('Support Observations View emits qualitative signals, canonical misconception tags, confidence calibration, and enforces layer-isolated dispute & pause withholding', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const ownerA = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)

      // Record 5 assisted fails (high help dependence + error pattern + recurring canonical misconception)
      // plus 3 unassisted fails with confidence=5 (overconfident calibration; E9 only pairs unassisted checks)
      // Total 8 observations (matches maxSupportObservations=8, help rate (1+5)/(2+8)=0.60 -> actionable!)
      for (let i = 0; i < 8; i++) {
        const assisted = i < 5
        const sub = await seedSealedInstructionalCheck(ctx, a, OWNER_A, {
          key: `sup-check-${i}`,
          kind: 'session_application',
          acceptedAt: NOW - (9 - i) * DAY,
          phase: 'scored_fail',
          responseText: `Support attempt ${i}`,
          assisted,
          confidence: 5,
          misconceptionTags: [ADAPTIVE_MISCONCEPTION_TAGS[1]],
        })
        await recordSupportObservationInTx(ctx, OWNER_A, {
          mappingId: a.mappingId,
          submissionId: sub.submissionId,
          scoringExecutionId: sub.scoringExecutionId,
          caseId: sub.caseId,
          learningVoidId: a.learningVoidId,
          componentKey: 'comp-1',
          passed: false,
          usedSubstantiveHelp: assisted,
          confidenceRating: 5,
          misconceptionTags: [ADAPTIVE_MISCONCEPTION_TAGS[1]],
          heldOutMeasurement: false,
          now: NOW - (9 - i) * DAY,
        })
      }
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: a.conceptId,
        capabilityId: a.capabilityId,
        now: NOW,
      })
      return a
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const supportRes = supportObservationsViewPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {}),
    )
    assertZeroCanariesAndPolicyClean(supportRes)
    expect(supportRes.availability).toBe('ready')
    expect(supportRes.items).toHaveLength(1)
    const item = supportRes.items[0]!
    expect(item.helpDependence).toBe('elevated')
    expect(item.errorPatternSignal).toBe('elevated')
    expect(item.recurringMisconceptionTags).toEqual([ADAPTIVE_MISCONCEPTION_TAGS[1]])
    expect(item.confidenceCalibration).toBe('tends_higher')

    // Opening a dispute on KNOWLEDGE alone must NOT withhold Support observations
    await t.run(async (ctx) => {
      await openEvidenceDisputeInTx(ctx, OWNER_A, {
        disputeKind: 'concept_target',
        disputeLayer: 'knowledge',
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
        expectedStateRevision: 1,
        idempotencyKey: 'knowledge-only-disp',
        now: NOW,
      })
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.run(async (ctx) => {
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
        now: NOW,
      })
    })
    const afterKnowledgeDispute = supportObservationsViewPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {}),
    )
    expect(afterKnowledgeDispute.items[0]!.availability).toBe('ready')
    expect(afterKnowledgeDispute.items[0]!.helpDependence).toBe('elevated')

    // Opening a dispute on SUPPORT withholds Support observations cleanly
    await t.run(async (ctx) => {
      const st = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', OWNER_A)).first())!
      await openEvidenceDisputeInTx(ctx, OWNER_A, {
        disputeKind: 'support',
        disputeLayer: 'support',
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
        expectedStateRevision: st.stateRevision,
        idempotencyKey: 'support-disp',
        now: NOW,
      })
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.run(async (ctx) => {
      await rebuildLearnerModelProjectionInTx(ctx, OWNER_A, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
        now: NOW,
      })
    })
    const afterSupportDispute = supportObservationsViewPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {}),
    )
    expect(afterSupportDispute.items[0]!.unavailableReason).toBe('open_dispute')
    expect(afterSupportDispute.items[0]!.helpDependence).toBe('withheld')
    expect(afterSupportDispute.items[0]!.recurringMisconceptionTags).toEqual([])
    expect(afterSupportDispute.items[0]!.confidenceCalibration).toBe('withheld')

    // Pausing personalization marks top-level support view as model_paused
    await t.run(async (ctx) => {
      const st = (await ctx.db.query('learnLearnerModelState').withIndex('by_userId', q => q.eq('userId', OWNER_A)).first())!
      await setPersonalizationEnabledInTx(ctx, OWNER_A, {
        enabled: false,
        expectedStateRevision: st.stateRevision,
        idempotencyKey: 'support-pause',
        now: NOW,
      })
    })
    const afterPause = supportObservationsViewPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getSupportObservationsView, {}),
    )
    expect(afterPause.modelEnabled).toBe(false)
    expect(afterPause.unavailableReason).toBe('model_paused')
    expect(afterPause.items).toHaveLength(1)
    expect(afterPause.items[0]!.availability).toBe('unavailable')
    expect(afterPause.items[0]!.unavailableReason).toBe('model_paused')
    expect(afterPause.items[0]!.helpDependence).toBe('withheld')
    expect(afterPause.items[0]!.errorPatternSignal).toBe('withheld')
    expect(afterPause.items[0]!.confidenceCalibration).toBe('withheld')
    expect(afterPause.items[0]!.recurringMisconceptionTags).toEqual([])
    expect(afterPause.items[0]!.observationCount).toBe(0)
  })

  // ==========================================================================
  // 7. Preferences & Controls View (4 keys, thread overrides, epochs, disputes, mappings)
  // ==========================================================================
  test('Preferences & Controls View projects all 4 preference keys, active thread overrides, epochs, open disputes, and concept mapping summaries', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const ownerA = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)

      // Set owner preferences for pace & example_interests
      await setExplicitPreferenceInTx(ctx, OWNER_A, {
        key: 'pace',
        paceValue: 'shorter_steps',
        expectedRevision: 0,
        idempotencyKey: 'pref-pace-1',
        now: NOW - 2 * DAY,
      })
      await setExplicitPreferenceInTx(ctx, OWNER_A, {
        key: 'example_interests',
        exampleInterests: ['orbital mechanics', 'robotics'],
        expectedRevision: 0,
        idempotencyKey: 'pref-interests-1',
        now: NOW - 2 * DAY,
      })

      // Add a thread-level override on `representation`
      await ctx.db.insert('learningThreadPreferences', {
        userId: OWNER_A,
        threadId: a.voidThreadId,
        key: 'representation',
        state: 'active',
        value: 'worked_examples_first',
        revision: 1,
        createdAt: NOW - 1 * DAY,
        updatedAt: NOW - 1 * DAY,
      })

      // Create a second concept with a suggested (unapproved) mapping so counts reflect both
      const second = await createOrUpdateConceptInTx(ctx, OWNER_A, {
        mode: 'create',
        label: 'Impulse-momentum theorem',
        canonicalDefinition: 'Impulse equals change in momentum.',
        learningVoidId: a.learningVoidId,
        initialCapability: {
          operation: 'Relate force-time area to momentum change',
          coverageSummary: 'Integrate variable force over contact interval.',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          criterionKeys: ['boundary'],
        },
        now: NOW - 3 * DAY,
      })
      const secondConceptDoc = (await ctx.db.get(second.conceptId))!
      const secondCapDoc = (await ctx.db.get(second.capabilityId!))!
      await proposeConceptMappingInTx(ctx, OWNER_A, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${a.objectiveId}:alt`,
        subjectRevision: 1,
        subjectDigest: DIGEST_B,
        learningVoidId: a.learningVoidId,
        blueprintRevisionId: a.blueprintRevisionId,
        objectiveId: a.objectiveId,
        conceptId: second.conceptId,
        capabilityId: second.capabilityId!,
        relation: 'narrower',
        coveredCriterionKeys: ['boundary'],
        modelSuggestion: {
          modelVersion: 'model.v1',
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          inputDigest: DIGEST_B,
          definitionDigest: secondConceptDoc.definitionDigest,
          demandDigest: secondCapDoc.demandDigest,
          confidence: 0.78,
        },
        idempotencyKey: 'map-second',
        now: NOW - 3 * DAY,
      })

      return a
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const prefs = preferencesAndControlsViewPayloadSchema.parse(
      await asA.query(api.learnV2HowYoureLearning.getPreferencesAndControlsView, {
        learningVoidId: ownerA.learningVoidId,
        threadId: ownerA.voidThreadId,
      }),
    )
    assertZeroCanariesAndPolicyClean(prefs)

    expect(prefs.modelControlState.enabled).toBe(true)
    expect(prefs.modelControlState.stateRevision).toBeGreaterThanOrEqual(2)
    expect(prefs.preferences).toHaveLength(4)

    const byKey = new Map(prefs.preferences.map(entry => [entry.key, entry]))
    expect(byKey.get('pace')?.ownerState).toBe('active')
    expect(byKey.get('pace')?.paceValue).toBe('shorter_steps')
    expect(byKey.get('pace')?.effectiveSource).toBe('owner_profile')
    expect(byKey.get('pace')?.canDisable).toBe(true)
    expect(byKey.get('pace')?.canClear).toBe(true)

    expect(byKey.get('example_interests')?.exampleInterests).toEqual(['orbital mechanics', 'robotics'])

    expect(byKey.get('representation')?.effectiveSource).toBe('thread_override')
    expect(byKey.get('representation')?.threadOverrideState).toBe('active')
    expect(byKey.get('representation')?.threadOverrideValue).toBe('worked_examples_first')

    expect(byKey.get('practice_style')?.ownerState).toBe('unset')
    expect(byKey.get('practice_style')?.effectiveSource).toBe('none')

    expect(prefs.conceptMappings.approvedCount).toBe(1)
    expect(prefs.conceptMappings.suggestedCount).toBe(1)
    expect(prefs.conceptMappings.items).toHaveLength(2)
  })

  // ==========================================================================
  // 8. requestFreshConceptCheck: 24h gap, unseen inventory, Phase C & ladder immutability
  // ==========================================================================
  test('requestFreshConceptCheck enforces 24h post-teaching gap, unseen instructional inventory, T0/mapping guards, and never mutates ladder or Phase C assignments', async () => {
    enableAllPhaseEFlags()
    const t = convexTest(schema, modules)

    const { ownerA, ladderId } = await t.run(async (ctx) => {
      const a = await seedOwnerBase(ctx, OWNER_A, epoch)
      // Seed ladder with teaching/help 10 hours ago -> 14 hours still remaining before 24h gap!
      const lid = await seedLadderRecord(ctx, a, OWNER_A, {
        rung: 'practising',
        lastTeachingOrHelpAtUtcMs: NOW - 10 * HOUR,
      })
      return { ownerA: a, ladderId: lid }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })

    // Snapshot ladder & Phase C assignment before mutation calls
    const beforeSnapshot = await t.run(async (ctx) => ({
      ladder: await ctx.db.get(ladderId),
      assignment: await ctx.db.get(ownerA.measurement.rows.learnMeasurementAssignments),
      decisionsCount: (await ctx.db
        .query('learnMasteryLadderDecisions')
        .withIndex('by_userId_and_ladderRecordId_and_sequence', q =>
          q.eq('userId', OWNER_A).eq('ladderRecordId', ladderId),
        )
        .take(10)).length,
    }))

    // 8a. Within 24h gap -> teaching_gap_not_met with exact earliestEligibleAtUtcMs
    const gapRes = freshConceptCheckResultPayloadSchema.parse(
      await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(gapRes.status).toBe('unavailable')
    if (gapRes.status === 'unavailable') {
      expect(gapRes.reasonCode).toBe('teaching_gap_not_met')
      expect(gapRes.earliestEligibleAtUtcMs).toBe(
        NOW - 10 * HOUR + LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs,
      )
      expect(gapRes.earliestEligibleUtcDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }

    // 8b. Advance past 24h gap, but NO unseen instructional case exists (only measurement_reserved cases exist!)
    vi.setSystemTime(NOW + 20 * HOUR)
    const noInventoryRes = freshConceptCheckResultPayloadSchema.parse(
      await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(noInventoryRes.status).toBe('unavailable')
    if (noInventoryRes.status === 'unavailable') {
      expect(noInventoryRes.reasonCode).toBe('no_unseen_inventory')
    }

    // 8c. Add an unseen validated instructional case -> now eligible!
    await t.run(async (ctx) => {
      await seedInstructionalCase(ctx, ownerA, OWNER_A, {
        caseKey: 'fresh-eligible-instructional-case',
        usageClass: 'instructional',
      })
    })
    const eligibleRes = freshConceptCheckResultPayloadSchema.parse(
      await asA.mutation(api.learnV2HowYoureLearning.requestFreshConceptCheck, {
        conceptId: ownerA.conceptId,
        capabilityId: ownerA.capabilityId,
      }),
    )
    expect(eligibleRes.status).toBe('eligible')
    if (eligibleRes.status === 'eligible') {
      expect(eligibleRes.handoff.learningVoidId).toBe(ownerA.learningVoidId)
      expect(eligibleRes.handoff.objectiveId).toBe(ownerA.objectiveId)
      expect(eligibleRes.handoff.nextCheckKind).toBe('independent_application')
    }

    // Verify ladder record, ladder decisions, and Phase C measurement assignment were NEVER mutated!
    const afterSnapshot = await t.run(async (ctx) => ({
      ladder: await ctx.db.get(ladderId),
      assignment: await ctx.db.get(ownerA.measurement.rows.learnMeasurementAssignments),
      decisionsCount: (await ctx.db
        .query('learnMasteryLadderDecisions')
        .withIndex('by_userId_and_ladderRecordId_and_sequence', q =>
          q.eq('userId', OWNER_A).eq('ladderRecordId', ladderId),
        )
        .take(10)).length,
    }))
    expect(afterSnapshot).toEqual(beforeSnapshot)

    // 8d. Unapproved mapping -> capability_not_approved
    const tUnapproved = convexTest(schema, modules)
    const unapprovedOwner = await tUnapproved.run(async (ctx) => {
      return await seedOwnerBase(ctx, OWNER_A, epoch, { approveMapping: false })
    })
    const unapprovedRes = freshConceptCheckResultPayloadSchema.parse(
      await tUnapproved.withIdentity({ tokenIdentifier: OWNER_A }).mutation(
        api.learnV2HowYoureLearning.requestFreshConceptCheck,
        {
          conceptId: unapprovedOwner.conceptId,
          capabilityId: unapprovedOwner.capabilityId,
        },
      ),
    )
    expect(unapprovedRes.status).toBe('unavailable')
    if (unapprovedRes.status === 'unavailable') {
      expect(unapprovedRes.reasonCode).toBe('capability_not_approved')
    }
  })

  // ==========================================================================
  // 9. Runtime disclosure guard unit tests (#373)
  // ==========================================================================
  test('assertProofOfLearningDisclosureSafe & sanitizeProofOfLearningText reject forbidden keys, numeric percentages, learning styles, digests, owner IDs, and mastered rung', () => {
    expect(PROOF_OF_LEARNING_DISCLOSURE_READS).toHaveLength(5)
    const looseObject = z.record(z.string(), z.unknown())

    expect(() =>
      assertProofOfLearningDisclosureSafe(
        { version: LEARN_V2_PROOF_OF_LEARNING_VERSION, referenceSolution: 'secret' },
        looseObject,
      ),
    ).toThrow(/forbidden field/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe({ posteriorMean: 0.78 }, looseObject),
    ).toThrow(/forbidden field/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe({ note: 'You scored 84% on this check' }, looseObject),
    ).toThrow(/percentage/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe({ note: 'You are a visual learner' }, looseObject),
    ).toThrow(/learning-style/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe({ note: `digest sha256:${'f'.repeat(64)}` }, looseObject),
    ).toThrow(/digest/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe(
        { note: `owner ${OWNER_A}` },
        looseObject,
        { forbiddenOwnerIds: [OWNER_A] },
      ),
    ).toThrow(/owner identifier/i)

    expect(() =>
      assertProofOfLearningDisclosureSafe({ ladderRung: 'mastered' }, looseObject),
    ).toThrow(/mastered/i)

    expect(sanitizeProofOfLearningText('  Line 1\u0000\n  Line 2  ', 50)).toBe('Line 1 Line 2')
    expect(sanitizeProofOfLearningText('   ', 50)).toBeNull()
  })
})
