/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse, ScoringGenerateResponse } from '../server/utils/ai-gateway'
import {
  LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY,
  LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY,
  LEARN_MODEL_ROUTING_VERSION,
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
} from '../shared/learn-model-routing'
import { sealOpenWeightR5ScorerConfiguration } from '../server/utils/learn-open-weight-scorer'
import { LEARN_V2_ASSESSMENT_V2_VERSION, LEARN_PHASE_E_POLICY_VERSIONS } from '../shared/learn-phase-e-capabilities'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../shared/learn-rich-content'
import {
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import {
  OPAQUE_V2_CRITERION_ID_RE,
  deriveOpaqueAssessmentCriterionId,
  sha256LearnDigest,
} from '../shared/learn-v2-learner-brief'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import type { LearnTeachingSurfaceRole } from '../shared/learn-v2-formative'
import { LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '../shared/learn-v2-formative'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_VALIDITY_POLICY_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import {
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION, type StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import { buildSessionGenerationQueueBinding } from './lib/learnV2CalibrationWorkload'
import { readBriefPrerequisiteSummaryForOwner } from './lib/learnV2LearnerBrief'
import { bindSessionApplication } from './lib/learnV2SessionApplication'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { openIndependentApplicationForOwner } from './lib/learnV2ApplicationAuthority'
import { readSessionPrerequisiteReadiness } from './lib/learnV2PrerequisiteReadiness'
import { createVersionedTeachingTxGuard } from './lib/learnV2TeachingSlice5Guards'
import { getMasteryLadderStateForScope } from './lib/learnV2MasteryLadder'

// Deliberately NO mock on ./lib/learnV2MeasurementScorerInventory:
// all tests execute against the real production empty baseline inventory.
const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|r5-v2-rubric-owner',
  name: 'R5 V2 Rubric Owner',
  email: 'r5-v2-rubric@example.com',
}

const BASE_NOW = Date.UTC(2026, 11, 10, 15, 0, 0)
const HOUR_MS = 3_600_000

const control = vi.hoisted(() => ({
  hasPhaseE: false,
  measurement: true,
  epochs: new Map<string, LearnTeachingEpoch>(),
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse | ScoringGenerateResponse>>(),
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: true }))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      return [...control.epochs.values()]
    },
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) =>
      control.epochs.get(`${epochId}:${digest}`) ?? null,
    LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: true, phaseDCanvasAdmission: false },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get enrollment() { return control.measurement },
      get responses() { return control.measurement },
      get scoring() { return control.measurement },
      get delivery() { return control.measurement },
    },
  }
})

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return control.hasPhaseE
    },
    LEARN_PHASE_E_CAPABILITIES: {
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get masteryLadder() {
        return control.hasPhaseE
      },
    },
  }
})

vi.mock('../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (params: GenerateParams) => control.generateCompletionMock(params),
  }
})

const CONTRACT_V2: LearnV2AssessmentContractV2 = {
  version: LEARN_V2_ASSESSMENT_V2_VERSION,
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Compute coupled velocity and state the isolated boundary condition.',
  passingScorePercent: 80,
  criteria: [
    { key: 'system-boundary', description: 'Identifies zero external net force across the system boundary.', weightPercent: 10 },
    { key: 'equation-setup', description: 'Sets up conservation of linear momentum accurately.', weightPercent: 40 },
    { key: 'numeric-result', description: 'Computes the exact coupled velocity.', weightPercent: 50 },
  ],
  essentialCriterionKeys: ['system-boundary', 'equation-setup'],
}

const CONTRACT_V1 = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain momentum conservation in an isolated collision.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

function buildApprovedPhaseEEpoch(epochId: string) {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm: 'treatment',
    supportedContracts: ['learn-v2.teaching.v1'],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'learn-v2.prerequisite-readiness.v1',
      calibration: 'learn-v2.calibration-workload.v1',
      learnerBrief: 'learn-v2.learner-brief.v1',
      practiceExposure: 'learn-v2.practice-exposure.v1',
      candidateCoverage: 'learn-v2.candidate-coverage.v1',
      generator: 'learn-v2.session-content-generator.v2',
      verifier: 'learn-v2.session-content-verifier.v2',
      content: 'learn-v2.session-content.v2',
      sourceLineage: 'learn-v2.source-lineage.v1',
      help: 'learn-v2.help-admission.v1',
      scheduling: 'learn-v2.scheduler.v2',
      reflow: 'learn-v2.reflow.v1',
      replacement: 'learn-v2.revision-replacement.v1',
      transition: 'learn-v2.mastery-transition.v2',
      scorer: 'learn-v2.mastery-scorer.v1',
      renderer: 'learn-v2.session-renderer.v2',
    },
    phaseEPolicies: {
      conceptMapping: LEARN_PHASE_E_POLICY_VERSIONS.conceptMapping,
      reviewClock: LEARN_PHASE_E_POLICY_VERSIONS.reviewClock,
      assessment: LEARN_PHASE_E_POLICY_VERSIONS.assessment,
      masteryLadderThreshold: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderThreshold,
      masteryLadderTransition: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderTransition,
      learnerModel: LEARN_PHASE_E_POLICY_VERSIONS.learnerModel,
      knowledgeEstimate: LEARN_PHASE_E_POLICY_VERSIONS.knowledgeEstimate,
      supportEstimate: LEARN_PHASE_E_POLICY_VERSIONS.supportEstimate,
      explicitPreferences: LEARN_PHASE_E_POLICY_VERSIONS.explicitPreferences,
      learnerBriefModelContext: LEARN_PHASE_E_POLICY_VERSIONS.learnerBriefModelContext,
    },
    measurementProtocol: null,
  }
  const digest = computeLearnTeachingEpochDigest(snapshot)
  const epoch = learnTeachingEpochSchema.parse({ ...snapshot, digest })
  const ref: StoredLearnTeachingExecutionRef = {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
  return { epoch, ref }
}

const PHASE_E_EPOCH = buildApprovedPhaseEEpoch('r5-v2-rubric-phase-e.v1')

function makeScoringResponse(
  id: string,
  model: string,
  criterionResults: Array<{ key: string, awarded: boolean }>,
  misconceptionTags: string[] = [],
): ScoringGenerateResponse {
  return {
    id,
    model,
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: JSON.stringify({ criterionResults, misconceptionTags }),
      },
    }],
    usage: { prompt_tokens: 140, completion_tokens: 35, total_tokens: 175 },
    scoringProvenance: {
      version: 'learn-v2.scoring-provenance.v1',
      metadataValid: true,
      requestedModel: model,
      selectedModel: model,
      servingProvider: 'DeepInfra',
      upstreamRequestId: `up-${id}`,
      endpoint: null,
      revision: null,
      fingerprint: `fp-${id}`,
      strategy: 'direct',
      attemptCount: 1,
      attempts: null,
      pipelineTypes: [],
      finishReason: 'stop',
      nativeFinishReason: 'stop',
      refused: false,
      errored: false,
      usage: {
        inputTokens: 140,
        outputTokens: 35,
        costMicroUsd: 12,
      },
    },
  }
}

function makeMarkdownBody(markdown: string, claimOrders: number[]): LearnRichContentBody {
  return {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source: markdown, claimOrders }],
  }
}

function buildSurface(spec: {
  role: LearnTeachingSurfaceRole
  targetObjectiveAlias: string
  caseAlias: string | null
  claimOrders: number[]
  body: LearnRichContentBody
  comparisonGuide?: LearnV2ComparisonGuideMetadata | null
  fadedPractice?: LearnV2FadedPracticeMetadata | null
}) {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[spec.role]
  const comparisonGuide = spec.comparisonGuide ?? null
  const fadedPractice = spec.fadedPractice ?? null
  const canonicalText = canonicalLearnV2SurfaceText(spec.body, comparisonGuide)
  return {
    surfaceId: `surface_${spec.role}`,
    role: spec.role,
    path: descriptor.path,
    targetObjectiveId: spec.targetObjectiveAlias,
    evidenceGroup: descriptor.evidenceGroup,
    caseRole: descriptor.caseRole,
    caseAlias: spec.caseAlias,
    releaseBoundary: descriptor.releaseBoundary,
    provenanceTier: 'T0_accepted_evidence' as const,
    provenanceLabel: 'source_checked' as const,
    t1Attribution: null,
    body: spec.body,
    canonicalText,
    canonicalTextDigest: sha256LearnDigest(canonicalText),
    ranges: [{
      startCodeUnit: 0,
      endCodeUnit: canonicalText.length,
      kind: 'assertion' as const,
      claimOrders: [...spec.claimOrders],
    }],
    claimOrders: [...spec.claimOrders],
    comparisonGuide,
    fadedPractice,
  }
}

