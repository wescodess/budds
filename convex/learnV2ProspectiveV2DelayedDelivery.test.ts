/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse, ScoringGenerateResponse } from '../server/utils/ai-gateway'
import {
  LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY,
  LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY,
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
} from '../shared/learn-model-routing'
import { LEARN_PHASE_E_POLICY_VERSIONS, LEARN_V2_ASSESSMENT_V2_VERSION } from '../shared/learn-phase-e-capabilities'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../shared/learn-rich-content'
import {
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import type { LearnV2AssessmentContract, LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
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
import { readBriefPrerequisiteSummaryForOwner } from './lib/learnV2LearnerBrief'
import { readSessionPrerequisiteReadiness } from './lib/learnV2PrerequisiteReadiness'
import { getMasteryLadderStateForScope } from './lib/learnV2MasteryLadder'
import { masteryScopeKey } from './lib/learnV2MasteryScope'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|prospective-v2-owner',
  name: 'Prospective V2 Owner',
  email: 'prospective-v2@example.com',
}

const OTHER_USER = {
  tokenIdentifier: 'https://auth.example.com|prospective-v2-other',
  name: 'Other User',
  email: 'other@example.com',
}

const BASE_NOW = Date.UTC(2026, 11, 7, 8, 0, 0) // Monday 2026-12-07 08:00 UTC
const HOUR_MS = 3_600_000

const control = vi.hoisted(() => ({
  hasPhaseE: true,
  measurement: true,
  phaseDAdmission: true,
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
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() { return control.phaseDAdmission },
      get phaseDCanvasAdmission() { return false },
    },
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

function buildApprovedEpoch(epochId: string, includePhaseE: boolean) {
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
    ...(includePhaseE
      ? {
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
        }
      : {}),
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

const PHASE_E_EPOCH = buildApprovedEpoch('prospective-v2-phase-e.v1', true)
const PHASE_D_ONLY_EPOCH = buildApprovedEpoch('prospective-v2-phase-d-only.v1', false)
const TEACHING_CONTRACT = 'learn-v2.teaching.v1' as const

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

const CONTRACT_V1: LearnV2AssessmentContract = {
  version: 'learn-v2.assessment.v1',
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Explain momentum conservation in an isolated collision.',
  passingScorePercent: 80,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

function makeBlueprintAliasPayload(contract: LearnV2AssessmentContract | LearnV2AssessmentContractV2) {
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    milestones: [
      { key: 'foundations', order: 0, title: 'Foundations', description: 'Core conservation principles' },
      { key: 'practice', order: 1, title: 'Practice', description: 'Coupled collision analysis' },
      { key: 'transfer', order: 2, title: 'Transfer', description: 'Multi-body transfer' },
    ],
    objectives: [
      {
        key: 'obj-1',
        milestoneKey: 'foundations',
        order: 0,
        title: 'Momentum Conservation Core',
        capability: 'Apply linear momentum conservation to coupled isolated collisions',
        estimatedMinutes: 25,
        coverage: 'strong' as const,
        gapReason: null,
        sourceAliases: ['source-001'],
        gapSourceAliases: [],
        prerequisiteObjectiveKeys: [],
        assessmentContract: contract,
      },
      {
        key: 'obj-2',
        milestoneKey: 'foundations',
        order: 1,
        title: 'Dependent Impulse Transfer',
        capability: 'Transfer momentum conservation to multi-stage impulse systems',
        estimatedMinutes: 25,
        coverage: 'strong' as const,
        gapReason: null,
        sourceAliases: ['source-001'],
        gapSourceAliases: [],
        prerequisiteObjectiveKeys: ['obj-1'],
        assessmentContract: contract,
      },
      ...Array.from({ length: 4 }, (_, idx) => ({
        key: `obj-${idx + 3}`,
        milestoneKey: idx < 2 ? 'practice' : 'transfer',
        order: idx + 2,
        title: `Conservation Extension ${idx + 3}`,
        capability: `Apply momentum balance case ${idx + 3}`,
        estimatedMinutes: 25,
        coverage: 'strong' as const,
        gapReason: null,
        sourceAliases: ['source-001'],
        gapSourceAliases: [],
        prerequisiteObjectiveKeys: [],
        assessmentContract: contract,
      })),
    ],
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

function makeTeachingOnlyCandidate(opts: {
  primaryObjectiveAlias: string
  primarySourceAlias: string
  purpose: 'first_lesson' | 'review'
  workload: 'standard' | 'light' | 'heavy'
  retrieval?: { objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } }
  tag: string
}) {
  const { tag } = opts
  const finalStepSummary = `Divide total momentum by combined mass to compute shared velocity (${tag}).`
  const claims = [
    {
      order: 0,
      claim: `Total linear momentum stays conserved in an isolated system with zero net external force (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
    {
      order: 1,
      claim: `Sum initial momenta before dividing by combined mass (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
    ...(opts.retrieval ? [{
      order: 2,
      claim: `Recall momentum conservation without external impulse (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'retrieval' as const,
      targetObjectiveId: opts.retrieval.objectiveAlias,
      supportSourceSnapshotIds: [opts.retrieval.sourceAliases[0]!],
      t1Attribution: null,
    }] : []),
  ]
  const surfaces = [
    ...(opts.retrieval ? [
      buildSurface({
        role: 'retrieval_prompt',
        targetObjectiveAlias: opts.retrieval.objectiveAlias,
        caseAlias: null,
        claimOrders: [2],
        body: makeMarkdownBody(`Recall when linear momentum stays conserved (${tag}).`, [2]),
      }),
      buildSurface({
        role: 'retrieval_guide',
        targetObjectiveAlias: opts.retrieval.objectiveAlias,
        caseAlias: null,
        claimOrders: [2],
        body: makeMarkdownBody(`Linear momentum stays conserved when zero net external impulse acts (${tag}).`, [2]),
        comparisonGuide: {
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          essentialPoints: [`Zero net external impulse (${tag}).`],
        },
      }),
    ] : []),
    buildSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Predict how total momentum behaves when two gliders couple (${tag}).`, [0]),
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
        essentialPoints: [`Sum initial momenta before dividing by combined mass (${tag}).`],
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
      body: makeMarkdownBody(`Worked Case A (${tag}): A 2 kg freight trolley at 5 m/s couples with a stationary 3 kg trolley; final velocity is 2 m/s.`, [0]),
    }),
    buildSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Faded Practice P (${tag}): A 4 kg sled at 4.5 m/s links with a 2 kg resting sled. Complete Step 3 for the shared velocity.`, [0]),
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildSurface({
      role: 'practice_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [1],
      body: makeMarkdownBody(`Practice Comparison Guide (${tag}): ${finalStepSummary}`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [finalStepSummary],
      },
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildSurface({
      role: 'teach_back_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Teach-back (${tag}): Explain when momentum conservation breaks across a system boundary.`, [0]),
    }),
    buildSurface({
      role: 'teach_back_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Teach-back reference (${tag}): Unbalanced external force transfers impulse across the chosen boundary.`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [`External net force changes system momentum (${tag}).`],
      },
    }),
  ]
  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    purpose: opts.purpose,
    workload: opts.workload,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    retrievalState: opts.retrieval
      ? { status: 'selected' as const, targetObjectiveId: opts.retrieval.objectiveAlias, priorDeliveryExposureId: opts.retrieval.priorDeliveryRef.exposureAlias }
      : { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const },
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: null,
    surfaces,
    claims,
    remediationManifest: null,
  }
}

function makeHeldOutApplication(opts: {
  primaryObjectiveAlias: string
  primarySourceAlias: string
  purpose: 'first_lesson' | 'review'
  tag: string
  promptText: string
}) {
  const surface = buildSurface({
    role: 'independent_application_prompt',
    targetObjectiveAlias: opts.primaryObjectiveAlias,
    caseAlias: `case_app_${opts.tag}`,
    claimOrders: [0],
    body: makeMarkdownBody(opts.promptText, [0]),
  })
  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    purpose: opts.purpose,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    surface,
    claims: [{
      order: 0,
      claim: `Held-out grounding: total linear momentum is conserved in an isolated system with zero net external force (${opts.tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    }],
  }
}

function makeScoringResponse(
  id: string,
  model: string,
  criterionResults: Array<{ key: string, awarded: boolean }>,
): ScoringGenerateResponse {
  return {
    id,
    model,
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify({ criterionResults, misconceptionTags: [] }) },
    }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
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
      usage: { inputTokens: 120, outputTokens: 30, costMicroUsd: 10 },
    },
  }
}

function buildPhaseDVerifierResponse(params: GenerateParams): string {
  const userPayload = JSON.parse(params.messages[1]!.content) as {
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
    retrievalTargetVerdict: userPayload.retrievalCheck
      ? {
          decision: 'pass',
          targetObjectiveAlias: userPayload.retrievalCheck.targetObjectiveAlias,
          elicitsTargetCapability: true,
          usesOwnEvidenceGroup: true,
          confidence: 0.93,
          reasonCodes: [],
        }
      : null,
    remediationChangeVerdict: null,
    applicationSeparationVerdict: userPayload.applicationSeparationCheck
      ? {
          decision: 'pass',
          applicationSurfaceId: userPayload.applicationSeparationCheck.applicationSurfaceId,
          applicationCanonicalTextDigest: userPayload.applicationSeparationCheck.applicationCanonicalTextDigest,
          holdsOutApplication: true,
          confidence: 0.95,
          reasonCodes: [],
        }
      : null,
  })
}

function buildDelayedEntailmentResponse(params: GenerateParams): string {
  const payload = JSON.parse(params.messages[1]!.content) as {
    claims: Array<{ order: number, supportSourceSnapshotIds: string[] }>
    sources: Array<{ sourceSnapshotId: string, sourceExcerptId: string }>
  }
  const excerptBySource = new Map(payload.sources.map(src => [src.sourceSnapshotId, src.sourceExcerptId]))
  return JSON.stringify({
    version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
    decisions: payload.claims.flatMap(claim =>
      claim.supportSourceSnapshotIds.map(sourceSnapshotId => ({
        claimOrder: claim.order,
        sourceSnapshotId,
        sourceExcerptId: excerptBySource.get(sourceSnapshotId)!,
        decision: 'entailed',
        verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        confidence: 0.95,
      })),
    ),
  })
}

const createTestConvex = () => convexTest(schema, modules)
type TestConvex = ReturnType<typeof createTestConvex>

async function setupTreatmentUser(epoch: typeof PHASE_E_EPOCH) {
  const t = createTestConvex()
  const owner = t.withIdentity(OWNER)
  const other = t.withIdentity(OTHER_USER)
  await owner.mutation(api.users.upsertUser, {})
  await other.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OTHER_USER.tokenIdentifier, enabled: true })
  await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
    tokenIdentifier: OWNER.tokenIdentifier,
    arm: 'treatment',
    epochId: epoch.epoch.epochId,
    digest: epoch.epoch.digest,
  })
  await t.run(async (ctx) => {
    await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: BASE_NOW - 10_000,
      catalogRevision: 1,
      instrumentationEpoch: 'learn-v2.inst.v1',
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history.v1',
      historyCoverageWatermark: 'watermark-v1',
      measurementCapability: { enabled: true },
    })
  })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Prospective V2 Physics' })
  return { t, owner, other, folderId }
}

async function attachAcceptedSource(
  t: TestConvex,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
) {
  return await t.run(async (ctx) => {
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'physics-momentum-source',
      canonicalUrl: 'https://physics.example.edu/momentum',
      title: 'Conservation of Linear Momentum',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      privateLocator: 'https://physics.example.edu/momentum',
      contentHash: 'b'.repeat(64),
      sourceRevision: `sha256:${'b'.repeat(64)}`,
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      acceptedAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'sec-1',
      excerpt: 'In an isolated system with zero net external force, total linear momentum is conserved across collisions.',
      rightsStatus: 'permitted',
    })
    return { sourceIdentityId, sourceSnapshotId, sourceExcerptId }
  })
}

async function completeRegisteredFormativeStagesForTreatment(
  owner: ReturnType<TestConvex['withIdentity']>,
  args: {
    studySessionId: Id<'studySessions'>
    sessionContentId: Id<'sessionContent'>
    sessionRevision: number
    contentRevision: number
    tag: string
  },
) {
  const initialWrapped = await owner.query(api.learnV2Teaching.getFormativeStageState, {
    contract: TEACHING_CONTRACT,
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: args.studySessionId,
    flow: 'today',
  })
  expect(initialWrapped.status, JSON.stringify(initialWrapped)).toBe('ok')
  if (initialWrapped.status !== 'ok') throw new Error(JSON.stringify(initialWrapped))
  const initial = initialWrapped.result
  expect(initial.status, JSON.stringify(initial)).toBe('available')
  if (initial.status !== 'available') throw new Error(JSON.stringify(initial))

  const preApplicationStages: ReadonlyArray<'retrieval' | 'prediction' | 'practice'> =
    initial.retrievalApplicability === 'selected'
      ? ['retrieval', 'prediction', 'practice']
      : ['prediction', 'practice']

  for (const stage of preApplicationStages) {
    const slotId = initial.formativeSlots.find(s => s.stage === stage)?.responseSlotId
    expect(slotId, `missing server-provisioned ${stage} slot`).toBeDefined()
    if (!slotId) throw new Error(`Missing provisioned ${stage} slot`)

    const accepted = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: TEACHING_CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `reg-formative-accept-${args.tag}-${stage}`.slice(0, 128),
        response: {
          target: { responseSlotId: slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: `Registered learner formative work for ${stage} (${args.tag}).` },
        },
      },
    })
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ status: 'ok', receipt: { kind: 'accepted', revision: 2 } })

    const delivered = await owner.mutation(api.learnV2Teaching.deliverFormativeFeedback, {
      contract: TEACHING_CONTRACT,
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `reg-formative-grant-${args.tag}-${stage}`.slice(0, 128),
      responseSlotId: slotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(delivered, JSON.stringify(delivered)).toMatchObject({
      status: 'ok',
      result: { status: 'granted', receipt: { stage, responseSlotId: slotId } },
    })

    const readBack = await owner.query(api.learnV2Teaching.getFormativeFeedback, {
      contract: TEACHING_CONTRACT,
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: slotId,
      flow: 'today',
    })
    expect(readBack, JSON.stringify(readBack)).toMatchObject({ status: 'ok', result: { status: 'available' } })
  }

  const closedWrapped = await owner.query(api.learnV2Teaching.getFormativeStageState, {
    contract: TEACHING_CONTRACT,
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: args.studySessionId,
    flow: 'today',
  })
  expect(closedWrapped, JSON.stringify(closedWrapped)).toMatchObject({
    status: 'ok',
    result: { status: 'available', applicationReady: true },
  })

  vi.setSystemTime(Date.now() + 1_000)
  return {
    sessionRevision: args.sessionRevision,
    candidateCaseRef: `case:${args.sessionContentId}:${args.contentRevision}`,
  }
}

function assertNoV2RubricDisclosure(value: unknown) {
  const serialized = JSON.stringify(value)
  expect(serialized).not.toContain('essentialCriterionKeys')
  expect(serialized).not.toContain('system-boundary')
  expect(serialized).not.toContain('equation-setup')
  expect(serialized).not.toContain('numeric-result')
  expect(serialized).not.toContain('Identifies zero external net force across the system boundary.')
}

function buildSchedulingInput() {
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: 'UTC',
    startLocalDate: '2026-12-07',
    targetLocalDate: '2026-12-28',
    sessionMinutes: 30,
    minRestMinutes: 10,
    availability: [
      { weekday: 1, start: '09:00', end: '18:00' },
      { weekday: 2, start: '09:00', end: '18:00' },
      { weekday: 3, start: '09:00', end: '18:00' },
      { weekday: 4, start: '09:00', end: '18:00' },
      { weekday: 5, start: '09:00', end: '18:00' },
      { weekday: 6, start: '09:00', end: '18:00' },
      { weekday: 7, start: '09:00', end: '18:00' },
    ],
    blackoutDates: [],
    reviewIntervalsDays: [1],
  }
}

beforeEach(() => {
  control.hasPhaseE = true
  control.measurement = true
  control.phaseDAdmission = true
  control.epochs.clear()
  control.epochs.set(`${PHASE_E_EPOCH.epoch.epochId}:${PHASE_E_EPOCH.epoch.digest}`, PHASE_E_EPOCH.epoch)
  control.epochs.set(`${PHASE_D_ONLY_EPOCH.epoch.epochId}:${PHASE_D_ONLY_EPOCH.epoch.digest}`, PHASE_D_ONLY_EPOCH.epoch)
  control.generateCompletionMock.mockReset()
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_BLUEPRINT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_BLUEPRINT_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv('LEARN_V2_ENTAILMENT_VERIFIER_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
  vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'true')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Issue #852: Prospective v2 blueprint issuance and registered delayed delivery', () => {
  test('full prospective v2 E2E without seeded follow-up sessions: blueprint -> plan -> Pass 1 & 2 -> scheduled delayed check -> due-time delivery/start -> R5 scoring -> Phase E readiness', async () => {
    const { t, owner, other, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)

    // 1. Prospective Learning Void + Blueprint Draft + Source + Intent + Blueprint Generation
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT,
      folderId,
      title: 'Prospective V2 Momentum Course',
      idempotencyKey: 'e2e-void-1',
    })
    if (voidRes.status !== 'ok') throw new Error(`Expected ok void: ${JSON.stringify(voidRes)}`)
    const learningVoidId = voidRes.learningVoid._id

    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT,
      learningVoidId,
      expectedVoidRevision: voidRes.learningVoid.revision,
      idempotencyKey: 'e2e-draft-1',
    })
    if (draftRes.status !== 'ok') throw new Error(`Expected ok draft: ${JSON.stringify(draftRes)}`)
    const blueprintRevisionId = draftRes.blueprintRevision._id

    await attachAcceptedSource(t, learningVoidId, blueprintRevisionId)

    const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
      contract: TEACHING_CONTRACT,
      blueprintRevisionId,
      expectedBlueprintRecordRevision: draftRes.blueprintRevision.recordRevision,
      desiredOutcome: 'Apply conservation of linear momentum to isolated coupled collisions',
      mode: 'apply',
      desiredDepth: 'working',
      sourcePolicy: 'folder_plus_web',
      targetLocalDate: '2026-12-28',
      sessionMinutes: 30,
      idempotencyKey: 'e2e-intent-1',
    })
    if (intentRes.status !== 'ok') throw new Error(`Expected ok intent: ${JSON.stringify(intentRes)}`)

    // Move void & blueprint to source_review (same transition as source confirmation).
    await t.run(async (ctx) => {
      await ctx.db.patch(learningVoidId, { status: 'source_review' })
      await ctx.db.patch(blueprintRevisionId, { status: 'source_review' })
    })

    let blueprintProviderSawV2Schema = false
    control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
      blueprintProviderSawV2Schema = params.jsonSchema?.name === 'learn_v2_blueprint_candidate_v1_assessment_v2'
      return {
        id: 'bp-v2-resp-1',
        model: params.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V2)) },
        }],
        usage: { prompt_tokens: 300, completion_tokens: 600, total_tokens: 900 },
      }
    })

    const startGenRes = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
      contract: TEACHING_CONTRACT,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: voidRes.learningVoid.revision + 1,
      expectedBlueprintRecordRevision: intentRes.outcome.recordRevision,
      idempotencyKey: 'e2e-bp-gen-1',
    })
    if (startGenRes.status !== 'ok') throw new Error(`Expected ok bp start: ${JSON.stringify(startGenRes)}`)

    const bpExec = await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: startGenRes.job._id,
      expectedRevision: 1,
    })
    expect(bpExec).toEqual({ status: 'awaiting_approval' })
    expect(blueprintProviderSawV2Schema).toBe(true)

    // Verify all 6 committed objectives carry real prospective v2 contracts & map read hides rubric details.
    const committedObjectives = await t.run(ctx => ctx.db.query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId))
      .take(10))
    expect(committedObjectives).toHaveLength(6)
    for (const obj of committedObjectives) {
      expect(obj.assessmentContract).toEqual(CONTRACT_V2)
    }
    const obj1 = committedObjectives[0]!
    const obj2 = committedObjectives[1]!

    const mapView = await owner.query(api.learnV2Teaching.getBlueprintMap, {
      contract: TEACHING_CONTRACT,
      blueprintRevisionId,
    })
    expect(mapView.status).toBe('available')
    assertNoV2RubricDisclosure(mapView)
    expect(await other.query(api.learnV2Teaching.getBlueprintMap, {
      contract: TEACHING_CONTRACT,
      blueprintRevisionId,
    })).toEqual({ status: 'unavailable' })

    // 2. Accept v2 Blueprint Map -> Complete Calibration -> Create & Accept Study Plan
    const voidAfterGen = (await t.run(ctx => ctx.db.get(learningVoidId)))!
    const bpAfterGen = (await t.run(ctx => ctx.db.get(blueprintRevisionId)))!
    const acceptMapRes = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: TEACHING_CONTRACT,
      blueprintRevisionId,
      expectedRecordRevision: bpAfterGen.recordRevision,
      expectedVoidRevision: voidAfterGen.revision,
      idempotencyKey: 'e2e-accept-map-1',
    })
    if (acceptMapRes.status !== 'ok') throw new Error(`Expected ok acceptMap: ${JSON.stringify(acceptMapRes)}`)

    const voidAfterAccept = (await t.run(ctx => ctx.db.get(learningVoidId)))!
    // Submit 3 real calibration attempts on the prospective v2 objectives (exercises real v2 calibration scoring).
    for (const idx of [0, 1, 2]) {
      const targetObj = committedObjectives[idx]!
      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: `cal-v2-score-${idx}`,
        model: params.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              version: 'learn-v2.mastery-score.v1',
              criterionResults: [
                { key: 'system-boundary', awarded: false, rationale: 'Did not state the isolated boundary.' },
                { key: 'equation-setup', awarded: true, rationale: 'Set up conservation of momentum.' },
                { key: 'numeric-result', awarded: false, rationale: 'Arithmetic incomplete.' },
              ],
              summary: 'Needs full instruction on boundary conditions and numerical application.',
            }),
          },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 90, total_tokens: 210 },
      }))
      const calAttemptRes = await owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId,
        objectiveId: targetObj._id,
        expectedBlueprintRecordRevision: acceptMapRes.blueprintRevision.recordRevision,
        expectedVoidRevision: voidAfterAccept.revision,
        response: 'Momentum is conserved so mv equals total momentum.',
        confidence: 2,
        idempotencyKey: `e2e-cal-attempt-${idx}`,
      })
      if (calAttemptRes.status !== 'ok') throw new Error(`Expected ok cal attempt ${idx}: ${JSON.stringify(calAttemptRes)}`)
    }

    const calRes = await owner.mutation(api.learnV2Teaching.completeCalibration, {
      contract: TEACHING_CONTRACT,
      blueprintRevisionId,
      expectedBlueprintRecordRevision: acceptMapRes.blueprintRevision.recordRevision,
      expectedVoidRevision: voidAfterAccept.revision,
      idempotencyKey: 'e2e-complete-cal-1',
    })
    if (calRes.status !== 'ok') throw new Error(`Expected ok calibration: ${JSON.stringify(calRes)}`)

    const previewRes = await owner.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: TEACHING_CONTRACT,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: calRes.learningVoid.revision,
      expectedBlueprintRecordRevision: acceptMapRes.blueprintRevision.recordRevision,
      idempotencyKey: 'e2e-plan-preview-1',
      schedulingInput: buildSchedulingInput(),
    })
    if (previewRes.status !== 'ok' || !previewRes.receipt._id) throw new Error(`Expected ok plan preview: ${JSON.stringify(previewRes)}`)
    const planRevisionId = previewRes.receipt._id as Id<'studyPlanRevisions'>

    const acceptPlanRes = await owner.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: TEACHING_CONTRACT,
      studyPlanRevisionId: planRevisionId,
      expectedVoidRevision: calRes.learningVoid.revision,
      expectedPlanRecordRevision: previewRes.receipt.recordRevision ?? 1,
      idempotencyKey: 'e2e-accept-plan-1',
    })
    if (acceptPlanRes.status !== 'ok') throw new Error(`Expected ok plan accept: ${JSON.stringify(acceptPlanRes)}`)

    // Inspect REAL scheduled sessions produced by acceptPlanPreview (ZERO seeded sessions!).
    const initialSessions = await t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planRevisionId))
      .take(64))
    const obj1LearningSession = initialSessions.find(s => s.primaryObjectiveId === obj1._id && s.placementKind === 'learning')
    const obj1ReviewSession = initialSessions.find(s => s.primaryObjectiveId === obj1._id && s.placementKind === 'review')
    const obj2LearningSession = initialSessions.find(s => s.primaryObjectiveId === obj2._id && s.placementKind === 'learning')
    expect(obj1LearningSession).toBeDefined()
    expect(obj1ReviewSession).toBeDefined()
    expect(obj2LearningSession).toBeDefined()
    // Ensure NO retained_review session exists before Pass 1!
    expect(initialSessions.some(s => s.placementKind === 'retained_review')).toBe(false)

    // Helper to execute a real Pass 1 or Pass 2 on a real planned session from the study plan.
    let callCounter = 0
    const runRealSessionPass = async (
      session: NonNullable<typeof obj1LearningSession>,
      passIndex: 1 | 2,
      promptText: string,
    ) => {
      vi.setSystemTime(session.scheduledStartAt)
      // Find or queue session content job for this planned session (acceptPlanPreview already queues session 1).
      const jobId = await t.run(async (ctx) => {
        const existingJobs = await ctx.db.query('learnJobs')
          .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
          .take(64)
        const existing = existingJobs.find(j => j.type === 'session_content_generation' && j.studySessionId === session._id)
        if (existing) return existing._id
        const voidDoc = (await ctx.db.get(learningVoidId))!
        const bpDoc = (await ctx.db.get(blueprintRevisionId))!
        const sources = await ctx.db.query('learnSourceSnapshots')
          .withIndex('by_userId_and_blueprintRevisionId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId))
          .take(4)
        return await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier,
          learningVoidId,
          blueprintRevisionId,
          studyPlanRevisionId: planRevisionId,
          studySessionId: session._id,
          type: 'session_content_generation',
          status: 'queued',
          revision: 1,
          idempotencyKey: `real-plan-session-gen-${session._id}`,
          requestFingerprint: sha256LearnDigest({ sessionId: session._id, passIndex }),
          inputDigest: sha256LearnDigest({ sessionId: session._id, passIndex }),
          expectedVoidRevision: voidDoc.revision,
          expectedBlueprintRecordRevision: bpDoc.recordRevision,
          expectedSessionRevision: session.revision,
          attempts: 0,
          dispatchSupportingSourceSnapshotIds: sources.map(s => s._id),
          providerEnabled: true,
          providerPolicyVersion: 'learn-v2.session-content-provider.v1',
          teachingExecutionRef: PHASE_E_EPOCH.ref,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      })

      const tag = `pass-${passIndex}`
      const purpose = session.placementKind === 'review' ? 'review' as const : 'first_lesson' as const
      control.generateCompletionMock
        .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
          const payload = JSON.parse(params.messages[1]!.content) as {
            purpose?: 'first_lesson' | 'review'
            workload?: 'standard' | 'light' | 'heavy'
            brief: {
              goal: { primaryObjective: { alias: string } }
              retrievalTarget?: { status: 'selected', objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } } | { status: string }
            }
            primarySources: Array<{ alias: string }>
          }
          const retrieval = payload.brief.retrievalTarget?.status === 'selected'
            ? (payload.brief.retrievalTarget as { status: 'selected', objectiveAlias: string, sourceAliases: string[], priorDeliveryRef: { exposureAlias: string } })
            : undefined
          return {
            id: `gen-c1-${++callCounter}`,
            model: params.model,
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify(makeTeachingOnlyCandidate({
                  primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
                  primarySourceAlias: payload.primarySources[0]!.alias,
                  purpose: payload.purpose ?? purpose,
                  workload: payload.workload ?? 'standard',
                  ...(retrieval ? { retrieval } : {}),
                  tag,
                })),
              },
            }],
            usage: { prompt_tokens: 200, completion_tokens: 300, total_tokens: 500 },
          }
        })
        .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
          const payload = JSON.parse(params.messages[1]!.content) as {
            purpose?: 'first_lesson' | 'review'
            primaryObjective: { alias: string }
            primarySources: Array<{ alias: string }>
          }
          return {
            id: `gen-c2-${++callCounter}`,
            model: params.model,
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify(makeHeldOutApplication({
                  primaryObjectiveAlias: payload.primaryObjective.alias,
                  primarySourceAlias: payload.primarySources[0]!.alias,
                  purpose: payload.purpose ?? purpose,
                  tag,
                  promptText,
                })),
              },
            }],
            usage: { prompt_tokens: 150, completion_tokens: 180, total_tokens: 330 },
          }
        })
        .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
          id: `ver-c3-${++callCounter}`,
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: buildPhaseDVerifierResponse(params) },
          }],
          usage: { prompt_tokens: 180, completion_tokens: 120, total_tokens: 300 },
        }))
        // R5 primary + guard scoring responses
        .mockImplementationOnce(async (params: GenerateParams) => makeScoringResponse(`r5-primary-${++callCounter}`, params.model, [
          { key: 'system-boundary', awarded: true },
          { key: 'equation-setup', awarded: true },
          { key: 'numeric-result', awarded: true },
        ]))
        .mockImplementationOnce(async (params: GenerateParams) => makeScoringResponse(`r5-guard-${++callCounter}`, params.model, [
          { key: 'system-boundary', awarded: true },
          { key: 'equation-setup', awarded: true },
          { key: 'numeric-result', awarded: true },
        ]))

      const genRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId,
        expectedRevision: 1,
      })
      if (genRes.status !== 'ready') {
        const dbg = await t.run(async (ctx) => {
          const dbgJob = await ctx.db.get(jobId)
          const rLinks = await ctx.db.query('studySessionRetrievalObjectives')
            .withIndex('by_userId_and_studySessionId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session._id))
            .take(8)
          const snap = dbgJob?.briefSnapshotId ? await ctx.db.get(dbgJob.briefSnapshotId) : null
          return {
            job: { status: dbgJob?.status, terminalReason: dbgJob?.terminalReason, briefSnapshotId: dbgJob?.briefSnapshotId },
            rLinks,
            snap: snap ? { retrievalStatus: snap.retrievalStatus, status: snap.status, invalidationReason: snap.invalidationReason, retrievalObj: snap.retrievalObjectiveId, retrievalExp: snap.retrievalPriorExposureId } : null,
          }
        })
        throw new Error(`Expected ready for ${tag}, got ${JSON.stringify(genRes)} dbg=${JSON.stringify(dbg)}`)
      }

      const readySession = (await t.run(ctx => ctx.db.get(session._id)))!
      const content = (await t.run(ctx => ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session._id))
        .unique()))!

      const started = await owner.mutation(api.learnV2Teaching.startStudySession, {
        contract: TEACHING_CONTRACT,
        studySessionId: session._id,
        expectedSessionRevision: readySession.revision,
        expectedContentRevision: content.revision,
        idempotencyKey: `start-pass-${passIndex}`,
      })
      expect(started).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })

      const startedSession = (await t.run(ctx => ctx.db.get(session._id)))!
      const prep = await completeRegisteredFormativeStagesForTreatment(owner, {
        studySessionId: session._id,
        sessionContentId: content._id,
        sessionRevision: startedSession.revision,
        contentRevision: content.revision,
        tag: `pass-${passIndex}`,
      })
      const openedWrapped = await owner.mutation(api.learnV2Teaching.openIndependentApplication, {
        contract: TEACHING_CONTRACT,
        version: LEARN_V2_OPEN_APPLICATION_VERSION,
        studySessionId: session._id,
        expectedSessionRevision: prep.sessionRevision,
        expectedContentRevision: content.revision,
        candidateCaseRef: prep.candidateCaseRef,
        teachingEpisodeId: `ep-pass-${passIndex}`,
        flow: 'today',
        idempotencyKey: `open-independent-application-pass-${passIndex}`,
      })
      if (openedWrapped.status !== 'ok' || openedWrapped.result.status !== 'opened') {
        throw new Error(`Expected opened application: ${JSON.stringify(openedWrapped)}`)
      }
      const opened = openedWrapped.result

      const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
        contract: TEACHING_CONTRACT,
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          idempotencyKey: `accept-mastery-submission-pass-${passIndex}`,
          response: {
            target: { assessmentOpportunityId: opened.assessmentOpportunityId },
            expectedRevision: opened.revision,
            payload: { kind: 'text', text: 'Zero external net force acts across the isolated boundary; conservation of momentum yields the coupled velocity.' },
            confidence: 5,
          },
        },
      })
      if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') {
        throw new Error(`Expected accepted pass ${passIndex}: ${JSON.stringify(accepted)}`)
      }

      const scored = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
        contract: TEACHING_CONTRACT,
        version: 'learn-v2.public-api.v1',
        submissionId: accepted.receipt.submissionId,
        idempotencyKey: `score-mastery-submission-pass-${passIndex}`,
      })
      expect(scored).toMatchObject({ status: 'ok', scoring: { status: 'scored' } })
      assertNoV2RubricDisclosure(scored)
    }

    // 3. Pass 1 (real learning session) -> practising, NOT ready, AND real retained_review follow-up scheduled!
    await runRealSessionPass(
      obj1LearningSession!,
      1,
      'Docking Pass 1: A 500 kg orbital tug at 2.4 m/s locks onto a stationary 300 kg cargo module. Compute final speed and state the boundary condition.',
    )

    const ladderAfter1 = await t.run(ctx => getMasteryLadderStateForScope(ctx, OWNER.tokenIdentifier, blueprintRevisionId, obj1._id))
    expect(ladderAfter1.record).toMatchObject({ rung: 'practising', liveReadiness: false })
    expect(ladderAfter1.record?.independentBasis).toHaveLength(1)

    const depReadinessAfter1 = await t.run(ctx => readSessionPrerequisiteReadiness(ctx, OWNER.tokenIdentifier, {
      studySessionId: obj2LearningSession!._id,
      learningVoidId,
      blueprintRevisionId,
      primaryObjectiveId: obj2._id,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))
    expect(depReadinessAfter1.readiness.status).toBe('blocked')

    // 4. Pass 2 (real review session from accepted plan) -> independentBasis = 2, STILL practising,
    //    AND schedulePhaseEMasteryLadderDelayedFollowUpInTx automatically queues the isolated delayed check job!
    await runRealSessionPass(
      obj1ReviewSession!,
      2,
      'Rail Pass 2: A 900 kg locomotive at 3.0 m/s couples with a stationary 600 kg coach on frictionless rails. Compute coupled speed and boundary condition.',
    )

    const ladderAfter2 = await t.run(ctx => getMasteryLadderStateForScope(ctx, OWNER.tokenIdentifier, blueprintRevisionId, obj1._id))
    expect(ladderAfter2.record).toMatchObject({ rung: 'practising', liveReadiness: false })
    expect(ladderAfter2.record?.independentBasis).toHaveLength(2)

    const depReadinessAfter2 = await t.run(ctx => readSessionPrerequisiteReadiness(ctx, OWNER.tokenIdentifier, {
      studySessionId: obj2LearningSession!._id,
      learningVoidId,
      blueprintRevisionId,
      primaryObjectiveId: obj2._id,
      expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
    }))
    expect(depReadinessAfter2.readiness.status).toBe('blocked')

    // Verify REAL scheduled delayed follow-up session + REAL queued delayed job exist WITHOUT seeding!
    const delayedInfo = await t.run(async (ctx) => {
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planRevisionId))
        .take(64)
      const delayedSession = sessions.find(s => s.primaryObjectiveId === obj1._id && s.placementKind === 'retained_review')!
      const jobs = await ctx.db.query('learnJobs')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .take(64)
      const delayedJob = jobs.find(j => j.studySessionId === delayedSession._id && j.assessmentPurpose === 'retained_transfer')!
      const obligations = await ctx.db.query('learnEarnedObligations')
        .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId).eq('status', 'materialized'))
        .take(16)
      const obligation = obligations.find(o => o.studySessionId === delayedSession._id)
      return { delayedSession, delayedJob, obligation }
    })
    expect(delayedInfo.delayedSession).toBeDefined()
    expect(delayedInfo.delayedSession.status).toBe('planned')
    expect(delayedInfo.delayedSession.assessmentPurpose).toBe('retained_transfer')
    expect(delayedInfo.delayedJob).toBeDefined()
    expect(delayedInfo.delayedJob.status).toBe('queued')
    expect(delayedInfo.obligation).toBeDefined()

    // 5. Execute REAL isolated delayed test-only preparation (ONLY Call 2 + Call 3 — ZERO teaching, ZERO Learner Brief!)
    const delayedPromptText = 'Delayed Transfer Check: A 1200 kg autonomous barge drifting at 2.5 m/s latches onto an unpowered 800 kg pontoon on calm water. Compute the shared speed and state the boundary condition.'
    let delayedProviderCalls = 0
    control.generateCompletionMock.mockReset()
    control.generateCompletionMock
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        delayedProviderCalls += 1
        // Verify ZERO private rubric criteria leaked into Call 2 prompt!
        expect(params.messages[1]!.content).not.toContain('essentialCriterionKeys')
        expect(params.messages[1]!.content).not.toContain('system-boundary')
        const payload = JSON.parse(params.messages[1]!.content) as {
          primaryObjective: { alias: string }
          primarySources: Array<{ alias: string }>
        }
        return {
          id: `delayed-c2-${++callCounter}`,
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(makeHeldOutApplication({
                primaryObjectiveAlias: payload.primaryObjective.alias,
                primarySourceAlias: payload.primarySources[0]!.alias,
                purpose: 'review',
                tag: 'delayed-transfer',
                promptText: delayedPromptText,
              })),
            },
          }],
          usage: { prompt_tokens: 140, completion_tokens: 160, total_tokens: 300 },
        }
      })
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        delayedProviderCalls += 1
        return {
          id: `delayed-ver-${++callCounter}`,
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: buildDelayedEntailmentResponse(params) },
          }],
          usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
        }
      })

    const delayedGenRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: delayedInfo.delayedJob._id,
      expectedRevision: 1,
    })
    expect(delayedGenRes).toMatchObject({ status: 'ready' })
    expect(delayedProviderCalls).toBe(2) // Isolated Call 2 + Call 3 ONLY (zero Call 1 teaching call!)

    const preparedDelayed = await t.run(async (ctx) => {
      const session = (await ctx.db.get(delayedInfo.delayedSession._id))!
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session._id))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(10)
      const opportunity = (await ctx.db.get(session.assessmentOpportunityId!))!
      const briefs = await ctx.db.query('learnLearnerBriefSnapshots')
        .withIndex('by_userId_and_studySessionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', session._id))
        .take(4)
      return { session, content, blocks, opportunity, briefs }
    })
    expect(preparedDelayed.session.status).toBe('ready')
    expect(preparedDelayed.content.briefSnapshotId).toBeUndefined()
    expect(preparedDelayed.briefs).toHaveLength(0) // ZERO Learner Brief created for test-only check!
    expect(preparedDelayed.blocks).toHaveLength(1) // ONLY held-out prompt block, ZERO teaching blocks!
    expect(preparedDelayed.opportunity.purpose.kind).toBe('retained_transfer')
    expect(preparedDelayed.opportunity.phase).toBe('ready')
    expect(preparedDelayed.opportunity.deliveryGrantId).toBeUndefined()
    expect(preparedDelayed.opportunity.scoringBinding).toMatchObject({
      kind: 'model',
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
    })

    // 6. Pre-due-time negative assertions: ZERO leakage & fail-closed start!
    expect(await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
    })).toEqual({ status: 'unavailable' })

    const preDueAssessment = await owner.query(api.learnV2Teaching.getAssessment, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: preparedDelayed.opportunity._id,
      flow: 'today',
    })
    expect(preDueAssessment).toMatchObject({
      status: 'ok',
      assessment: { status: 'unavailable', reasonCodes: ['outside_window'] },
    })
    expect(JSON.stringify(preDueAssessment)).not.toContain(delayedPromptText)

    await expect(owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
      expectedSessionRevision: preparedDelayed.session.revision,
      expectedContentRevision: preparedDelayed.content.revision,
      idempotencyKey: 'start-delayed-too-early',
    })).rejects.toThrow('Assessment delivery is unavailable')

    // 7. Due-time arrival -> REGISTERED delayed start -> prompt delivery via getAssessment -> sealed acceptance -> R5 scoring -> Phase E readiness!
    vi.setSystemTime(preparedDelayed.opportunity.openAt + 60_000)

    // Cross-owner caller denied cleanly!
    expect(await other.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
      expectedSessionRevision: preparedDelayed.session.revision,
      expectedContentRevision: preparedDelayed.content.revision,
      idempotencyKey: 'other-start-delayed',
    })).toEqual({ status: 'unavailable' })

    // Owner calls REGISTERED startStudySession -> grants delivery + advances session binding atomically!
    const delayedStart = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
      expectedSessionRevision: preparedDelayed.session.revision,
      expectedContentRevision: preparedDelayed.content.revision,
      idempotencyKey: 'start-delayed-on-time',
    })
    expect(delayedStart).toMatchObject({
      status: 'ok',
      result: {
        status: 'in_progress',
        sessionContentId: preparedDelayed.content._id,
        sessionContentRevision: preparedDelayed.content.revision,
      },
    })

    // Idempotent replay of startStudySession succeeds cleanly without duplicating grants!
    const delayedStartReplay = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
      expectedSessionRevision: preparedDelayed.session.revision,
      expectedContentRevision: preparedDelayed.content.revision,
      idempotencyKey: 'start-delayed-on-time',
    })
    expect(delayedStartReplay).toEqual(delayedStart)

    // Assessment isolation: getSessionContent STILL withholds test-only session content even after start!
    expect(await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: TEACHING_CONTRACT,
      studySessionId: preparedDelayed.session._id,
    })).toEqual({ status: 'unavailable' })

    // Registered getAssessment delivers the held-out prompt ONLY after delivery grant, without rubric disclosure!
    const deliveredAssessment = await owner.query(api.learnV2Teaching.getAssessment, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: preparedDelayed.opportunity._id,
      flow: 'today',
    })
    expect(deliveredAssessment).toMatchObject({
      status: 'ok',
      assessment: {
        status: 'delivered',
        phase: 'test_open',
        prompt: delayedPromptText,
      },
    })
    assertNoV2RubricDisclosure(deliveredAssessment)
    if (deliveredAssessment.status !== 'ok' || deliveredAssessment.assessment.status !== 'delivered') {
      throw new Error(`Expected delivered assessment: ${JSON.stringify(deliveredAssessment)}`)
    }

    // Registered sealed acceptance + R5 scoring!
    control.generateCompletionMock.mockReset()
    control.generateCompletionMock
      .mockImplementationOnce(async (params: GenerateParams) => makeScoringResponse(`r5-delayed-primary-${++callCounter}`, params.model, [
        { key: 'system-boundary', awarded: true },
        { key: 'equation-setup', awarded: true },
        { key: 'numeric-result', awarded: true },
      ]))
      .mockImplementationOnce(async (params: GenerateParams) => makeScoringResponse(`r5-delayed-guard-${++callCounter}`, params.model, [
        { key: 'system-boundary', awarded: true },
        { key: 'equation-setup', awarded: true },
        { key: 'numeric-result', awarded: true },
      ]))

    const deliveredState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: preparedDelayed.opportunity._id,
      flow: 'today',
    })
    if (deliveredState.status !== 'ok' || deliveredState.assessmentState.status !== 'available') {
      throw new Error(`Expected available assessment state: ${JSON.stringify(deliveredState)}`)
    }
    expect(deliveredState.assessmentState.phase).toBe('test_open')

    const delayedAccepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: TEACHING_CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'accept-delayed-check-submission-pass-3',
        response: {
          target: { assessmentOpportunityId: preparedDelayed.opportunity._id },
          expectedRevision: deliveredState.assessmentState.revision,
          payload: { kind: 'text', text: 'Zero external net force acts on the barge-pontoon system, so total momentum is conserved and final velocity is 1.5 m/s.' },
          confidence: 5,
        },
      },
    })
    if (delayedAccepted.status !== 'ok' || delayedAccepted.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted delayed check: ${JSON.stringify(delayedAccepted)}`)
    }

    const delayedScored = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      submissionId: delayedAccepted.receipt.submissionId,
      idempotencyKey: 'score-delayed-check-submission-pass-3',
    })
    expect(delayedScored).toMatchObject({
      status: 'ok',
      scoring: {
        status: 'scored',
        result: {
          scorePercent: 100,
        },
      },
    })
    assertNoV2RubricDisclosure(delayedScored)

    // Verify R5 scorer provenance & Phase E Mastery Ladder promotion to Independent + liveReadiness === true!
    const finalState = await t.run(async (ctx) => {
      const ladder = await getMasteryLadderStateForScope(ctx, OWNER.tokenIdentifier, blueprintRevisionId, obj1._id)
      const attempt = delayedScored.status === 'ok' && delayedScored.scoring.status === 'scored'
        ? await ctx.db.get(delayedScored.scoring.result.attemptId as Id<'masteryAttempts'>)
        : null
      const depAdmission = await readSessionPrerequisiteReadiness(ctx, OWNER.tokenIdentifier, {
        studySessionId: obj2LearningSession!._id,
        learningVoidId,
        blueprintRevisionId,
        primaryObjectiveId: obj2._id,
        expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const depBrief = await readBriefPrerequisiteSummaryForOwner(ctx, OWNER.tokenIdentifier, {
        studySessionId: obj2LearningSession!._id,
        learningVoidId,
        blueprintRevisionId,
        primaryObjectiveId: obj2._id,
        expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const obligation = await ctx.db.get(delayedInfo.obligation!._id)
      return { ladder, attempt, depAdmission, depBrief, obligation }
    })

    expect(finalState.attempt).toMatchObject({
      kind: 'retained_transfer',
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      allEssentialCriteriaMet: true,
    })
    expect(finalState.ladder.record).toMatchObject({
      rung: 'independent',
      liveReadiness: true,
      evidenceAvailability: 'available',
    })
    expect(finalState.ladder.record?.independentBasis).toHaveLength(3)
    expect(finalState.obligation).toMatchObject({ status: 'terminal', terminalDisposition: 'scored_pass' })
    // Dependent Objective B is NOW UNLOCKED across both admission and Learner Brief!
    expect(finalState.depAdmission.readiness.status).toBe('ready')
    expect(finalState.depBrief.readinessResult.status).toBe('ready')
  }, 30_000)

  test('negative control: default-off and non-Phase-E policies reject prospective v2 blueprints while historical v1 continues working identically', async () => {
    // 1. Default-off (Phase E OFF): v2 blueprint candidate rejected fail-closed, historical v1 admitted!
    control.hasPhaseE = false
    {
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'Off Policy Void', idempotencyKey: 'nc-off-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'nc-off-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'nc-off-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })

      // Provider returns v2 while Phase E is OFF -> rejected!
      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        expect(params.jsonSchema?.name).toBe('learn_v2_blueprint_candidate_v1')
        return {
          id: 'nc-off-v2-resp',
          model: params.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V2)) } }],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
        }
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'nc-off-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })).toEqual({ status: 'blocked' })

      // Direct commitBlueprintCandidate with v2 while Phase E is OFF -> fails closed!
      const lease = await t.run(async (ctx) => {
        await ctx.db.patch(genJob.job._id, {
          status: 'running', revision: 10, leaseToken: 'direct-lease', leaseExpiresAt: Date.now() + 60_000,
          dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
        })
        return 'direct-lease'
      })
      const v2DirectCandidate = {
        ...makeBlueprintAliasPayload(CONTRACT_V2),
        generatorVersion: 'test.v1',
        milestones: makeBlueprintAliasPayload(CONTRACT_V2).milestones.map(({ description, ...m }) => ({ ...m, ...(description ? { description } : {}) })),
        objectives: makeBlueprintAliasPayload(CONTRACT_V2).objectives.map(({ sourceAliases: _s, gapSourceAliases: _g, gapReason: _r, ...o }) => ({
          ...o, sourceSnapshotIds: [sourceSnapshotId], gapSourceSnapshotIds: [], assessmentContract: CONTRACT_V2,
        })),
      }
      // Original v1 commitBlueprintCandidate rejects v2 at argument validation identically to base!
      await expect(t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: lease, expectedJobRevision: 10,
        candidate: v2DirectCandidate as never,
      })).rejects.toThrow(/Validator error|ArgumentValidationError|learn-v2\.assessment\.v1/i)
      // Versioned v2 commit also fails closed while Phase E is OFF!
      await expect(t.mutation(internal.learnV2Teaching.commitTreatmentBlueprintCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: lease, expectedJobRevision: 10,
        candidate: v2DirectCandidate,
      })).rejects.toThrow()

      // Historical v1 commits and accepts cleanly under the same off policy!
      const v1DirectCandidate = {
        ...makeBlueprintAliasPayload(CONTRACT_V1),
        generatorVersion: 'test.v1',
        milestones: makeBlueprintAliasPayload(CONTRACT_V1).milestones.map(({ description, ...m }) => ({ ...m, ...(description ? { description } : {}) })),
        objectives: makeBlueprintAliasPayload(CONTRACT_V1).objectives.map(({ sourceAliases: _s, gapSourceAliases: _g, gapReason: _r, ...o }) => ({
          ...o, sourceSnapshotIds: [sourceSnapshotId], gapSourceSnapshotIds: [], assessmentContract: CONTRACT_V1,
        })),
      }
      await expect(t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: lease, expectedJobRevision: 10,
        candidate: v1DirectCandidate,
      })).resolves.toMatchObject({ status: 'map_review' })
    }

    // 2. Phase E ON, but Phase D-only epoch (no phaseEPolicies) -> rejects v2!
    control.hasPhaseE = true
    {
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_D_ONLY_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'Phase D Only Void', idempotencyKey: 'nc-pd-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'nc-pd-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'nc-pd-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        expect(params.jsonSchema?.name).toBe('learn_v2_blueprint_candidate_v1')
        return {
          id: 'nc-pd-v2-resp',
          model: params.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V2)) } }],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
        }
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'nc-pd-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })).toEqual({ status: 'blocked' })
    }
  })

  test('negative control (G-04): flag flip true -> false between blueprint dispatch and commit fails closed with zero persisted objectives', async () => {
    const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT, folderId, title: 'Flag Flip Void', idempotencyKey: 'nc-flip-void',
    })
    if (voidRes.status !== 'ok') throw new Error('expected ok')
    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'nc-flip-draft',
    })
    if (draftRes.status !== 'ok') throw new Error('expected ok')
    await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
    const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
      contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
      targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'nc-flip-intent',
    })
    if (intentRes.status !== 'ok') throw new Error('expected ok')
    await t.run(async (ctx) => {
      await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
      await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
    })

    control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
      // Flip Phase E flag OFF after dispatch, BEFORE commitBlueprintCandidate executes!
      control.hasPhaseE = false
      return {
        id: 'nc-flip-resp',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V2)) } }],
        usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
      }
    })

    const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
      contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
      expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'nc-flip-gen',
    })
    if (genJob.status !== 'ok') throw new Error('expected ok')
    expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
    })).toEqual({ status: 'blocked' })

    const persisted = await t.run(ctx => ctx.db.query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', draftRes.blueprintRevision._id))
      .take(10))
    expect(persisted).toHaveLength(0)
  })

  test('negative control: malformed v2 blueprint and v1 downgrade on Phase E epoch both fail closed', async () => {
    const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT, folderId, title: 'Malformed V2 Void', idempotencyKey: 'nc-bad-void',
    })
    if (voidRes.status !== 'ok') throw new Error('expected ok')
    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'nc-bad-draft',
    })
    if (draftRes.status !== 'ok') throw new Error('expected ok')
    const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
    const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
      contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
      targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'nc-bad-intent',
    })
    if (intentRes.status !== 'ok') throw new Error('expected ok')
    await t.run(async (ctx) => {
      await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
      await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
    })
    const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
      contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
      expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'nc-bad-gen',
    })
    if (genJob.status !== 'ok') throw new Error('expected ok')
    await t.run(async (ctx) => {
      await ctx.db.patch(genJob.job._id, {
        status: 'running', revision: 5, leaseToken: 'bad-lease', leaseExpiresAt: Date.now() + 60_000,
        dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
      })
    })

    const badUndeclaredEssential: LearnV2AssessmentContractV2 = {
      ...CONTRACT_V2,
      essentialCriterionKeys: ['nonexistent-key'],
    }
    const toCommitV2 = (c: LearnV2AssessmentContractV2) => ({
      ...makeBlueprintAliasPayload(c),
      generatorVersion: 'test.v1',
      milestones: makeBlueprintAliasPayload(c).milestones.map(({ description, ...m }) => ({ ...m, ...(description ? { description } : {}) })),
      objectives: makeBlueprintAliasPayload(c).objectives.map(({ sourceAliases: _s, gapSourceAliases: _g, gapReason: _r, ...o }) => ({
        ...o, sourceSnapshotIds: [sourceSnapshotId], gapSourceSnapshotIds: [], assessmentContract: c,
      })),
    })
    const toCommitV1 = (c: LearnV2AssessmentContract) => ({
      ...makeBlueprintAliasPayload(c),
      generatorVersion: 'test.v1',
      milestones: makeBlueprintAliasPayload(c).milestones.map(({ description, ...m }) => ({ ...m, ...(description ? { description } : {}) })),
      objectives: makeBlueprintAliasPayload(c).objectives.map(({ sourceAliases: _s, gapSourceAliases: _g, gapReason: _r, ...o }) => ({
        ...o, sourceSnapshotIds: [sourceSnapshotId], gapSourceSnapshotIds: [], assessmentContract: c,
      })),
    })

    // Undeclared essential criterion key -> rejected!
    await expect(t.mutation(internal.learnV2Teaching.commitTreatmentBlueprintCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: 'bad-lease', expectedJobRevision: 5,
      candidate: toCommitV2(badUndeclaredEssential),
    })).rejects.toThrow()

    // v1 downgrade on approved Phase E epoch -> rejected!
    await expect(t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: 'bad-lease', expectedJobRevision: 5,
      candidate: toCommitV1(CONTRACT_V1),
    })).rejects.toThrow()
  })

  test('negative control: unbound fixture retained_review session still rejected (delivery guard NOT relaxed), and revoked T0 evidence + teaching-gap violations fail closed', async () => {
    const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT, folderId, title: 'Delayed Guards Void', idempotencyKey: 'nc-guard-void',
    })
    if (voidRes.status !== 'ok') throw new Error('expected ok')
    const learningVoidId = voidRes.learningVoid._id
    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT, learningVoidId, expectedVoidRevision: 1, idempotencyKey: 'nc-guard-draft',
    })
    if (draftRes.status !== 'ok') throw new Error('expected ok')
    const blueprintRevisionId = draftRes.blueprintRevision._id
    const { sourceSnapshotId, sourceExcerptId } = await attachAcceptedSource(t, learningVoidId, blueprintRevisionId)

    const fixture = await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(learningVoidId, { status: 'active', activeBlueprintRevisionId: blueprintRevisionId, revision: 2 })
      await ctx.db.patch(blueprintRevisionId, { status: 'accepted', recordRevision: 2, acceptedAt: now })
      const milestoneId = await ctx.db.insert('learnMilestones', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'm1', order: 0, title: 'M1',
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'obj-1', milestoneId, order: 0,
        title: 'Momentum', capability: 'Apply momentum conservation', estimatedMinutes: 30, depth: 'working',
        coverage: 'strong', assessmentContract: CONTRACT_V2,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
      })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
        schedulerVersion: 'learn-v2.scheduler.v2',
        teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, acceptedAt: now, updatedAt: now,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: planRevisionId })

      // 1. Seeded unbound retained_review fixture (NO bound retained_transfer opportunity) -> MUST still throw!
      const unboundSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 2, scheduledStartAt: now, scheduledEndAt: now + HOUR_MS, timezone: 'UTC',
        placementKind: 'retained_review', teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier, studySessionId: unboundSessionId, studyPlanRevisionId: planRevisionId,
        blueprintRevisionId, objectiveId, revision: 1, status: 'published', inputDigest: 'fixture-digest',
        generatorVersion: 'fixture.v1', providerModel: 'openai/gpt-4o-mini',
        assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2), teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now, publishedAt: now,
      })

      // 2. Real bound delayed session with 2 prior ladder passes to test teaching-gap & revoked evidence fail-closed!
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, objectiveId, kind: 'independent_application',
        attemptedAt: now - 30 * HOUR_MS, acceptedAt: now - 30 * HOUR_MS, idempotencyKey: 'basis-pass-2',
        serverScorePercent: 100, usedHint: false, usedReveal: false, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const boundSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: now + 2 * HOUR_MS, scheduledEndAt: now + 4 * HOUR_MS,
        timezone: 'UTC', placementKind: 'retained_review', assessmentPurpose: 'retained_transfer',
        basisAttemptId, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const delayedJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId,
        studySessionId: boundSessionId, assessmentPurpose: 'retained_transfer', type: 'session_content_generation',
        status: 'queued', revision: 1, idempotencyKey: 'nc-bound-delayed-job', requestFingerprint: 'nc-fp',
        inputDigest: sha256LearnDigest('nc-in'), expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, expectedSessionRevision: 1,
        attempts: 0, dispatchSupportingSourceSnapshotIds: [sourceSnapshotId], providerEnabled: true,
        providerPolicyVersion: 'learn-v2.session-content-provider.v1', teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now, updatedAt: now,
      })
      // Seed ladder record with 2 prior independent passes (>= 24h ago) so only teaching-gap / evidence blocks!
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, objectiveId),
        rung: 'practising',
        liveReadiness: false,
        evidenceAvailability: 'available',
        independentBasis: [],
        retainedBasis: [],
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 2,
        thresholdPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderThreshold,
        transitionPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderTransition,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        teachingEpochPin: PHASE_E_EPOCH.ref,
        createdAt: now - 48 * HOUR_MS,
        updatedAt: now - 30 * HOUR_MS,
      })
      return { unboundSessionId, boundSessionId, delayedJobId, objectiveId, sourceExcerptId }
    })

    // Control A: Unbound fixture retained_review session MUST still reject with "Assessment delivery is unavailable"!
    await expect(owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: fixture.unboundSessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'nc-unbound-fixture',
    })).rejects.toThrow('Assessment delivery is unavailable')

    // Prepare the bound delayed check through the real isolated Call 2 + Call 3 pipeline!
    control.generateCompletionMock
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          primaryObjective: { alias: string }
          primarySources: Array<{ alias: string }>
        }
        return {
          id: 'nc-delayed-c2',
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(makeHeldOutApplication({
                primaryObjectiveAlias: payload.primaryObjective.alias,
                primarySourceAlias: payload.primarySources[0]!.alias,
                purpose: 'review',
                tag: 'nc-guard-check',
                promptText: 'Negative Control Delayed Check: A 750 kg rover at 4 m/s couples with a stationary 250 kg trailer. Compute final velocity and state the boundary condition.',
              })),
            },
          }],
          usage: { prompt_tokens: 120, completion_tokens: 140, total_tokens: 260 },
        }
      })
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: 'nc-delayed-ver',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildDelayedEntailmentResponse(params) } }],
        usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
      }))

    const execNcRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: fixture.delayedJobId, expectedRevision: 1,
    })
    if (execNcRes.status !== 'ready') {
      const dbgJob = await t.run(ctx => ctx.db.get(fixture.delayedJobId))
      throw new Error(`Expected ready, got ${JSON.stringify(execNcRes)} job=${JSON.stringify(dbgJob)}`)
    }

    const bound = await t.run(async (ctx) => {
      const session = (await ctx.db.get(fixture.boundSessionId))!
      const opportunity = (await ctx.db.get(session.assessmentOpportunityId!))!
      return { session, opportunity }
    })

    // Move to due time, then inject a recent teaching exposure (< 24h ago) -> MUST fail closed (teaching_gap_not_met)!
    vi.setSystemTime(bound.opportunity.openAt + 60_000)
    const teachingExpId = await t.run(async (ctx) => ctx.db.insert('learnAssessmentExposures', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: bound.opportunity.openAt - 2 * HOUR_MS,
      serverTime: bound.opportunity.openAt - 2 * HOUR_MS,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: fixture.objectiveId,
      purpose: 'teaching',
      status: 'granted',
      projectionDigest: 'recent-teaching-digest',
      deliveryReceiptHash: 'recent-teaching-receipt',
      policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
      provenanceVersion: 'learn-v2.teaching-delivery.today.v1',
      teachingExecutionRef: PHASE_E_EPOCH.ref,
    }))

    const gapBlockedState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: bound.opportunity._id,
      flow: 'today',
    })
    expect(gapBlockedState).toMatchObject({
      status: 'ok',
      assessmentState: { status: 'unavailable', reasonCodes: ['teaching_gap_not_met'] },
    })
    await expect(owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: bound.session._id,
      expectedSessionRevision: bound.session.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'nc-gap-blocked-start',
    })).rejects.toThrow('Assessment delivery is unavailable')

    // Clear recent teaching exposure, then revoke source evidence -> MUST fail closed (evidence_unavailable)!
    await t.run(async (ctx) => {
      await ctx.db.delete(teachingExpId)
      await ctx.db.patch(sourceSnapshotId, {
        effectiveStatus: 'unavailable',
        rightsStatus: 'prohibited',
      })
    })

    const revokedState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: bound.opportunity._id,
      flow: 'today',
    })
    expect(revokedState).toMatchObject({
      status: 'ok',
      assessmentState: { status: 'unavailable', reasonCodes: ['evidence_unavailable'] },
    })
    await expect(owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: bound.session._id,
      expectedSessionRevision: bound.session.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'nc-revoked-evidence-start',
    })).rejects.toThrow('Assessment delivery is unavailable')

    // Session must remain unstarted (`ready`) and opportunity must have NO deliveryGrantId!
    const afterDenied = await t.run(async (ctx) => ({
      session: (await ctx.db.get(bound.session._id))!,
      opportunity: (await ctx.db.get(bound.opportunity._id))!,
    }))
    expect(afterDenied.session.status).toBe('ready')
    expect(afterDenied.opportunity.deliveryGrantId).toBeUndefined()
    expect(afterDenied.opportunity.phase).toBe('ready')
  }, 20_000)

  test('Stage A #1 (R1a P1): Call 2 & Call 3 delayed-check dispatch markers recheck live T0 rights, Phase E policy, and entitlement with ZERO unauthorized verifier calls', async () => {
    const scenarios = ['t0_withdrawn_before_call3', 'phase_e_rolled_back_before_call3', 'entitlement_revoked_before_call3', 't0_withdrawn_before_call2'] as const
    for (const scenario of scenarios) {
      control.hasPhaseE = true
      control.generateCompletionMock.mockReset()
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: `Call3 Guard ${scenario}`, idempotencyKey: `c3-void-${scenario}`,
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const learningVoidId = voidRes.learningVoid._id
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId, expectedVoidRevision: 1, idempotencyKey: `c3-draft-${scenario}`,
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const blueprintRevisionId = draftRes.blueprintRevision._id
      const { sourceSnapshotId } = await attachAcceptedSource(t, learningVoidId, blueprintRevisionId)

      const seeded = await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.patch(learningVoidId, { status: 'active', activeBlueprintRevisionId: blueprintRevisionId, revision: 2 })
        await ctx.db.patch(blueprintRevisionId, { status: 'accepted', recordRevision: 2, acceptedAt: now })
        const milestoneId = await ctx.db.insert('learnMilestones', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'm1', order: 0, title: 'M1',
        })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'obj-1', milestoneId, order: 0,
          title: 'Momentum', capability: 'Apply momentum conservation', estimatedMinutes: 30, depth: 'working',
          coverage: 'strong', assessmentContract: CONTRACT_V2,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong',
        })
        const studyPlanId = await ctx.db.insert('studyPlans', {
          userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
        })
        const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
          revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
          schedulerVersion: 'learn-v2.scheduler.v2', teachingExecutionRef: PHASE_E_EPOCH.ref,
          createdAt: now, acceptedAt: now, updatedAt: now,
        })
        await ctx.db.patch(studyPlanId, { activeRevisionId: planRevisionId })
        const basisAttemptId = await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId, objectiveId, kind: 'independent_application',
          attemptedAt: now - 30 * HOUR_MS, acceptedAt: now - 30 * HOUR_MS, idempotencyKey: `c3-basis-${scenario}`,
          serverScorePercent: 100, usedHint: false, usedReveal: false, teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
          status: 'planned', revision: 1, scheduledStartAt: now + 2 * HOUR_MS, scheduledEndAt: now + 4 * HOUR_MS,
          timezone: 'UTC', placementKind: 'retained_review', assessmentPurpose: 'retained_transfer',
          basisAttemptId, teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId,
          studySessionId: sessionId, assessmentPurpose: 'retained_transfer', type: 'session_content_generation',
          status: 'queued', revision: 1, idempotencyKey: `c3-job-${scenario}`, requestFingerprint: `c3-fp-${scenario}`,
          inputDigest: sha256LearnDigest(`c3-in-${scenario}`), expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2,
          expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
          providerEnabled: true, providerPolicyVersion: 'learn-v2.session-content-provider.v1',
          teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
        })
        return { sessionId, jobId }
      })

      if (scenario === 't0_withdrawn_before_call2') {
        const lease = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'lease', tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.jobId, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('expected leased')
        const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'begin', tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.jobId,
          leaseToken: lease.leaseToken, expectedRevision: lease.revision,
        })
        if (begun.kind !== 'running') throw new Error('expected running')
        // Withdraw T0 source right BEFORE Call 2 dispatch marker!
        await t.run(ctx => ctx.db.patch(sourceSnapshotId, { rightsStatus: 'prohibited', effectiveStatus: 'unavailable' }))
        const markRes = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_dispatch', tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.jobId,
          leaseToken: lease.leaseToken, expectedRevision: begun.revision,
          providerRequestDigest: sha256LearnDigest('call2-req'),
          briefPayloadDigest: sha256LearnDigest('call2-req'),
          providerRequestBytes: 512,
          dispatchProtocolVersion: 2,
        })
        expect(markRes).toMatchObject({ kind: 'blocked', reason: 'evidence_unavailable' })
        const jobAfter = await t.run(ctx => ctx.db.get(seeded.jobId))
        const sessionAfter = await t.run(ctx => ctx.db.get(seeded.sessionId))
        expect(jobAfter?.status).toBe('blocked')
        expect(jobAfter?.terminalReason).toBe('evidence_unavailable')
        expect(jobAfter?.leaseToken).toBeUndefined()
        expect(sessionAfter?.status).toBe('blocked')
        expect(control.generateCompletionMock).toHaveBeenCalledTimes(0)
        continue
      }

      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          primaryObjective: { alias: string }
          primarySources: Array<{ alias: string }>
        }
        // Mutate live authority AFTER Call 2 completes, right BEFORE Call 3 verifier dispatch!
        if (scenario === 't0_withdrawn_before_call3') {
          await t.run(ctx => ctx.db.patch(sourceSnapshotId, { rightsStatus: 'prohibited', effectiveStatus: 'unavailable' }))
        }
        else if (scenario === 'phase_e_rolled_back_before_call3') {
          control.hasPhaseE = false
        }
        else if (scenario === 'entitlement_revoked_before_call3') {
          await t.mutation(internal.learnV2Access.setCohortEntitlement, {
            tokenIdentifier: OWNER.tokenIdentifier,
            enabled: false,
          })
        }
        return {
          id: `c3-app-${scenario}`,
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(makeHeldOutApplication({
                primaryObjectiveAlias: payload.primaryObjective.alias,
                primarySourceAlias: payload.primarySources[0]!.alias,
                purpose: 'review',
                tag: `c3-${scenario}`,
                promptText: `Delayed Call 3 Guard (${scenario}): A 400 kg pod at 6 m/s docks with an 800 kg module. Compute velocity and state the boundary condition.`,
              })),
            },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 140, total_tokens: 240 },
        }
      })

      const execRes = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.jobId, expectedRevision: 1,
      })
      expect(execRes).toEqual({ status: 'blocked' })
      // Call 2 ran once; Call 3 R4 verifier MUST have ZERO provider calls!
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      const [jobAfter, sessionAfter] = await t.run(ctx => Promise.all([ctx.db.get(seeded.jobId), ctx.db.get(seeded.sessionId)]))
      expect(jobAfter?.status).toBe('blocked')
      expect(jobAfter?.leaseToken).toBeUndefined()
      expect(jobAfter?.verifierRequestDigest).toBeUndefined()
      expect(sessionAfter?.status).toBe('blocked')
    }
  }, 20_000)

  test('Stage A #2 & #3 (R1b P2 + R1a P2): all-off v1 commitBlueprintCandidate validator parity & blueprint dispatch live authority recheck', async () => {
    // 1. All-off v1 validator parity: extra `essentialCriterionKeys` on v1 OR v2 candidate rejects at argument validation!
    control.hasPhaseE = false
    {
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'Parity Validator Void', idempotencyKey: 'p2-val-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'p2-val-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'p2-val-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'p2-val-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      const v1WithExtraEssential = {
        ...makeBlueprintAliasPayload(CONTRACT_V1),
        generatorVersion: 'test.v1',
        milestones: makeBlueprintAliasPayload(CONTRACT_V1).milestones.map(({ description, ...m }) => ({ ...m, ...(description ? { description } : {}) })),
        objectives: makeBlueprintAliasPayload(CONTRACT_V1).objectives.map(({ sourceAliases: _s, gapSourceAliases: _g, gapReason: _r, ...o }) => ({
          ...o, sourceSnapshotIds: [sourceSnapshotId], gapSourceSnapshotIds: [],
          assessmentContract: { ...CONTRACT_V1, essentialCriterionKeys: ['concept'] },
        })),
      }
      await expect(t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: 'unused', expectedJobRevision: 1,
        candidate: v1WithExtraEssential as never,
      })).rejects.toThrow(/Validator error|ArgumentValidationError|extra field/i)
    }

    // 2. Stage A #3: Blueprint dispatch rechecks live Phase E policy & entitlement before permitting provider call!
    for (const lossKind of ['phase_e_rollback', 'entitlement_revoked'] as const) {
      control.hasPhaseE = true
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: `Dispatch Guard ${lossKind}`, idempotencyKey: `bp-disp-void-${lossKind}`,
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: `bp-disp-draft-${lossKind}`,
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: `bp-disp-intent-${lossKind}`,
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: `bp-disp-gen-${lossKind}`,
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      const lease = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error('expected leased')
      const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
      })
      if (begun.status !== 'running') throw new Error('expected running')

      // Drop authority AFTER input load, right BEFORE provider dispatch marker!
      if (lossKind === 'phase_e_rollback') {
        control.hasPhaseE = false
      }
      else {
        await t.mutation(internal.learnV2Access.setCohortEntitlement, {
          tokenIdentifier: OWNER.tokenIdentifier,
          enabled: false,
        })
      }
      const dispatch = await t.mutation(internal.learnV2Teaching.markTreatmentBlueprintProviderDispatchStarted, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: genJob.job._id,
        leaseToken: lease.leaseToken,
        expectedRevision: begun.revision,
        supportingSourceSnapshotIds: [sourceSnapshotId],
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      })
      expect(dispatch).toEqual({
        status: 'blocked',
        reason: lossKind === 'phase_e_rollback' ? 'source_set_changed' : 'access_revoked',
      })
      const jobRow = await t.run(ctx => ctx.db.get(genJob.job._id))
      expect(jobRow?.status).toBe('blocked')
      expect(jobRow?.leaseToken).toBeUndefined()
      expect(jobRow?.checkpoint).toBeUndefined()
    }

    // 3. Paired negative + positive regression for pre-dispatch source-rights revalidation with Phase E ON and Phase G OFF:
    //    revoked source snapshot or revoked excerpt blocks v2 blueprint dispatch with zero provider calls;
    //    unrevoked positive control permits dispatch and completes cleanly.
    for (const mode of ['snapshot_revoked', 'excerpt_revoked', 'positive_live'] as const) {
      control.hasPhaseE = true
      control.generateCompletionMock.mockClear()
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: `Source Rights Guard ${mode}`, idempotencyKey: `bp-src-void-${mode}`,
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: `bp-src-draft-${mode}`,
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId, sourceExcerptId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: `bp-src-intent-${mode}`,
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: `bp-src-gen-${mode}`,
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      const lease = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })
      if (lease.kind !== 'leased') throw new Error('expected leased')
      const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
      })
      if (begun.status !== 'running') throw new Error('expected running')

      if (mode === 'snapshot_revoked') {
        await t.run(async (ctx) => {
          await ctx.db.patch(sourceSnapshotId, {
            rightsStatus: 'prohibited',
            effectiveStatus: 'unavailable',
            evidencePurgedAt: Date.now(),
          })
        })
      }
      else if (mode === 'excerpt_revoked') {
        await t.run(async (ctx) => {
          await ctx.db.patch(sourceExcerptId, {
            rightsStatus: 'prohibited',
            evidencePurgedAt: Date.now(),
          })
        })
      }

      const dispatch = await t.mutation(internal.learnV2Teaching.markTreatmentBlueprintProviderDispatchStarted, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: genJob.job._id,
        leaseToken: lease.leaseToken,
        expectedRevision: begun.revision,
        supportingSourceSnapshotIds: [sourceSnapshotId],
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      })
      if (mode === 'positive_live') {
        expect(dispatch).toEqual({ status: 'running' })
        const jobRow = await t.run(ctx => ctx.db.get(genJob.job._id))
        expect(jobRow?.status).toBe('running')
        expect(jobRow?.checkpoint).toBe('provider_dispatch_started')
      }
      else {
        expect(dispatch).toEqual({ status: 'blocked', reason: 'source_input_unavailable' })
        const jobRow = await t.run(ctx => ctx.db.get(genJob.job._id))
        expect(jobRow?.status).toBe('blocked')
        expect(jobRow?.terminalReason).toBe('source_input_unavailable')
        expect(jobRow?.leaseToken).toBeUndefined()
        expect(jobRow?.checkpoint).toBeUndefined()
        expect(control.generateCompletionMock).not.toHaveBeenCalled()
      }
    }

    // 4. End-to-end executeBlueprintGeneration with revoked source snapshot blocks with zero provider calls (Phase E ON, Phase G OFF).
    {
      control.hasPhaseE = true
      control.generateCompletionMock.mockClear()
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'E2E Revoked Source Guard', idempotencyKey: 'bp-e2e-src-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'bp-e2e-src-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'bp-e2e-src-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'bp-e2e-src-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(sourceSnapshotId, { rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
      })
      expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })).toEqual({ status: 'blocked' })
      expect(control.generateCompletionMock).not.toHaveBeenCalled()
    }
  }, 20_000)

  test('Stage A #4 (R1a P2 + R1b P2): historical v1 map accepted after Phase E enablement; v2 map edit validates retained rubrics & preserves/defaults depth', async () => {
    // 1. Historical v1 map generated while Phase E is OFF -> Phase E enabled -> edit + accept SUCCEED!
    control.hasPhaseE = false
    {
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'Historical V1 Map', idempotencyKey: 'hist-v1-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'hist-v1-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master momentum', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'hist-v1-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: 'hist-v1-bp-resp',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V1)) } }],
        usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
      }))
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'hist-v1-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })).toEqual({ status: 'awaiting_approval' })

      // NOW enable Phase E AFTER the v1 map was generated!
      control.hasPhaseE = true
      const bpNow = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
      const voidNow = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
      const acceptRes = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedRecordRevision: bpNow.recordRevision,
        expectedVoidRevision: voidNow.revision,
        idempotencyKey: 'hist-v1-accept-after-phase-e-on',
      })
      expect(acceptRes).toMatchObject({ status: 'ok', blueprintRevision: { status: 'accepted' } })

      // Registered calibration continuation on the historical v1 map MUST succeed after Phase E enablement!
      const prevCalModel = process.env.LEARN_V2_CALIBRATION_MODEL
      process.env.LEARN_V2_CALIBRATION_MODEL = 'openai/gpt-4o-mini'
      try {
        const histObjectives = await t.run(ctx => ctx.db.query('learnObjectives')
          .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', draftRes.blueprintRevision._id))
          .take(16))
        expect(histObjectives.length).toBeGreaterThanOrEqual(6)
        const bpAfterAccept = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
        const voidAfterAccept = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
        control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
          id: 'hist-v1-cal-score',
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                criterionResults: [
                  { key: 'accuracy', awarded: true, rationale: 'Correctly applies linear momentum conservation.' },
                  { key: 'application', awarded: true, rationale: 'Explains zero net external force boundary.' },
                ],
              }),
            },
          }],
          usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 },
        }))
        const calRes = await owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
          contract: TEACHING_CONTRACT,
          blueprintRevisionId: draftRes.blueprintRevision._id,
          objectiveId: histObjectives[0]!._id,
          expectedBlueprintRecordRevision: bpAfterAccept.recordRevision,
          expectedVoidRevision: voidAfterAccept.revision,
          response: 'In an isolated collision with zero net external force, total linear momentum is conserved.',
          confidence: 4,
          idempotencyKey: 'hist-v1-cal-after-phase-e-on',
        })
        expect(calRes).toMatchObject({
          status: 'ok',
          attempt: { status: 'completed', result: 'provisionally_known', replayed: false },
        })
        if (calRes.status !== 'ok' || calRes.attempt.status !== 'completed') throw new Error('expected completed')
        const calAttemptId = calRes.attempt.attemptId
        const calAttempt = await t.run(ctx => ctx.db.get(calAttemptId))
        expect(calAttempt?.rubricVersion).toBe('learn-v2.assessment.v1')
      }
      finally {
        if (prevCalModel === undefined) delete process.env.LEARN_V2_CALIBRATION_MODEL
        else process.env.LEARN_V2_CALIBRATION_MODEL = prevCalModel
      }
      void sourceSnapshotId
    }

    // 2. Prospective v2 map edit integrity: preserves stored depth, supplies v2 default depth for new objectives,
    //    AND rejects downgraded v1 or malformed v2 retained rubrics BEFORE writing edits!
    control.hasPhaseE = true
    {
      const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
      const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
        contract: TEACHING_CONTRACT, folderId, title: 'V2 Map Edit Integrity', idempotencyKey: 'v2-edit-void',
      })
      if (voidRes.status !== 'ok') throw new Error('expected ok')
      const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'v2-edit-draft',
      })
      if (draftRes.status !== 'ok') throw new Error('expected ok')
      const { sourceSnapshotId } = await attachAcceptedSource(t, voidRes.learningVoid._id, draftRes.blueprintRevision._id)
      const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, {
        contract: TEACHING_CONTRACT, blueprintRevisionId: draftRes.blueprintRevision._id, expectedBlueprintRecordRevision: 1,
        desiredOutcome: 'Master deep momentum', mode: 'apply', desiredDepth: 'deep', sourcePolicy: 'folder_plus_web',
        targetLocalDate: null, sessionMinutes: 30, idempotencyKey: 'v2-edit-intent',
      })
      if (intentRes.status !== 'ok') throw new Error('expected ok')
      await t.run(async (ctx) => {
        await ctx.db.patch(voidRes.learningVoid._id, { status: 'source_review' })
        await ctx.db.patch(draftRes.blueprintRevision._id, { status: 'source_review' })
      })
      control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: 'v2-edit-bp-resp',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(makeBlueprintAliasPayload(CONTRACT_V2)) } }],
        usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
      }))
      const genJob = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
        contract: TEACHING_CONTRACT, learningVoidId: voidRes.learningVoid._id, blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: intentRes.outcome.recordRevision, idempotencyKey: 'v2-edit-gen',
      })
      if (genJob.status !== 'ok') throw new Error('expected ok')
      expect(await t.action(internal.learnV2Blueprints.executeBlueprintGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier, jobId: genJob.job._id, expectedRevision: 1,
      })).toEqual({ status: 'awaiting_approval' })

      const initialObjs = await t.run(ctx => ctx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', draftRes.blueprintRevision._id))
        .take(20))
      expect(initialObjs).toHaveLength(6)
      // Give obj-1 a distinct stored depth ('foundational') to verify edit omits optional depth and preserves it!
      await t.run(ctx => ctx.db.patch(initialObjs[0]!._id, { depth: 'foundational' }))

      const baseEdit = {
        version: 'learn-v2.blueprint-candidate.v1' as const,
        generatorVersion: 'learn-v2.blueprint-generator.v1',
        milestones: [
          { key: 'm1', order: 0, title: 'Foundations' },
          { key: 'm2', order: 1, title: 'Applications' },
          { key: 'm3', order: 2, title: 'Synthesis' },
        ],
        objectives: [
          ...initialObjs.map((o, idx) => ({
            key: o.stableKey!,
            milestoneKey: idx < 2 ? 'm1' : idx < 4 ? 'm2' : 'm3',
            order: idx,
            title: o.title,
            capability: o.capability!,
            estimatedMinutes: 30,
            // depth intentionally omitted to test preservation!
            coverage: 'strong' as const,
            sourceSnapshotIds: [sourceSnapshotId],
            prerequisiteObjectiveKeys: idx === 0 ? [] : [initialObjs[idx - 1]!.stableKey!],
          })),
          {
            key: 'obj-new-7',
            milestoneKey: 'm3',
            order: 6,
            title: 'New Momentum Extension',
            capability: 'Extend momentum conservation to multi-body systems.',
            estimatedMinutes: 30,
            // depth intentionally omitted to test v2 default ('deep' -> 'advanced')!
            coverage: 'strong' as const,
            sourceSnapshotIds: [sourceSnapshotId],
            prerequisiteObjectiveKeys: ['obj-6'],
          },
        ],
      }

      const bpBeforeEdit = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
      const voidBeforeEdit = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
      const editRes = await owner.mutation(api.learnV2Teaching.replaceDraftMap, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedRecordRevision: bpBeforeEdit.recordRevision,
        expectedVoidRevision: voidBeforeEdit.revision,
        idempotencyKey: 'v2-edit-preserve-depth',
        candidate: baseEdit,
      })
      expect(editRes).toMatchObject({ status: 'ok', blueprintRevision: { status: 'map_review' } })

      const afterEditObjs = await t.run(ctx => ctx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', draftRes.blueprintRevision._id))
        .take(20))
      expect(afterEditObjs).toHaveLength(7)
      expect(afterEditObjs.find(o => o.stableKey === 'obj-1')?.depth).toBe('foundational')
      expect(afterEditObjs.find(o => o.stableKey === 'obj-2')?.depth).toBe('advanced')
      expect(afterEditObjs.find(o => o.stableKey === 'obj-new-7')?.depth).toBe('advanced')
      expect((afterEditObjs.find(o => o.stableKey === 'obj-new-7')?.assessmentContract as { version?: string })?.version).toBe(LEARN_V2_ASSESSMENT_V2_VERSION)

      // Now downgrade a retained objective's stored rubric to v1 -> replaceDraftMap MUST reject BEFORE writing!
      await t.run(ctx => ctx.db.patch(afterEditObjs[0]!._id, { assessmentContract: CONTRACT_V1 }))
      const bpBeforeBad = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
      const voidBeforeBad = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
      await expect(owner.mutation(api.learnV2Teaching.replaceDraftMap, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedRecordRevision: bpBeforeBad.recordRevision,
        expectedVoidRevision: voidBeforeBad.revision,
        idempotencyKey: 'v2-edit-reject-downgrade',
        candidate: baseEdit,
      })).rejects.toMatchObject({ data: { reasonCode: 'assessment_contract_unavailable' } })

      // Also malformed v2 essentialCriterionKeys on a retained objective -> replaceDraftMap MUST reject!
      await t.run(ctx => ctx.db.patch(afterEditObjs[0]!._id, {
        assessmentContract: { ...CONTRACT_V2, essentialCriterionKeys: ['missing_key'] },
      }))
      await expect(owner.mutation(api.learnV2Teaching.replaceDraftMap, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedRecordRevision: bpBeforeBad.recordRevision,
        expectedVoidRevision: voidBeforeBad.revision,
        idempotencyKey: 'v2-edit-reject-malformed-v2',
        candidate: baseEdit,
      })).rejects.toMatchObject({ data: { reasonCode: 'assessment_contract_unavailable' } })

      // Restore valid v2 rubric on obj-1, accept v2 map, and verify prospective v2 calibration control:
      // valid v2 objective succeeds with v2 rubric, while downgraded v1 objective on the v2 map fails closed!
      await t.run(ctx => ctx.db.patch(afterEditObjs[0]!._id, { assessmentContract: CONTRACT_V2 }))
      const bpBeforeV2Accept = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
      const voidBeforeV2Accept = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
      const v2AcceptRes = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
        contract: TEACHING_CONTRACT,
        blueprintRevisionId: draftRes.blueprintRevision._id,
        expectedRecordRevision: bpBeforeV2Accept.recordRevision,
        expectedVoidRevision: voidBeforeV2Accept.revision,
        idempotencyKey: 'v2-cal-control-accept',
      })
      expect(v2AcceptRes).toMatchObject({ status: 'ok', blueprintRevision: { status: 'accepted' } })

      const prevCalModel = process.env.LEARN_V2_CALIBRATION_MODEL
      process.env.LEARN_V2_CALIBRATION_MODEL = 'openai/gpt-4o-mini'
      try {
        const bpV2Cal = (await t.run(ctx => ctx.db.get(draftRes.blueprintRevision._id)))!
        const voidV2Cal = (await t.run(ctx => ctx.db.get(voidRes.learningVoid._id)))!
        control.generateCompletionMock.mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
          id: 'v2-cal-control-score',
          model: params.model,
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                criterionResults: [
                  { key: 'system-boundary', awarded: true, rationale: 'States zero net external force.' },
                  { key: 'equation-setup', awarded: true, rationale: 'Sets up momentum conservation.' },
                  { key: 'numeric-result', awarded: true, rationale: 'Computes exact coupled velocity.' },
                ],
              }),
            },
          }],
          usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 },
        }))
        const v2CalRes = await owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
          contract: TEACHING_CONTRACT,
          blueprintRevisionId: draftRes.blueprintRevision._id,
          objectiveId: afterEditObjs[0]!._id,
          expectedBlueprintRecordRevision: bpV2Cal.recordRevision,
          expectedVoidRevision: voidV2Cal.revision,
          response: 'With zero net external force, initial momentum equals final coupled momentum.',
          confidence: 4,
          idempotencyKey: 'v2-cal-control-valid',
        })
        expect(v2CalRes).toMatchObject({
          status: 'ok',
          attempt: { status: 'completed', result: 'provisionally_known', replayed: false },
        })
        if (v2CalRes.status !== 'ok' || v2CalRes.attempt.status !== 'completed') throw new Error('expected completed')
        const v2CalAttemptId = v2CalRes.attempt.attemptId
        const v2CalAttempt = await t.run(ctx => ctx.db.get(v2CalAttemptId))
        expect(v2CalAttempt?.rubricVersion).toBe(LEARN_V2_ASSESSMENT_V2_VERSION)

        // Tamper obj-2 on the v2 map down to v1 -> calibration MUST reject with Calibration objective not found!
        await t.run(ctx => ctx.db.patch(afterEditObjs[1]!._id, { assessmentContract: CONTRACT_V1 }))
        await expect(owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
          contract: TEACHING_CONTRACT,
          blueprintRevisionId: draftRes.blueprintRevision._id,
          objectiveId: afterEditObjs[1]!._id,
          expectedBlueprintRecordRevision: bpV2Cal.recordRevision,
          expectedVoidRevision: voidV2Cal.revision,
          response: 'Attempt on downgraded objective.',
          confidence: 3,
          idempotencyKey: 'v2-cal-control-reject-downgrade',
        })).rejects.toThrow('Calibration objective not found')
      }
      finally {
        if (prevCalModel === undefined) delete process.env.LEARN_V2_CALIBRATION_MODEL
        else process.env.LEARN_V2_CALIBRATION_MODEL = prevCalModel
      }
    }
  }, 20_000)

  test('Stage A #5 & #6 (R1a P2): slot-reuse registers/binds earned obligation idempotently, and 64-row history overflow fails closed', async () => {
    const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT, folderId, title: 'Slot Reuse & Overflow Void', idempotencyKey: 's56-void',
    })
    if (voidRes.status !== 'ok') throw new Error('expected ok')
    const learningVoidId = voidRes.learningVoid._id
    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT, learningVoidId, expectedVoidRevision: 1, idempotencyKey: 's56-draft',
    })
    if (draftRes.status !== 'ok') throw new Error('expected ok')
    const blueprintRevisionId = draftRes.blueprintRevision._id
    const { sourceSnapshotId } = await attachAcceptedSource(t, learningVoidId, blueprintRevisionId)

    // Seed an active plan with a pre-existing planned retained_review slot >= 48h after Pass 2!
    const seeded = await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(learningVoidId, { status: 'active', activeBlueprintRevisionId: blueprintRevisionId, revision: 2 })
      await ctx.db.patch(blueprintRevisionId, { status: 'accepted', recordRevision: 2, acceptedAt: now })
      const milestoneId = await ctx.db.insert('learnMilestones', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'm1', order: 0, title: 'M1',
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'obj-1', milestoneId, order: 0,
        title: 'Momentum', capability: 'Apply momentum conservation', estimatedMinutes: 30, depth: 'working',
        coverage: 'strong', assessmentContract: CONTRACT_V2,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
      })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
        schedulerVersion: 'learn-v2.scheduler.v2', teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now, acceptedAt: now, updatedAt: now,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: planRevisionId })
      const pass1Id = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, objectiveId, kind: 'independent_application',
        attemptedAt: now - 48 * HOUR_MS, acceptedAt: now - 48 * HOUR_MS, idempotencyKey: 's56-pass-1',
        serverScorePercent: 100, usedHint: false, usedReveal: false, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const pass2Id = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, objectiveId, kind: 'independent_application',
        attemptedAt: now, acceptedAt: now, idempotencyKey: 's56-pass-2',
        serverScorePercent: 100, usedHint: false, usedReveal: false, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const reusedSlotId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: now + 50 * HOUR_MS, scheduledEndAt: now + 51 * HOUR_MS,
        timezone: 'UTC', placementKind: 'retained_review', teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const seedCase1Id = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 48 * HOUR_MS,
        caseKey: 's56-case-1',
        scenarioFingerprint: sha256LearnDigest('s56-scenario-1'),
        solutionFingerprint: sha256LearnDigest('s56-solution-1'),
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const seedCase2Id = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        caseKey: 's56-case-2',
        scenarioFingerprint: sha256LearnDigest('s56-scenario-2'),
        solutionFingerprint: sha256LearnDigest('s56-solution-2'),
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const seedScoringBinding = {
        kind: 'deterministic' as const,
        engineVersion: 'keyed-scorer.v1',
        thresholdVersion: 'threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      const opp2Id = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        learningVoidId,
        blueprintRevisionId,
        blueprintRecordRevision: 2,
        objectiveId,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: sha256LearnDigest('s56-contract'),
        depth: 'working',
        scopeKind: 'v2',
        evidenceStatus: 'available',
        delayedCheckId: sha256LearnDigest('s56-opp2'),
        contextPins: { kind: 'calibration', origin: 'today' },
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'calibration',
          caseId: seedCase2Id,
          promptDigest: sha256LearnDigest('s56-prompt'),
          supportManifestDigest: sha256LearnDigest('s56-support'),
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          assessmentContractDigest: sha256LearnDigest('s56-contract'),
        },
        scoringBinding: seedScoringBinding,
        phase: 'scored_pass',
        revision: 1,
        eligibilityPolicyVersion: 'v1',
        operationalEligibility: 'eligible',
        dueAt: now,
        openAt: now,
        closeAt: now + HOUR_MS,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: 'learn-v2.response-delivery-pins.v1', confidenceRequested: true },
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const makeSeededResponse = async (tag: string, at: number, caseId: Id<'learnAssessmentCases'>) => {
        const exposureId = await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: at,
          serverTime: at,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          assessmentOpportunityId: opp2Id,
          caseId,
          purpose: 'practice',
          status: 'granted',
          projectionDigest: sha256LearnDigest(`s56-proj-${tag}`),
          deliveryReceiptHash: sha256LearnDigest(`s56-del-${tag}`),
          policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          provenanceVersion: 'learn-v2.today-delivery.v1',
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: at,
          learningVoidId,
          idempotencyKeyHash: sha256LearnDigest(`s56-receipt-${tag}`),
          requestDigest: sha256LearnDigest(`s56-req-${tag}`),
          commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          result: { kind: 'rejected', reasonCode: 'pending' },
          expiresAt: at + HOUR_MS,
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
        return await ctx.db.insert('learnResponses', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: at,
          scopeKind: 'v2',
          learningVoidId,
          blueprintRevisionId,
          blueprintRecordRevision: 2,
          objectiveId,
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          assessmentContractDigest: sha256LearnDigest('s56-contract'),
          depth: 'working',
          contextPins: { kind: 'calibration', origin: 'today' },
          evidenceStatus: 'available',
          acceptedAt: at,
          payloadDigest: sha256LearnDigest(`s56-payload-${tag}`),
          confidence: 4,
          assistanceSnapshot: {
            policyVersion: 'learn-v2.assistance.v2',
            state: 'unassisted',
            assistanceRevision: 1,
            substantiveHintUsedAt: null,
            answerRevealedAt: null,
            priorExposure: 'prospectively_unexposed',
            outsideHelp: 'not_reported',
            pasteObserved: false,
            focusLossObserved: false,
            instrumentationVersion: 'inst.v1',
            instrumentationProvenance: 'server_verified',
          },
          validitySnapshot: {
            policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          bodyAvailability: 'available',
          currentEligibility: 'eligible',
          responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          receiptId,
          assessmentOpportunityId: opp2Id,
          assessmentPins: {
            kind: 'calibration',
            caseId,
            promptDigest: sha256LearnDigest('s56-prompt'),
            supportManifestDigest: sha256LearnDigest('s56-support'),
            assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
            assessmentContractDigest: sha256LearnDigest('s56-contract'),
          },
          scoringBinding: seedScoringBinding,
          deliveryGrantId: exposureId,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'today',
          measurementContext: { status: 'not_enrolled' },
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
      }
      const sub1Id = await makeSeededResponse('1', now - 48 * HOUR_MS, seedCase1Id)
      const sub2Id = await makeSeededResponse('2', now, seedCase2Id)
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, objectiveId),
        rung: 'practising',
        liveReadiness: false,
        evidenceAvailability: 'available',
        independentBasis: [
          {
            submissionId: sub1Id,
            attemptId: pass1Id,
            caseId: seedCase1Id,
            sequence: 1,
            acceptedAtUtcMs: now - 48 * HOUR_MS,
            scoreCommittedAtUtcMs: now - 48 * HOUR_MS,
          },
          {
            submissionId: sub2Id,
            attemptId: pass2Id,
            caseId: seedCase2Id,
            sequence: 2,
            acceptedAtUtcMs: now,
            scoreCommittedAtUtcMs: now,
          },
        ],
        retainedBasis: [],
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 2,
        thresholdPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderThreshold,
        transitionPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderTransition,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        teachingEpochPin: PHASE_E_EPOCH.ref,
        createdAt: now - 48 * HOUR_MS,
        updatedAt: now,
      })
      return { planRevisionId, objectiveId, pass2Id, reusedSlotId, opp2Id, now }
    })

    // 1. Invoke schedulePhaseEMasteryLadderDelayedFollowUpInTx twice -> MUST reuse slot AND register exactly 1 materialized obligation!
    const { schedulePhaseEMasteryLadderDelayedFollowUpInTx } = await import('./lib/learnV2PhaseEDelayedCheck')
    let createdDelayedJobId: Id<'learnJobs'> | null = null
    for (let callIdx = 0; callIdx < 2; callIdx++) {
      await t.run(async (ctx) => {
        const opp = (await ctx.db.get(seeded.opp2Id))!
        const res = await schedulePhaseEMasteryLadderDelayedFollowUpInTx(ctx, {
          userId: OWNER.tokenIdentifier,
          learningVoidId,
          blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          studyPlanRevisionId: seeded.planRevisionId,
          opportunity: opp,
          attemptId: seeded.pass2Id,
          sourceIds: [sourceSnapshotId],
          now: seeded.now,
          timezone: 'UTC',
          teachingRef: PHASE_E_EPOCH.ref,
          scheduleContentGeneration: async ({ sessionId, expectedSessionRevision, idempotencyKey, plan, blueprint, voidRow }) => {
            createdDelayedJobId = await ctx.db.insert('learnJobs', {
              userId: OWNER.tokenIdentifier, learningVoidId: voidRow._id, blueprintRevisionId: blueprint._id,
              studyPlanRevisionId: plan._id, studySessionId: sessionId, assessmentPurpose: 'retained_transfer',
              type: 'session_content_generation', status: 'queued', revision: 1, idempotencyKey,
              requestFingerprint: idempotencyKey, inputDigest: sha256LearnDigest(idempotencyKey),
              expectedVoidRevision: voidRow.revision, expectedBlueprintRecordRevision: blueprint.recordRevision,
              expectedSessionRevision, attempts: 0, dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
              providerEnabled: true, providerPolicyVersion: 'learn-v2.session-content-provider.v1',
              teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: seeded.now, updatedAt: seeded.now,
            })
          },
        })
        expect(res?.sessionId).toBe(seeded.reusedSlotId)
      })
    }
    const obligationsBeforePub = await t.run(ctx => ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId).eq('status', 'materialized'))
      .take(10))
    expect(obligationsBeforePub).toHaveLength(1)
    expect(obligationsBeforePub[0]!.studySessionId).toBe(seeded.reusedSlotId)
    expect(obligationsBeforePub[0]!.basisAttemptId).toBe(seeded.pass2Id)

    // Publish the reused slot -> obligation MUST carry assessmentOpportunityId!
    control.generateCompletionMock
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        const payload = JSON.parse(params.messages[1]!.content) as { primaryObjective: { alias: string }, primarySources: Array<{ alias: string }> }
        return {
          id: 's5-reused-c2',
          model: params.model,
          choices: [{
            index: 0, finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(makeHeldOutApplication({
                primaryObjectiveAlias: payload.primaryObjective.alias,
                primarySourceAlias: payload.primarySources[0]!.alias,
                purpose: 'review',
                tag: 's5-reused',
                promptText: 'Reused Slot Check: A 900 kg shuttle at 5 m/s couples with a stationary 300 kg cargo bay. Compute final speed and state the isolation boundary.',
              })),
            },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        }
      })
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: 's5-reused-c3',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildDelayedEntailmentResponse(params) } }],
        usage: { prompt_tokens: 90, completion_tokens: 60, total_tokens: 150 },
      }))
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: createdDelayedJobId!, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const [reusedSession, obligationsAfterPub] = await t.run(ctx => Promise.all([
      ctx.db.get(seeded.reusedSlotId),
      ctx.db.query('learnEarnedObligations')
        .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId).eq('status', 'materialized'))
        .take(10),
    ]))
    expect(obligationsAfterPub).toHaveLength(1)
    expect(obligationsAfterPub[0]!.assessmentOpportunityId).toBe(reusedSession!.assessmentOpportunityId)

    // 2. Stage A #6: Seed > 64 prior sessions in the same plan -> delayed publication MUST fail closed (`novel_item_unavailable`)!
    const overflowJobId = await t.run(async (ctx) => {
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier, studyPlanRevisionId: seeded.planRevisionId, primaryObjectiveId: seeded.objectiveId,
          status: 'completed', revision: 1, scheduledStartAt: seeded.now - (i + 1) * HOUR_MS,
          scheduledEndAt: seeded.now - i * HOUR_MS, timezone: 'UTC', placementKind: 'learning',
          teachingExecutionRef: PHASE_E_EPOCH.ref,
        })
      }
      const overflowSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: seeded.planRevisionId, primaryObjectiveId: seeded.objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: seeded.now + 72 * HOUR_MS, scheduledEndAt: seeded.now + 74 * HOUR_MS,
        timezone: 'UTC', placementKind: 'retained_review', assessmentPurpose: 'retained_transfer',
        basisAttemptId: seeded.pass2Id, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      return await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId: seeded.planRevisionId,
        studySessionId: overflowSessionId, assessmentPurpose: 'retained_transfer', type: 'session_content_generation',
        status: 'queued', revision: 1, idempotencyKey: 's6-overflow-job', requestFingerprint: 's6-overflow-fp',
        inputDigest: sha256LearnDigest('s6-overflow-in'), expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2,
        expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
        providerEnabled: true, providerPolicyVersion: 'learn-v2.session-content-provider.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: seeded.now, updatedAt: seeded.now,
      })
    })
    control.generateCompletionMock
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
        const payload = JSON.parse(params.messages[1]!.content) as { primaryObjective: { alias: string }, primarySources: Array<{ alias: string }> }
        return {
          id: 's6-overflow-c2',
          model: params.model,
          choices: [{
            index: 0, finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(makeHeldOutApplication({
                primaryObjectiveAlias: payload.primaryObjective.alias,
                primarySourceAlias: payload.primarySources[0]!.alias,
                purpose: 'review',
                tag: 's6-overflow',
                promptText: 'Overflow Check: A 1100 kg sled at 3 m/s couples with a stationary 500 kg block. Compute final velocity and state isolation boundary.',
              })),
            },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        }
      })
      .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
        id: 's6-overflow-c3',
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildDelayedEntailmentResponse(params) } }],
        usage: { prompt_tokens: 90, completion_tokens: 60, total_tokens: 150 },
      }))
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: overflowJobId, expectedRevision: 1,
    })).toEqual({ status: 'blocked' })
    const overflowJob = await t.run(ctx => ctx.db.get(overflowJobId))
    expect(overflowJob?.status).toBe('blocked')
    expect(overflowJob?.terminalReason).toBe('novel_item_unavailable')
  }, 20_000)

  test('Stage A #7 & #8 (R1a P2 + R1b P2): stale #850 proof fails closed before serving, retry re-prepares cleanly, concurrent publications rebind unaffected siblings, and versioned getToday discovers treatment delayed checks while ordinary Today stays isolated', async () => {
    const { t, owner, folderId } = await setupTreatmentUser(PHASE_E_EPOCH)
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: TEACHING_CONTRACT, folderId, title: 'Novelty & Today Void', idempotencyKey: 's78-void',
    })
    if (voidRes.status !== 'ok') throw new Error('expected ok')
    const learningVoidId = voidRes.learningVoid._id
    const draftRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: TEACHING_CONTRACT, learningVoidId, expectedVoidRevision: 1, idempotencyKey: 's78-draft',
    })
    if (draftRes.status !== 'ok') throw new Error('expected ok')
    const blueprintRevisionId = draftRes.blueprintRevision._id
    const { sourceSnapshotId } = await attachAcceptedSource(t, learningVoidId, blueprintRevisionId)

    const seeded = await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(learningVoidId, { status: 'active', activeBlueprintRevisionId: blueprintRevisionId, revision: 2 })
      await ctx.db.patch(blueprintRevisionId, { status: 'accepted', recordRevision: 2, acceptedAt: now })
      const milestoneId = await ctx.db.insert('learnMilestones', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'm1', order: 0, title: 'M1',
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, stableKey: 'obj-1', milestoneId, order: 0,
        title: 'Momentum', capability: 'Apply momentum conservation', estimatedMinutes: 30, depth: 'working',
        coverage: 'strong', assessmentContract: CONTRACT_V2,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
      })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
        schedulerVersion: 'learn-v2.scheduler.v2', teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now, acceptedAt: now, updatedAt: now,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: planRevisionId })
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, objectiveId, kind: 'independent_application',
        attemptedAt: now - 30 * HOUR_MS, acceptedAt: now - 30 * HOUR_MS, idempotencyKey: 's78-basis',
        serverScorePercent: 100, usedHint: false, usedReveal: false, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const delayedSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: now + 2 * HOUR_MS, scheduledEndAt: now + 6 * HOUR_MS,
        timezone: 'UTC', placementKind: 'retained_review', assessmentPurpose: 'retained_transfer',
        basisAttemptId, teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const delayedJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId,
        studySessionId: delayedSessionId, assessmentPurpose: 'retained_transfer', type: 'session_content_generation',
        status: 'queued', revision: 1, idempotencyKey: 's78-delayed-job-1', requestFingerprint: 's78-fp-1',
        inputDigest: sha256LearnDigest('s78-in-1'), expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2,
        expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
        providerEnabled: true, providerPolicyVersion: 'learn-v2.session-content-provider.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref, createdAt: now, updatedAt: now,
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER.tokenIdentifier, learningVoidId, blueprintRevisionId, objectiveId,
        scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, objectiveId),
        rung: 'independent', liveReadiness: true, independentAttainedAtUtcMs: now - 10 * 24 * HOUR_MS,
        evidenceAvailability: 'available',
        independentBasis: [], retainedBasis: [], proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 2,
        thresholdPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderThreshold,
        transitionPolicyVersion: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderTransition,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        teachingEpochPin: PHASE_E_EPOCH.ref, createdAt: now - 12 * 24 * HOUR_MS, updatedAt: now - 10 * 24 * HOUR_MS,
      })
      return { planRevisionId, objectiveId, delayedSessionId, delayedJobId, now }
    })

    const mockDelayedGen = (tag: string, promptText: string) => {
      control.generateCompletionMock
        .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => {
          const payload = JSON.parse(params.messages[1]!.content) as { primaryObjective: { alias: string }, primarySources: Array<{ alias: string }> }
          return {
            id: `${tag}-c2`,
            model: params.model,
            choices: [{
              index: 0, finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify(makeHeldOutApplication({
                  primaryObjectiveAlias: payload.primaryObjective.alias,
                  primarySourceAlias: payload.primarySources[0]!.alias,
                  purpose: 'review',
                  tag,
                  promptText,
                })),
              },
            }],
            usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
          }
        })
        .mockImplementationOnce(async (params: GenerateParams): Promise<GenerateResponse> => ({
          id: `${tag}-c3`,
          model: params.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildDelayedEntailmentResponse(params) } }],
          usage: { prompt_tokens: 90, completion_tokens: 60, total_tokens: 150 },
        }))
    }

    // 1. Prepare Delayed Check (rev 1)
    mockDelayedGen('s78-rev1', 'Delayed Rev 1: A 1400 kg tug at 6 m/s couples with a stationary 600 kg barge. Compute final speed and state the isolation boundary.')
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: seeded.delayedJobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    // 2. Concurrent instructional session publication (unrelated distinct prompt) -> MUST rebind delayed check's unaffected proof!
    const { publishInstructionalSessionCases, sessionMeasurementScope } = await import('./lib/learnV2MeasurementItems')
    await t.run(async (ctx) => {
      const delayedSession = (await ctx.db.get(seeded.delayedSessionId))!
      const scope = (await sessionMeasurementScope(ctx, OWNER.tokenIdentifier, delayedSession)).scope
      await publishInstructionalSessionCases(ctx, OWNER.tokenIdentifier, scope, {
        blocks: [{ kind: 'application', content: 'Concurrent Distinct Instructional Session: A 20 kg cart at 10 m/s strikes a 30 kg stationary cart. Find final velocity.' }],
        claims: [{ claim: 'Total momentum is conserved in an isolated system.' }],
        assessmentRubric: CONTRACT_V2,
      })
    })

    // Move to due time -> delayed check MUST STILL be available (proof rebound cleanly)!
    const rev1State = await t.run(async (ctx) => {
      const session = (await ctx.db.get(seeded.delayedSessionId))!
      const opp = (await ctx.db.get(session.assessmentOpportunityId!))!
      return { session, opp }
    })
    vi.setSystemTime(rev1State.opp.openAt + 60_000)

    // Stage A #8: Ordinary Today stays 100% isolated (`empty`), while versioned `learnV2Teaching:getToday` discovers the due delayed check!
    expect(await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: rev1State.opp._id,
      flow: 'today',
    })).toMatchObject({
      status: 'ok',
      assessmentState: { status: 'available' },
    })
    expect(await owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'empty' })
    expect(await owner.query(api.learnV2Teaching.getToday, { contract: TEACHING_CONTRACT })).toMatchObject({
      status: 'available',
      today: {
        kind: 'ready',
        sessionId: seeded.delayedSessionId,
        contentRevision: 1,
        placementKind: 'retained_review',
        assessmentPurpose: 'retained_transfer',
        assessmentOpportunityId: rev1State.opp._id,
      },
    })

    // 3. Externally advance catalog revision (simulating a genuinely stale #850 proof!) -> MUST fail closed BEFORE serving!
    await t.run(async (ctx) => {
      const catalog = await ctx.db.query('learnAssessmentCatalogs')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .unique()
      if (!catalog) throw new Error('expected catalog')
      await ctx.db.patch(catalog._id, { catalogRevision: catalog.catalogRevision + 5 })
    })

    expect(await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: TEACHING_CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: rev1State.opp._id,
      flow: 'today',
    })).toMatchObject({
      status: 'ok',
      assessmentState: { status: 'unavailable', reasonCodes: ['novel_item_unavailable'] },
    })
    await expect(owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: seeded.delayedSessionId,
      expectedSessionRevision: rev1State.session.revision,
      expectedContentRevision: 1,
      idempotencyKey: 's78-start-stale-refused',
    })).rejects.toThrow('Assessment delivery is unavailable')
    // Must NEVER have granted delivery!
    expect((await t.run(ctx => ctx.db.get(rev1State.opp._id)))?.deliveryGrantId).toBeUndefined()

    // `learnV2Teaching:getToday` surfaces blocked + canRetryGeneration: true so learner is never stranded!
    expect(await owner.query(api.learnV2Teaching.getToday, { contract: TEACHING_CONTRACT })).toMatchObject({
      status: 'available',
      today: {
        kind: 'blocked',
        reason: 'novel_item_unavailable',
        sessionId: seeded.delayedSessionId,
        canRetryGeneration: true,
      },
    })

    // 4. Clean retry/re-preparation via registered `learnV2Teaching:retrySessionContentGeneration`!
    const retryRes = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
      contract: TEACHING_CONTRACT,
      studySessionId: seeded.delayedSessionId,
      expectedSessionRevision: rev1State.session.revision,
      idempotencyKey: 's78-retry-stale-delayed',
    })
    expect(retryRes).toMatchObject({ status: 'ok', result: { status: 'pending' } })
    if (retryRes.status !== 'ok') throw new Error('expected ok')

    mockDelayedGen('s78-rev2', 'Delayed Rev 2 Fresh: A 1600 kg railcar at 7 m/s couples with a stationary 400 kg flatcar. Compute final speed and explain the net external force condition.')
    expect(await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier, jobId: retryRes.result.jobId, expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })

    // Versioned getToday now discovers fresh rev 2 delayed check -> start -> deliver!
    const todayAfterRetry = await owner.query(api.learnV2Teaching.getToday, { contract: TEACHING_CONTRACT })
    expect(todayAfterRetry).toMatchObject({
      status: 'available',
      today: {
        kind: 'ready',
        sessionId: seeded.delayedSessionId,
        contentRevision: 2,
        placementKind: 'retained_review',
        assessmentPurpose: 'retained_transfer',
      },
    })
    if (todayAfterRetry.status !== 'available' || todayAfterRetry.today.kind !== 'ready') throw new Error('expected ready')
    const startedRev2 = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: TEACHING_CONTRACT,
      studySessionId: seeded.delayedSessionId,
      expectedSessionRevision: todayAfterRetry.today.sessionRevision,
      expectedContentRevision: 2,
      idempotencyKey: 's78-start-rev2-ok',
    })
    expect(startedRev2).toMatchObject({
      status: 'ok',
      result: { status: 'in_progress', sessionContentRevision: 2 },
    })
  }, 25_000)
})
