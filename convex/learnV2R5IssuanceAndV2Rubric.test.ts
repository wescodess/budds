/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { anyApi, type ApiFromModules } from 'convex/server'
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
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import {
  OPAQUE_V2_CRITERION_ID_RE,
  buildLearnGenerationProviderPayload,
  deriveOpaqueAssessmentCriterionId,
  sha256LearnDigest,
} from '../shared/learn-v2-learner-brief'
import {
  LEARN_V2_GENERATOR_VERSION_V2,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  issueServerLearnV2CaseAlias,
  issueServerLearnV2SurfaceId,
  normalizeAndValidateHeldOutApplicationOutput,
  normalizeLearnV2SessionContentV2ProviderOutput,
  validateLearnV2TeachingCandidateV2,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import {
  LEARN_V2_HELD_OUT_APPLICATION_JSON_SCHEMA,
  LEARN_V2_TEACHING_ONLY_GENERATOR_JSON_SCHEMA,
  buildFrozenGenerationRequest,
  buildFrozenHeldOutApplicationRequest,
} from './lib/learnV2GenerationPayload'
import { buildFrozenPublicationVerificationRequest } from './lib/learnV2PublicationVerification'
import { resolveLearnModelRoute, snapshotLearnModelRouteForDispatch } from '../server/utils/learn-model-router'
import type { LearnTeachingSurfaceRole } from '../shared/learn-v2-formative'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
} from '../shared/learn-v2-formative'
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
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { readSessionPrerequisiteReadiness } from './lib/learnV2PrerequisiteReadiness'
import { openIndependentApplicationForOwner } from './lib/learnV2ApplicationAuthority'
import { readBoundV2ApplicationProof } from './lib/learnV2ApplicationProof'
import { measurementSupportPins } from './lib/learnV2MeasurementEvidenceReads'
import { prepareSavedLearnModelScoring, verifyCommittedLearnScoringReceipt } from './lib/learnV2MeasurementScoring'
import { createVersionedTeachingTxGuard } from './lib/learnV2TeachingSlice5Guards'
import { getMasteryLadderStateForScope } from './lib/learnV2MasteryLadder'
import {
  MEASUREMENT_HARNESS_VERSION,
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
  readMeasurementCorpusDigestForCatalog,
} from './lib/learnV2MeasurementItems'
import { deleteMeasurementVoidBatch } from './lib/learnV2MeasurementRetention'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import { equalGroupsTeachingSolution } from './lib/learnV2EqualGroupsPack'
import { LEARN_ARTIFACT_CASE_IDENTITY_VERSION } from '../shared/learn-v2-artifact-lineage'
import { syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { canonicalizeMeasurementItemPins } from '../tests/fixtures/learn-v2-measurement-storage'

// Deliberately NO mock on ./lib/learnV2MeasurementScorerInventory:
// all tests execute against the real production closed M1 baseline inventory.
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
  delivery: undefined as boolean | undefined,
  enrollment: undefined as boolean | undefined,
  phaseDAdmission: true,
  phaseDCanvasAdmission: false,
  protocol: null as unknown,
  epochs: new Map<string, LearnTeachingEpoch>(),
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse | ScoringGenerateResponse>>(),
}))

vi.mock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => (control.protocol ?? actual.getFrozenLearnMeasurementProtocol()) as ReturnType<typeof actual.getFrozenLearnMeasurementProtocol>,
  }
})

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
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() { return control.phaseDAdmission },
      get phaseDCanvasAdmission() { return control.phaseDCanvasAdmission },
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get enrollment() { return control.enrollment ?? control.measurement },
      get responses() { return control.measurement },
      get scoring() { return control.measurement },
      get delivery() { return control.delivery ?? control.measurement },
      todayCanvasChecks: false,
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
  includeCanonicalTextDigest?: boolean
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
    ...(spec.includeCanonicalTextDigest ? { canonicalTextDigest: sha256LearnDigest(canonicalText) } : {}),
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
  omitApplicationSurface?: boolean
  practicePromptText?: string
  includeServerMetadata?: boolean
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
  const includeCanonicalTextDigest = opts.includeServerMetadata === true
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
        includeCanonicalTextDigest,
      }),
      buildSurface({
        role: 'retrieval_guide', targetObjectiveAlias: opts.retrieval.objectiveAlias, caseAlias: null, claimOrders: [2],
        body: makeMarkdownBody('Momentum remains constant without external impulse.', [2]),
        comparisonGuide: { feedbackMode: 'reference_comparison', evaluationStatus: 'not_evaluated', essentialPoints: ['No net external impulse.'] },
        includeCanonicalTextDigest,
      }),
    ] : []),
    buildSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`${opts.echo ?? ''}Before checking the rule, predict how total momentum changes when two carts lock together (${tag}).`, [0]),
      includeCanonicalTextDigest,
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
      includeCanonicalTextDigest,
    }),
    buildSurface({
      role: 'explanation_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`In an isolated collision (${tag}), internal impulse pairs cancel so total momentum remains invariant.`, [0]),
      includeCanonicalTextDigest,
    }),
    buildSurface({
      role: 'worked_example_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_worked_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Worked Case A (${tag}): A 2 kg freight trolley rolling at 5 m/s couples with a stationary 3 kg barge trolley on frictionless rails; initial momentum is 10 kg m/s so final velocity is 2 m/s.`, [0]),
      includeCanonicalTextDigest,
    }),
    buildSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.practicePromptText
          ?? `Faded Practice P (${tag}): A 4 kg harbor sled sliding at 4.5 m/s links with a 2 kg resting sled on ice. Step 1 gives 18 kg m/s initial momentum; Step 2 gives 6 kg combined mass. Complete Step 3 to determine the shared velocity.`,
        [0],
      ),
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
      includeCanonicalTextDigest,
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
      includeCanonicalTextDigest,
    }),
    ...(!opts.omitApplicationSurface ? [
      buildSurface({
        role: 'independent_application_prompt',
        targetObjectiveAlias: opts.primaryObjectiveAlias,
        caseAlias: `case_app_${tag}`,
        claimOrders: [0],
        body: makeMarkdownBody(`Independent Application B (${tag}): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.`, [0]),
        includeCanonicalTextDigest,
      }),
    ] : []),
    buildSurface({
      role: 'teach_back_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Teach-back (${tag}): Summarize in your own words when momentum conservation fails across a system boundary.`, [0]),
      includeCanonicalTextDigest,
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
      includeCanonicalTextDigest,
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
    ...(opts.includeServerMetadata ? { generatorVersion: LEARN_V2_GENERATOR_VERSION_V2 } : {}),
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

function makeHeldOutApplicationCandidate(opts: {
  primaryObjectiveAlias: string
  primarySourceAlias: string
  purpose?: 'first_lesson' | 'remediation' | 'review'
  tag: string
  promptText?: string
  caseAlias?: string
  surfaceId?: string
  includeServerMetadata?: boolean
}) {
  const promptText = opts.promptText
    ?? `Independent Application B (${opts.tag}): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.`
  const surface = buildSurface({
    role: 'independent_application_prompt',
    targetObjectiveAlias: opts.primaryObjectiveAlias,
    caseAlias: opts.caseAlias ?? `case_app_${opts.tag}`,
    claimOrders: [0],
    body: makeMarkdownBody(promptText, [0]),
    includeCanonicalTextDigest: opts.includeServerMetadata === true,
  })
  if (opts.surfaceId !== undefined) {
    surface.surfaceId = opts.surfaceId
  }
  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    ...(opts.includeServerMetadata ? { generatorVersion: LEARN_V2_GENERATOR_VERSION_V2 } : {}),
    purpose: opts.purpose ?? ('first_lesson' as const),
    primaryObjectiveId: opts.primaryObjectiveAlias,
    surface,
    claims: [{
      order: 0,
      claim: `Held-out application grounding: total linear momentum is conserved in an isolated system with zero net external force (${opts.tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    }],
  }
}

function buildPassingVerifierContentFromRequest(verifierParams: GenerateParams): string {
  const userPayload = JSON.parse(verifierParams.messages[1]!.content) as {
    surfaceManifestDigest: string
    retrievalCheck: { targetObjectiveAlias: string } | null
    remediationCheck: { basisAlias: string, predecessorContentDigest: string } | null
    applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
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
    applicationSeparationVerdict: userPayload.applicationSeparationCheck ? {
      decision: 'pass',
      applicationSurfaceId: userPayload.applicationSeparationCheck.applicationSurfaceId,
      applicationCanonicalTextDigest: userPayload.applicationSeparationCheck.applicationCanonicalTextDigest,
      holdsOutApplication: true,
      confidence: 0.95,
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
  routingEnabled?: boolean
} = {}) {
  const { sessionId, blueprintRevisionId, planRevisionId, objectiveId, sourceSnapshotId, voidId } = ids
  const now = Date.now()
  const purpose = epoch.purpose ?? 'first_lesson'
  const followUpReason = epoch.followUpReason ?? 'initial_sequence'
  const basisAttemptId = epoch.basisAttemptId ?? null
  const routed = epoch.routingEnabled !== false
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
    providerModel: routed ? 'mistralai/mistral-small-2603' : 'openrouter/anthropic/claude-d11-gen',
    ...(routed ? { modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION } : {}),
    providerPolicyVersion: 'learn-v2.session-content-provider.v1',
    createdAt: now,
    updatedAt: now,
  })
}

async function seedPhaseDSessionReadyForGeneration(opts: {
  rubric: LearnV2AssessmentContractV2 | typeof CONTRACT_V1
  tag: string
  treatment?: boolean
  routingEnabled?: boolean
  catalogMeasurementEnabled?: boolean
}) {
  const routed = opts.routingEnabled !== false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')
  vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, routed ? 'true' : 'false')
  vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, routed ? 'true' : 'false')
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
      measurementCapability: { enabled: opts.catalogMeasurementEnabled === true },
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

    const sourceUrl = `https://physics.example.org/momentum-${opts.tag}`
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: sourceUrl,
      canonicalUrl: sourceUrl,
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
      privateLocator: sourceUrl,
      contentHash: 'a'.repeat(64),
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

    const jobId = await seedGenerationJob(ctx, { sessionId, blueprintRevisionId, planRevisionId, objectiveId, sourceSnapshotId, voidId }, opts.tag, { ...epoch, routingEnabled: routed })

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
 * Completes all applicable pre-application formative stages on a started Phase D
 * session using ONLY registered public endpoints (`getFormativeStageState` ->
 * `acceptResponse` -> `deliverFormativeFeedback` -> `getFormativeFeedback`) on
 * the real server-provisioned `learnResponseSlots`, with zero synthetic slot,
 * feedback-grant, or case DB inserts.
 */
async function invokeGetFormativeStageState(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  args: {
    version: typeof LEARN_V2_FORMATIVE_PRACTICE_VERSION
    studySessionId: Id<'studySessions'>
    flow: 'today' | 'canvas'
  },
  treatment?: boolean,
) {
  if (treatment) {
    const wrapped = await owner.query(api.learnV2Teaching.getFormativeStageState, { contract, ...args })
    expect(wrapped.status, JSON.stringify(wrapped)).toBe('ok')
    if (wrapped.status !== 'ok') throw new Error(JSON.stringify(wrapped))
    return wrapped.result
  }
  return await owner.query(api.learnV2Responses.getFormativeStageState, args)
}

async function invokeDeliverFormativeFeedback(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  args: {
    version: typeof LEARN_V2_FORMATIVE_FEEDBACK_VERSION
    idempotencyKey: string
    responseSlotId: Id<'learnResponseSlots'>
    expectedSlotRevision: number
    flow: 'today' | 'canvas'
  },
  treatment?: boolean,
) {
  if (treatment) {
    const wrapped = await owner.mutation(api.learnV2Teaching.deliverFormativeFeedback, { contract, ...args })
    expect(wrapped.status, JSON.stringify(wrapped)).toBe('ok')
    if (wrapped.status !== 'ok') throw new Error(JSON.stringify(wrapped))
    return wrapped.result
  }
  return await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, args)
}

async function invokeGetFormativeFeedback(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  args: {
    version: typeof LEARN_V2_FORMATIVE_FEEDBACK_VERSION
    responseSlotId: Id<'learnResponseSlots'>
    flow: 'today' | 'canvas'
  },
  treatment?: boolean,
) {
  if (treatment) {
    const wrapped = await owner.query(api.learnV2Teaching.getFormativeFeedback, { contract, ...args })
    expect(wrapped.status, JSON.stringify(wrapped)).toBe('ok')
    if (wrapped.status !== 'ok') throw new Error(JSON.stringify(wrapped))
    return wrapped.result
  }
  return await owner.query(api.learnV2Responses.getFormativeFeedback, args)
}

async function invokeOpenIndependentApplication(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  args: {
    version: typeof LEARN_V2_OPEN_APPLICATION_VERSION
    idempotencyKey: string
    studySessionId: Id<'studySessions'>
    expectedSessionRevision: number
    expectedContentRevision: number
    teachingEpisodeId: string
    candidateCaseRef: string
    flow: 'today' | 'canvas'
  },
  treatment?: boolean,
) {
  if (treatment) {
    const wrapped = await owner.mutation(api.learnV2Teaching.openIndependentApplication, { contract, ...args })
    expect(wrapped.status, JSON.stringify(wrapped)).toBe('ok')
    if (wrapped.status !== 'ok') throw new Error(JSON.stringify(wrapped))
    return wrapped.result
  }
  return await owner.mutation(api.learnV2Mastery.openIndependentApplication, args)
}

async function invokeGetIndependentApplicationPrompt(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  args: {
    studySessionId: Id<'studySessions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    flow: 'today' | 'canvas'
  },
  treatment?: boolean,
) {
  if (treatment) {
    const wrapped = await owner.query(api.learnV2Teaching.getIndependentApplicationPrompt, { contract, ...args })
    expect(wrapped.status, JSON.stringify(wrapped)).toBe('ok')
    if (wrapped.status !== 'ok') throw new Error(JSON.stringify(wrapped))
    return wrapped.result
  }
  return await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, args)
}

async function completeRegisteredFormativeStages(
  owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
  params: {
    studySessionId: Id<'studySessions'>
    sessionContentId: Id<'sessionContent'>
    sessionRevision: number
    contentRevision: number
    treatment?: boolean
    tag: string
  },
) {
  const initialStageState = await invokeGetFormativeStageState(owner, {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: params.studySessionId,
    flow: 'today',
  }, params.treatment)
  expect(initialStageState.status, JSON.stringify(initialStageState)).toBe('available')
  if (initialStageState.status !== 'available') {
    throw new Error(`Expected available formative stage state: ${JSON.stringify(initialStageState)}`)
  }
  expect(initialStageState.applicationReady).toBe(false)

  const preApplicationStages: ReadonlyArray<'retrieval' | 'prediction' | 'practice'> =
    initialStageState.retrievalApplicability === 'selected'
      ? ['retrieval', 'prediction', 'practice']
      : ['prediction', 'practice']

  for (const stage of preApplicationStages) {
    const slotId = initialStageState.formativeSlots.find(s => s.stage === stage)?.responseSlotId
    expect(slotId, `missing server-provisioned ${stage} slot`).toBeDefined()
    if (!slotId) throw new Error(`Missing provisioned ${stage} slot`)

    const submission = {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `reg-formative-accept-${params.tag}-${stage}`.slice(0, 128),
      response: {
        target: { responseSlotId: slotId },
        expectedRevision: 1,
        payload: { kind: 'text' as const, text: `Registered learner formative response for ${stage} (${params.tag}).` },
      },
    }
    if (params.treatment) {
      const accepted = await owner.mutation(api.learnV2Teaching.acceptResponse, { contract, submission })
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ status: 'ok', receipt: { kind: 'accepted', revision: 2 } })
    }
    else {
      const accepted = await owner.mutation(api.learnV2Responses.acceptResponse, submission)
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ kind: 'accepted', revision: 2 })
    }

    const delivered = await invokeDeliverFormativeFeedback(owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `reg-formative-grant-${params.tag}-${stage}`.slice(0, 128),
      responseSlotId: slotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }, params.treatment)
    expect(delivered, JSON.stringify(delivered)).toMatchObject({ status: 'granted', receipt: { stage, responseSlotId: slotId } })

    const readBack = await invokeGetFormativeFeedback(owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: slotId,
      flow: 'today',
    }, params.treatment)
    expect(readBack.status, JSON.stringify(readBack)).toBe('available')
  }

  const closedStageState = await invokeGetFormativeStageState(owner, {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: params.studySessionId,
    flow: 'today',
  }, params.treatment)
  expect(closedStageState.status).toBe('available')
  if (closedStageState.status !== 'available') {
    throw new Error(`Expected closed formative stage state: ${JSON.stringify(closedStageState)}`)
  }
  expect(closedStageState.applicationReady).toBe(true)

  // Advance virtual clock strictly past formative acceptance timestamps so subsequent
  // application submissions sort strictly newer than formative responses in Brief observations.
  vi.advanceTimersByTime(1_000)

  return {
    sessionRevision: params.sessionRevision,
    contentRevision: params.contentRevision,
    candidateCaseRef: `case:${params.sessionContentId}:${params.contentRevision}`,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  control.hasPhaseE = false
  control.measurement = true
  control.delivery = undefined
  control.enrollment = undefined
  control.phaseDAdmission = true
  control.phaseDCanvasAdmission = false
  control.protocol = null
  control.epochs.clear()
  control.generateCompletionMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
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
    includeApplicationInCall1?: boolean
    tagCounter?: { value: number }
    mutateCandidate?: (candidate: ReturnType<typeof makePhaseDCandidate>) => void
    mutateTeachingResponse?: (response: GenerateResponse) => void
    practicePromptText?: string
    heldOutPromptText?: string
    mutateHeldOutApplication?: (appCandidate: ReturnType<typeof makeHeldOutApplicationCandidate>) => void
    mutateHeldOutResponse?: (response: GenerateResponse, lastTeachingResponseId: string | null) => void
    mutateVerifierEnvelope?: (envelope: Record<string, unknown>) => void
    onAfterTeachingCall?: () => Promise<void> | void
    onAfterHeldOutCall?: () => Promise<void> | void
    onAfterVerifierCall?: () => Promise<void> | void
  },
) {
  let genIndex = 0
  let lastEffectiveTag = tag
  let lastTeachingResponseId: string | null = null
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
    if (!parsed || (!('brief' in parsed) && !('entailmentPairs' in parsed) && parsed.callKind !== 'held_out_application')) {
      return makeScoringResponse(`score-${tag}-${call}`, params.model,
        rubric.criteria.map(({ key }) => ({ key, awarded: !missEssential || key !== 'system-boundary' })),
        missEssential ? ['missing_required_step'] : [])
    }
    if ('entailmentPairs' in parsed) {
      const verifierEnvelope = JSON.parse(buildPassingVerifierContentFromRequest(params)) as Record<string, unknown>
      options?.mutateVerifierEnvelope?.(verifierEnvelope)
      await options?.onAfterVerifierCall?.()
      return {
        id: `verifier-${tag}-${call}`, model: params.model,
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(verifierEnvelope) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
      }
    }
    if (parsed.callKind === 'held_out_application') {
      const appPayload = parsed as {
        purpose?: 'first_lesson' | 'remediation' | 'review'
        primaryObjective: { alias: string }
        primarySources: Array<{ alias: string }>
      }
      const appCandidate = makeHeldOutApplicationCandidate({
        primaryObjectiveAlias: appPayload.primaryObjective.alias,
        primarySourceAlias: appPayload.primarySources[0]!.alias,
        purpose: appPayload.purpose ?? 'first_lesson',
        tag: lastEffectiveTag,
        ...(options?.heldOutPromptText !== undefined ? { promptText: options.heldOutPromptText } : {}),
      })
      options?.mutateHeldOutApplication?.(appCandidate)
      const appResponse: GenerateResponse = {
        id: `heldout-${lastEffectiveTag}-${call}`,
        model: params.model,
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(appCandidate) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 90, completion_tokens: 140, total_tokens: 230 },
      }
      options?.mutateHeldOutResponse?.(appResponse, lastTeachingResponseId)
      await options?.onAfterHeldOutCall?.()
      return appResponse
    }
    genIndex += 1
    const effectiveTag = options?.tagCounter
      ? `${tag}-${++options.tagCounter.value}`
      : genIndex === 1 ? tag : `${tag}-${genIndex}`
    lastEffectiveTag = effectiveTag
    const payload = parsed as {
      purpose?: 'first_lesson' | 'remediation' | 'review'
      brief: {
        goal: { primaryObjective: { alias: string } }
        retrievalTarget: { status: 'selected', objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } } | { status: string }
        remediationDirective?: { basisAlias: string, repairStrategy: string, priorInstructionRef?: { failedCaseAlias: string | null } | null } | null
      }
      assessmentContract: { version?: string, instructions: string, criteriaKeys?: string[] }
      primarySources: Array<{ alias: string }>
    }
    const isSeparatedV2 = payload.assessmentContract.version === LEARN_V2_ASSESSMENT_V2_VERSION
    const remediationDirective = payload.brief.remediationDirective ?? null
    const candidate = makePhaseDCandidate({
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
      omitApplicationSurface: isSeparatedV2 && !options?.includeApplicationInCall1,
      ...(options?.practicePromptText !== undefined ? { practicePromptText: options.practicePromptText } : {}),
      // On v2, teaching generation physically separates the held-out assessment rubric (null) and independent_application_prompt.
      rubric: isSeparatedV2 ? null : rubric,
      injectRubric: options?.injectRubric,
      injectExtraTopLevel: options?.injectExtraTopLevel,
      injectExtraOnSurface: options?.injectExtraOnSurface,
      remediationManifest: payload.purpose === 'remediation' && remediationDirective
        ? {
            basisAttemptId: remediationDirective.basisAlias,
            repairStrategy: remediationDirective.repairStrategy,
            failedCaseAlias: remediationDirective.priorInstructionRef?.failedCaseAlias ?? null,
            changedSurfaceRoles: isSeparatedV2
              ? ['explanation_body', 'worked_example_body', 'practice_prompt']
              : ['explanation_body', 'worked_example_body', 'practice_prompt', 'independent_application_prompt'],
            changedClaimOrders: [0],
            changeSummary: `Rebuilt causal explanation and fresh transfer cases for ${effectiveTag}.`,
          }
        : null,
    })
    options?.mutateCandidate?.(candidate)
    const content = JSON.stringify(candidate)
    lastTeachingResponseId = `generation-${effectiveTag}-${call}`
    const teachResponse: GenerateResponse = {
      id: lastTeachingResponseId, model: params.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
    }
    options?.mutateTeachingResponse?.(teachResponse)
    await options?.onAfterTeachingCall?.()
    return teachResponse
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
  const { t, owner, ids, published, session } = await publishAndStart(rubric, tag, options)
  const started = await completeRegisteredFormativeStages(owner, {
    studySessionId: ids.sessionId,
    sessionContentId: published._id,
    sessionRevision: session.revision,
    contentRevision: published.revision,
    treatment: options.treatment,
    tag,
  })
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
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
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
      if (parsed.callKind === 'held_out_application') {
        const appContent = JSON.stringify(makeHeldOutApplicationCandidate({
          primaryObjectiveAlias: parsed.primaryObjective.alias,
          primarySourceAlias: parsed.primarySources[0].alias,
          tag: 'drift',
        }))
        return {
          id: 'heldout-drift', model: params.model,
          choices: [{ index: 0, message: { role: 'assistant', content: appContent }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 90, completion_tokens: 140, total_tokens: 230 },
        }
      }
      const content = JSON.stringify(makePhaseDCandidate({
        primaryObjectiveAlias: parsed.brief.goal.primaryObjective.alias,
        primarySourceAlias: parsed.primarySources[0].alias,
        omitApplicationSurface: true,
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
      includeServerMetadata: true,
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

  test('v2 remediation uses server-issued opaque criterion IDs, strips primary criterionOutcomes, and hides criterionResults after responses rollback', { timeout: 15_000 }, async () => {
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
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)

    const genPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content)
    const heldOutPayload = JSON.parse(control.generateCompletionMock.mock.calls[1]![0].messages[1]!.content)
    const verPayload = JSON.parse(control.generateCompletionMock.mock.calls[2]![0].messages[1]!.content)
    expect(heldOutPayload.callKind).toBe('held_out_application')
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
    for (const wirePayload of [genPayload, heldOutPayload, verPayload]) {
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
  ])('projects allowlisted generation contract without rubric disclosure for both v2 and v1 ($responseFormat, legacy=$legacy)', async ({ instructions, responseFormat, legacy }) => {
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
      expect(JSON.stringify(projection)).not.toContain(instructions)
      expect(JSON.stringify(projection)).not.toContain('accuracy application')
      assertNoV2RubricDisclosure(projection)
    }
    expect(payload.assessmentContract).toEqual({
      version: rubric.version, kind: rubric.kind, responseFormat: rubric.responseFormat,
      instructions: responseFormat === 'structured' ? 'Respond using the requested structured fields.' : 'Respond in a short text answer.',
    })
    for (const [params] of control.generateCompletionMock.mock.calls) {
      expect(params.messages[1]!.content).not.toContain(instructions)
      expect(params.messages[1]!.content).not.toContain('criteriaKeys')
      assertNoV2RubricDisclosure(JSON.parse(params.messages[1]!.content))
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
    const genCallsCount = rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION ? 3 : 2
    expect(control.generateCompletionMock.mock.calls.slice(genCallsCount).map(([p]) => p.model).sort())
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
    // Unreviewed proprietary/arbitrary models stay rejected by the closed M1 baseline inventory.
    await t.run(ctx => ctx.db.patch(published._id, { providerModel: 'openai/gpt-4.1-unreviewed', modelRoutingVersion: undefined }))
    await expect(owner.mutation(api.learnV2Mastery.openIndependentApplication, request))
      .rejects.toThrow('Published scorer is outside the closed baseline inventory')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
    await expect(bind()).rejects.toThrow('Published scorer is outside the closed baseline inventory')
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    const id = await bind()
    expect(await t.run(ctx => ctx.db.get(id!))).toMatchObject({ scoringBinding: (await sealOpenWeightR5ScorerConfiguration())!.binding })

    // Reviewed closed M1 baseline proprietary scorer (openai/gpt-4o-mini) opens cleanly when R5 certification is off.
    const baseline = await publish(CONTRACT_V1, 'closed-m1-baseline')
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    await baseline.t.run(ctx => ctx.db.patch(baseline.published._id, { providerModel: 'openai/gpt-4o-mini', modelRoutingVersion: undefined }))
    const opened = await baseline.owner.mutation(api.learnV2Mastery.openIndependentApplication, baseline.request)
    expect(opened).toMatchObject({ status: 'opened' })
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    expect(await baseline.t.run(ctx => ctx.db.get(opened.assessmentOpportunityId))).toMatchObject({
      scoringBinding: {
        kind: 'model',
        configurationId: 'learn-v2.m1-closed-beta.openai-gpt-4o-mini.v1',
        requestedModel: 'openai/gpt-4o-mini',
      },
    })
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

  test('publishes and scores the v2 rubric end-to-end under the Phase E ladder policy with ladder-authoritative readiness across admission, Brief, and open', { timeout: 20_000 }, async () => {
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
        const started = await completeRegisteredFormativeStages(owner, {
          studySessionId: sessionId,
          sessionContentId: followupContent._id,
          sessionRevision: 3,
          contentRevision: followupContent.revision,
          treatment: true,
          tag: `ladder-followup-${index}`,
        })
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
      const opened = await invokeOpenIndependentApplication(owner, current, true)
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
    const depStarted = await completeRegisteredFormativeStages(owner, {
      studySessionId: dep.depSessionId,
      sessionContentId: depContent._id,
      sessionRevision: 3,
      contentRevision: depContent.revision,
      treatment: true,
      tag: 'dep-ladder',
    })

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
    const depBlockedOpen = await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: 'open-dep-ladder-blocked',
      studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
      expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: 'ep-dep-blocked',
      candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
    }, true)
    expect(depBlockedOpen).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // Restore basis attempt #2 -> Admission, Brief, AND openIndependentApplication ALL succeed!
    await t.run(ctx => ctx.db.patch(basis2Support._id, { verifierVersion: basis2Support.verifierVersion }))
    expect((await readAdmission()).readiness.status).toBe('ready')
    const depOpened = await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: 'open-dep-ladder-ok',
      studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
      expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: 'ep-dep-ok',
      candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
    }, true)
    expect(depOpened).toMatchObject({ status: 'opened' })
  })

  test('Option A1: physically isolates Call 1 (teaching) and Call 2 (held-out application), fails closed on rogue Call 1/Call 2 output, and strictly withholds application before assessment opens', async () => {
    // 1. Clean separated v2 publication: verify exact physical boundaries on Call 1, Call 2, and Call 3 (verifier),
    //    AND strict pre-assessment withholding in getSessionContent + getSessionContentDelivery with 0 opportunities.
    const tag = 'a1-two-call-clean'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    simulateProviders(CONTRACT_V2, tag, false)
    const cleanResult = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(cleanResult, (await t.run(ctx => ctx.db.get(ids.jobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)

    // Call 1 (Teaching ONLY): ZERO independent_application_prompt in request payload, system prompt, OR jsonSchema, and ZERO private v2 rubric!
    const call1Params = control.generateCompletionMock.mock.calls[0]![0]
    const call1Serialized = JSON.stringify(call1Params)
    expect(call1Serialized).not.toContain('independent_application_prompt')
    expect(call1Serialized).not.toContain(CONTRACT_V2.instructions)
    for (const c of CONTRACT_V2.criteria) {
      expect(call1Serialized).not.toContain(c.key)
      expect(call1Serialized).not.toContain(c.description)
    }

    // Call 2 (Held-Out Application ONLY): physically isolated call with callKind='held_out_application',
    // ZERO Call 1 teaching content/worked example/modelContext/private v2 rubric!
    const call2Params = control.generateCompletionMock.mock.calls[1]![0]
    const call2Payload = JSON.parse(call2Params.messages[1]!.content) as Record<string, unknown>
    expect(call2Payload.callKind).toBe('held_out_application')
    expect(call2Payload).not.toHaveProperty('brief')
    expect(call2Payload).not.toHaveProperty('teachingSurfaces')
    expect(call2Payload).not.toHaveProperty('modelContext')
    const call2Serialized = JSON.stringify(call2Params)
    expect(call2Serialized).not.toContain('Worked Case A')
    expect(call2Serialized).not.toContain('freight trolley')
    expect(call2Serialized).not.toContain('harbor sled')
    expect(call2Serialized).not.toContain(CONTRACT_V2.instructions)
    for (const c of CONTRACT_V2.criteria) {
      expect(call2Serialized).not.toContain(c.key)
      expect(call2Serialized).not.toContain(c.description)
    }

    // Pre-assessment withholding with 0 assessment opportunities!
    expect(await t.run(ctx => ctx.db.query('learnAssessmentOpportunities').first())).toBeNull()
    const preQuery = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const preDelivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'a1-pre-assessment-withholding',
    })
    expect(preQuery).not.toBeNull()
    expect(preDelivery.value).not.toBeNull()
    for (const projection of [preQuery, preDelivery.value]) {
      const serialized = JSON.stringify(projection)
      expect(serialized).not.toContain('orbital docking pod')
      expect(serialized).not.toContain('300 kg satellite')
      expect(serialized).not.toContain('Held-out application grounding')
      const withheld = projection && typeof projection === 'object' && 'withheldSurfaces' in projection && Array.isArray(projection.withheldSurfaces)
        ? projection.withheldSurfaces as Array<{ role?: string, reasonCode?: string }>
        : []
      expect(withheld).toContainEqual(expect.objectContaining({ role: 'independent_application_prompt', reasonCode: 'not_delivered' }))
      if (projection && typeof projection === 'object' && 'blocks' in projection && Array.isArray(projection.blocks)) {
        expect(projection.blocks.some((b: { kind?: string, surfaceRole?: string }) =>
          b.kind === 'independent_application' || b.surfaceRole === 'independent_application_prompt')).toBe(false)
      }
    }

    // 2. Rogue Call 1 emitting an independent_application_prompt surface MUST fail closed BEFORE Call 2 or Verifier!
    const rogueCall1 = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'a1-rogue-call1-app' })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V2, 'a1-rogue-call1-app', false, undefined, 'surface', { includeApplicationInCall1: true })
    const rogue1Res = await rogueCall1.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: rogueCall1.ids.jobId, expectedRevision: 1,
    })
    expect(rogue1Res).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
    expect(await rogueCall1.t.run(ctx => ctx.db.get(rogueCall1.ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
    expect(await rogueCall1.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    expect(await rogueCall1.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: rogueCall1.ids.sessionId })).toBeNull()

    // 3. Rogue Call 2 injecting forbidden grading key, non-application role, OR reusing Call 1 responseId MUST fail closed BEFORE Verifier!
    for (const badCall2 of [
      {
        label: 'forbidden grading key in Call 2',
        opts: {
          mutateHeldOutApplication: (app: ReturnType<typeof makeHeldOutApplicationCandidate>) => {
            Object.assign(app, { assessmentRubric: CONTRACT_V2 })
          },
        },
      },
      {
        label: 'teaching surface role in Call 2',
        opts: {
          mutateHeldOutApplication: (app: ReturnType<typeof makeHeldOutApplicationCandidate>) => {
            ;(app.surface as { role: string }).role = 'worked_example_body'
          },
        },
      },
      {
        label: 'Call 2 reuses Call 1 responseId',
        opts: {
          mutateHeldOutResponse: (resp: GenerateResponse, teachingRespId: string | null) => {
            resp.id = teachingRespId ?? 'gen-collision'
          },
        },
      },
    ]) {
      const seeded = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: `a1-bad-c2-${badCall2.label.replace(/\W+/g, '-')}` })
      control.generateCompletionMock.mockClear()
      simulateProviders(CONTRACT_V2, 'a1-bad-c2', false, undefined, 'surface', badCall2.opts)
      const res = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.ids.jobId, expectedRevision: 1,
      })
      expect(['blocked', 'generation_failed'], badCall2.label).toContain(res.status)
      expect(control.generateCompletionMock, badCall2.label).toHaveBeenCalledTimes(2)
      expect(await seeded.t.run(ctx => ctx.db.query('sessionContent').first()), badCall2.label).toBeNull()
      expect(await seeded.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: seeded.ids.sessionId }), badCall2.label).toBeNull()
    }
  })

  test('Option A1: fails closed when pre-assessment surface or claim embeds the full held-out application prompt verbatim', async () => {
    const tag = 'a1-full-embed'
    const heldOutPrompt = `Independent Application B (${tag}): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.`
    for (const variant of ['prediction_prompt', 'teaching_claim'] as const) {
      const seeded = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: `${tag}-${variant}` })
      simulateProviders(CONTRACT_V2, `${tag}-${variant}`, false, undefined, 'surface', {
        mutateCandidate: (candidate) => {
          if (variant === 'prediction_prompt') {
            const pred = candidate.surfaces.find(s => s.role === 'prediction_prompt')!
            const text = `Predict first: ${heldOutPrompt}`
            pred.body = makeMarkdownBody(text, [0])
            pred.canonicalText = text
            pred.canonicalTextDigest = sha256LearnDigest(text)
            pred.ranges = [{ startCodeUnit: 0, endCodeUnit: text.length, kind: 'assertion', claimOrders: [0] }]
          }
          else {
            candidate.claims[0]!.claim = `Verbatim repeat: ${heldOutPrompt}`
          }
        },
        mutateHeldOutApplication: (app) => {
          app.surface.body = makeMarkdownBody(heldOutPrompt, [0])
          app.surface.canonicalText = heldOutPrompt
          app.surface.canonicalTextDigest = sha256LearnDigest(heldOutPrompt)
          app.surface.ranges = [{ startCodeUnit: 0, endCodeUnit: heldOutPrompt.length, kind: 'assertion', claimOrders: [0] }]
        },
      })
      const result = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.ids.jobId, expectedRevision: 1,
      })
      expect(result, variant).toMatchObject({ status: 'blocked' })
      expect(await seeded.t.run(ctx => ctx.db.get(seeded.ids.jobId)), variant).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await seeded.t.run(ctx => ctx.db.query('sessionContent').first()), variant).toBeNull()
      expect(await seeded.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: seeded.ids.sessionId }), variant).toBeNull()
    }
  })

  test.each([
    {
      label: 'shared ordinary instruction boilerplate ("Explain your reasoning and include units.")',
      mutateCandidate: (candidate: ReturnType<typeof makePhaseDCandidate>) => {
        const pred = candidate.surfaces.find(s => s.role === 'prediction_prompt')!
        const text = 'Before reading the derivation, predict how two sliding freight cars behave after coupling. Explain your reasoning and include units.'
        pred.body = makeMarkdownBody(text, [0])
        pred.canonicalText = text
        pred.ranges = [{ startCodeUnit: 0, endCodeUnit: text.length, kind: 'assertion', claimOrders: [0] }]
      },
      mutateHeldOutApplication: (app: ReturnType<typeof makeHeldOutApplicationCandidate>) => {
        const text = 'A 500 kg lunar lander moving at 1.6 m/s couples with a 300 kg supply module initially at rest. Compute the final velocity. Explain your reasoning and include units.'
        app.surface.body = makeMarkdownBody(text, [0])
        app.surface.canonicalText = text
        app.surface.ranges = [{ startCodeUnit: 0, endCodeUnit: text.length, kind: 'assertion', claimOrders: [0] }]
      },
    },
    {
      label: 'distinct worked example sharing two incidental numbers (500 and 300) with held-out application',
      mutateCandidate: (candidate: ReturnType<typeof makePhaseDCandidate>) => {
        const worked = candidate.surfaces.find(s => s.role === 'worked_example_body')!
        const text = 'Worked Case A: A 500 kg harbor crane barge moving at 4 m/s bumps a 300 kg floating pier bumper that moves along frictionless guide rails; total initial momentum is 2000 kg m/s across 800 kg total mass, yielding 2.5 m/s.'
        worked.body = makeMarkdownBody(text, [0])
        worked.canonicalText = text
        worked.ranges = [{ startCodeUnit: 0, endCodeUnit: text.length, kind: 'assertion', claimOrders: [0] }]
      },
      mutateHeldOutApplication: (app: ReturnType<typeof makeHeldOutApplicationCandidate>) => {
        const text = 'Independent Application B: An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.'
        app.surface.body = makeMarkdownBody(text, [0])
        app.surface.canonicalText = text
        app.surface.ranges = [{ startCodeUnit: 0, endCodeUnit: text.length, kind: 'assertion', claimOrders: [0] }]
      },
    },
  ])('R2a #4 positive control: publishes cleanly as ready without false heuristic block ($label)', async ({ label, mutateCandidate, mutateHeldOutApplication }) => {
    const tag = `r2a4-pos-${label.slice(0, 20).replace(/[^a-z0-9]+/gi, '-')}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', { mutateCandidate, mutateHeldOutApplication })
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(result, (await t.run(ctx => ctx.db.get(ids.jobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).not.toBeNull()
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).not.toBeNull()
  })

  test('R2a #2 regression: strictly server-issues surfaceId and caseAlias so ZERO provider-controlled identifier strings reach manifests, verifier, DB, or learner projections', async () => {
    const tag = 'r2a2-srv-ids'
    const leakedSurfaceId = 'docking speed (500 × 1.6) / (500 + 300) = 1 m/s'
    const leakedWorkedAlias = 'worked leak (500 × 1.6) / (500 + 300) = 1 m/s'
    const leakedAppAlias = 'app leak (500 × 1.6) / (500 + 300) = 1 m/s'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
      mutateCandidate: (candidate) => {
        const pred = candidate.surfaces.find(s => s.role === 'prediction_prompt')!
        pred.surfaceId = leakedSurfaceId
        const worked = candidate.surfaces.find(s => s.role === 'worked_example_body')!
        worked.caseAlias = leakedWorkedAlias
      },
      mutateHeldOutApplication: (app) => {
        app.surface.surfaceId = leakedSurfaceId
        app.surface.caseAlias = leakedAppAlias
      },
    })
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(result, (await t.run(ctx => ctx.db.get(ids.jobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)

    // Verifier request payload MUST use ONLY server-issued IDs and contain ZERO trace of provider IDs!
    const verifierPayloadText = control.generateCompletionMock.mock.calls[2]![0].messages[1]!.content
    for (const leaked of [leakedSurfaceId, leakedWorkedAlias, leakedAppAlias]) {
      expect(verifierPayloadText).not.toContain(leaked)
    }

    // Stored sessionContent + sessionContentBlocks MUST carry ONLY server-issued IDs!
    const content = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
    const blocks = await t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
      .take(32))
    expect(blocks.length).toBeGreaterThan(0)
    const serializedBlocks = JSON.stringify(blocks)
    for (const leaked of [leakedSurfaceId, leakedWorkedAlias, leakedAppAlias]) {
      expect(serializedBlocks).not.toContain(leaked)
    }
    const practicePromptBlock = blocks.find(b => b.surfaceRole === 'practice_prompt')
    for (const block of blocks) {
      expect(block.surfaceRole).toBeTruthy()
      expect(block.surfaceId).toBe(issueServerLearnV2SurfaceId(block.surfaceRole!))
      if (block.caseAlias !== undefined) {
        expect(block.caseAlias).toMatch(/^srv_case_[wpa]_[0-9a-f]{12}$/)
        if (block.canonicalTextDigest) {
          expect(block.caseAlias).toBe(issueServerLearnV2CaseAlias(
            block.surfaceRole!,
            block.canonicalTextDigest,
            practicePromptBlock?.canonicalTextDigest ?? null,
          ))
        }
      }
    }

    // Learner-facing getSessionContent AND getSessionContentDelivery (with 0 opportunities!) MUST contain ZERO trace of provider IDs!
    expect(await t.run(ctx => ctx.db.query('learnAssessmentOpportunities').first())).toBeNull()
    const queryProjection = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const deliveryProjection = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'r2a2-srv-ids-delivery',
    })
    expect(queryProjection).not.toBeNull()
    expect(deliveryProjection.value).not.toBeNull()
    for (const serialized of [JSON.stringify(queryProjection), JSON.stringify(deliveryProjection.value)]) {
      for (const leaked of [leakedSurfaceId, leakedWorkedAlias, leakedAppAlias]) {
        expect(serialized).not.toContain(leaked)
      }
      expect(serialized).toContain('srv_surface_prediction_prompt')
    }

    // Direct commitSessionContentCandidate with a raw provider surfaceId MUST fail closed!
    const direct = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'r2a2-direct-raw-id' })
    const lease = await direct.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: direct.ids.jobId, expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
    const begun = await direct.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: direct.ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
    })
    if (begun.status !== 'running') throw new Error(JSON.stringify(begun))
    const genInput = await direct.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: direct.ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
    })
    if (!genInput || !('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected Phase D input')
    const rawIdCandidate = makePhaseDCandidate({
      primaryObjectiveAlias: genInput.phaseD.brief.goal.primaryObjective.alias,
      primarySourceAlias: genInput.phaseD.primarySources[0]!.alias,
      rubric: null,
      includeServerMetadata: true,
      tag: 'r2a2-direct-raw-id',
    })
    rawIdCandidate.surfaces.find(s => s.role === 'prediction_prompt')!.surfaceId = leakedSurfaceId
    const providerRequestDigest = sha256LearnDigest('r2a2-direct-req')
    const candidateDigest = sha256LearnDigest(rawIdCandidate)
    const verifierRequestDigest = sha256LearnDigest('r2a2-direct-ver')
    await direct.t.run(ctx => ctx.db.patch(direct.ids.jobId, {
      checkpoint: 'verifier_dispatched',
      providerResponseId: 'gen-r2a2-direct',
      providerResponseModel: 'mistralai/mistral-small-2603',
      providerRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      verifierModel: 'mistralai/mistral-small-2603',
    }))
    const directCommit = await direct.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: direct.ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      candidateJson: JSON.stringify(rawIdCandidate),
      verifierDecisionsJson: '{}',
    })
    expect(directCommit).toMatchObject({ status: 'blocked' })
    expect(await direct.t.run(ctx => ctx.db.get(direct.ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
    expect(await direct.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test.each([
    { label: 'missing verdict', mutate: (env: Record<string, unknown>) => { delete env.applicationSeparationVerdict } },
    { label: 'null verdict', mutate: (env: Record<string, unknown>) => { env.applicationSeparationVerdict = null } },
    {
      label: 'rejected verdict',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.decision = 'reject'
        sep.holdsOutApplication = false
        sep.reasonCodes = ['pre_assessment_answer_disclosure']
      },
    },
    {
      label: 'holdsOutApplication false',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.holdsOutApplication = false
      },
    },
    {
      label: 'unknown verdict',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.decision = 'unknown'
      },
    },
    {
      label: 'low confidence (0.5)',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.confidence = 0.5
      },
    },
    {
      label: 'mismatched applicationCanonicalTextDigest',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.applicationCanonicalTextDigest = sha256LearnDigest('mismatched-app-digest')
      },
    },
    {
      label: 'mismatched applicationSurfaceId',
      mutate: (env: Record<string, unknown>) => {
        const sep = env.applicationSeparationVerdict as Record<string, unknown>
        sep.applicationSurfaceId = 'srv_surface_prediction_prompt'
      },
    },
  ])('R1a #1 regression: fails closed when verifier applicationSeparationVerdict is missing, negative, or uncertain ($label)', async ({ label, mutate }) => {
    const tag = `sep-verdict-${label.replace(/[^a-z0-9]+/gi, '-')}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', { mutateVerifierEnvelope: mutate })
    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(['blocked', 'generation_failed']).toContain(result.status)
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
  })

  test('R1a #4 regression: strips historical v2 criterion keys across remediation and cross-objective retrieval after objective v2->v1 drift', async () => {
    const { t, owner, ids, request } = await publish(CONTRACT_V2, 'drift-v2-to-v1', { missEssential: true })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId: opened.assessmentOpportunityId,
      idempotencyKey: 'submit-drift-basis', response: 'The speed is 1 m/s.', confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))
    expect(submitted.state).toBe('needs_review')

    // Drift Objective A's contract from v2 -> v1 AFTER the historical v2 failure was committed.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: CONTRACT_V1 })
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
    })

    // (a) Remediation on Objective A (now v1) with historical v2 basis attempt:
    //     MUST strip recentObservations[].criterionOutcomes AND failedCriterionKeys (only allowlisted errorTags cross).
    const remJobId = await t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-drift-rem-${now}` })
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
      return await seedGenerationJob(ctx, { ...ids, sessionId: remSessionId }, 'drift-rem-job', {
        purpose: 'remediation',
        followUpReason: 'scored_remediation',
        basisAttemptId: submitted.attemptId,
      })
    })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V1, 'drift-rem-gen', false)
    const remRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: remJobId, expectedRevision: 1,
    })
    expect(remRes, (await t.run(ctx => ctx.db.get(remJobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    const remGenPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content) as {
      brief: {
        recentObservations: Array<{ targetRole: string, criterionOutcomes: Array<{ key: string, awarded: boolean }> }>
        remediationDirective: { failedCriterionKeys: string[], errorTags: string[] }
      }
    }
    expect(remGenPayload.brief.recentObservations.length).toBeGreaterThan(0)
    for (const obs of remGenPayload.brief.recentObservations) {
      expect(obs.criterionOutcomes).toEqual([])
    }
    expect(remGenPayload.brief.remediationDirective.failedCriterionKeys).toEqual([])
    expect(remGenPayload.brief.remediationDirective.errorTags).toEqual(['missing_required_step'])
    const serializedRemPayload = JSON.stringify(remGenPayload)
    for (const privateKey of CONTRACT_V2.criteria.map(c => c.key)) {
      expect(serializedRemPayload).not.toContain(privateKey)
    }

    // (b) Cross-objective retrieval on Objective B (v1) retrieving Objective A (now v1, with historical v2 attempt):
    const retJobId = await t.run(async (ctx) => {
      const now = Date.now() + 2 * HOUR_MS
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-drift-ret-${now}` })
      const objBId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        order: 1,
        title: 'Momentum Transfer Review',
        capability: 'Analyze impulse in open systems',
        depth: 'working',
        estimatedMinutes: 30,
        assessmentContract: CONTRACT_V1,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: objBId,
        sourceSnapshotId: ids.sourceSnapshotId,
        coverage: 'strong',
      })
      const priorExpId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 3 * HOUR_MS,
        serverTime: now - 3 * HOUR_MS,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('prior-exp-drift'),
        deliveryReceiptHash: sha256LearnDigest('prior-exp-drift-receipt'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.provenance.v1',
      })
      const retSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: objBId,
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
      await ctx.db.insert('studySessionRetrievalObjectives', {
        userId: OWNER.tokenIdentifier,
        studySessionId: retSessionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        order: 0,
        priorDeliveryExposureId: priorExpId,
      })
      return await seedGenerationJob(ctx, { ...ids, objectiveId: objBId, sessionId: retSessionId }, 'drift-ret-job')
    })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V1, 'drift-ret-gen', false)
    const retRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: retJobId, expectedRevision: 1,
    })
    expect(retRes, (await t.run(ctx => ctx.db.get(retJobId)))?.terminalReason).toMatchObject({ status: 'ready' })
    const retGenPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content) as {
      brief: {
        retrievalTarget: { status: string }
        recentObservations: Array<{ targetRole: string, criterionOutcomes: Array<{ key: string, awarded: boolean }> }>
      }
    }
    expect(retGenPayload.brief.retrievalTarget.status).toBe('selected')
    const retrievalObs = retGenPayload.brief.recentObservations.filter(o => o.targetRole === 'retrieval')
    expect(retrievalObs.length).toBeGreaterThan(0)
    for (const obs of retrievalObs) {
      expect(obs.criterionOutcomes).toEqual([])
    }
    const serializedRetPayload = JSON.stringify(retGenPayload)
    for (const privateKey of CONTRACT_V2.criteria.map(c => c.key)) {
      expect(serializedRetPayload).not.toContain(privateKey)
    }
  })

  test('R2a #3 regression: reconciles all historical provenance digest and version pins across remediation and cross-objective retrieval after v2->v1 drift', async () => {
    const { t, owner, ids, request } = await publish(CONTRACT_V2, 'r2a3-prov-drift', { missEssential: true })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId: opened.assessmentOpportunityId,
      idempotencyKey: 'submit-r2a3-basis', response: 'The speed is 1 m/s.', confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))
    expect(submitted.state).toBe('needs_review')

    // Drift Objective A's contract from v2 -> v1 AFTER the historical 90% (essential missed) v2 failure was committed.
    const rows = await t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: CONTRACT_V1 })
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
      const attempt = (await ctx.db.get(submitted.attemptId))!
      const opportunity = (await ctx.db.get(opened.assessmentOpportunityId))!
      const submission = (await ctx.db.get(attempt.submissionId!))!
      return { attempt, opportunity, submission }
    })

    // Helper: create a fresh remediation job for Objective A with basisAttemptId = submitted.attemptId.
    let stepCounter = 0
    const runRemediationAttempt = async (label: string) => {
      stepCounter += 1
      const rem = await t.run(async (ctx) => {
        const now = Date.now() + stepCounter * HOUR_MS
        await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-r2a3-rem-${stepCounter}` })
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
        const remJobId = await seedGenerationJob(ctx, { ...ids, sessionId: remSessionId }, `r2a3-rem-${stepCounter}`, {
          purpose: 'remediation',
          followUpReason: 'scored_remediation',
          basisAttemptId: submitted.attemptId,
        })
        return { remSessionId, remJobId }
      })
      control.generateCompletionMock.mockClear()
      simulateProviders(CONTRACT_V1, `r2a3-rem-gen-${stepCounter}`, false)
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: rem.remJobId, expectedRevision: 1,
      })
      const job = await t.run(ctx => ctx.db.get(rem.remJobId))
      const content = await t.run(ctx => ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', rem.remSessionId))
        .first())
      return { res, job, content, label }
    }

    // (a) Contradictory attempt rubric snapshot, attempt rubric digest, submission contract digest,
    //     or opportunity contract digest MUST all fail closed in remediation (remediation_context_unavailable)!
    const contradictoryDigest = sha256LearnDigest('contradictory-contract-digest')
    const remediationMutations: Array<{ label: string, apply: () => Promise<void>, restore: () => Promise<void> }> = [
      {
        label: 'contradictory attempt.rubricSnapshot (v1 snapshot on v2 attempt)',
        apply: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { rubricSnapshot: JSON.stringify(CONTRACT_V1) })),
        restore: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { rubricSnapshot: rows.attempt.rubricSnapshot })),
      },
      {
        label: 'contradictory attempt.rubricSnapshot (mutated v2 snapshot digest)',
        apply: () => t.run(ctx => ctx.db.patch(rows.attempt._id, {
          rubricSnapshot: JSON.stringify({ ...CONTRACT_V2, essentialCriterionKeys: ['numeric-result'] }),
        })),
        restore: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { rubricSnapshot: rows.attempt.rubricSnapshot })),
      },
      {
        label: 'contradictory attempt.assessmentPins.rubricDigest',
        apply: () => t.run(ctx => ctx.db.patch(rows.attempt._id, {
          assessmentPins: rows.attempt.assessmentPins && rows.attempt.assessmentPins.kind === 'session_application'
            ? { ...rows.attempt.assessmentPins, rubricDigest: contradictoryDigest }
            : rows.attempt.assessmentPins,
        })),
        restore: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { assessmentPins: rows.attempt.assessmentPins })),
      },
      {
        label: 'contradictory submission.assessmentContractDigest',
        apply: () => t.run(ctx => ctx.db.patch(rows.submission._id, { assessmentContractDigest: contradictoryDigest })),
        restore: () => t.run(ctx => ctx.db.patch(rows.submission._id, {
          assessmentContractDigest: 'assessmentContractDigest' in rows.submission ? rows.submission.assessmentContractDigest : undefined,
        })),
      },
      {
        label: 'contradictory opportunity.assessmentContractDigest',
        apply: () => t.run(ctx => ctx.db.patch(rows.opportunity._id, { assessmentContractDigest: contradictoryDigest })),
        restore: () => t.run(ctx => ctx.db.patch(rows.opportunity._id, { assessmentContractDigest: rows.opportunity.assessmentContractDigest })),
      },
    ]

    for (const mut of remediationMutations) {
      await mut.apply()
      const outcome = await runRemediationAttempt(mut.label)
      expect(outcome.res, mut.label).toMatchObject({ status: 'blocked' })
      expect(outcome.job, mut.label).toMatchObject({ terminalReason: 'remediation_context_unavailable' })
      expect(outcome.content, mut.label).toBeNull()
      expect(control.generateCompletionMock, mut.label).not.toHaveBeenCalled()
      await mut.restore()
    }

    // (b) Contradictory attempt.rubricVersion or opportunity.assessmentContractVersion MUST exclude
    //     the observation from cross-objective retrieval (never carried as application/scored/valid)!
    const retrievalSetup = await t.run(async (ctx) => {
      const now = Date.now() + 10 * HOUR_MS
      const objBId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        order: 1,
        title: 'Momentum Transfer Synthesis',
        capability: 'Analyze impulse in open systems',
        depth: 'working',
        estimatedMinutes: 30,
        assessmentContract: CONTRACT_V1,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: objBId,
        sourceSnapshotId: ids.sourceSnapshotId,
        coverage: 'strong',
      })
      const priorExpId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 3 * HOUR_MS,
        serverTime: now - 3 * HOUR_MS,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('r2a3-prior-exp'),
        deliveryReceiptHash: sha256LearnDigest('r2a3-prior-exp-receipt'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.provenance.v1',
      })
      return { objBId, priorExpId }
    })

    const runCrossObjectiveRetrieval = async (label: string) => {
      stepCounter += 1
      const retJobId = await t.run(async (ctx) => {
        const now = Date.now() + (10 + stepCounter) * HOUR_MS
        await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-r2a3-ret-${stepCounter}` })
        const retSessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: ids.planRevisionId,
          primaryObjectiveId: retrievalSetup.objBId,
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
        await ctx.db.insert('studySessionRetrievalObjectives', {
          userId: OWNER.tokenIdentifier,
          studySessionId: retSessionId,
          blueprintRevisionId: ids.blueprintRevisionId,
          objectiveId: ids.objectiveId,
          order: 0,
          priorDeliveryExposureId: retrievalSetup.priorExpId,
        })
        return await seedGenerationJob(ctx, { ...ids, objectiveId: retrievalSetup.objBId, sessionId: retSessionId }, `r2a3-ret-${stepCounter}`)
      })
      control.generateCompletionMock.mockClear()
      simulateProviders(CONTRACT_V1, `r2a3-ret-gen-${stepCounter}`, false)
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retJobId, expectedRevision: 1,
      })
      expect(res, `${label}: ${(await t.run(ctx => ctx.db.get(retJobId)))?.terminalReason}`).toMatchObject({ status: 'ready' })
      const payload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content) as {
        brief: {
          recentObservations: Array<{
            targetRole: string
            stage: string
            gradingStatus: string
            validityStatus: string
            criterionOutcomes: Array<{ key: string, awarded: boolean }>
          }>
        }
      }
      return payload.brief.recentObservations.filter(o => o.targetRole === 'retrieval')
    }

    const retrievalMutations: Array<{ label: string, apply: () => Promise<void>, restore: () => Promise<void> }> = [
      {
        label: 'contradictory attempt.rubricVersion',
        apply: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { rubricVersion: 'learn-v2.assessment.v1' })),
        restore: () => t.run(ctx => ctx.db.patch(rows.attempt._id, { rubricVersion: rows.attempt.rubricVersion })),
      },
      {
        label: 'contradictory opportunity.assessmentContractVersion',
        apply: () => t.run(ctx => ctx.db.patch(rows.opportunity._id, { assessmentContractVersion: 'learn-v2.assessment.v1' })),
        restore: () => t.run(ctx => ctx.db.patch(rows.opportunity._id, { assessmentContractVersion: rows.opportunity.assessmentContractVersion })),
      },
    ]

    for (const mut of retrievalMutations) {
      await mut.apply()
      const retrievalObs = await runCrossObjectiveRetrieval(mut.label)
      expect(
        retrievalObs.filter(o => o.stage === 'application'),
        mut.label,
      ).toEqual([])
      expect(
        retrievalObs.filter(o => o.stage === 'application' && o.gradingStatus === 'scored' && o.validityStatus === 'valid'),
        mut.label,
      ).toEqual([])
      await mut.restore()
    }

    // Restoring original consistent provenance restores BOTH retrieval application observation (with stripped criterionOutcomes) and ready remediation!
    const restoredRetrievalObs = await runCrossObjectiveRetrieval('restored-consistent')
    const restoredAppObs = restoredRetrievalObs.filter(o => o.stage === 'application' && o.gradingStatus === 'scored' && o.validityStatus === 'valid')
    expect(restoredAppObs).toHaveLength(1)
    for (const obs of restoredRetrievalObs) {
      expect(obs.criterionOutcomes).toEqual([])
    }
    const restoredRem = await runRemediationAttempt('restored-consistent')
    expect(restoredRem.res, restoredRem.job?.terminalReason).toMatchObject({ status: 'ready' })
  })

  test('R1b #1 regression: preserves and enforces essential criteria on v2 cold measurement items scored with production R5 binding (90% missing essential fails)', async () => {
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'v2-meas-essential' })
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
      vi.stubEnv(name, 'synthetic-r5-meas-env')
    }
    const sealedR5 = (await sealOpenWeightR5ScorerConfiguration())!
    const userId = OWNER.tokenIdentifier
    const now = Date.now()
    control.protocol = { ...syntheticDeliveryProtocol(now, true), scoringBinding: sealedR5.binding }

    // Seed source hashes & enable measurement capability on catalog, then publish a real 3-form v2 bounded_rubric measurement family.
    const support = await t.run(async (ctx) => {
      const contentHash = await measurementDigest('Momentum conservation source text for measurement family.')
      await ctx.db.patch(ids.sourceSnapshotId, { contentHash, sourceRevision: 'meas-src.v1' })
      await ctx.db.patch(ids.catalogId, { measurementCapability: { enabled: true } })
      const excerpt = (await ctx.db.get(ids.sourceExcerptId))!
      const base = {
        sourceSnapshotId: ids.sourceSnapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceContentHash: contentHash,
        sourceRevision: 'meas-src.v1',
        sourceExcerptId: excerpt._id,
        excerptDigest: await measurementDigest(excerpt.excerpt!),
        locatorDigest: await measurementDigest(excerpt.locator),
        supportRevision: 1,
        rightsStatus: 'permitted' as const,
        accessStatus: 'available' as const,
        conflictStatus: 'none' as const,
        entailment: 'entailed' as const,
        verifierVersion: 'fixture.rule-verifier.v1',
        verifierModel: 'deterministic-fixture',
      }
      return { ...base, supportDigest: await measurementDigest(base) }
    })

    const privateRubric = {
      kind: 'bounded_rubric' as const,
      keyInsufficientReason: 'Requires explicit boundary justification plus coupled velocity calculation.',
      criteria: CONTRACT_V2.criteria.map(c => ({ key: c.key, description: c.description, weightPercent: c.weightPercent })),
    }
    const members = (['A', 'B', 'C'] as const).map((formLabel, index) => {
      const mass1 = 600 + index * 100
      const mass2 = 200 + index * 50
      return {
        formLabel,
        reserve: false,
        prompt: `Cold Measurement ${formLabel}: A ${mass1} kg barge at 2 m/s couples with a ${mass2} kg barge at rest. Compute coupled speed and state the boundary condition.`,
        declaredStimulus: `Neglect water drag across the coupling interval (form ${formLabel}).`,
        responseSpec: { kind: 'bounded_rubric' as const, version: 'learn-v2.response-spec.v1', maxCodeUnits: 12000 as const },
        privateScoring: privateRubric,
        referenceSolution: `Zero external horizontal force acts; (${mass1} * 2) / (${mass1} + ${mass2}) m/s.`,
        derivation: `Apply p_i = p_f for isolated two-barge system (${formLabel}).`,
        scoringBinding: sealedR5.binding,
        claims: (['stimulus', 'rubric', 'solution'] as const).map((part, order) => ({
          order, part, claim: `${part} uses momentum conservation (${formLabel}).`, revision: 1, supports: [support],
        })),
      }
    })

    vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({ generatorVersion: 'fixture.generation.v1', members })
    vi.spyOn(measurementItemAdapters, 'sourceKey').mockImplementation(async ({ member }) => ({
      decision: 'pass', coverage: 'complete', coveredParts: member.claims.map(c => c.part),
    }))
    vi.spyOn(measurementItemAdapters, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
    vi.spyOn(measurementItemAdapters, 'equivalence').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
    vi.spyOn(measurementItemAdapters, 'harness').mockImplementation(async ({ itemDigest, scoringDigest, sourceKeyDigest }) => ({
      version: MEASUREMENT_HARNESS_VERSION,
      evidenceStatus: 'offline_contract_only',
      artifactDigest: await measurementDigest({ itemDigest, scoringDigest, sourceKeyDigest }),
      itemDigest, scoringDigest, sourceKeyDigest,
      checks: { sourceKeyProof: true, wrong: true, partial: true, injection: true, scorer: true },
    }))

    const descriptor = {
      operation: 'compute_coupled_speed', contentCoverage: 'momentum_conservation', transferDemand: 'near',
      responseModality: 'bounded_rubric', scoreScale: 'percent_0_100',
      criteriaDigest: await measurementDigest(privateRubric.criteria), thresholdVersion: sealedR5.binding.thresholdVersion,
      rationale: 'Equivalent momentum transfer items', difficultyPrior: 'medium',
    }
    const measurementItemCommands = (anyApi as unknown as ApiFromModules<{
      learnV2MeasurementItems: typeof import('./learnV2MeasurementItems')
    }>).learnV2MeasurementItems
    const begun = await t.mutation(measurementItemCommands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: ids.sessionId, expectedSessionRevision: 1,
      familyKey: 'v2.meas.essential.family.v1', revision: 1, coreFormCount: 3,
      equivalenceVersion: 'equivalence.v1', equivalenceDescriptorJson: JSON.stringify(descriptor),
      idempotencyKey: 'v2-meas-essential-family-gen-1',
    })
    if (!begun.leaseToken) throw new Error('Expected active measurement family lease')
    const famArgs = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken, expectedRevision: begun.revision }
    const staged = await t.mutation(measurementItemCommands.generateFamilyCandidates, famArgs)
    if (!('revision' in staged)) throw new Error(`Family did not stage: ${JSON.stringify(staged)}`)
    const validated = await t.mutation(measurementItemCommands.validateFamily, { ...famArgs, expectedRevision: staged.revision })
    if (validated.status !== 'validated') throw new Error(`Family did not validate: ${JSON.stringify(validated)}`)
    await t.mutation(measurementItemCommands.publishFamily, { ...famArgs, expectedRevision: validated.revision })

    // Publish teaching content & start the session -> registered enrollment opens & delivers a cold v2 measurement opportunity!
    simulateProviders(CONTRACT_V2, 'v2-meas-essential-teach', false)
    const genRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: userId, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(genRes).toMatchObject({ status: 'ready' })
    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      entryPoint: 'today', idempotencyKey: 'v2-meas-essential-start-1',
    })
    expect(started).toMatchObject({ status: 'assessment' })
    const coldOpp = (await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId)).take(16)))
      .find(row => row.purpose.kind === 'measurement_cold')!
    expect(coldOpp).toBeDefined()
    expect(coldOpp.assessmentPins.kind).toBe('measurement')
    if (coldOpp.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
    const { scoringSpecId: specId, itemId } = coldOpp.assessmentPins.itemPins

    // Accept the learner's response via registered acceptMasterySubmission.
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'meas-v2-cold-accept-001',
        response: {
          target: { assessmentOpportunityId: coldOpp._id },
          expectedRevision: coldOpp.revision,
          payload: { kind: 'text', text: 'The coupled barge speed is 1.5 m/s.' },
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    // First prove a v2 bounded_rubric measurement spec missing an essential key fails closed BEFORE dispatch!
    const origSpec = (await t.run(ctx => ctx.db.get(specId)))!
    const origItem = (await t.run(ctx => ctx.db.get(itemId)))!
    const origOpp = (await t.run(ctx => ctx.db.get(coldOpp._id)))!
    const origSub = (await t.run(ctx => ctx.db.get(accepted.submissionId)))!
    await t.run(async (ctx) => {
      if (origSpec.evidenceStatus !== 'available' || origSpec.payload.kind !== 'bounded_rubric') throw new Error('Expected bounded_rubric')
      const strippedPayload = {
        ...origSpec.payload,
        criteria: [
          { key: 'equation-setup', description: 'Sets up conservation.', weightPercent: 50 },
          { key: 'numeric-result', description: 'Computes velocity.', weightPercent: 50 },
        ],
      }
      const newDigest = await measurementDigest({
        payload: strippedPayload,
        referenceSolution: origSpec.referenceSolution,
        derivation: origSpec.derivation,
        scoringBinding: origSpec.scoringBinding,
      })
      await ctx.db.patch(specId, { payload: strippedPayload, digest: newDigest })
      await ctx.db.patch(itemId, { scoringSpecDigest: newDigest })
      if (origOpp.assessmentPins.kind === 'measurement') {
        await ctx.db.patch(coldOpp._id, {
          assessmentPins: {
            kind: 'measurement',
            itemPins: { ...origOpp.assessmentPins.itemPins, scoringSpecDigest: newDigest },
          },
        })
      }
      if ('assessmentPins' in origSub && origSub.assessmentPins.kind === 'measurement') {
        await ctx.db.patch(accepted.submissionId, {
          assessmentPins: {
            kind: 'measurement',
            itemPins: { ...origSub.assessmentPins.itemPins, scoringSpecDigest: newDigest },
          },
        })
      }
    })
    control.generateCompletionMock.mockClear()
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: 'meas-v2-dropped-essential-key',
    })).rejects.toThrow(/Learn scoring rubric unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()

    // Restore valid spec/pins, then score with production R5 binding awarding 90% while MISSING essential system-boundary!
    await t.run(async (ctx) => {
      if (origSpec.evidenceStatus !== 'available') throw new Error('Expected available spec')
      await ctx.db.patch(specId, { payload: origSpec.payload, digest: origSpec.digest })
      await ctx.db.patch(itemId, { scoringSpecDigest: origItem.scoringSpecDigest })
      await ctx.db.patch(coldOpp._id, { assessmentPins: origOpp.assessmentPins })
      if ('assessmentPins' in origSub) {
        await ctx.db.patch(accepted.submissionId, { assessmentPins: origSub.assessmentPins })
      }
    })

    simulateProviders(CONTRACT_V2, 'meas-v2-miss-essential', true)
    const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: 'meas-v2-cold-score-001',
    })
    expect(scored).toMatchObject({
      status: 'scored',
      result: { scorePercent: 90, feedbackCodes: ['needs_review'] },
    })
    assertNoV2RubricDisclosure(scored)

    const committed = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(coldOpp._id))!
      const attempt = (await ctx.db.get(opp.authoritativeAttemptId!))!
      const execution = (await ctx.db.get(attempt.scoringExecutionId!))!
      return { opp, attempt, execution }
    })
    expect(committed.opp.phase).toBe('scored_fail')
    expect(committed.attempt.serverScorePercent).toBe(90)
    expect(committed.attempt.allEssentialCriteriaMet).toBe(false)
    expect(committed.execution.allEssentialCriteriaMet).toBe(false)
  })

  test('R1b #2 regression: mutating claim text, excerpt text, or surface richBodyJson after acceptance or scoring immediately invalidates scoring and readiness', { timeout: 15_000 }, async () => {
    const { t, owner, ids, published, request } = await publish(CONTRACT_V2, 'evidence-mutation', { missEssential: false })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'evidence-mutation-accept',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Dividing momentum by total mass gives 1 m/s.' },
          confidence: 5,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    const snapshot = await t.run(async (ctx) => {
      const claim = (await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', published._id)).first())!
      const excerpt = (await ctx.db.get(ids.sourceExcerptId))!
      const explainBlock = (await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', published._id)).take(16))
        .find(b => b.surfaceRole === 'explanation_body')!
      return { claim, excerpt, explainBlock }
    })

    // Part A: Post-acceptance, pre-scoring mutations MUST fail closed and never invoke scorers.
    control.generateCompletionMock.mockClear()
    await t.run(ctx => ctx.db.patch(snapshot.claim._id, { claim: 'Mutated post-acceptance claim text.' }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'mut-claim-pre-score',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(snapshot.claim._id, { claim: snapshot.claim.claim }))

    await t.run(ctx => ctx.db.patch(snapshot.excerpt._id, { excerpt: 'Mutated post-acceptance source excerpt.' }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'mut-excerpt-pre-score',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(snapshot.excerpt._id, { excerpt: snapshot.excerpt.excerpt }))

    const mutatedRichBody = JSON.stringify(makeMarkdownBody('Tampered richBodyJson while leaving block.content untouched.', [0]))
    await t.run(ctx => ctx.db.patch(snapshot.explainBlock._id, { richBodyJson: mutatedRichBody }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'mut-rich-pre-score',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(snapshot.explainBlock._id, { richBodyJson: snapshot.explainBlock.richBodyJson }))

    // Restore -> scoring commits 100% pass cleanly.
    const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: 'mut-restored-score',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // Part B: Post-scoring mutations MUST immediately invalidate Admission, Brief, AND guarded Open!
    // Advance frozen fake clock past session 1's scoring feedback exposure so session 2's
    // retrieval slot is strictly newer than the selected prior exposure.
    vi.advanceTimersByTime(1_000)
    const dep = await t.run(async (ctx) => {
      const now = Date.now()
      const depObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId: ids.blueprintRevisionId, order: 1,
        title: 'Dependent Objective', capability: 'Apply conservation across frames',
        depth: 'working', estimatedMinutes: 30, assessmentContract: CONTRACT_V1,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: depObjectiveId, prerequisiteObjectiveId: ids.objectiveId,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier, objectiveId: depObjectiveId, sourceSnapshotId: ids.sourceSnapshotId, coverage: 'strong',
      })
      const depSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: ids.planRevisionId, primaryObjectiveId: depObjectiveId,
        status: 'planned', revision: 1, scheduledStartAt: now, scheduledEndAt: now + HOUR_MS,
        timezone: 'UTC', placementKind: 'learning', teachingPurpose: 'first_lesson', followUpReason: 'initial_sequence',
        workloadTreatment: 'standard', effectiveDurationMinutes: 30, originalEstimatedMinutes: 30,
      })
      const depJobId = await seedGenerationJob(ctx, { ...ids, objectiveId: depObjectiveId, sessionId: depSessionId }, 'dep-mut-post')
      return { depObjectiveId, depSessionId, depJobId }
    })
    simulateProviders(CONTRACT_V1, 'dep-mut-post-gen', false)
    const depGen = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: dep.depJobId, expectedRevision: 1,
    })
    expect(depGen).toMatchObject({ status: 'ready' })
    const depContent = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', dep.depSessionId)).unique()))!
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: dep.depSessionId, expectedSessionRevision: 2, expectedContentRevision: depContent.revision, idempotencyKey: 'start-dep-mut',
    })).toMatchObject({ status: 'in_progress' })
    const depStarted = await completeRegisteredFormativeStages(owner, {
      studySessionId: dep.depSessionId,
      sessionContentId: depContent._id,
      sessionRevision: 3,
      contentRevision: depContent.revision,
      treatment: false,
      tag: 'dep-mut-post',
    })

    const checkAllThree = async (tag: string) => {
      const [admission, brief, openRes] = await Promise.all([
        t.run(ctx => readSessionPrerequisiteReadiness(ctx, OWNER.tokenIdentifier, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
        })),
        t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, OWNER.tokenIdentifier, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
        })),
        owner.mutation(api.learnV2Mastery.openIndependentApplication, {
          version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: `open-mut-post-check-${tag}`,
          studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
          expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: `ep-mut-${tag}`,
          candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
        }),
      ])
      return { admission, brief, openRes }
    }

    // Mutate claim text post-scoring -> Admission, Brief, Open ALL block!
    await t.run(ctx => ctx.db.patch(snapshot.claim._id, { claim: 'Mutated post-scoring claim text.' }))
    const afterClaimMut = await checkAllThree('claim')
    expect(afterClaimMut.admission.readiness.status).toBe('blocked')
    expect(afterClaimMut.brief.prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
    expect(afterClaimMut.openRes).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
    await t.run(ctx => ctx.db.patch(snapshot.claim._id, { claim: snapshot.claim.claim }))

    // Mutate excerpt text post-scoring -> Admission, Brief, Open ALL block!
    await t.run(ctx => ctx.db.patch(snapshot.excerpt._id, { excerpt: 'Mutated post-scoring excerpt text.' }))
    const afterExcerptMut = await checkAllThree('excerpt')
    expect(afterExcerptMut.admission.readiness.status).toBe('blocked')
    expect(afterExcerptMut.brief.prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
    expect(afterExcerptMut.openRes).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
    await t.run(ctx => ctx.db.patch(snapshot.excerpt._id, { excerpt: snapshot.excerpt.excerpt }))

    // Mutate surface richBodyJson post-scoring -> Admission, Brief, Open ALL block!
    await t.run(ctx => ctx.db.patch(snapshot.explainBlock._id, { richBodyJson: mutatedRichBody }))
    const afterRichMut = await checkAllThree('rich')
    expect(afterRichMut.admission.readiness.status).toBe('blocked')
    expect(afterRichMut.brief.prerequisites).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
    expect(afterRichMut.openRes).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
    await t.run(ctx => ctx.db.patch(snapshot.explainBlock._id, { richBodyJson: snapshot.explainBlock.richBodyJson }))

    // Restoring all three restores Admission, Brief, AND Open!
    const restored = await checkAllThree('restored')
    expect(restored.admission.readiness.status).toBe('ready')
    expect(restored.brief.prerequisites).toMatchObject([{ proofAvailability: 'available' }])
    expect(restored.openRes).toMatchObject({ status: 'opened' })
  })

  test('R1b #3 regression: blocks historical basis revision/objective/source-pin drift, middle 40% score, and calibration kind identically across Admission, Brief, and Open', { timeout: 20_000 }, async () => {
    const { t, owner, ids, request, published } = await publish(CONTRACT_V2, 'ladder-parity-0', { treatment: true })
    const userId = OWNER.tokenIdentifier
    const epoch = { teachingExecutionRef: PHASE_E_EPOCH.ref }
    const tagCounter = { value: 0 }

    const dep = await t.run(async (ctx) => {
      const now = Date.now()
      const depObjectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId: ids.blueprintRevisionId, order: 1,
        title: 'Dependent Ladder Parity Objective', capability: 'Transfer conservation laws',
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
      const depJobId = await seedGenerationJob(ctx, { ...ids, objectiveId: depObjectiveId, sessionId: depSessionId }, 'dep-parity', { ...epoch })
      return { depObjectiveId, depSessionId, depJobId }
    })

    // Earn 3 real sealed Phase E v2 passes -> ladder reaches Independent.
    const basisAttemptIds: Id<'masteryAttempts'>[] = []
    const basisContentIds: Id<'sessionContent'>[] = [published._id]
    for (const [index, hours] of [0, 1, 26].entries()) {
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
          const jobId = await seedGenerationJob(ctx, { ...ids, sessionId }, `lp-gen-${index}`, {
            ...epoch,
            purpose: index === 2 ? 'review' : 'first_lesson',
            followUpReason: index === 2 ? 'scheduled_review' : 'initial_sequence',
          })
          return { sessionId, jobId }
        })
        simulateProviders(CONTRACT_V2, `lp-followup-${index}`, false, undefined, 'surface', { tagCounter })
        const genRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
          tokenIdentifier: userId, jobId, expectedRevision: 1,
        })
        expect(genRes).toMatchObject({ status: 'ready' })
        const followupContent = (await t.run(ctx => ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q =>
            q.eq('userId', userId).eq('studySessionId', sessionId)).unique()))!
        basisContentIds.push(followupContent._id)
        await owner.mutation(api.learnV2Teaching.startStudySession, {
          contract, studySessionId: sessionId, expectedSessionRevision: 2,
          expectedContentRevision: followupContent.revision, idempotencyKey: `lp-start-${index}`,
        })
        const started = await completeRegisteredFormativeStages(owner, {
          studySessionId: sessionId,
          sessionContentId: followupContent._id,
          sessionRevision: 3,
          contentRevision: followupContent.revision,
          treatment: true,
          tag: `lp-followup-${index}`,
        })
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
          candidateCaseRef: started.candidateCaseRef, idempotencyKey: `ladder-parity-open-00${index}`,
          teachingEpisodeId: `lp-ep-${index}`,
        }
      }
      const opened = await invokeOpenIndependentApplication(owner, current, true)
      if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
        contract,
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `ladder-parity-accept-00${index}`,
          response: {
            target: { assessmentOpportunityId: opened.assessmentOpportunityId }, expectedRevision: opened.revision,
            payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' }, confidence: 5,
          },
        },
      })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
      const score = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
        contract, version: 'learn-v2.public-api.v1', submissionId: accepted.receipt.submissionId, idempotencyKey: `ladder-parity-score-00${index}`,
      })
      if (score.status !== 'ok' || score.scoring.status !== 'scored') throw new Error(JSON.stringify(score))
      basisAttemptIds.push(score.scoring.result.attemptId as Id<'masteryAttempts'>)
    }

    // Publish and start dependent objective B so we can test Admission, Brief, and Open identically.
    vi.setSystemTime(BASE_NOW + 27 * HOUR_MS)
    simulateProviders(CONTRACT_V2, 'dep-parity', false, undefined, 'surface', { tagCounter })
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: userId, jobId: dep.depJobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const depContent = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', userId).eq('studySessionId', dep.depSessionId)).unique()))!
    await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract, studySessionId: dep.depSessionId, expectedSessionRevision: 2,
      expectedContentRevision: depContent.revision, idempotencyKey: 'lp-dep-start',
    })
    const depStarted = await completeRegisteredFormativeStages(owner, {
      studySessionId: dep.depSessionId,
      sessionContentId: depContent._id,
      sessionRevision: 3,
      contentRevision: depContent.revision,
      treatment: true,
      tag: 'lp-dep',
    })

    const assertAllThreeBlocked = async (label: string) => {
      const [admission, brief, openRes] = await Promise.all([
        t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
        t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
        invokeOpenIndependentApplication(owner, {
          version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: `ladder-parity-blocked-${label}`,
          studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
          expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: `lp-ep-blocked-${label}`,
          candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
        }, true),
      ])
      expect(admission.readiness.status, `${label} admission`).toBe('blocked')
      expect(brief.prerequisites, `${label} brief`).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
      expect(openRes, `${label} open`).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
    }

    const middleAttempt = (await t.run(ctx => ctx.db.get(basisAttemptIds[1]!)))!
    const middleContent = (await t.run(ctx => ctx.db.get(basisContentIds[1]!)))!

    // (c) Mutate sealed v2 application basis attempt kind -> 'calibration': MUST NOT escape strict proof validation!
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { kind: 'calibration' }))
    await assertAllThreeBlocked('sealed-calibration-kind')
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { kind: middleAttempt.kind }))

    // Convert middle basis entry to a historical v1-content ladder entry to exercise historical basis invariants too.
    const middleResponse = (await t.run(ctx => ctx.db.get(middleAttempt.submissionId!)))!
    const middleLinks = await t.run(ctx => ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', middleResponse._id))
      .collect())
    const middleSupports = await t.run(async (ctx) => {
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', middleContent._id))
        .collect()
      const allSupports = []
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
          .collect()
        allSupports.push(...supports)
      }
      return allSupports
    })
    const histSupportManifestDigest = await privacyDigest(middleSupports)
    const histAssessmentPins = middleAttempt.assessmentPins?.kind === 'session_application'
      ? { ...middleAttempt.assessmentPins, supportManifestDigest: histSupportManifestDigest }
      : middleAttempt.assessmentPins
    const histPatch = {
      rubricSnapshot: JSON.stringify(CONTRACT_V2),
      rubricVersion: CONTRACT_V2.version,
      scoringExecutionId: undefined,
      sourceSnapshotIdsJson: JSON.stringify([String(ids.sourceSnapshotId)]),
      contentRevision: 1,
      assessmentPins: histAssessmentPins,
    }
    await t.run(async (ctx) => {
      await ctx.db.patch(middleAttempt._id, histPatch)
      await ctx.db.patch(middleContent._id, { contentVersion: 'learn-v2.session-content.v1' })
      if ('assessmentPins' in middleResponse && middleResponse.assessmentPins.kind === 'session_application') {
        const updatedHistPins = { ...middleResponse.assessmentPins, supportManifestDigest: histSupportManifestDigest }
        await ctx.db.patch(middleResponse._id, {
          assessmentPins: updatedHistPins,
        })
        await ctx.db.patch(middleResponse.assessmentOpportunityId, {
          assessmentPins: updatedHistPins,
        })
      }
      for (const link of middleLinks) {
        if (link.dependency.kind === 'snapshot') {
          await ctx.db.patch(link._id, {
            dependency: { ...link.dependency, supportManifestDigest: histSupportManifestDigest },
          })
        }
      }
    })

    // Confirm valid historical middle basis passes Admission and Brief.
    expect((await t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
      studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))).readiness.status).toBe('ready')

    // (b) Middle historical 40% result MUST block ALL THREE (Admission, Brief, Open)!
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { serverScorePercent: 40 }))
    await assertAllThreeBlocked('middle-40-percent')
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { serverScorePercent: middleAttempt.serverScorePercent }))

    // (a1) Historical basis content revision drift MUST block ALL THREE identically!
    await t.run(ctx => ctx.db.patch(middleContent._id, { revision: 99 }))
    await assertAllThreeBlocked('hist-content-rev-drift')
    await t.run(ctx => ctx.db.patch(middleContent._id, { revision: middleContent.revision }))

    // (a2) Historical basis content objective scope drift MUST block ALL THREE identically!
    await t.run(ctx => ctx.db.patch(middleContent._id, { objectiveId: dep.depObjectiveId }))
    await assertAllThreeBlocked('hist-objective-scope-drift')
    await t.run(ctx => ctx.db.patch(middleContent._id, { objectiveId: middleContent.objectiveId }))

    // (a3) Historical basis source-pin drift MUST block ALL THREE identically!
    const otherSourceId = await t.run(async (ctx) => {
      const identId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId: ids.voidId, origin: 'user_url', externalKey: 'https://example.com/other-source', canonicalUrl: 'https://example.com/other-source',
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId, sourceIdentityId: identId, learningVoidId: ids.voidId, blueprintRevisionId: ids.blueprintRevisionId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://example.com/other-source', contentHash: 'b'.repeat(64), createdAt: BASE_NOW,
      })
    })
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { sourceSnapshotIdsJson: JSON.stringify([String(otherSourceId)]) }))
    await assertAllThreeBlocked('hist-source-pin-drift')
    await t.run(ctx => ctx.db.patch(middleAttempt._id, { sourceSnapshotIdsJson: histPatch.sourceSnapshotIdsJson }))

    // Restore sealed v2 middle basis entry -> Admission, Brief, AND Open ALL succeed!
    await t.run(async (ctx) => {
      await ctx.db.patch(middleAttempt._id, {
        rubricSnapshot: middleAttempt.rubricSnapshot,
        rubricVersion: middleAttempt.rubricVersion,
        scoringExecutionId: middleAttempt.scoringExecutionId,
        sourceSnapshotIdsJson: middleAttempt.sourceSnapshotIdsJson,
        contentRevision: middleAttempt.contentRevision,
        assessmentPins: middleAttempt.assessmentPins,
      })
      await ctx.db.patch(middleContent._id, { contentVersion: middleContent.contentVersion })
      if ('assessmentPins' in middleResponse) {
        await ctx.db.patch(middleResponse._id, { assessmentPins: middleResponse.assessmentPins })
        await ctx.db.patch(middleResponse.assessmentOpportunityId, { assessmentPins: middleResponse.assessmentPins })
      }
      for (const link of middleLinks) {
        await ctx.db.patch(link._id, { dependency: link.dependency })
      }
    })
    expect((await t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
      studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))).readiness.status).toBe('ready')
    expect((await t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, userId, {
      studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))).prerequisites).toMatchObject([{ proofAvailability: 'available' }])
    expect(await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: 'ladder-parity-restored-ok',
      studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
      expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: 'lp-ep-restored',
      candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
    }, true)).toMatchObject({ status: 'opened' })
  })

  test('R1b #4 regression: readSavedLearnScoringState fails closed when saved attempt contradicts execution essential evidence, opportunity phase, or scorerVersion', async () => {
    // Case 1: 90% missing essential -> needs_review; mutating attempt.allEssentialCriteriaMet to true MUST fail closed!
    const failedRun = await publish(CONTRACT_V2, 'saved-contra-fail', { missEssential: true })
    const failedOpen = await failedRun.owner.mutation(api.learnV2Mastery.openIndependentApplication, failedRun.request)
    if (failedOpen.status !== 'opened') throw new Error(JSON.stringify(failedOpen))
    const failedAccept = await failedRun.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'saved-contra-fail-accept',
        response: {
          target: { assessmentOpportunityId: failedOpen.assessmentOpportunityId }, expectedRevision: failedOpen.revision,
          payload: { kind: 'text', text: 'Speed is 1 m/s.' }, confidence: 4,
        },
      },
    })
    if (failedAccept.kind !== 'accepted') throw new Error(JSON.stringify(failedAccept))
    const failedScore = await failedRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: failedAccept.submissionId, idempotencyKey: 'saved-contra-fail-score',
    })
    expect(failedScore).toMatchObject({ status: 'scored', result: { scorePercent: 90, feedbackCodes: ['needs_review'] } })

    const failedIds = await failedRun.t.run(async (ctx) => {
      const opp = (await ctx.db.get(failedOpen.assessmentOpportunityId))!
      const attempt = (await ctx.db.get(opp.authoritativeAttemptId!))!
      return { attempt }
    })
    await failedRun.t.run(ctx => ctx.db.patch(failedIds.attempt._id, { allEssentialCriteriaMet: true }))
    await expect(failedRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: failedAccept.submissionId, idempotencyKey: 'saved-contra-fail-replay',
    })).rejects.toThrow(/Learn scored result unavailable/)
    await failedRun.t.run(ctx => ctx.db.patch(failedIds.attempt._id, { allEssentialCriteriaMet: false }))
    expect(await failedRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: failedAccept.submissionId, idempotencyKey: 'saved-contra-fail-restored',
    })).toMatchObject({ status: 'scored', result: { scorePercent: 90, feedbackCodes: ['needs_review'] } })

    // Cases 2 & 3: Passing v2 attempt -> missing execution.allEssentialCriteriaMet OR wrong attempt.scorerVersion MUST fail closed!
    const passRun = await publish(CONTRACT_V2, 'saved-contra-pass', { missEssential: false })
    const passOpen = await passRun.owner.mutation(api.learnV2Mastery.openIndependentApplication, passRun.request)
    if (passOpen.status !== 'opened') throw new Error(JSON.stringify(passOpen))
    const passAccept = await passRun.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'saved-contra-pass-accept',
        response: {
          target: { assessmentOpportunityId: passOpen.assessmentOpportunityId }, expectedRevision: passOpen.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' }, confidence: 5,
        },
      },
    })
    if (passAccept.kind !== 'accepted') throw new Error(JSON.stringify(passAccept))
    const passScore = await passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: passAccept.submissionId, idempotencyKey: 'saved-contra-pass-score',
    })
    expect(passScore).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    const passRows = await passRun.t.run(async (ctx) => {
      const opp = (await ctx.db.get(passOpen.assessmentOpportunityId))!
      const attempt = (await ctx.db.get(opp.authoritativeAttemptId!))!
      const execution = (await ctx.db.get(attempt.scoringExecutionId!))!
      return { attempt, execution }
    })

    // Case 2: Missing execution.allEssentialCriteriaMet
    await passRun.t.run(ctx => ctx.db.patch(passRows.execution._id, { allEssentialCriteriaMet: undefined }))
    await expect(passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: passAccept.submissionId, idempotencyKey: 'saved-contra-missing-exec-essential',
    })).rejects.toThrow(/Learn scored result unavailable/)
    await passRun.t.run(ctx => ctx.db.patch(passRows.execution._id, { allEssentialCriteriaMet: true }))

    // Case 3: Wrong attempt.scorerVersion
    await passRun.t.run(ctx => ctx.db.patch(passRows.attempt._id, { scorerVersion: 'wrong-scorer.v0' }))
    await expect(passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: passAccept.submissionId, idempotencyKey: 'saved-contra-wrong-scorer-ver',
    })).rejects.toThrow(/Learn scored result unavailable/)
    await passRun.t.run(ctx => ctx.db.patch(passRows.attempt._id, { scorerVersion: passRows.attempt.scorerVersion }))

    // Restoring execution & attempt returns clean pass again.
    expect(await passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: passAccept.submissionId, idempotencyKey: 'saved-contra-pass-restored',
    })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })
  })
})

describe('Stage A R3a + R3b consolidated regressions (Option 1 fixes #1-#8)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    control.hasPhaseE = false
    control.measurement = true
    control.protocol = null
    control.epochs.clear()
    control.generateCompletionMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  async function prepareValidDirectV2CommitFixture(tag: string) {
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: lease.revision,
    })
    if (begun.status !== 'running') throw new Error(JSON.stringify(begun))
    const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
    })
    if (!genInput || !('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected Phase D input')
    const phaseD = genInput.phaseD
    const r2Route = resolveLearnModelRoute('R2_session_content', { legacyModel: 'openrouter/anthropic/claude-d11-gen' })
    const r4Route = resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: 'openrouter/anthropic/claude-d11-ver' })
    const r2Snapshot = snapshotLearnModelRouteForDispatch(r2Route)
    const r4Snapshot = snapshotLearnModelRouteForDispatch(r4Route)

    const payloadDecision = buildLearnGenerationProviderPayload({
      brief: phaseD.brief,
      primarySources: phaseD.primarySources.map(src => ({ alias: src.alias, excerpt: src.excerpt!, excerptDigest: src.excerptDigest })),
      retrievalSources: phaseD.retrievalSources.map(src => ({ alias: src.alias, excerpt: src.excerpt!, excerptDigest: src.excerptDigest })),
      assessmentContract: phaseD.assessmentContract,
    })
    if (!payloadDecision.allowed) throw new Error(payloadDecision.code)

    const frozenGen = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      separatedTeachingOnly: true,
      requestedModel: r2Route.model.trim(),
      modelRoute: r2Route,
      payload: payloadDecision.payload,
      forbiddenRawIds: phaseD.forbiddenRawIds,
      commandIntentDigest: phaseD.commandIntentDigest,
      executionInputDigest: phaseD.executionInputDigest,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenGen.ok) throw new Error(frozenGen.failureReason)

    const mark1 = await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
      briefPayloadDigest: phaseD.briefPayloadDigest ?? payloadDecision.providerRequestDigest,
      providerRequestBytes: frozenGen.frozen.wireRequestBytes,
      providerMaxRequestBytes: frozenGen.frozen.maxRequestBytes,
      providerMaxResponseBytes: frozenGen.frozen.requestedExecution.maxResponseBytes,
      providerTimeoutMs: frozenGen.frozen.requestedExecution.timeoutMs,
      providerPayloadPolicyVersion: frozenGen.frozen.policyVersion,
      providerModel: r2Route.model.trim(),
      dispatchRouteSnapshotR2: r2Snapshot,
      dispatchProtocolVersion: 2,
    })
    expect(mark1).toMatchObject({ status: 'ok' })

    const call1ResponseId = `call1-${tag}`
    const call2ResponseId = `call2-${tag}`
    const verifierResponseId = `ver-${tag}`
    await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerResponseId: call1ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
    })

    const rawFullCandidate = makePhaseDCandidate({
      primaryObjectiveAlias: phaseD.brief.goal.primaryObjective.alias,
      primarySourceAlias: phaseD.primarySources[0]!.alias,
      rubric: null,
      omitApplicationSurface: false,
      tag,
    })
    rawFullCandidate.claims.push({
      order: 2,
      claim: `Held-out application grounding: total linear momentum is conserved in an isolated system with zero net external force (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: phaseD.brief.goal.primaryObjective.alias,
      supportSourceSnapshotIds: [phaseD.primarySources[0]!.alias],
      t1Attribution: null,
    })
    const appSurf = rawFullCandidate.surfaces.find(s => s.role === 'independent_application_prompt')!
    appSurf.claimOrders = [2]
    appSurf.ranges = appSurf.ranges.map(r => ({ ...r, claimOrders: [2] }))
    appSurf.body = {
      ...appSurf.body,
      segments: appSurf.body.segments.map(seg => ({ ...seg, claimOrders: [2] })),
    }
    const normalizedFull = normalizeLearnV2SessionContentV2ProviderOutput(
      rawFullCandidate,
      {
        sourceAliases: new Map(Object.entries(phaseD.sourceAliases)),
        objectiveAliases: new Map(Object.entries(phaseD.objectiveAliases)),
        serverGeneratorVersion: LEARN_V2_GENERATOR_VERSION_V2,
      },
      null,
    )
    const normalizedFullWithManifest = {
      ...normalizedFull,
      surfaceManifestDigest: computeSurfaceManifestDigest(normalizedFull.surfaces as never),
    }
    const validatedCandidate = validateLearnV2TeachingCandidateV2(normalizedFullWithManifest, {
      primaryObjectiveId: phaseD.primaryObjective.objectiveId,
      acceptedPrimarySourceSnapshotIds: phaseD.primarySources.map(s => s.sourceSnapshotId),
      acceptedRetrievalSourceSnapshotIds: phaseD.retrievalSources.map(s => s.sourceSnapshotId),
      retrievalTargetObjectiveId: null,
      failedCaseAlias: null,
      assessmentRubricSeparated: true,
    })
    expect(validatedCandidate.purpose).toBe(phaseD.purpose)
    expect(validatedCandidate.workload).toBe(phaseD.workload)
    expect(validatedCandidate.retrievalState.status).toBe(phaseD.retrievalStatus)
    expect(validatedCandidate.remediationManifest).toBeNull()
    const merged = {
      candidate: validatedCandidate,
      candidateDigest: sha256LearnDigest(validatedCandidate),
    }

    const frozenApp = buildFrozenHeldOutApplicationRequest({
      requestedModel: r2Route.model.trim(),
      modelRoute: r2Route,
      purpose: phaseD.purpose,
      workload: phaseD.workload,
      primaryObjective: {
        alias: phaseD.brief.goal.primaryObjective.alias,
        title: phaseD.primaryObjective.title,
        capability: phaseD.primaryObjective.capability,
        depth: phaseD.primaryObjective.depth,
      },
      assessmentContract: phaseD.assessmentContract,
      primarySources: phaseD.primarySources.map(src => ({ alias: src.alias, excerpt: src.excerpt!, excerptDigest: src.excerptDigest })),
      forbiddenRawIds: phaseD.forbiddenRawIds,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenApp.ok) throw new Error(frozenApp.failureReason)

    const mark2 = await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
      heldOutApplicationRequestDigest: frozenApp.frozen.requestDigest,
      dispatchRouteSnapshotR2: r2Snapshot,
    })
    expect(mark2).toMatchObject({ status: 'ok' })

    await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerResponseId: call2ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
      heldOutApplicationRequestDigest: frozenApp.frozen.requestDigest,
    })

    const frozenVerifier = buildFrozenPublicationVerificationRequest({
      requestedModel: r4Route.model.trim(),
      modelRoute: r4Route,
      candidate: merged.candidate,
      consumedEvidence: phaseD.consumedEvidence,
      primaryObjective: phaseD.primaryObjective,
      retrievalTarget: phaseD.retrievalTarget,
      remediation: phaseD.remediation,
      catalogueGate: phaseD.catalogueGate,
      generatorExecutionPin: {
        generatorObservedModel: r2Route.model.trim(),
        generatorResponseId: call1ResponseId,
        generatorRequestDigest: frozenGen.frozen.providerRequestDigest,
        additionalForbiddenGeneratorResponseIds: [call2ResponseId],
      },
      allowTeachingOnlyLowerTiers: false,
      assessmentRubricSeparated: true,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenVerifier.ok) throw new Error(frozenVerifier.failureReason)

    const markVer = await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
      heldOutApplicationRequestDigest: frozenApp.frozen.requestDigest,
      candidateDigest: merged.candidateDigest,
      verifierRequestDigest: frozenVerifier.frozen.verifierRequestDigest,
      verifierModel: r4Route.model.trim(),
      verifierRouted: true,
      dispatchRouteSnapshotR4: r4Snapshot,
      dispatchProtocolVersion: 2,
    })
    expect(markVer).toMatchObject({ status: 'ok' })

    const verifierDecisionsJson = buildPassingVerifierContentFromRequest(frozenVerifier.frozen.generateParams)
    const verifierResponseEnvelopeJson = JSON.stringify({
      id: verifierResponseId,
      model: r4Route.model.trim(),
      finish_reason: 'stop',
      usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
    })

    return {
      t,
      owner,
      ids,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest: frozenGen.frozen.providerRequestDigest,
      heldOutApplicationRequestDigest: frozenApp.frozen.requestDigest,
      candidate: merged.candidate,
      candidateDigest: merged.candidateDigest,
      verifierRequestDigest: frozenVerifier.frozen.verifierRequestDigest,
      verifierDecisionsJson,
      verifierResponseEnvelopeJson,
      call1ResponseId,
      call2ResponseId,
      verifierResponseId,
      r4Model: r4Route.model.trim(),
    }
  }

  test('Fix #1: rejects adversarial provider generatorVersion/model on Call 1 & Call 2 and strips all untrusted metadata from live & post-rollback learner projections', async () => {
    const adversarialText = 'docking speed (500 × 1.6) / (500 + 300) = 1 m/s'

    // (a) Adversarial Call 1 generatorVersion fails closed with 0 Call 2 calls.
    {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f1-c1-genver' })
      simulateProviders(CONTRACT_V2, 'f1-c1-genver', false, undefined, 'surface', {
        mutateCandidate: (cand) => {
          ;(cand as Record<string, unknown>).generatorVersion = adversarialText
        },
      })
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (b) Adversarial Call 2 generatorVersion fails closed with 0 verifier calls.
    {
      control.generateCompletionMock.mockReset()
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f1-c2-genver' })
      simulateProviders(CONTRACT_V2, 'f1-c2-genver', false, undefined, 'surface', {
        mutateHeldOutApplication: (app) => {
          ;(app as Record<string, unknown>).generatorVersion = adversarialText
        },
      })
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
      expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (c) Adversarial Call 1 response model fails closed with 0 Call 2 calls.
    {
      control.generateCompletionMock.mockReset()
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f1-c1-model' })
      simulateProviders(CONTRACT_V2, 'f1-c1-model', false, undefined, 'surface', {
        mutateTeachingResponse: (resp) => {
          resp.model = adversarialText
        },
      })
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (d) Adversarial Call 2 response model fails closed with 0 verifier calls.
    {
      control.generateCompletionMock.mockReset()
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f1-c2-model' })
      simulateProviders(CONTRACT_V2, 'f1-c2-model', false, undefined, 'surface', {
        mutateHeldOutResponse: (resp) => {
          resp.model = adversarialText
        },
      })
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
      expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (e) Clean publication stamps server-issued generatorVersion on DB row and strips ALL provider metadata
    //     from both learner endpoints (live AND post-rollback), including on pre-seeded tampered historical rows!
    control.generateCompletionMock.mockReset()
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f1-proj-audit' })
    simulateProviders(CONTRACT_V2, 'f1-proj-audit', false)
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const stored = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!
    expect(stored.generatorVersion).toBe(LEARN_V2_GENERATOR_VERSION_V2)

    const forbiddenKeys = [
      'generatorVersion', 'providerModel', 'providerRequestId', 'modelRoutingVersion',
      'verificationReceipt', 'verifierRequestDigest', 'remediationManifestJson',
      'briefSnapshotId', 'assessmentRubricSnapshot',
    ]
    const assertMetadataStripped = (projection: unknown) => {
      expect(projection).not.toBeNull()
      const rec = projection as Record<string, unknown>
      for (const k of forbiddenKeys) {
        expect(Object.prototype.hasOwnProperty.call(rec, k), `Unexpected learner projection key: ${k}`).toBe(false)
      }
      const serialized = JSON.stringify(projection)
      expect(serialized).not.toContain(adversarialText)
      expect(serialized).not.toContain('mistralai/mistral-small-2603')
      expect(serialized).not.toContain(LEARN_V2_GENERATOR_VERSION_V2)
    }

    assertMetadataStripped(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }))
    const liveDelivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'f1-live-delivery',
    })
    assertMetadataStripped(liveDelivery.value)

    // Pre-seed tampered historical row (matching a pre-fix row with provider-supplied generatorVersion/providerModel).
    await t.run(async (ctx) => {
      const content = (await ctx.db.get(stored._id))!
      const brief = (await ctx.db.get(content.briefSnapshotId!))!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const reconstructedClaims = []
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentClaimId', claim._id))
          .collect()
        reconstructedClaims.push({
          order: claim.order,
          claim: claim.claim,
          provenanceTier: 'T0_accepted_evidence' as const,
          evidenceGroup: claim.evidenceGroup!,
          targetObjectiveId: String(claim.targetObjectiveId!),
          supportSourceSnapshotIds: supports.map(s => String(s.sourceSnapshotId!)),
          t1Attribution: null,
        })
      }
      const reconstructedSurfaces = blocks.map((b) => {
        const binding = JSON.parse(b.bindingManifestJson!) as { ranges: unknown[], comparisonGuide?: unknown }
        return {
          surfaceId: b.surfaceId!,
          role: b.surfaceRole!,
          path: b.surfacePath!,
          targetObjectiveId: String(b.targetObjectiveId!),
          evidenceGroup: LEARN_V2_SURFACE_REGISTRY[b.surfaceRole!].evidenceGroup,
          caseRole: b.caseRole!,
          caseAlias: b.caseAlias ?? null,
          releaseBoundary: b.releaseBoundary!,
          provenanceTier: 'T0_accepted_evidence' as const,
          provenanceLabel: 'source_checked' as const,
          t1Attribution: null,
          body: JSON.parse(b.richBodyJson!),
          canonicalText: b.content!,
          canonicalTextDigest: b.canonicalTextDigest!,
          ranges: binding.ranges,
          claimOrders: JSON.parse(b.claimOrdersJson!),
          comparisonGuide: binding.comparisonGuide ?? null,
          fadedPractice: b.fadedPracticeJson ? JSON.parse(b.fadedPracticeJson) : null,
        }
      })
      const historicalDigest = sha256LearnDigest({
        version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
        generatorVersion: adversarialText,
        purpose: brief.purpose,
        workload: brief.workload,
        primaryObjectiveId: String(content.objectiveId!),
        retrievalState: { status: 'not_applicable_no_prior_teaching', briefMarker: brief.retrievalMarker! },
        teachingAvailability: content.teachingAvailability!,
        assessmentEligibility: content.assessmentEligibility!,
        assessmentRubric: null,
        surfaces: reconstructedSurfaces,
        claims: reconstructedClaims,
        remediationManifest: null,
        surfaceManifestDigest: content.surfaceManifestDigest!,
      })
      await ctx.db.patch(content._id, {
        generatorVersion: adversarialText,
        providerModel: adversarialText,
        candidateDigest: historicalDigest,
      })
    })

    // Live read on tampered historical row strips adversarial metadata cleanly.
    assertMetadataStripped(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }))
    assertMetadataStripped((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'f1-hist-delivery',
    })).value)

    // Rollback (open-weight routing disabled) read STILL strips adversarial metadata cleanly.
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    assertMetadataStripped(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }))
    assertMetadataStripped((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'f1-rollback-delivery',
    })).value)
  })

  test.each([
    { treatment: false, trigger: 'cohort_entitlement_revoked' as const },
    { treatment: false, trigger: 'purge_source_evidence_policy_denied' as const },
    { treatment: false, trigger: 'prohibited_excerpt' as const },
    { treatment: false, trigger: 'mutated_excerpt_text' as const },
    { treatment: false, trigger: 'account_deletion_tombstone' as const },
    { treatment: true, trigger: 'cohort_entitlement_revoked' as const },
    { treatment: true, trigger: 'purge_source_evidence_policy_denied' as const },
    { treatment: true, trigger: 'prohibited_excerpt' as const },
    { treatment: true, trigger: 'mutated_excerpt_text' as const },
    { treatment: true, trigger: 'account_deletion_tombstone' as const },
  ])('Fix #2 (G-01): mid-Call-1 withdrawal ($trigger, treatment=$treatment) blocks BEFORE Call 2 with exactly 1 provider call and clean lease settlement', async ({ treatment, trigger }) => {
    const tag = `f2-${treatment ? 'treat' : 'ord'}-${trigger}`
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
      onAfterTeachingCall: async () => {
        if (trigger === 'cohort_entitlement_revoked') {
          await t.mutation(internal.learnV2Access.setCohortEntitlement, {
            tokenIdentifier: OWNER.tokenIdentifier,
            enabled: false,
          })
        }
        else if (trigger === 'purge_source_evidence_policy_denied') {
          let pending = true
          while (pending) {
            const purgeRes = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
              userId: OWNER.tokenIdentifier,
              sourceIdentityId: ids.sourceIdentityId,
              reason: 'policy_denied',
            })
            pending = purgeRes.pending
          }
        }
        else if (trigger === 'prohibited_excerpt') {
          await t.run(ctx => ctx.db.patch(ids.sourceExcerptId, { rightsStatus: 'prohibited' }))
        }
        else if (trigger === 'mutated_excerpt_text') {
          await t.run(ctx => ctx.db.patch(ids.sourceExcerptId, { excerpt: 'Mutated excerpt text injected mid-Call-1.' }))
        }
        else if (trigger === 'account_deletion_tombstone') {
          await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
            userId: OWNER.tokenIdentifier,
            status: 'active',
            phase: 'learnV2',
            startedAt: Date.now(),
            updatedAt: Date.now(),
          }))
        }
      },
    })

    const res = await t.action(
      treatment
        ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
        : internal.learnV2SessionContent.executeSessionContentGeneration,
      { tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1 },
    )
    expect(res).toMatchObject({ status: 'blocked' })
    // CRITICAL G-01 assertion: Call 1 executed, ZERO Call 2 / verifier provider calls dispatched!
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)

    const state = await t.run(async ctx => ({
      job: (await ctx.db.get(ids.jobId))!,
      session: (await ctx.db.get(ids.sessionId))!,
      content: await ctx.db.query('sessionContent').first(),
    }))
    expect(state.job.status).toBe('blocked')
    expect(state.job.leaseToken).toBeUndefined()
    expect(state.job.leaseExpiresAt).toBeUndefined()
    expect(state.job.checkpoint).toBeUndefined()
    expect(state.job.heldOutApplicationRequestDigest).toBeUndefined()
    if (trigger === 'cohort_entitlement_revoked' || trigger === 'account_deletion_tombstone') {
      expect(state.job.terminalReason).toBe('access_revoked')
    }
    else {
      expect(['stale_brief_input', 'source_unavailable', 'evidence_unavailable']).toContain(state.job.terminalReason)
    }
    expect(state.session.status).toBe('blocked')
    expect(state.content).toBeNull()
  })

  test('Fix #3: remediation claim text & manifest persisted digest revalidation fails closed on both learner endpoints when retrieval claim text or manifest is mutated', async () => {
    const { t, owner, ids, request } = await publish(CONTRACT_V2, 'f3-rem-base', { missEssential: true })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId: opened.assessmentOpportunityId,
      idempotencyKey: 'f3-rem-submit-fail', response: 'Coupled speed is 1 m/s.', confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))
    expect(submitted.state).toBe('needs_review')

    // Seed a prior taught retrieval objective + remediation session with retrieval selected.
    const { remSessionId, remJobId } = await t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-f3-rem-${now}` })
      const priorObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        order: 1,
        title: 'Impulse Fundamentals',
        capability: 'Identify impulse conservation conditions',
        depth: 'working',
        estimatedMinutes: 30,
        assessmentContract: CONTRACT_V2,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: priorObjId,
        sourceSnapshotId: ids.sourceSnapshotId,
        coverage: 'strong',
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 2 * HOUR_MS,
        serverTime: now - 2 * HOUR_MS,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: priorObjId,
        studySessionId: ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('f3-prior-exp'),
        deliveryReceiptHash: sha256LearnDigest('f3-prior-receipt'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.provenance.v1',
      })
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
      await ctx.db.insert('studySessionRetrievalObjectives', {
        userId: OWNER.tokenIdentifier,
        studySessionId: remSessionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: priorObjId,
        order: 0,
      })
      const remJobId = await seedGenerationJob(ctx, { ...ids, sessionId: remSessionId }, 'f3-rem-job', {
        purpose: 'remediation',
        followUpReason: 'scored_remediation',
        basisAttemptId: submitted.attemptId,
      })
      return { remSessionId, remJobId }
    })

    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V2, 'f3-rem-gen', false)
    const remRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: remJobId, expectedRevision: 1,
    })
    expect(remRes, (await t.run(ctx => ctx.db.get(remJobId)))?.terminalReason).toMatchObject({ status: 'ready' })

    const remData = await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', remSessionId)).unique())!
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id)).collect()
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id)).collect()
      return { content, claims, blocks }
    })
    expect(remData.content.remediationManifestJson).toBeTruthy()
    const retrievalClaim = remData.claims.find(c => c.evidenceGroup === 'retrieval')!
    const appBlock = remData.blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
    expect(retrievalClaim).toBeDefined()
    expect(appBlock).toBeDefined()

    const assertClosedWithZeroDisclosure = (res: unknown, forbiddenNeedle: string) => {
      if (res !== null) {
        expect(res).toMatchObject({ status: 'blocked', blocks: [], claims: [], supports: [] })
      }
      expect(JSON.stringify(res)).not.toContain(forbiddenNeedle)
    }

    // Unmutated remediation reads cleanly on both learner endpoints (with 0 remediation opportunities).
    expect(await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', remSessionId)).collect())).toEqual([])
    const unmutatedQuery = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })
    expect(unmutatedQuery).toMatchObject({ status: 'published' })
    const unmutatedDelivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: remSessionId,
      idempotencyKey: 'f3-rem-unmutated-delivery',
    })
    expect(unmutatedDelivery.value).toMatchObject({ status: 'published' })

    // (a) Mutate ONLY the visible retrieval claim text to the held-out application prompt text -> BOTH endpoints fail closed!
    await t.run(ctx => ctx.db.patch(retrievalClaim._id, { claim: appBlock.content! }))
    assertClosedWithZeroDisclosure(
      await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId }),
      appBlock.content!,
    )
    assertClosedWithZeroDisclosure(
      (await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: remSessionId,
        idempotencyKey: 'f3-rem-mutated-app-delivery',
      })).value,
      appBlock.content!,
    )

    // (b) Mutate ONLY the visible retrieval claim text to private grounding text -> BOTH endpoints fail closed!
    const privateGroundingText = 'Held-out private grounding claim leaked into retrieval.'
    await t.run(ctx => ctx.db.patch(retrievalClaim._id, { claim: privateGroundingText }))
    assertClosedWithZeroDisclosure(
      await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId }),
      privateGroundingText,
    )
    assertClosedWithZeroDisclosure(
      (await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: remSessionId,
        idempotencyKey: 'f3-rem-mutated-grounding-delivery',
      })).value,
      privateGroundingText,
    )

    // Restore claim text -> both endpoints read cleanly again, then start session and verify in_progress mutation returns exact null!
    await t.run(ctx => ctx.db.patch(retrievalClaim._id, { claim: retrievalClaim.claim }))
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })).toMatchObject({ status: 'published' })
    expect((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: remSessionId,
      idempotencyKey: 'f3-rem-restored-delivery',
    })).value).toMatchObject({ status: 'published' })

    const remSessionDoc = (await t.run(ctx => ctx.db.get(remSessionId)))!
    await t.run(ctx => ctx.db.patch(remSessionId, { scheduledStartAt: Date.now() - 1 }))
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: remSessionId,
      expectedSessionRevision: remSessionDoc.revision,
      expectedContentRevision: remData.content.revision,
      idempotencyKey: 'f3-rem-start-session',
    })).toMatchObject({ status: 'in_progress' })

    await t.run(ctx => ctx.db.patch(retrievalClaim._id, { claim: appBlock.content! }))
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })).toBeNull()
    expect((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: remSessionId,
      idempotencyKey: 'f3-rem-inprogress-mutated-delivery',
    })).value).toBeNull()

    // (c) Restore claim text, then remove persisted remediationManifestJson -> BOTH endpoints return null!
    await t.run(ctx => ctx.db.patch(retrievalClaim._id, { claim: retrievalClaim.claim }))
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })).toMatchObject({ status: 'published' })
    await t.run(ctx => ctx.db.patch(remData.content._id, { remediationManifestJson: undefined }))
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: remSessionId })).toBeNull()
    expect((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: remSessionId,
      idempotencyKey: 'f3-rem-missing-manifest-delivery',
    })).value).toBeNull()
  })

  test('Fix #5: enforces stage-specific Call 1 + Call 2 reconciliation identity, model compatibility, verifier independence on direct commit, and retry policy with 2-lease ceiling', async () => {
    // Baseline sanity: unmodified direct v2 commit fixture publishes ready cleanly!
    {
      const base = await prepareValidDirectV2CommitFixture('f5-direct-ok')
      const ok = await base.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: base.ids.jobId,
        leaseToken: base.leaseToken,
        expectedRevision: base.expectedRevision,
        providerRequestDigest: base.providerRequestDigest,
        heldOutApplicationRequestDigest: base.heldOutApplicationRequestDigest,
        candidateDigest: base.candidateDigest,
        verifierRequestDigest: base.verifierRequestDigest,
        candidateJson: JSON.stringify(base.candidate),
        verifierDecisionsJson: base.verifierDecisionsJson,
        verifierResponseEnvelopeJson: base.verifierResponseEnvelopeJson,
      })
      expect(ok).toMatchObject({ status: 'ready' })
    }

    // (a) Direct commit rejecting verifierResponseId === call2ResponseId!
    {
      const f = await prepareValidDirectV2CommitFixture('f5-ver-eq-c2')
      const badEnvelope = JSON.stringify({
        id: f.call2ResponseId,
        model: f.r4Model,
        finish_reason: 'stop',
        usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
      })
      const res = await f.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: f.ids.jobId,
        leaseToken: f.leaseToken,
        expectedRevision: f.expectedRevision,
        providerRequestDigest: f.providerRequestDigest,
        heldOutApplicationRequestDigest: f.heldOutApplicationRequestDigest,
        candidateDigest: f.candidateDigest,
        verifierRequestDigest: f.verifierRequestDigest,
        candidateJson: JSON.stringify(f.candidate),
        verifierDecisionsJson: f.verifierDecisionsJson,
        verifierResponseEnvelopeJson: badEnvelope,
      })
      expect(res).not.toMatchObject({ status: 'ready' })
      expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (b) Direct commit rejecting incompatible Call 2 observed model!
    {
      const f = await prepareValidDirectV2CommitFixture('f5-bad-c2-model')
      await f.t.run(ctx => ctx.db.patch(f.ids.jobId, { heldOutApplicationResponseModel: 'openai/gpt-4o-mini' }))
      const res = await f.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: f.ids.jobId,
        leaseToken: f.leaseToken,
        expectedRevision: f.expectedRevision,
        providerRequestDigest: f.providerRequestDigest,
        heldOutApplicationRequestDigest: f.heldOutApplicationRequestDigest,
        candidateDigest: f.candidateDigest,
        verifierRequestDigest: f.verifierRequestDigest,
        candidateJson: JSON.stringify(f.candidate),
        verifierDecisionsJson: f.verifierDecisionsJson,
        verifierResponseEnvelopeJson: f.verifierResponseEnvelopeJson,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(await f.t.run(ctx => ctx.db.get(f.ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
      expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // (c) Call 2 timeout records reconciliation_required pinned to Call 2's own request digest (preserving Call 1 separately)!
    {
      control.generateCompletionMock.mockReset()
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f5-c2-timeout' })
      simulateProviders(CONTRACT_V2, 'f5-c2-timeout', false)
      const baseImpl = control.generateCompletionMock.getMockImplementation()!
      control.generateCompletionMock.mockImplementation(async (params) => {
        if (control.generateCompletionMock.mock.calls.length === 2) {
          const abortErr = new DOMException('Aborted', 'AbortError')
          expect(abortErr.name).toBe('AbortError')
          throw abortErr
        }
        return await baseImpl(params)
      })
      const timeoutRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(timeoutRes).toMatchObject({ status: 'blocked' })
      const state = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))
      expect(state.job.status).toBe('blocked')
      expect(state.job.terminalReason).toBe('reconciliation_required')
      expect(state.job.reconciliationState).toBe('required')
      expect(state.job.providerRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(state.job.providerResponseId).toMatch(/^generation-/)
      expect(state.job.heldOutApplicationRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(state.job.heldOutApplicationRequestDigest).not.toBe(state.job.providerRequestDigest)
      expect(state.job.reconciliationRequestDigest).toBe(state.job.heldOutApplicationRequestDigest)
      await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: ids.sessionId,
        expectedSessionRevision: state.session.revision,
        idempotencyKey: 'f5-timeout-retry-blocked',
      })).rejects.toThrow(/shortcut_forbidden|reconciliation_required/)
    }

    // (d) Definitive Call 2 pre-dispatch failure records not_required and succeeds cleanly on public retry (ordinary AND treatment)!
    for (const treatment of [false, true]) {
      control.generateCompletionMock.mockReset()
      const tag = `f5-c2-predispatch-${treatment ? 'treat' : 'ord'}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false)
      const baseImpl = control.generateCompletionMock.getMockImplementation()!
      let callCount = 0
      control.generateCompletionMock.mockImplementation(async (params) => {
        callCount += 1
        if (callCount === 2) {
          throw Object.assign(new Error('Call 2 pre-dispatch unavailable'), {
            aiGatewayFailureKind: 'not_dispatched',
            statusCode: 503,
          })
        }
        return await baseImpl(params)
      })
      const firstRun = await t.action(
        treatment
          ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
          : internal.learnV2SessionContent.executeSessionContentGeneration,
        { tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1 },
      )
      expect(firstRun).toMatchObject({ status: 'generation_failed' })
      const afterFail = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))
      expect(afterFail.job.status).toBe('failed')
      expect(afterFail.job.terminalReason).toBe('provider_unavailable')
      expect(afterFail.job.reconciliationState).toBe('not_required')
      expect(afterFail.job.reconciliationRequestDigest).toBeUndefined()
      expect(afterFail.job.heldOutApplicationRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(afterFail.job.heldOutApplicationResponseId).toBeUndefined()

      let retryJobId: Id<'learnJobs'>
      if (treatment) {
        const retried = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
          contract,
          studySessionId: ids.sessionId,
          expectedSessionRevision: afterFail.session.revision,
          idempotencyKey: `${tag}-retry`,
        })
        if (retried.status !== 'ok') throw new Error(JSON.stringify(retried))
        retryJobId = retried.result.jobId
      }
      else {
        const retried = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
          studySessionId: ids.sessionId,
          expectedSessionRevision: afterFail.session.revision,
          idempotencyKey: `${tag}-retry`,
        })
        retryJobId = retried.jobId
      }
      const secondRun = await t.action(
        treatment
          ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
          : internal.learnV2SessionContent.executeSessionContentGeneration,
        { tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1 },
      )
      expect(secondRun).toMatchObject({ status: 'ready' })
    }

    // (e) Malformed Call 2 output records not_required, succeeds on public retry, and enforces the 2-lease ceiling!
    {
      control.generateCompletionMock.mockReset()
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f5-c2-malformed' })
      simulateProviders(CONTRACT_V2, 'f5-c2-malformed', false)
      const baseImpl = control.generateCompletionMock.getMockImplementation()!
      control.generateCompletionMock.mockImplementation(async (params) => {
        const parsed = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
        if (parsed.callKind === 'held_out_application') {
          return {
            id: `heldout-malformed-${control.generateCompletionMock.mock.calls.length}`,
            model: params.model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{"broken":true}' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
          }
        }
        return await baseImpl(params)
      })

      const fail1 = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(fail1).toMatchObject({ status: 'generation_failed' })
      const state1 = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))
      expect(state1.job.reconciliationState).toBe('not_required')
      expect(state1.job.heldOutApplicationResponseId).toMatch(/^heldout-malformed-/)
      expect(state1.job.leaseToken).toBeUndefined()

      // First public retry (attempt 2 of 2) succeeds in queuing!
      const retry1 = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: ids.sessionId,
        expectedSessionRevision: state1.session.revision,
        idempotencyKey: 'f5-c2-malformed-retry-1',
      })
      expect(retry1.status).toBe('pending')

      const fail2 = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retry1.jobId, expectedRevision: 1,
      })
      expect(fail2).toMatchObject({ status: 'generation_failed' })
      const state2 = await t.run(ctx => ctx.db.get(ids.sessionId))

      // Attempt 3 MUST be rejected by the 2-lease ceiling!
      await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: ids.sessionId,
        expectedSessionRevision: state2!.revision,
        idempotencyKey: 'f5-c2-malformed-retry-2-over-budget',
      })).rejects.toThrow('key_cannot_reset_budget')
    }
  })

  test('Fix #6: after v2->v1 drift, mutating only the validated execution contract digest excludes the contradictory observation from BOTH remediation and cross-objective retrieval', async () => {
    const { t, owner, ids, request } = await publish(CONTRACT_V2, 'f6-exec-drift', { missEssential: true })
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submitted = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: ids.sessionId, expectedSessionRevision: request.expectedSessionRevision + 1,
      expectedContentRevision: request.expectedContentRevision, expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1, assessmentOpportunityId: opened.assessmentOpportunityId,
      idempotencyKey: 'f6-submit-drift', response: 'The speed is 1 m/s.', confidence: 4,
    })
    if (submitted.status !== 'completed') throw new Error(JSON.stringify(submitted))

    const { executionId, originalDigest } = await t.run(async (ctx) => {
      const attempt = (await ctx.db.get(submitted.attemptId))!
      const execution = (await ctx.db.get(attempt.scoringExecutionId!))!
      return { executionId: execution._id, originalDigest: execution.assessmentContractDigest }
    })
    expect(originalDigest).toBeTruthy()

    // Drift Objective A v2 -> v1 AND mutate ONLY execution.assessmentContractDigest!
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: CONTRACT_V1 })
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
      await ctx.db.patch(executionId, { assessmentContractDigest: sha256LearnDigest('contradictory-contract-digest') })
    })

    // (a) Remediation on Objective A MUST fail closed / block when execution contract digest contradicts attempt!
    const remJobId = await t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-f6-rem-${now}` })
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
      return await seedGenerationJob(ctx, { ...ids, sessionId: remSessionId }, 'f6-rem-job', {
        purpose: 'remediation',
        followUpReason: 'scored_remediation',
        basisAttemptId: submitted.attemptId,
      })
    })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V1, 'f6-rem-gen', false)
    const remRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: remJobId, expectedRevision: 1,
    })
    expect(remRes).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(0)

    // (b) Cross-objective retrieval on Objective B retrieving Objective A MUST ALSO exclude the contradictory observation!
    const { retJobId, objBId, priorExpId } = await t.run(async (ctx) => {
      const now = Date.now() + 2 * HOUR_MS
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-f6-ret-${now}` })
      const objBId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        order: 1,
        title: 'Impulse Transfer Follow-up',
        capability: 'Analyze impulse in open systems',
        depth: 'working',
        estimatedMinutes: 30,
        assessmentContract: CONTRACT_V1,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: objBId,
        sourceSnapshotId: ids.sourceSnapshotId,
        coverage: 'strong',
      })
      const priorExpId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 3 * HOUR_MS,
        serverTime: now - 3 * HOUR_MS,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('f6-prior-exp'),
        deliveryReceiptHash: sha256LearnDigest('f6-prior-receipt'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.provenance.v1',
      })
      const retSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: objBId,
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
      await ctx.db.insert('studySessionRetrievalObjectives', {
        userId: OWNER.tokenIdentifier,
        studySessionId: retSessionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        order: 0,
        priorDeliveryExposureId: priorExpId,
      })
      const retJobId = await seedGenerationJob(ctx, { ...ids, objectiveId: objBId, sessionId: retSessionId }, 'f6-ret-job')
      return { retJobId, objBId, priorExpId }
    })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V1, 'f6-ret-gen', false)
    const retRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: retJobId, expectedRevision: 1,
    })
    expect(retRes).toMatchObject({ status: 'ready' })
    const retGenPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content) as {
      brief: {
        retrievalTarget: { status: string }
        recentObservations: Array<{ targetRole: string, stage: string, gradingStatus: string, validityStatus: string, criterionOutcomes: unknown[] }>
      }
    }
    expect(retGenPayload.brief.retrievalTarget.status).toBe('selected')
    const contradictoryRetrievalObs = retGenPayload.brief.recentObservations.filter(
      obs => obs.targetRole === 'retrieval' && obs.stage === 'application' && obs.gradingStatus === 'scored' && obs.validityStatus === 'valid',
    )
    expect(contradictoryRetrievalObs).toEqual([])

    // (c) Restore execution.assessmentContractDigest -> cross-objective retrieval emits the valid observation again (with v2 criterionOutcomes stripped)!
    await t.run(ctx => ctx.db.patch(executionId, { assessmentContractDigest: originalDigest }))
    const restoredRetJobId = await t.run(async (ctx) => {
      const now = Date.now() + 3 * HOUR_MS
      await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-f6-ret-restored-${now}` })
      const restoredRetSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: objBId,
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
      await ctx.db.insert('studySessionRetrievalObjectives', {
        userId: OWNER.tokenIdentifier,
        studySessionId: restoredRetSessionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        order: 0,
        priorDeliveryExposureId: priorExpId,
      })
      return await seedGenerationJob(ctx, { ...ids, objectiveId: objBId, sessionId: restoredRetSessionId }, 'f6-ret-restored-job')
    })
    control.generateCompletionMock.mockClear()
    simulateProviders(CONTRACT_V1, 'f6-ret-restored-gen', false)
    const restoredRetRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: restoredRetJobId, expectedRevision: 1,
    })
    expect(restoredRetRes).toMatchObject({ status: 'ready' })
    const restoredPayload = JSON.parse(control.generateCompletionMock.mock.calls[0]![0].messages[1]!.content) as {
      brief: {
        retrievalTarget: { status: string }
        recentObservations: Array<{ targetRole: string, stage: string, gradingStatus: string, validityStatus: string, criterionOutcomes: unknown[] }>
      }
    }
    expect(restoredPayload.brief.retrievalTarget.status).toBe('selected')
    const restoredRetrievalObs = restoredPayload.brief.recentObservations.filter(
      obs => obs.targetRole === 'retrieval' && obs.stage === 'application' && obs.gradingStatus === 'scored' && obs.validityStatus === 'valid',
    )
    expect(restoredRetrievalObs.length).toBeGreaterThan(0)
    expect(restoredRetrievalObs[0]!.criterionOutcomes).toEqual([])
  })

  test('Fix #7: omits canonicalTextDigest and generatorVersion from both provider wire schemas, computes canonical SHA-256 digests server-side, and rejects tampered digests on direct commit', async () => {
    const teachingRequired = LEARN_V2_TEACHING_ONLY_GENERATOR_JSON_SCHEMA.required as string[]
    const teachingProps = LEARN_V2_TEACHING_ONLY_GENERATOR_JSON_SCHEMA.properties as Record<string, unknown>
    const teachingSurfaceSchema = (teachingProps.surfaces as { items: { required: string[], properties: Record<string, unknown> } }).items
    expect(teachingRequired).not.toContain('generatorVersion')
    expect(Object.prototype.hasOwnProperty.call(teachingProps, 'generatorVersion')).toBe(false)
    expect(teachingSurfaceSchema.required).not.toContain('canonicalTextDigest')
    expect(Object.prototype.hasOwnProperty.call(teachingSurfaceSchema.properties, 'canonicalTextDigest')).toBe(false)

    const heldOutRequired = LEARN_V2_HELD_OUT_APPLICATION_JSON_SCHEMA.required as string[]
    const heldOutProps = LEARN_V2_HELD_OUT_APPLICATION_JSON_SCHEMA.properties as Record<string, unknown>
    const heldOutSurfaceSchema = heldOutProps.surface as { required: string[], properties: Record<string, unknown> }
    expect(heldOutRequired).not.toContain('generatorVersion')
    expect(Object.prototype.hasOwnProperty.call(heldOutProps, 'generatorVersion')).toBe(false)
    expect(heldOutSurfaceSchema.required).not.toContain('canonicalTextDigest')
    expect(Object.prototype.hasOwnProperty.call(heldOutSurfaceSchema.properties, 'canonicalTextDigest')).toBe(false)

    // Realistic Call 1 & Call 2 responses without canonicalTextDigest / generatorVersion publish ready with exact server-computed digests.
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'f7-realistic' })
    simulateProviders(CONTRACT_V2, 'f7-realistic', false, undefined, 'surface', {
      mutateCandidate: (cand) => {
        expect('generatorVersion' in cand).toBe(false)
        for (const s of cand.surfaces) {
          expect('canonicalTextDigest' in s).toBe(false)
        }
      },
      mutateHeldOutApplication: (app) => {
        expect('generatorVersion' in app).toBe(false)
        expect('canonicalTextDigest' in app.surface).toBe(false)
      },
    })
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const blocks = await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique())!
      return await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id)).collect()
    })
    expect(blocks.length).toBeGreaterThanOrEqual(9)
    for (const block of blocks) {
      expect(block.canonicalTextDigest).toBe(sha256LearnDigest(block.content!))
    }

    // Tampered canonicalTextDigest on direct commit MUST fail closed!
    const f = await prepareValidDirectV2CommitFixture('f7-tampered-digest')
    const tamperedCandidate = structuredClone(f.candidate)
    tamperedCandidate.surfaces[0]!.canonicalTextDigest = sha256LearnDigest('wrong-canonical-text')
    const tamperedDigest = sha256LearnDigest(tamperedCandidate)
    await f.t.run(ctx => ctx.db.patch(f.ids.jobId, { candidateDigest: tamperedDigest }))
    const commitRes = await f.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: f.ids.jobId,
      leaseToken: f.leaseToken,
      expectedRevision: f.expectedRevision,
      providerRequestDigest: f.providerRequestDigest,
      heldOutApplicationRequestDigest: f.heldOutApplicationRequestDigest,
      candidateDigest: tamperedDigest,
      verifierRequestDigest: f.verifierRequestDigest,
      candidateJson: JSON.stringify(tamperedCandidate),
      verifierDecisionsJson: f.verifierDecisionsJson,
      verifierResponseEnvelopeJson: f.verifierResponseEnvelopeJson,
    })
    expect(commitRes).toMatchObject({ status: 'generation_failed' })
    expect(await f.t.run(ctx => ctx.db.get(f.ids.jobId))).toMatchObject({ terminalReason: 'candidate_invalid' })
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test('Fix #8: direct commit rejects mismatched srv_case_* hash suffix (srv_case_w_000000000000) instead of silently normalizing it', async () => {
    const f = await prepareValidDirectV2CommitFixture('f8-bad-case-hash')
    const forgedCandidate = structuredClone(f.candidate)
    const workedSurface = forgedCandidate.surfaces.find(s => s.role === 'worked_example_body')!
    expect(workedSurface.caseAlias).not.toBe('srv_case_w_000000000000')
    workedSurface.caseAlias = 'srv_case_w_000000000000'
    const forgedDigest = sha256LearnDigest(forgedCandidate)
    await f.t.run(ctx => ctx.db.patch(f.ids.jobId, { candidateDigest: forgedDigest }))

    const commitRes = await f.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: f.ids.jobId,
      leaseToken: f.leaseToken,
      expectedRevision: f.expectedRevision,
      providerRequestDigest: f.providerRequestDigest,
      heldOutApplicationRequestDigest: f.heldOutApplicationRequestDigest,
      candidateDigest: forgedDigest,
      verifierRequestDigest: f.verifierRequestDigest,
      candidateJson: JSON.stringify(forgedCandidate),
      verifierDecisionsJson: f.verifierDecisionsJson,
      verifierResponseEnvelopeJson: f.verifierResponseEnvelopeJson,
    })
    expect(commitRes).toMatchObject({ status: 'blocked' })
    expect(await f.t.run(ctx => ctx.db.get(f.ids.jobId))).toMatchObject({ terminalReason: 'protected_payload_blocked' })
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })
})

describe('Final surgical commit 2A regressions (F1-F8)', () => {
  test('F1 (P1): digest-consistent historical v2 row with provider-supplied surfaceId/caseAlias is withheld across Today, Journey, and Canvas on BOTH live and rollback reads while server-issued rows project cleanly', async () => {
    control.phaseDAdmission = true
    control.phaseDCanvasAdmission = true
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: '2a-f1-hist-ids' })
    await t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      if (user) {
        await ctx.db.patch(user._id, {
          learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() },
        })
      }
    })
    simulateProviders(CONTRACT_V2, '2a-f1-hist-ids', false)
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const readySession = (await t.run(ctx => ctx.db.get(ids.sessionId)))!
    // Attach factual Phase D Canvas thread, then re-enable measurement for live read checks.
    control.measurement = false
    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: readySession.revision,
      idempotencyKey: '2a-f1-attach-canvas',
    })
    control.measurement = true
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected Canvas attach')

    // 1. Positive control: properly server-issued v2 row projects cleanly on BOTH live and routing/measurement rollback reads!
    const assertCleanProjection = async (suffix: string) => {
      const sc = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
      expect(sc?.status).toBe('published')
      const scDel = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: ids.sessionId,
        idempotencyKey: `2a-f1-clean-sc-${suffix}`,
      })
      expect(scDel.value?.status).toBe('published')
      const journey = await owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      })
      expect(journey?.content?.revision).toBe(1)
      expect(journey?.teachingProjection?.status).toBe('available')
      const canvas = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
      expect(canvas?.status).toBe('ready')
      expect(canvas?.teachingProjection?.status).toBe('available')
      const canvasDel = await owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: attached.threadId,
        idempotencyKey: `2a-f1-clean-canvas-${suffix}`,
      })
      expect(canvasDel.value?.status).toBe('ready')
      expect(canvasDel.value?.teachingProjection?.status).toBe('available')
    }
    await assertCleanProjection('live')

    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    control.measurement = false
    await assertCleanProjection('rollback-routing-meas')

    // Restore live flags before seeding historical 3346e0b2 provider-supplied identifiers.
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
    control.measurement = true

    // 2. Patch stored blocks with provider-supplied surfaceId='answer_1_m_per_s' and caseAlias='key_1_m_per_s'
    //    AND recompute exact consistent surfaceManifestDigest, verificationReceipt.receiptDigest, and candidateDigest!
    const leakedSurfaceId = 'answer_1_m_per_s'
    const leakedCaseAlias = 'key_1_m_per_s'
    await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique())!
      const brief = (await ctx.db.get(content.briefSnapshotId!))!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const predBlock = blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const workedBlock = blocks.find(b => b.surfaceRole === 'worked_example_body')!
      await ctx.db.patch(predBlock._id, { surfaceId: leakedSurfaceId })
      await ctx.db.patch(workedBlock._id, { caseAlias: leakedCaseAlias })

      const patchedBlocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const reconstructedClaims = []
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentClaimId', claim._id))
          .collect()
        reconstructedClaims.push({
          order: claim.order,
          claim: claim.claim,
          provenanceTier: 'T0_accepted_evidence' as const,
          evidenceGroup: claim.evidenceGroup!,
          targetObjectiveId: String(claim.targetObjectiveId!),
          supportSourceSnapshotIds: supports.map(s => String(s.sourceSnapshotId!)),
          t1Attribution: null,
        })
      }
      const reconstructedSurfaces = patchedBlocks.map((b) => {
        const binding = JSON.parse(b.bindingManifestJson!) as { ranges: unknown[], comparisonGuide?: unknown }
        return {
          surfaceId: b.surfaceId!,
          role: b.surfaceRole!,
          path: b.surfacePath!,
          targetObjectiveId: String(b.targetObjectiveId!),
          evidenceGroup: LEARN_V2_SURFACE_REGISTRY[b.surfaceRole!].evidenceGroup,
          caseRole: b.caseRole!,
          caseAlias: b.caseAlias ?? null,
          releaseBoundary: b.releaseBoundary!,
          provenanceTier: 'T0_accepted_evidence' as const,
          provenanceLabel: 'source_checked' as const,
          t1Attribution: null,
          body: JSON.parse(b.richBodyJson!),
          canonicalText: b.content!,
          canonicalTextDigest: b.canonicalTextDigest!,
          ranges: binding.ranges,
          claimOrders: JSON.parse(b.claimOrdersJson!),
          comparisonGuide: binding.comparisonGuide ?? null,
          fadedPractice: b.fadedPracticeJson ? JSON.parse(b.fadedPracticeJson) : null,
        }
      })
      const newManifestDigest = computeSurfaceManifestDigest(reconstructedSurfaces as never)
      const origReceipt = content.verificationReceipt!
      const newReceiptDigest = sha256LearnDigest({
        version: origReceipt.version,
        verifierVersion: origReceipt.verifierVersion,
        verifierModel: origReceipt.verifierModel,
        verifierRequestDigest: origReceipt.verifierRequestDigest,
        verifierResponseId: origReceipt.verifierResponseId,
        verifiedAt: origReceipt.verifiedAt,
        entailmentPairCount: origReceipt.entailmentPairCount,
        surfaceVerdictCount: origReceipt.surfaceVerdictCount,
        retrievalTargetVerified: origReceipt.retrievalTargetVerified,
        remediationChangeVerified: origReceipt.remediationChangeVerified,
        surfaceManifestDigest: newManifestDigest,
      })
      const newCandidateDigest = sha256LearnDigest({
        version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
        generatorVersion: content.generatorVersion!,
        purpose: brief.purpose,
        workload: brief.workload,
        primaryObjectiveId: String(content.objectiveId!),
        retrievalState: { status: 'not_applicable_no_prior_teaching', briefMarker: brief.retrievalMarker! },
        teachingAvailability: content.teachingAvailability!,
        assessmentEligibility: content.assessmentEligibility!,
        assessmentRubric: null,
        surfaces: reconstructedSurfaces,
        claims: reconstructedClaims,
        remediationManifest: null,
        surfaceManifestDigest: newManifestDigest,
      })
      await ctx.db.patch(content._id, {
        surfaceManifestDigest: newManifestDigest,
        candidateDigest: newCandidateDigest,
        verificationReceipt: {
          ...origReceipt,
          receiptDigest: newReceiptDigest,
        },
      })
    })

    const assertWithheldAcrossAllFiveEndpoints = async (suffix: string) => {
      const sc = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
      expect(sc === null || (sc.status === 'blocked' && sc.blocks.length === 0)).toBe(true)
      expect(JSON.stringify(sc)).not.toContain(leakedSurfaceId)
      expect(JSON.stringify(sc)).not.toContain(leakedCaseAlias)

      const scDel = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: ids.sessionId,
        idempotencyKey: `2a-f1-withheld-sc-${suffix}`,
      })
      expect(scDel.value === null || (scDel.value.status === 'blocked' && scDel.value.blocks.length === 0)).toBe(true)
      expect(JSON.stringify(scDel)).not.toContain(leakedSurfaceId)
      expect(JSON.stringify(scDel)).not.toContain(leakedCaseAlias)

      const journey = await owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      })
      expect(journey === null || (journey.content === null && journey.teachingProjection === undefined)).toBe(true)
      expect(JSON.stringify(journey)).not.toContain(leakedSurfaceId)
      expect(JSON.stringify(journey)).not.toContain(leakedCaseAlias)

      const canvas = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
      expect(canvas === null || (canvas.status === 'blocked' && canvas.teachingProjection === undefined && canvas.phaseDTeaching === undefined)).toBe(true)
      expect(JSON.stringify(canvas)).not.toContain(leakedSurfaceId)
      expect(JSON.stringify(canvas)).not.toContain(leakedCaseAlias)

      const canvasDel = await owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: attached.threadId,
        idempotencyKey: `2a-f1-withheld-canvas-${suffix}`,
      })
      expect(
        canvasDel.value === null
        || (canvasDel.value.status === 'blocked' && canvasDel.value.teachingProjection === undefined && canvasDel.value.phaseDTeaching === undefined),
      ).toBe(true)
      expect(JSON.stringify(canvasDel)).not.toContain(leakedSurfaceId)
      expect(JSON.stringify(canvasDel)).not.toContain(leakedCaseAlias)
    }

    // 3a. Live reads withhold the historical row completely.
    await assertWithheldAcrossAllFiveEndpoints('live')

    // 3b. Routing + measurement rollback reads STILL withhold across all 5 endpoints.
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    control.measurement = false
    await assertWithheldAcrossAllFiveEndpoints('rollback-routing-meas')

    // 3c. Full Phase D + routing + measurement rollback STILL withholds across all 5 endpoints.
    control.phaseDAdmission = false
    control.phaseDCanvasAdmission = false
    await assertWithheldAcrossAllFiveEndpoints('rollback-full')
  })

  test('F2 (P1): unrouted ordinary Phase D enforces live cohort entitlement & account-deletion tombstone before Call 1, Call 2, Verifier, and Commit independently of LEARN_OPEN_WEIGHT_ROUTING_ENABLED', async () => {
    // Positive control: unrouted ordinary Phase D publishes cleanly when not revoked.
    {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({
        rubric: CONTRACT_V2,
        tag: '2a-f2-unrouted-pos',
        routingEnabled: false,
      })
      simulateProviders(CONTRACT_V2, '2a-f2-unrouted-pos', false)
      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'ready' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
    }

    const triggers = ['cohort_entitlement_revoked', 'account_deletion_tombstone'] as const
    const applyRevocation = async (
      t: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['t'],
      trigger: typeof triggers[number],
    ) => {
      if (trigger === 'cohort_entitlement_revoked') {
        await t.mutation(internal.learnV2Access.setCohortEntitlement, {
          tokenIdentifier: OWNER.tokenIdentifier,
          enabled: false,
        })
      }
      else {
        await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
          userId: OWNER.tokenIdentifier,
          status: 'active',
          phase: 'learnV2',
          startedAt: Date.now(),
          updatedAt: Date.now(),
        }))
      }
    }

    for (const trigger of triggers) {
      // (a) Between input collection and initial Call 1 dispatch (0 provider calls).
      {
        control.generateCompletionMock.mockReset()
        const tag = `2a-f2-pre-c1-${trigger}`
        const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, routingEnabled: false })
        const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected lease')
        const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
        })
        expect(begun.status).toBe('running')
        const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
        })
        expect('phaseD' in genInput).toBe(true)

        await applyRevocation(t, trigger)

        const mark1 = await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken: lease.leaseToken,
          expectedRevision: begun.revision,
          providerRequestDigest: sha256LearnDigest(`req-${tag}`),
          briefPayloadDigest: sha256LearnDigest(`brief-${tag}`),
          providerRequestBytes: 512,
          dispatchProtocolVersion: 2,
        })
        expect(mark1).toEqual({ status: 'blocked', reason: 'access_revoked' })
        expect(control.generateCompletionMock).toHaveBeenCalledTimes(0)
        const state = await t.run(async ctx => ({
          job: (await ctx.db.get(ids.jobId))!,
          session: (await ctx.db.get(ids.sessionId))!,
          content: await ctx.db.query('sessionContent').first(),
        }))
        expect(state.job.status).toBe('blocked')
        expect(state.job.terminalReason).toBe('access_revoked')
        expect(state.job.leaseToken).toBeUndefined()
        expect(state.job.checkpoint).toBeUndefined()
        expect(state.session.status).toBe('blocked')
        expect(state.content).toBeNull()
      }

      // (b) During Call 1 -> blocks BEFORE Call 2 (1 provider call).
      {
        control.generateCompletionMock.mockReset()
        const tag = `2a-f2-during-c1-${trigger}`
        const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, routingEnabled: false })
        simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
          onAfterTeachingCall: () => applyRevocation(t, trigger),
        })
        const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        expect(res).toMatchObject({ status: 'blocked' })
        expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
        const state = await t.run(async ctx => ({
          job: (await ctx.db.get(ids.jobId))!,
          session: (await ctx.db.get(ids.sessionId))!,
          content: await ctx.db.query('sessionContent').first(),
        }))
        expect(state.job.status).toBe('blocked')
        expect(state.job.terminalReason).toBe('access_revoked')
        expect(state.job.leaseToken).toBeUndefined()
        expect(state.session.status).toBe('blocked')
        expect(state.content).toBeNull()
      }

      // (c) During Call 2 -> blocks BEFORE Verifier (2 provider calls).
      {
        control.generateCompletionMock.mockReset()
        const tag = `2a-f2-during-c2-${trigger}`
        const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, routingEnabled: false })
        simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
          onAfterHeldOutCall: () => applyRevocation(t, trigger),
        })
        const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        expect(res).toMatchObject({ status: 'blocked' })
        expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
        const state = await t.run(async ctx => ({
          job: (await ctx.db.get(ids.jobId))!,
          session: (await ctx.db.get(ids.sessionId))!,
          content: await ctx.db.query('sessionContent').first(),
        }))
        expect(state.job.status).toBe('blocked')
        expect(state.job.terminalReason).toBe('access_revoked')
        expect(state.job.leaseToken).toBeUndefined()
        expect(state.session.status).toBe('blocked')
        expect(state.content).toBeNull()
      }

      // (d) During Verifier -> blocks BEFORE Commit (3 provider calls, 0 published content).
      {
        control.generateCompletionMock.mockReset()
        const tag = `2a-f2-during-ver-${trigger}`
        const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, routingEnabled: false })
        simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
          onAfterVerifierCall: () => applyRevocation(t, trigger),
        })
        const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        expect(res).toMatchObject({ status: 'blocked' })
        expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
        const state = await t.run(async ctx => ({
          job: (await ctx.db.get(ids.jobId))!,
          session: (await ctx.db.get(ids.sessionId))!,
          content: await ctx.db.query('sessionContent').first(),
        }))
        expect(state.job.status).toBe('blocked')
        expect(state.job.terminalReason).toBe('access_revoked')
        expect(state.job.leaseToken).toBeUndefined()
        expect(state.session.status).toBe('blocked')
        expect(state.content).toBeNull()
      }
    }
  })

  test('F3 (P2): legacy v1 generatorVersion & providerModel match base 75f1cb91 byte-for-byte with capabilities off while v2 rows unconditionally omit both fields', async () => {
    const legacyCases = [
      { generatorVersion: 'Legacy Generator 2026.1', providerModel: 'vendor/model@20261101' },
      { generatorVersion: 'v1.2.3+build.7', providerModel: 'vendor/model@20261101' },
      { generatorVersion: 'session content v1.2', providerModel: 'vendor/model@20261101' },
    ] as const

    for (const [idx, legacyCase] of legacyCases.entries()) {
      control.phaseDAdmission = false
      control.phaseDCanvasAdmission = false
      control.measurement = false
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
        rubric: CONTRACT_V1,
        tag: `2a-f3-v1-${idx}`,
        routingEnabled: false,
      })
      await t.run(async (ctx) => {
        const now = Date.now()
        const contentId = await ctx.db.insert('sessionContent', {
          userId: OWNER.tokenIdentifier,
          studySessionId: ids.sessionId,
          studyPlanRevisionId: ids.planRevisionId,
          blueprintRevisionId: ids.blueprintRevisionId,
          objectiveId: ids.objectiveId,
          revision: 1,
          status: 'published',
          inputDigest: sha256LearnDigest(`v1-input-${idx}`),
          generatorVersion: legacyCase.generatorVersion,
          providerModel: legacyCase.providerModel,
          publicSourceAuditStatus: 'folder_only',
          assessmentRubricSnapshot: JSON.stringify(CONTRACT_V1),
          createdAt: now,
          publishedAt: now,
        })
        await ctx.db.insert('sessionContentBlocks', {
          userId: OWNER.tokenIdentifier,
          sessionContentId: contentId,
          order: 0,
          kind: 'explanation',
          content: 'Legacy v1 explanation content.',
          claimOrdersJson: JSON.stringify([0]),
        })
        const claimId = await ctx.db.insert('sessionContentClaims', {
          userId: OWNER.tokenIdentifier,
          sessionContentId: contentId,
          order: 0,
          claim: 'Total momentum is conserved.',
          verifierVersion: 'learn-v2.entailment.v1',
          confidence: 0.95,
        })
        await ctx.db.insert('learnClaimSupports', {
          userId: OWNER.tokenIdentifier,
          sessionContentClaimId: claimId,
          sourceExcerptId: ids.sourceExcerptId,
          sourceSnapshotId: ids.sourceSnapshotId,
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v1',
          confidence: 0.95,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
        await ctx.db.patch(ids.sessionId, {
          status: 'ready',
          revision: 2,
          teachingPurpose: undefined,
          followUpReason: undefined,
          workloadTreatment: undefined,
          effectiveDurationMinutes: undefined,
          originalEstimatedMinutes: undefined,
        })
      })

      const queryRes = await owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: ids.sessionId,
      })
      expect(queryRes).toMatchObject({
        status: 'published',
        generatorVersion: legacyCase.generatorVersion,
        providerModel: legacyCase.providerModel,
      })

      const delRes = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: ids.sessionId,
        idempotencyKey: `2a-f3-v1-del-${idx}`,
      })
      expect(delRes.value).toMatchObject({
        status: 'published',
        generatorVersion: legacyCase.generatorVersion,
        providerModel: legacyCase.providerModel,
      })
    }

    // Paired v2 check: v2 rows STILL unconditionally omit generatorVersion and providerModel with routing & measurement rolled back!
    control.phaseDAdmission = true
    control.measurement = true
    const v2 = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: '2a-f3-v2-omit' })
    simulateProviders(CONTRACT_V2, '2a-f3-v2-omit', false)
    expect(await v2.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: v2.ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    control.measurement = false
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')

    const v2Query = await v2.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: v2.ids.sessionId })
    expect(v2Query?.status).toBe('published')
    expect(Object.prototype.hasOwnProperty.call(v2Query, 'generatorVersion')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(v2Query, 'providerModel')).toBe(false)

    const v2Del = await v2.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: v2.ids.sessionId,
      idempotencyKey: '2a-f3-v2-del',
    })
    expect(v2Del.value?.status).toBe('published')
    expect(Object.prototype.hasOwnProperty.call(v2Del.value, 'generatorVersion')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(v2Del.value, 'providerModel')).toBe(false)
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('F5 (P2): flipping LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED=false before queued run, during Call 1, or during Call 2 halts with 0, 1, and 2 calls cleanly (treatment=$treatment)', async ({ treatment }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    // (a) Flipped BEFORE queued execution -> 0 provider calls, clean lease settlement, no publication.
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f5-pre-q-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false)
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')

      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'generation_failed' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(0)
      const state = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
        content: await ctx.db.query('sessionContent').first(),
      }))
      expect(state.job.status).toBe('failed')
      expect(state.job.terminalReason).toBe('provider_unavailable')
      expect(state.job.reconciliationState).toBe('not_required')
      expect(state.job.leaseToken).toBeUndefined()
      expect(state.job.checkpoint).toBeUndefined()
      expect(state.content).toBeNull()
    }

    // (b) Flipped DURING Call 1 -> 1 provider call (blocks before Call 2), clean lease settlement, no publication.
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f5-during-c1-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterTeachingCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })

      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      const state = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
        content: await ctx.db.query('sessionContent').first(),
      }))
      expect(state.job.status).toBe('blocked')
      expect(state.job.terminalReason).toBe('provider_unavailable')
      expect(state.job.reconciliationState).toBe('not_required')
      expect(state.job.heldOutApplicationRequestDigest).toBeUndefined()
      expect(state.job.leaseToken).toBeUndefined()
      expect(state.job.checkpoint).toBeUndefined()
      expect(state.session.status).toBe('blocked')
      expect(state.content).toBeNull()
    }

    // (c) Flipped DURING Call 2 -> 2 provider calls (blocks before Verifier), clean lease settlement, no publication.
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f5-during-c2-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })

      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)
      const state = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
        content: await ctx.db.query('sessionContent').first(),
      }))
      expect(state.job.status).toBe('blocked')
      expect(state.job.terminalReason).toBe('provider_unavailable')
      expect(state.job.reconciliationState).toBe('not_required')
      expect(state.job.verifierRequestDigest).toBeUndefined()
      expect(state.job.leaseToken).toBeUndefined()
      expect(state.job.checkpoint).toBeUndefined()
      expect(state.session.status).toBe('blocked')
      expect(state.content).toBeNull()
    }

    // (d) Disabling job.providerEnabled=false directly during Call 1 also halts before Call 2 with 1 request!
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f5-jobflag-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterTeachingCall: async () => {
          await t.run(ctx => ctx.db.patch(ids.jobId, { providerEnabled: false }))
        },
      })

      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }
  })

  test('F6 (P2): Call 1 & Call 2 response receipt mutations enforce strict monotonic checkpoints (reject conflicting late receipts, keep exact idempotent replay without regressing verifier_dispatch_started)', async () => {
    const tag = '2a-f6-monotonic'
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error('Expected lease')
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
    })
    expect(begun.status).toBe('running')
    const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
    })
    if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected Phase D input')
    const phaseD = genInput.phaseD
    const r2Route = resolveLearnModelRoute('R2_session_content', { legacyModel: '' })
    const r2Snapshot = snapshotLearnModelRouteForDispatch(r2Route)
    const r4Route = resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: '' })
    const r4Snapshot = snapshotLearnModelRouteForDispatch(r4Route)
    const providerRequestDigest = sha256LearnDigest(`req-c1-${tag}`)
    const heldOutApplicationRequestDigest = sha256LearnDigest(`req-c2-${tag}`)
    const verifierRequestDigest = sha256LearnDigest(`req-ver-${tag}`)
    const candidateDigest = sha256LearnDigest(`cand-${tag}`)
    const call1ResponseId = `gen-c1-${tag}`
    const call2ResponseId = `heldout-c2-${tag}`

    expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest,
      briefPayloadDigest: phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`),
      providerRequestBytes: 512,
      providerModel: r2Route.model.trim(),
      dispatchRouteSnapshotR2: r2Snapshot,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })

    await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerResponseId: call1ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
    })

    expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerRequestDigest,
      heldOutApplicationRequestDigest,
      dispatchRouteSnapshotR2: r2Snapshot,
    })).toEqual({ status: 'ok' })

    await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerResponseId: call2ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
      heldOutApplicationRequestDigest,
    })

    expect(await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest,
      heldOutApplicationRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      verifierModel: r4Route.model.trim(),
      verifierRouted: true,
      dispatchRouteSnapshotR4: r4Snapshot,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })

    const before = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(before.checkpoint).toBe('verifier_dispatch_started')
    expect(before.providerResponseId).toBe(call1ResponseId)
    expect(before.heldOutApplicationResponseId).toBe(call2ResponseId)

    // 1. Conflicting late Call 2 receipt during verifier_dispatch_started MUST reject and leave state untouched!
    await expect(t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerResponseId: 'heldout-late-conflicting-spoof',
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
      heldOutApplicationRequestDigest,
    })).rejects.toThrow('Session-content lease unavailable')

    const afterConflict2 = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterConflict2.heldOutApplicationResponseId).toBe(call2ResponseId)
    expect(afterConflict2.checkpoint).toBe('verifier_dispatch_started')

    // 2. Exact idempotent replay of Call 2 receipt during verifier_dispatch_started is a no-op that PRESERVES checkpoint!
    expect(await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      dispatchStage: 'held_out_application',
      providerResponseId: call2ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
      heldOutApplicationRequestDigest,
    })).toBeNull()

    const afterReplay2 = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterReplay2.heldOutApplicationResponseId).toBe(call2ResponseId)
    expect(afterReplay2.checkpoint).toBe('verifier_dispatch_started')

    // 3. Conflicting late Call 1 receipt during verifier_dispatch_started MUST reject and preserve checkpoint!
    await expect(t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerResponseId: 'gen-late-conflicting-spoof',
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
    })).rejects.toThrow('Session-content lease unavailable')

    const afterConflict1 = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterConflict1.providerResponseId).toBe(call1ResponseId)
    expect(afterConflict1.checkpoint).toBe('verifier_dispatch_started')

    // 4. Exact idempotent replay of Call 1 receipt during verifier_dispatch_started is a no-op preserving checkpoint!
    expect(await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerResponseId: call1ResponseId,
      providerResponseModel: r2Route.model.trim(),
      providerRequestDigest,
    })).toBeNull()

    const afterReplay1 = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterReplay1.providerResponseId).toBe(call1ResponseId)
    expect(afterReplay1.checkpoint).toBe('verifier_dispatch_started')
  })

  test.each([
    { treatment: false, trigger: 'r2_rotated' as const },
    { treatment: false, trigger: 'routing_disabled' as const },
    { treatment: true, trigger: 'r2_rotated' as const },
    { treatment: true, trigger: 'routing_disabled' as const },
  ])('F7 (P2): definitive pre-Call-2 refusal ($trigger, treatment=$treatment) succeeds cleanly on public retry once routing is restored while still enforcing key_cannot_reset_budget', async ({ treatment, trigger }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    const invokePublicRetry = async (
      owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
      sessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
    ): Promise<Id<'learnJobs'>> => {
      if (treatment) {
        const retried = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
          contract,
          studySessionId: sessionId,
          expectedSessionRevision,
          idempotencyKey,
        })
        if (retried.status !== 'ok') throw new Error(`Expected retry ok, got ${JSON.stringify(retried)}`)
        return retried.result.jobId
      }
      const retried = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: sessionId,
        expectedSessionRevision,
        idempotencyKey,
      })
      return retried.jobId
    }

    const triggerMidCall1 = () => {
      if (trigger === 'r2_rotated') {
        vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
      }
      else {
        vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
      }
    }
    const restoreRouting = () => {
      vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
      vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    }

    // 1. Attempt 1 hits definitive pre-Call-2 refusal -> restore settings -> public retry succeeds and publishes ready!
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f7-ok-${treatment ? 't' : 'o'}-${trigger}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterTeachingCall: triggerMidCall1,
      })

      const firstRun = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(firstRun).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)

      const afterRefusal = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))
      expect(afterRefusal.job.status).toBe('blocked')
      expect(afterRefusal.job.reconciliationState).toBe('not_required')
      expect(afterRefusal.job.heldOutApplicationRequestDigest).toBeUndefined()
      expect(afterRefusal.job.leaseToken).toBeUndefined()

      // Restore original routing & invoke public retry (attempt 2 of 2).
      restoreRouting()
      const retryJobId = await invokePublicRetry(owner, ids.sessionId, afterRefusal.session.revision, `${tag}-retry-1`)

      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${tag}-r2`, false)
      const secondRun = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1,
      })
      expect(secondRun).toMatchObject({ status: 'ready' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
    }

    // 2. Two consecutive pre-Call-2 refusals exhaust the 2-lease ceiling -> 3rd retry MUST reject with key_cannot_reset_budget!
    {
      control.generateCompletionMock.mockReset()
      const tag = `2a-f7-cap-${treatment ? 't' : 'o'}-${trigger}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterTeachingCall: triggerMidCall1,
      })

      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after1 = (await t.run(ctx => ctx.db.get(ids.sessionId)))!

      restoreRouting()
      const retryJobId = await invokePublicRetry(owner, ids.sessionId, after1.revision, `${tag}-retry-1`)

      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${tag}-r2`, false, undefined, 'surface', {
        onAfterTeachingCall: triggerMidCall1,
      })
      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after2 = (await t.run(ctx => ctx.db.get(ids.sessionId)))!

      restoreRouting()
      await expect(
        invokePublicRetry(owner, ids.sessionId, after2.revision, `${tag}-retry-2-over-budget`),
      ).rejects.toThrow('key_cannot_reset_budget')
    }
  })

  test('F8 (P3): Call 1 and Call 2 strict wire parsers reject ANY provider-supplied generatorVersion or canonicalTextDigest even when matching server values', () => {
    const baseCall1 = makePhaseDCandidate({
      primaryObjectiveAlias: 'obj_01',
      primarySourceAlias: 'src_01',
      rubric: null,
      omitApplicationSurface: true,
      tag: '2a-f8-c1',
    })
    const aliases = {
      sourceAliases: new Map([['src_01', 'snap-1']]),
      objectiveAliases: new Map([['obj_01', 'obj-1']]),
      forbidApplicationSurface: true,
      serverGeneratorVersion: LEARN_V2_GENERATOR_VERSION_V2,
    }
    // Clean Call 1 without generatorVersion/canonicalTextDigest succeeds.
    expect(() => normalizeLearnV2SessionContentV2ProviderOutput(baseCall1, aliases, null)).not.toThrow()

    // Call 1 with matching generatorVersion MUST fail closed!
    const c1WithGenVer = { ...structuredClone(baseCall1), generatorVersion: LEARN_V2_GENERATOR_VERSION_V2 }
    expect(() => normalizeLearnV2SessionContentV2ProviderOutput(c1WithGenVer, aliases, null)).toThrow('protected_payload_blocked')

    // Call 1 with matching canonicalTextDigest on a surface MUST fail closed!
    const c1WithDigest = structuredClone(baseCall1)
    ;(c1WithDigest.surfaces[0] as Record<string, unknown>).canonicalTextDigest = sha256LearnDigest(c1WithDigest.surfaces[0]!.canonicalText)
    expect(() => normalizeLearnV2SessionContentV2ProviderOutput(c1WithDigest, aliases, null)).toThrow('protected_payload_blocked')

    // Call 2 without generatorVersion/canonicalTextDigest succeeds.
    const baseCall2 = makeHeldOutApplicationCandidate({
      primaryObjectiveAlias: 'obj_01',
      primarySourceAlias: 'src_01',
      purpose: 'first_lesson',
      tag: '2a-f8-c2',
    })
    const c2Ctx = {
      primaryObjectiveId: 'obj-1',
      sourceAliases: new Map([['src_01', 'snap-1']]),
      objectiveAliases: new Map([['obj_01', 'obj-1']]),
      acceptedPrimarySourceSnapshotIds: ['snap-1'],
      expectedPurpose: 'first_lesson' as const,
    }
    expect(() => normalizeAndValidateHeldOutApplicationOutput(baseCall2, c2Ctx)).not.toThrow()

    // Call 2 with matching generatorVersion MUST fail closed!
    const c2WithGenVer = { ...structuredClone(baseCall2), generatorVersion: LEARN_V2_GENERATOR_VERSION_V2 }
    expect(() => normalizeAndValidateHeldOutApplicationOutput(c2WithGenVer, c2Ctx)).toThrow('protected_payload_blocked')

    // Call 2 with matching canonicalTextDigest on surface MUST fail closed!
    const c2WithDigest = structuredClone(baseCall2)
    ;(c2WithDigest.surface as Record<string, unknown>).canonicalTextDigest = sha256LearnDigest(c2WithDigest.surface.canonicalText)
    expect(() => normalizeAndValidateHeldOutApplicationOutput(c2WithDigest, c2Ctx)).toThrow('protected_payload_blocked')
  })
})

describe('Option 1 final surgical regressions (#1-#4)', () => {
  test.each([
    { pinned: true },
    { pinned: false },
  ])('Option 1 #1 (P1): historical/tampered v2 guide/slot surfaceId is rejected/withheld across acceptance, grant, getFormativeFeedback, and getFormativeStageState (pinned=$pinned, live & routing/measurement rollback) while server-issued v2 and legacy v1 pass', async ({ pinned }) => {
    control.phaseDAdmission = true
    control.measurement = true
    const tag = `opt1-p1-${pinned ? 'pinned' : 'unpinned'}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    simulateProviders(CONTRACT_V2, tag, false)
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    // Start session via registered startStudySession so real server-provisioned formative slots advance cleanly.
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: `${tag}-start`,
    })).toMatchObject({ status: 'in_progress' })

    const seeded = await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId))
        .unique())!
      if (!pinned) {
        await ctx.db.patch(content._id, {
          verificationReceipt: undefined,
          surfaceManifestDigest: undefined,
          verifierRequestDigest: undefined,
        })
      }
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .collect()
      const predPrompt = blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const predGuide = blocks.find(b => b.surfaceRole === 'prediction_guide')!
      const pracPrompt = blocks.find(b => b.surfaceRole === 'practice_prompt')!
      const pracGuide = blocks.find(b => b.surfaceRole === 'practice_guide')!
      const slots = await ctx.db.query('learnResponseSlots')
        .withIndex('by_userId_and_contextPins_studySessionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', ids.sessionId))
        .collect()
      const predSlotId = slots.find(s => s.stage === 'prediction')!._id
      const pracSlotId = slots.find(s => s.stage === 'practice')!._id
      return { contentId: content._id, predPromptId: predPrompt._id, predGuideId: predGuide._id, pracPromptId: pracPrompt._id, pracGuideId: pracGuide._id, predSlotId, pracSlotId }
    })

    // 1. Positive control: server-issued v2 IDs pass acceptance, grant, getFormativeFeedback, and getFormativeStageState (live + rollback).
    const cleanStageLive = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(cleanStageLive.status).toBe('available')
    if (cleanStageLive.status !== 'available') throw new Error('expected available')
    expect(cleanStageLive.surfaces.find(s => s.role === 'prediction_prompt')?.surfaceId).toBe(issueServerLearnV2SurfaceId('prediction_prompt'))

    const predAccept = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `${tag}-pred-accept`,
      response: {
        target: { responseSlotId: seeded.predSlotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Momentum is conserved when net external force is zero.' },
      },
    })
    expect(predAccept).toMatchObject({ kind: 'accepted' })

    const predGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `${tag}-pred-grant`,
      responseSlotId: seeded.predSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(predGrant.status).toBe('granted')

    const assertCleanRead = async () => {
      const fb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        responseSlotId: seeded.predSlotId,
        flow: 'today',
      })
      expect(fb.status).toBe('available')
      if (fb.status !== 'available') throw new Error('expected available')
      expect(fb.guide.surfaceId).toBe(issueServerLearnV2SurfaceId('prediction_guide'))

      const stage = await owner.query(api.learnV2Responses.getFormativeStageState, {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: ids.sessionId,
        flow: 'today',
      })
      expect(stage.status).toBe('available')
      if (stage.status !== 'available') throw new Error('expected available')
      expect(stage.surfaces.find(s => s.role === 'prediction_guide')?.surfaceId).toBe(issueServerLearnV2SurfaceId('prediction_guide'))
    }
    await assertCleanRead()

    // Routing & measurement disabled while Phase D stays available -> server-issued v2 still passes cleanly.
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    control.measurement = false
    await assertCleanRead()

    // 2. Patch historical/tampered guide surfaceId (body & guideDigest remain 100% consistent!).
    const historicalGuideId = 'hist_guide_answer_1_m_per_s'
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.predGuideId, { surfaceId: historicalGuideId })
      await ctx.db.patch(seeded.pracGuideId, { surfaceId: historicalGuideId })
    })

    const assertGuideRejected = async (suffix: string) => {
      const fb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        responseSlotId: seeded.predSlotId,
        flow: 'today',
      })
      expect(fb).toMatchObject({ status: 'withheld', reasonCode: 'guide_pins_mismatch' })
      expect(JSON.stringify(fb)).not.toContain(historicalGuideId)

      const grant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: `${tag}-tampered-grant-${suffix}`,
        responseSlotId: seeded.predSlotId,
        expectedSlotRevision: 2,
        flow: 'today',
      })
      expect(grant).toMatchObject({ status: 'denied', reasonCode: 'guide_pins_mismatch' })

      const stage = await owner.query(api.learnV2Responses.getFormativeStageState, {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: ids.sessionId,
        flow: 'today',
      })
      expect(stage).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
      expect(JSON.stringify(stage)).not.toContain(historicalGuideId)

      const accept = await owner.mutation(api.learnV2Responses.acceptResponse, {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `${tag}-tampered-guide-accept-${suffix}`,
        response: {
          target: { responseSlotId: seeded.pracSlotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Divide total momentum by combined mass.' },
        },
      })
      expect(accept).toMatchObject({ kind: 'rejected', reasonCode: 'pins_mismatch' })
    }

    // Check with routing & measurement disabled while Phase D remains available!
    await assertGuideRejected('rollback')

    // Check with routing & measurement enabled too!
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
    control.measurement = true
    await assertGuideRejected('live')

    // 3. Also verify tampered prompt surfaceId + matching slot.blockId fails closed on acceptance & stage projection!
    const historicalPromptId = 'hist_prompt_answer_1_m_per_s'
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.predGuideId, { surfaceId: issueServerLearnV2SurfaceId('prediction_guide') })
      await ctx.db.patch(seeded.pracGuideId, { surfaceId: issueServerLearnV2SurfaceId('practice_guide') })
      await ctx.db.patch(seeded.pracPromptId, { surfaceId: historicalPromptId })
      await ctx.db.patch(seeded.pracSlotId, { blockId: historicalPromptId })
    })
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
    control.measurement = false

    const acceptTamperedPrompt = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `${tag}-tampered-prompt-accept`,
      response: {
        target: { responseSlotId: seeded.pracSlotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Divide total momentum by combined mass.' },
      },
    })
    expect(acceptTamperedPrompt).toMatchObject({ kind: 'rejected', reasonCode: 'pins_mismatch' })

    const stageTamperedPrompt = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(stageTamperedPrompt).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(JSON.stringify(stageTamperedPrompt)).not.toContain(historicalPromptId)
  })

  test('Option 1 #1 (P1) paired control: legacy v1 lesson with non-server-issued block/slot IDs passes untouched', async () => {
    control.phaseDAdmission = true
    control.measurement = true
    const tag = 'opt1-p1-legacy-v1-ok'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V1, tag, routingEnabled: false })
    const v1SlotId = await t.run(async (ctx) => {
      const now = Date.now()
      const inputDigest = sha256LearnDigest({ tag, v1: true })
      const contentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: ids.sessionId,
        studyPlanRevisionId: ids.planRevisionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        revision: 1,
        status: 'published',
        inputDigest,
        generatorVersion: 'legacy-v1-gen',
        providerModel: 'openai/gpt-4o-mini',
        publicSourceAuditStatus: 'folder_only',
        assessmentRubricSnapshot: JSON.stringify(CONTRACT_V1),
        createdAt: now,
        publishedAt: now,
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        kind: 'explanation',
        content: 'Legacy v1 explanation on conservation of momentum.',
        claimOrdersJson: JSON.stringify([0]),
        surfaceId: 'legacy_v1_block_01',
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        claim: 'Total linear momentum is conserved.',
        verifierVersion: 'learn-v2.entailment.v1',
        confidence: 0.95,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceExcerptId: ids.sourceExcerptId,
        sourceSnapshotId: ids.sourceSnapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
        verifierVersion: 'learn-v2.entailment.v1',
        confidence: 0.95,
      })
      await ctx.db.patch(ids.sessionId, {
        status: 'in_progress',
        revision: 2,
        startedSessionContentId: contentId,
        startedSessionContentRevision: 1,
        teachingPurpose: undefined,
        followUpReason: undefined,
        workloadTreatment: undefined,
        effectiveDurationMinutes: undefined,
        originalEstimatedMinutes: undefined,
      })
      const expId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 1_000,
        serverTime: now - 1_000,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('legacy-v1-prompt'),
        deliveryReceiptHash: await privacyDigest(['legacy-v1-exp', tag]),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.slot-prompt-delivery.v1',
      })
      return await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 500,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: await privacyDigest(CONTRACT_V1),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.planId,
          studyPlanRevisionId: ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: ids.sessionId,
          sessionRevision: 2,
          sessionContentId: contentId,
          contentRevision: 1,
          contentInputDigest: inputDigest,
          generatorVersion: 'legacy-v1-gen',
        },
        stage: 'prediction',
        slotKey: 'legacy:v1:prediction:1',
        blockId: 'legacy_v1_block_01',
        promptDigest: sha256LearnDigest('legacy-v1-prompt'),
        promptRevision: 1,
        responseFormatVersion: 'learn-v2.short-text.v1',
        deliveryExposureId: expId,
        revision: 1,
        status: 'open',
      })
    })

    const sc = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    expect(sc).toMatchObject({ status: 'published', generatorVersion: 'legacy-v1-gen', providerModel: 'openai/gpt-4o-mini' })
    const accepted = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `${tag}-accept-v1`,
      response: {
        target: { responseSlotId: v1SlotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Legacy v1 learner response.' },
      },
    })
    expect(accepted).toMatchObject({ kind: 'accepted' })
  })

  test('Option 1 #2 (P2): preserves leading/trailing whitespace verbatim on legacy v1 receipts while Phase D receipts trim cleanly', async () => {
    const paddedResponseId = '  resp-v1-preserve-01  '
    const paddedModel = '  openai/gpt-4o-mini  '
    const expectedV1Bytes = new TextEncoder().encode(JSON.stringify({
      providerResponseId: paddedResponseId,
      providerResponseModel: paddedModel,
    })).byteLength

    // 1. Ordinary legacy v1 receipt (no briefSnapshotId): preserves exact verbatim string & byte count.
    {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V1, tag: 'opt1-p2-v1-ord', routingEnabled: false })
      const leaseToken = 'lease-v1-ord-1'
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.jobId, {
          status: 'running',
          revision: 2,
          leaseToken,
          leaseExpiresAt: Date.now() + 60_000,
          briefSnapshotId: undefined,
          checkpoint: 'provider_dispatch_started',
        })
      })
      await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: 2,
        providerResponseId: paddedResponseId,
        providerResponseModel: paddedModel,
      })
      const saved = (await t.run(ctx => ctx.db.get(ids.jobId)))!
      expect(saved.providerResponseId).toBe(paddedResponseId)
      expect(saved.providerResponseModel).toBe(paddedModel)
      const actualBytes = new TextEncoder().encode(JSON.stringify({
        providerResponseId: saved.providerResponseId,
        providerResponseModel: saved.providerResponseModel,
      })).byteLength
      expect(actualBytes).toBe(expectedV1Bytes)

      // Blank-only strings are still rejected on legacy v1.
      await expect(t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: 2,
        providerResponseId: '   ',
        providerResponseModel: paddedModel,
      })).rejects.toThrow('Provider response identity is required')
    }

    // 2. Treatment legacy v1 receipt (recordSessionContentProviderResponseInTx, no briefSnapshotId): preserves exact verbatim string & byte count.
    {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V1, tag: 'opt1-p2-v1-tx', treatment: true, routingEnabled: false })
      const leaseToken = 'lease-v1-tx-1'
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.jobId, {
          status: 'running',
          revision: 2,
          leaseToken,
          leaseExpiresAt: Date.now() + 60_000,
          briefSnapshotId: undefined,
          checkpoint: 'provider_dispatch_started',
        })
      })
      await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_response',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: 2,
        providerResponseId: paddedResponseId,
        providerResponseModel: paddedModel,
      })
      const saved = (await t.run(ctx => ctx.db.get(ids.jobId)))!
      expect(saved.providerResponseId).toBe(paddedResponseId)
      expect(saved.providerResponseModel).toBe(paddedModel)
      expect(new TextEncoder().encode(JSON.stringify({
        providerResponseId: saved.providerResponseId,
        providerResponseModel: saved.providerResponseModel,
      })).byteLength).toBe(expectedV1Bytes)
    }

    // 3. Paired Phase D receipts (briefSnapshotId set): BOTH ordinary & treatment trim cleanly!
    for (const treatment of [false, true]) {
      const tag = `opt1-p2-phased-${treatment ? 'tx' : 'ord'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      let leaseToken: string
      let runningRevision: number
      let briefDigest: string
      let modelHint: string | null
      if (treatment) {
        const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'lease', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error(`expected leased, got ${JSON.stringify(lease)}`)
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'begin', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
        })
        if (begun.kind !== 'running') throw new Error(`expected running, got ${JSON.stringify(begun)}`)
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
        })
        if (!genInput || genInput.kind !== 'provider' || !genInput.phaseDJson) throw new Error('expected treatment phaseD')
        const parsedPhaseD = JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string, briefDigest?: string }
        briefDigest = parsedPhaseD.briefPayloadDigest ?? parsedPhaseD.briefDigest ?? sha256LearnDigest(`brief-${tag}`)
        modelHint = genInput.model
      }
      else {
        const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('expected leased')
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
        })
        if (begun.status !== 'running') throw new Error('expected running')
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
        })
        if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('expected phaseD')
        briefDigest = genInput.phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`)
        modelHint = genInput.model
      }
      const r2Route = resolveLearnModelRoute('R2_session_content', { legacyModel: modelHint ?? '' })
      const providerRequestDigest = sha256LearnDigest({ tag, stage: 'c1' })
      const paddedPhaseDId = `  gen-${tag}-01  `
      const paddedPhaseDModel = `  ${r2Route.model.trim()}  `
      if (treatment) {
        expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_dispatch',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerRequestDigest,
          briefPayloadDigest: briefDigest,
          providerRequestBytes: 512,
          providerModel: r2Route.model.trim(),
          dispatchRouteSnapshotR2: snapshotLearnModelRouteForDispatch(r2Route),
          dispatchProtocolVersion: 2,
        })).toMatchObject({ kind: 'ok' })
        await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'record_response',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerResponseId: paddedPhaseDId,
          providerResponseModel: paddedPhaseDModel,
          providerRequestDigest,
        })
      }
      else {
        expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerRequestDigest,
          briefPayloadDigest: briefDigest,
          providerRequestBytes: 512,
          providerModel: r2Route.model.trim(),
          dispatchRouteSnapshotR2: snapshotLearnModelRouteForDispatch(r2Route),
          dispatchProtocolVersion: 2,
        })).toMatchObject({ status: 'ok' })
        await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerResponseId: paddedPhaseDId,
          providerResponseModel: paddedPhaseDModel,
          providerRequestDigest,
        })
      }
      const saved = (await t.run(ctx => ctx.db.get(ids.jobId)))!
      expect(saved.providerResponseId).toBe(paddedPhaseDId.trim())
      expect(saved.providerResponseModel).toBe(r2Route.model.trim())
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Option 1 #3 (P2): atomic publication commit rechecks isLivePhaseDProviderEnabled(job) and fails closed when disabled before commit while passing when enabled (treatment=$treatment)', async ({ treatment }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    // 1. Env flipped false right after verifier returns (before atomic publication commit) -> fails closed!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p3-env-off-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterVerifierCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
      const state = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
        content: await ctx.db.query('sessionContent').first(),
      }))
      expect(state.content).toBeNull()
      expect(state.job.status).toBe('blocked')
      expect(state.job.terminalReason).toBe('provider_unavailable')
      expect(state.job.reconciliationState).toBe('not_required')
      expect(state.job.leaseToken).toBeUndefined()
      expect(state.job.checkpoint).toBeUndefined()
      expect(state.session.status).toBe('blocked')
      expect(state.session.auditReasonCode).toBe('provider_unavailable')
    }

    // 2. job.providerEnabled flipped false before commit even while env stays true -> fails closed!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p3-job-off-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterVerifierCall: async () => {
          await t.run(async (ctx) => {
            await ctx.db.patch(ids.jobId, { providerEnabled: false })
          })
        },
      })
      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'blocked' })
      const content = await t.run(ctx => ctx.db.query('sessionContent').first())
      expect(content).toBeNull()
      const job = (await t.run(ctx => ctx.db.get(ids.jobId)))!
      expect(job.status).toBe('blocked')
      expect(job.terminalReason).toBe('provider_unavailable')
    }

    // 3. Positive control: provider stays enabled through commit -> publishes ready cleanly!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p3-enabled-${treatment ? 't' : 'o'}`
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false)
      const res = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(res).toMatchObject({ status: 'ready' })
      const content = await t.run(ctx => ctx.db.query('sessionContent').first())
      expect(content?.status).toBe('published')
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Option 1 #4 (P2): definitive pre-verifier refusal after Call 2 recovers cleanly on public retry once provider is restored while enforcing 2-lease ceiling, budget, ambiguity, and withdrawal blocks (treatment=$treatment)', async ({ treatment }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    const invokePublicRetry = async (
      owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
      sessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
    ): Promise<Id<'learnJobs'>> => {
      if (treatment) {
        const retried = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
          contract,
          studySessionId: sessionId,
          expectedSessionRevision,
          idempotencyKey,
        })
        if (retried.status !== 'ok') throw new Error(`Expected retry ok, got ${JSON.stringify(retried)}`)
        return retried.result.jobId
      }
      const retried = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: sessionId,
        expectedSessionRevision,
        idempotencyKey,
      })
      return retried.jobId
    }

    // 1. Disable provider right after Call 2 -> clean pre-verifier refusal -> restore -> public retry recovers and publishes ready!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p4-recover-${treatment ? 't' : 'o'}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      const firstRun = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      expect(firstRun).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)

      const afterRefusal = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))
      expect(afterRefusal.job.status).toBe('blocked')
      expect(afterRefusal.job.terminalReason).toBe('provider_unavailable')
      expect(afterRefusal.job.providerResponseId).toBeTruthy()
      expect(afterRefusal.job.heldOutApplicationRequestDigest).toBeTruthy()
      expect(afterRefusal.job.heldOutApplicationResponseId).toBeTruthy()
      expect(afterRefusal.job.verifierRequestDigest).toBeUndefined()
      expect(afterRefusal.job.reconciliationState).toBe('not_required')
      expect(afterRefusal.job.leaseToken).toBeUndefined()
      expect(afterRefusal.session.status).toBe('blocked')
      expect(afterRefusal.session.auditReasonCode).toBe('provider_unavailable')

      if (!treatment) {
        const todayWhileDisabled = await owner.query(api.learnV2Today.getToday, {})
        expect(todayWhileDisabled).toMatchObject({
          status: 'blocked',
          reason: 'provider_unavailable',
          sessionId: ids.sessionId,
          canRetryGeneration: false,
        })
      }

      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      if (!treatment) {
        const todayAfterRestore = await owner.query(api.learnV2Today.getToday, {})
        expect(todayAfterRestore).toMatchObject({
          status: 'blocked',
          reason: 'provider_unavailable',
          sessionId: ids.sessionId,
          canRetryGeneration: true,
        })
      }
      const retryJobId = await invokePublicRetry(owner, ids.sessionId, afterRefusal.session.revision, `${tag}-retry-1`)

      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${tag}-r2`, false)
      const secondRun = await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1,
      })
      expect(secondRun).toMatchObject({ status: 'ready' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
    }

    // 2. 2-lease ceiling & budget block: two consecutive pre-verifier refusals -> 3rd retry rejects with key_cannot_reset_budget!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p4-cap-${treatment ? 't' : 'o'}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after1 = (await t.run(ctx => ctx.db.get(ids.sessionId)))!

      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const retryJobId = await invokePublicRetry(owner, ids.sessionId, after1.revision, `${tag}-retry-1`)

      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${tag}-r2`, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after2 = (await t.run(ctx => ctx.db.get(ids.sessionId)))!

      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      await expect(
        invokePublicRetry(owner, ids.sessionId, after2.revision, `${tag}-retry-2-over-budget`),
      ).rejects.toThrow('key_cannot_reset_budget')
    }

    // 3. Ambiguity block & post-verifier-dispatch block still fail closed!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p4-ambig-${treatment ? 't' : 'o'}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const afterRefusal = await t.run(async ctx => ({
        job: (await ctx.db.get(ids.jobId))!,
        session: (await ctx.db.get(ids.sessionId))!,
      }))

      // (a) Ambiguous outcome (reconciliationState='required') MUST reject.
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.jobId, {
          reconciliationState: 'required',
          reconciliationRequestDigest: afterRefusal.job.heldOutApplicationRequestDigest,
          terminalReason: 'reconciliation_required',
        })
      })
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      await expect(
        invokePublicRetry(owner, ids.sessionId, afterRefusal.session.revision, `${tag}-retry-ambig`),
      ).rejects.toThrow(/shortcut_forbidden|reconciliation_required/)

      // (b) Verifier already dispatched (verifierRequestDigest set) MUST reject even with provider_unavailable + not_required.
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.jobId, {
          reconciliationState: 'not_required',
          reconciliationRequestDigest: undefined,
          terminalReason: 'provider_unavailable',
          verifierRequestDigest: sha256LearnDigest(`${tag}-verifier-dispatched`),
        })
      })
      await expect(
        invokePublicRetry(owner, ids.sessionId, afterRefusal.session.revision, `${tag}-retry-post-ver`),
      ).rejects.toThrow('shortcut_forbidden')
    }

    // 4. Withdrawal block: withdrawing source rights after pre-verifier refusal blocks retry with stale_brief_input!
    {
      control.generateCompletionMock.mockReset()
      const tag = `opt1-p4-withdraw-${treatment ? 't' : 'o'}`
      const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after1 = (await t.run(ctx => ctx.db.get(ids.sessionId)))!

      await t.run(async (ctx) => {
        await ctx.db.patch(ids.sourceSnapshotId, {
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
          recordRevision: 2,
        })
      })
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      await expect(
        invokePublicRetry(owner, ids.sessionId, after1.revision, `${tag}-retry-withdrawn`),
      ).rejects.toThrow('stale_brief_input')
    }
  })

  test.each([
    { label: 'ordinary v1', rubric: CONTRACT_V1, treatment: false },
    { label: 'ordinary v2', rubric: CONTRACT_V2, treatment: false },
    { label: 'treatment v2', rubric: CONTRACT_V2, treatment: true },
  ])('#851 E2E registered Phase D publication -> start -> real formative slots & acceptance -> public openIndependentApplication ($label)', async ({ rubric, treatment }) => {
    const tag = `i851-e2e-${rubric.version.slice(-2)}-${treatment ? 'treat' : 'ord'}`
    const { t, owner, ids, published, session } = await publishAndStart(rubric, tag, { treatment })

    // 1. Verify real server-pinned formative learnResponseSlots were provisioned during publication/start
    //    with server-issued srv_surface_* blockIds and matching sessionRevision & teachingExecutionRef!
    const provisionedSlots = await t.run(ctx => ctx.db.query('learnResponseSlots')
      .withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', ids.sessionId))
      .collect())
    const stages = provisionedSlots.map(s => s.stage).sort()
    expect(stages).toEqual(['practice', 'prediction', 'teach_back'])
    for (const slot of provisionedSlots) {
      expect(slot.status).toBe('open')
      expect(slot.blockId).toBe(issueServerLearnV2SurfaceId(`${slot.stage}_prompt` as LearnTeachingSurfaceRole))
      expect(slot.scopeKind).toBe('v2')
      if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
        expect(slot.contextPins.sessionRevision).toBe(session.revision)
        expect(slot.contextPins.sessionContentId).toBe(published._id)
      }
      if (treatment) {
        expect(slot.teachingExecutionRef).toEqual(PHASE_E_EPOCH.ref)
      }
      else {
        expect(slot.teachingExecutionRef).toBeUndefined()
      }
    }

    const canonicalCaseRef = `case:${published._id}:${published.revision}`

    // 2. Negative control: BEFORE any formative closure, registered openIndependentApplication MUST fail teaching_not_closed!
    expect(await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `${tag}-open-before-formative`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: session.revision,
      expectedContentRevision: published.revision,
      teachingEpisodeId: `${tag}-ep-0`,
      candidateCaseRef: canonicalCaseRef,
      flow: 'today',
    }, treatment)).toMatchObject({
      status: 'blocked',
      code: 'teaching_not_closed',
    })

    // 3. Query real provisioned slots through registered getFormativeStageState (zero DB reads needed by client!).
    const stageState0 = await invokeGetFormativeStageState(owner, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    }, treatment)
    expect(stageState0.status).toBe('available')
    if (stageState0.status !== 'available') throw new Error('expected available')
    expect(stageState0.applicationReady).toBe(false)
    const predSlotId = stageState0.formativeSlots.find(s => s.stage === 'prediction')?.responseSlotId
    const pracSlotId = stageState0.formativeSlots.find(s => s.stage === 'practice')?.responseSlotId
    expect(predSlotId).toBeDefined()
    expect(pracSlotId).toBeDefined()
    if (!predSlotId || !pracSlotId) throw new Error('expected prediction and practice slots')

    // Negative control: out-of-order practice before prediction AND confidence on formative slot MUST both be rejected!
    const acceptSlot = async (slotId: Id<'learnResponseSlots'>, key: string, text: string, confidence?: number) => {
      const submission = {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: key,
        response: {
          target: { responseSlotId: slotId },
          expectedRevision: 1,
          payload: { kind: 'text' as const, text },
          ...(confidence !== undefined ? { confidence } : {}),
        },
      }
      if (treatment) {
        const res = await owner.mutation(api.learnV2Teaching.acceptResponse, { contract, submission })
        expect(res.status).toBe('ok')
        if (res.status !== 'ok') throw new Error('expected ok')
        return res.receipt
      }
      return await owner.mutation(api.learnV2Responses.acceptResponse, submission)
    }

    expect(await acceptSlot(pracSlotId, `${tag}-prac-early-0001`, 'Too early practice response.')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'stale_revision',
    })
    expect(await acceptSlot(predSlotId, `${tag}-pred-conf-0001`, 'Prediction with disallowed confidence.', 4)).toMatchObject({
      kind: 'rejected',
      reasonCode: 'confidence_not_requested',
    })

    // 4. Complete prediction via registered acceptance + feedback delivery; practice still open -> openIndependentApplication STILL blocked!
    expect(await acceptSlot(predSlotId, `${tag}-pred-ok-00001`, 'Total linear momentum is conserved in an isolated system.')).toMatchObject({
      kind: 'accepted',
      revision: 2,
    })
    expect(await invokeDeliverFormativeFeedback(owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `${tag}-pred-grant-0001`,
      responseSlotId: predSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }, treatment)).toMatchObject({ status: 'granted', receipt: { stage: 'prediction' } })
    expect(await invokeGetFormativeFeedback(owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlotId,
      flow: 'today',
    }, treatment)).toMatchObject({ status: 'available', stage: 'prediction' })

    expect(await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `${tag}-open-after-pred-only`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: session.revision,
      expectedContentRevision: published.revision,
      teachingEpisodeId: `${tag}-ep-1`,
      candidateCaseRef: canonicalCaseRef,
      flow: 'today',
    }, treatment)).toMatchObject({
      status: 'blocked',
      code: 'teaching_not_closed',
    })

    // 5. Complete practice via registered acceptance + feedback delivery -> applicationReady becomes true!
    expect(await acceptSlot(pracSlotId, `${tag}-prac-ok-00001`, 'Divide combined momentum by combined mass for final speed.')).toMatchObject({
      kind: 'accepted',
      revision: 2,
    })
    expect(await invokeDeliverFormativeFeedback(owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `${tag}-prac-grant-0001`,
      responseSlotId: pracSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }, treatment)).toMatchObject({ status: 'granted', receipt: { stage: 'practice' } })

    // Held-out prompt remains strictly withheld BEFORE openIndependentApplication!
    expect(await invokeGetIndependentApplicationPrompt(owner, {
      studySessionId: ids.sessionId,
      flow: 'today',
    }, treatment)).toMatchObject({ status: 'withheld', reasonCode: 'delivery_grant_required' })

    // 6. Registered public openIndependentApplication SUCCEEDS directly with ZERO helper bypasses!
    const opened = await invokeOpenIndependentApplication(owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `${tag}-open-final-0001`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: session.revision,
      expectedContentRevision: published.revision,
      teachingEpisodeId: `${tag}-ep-2`,
      candidateCaseRef: canonicalCaseRef,
      flow: 'today',
    }, treatment)
    expect(opened, JSON.stringify(opened)).toMatchObject({
      status: 'opened',
      phase: 'test_open',
      revision: 1,
      replayed: false,
    })
    if (opened.status !== 'opened') throw new Error('expected opened')

    // 7. Registered getIndependentApplicationPrompt now reveals the held-out prompt cleanly!
    const promptRead = await invokeGetIndependentApplicationPrompt(owner, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    }, treatment)
    expect(promptRead).toMatchObject({
      status: 'available',
      assessmentOpportunityId: opened.assessmentOpportunityId,
      deliveryGrantId: opened.deliveryGrantId,
    })

    // 8. Seal & score through registered public mastery endpoints with zero v2 rubric disclosure!
    const masterySubmission = {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `${tag}-mastery-accept-0001`,
      response: {
        target: { assessmentOpportunityId: opened.assessmentOpportunityId },
        expectedRevision: opened.revision,
        payload: { kind: 'text' as const, text: 'Zero net external force acts on the isolated system. Combined speed is 1 m/s.' },
        confidence: 5,
      },
    }
    if (treatment) {
      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, { contract, submission: masterySubmission })
      expect(accepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted' } })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error('expected accepted')
      const scored = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
        contract,
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.receipt.submissionId,
        idempotencyKey: `${tag}-mastery-score-0001`,
      })
      expect(scored).toMatchObject({ status: 'ok', scoring: { status: 'scored' } })
      if (rubric.version === CONTRACT_V2.version) assertNoV2RubricDisclosure(scored)
    }
    else {
      const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: masterySubmission })
      expect(accepted).toMatchObject({ kind: 'accepted' })
      if (accepted.kind !== 'accepted') throw new Error('expected accepted')
      const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `${tag}-mastery-score-0001`,
      })
      expect(scored).toMatchObject({ status: 'scored' })
      if (rubric.version === CONTRACT_V2.version) assertNoV2RubricDisclosure(scored)
    }
  })

  test('#851 paired registered negative controls: closed-legacy isolation, wrong-scope, wrong-owner, unauthenticated, stale, withdrawn, and tampered surfaceId stay blocked', async () => {
    // Part A: Treatment v2 session with real completed formative stages
    const treat = await publish(CONTRACT_V2, 'i851-neg-treat', { treatment: true })
    const foreign = treat.t.withIdentity({ tokenIdentifier: 'https://auth.example.com|i851-foreign', name: 'Foreign User' })
    await foreign.mutation(api.users.upsertUser, {})
    await treat.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: 'https://auth.example.com|i851-foreign', enabled: true })

    const treatSlots = await treat.t.run(ctx => ctx.db.query('learnResponseSlots')
      .withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', treat.ids.sessionId))
      .collect())
    const treatPredSlot = treatSlots.find(s => s.stage === 'prediction')!

    // 1. Closed-legacy cohort isolation: legacy endpoints on a treatment session MUST fail closed across ALL registered endpoints!
    expect(await treat.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      ...treat.request,
      idempotencyKey: 'i851-neg-legacy-open-on-treat',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['session_scope_unavailable'] })
    expect(await treat.owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: treat.ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
    expect(await treat.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: treat.ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
    expect(await treat.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: treatPredSlot._id,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(await treat.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'i851-neg-legacy-grant-on-treat',
      responseSlotId: treatPredSlot._id,
      expectedSlotRevision: 2,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(await treat.owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'i851-neg-legacy-accept-on-treat',
      response: {
        target: { responseSlotId: treatPredSlot._id },
        expectedRevision: 2,
        payload: { kind: 'text', text: 'Should be rejected on legacy path.' },
      },
    })).toMatchObject({ kind: 'rejected', reasonCode: 'unavailable' })

    // 2. Wrong owner & unauthenticated caller MUST fail closed on versioned learnV2Teaching endpoint!
    expect(await invokeOpenIndependentApplication(foreign, {
      ...treat.request,
      idempotencyKey: 'i851-neg-foreign-open-treat',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['session_scope_unavailable'] })
    expect(await treat.t.mutation(api.learnV2Teaching.openIndependentApplication, {
      contract,
      ...treat.request,
      idempotencyKey: 'i851-neg-unauth-open-treat',
    })).toEqual({ status: 'unavailable' })

    // 3. Stale session revision & stale content revision MUST fail closed!
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-stale-session-rev',
      expectedSessionRevision: treat.request.expectedSessionRevision - 1,
    }, true)).toMatchObject({ status: 'blocked', code: 'stale_revision', reasonCodes: ['expected_revision_mismatch'] })
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-stale-content-rev',
      expectedContentRevision: treat.request.expectedContentRevision + 1,
    }, true)).toMatchObject({ status: 'blocked', code: 'stale_revision', reasonCodes: ['expected_revision_mismatch'] })

    // 4. Wrong flow (canvas on a today session when canvas progression is off) MUST fail closed!
    expect(await treat.owner.mutation(api.learnV2Teaching.openIndependentApplication, {
      contract,
      ...treat.request,
      idempotencyKey: 'i851-neg-wrong-flow-canvas',
      flow: 'canvas',
    })).toEqual({ status: 'unavailable' })

    // 5. Mismatched teachingExecutionRef on content & pilot-scoped contamination MUST fail closed!
    await treat.t.run(ctx => ctx.db.patch(treat.published._id, { teachingExecutionRef: undefined }))
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-ref-mismatch',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['teaching_cohort_unavailable'] })
    await treat.t.run(ctx => ctx.db.patch(treat.published._id, { teachingExecutionRef: PHASE_E_EPOCH.ref }))

    // 6. Withdrawn source rights MUST block opening immediately!
    await treat.t.run(ctx => ctx.db.patch(treat.ids.sourceSnapshotId, { rightsStatus: 'prohibited', effectiveStatus: 'unavailable' }))
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-withdrawn-source',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable' })
    await treat.t.run(ctx => ctx.db.patch(treat.ids.sourceSnapshotId, { rightsStatus: 'permitted', effectiveStatus: 'user_accepted' }))

    // 7. Tampered server-issued surfaceId (G-03) MUST fail closed on getFormativeStageState & openIndependentApplication!
    const predBlock = await treat.t.run(async ctx => (await ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', treat.published._id))
      .collect()).find(b => b.surfaceRole === 'prediction_prompt')!)
    await treat.t.run(ctx => ctx.db.patch(predBlock._id, { surfaceId: 'tampered_provider_surface_id' }))
    expect(await invokeGetFormativeStageState(treat.owner, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: treat.ids.sessionId,
      flow: 'today',
    }, true)).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-tampered-surface',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable' })
    await treat.t.run(ctx => ctx.db.patch(predBlock._id, { surfaceId: predBlock.surfaceId }))

    // 8. Archived void / superseded plan MUST fail closed!
    await treat.t.run(ctx => ctx.db.patch(treat.ids.voidId, { status: 'archived' }))
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-archived-void',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['session_scope_unavailable'] })
    await treat.t.run(ctx => ctx.db.patch(treat.ids.voidId, { status: 'scheduled' }))

    // Restored treatment session still opens cleanly through registered versioned endpoint!
    expect(await invokeOpenIndependentApplication(treat.owner, {
      ...treat.request,
      idempotencyKey: 'i851-neg-treat-restored-open',
    }, true)).toMatchObject({ status: 'opened', phase: 'test_open' })

    // Part B: Wrong-scope (calling versioned learnV2Teaching endpoints on an ORDINARY unstamped session) MUST fail closed!
    const ord = await publish(CONTRACT_V2, 'i851-neg-ord', { treatment: false })
    const ordPredSlot = (await ord.t.run(ctx => ctx.db.query('learnResponseSlots')
      .withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', ord.ids.sessionId))
      .collect())).find(s => s.stage === 'prediction')!

    expect(await invokeOpenIndependentApplication(ord.owner, {
      ...ord.request,
      idempotencyKey: 'i851-neg-contract-on-ord',
    }, true)).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['teaching_cohort_unavailable'] })
    expect(await invokeGetIndependentApplicationPrompt(ord.owner, {
      studySessionId: ord.ids.sessionId,
      flow: 'today',
    }, true)).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
    expect(await invokeGetFormativeStageState(ord.owner, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ord.ids.sessionId,
      flow: 'today',
    }, true)).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
    expect(await invokeGetFormativeFeedback(ord.owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: ordPredSlot._id,
      flow: 'today',
    }, true)).toMatchObject({ status: 'withheld', reasonCode: 'unauthorized' })
    expect(await invokeDeliverFormativeFeedback(ord.owner, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'i851-neg-contract-grant-ord',
      responseSlotId: ordPredSlot._id,
      expectedSlotRevision: 2,
      flow: 'today',
    }, true)).toMatchObject({ status: 'denied', reasonCode: 'unauthorized' })
  })

  test('Stage A Finding #1 (#642 R1b #1): legacy endpoints reject extra contract at argument validation while versioned learnV2Teaching endpoints serve treatment and return unavailable when off', async () => {
    const { owner, ids, request } = await publish(CONTRACT_V2, 'stage-a-f1', { treatment: true })
    const slotId = (await owner.query(api.learnV2Teaching.getFormativeStageState, {
      contract,
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    }))
    expect(slotId.status).toBe('ok')
    if (slotId.status !== 'ok' || slotId.result.status !== 'available') throw new Error('expected ok/available')
    const predSlotId = slotId.result.formativeSlots.find(s => s.stage === 'prediction')!.responseSlotId

    // Variant: legacy endpoints MUST reject unexpected `contract` at Convex argument validation (even with Phase D off!).
    control.phaseDAdmission = false
    await expect(owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      ...request,
      contract,
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    await expect(owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      contract,
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'f1-legacy-assist',
      studySessionId: ids.sessionId,
      expectedSessionRevision: request.expectedSessionRevision,
      supportKind: 'progressive_hint',
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    await expect(owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      contract,
      studySessionId: ids.sessionId,
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    await expect(owner.query(api.learnV2Responses.getFormativeStageState, {
      contract,
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    await expect(owner.query(api.learnV2Responses.getFormativeFeedback, {
      contract,
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlotId,
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    await expect(owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      contract,
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'f1-legacy-fb',
      responseSlotId: predSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)

    // Control: versioned learnV2Teaching endpoints return `{ status: 'unavailable' }` when Phase D is off or epochs are empty.
    expect(await owner.mutation(api.learnV2Teaching.openIndependentApplication, { contract, ...request })).toEqual({ status: 'unavailable' })
    expect(await owner.query(api.learnV2Teaching.getFormativeStageState, {
      contract,
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toEqual({ status: 'unavailable' })

    // Re-enable Phase D and verify versioned treatment open + terminalize succeed cleanly.
    control.phaseDAdmission = true
    const opened = await invokeOpenIndependentApplication(owner, request, true)
    expect(opened).toMatchObject({ status: 'opened', phase: 'test_open' })
    if (opened.status !== 'opened') throw new Error('expected opened')
    await expect(owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      contract,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: opened.revision,
      disposition: 'cancelled',
      reasonCode: 'learner_cancelled',
      idempotencyKey: 'f1-legacy-term',
      flow: 'today',
    } as never)).rejects.toThrow(/Unexpected field `contract`|ArgumentValidationError/i)
    const termRes = await owner.mutation(api.learnV2Teaching.terminalizeOpportunityAuthority, {
      contract,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: opened.revision,
      disposition: 'cancelled',
      reasonCode: 'learner_cancelled',
      idempotencyKey: 'f1-versioned-term',
      flow: 'today',
    })
    expect(termRes).toMatchObject({ status: 'ok', contract, result: { status: 'terminalized', phase: 'cancelled' } })
  })

  test('Stage A Finding #2 (#851 R1a #1): previously delivered formative practice prompt blocks opening identical text as independent application in a later lesson (paired control vs exposed variant)', async () => {
    const tag1 = 'stage-a-f2-lesson1'
    const distinctPracticeText = 'An 80 kg astronaut floating at rest catches a 4 kg telemetry canister moving at 10.5 m/s in microgravity. Step 1 gives 42 kg m/s initial momentum; Step 2 gives 84 kg combined mass. Determine the shared recoil speed and boundary condition.'
    const lesson1Seed = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: tag1, treatment: true })
    simulateProviders(CONTRACT_V2, tag1, false, undefined, 'surface', {
      practicePromptText: distinctPracticeText,
    })
    expect(await lesson1Seed.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: lesson1Seed.ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const lesson1Content = (await lesson1Seed.t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', lesson1Seed.ids.sessionId)).unique()))!
    expect(await lesson1Seed.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract,
      studySessionId: lesson1Seed.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: lesson1Content.revision,
      idempotencyKey: `start-${tag1}`,
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    const lesson1 = { t: lesson1Seed.t, owner: lesson1Seed.owner, ids: lesson1Seed.ids, published: lesson1Content }
    const practicePromptText = await lesson1.t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', lesson1.published._id))
        .collect()
      return blocks.find(b => b.surfaceRole === 'practice_prompt')!.content
    })
    expect(practicePromptText).toBe(distinctPracticeText)

    // Helper to seed & publish a second lesson in the same owner account with custom held-out application prompt text.
    let prevSessionId = lesson1.ids.sessionId
    const publishLesson2WithPrompt = async (tag2: string, heldOutText?: string) => {
      vi.advanceTimersByTime(HOUR_MS)
      const { session2Id, job2Id } = await lesson1.t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.patch(prevSessionId, { status: 'completed' })
        await ctx.db.patch(lesson1.ids.catalogId, { historyCoverageWatermark: `wm-${tag2}-${now}` })
        const session2Id = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: lesson1.ids.planRevisionId,
          primaryObjectiveId: lesson1.ids.objectiveId,
          status: 'planned',
          revision: 1,
          scheduledStartAt: now + 60_000,
          scheduledEndAt: now + 60_000 + 30 * 60_000,
          timezone: 'UTC',
          placementKind: 'learning',
          teachingPurpose: 'first_lesson',
          workloadTreatment: 'standard',
          effectiveDurationMinutes: 30,
          originalEstimatedMinutes: 30,
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        const job2Id = await seedGenerationJob(ctx, { ...lesson1.ids, sessionId: session2Id }, tag2, {
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        return { session2Id, job2Id }
      })
      prevSessionId = session2Id
      simulateProviders(CONTRACT_V2, tag2, false, undefined, 'surface', {
        ...(heldOutText ? { heldOutPromptText: heldOutText } : {}),
      })
      expect(await lesson1.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: job2Id, expectedRevision: 1,
      })).toMatchObject({ status: 'ready' })
      const content2 = (await lesson1.t.run(ctx => ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session2Id)).unique()))!
      expect(await lesson1.owner.mutation(api.learnV2Teaching.startStudySession, {
        contract,
        studySessionId: session2Id,
        expectedSessionRevision: 2,
        expectedContentRevision: content2.revision,
        idempotencyKey: `start-${tag2}`,
      })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
      const session2 = (await lesson1.t.run(ctx => ctx.db.get(session2Id)))!
      const started2 = await completeRegisteredFormativeStages(lesson1.owner, {
        studySessionId: session2Id,
        sessionContentId: content2._id,
        sessionRevision: session2.revision,
        contentRevision: content2.revision,
        treatment: true,
        tag: tag2,
      })
      return {
        session2Id,
        request2: {
          version: LEARN_V2_OPEN_APPLICATION_VERSION,
          idempotencyKey: `open-${tag2}`,
          studySessionId: session2Id,
          expectedSessionRevision: started2.sessionRevision,
          expectedContentRevision: started2.contentRevision,
          teachingEpisodeId: `ep-${tag2}`,
          candidateCaseRef: started2.candidateCaseRef,
          flow: 'today' as const,
        },
      }
    }

    // Variant (exposed): Lesson 2 publishes Lesson 1's exact practice_prompt text as its held-out application -> MUST block with candidate_case_previously_exposed!
    const exposedRun = await publishLesson2WithPrompt('stage-a-f2-exposed', practicePromptText)
    expect(await invokeOpenIndependentApplication(lesson1.owner, exposedRun.request2, true)).toMatchObject({
      status: 'blocked',
      code: 'case_exposed',
      reasonCodes: ['candidate_case_previously_exposed'],
      canRetryCleanApplication: false,
    })

    // Control (novel): Lesson 3 publishes a genuinely fresh held-out application prompt -> opens cleanly as test_open!
    const freshRun = await publishLesson2WithPrompt('stage-a-f2-fresh')
    expect(await invokeOpenIndependentApplication(lesson1.owner, freshRun.request2, true)).toMatchObject({
      status: 'opened',
      phase: 'test_open',
    })
  })

  test('Stage A Finding #3 (#851 R1a #2 + R1b #1): held-out case validation binds to FINAL committed catalogue revision & real live corpus digest (measurement off, measurement on, and stale existing unexposed case)', async () => {
    // Part A: measurementCapability disabled -> validation uses real live corpus digest (NEVER surfaceManifestDigest) & instructional_holdout_checked.
    const offRun = await publish(CONTRACT_V2, 'stage-a-f3-meas-off', { treatment: true })
    const offCheck = await offRun.t.run(async (ctx) => {
      const catalog = (await ctx.db.get(offRun.ids.catalogId))!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', offRun.published._id))
        .collect()
      const appBlock = blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
      const appPromptContent = appBlock.content!
      const caseRow = (await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_caseKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('caseKey', appBlock.caseAlias!))
        .unique())!
      const val = (await ctx.db.get(caseRow.identityValidationId!))!
      const expectedCorpus = await readMeasurementCorpusDigestForCatalog(ctx, OWNER.tokenIdentifier, catalog, undefined)
      const fp = await normalizedInstructionalCaseFingerprints(
        appPromptContent,
        equalGroupsTeachingSolution(LEARN_V2_GENERATOR_VERSION_V2, appPromptContent),
      )
      return {
        catalog,
        caseRow,
        val,
        expectedDigest: expectedCorpus.status === 'ok' ? expectedCorpus.digest : null,
        expectedSubjectDigest: await measurementDigest(fp),
        expectedHarnessDigest: expectedCorpus.status === 'ok'
          ? await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: expectedCorpus.digest })
          : null,
      }
    })
    expect(offCheck.val.corpusDigest).not.toBe(offRun.published.surfaceManifestDigest)
    expect(offCheck.val.corpusDigest).toBe(offCheck.expectedDigest)
    expect(offCheck.val.comparedCatalogRevision).toBe(offCheck.catalog.catalogRevision)
    expect(offCheck.val.reasonCode).toBe('instructional_holdout_checked')
    expect(offCheck.val.subjectDigest).toBe(offCheck.expectedSubjectDigest)
    expect(offCheck.val.harnessArtifactDigest).toBe(offCheck.expectedHarnessDigest)
    expect(await invokeOpenIndependentApplication(offRun.owner, offRun.request, true)).toMatchObject({
      status: 'opened',
      phase: 'test_open',
    })

    // Part B: measurementCapability ENABLED -> publishInstructionalSessionCases advances catalogRevision 1 -> 2,
    // and unified Step 10 revalidates the held-out case at FINAL revision 2 so openIndependentApplication SUCCEEDS!
    const measSeed = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'stage-a-f3-meas-on', treatment: true })
    await measSeed.t.run(ctx => ctx.db.patch(measSeed.ids.catalogId, { measurementCapability: { enabled: true } }))
    simulateProviders(CONTRACT_V2, 'stage-a-f3-meas-on', false)
    expect(await measSeed.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: measSeed.ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const measState = await measSeed.t.run(async (ctx) => {
      const catalog = (await ctx.db.get(measSeed.ids.catalogId))!
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', measSeed.ids.sessionId)).unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id)).collect()
      const appBlock = blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
      const appPromptContent = appBlock.content!
      const fp = await normalizedInstructionalCaseFingerprints(
        appPromptContent,
        equalGroupsTeachingSolution(LEARN_V2_GENERATOR_VERSION_V2, appPromptContent),
      )
      const cases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_scenarioFingerprint', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('scenarioFingerprint', fp.scenarioFingerprint)).collect()
      const appCase = cases[0]!
      const val = (await ctx.db.get(appCase.identityValidationId!))!
      return { catalog, content, appCase, val }
    })
    expect(measState.catalog.catalogRevision).toBe(2)
    expect(measState.val.comparedCatalogRevision).toBe(2)
    expect(measState.val.reasonCode).toBe('instructional_holdout_checked')
    expect(await measSeed.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract,
      studySessionId: measSeed.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: measState.content.revision,
      idempotencyKey: 'start-stage-a-f3-meas-on',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    const measStarted = await completeRegisteredFormativeStages(measSeed.owner, {
      studySessionId: measSeed.ids.sessionId,
      sessionContentId: measState.content._id,
      sessionRevision: 3,
      contentRevision: measState.content.revision,
      treatment: true,
      tag: 'stage-a-f3-meas-on',
    })
    expect(await invokeOpenIndependentApplication(measSeed.owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open-stage-a-f3-meas-on',
      studySessionId: measSeed.ids.sessionId,
      expectedSessionRevision: measStarted.sessionRevision,
      expectedContentRevision: measStarted.contentRevision,
      teachingEpisodeId: 'ep-stage-a-f3-meas-on',
      candidateCaseRef: measStarted.candidateCaseRef,
      flow: 'today',
    }, true)).toMatchObject({ status: 'opened', phase: 'test_open' })
  })

  test('Stage A Finding #4 (#851 R1a #3): bounded held-out case registration never pushes a 256-case owner over LEARN_V2_CATALOGUE_CORPUS_LIMIT', async () => {
    const seeded = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'stage-a-f4-cap-1', treatment: true })
    // Seed 256 schema-valid existing learnAssessmentCases rows for the owner.
    await seeded.t.run(async (ctx) => {
      for (let i = 0; i < 256; i++) {
        await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: BASE_NOW - 10_000 + i,
          caseKey: `seed-case-${i}`,
          scenarioFingerprint: sha256LearnDigest(`seed-scenario-${i}`),
          solutionFingerprint: sha256LearnDigest(`seed-solution-${i}`),
          identityPolicyVersion: LEARN_ARTIFACT_CASE_IDENTITY_VERSION,
          usageClass: 'unknown',
        })
      }
    })

    // Publication #1 at 256 cases MUST succeed AND keep total cases at 256 (not 257)!
    simulateProviders(CONTRACT_V2, 'stage-a-f4-cap-1', false)
    expect(await seeded.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const countAfter1 = await seeded.t.run(async ctx => (await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()).length)
    expect(countAfter1).toBe(256)

    // Publication #2 MUST ALSO succeed (never fail with generation_failed / candidate_invalid from corpus overflow)!
    const { session2Id, job2Id } = await seeded.t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(seeded.ids.catalogId, { historyCoverageWatermark: `wm-f4-cap-2-${now}` })
      const session2Id = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: seeded.ids.planRevisionId,
        primaryObjectiveId: seeded.ids.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 60_000,
        scheduledEndAt: now + 60_000 + 30 * 60_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const job2Id = await seedGenerationJob(ctx, { ...seeded.ids, sessionId: session2Id }, 'stage-a-f4-cap-2', {
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      return { session2Id, job2Id }
    })
    simulateProviders(CONTRACT_V2, 'stage-a-f4-cap-2', false)
    expect(await seeded.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: job2Id, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await seeded.t.run(ctx => ctx.db.get(session2Id))).toMatchObject({ status: 'ready' })
    const countAfter2 = await seeded.t.run(async ctx => (await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()).length)
    expect(countAfter2).toBe(256)
  })

  test('Stage A Finding #5 (#851 R1a #4): same-key open and assistance replays recheck live content, grant, and source authority and fail closed after source withdrawal', async () => {
    const run = await publish(CONTRACT_V2, 'stage-a-f5-replay', { treatment: true })
    const opened = await invokeOpenIndependentApplication(run.owner, run.request, true)
    expect(opened).toMatchObject({ status: 'opened', phase: 'test_open', replayed: false })
    if (opened.status !== 'opened') throw new Error('expected opened')

    const assistArgs = {
      contract,
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'stage-a-f5-assist-key-1',
      studySessionId: run.ids.sessionId,
      expectedSessionRevision: run.request.expectedSessionRevision + 1,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'progressive_hint' as const,
      flow: 'today' as const,
    }
    const assist1 = await run.owner.mutation(api.learnV2Teaching.deliverOpportunityAssistance, assistArgs)
    expect(assist1).toMatchObject({ status: 'ok', result: { status: 'delivered', replayed: false } })

    // Control: while source is live, same-key replays succeed with replayed: true!
    expect(await invokeOpenIndependentApplication(run.owner, run.request, true)).toMatchObject({
      status: 'opened',
      assessmentOpportunityId: opened.assessmentOpportunityId,
      replayed: true,
    })
    expect(await run.owner.mutation(api.learnV2Teaching.deliverOpportunityAssistance, assistArgs)).toMatchObject({
      status: 'ok',
      result: { status: 'delivered', replayed: true },
    })

    // Variant: withdraw backing source -> prompt read withholds AND same-key open & assistance replays BOTH fail closed with evidence_unavailable!
    await run.t.run(ctx => ctx.db.patch(run.ids.sourceSnapshotId, {
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    }))
    expect(await invokeGetIndependentApplicationPrompt(run.owner, {
      studySessionId: run.ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    }, true)).toMatchObject({ status: 'withheld', reasonCode: 'evidence_unavailable' })
    expect(await invokeOpenIndependentApplication(run.owner, run.request, true)).toMatchObject({
      status: 'blocked',
      code: 'evidence_unavailable',
    })
    expect(await run.owner.mutation(api.learnV2Teaching.deliverOpportunityAssistance, assistArgs)).toMatchObject({
      status: 'ok',
      result: { status: 'denied', kind: 'requested_denied', reasonCode: 'evidence_unavailable' },
    })
  })

  test('Stage A Finding #6 (#851 R1b #2): Void cleanup detaches learnAssessmentCases.identityValidationId and resets usageClass to unknown, and subsequent publication revalidates cleanly for reuse', async () => {
    // Publish an UNSTARTED session so its held-out case C is registered & unexposed.
    const seeded = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: 'stage-a-f6-void1', treatment: true })
    simulateProviders(CONTRACT_V2, 'stage-a-f6-void1', false)
    expect(await seeded.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.ids.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const beforeDelete = await seeded.t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', seeded.ids.sessionId)).unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id)).collect()
      const appBlock = blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
      const caseRow = (await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_caseKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('caseKey', appBlock.caseAlias!))
        .unique())!
      return { appText: appBlock.content, caseId: caseRow._id, oldValidationId: caseRow.identityValidationId! }
    })
    expect(beforeDelete.oldValidationId).toBeDefined()

    // Run deleteMeasurementVoidBatch until Void 1's measurement descendants are drained.
    await seeded.t.run(async (ctx) => {
      for (let i = 0; i < 20; i++) {
        const more = await deleteMeasurementVoidBatch(ctx, OWNER.tokenIdentifier, seeded.ids.voidId)
        if (!more) break
      }
    })

    // Variant check: old validation is deleted AND caseRow has NO dangling identityValidationId & usageClass === 'unknown'!
    const afterDelete = await seeded.t.run(async ctx => ({
      oldVal: await ctx.db.get(beforeDelete.oldValidationId),
      caseRow: (await ctx.db.get(beforeDelete.caseId))!,
    }))
    expect(afterDelete.oldVal).toBeNull()
    expect(afterDelete.caseRow.identityValidationId).toBeUndefined()
    expect(afterDelete.caseRow.usageClass).toBe('unknown')

    // Subsequent publication in a fresh session reuses the unexposed case AND revalidates it cleanly so openIndependentApplication succeeds!
    const { session2Id, job2Id } = await seeded.t.run(async (ctx) => {
      const now = Date.now() + HOUR_MS
      await ctx.db.patch(seeded.ids.catalogId, { historyCoverageWatermark: `wm-f6-reuse-${now}` })
      const session2Id = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: seeded.ids.planRevisionId,
        primaryObjectiveId: seeded.ids.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 60_000,
        scheduledEndAt: now + 60_000 + 30 * 60_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const job2Id = await seedGenerationJob(ctx, { ...seeded.ids, sessionId: session2Id }, 'stage-a-f6-void2', {
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      return { session2Id, job2Id }
    })
    simulateProviders(CONTRACT_V2, 'stage-a-f6-void2', false, undefined, 'surface', {
      heldOutPromptText: beforeDelete.appText,
    })
    expect(await seeded.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: job2Id, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const revalidated = await seeded.t.run(async (ctx) => {
      const caseRow = (await ctx.db.get(beforeDelete.caseId))!
      const val = caseRow.identityValidationId ? await ctx.db.get(caseRow.identityValidationId) : null
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session2Id)).unique())!
      return { caseRow, val, content }
    })
    expect(revalidated.caseRow.usageClass).toBe('instructional')
    expect(revalidated.caseRow.identityValidationId).toBeDefined()
    expect(revalidated.caseRow.identityValidationId).not.toBe(beforeDelete.oldValidationId)
    expect(revalidated.val).toMatchObject({ check: 'same_case_novelty', decision: 'pass', reasonCode: 'instructional_holdout_checked' })

    expect(await seeded.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract,
      studySessionId: session2Id,
      expectedSessionRevision: 2,
      expectedContentRevision: revalidated.content.revision,
      idempotencyKey: 'start-stage-a-f6-void2',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    const started2 = await completeRegisteredFormativeStages(seeded.owner, {
      studySessionId: session2Id,
      sessionContentId: revalidated.content._id,
      sessionRevision: 3,
      contentRevision: revalidated.content.revision,
      treatment: true,
      tag: 'stage-a-f6-void2',
    })
    expect(await invokeOpenIndependentApplication(seeded.owner, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open-stage-a-f6-void2',
      studySessionId: session2Id,
      expectedSessionRevision: started2.sessionRevision,
      expectedContentRevision: started2.contentRevision,
      teachingEpisodeId: 'ep-stage-a-f6-void2',
      candidateCaseRef: started2.candidateCaseRef,
      flow: 'today',
    }, true)).toMatchObject({ status: 'opened', phase: 'test_open' })
  })

  test('Stage A R2 Finding #2 (#851/#817): same-key learnV2Teaching:acceptResponse replay succeeds while T0 source is intact and fails closed after T0 source withdrawal', async () => {
    const seeded = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag: 'r2-f2-accept-replay',
      treatment: true,
    })
    simulateProviders(CONTRACT_V2, 'r2-f2-accept-replay', false)
    expect(await seeded.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: seeded.ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const content = await seeded.t.run(async ctx => (await ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', seeded.ids.sessionId)).unique())!)

    expect(await seeded.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract,
      studySessionId: seeded.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: content.revision,
      idempotencyKey: 'start-r2-f2-accept-replay',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })

    const stageState = await invokeGetFormativeStageState(seeded.owner, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: seeded.ids.sessionId,
      flow: 'today',
    }, true)
    expect(stageState.status).toBe('available')
    if (stageState.status !== 'available') throw new Error('expected available formative stage state')
    const predictionSlot = stageState.formativeSlots.find(s => s.stage === 'prediction')
    expect(predictionSlot).toBeDefined()
    if (!predictionSlot) throw new Error('expected prediction slot')

    const submission = {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'r2-f2-same-key-accept-replay',
      response: {
        target: { responseSlotId: predictionSlot.responseSlotId },
        expectedRevision: 1,
        payload: { kind: 'text' as const, text: 'Initial valid prediction response backed by T0 source.' },
      },
    }

    // Initial acceptance succeeds.
    const initial = await seeded.owner.mutation(api.learnV2Teaching.acceptResponse, { contract, submission })
    expect(initial).toMatchObject({
      status: 'ok',
      receipt: { kind: 'accepted', revision: 2, bodyAvailability: 'available' },
    })

    // Control: intact T0 source -> same-key replay succeeds with identical accepted receipt.
    const controlReplay = await seeded.owner.mutation(api.learnV2Teaching.acceptResponse, { contract, submission })
    expect(controlReplay).toMatchObject({
      status: 'ok',
      receipt: { kind: 'accepted', revision: 2, bodyAvailability: 'available' },
    })

    // Variant: withdraw T0 source rights -> same-key replay MUST fail closed!
    await seeded.t.run(ctx => ctx.db.patch(seeded.ids.sourceSnapshotId, {
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    }))
    const variantReplay = await seeded.owner.mutation(api.learnV2Teaching.acceptResponse, { contract, submission })
    expect(variantReplay).toMatchObject({
      status: 'ok',
      receipt: { kind: 'rejected', reasonCode: 'evidence_unavailable' },
    })
  })

  test('Stage A R2 Finding #3 (#851/#817): same-key openIndependentApplication replay succeeds at closeAt - 1 ms and fails closed at closeAt and closeAt + 1 ms', async () => {
    const run = await publish(CONTRACT_V2, 'r2-f3-close-at-replay', { treatment: true })
    const opened = await invokeOpenIndependentApplication(run.owner, run.request, true)
    expect(opened).toMatchObject({ status: 'opened', phase: 'test_open', replayed: false })
    if (opened.status !== 'opened') throw new Error('expected opened')

    const opportunity = await run.t.run(ctx => ctx.db.get(opened.assessmentOpportunityId))
    expect(opportunity).not.toBeNull()
    const closeAt = opportunity!.closeAt

    vi.useFakeTimers()
    try {
      // Control: closeAt - 1 ms -> same-key replay succeeds.
      vi.setSystemTime(closeAt - 1)
      expect(await invokeOpenIndependentApplication(run.owner, run.request, true)).toMatchObject({
        status: 'opened',
        phase: 'test_open',
        replayed: true,
        assessmentOpportunityId: opened.assessmentOpportunityId,
      })

      // Variant 1: exact closeAt (exclusive boundary) -> fails closed.
      vi.setSystemTime(closeAt)
      expect(await invokeOpenIndependentApplication(run.owner, run.request, true)).toMatchObject({
        status: 'blocked',
        code: 'already_sealed',
        reasonCodes: ['application_window_closed'],
      })

      // Variant 2: closeAt + 1 ms -> fails closed.
      vi.setSystemTime(closeAt + 1)
      expect(await invokeOpenIndependentApplication(run.owner, run.request, true)).toMatchObject({
        status: 'blocked',
        code: 'already_sealed',
        reasonCodes: ['application_window_closed'],
      })
    }
    finally {
      vi.useRealTimers()
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #869 (Item 1): retrying during provider suspension rejects cleanly with zero mutation/attempt loss, Today hides retry until restored, and restored retry succeeds on the same frozen brief (treatment=$treatment)', async ({ treatment }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    const invokePublicRetry = async (
      owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
      sessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
    ): Promise<Id<'learnJobs'>> => {
      if (treatment) {
        const retried = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
          contract,
          studySessionId: sessionId,
          expectedSessionRevision,
          idempotencyKey,
        })
        if (retried.status !== 'ok') throw new Error(`Expected retry ok, got ${JSON.stringify(retried)}`)
        return retried.result.jobId
      }
      const retried = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: sessionId,
        expectedSessionRevision,
        idempotencyKey,
      })
      return retried.jobId
    }

    // 1. Trigger a definitive pre-verifier refusal by disabling provider after Call 2.
    control.generateCompletionMock.mockReset()
    const tag = `i869-susp-${treatment ? 't' : 'o'}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
      onAfterHeldOutCall: () => {
        vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
      },
    })
    const firstRun = await t.action(execAction, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(firstRun).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)

    const beforeSuspendedRetry = await t.run(async (ctx) => {
      const job = (await ctx.db.get(ids.jobId))!
      const session = (await ctx.db.get(ids.sessionId))!
      const brief = job.briefSnapshotId ? await ctx.db.get(job.briefSnapshotId) : null
      const jobs = await ctx.db.query('learnJobs').collect()
      const receipts = await ctx.db.query('learnPlanCommandReceipts').collect()
      return { job, session, brief, jobCount: jobs.length, receiptCount: receipts.length }
    })
    expect(beforeSuspendedRetry.job.status).toBe('blocked')
    expect(beforeSuspendedRetry.job.terminalReason).toBe('provider_unavailable')
    expect(beforeSuspendedRetry.job.reconciliationState).toBe('not_required')
    expect(beforeSuspendedRetry.job.attempts).toBe(1)
    expect(beforeSuspendedRetry.brief?.status).toBe('frozen')
    expect(beforeSuspendedRetry.jobCount).toBe(1)

    // (b) Today MUST hide / NOT advertise retry while provider is suspended!
    if (!treatment) {
      const todaySuspended = await owner.query(api.learnV2Today.getToday, {})
      expect(todaySuspended).toMatchObject({
        status: 'blocked',
        reason: 'provider_unavailable',
        sessionId: ids.sessionId,
        sessionRevision: beforeSuspendedRetry.session.revision,
        canRetryGeneration: false,
      })
    }

    // (a) Retrying while provider is disabled MUST reject cleanly with ZERO prior-job mutation,
    //     ZERO session/brief mutation, ZERO attempt consumption, and ZERO replacement job creation!
    await expect(
      invokePublicRetry(owner, ids.sessionId, beforeSuspendedRetry.session.revision, `${tag}-retry-while-suspended`),
    ).rejects.toThrow('provider_unavailable')

    const afterSuspendedRetry = await t.run(async (ctx) => {
      const job = (await ctx.db.get(ids.jobId))!
      const session = (await ctx.db.get(ids.sessionId))!
      const brief = job.briefSnapshotId ? await ctx.db.get(job.briefSnapshotId) : null
      const jobs = await ctx.db.query('learnJobs').collect()
      const receipts = await ctx.db.query('learnPlanCommandReceipts').collect()
      return { job, session, brief, jobCount: jobs.length, receiptCount: receipts.length }
    })
    expect(afterSuspendedRetry.job).toEqual(beforeSuspendedRetry.job)
    expect(afterSuspendedRetry.session).toEqual(beforeSuspendedRetry.session)
    expect(afterSuspendedRetry.brief).toEqual(beforeSuspendedRetry.brief)
    expect(afterSuspendedRetry.jobCount).toBe(1)
    expect(afterSuspendedRetry.receiptCount).toBe(beforeSuspendedRetry.receiptCount)

    // (c) Restore provider -> Today advertises retry AND retry succeeds cleanly on the EXACT SAME frozen brief!
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    if (!treatment) {
      const todayRestored = await owner.query(api.learnV2Today.getToday, {})
      expect(todayRestored).toMatchObject({
        status: 'blocked',
        reason: 'provider_unavailable',
        sessionId: ids.sessionId,
        sessionRevision: beforeSuspendedRetry.session.revision,
        canRetryGeneration: true,
      })
    }

    const retryJobId = await invokePublicRetry(
      owner,
      ids.sessionId,
      beforeSuspendedRetry.session.revision,
      `${tag}-retry-after-restore`,
    )
    const afterRestoredRetry = await t.run(async (ctx) => {
      const replacementJob = (await ctx.db.get(retryJobId))!
      const brief = replacementJob.briefSnapshotId ? await ctx.db.get(replacementJob.briefSnapshotId) : null
      return { replacementJob, brief }
    })
    expect(afterRestoredRetry.replacementJob.providerEnabled).toBe(true)
    expect(afterRestoredRetry.replacementJob.attempts).toBe(1)
    expect(afterRestoredRetry.replacementJob.briefSnapshotId).toBe(beforeSuspendedRetry.job.briefSnapshotId)
    expect(afterRestoredRetry.brief?.status).toBe('frozen')
    expect(afterRestoredRetry.brief?.generationJobId).toBe(retryJobId)

    control.generateCompletionMock.mockReset()
    simulateProviders(CONTRACT_V2, `${tag}-r2`, false)
    const secondRun = await t.action(execAction, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: retryJobId, expectedRevision: 1,
    })
    expect(secondRun).toMatchObject({ status: 'ready' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(3)
    const published = await t.run(ctx => ctx.db.query('sessionContent').first())
    expect(published?.status).toBe('published')

    // (d) Confirm 2-lease ceiling, ambiguity, and withdrawal blocks remain enforced even across suspension/restoration.
    {
      control.generateCompletionMock.mockReset()
      const capTag = `i869-cap-${treatment ? 't' : 'o'}`
      const cap = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag: capTag, treatment })
      simulateProviders(CONTRACT_V2, capTag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await cap.t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: cap.ids.jobId, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const s1 = (await cap.t.run(ctx => ctx.db.get(cap.ids.sessionId)))!
      // Multiple rejected retries during suspension MUST NOT consume budget!
      await expect(invokePublicRetry(cap.owner, cap.ids.sessionId, s1.revision, `${capTag}-susp-1`)).rejects.toThrow('provider_unavailable')
      await expect(invokePublicRetry(cap.owner, cap.ids.sessionId, s1.revision, `${capTag}-susp-2`)).rejects.toThrow('provider_unavailable')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const retry1 = await invokePublicRetry(cap.owner, cap.ids.sessionId, s1.revision, `${capTag}-ok-1`)
      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${capTag}-r2`, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await cap.t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: retry1, expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const s2 = (await cap.t.run(ctx => ctx.db.get(cap.ids.sessionId)))!
      // Even while suspended, an already-exhausted 2-lease ceiling still reports key_cannot_reset_budget!
      await expect(invokePublicRetry(cap.owner, cap.ids.sessionId, s2.revision, `${capTag}-over-susp`)).rejects.toThrow('key_cannot_reset_budget')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      await expect(invokePublicRetry(cap.owner, cap.ids.sessionId, s2.revision, `${capTag}-over-rest`)).rejects.toThrow('key_cannot_reset_budget')
    }
  })

  test.each([
    { treatment: false, routingEnabled: true },
    { treatment: false, routingEnabled: false },
    { treatment: true, routingEnabled: true },
    { treatment: true, routingEnabled: false },
  ])('Issue #869 (Item 2): dispatch markers enforce strict monotonic checkpoints and immutable request identities with exact-same-digest idempotent replay across all 8 combinations (treatment=$treatment, routingEnabled=$routingEnabled)', async ({ treatment, routingEnabled }) => {
    const tag = `i869-mono-${treatment ? 't' : 'o'}-${routingEnabled ? 'r' : 'u'}`
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      treatment,
      routingEnabled,
    })

    let leaseToken: string
    let runningRevision: number
    let briefPayloadDigest: string
    let r2ModelHint: string | null

    if (treatment) {
      const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error(`Expected lease, got ${JSON.stringify(lease)}`)
      leaseToken = lease.leaseToken
      const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: lease.revision,
      })
      if (begun.kind !== 'running') throw new Error(`Expected running, got ${JSON.stringify(begun)}`)
      runningRevision = begun.revision
      const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
      })
      if (!genInput || genInput.kind !== 'provider' || !genInput.phaseDJson) throw new Error('Expected treatment phaseD')
      const parsedPhaseD = JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string, briefDigest?: string }
      briefPayloadDigest = parsedPhaseD.briefPayloadDigest ?? parsedPhaseD.briefDigest ?? sha256LearnDigest(`brief-${tag}`)
      r2ModelHint = genInput.model
    }
    else {
      const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error(`Expected lease, got ${JSON.stringify(lease)}`)
      leaseToken = lease.leaseToken
      const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: lease.revision,
      })
      if (begun.status !== 'running') throw new Error(`Expected running, got ${JSON.stringify(begun)}`)
      runningRevision = begun.revision
      const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
      })
      if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected ordinary phaseD')
      briefPayloadDigest = genInput.phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`)
      r2ModelHint = genInput.model
    }

    const r2Route = resolveLearnModelRoute('R2_session_content', {
      legacyModel: r2ModelHint ?? 'openrouter/anthropic/claude-d11-gen',
    })
    const r2Snapshot = r2Route.mode === 'open_weight_default'
      ? snapshotLearnModelRouteForDispatch(r2Route)
      : undefined
    const r4Route = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openrouter/anthropic/claude-d11-ver',
    })
    const r4Snapshot = r4Route.mode === 'open_weight_default'
      ? snapshotLearnModelRouteForDispatch(r4Route)
      : undefined

    const providerRequestDigest = sha256LearnDigest(`req-c1-${tag}`)
    const conflictingCall1Digest = sha256LearnDigest(`req-c1-spoof-${tag}`)
    const conflictingBriefDigest = sha256LearnDigest(`brief-spoof-${tag}`)
    const heldOutApplicationRequestDigest = sha256LearnDigest(`req-c2-${tag}`)
    const conflictingCall2Digest = sha256LearnDigest(`req-c2-spoof-${tag}`)
    const candidateDigest = sha256LearnDigest(`cand-${tag}`)
    const conflictingCandidateDigest = sha256LearnDigest(`cand-spoof-${tag}`)
    const verifierRequestDigest = sha256LearnDigest(`req-ver-${tag}`)
    const conflictingVerifierDigest = sha256LearnDigest(`req-ver-spoof-${tag}`)
    const call1ResponseId = `gen-c1-${tag}`
    const call2ResponseId = `heldout-c2-${tag}`

    const call1DispatchArgs = {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken,
      expectedRevision: runningRevision,
      providerRequestDigest,
      briefPayloadDigest,
      providerRequestBytes: 512,
      dispatchProtocolVersion: 2 as const,
      ...(r2Snapshot !== undefined ? { providerModel: r2Route.model.trim(), dispatchRouteSnapshotR2: r2Snapshot } : {}),
    }
    const call2DispatchArgs = {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken,
      expectedRevision: runningRevision,
      providerRequestDigest,
      heldOutApplicationRequestDigest,
      ...(r2Snapshot !== undefined ? { dispatchRouteSnapshotR2: r2Snapshot } : {}),
    }
    const verifierDispatchArgs = {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      leaseToken,
      expectedRevision: runningRevision,
      providerRequestDigest,
      heldOutApplicationRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      verifierModel: r4Route.model.trim(),
      dispatchProtocolVersion: 2 as const,
      ...(r4Snapshot !== undefined ? { verifierRouted: true, dispatchRouteSnapshotR4: r4Snapshot } : {}),
    }

    const markCall1 = async (overrides: Partial<typeof call1DispatchArgs> = {}) => {
      const payload = { ...call1DispatchArgs, ...overrides }
      if (treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_dispatch',
          ...payload,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, payload)
    }
    const markCall2 = async (overrides: Partial<typeof call2DispatchArgs> = {}) => {
      const payload = { ...call2DispatchArgs, ...overrides }
      if (treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_held_out_dispatch',
          ...payload,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        dispatchStage: 'held_out_application',
        ...payload,
      })
    }
    const markVerifier = async (overrides: Partial<typeof verifierDispatchArgs> = {}) => {
      const payload = { ...verifierDispatchArgs, ...overrides }
      if (treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_verifier_dispatch',
          ...payload,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, payload)
    }
    const expectOk = (res: unknown) => {
      expect(res).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
    }

    // 1. Call 1 dispatch -> exact-same-digest replay succeeds; conflicting wire/brief digest rejects without mutation!
    expectOk(await markCall1())
    const afterC1 = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterC1.checkpoint).toBe('provider_dispatch_started')
    expect(afterC1.providerRequestDigest).toBe(providerRequestDigest)

    expectOk(await markCall1())
    await expect(markCall1({ providerRequestDigest: conflictingCall1Digest })).rejects.toThrow('Session-content lease unavailable')
    await expect(markCall1({ briefPayloadDigest: conflictingBriefDigest })).rejects.toThrow('Session-content lease unavailable')
    const afterC1Checks = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterC1Checks.checkpoint).toBe('provider_dispatch_started')
    expect(afterC1Checks.providerRequestDigest).toBe(providerRequestDigest)
    expect(afterC1Checks.status).toBe('running')

    // Record Call 1 response.
    if (treatment) {
      expectOk(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_response',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerResponseId: call1ResponseId,
        providerResponseModel: r2Route.model.trim(),
        providerRequestDigest,
      }))
    }
    else {
      await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerResponseId: call1ResponseId,
        providerResponseModel: r2Route.model.trim(),
        providerRequestDigest,
      })
    }

    // 2. Call 2 dispatch -> exact-same-digest replay succeeds; conflicting digest rejects without mutation!
    expectOk(await markCall2())
    expectOk(await markCall2())
    await expect(markCall2({ heldOutApplicationRequestDigest: conflictingCall2Digest })).rejects.toThrow('Session-content lease unavailable')
    const afterC2Checks = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterC2Checks.checkpoint).toBe('held_out_dispatch_started')
    expect(afterC2Checks.heldOutApplicationRequestDigest).toBe(heldOutApplicationRequestDigest)

    // Verifier dispatch MUST NOT skip past Call 2 before held_out_response_received!
    await expect(markVerifier()).rejects.toThrow('Session-content lease unavailable')
    expect((await t.run(ctx => ctx.db.get(ids.jobId)))?.checkpoint).toBe('held_out_dispatch_started')

    // Record Call 2 response.
    if (treatment) {
      expectOk(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_held_out_response',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerResponseId: call2ResponseId,
        providerResponseModel: r2Route.model.trim(),
        providerRequestDigest,
        heldOutApplicationRequestDigest,
      }))
    }
    else {
      await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        dispatchStage: 'held_out_application',
        providerResponseId: call2ResponseId,
        providerResponseModel: r2Route.model.trim(),
        providerRequestDigest,
        heldOutApplicationRequestDigest,
      })
    }

    // 3. Verifier dispatch -> advances checkpoint to verifier_dispatch_started!
    expectOk(await markVerifier())
    const atVerifier = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(atVerifier.checkpoint).toBe('verifier_dispatch_started')
    expect(atVerifier.verifierRequestDigest).toBe(verifierRequestDigest)
    expect(atVerifier.candidateDigest).toBe(candidateDigest)

    // (a) Repeating Call 1 dispatch (same OR different digest) after verifier_dispatch_started MUST reject with ZERO checkpoint rewind!
    await expect(markCall1()).rejects.toThrow('Session-content lease unavailable')
    await expect(markCall1({ providerRequestDigest: conflictingCall1Digest })).rejects.toThrow('Session-content lease unavailable')
    // Repeating Call 2 dispatch after verifier_dispatch_started MUST also reject with ZERO checkpoint rewind!
    await expect(markCall2()).rejects.toThrow('Session-content lease unavailable')
    await expect(markCall2({ heldOutApplicationRequestDigest: conflictingCall2Digest })).rejects.toThrow('Session-content lease unavailable')

    const afterRegressionAttempts = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterRegressionAttempts.checkpoint).toBe('verifier_dispatch_started')
    expect(afterRegressionAttempts.providerRequestDigest).toBe(providerRequestDigest)
    expect(afterRegressionAttempts.heldOutApplicationRequestDigest).toBe(heldOutApplicationRequestDigest)
    expect(afterRegressionAttempts.verifierRequestDigest).toBe(verifierRequestDigest)
    expect(afterRegressionAttempts.candidateDigest).toBe(candidateDigest)

    // (b) Repeating Verifier dispatch with a DIFFERENT verifierRequestDigest (or candidateDigest) MUST reject with ZERO identity overwrite!
    await expect(markVerifier({ verifierRequestDigest: conflictingVerifierDigest })).rejects.toThrow('Session-content lease unavailable')
    await expect(markVerifier({ candidateDigest: conflictingCandidateDigest })).rejects.toThrow('Session-content lease unavailable')

    const afterOverwriteAttempts = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterOverwriteAttempts.checkpoint).toBe('verifier_dispatch_started')
    expect(afterOverwriteAttempts.verifierRequestDigest).toBe(verifierRequestDigest)
    expect(afterOverwriteAttempts.candidateDigest).toBe(candidateDigest)

    // (c) Exact-same-digest idempotent replay at verifier_dispatch_started continues working cleanly!
    expectOk(await markVerifier())
    const afterIdempotentVerifierReplay = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(afterIdempotentVerifierReplay.checkpoint).toBe('verifier_dispatch_started')
    expect(afterIdempotentVerifierReplay.verifierRequestDigest).toBe(verifierRequestDigest)
    expect(afterIdempotentVerifierReplay.candidateDigest).toBe(candidateDigest)

    // (d) Expiry recovery retains the ORIGINAL verifierRequestDigest (neither rewound to Call 1 nor overwritten with spoof)!
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.jobId, { leaseExpiresAt: Date.now() - 1_000 })
    })
    if (treatment) {
      await t.mutation(internal.learnV2Teaching.recoverTreatmentSessionContentJob, {
        userId: OWNER.tokenIdentifier,
        jobId: ids.jobId,
      })
    }
    else {
      await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    }
    const recovered = (await t.run(ctx => ctx.db.get(ids.jobId)))!
    expect(recovered.status).toBe('blocked')
    expect(recovered.terminalReason).toBe('reconciliation_required')
    expect(recovered.reconciliationState).toBe('required')
    expect(recovered.reconciliationRequestDigest).toBe(verifierRequestDigest)
    expect(recovered.reconciliationRequestDigest).not.toBe(conflictingVerifierDigest)
    expect(recovered.reconciliationRequestDigest).not.toBe(providerRequestDigest)
  })

  test.each([
    { treatment: false, routingEnabled: true },
    { treatment: false, routingEnabled: false },
    { treatment: true, routingEnabled: true },
    { treatment: true, routingEnabled: false },
  ])('Issue #869 R1a+R1b Fix #2: verifier requires persisted predecessor receipt derived from frozen contract (v1 -> Call 1 receipt, v2 -> Call 2 receipt) on both lanes (treatment=$treatment, routingEnabled=$routingEnabled)', async ({ treatment, routingEnabled }) => {
    const startLeaseAndCall1 = async (rubric: Rubric, tag: string) => {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({
        rubric,
        tag,
        treatment,
        routingEnabled,
      })
      let leaseToken: string
      let runningRevision: number
      let briefPayloadDigest: string
      let r2ModelHint: string | null
      if (treatment) {
        const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'lease',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected lease')
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'begin',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: lease.revision,
        })
        if (begun.kind !== 'running') throw new Error('Expected running')
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
        })
        if (!genInput || genInput.kind !== 'provider' || !genInput.phaseDJson) throw new Error('Expected treatment phaseD')
        const parsed = JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string, briefDigest?: string }
        briefPayloadDigest = parsed.briefPayloadDigest ?? parsed.briefDigest ?? sha256LearnDigest(`brief-${tag}`)
        r2ModelHint = genInput.model
      }
      else {
        const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected lease')
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: lease.revision,
        })
        if (begun.status !== 'running') throw new Error('Expected running')
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
        })
        if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected ordinary phaseD')
        briefPayloadDigest = genInput.phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`)
        r2ModelHint = genInput.model
      }
      const r2Route = resolveLearnModelRoute('R2_session_content', {
        legacyModel: r2ModelHint ?? 'openrouter/anthropic/claude-d11-gen',
      })
      const r2Snapshot = r2Route.mode === 'open_weight_default'
        ? snapshotLearnModelRouteForDispatch(r2Route)
        : undefined
      const r4Route = resolveLearnModelRoute('R4_entailment_verifier', {
        legacyModel: 'openrouter/anthropic/claude-d11-ver',
      })
      const r4Snapshot = r4Route.mode === 'open_weight_default'
        ? snapshotLearnModelRouteForDispatch(r4Route)
        : undefined
      const providerRequestDigest = sha256LearnDigest(`fix2-c1-${tag}`)
      const call1Args = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerRequestDigest,
        briefPayloadDigest,
        providerRequestBytes: 512,
        dispatchProtocolVersion: 2 as const,
        ...(r2Snapshot !== undefined ? { providerModel: r2Route.model.trim(), dispatchRouteSnapshotR2: r2Snapshot } : {}),
      }
      if (treatment) {
        expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_dispatch',
          ...call1Args,
        })).toEqual({ kind: 'ok' })
      }
      else {
        expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, call1Args)).toEqual({ status: 'ok' })
      }
      const markVer = async (extra: { heldOutApplicationRequestDigest?: string } = {}) => {
        const payload = {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerRequestDigest,
          candidateDigest: sha256LearnDigest(`fix2-cand-${tag}`),
          verifierRequestDigest: sha256LearnDigest(`fix2-ver-${tag}`),
          verifierModel: r4Route.model.trim(),
          dispatchProtocolVersion: 2 as const,
          ...(r4Snapshot !== undefined ? { verifierRouted: true, dispatchRouteSnapshotR4: r4Snapshot } : {}),
          ...extra,
        }
        if (treatment) {
          return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'mark_verifier_dispatch',
            ...payload,
          })
        }
        return await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, payload)
      }
      const recordCall1 = async () => {
        if (treatment) {
          await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'record_response',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerResponseId: `gen-fix2-c1-${tag}`,
            providerResponseModel: r2Route.model.trim(),
            providerRequestDigest,
          })
        }
        else {
          await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerResponseId: `gen-fix2-c1-${tag}`,
            providerResponseModel: r2Route.model.trim(),
            providerRequestDigest,
          })
        }
      }
      return { t, ids, leaseToken, runningRevision, providerRequestDigest, r2Route, r2Snapshot, markVer, recordCall1 }
    }

    // Part A (v2 contract): reject at provider_dispatch_started AND at provider_response_received; accept ONLY after held_out_response_received!
    {
      const tag = `fix2-v2-${treatment ? 't' : 'o'}-${routingEnabled ? 'r' : 'u'}`
      const v2 = await startLeaseAndCall1(CONTRACT_V2, tag)
      const heldOutDigest = sha256LearnDigest(`fix2-c2-${tag}`)

      // Variant 1: at provider_dispatch_started (no Call 1 receipt) -> MUST reject!
      await expect(v2.markVer()).rejects.toThrow('Session-content lease unavailable')
      const afterEarlyVer = (await v2.t.run(ctx => ctx.db.get(v2.ids.jobId)))!
      expect(afterEarlyVer.checkpoint).toBe('provider_dispatch_started')
      expect(afterEarlyVer.verifierRequestDigest).toBeUndefined()

      // Record Call 1 receipt -> checkpoint is now provider_response_received
      await v2.recordCall1()
      expect((await v2.t.run(ctx => ctx.db.get(v2.ids.jobId)))?.checkpoint).toBe('provider_response_received')

      // Variant 2: on v2 job at provider_response_received (BEFORE Call 2 ran!) -> MUST reject!
      await expect(v2.markVer()).rejects.toThrow('Session-content lease unavailable')
      await expect(v2.markVer({ heldOutApplicationRequestDigest: heldOutDigest })).rejects.toThrow('Session-content lease unavailable')
      const afterPreCall2Ver = (await v2.t.run(ctx => ctx.db.get(v2.ids.jobId)))!
      expect(afterPreCall2Ver.checkpoint).toBe('provider_response_received')
      expect(afterPreCall2Ver.verifierRequestDigest).toBeUndefined()

      // Positive control: run Call 2 mark + Call 2 receipt -> Verifier advances cleanly!
      if (treatment) {
        await v2.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_held_out_dispatch',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: v2.ids.jobId,
          leaseToken: v2.leaseToken,
          expectedRevision: v2.runningRevision,
          providerRequestDigest: v2.providerRequestDigest,
          heldOutApplicationRequestDigest: heldOutDigest,
          ...(v2.r2Snapshot !== undefined ? { dispatchRouteSnapshotR2: v2.r2Snapshot } : {}),
        })
        await v2.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'record_held_out_response',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: v2.ids.jobId,
          leaseToken: v2.leaseToken,
          expectedRevision: v2.runningRevision,
          providerResponseId: `heldout-fix2-c2-${tag}`,
          providerResponseModel: v2.r2Route.model.trim(),
          providerRequestDigest: v2.providerRequestDigest,
          heldOutApplicationRequestDigest: heldOutDigest,
        })
      }
      else {
        await v2.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
          dispatchStage: 'held_out_application',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: v2.ids.jobId,
          leaseToken: v2.leaseToken,
          expectedRevision: v2.runningRevision,
          providerRequestDigest: v2.providerRequestDigest,
          heldOutApplicationRequestDigest: heldOutDigest,
          ...(v2.r2Snapshot !== undefined ? { dispatchRouteSnapshotR2: v2.r2Snapshot } : {}),
        })
        await v2.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
          dispatchStage: 'held_out_application',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: v2.ids.jobId,
          leaseToken: v2.leaseToken,
          expectedRevision: v2.runningRevision,
          providerResponseId: `heldout-fix2-c2-${tag}`,
          providerResponseModel: v2.r2Route.model.trim(),
          providerRequestDigest: v2.providerRequestDigest,
          heldOutApplicationRequestDigest: heldOutDigest,
        })
      }
      expect(await v2.markVer({ heldOutApplicationRequestDigest: heldOutDigest })).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
      expect((await v2.t.run(ctx => ctx.db.get(v2.ids.jobId)))?.checkpoint).toBe('verifier_dispatch_started')
    }

    // Part B (v1 single-call contract): reject at provider_dispatch_started; accept cleanly after Call 1 receipt (provider_response_received)!
    {
      const tag = `fix2-v1-${treatment ? 't' : 'o'}-${routingEnabled ? 'r' : 'u'}`
      const v1 = await startLeaseAndCall1(CONTRACT_V1, tag)

      // Variant: at provider_dispatch_started (no Call 1 receipt) -> MUST reject!
      await expect(v1.markVer()).rejects.toThrow('Session-content lease unavailable')
      expect((await v1.t.run(ctx => ctx.db.get(v1.ids.jobId)))?.checkpoint).toBe('provider_dispatch_started')
      expect((await v1.t.run(ctx => ctx.db.get(v1.ids.jobId)))?.verifierRequestDigest).toBeUndefined()

      // Control: after Call 1 receipt -> Verifier advances cleanly!
      await v1.recordCall1()
      expect(await v1.markVer()).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
      expect((await v1.t.run(ctx => ctx.db.get(v1.ids.jobId)))?.checkpoint).toBe('verifier_dispatch_started')
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #869 R1a+R1b Fix #3: in-flight Call 2 and Verifier replays during provider suspension preserve checkpoint/lease for expiry reconciliation while fresh pre-dispatch refusals still settle not_required (treatment=$treatment)', async ({ treatment }) => {
    const setupToCheckpoint = async (target: 'provider_response_received' | 'held_out_dispatch_started' | 'held_out_response_received' | 'verifier_dispatch_started', tag: string) => {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({
        rubric: CONTRACT_V2,
        tag,
        treatment,
        routingEnabled: false,
      })
      let leaseToken: string
      let runningRevision: number
      let briefPayloadDigest: string
      let r2ModelHint: string | null
      if (treatment) {
        const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'lease', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected lease')
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'begin', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
        })
        if (begun.kind !== 'running') throw new Error('Expected running')
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
        })
        if (!genInput || genInput.kind !== 'provider' || !genInput.phaseDJson) throw new Error('Expected treatment phaseD')
        const parsed = JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string, briefDigest?: string }
        briefPayloadDigest = parsed.briefPayloadDigest ?? parsed.briefDigest ?? sha256LearnDigest(`brief-${tag}`)
        r2ModelHint = genInput.model
      }
      else {
        const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected lease')
        leaseToken = lease.leaseToken
        const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
        })
        if (begun.status !== 'running') throw new Error('Expected running')
        runningRevision = begun.revision
        const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
        })
        if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected ordinary phaseD')
        briefPayloadDigest = genInput.phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`)
        r2ModelHint = genInput.model
      }
      const r2Model = (r2ModelHint ?? 'openrouter/anthropic/claude-d11-gen').trim()
      const providerRequestDigest = sha256LearnDigest(`fix3-c1-${tag}`)
      const heldOutApplicationRequestDigest = sha256LearnDigest(`fix3-c2-${tag}`)
      const candidateDigest = sha256LearnDigest(`fix3-cand-${tag}`)
      const verifierRequestDigest = sha256LearnDigest(`fix3-ver-${tag}`)
      const call2Args = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerRequestDigest,
        heldOutApplicationRequestDigest,
      }
      const verifierArgs = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerRequestDigest,
        heldOutApplicationRequestDigest,
        candidateDigest,
        verifierRequestDigest,
        verifierModel: 'openrouter/anthropic/claude-d11-ver',
        dispatchProtocolVersion: 2 as const,
      }
      const call1 = async () => treatment
        ? await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'mark_dispatch',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerRequestDigest,
            briefPayloadDigest,
            providerRequestBytes: 512,
            dispatchProtocolVersion: 2,
          })
        : await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerRequestDigest,
            briefPayloadDigest,
            providerRequestBytes: 512,
            dispatchProtocolVersion: 2,
          })
      const call2 = async () => treatment
        ? await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, { action: 'mark_held_out_dispatch', ...call2Args })
        : await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, { dispatchStage: 'held_out_application', ...call2Args })
      const verifier = async () => treatment
        ? await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, { action: 'mark_verifier_dispatch', ...verifierArgs })
        : await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, verifierArgs)

      await call1()
      if (treatment) {
        await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'record_response',
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerResponseId: `gen-fix3-c1-${tag}`,
          providerResponseModel: r2Model,
          providerRequestDigest,
        })
      }
      else {
        await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: ids.jobId,
          leaseToken,
          expectedRevision: runningRevision,
          providerResponseId: `gen-fix3-c1-${tag}`,
          providerResponseModel: r2Model,
          providerRequestDigest,
        })
      }
      if (target !== 'provider_response_received') {
        await call2()
      }
      if (target === 'held_out_response_received' || target === 'verifier_dispatch_started') {
        if (treatment) {
          await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'record_held_out_response',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerResponseId: `heldout-fix3-c2-${tag}`,
            providerResponseModel: r2Model,
            providerRequestDigest,
            heldOutApplicationRequestDigest,
          })
        }
        else {
          await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
            dispatchStage: 'held_out_application',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: ids.jobId,
            leaseToken,
            expectedRevision: runningRevision,
            providerResponseId: `heldout-fix3-c2-${tag}`,
            providerResponseModel: r2Model,
            providerRequestDigest,
            heldOutApplicationRequestDigest,
          })
        }
      }
      if (target === 'verifier_dispatch_started') {
        await verifier()
      }
      const expireAndRecover = async () => {
        await t.run(ctx => ctx.db.patch(ids.jobId, { leaseExpiresAt: Date.now() - 1_000 }))
        if (treatment) {
          await t.mutation(internal.learnV2Teaching.recoverTreatmentSessionContentJob, {
            userId: OWNER.tokenIdentifier,
            jobId: ids.jobId,
          })
        }
        else {
          await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
        }
      }
      return { t, ids, leaseToken, heldOutApplicationRequestDigest, verifierRequestDigest, call2, verifier, expireAndRecover }
    }

    // 1. Call 2 in-flight replay while suspended (variant) preserves exact job/checkpoint/lease -> expiry records reconciliation_required + heldOutApplicationRequestDigest
    {
      const c2Replay = await setupToCheckpoint('held_out_dispatch_started', `fix3-c2-replay-${treatment ? 't' : 'o'}`)
      const beforeReplay = (await c2Replay.t.run(ctx => ctx.db.get(c2Replay.ids.jobId)))!
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
      expect(await c2Replay.call2()).toEqual(treatment
        ? { kind: 'blocked', reason: 'provider_unavailable' }
        : { status: 'blocked', reason: 'provider_unavailable' })
      const preserved = (await c2Replay.t.run(ctx => ctx.db.get(c2Replay.ids.jobId)))!
      expect(preserved).toEqual(beforeReplay)
      expect(preserved.status).toBe('running')
      expect(preserved.checkpoint).toBe('held_out_dispatch_started')
      expect(preserved.leaseToken).toBe(c2Replay.leaseToken)
      expect(preserved.heldOutApplicationRequestDigest).toBe(c2Replay.heldOutApplicationRequestDigest)
      expect(preserved.terminalReason).toBeUndefined()

      await c2Replay.expireAndRecover()
      const recovered = (await c2Replay.t.run(ctx => ctx.db.get(c2Replay.ids.jobId)))!
      expect(recovered.status).toBe('blocked')
      expect(recovered.terminalReason).toBe('reconciliation_required')
      expect(recovered.reconciliationState).toBe('required')
      expect(recovered.reconciliationRequestDigest).toBe(c2Replay.heldOutApplicationRequestDigest)
    }

    // Control: fresh pre-Call-2 refusal while suspended still settles blocked + not_required cleanly
    {
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const c2Fresh = await setupToCheckpoint('provider_response_received', `fix3-c2-fresh-${treatment ? 't' : 'o'}`)
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
      expect(await c2Fresh.call2()).toEqual(treatment
        ? { kind: 'blocked', reason: 'provider_unavailable' }
        : { status: 'blocked', reason: 'provider_unavailable' })
      const settled = (await c2Fresh.t.run(ctx => ctx.db.get(c2Fresh.ids.jobId)))!
      expect(settled.status).toBe('blocked')
      expect(settled.terminalReason).toBe('provider_unavailable')
      expect(settled.reconciliationState).toBe('not_required')
      expect(settled.checkpoint).toBeUndefined()
      expect(settled.leaseToken).toBeUndefined()
    }

    // 2. Verifier in-flight replay while suspended (variant) preserves exact job/checkpoint/lease -> expiry records reconciliation_required + verifierRequestDigest
    {
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const verReplay = await setupToCheckpoint('verifier_dispatch_started', `fix3-ver-replay-${treatment ? 't' : 'o'}`)
      const beforeReplay = (await verReplay.t.run(ctx => ctx.db.get(verReplay.ids.jobId)))!
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
      expect(await verReplay.verifier()).toEqual(treatment
        ? { kind: 'blocked', reason: 'provider_unavailable' }
        : { status: 'blocked', reason: 'provider_unavailable' })
      const preserved = (await verReplay.t.run(ctx => ctx.db.get(verReplay.ids.jobId)))!
      expect(preserved).toEqual(beforeReplay)
      expect(preserved.status).toBe('running')
      expect(preserved.checkpoint).toBe('verifier_dispatch_started')
      expect(preserved.leaseToken).toBe(verReplay.leaseToken)
      expect(preserved.verifierRequestDigest).toBe(verReplay.verifierRequestDigest)
      expect(preserved.terminalReason).toBeUndefined()

      await verReplay.expireAndRecover()
      const recovered = (await verReplay.t.run(ctx => ctx.db.get(verReplay.ids.jobId)))!
      expect(recovered.status).toBe('blocked')
      expect(recovered.terminalReason).toBe('reconciliation_required')
      expect(recovered.reconciliationState).toBe('required')
      expect(recovered.reconciliationRequestDigest).toBe(verReplay.verifierRequestDigest)
    }

    // Control: fresh pre-Verifier refusal while suspended still settles blocked + not_required cleanly
    {
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const verFresh = await setupToCheckpoint('held_out_response_received', `fix3-ver-fresh-${treatment ? 't' : 'o'}`)
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
      expect(await verFresh.verifier()).toEqual(treatment
        ? { kind: 'blocked', reason: 'provider_unavailable' }
        : { status: 'blocked', reason: 'provider_unavailable' })
      const settled = (await verFresh.t.run(ctx => ctx.db.get(verFresh.ids.jobId)))!
      expect(settled.status).toBe('blocked')
      expect(settled.terminalReason).toBe('provider_unavailable')
      expect(settled.reconciliationState).toBe('not_required')
      expect(settled.checkpoint).toBeUndefined()
      expect(settled.leaseToken).toBeUndefined()
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #869 R1a Fix #4: Today and versioned treatment session recovery align canRetryGeneration with retry mutation across eligible, suspended, ambiguity, withdrawal, and exhausted-lease states while preserving ordinary Today separation (treatment=$treatment)', async ({ treatment }) => {
    const execAction = treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration

    const invokePublicRetry = async (
      owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
      sessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
    ): Promise<Id<'learnJobs'>> => {
      if (treatment) {
        const retried = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
          contract,
          studySessionId: sessionId,
          expectedSessionRevision,
          idempotencyKey,
        })
        if (retried.status !== 'ok') throw new Error(`Expected retry ok, got ${JSON.stringify(retried)}`)
        return retried.result.jobId
      }
      const retried = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
        studySessionId: sessionId,
        expectedSessionRevision,
        idempotencyKey,
      })
      return retried.jobId
    }

    const readRecoverySurface = async (
      owner: Awaited<ReturnType<typeof seedPhaseDSessionReadyForGeneration>>['owner'],
      sessionId: Id<'studySessions'>,
    ) => {
      if (treatment) {
        // Ordinary unversioned getToday MUST remain strictly separated (empty) for stamped treatment sessions!
        expect(await owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'empty' })
        // Versioned teaching read with wrong/unauthorized user MUST return unavailable!
        return await owner.query(api.learnV2Teaching.getSessionContent, {
          contract,
          studySessionId: sessionId,
        })
      }
      return await owner.query(api.learnV2Today.getToday, {})
    }

    const seedRefusedSession = async (tag: string) => {
      control.generateCompletionMock.mockReset()
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const seeded = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag, treatment })
      simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await seeded.t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: seeded.ids.jobId,
        expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const session = (await seeded.t.run(ctx => ctx.db.get(seeded.ids.sessionId)))!
      const job = (await seeded.t.run(ctx => ctx.db.get(seeded.ids.jobId)))!
      return { ...seeded, session, job }
    }

    // 1. Control (eligible after provider restore) vs Suspended variant:
    {
      const s = await seedRefusedSession(`fix4-elig-${treatment ? 't' : 'o'}`)
      expect(await readRecoverySurface(s.owner, s.ids.sessionId)).toMatchObject({
        status: 'blocked',
        reason: 'provider_unavailable',
        sessionId: s.ids.sessionId,
        sessionRevision: s.session.revision,
        canRetryGeneration: false,
      })
      if (treatment) {
        const stranger = s.t.withIdentity({ tokenIdentifier: 'https://clerk.example|stranger-fix4', subject: 'stranger-fix4' })
        expect(await stranger.query(api.learnV2Teaching.getSessionContent, {
          contract,
          studySessionId: s.ids.sessionId,
        })).toEqual({ status: 'unavailable' })
      }
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      expect(await readRecoverySurface(s.owner, s.ids.sessionId)).toMatchObject({
        status: 'blocked',
        reason: 'provider_unavailable',
        sessionId: s.ids.sessionId,
        sessionRevision: s.session.revision,
        canRetryGeneration: true,
      })
      const retryJobId = await invokePublicRetry(s.owner, s.ids.sessionId, s.session.revision, `fix4-elig-retry-${treatment ? 't' : 'o'}`)
      expect(retryJobId).toBeTruthy()
    }

    // 2. Ambiguity variant (provider restored, reconciliationState='required') -> canRetryGeneration: false (matches retry rejection!)
    {
      const s = await seedRefusedSession(`fix4-ambig-${treatment ? 't' : 'o'}`)
      await s.t.run(ctx => ctx.db.patch(s.ids.jobId, {
        reconciliationState: 'required',
        reconciliationRequestDigest: s.job.heldOutApplicationRequestDigest,
        terminalReason: 'reconciliation_required',
      }))
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      expect(await readRecoverySurface(s.owner, s.ids.sessionId)).toMatchObject({
        status: 'blocked',
        sessionId: s.ids.sessionId,
        canRetryGeneration: false,
      })
      await expect(
        invokePublicRetry(s.owner, s.ids.sessionId, s.session.revision, `fix4-ambig-retry-${treatment ? 't' : 'o'}`),
      ).rejects.toThrow(/shortcut_forbidden|reconciliation_required/)
    }

    // 3. Withdrawal variant (provider restored, source rights withdrawn) -> canRetryGeneration: false (matches retry rejection!)
    {
      const s = await seedRefusedSession(`fix4-withdraw-${treatment ? 't' : 'o'}`)
      await s.t.run(ctx => ctx.db.patch(s.ids.sourceSnapshotId, {
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
        recordRevision: 2,
      }))
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      expect(await readRecoverySurface(s.owner, s.ids.sessionId)).toMatchObject({
        status: 'blocked',
        sessionId: s.ids.sessionId,
        canRetryGeneration: false,
      })
      await expect(
        invokePublicRetry(s.owner, s.ids.sessionId, s.session.revision, `fix4-withdraw-retry-${treatment ? 't' : 'o'}`),
      ).rejects.toThrow('stale_brief_input')
    }

    // 4. Exhausted-lease variant (provider restored, 2-lease ceiling reached) -> canRetryGeneration: false (matches retry rejection!)
    {
      const tag = `fix4-exhaust-${treatment ? 't' : 'o'}`
      const s = await seedRefusedSession(tag)
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      const retry1 = await invokePublicRetry(s.owner, s.ids.sessionId, s.session.revision, `${tag}-r1`)
      control.generateCompletionMock.mockReset()
      simulateProviders(CONTRACT_V2, `${tag}-r2`, false, undefined, 'surface', {
        onAfterHeldOutCall: () => {
          vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
        },
      })
      expect(await s.t.action(execAction, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: retry1,
        expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      const after2 = (await s.t.run(ctx => ctx.db.get(s.ids.sessionId)))!
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
      expect(await readRecoverySurface(s.owner, s.ids.sessionId)).toMatchObject({
        status: 'blocked',
        sessionId: s.ids.sessionId,
        sessionRevision: after2.revision,
        canRetryGeneration: false,
      })
      await expect(
        invokePublicRetry(s.owner, s.ids.sessionId, after2.revision, `${tag}-r2-over`),
      ).rejects.toThrow('key_cannot_reset_budget')
    }
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #869 R1a Fix #5 (P2): unrouted verifier replay rejects unexpected legacy_passthrough route snapshot while omitted-snapshot control replays cleanly (treatment=$treatment)', async ({ treatment }) => {
    const tag = `fix5-unrouted-${treatment ? 't' : 'o'}`
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      treatment,
      routingEnabled: false,
    })
    let leaseToken: string
    let runningRevision: number
    let briefPayloadDigest: string
    let r2ModelHint: string | null
    if (treatment) {
      const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error('Expected lease')
      leaseToken = lease.leaseToken
      const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
      })
      if (begun.kind !== 'running') throw new Error('Expected running')
      runningRevision = begun.revision
      const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
      })
      if (!genInput || genInput.kind !== 'provider' || !genInput.phaseDJson) throw new Error('Expected treatment phaseD')
      const parsed = JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string, briefDigest?: string }
      briefPayloadDigest = parsed.briefPayloadDigest ?? parsed.briefDigest ?? sha256LearnDigest(`brief-${tag}`)
      r2ModelHint = genInput.model
    }
    else {
      const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error('Expected lease')
      leaseToken = lease.leaseToken
      const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: lease.revision,
      })
      if (begun.status !== 'running') throw new Error('Expected running')
      runningRevision = begun.revision
      const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision,
      })
      if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected ordinary phaseD')
      briefPayloadDigest = genInput.phaseD.briefPayloadDigest ?? sha256LearnDigest(`brief-${tag}`)
      r2ModelHint = genInput.model
    }

    const r2Model = (r2ModelHint ?? 'openrouter/anthropic/claude-d11-gen').trim()
    const verifierModel = 'openrouter/anthropic/claude-d11-ver'
    const providerRequestDigest = sha256LearnDigest(`fix5-c1-${tag}`)
    const heldOutApplicationRequestDigest = sha256LearnDigest(`fix5-c2-${tag}`)
    const candidateDigest = sha256LearnDigest(`fix5-cand-${tag}`)
    const verifierRequestDigest = sha256LearnDigest(`fix5-ver-${tag}`)
    const legacyR4Snapshot = snapshotLearnModelRouteForDispatch(
      resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: verifierModel, enabled: false }),
    )
    expect(legacyR4Snapshot.mode).toBe('legacy_passthrough')

    if (treatment) {
      await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerRequestDigest, briefPayloadDigest, providerRequestBytes: 512, dispatchProtocolVersion: 2,
      })
      await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_response', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerResponseId: `gen-fix5-c1-${tag}`, providerResponseModel: r2Model, providerRequestDigest,
      })
      await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_held_out_dispatch', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerRequestDigest, heldOutApplicationRequestDigest,
      })
      await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_held_out_response', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerResponseId: `heldout-fix5-c2-${tag}`, providerResponseModel: r2Model, providerRequestDigest, heldOutApplicationRequestDigest,
      })
    }
    else {
      await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerRequestDigest, briefPayloadDigest, providerRequestBytes: 512, dispatchProtocolVersion: 2,
      })
      await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerResponseId: `gen-fix5-c1-${tag}`, providerResponseModel: r2Model, providerRequestDigest,
      })
      await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        dispatchStage: 'held_out_application', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerRequestDigest, heldOutApplicationRequestDigest,
      })
      await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        dispatchStage: 'held_out_application', tokenIdentifier: OWNER.tokenIdentifier, jobId: ids.jobId, leaseToken, expectedRevision: runningRevision, providerResponseId: `heldout-fix5-c2-${tag}`, providerResponseModel: r2Model, providerRequestDigest, heldOutApplicationRequestDigest,
      })
    }

    const markVer = async (withLegacySnapshot: boolean) => {
      const payload = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerRequestDigest,
        heldOutApplicationRequestDigest,
        candidateDigest,
        verifierRequestDigest,
        verifierModel,
        dispatchProtocolVersion: 2 as const,
        ...(withLegacySnapshot ? { dispatchRouteSnapshotR4: legacyR4Snapshot } : {}),
      }
      return treatment
        ? await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, { action: 'mark_verifier_dispatch', ...payload })
        : await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, payload)
    }

    // Fresh unrouted verifier dispatch succeeds
    expect(await markVer(false)).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
    // Control: omitted-snapshot exact replay succeeds cleanly
    expect(await markVer(false)).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
    // Variant: supplying unexpected legacy_passthrough route snapshot on unrouted replay MUST reject!
    await expect(markVer(true)).rejects.toThrow('Session-content lease unavailable')
  })

  test('Issue #869 R2 regression: Today matches retry mutation after Phase D admission rollback for pre-freeze lease exhaustion', async () => {
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    const tag = '869-r2-prefreeze-rollback'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      treatment: false,
    })

    // Simulate a legacy-shaped studySession (no Phase D plan fields or activeBriefSnapshotId) whose job ran
    // with stored Phase D commandIntentDigest and exhausted both leases before freezing a brief.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.sessionId, {
        teachingPurpose: undefined,
        followUpReason: undefined,
        workloadTreatment: undefined,
        readinessSnapshotId: undefined,
        activeBriefSnapshotId: undefined,
        scheduledStartAt: BASE_NOW - 60_000,
        scheduledEndAt: BASE_NOW + 3_600_000,
      })
      await ctx.db.patch(ids.jobId, {
        status: 'leased',
        attempts: 2,
        leaseToken: 'expired-prefreeze-lease',
        leaseExpiresAt: Date.now() - 1_000,
        commandIntentDigest: sha256LearnDigest(`intent-${tag}`),
        modelRoutingVersion: 'learn-model-routing.v1',
        briefSnapshotId: undefined,
      })
    })

    await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    const settledSession = (await t.run(ctx => ctx.db.get(ids.sessionId)))!
    expect(settledSession.status).toBe('generation_failed')
    expect(settledSession.auditReasonCode).toBe('attempt_limit_exhausted')
    expect(settledSession.activeBriefSnapshotId).toBeUndefined()

    // Control: with Phase D admission enabled, Today reports canRetryGeneration: false.
    control.phaseDAdmission = true
    const todayEnabled = await owner.query(api.learnV2Today.getToday, {})
    expect(todayEnabled).toMatchObject({
      status: 'blocked',
      sessionId: ids.sessionId,
      reason: 'attempt_limit_exhausted',
      canRetryGeneration: false,
    })

    // Variant: after Phase D admission rolls back, Today STILL reports canRetryGeneration: false,
    // matching retrySessionContentGeneration rejecting with key_cannot_reset_budget.
    control.phaseDAdmission = false
    const todayRolledBack = await owner.query(api.learnV2Today.getToday, {})
    expect(todayRolledBack).toMatchObject({
      status: 'blocked',
      sessionId: ids.sessionId,
      reason: 'attempt_limit_exhausted',
      canRetryGeneration: false,
    })
    await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: settledSession.revision,
      idempotencyKey: `retry-after-rollback-${tag}`,
    })).rejects.toThrow('key_cannot_reset_budget')
  })
})

/**
 * Completes ONLY pre-application formative practice tasks on a started session.
 * Deliberately inserts ZERO learnAssessmentCases and ZERO learnMeasurementValidations
 * so openIndependentApplication and sealPhaseDSubmissionAuthority must rely strictly on
 * the real novelty validation committed by publishInstructionalSessionCases.
 */
async function seedFormativeTasksOnly(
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
    const existingSlots = await ctx.db.query('learnResponseSlots')
      .withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', ids.sessionId))
      .take(16)
    for (const stage of (hasRetrieval ? ['retrieval', 'prediction', 'practice'] : ['prediction', 'practice']) as ReadonlyArray<'retrieval' | 'prediction' | 'practice'>) {
      const promptBlock = blocks.find(b => b.surfaceRole === `${stage}_prompt`)
      if (!promptBlock) continue
      const promptDigest = await privacyDigest(promptBlock.content ?? '')
      const existingSlot = existingSlots.find(s => s.stage === stage && s.contextPins.kind === 'session' && s.contextPins.sessionContentId === contentId)
      let slotId: Id<'learnResponseSlots'>
      if (existingSlot) {
        slotId = existingSlot._id
        await ctx.db.patch(slotId, { status: 'accepted', revision: Math.max(existingSlot.revision, 2) })
      }
      else {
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
        slotId = await ctx.db.insert('learnResponseSlots', {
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
      }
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
      applicationPrompt: appBlock.content!,
    }
  })
}

describe('Issue #850: Atomic instructional novelty proof bound to committed catalogue revision', () => {
  beforeEach(() => {
    control.delivery = false
    control.enrollment = false
  })

  test.each([
    { label: 'v1 ordinary', rubric: CONTRACT_V1, treatment: false },
    { label: 'v2 ordinary', rubric: CONTRACT_V2, treatment: false },
    { label: 'v2 treatment', rubric: CONTRACT_V2, treatment: true },
  ])('registered $label publication binds validation & corpus evidence atomically to committed catalogue revision and opens/seals directly with ZERO synthetic validation', async ({ label, rubric, treatment }) => {
    const tag = `850-direct-${label.replaceAll(' ', '-')}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric,
      tag,
      treatment,
      catalogMeasurementEnabled: true,
    })
    simulateProviders(rubric, tag, false)

    const genResult = await t.action(treatment
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })
    expect(genResult).toMatchObject({ status: 'ready' })

    const published = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!

    const startArgs = {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: published.revision,
      idempotencyKey: `start-${tag}`,
    }
    if (treatment) {
      expect(await owner.mutation(api.learnV2Teaching.startStudySession, { ...startArgs, contract }))
        .toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    }
    else {
      expect(await owner.mutation(api.learnV2SessionContent.startStudySession, startArgs))
        .toMatchObject({ status: 'in_progress' })
    }

    // Complete ONLY formative tasks — ZERO synthetic learnAssessmentCases or learnMeasurementValidations!
    const started = await seedFormativeTasksOnly(t, ids, published._id)

    // Verify committed catalogue revision (1 -> 2) and atomic novelty validation + corpus evidence binding.
    const audit = await t.run(async (ctx) => {
      const catalog = (await ctx.db.get(ids.catalogId))!
      const cases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const fp = await normalizedInstructionalCaseFingerprints(started.applicationPrompt, started.applicationPrompt)
      const appCase = cases.find(row => row.scenarioFingerprint === fp.scenarioFingerprint && row.solutionFingerprint === fp.solutionFingerprint)!
      const validation = (await ctx.db.get(appCase.identityValidationId!))!
      const expectedCorpusDigest = await computeMeasurementCorpusDigest(catalog, cases)
      const expectedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: expectedCorpusDigest })
      const expectedSubjectDigest = await measurementDigest(fp)
      return { catalog, appCase, validation, expectedCorpusDigest, expectedHarnessDigest, expectedSubjectDigest }
    })

    expect(audit.catalog.catalogRevision).toBe(2)
    expect(audit.appCase.usageClass).toBe('instructional')
    expect(audit.validation).toMatchObject({
      reasonCode: 'instructional_holdout_checked',
      decision: 'pass',
      check: 'same_case_novelty',
      comparedCatalogRevision: 2,
      corpusDigest: audit.expectedCorpusDigest,
      harnessArtifactDigest: audit.expectedHarnessDigest,
      subjectDigest: audit.expectedSubjectDigest,
      coverageWatermark: audit.catalog.historyCoverageWatermark,
      validatorVersion: measurementItemAdapters.version,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
    })

    // Registered opening succeeds directly without any replacement validation!
    const openRequest = {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag}`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: started.sessionRevision,
      expectedContentRevision: started.contentRevision,
      teachingEpisodeId: `episode-${tag}`,
      candidateCaseRef: started.candidateCaseRef,
      flow: 'today' as const,
    }
    const opened = await invokeOpenIndependentApplication(owner, openRequest, treatment)
    expect(opened).toMatchObject({ status: 'opened', phase: 'test_open' })
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))

    // Registered seal also validates the committed novelty proof and preserves full mastery eligibility.
    const submissionPayload = {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: `submit-${tag}`,
      response: {
        target: { assessmentOpportunityId: opened.assessmentOpportunityId },
        expectedRevision: opened.revision,
        payload: { kind: 'text' as const, text: 'In an isolated collision with zero net external impulse, final velocity equals total initial momentum divided by combined mass.' },
        confidence: 4,
      },
    }
    let acceptedSubmissionId: Id<'learnResponses'>
    if (treatment) {
      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, { contract, submission: submissionPayload })
      expect(accepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted' } })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
      acceptedSubmissionId = accepted.receipt.submissionId
    }
    else {
      const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: submissionPayload })
      expect(accepted).toMatchObject({ kind: 'accepted' })
      if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
      acceptedSubmissionId = accepted.submissionId
    }
    const sealed = (await t.run(ctx => ctx.db.get(acceptedSubmissionId)))!
    expect(sealed.validitySnapshot).toMatchObject({ status: 'valid', masteryEligible: true })
    expect(sealed.currentEligibility).toBe('eligible')
  })

  test.each([
    'catalog_revision_advanced',
    'watermark_changed',
    'added_instructional_case_without_bump',
    'mutated_instructional_case_without_bump',
    'added_holdout_case_without_bump',
    'tampered_corpus_digest',
    'tampered_harness_digest',
    'tampered_subject_digest',
    'tampered_contract_digest',
  ] as const)('paired negative control (%s): subsequent catalogue/corpus drift or tampered validation binding still fails closed at registered opening', async (mutationKind) => {
    const tag = `850-neg-${mutationKind}`
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      catalogMeasurementEnabled: true,
    })
    simulateProviders(CONTRACT_V2, tag, false)

    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const published = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!

    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: published.revision,
      idempotencyKey: `start-${tag}`,
    })).toMatchObject({ status: 'in_progress' })

    const started = await seedFormativeTasksOnly(t, ids, published._id)

    await t.run(async (ctx) => {
      const cases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const fp = await normalizedInstructionalCaseFingerprints(started.applicationPrompt, started.applicationPrompt)
      const appCase = cases.find(row => row.scenarioFingerprint === fp.scenarioFingerprint && row.solutionFingerprint === fp.solutionFingerprint)!
      const otherCase = cases.find(row => row._id !== appCase._id)!
      const validationId = appCase.identityValidationId!
      const now = Date.now()

      if (mutationKind === 'catalog_revision_advanced') {
        await ctx.db.patch(ids.catalogId, { catalogRevision: 3 })
      }
      else if (mutationKind === 'watermark_changed') {
        await ctx.db.patch(ids.catalogId, { historyCoverageWatermark: `wm-${tag}-advanced` })
      }
      else if (mutationKind === 'added_instructional_case_without_bump') {
        const extraFp = await normalizedInstructionalCaseFingerprints('Unrelated added instructional case prompt.', 'Unrelated added instructional case prompt.')
        const extraCaseId = await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          caseKey: `extra:${tag}`,
          ...extraFp,
          identityPolicyVersion: 'learn-v2.case-identity.v1',
          usageClass: 'unknown',
        })
        await ctx.db.patch(extraCaseId, { usageClass: 'instructional', identityValidationId: validationId })
      }
      else if (mutationKind === 'mutated_instructional_case_without_bump') {
        const mutatedFp = await normalizedInstructionalCaseFingerprints('Mutated sibling instructional case.', 'Mutated sibling instructional case.')
        await ctx.db.patch(otherCase._id, { scenarioFingerprint: mutatedFp.scenarioFingerprint })
      }
      else if (mutationKind === 'added_holdout_case_without_bump') {
        const holdoutFp = await normalizedInstructionalCaseFingerprints('New holdout measurement check prompt.', 'New holdout measurement check solution.')
        await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          caseKey: `holdout:${tag}`,
          ...holdoutFp,
          identityPolicyVersion: 'learn-v2.case-identity.v1',
          usageClass: 'measurement_reserved',
          identityValidationId: validationId,
          reservedAt: now,
        })
      }
      else if (mutationKind === 'tampered_corpus_digest') {
        await ctx.db.patch(validationId, { corpusDigest: `sha256:${'f'.repeat(64)}` })
      }
      else if (mutationKind === 'tampered_harness_digest') {
        await ctx.db.patch(validationId, { harnessArtifactDigest: `sha256:${'e'.repeat(64)}` })
      }
      else if (mutationKind === 'tampered_subject_digest') {
        await ctx.db.patch(validationId, { subjectDigest: `sha256:${'d'.repeat(64)}` })
      }
      else if (mutationKind === 'tampered_contract_digest') {
        await ctx.db.patch(validationId, { assessmentContractDigest: `sha256:${'c'.repeat(64)}` })
      }
    })

    const expectedReason = mutationKind === 'tampered_subject_digest' || mutationKind === 'tampered_contract_digest'
      ? 'case_novelty_validation_mismatch'
      : 'case_novelty_validation_stale'
    const res = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag}`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: started.sessionRevision,
      expectedContentRevision: started.contentRevision,
      teachingEpisodeId: `episode-${tag}`,
      candidateCaseRef: started.candidateCaseRef,
      flow: 'today',
    })
    expect(res).toMatchObject({
      status: 'blocked',
      code: 'novelty_uncertain',
      reasonCodes: [expectedReason],
    })
  })

  test('post-open pre-seal corpus drift excludes sealed submission from mastery (#453 freshness at seal boundary)', async () => {
    const tag = '850-post-open-seal-drift'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      catalogMeasurementEnabled: true,
    })
    simulateProviders(CONTRACT_V2, tag, false)

    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    const published = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!

    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: published.revision,
      idempotencyKey: `start-${tag}`,
    })).toMatchObject({ status: 'in_progress' })

    const started = await seedFormativeTasksOnly(t, ids, published._id)
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag}`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: started.sessionRevision,
      expectedContentRevision: started.contentRevision,
      teachingEpisodeId: `episode-${tag}`,
      candidateCaseRef: started.candidateCaseRef,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))

    // Mutate corpus AFTER open and BEFORE seal (without bumping catalogRevision).
    await t.run(async (ctx) => {
      const extraFp = await normalizedInstructionalCaseFingerprints('Post-open corpus injection case.', 'Post-open corpus injection case.')
      await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: Date.now(),
        caseKey: `post-open:${tag}`,
        ...extraFp,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
    })

    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `submit-${tag}`,
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Isolated system momentum conservation response.' },
          confidence: 4,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    const sealed = (await t.run(ctx => ctx.db.get(accepted.submissionId)))!
    expect(sealed.validitySnapshot).toMatchObject({ status: 'excluded', masteryEligible: false })
  })

  test('holdout overlap blocks registered v2 publication with ZERO partial cases, validations, or catalogue revision advance', async () => {
    const tag = '850-holdout-atomic-reject'
    const { t, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      catalogMeasurementEnabled: true,
    })

    // Seed a measurement_reserved holdout case matching the held-out application prompt that Call 2 will generate.
    const expectedApp = makeHeldOutApplicationCandidate({
      primaryObjectiveAlias: 'obj-1',
      primarySourceAlias: 'src-1',
      purpose: 'first_lesson',
      tag,
    })
    const holdoutPrompt = expectedApp.surface.canonicalText
    // Inject the holdout reservation AFTER verifier completes so publishInstructionalSessionCases
    // at atomic commit time MUST reject it with zero partial cases, validations, or catalog bump.
    let holdoutIds: { caseId: Id<'learnAssessmentCases'>, valId: Id<'learnMeasurementValidations'> } | null = null
    simulateProviders(CONTRACT_V2, tag, false, undefined, 'surface', {
      onAfterVerifierCall: async () => {
        holdoutIds = await t.run(async (ctx) => {
          const now = Date.now()
          const fp = await normalizedInstructionalCaseFingerprints(holdoutPrompt, holdoutPrompt)
          const caseId = await ctx.db.insert('learnAssessmentCases', {
            userId: OWNER.tokenIdentifier,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            createdAt: now,
            caseKey: `holdout-reserved:${tag}`,
            ...fp,
            identityPolicyVersion: 'learn-v2.case-identity.v1',
            usageClass: 'unknown',
            reservedAt: now,
          })
          const valId = await ctx.db.insert('learnMeasurementValidations', {
            userId: OWNER.tokenIdentifier,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            createdAt: now,
            learningVoidId: ids.voidId,
            blueprintRevisionId: ids.blueprintRevisionId,
            objectiveId: ids.objectiveId,
            blueprintRecordRevision: 1,
            assessmentContractVersion: CONTRACT_V2.version,
            assessmentContractDigest: await privacyDigest(CONTRACT_V2),
            depth: 'working',
            subject: { kind: 'case', caseId },
            subjectRevision: 1,
            subjectDigest: await measurementDigest(fp),
            check: 'same_case_novelty',
            decision: 'pass',
            reasonCode: 'validated_inventory',
            validatorVersion: measurementItemAdapters.version,
            validatorModel: null,
            promptVersion: MEASUREMENT_PUBLICATION_VERSION,
            harnessArtifactDigest: `sha256:${'1'.repeat(64)}`,
            comparedCatalogRevision: 1,
            corpusDigest: `sha256:${'2'.repeat(64)}`,
            coverageWatermark: `wm-${tag}`,
            evidenceStatus: 'available',
          })
          await ctx.db.patch(caseId, { usageClass: 'measurement_reserved', identityValidationId: valId })
          return { caseId, valId }
        })
      },
    })
    const genResult = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })
    expect(genResult).toMatchObject({ status: 'generation_failed' })
    expect(holdoutIds).not.toBeNull()

    const after = await t.run(async ctx => ({
      catalog: (await ctx.db.get(ids.catalogId))!,
      session: (await ctx.db.get(ids.sessionId))!,
      job: (await ctx.db.get(ids.jobId))!,
      contents: await ctx.db.query('sessionContent').take(4),
      cases: await ctx.db.query('learnAssessmentCases').take(32),
      validations: await ctx.db.query('learnMeasurementValidations').take(32),
    }))
    expect(after.catalog.catalogRevision).toBe(1)
    expect(after.session.status).toBe('generation_failed')
    expect(after.job.terminalReason).toBe('candidate_invalid')
    expect(after.contents).toEqual([])
    expect(after.cases.map(row => row._id)).toEqual([holdoutIds!.caseId])
    expect(after.validations.map(row => row._id)).toEqual([holdoutIds!.valId])
  })

  test('subsequent registered session publication invalidates prior session opening while opening its own fresh application, and never re-blesses a reused instructional prompt', async () => {
    const tag1 = '850-multi-s1'
    const tag2 = '850-multi-s2'
    const tag3 = '850-multi-s3'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag: tag1,
      catalogMeasurementEnabled: true,
    })

    // 1. Publish Session 1 (catalog 1 -> 2).
    simulateProviders(CONTRACT_V2, tag1, false)
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const content1 = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId)).unique()))!
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: content1.revision,
      idempotencyKey: `start-${tag1}`,
    })).toMatchObject({ status: 'in_progress' })
    const started1 = await seedFormativeTasksOnly(t, ids, content1._id)

    // 2. Publish Session 2 with distinct prompts (catalog 2 -> 3).
    const s2 = await t.run(async (ctx) => {
      const now = Date.now()
      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: ids.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 3_600_000,
        scheduledEndAt: now + 5_400_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
      })
      const jobId = await seedGenerationJob(ctx, { ...ids, sessionId }, tag2, { routingEnabled: true })
      return { sessionId, jobId }
    })
    simulateProviders(CONTRACT_V2, tag2, false)
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: s2.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const content2 = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', s2.sessionId)).unique()))!
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: s2.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: content2.revision,
      idempotencyKey: `start-${tag2}`,
    })).toMatchObject({ status: 'in_progress' })
    const started2 = await seedFormativeTasksOnly(t, { ...ids, sessionId: s2.sessionId }, content2._id)

    expect((await t.run(ctx => ctx.db.get(ids.catalogId)))!.catalogRevision).toBe(3)

    // Session 1's opening MUST now fail closed with case_novelty_validation_stale (rev 2 !== rev 3)!
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag1}-stale`,
      studySessionId: ids.sessionId,
      expectedSessionRevision: started1.sessionRevision,
      expectedContentRevision: started1.contentRevision,
      teachingEpisodeId: `episode-${tag1}`,
      candidateCaseRef: started1.candidateCaseRef,
      flow: 'today',
    })).toMatchObject({
      status: 'blocked',
      code: 'novelty_uncertain',
      reasonCodes: ['case_novelty_validation_stale'],
    })

    // Session 2's fresh independent application opens directly at committed revision 3!
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag2}-fresh`,
      studySessionId: s2.sessionId,
      expectedSessionRevision: started2.sessionRevision,
      expectedContentRevision: started2.contentRevision,
      teachingEpisodeId: `episode-${tag2}`,
      candidateCaseRef: started2.candidateCaseRef,
      flow: 'today',
    })).toMatchObject({ status: 'opened', phase: 'test_open' })

    // 3. Session 3 reuses Session 1's already-published instructional application prompt (catalog 3 -> 4).
    //    publishInstructionalSessionCases MUST NOT re-bless the already-instructional case to rev 4!
    const s3 = await t.run(async (ctx) => {
      const now = Date.now()
      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ids.planRevisionId,
        primaryObjectiveId: ids.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 7_200_000,
        scheduledEndAt: now + 9_000_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
      })
      const jobId = await seedGenerationJob(ctx, { ...ids, sessionId }, tag3, { routingEnabled: true })
      return { sessionId, jobId }
    })
    simulateProviders(CONTRACT_V2, tag3, false, undefined, 'surface', {
      mutateHeldOutApplication: (appCandidate) => {
        appCandidate.surface.canonicalText = started1.applicationPrompt
        appCandidate.surface.body = makeMarkdownBody(started1.applicationPrompt, [0])
      },
    })
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: s3.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const content3 = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', s3.sessionId)).unique()))!
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: s3.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: content3.revision,
      idempotencyKey: `start-${tag3}`,
    })).toMatchObject({ status: 'in_progress' })
    const started3 = await seedFormativeTasksOnly(t, { ...ids, sessionId: s3.sessionId }, content3._id)

    expect((await t.run(ctx => ctx.db.get(ids.catalogId)))!.catalogRevision).toBe(4)
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${tag3}-reused`,
      studySessionId: s3.sessionId,
      expectedSessionRevision: started3.sessionRevision,
      expectedContentRevision: started3.contentRevision,
      teachingEpisodeId: `episode-${tag3}`,
      candidateCaseRef: started3.candidateCaseRef,
      flow: 'today',
    })).toMatchObject({
      status: 'blocked',
      code: 'novelty_uncertain',
      reasonCodes: ['case_novelty_validation_stale'],
    })
  })

  test.each([
    'reasonCode_only',
    'reasonCode_with_subject_drift',
    'reasonCode_with_corpus_drift',
  ] as const)('R1a #1 regression (%s): mutating stored reasonCode to validated_inventory fails closed at BOTH openIndependentApplication and acceptMasterySubmission', async (mutationKind) => {
    const mutateInstructionalValidation = async (
      t: TestConvex<typeof schema>,
      applicationPrompt: string,
      tag: string,
    ) => {
      await t.run(async (ctx) => {
        const cases = await ctx.db.query('learnAssessmentCases')
          .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
          .take(64)
        const fp = await normalizedInstructionalCaseFingerprints(applicationPrompt, applicationPrompt)
        const appCase = cases.find(row => row.scenarioFingerprint === fp.scenarioFingerprint && row.solutionFingerprint === fp.solutionFingerprint)!
        const validationId = appCase.identityValidationId!
        if (mutationKind === 'reasonCode_only') {
          await ctx.db.patch(validationId, { reasonCode: 'validated_inventory' })
        }
        else if (mutationKind === 'reasonCode_with_subject_drift') {
          await ctx.db.patch(validationId, {
            reasonCode: 'validated_inventory',
            subjectDigest: `sha256:${'d'.repeat(64)}`,
          })
        }
        else {
          await ctx.db.patch(validationId, { reasonCode: 'validated_inventory' })
          const driftFp = await normalizedInstructionalCaseFingerprints(`Drifted corpus case ${tag}.`, `Drifted corpus case ${tag}.`)
          await ctx.db.insert('learnAssessmentCases', {
            userId: OWNER.tokenIdentifier,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            createdAt: Date.now(),
            caseKey: `drift:${tag}`,
            ...driftFp,
            identityPolicyVersion: 'learn-v2.case-identity.v1',
            usageClass: 'unknown',
          })
        }
      })
    }

    // 1. Open boundary: mutating reasonCode to 'validated_inventory' MUST fail closed at openIndependentApplication.
    const openTag = `850-r1a1-open-${mutationKind}`
    const openSetup = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag: openTag,
      catalogMeasurementEnabled: true,
    })
    simulateProviders(CONTRACT_V2, openTag, false)
    expect(await openSetup.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: openSetup.ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const openContent = (await openSetup.t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', openSetup.ids.sessionId)).unique()))!
    expect(await openSetup.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: openSetup.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: openContent.revision,
      idempotencyKey: `start-${openTag}`,
    })).toMatchObject({ status: 'in_progress' })
    const openStarted = await seedFormativeTasksOnly(openSetup.t, openSetup.ids, openContent._id)
    await mutateInstructionalValidation(openSetup.t, openStarted.applicationPrompt, openTag)
    expect(await openSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${openTag}`,
      studySessionId: openSetup.ids.sessionId,
      expectedSessionRevision: openStarted.sessionRevision,
      expectedContentRevision: openStarted.contentRevision,
      teachingEpisodeId: `episode-${openTag}`,
      candidateCaseRef: openStarted.candidateCaseRef,
      flow: 'today',
    })).toMatchObject({
      status: 'blocked',
      code: 'novelty_uncertain',
      reasonCodes: ['case_novelty_validation_mismatch'],
    })

    // 2. Seal boundary: mutating reasonCode to 'validated_inventory' AFTER open and BEFORE seal MUST exclude submission from mastery.
    const sealTag = `850-r1a1-seal-${mutationKind}`
    const sealSetup = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag: sealTag,
      catalogMeasurementEnabled: true,
    })
    simulateProviders(CONTRACT_V2, sealTag, false)
    expect(await sealSetup.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sealSetup.ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const sealContent = (await sealSetup.t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', sealSetup.ids.sessionId)).unique()))!
    expect(await sealSetup.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: sealSetup.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: sealContent.revision,
      idempotencyKey: `start-${sealTag}`,
    })).toMatchObject({ status: 'in_progress' })
    const sealStarted = await seedFormativeTasksOnly(sealSetup.t, sealSetup.ids, sealContent._id)
    const opened = await sealSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: `open-${sealTag}`,
      studySessionId: sealSetup.ids.sessionId,
      expectedSessionRevision: sealStarted.sessionRevision,
      expectedContentRevision: sealStarted.contentRevision,
      teachingEpisodeId: `episode-${sealTag}`,
      candidateCaseRef: sealStarted.candidateCaseRef,
      flow: 'today',
    })
    expect(opened).toMatchObject({ status: 'opened', phase: 'test_open' })
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))

    await mutateInstructionalValidation(sealSetup.t, sealStarted.applicationPrompt, sealTag)

    const accepted = await sealSetup.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `submit-${sealTag}`,
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Isolated system momentum conservation response.' },
          confidence: 4,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    expect(accepted).toMatchObject({ kind: 'accepted' })
    const sealed = (await sealSetup.t.run(ctx => ctx.db.get(accepted.submissionId)))!
    expect(sealed.validitySnapshot).toMatchObject({ status: 'excluded', masteryEligible: false })
    expect(sealed.currentEligibility).toBe('excluded')
  })

  test('R1a #1 positive control: non-instructional measurement opportunity with validated_inventory proof remains unaffected at seal', async () => {
    const tag = '850-r1a1-measurement-control'
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({
      rubric: CONTRACT_V2,
      tag,
      catalogMeasurementEnabled: true,
    })

    // Construct a non-instructional measurement_cold opportunity backed by a reserved case with a
    // measurement-family validation (reasonCode='validated_inventory' and manifest-level subjectDigest).
    const measurementOppId = await t.run(async (ctx) => {
      const now = Date.now()
      const catalog = (await ctx.db.get(ids.catalogId))!
      const contractDigest = await privacyDigest(CONTRACT_V2)
      const sealedScorer = await sealOpenWeightR5ScorerConfiguration()
      if (!sealedScorer) throw new Error('Expected sealed R5 scorer')
      const scoringBinding = sealedScorer.binding
      const familyDigest = await measurementDigest({ manifest: tag })
      const fp = await normalizedInstructionalCaseFingerprints(`Measurement check prompt ${tag}.`, `Measurement check solution ${tag}.`)
      const reservedCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        caseKey: `measurement:${tag}`,
        ...fp,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
        reservedAt: now,
      })
      const familyId = await ctx.db.insert('learnMeasurementFamilies', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyKey: `fam:${tag}`,
        revision: 1,
        recordRevision: 1,
        equivalenceVersion: 'equiv.v1',
        equivalenceDescriptor: {
          operation: 'momentum_conservation',
          contentCoverage: 'isolated_collision',
          transferDemand: 'near',
          responseModality: 'text',
          scoreScale: 'percent_0_100',
          criteriaDigest: `sha256:${'3'.repeat(64)}`,
          thresholdVersion: 'threshold.v1',
          rationale: 'Positive control measurement family.',
          difficultyPrior: 'medium',
        },
        coreFormCount: 2,
        totalFormCount: 2,
        validationArtifactDigest: `sha256:${'4'.repeat(64)}`,
        status: 'quarantined',
        reasonCode: 'validated_inventory',
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyId,
        familyRevision: 1,
        itemKey: `fam:${tag}:A`,
        revision: 1,
        formLabel: 'A',
        reserve: false,
        caseId: reservedCaseId,
        prompt: `Measurement check prompt ${tag}.`,
        promptDigest: `sha256:${'5'.repeat(64)}`,
        responseSpec: { kind: 'bounded_rubric', version: 'learn-v2.response-spec.v1', maxCodeUnits: 12000 },
        scoringSpecRevision: 1,
        scoringSpecDigest: `sha256:${'6'.repeat(64)}`,
        generatorVersion: 'measurement-gen.v1',
        generationJobId: ids.jobId,
        inputDigest: `sha256:${'7'.repeat(64)}`,
        catalogRevision: catalog.catalogRevision,
        supportManifestDigest: `sha256:${'8'.repeat(64)}`,
        status: 'candidate',
      })
      const specId = await ctx.db.insert('learnMeasurementScoringSpecs', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        revision: 1,
        digest: `sha256:${'6'.repeat(64)}`,
        payload: { kind: 'bounded_rubric', keyInsufficientReason: 'Open-ended derivation requires rubric scoring.', criteria: CONTRACT_V2.criteria },
        referenceSolution: `Measurement check solution ${tag}.`,
        derivation: 'Step-by-step derivation.',
        scoringBinding,
      })
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        subject: { kind: 'case', caseId: reservedCaseId },
        subjectRevision: 1,
        subjectDigest: familyDigest,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'validated_inventory',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest: `sha256:${'9'.repeat(64)}`,
        comparedCatalogRevision: catalog.catalogRevision,
        corpusDigest: `sha256:${'a'.repeat(64)}`,
        coverageWatermark: catalog.historyCoverageWatermark,
      })
      const publicationValidationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        subject: { kind: 'item', itemId },
        subjectRevision: 1,
        subjectDigest: familyDigest,
        check: 'publication',
        decision: 'pass',
        reasonCode: 'validated_inventory',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest: `sha256:${'9'.repeat(64)}`,
        comparedCatalogRevision: catalog.catalogRevision,
        corpusDigest: `sha256:${'a'.repeat(64)}`,
        coverageWatermark: catalog.historyCoverageWatermark,
      })
      await ctx.db.patch(familyId, { status: 'provisional_equivalent', validationId })
      await ctx.db.patch(reservedCaseId, { usageClass: 'measurement_reserved', identityValidationId: validationId })
      await ctx.db.patch(itemId, { status: 'published', scoringSpecId: specId, publicationValidationId })
      const fpB = await normalizedInstructionalCaseFingerprints(`Measurement check B prompt ${tag}.`, `Measurement check B solution ${tag}.`)
      const reservedCaseBId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        caseKey: `measurement:${tag}:B`,
        ...fpB,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
        reservedAt: now,
      })
      const itemBId = await ctx.db.insert('learnMeasurementItems', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyId,
        familyRevision: 1,
        itemKey: `fam:${tag}:B`,
        revision: 1,
        formLabel: 'B',
        reserve: false,
        caseId: reservedCaseBId,
        prompt: `Measurement check B prompt ${tag}.`,
        promptDigest: `sha256:${'e'.repeat(64)}`,
        responseSpec: { kind: 'bounded_rubric', version: 'learn-v2.response-spec.v1', maxCodeUnits: 12000 },
        scoringSpecRevision: 1,
        scoringSpecDigest: `sha256:${'6'.repeat(64)}`,
        generatorVersion: 'measurement-gen.v1',
        generationJobId: ids.jobId,
        inputDigest: `sha256:${'7'.repeat(64)}`,
        catalogRevision: catalog.catalogRevision,
        supportManifestDigest: `sha256:${'8'.repeat(64)}`,
        status: 'candidate',
      })
      const coldItemPins = {
        itemId,
        itemRevision: 1,
        promptDigest: `sha256:${'5'.repeat(64)}`,
        caseId: reservedCaseId,
        familyId,
        familyRevision: 1,
        formLabel: 'A' as const,
        equivalenceVersion: 'equiv.v1',
        noveltyPolicyVersion: MEASUREMENT_NOVELTY_VERSION,
        scoringSpecId: specId,
        scoringSpecRevision: 1,
        scoringSpecDigest: `sha256:${'6'.repeat(64)}`,
        supportManifestDigest: `sha256:${'8'.repeat(64)}`,
        publicationValidationId,
      }
      const delayedItemPins = {
        ...coldItemPins,
        itemId: itemBId,
        caseId: reservedCaseBId,
        formLabel: 'B' as const,
        promptDigest: `sha256:${'e'.repeat(64)}`,
      }
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: `assign:${tag}`,
        epoch: catalog.instrumentationEpoch,
        baselineSha: 'a'.repeat(40),
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'cohort.v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: catalog.historyBasisVersion,
        instrumentationEpoch: catalog.instrumentationEpoch,
        exclusionReasons: [],
        familyId,
        familyRevision: 1,
        status: 'admitted',
        protocolStatus: 'frozen',
        responseKind: 'bounded_rubric',
        allocation: {
          kind: 'two_case',
          horizonDays: 7,
          cold: coldItemPins,
          delayed: delayedItemPins,
        },
        randomizationSeed: `seed:${tag}`,
        allocationVersion: 'learn-v2.allocation.v1',
        sequenceIndex: 0,
        protocolVersion: 'learn-v2.protocol.v1',
        schedulingPolicyVersion: 'learn-v2.scheduling.v1',
        enrollmentAt: now - 1_000,
        enrollmentTimezone: 'UTC',
        anchorKind: 'enrollment',
        anchorEventId: null,
        anchorAt: null,
        windowPolicyDigest: `sha256:${'1'.repeat(64)}`,
        scoringBinding,
      })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        contextPins: {
          kind: 'planned_measurement',
          studyPlanId: ids.planId,
          studyPlanRevisionId: ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
        },
        delayedCheckId: `cold-${tag}`,
        assignmentId,
        purpose: { kind: 'measurement_cold', assignmentId, protocolVersion: 'learn-v2.protocol.v1' },
        assessmentPins: {
          kind: 'measurement',
          itemPins: coldItemPins,
        },
        scoringBinding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.assistance.opportunity-scoped.v2',
        operationalEligibility: 'eligible',
        openAt: now - 1_000,
        closeAt: now + 60_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryGrantId: undefined,
      })
      const sourceSnapshot = (await ctx.db.get(ids.sourceSnapshotId))!
      const sourceExcerpt = (await ctx.db.get(ids.sourceExcerptId))!
      const contentHash = sourceSnapshot.contentHash ?? await measurementDigest(sourceExcerpt.excerpt!)
      const sourceRevision = sourceSnapshot.sourceRevision ?? 'rev-1'
      if (!sourceSnapshot.contentHash || !sourceSnapshot.sourceRevision) {
        await ctx.db.patch(sourceSnapshot._id, { contentHash, sourceRevision })
      }
      const claimId = await ctx.db.insert('learnMeasurementClaims', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        scoringSpecId: specId,
        order: 0,
        part: 'solution',
        claim: 'Total linear momentum is conserved in an isolated system.',
        claimDigest: await measurementDigest('Total linear momentum is conserved in an isolated system.'),
        revision: 1,
      })
      const supportPin = {
        sourceSnapshotId: sourceSnapshot._id,
        sourceSnapshotRevision: sourceSnapshot.revision,
        sourceRecordRevision: sourceSnapshot.recordRevision ?? 1,
        sourceRevision,
        sourceContentHash: contentHash,
        sourceExcerptId: sourceExcerpt._id,
        excerptDigest: await measurementDigest(sourceExcerpt.excerpt!),
        locatorDigest: await measurementDigest(sourceExcerpt.locator),
        supportRevision: 1,
        rightsStatus: 'permitted' as const,
        accessStatus: 'available' as const,
        conflictStatus: 'none' as const,
        entailment: 'entailed' as const,
        verifierVersion: 'learn-v2.entailment-verifier.v1',
        verifierModel: 'deterministic-test',
      }
      await ctx.db.insert('learnMeasurementSupports', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V2.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        claimId,
        itemId,
        scoringSpecId: specId,
        ...supportPin,
        supportDigest: await measurementDigest(supportPin),
      })
      const canonicalColdPins = await canonicalizeMeasurementItemPins(ctx, OWNER.tokenIdentifier, coldItemPins)
      await ctx.db.patch(assignmentId, {
        allocation: {
          kind: 'two_case',
          horizonDays: 7,
          cold: canonicalColdPins,
          delayed: delayedItemPins,
        },
      })
      await ctx.db.patch(oppId, {
        assessmentPins: {
          kind: 'measurement',
          itemPins: canonicalColdPins,
        },
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        serverTime: now,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        assignmentId,
        assessmentOpportunityId: oppId,
        caseId: reservedCaseId,
        itemId,
        itemRevision: 1,
        familyId,
        formLabel: 'A',
        purpose: 'cold_measurement',
        status: 'granted',
        projectionDigest: canonicalColdPins.promptDigest,
        deliveryReceiptHash: `sha256:${'c'.repeat(64)}`,
        policyVersion: 'learn-v2.assistance.opportunity-scoped.v2',
        provenanceVersion: 'learn-v2.measurement-delivery.v1',
      })
      await ctx.db.patch(oppId, { deliveryGrantId: grantId })
      return oppId
    })

    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `submit-${tag}`,
        response: {
          target: { assessmentOpportunityId: measurementOppId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Measurement check answer with momentum reasoning.' },
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    expect(accepted).toMatchObject({ kind: 'accepted' })
    const sealed = (await t.run(ctx => ctx.db.get(accepted.submissionId)))!
    expect(sealed.validitySnapshot).toMatchObject({ status: 'valid', measurementEligible: true })
  })

  test('R2b regression: registered legacy v1 treatment commit enforces holdout reservation and binds novelty proofs to the committed catalogue revision', async () => {
    const runLegacyTreatmentCommit = async (tag: string, reserveApplicationPrompt: boolean) => {
      const { t, ids } = await seedPhaseDSessionReadyForGeneration({
        rubric: CONTRACT_V1,
        tag,
        treatment: true,
        catalogMeasurementEnabled: true,
      })
      const leased = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        expectedRevision: 1,
      })
      if (leased.kind !== 'leased') throw new Error(JSON.stringify(leased))
      const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken: leased.leaseToken,
        expectedRevision: leased.revision,
      })
      if (begun.kind !== 'running') throw new Error(JSON.stringify(begun))
      const appPrompt = `Legacy treatment v1 application prompt for ${tag}.`
      const { excerptId, snapshotId } = await t.run(async (ctx) => {
        const snap = (await ctx.db.query('learnSourceSnapshots').first())!
        const exc = (await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', snap._id).eq('evidencePurgedAt', undefined))
          .first())!
        await ctx.db.patch(ids.jobId, {
          briefSnapshotId: undefined,
          dispatchSupportingSourceSnapshotIds: [snap._id],
          providerModel: 'openai/gpt-4o',
          providerResponseId: `resp-${tag}`,
          providerResponseModel: 'openai/gpt-4o',
          verifierModel: undefined,
          modelRoutingVersion: undefined,
          dispatchRouteSnapshot: undefined,
          checkpoint: 'verifier_dispatch_started',
        })
        if (reserveApplicationPrompt) {
          const fp = await normalizedInstructionalCaseFingerprints(appPrompt, appPrompt)
          const reservedCaseId = await ctx.db.insert('learnAssessmentCases', {
            userId: OWNER.tokenIdentifier,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            caseKey: `reserved-${tag}`,
            usageClass: 'unknown',
            scenarioFingerprint: fp.scenarioFingerprint,
            solutionFingerprint: fp.solutionFingerprint,
            identityPolicyVersion: 'learn-v2.case-identity.v1',
            createdAt: BASE_NOW,
          })
          const valId = await ctx.db.insert('learnMeasurementValidations', {
            userId: OWNER.tokenIdentifier,
            storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
            createdAt: BASE_NOW,
            learningVoidId: ids.voidId,
            blueprintRevisionId: ids.blueprintRevisionId,
            objectiveId: ids.objectiveId,
            blueprintRecordRevision: 1,
            assessmentContractVersion: CONTRACT_V1.version,
            assessmentContractDigest: await measurementDigest(CONTRACT_V1),
            depth: 'working',
            subject: { kind: 'case', caseId: reservedCaseId },
            subjectRevision: 1,
            subjectDigest: await measurementDigest(fp),
            check: 'same_case_novelty',
            decision: 'pass',
            reasonCode: 'validated_inventory',
            validatorVersion: measurementItemAdapters.version,
            validatorModel: null,
            promptVersion: MEASUREMENT_PUBLICATION_VERSION,
            harnessArtifactDigest: `sha256:${'1'.repeat(64)}`,
            comparedCatalogRevision: 1,
            corpusDigest: `sha256:${'2'.repeat(64)}`,
            coverageWatermark: `wm-${tag}`,
            evidenceStatus: 'available',
          })
          await ctx.db.patch(reservedCaseId, {
            usageClass: 'measurement_reserved',
            identityValidationId: valId,
            reservedAt: BASE_NOW,
          })
        }
        return { excerptId: exc._id, snapshotId: snap._id }
      })
      const blocks = [
        'retrieval',
        'objective',
        'cold_attempt',
        'explanation',
        'worked_example',
        'faded_example',
        'independent_application',
        'confidence_teach_back',
        'misconception_feedback',
        'next_review',
      ].map((kind, order) => ({
        order,
        kind,
        content: kind === 'independent_application' ? appPrompt : `${kind} block content for ${tag}.`,
        claimOrders: [0],
      }))
      const candidateJson = JSON.stringify({
        version: 'learn-v2.session-content.v1',
        generatorVersion: `legacy-treat-v1-${tag}`,
        assessmentRubric: CONTRACT_V1,
        blocks,
        claims: [{
          order: 0,
          claim: 'Total linear momentum remains conserved in an isolated system.',
          supportSourceSnapshotIds: [String(snapshotId)],
        }],
      })
      const verifierDecisionsJson = JSON.stringify({
        version: 'learn-v2.entailment.v2',
        decisions: [{
          claimOrder: 0,
          sourceSnapshotId: String(snapshotId),
          sourceExcerptId: String(excerptId),
          decision: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
        }],
      })
      const commitCall = () => t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'commit',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken: leased.leaseToken,
        expectedRevision: begun.revision,
        candidateJson,
        verifierDecisionsJson,
      })
      return { t, ids, appPrompt, commitCall }
    }

    // Variant: exact reserved-case match fails closed with instructional_case_reserved and writes zero content.
    const reserved = await runLegacyTreatmentCommit('850-r2b-treat-v1-reserved', true)
    await expect(reserved.commitCall()).rejects.toThrow('instructional_case_reserved')
    const reservedAudit = await reserved.t.run(async ctx => ({
      contents: await ctx.db.query('sessionContent').collect(),
      catalog: (await ctx.db.get(reserved.ids.catalogId))!,
      validations: await ctx.db.query('learnMeasurementValidations').collect(),
    }))
    expect(reservedAudit.contents).toHaveLength(0)
    expect(reservedAudit.catalog.catalogRevision).toBe(1)
    expect(reservedAudit.validations).toHaveLength(1)

    // Control: clean legacy v1 treatment commit succeeds, advances catalogue 1 -> 2, and binds novelty proofs.
    const clean = await runLegacyTreatmentCommit('850-r2b-treat-v1-clean', false)
    expect(await clean.commitCall()).toMatchObject({ kind: 'ready' })
    const cleanAudit = await clean.t.run(async (ctx) => {
      const catalog = (await ctx.db.get(clean.ids.catalogId))!
      const cases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const fp = await normalizedInstructionalCaseFingerprints(clean.appPrompt, clean.appPrompt)
      const appCase = cases.find(row => row.scenarioFingerprint === fp.scenarioFingerprint && row.solutionFingerprint === fp.solutionFingerprint)!
      const validation = (await ctx.db.get(appCase.identityValidationId!))!
      const expectedCorpusDigest = await computeMeasurementCorpusDigest(catalog, cases)
      const expectedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: expectedCorpusDigest })
      return { catalog, validation, expectedCorpusDigest, expectedHarnessDigest, expectedSubjectDigest: await measurementDigest(fp) }
    })
    expect(cleanAudit.catalog.catalogRevision).toBe(2)
    expect(cleanAudit.validation).toMatchObject({
      reasonCode: 'instructional_holdout_checked',
      decision: 'pass',
      check: 'same_case_novelty',
      comparedCatalogRevision: 2,
      corpusDigest: cleanAudit.expectedCorpusDigest,
      harnessArtifactDigest: cleanAudit.expectedHarnessDigest,
      subjectDigest: cleanAudit.expectedSubjectDigest,
      validatorVersion: measurementItemAdapters.version,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
    })
  })
})

describe('Issue #858 regressions: cold measurement scoring pins, historical ladder proof pins, and saved receipt integrity', { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    control.hasPhaseE = false
    control.measurement = true
    control.protocol = null
    control.epochs.clear()
    control.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
    vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  async function seedColdMeasurementR5Fixture(tag: string) {
    const { t, owner, ids } = await seedPhaseDSessionReadyForGeneration({ rubric: CONTRACT_V2, tag })
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
      vi.stubEnv(name, 'synthetic-r5-meas-env')
    }
    const sealedR5 = (await sealOpenWeightR5ScorerConfiguration())!
    const userId = OWNER.tokenIdentifier
    const now = Date.now()
    control.protocol = { ...syntheticDeliveryProtocol(now, true), scoringBinding: sealedR5.binding }

    const support = await t.run(async (ctx) => {
      const contentHash = await measurementDigest(`Momentum conservation source text (${tag}).`)
      await ctx.db.patch(ids.sourceSnapshotId, { contentHash, sourceRevision: `meas-src-${tag}.v1` })
      await ctx.db.patch(ids.catalogId, { measurementCapability: { enabled: true } })
      const excerpt = (await ctx.db.get(ids.sourceExcerptId))!
      const base = {
        sourceSnapshotId: ids.sourceSnapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceContentHash: contentHash,
        sourceRevision: `meas-src-${tag}.v1`,
        sourceExcerptId: excerpt._id,
        excerptDigest: await measurementDigest(excerpt.excerpt!),
        locatorDigest: await measurementDigest(excerpt.locator),
        supportRevision: 1,
        rightsStatus: 'permitted' as const,
        accessStatus: 'available' as const,
        conflictStatus: 'none' as const,
        entailment: 'entailed' as const,
        verifierVersion: 'fixture.rule-verifier.v1',
        verifierModel: 'deterministic-fixture',
      }
      return { ...base, supportDigest: await measurementDigest(base) }
    })

    const privateRubric = {
      kind: 'bounded_rubric' as const,
      keyInsufficientReason: 'Requires boundary condition, setup equation, and final velocity.',
      criteria: CONTRACT_V2.criteria.map(c => ({ key: c.key, description: c.description, weightPercent: c.weightPercent })),
    }
    const members = (['A', 'B', 'C'] as const).map((formLabel, index) => {
      const mass1 = 600 + index * 100
      const mass2 = 200 + index * 50
      return {
        formLabel,
        reserve: false,
        prompt: `Cold #858 ${formLabel} (${tag}): A ${mass1} kg barge at 2 m/s couples with a ${mass2} kg barge at rest. Compute coupled speed and state the boundary condition.`,
        declaredStimulus: `Neglect water drag across the coupling interval (${tag}-${formLabel}).`,
        responseSpec: { kind: 'bounded_rubric' as const, version: 'learn-v2.response-spec.v1', maxCodeUnits: 12000 as const },
        privateScoring: privateRubric,
        referenceSolution: `Zero external horizontal force acts; (${mass1} * 2) / (${mass1} + ${mass2}) m/s.`,
        derivation: `Apply p_i = p_f for isolated two-barge system (${tag}-${formLabel}).`,
        scoringBinding: sealedR5.binding,
        claims: (['stimulus', 'rubric', 'solution'] as const).map((part, order) => ({
          order, part, claim: `${part} uses momentum conservation (${tag}-${formLabel}).`, revision: 1, supports: [support],
        })),
      }
    })

    vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({ generatorVersion: 'fixture.generation.v1', members })
    vi.spyOn(measurementItemAdapters, 'sourceKey').mockImplementation(async ({ member }) => ({
      decision: 'pass', coverage: 'complete', coveredParts: member.claims.map(c => c.part),
    }))
    vi.spyOn(measurementItemAdapters, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
    vi.spyOn(measurementItemAdapters, 'equivalence').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
    vi.spyOn(measurementItemAdapters, 'harness').mockImplementation(async ({ itemDigest, scoringDigest, sourceKeyDigest }) => ({
      version: MEASUREMENT_HARNESS_VERSION,
      evidenceStatus: 'offline_contract_only',
      artifactDigest: await measurementDigest({ itemDigest, scoringDigest, sourceKeyDigest }),
      itemDigest, scoringDigest, sourceKeyDigest,
      checks: { sourceKeyProof: true, wrong: true, partial: true, injection: true, scorer: true },
    }))

    const descriptor = {
      operation: 'compute_coupled_speed', contentCoverage: 'momentum_conservation', transferDemand: 'near',
      responseModality: 'bounded_rubric', scoreScale: 'percent_0_100',
      criteriaDigest: await measurementDigest(privateRubric.criteria), thresholdVersion: sealedR5.binding.thresholdVersion,
      rationale: 'Equivalent momentum transfer items', difficultyPrior: 'medium',
    }
    const measurementItemCommands = (anyApi as unknown as ApiFromModules<{
      learnV2MeasurementItems: typeof import('./learnV2MeasurementItems')
    }>).learnV2MeasurementItems
    const begun = await t.mutation(measurementItemCommands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: ids.sessionId, expectedSessionRevision: 1,
      familyKey: `v2.meas.858.${tag}.v1`, revision: 1, coreFormCount: 3,
      equivalenceVersion: 'equivalence.v1', equivalenceDescriptorJson: JSON.stringify(descriptor),
      idempotencyKey: `meas-858-fam-${tag}`,
    })
    if (!begun.leaseToken) throw new Error('Expected active measurement family lease')
    const famArgs = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken, expectedRevision: begun.revision }
    const staged = await t.mutation(measurementItemCommands.generateFamilyCandidates, famArgs)
    if (!('revision' in staged)) throw new Error(`Family did not stage: ${JSON.stringify(staged)}`)
    const validated = await t.mutation(measurementItemCommands.validateFamily, { ...famArgs, expectedRevision: staged.revision })
    if (validated.status !== 'validated') throw new Error(`Family did not validate: ${JSON.stringify(validated)}`)
    await t.mutation(measurementItemCommands.publishFamily, { ...famArgs, expectedRevision: validated.revision })

    simulateProviders(CONTRACT_V2, `meas-858-teach-${tag}`, false)
    const genRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: userId, jobId: ids.jobId, expectedRevision: 1,
    })
    expect(genRes).toMatchObject({ status: 'ready' })
    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      entryPoint: 'today', idempotencyKey: `meas-858-start-${tag}`,
    })
    expect(started).toMatchObject({ status: 'assessment' })
    const coldOpp = (await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId)).take(16)))
      .find(row => row.purpose.kind === 'measurement_cold')!
    if (!coldOpp || coldOpp.assessmentPins.kind !== 'measurement') throw new Error('Expected cold measurement opportunity')
    return { t, owner, ids, userId, coldOpp, itemPins: coldOpp.assessmentPins.itemPins }
  }

  function mockR5ScoringVerdict(criterionResults: Array<{ key: string, awarded: boolean }>, tag: string) {
    let call = 0
    control.generateCompletionMock.mockReset()
    control.generateCompletionMock.mockImplementation(async (params) => {
      call += 1
      return makeScoringResponse(`r5-858-${tag}-${call}`, params.model, criterionResults, [])
    })
  }

  async function seedThreePassPhaseELadderWithDependent(tag: string) {
    const tagCounter = { value: 0 }
    const { t, owner, ids, request, published } = await publish(CONTRACT_V2, `858-${tag}`, {
      treatment: true,
    })
    const userId = OWNER.tokenIdentifier
    const epoch = { teachingExecutionRef: PHASE_E_EPOCH.ref }
    const dep = await t.run(async (ctx) => {
      const now = Date.now()
      const depObjectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId: ids.blueprintRevisionId, order: 1,
        title: `Dependent ${tag}`, capability: `Apply ${tag} transfer`,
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
      const depJobId = await seedGenerationJob(ctx, { ...ids, objectiveId: depObjectiveId, sessionId: depSessionId }, `dep-858-${tag}`, { ...epoch })
      return { depObjectiveId, depSessionId, depJobId }
    })

    const basisAttemptIds: Id<'masteryAttempts'>[] = []
    const basisContentIds: Id<'sessionContent'>[] = [published._id]
    for (const [index, hours] of [0, 1, 26].entries()) {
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
          const jobId = await seedGenerationJob(ctx, { ...ids, sessionId }, `858-${tag}-gen-${index}`, {
            ...epoch,
            purpose: index === 2 ? 'review' : 'first_lesson',
            followUpReason: index === 2 ? 'scheduled_review' : 'initial_sequence',
          })
          return { sessionId, jobId }
        })
        simulateProviders(CONTRACT_V2, `858-${tag}-fu-${index}`, false, undefined, 'surface', { tagCounter })
        expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
          tokenIdentifier: userId, jobId, expectedRevision: 1,
        })).toMatchObject({ status: 'ready' })
        const followupContent = (await t.run(ctx => ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q =>
            q.eq('userId', userId).eq('studySessionId', sessionId)).unique()))!
        basisContentIds.push(followupContent._id)
        const startFollowup = await owner.mutation(api.learnV2Teaching.startStudySession, {
          contract, studySessionId: sessionId, expectedSessionRevision: 2,
          expectedContentRevision: followupContent.revision, idempotencyKey: `858-${tag}-start-${index}`,
        })
        if (startFollowup.status !== 'ok') throw new Error(JSON.stringify(startFollowup))
        const followupSessionRev = (await t.run(ctx => ctx.db.get(sessionId)))!.revision
        const started = await completeRegisteredFormativeStages(owner, {
          studySessionId: sessionId,
          sessionContentId: followupContent._id,
          sessionRevision: followupSessionRev,
          contentRevision: followupContent.revision,
          treatment: true,
          tag: `858-${tag}-followup-${index}`,
        })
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
          candidateCaseRef: started.candidateCaseRef, idempotencyKey: `858-${tag}-open-${index}`,
          teachingEpisodeId: `858-${tag}-ep-${index}`,
        }
      }
      const opened = await t.run(ctx => openIndependentApplicationForOwner(ctx, userId, current, createVersionedTeachingTxGuard(contract)))
      if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
        contract,
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `858-${tag}-accept-00${index}`,
          response: {
            target: { assessmentOpportunityId: opened.assessmentOpportunityId }, expectedRevision: opened.revision,
            payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' }, confidence: 5,
          },
        },
      })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
      const score = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
        contract, version: 'learn-v2.public-api.v1', submissionId: accepted.receipt.submissionId, idempotencyKey: `858-${tag}-score-00${index}`,
      })
      if (score.status !== 'ok' || score.scoring.status !== 'scored') throw new Error(JSON.stringify(score))
      basisAttemptIds.push(score.scoring.result.attemptId as Id<'masteryAttempts'>)
    }

    vi.setSystemTime(BASE_NOW + 27 * HOUR_MS)
    simulateProviders(CONTRACT_V2, `dep-858-${tag}`, false, undefined, 'surface', { tagCounter })
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: userId, jobId: dep.depJobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const depContent = (await t.run(ctx => ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q =>
        q.eq('userId', userId).eq('studySessionId', dep.depSessionId)).unique()))!
    const depStart = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract, studySessionId: dep.depSessionId, expectedSessionRevision: 2,
      expectedContentRevision: depContent.revision, idempotencyKey: `858-${tag}-dep-start`,
    })
    if (depStart.status !== 'ok') throw new Error(JSON.stringify(depStart))
    const depSessionRev = (await t.run(ctx => ctx.db.get(dep.depSessionId)))!.revision
    const depStarted = await completeRegisteredFormativeStages(owner, {
      studySessionId: dep.depSessionId,
      sessionContentId: depContent._id,
      sessionRevision: depSessionRev,
      contentRevision: depContent.revision,
      treatment: true,
      tag: `858-${tag}-dep`,
    })

    const assertAllThreeBlocked = async (label: string) => {
      const [admission, brief, openRes] = await Promise.all([
        t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
        t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
        t.run(ctx => openIndependentApplicationForOwner(ctx, userId, {
          version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: `858-${tag}-blocked-${label}`,
          studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
          expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: `858-${tag}-ep-blocked-${label}`,
          candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
        }, createVersionedTeachingTxGuard(contract))),
      ])
      expect(admission.readiness.status, `${label} admission`).toBe('blocked')
      expect(brief.prerequisites, `${label} brief`).toMatchObject([{ proofAvailability: 'unavailable', proofRevision: null }])
      expect(openRes, `${label} open`).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
    }

    const assertAdmissionAndBriefReady = async (label: string) => {
      const [admission, brief] = await Promise.all([
        t.run(ctx => readSessionPrerequisiteReadiness(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
        t.run(ctx => readBriefPrerequisiteSummaryForOwner(ctx, userId, {
          studySessionId: dep.depSessionId, learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId, primaryObjectiveId: dep.depObjectiveId,
          expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        })),
      ])
      expect(admission.readiness.status, `${label} admission`).toBe('ready')
      expect(brief.prerequisites, `${label} brief`).toMatchObject([{ proofAvailability: 'available' }])
    }

    const openDependentApplication = async (label: string) =>
      await t.run(ctx => openIndependentApplicationForOwner(ctx, userId, {
        version: LEARN_V2_OPEN_APPLICATION_VERSION, idempotencyKey: `858-${tag}-ok-${label}`,
        studySessionId: dep.depSessionId, expectedSessionRevision: depStarted.sessionRevision,
        expectedContentRevision: depStarted.contentRevision, teachingEpisodeId: `858-${tag}-ep-ok-${label}`,
        candidateCaseRef: depStarted.candidateCaseRef, flow: 'today',
      }, createVersionedTeachingTxGuard(contract)))

    const middleAttempt = (await t.run(ctx => ctx.db.get(basisAttemptIds[1]!)))!
    const middleContent = (await t.run(ctx => ctx.db.get(basisContentIds[1]!)))!
    const middleResponse = (await t.run(ctx => ctx.db.get(middleAttempt.submissionId!)))!
    const middleLinks = await t.run(ctx => ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', middleResponse._id))
      .collect())
    const middleClaimsAndSupports = await t.run(async (ctx) => {
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', middleContent._id))
        .collect()
      const supports = []
      for (const claim of claims) {
        const rows = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
          .collect()
        supports.push(...rows)
      }
      return { claims, supports }
    })
    const histSupportManifestDigest = await privacyDigest(middleClaimsAndSupports.supports)
    const histAssessmentPins = middleAttempt.assessmentPins?.kind === 'session_application'
      ? { ...middleAttempt.assessmentPins, supportManifestDigest: histSupportManifestDigest }
      : middleAttempt.assessmentPins

    await t.run(async (ctx) => {
      await ctx.db.patch(middleAttempt._id, {
        rubricSnapshot: JSON.stringify(CONTRACT_V2),
        rubricVersion: CONTRACT_V2.version,
        scoringExecutionId: undefined,
        sourceSnapshotIdsJson: JSON.stringify([String(ids.sourceSnapshotId)]),
        contentRevision: 1,
        assessmentPins: histAssessmentPins,
      })
      await ctx.db.patch(middleContent._id, { contentVersion: 'learn-v2.session-content.v1' })
      if ('assessmentPins' in middleResponse && middleResponse.assessmentPins.kind === 'session_application') {
        const updatedHistPins = { ...middleResponse.assessmentPins, supportManifestDigest: histSupportManifestDigest }
        await ctx.db.patch(middleResponse._id, {
          assessmentPins: updatedHistPins,
        })
        await ctx.db.patch(middleResponse.assessmentOpportunityId, {
          assessmentPins: updatedHistPins,
        })
      }
      for (const link of middleLinks) {
        if (link.dependency.kind === 'snapshot') {
          await ctx.db.patch(link._id, {
            dependency: { ...link.dependency, supportManifestDigest: histSupportManifestDigest },
          })
        }
      }
    })

    return {
      t, owner, ids, userId, dep, depStarted, contract,
      middleAttempt, middleContent, middleResponse, middleLinks,
      middleClaimsAndSupports, histSupportManifestDigest,
      assertAllThreeBlocked, assertAdmissionAndBriefReady, openDependentApplication,
    }
  }

  test('#858-1: cold measurement fails closed on mutated rubric weights, claims, or excerpts across acceptance, recovery, commit, and saved replay (with paired positive controls)', async () => {
    // Part A: Acceptance, recovery/dispatch (zero scorer calls), and 50% fail positive control (preventing 10/40/50 -> 10/80/10 flip to 90% pass).
    const runA = await seedColdMeasurementR5Fixture('accept-recover')
    const { t, owner, ids, coldOpp, itemPins } = runA
    const origSpec = (await t.run(ctx => ctx.db.get(itemPins.scoringSpecId)))!
    const origClaim = (await t.run(ctx => ctx.db.query('learnMeasurementClaims')
      .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', runA.userId).eq('itemId', itemPins.itemId))
      .first()))!
    const origExcerpt = (await t.run(ctx => ctx.db.get(ids.sourceExcerptId)))!
    if (origSpec.evidenceStatus !== 'available' || origSpec.payload.kind !== 'bounded_rubric') throw new Error('Expected bounded_rubric spec')
    const mutatedWeightsPayload = {
      ...origSpec.payload,
      criteria: [
        { key: 'system-boundary', description: origSpec.payload.criteria[0]!.description, weightPercent: 10 },
        { key: 'equation-setup', description: origSpec.payload.criteria[1]!.description, weightPercent: 80 },
        { key: 'numeric-result', description: origSpec.payload.criteria[2]!.description, weightPercent: 10 },
      ],
    }

    // Acceptance rejects mutated rubric weights, mutated claim, and mutated excerpt under stale pins.
    await t.run(ctx => ctx.db.patch(origSpec._id, { payload: mutatedWeightsPayload }))
    expect(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-1-accept-bad-weights',
        response: { target: { assessmentOpportunityId: coldOpp._id }, expectedRevision: coldOpp.revision, payload: { kind: 'text', text: 'Zero net force; setup written.' } },
      },
    })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
    await t.run(ctx => ctx.db.patch(origSpec._id, { payload: origSpec.payload }))

    await t.run(ctx => ctx.db.patch(origClaim._id, { claim: 'Tampered claim text under stale pin.' }))
    expect(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-1-accept-bad-claim',
        response: { target: { assessmentOpportunityId: coldOpp._id }, expectedRevision: coldOpp.revision, payload: { kind: 'text', text: 'Zero net force; setup written.' } },
      },
    })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
    await t.run(ctx => ctx.db.patch(origClaim._id, { claim: origClaim.claim }))

    await t.run(ctx => ctx.db.patch(origExcerpt._id, { excerpt: 'Tampered excerpt text under stale pin.' }))
    expect(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-1-accept-bad-excerpt',
        response: { target: { assessmentOpportunityId: coldOpp._id }, expectedRevision: coldOpp.revision, payload: { kind: 'text', text: 'Zero net force; setup written.' } },
      },
    })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
    await t.run(ctx => ctx.db.patch(origExcerpt._id, { excerpt: origExcerpt.excerpt }))

    // Positive acceptance control with intact pins succeeds.
    const acceptedA = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-1-accept-ok-0001',
        response: { target: { assessmentOpportunityId: coldOpp._id }, expectedRevision: coldOpp.revision, payload: { kind: 'text', text: 'Zero net force; setup written.' } },
      },
    })
    if (acceptedA.kind !== 'accepted') throw new Error(JSON.stringify(acceptedA))

    // Recovery/dispatch fails closed with ZERO scorer calls when weights, claim, or excerpt are mutated after acceptance.
    const verdict50Or90 = [
      { key: 'system-boundary', awarded: true },
      { key: 'equation-setup', awarded: true },
      { key: 'numeric-result', awarded: false },
    ]
    mockR5ScoringVerdict(verdict50Or90, 'runA')

    await t.run(ctx => ctx.db.patch(origSpec._id, { payload: mutatedWeightsPayload }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: acceptedA.submissionId, idempotencyKey: '858-1-score-bad-weights',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(origSpec._id, { payload: origSpec.payload }))

    await t.run(ctx => ctx.db.patch(origClaim._id, { claim: 'Tampered claim text after acceptance.' }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: acceptedA.submissionId, idempotencyKey: '858-1-score-bad-claim',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(origClaim._id, { claim: origClaim.claim }))

    await t.run(ctx => ctx.db.patch(origExcerpt._id, { excerpt: 'Tampered excerpt text after acceptance.' }))
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: acceptedA.submissionId, idempotencyKey: '858-1-score-bad-excerpt',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(control.generateCompletionMock).not.toHaveBeenCalled()
    await t.run(ctx => ctx.db.patch(origExcerpt._id, { excerpt: origExcerpt.excerpt }))

    // Positive control: unmutated 10/40/50 pins score the identical verdict as 50% scored_fail (never 90% scored_pass).
    const scored50 = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: acceptedA.submissionId, idempotencyKey: '858-1-score-50-ok',
    })
    expect(scored50).toMatchObject({ status: 'scored', result: { scorePercent: 50, feedbackCodes: ['needs_review'] } })
    expect((await t.run(ctx => ctx.db.get(coldOpp._id)))?.phase).toBe('scored_fail')

    // Part B: Commit boundary and saved replay (live + measurement rollback) on a passing cold submission.
    const runB = await seedColdMeasurementR5Fixture('commit-replay')
    const acceptedB = await runB.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-1-b-accept-0001',
        response: { target: { assessmentOpportunityId: runB.coldOpp._id }, expectedRevision: runB.coldOpp.revision, payload: { kind: 'text', text: 'Zero net force; coupled velocity 1.5 m/s.' } },
      },
    })
    if (acceptedB.kind !== 'accepted') throw new Error(JSON.stringify(acceptedB))

    const specB = (await runB.t.run(ctx => ctx.db.get(runB.itemPins.scoringSpecId)))!
    const claimB = (await runB.t.run(ctx => ctx.db.query('learnMeasurementClaims')
      .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', runB.userId).eq('itemId', runB.itemPins.itemId))
      .first()))!
    const excerptB = (await runB.t.run(ctx => ctx.db.get(runB.ids.sourceExcerptId)))!
    if (specB.evidenceStatus !== 'available' || specB.payload.kind !== 'bounded_rubric') throw new Error('Expected bounded_rubric spec')
    const mutatedWeightsB = {
      ...specB.payload,
      criteria: [
        { key: 'system-boundary', description: specB.payload.criteria[0]!.description, weightPercent: 10 },
        { key: 'equation-setup', description: specB.payload.criteria[1]!.description, weightPercent: 80 },
        { key: 'numeric-result', description: specB.payload.criteria[2]!.description, weightPercent: 10 },
      ],
    }

    // Reserve, prepare, register, and record a valid 100% R5 execution, then mutate rubric weights BEFORE commitSealedMasteryAttempt.
    mockR5ScoringVerdict([
      { key: 'system-boundary', awarded: true },
      { key: 'equation-setup', awarded: true },
      { key: 'numeric-result', awarded: true },
    ], 'runB')
    const reservation = await runB.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: runB.userId, submissionId: acceptedB.submissionId,
    })
    if (reservation.kind !== 'acquired') throw new Error(JSON.stringify(reservation))
    const savedInput = await runB.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: runB.userId, submissionId: acceptedB.submissionId,
    })
    const context = {
      dispatchedAt: Date.now(),
      dispatchOrdinal: (savedInput.job.attempts ?? 0) + 1,
      leaseIdentityHash: await privacyDigest(reservation.leaseToken),
    }
    const { service, prepared } = await prepareSavedLearnModelScoring(savedInput, context)
    const executionId = await runB.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: runB.userId, submissionId: acceptedB.submissionId, receiptJson: JSON.stringify(prepared.receipt),
    })
    const execResult = await service.dispatch(prepared)
    expect(await runB.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: runB.userId, executionId, resultJson: JSON.stringify(execResult),
    })).toBe(true)

    await runB.t.run(ctx => ctx.db.patch(specB._id, { payload: mutatedWeightsB }))
    await expect(runB.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: runB.userId, submissionId: acceptedB.submissionId, executionId,
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect((await runB.t.run(ctx => ctx.db.get(runB.coldOpp._id)))?.authoritativeAttemptId).toBeUndefined()

    // Restore -> commit succeeds cleanly.
    await runB.t.run(ctx => ctx.db.patch(specB._id, { payload: specB.payload }))
    const attemptId = await runB.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: runB.userId, submissionId: acceptedB.submissionId, executionId,
    })
    expect(attemptId).toBeDefined()

    // Saved replay fails closed on mutated weights, mutated claim, or mutated excerpt BOTH live AND after measurement rollback!
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await runB.t.run(ctx => ctx.db.patch(specB._id, { payload: mutatedWeightsB }))
      await expect(runB.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: acceptedB.submissionId, idempotencyKey: `858-1-replay-w-${rollback}`,
      })).rejects.toThrow(/Learn scoring evidence unavailable/)
      await runB.t.run(ctx => ctx.db.patch(specB._id, { payload: specB.payload }))

      await runB.t.run(ctx => ctx.db.patch(claimB._id, { claim: 'Tampered claim during saved replay.' }))
      await expect(runB.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: acceptedB.submissionId, idempotencyKey: `858-1-replay-c-${rollback}`,
      })).rejects.toThrow(/Learn scoring evidence unavailable/)
      await runB.t.run(ctx => ctx.db.patch(claimB._id, { claim: claimB.claim }))

      await runB.t.run(ctx => ctx.db.patch(excerptB._id, { excerpt: 'Tampered excerpt during saved replay.' }))
      await expect(runB.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: acceptedB.submissionId, idempotencyKey: `858-1-replay-e-${rollback}`,
      })).rejects.toThrow(/Learn scoring evidence unavailable/)
      await runB.t.run(ctx => ctx.db.patch(excerptB._id, { excerpt: excerptB.excerpt }))

      // Positive replay control succeeds live and under rollback.
      expect(await runB.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: acceptedB.submissionId, idempotencyKey: `858-1-replay-ok-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { attemptId, scorePercent: 100, feedbackCodes: ['pass'] } })
    }
  })

  test('#858-2: historical ladder evidence blocks unpinned support source/excerpt swaps and altered evidence-link manifest digest across Admission, Brief, and Open', async () => {
    const f = await seedThreePassPhaseELadderWithDependent('ladder-pins')
    await f.assertAdmissionAndBriefReady('valid-hist-baseline')

    const origSupport = f.middleClaimsAndSupports.supports[0]!
    const origLink = f.middleLinks.find(link => link.dependency.kind === 'snapshot')!
    if (!origSupport || !origLink || origLink.dependency.kind !== 'snapshot') throw new Error('Expected middle support and snapshot link')
    const snapshotDep = origLink.dependency

    // 2a: Replace middle content support with another live same-owner source + excerpt -> ALL THREE fail closed!
    const altSource = await f.t.run(async (ctx) => {
      const identId = await ctx.db.insert('learnSourceIdentities', {
        userId: f.userId, learningVoidId: f.ids.voidId, origin: 'user_url', externalKey: 'https://example.com/858-alt-live-source', canonicalUrl: 'https://example.com/858-alt-live-source',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: f.userId, sourceIdentityId: identId, learningVoidId: f.ids.voidId, blueprintRevisionId: f.ids.blueprintRevisionId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://example.com/858-alt-live-source', contentHash: 'c'.repeat(64), createdAt: BASE_NOW,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: f.userId, sourceSnapshotId: snapshotId, locator: 'p.99',
        excerpt: 'Alternate live same-owner momentum excerpt.', rightsStatus: 'permitted',
      })
      return { snapshotId, excerptId }
    })
    await f.t.run(ctx => ctx.db.patch(origSupport._id, {
      sourceSnapshotId: altSource.snapshotId,
      sourceExcerptId: altSource.excerptId,
    }))
    await f.assertAllThreeBlocked('unpinned-alt-source-swap')
    await f.t.run(ctx => ctx.db.patch(origSupport._id, {
      sourceSnapshotId: origSupport.sourceSnapshotId,
      sourceExcerptId: origSupport.sourceExcerptId,
    }))

    // 2b: Mutate the middle content support row on the SAME pinned source (changes support manifest digest while keeping sourceSnapshotId unchanged) -> ALL THREE fail closed!
    await f.t.run(ctx => ctx.db.patch(origSupport._id, { verifierVersion: 'unpinned.verifier.v2' }))
    await f.assertAllThreeBlocked('unpinned-same-source-support-mutation')
    await f.t.run(ctx => ctx.db.patch(origSupport._id, { verifierVersion: origSupport.verifierVersion }))

    // 2c: Alter the evidence-link manifest digest -> ALL THREE fail closed!
    await f.t.run(ctx => ctx.db.patch(origLink._id, {
      dependency: { ...snapshotDep, supportManifestDigest: `sha256:${'f'.repeat(64)}` },
    }))
    await f.assertAllThreeBlocked('altered-evidence-link-manifest')
    await f.t.run(ctx => ctx.db.patch(origLink._id, {
      dependency: { ...snapshotDep, supportManifestDigest: f.histSupportManifestDigest },
    }))

    // Positive controls: restored historical v1-content entry succeeds across Admission, Brief, AND Open!
    await f.assertAdmissionAndBriefReady('restored-hist-pins')
    expect(await f.openDependentApplication('restored-hist-pins')).toMatchObject({ status: 'opened' })
  })

  test('#858-3: historical ladder readiness reevaluates pinned v2 rubrics with evaluateEssentialMasteryPass across Admission, Brief, and Open (with v1 and v2 controls)', async () => {
    const f = await seedThreePassPhaseELadderWithDependent('ladder-essential')
    await f.assertAdmissionAndBriefReady('valid-hist-v2-baseline')

    const unawardedEssential90 = JSON.stringify([
      { key: 'system-boundary', awarded: false },
      { key: 'equation-setup', awarded: true },
      { key: 'numeric-result', awarded: true },
    ])

    // 3a: Pinned v2 rubric + 90% score + missing allEssentialCriteriaMet + unawarded essential criterion -> ALL THREE fail closed!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 90,
      allEssentialCriteriaMet: undefined,
      criterionResultsJson: unawardedEssential90,
    }))
    await f.assertAllThreeBlocked('hist-v2-90-missing-essential-summary-unawarded')

    // 3b: Contradictory allEssentialCriteriaMet=true with unawarded essential criterion -> ALL THREE fail closed!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 90,
      allEssentialCriteriaMet: true,
      criterionResultsJson: unawardedEssential90,
    }))
    await f.assertAllThreeBlocked('hist-v2-contradictory-essential-true')

    // 3c: Missing criterionResultsJson on pinned v2 rubric -> ALL THREE fail closed!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 100,
      allEssentialCriteriaMet: true,
      criterionResultsJson: undefined,
    }))
    await f.assertAllThreeBlocked('hist-v2-missing-criterion-results')

    // 3c-2 (Finding #1): Mutating ONLY rawResponse.scoringBinding (or both response + attempt bindings) to deterministic
    // on a 90% historical session_application with an unawarded essential criterion and absent summary MUST NOT skip v2 essential checks!
    const origMiddleRespForBinding = (await f.t.run(ctx => ctx.db.get(f.middleResponse._id)))!
    const origMiddleAttemptForBinding = (await f.t.run(ctx => ctx.db.get(f.middleAttempt._id)))!
    const forgedDetBinding = {
      kind: 'deterministic' as const,
      engineVersion: 'learn-v2.det.v1',
      thresholdVersion: 'threshold.v1',
      thresholdPercent: 80 as const,
      transitionVersion: 'learn-v2.mastery-transition.v1' as const,
    }
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.middleAttempt._id, {
        serverScorePercent: 90,
        allEssentialCriteriaMet: undefined,
        criterionResultsJson: unawardedEssential90,
      })
      await ctx.db.patch(f.middleResponse._id, {
        scoringBinding: forgedDetBinding,
      })
    })
    await f.assertAllThreeBlocked('hist-v2-mismatched-response-deterministic-binding')

    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      scoringBinding: forgedDetBinding,
    }))
    await f.assertAllThreeBlocked('hist-v2-forged-both-deterministic-bindings')

    await f.t.run(async (ctx) => {
      if ('scoringBinding' in origMiddleRespForBinding) {
        await ctx.db.patch(f.middleResponse._id, {
          scoringBinding: origMiddleRespForBinding.scoringBinding,
        })
      }
      await ctx.db.patch(f.middleAttempt._id, {
        scoringBinding: origMiddleAttemptForBinding.scoringBinding,
      })
    })

    // 3d: Positive control — valid historical v1 rubric (90%, no essential summary or criterionResultsJson) succeeds!
    const origMiddleResp = (await f.t.run(ctx => ctx.db.get(f.middleResponse._id)))!
    if (origMiddleResp.scopeKind !== 'v2') throw new Error('Expected v2 middle response')
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.middleAttempt._id, {
        rubricSnapshot: JSON.stringify(CONTRACT_V1),
        rubricVersion: CONTRACT_V1.version,
        serverScorePercent: 90,
        allEssentialCriteriaMet: undefined,
        criterionResultsJson: undefined,
        assessmentPins: f.middleAttempt.assessmentPins?.kind === 'session_application'
          ? { ...f.middleAttempt.assessmentPins, rubricVersion: CONTRACT_V1.version, supportManifestDigest: f.histSupportManifestDigest }
          : f.middleAttempt.assessmentPins,
      })
      if ('assessmentPins' in origMiddleResp && origMiddleResp.assessmentPins.kind === 'session_application') {
        const v1Pins = { ...origMiddleResp.assessmentPins, rubricVersion: CONTRACT_V1.version, supportManifestDigest: f.histSupportManifestDigest }
        await ctx.db.patch(f.middleResponse._id, {
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentPins: v1Pins,
        })
        await ctx.db.patch(origMiddleResp.assessmentOpportunityId, {
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentPins: v1Pins,
        })
      }
    })
    await f.assertAdmissionAndBriefReady('valid-hist-v1-rubric-control')

    // 3e: Positive control — valid historical v2 rubric with all essential criteria awarded (even with allEssentialCriteriaMet: undefined) succeeds across Admission, Brief, AND Open!
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.middleAttempt._id, {
        rubricSnapshot: JSON.stringify(CONTRACT_V2),
        rubricVersion: CONTRACT_V2.version,
        serverScorePercent: 100,
        allEssentialCriteriaMet: undefined,
        criterionResultsJson: f.middleAttempt.criterionResultsJson,
        assessmentPins: f.middleAttempt.assessmentPins?.kind === 'session_application'
          ? { ...f.middleAttempt.assessmentPins, rubricVersion: CONTRACT_V2.version, supportManifestDigest: f.histSupportManifestDigest }
          : f.middleAttempt.assessmentPins,
      })
      if ('assessmentPins' in origMiddleResp && origMiddleResp.assessmentPins.kind === 'session_application') {
        const v2Pins = { ...origMiddleResp.assessmentPins, rubricVersion: CONTRACT_V2.version, supportManifestDigest: f.histSupportManifestDigest }
        await ctx.db.patch(f.middleResponse._id, {
          assessmentContractVersion: CONTRACT_V2.version,
          assessmentPins: v2Pins,
        })
        await ctx.db.patch(origMiddleResp.assessmentOpportunityId, {
          assessmentContractVersion: CONTRACT_V2.version,
          assessmentPins: v2Pins,
        })
      }
    })
    await f.assertAdmissionAndBriefReady('valid-hist-v2-all-essential-awarded')
    expect(await f.openDependentApplication('valid-hist-v2-all-essential-awarded')).toMatchObject({ status: 'opened' })
  })

  test('#858-4: saved scoring replay and readiness share the committed receipt integrity, identity, and binding verifier (live and after measurement rollback)', async () => {
    const passRun = await publish(CONTRACT_V2, '858-4-receipt', { missEssential: false })
    const opened = await passRun.owner.mutation(api.learnV2Mastery.openIndependentApplication, passRun.request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const accepted = await passRun.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: '858-4-accept-0001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId }, expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' }, confidence: 5,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    const scored = await passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: '858-4-score-0001',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    const rows = await passRun.t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const attempt = (await ctx.db.get(opp.authoritativeAttemptId!))!
      const execution = (await ctx.db.get(attempt.scoringExecutionId!))!
      const response = (await ctx.db.get(accepted.submissionId))!
      const objective = (await ctx.db.get(passRun.ids.objectiveId))!
      const job = (await ctx.db.get(execution.jobId))!
      return { opp, attempt, execution, response, objective, job }
    })

    const readProof = async () => await passRun.t.run(async (ctx) => {
      const attempt = (await ctx.db.get(rows.attempt._id))!
      const response = (await ctx.db.get(rows.response._id))!
      const objective = (await ctx.db.get(rows.objective._id))!
      if (response.scopeKind !== 'v2') throw new Error('Expected v2 response')
      return await readBoundV2ApplicationProof(
        ctx,
        { learningVoidId: passRun.ids.voidId },
        objective,
        attempt,
        response,
        'readiness_pointer',
      )
    })

    // Baseline positive control: both saved replay (live + measurement rollback) and readiness succeed.
    expect(await readProof()).not.toBeNull()
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: `858-4-baseline-key-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { attemptId: rows.attempt._id, scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true

    const assertDisqualifiedEverywhere = async (label: string) => {
      for (const rollback of [false, true]) {
        control.measurement = !rollback
        await expect(passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
          version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: `858-4-disq-${label}-${rollback}`,
        }), `${label} rollback=${rollback}`).rejects.toThrow(/Learn scored result unavailable/)
      }
      control.measurement = true
      expect(await readProof(), `${label} readiness`).toBeNull()
    }

    // 4a: observedIdentity.status -> 'mismatch' fails BOTH saved replay (live + rollback) AND readiness!
    if (rows.execution.observedIdentity.status !== 'verified') throw new Error('Expected verified identity')
    const verifiedIdentity = rows.execution.observedIdentity
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      observedIdentity: { ...verifiedIdentity, status: 'mismatch' },
    }))
    await assertDisqualifiedEverywhere('identity-mismatch')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, { observedIdentity: rows.execution.observedIdentity }))

    // 4b: integrityResult -> 'r5_cascade_invalid_verdict' fails BOTH saved replay (live + rollback) AND readiness!
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, { integrityResult: 'r5_cascade_invalid_verdict' }))
    await assertDisqualifiedEverywhere('integrity-invalid-verdict')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, { integrityResult: rows.execution.integrityResult }))

    // 4c: Tampered frozenConfiguration digest fails BOTH saved replay (live + rollback) AND readiness!
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      frozenConfiguration: { ...rows.execution.frozenConfiguration, digest: `sha256:${'e'.repeat(64)}` },
    }))
    await assertDisqualifiedEverywhere('frozen-config-tampered')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, { frozenConfiguration: rows.execution.frozenConfiguration }))

    // 4d: Colliding R5 guardResponseId === observedIdentity.generationId fails BOTH saved replay (live + rollback) AND readiness!
    const primaryGenId = rows.execution.observedIdentity.generationId!
    await passRun.t.run(async (ctx) => {
      await ctx.db.patch(rows.execution._id, { guardResponseId: primaryGenId })
      await ctx.db.patch(rows.attempt._id, { guardResponseId: primaryGenId })
      await ctx.db.patch(rows.job._id, { guardResponseId: primaryGenId })
    })
    await assertDisqualifiedEverywhere('r5-guard-collision')
    await passRun.t.run(async (ctx) => {
      await ctx.db.patch(rows.execution._id, { guardResponseId: rows.execution.guardResponseId })
      await ctx.db.patch(rows.attempt._id, { guardResponseId: rows.attempt.guardResponseId })
      await ctx.db.patch(rows.job._id, { guardResponseId: rows.job.guardResponseId })
    })

    // 4e (Finding #3): Independent single-field mutations on execution/attempt bindings & request/transport digests
    // fail closed across BOTH saved replay (live + rollback) AND Phase E readiness proof!
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
    }))
    await assertDisqualifiedEverywhere('r5-exec-contract-digest')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      assessmentContractDigest: rows.execution.assessmentContractDigest,
    }))

    if (!rows.attempt.scoringBinding || rows.attempt.scoringBinding.kind !== 'model') {
      throw new Error('Expected model scoringBinding on R5 attempt')
    }
    const origR5AttemptBinding = rows.attempt.scoringBinding
    await passRun.t.run(ctx => ctx.db.patch(rows.attempt._id, {
      scoringBinding: { ...origR5AttemptBinding, requestedModel: 'openai/gpt-4o-mini' },
    }))
    await assertDisqualifiedEverywhere('r5-attempt-requested-model')
    await passRun.t.run(ctx => ctx.db.patch(rows.attempt._id, {
      scoringBinding: rows.attempt.scoringBinding,
    }))

    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      dispatchOrdinal: 2,
    }))
    await assertDisqualifiedEverywhere('r5-exec-dispatch-ordinal')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      dispatchOrdinal: rows.execution.dispatchOrdinal,
    }))

    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      requestDigest: `sha256:${'b'.repeat(64)}`,
    }))
    await assertDisqualifiedEverywhere('r5-exec-request-digest')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      requestDigest: rows.execution.requestDigest,
    }))

    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      transportSettingsDigest: `sha256:${'c'.repeat(64)}`,
    }))
    await assertDisqualifiedEverywhere('r5-exec-transport-settings-digest')
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      transportSettingsDigest: rows.execution.transportSettingsDigest,
    }))

    // 4f: Deleting ONLY the raw response body preserves eligible model readiness proof while STILL verifying transportSettingsDigest!
    const origBody = await passRun.t.run(ctx => ctx.db.query('learnResponseBodies')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', rows.response._id))
      .unique())
    if (!origBody) throw new Error('Expected retained response body on R5 submission')
    await passRun.t.run(ctx => ctx.db.delete(origBody._id))
    expect(await readProof(), 'r5 raw-body-deleted eligible proof stays available').not.toBeNull()
    await passRun.t.run(ctx => ctx.db.patch(rows.execution._id, {
      transportSettingsDigest: `sha256:${'c'.repeat(64)}`,
    }))
    expect(await readProof(), 'r5 raw-body-deleted tampered transportSettingsDigest still blocked').toBeNull()
    await passRun.t.run(async (ctx) => {
      await ctx.db.patch(rows.execution._id, { transportSettingsDigest: rows.execution.transportSettingsDigest })
      const { _id: _omitId, _creationTime: _omitTime, ...restBody } = origBody
      await ctx.db.insert('learnResponseBodies', restBody)
    })

    // Final positive control after restoration: live replay, post-rollback replay, AND readiness all pass again!
    expect(await readProof()).not.toBeNull()
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await passRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1', submissionId: accepted.submissionId, idempotencyKey: `858-4-restored-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { attemptId: rows.attempt._id, scorePercent: 100, feedbackCodes: ['pass'] } })
    }
  })

  test('#858-3b: historical v2 rubric snapshot digest is authenticated against sealed rubric pins across registered Admission, Brief, and treatment Open', async () => {
    const f = await seedThreePassPhaseELadderWithDependent('ladder-rubric-digest')

    // Create a real server-generated ready dependent session to exercise registered Admission (`api.learnV2Teaching.startStudySession`).
    const readyDep = await f.t.run(async (ctx) => {
      const now = Date.now()
      const readySessionId = await ctx.db.insert('studySessions', {
        userId: f.userId,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        studyPlanRevisionId: f.ids.planRevisionId,
        primaryObjectiveId: f.dep.depObjectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now,
        scheduledEndAt: now + HOUR_MS,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
      })
      const readyJobId = await seedGenerationJob(ctx, {
        ...f.ids,
        objectiveId: f.dep.depObjectiveId,
        sessionId: readySessionId,
      }, 'dep-858-3b-ready', { teachingExecutionRef: PHASE_E_EPOCH.ref })
      return { readySessionId, readyJobId }
    })
    simulateProviders(CONTRACT_V2, 'dep-858-3b-ready', false, undefined, 'surface', { tagCounter: { value: 99 } })
    expect(await f.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: f.userId,
      jobId: readyDep.readyJobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    await f.t.run(async (ctx) => {
      const catalog = (await ctx.db.query('learnAssessmentCatalogs')
        .withIndex('by_userId', q => q.eq('userId', f.userId)).unique())!
      const allCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', f.userId).eq('pilotSpaceId', undefined))
        .take(64)
      const refreshedCorpusDigest = await computeMeasurementCorpusDigest(catalog, allCases)
      const refreshedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: refreshedCorpusDigest })
      for (const row of allCases) {
        if (row.usageClass === 'instructional' && row.identityValidationId) {
          await ctx.db.patch(row.identityValidationId, {
            comparedCatalogRevision: catalog.catalogRevision,
            coverageWatermark: catalog.historyCoverageWatermark,
            corpusDigest: refreshedCorpusDigest,
            harnessArtifactDigest: refreshedHarnessDigest,
          })
        }
      }
    })

    const unawardedEssential90 = JSON.stringify([
      { key: 'system-boundary', awarded: false },
      { key: 'equation-setup', awarded: true },
      { key: 'numeric-result', awarded: true },
    ])
    const unawardedEssential40 = JSON.stringify([
      { key: 'system-boundary', awarded: false },
      { key: 'equation-setup', awarded: true },
      { key: 'numeric-result', awarded: false },
    ])

    // Variant 1: Mutating ONLY essentialCriterionKeys on stored rubricSnapshot fails closed across registered Admission, Brief, and treatment Open.
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 90,
      allEssentialCriteriaMet: true,
      criterionResultsJson: unawardedEssential90,
      rubricSnapshot: JSON.stringify({
        ...CONTRACT_V2,
        essentialCriterionKeys: ['equation-setup'],
      }),
    }))
    expect(await f.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: f.contract,
      studySessionId: readyDep.readySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: '858-3b-start-mutated-keys',
    })).toEqual({ status: 'unavailable' })
    await f.assertAllThreeBlocked('hist-v2-mutated-essential-keys-only')

    // Variant 2: Mutating BOTH essentialCriterionKeys AND criterion weights on stored rubricSnapshot fails closed across registered Admission, Brief, and treatment Open.
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 90,
      allEssentialCriteriaMet: true,
      criterionResultsJson: unawardedEssential40,
      rubricSnapshot: JSON.stringify({
        ...CONTRACT_V2,
        criteria: [
          { ...CONTRACT_V2.criteria[0]!, weightPercent: 5 },
          { ...CONTRACT_V2.criteria[1]!, weightPercent: 90 },
          { ...CONTRACT_V2.criteria[2]!, weightPercent: 5 },
        ],
        essentialCriterionKeys: ['equation-setup'],
      }),
    }))
    expect(await f.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: f.contract,
      studySessionId: readyDep.readySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: '858-3b-start-mutated-keys-weights',
    })).toEqual({ status: 'unavailable' })
    await f.assertAllThreeBlocked('hist-v2-mutated-keys-and-weights')

    // Positive control: intact historical v2 rubric snapshot matching sealed rubric digest succeeds across registered Admission, Brief, and treatment Open!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, {
      serverScorePercent: 100,
      allEssentialCriteriaMet: undefined,
      criterionResultsJson: f.middleAttempt.criterionResultsJson,
      rubricSnapshot: JSON.stringify(CONTRACT_V2),
    }))
    expect(await f.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: f.contract,
      studySessionId: readyDep.readySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: '858-3b-start-intact-control',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    await f.assertAdmissionAndBriefReady('hist-v2-intact-rubric-digest-control')
    const open3b = await f.openDependentApplication('hist-v2-intact-rubric-digest-control')
    expect(open3b, JSON.stringify(open3b)).toMatchObject({ status: 'opened' })
  })

  test('#858-4b: deterministic saved receipt verifies verdictDigest during replay (live and rollback) and readiness proof', async () => {
    // Part A: Saved replay (live and post-rollback) on a real deterministic measurement submission.
    const run = await seedColdMeasurementR5Fixture('det-verdict-digest')
    const detBinding = {
      kind: 'deterministic' as const,
      engineVersion: 'learn-v2.det.v1',
      thresholdVersion: 'threshold.v1',
      thresholdPercent: 80 as const,
      transitionVersion: 'learn-v2.mastery-transition.v1' as const,
    }
    const detResponseSpec = { kind: 'numeric' as const, version: 'learn-v2.response-spec.v1', unit: 'm/s' }
    const detPayload = {
      kind: 'numeric' as const,
      expected: 1.5,
      unit: 'm/s',
      absoluteTolerance: 0.01,
      relativeTolerance: 0,
      normalizationVersion: 'normalization.v1',
    }
    await run.t.run(async (ctx) => {
      const opp = (await ctx.db.get(run.coldOpp._id))!
      const assignment = (await ctx.db.get(opp.assignmentId!))!
      if (assignment.status !== 'admitted' || assignment.allocation.kind !== 'three_case') {
        throw new Error('Expected admitted three-case assignment')
      }
      const detPin = await canonicalizeMeasurementItemPins(ctx, run.userId, assignment.allocation.cold, {
        scoringBinding: detBinding,
        responseSpec: detResponseSpec,
        payload: detPayload,
      })
      await ctx.db.patch(assignment._id, {
        scoringBinding: detBinding,
        responseKind: 'numeric',
        allocation: { ...assignment.allocation, cold: detPin },
      })
      await ctx.db.patch(opp._id, {
        scoringBinding: detBinding,
        assessmentPins: { kind: 'measurement', itemPins: detPin },
      })
      if (opp.deliveryGrantId) {
        await ctx.db.patch(opp.deliveryGrantId, { projectionDigest: detPin.promptDigest })
      }
    })

    const accepted = await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-4b-det-accept-0001',
        response: {
          target: { assessmentOpportunityId: run.coldOpp._id },
          expectedRevision: run.coldOpp.revision,
          payload: { kind: 'numeric', value: 1.5, unit: 'm/s' },
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    const scored = await run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-4b-det-score-0001',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    const detRows = await run.t.run(async (ctx) => {
      const opp = (await ctx.db.get(run.coldOpp._id))!
      const attempt = (await ctx.db.get(opp.authoritativeAttemptId!))!
      const execution = (await ctx.db.get(attempt.scoringExecutionId!))!
      const response = (await ctx.db.get(accepted.submissionId))!
      const job = (await ctx.db.get(execution.jobId))!
      return { opp, attempt, execution, response, job }
    })
    expect(detRows.execution.verdict?.verdictDigest).toBe(await privacyDigest(['numeric', true]))

    // Positive control: intact deterministic receipt replays cleanly both live and after measurement rollback.
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-4b-det-replay-ok-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { attemptId: detRows.attempt._id, scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true

    // Tamper ONLY verdictDigest on the deterministic saved receipt -> fails closed on live & rollback replay!
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, {
      verdict: { ...detRows.execution.verdict!, verdictDigest: `sha256:${'d'.repeat(64)}` },
    }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-4b-det-replay-bad-${rollback}`,
      }), `det replay rollback=${rollback}`).rejects.toThrow(/Learn scored result unavailable/)
    }
    control.measurement = true
    expect(await run.t.run(async (ctx) => {
      const execution = (await ctx.db.get(detRows.execution._id))!
      return await verifyCommittedLearnScoringReceipt({
        attempt: detRows.attempt,
        execution,
        job: detRows.job,
        binding: detBinding,
        deterministic: {
          scoringSpec: detPayload,
          payload: { kind: 'numeric', value: 1.5, unit: 'm/s' },
          responseDigest: detRows.response.payloadDigest,
        },
      })
    })).toBe(false)

    // Restore -> replays cleanly again!
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { verdict: detRows.execution.verdict }))

    const assertDetReplayRejected = async (label: string) => {
      for (const rollback of [false, true]) {
        control.measurement = !rollback
        await expect(run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
          version: 'learn-v2.public-api.v1',
          submissionId: accepted.submissionId,
          idempotencyKey: `858-4b-det-${label}-${rollback}`,
        }), `det replay ${label} rollback=${rollback}`).rejects.toThrow(/Learn scored result unavailable/)
      }
      control.measurement = true
    }

    // Finding #2: Removing ONLY attempt.scoringExecutionId (or mismatching measurementStorage.executionId) fails closed live & rollback!
    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, { scoringExecutionId: undefined }))
    await assertDetReplayRejected('missing-scoring-exec-id')
    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, { scoringExecutionId: detRows.attempt.scoringExecutionId }))

    if (!detRows.attempt.measurementStorage) throw new Error('Expected measurementStorage on deterministic cold attempt')
    const decoyDetExecId = await run.t.run(async (ctx) => {
      const { _id: _id, _creationTime: _time, ...copy } = detRows.execution
      return await ctx.db.insert('learnScoringExecutions', copy)
    })
    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, {
      measurementStorage: { ...detRows.attempt.measurementStorage!, executionId: decoyDetExecId },
    }))
    await assertDetReplayRejected('mismatched-ms-exec-id')
    await run.t.run(async (ctx) => {
      await ctx.db.patch(detRows.attempt._id, { measurementStorage: detRows.attempt.measurementStorage })
      await ctx.db.delete(decoyDetExecId)
    })

    // Finding #3 (deterministic replay): Single-field mutations on assessmentContractDigest, attempt.scoringBinding,
    // dispatchOrdinal, requestDigest, transportSettingsDigest, and criterionResultsJson ALL fail closed live & rollback!
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, {
      assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
    }))
    await assertDetReplayRejected('exec-contract-digest')
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, {
      assessmentContractDigest: detRows.execution.assessmentContractDigest,
    }))

    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, {
      scoringBinding: { ...detBinding, engineVersion: 'learn-v2.det.tampered.v9' },
    }))
    await assertDetReplayRejected('attempt-scoring-binding')
    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, {
      scoringBinding: detRows.attempt.scoringBinding,
    }))

    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { dispatchOrdinal: 2 }))
    await assertDetReplayRejected('exec-dispatch-ordinal')
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { dispatchOrdinal: detRows.execution.dispatchOrdinal }))

    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { requestDigest: `sha256:${'b'.repeat(64)}` }))
    await assertDetReplayRejected('exec-request-digest')
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { requestDigest: detRows.execution.requestDigest }))

    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { transportSettingsDigest: `sha256:${'c'.repeat(64)}` }))
    await assertDetReplayRejected('exec-transport-digest')
    await run.t.run(ctx => ctx.db.patch(detRows.execution._id, { transportSettingsDigest: detRows.execution.transportSettingsDigest }))

    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, {
      criterionResultsJson: JSON.stringify([{ key: 'answer', awarded: false }]),
    }))
    await assertDetReplayRejected('contradictory-criterion-results')
    await run.t.run(ctx => ctx.db.patch(detRows.attempt._id, { criterionResultsJson: detRows.attempt.criterionResultsJson }))

    // Positive control after all restorations -> replays cleanly both live and rollback!
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-4b-det-replay-restored-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { attemptId: detRows.attempt._id, scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true

    // Part B: Deterministic saved receipt in Phase E mastery ladder readiness proof across Admission, Brief, and treatment Open.
    const seedDetLadder = async (tag: string) => {
      vi.setSystemTime(BASE_NOW)
      const ladder = await seedThreePassPhaseELadderWithDependent(tag)
      const detLadder = await ladder.t.run(async (ctx) => {
        const now = Date.now()
        const origMiddleResp = (await ctx.db.get(ladder.middleResponse._id))!
        const origMiddleAttempt = (await ctx.db.get(ladder.middleAttempt._id))!
        if (!('assessmentOpportunityId' in origMiddleResp) || origMiddleResp.assessmentPins.kind !== 'session_application') {
          throw new Error('Expected middle session application response')
        }
        const origMiddleOpp = (await ctx.db.get(origMiddleResp.assessmentOpportunityId))!
        const detContractDigest = await privacyDigest(CONTRACT_V1)
        const caseId = origMiddleResp.assessmentPins.caseId
        await ctx.db.patch(caseId, { usageClass: 'measurement_reserved' })
        // Refresh dependent session's novelty corpus digest after changing the prerequisite case's usageClass.
        const catalog = (await ctx.db.query('learnAssessmentCatalogs')
          .withIndex('by_userId', q => q.eq('userId', ladder.userId))
          .unique())!
        const allCases = await ctx.db.query('learnAssessmentCases')
          .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', ladder.userId).eq('pilotSpaceId', undefined))
          .take(64)
        const refreshedCorpusDigest = await computeMeasurementCorpusDigest(catalog, allCases)
        const refreshedHarnessDigest = await measurementDigest({
          policy: MEASUREMENT_NOVELTY_VERSION,
          corpus: refreshedCorpusDigest,
        })
        for (const row of allCases) {
          if (row.usageClass === 'instructional' && row.identityValidationId) {
            await ctx.db.patch(row.identityValidationId, {
              comparedCatalogRevision: catalog.catalogRevision,
              coverageWatermark: catalog.historyCoverageWatermark,
              corpusDigest: refreshedCorpusDigest,
              harnessArtifactDigest: refreshedHarnessDigest,
            })
          }
        }
        const contentHash = await measurementDigest(`Deterministic ladder source snapshot text (${tag}).`)
        const sourceRevision = `det-ladder-src-${tag}.v1`
        await ctx.db.patch(ladder.ids.sourceSnapshotId, { contentHash, sourceRevision })
        const excerpt = (await ctx.db.get(ladder.ids.sourceExcerptId))!
        const excerptDigest = await privacyDigest(excerpt.excerpt)
        const locatorDigest = await privacyDigest(excerpt.locator)

        const familyId = await ctx.db.insert('learnMeasurementFamilies', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          familyKey: `det-readiness-family-${tag}`,
          revision: 1,
          recordRevision: 1,
          equivalenceVersion: 'equivalence.v1',
          equivalenceDescriptor: {
            operation: 'compute', contentCoverage: 'momentum', transferDemand: 'near',
            responseModality: 'numeric', scoreScale: 'percent_0_100', criteriaDigest: detContractDigest,
            thresholdVersion: 'threshold.v1', rationale: 'Deterministic ladder readiness fixture', difficultyPrior: 'medium',
          },
          coreFormCount: 3,
          totalFormCount: 3,
          validationArtifactDigest: detContractDigest,
          status: 'quarantined',
          reasonCode: 'fixture',
        })
        const detJobId = await ctx.db.insert('learnJobs', {
          userId: ladder.userId,
          teachingExecutionRef: PHASE_E_EPOCH.ref,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          type: 'sealed_response_scoring',
          status: 'succeeded',
          revision: 2,
          idempotencyKey: `858-4b-det-ladder-job-${tag}`,
          submissionId: origMiddleResp._id,
          assessmentOpportunityId: origMiddleResp.assessmentOpportunityId,
          requestFingerprint: origMiddleResp.payloadDigest,
          scoringBinding: detBinding,
          attempts: 1,
          createdAt: now,
          updatedAt: now,
        })
        const promptText = `Compute coupled speed in m/s (${tag}).`
        const promptDigest = await privacyDigest({ prompt: promptText, declaredStimulus: null, responseSpec: detResponseSpec })
        const scoringSpecDigest = await privacyDigest({
          payload: detPayload,
          referenceSolution: '1.5 m/s',
          derivation: 'Conservation of momentum',
          scoringBinding: detBinding,
        })
        const itemId = await ctx.db.insert('learnMeasurementItems', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          familyId,
          familyRevision: 1,
          itemKey: `det-readiness-item-${tag}`,
          revision: 1,
          caseId,
          formLabel: 'A',
          reserve: false,
          prompt: promptText,
          promptDigest,
          responseSpec: detResponseSpec,
          scoringSpecRevision: 1,
          scoringSpecDigest,
          generatorVersion: 'fixture.v1',
          generationJobId: detJobId,
          inputDigest: detContractDigest,
          catalogRevision: 1,
          supportManifestDigest: detContractDigest,
          status: 'candidate',
        })
        const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          itemId,
          revision: 1,
          digest: scoringSpecDigest,
          payload: detPayload,
          referenceSolution: '1.5 m/s',
          derivation: 'Conservation of momentum',
          scoringBinding: detBinding,
        })
        const claimText = 'Momentum conservation determines the coupled speed.'
        const claimDigest = await privacyDigest(claimText)
        const measClaimId = await ctx.db.insert('learnMeasurementClaims', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          itemId,
          scoringSpecId,
          order: 0,
          part: 'solution',
          claim: claimText,
          claimDigest,
          revision: 1,
        })
        const supportBase = {
          sourceSnapshotId: ladder.ids.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceContentHash: contentHash,
          sourceRevision,
          sourceExcerptId: excerpt._id,
          excerptDigest,
          locatorDigest,
          supportRevision: 1,
          rightsStatus: 'permitted' as const,
          accessStatus: 'available' as const,
          conflictStatus: 'none' as const,
          entailment: 'entailed' as const,
          verifierVersion: 'det.ladder-verifier.v1',
          verifierModel: 'deterministic-fixture',
        }
        const supportDigest = await privacyDigest(supportBase)
        const measSupportId = await ctx.db.insert('learnMeasurementSupports', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          itemId,
          scoringSpecId,
          claimId: measClaimId,
          ...supportBase,
          supportDigest,
        })
        const measSupportDoc = (await ctx.db.get(measSupportId))!
        const detSupportManifestDigest = await privacyDigest([{
          order: 0,
          part: 'solution',
          claim: claimText,
          claimDigest,
          revision: 1,
          supports: [measurementSupportPins(measSupportDoc)],
        }])
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          userId: ladder.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          subject: { kind: 'item', itemId },
          subjectRevision: 1,
          subjectDigest: promptDigest,
          check: 'publication',
          decision: 'pass',
          reasonCode: 'fixture',
          validatorVersion: 'validator.v1',
          validatorModel: null,
          promptVersion: 'validation.v1',
          harnessArtifactDigest: detContractDigest,
          comparedCatalogRevision: 1,
          corpusDigest: detContractDigest,
          coverageWatermark: 'coverage',
        })
        await ctx.db.patch(familyId, { validationId, status: 'provisional_equivalent' })
        await ctx.db.patch(itemId, {
          scoringSpecId,
          publicationValidationId: validationId,
          supportManifestDigest: detSupportManifestDigest,
          status: 'published',
        })
        const detAssessmentPins = {
          kind: 'measurement' as const,
          itemPins: {
            itemId,
            itemRevision: 1,
            promptDigest,
            caseId,
            familyId,
            familyRevision: 1,
            formLabel: 'A',
            equivalenceVersion: 'equivalence.v1',
            noveltyPolicyVersion: 'novelty.v1',
            scoringSpecId,
            scoringSpecRevision: 1,
            scoringSpecDigest,
            supportManifestDigest: detSupportManifestDigest,
            publicationValidationId: validationId,
          },
        }
        const detAnswerPayload = { kind: 'numeric' as const, value: 1.5, unit: 'm/s' }
        const detAnswerDigest = await privacyDigest(detAnswerPayload)
        const detRequestBytes = new TextEncoder().encode('{"kind":"numeric","unit":"m/s","value":1.5}').byteLength
        const body = (await ctx.db.query('learnResponseBodies')
          .withIndex('by_userId_and_submissionId', q => q.eq('userId', ladder.userId).eq('submissionId', origMiddleResp._id))
          .unique())!
        await ctx.db.patch(body._id, {
          payload: detAnswerPayload,
          payloadDigest: detAnswerDigest,
          payloadBytes: detRequestBytes,
        })
        await ctx.db.patch(detJobId, { requestFingerprint: detAnswerDigest })
        const detVerdict = {
          criterionResults: [{ key: 'answer', awarded: true }],
          misconceptionTags: [],
          scorePercent: 100,
          responseDigest: detAnswerDigest,
          verdictDigest: await privacyDigest(['numeric', true]),
        }
        const detBindingDigest = await privacyDigest(detBinding)
        const detBindingSnapshot = JSON.stringify({
          engineVersion: detBinding.engineVersion,
          kind: detBinding.kind,
          thresholdPercent: detBinding.thresholdPercent,
          thresholdVersion: detBinding.thresholdVersion,
          transitionVersion: detBinding.transitionVersion,
        })
        const committedAt = origMiddleAttempt.scoreCommittedAt ?? now
        const dispatchedAt = Math.min(now, committedAt)
        const detRequestDigest = await privacyDigest([detAnswerDigest, detAssessmentPins])
        const detExecId = await ctx.db.insert('learnScoringExecutions', {
          userId: ladder.userId,
          teachingExecutionRef: PHASE_E_EPOCH.ref,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: dispatchedAt,
          learningVoidId: ladder.ids.voidId,
          blueprintRevisionId: ladder.ids.blueprintRevisionId,
          objectiveId: ladder.ids.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          assessmentOpportunityId: origMiddleResp.assessmentOpportunityId,
          submissionId: origMiddleResp._id,
          jobId: detJobId,
          dispatchOrdinal: 1,
          leaseIdentityHash: detBindingDigest,
          dispatchedAt,
          responseDigest: detAnswerDigest,
          assessmentPins: detAssessmentPins,
          scoringBinding: detBinding,
          frozenConfiguration: { digest: detBindingDigest, snapshot: detBindingSnapshot },
          requestDigest: detRequestDigest,
          requestBytes: detRequestBytes,
          transportSettingsDigest: detBindingDigest,
          observedIdentity: { status: 'deterministic', engineVersion: detBinding.engineVersion },
          outcome: 'validated',
          verdict: detVerdict,
          usage: null,
          integrityResult: 'verified',
          authoritativeAttemptId: origMiddleAttempt._id,
          committedAt,
        })
        await ctx.db.patch(origMiddleOpp._id, {
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          assessmentPins: detAssessmentPins,
          scoringBinding: detBinding,
          scoringJobId: detJobId,
          authoritativeAttemptId: origMiddleAttempt._id,
          submissionId: origMiddleResp._id,
          phase: 'scored_pass',
        })
        await ctx.db.patch(origMiddleResp._id, {
          assessmentContractVersion: CONTRACT_V1.version,
          assessmentContractDigest: detContractDigest,
          assessmentPins: detAssessmentPins,
          scoringBinding: detBinding,
          payloadDigest: detAnswerDigest,
        })
        await ctx.db.patch(origMiddleAttempt._id, {
          rubricSnapshot: undefined,
          rubricVersion: undefined,
          assessmentPins: detAssessmentPins,
          scoringBinding: detBinding,
          scoringExecutionId: detExecId,
          scorerVersion: detBinding.engineVersion,
          requestedScorerModel: null,
          returnedScorerModel: null,
          requestFingerprint: detAnswerDigest,
          serverScorePercent: 100,
          allEssentialCriteriaMet: undefined,
          criterionResultsJson: JSON.stringify(detVerdict.criterionResults),
          scoreCommittedAt: committedAt,
        })
        for (const link of ladder.middleLinks) {
          if (link.dependency.kind === 'snapshot') {
            await ctx.db.patch(link._id, {
              dependency: { ...link.dependency, supportManifestDigest: detSupportManifestDigest },
            })
          }
        }
        return {
          detExecId,
          detVerdict,
          detAssessmentPins,
          detRequestDigest,
          detBindingDigest,
          detContractDigest,
          itemId,
          promptText,
          measSupportId,
          origVerifierVersion: supportBase.verifierVersion,
          bodyId: body._id,
        }
      })
      return { ladder, detLadder }
    }

    const { ladder, detLadder } = await seedDetLadder('det-readiness-verdict')

    // Positive control: intact deterministic receipt passes Admission & Brief!
    await ladder.assertAdmissionAndBriefReady('det-readiness-intact-control')

    // Mutate ONLY verdictDigest on the deterministic saved receipt -> fails closed across Admission, Brief, and treatment Open!
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, {
      verdict: { ...detLadder.detVerdict, verdictDigest: `sha256:${'d'.repeat(64)}` },
    }))
    await ladder.assertAllThreeBlocked('det-readiness-tampered-verdict-digest')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { verdict: detLadder.detVerdict }))

    // Finding #3 (deterministic ladder): dispatchOrdinal, requestDigest, transportSettingsDigest,
    // assessmentContractDigest, attempt.scoringBinding, and contradictory attempt.criterionResultsJson ALL fail closed!
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { dispatchOrdinal: 2 }))
    await ladder.assertAllThreeBlocked('det-ladder-dispatch-ordinal')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { dispatchOrdinal: 1 }))

    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { requestDigest: `sha256:${'b'.repeat(64)}` }))
    await ladder.assertAllThreeBlocked('det-ladder-request-digest')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { requestDigest: detLadder.detRequestDigest }))

    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { transportSettingsDigest: `sha256:${'c'.repeat(64)}` }))
    await ladder.assertAllThreeBlocked('det-ladder-transport-digest')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { transportSettingsDigest: detLadder.detBindingDigest }))

    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { assessmentContractDigest: `sha256:${'a'.repeat(64)}` }))
    await ladder.assertAllThreeBlocked('det-ladder-exec-contract-digest')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { assessmentContractDigest: detLadder.detContractDigest }))

    await ladder.t.run(ctx => ctx.db.patch(ladder.middleAttempt._id, {
      criterionResultsJson: JSON.stringify([{ key: 'answer', awarded: false }]),
    }))
    await ladder.assertAllThreeBlocked('det-ladder-contradictory-criterion-results')
    await ladder.t.run(ctx => ctx.db.patch(ladder.middleAttempt._id, {
      criterionResultsJson: JSON.stringify(detLadder.detVerdict.criterionResults),
    }))

    // Finding #4B (deterministic ladder live measurement evidence & support manifest):
    // Changing ONLY support verifierVersion, measurement prompt, or attempt scoringSpecDigest fails closed across Admission, Brief, and Open!
    await ladder.t.run(ctx => ctx.db.patch(detLadder.measSupportId, { verifierVersion: 'tampered.verifier.v9' }))
    await ladder.assertAllThreeBlocked('det-ladder-support-verifier-version-drift')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.measSupportId, { verifierVersion: detLadder.origVerifierVersion }))

    await ladder.t.run(ctx => ctx.db.patch(detLadder.itemId, { prompt: 'Tampered measurement prompt text.' }))
    await ladder.assertAllThreeBlocked('det-ladder-measurement-prompt-drift')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.itemId, { prompt: detLadder.promptText }))

    await ladder.t.run(ctx => ctx.db.patch(ladder.middleAttempt._id, {
      assessmentPins: {
        kind: 'measurement',
        itemPins: {
          ...detLadder.detAssessmentPins.itemPins,
          scoringSpecDigest: `sha256:${'9'.repeat(64)}`,
        },
      },
    }))
    await ladder.assertAllThreeBlocked('det-ladder-attempt-scoring-spec-digest-drift')
    await ladder.t.run(ctx => ctx.db.patch(ladder.middleAttempt._id, {
      assessmentPins: detLadder.detAssessmentPins,
    }))

    // Finding #4A (raw-body-deleted preservation vs registered purgeResponseCopies):
    // Deleting ONLY the raw response body preserves eligible deterministic ladder readiness across Admission, Brief, AND Open!
    await ladder.t.run(ctx => ctx.db.delete(detLadder.bodyId))
    await ladder.assertAdmissionAndBriefReady('det-readiness-raw-body-deleted-preserved')
    // Even without the raw body, tampering verdictDigest STILL fails closed!
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, {
      verdict: { ...detLadder.detVerdict, verdictDigest: `sha256:${'d'.repeat(64)}` },
    }))
    await ladder.assertAllThreeBlocked('det-raw-body-deleted-tampered-verdict-digest')
    await ladder.t.run(ctx => ctx.db.patch(detLadder.detExecId, { verdict: detLadder.detVerdict }))

    // Positive control: raw-body-deleted eligible deterministic ladder opens cleanly across Admission, Brief, AND Open!
    await ladder.assertAdmissionAndBriefReady('det-readiness-restored-control')
    const open4b = await ladder.openDependentApplication('det-readiness-restored-control')
    expect(open4b, JSON.stringify(open4b)).toMatchObject({ status: 'opened' })

    // Paired negative control: registered purgeResponseCopies (explicit invalidation/exclusion/redaction markers)
    // MUST fail closed across Admission, Brief, AND Open (`prerequisites_not_ready`)!
    const purgeRun = await seedDetLadder('det-readiness-purge')
    await purgeRun.ladder.assertAdmissionAndBriefReady('det-purge-before-control')
    await purgeRun.ladder.t.mutation(internal.learnV2Retention.purgeResponseCopies, {
      userId: purgeRun.ladder.userId,
      submissionId: purgeRun.ladder.middleResponse._id,
    })
    await purgeRun.ladder.t.finishAllScheduledFunctions(vi.runAllTimers)
    await purgeRun.ladder.assertAllThreeBlocked('det-ladder-after-purge-response-copies')
  })

  test('#858-B1: pre-commit receipt integrity fails closed with ZERO persisted scoring writes in both ordinary and treatment transactions', async () => {
    // Part A: Ordinary transaction — mutating ONLY requestDigest on a validated, uncommitted R5 execution
    // MUST reject BEFORE committing scored_pass, authoritative attempt, or score fact!
    const ordRun = await publish(CONTRACT_V2, '858-b1-ord', { missEssential: false })
    const ordOpened = await ordRun.owner.mutation(api.learnV2Mastery.openIndependentApplication, ordRun.request)
    if (ordOpened.status !== 'opened') throw new Error(JSON.stringify(ordOpened))
    const ordAccepted = await ordRun.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b1-ord-accept-0001',
        response: {
          target: { assessmentOpportunityId: ordOpened.assessmentOpportunityId },
          expectedRevision: ordOpened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' },
          confidence: 5,
        },
      },
    })
    if (ordAccepted.kind !== 'accepted') throw new Error(JSON.stringify(ordAccepted))

    const ordRes = await ordRun.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: ordAccepted.submissionId,
    })
    if (ordRes.kind !== 'acquired') throw new Error(JSON.stringify(ordRes))
    const ordInput = await ordRun.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: ordAccepted.submissionId,
    })
    const { service: ordSvc, prepared: ordPrep } = await prepareSavedLearnModelScoring(ordInput, {
      dispatchedAt: Date.now(),
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(ordRes.leaseToken),
    })
    const ordExecId = await ordRun.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: ordAccepted.submissionId,
      receiptJson: JSON.stringify(ordPrep.receipt),
    })
    const ordDispatch = await ordSvc.dispatch(ordPrep)
    expect(await ordRun.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId: ordExecId,
      resultJson: JSON.stringify(ordDispatch),
    })).toBe(true)

    const origOrdRequestDigest = (await ordRun.t.run(ctx => ctx.db.get(ordExecId)))!.requestDigest
    await ordRun.t.run(ctx => ctx.db.patch(ordExecId, { requestDigest: `sha256:${'e'.repeat(64)}` }))

    // Variant (ordinary): registered scoreMasterySubmission AND direct commitSealedMasteryAttempt both fail closed
    // with ZERO persisted scoring writes!
    await expect(ordRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: ordAccepted.submissionId,
      idempotencyKey: '858-b1-ord-score-tampered',
    })).rejects.toThrow(/Learn verified receipt required/)

    await expect(ordRun.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: ordAccepted.submissionId,
      executionId: ordExecId,
    })).rejects.toThrow(/Learn verified receipt required/)

    const ordAfterTampered = await ordRun.t.run(async (ctx) => {
      const opp = (await ctx.db.get(ordOpened.assessmentOpportunityId))!
      const job = (await ctx.db.get(opp.scoringJobId!))!
      const exec = (await ctx.db.get(ordExecId))!
      const attempts = await ctx.db.query('masteryAttempts').collect()
      const scoreFacts = (await ctx.db.query('learnMeasurementReportFacts').collect())
        .filter(row => row.fact.kind === 'score')
      return { opp, job, exec, attempts, scoreFacts }
    })
    expect(ordAfterTampered.opp.phase).toBe('scoring_pending')
    expect(ordAfterTampered.opp.authoritativeAttemptId).toBeUndefined()
    expect(ordAfterTampered.job.status).toBe('running')
    expect(ordAfterTampered.exec.authoritativeAttemptId).toBeUndefined()
    expect(ordAfterTampered.attempts).toHaveLength(0)
    expect(ordAfterTampered.scoreFacts).toHaveLength(0)

    // Positive control (ordinary): restoring requestDigest commits cleanly via registered scoreMasterySubmission.
    await ordRun.t.run(ctx => ctx.db.patch(ordExecId, { requestDigest: origOrdRequestDigest }))
    expect(await ordRun.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: ordAccepted.submissionId,
      idempotencyKey: '858-b1-ord-score-restored',
    })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // Part B: Treatment transaction — mutating ONLY requestDigest on a validated, uncommitted treatment R5 execution
    // MUST reject BEFORE committing scored_pass, authoritative attempt, or score fact!
    const txRun = await publish(CONTRACT_V2, '858-b1-tx', { treatment: true, missEssential: false })
    const txOpened = await txRun.t.run(ctx => openIndependentApplicationForOwner(
      ctx,
      OWNER.tokenIdentifier,
      txRun.request,
      createVersionedTeachingTxGuard(contract),
    ))
    if (txOpened.status !== 'opened') throw new Error(JSON.stringify(txOpened))
    const txAccepted = await txRun.owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b1-tx-accept-0001',
        response: {
          target: { assessmentOpportunityId: txOpened.assessmentOpportunityId },
          expectedRevision: txOpened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' },
          confidence: 5,
        },
      },
    })
    if (txAccepted.status !== 'ok' || txAccepted.receipt.kind !== 'accepted') throw new Error(JSON.stringify(txAccepted))
    const txSubId = txAccepted.receipt.submissionId as Id<'learnResponses'>

    const txBegin = await txRun.owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
      action: 'begin',
      contract,
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: txSubId,
    })
    if (txBegin.kind !== 'acquired') throw new Error(JSON.stringify(txBegin))
    const txInputRes = await txRun.owner.query(internal.learnV2Teaching.getTreatmentSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: txSubId,
    })
    if (txInputRes.kind !== 'ready') throw new Error(JSON.stringify(txInputRes))
    const txInput = JSON.parse(txInputRes.payloadJson)
    const { service: txSvc, prepared: txPrep } = await prepareSavedLearnModelScoring(txInput, {
      dispatchedAt: Date.now(),
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(txBegin.leaseToken),
    })
    const txReg = await txRun.owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
      action: 'register',
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: txSubId,
      receiptJson: JSON.stringify(txPrep.receipt),
    })
    if (txReg.kind !== 'registered') throw new Error(JSON.stringify(txReg))
    const txDispatch = await txSvc.dispatch(txPrep)
    const txRec = await txRun.owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
      action: 'record_receipt',
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId: txReg.executionId,
      resultJson: JSON.stringify(txDispatch),
    })
    expect(txRec).toEqual({ kind: 'recorded', verified: true })

    const origTxRequestDigest = (await txRun.t.run(ctx => ctx.db.get(txReg.executionId)))!.requestDigest
    await txRun.t.run(ctx => ctx.db.patch(txReg.executionId, { requestDigest: `sha256:${'f'.repeat(64)}` }))

    // Variant (treatment): registered treatment scoreMasterySubmission AND direct treatment commit both fail closed
    // with ZERO persisted scoring writes!
    await expect(txRun.owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract,
      version: 'learn-v2.public-api.v1',
      submissionId: txSubId,
      idempotencyKey: '858-b1-tx-score-tampered',
    })).rejects.toThrow(/Learn verified receipt required/)

    await expect(txRun.owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
      action: 'commit',
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: txSubId,
      executionId: txReg.executionId,
    })).rejects.toThrow(/Learn verified receipt required/)

    const txAfterTampered = await txRun.t.run(async (ctx) => {
      const opp = (await ctx.db.get(txOpened.assessmentOpportunityId))!
      const job = (await ctx.db.get(opp.scoringJobId!))!
      const exec = (await ctx.db.get(txReg.executionId))!
      const attempts = await ctx.db.query('masteryAttempts').collect()
      const scoreFacts = (await ctx.db.query('learnMeasurementReportFacts').collect())
        .filter(row => row.fact.kind === 'score')
      return { opp, job, exec, attempts, scoreFacts }
    })
    expect(txAfterTampered.opp.phase).toBe('scoring_pending')
    expect(txAfterTampered.opp.authoritativeAttemptId).toBeUndefined()
    expect(txAfterTampered.job.status).toBe('running')
    expect(txAfterTampered.exec.authoritativeAttemptId).toBeUndefined()
    expect(txAfterTampered.attempts).toHaveLength(0)
    expect(txAfterTampered.scoreFacts).toHaveLength(0)

    // Positive control (treatment): restoring requestDigest commits cleanly via registered treatment scoreMasterySubmission.
    await txRun.t.run(ctx => ctx.db.patch(txReg.executionId, { requestDigest: origTxRequestDigest }))
    expect(await txRun.owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract,
      version: 'learn-v2.public-api.v1',
      submissionId: txSubId,
      idempotencyKey: '858-b1-tx-score-restored',
    })).toMatchObject({ status: 'ok', scoring: { status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } } })
  })

  test('#858-B2: cold scoring rejects detached assessment scope (spec contract digest, spec objective, item blueprintRecordRevision) across dispatch, replay, and rollback', async () => {
    const run = await seedColdMeasurementR5Fixture('858-b2-scope')
    const { t, owner, ids, coldOpp, itemPins } = run
    const origSpec = (await t.run(ctx => ctx.db.get(itemPins.scoringSpecId)))!
    const origItem = (await t.run(ctx => ctx.db.get(itemPins.itemId)))!

    // Acceptance rejects mismatched spec.assessmentContractDigest.
    await t.run(ctx => ctx.db.patch(origSpec._id, { assessmentContractDigest: `sha256:${'c'.repeat(64)}` }))
    expect(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b2-accept-bad-spec-digest',
        response: {
          target: { assessmentOpportunityId: coldOpp._id },
          expectedRevision: coldOpp.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Final speed is 1 m/s.' },
        },
      },
    })).toMatchObject({ kind: 'rejected' })
    await t.run(ctx => ctx.db.patch(origSpec._id, { assessmentContractDigest: origSpec.assessmentContractDigest }))

    // Positive control: accept with intact scope.
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b2-accept-ok-0001',
        response: {
          target: { assessmentOpportunityId: coldOpp._id },
          expectedRevision: coldOpp.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Final speed is 1 m/s.' },
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    // Variant 2a: AFTER sealing, mutating ONLY spec.assessmentContractDigest MUST fail closed with ZERO provider dispatches!
    await t.run(ctx => ctx.db.patch(origSpec._id, { assessmentContractDigest: `sha256:${'c'.repeat(64)}` }))
    const blockedFetch = vi.spyOn(globalThis, 'fetch')
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b2-score-bad-spec-digest',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(blockedFetch).not.toHaveBeenCalled()
    expect((await t.run(ctx => ctx.db.get(coldOpp._id)))?.authoritativeAttemptId).toBeUndefined()
    blockedFetch.mockRestore()

    // Positive control: restore spec.assessmentContractDigest -> cold scoring dispatches cleanly and returns 100%.
    await t.run(ctx => ctx.db.patch(origSpec._id, { assessmentContractDigest: origSpec.assessmentContractDigest }))
    const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b2-score-ok-0001',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // Variant 2b: mutating ONLY spec.objectiveId or item.blueprintRecordRevision fails closed on BOTH live replay AND rollback!
    const altObjectiveId = await t.run(ctx => ctx.db.insert('learnObjectives', {
      userId: run.userId,
      blueprintRevisionId: ids.blueprintRevisionId,
      order: 9,
      title: 'Detached Objective',
      capability: 'Unrelated objective',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: CONTRACT_V2,
    }))

    await t.run(ctx => ctx.db.patch(origSpec._id, { objectiveId: altObjectiveId }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b2-replay-spec-obj-${rollback}`,
      }), `spec.objectiveId rollback=${rollback}`).rejects.toThrow(/Learn scoring evidence unavailable/)
    }
    control.measurement = true
    await t.run(ctx => ctx.db.patch(origSpec._id, { objectiveId: origSpec.objectiveId }))

    await t.run(ctx => ctx.db.patch(origItem._id, { blueprintRecordRevision: origItem.blueprintRecordRevision + 1 }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b2-replay-item-bpr-${rollback}`,
      }), `item.blueprintRecordRevision rollback=${rollback}`).rejects.toThrow(/Learn scoring evidence unavailable/)
    }
    control.measurement = true
    await t.run(ctx => ctx.db.patch(origItem._id, { blueprintRecordRevision: origItem.blueprintRecordRevision }))

    // Positive control: restored scope replays cleanly both live and after rollback.
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b2-replay-restored-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true
  })

  test('#858-B3: historical ladder proof binds prompt, opportunity validity, response digest, blueprintRecordRevision, teaching ref, chronological order, and deterministic prerequisite objective', async () => {
    // Part A: Historical ladder proof pins across registered startStudySession, Admission, Brief, and Open.
    const f = await seedThreePassPhaseELadderWithDependent('858-b3-hist')
    const readyDep = await f.t.run(async (ctx) => {
      const now = Date.now()
      const readySessionId = await ctx.db.insert('studySessions', {
        userId: f.userId,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        studyPlanRevisionId: f.ids.planRevisionId,
        primaryObjectiveId: f.dep.depObjectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + HOUR_MS,
        scheduledEndAt: now + 2 * HOUR_MS,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
      })
      const readyJobId = await seedGenerationJob(ctx, {
        ...f.ids,
        objectiveId: f.dep.depObjectiveId,
        sessionId: readySessionId,
      }, 'dep-ready-858-b3', { teachingExecutionRef: PHASE_E_EPOCH.ref })
      return { readySessionId, readyJobId }
    })
    simulateProviders(CONTRACT_V2, 'dep-ready-858-b3', false, undefined, 'surface')
    expect(await f.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: f.userId,
      jobId: readyDep.readyJobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    await f.t.run(async (ctx) => {
      const catalog = (await ctx.db.query('learnAssessmentCatalogs')
        .withIndex('by_userId', q => q.eq('userId', f.userId)).unique())!
      const allCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', f.userId).eq('pilotSpaceId', undefined))
        .take(64)
      const refreshedCorpusDigest = await computeMeasurementCorpusDigest(catalog, allCases)
      const refreshedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: refreshedCorpusDigest })
      for (const row of allCases) {
        if (row.usageClass === 'instructional' && row.identityValidationId) {
          await ctx.db.patch(row.identityValidationId, {
            comparedCatalogRevision: catalog.catalogRevision,
            coverageWatermark: catalog.historyCoverageWatermark,
            corpusDigest: refreshedCorpusDigest,
            harnessArtifactDigest: refreshedHarnessDigest,
          })
        }
      }
    })

    const origPromptBlock = (await f.t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', f.userId).eq('sessionContentId', f.middleContent._id))
      .collect())).find(b => b.kind === 'independent_application' || b.kind === 'transfer_challenge')!
    if (!('assessmentOpportunityId' in f.middleResponse)) throw new Error('Expected middle opportunity response')
    const middleOppId = f.middleResponse.assessmentOpportunityId
    const origMiddleOpp = (await f.t.run(ctx => ctx.db.get(middleOppId)))!
    const origMiddleResp = (await f.t.run(ctx => ctx.db.get(f.middleResponse._id)))!
    if (origMiddleResp.scopeKind !== 'v2') throw new Error('Expected v2 middle response')
    const ladderRecord = (await f.t.run(ctx => getMasteryLadderStateForScope(
      ctx,
      f.userId,
      f.ids.blueprintRevisionId,
      f.ids.objectiveId,
    ))).record!

    // 3a: Changing ONLY the historical prompt block MUST block startStudySession, Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(origPromptBlock._id, { content: 'Tampered historical prompt text.' }))
    expect(await f.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: f.contract,
      studySessionId: readyDep.readySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: '858-b3-start-tampered-prompt',
    })).toEqual({ status: 'unavailable' })
    await f.assertAllThreeBlocked('hist-prompt-mutated')
    await f.t.run(ctx => ctx.db.patch(origPromptBlock._id, { content: origPromptBlock.content }))

    // 3b: Invalidating ONLY the historical opportunity MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(middleOppId, {
      evidenceStatus: 'evidence_unavailable',
      invalidatedAt: BASE_NOW + 2 * HOUR_MS,
    }))
    await f.assertAllThreeBlocked('hist-opportunity-invalidated')
    await f.t.run(ctx => ctx.db.patch(middleOppId, {
      evidenceStatus: origMiddleOpp.evidenceStatus,
      invalidatedAt: origMiddleOpp.invalidatedAt,
    }))

    // 3c: Changing ONLY response payloadDigest MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(f.middleResponse._id, { payloadDigest: `sha256:${'7'.repeat(64)}` }))
    await f.assertAllThreeBlocked('hist-response-digest-mutated')
    await f.t.run(ctx => ctx.db.patch(f.middleResponse._id, { payloadDigest: origMiddleResp.payloadDigest }))

    // 3d: Changing ONLY response blueprintRecordRevision MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(f.middleResponse._id, { blueprintRecordRevision: 2 }))
    await f.assertAllThreeBlocked('hist-blueprint-record-revision-mutated')
    await f.t.run(ctx => ctx.db.patch(f.middleResponse._id, { blueprintRecordRevision: origMiddleResp.blueprintRecordRevision }))

    // 3e: Reversing ONLY basis chronological order MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(ladderRecord._id, {
      independentBasis: [...ladderRecord.independentBasis].reverse(),
    }))
    await f.assertAllThreeBlocked('hist-basis-order-reversed')
    await f.t.run(ctx => ctx.db.patch(ladderRecord._id, {
      independentBasis: ladderRecord.independentBasis,
    }))

    // 3f: Removing ONLY historical content teachingExecutionRef MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(f.middleContent._id, { teachingExecutionRef: undefined }))
    await f.assertAllThreeBlocked('hist-content-teaching-ref-removed')
    await f.t.run(ctx => ctx.db.patch(f.middleContent._id, { teachingExecutionRef: f.middleContent.teachingExecutionRef }))

    // Positive control (Part A): restored historical ladder passes startStudySession, Admission, Brief, and Open!
    expect(await f.owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: f.contract,
      studySessionId: readyDep.readySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: '858-b3-start-restored-ok',
    })).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })
    await f.assertAdmissionAndBriefReady('hist-restored-control')
    expect(await f.openDependentApplication('hist-restored-control')).toMatchObject({ status: 'opened' })

    // Part B: Deterministic ladder fixture with scoringSpec pointing at the DEPENDENT objective MUST fail closed!
    vi.setSystemTime(BASE_NOW)
    const detBase = await seedThreePassPhaseELadderWithDependent('858-b3-det-obj')
    const detBinding = {
      kind: 'deterministic' as const,
      engineVersion: 'learn-v2.det.v1',
      thresholdVersion: 'threshold.v1',
      thresholdPercent: 80 as const,
      transitionVersion: 'learn-v2.mastery-transition.v1' as const,
    }
    const detResponseSpec = { kind: 'numeric' as const, version: 'learn-v2.response-spec.v1', unit: 'm/s' }
    const detPayload = {
      kind: 'numeric' as const,
      expected: 1.5,
      unit: 'm/s',
      absoluteTolerance: 0.01,
      relativeTolerance: 0,
      normalizationVersion: 'normalization.v1',
    }
    const detSpecId = await detBase.t.run(async (ctx) => {
      const now = Date.now()
      const origResp = (await ctx.db.get(detBase.middleResponse._id))!
      const origAtt = (await ctx.db.get(detBase.middleAttempt._id))!
      if (!('assessmentOpportunityId' in origResp) || origResp.assessmentPins.kind !== 'session_application') {
        throw new Error('Expected session_application response')
      }
      const detContractDigest = await privacyDigest(CONTRACT_V1)
      const caseId = origResp.assessmentPins.caseId
      await ctx.db.patch(caseId, { usageClass: 'measurement_reserved' })
      const catalog = (await ctx.db.query('learnAssessmentCatalogs')
        .withIndex('by_userId', q => q.eq('userId', detBase.userId)).unique())!
      const allCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', detBase.userId).eq('pilotSpaceId', undefined))
        .take(64)
      const refreshedCorpusDigest = await computeMeasurementCorpusDigest(catalog, allCases)
      const refreshedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: refreshedCorpusDigest })
      for (const row of allCases) {
        if (row.usageClass === 'instructional' && row.identityValidationId) {
          await ctx.db.patch(row.identityValidationId, {
            comparedCatalogRevision: catalog.catalogRevision,
            coverageWatermark: catalog.historyCoverageWatermark,
            corpusDigest: refreshedCorpusDigest,
            harnessArtifactDigest: refreshedHarnessDigest,
          })
        }
      }
      const contentHash = await measurementDigest('Deterministic obj-scope fixture snapshot.')
      const sourceRevision = 'det-obj-src.v1'
      await ctx.db.patch(detBase.ids.sourceSnapshotId, { contentHash, sourceRevision })
      const excerpt = (await ctx.db.get(detBase.ids.sourceExcerptId))!
      const familyId = await ctx.db.insert('learnMeasurementFamilies', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyKey: 'det-obj-family',
        revision: 1,
        recordRevision: 1,
        equivalenceVersion: 'equivalence.v1',
        equivalenceDescriptor: {
          operation: 'compute', contentCoverage: 'momentum', transferDemand: 'near',
          responseModality: 'numeric', scoreScale: 'percent_0_100', criteriaDigest: detContractDigest,
          thresholdVersion: 'threshold.v1', rationale: 'Fixture', difficultyPrior: 'medium',
        },
        coreFormCount: 3,
        totalFormCount: 3,
        validationArtifactDigest: detContractDigest,
        status: 'quarantined',
        reasonCode: 'fixture',
      })
      const detJobId = await ctx.db.insert('learnJobs', {
        userId: detBase.userId,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        type: 'sealed_response_scoring',
        status: 'succeeded',
        revision: 2,
        idempotencyKey: '858-b3-det-obj-job',
        submissionId: origResp._id,
        assessmentOpportunityId: origResp.assessmentOpportunityId,
        requestFingerprint: origResp.payloadDigest,
        scoringBinding: detBinding,
        attempts: 1,
        createdAt: now,
        updatedAt: now,
      })
      const promptText = 'Compute coupled speed in m/s (obj-scope).'
      const promptDigest = await privacyDigest({ prompt: promptText, declaredStimulus: null, responseSpec: detResponseSpec })
      const scoringSpecDigest = await privacyDigest({
        payload: detPayload,
        referenceSolution: '1.5 m/s',
        derivation: 'Conservation of momentum',
        scoringBinding: detBinding,
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyId,
        familyRevision: 1,
        itemKey: 'det-obj-item',
        revision: 1,
        caseId,
        formLabel: 'A',
        reserve: false,
        prompt: promptText,
        promptDigest,
        responseSpec: detResponseSpec,
        scoringSpecRevision: 1,
        scoringSpecDigest,
        generatorVersion: 'fixture.v1',
        generationJobId: detJobId,
        inputDigest: detContractDigest,
        catalogRevision: 1,
        supportManifestDigest: detContractDigest,
        status: 'candidate',
      })
      const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        revision: 1,
        digest: scoringSpecDigest,
        payload: detPayload,
        referenceSolution: '1.5 m/s',
        derivation: 'Conservation of momentum',
        scoringBinding: detBinding,
      })
      const claimText = 'Momentum conservation determines coupled speed.'
      const claimDigest = await privacyDigest(claimText)
      const measClaimId = await ctx.db.insert('learnMeasurementClaims', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        scoringSpecId,
        order: 0,
        part: 'solution',
        claim: claimText,
        claimDigest,
        revision: 1,
      })
      const supportBase = {
        sourceSnapshotId: detBase.ids.sourceSnapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceContentHash: contentHash,
        sourceRevision,
        sourceExcerptId: excerpt._id,
        excerptDigest: await privacyDigest(excerpt.excerpt),
        locatorDigest: await privacyDigest(excerpt.locator),
        supportRevision: 1,
        rightsStatus: 'permitted' as const,
        accessStatus: 'available' as const,
        conflictStatus: 'none' as const,
        entailment: 'entailed' as const,
        verifierVersion: 'det.obj-verifier.v1',
        verifierModel: 'deterministic-fixture',
      }
      const measSupportId = await ctx.db.insert('learnMeasurementSupports', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        scoringSpecId,
        claimId: measClaimId,
        ...supportBase,
        supportDigest: await privacyDigest(supportBase),
      })
      const measSupportDoc = (await ctx.db.get(measSupportId))!
      const detSupportManifestDigest = await privacyDigest([{
        order: 0,
        part: 'solution',
        claim: claimText,
        claimDigest,
        revision: 1,
        supports: [measurementSupportPins(measSupportDoc)],
      }])
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: detBase.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        subject: { kind: 'item', itemId },
        subjectRevision: 1,
        subjectDigest: promptDigest,
        check: 'publication',
        decision: 'pass',
        reasonCode: 'fixture',
        validatorVersion: 'validator.v1',
        validatorModel: null,
        promptVersion: 'validation.v1',
        harnessArtifactDigest: detContractDigest,
        comparedCatalogRevision: 1,
        corpusDigest: detContractDigest,
        coverageWatermark: 'coverage',
      })
      await ctx.db.patch(familyId, { validationId, status: 'provisional_equivalent' })
      await ctx.db.patch(itemId, {
        scoringSpecId,
        publicationValidationId: validationId,
        supportManifestDigest: detSupportManifestDigest,
        status: 'published',
      })
      const detAssessmentPins = {
        kind: 'measurement' as const,
        itemPins: {
          itemId,
          itemRevision: 1,
          promptDigest,
          caseId,
          familyId,
          familyRevision: 1,
          formLabel: 'A',
          equivalenceVersion: 'equivalence.v1',
          noveltyPolicyVersion: 'novelty.v1',
          scoringSpecId,
          scoringSpecRevision: 1,
          scoringSpecDigest,
          supportManifestDigest: detSupportManifestDigest,
          publicationValidationId: validationId,
        },
      }
      const detAnswerPayload = { kind: 'numeric' as const, value: 1.5, unit: 'm/s' }
      const detAnswerDigest = await privacyDigest(detAnswerPayload)
      const detRequestBytes = new TextEncoder().encode('{"kind":"numeric","unit":"m/s","value":1.5}').byteLength
      const body = (await ctx.db.query('learnResponseBodies')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', detBase.userId).eq('submissionId', origResp._id))
        .unique())!
      await ctx.db.patch(body._id, {
        payload: detAnswerPayload,
        payloadDigest: detAnswerDigest,
        payloadBytes: detRequestBytes,
      })
      await ctx.db.patch(detJobId, { requestFingerprint: detAnswerDigest })
      const detVerdict = {
        criterionResults: [{ key: 'answer', awarded: true }],
        misconceptionTags: [],
        scorePercent: 100,
        responseDigest: detAnswerDigest,
        verdictDigest: await privacyDigest(['numeric', true]),
      }
      const detBindingDigest = await privacyDigest(detBinding)
      const detBindingSnapshot = JSON.stringify({
        engineVersion: detBinding.engineVersion,
        kind: detBinding.kind,
        thresholdPercent: detBinding.thresholdPercent,
        thresholdVersion: detBinding.thresholdVersion,
        transitionVersion: detBinding.transitionVersion,
      })
      const committedAt = origAtt.scoreCommittedAt ?? now
      const dispatchedAt = Math.min(now, committedAt)
      const detExecId = await ctx.db.insert('learnScoringExecutions', {
        userId: detBase.userId,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: dispatchedAt,
        learningVoidId: detBase.ids.voidId,
        blueprintRevisionId: detBase.ids.blueprintRevisionId,
        objectiveId: detBase.ids.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        assessmentOpportunityId: origResp.assessmentOpportunityId,
        submissionId: origResp._id,
        jobId: detJobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: detBindingDigest,
        dispatchedAt,
        responseDigest: detAnswerDigest,
        assessmentPins: detAssessmentPins,
        scoringBinding: detBinding,
        frozenConfiguration: { digest: detBindingDigest, snapshot: detBindingSnapshot },
        requestDigest: await privacyDigest([detAnswerDigest, detAssessmentPins]),
        requestBytes: detRequestBytes,
        transportSettingsDigest: detBindingDigest,
        observedIdentity: { status: 'deterministic', engineVersion: detBinding.engineVersion },
        outcome: 'validated',
        verdict: detVerdict,
        usage: null,
        integrityResult: 'verified',
        authoritativeAttemptId: origAtt._id,
        committedAt,
      })
      await ctx.db.patch(origResp.assessmentOpportunityId, {
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        assessmentPins: detAssessmentPins,
        scoringBinding: detBinding,
        scoringJobId: detJobId,
        authoritativeAttemptId: origAtt._id,
        submissionId: origResp._id,
        phase: 'scored_pass',
      })
      await ctx.db.patch(origResp._id, {
        assessmentContractVersion: CONTRACT_V1.version,
        assessmentContractDigest: detContractDigest,
        assessmentPins: detAssessmentPins,
        scoringBinding: detBinding,
        payloadDigest: detAnswerDigest,
      })
      await ctx.db.patch(origAtt._id, {
        rubricSnapshot: undefined,
        rubricVersion: undefined,
        assessmentPins: detAssessmentPins,
        scoringBinding: detBinding,
        scoringExecutionId: detExecId,
        scorerVersion: detBinding.engineVersion,
        requestedScorerModel: null,
        returnedScorerModel: null,
        requestFingerprint: detAnswerDigest,
        serverScorePercent: 100,
        allEssentialCriteriaMet: undefined,
        criterionResultsJson: JSON.stringify(detVerdict.criterionResults),
        scoreCommittedAt: committedAt,
      })
      for (const link of detBase.middleLinks) {
        if (link.dependency.kind === 'snapshot') {
          await ctx.db.patch(link._id, {
            dependency: { ...link.dependency, supportManifestDigest: detSupportManifestDigest },
          })
        }
      }
      return scoringSpecId
    })

    // Variant 3g: Pointing ONLY scoringSpec.objectiveId at the dependent objective MUST fail closed!
    await detBase.t.run(ctx => ctx.db.patch(detSpecId, { objectiveId: detBase.dep.depObjectiveId }))
    await detBase.assertAllThreeBlocked('det-spec-dependent-objective-mismatch')

    // Positive control (Part B): restoring prerequisite objectiveId succeeds across Admission, Brief, and Open!
    await detBase.t.run(ctx => ctx.db.patch(detSpecId, { objectiveId: detBase.ids.objectiveId }))
    await detBase.assertAdmissionAndBriefReady('det-spec-prereq-objective-restored')
    expect(await detBase.openDependentApplication('det-spec-prereq-objective-restored')).toMatchObject({ status: 'opened' })
  })

  test('#858-B4: saved scoring and replay compare evidence links against sealed manifest and exact expected source set (live and rollback)', async () => {
    const run = await seedColdMeasurementR5Fixture('858-b4-link')
    const { t, owner, ids, coldOpp } = run
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b4-accept-0001',
        response: {
          target: { assessmentOpportunityId: coldOpp._id },
          expectedRevision: coldOpp.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Final speed is 1 m/s.' },
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    const origLink = (await t.run(ctx => ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', run.userId).eq('submissionId', accepted.submissionId))
      .collect())).find(row => row.dependency.kind === 'snapshot')!
    if (!origLink || origLink.dependency.kind !== 'snapshot') throw new Error('Expected snapshot evidence link')
    const origDep = origLink.dependency

    // Variant 4a (live dispatch): mutating ONLY the snapshot link's supportManifestDigest MUST block with ZERO provider calls!
    await t.run(ctx => ctx.db.patch(origLink._id, {
      dependency: { ...origDep, supportManifestDigest: `sha256:${'a'.repeat(64)}` },
    }))
    const blockedFetch = vi.spyOn(globalThis, 'fetch')
    await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b4-score-mutated-link-manifest',
    })).rejects.toThrow(/Learn scoring evidence unavailable/)
    expect(blockedFetch).not.toHaveBeenCalled()
    expect((await t.run(ctx => ctx.db.get(coldOpp._id)))?.authoritativeAttemptId).toBeUndefined()
    blockedFetch.mockRestore()

    // Positive control: restore link manifest -> scoring dispatches cleanly and returns 100% pass.
    await t.run(ctx => ctx.db.patch(origLink._id, { dependency: origDep }))
    expect(await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b4-score-restored',
    })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // Variant 4b (saved replay live & rollback): mutating ONLY link supportManifestDigest fails closed!
    await t.run(ctx => ctx.db.patch(origLink._id, {
      dependency: { ...origDep, supportManifestDigest: `sha256:${'b'.repeat(64)}` },
    }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b4-replay-bad-manifest-${rollback}`,
      }), `mutated link manifest rollback=${rollback}`).rejects.toThrow(/Learn scoring evidence unavailable/)
    }
    control.measurement = true
    await t.run(ctx => ctx.db.patch(origLink._id, { dependency: origDep }))

    // Variant 4c (source set mismatch): adding an extra live same-owner snapshot link even with the right manifest fails closed live & rollback!
    const extraLinkId = await t.run(async (ctx) => {
      const identId = await ctx.db.insert('learnSourceIdentities', {
        userId: run.userId,
        learningVoidId: ids.voidId,
        origin: 'user_url',
        externalKey: 'https://example.com/858-b4-extra-source',
        canonicalUrl: 'https://example.com/858-b4-extra-source',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: run.userId,
        sourceIdentityId: identId,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        privateLocator: 'https://example.com/858-b4-extra-source',
        contentHash: 'd'.repeat(64),
        createdAt: BASE_NOW,
      })
      return await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: run.userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        evidenceStatus: 'available',
        submissionId: accepted.submissionId,
        learningVoidId: ids.voidId,
        aggregate: { learningVoidId: ids.voidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: snapId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: origDep.supportManifestDigest,
        },
      })
    })
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b4-replay-extra-source-${rollback}`,
      }), `extra snapshot link rollback=${rollback}`).rejects.toThrow(/Learn scoring evidence unavailable/)
    }
    control.measurement = true
    await t.run(ctx => ctx.db.delete(extraLinkId))

    // Positive control: restored canonical link replays cleanly both live and after rollback.
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b4-replay-restored-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true
  })

  test('#858-B5: accepted command replay verifies canonical submission ID, acceptance timestamp, and payload binding (live and rollback)', async () => {
    const run = await publish(CONTRACT_V2, '858-b5-replay', { missEssential: false })
    const opened = await run.owner.mutation(api.learnV2Mastery.openIndependentApplication, run.request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const submissionCommand = {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b5-accept-key-0001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text' as const, text: 'Zero external net force acts. Speed is 1 m/s.' },
          confidence: 5,
        },
      },
    }
    const accepted = await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand)
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    // Positive control: intact command receipt replays cleanly both live and after rollback.
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand))
        .toMatchObject({ kind: 'accepted', submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt })
    }
    control.measurement = true

    const { receipt, origSub, detachedSubId } = await run.t.run(async (ctx) => {
      const origSub = (await ctx.db.get(accepted.submissionId))!
      const receipt = (await ctx.db.get(origSub.receiptId))!
      const { _id: _id, _creationTime: _time, ...clone } = origSub
      const detachedSubId = await ctx.db.insert('learnResponses', clone)
      return { receipt, origSub, detachedSubId }
    })

    // Variant 5a: redirecting ONLY receipt.result.submissionId to a same-owner duplicate response MUST fail closed live & rollback!
    await run.t.run(ctx => ctx.db.patch(receipt._id, {
      result: { kind: 'accepted', submissionId: detachedSubId, acceptedAt: accepted.acceptedAt },
    }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(
        await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand),
        `detached submissionId rollback=${rollback}`,
      ).toEqual({
        kind: 'rejected',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        reasonCode: 'idempotency_conflict',
      })
    }
    control.measurement = true
    await run.t.run(ctx => ctx.db.patch(receipt._id, {
      result: { kind: 'accepted', submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt },
    }))

    // Variant 5b: mutating ONLY receipt.result.acceptedAt MUST fail closed live & rollback!
    await run.t.run(ctx => ctx.db.patch(receipt._id, {
      result: { kind: 'accepted', submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt + 5_000 },
    }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(
        await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand),
        `mutated acceptedAt rollback=${rollback}`,
      ).toEqual({
        kind: 'rejected',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        reasonCode: 'idempotency_conflict',
      })
    }
    control.measurement = true
    await run.t.run(ctx => ctx.db.patch(receipt._id, {
      result: { kind: 'accepted', submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt },
    }))

    // Variant 5c: mutating ONLY canonical submission payloadDigest MUST fail closed live & rollback!
    await run.t.run(ctx => ctx.db.patch(origSub._id, { payloadDigest: `sha256:${'9'.repeat(64)}` }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(
        await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand),
        `mutated payloadDigest rollback=${rollback}`,
      ).toEqual({
        kind: 'rejected',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        reasonCode: 'idempotency_conflict',
      })
    }
    control.measurement = true
    await run.t.run(ctx => ctx.db.patch(origSub._id, { payloadDigest: origSub.payloadDigest }))

    // Positive control: after restoration, replay returns the canonical accepted submission live and after rollback!
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, submissionCommand))
        .toMatchObject({ kind: 'accepted', submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt })
    }
    control.measurement = true
  })

  test('#858-B6: historical sealed assessment attempt lacking assessmentPins is withheld across Admission, Brief, and Open', async () => {
    vi.setSystemTime(BASE_NOW)
    const f = await seedThreePassPhaseELadderWithDependent('858-b6-missing-pins')
    const origPins = (await f.t.run(ctx => ctx.db.get(f.middleAttempt._id)))?.assessmentPins
    if (!origPins) throw new Error('Expected middle attempt assessmentPins')

    // Negative control: removing ONLY attempt.assessmentPins MUST block Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, { assessmentPins: undefined }))
    await f.assertAllThreeBlocked('hist-missing-attempt-pins')

    // Positive control: restoring attempt.assessmentPins restores Admission, Brief, and Open!
    await f.t.run(ctx => ctx.db.patch(f.middleAttempt._id, { assessmentPins: origPins }))
    await f.assertAdmissionAndBriefReady('hist-pins-restored')
    expect(await f.openDependentApplication('hist-pins-restored')).toMatchObject({ status: 'opened' })
  })

  test('#858-B7: contradictory opportunity contextPins.contentRevision fails closed pre-commit and on live/rollback replay while preserving sessionRevision advancement', async () => {
    const run = await publish(CONTRACT_V2, '858-b7-ctx-rev', { missEssential: false })
    const opened = await run.owner.mutation(api.learnV2Mastery.openIndependentApplication, run.request)
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened))
    const accepted = await run.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: '858-b7-accept-0001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Zero external net force acts. Speed is 1 m/s.' },
          confidence: 5,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))

    const acquired = await run.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    if (acquired.kind !== 'acquired') throw new Error(JSON.stringify(acquired))
    const scoringInput = await run.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    const { service, prepared } = await prepareSavedLearnModelScoring(scoringInput, {
      dispatchedAt: Date.now(),
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(acquired.leaseToken),
    })
    const execId = await run.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
      receiptJson: JSON.stringify(prepared.receipt),
    })
    const dispatch = await service.dispatch(prepared)
    expect(await run.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId: execId,
      resultJson: JSON.stringify(dispatch),
    })).toBe(true)

    const origOpp = (await run.t.run(ctx => ctx.db.get(opened.assessmentOpportunityId)))!
    if (origOpp.contextPins.kind !== 'session') throw new Error('Expected session contextPins')
    const origPins = origOpp.contextPins

    // Pre-commit negative control: incrementing ONLY opportunity.contextPins.contentRevision MUST reject BEFORE commit!
    await run.t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, {
      contextPins: { ...origPins, contentRevision: origPins.contentRevision + 1 },
    }))
    await expect(run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b7-precommit-content-rev-drift',
    })).rejects.toThrow(/Learn scoring pins mismatch/)
    await expect(run.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
      executionId: execId,
    })).rejects.toThrow(/Learn scoring pins mismatch|Learn verified receipt required/)
    const precommitState = await run.t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const attempts = await ctx.db.query('masteryAttempts').collect()
      return { phase: opp.phase, authoritativeAttemptId: opp.authoritativeAttemptId, attemptCount: attempts.length }
    })
    expect(precommitState).toEqual({ phase: 'scoring_pending', authoritativeAttemptId: undefined, attemptCount: 0 })

    // Positive control: restoring contentRevision while advancing sessionRevision commits and replays cleanly!
    const advancedSessionPins = { ...origPins, sessionRevision: origPins.sessionRevision + 1 }
    await run.t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, { contextPins: advancedSessionPins }))
    expect(await run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: 'learn-v2.public-api.v1',
      submissionId: accepted.submissionId,
      idempotencyKey: '858-b7-commit-session-rev-advanced',
    })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // Post-commit negative control: incrementing ONLY contentRevision fails closed on live AND rollback replay!
    await run.t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, {
      contextPins: { ...advancedSessionPins, contentRevision: origPins.contentRevision + 1 },
    }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      await expect(run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b7-replay-content-rev-drift-${rollback}`,
      }), `mutated contentRevision rollback=${rollback}`).rejects.toThrow(/Learn scoring pins mismatch/)
    }

    // Positive control: restoring contentRevision restores live and rollback replay with advanced sessionRevision!
    await run.t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, { contextPins: advancedSessionPins }))
    for (const rollback of [false, true]) {
      control.measurement = !rollback
      expect(await run.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.submissionId,
        idempotencyKey: `858-b7-replay-restored-${rollback}`,
      })).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })
    }
    control.measurement = true
  })
})