function makePhaseDCandidate(opts: {
  primaryObjectiveAlias: string
  purpose?: 'first_lesson' | 'remediation' | 'review'
  echo?: string
  guideEcho?: string
  claimEcho?: string
  retrieval?: { objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } }
  primarySourceAlias: string
  rubric: LearnV2AssessmentContractV2 | typeof CONTRACT_V1 | null
  injectRubric?: unknown
  injectExtraTopLevel?: Record<string, unknown>
  injectExtraOnSurface?: Record<string, unknown>
  remediationManifest?: {
    basisAttemptId: string
    repairStrategy: string
    failedCaseAlias: string | null
    changedSurfaceRoles: string[]
    changedClaimOrders: number[]
    changeSummary: string
  } | null
  tag: string
}) {
  const { tag } = opts
  const finalStepSummary = `Divide the combined momentum 18 kg m/s by the 6 kg total mass to obtain 3 m/s (${tag}).`
  const claims = [
    {
      order: 0,
      claim: `${opts.claimEcho ?? ''}Total linear momentum stays conserved in an isolated system when net external force is zero (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
    {
      order: 1,
      claim: `Guide verification step: sum initial momenta before dividing by combined mass (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
    ...(opts.retrieval ? [{
      order: 2, claim: 'Momentum remains constant without external impulse.', provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'retrieval' as const, targetObjectiveId: opts.retrieval.objectiveAlias,
      supportSourceSnapshotIds: [opts.retrieval.sourceAliases[0]!], t1Attribution: null,
    }] : []),
  ]
  const surfaces = [
    ...(opts.retrieval ? [
      buildSurface({
        role: 'retrieval_prompt', targetObjectiveAlias: opts.retrieval.objectiveAlias, caseAlias: null, claimOrders: [2],
        body: makeMarkdownBody('Recall when momentum stays constant.', [2]),
      }),
      buildSurface({
        role: 'retrieval_guide', targetObjectiveAlias: opts.retrieval.objectiveAlias, caseAlias: null, claimOrders: [2],
        body: makeMarkdownBody('Momentum remains constant without external impulse.', [2]),
        comparisonGuide: { feedbackMode: 'reference_comparison', evaluationStatus: 'not_evaluated', essentialPoints: ['No net external impulse.'] },
      }),
    ] : []),
    buildSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`${opts.echo ?? ''}Before checking the rule, predict how total momentum changes when two carts lock together (${tag}).`, [0]),
    }),
    buildSurface({
      role: 'prediction_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Reference comparison: total momentum before impact equals total momentum after coupling (${tag}).`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [`${opts.guideEcho ?? ''}Sum initial momenta before dividing by combined mass (${tag}).`],
      },
    }),
    buildSurface({
      role: 'explanation_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`In an isolated collision (${tag}), internal impulse pairs cancel so total momentum remains invariant.`, [0]),
    }),
    buildSurface({
      role: 'worked_example_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_worked_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Worked Case A (${tag}): A 2 kg freight trolley rolling at 5 m/s couples with a stationary 3 kg barge trolley on frictionless rails; initial momentum is 10 kg m/s so final velocity is 2 m/s.`, [0]),
    }),
    buildSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Faded Practice P (${tag}): A 4 kg harbor sled sliding at 4.5 m/s links with a 2 kg resting sled on ice. Step 1 gives 18 kg m/s initial momentum; Step 2 gives 6 kg combined mass. Complete Step 3 to determine the shared velocity.`, [0]),
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildSurface({
      role: 'practice_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [1],
      body: makeMarkdownBody(`Practice Comparison Guide (${tag}): Confirm your Step 3 calculation. ${finalStepSummary}`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [finalStepSummary],
      },
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildSurface({
      role: 'independent_application_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_app_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Independent Application B (${tag}): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.`, [0]),
    }),
    buildSurface({
      role: 'teach_back_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Teach-back (${tag}): Summarize in your own words when momentum conservation fails across a system boundary.`, [0]),
    }),
    buildSurface({
      role: 'teach_back_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Teach-back reference (${tag}): Momentum changes only when an unbalanced external force transfers impulse across the chosen boundary.`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [`External unbalanced net force breaks system momentum conservation (${tag}).`],
      },
    }),
  ]
  if (opts.injectExtraOnSurface && surfaces[0]) {
    Object.assign(surfaces[0], opts.injectExtraOnSurface)
  }

  const candidateRubric = opts.injectRubric !== undefined
    ? opts.injectRubric
    : opts.rubric && opts.rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION
      ? null
      : opts.rubric

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-content-generator.v2',
    purpose: opts.purpose ?? ('first_lesson' as const),
    workload: 'standard' as const,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    retrievalState: opts.retrieval
      ? { status: 'selected', targetObjectiveId: opts.retrieval.objectiveAlias, priorDeliveryExposureId: opts.retrieval.priorDeliveryRef.exposureAlias }
      : { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const },
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    ...(candidateRubric !== undefined ? { assessmentRubric: candidateRubric } : {}),
    surfaces,
    claims,
    remediationManifest: opts.remediationManifest ?? null,
    ...(opts.injectExtraTopLevel ?? {}),
  }
}

function buildPassingVerifierContentFromRequest(verifierParams: GenerateParams): string {
  const userPayload = JSON.parse(verifierParams.messages[1]!.content) as {
    surfaceManifestDigest: string
    retrievalCheck: { targetObjectiveAlias: string } | null
    remediationCheck: { basisAlias: string, predecessorContentDigest: string } | null
    entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
    surfaces: Array<{ surfaceId: string, role: string, canonicalTextDigest: string }>
  }
  return JSON.stringify({
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    surfaceManifestDigest: userPayload.surfaceManifestDigest,
    entailmentDecisions: userPayload.entailmentPairs.map(pair => ({
      claimOrder: pair.claimOrder,
      sourceAlias: pair.sourceAlias,
      excerptAlias: pair.excerptAlias,
      excerptDigest: pair.excerptDigest,
      decision: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.94,
    })),
    surfaceVerdicts: userPayload.surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      canonicalTextDigest: surface.canonicalTextDigest,
      decision: 'pass',
      tierPolicyCompliant: true,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      confidence: 0.95,
      reasonCodes: [],
    })),
    retrievalTargetVerdict: userPayload.retrievalCheck ? {
      decision: 'pass', targetObjectiveAlias: userPayload.retrievalCheck.targetObjectiveAlias,
      elicitsTargetCapability: true, usesOwnEvidenceGroup: true, confidence: 0.93, reasonCodes: [],
    } : null,
    remediationChangeVerdict: userPayload.remediationCheck ? {
      decision: 'pass',
      basisAlias: userPayload.remediationCheck.basisAlias,
      predecessorContentDigest: userPayload.remediationCheck.predecessorContentDigest,
      changedReasoningVerified: true,
      freshCasesVerified: true,
      confidence: 0.93,
      reasonCodes: [],
    } : null,
  })
}

async function seedGenerationJob(ctx: MutationCtx, ids: {
  sessionId: Id<'studySessions'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  planRevisionId: Id<'studyPlanRevisions'>
  objectiveId: Id<'learnObjectives'>
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  voidId: Id<'learningVoids'>
}, tag: string, epoch: {
  teachingExecutionRef?: StoredLearnTeachingExecutionRef
  purpose?: 'first_lesson' | 'remediation' | 'review'
  followUpReason?: 'initial_sequence' | 'scored_remediation' | 'scheduled_review'
  basisAttemptId?: Id<'masteryAttempts'> | null
} = {}) {
  const { sessionId, blueprintRevisionId, planRevisionId, objectiveId, sourceSnapshotId, voidId } = ids
  const now = Date.now()
  const purpose = epoch.purpose ?? 'first_lesson'
  const followUpReason = epoch.followUpReason ?? 'initial_sequence'
  const basisAttemptId = epoch.basisAttemptId ?? null
  const binding = buildSessionGenerationQueueBinding({
    studySessionId: sessionId,
    blueprintRevisionId,
    studyPlanRevisionId: planRevisionId,
    primaryObjectiveId: objectiveId,
    sessionRevision: 1,
    sourceSnapshotIds: [sourceSnapshotId],
    purpose,
    followUpReason,
    workloadTreatment: 'standard',
    effectiveDurationMinutes: 30,
    originalEstimatedMinutes: 30,
    workloadProofAttemptId: null,
    workloadProofDigest: null,
    workloadExpiresAt: null,
    basisAttemptId,
  })

  return await ctx.db.insert('learnJobs', {
    ...(epoch.teachingExecutionRef ? { teachingExecutionRef: epoch.teachingExecutionRef } : {}),
    userId: OWNER.tokenIdentifier,
    learningVoidId: voidId,
    blueprintRevisionId,
    studyPlanRevisionId: planRevisionId,
    studySessionId: sessionId,
    type: 'session_content_generation',
    status: 'queued',
    revision: 1,
    idempotencyKey: `job-${tag}-${sessionId}`,
    requestFingerprint: binding.queueInputDigest,
    inputDigest: binding.queueInputDigest,
    commandIntentDigest: binding.commandIntentDigest,
    expectedVoidRevision: 2,
    expectedBlueprintRecordRevision: 1,
    expectedSessionRevision: 1,
    attempts: 0,
    dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
    providerEnabled: true,
    providerModel: 'mistralai/mistral-small-2603',
    modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
    providerPolicyVersion: 'learn-v2.session-content-provider.v1',
    createdAt: now,
    updatedAt: now,
  })
}

async function seedPhaseDSessionReadyForGeneration(opts: {
  rubric: LearnV2AssessmentContractV2 | typeof CONTRACT_V1
  tag: string
  treatment?: boolean
}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')
  vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
  vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
  vi.stubEnv('LEARN_V2_MASTERY_MODEL', '')
  const epoch = opts.treatment ? { teachingExecutionRef: PHASE_E_EPOCH.ref } : {}
  if (opts.treatment) {
    control.hasPhaseE = true
    control.epochs.set(`${PHASE_E_EPOCH.ref.epochId}:${PHASE_E_EPOCH.ref.digest}`, PHASE_E_EPOCH.epoch)
  }

  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })

  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: `Physics Notes ${opts.tag}`,
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      ...epoch,
      userId: OWNER.tokenIdentifier,
      folderId,
      title: `Classical Mechanics ${opts.tag}`,
      status: 'scheduled',
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      ...epoch,
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      desiredOutcome: 'Master momentum conservation for collision analysis',
      mode: 'understand',
      desiredDepth: 'working',
      sessionMinutes: 30,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: `wm-${opts.tag}`,
      instrumentationEpoch: `epoch-${opts.tag}`,
      measurementCapability: { enabled: false },
      createdAt: now - 10_000,
    })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Momentum Conservation',
      capability: 'Apply conservation of linear momentum to isolated collisions',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: opts.rubric,
    })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: `https://physics.example.org/momentum-${opts.tag}`,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: now,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'ch:3:p:12',
      excerpt: 'In an isolated system with zero net external force, total linear momentum is conserved across collisions; final shared speed equals summed initial momenta divided by combined mass.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })

    const planId = await ctx.db.insert('studyPlans', {
      ...epoch,
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      ...epoch,
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'UTC',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

    const sessionId = await ctx.db.insert('studySessions', {
      ...epoch,
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: now + 60_000,
      scheduledEndAt: now + 60_000 + 30 * 60_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 30,
      originalEstimatedMinutes: 30,
    })

    const jobId = await seedGenerationJob(ctx, { sessionId, blueprintRevisionId, planRevisionId, objectiveId, sourceSnapshotId, voidId }, opts.tag, epoch)

    return {
      folderId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      catalogId,
      objectiveId,
      sourceIdentityId,
      sourceSnapshotId,
      sourceExcerptId,
      planId,
      planRevisionId,
      sessionId,
      jobId,
    }
  })

  return { t, owner, ids }
}

/**
 * Transitions a published Phase D session to `in_progress` with completed formative
 * practice tasks so `openIndependentApplication` can open the novel application case.
 */
async function seedSyntheticFormativeAndNoveltyPrerequisites(
  t: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['t'],
  ids: {
    voidId: Id<'learningVoids'>
    planId: Id<'studyPlans'>
    sessionId: Id<'studySessions'>
    planRevisionId: Id<'studyPlanRevisions'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
  },
  contentId: Id<'sessionContent'>,
) {
  return await t.run(async (ctx) => {
    const session = (await ctx.db.get(ids.sessionId))!
    const content = (await ctx.db.get(contentId))!
    const objective = (await ctx.db.get(ids.objectiveId))!
    const blocks = await ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', contentId))
      .take(16)
    const appBlock = blocks.find(b => b.kind === 'independent_application' || b.kind === 'transfer_challenge')!
    const now = Date.now()
    const epoch = session.teachingExecutionRef ? { teachingExecutionRef: session.teachingExecutionRef } : {}
    const hasRetrieval = blocks.some(b => b.surfaceRole === 'retrieval_prompt')
    const nextRevision = session.status === 'in_progress' ? session.revision : session.revision + 1
    await ctx.db.patch(ids.sessionId, {
      status: 'in_progress',
      revision: nextRevision,
      startedSessionContentId: contentId,
      startedSessionContentRevision: content.revision,
      formativeStageState: {
        stage: 'practice',
        retrieval: hasRetrieval ? 'released' : 'na',
        prediction: 'released',
        practice: 'released',
        teachBack: 'seal_wait',
        sealed: false,
      },
    })
    const contractDigest = await privacyDigest(objective.assessmentContract)
    const contractVersion = typeof objective.assessmentContract === 'object' && objective.assessmentContract !== null
      ? objective.assessmentContract.version
      : 'learn-v2.assessment.v1'
    const catalog = (await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).unique())!
    const fp = await normalizedInstructionalCaseFingerprints(appBlock.content!, appBlock.content!)
    const caseId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
      caseKey: appBlock.caseAlias!, ...fp, identityPolicyVersion: 'learn-v2.case-identity.v1', usageClass: 'unknown',
    })
    const identityValidationId = await ctx.db.insert('learnMeasurementValidations', {
      userId: OWNER.tokenIdentifier, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
      learningVoidId: ids.voidId, blueprintRevisionId: ids.blueprintRevisionId, objectiveId: ids.objectiveId,
      blueprintRecordRevision: 1, assessmentContractVersion: contractVersion, assessmentContractDigest: contractDigest,
      depth: 'working', subject: { kind: 'case', caseId }, subjectRevision: 1, subjectDigest: fp.scenarioFingerprint,
      check: 'same_case_novelty', decision: 'pass', reasonCode: 'novel_verified',
      validatorVersion: 'novelty-verifier.v1', validatorModel: null, promptVersion: 'novelty-prompt.v1',
      harnessArtifactDigest: fp.solutionFingerprint, comparedCatalogRevision: catalog.catalogRevision,
      corpusDigest: sha256LearnDigest(blocks), coverageWatermark: catalog.historyCoverageWatermark!, evidenceStatus: 'available',
    })
    await ctx.db.patch(caseId, { identityValidationId, usageClass: 'instructional' })
    const contextPins = {
      kind: 'session' as const,
      studyPlanId: ids.planId,
      studyPlanRevisionId: ids.planRevisionId,
      planRevision: 1,
      planRecordRevision: 1,
      studySessionId: ids.sessionId,
      sessionRevision: nextRevision,
      sessionContentId: contentId,
      contentRevision: content.revision,
      contentInputDigest: content.inputDigest!,
      generatorVersion: content.generatorVersion!,
    }
    for (const stage of (hasRetrieval ? ['retrieval', 'prediction', 'practice'] : ['prediction', 'practice']) as ReadonlyArray<'retrieval' | 'prediction' | 'practice'>) {
      const promptBlock = blocks.find(b => b.surfaceRole === `${stage}_prompt`)
      if (!promptBlock) continue
      const promptDigest = await privacyDigest(promptBlock.content ?? '')
      const exposureId = await ctx.db.insert('learnAssessmentExposures', {
        ...epoch,
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        serverTime: now - 5_000,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: await privacyDigest([stage, ids.sessionId, now]),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      })
      const slotId = await ctx.db.insert('learnResponseSlots', {
        ...epoch,
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: contractVersion,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        stage,
        slotKey: `${stage}:${ids.sessionId}:1`,
        blockId: promptBlock.surfaceId ?? `block:${stage}:1`,
        promptDigest,
        promptRevision: 1,
        responseFormatVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        deliveryExposureId: exposureId,
        revision: 2,
        status: 'accepted',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...epoch,
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 4_000,
        learningVoidId: ids.voidId,
        idempotencyKeyHash: await privacyDigest([stage, 'receipt', ids.sessionId]),
        requestDigest: await privacyDigest([stage, 'submission', ids.sessionId]),
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: slotId },
        result: { kind: 'rejected', reasonCode: 'unavailable' },
        expiresAt: now + 86_400_000,
      })
      const submissionId = await ctx.db.insert('learnResponses', {
        ...epoch,
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 4_000,
        evidenceStatus: 'available',
        acceptedAt: now - 4_000,
        payloadDigest: await privacyDigest(`Learner formative work for ${stage}`),
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'client_observation.v1',
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['formative'],
        },
        bodyAvailability: 'available',
        currentEligibility: 'excluded',
        responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        receiptId,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: contractVersion,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        responseSlotId: slotId,
      })
      await ctx.db.patch(slotId, { submissionId })
    }
    return {
      sessionRevision: nextRevision,
      contentRevision: content.revision,
      candidateCaseRef: appBlock.caseAlias ?? `case:${contentId}:${content.revision}`,
    }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  control.hasPhaseE = false
  control.measurement = true
  control.epochs.clear()
  control.generateCompletionMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

type Rubric = LearnV2AssessmentContractV2 | typeof CONTRACT_V1
const contract = 'learn-v2.teaching.v1' as const

function simulateProviders(
  rubric: Rubric,
  tag: string,
  missEssential = false,
  echo?: string,
  target: 'surface' | 'claim' | 'guide' = 'surface',
  options?: {
    injectRubric?: unknown
    injectExtraTopLevel?: Record<string, unknown>
    injectExtraOnSurface?: Record<string, unknown>
    tagCounter?: { value: number }
  },
) {
  let genIndex = 0
  control.generateCompletionMock.mockImplementation(async (params) => {
    const call = control.generateCompletionMock.mock.calls.length
    let parsed: Record<string, unknown> | null = null
    try {
      const candidate = JSON.parse(params.messages[1]!.content) as unknown
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>
      }
    }
    catch {
      parsed = null
    }
    if (!parsed || (!('brief' in parsed) && !('entailmentPairs' in parsed))) {
      return makeScoringResponse(`score-${tag}-${call}`, params.model,
        rubric.criteria.map(({ key }) => ({ key, awarded: !missEssential || key !== 'system-boundary' })),
        missEssential ? ['missing_required_step'] : [])
    }
    if ('entailmentPairs' in parsed) {
      return {
        id: `verifier-${tag}-${call}`, model: params.model,
        choices: [{ index: 0, message: { role: 'assistant', content: buildPassingVerifierContentFromRequest(params) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
      }
    }
    genIndex += 1
    const effectiveTag = options?.tagCounter
      ? `${tag}-${++options.tagCounter.value}`
      : genIndex === 1 ? tag : `${tag}-${genIndex}`
    const payload = parsed as {
      purpose?: 'first_lesson' | 'remediation' | 'review'
      brief: {
        goal: { primaryObjective: { alias: string } }
        retrievalTarget: { status: 'selected', objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } } | { status: string }
        remediationDirective?: { basisAlias: string, repairStrategy: string, priorInstructionRef?: { failedCaseAlias: string | null } | null } | null
      }
      assessmentContract: { instructions: string, criteriaKeys?: string[] }
      primarySources: Array<{ alias: string }>
    }
    const remediationDirective = payload.brief.remediationDirective ?? null
    const content = JSON.stringify(makePhaseDCandidate({
      primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
      purpose: payload.purpose ?? 'first_lesson',
      echo: target !== 'surface' ? undefined : echo === 'provider' ? [payload.assessmentContract.instructions, ...(payload.assessmentContract.criteriaKeys ?? []), ''].join(' ') : echo,
      claimEcho: target === 'claim' ? echo : undefined,
      guideEcho: target === 'guide' ? echo : undefined,
      retrieval: payload.brief.retrievalTarget.status === 'selected'
        ? payload.brief.retrievalTarget as { objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } }
        : undefined,
      primarySourceAlias: payload.primarySources[0]!.alias,
      tag: effectiveTag,
      // On v2, teaching generation physically separates the held-out assessment rubric (null).
      rubric: rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION ? null : rubric,
      injectRubric: options?.injectRubric,
      injectExtraTopLevel: options?.injectExtraTopLevel,
      injectExtraOnSurface: options?.injectExtraOnSurface,
      remediationManifest: payload.purpose === 'remediation' && remediationDirective
        ? {
            basisAttemptId: remediationDirective.basisAlias,
            repairStrategy: remediationDirective.repairStrategy,
            failedCaseAlias: remediationDirective.priorInstructionRef?.failedCaseAlias ?? null,
            changedSurfaceRoles: ['explanation_body', 'worked_example_body', 'practice_prompt', 'independent_application_prompt'],
            changedClaimOrders: [0],
            changeSummary: `Rebuilt causal explanation and fresh transfer cases for ${effectiveTag}.`,
          }
        : null,
    }))
    return {
      id: `generation-${effectiveTag}-${call}`, model: params.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
    }
  })
}

async function publishAndStart(rubric: Rubric, tag: string, options: { treatment?: boolean, missEssential?: boolean } = {}) {
  const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric, tag, treatment: options.treatment })
  simulateProviders(rubric, tag, options.missEssential)
  const result = await t.action(options.treatment
    ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
    : internal.learnV2SessionContent.executeSessionContentGeneration, {
    tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
  })
  expect(result).toMatchObject({ status: 'ready' })
  const published = (await t.run(ctx => ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!
  expect(published.providerModel).toBe('mistralai/mistral-small-2603')
  expect(published.modelRoutingVersion).toBe(LEARN_MODEL_ROUTING_VERSION)
  expect(JSON.parse(published.assessmentRubricSnapshot!)).toEqual(rubric)
  const startArgs = {
    studySessionId: ids.sessionId, expectedSessionRevision: 2, expectedContentRevision: published.revision,
    idempotencyKey: `start-application-${tag}`,
  }
  if (options.treatment) {
    expect(await owner.mutation(api.learnV2Teaching.startStudySession, { ...startArgs, contract }))
      .toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
  }
  else {
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, startArgs))
      .toMatchObject({ status: 'in_progress' })
  }
  const session = (await t.run(ctx => ctx.db.get(ids.sessionId)))!
  return { t, owner, ids, published, session }
}

async function publish(rubric: Rubric, tag: string, options: { treatment?: boolean, missEssential?: boolean } = {}) {
  const { t, owner, ids, published } = await publishAndStart(rubric, tag, options)
  const started = await seedSyntheticFormativeAndNoveltyPrerequisites(t, ids, published._id)
  const request = {
    version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: `open-application-${tag}`,
    studySessionId: ids.sessionId, expectedSessionRevision: started.sessionRevision,
    expectedContentRevision: started.contentRevision, teachingEpisodeId: `episode-${tag}`,
    candidateCaseRef: started.candidateCaseRef, flow: 'today' as const,
  }
  return { t, owner, ids, published, request }
}

function assertNoV2RubricDisclosure(value: unknown) {
  const serialized = JSON.stringify(value)
  for (const canary of ['"assessmentRubric"', 'assessmentRubricSnapshot', 'essentialCriterionKeys', 'weightPercent', 'criterionResults',
    'allEssentialCriteriaMet', 'scoringBinding', ...CONTRACT_V2.criteria.flatMap(c => [c.key, c.description])]) {
    expect(serialized).not.toContain(canary)
  }
}

describe('Certified R5 application issuance with the production scorer inventory', () => {
  test.each([
    { treatment: false, certified: false },
    { treatment: false, certified: true },
    { treatment: true, certified: false },
    { treatment: true, certified: true },
  ])('refuses unsealed v2 after start (treatment=$treatment, certified=$certified)', async ({ treatment, certified }) => {
    const { t, owner, ids, session, published } = await publishAndStart(CONTRACT_V2, 'direct', { treatment })
    control.measurement = treatment && certified
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, String(certified))
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, String(certified))
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
    const args = {
      studySessionId: ids.sessionId, expectedSessionRevision: session.revision, expectedContentRevision: published.revision,
      expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
      response: 'No external impulse. Divide momentum by total mass.', confidence: 4, idempotencyKey: 'unsealed-v2-direct',
    }
    if (treatment) {
      expect(await owner.action(api.learnV2Teaching.submitMasteryAttempt, { contract, ...args })).toEqual({ status: 'unavailable' })
    }
    else {
      await expect(owner.action(api.learnV2Mastery.submitMasteryAttempt, args)).rejects.toThrow('Saved submission and verified execution receipt required')
    }
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
    await t.run(async (ctx) => {
      expect(await ctx.db.query('learnAssessmentOpportunities').first()).toBeNull()
      expect(await ctx.db.query('learnResponses').first()).toBeNull()
      expect(await ctx.db.query('masteryAttempts').first()).toBeNull()
      expect(await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()).toBeNull()
      expect(await ctx.db.get(ids.sessionId)).toEqual(session)
    })
  })

  test.each([false, true])('rechecks unsealed leases at input, dispatch and commit (treatment=%s)', async (treatment) => {
    const { t, ids, session, published } = await publishAndStart(CONTRACT_V1, 'inflight', { treatment })
    control.measurement = false
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
    const args = {
      tokenIdentifier: OWNER.tokenIdentifier, studySessionId: ids.sessionId, expectedSessionRevision: session.revision,
      expectedContentRevision: published.revision, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
      response: 'No external impulse. Divide momentum by total mass.', confidence: 4, idempotencyKey: 'unsealed-inflight',
    }
    const reservation = treatment
      ? await t.mutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, { ...args, contract })
      : await t.mutation(internal.learnV2Mastery.beginMasteryScoring, args)
    if (reservation.kind !== 'acquired') throw new Error(JSON.stringify(reservation))
    const { jobId, leaseToken } = reservation
    const lease = { jobId, leaseToken, tokenIdentifier: args.tokenIdentifier }
    const input = () => treatment
      ? t.query(internal.learnV2Teaching.getTreatmentMasteryScoringInput, { ...args, jobId, leaseToken })
      : t.query(internal.learnV2Mastery.getMasteryScoringInput, { ...args, scoringJobId: jobId })
    const evidence = await input()
    if (evidence.kind !== 'score') throw new Error(JSON.stringify(evidence))
    const payload = { ...lease, requestDigest: sha256LearnDigest(args), requestBytes: 128 }
    if (treatment) await t.mutation(internal.learnV2Teaching.transitionTreatmentMasteryScoringJob, { ...payload, action: 'record_payload' })
    else await t.mutation(internal.learnV2Mastery.recordMasteryScoringPayload, payload)
    const dispatch = () => treatment
      ? t.mutation(internal.learnV2Teaching.transitionTreatmentMasteryScoringJob, { ...lease, action: 'mark_dispatched' })
      : t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, lease)
    // Simulate a stale worker holding a valid legacy lease against prospective content.
    const pin = (rubric: Rubric) => t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: rubric })
      await ctx.db.patch(published._id, { assessmentRubricSnapshot: JSON.stringify(rubric) })
    })
    const refused = async (operation: Promise<unknown>) => {
      if (treatment) expect(await operation).toEqual({ kind: 'unavailable' })
      else await expect(operation).rejects.toThrow('Saved submission and verified execution receipt required')
    }
    await pin(CONTRACT_V2)
    await refused(input())
    await refused(dispatch())
    expect(await t.run(ctx => ctx.db.query('learnMasteryScoringRateEvents').first())).toBeNull()
    await pin(CONTRACT_V1)
    await dispatch()
    expect(await t.run(ctx => ctx.db.get(jobId))).toMatchObject({ status: 'running' })
    await pin(CONTRACT_V2)
    const commit = {
      ...args, scoringJobId: jobId, scoringLeaseToken: leaseToken, providerResponseId: 'stale-worker',
      scoredSourceSnapshotIds: evidence.sourceSnapshotIds, scoredContentRevisionPins: evidence.contentRevisionPins,
      scorerVerdict: {
        scorerVersion: 'learn-v2.mastery-scorer.v1', verifierVersions: evidence.verifierVersions,
        criterionResults: CONTRACT_V2.criteria.map(({ key }) => ({ key, awarded: true })), misconceptionTags: [],
      },
    }
    await refused(treatment
      ? t.mutation(internal.learnV2Teaching.recordTreatmentMasteryAttempt, commit)
      : t.mutation(internal.learnV2Mastery.recordMasteryAttempt, commit))
    expect(await t.run(ctx => ctx.db.query('masteryAttempts').first())).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.sessionId))).toEqual(session)
  })

  test.each(['missing', 'string', 'purged', 'malformed', 'snapshot-v2', 'objective-v2'])('preserves legacy reservation timing (%s)', async (mode) => {
    const { t, owner, ids, published, session } = await publishAndStart(CONTRACT_V1, 'legacy')
    control.measurement = false
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
    await t.run(async (ctx) => {
      if (mode === 'missing') await ctx.db.patch(ids.objectiveId, { assessmentContract: undefined })
      if (mode === 'string') await ctx.db.patch(ids.objectiveId, { assessmentContract: 'legacy' })
      if (mode === 'purged') await ctx.db.patch(published._id, { assessmentRubricSnapshot: undefined })
      if (mode === 'malformed') await ctx.db.patch(published._id, { assessmentRubricSnapshot: '{' })
      if (mode === 'snapshot-v2') await ctx.db.patch(published._id, { assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2) })
      if (mode === 'objective-v2') await ctx.db.patch(ids.objectiveId, { assessmentContract: CONTRACT_V2 })
    })
    const idempotencyKey = 'legacy-reservation-timing'
    const action = owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: session.revision, expectedContentRevision: published.revision,
      expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'No external impulse.', confidence: 4, idempotencyKey,
    })
    const fenced = mode.endsWith('-v2')
    await expect(action).rejects.toThrow(fenced ? 'Saved submission and verified execution receipt required'
      : mode === 'malformed' ? /JSON/ : 'Started session rubric is unavailable')
    const job = await t.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q =>
      q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', idempotencyKey)).unique())
    if (fenced) expect(job).toBeNull()
    else expect(job).toMatchObject({ status: 'queued', revision: 2, terminalReason: 'provider_not_dispatched' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
  })

  test.each([false, true])('physically separates held-out v2 rubric at the DB-to-action generation boundary (treatment=%s)', async (treatment) => {
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: `db-boundary-${treatment}`, treatment })
    const generationInput = treatment
      ? await (async () => {
          const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'lease', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
          })
          if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
          const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'begin', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
          })
          if (begun.kind !== 'running') throw new Error(JSON.stringify(begun))
          return await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
            tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
          })
        })()
      : await (async () => {
          const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
          })
          if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
          const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
          })
          if (begun.status !== 'running') throw new Error(JSON.stringify(begun))
          return await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
            tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
          })
        })()
    if (!generationInput || ('kind' in generationInput && generationInput.kind === 'validated_item')) {
      throw new Error(JSON.stringify(generationInput))
    }
    expect(generationInput.objective.assessmentRubric).toBeNull()
    const phaseD = 'phaseDJson' in generationInput && typeof generationInput.phaseDJson === 'string'
      ? JSON.parse(generationInput.phaseDJson)
      : 'phaseD' in generationInput
        ? generationInput.phaseD
        : null
    expect(phaseD).not.toBeNull()
    expect(phaseD.assessmentRubric).toBeNull()
    expect(phaseD.assessmentContract).toEqual({
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Respond in a short text answer.',
    })
    expect(JSON.stringify(generationInput)).not.toContain(CONTRACT_V2.instructions)
    const { assessmentRubric: _verifiedNull, ...objectiveWithoutNullRubric } = generationInput.objective
    assertNoV2RubricDisclosure({
      objective: objectiveWithoutNullRubric,
      assessmentContract: phaseD.assessmentContract,
      brief: phaseD.brief,
      primarySources: phaseD.primarySources,
    })
  })

  test.each([
    { label: 'echoed v2 assessmentRubric', opts: { injectRubric: CONTRACT_V2 } },
    { label: 'echoed stale v1 assessmentRubric', opts: { injectRubric: CONTRACT_V1 } },
    { label: 'top-level essentialCriterionKeys', opts: { injectExtraTopLevel: { essentialCriterionKeys: ['system-boundary'] } } },
    { label: 'top-level criteria', opts: { injectExtraTopLevel: { criteria: CONTRACT_V2.criteria } } },
    { label: 'top-level criterionResults', opts: { injectExtraTopLevel: { criterionResults: [{ key: 'system-boundary', awarded: true }] } } },
    { label: 'top-level answerKey', opts: { injectExtraTopLevel: { answerKey: '1 m/s' } } },
    { label: 'top-level scoringBinding', opts: { injectExtraTopLevel: { scoringBinding: { kind: 'model' } } } },
    { label: 'nested surface rubric field', opts: { injectExtraOnSurface: { rubric: CONTRACT_V2 } } },
    { label: 'nested surface criterionResults field', opts: { injectExtraOnSurface: { criterionResults: [] } } },
  ])('fails closed before verifier and publication when rogue provider injects $label', async ({ label, opts }) => {
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: `rogue-${label.replace(/\s+/g, '-')}` })
    simulateProviders(CONTRACT_V2, 'rogue', false, undefined, 'surface', opts)
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(result).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
    expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
  })

  test('fails closed at atomic publication commit if objective v2 rubric drifts mid-flight', async () => {
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'drift' })
    let mutated = false
    control.generateCompletionMock.mockImplementation(async (params) => {
      const parsed = JSON.parse(params.messages[1]!.content)
      if ('entailmentPairs' in parsed) {
        if (!mutated) {
          mutated = true
          await t.run(ctx => ctx.db.patch(ids.objectiveId, {
            assessmentContract: { ...CONTRACT_V2, essentialCriterionKeys: ['numeric-result'] },
          }))
        }
        return {
          id: 'ver-drift', model: params.model,
          choices: [{ index: 0, message: { role: 'assistant', content: buildPassingVerifierContentFromRequest(params) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
        }
      }
      const content = JSON.stringify(makePhaseDCandidate({
        primaryObjectiveAlias: parsed.brief.goal.primaryObjective.alias,
        primarySourceAlias: parsed.primarySources[0].alias,
        rubric: null,
        tag: 'drift',
      }))
      return {
        id: 'gen-drift', model: params.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
      }
    })
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(result).toMatchObject({ status: 'blocked' })
    expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'stale_brief_input' })
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test('fails closed inside commitSessionContentCandidate when invoked directly with a rubric-carrying v2 candidate', async () => {
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'direct-commit' })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
    })
    if (begun.status !== 'running') throw new Error(JSON.stringify(begun))
    const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
    })
    if (!genInput || !('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected Phase D input')
    const tamperedCandidate = makePhaseDCandidate({
      primaryObjectiveAlias: genInput.phaseD.brief.goal.primaryObjective.alias,
      primarySourceAlias: genInput.phaseD.primarySources[0]!.alias,
      rubric: null,
      injectRubric: CONTRACT_V2,
      tag: 'direct-commit',
    })
    const providerRequestDigest = sha256LearnDigest('req-direct')
    const candidateDigest = sha256LearnDigest(tamperedCandidate)
    const verifierRequestDigest = sha256LearnDigest('ver-req-direct')
    await t.run(ctx => ctx.db.patch(ids.jobId, {
      checkpoint: 'verifier_dispatched',
      providerResponseId: 'gen-direct-1',
      providerResponseModel: 'mistralai/mistral-small-2603',
      providerRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      verifierModel: 'mistralai/mistral-small-2603',
    }))
    const committed = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      candidateJson: JSON.stringify(tamperedCandidate),
      verifierDecisionsJson: '{}',
    })
    expect(committed).toMatchObject({ status: 'blocked' })
    expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test.each([
    { label: 'expected value prose', prose: 'The expected value is 5 when the distribution is symmetric.' },
    { label: 'correct angle prose', prose: 'The correct angle equals 90 degrees for perpendicular impulse vectors.' },
    { label: 'criterion weight in regression', prose: 'Consider criterion 1 weight in linear regression models during fitting.' },
    { label: 'expected yield chemistry prose', prose: 'The expected yield is 4 grams under ideal stoichiometric conversion.' },
    { label: 'domain vocabulary sharing rubric words', prose: 'Inspect the system boundary and equation setup before checking the numeric result.' },
  ])('publishes ordinary domain prose cleanly without false protected_payload_blocked rejection ($label)', async ({ label, prose }) => {
    const tag = `ordinary-${label.replace(/\s+/g, '-')}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    await t.run(ctx => ctx.db.patch(ids.sourceExcerptId, {
      excerpt: `${prose} In an isolated system with zero net external force, total linear momentum is conserved across collisions.`,
    }))
    simulateProviders(CONTRACT_V2, tag, false, `${prose} `, 'surface')
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(result).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: `start-${tag}`,
    })).toMatchObject({ status: 'in_progress' })
    const published = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!
    expect(JSON.parse(published.assessmentRubricSnapshot!)).toEqual(CONTRACT_V2)
    for (const [params] of control.generateCompletionMock.mock.calls) {
      expect(params.messages[1]!.content).not.toContain(CONTRACT_V2.instructions)
      assertNoV2RubricDisclosure(JSON.parse(params.messages[1]!.content))
    }
    const content = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: ids.sessionId, idempotencyKey: `deliver-${tag}` })
    const journey = await owner.query(api.learnV2Journey.getSessionCandidate, { studySessionId: ids.sessionId, learningVoidId: ids.voidId })
    for (const projection of [content, delivery, journey]) {
      expect(JSON.stringify(projection)).toContain(prose)
      expect(JSON.stringify(projection)).not.toContain(CONTRACT_V2.instructions)
      assertNoV2RubricDisclosure(projection)
    }
  })

  test('v2 remediation uses server-issued opaque criterion IDs, strips primary criterionOutcomes, and hides criterionResults after responses rollback', async () => {
    const { t, owner, ids, published, request } = await publish(CONTRACT_V2, 'v2-remediation', { missEssential: true })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId: opened.assessmentOpportunityId,
      idempotencyKey: 'submit-rem-basis', response: 'The speed is 1 m/s.', confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))
    expect(submitted.state).toBe('needs_review')

    // Rollback check (G-04): even if LEARN_MEASUREMENT_CAPABILITIES.responses flips false,
    // stored feedbackProjectionJson and replayed scoring state on the v2 attempt MUST NOT expose private criterionResults.
    const { attempt, submissionId } = await t.run(async (ctx) => {
      const attempt = (await ctx.db.get(submitted.attemptId))!
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      return { attempt, submissionId: opp.submissionId! }
    })
    expect(attempt.allEssentialCriteriaMet).toBe(false)
    const persistedFeedback = attempt.feedbackProjectionJson ? JSON.parse(attempt.feedbackProjectionJson) : null
    expect(persistedFeedback?.criterionResults ?? []).toEqual([])
    assertNoV2RubricDisclosure(persistedFeedback)
    control.measurement = false
    const rollbackReplay = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId, idempotencyKey: 'rollback-replay-rem',
    })
    expect(rollbackReplay).toMatchObject({ status: 'scored', result: { attemptId: attempt._id, feedbackCodes: ['needs_review'] } })
    assertNoV2RubricDisclosure(rollbackReplay)
    control.measurement = true

    // Trigger a real registered Phase D remediation session referencing the failed v2 attempt.
    const { remSessionId, remJobId } = await t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-rem-${now}` })
      const remSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: ids.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 60_000,
        scheduledEndAt: now + 60_000 + 30 * 60_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'remediation',
        followUpReason: 'scored_remediation',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
        basisAttemptId: submitted.attemptId,
      })
      const remJobId = await seedGenerationJob(ctx, { ...ids, sessionId: remSessionId }, 'remediation-v2', {
        purpose: 'remediation',
        followUpReason: 'scored_remediation',
        basisAttemptId: submitted.attemptId,
      })
      return { remSessionId, remJobId }
    })

    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V2, 'remediation-v2', false)
    const remResult = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: remJobId, expectedRevision: 1,
    })
    expect(remResult, (await t.run(ctx => ctx.db.get(remJobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)

    const genPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content)
    const verPayload = JSON.parse(control.generateCompletionMock.mock.calls[1]![0].messages[1]!.content)
    const expectedOpaqueId = deriveOpaqueAssessmentCriterionId({
      objectiveId: String(ids.objectiveId),
      assessmentContractDigest: sha256LearnDigest(CONTRACT_V2),
      criterionKey: 'system-boundary',
    })
    expect(expectedOpaqueId).toMatch(OPAQUE_V2_CRITERION_ID_RE)
    expect(genPayload.brief.remediationDirective.failedCriterionKeys).toEqual([expectedOpaqueId])
    expect(genPayload.brief.remediationDirective.failedCriterionKeys[0]).not.toBe('system-boundary')
    expect(genPayload.brief.remediationDirective.failedCriterionKeys[0]).not.toMatch(/^criterion_\d+$/)
    expect(genPayload.brief.recentObservations.length).toBeGreaterThan(0)
    for (const obs of genPayload.brief.recentObservations) {
      if (obs.targetRole === 'primary') expect(obs.criterionOutcomes).toEqual([])
    }
    for (const wirePayload of [genPayload, verPayload]) {
      expect(JSON.stringify(wirePayload)).not.toContain(CONTRACT_V2.instructions)
      assertNoV2RubricDisclosure(wirePayload)
    }

    const remContent = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })
    expect(remContent).not.toBeNull()
    expect(JSON.stringify(remContent)).not.toContain(CONTRACT_V2.instructions)
    assertNoV2RubricDisclosure(remContent)
    const storedRemContent = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', remSessionId)).unique()))!
    expect(JSON.parse(storedRemContent.assessmentRubricSnapshot!)).toEqual(CONTRACT_V2)
    expect(storedRemContent._id).not.toBe(published._id)
  })

  test.each([
    { instructions: 'Compute coupled velocity with strict grading note.', responseFormat: 'short_text' as const, legacy: false },
    { instructions: 'Fill in velocity and boundary fields strictly.', responseFormat: 'structured' as const, legacy: false },
    { instructions: CONTRACT_V1.instructions, responseFormat: 'short_text' as const, legacy: true },
  ])('projects allowlisted generation contract for v2 and preserves v1 compatibility ($responseFormat, legacy=$legacy)', async ({ instructions, responseFormat, legacy }) => {
    const rubric = legacy ? CONTRACT_V1 : { ...CONTRACT_V2, instructions, responseFormat }
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric, tag: `proj-${responseFormat}-${legacy}` })
    simulateProviders(rubric, `proj-${responseFormat}-${legacy}`, false, 'provider')
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: `start-proj-${responseFormat}-${legacy}`,
    })).toMatchObject({ status: 'in_progress' })
    const payload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content)
    const content = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const journey = await owner.query(api.learnV2Journey.getSessionCandidate, { studySessionId: ids.sessionId, learningVoidId: ids.voidId })
    for (const projection of [content, journey]) {
      expect(JSON.stringify(projection)).toContain('Before checking the rule')
      if (legacy) expect(JSON.stringify(projection)).toContain(instructions + ' accuracy application')
      else {
        expect(JSON.stringify(projection)).not.toContain(instructions)
        assertNoV2RubricDisclosure(projection)
      }
    }
    expect(payload.assessmentContract).toEqual({
      version: rubric.version, kind: rubric.kind, responseFormat: rubric.responseFormat,
      instructions: legacy ? instructions : responseFormat === 'structured' ? 'Respond using the requested structured fields.' : 'Respond in a short text answer.',
      ...(legacy ? { passingScorePercent: 80, criteriaKeys: rubric.criteria.map(c => c.key) } : {}),
    })
    if (!legacy) {
      for (const [params] of control.generateCompletionMock.mock.calls) {
        expect(params.messages[1]!.content).not.toContain(instructions)
        assertNoV2RubricDisclosure(JSON.parse(params.messages[1]!.content))
      }
    }
  })

  test.each([
    { tag: 'essential-missed', rubric: CONTRACT_V2, missEssential: true },
    { tag: 'essential-met', rubric: CONTRACT_V2, missEssential: false },
    { tag: 'historical-v1', rubric: CONTRACT_V1, missEssential: false },
  ])('publishes, opens and scores $tag through registered functions', async ({ tag, rubric, missEssential }) => {
    const { t, owner, ids, request } = await publish(rubric, tag, { missEssential })
    const content = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    expect(content).not.toBeNull()
    assertNoV2RubricDisclosure(content)
    assertNoV2RubricDisclosure(await owner.query(api.learnV2Today.getToday, {}))
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    assertNoV2RubricDisclosure(opened)
    const { assessmentOpportunityId } = opened
    const sealed = (await sealOpenWeightR5ScorerConfiguration())!
    expect(await t.run(ctx => ctx.db.get(assessmentOpportunityId))).toMatchObject({
      scoringBinding: sealed.binding, assessmentContractVersion: rubric.version,
      assessmentPins: { kind: 'session_application', rubricVersion: rubric.version },
    })
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, request))
      .toMatchObject({ assessmentOpportunityId, replayed: true })
    expect((await t.run(ctx => ctx.db.get(assessmentOpportunityId)))?.scoringBinding).toEqual(sealed.binding)
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
    const prompt = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId, flow: 'today', assessmentOpportunityId,
    })
    expect(prompt.status).toBe('available')
    assertNoV2RubricDisclosure(prompt)
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId, idempotencyKey: `submit-application-${tag}`,
      response: missEssential ? 'The speed is 1 m/s.' : 'No external force acts. Momentum divided by combined mass gives 1 m/s.',
      confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))
    assertNoV2RubricDisclosure(submitted)
    expect(submitted.scorePercent).toBe(missEssential ? 90 : 100)
    expect(submitted.state).toBe(missEssential ? 'needs_review' : 'independent')
    const { opp, attempt, execution, response } = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(assessmentOpportunityId))!
      const attempt = (await ctx.db.get(submitted.attemptId))!
      const execution = await ctx.db.get(attempt.scoringExecutionId!)
      const response = await ctx.db.get(opp.submissionId!)
      return { opp, attempt, execution, response }
    })
    expect(opp.phase).toBe(missEssential ? 'scored_fail' : 'scored_pass')
    expect(response).toMatchObject({ scoringBinding: sealed.binding })
    expect(attempt).toMatchObject({
      scoringBinding: sealed.binding, scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH, scorerModel: 'qwen/qwen3-32b',
      scorerGuardModel: 'deepseek/deepseek-v3.2', allEssentialCriteriaMet: !missEssential,
    })
    expect(execution).toMatchObject({
      scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH, scorerPrimaryModel: 'qwen/qwen3-32b',
      scorerGuardModel: 'deepseek/deepseek-v3.2', guardResponseId: attempt.guardResponseId,
      allEssentialCriteriaMet: !missEssential, authoritativeAttemptId: attempt._id,
    })
    const replay = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: opp.submissionId!, idempotencyKey: `score-replay-key-${tag}`,
    })
    assertNoV2RubricDisclosure(replay)
    expect(replay).toMatchObject({
      status: 'scored', result: { attemptId: attempt._id, feedbackCodes: [missEssential ? 'needs_review' : 'pass'] },
    })
    expect(control.generateCompletionMock.mock.calls.slice(2).map(([p]) => p.model).sort())
      .toEqual(['deepseek/deepseek-v3.2', 'qwen/qwen3-32b'])

    // Synthetic dependent objective and session exercise the registered prerequisite read.
    const { studySessionId, objectiveId } = await t.run(async (ctx) => {
      const userId = OWNER.tokenIdentifier
      const blueprintRevisionId = ids.blueprintRevisionId
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, order: 1, title: 'Collisions', capability: 'Analyse collisions',
        depth: 'working', estimatedMinutes: 30, assessmentContract: CONTRACT_V1,
      })
      await ctx.db.insert('learnObjectivePrerequisites', { userId, blueprintRevisionId, objectiveId, prerequisiteObjectiveId: ids.objectiveId })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId: ids.planRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 1, scheduledStartAt: Date.now(), timezone: 'UTC', placementKind: 'learning',
      })
      return { studySessionId, objectiveId }
    })
    const read = () => owner.query(api.learnV2Journey.getSessionCandidate, { studySessionId, learningVoidId: ids.voidId })
    const dependent = await read()
    expect(dependent).not.toBeNull()
    if (missEssential) {
      expect(dependent?.readiness?.status).toBe('blocked')
      return
    }
    expect(dependent?.readiness).toBeUndefined()
    if (rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
      if (!response || response.scopeKind !== 'v2' || !execution) throw new Error('Missing sealed application evidence')
      vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
      expect(await read()).toEqual(dependent)
      await t.run(ctx => ctx.db.patch(ids.objectiveId, { assessmentContract: { ...CONTRACT_V2, essentialCriterionKeys: ['numeric-result'] } }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(ids.objectiveId, { assessmentContract: CONTRACT_V2 }))
      await t.run(ctx => ctx.db.patch(attempt._id, { assessmentPins: undefined }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(attempt._id, { assessmentPins: attempt.assessmentPins }))
      await t.run(ctx => ctx.db.patch(attempt._id, { criterionResultsJson: '[]' }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(attempt._id, { criterionResultsJson: attempt.criterionResultsJson }))
      await t.run(ctx => ctx.db.patch(attempt._id, { allEssentialCriteriaMet: undefined }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(attempt._id, { allEssentialCriteriaMet: true }))
      await t.run(ctx => ctx.db.patch(response._id, { assessmentContractDigest: sha256LearnDigest(CONTRACT_V1) }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(response._id, { assessmentContractDigest: response.assessmentContractDigest }))
      await t.run(ctx => ctx.db.patch(execution._id, { frozenConfiguration: { ...execution.frozenConfiguration, snapshot: '{}' } }))
      expect((await read())?.readiness?.status).toBe('blocked')
      await t.run(ctx => ctx.db.patch(execution._id, { frozenConfiguration: execution.frozenConfiguration }))
      expect(await read()).toEqual(dependent)
      const summary = () => t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, OWNER.tokenIdentifier, {
        studySessionId, learningVoidId: ids.voidId, blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: objectiveId,
      }))
      const jobId = await t.run(async (ctx) => {
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId: ids.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(studySessionId, {
          status: 'planned', teachingPurpose: 'first_lesson', followUpReason: 'initial_sequence', workloadTreatment: 'standard',
          scheduledEndAt: Date.now() + 30 * 60_000, effectiveDurationMinutes: 30, originalEstimatedMinutes: 30,
        })
        return await seedGenerationJob(ctx, { ...ids, objectiveId, sessionId: studySessionId }, 'dependent')
      })
      control.generateCompletionMock.mockClear()
      simulateProviders(CONTRACT_V1, 'dependent')
      const generated = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId, expectedRevision: 1,
      })
      expect(generated, (await t.run(ctx => ctx.db.get(jobId)))?.terminalReason).toMatchObject({ status: 'ready' })
      const payload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content)
      expect(payload.brief.prerequisites).toMatchObject([{ proofAvailability: 'available', proofRevision: attempt.masteryRecordRevision }])
      expect(await read()).toMatchObject({ status: 'ready', content: { revision: 1 } })
      const startDependent = () => owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start-dependent-lesson',
      })
      const before = await summary()
      expect(before.prerequisites).toMatchObject([{ proofAvailability: 'available', proofRevision: attempt.masteryRecordRevision }])
      const { promptBlock, support } = await t.run(async (ctx) => ({
        promptBlock: (await ctx.db.query('sessionContentBlocks').take(16)).find(row => row.kind === 'independent_application')!,
        support: (await ctx.db.query('learnClaimSupports').first())!,
      }))
      const assertRevoked = async () => {
        expect(await read()).toMatchObject({ readiness: { status: 'blocked' }, content: null })
        expect(await startDependent()).toMatchObject({ status: 'blocked' })
        const after = await summary()
        expect(after.prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
        expect(after.readinessProofDigest).not.toBe(before.readinessProofDigest)
      }
      const changed = 'A different challenge'
      await t.run(ctx => ctx.db.patch(promptBlock._id, { content: changed, canonicalTextDigest: sha256LearnDigest(changed) }))
      await assertRevoked()
      await t.run(ctx => ctx.db.patch(promptBlock._id, { content: promptBlock.content, canonicalTextDigest: promptBlock.canonicalTextDigest }))
      await t.run(ctx => ctx.db.patch(support._id, { verifierVersion: 'changed-verifier' }))
      await assertRevoked()
      await t.run(ctx => ctx.db.patch(support._id, { verifierVersion: support.verifierVersion }))
      await t.run(ctx => ctx.db.patch(ids.sourceSnapshotId, { recordRevision: 2 }))
      await assertRevoked()
      await t.run(ctx => ctx.db.patch(ids.sourceSnapshotId, { recordRevision: 1 }))
      await t.run(ctx => ctx.db.patch(execution._id, { invalidatedAt: Date.now() }))
      await assertRevoked()
      await t.run(ctx => ctx.db.patch(execution._id, { invalidatedAt: undefined }))
      expect(await summary()).toEqual(before)
      expect(await startDependent()).toMatchObject({ status: 'in_progress' })
    }
  })

  test('keeps the closed baseline when certification or routing is absent and seals Phase C when enabled', async () => {
    const { t, owner, ids, published, request } = await publish(CONTRACT_V1, 'off-mode')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)).toMatchObject({
      status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['baseline_scorer_unavailable'],
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.catalogId, { measurementCapability: { enabled: true } })
    })
    const bind = () => owner.run(async ctx => bindSessionApplication(ctx, OWNER.tokenIdentifier,
      (await ctx.db.get(ids.sessionId))!, (await ctx.db.get(published._id))!, 'today'))
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    await t.run(ctx => ctx.db.patch(published._id, { providerModel: 'openai/gpt-4o-mini', modelRoutingVersion: undefined }))
    await expect(owner.mutation(api.learnV2Mastery.openIndependentApplication, request))
      .rejects.toThrow('Published scorer is outside the closed baseline inventory')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
    await expect(bind()).rejects.toThrow('Published scorer is outside the closed baseline inventory')
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    const id = await bind()
    expect(await t.run(ctx => ctx.db.get(id!))).toMatchObject({ scoringBinding: (await sealOpenWeightR5ScorerConfiguration())!.binding })
  })

  test('rejects an undeclared essential key before dispatch', async () => {
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: { ...CONTRACT_V2, essentialCriterionKeys: ['undeclared'] }, tag: 'invalid',
    })
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test('enforces full scoring-evidence boundary on v2 applications before scoring commit', async () => {
    const { t, owner, published, request } = await publish(CONTRACT_V2, 'scoring-evidence')
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'scoring-evidence-accept',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Dividing momentum by total mass gives 1 m/s.' },
          confidence: 4,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    const { support, promptBlock } = await t.run(async (ctx) => ({
      support: (await ctx.db.query('learnClaimSupports').first())!,
      promptBlock: (await ctx.db.query('sessionContentBlocks').take(16)).find(b => b.kind === 'independent_application')!,
    }))

    // Mutate support verifierVersion -> scoring fails closed without committing mastery.
    await t.run(ctx => ctx.db.patch(support._id, { verifierVersion: 'tampered.verifier.v9' }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'score-tampered-support',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    await t.run(ctx => ctx.db.patch(support._id, { verifierVersion: support.verifierVersion }))

    // Mutate content verificationReceipt -> scoring fails closed.
    await t.run(ctx => ctx.db.patch(published._id, { verificationReceipt: undefined }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'score-tampered-receipt',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    await t.run(ctx => ctx.db.patch(published._id, { verificationReceipt: published.verificationReceipt }))

    // Mutate prompt block -> scoring fails closed.
    const alteredPrompt = 'Tampered independent application prompt.'
    await t.run(ctx => ctx.db.patch(promptBlock._id, { content: alteredPrompt, canonicalTextDigest: sha256LearnDigest(alteredPrompt) }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'score-tampered-prompt',
    })).rejects.toThrow(/Learn scoring (evidence|prompt) unavailable/)
    await t.run(ctx => ctx.db.patch(promptBlock._id, { content: promptBlock.content, canonicalTextDigest: promptBlock.canonicalTextDigest }))

    // Restoring live evidence allows scoring to commit cleanly.
    const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'score-restored-ok',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { feedbackCodes: ['pass'] } })
    assertNoV2RubricDisclosure(scored)
  })

  test('publishes and scores the v2 rubric end-to-end under the Phase E ladder policy with ladder-authoritative readiness across admission, Brief, and open', async () => {
    const { t, owner, ids, request, published } = await publish(CONTRACT_V2, 'ladder-0', { treatment: true })
    expect(published.teachingExecutionRef).toEqual(PHASE_E_EPOCH.ref)
    const userId = OWNER.tokenIdentifier
    const epoch = { teachingExecutionRef: PHASE_E_EPOCH.ref }
    const tagCounter = { value: 0 }

    // Create a dependent objective B with prerequisite A (ids.objectiveId) and a started session for B
    // under the active Phase E epoch to prove Admission, Brief, and Open all derive readiness from the ladder.
    const dep = await t.run(async (ctx) => {
      const now = Date.now()
      const depObjectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId: ids.blueprintRevisionId, order: 1,
        title: 'Elastic Collision Synthesis', capability: 'Combine momentum and kinetic energy conservation',
        depth: 'working', estimatedMinutes: 30, assessmentContract: CONTRACT_V2,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId, blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: depObjectiveId, prerequisiteObjectiveId: ids.objectiveId,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId, objectiveId: depObjectiveId, sourceSnapshotId: ids.sourceSnapshotId, coverage: 'strong',
      })
      const depSessionId = await ctx.db.insert('studySessions', {
        userId, ...epoch, studyPlanRevisionId: ids.planRevisionId, primaryObjectiveId: depObjectiveId,
        status: 'planned', revision: 1, scheduledStartAt: now + 27 * HOUR_MS, scheduledEndAt: now + 28 * HOUR_MS,
        timezone: 'UTC', placementKind: 'learning', teachingPurpose: 'first_lesson', followUpReason: 'initial_sequence',
        workloadTreatment: 'standard', effectiveDurationMinutes: 30, originalEstimatedMinutes: 30,
      })
      const depJobId = await seedGenerationJob(ctx, { ...ids, objectiveId: depObjectiveId, sessionId: depSessionId }, 'dep-ladder', { ...epoch })
      return { depObjectiveId, depSessionId, depJobId }
    })

    const readAdmission = () => t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
      studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))
    const readBriefSummary = () => t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, userId, {
      studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))

    // All 3 passes execute through real registered Phase D generation -> start -> open -> accept -> score.
    const publishedContentIds: Id<'sessionContent'>[] = [published._id]
    for (const [index, hours] of [0, 1, 26].entries()) {
      // For the 3rd delayed test-only check (index === 2), teach/complete formative work at +1.5h,
      // then advance to +26h so both the 24h independent delay and 24h teaching-to-test gap hold.
      vi.setSystemTime(BASE_NOW + (index === 2 ? 1.5 : hours) * HOUR_MS)
      let current = request
      if (index > 0) {
        const { sessionId, jobId } = await t.run(async (ctx) => {
          const now = Date.now()
          const sessionId = await ctx.db.insert('studySessions', {
            userId, ...epoch, studyPlanRevisionId: ids.planRevisionId, primaryObjectiveId: ids.objectiveId,
            status: 'planned', revision: 1, scheduledStartAt: now, scheduledEndAt: now + HOUR_MS,
            timezone: 'UTC', placementKind: index === 2 ? 'review' : 'learning',
            teachingPurpose: index === 2 ? 'review' : 'first_lesson',
            followUpReason: index === 2 ? 'scheduled_review' : 'initial_sequence',
            workloadTreatment: 'standard', effectiveDurationMinutes: 30, originalEstimatedMinutes: 30,
          })
          const jobId = await seedGenerationJob(ctx, { ...ids, sessionId }, `ladder-gen-${index}`, {
            ...epoch,
            purpose: index === 2 ? 'review' : 'first_lesson',
            followUpReason: index === 2 ? 'scheduled_review' : 'initial_sequence',
          })
          return { sessionId, jobId }
        })
        simulateProviders(CONTRACT_V2, `ladder-followup-${index}`, false, undefined, 'surface', { tagCounter })
        const genRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
          tokenIdentifier: userId, jobId, expectedRevision: 1,
        })
        expect(genRes, (await t.run(ctx => ctx.db.get(jobId)))?.terminalReason).toMatchObject({ status: 'ready' })
        const followupContent = (await t.run(ctx => ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q =>
            q.eq('userId', userId).eq('studySessionId', sessionId)).unique()))!
        expect(followupContent.verificationReceipt).toBeDefined()
        expect(JSON.parse(followupContent.assessmentRubricSnapshot!)).toEqual(CONTRACT_V2)
        publishedContentIds.push(followupContent._id)
        expect(await owner.mutation(api.learnV2Teaching.startStudySession, {
          contract, studySessionId: sessionId, expectedSessionRevision: 2,
          expectedContentRevision: followupContent.revision, idempotencyKey: `start-ladder-followup-${index}`,
        })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
        const started = await seedSyntheticFormativeAndNoveltyPrerequisites(t, { ...ids, sessionId }, followupContent._id)
        if (index === 2) {
          vi.setSystemTime(BASE_NOW + hours * HOUR_MS)
          await t.run(ctx => ctx.db.patch(sessionId, {
            placementKind: 'retained_review',
            scheduledStartAt: BASE_NOW + hours * HOUR_MS,
            scheduledEndAt: BASE_NOW + (hours + 1) * HOUR_MS,
          }))
        }
        current = {
          ...request, studySessionId: sessionId, expectedSessionRevision: started.sessionRevision,
          candidateCaseRef: started.candidateCaseRef, idempotencyKey: `ladder-followup-open-${index}`,
          teachingEpisodeId: `episode-followup-${index}`,
        }
      }
      const opened = await t.run(ctx => openIndependentApplicationForOwner(ctx, userId, current, createVersionedTeachingTxGuard(contract)))
      if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
        contract,
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `ladder-application-${index}`,
          response: {
            target: { assessmentOpportunityId: opened.assessmentOpportunityId }, expectedRevision: opened.revision,
            payload: { kind: 'text', text: 'No external force acts. Combining the masses gives a speed of 1 m/s.' }, confidence: 5,
          },
        },
      })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
      const score = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
        contract, version: 'learn-v2.public-api.v1', submissionId: accepted.receipt.submissionId, idempotencyKey: `ladder-scoring-${index}`,
      })
      expect(score).toMatchObject({ status: 'ok', scoring: { status: 'scored' } })
      assertNoV2RubricDisclosure(score)
      const ladder = await t.run(ctx => getMasteryLadderStateForScope(ctx, userId, ids.blueprintRevisionId, ids.objectiveId))
      expect(ladder.record).toMatchObject({ evidenceAvailability: 'available', liveReadiness: index === 2 })
      expect(ladder.record?.independentBasis).toHaveLength(index + 1)

      // After passes 1 and 2, masteryRecords may already show 'independent',
      // yet BOTH Admission and Learner Brief MUST stay blocked until ladder liveReadiness is true!
      const admission = await readAdmission()
      const briefSummary = await readBriefSummary()
      if (index < 2) {
        expect(admission.readiness.status).toBe('blocked')
        expect(briefSummary.prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
      }
      else {
        expect(admission.readiness.status).toBe('ready')
        expect(briefSummary.prerequisites).toMatchObject([{
          proofAvailability: 'available',
          proofRevision: ladder.record!.recordRevision,
        }])
      }
    }

    // Generate, publish, start, and open dependent objective B through real registered treatment path!
    vi.setSystemTime(BASE_NOW + 27 * HOUR_MS)
    simulateProviders(CONTRACT_V2, 'dep-ladder', false, undefined, 'surface', { tagCounter })
    const depGen = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: userId, jobId: dep.depJobId, expectedRevision: 1,
    })
    expect(depGen, (await t.run(ctx => ctx.db.get(dep.depJobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    const depContent = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', userId).eq('studySessionId', dep.depSessionId)).unique()))!
    expect(await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract, studySessionId: dep.depSessionId, expectedSessionRevision: 2,
      expectedContentRevision: depContent.revision, idempotencyKey: 'start-dep-ladder',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    const depStarted = await seedSyntheticFormativeAndNoveltyPrerequisites(t, {
      ...ids, objectiveId: dep.depObjectiveId, sessionId: dep.depSessionId,
    }, depContent._id)

    // Mutate live evidence on basis attempt #2 -> Admission, Brief, AND openIndependentApplication ALL immediately block!
    const basis2Support = (await t.run(async (ctx) => {
      const claim = (await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', publishedContentIds[1]!)).first())!
      return (await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).first())!
    }))
    await t.run(ctx => ctx.db.patch(basis2Support._id, { verifierVersion: 'revoked.verifier.v9' }))
    expect((await readAdmission()).readiness.status).toBe('blocked')
    expect((await readBriefSummary()).prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
    const depBlockedOpen = await t.run(ctx => openIndependentApplicationForOwner(ctx, userId, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: 'open-dep-ladder-blocked',
      studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
      expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: 'ep-dep-blocked',
      candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
    }, createVersionedTeachingTxGuard(contract)))
    expect(depBlockedOpen).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // Restore basis attempt #2 -> Admission, Brief, AND openIndependentApplication ALL succeed!
    await t.run(ctx => ctx.db.patch(basis2Support._id, { verifierVersion: basis2Support.verifierVersion }))
    expect((await readAdmission()).readiness.status).toBe('ready')
    const depOpened = await t.run(ctx => openIndependentApplicationForOwner(ctx, userId, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: 'open-dep-ladder-ok',
      studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
      expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: 'ep-dep-ok',
      candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
    }, createVersionedTeachingTxGuard(contract)))
    expect(depOpened).toMatchObject({ status: 'opened' })
  })
})
