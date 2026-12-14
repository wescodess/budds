/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import type { retrieveLearnV2TargetedFolderEvidence } from '../server/utils/learn-v2-folder-evidence'
import {
  LEARN_RICH_CONTENT_VERSION,
  canonicalLearnRichContentText,
  type LearnRichContentBody,
} from '../shared/learn-rich-content'
import { loadReadyCanvas } from './learnAdaptiveCanvas'
import { createResponsePrivacyReadContext, propagatesResponseReadBudget } from './lib/learnV2PrivacyReadContext'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '../shared/learn-v2-formative'
import {
  sha256LearnDigest,
  type LearnV2RemediationRepairStrategy,
  type LearnV2TeachingPurpose,
} from '../shared/learn-v2-learner-brief'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_MASTERY_TRANSITION_VERSION } from '../shared/learn-v2-mastery'
import {
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
} from '../shared/learn-v2-mastery-v2'
import {
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
} from '../shared/learn-v2-measurement-report'
import { publishLearnReportCell } from '../shared/learn-v2-measurement-report-policy'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_VALIDITY_POLICY_VERSION,
} from '../shared/learn-v2-responses'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import { LEARN_V2_CALIBRATION_CREDIT_TTL_MS } from '../shared/learn-v2-scheduling'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  issueServerLearnV2CaseAlias,
  issueServerLearnV2SurfaceId,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import {
  buildSessionGenerationQueueBinding,
  deriveCalibrationWorkloadForOwner,
} from './lib/learnV2CalibrationWorkload'
import type { LearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { computeScopedHistoryWatermarkForOwner } from './lib/learnV2LearnerBrief'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import * as measurementScorerInventory from './lib/learnV2MeasurementScorerInventory'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import {
  buildPhaseDLiveComparisonHandoff,
  LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION,
  OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
  PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
  type PhaseDSealedPublishedReport,
} from './lib/learnV2PhaseDComparisonHandoff'
import {
  buildCanvasTeachingProjection,
  buildTodayTeachingProjection,
  loadPhaseDCanvasProjectionForOwner,
  loadPhaseDSessionProjectionForOwner,
  shouldFailClosedOnPhaseDRecord,
} from './lib/learnV2PhaseDCanvasProjection'
import {
  LEARN_V2_TEACHING_API_VERSION,
  learnCanvasTeachingProjectionSchema,
  learnTodayTeachingProjectionSchema,
} from '../shared/learn-v2-teaching-api'
import {
  evaluateRevisionReplacementGuard,
  registerEarnedObligation,
  registerProtectedWorkLink,
} from './lib/learnV2RevisionReplacement'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'
import { partialMeasurementReportCell } from '../tests/fixtures/learn-v2-measurement-report'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'

function buildFixtureEpoch(epochId = 'd12-test-epoch-v1') {
  const [contract] = LEARN_TEACHING_CONTRACTS
  const snapshot = {
    epochId,
    arm: 'treatment' as const,
    supportedContracts: [contract],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'prerequisite.d12.v1',
      calibration: 'calibration.d12.v1',
      learnerBrief: 'learner-brief.d12.v1',
      practiceExposure: 'practice-exposure.d12.v1',
      candidateCoverage: 'candidate-coverage.d12.v1',
      generator: 'generator.d12.v1',
      verifier: 'verifier.d12.v1',
      content: 'content.d12.v1',
      sourceLineage: 'source-lineage.d12.v1',
      help: 'help.d12.v1',
      scheduling: 'scheduling.d12.v1',
      reflow: 'reflow.d12.v1',
      replacement: 'replacement.d12.v1',
      transition: 'transition.d12.v1',
      scorer: 'scorer.d12.v1',
      renderer: 'renderer.d12.v1',
    },
    measurementProtocol: null,
  }
  const epoch = learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
  return { contract, epoch }
}

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  approvedEpochs: [] as LearnTeachingEpoch[],
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  scoring: false,
  delivery: false,
  enrollment: false,
  protocol: null as LearnMeasurementProtocol | null,
  actualHasEpochs: true,
  actualEpochCount: -1,
  actualPhaseDAdmission: undefined as boolean | undefined,
  actualPhaseDCanvasAdmission: undefined as boolean | undefined,
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
  retrieveFolderEvidenceMock: vi.fn<typeof retrieveLearnV2TargetedFolderEvidence>(),
}))

vi.mock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
  flags.actualHasEpochs = actual.HAS_APPROVED_LEARN_TEACHING_EPOCHS
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.hasEpochs
    },
  }
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  flags.actualEpochCount = actual.APPROVED_LEARN_TEACHING_EPOCHS.length
  flags.actualPhaseDAdmission = actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission
  flags.actualPhaseDCanvasAdmission = actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission
  const lookup = (epochId: string, digest: string) =>
    actual.buildLearnTeachingEpochRegistry(flags.approvedEpochs).lookup(epochId, digest)
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.approvedEpochs
    },
    FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: {
      get size() {
        return flags.approvedEpochs.length
      },
      lookup,
    },
    getFrozenLearnTeachingEpoch: lookup,
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return flags.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return flags.phaseDCanvasAdmission
      },
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (prop === 'responses') return flags.responses
        if (prop === 'scoring') return flags.scoring
        if (prop === 'delivery') return flags.delivery
        if (prop === 'enrollment') return flags.enrollment
        if (prop === 'reports' || prop === 'todayCanvasChecks') return false
        return Reflect.get(target, prop)
      },
    }),
  }
})
vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_E_CAPABILITIES: false,
    LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(actual.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])),
  }
})
vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_G_CAPABILITIES: false,
    LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(k => [k, false])),
  }
})

vi.mock('../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (params: GenerateParams) => flags.generateCompletionMock(params),
  }
})

vi.mock('../server/utils/learn-v2-folder-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/learn-v2-folder-evidence')>()
  return {
    ...actual,
    retrieveLearnV2TargetedFolderEvidence: (
      args: Parameters<typeof retrieveLearnV2TargetedFolderEvidence>[0],
    ) => flags.retrieveFolderEvidenceMock(args),
  }
})

vi.mock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => flags.protocol ?? actual.getFrozenLearnMeasurementProtocol(),
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const OWNER = {
  tokenIdentifier: 'https://auth.example.com|phase-d12-owner',
  name: 'Phase D12 Owner',
  email: 'phase-d12@example.com',
}
const BASE_NOW = Date.UTC(2026, 11, 7, 15, 0, 0)

const CANARY_RETRIEVAL_GUIDE = 'CANARY_D12_RETRIEVAL_GUIDE_8811'
const CANARY_PREDICTION_GUIDE = 'CANARY_D12_PREDICTION_GUIDE_8812'
const CANARY_EXPLANATION_PROSE = 'CANARY_D12_EXPLANATION_MECHANISM_8813'
const CANARY_MERMAID_DESC = 'Impulse across the collision boundary shifts total momentum between carts.'
const CANARY_WORKED_T2 = 'CANARY_D12_WORKED_EXAMPLE_T2_8814'
const CANARY_PRACTICE_FINAL_STEP = 'CANARY_D12_OMITTED_FINAL_STEP_8815'
const CANARY_PRACTICE_GUIDE = 'CANARY_D12_PRACTICE_GUIDE_8816'
const CANARY_APPLICATION_PROMPT = 'CANARY_D12_APPLICATION_B_PROMPT_8817'
const CANARY_TEACH_BACK_GUIDE = 'CANARY_D12_TEACH_BACK_GUIDE_8818'

const STANDARD_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Compute momentum transfer and justify conservation across the collision boundary.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

function setFlags(opts: {
  hasEpochs?: boolean
  approvedEpochs?: LearnTeachingEpoch[]
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
  responses?: boolean
  scoring?: boolean
  delivery?: boolean
  enrollment?: boolean
  protocol?: LearnMeasurementProtocol | null
}) {
  flags.hasEpochs = opts.hasEpochs ?? true
  flags.approvedEpochs = opts.approvedEpochs ?? []
  flags.phaseDAdmission = opts.phaseDAdmission ?? true
  flags.phaseDCanvasAdmission = opts.phaseDCanvasAdmission ?? true
  flags.responses = opts.responses ?? false
  flags.scoring = opts.scoring ?? false
  flags.delivery = opts.delivery ?? false
  flags.enrollment = opts.enrollment ?? false
  flags.protocol = opts.protocol ?? null
}

function makeMarkdownBody(source: string, claimOrders: number[]): LearnRichContentBody {
  return {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source, claimOrders }],
  }
}

function makeGuideMeta(essentialPoints: string[]): LearnV2ComparisonGuideMetadata {
  return {
    feedbackMode: 'reference_comparison',
    evaluationStatus: 'not_evaluated',
    essentialPoints,
  }
}

function buildSurface(spec: {
  role: LearnTeachingSurfaceRole
  targetObjectiveAlias: string
  caseAlias: string | null
  claimOrders: number[]
  body: LearnRichContentBody
  provenanceTier?: 'T0_accepted_evidence' | 'T1_fetched_attributed' | 'T2_illustrative_synthesis'
  comparisonGuide?: LearnV2ComparisonGuideMetadata | null
  fadedPractice?: LearnV2FadedPracticeMetadata | null
}) {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[spec.role]
  const comparisonGuide = spec.comparisonGuide ?? null
  const fadedPractice = spec.fadedPractice ?? null
  const canonicalText = canonicalLearnV2SurfaceText(spec.body, comparisonGuide)
  const provenanceTier = spec.provenanceTier ?? 'T0_accepted_evidence'
  const provenanceLabel = provenanceTier === 'T0_accepted_evidence'
    ? 'source_checked' as const
    : provenanceTier === 'T1_fetched_attributed'
      ? 'fetched_attributed' as const
      : 'not_source_checked' as const
  return {
    surfaceId: `surface_${spec.role}`,
    role: spec.role,
    path: descriptor.path,
    targetObjectiveId: spec.targetObjectiveAlias,
    evidenceGroup: descriptor.evidenceGroup,
    caseRole: descriptor.caseRole,
    caseAlias: spec.caseAlias,
    releaseBoundary: descriptor.releaseBoundary,
    provenanceTier,
    provenanceLabel,
    t1Attribution: null,
    body: spec.body,
    canonicalText,
    canonicalTextDigest: sha256LearnDigest(canonicalText),
    ranges: [
      {
        startCodeUnit: 0,
        endCodeUnit: canonicalText.length,
        kind: 'assertion' as const,
        claimOrders: [...spec.claimOrders],
      },
    ],
    claimOrders: [...spec.claimOrders],
    comparisonGuide,
    fadedPractice,
  }
}

function makeGeneratedV2Candidate(opts: {
  purpose: LearnV2TeachingPurpose
  workload: 'standard' | 'calibration_compact' | 'restored_from_compact'
  primaryObjectiveAlias: string
  primarySourceAlias: string
  variantTag: string
  overrideExplanation?: string
  overrideWorked?: string
  overridePracticePrompt?: string
  overrideFinalStepSummary?: string
  overrideApplication?: string
  caseAliases?: { worked: string, practice: string, application: string }
  remediationManifest?: {
    basisAttemptId: string
    repairStrategy: LearnV2RemediationRepairStrategy
    failedCaseAlias: string
    changedSurfaceRoles: Array<'prediction_prompt' | 'explanation_body' | 'worked_example_body' | 'practice_prompt' | 'independent_application_prompt'>
    changedClaimOrders: number[]
    changeSummary: string
  } | null
}) {
  const tag = opts.variantTag
  const aliases = opts.caseAliases ?? {
    worked: `case_${tag}_a`,
    practice: `case_${tag}_p`,
    application: `case_${tag}_b`,
  }
  const finalStepSummary = opts.overrideFinalStepSummary
    ?? `Step 3 (${tag}): Divide combined momentum by total coupled mass to solve final velocity.`

  const claims = [
    {
      order: 0,
      claim: `Total linear momentum is conserved in an isolated collision (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
    {
      order: 1,
      claim: `Internal impulse pairs sum to zero when external net force is zero (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: opts.primaryObjectiveAlias,
      supportSourceSnapshotIds: [opts.primarySourceAlias],
      t1Attribution: null,
    },
  ]

  const surfaces = [
    buildSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Before the walkthrough (${tag}): Predict how the combined speed changes after coupling.`, [0]),
    }),
    buildSurface({
      role: 'prediction_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Prediction guide (${tag}): Compare your prediction against zero external impulse.`, [1]),
      comparisonGuide: makeGuideMeta([`Equal and opposite internal impulses preserve total momentum (${tag}).`]),
    }),
    buildSurface({
      role: 'explanation_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0, 1],
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'markdown',
            source: opts.overrideExplanation
              ?? `In an isolated collision (${tag}), internal impulse pairs cancel so total momentum remains invariant.`,
            claimOrders: [0],
          },
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  A[System Before] --> B[Zero External Force]\n  B --> C[Momentum Conserved]',
            description: `System momentum before and after an isolated interaction (${tag}).`,
            claimOrders: [1],
          },
        ],
      },
    }),
    buildSurface({
      role: 'worked_example_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.worked,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.overrideWorked
          ?? `Worked Example A (${tag}): A 2 kg puck sliding at 6 m/s merges with a stationary 1 kg puck for 12 kg*m/s over 3 kg = 4 m/s.`,
        [0],
      ),
    }),
    buildSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.practice,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.overridePracticePrompt
          ?? `Faded Practice P (${tag}): A 4 kg cart moving at 5 m/s couples with a stationary 1 kg cart. Step 1: p_initial = 20 kg*m/s. Step 2: Total mass = 5 kg. Step 3: Complete the final calculation yourself.`,
        [0],
      ),
      fadedPractice: {
        totalSteps: 3,
        suppliedStepCount: 2,
        omittedStepIndexes: [2],
        finalStepSummary,
      },
    }),
    buildSurface({
      role: 'practice_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.practice,
      claimOrders: [1],
      body: makeMarkdownBody(`Practice guide (${tag}): ${finalStepSummary}`, [1]),
      comparisonGuide: makeGuideMeta([finalStepSummary]),
      fadedPractice: {
        totalSteps: 3,
        suppliedStepCount: 2,
        omittedStepIndexes: [2],
        finalStepSummary,
      },
    }),
    buildSurface({
      role: 'independent_application_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.application,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.overrideApplication
          ?? `Independent Application B (${tag}): A 500 kg orbital pod at 1.6 m/s latches onto a 300 kg module at rest. Compute the coupled drift speed and explain the boundary condition.`,
        [0],
      ),
    }),
    buildSurface({
      role: 'teach_back_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Teach-back (${tag}): Explain when momentum conservation breaks down across a system boundary.`, [0]),
    }),
    buildSurface({
      role: 'teach_back_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Teach-back guide (${tag}): Unbalanced external impulse changes total system momentum.`, [1]),
      comparisonGuide: makeGuideMeta([`External unbalanced force transfers impulse across the boundary (${tag}).`]),
    }),
  ]

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-content-generator.v2',
    purpose: opts.purpose,
    workload: opts.workload,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    retrievalState: { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const },
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: STANDARD_RUBRIC,
    surfaces,
    claims,
    remediationManifest: opts.remediationManifest ?? null,
  }
}

function buildPassingVerifierContent(verifierParams: GenerateParams): string {
  const userPayload = JSON.parse(verifierParams.messages[1]!.content) as {
    surfaceManifestDigest: string
    entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
    surfaces: Array<{ surfaceId: string, role: string, canonicalTextDigest: string }>
    retrievalCheck: { targetObjectiveAlias: string } | null
    remediationCheck: { basisAlias: string, predecessorContentDigest: string } | null
    applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
  }
  return JSON.stringify({
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    surfaceManifestDigest: userPayload.surfaceManifestDigest,
    entailmentDecisions: userPayload.entailmentPairs.map(pair => ({
      claimOrder: pair.claimOrder,
      sourceAlias: pair.sourceAlias,
      excerptAlias: pair.excerptAlias,
      excerptDigest: pair.excerptDigest,
      decision: 'entailed' as const,
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
    })),
    surfaceVerdicts: userPayload.surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      canonicalTextDigest: surface.canonicalTextDigest,
      decision: 'pass' as const,
      tierPolicyCompliant: true,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      confidence: 0.95,
      reasonCodes: [],
    })),
    retrievalTargetVerdict: userPayload.retrievalCheck
      ? {
          decision: 'pass' as const,
          targetObjectiveAlias: userPayload.retrievalCheck.targetObjectiveAlias,
          elicitsTargetCapability: true,
          usesOwnEvidenceGroup: true,
          confidence: 0.94,
          reasonCodes: [],
        }
      : null,
    remediationChangeVerdict: userPayload.remediationCheck
      ? {
          decision: 'pass' as const,
          basisAlias: userPayload.remediationCheck.basisAlias,
          predecessorContentDigest: userPayload.remediationCheck.predecessorContentDigest,
          changedReasoningVerified: true,
          freshCasesVerified: true,
          confidence: 0.93,
          reasonCodes: [],
        }
      : null,
    applicationSeparationVerdict: userPayload.applicationSeparationCheck
      ? {
          decision: 'pass' as const,
          applicationSurfaceId: userPayload.applicationSeparationCheck.applicationSurfaceId,
          applicationCanonicalTextDigest: userPayload.applicationSeparationCheck.applicationCanonicalTextDigest,
          holdsOutApplication: true,
          confidence: 0.95,
          reasonCodes: [],
        }
      : null,
  })
}

function makeCompletionResponse(id: string, model: string, content: string): GenerateResponse {
  return {
    id,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 220, completion_tokens: 320, total_tokens: 540 },
  }
}

/**
 * Seeds a complete Phase D v2 session graph with:
 * - Prior objective A (with prior delivery exposure + T0 retrieval source)
 * - Primary objective B (with T0 primary source + optional Mermaid explanation, T2 worked example, faded practice, guides)
 * - Optional third objective C forming a transitive prerequisite chain A -> B -> C
 */
async function seedSharedPhaseDGraph(options: {
  sessionStatus?: 'ready'
  withTransitiveChain?: boolean
  objectiveAMastery?: 'unseen' | 'independent' | 'needs_review'
  objectiveBMastery?: 'unseen' | 'independent' | 'needs_review'
  workloadTreatment?: 'standard' | 'calibration_compact'
  effectiveDurationMinutes?: number
  originalEstimatedMinutes?: number
  userMembership?: unknown
} = {}) {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const now = BASE_NOW
  const workloadTreatment = options.workloadTreatment ?? 'standard'
  const originalEstimatedMinutes = options.originalEstimatedMinutes ?? 45
  const effectiveDurationMinutes = options.effectiveDurationMinutes ?? (workloadTreatment === 'calibration_compact' ? 15 : originalEstimatedMinutes)

  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
      ...(options.userMembership !== undefined ? { learnTeachingMembership: options.userMembership as never } : {}),
    })

    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Phase D12 Physics Folder',
      documentCount: 2,
      updatedAt: now,
    })
    const hashA = 'a'.repeat(64)
    const hashB = 'b'.repeat(64)
    const docAId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'Impulse Notes.pdf',
      mimeType: 'application/pdf',
      fileSize: 2048,
      r2Key: 'docs/d12-impulse.pdf',
      status: 'success',
      contentHash: hashA,
      sourceRevision: `sha256:${hashA}`,
    })
    const docBId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'Momentum Conservation.pdf',
      mimeType: 'application/pdf',
      fileSize: 4096,
      r2Key: 'docs/d12-momentum.pdf',
      status: 'success',
      contentHash: hashB,
      sourceRevision: `sha256:${hashB}`,
    })

    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Collision Mechanics Mission',
      status: 'active',
      revision: 3,
      hasProgressionRecords: true,
      replacementGuardRevision: 1,
      createdAt: now - 100_000,
      updatedAt: now - 10_000,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 90_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt: now - 90_000,
      updatedAt: now - 90_000,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveAId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Define linear impulse',
      capability: 'Relate force duration to change in momentum',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: STANDARD_RUBRIC,
    })
    const objectiveBId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 1,
      title: 'Conserve linear momentum',
      capability: 'Apply momentum conservation across isolated collision boundaries',
      depth: 'working',
      estimatedMinutes: originalEstimatedMinutes,
      assessmentContract: STANDARD_RUBRIC,
    })
    const objectiveCId = options.withTransitiveChain
      ? await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 2,
          title: 'Analyze multi-stage recoil',
          capability: 'Chain impulse and momentum conservation across staged separations',
          depth: 'working',
          estimatedMinutes: 30,
          assessmentContract: STANDARD_RUBRIC,
        })
      : null

    if (options.withTransitiveChain && objectiveCId) {
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId: objectiveBId,
        prerequisiteObjectiveId: objectiveAId,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId: objectiveCId,
        prerequisiteObjectiveId: objectiveBId,
      })
    }

    await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: 'wm-d12-initial',
      instrumentationEpoch: 'epoch-2026-d12',
      measurementCapability: { enabled: false },
      createdAt: now - 95_000,
    })

    const srcIdentityA = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: 'd12-src-a',
      folderDocumentId: docAId,
      title: 'Impulse Notes',
    })
    const srcSnapshotA = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityA,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      objectKey: 'docs/d12-impulse.pdf',
      contentHash: hashA,
      sourceRevision: `sha256:${hashA}`,
      createdAt: now - 80_000,
    })
    const srcExcerptA = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: srcSnapshotA,
      locator: 'page:1',
      excerpt: 'Impulse equals net force multiplied by contact duration and equals the change in linear momentum.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId: objectiveAId,
      sourceSnapshotId: srcSnapshotA,
      coverage: 'strong',
    })

    const srcIdentityB = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: 'd12-src-b',
      folderDocumentId: docBId,
      title: 'Momentum Conservation',
    })
    const srcSnapshotB = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityB,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      objectKey: 'docs/d12-momentum.pdf',
      contentHash: hashB,
      sourceRevision: `sha256:${hashB}`,
      createdAt: now - 80_000,
    })
    const srcExcerptB = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: srcSnapshotB,
      locator: 'page:2',
      excerpt: 'In an isolated system with zero external net force, total linear momentum is conserved across collisions.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId: objectiveBId,
      sourceSnapshotId: srcSnapshotB,
      coverage: 'strong',
    })
    if (objectiveCId) {
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: objectiveCId,
        sourceSnapshotId: srcSnapshotB,
        coverage: 'strong',
      })
    }

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 70_000,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      createdAt: now - 70_000,
      updatedAt: now - 70_000,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    // Prior session for objective A so objective B has a verified retrieval target
    const priorSessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveAId,
      status: 'completed',
      revision: 2,
      scheduledStartAt: now - 86_400_000,
      scheduledEndAt: now - 84_600_000,
      timezone: 'UTC',
    })
    const priorExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now - 85_000_000,
      serverTime: now - 85_000_000,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: objectiveAId,
      studySessionId: priorSessionId,
      purpose: 'teaching',
      status: 'granted',
      projectionDigest: sha256LearnDigest('prior-a-teaching'),
      deliveryReceiptHash: sha256LearnDigest('prior-a-receipt'),
      policyVersion: 'learn-v2.teaching-delivery.v1',
      provenanceVersion: 'learn-v2.teaching-delivery.v1',
    })

    const targetObjectiveId = options.withTransitiveChain && objectiveCId ? objectiveCId : objectiveBId
    const sessionStatus = options.sessionStatus ?? 'ready'
    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: targetObjectiveId,
      status: sessionStatus,
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 3_600_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workloadTreatment,
      effectiveDurationMinutes,
      originalEstimatedMinutes,
    })

    const seedMasteryProof = async (
      objectiveId: Id<'learnObjectives'>,
      state: 'independent' | 'needs_review',
      sourceSnapshotId: Id<'learnSourceSnapshots'>,
      label: string,
    ) => {
      const scopeKey = await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, objectiveId)
      let attemptId: Id<'masteryAttempts'> | undefined
      if (state === 'independent') {
        attemptId = await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId,
          studyPlanRevisionId,
          kind: 'independent_application',
          idempotencyKey: `d12-prereq-proof-${label}-${objectiveId}`,
          attemptedAt: now - 50_000,
          acceptedAt: now - 50_000,
          serverScorePercent: 92,
          usedHint: false,
          usedReveal: false,
          confidence: 4,
          rubricVersion: STANDARD_RUBRIC.version,
          rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
          scorerVersion: 'learn-v2.scorer.v1',
          sourceSnapshotIdsJson: JSON.stringify([String(sourceSnapshotId)]),
          blueprintRecordRevision: 1,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'independent',
          masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
          masteryTransitionReason: 'unassisted_pass_independent',
          masteryRecordRevision: 1,
          result: 'independent',
        })
      }
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        scopeKey,
        state,
        recordRevision: 1,
        ...(attemptId ? { lastAttemptId: attemptId, readinessAttemptId: attemptId } : {}),
        updatedAt: now - 50_000,
      })
    }

    if (options.objectiveAMastery && options.objectiveAMastery !== 'unseen') {
      await seedMasteryProof(objectiveAId, options.objectiveAMastery, srcSnapshotA, 'obj-a')
    }
    if (options.objectiveBMastery && options.objectiveBMastery !== 'unseen') {
      await seedMasteryProof(objectiveBId, options.objectiveBMastery, srcSnapshotB, 'obj-b')
    }

    const watermark = await computeScopedHistoryWatermarkForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      retrievalObjectiveId: objectiveAId,
    })

    const briefSnapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      version: 'learn-v2.learner-brief.v1',
      asOfUtcMs: now - 20_000,
      recentWindowCutoffUtcMs: now - 7 * 86_400_000,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: workloadTreatment,
      effectiveScheduledMinutes: effectiveDurationMinutes,
      retrievalStatus: 'selected',
      retrievalObjectiveId: objectiveAId,
      retrievalPriorExposureId: priorExposureId,
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: watermark.catalogRevision,
      historyCoverageWatermark: watermark.historyCoverageWatermark,
      selectedPins: {
        sourceSnapshotPins: [
          {
            sourceSnapshotId: srcSnapshotB,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: srcExcerptB,
            excerptDigest: sha256LearnDigest('excerpt-b'),
          },
          {
            sourceSnapshotId: srcSnapshotA,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: srcExcerptA,
            excerptDigest: sha256LearnDigest('excerpt-a'),
          },
        ],
        observationSubmissionIds: [],
        priorContentPins: [],
        preferencePins: [],
        omissions: [],
      },
      policyVersions: {
        briefVersion: 'learn-v2.learner-brief.v1',
        generationPayloadVersion: 'learn-v2.generation-payload.v1',
        freshnessVersion: 'learn-v2.freshness.v1',
        reconciliationVersion: 'learn-v2.reconciliation.v1',
        misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
      },
      commandIntentDigest: sha256LearnDigest(`cmd-${sessionId}`),
      briefDigest: sha256LearnDigest(`brief-${sessionId}`),
      executionInputDigest: sha256LearnDigest(`exec-${sessionId}`),
      status: 'consumed',
      createdAt: now - 20_000,
      updatedAt: now - 20_000,
    })

    const contentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId: targetObjectiveId,
      revision: 1,
      status: 'published',
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      briefSnapshotId,
      teachingAvailability: 't0_backed',
      assessmentEligibility: 'eligible_t0',
      retrievalApplicability: 'selected',
      inputDigest: sha256LearnDigest(`content-input-${sessionId}`),
      generatorVersion: 'learn-v2.session-content-generator.v2',
      assessmentRubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
      createdAt: now - 15_000,
      publishedAt: now - 15_000,
    })

    // Seed claims: 0 (retrieval prompt), 1 (retrieval guide), 2 (prediction prompt), 3 (prediction guide),
    // 4 (explanation T0), 5 (worked_example T0), 6 (practice prompt), 7 (practice guide),
    // 8 (application prompt), 9 (teach_back prompt), 10 (teach_back guide)
    const claimSpecs: Array<{
      order: number
      claim: string
      tier: 'T0_accepted_evidence'
      group: 'primary' | 'retrieval'
      targetObjectiveId: Id<'learnObjectives'>
      snapshotId: Id<'learnSourceSnapshots'>
      excerptId: Id<'learnSourceExcerpts'>
    }> = [
      { order: 0, claim: 'Impulse equals net force multiplied by duration.', tier: 'T0_accepted_evidence', group: 'retrieval', targetObjectiveId: objectiveAId, snapshotId: srcSnapshotA, excerptId: srcExcerptA },
      { order: 1, claim: 'Retrieval guide claim on impulse-momentum equivalence.', tier: 'T0_accepted_evidence', group: 'retrieval', targetObjectiveId: objectiveAId, snapshotId: srcSnapshotA, excerptId: srcExcerptA },
      { order: 2, claim: 'Isolated collision systems conserve total linear momentum.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 3, claim: 'Prediction guide claim on zero external net force.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 4, claim: 'Internal impulse pairs cancel across the collision boundary.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 5, claim: 'Worked rail-cart collision applies momentum conservation to solve coupled speed.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 6, claim: 'Faded practice conservation setup claim.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 7, claim: 'Practice guide hidden completion claim.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 8, claim: 'Independent application prompt hidden claim.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 9, claim: 'Teach-back boundary condition prompt claim.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 10, claim: 'Teach-back guide hidden comparison claim.', tier: 'T0_accepted_evidence', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
    ]

    for (const spec of claimSpecs) {
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: spec.order,
        claim: spec.claim,
        provenanceTier: spec.tier,
        evidenceGroup: spec.group,
        targetObjectiveId: spec.targetObjectiveId,
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      if (spec.snapshotId && spec.excerptId) {
        await ctx.db.insert('learnClaimSupports', {
          userId: OWNER.tokenIdentifier,
          sessionContentClaimId: claimId,
          sourceSnapshotId: spec.snapshotId,
          sourceExcerptId: spec.excerptId,
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
      }
    }

    const retrievalPromptBody = makeMarkdownBody('Recall how impulse connects force duration to momentum change.', [0])
    const retrievalGuideMeta = makeGuideMeta([CANARY_RETRIEVAL_GUIDE])
    const retrievalGuideBody = makeMarkdownBody(`Retrieval guide: ${CANARY_RETRIEVAL_GUIDE}`, [1])
    const predictionPromptBody = makeMarkdownBody('Predict whether total momentum changes during an isolated collision.', [2])
    const predictionGuideMeta = makeGuideMeta([CANARY_PREDICTION_GUIDE])
    const predictionGuideBody = makeMarkdownBody(`Prediction guide: ${CANARY_PREDICTION_GUIDE}`, [3])
    const explanationBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: `Core mechanism: ${CANARY_EXPLANATION_PROSE}`, claimOrders: [4] },
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A[Impulse] --> B[Momentum]',
          description: CANARY_MERMAID_DESC,
          claimOrders: [4],
        },
      ],
    }
    const workedExampleBody = makeMarkdownBody(`Worked example: ${CANARY_WORKED_T2}`, [5])
    const practiceFaded: LearnV2FadedPracticeMetadata = {
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
      finalStepSummary: CANARY_PRACTICE_FINAL_STEP,
    }
    const practicePromptBody = makeMarkdownBody('Practice steps 1 and 2 given; complete Step 3 yourself.', [6])
    const practiceGuideMeta = makeGuideMeta([CANARY_PRACTICE_GUIDE])
    const practiceGuideBody = makeMarkdownBody(`Practice guide: ${CANARY_PRACTICE_GUIDE} (${CANARY_PRACTICE_FINAL_STEP})`, [7])
    const applicationBody = makeMarkdownBody(`Independent application: ${CANARY_APPLICATION_PROMPT}`, [8])
    const teachBackPromptBody = makeMarkdownBody('Explain in your own words when momentum is conserved.', [9])
    const teachBackGuideMeta = makeGuideMeta([CANARY_TEACH_BACK_GUIDE])
    const teachBackGuideBody = makeMarkdownBody(`Teach-back guide: ${CANARY_TEACH_BACK_GUIDE}`, [10])

    const blockDefs: Array<{
      order: number
      kind: 'retrieval' | 'cold_attempt' | 'explanation' | 'worked_example' | 'faded_example' | 'independent_application' | 'confidence_teach_back'
      role: LearnTeachingSurfaceRole
      targetObjectiveId: Id<'learnObjectives'>
      body: LearnRichContentBody
      claimOrders: number[]
      tier: 'T0_accepted_evidence' | 'T2_illustrative_synthesis'
      guide?: LearnV2ComparisonGuideMetadata
      faded?: LearnV2FadedPracticeMetadata
    }> = [
      { order: 0, kind: 'retrieval', role: 'retrieval_prompt', targetObjectiveId: objectiveAId, body: retrievalPromptBody, claimOrders: [0], tier: 'T0_accepted_evidence' },
      { order: 1, kind: 'retrieval', role: 'retrieval_guide', targetObjectiveId: objectiveAId, body: retrievalGuideBody, claimOrders: [1], tier: 'T0_accepted_evidence', guide: retrievalGuideMeta },
      { order: 2, kind: 'cold_attempt', role: 'prediction_prompt', targetObjectiveId, body: predictionPromptBody, claimOrders: [2], tier: 'T0_accepted_evidence' },
      { order: 3, kind: 'cold_attempt', role: 'prediction_guide', targetObjectiveId, body: predictionGuideBody, claimOrders: [3], tier: 'T0_accepted_evidence', guide: predictionGuideMeta },
      { order: 4, kind: 'explanation', role: 'explanation_body', targetObjectiveId, body: explanationBody, claimOrders: [4], tier: 'T0_accepted_evidence' },
      { order: 5, kind: 'worked_example', role: 'worked_example_body', targetObjectiveId, body: workedExampleBody, claimOrders: [5], tier: 'T0_accepted_evidence' },
      { order: 6, kind: 'faded_example', role: 'practice_prompt', targetObjectiveId, body: practicePromptBody, claimOrders: [6], tier: 'T0_accepted_evidence', faded: practiceFaded },
      { order: 7, kind: 'faded_example', role: 'practice_guide', targetObjectiveId, body: practiceGuideBody, claimOrders: [7], tier: 'T0_accepted_evidence', guide: practiceGuideMeta, faded: practiceFaded },
      { order: 8, kind: 'independent_application', role: 'independent_application_prompt', targetObjectiveId, body: applicationBody, claimOrders: [8], tier: 'T0_accepted_evidence' },
      { order: 9, kind: 'confidence_teach_back', role: 'teach_back_prompt', targetObjectiveId, body: teachBackPromptBody, claimOrders: [9], tier: 'T0_accepted_evidence' },
      { order: 10, kind: 'confidence_teach_back', role: 'teach_back_guide', targetObjectiveId, body: teachBackGuideBody, claimOrders: [10], tier: 'T0_accepted_evidence', guide: teachBackGuideMeta },
    ]

    const practicePromptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(practicePromptBody, null))
    for (const def of blockDefs) {
      const descriptor = LEARN_V2_SURFACE_REGISTRY[def.role]
      const canonicalText = canonicalLearnV2SurfaceText(def.body, def.guide ?? null)
      const canonicalDigest = sha256LearnDigest(canonicalText)
      const serverCaseAlias = issueServerLearnV2CaseAlias(def.role, canonicalDigest, practicePromptDigest)
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: def.order,
        kind: def.kind,
        content: canonicalText,
        claimOrdersJson: JSON.stringify(def.claimOrders),
        surfaceId: issueServerLearnV2SurfaceId(def.role),
        surfaceRole: def.role,
        surfacePath: descriptor.path,
        targetObjectiveId: def.targetObjectiveId,
        caseRole: descriptor.caseRole,
        ...(serverCaseAlias ? { caseAlias: serverCaseAlias } : {}),
        releaseBoundary: descriptor.releaseBoundary,
        provenanceTier: def.tier,
        richBodyJson: JSON.stringify(def.body),
        canonicalTextDigest: canonicalDigest,
        ...(def.guide ? { feedbackMode: def.guide.feedbackMode, evaluationStatus: def.guide.evaluationStatus, bindingManifestJson: JSON.stringify({ comparisonGuide: def.guide }) } : {}),
        ...(def.faded ? { fadedPracticeJson: JSON.stringify(def.faded) } : {}),
      })
    }

    await ctx.db.insert('studySessionRetrievalObjectives', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      blueprintRevisionId,
      objectiveId: objectiveAId,
      order: 0,
      priorDeliveryExposureId: priorExposureId,
    })

    const slotIds: Partial<Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>> = {}
    const createSlot = async (
      stage: LearnV2FormativeStage,
      promptRole: LearnTeachingSurfaceRole,
      guideRole: LearnTeachingSurfaceRole,
      slotTargetObjectiveId: Id<'learnObjectives'>,
      promptBody: LearnRichContentBody,
      guideBody: LearnRichContentBody,
      guideMeta: LearnV2ComparisonGuideMetadata,
    ) => {
      const promptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(promptBody, null))
      const guideDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(guideBody, guideMeta))
      const exposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        serverTime: now - 5_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: slotTargetObjectiveId,
        studySessionId: sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: sha256LearnDigest(`slot-exp-${sessionId}-${stage}`),
        policyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        provenanceVersion: `learn-v2.formative.${stage}.v1`,
      })
      const slotId = await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: slotTargetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId,
          studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: sessionId,
          sessionRevision: 1,
          sessionContentId: contentId,
          contentRevision: 1,
          contentInputDigest: sha256LearnDigest(`content-input-${sessionId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
        },
        stage,
        slotKey: `formative:${sessionId}:${stage}`,
        blockId: issueServerLearnV2SurfaceId(promptRole),
        promptDigest,
        promptRevision: 1,
        responseFormatVersion: 'learn-v2.short-text.v1',
        deliveryExposureId: exposureId,
        revision: 1,
        status: 'open',
        confidenceRequested: false,
        targetObjectiveId: slotTargetObjectiveId,
        targetRole: stage === 'retrieval' ? 'prior_objective' : 'primary_objective',
        promptSurfaceRole: promptRole,
        guideSurfaceRole: guideRole,
        guideDigest,
        guideRevision: 1,
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      })
      slotIds[stage] = slotId
    }

    await createSlot('retrieval', 'retrieval_prompt', 'retrieval_guide', objectiveAId, retrievalPromptBody, retrievalGuideBody, retrievalGuideMeta)
    await createSlot('prediction', 'prediction_prompt', 'prediction_guide', targetObjectiveId, predictionPromptBody, predictionGuideBody, predictionGuideMeta)
    await createSlot('practice', 'practice_prompt', 'practice_guide', targetObjectiveId, practicePromptBody, practiceGuideBody, practiceGuideMeta)
    await createSlot('teach_back', 'teach_back_prompt', 'teach_back_guide', targetObjectiveId, teachBackPromptBody, teachBackGuideBody, teachBackGuideMeta)

    const surfaceManifestDigest = sha256LearnDigest(`manifest-${contentId}`)
    const verifierRequestDigest = sha256LearnDigest(`ver-req-${contentId}`)
    const verifierResponseId = `ver-resp-${contentId}`
    const receiptBase = {
      version: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierModel: 'openrouter/anthropic/claude-d12-ver',
      verifierRequestDigest,
      verifierResponseId,
      verifiedAt: now - 14_000,
      entailmentPairCount: claimSpecs.length,
      surfaceVerdictCount: blockDefs.length,
      retrievalTargetVerified: true,
      remediationChangeVerified: false,
    }
    const validReceiptDigest = sha256LearnDigest({
      ...receiptBase,
      surfaceManifestDigest,
    })
    await ctx.db.patch(contentId, {
      surfaceManifestDigest,
      verifierRequestDigest,
      verificationReceipt: {
        ...receiptBase,
        receiptDigest: validReceiptDigest,
      },
    })

    const finalWatermark = await computeScopedHistoryWatermarkForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      retrievalObjectiveId: objectiveAId,
    })
    await ctx.db.patch(briefSnapshotId, {
      catalogRevision: finalWatermark.catalogRevision,
      historyCoverageWatermark: finalWatermark.historyCoverageWatermark,
      sessionContentId: contentId,
    })

    return {
      userId,
      folderId,
      docAId,
      docBId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      objectiveAId,
      objectiveBId,
      objectiveCId,
      targetObjectiveId,
      srcIdentityA,
      srcSnapshotA,
      srcExcerptA,
      srcIdentityB,
      srcSnapshotB,
      srcExcerptB,
      studyPlanId,
      studyPlanRevisionId,
      sessionId,
      contentId,
      priorExposureId,
      slotIds: slotIds as Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>,
    }
  })

  return { t, owner, ids }
}

async function seedLegacyV1Graph() {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const now = BASE_NOW
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
    })
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Legacy Baseline Folder',
      documentCount: 1,
      updatedAt: now,
    })
    const legacyHash = 'c'.repeat(64)
    const docId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'Baseline Notes.pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      r2Key: 'docs/d12-legacy.pdf',
      status: 'success',
      contentHash: legacyHash,
      sourceRevision: `sha256:${legacyHash}`,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Legacy Baseline Void',
      status: 'active',
      revision: 2,
      createdAt: now - 50_000,
      updatedAt: now - 10_000,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 40_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt: now - 40_000,
      updatedAt: now - 40_000,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Explain baseline conservation',
      capability: 'Explain baseline conservation clearly',
      estimatedMinutes: 25,
      assessmentContract: STANDARD_RUBRIC,
    })
    const srcIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: 'legacy-src-1',
      folderDocumentId: docId,
      title: 'Baseline Notes',
    })
    const srcSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityId,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      objectKey: 'docs/d12-legacy.pdf',
      contentHash: legacyHash,
      sourceRevision: `sha256:${legacyHash}`,
      createdAt: now - 30_000,
    })
    const srcExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: srcSnapshotId,
      locator: 'page:1',
      excerpt: 'Baseline conservation excerpt.',
      rightsStatus: 'permitted',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 30_000,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      createdAt: now - 30_000,
      updatedAt: now - 30_000,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'ready',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 3_600_000,
      timezone: 'UTC',
    })
    const contentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: sha256LearnDigest('legacy-content-input'),
      generatorVersion: 'learn-v2.session-content.v1',
      createdAt: now - 20_000,
      publishedAt: now - 20_000,
    })
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 0,
      claim: 'Baseline conservation holds in closed systems.',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId: OWNER.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceSnapshotId: srcSnapshotId,
      sourceExcerptId: srcExcerptId,
      entailment: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 0,
      kind: 'explanation',
      content: 'Legacy baseline explanation text.',
      claimOrdersJson: '[0]',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 1,
      kind: 'independent_application',
      content: 'Legacy baseline independent prompt.',
      claimOrdersJson: '[0]',
    })
    return { voidId, sessionId, contentId, objectiveId, studyPlanRevisionId }
  })
  return { t, owner, ids }
}

async function seedGenerationGraph(opts: {
  withCompactCalibration?: boolean
  originalMinutes?: number
} = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d12-gen')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d12-ver')

  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const now = BASE_NOW
  const originalMinutes = opts.originalMinutes ?? 60
  const effectiveDurationMinutes = opts.withCompactCalibration ? 15 : originalMinutes
  const workloadTreatment = opts.withCompactCalibration ? 'calibration_compact' as const : 'standard' as const

  const graph = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
    })
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'D12 Generation Folder',
      documentCount: 1,
      updatedAt: now,
    })
    const genHash = 'd'.repeat(64)
    await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'Momentum Textbook.pdf',
      mimeType: 'application/pdf',
      fileSize: 4096,
      r2Key: 'docs/d12-gen.pdf',
      status: 'success',
      contentHash: genHash,
      sourceRevision: `sha256:${genHash}`,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'D12 Generation Mission',
      status: 'scheduled',
      revision: 2,
      hasProgressionRecords: true,
      replacementGuardRevision: 1,
      createdAt: now - 100_000,
      updatedAt: now - 10_000,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 90_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      desiredOutcome: 'Solve isolated collision problems using momentum conservation',
      mode: 'understand',
      desiredDepth: 'working',
      sessionMinutes: originalMinutes,
      createdAt: now - 90_000,
      updatedAt: now - 90_000,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: 'wm-d12-gen-1',
      instrumentationEpoch: 'epoch-2026-d12',
      measurementCapability: { enabled: false },
      createdAt: now - 85_000,
    })
    const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Apply linear momentum conservation',
      capability: 'Solve isolated collision problems using momentum conservation',
      depth: 'working',
      estimatedMinutes: originalMinutes,
      assessmentContract: STANDARD_RUBRIC,
    })
    const srcIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'https://physics.example.org/d12-momentum',
      title: 'Momentum Textbook',
    })
    const primarySourceId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityId,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: now - 80_000,
    })
    const primaryExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: primarySourceId,
      locator: 'page:4',
      excerpt: 'In an isolated system with zero external net force, internal impulse pairs cancel and total linear momentum is conserved; divide combined momentum by total mass to obtain final speed.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId: primaryObjectiveId,
      sourceSnapshotId: primarySourceId,
      coverage: 'strong',
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 60_000,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      createdAt: now - 60_000,
      updatedAt: now - 60_000,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

    let calibrationAttemptId: Id<'masteryAttempts'> | undefined
    let workloadExpiresAt: number | undefined
    if (opts.withCompactCalibration) {
      const calAcceptedAt = now - 60_000
      workloadExpiresAt = calAcceptedAt + LEARN_V2_CALIBRATION_CREDIT_TTL_MS
      const calBase = {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: calAcceptedAt - 2_000,
      }
      const calCapability = {
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working' as const,
      }
      const calScoringBinding = {
        kind: 'model' as const,
        configurationId: 'd12-cal-scorer',
        configurationVersion: 'config.v1',
        configurationDigest: 'a'.repeat(64),
        requestedModel: 'openrouter/anthropic/claude-d12-scorer',
        routingMode: 'legacy_auto' as const,
        endpoint: null,
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        promptVersion: 'prompt.v1',
        responseSchemaVersion: 'verdict.v1',
        parserVersion: 'parser.v1',
        guardVersion: 'guard.v1',
        thresholdVersion: 'threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      const calCaseId = await ctx.db.insert('learnAssessmentCases', {
        ...calBase,
        caseKey: 'cal-case-d12-1',
        scenarioFingerprint: 'c'.repeat(64),
        solutionFingerprint: 'd'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const calAssessmentPins = {
        kind: 'calibration' as const,
        caseId: calCaseId,
        promptDigest: sha256LearnDigest('cal-prompt-d12'),
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        supportManifestDigest: 'support-hash-d12',
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...calBase,
        scopeKind: 'v2',
        ...calCapability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: `cal-d12-${primaryObjectiveId}`,
        purpose: { kind: 'calibration' },
        assessmentPins: calAssessmentPins,
        scoringBinding: calScoringBinding,
        phase: 'scored_pass',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: calAcceptedAt - 5_000,
        openAt: calAcceptedAt - 5_000,
        closeAt: calAcceptedAt + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        ...calBase,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        assessmentOpportunityId: oppId,
        purpose: 'calibration',
        status: 'granted',
        projectionDigest: sha256LearnDigest('cal-proj'),
        deliveryReceiptHash: sha256LearnDigest('cal-receipt'),
        serverTime: calAcceptedAt - 2_000,
        policyVersion: 'learn-v2.calibration.v1',
        provenanceVersion: 'learn-v2.calibration.v1',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...calBase,
        learningVoidId: voidId,
        idempotencyKeyHash: sha256LearnDigest('cal-key'),
        requestDigest: sha256LearnDigest('cal-req'),
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        result: { kind: 'rejected', reasonCode: 'pending' },
        expiresAt: calAcceptedAt + 86_400_000,
      })
      const payload = { kind: 'text' as const, text: 'Unassisted calibration answer demonstrating momentum conservation.' }
      const payloadDigest = await privacyDigest(payload)
      const submissionId = await ctx.db.insert('learnResponses', {
        ...calBase,
        scopeKind: 'v2',
        ...calCapability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        acceptedAt: calAcceptedAt,
        payloadDigest,
        confidence: 5,
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          state: 'unassisted',
          assistanceRevision: 1,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'instrumentation.v1',
          instrumentationProvenance: 'server',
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
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId,
        assessmentOpportunityId: oppId,
        assessmentPins: calAssessmentPins,
        scoringBinding: calScoringBinding,
        deliveryGrantId: grantId,
        baselineEpoch: 'd12-epoch',
        flow: 'v2_today',
      })
      await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId, acceptedAt: calAcceptedAt }, expiresAt: undefined })
      await ctx.db.patch(oppId, { submissionId, deliveryGrantId: grantId })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...calBase,
        evidenceStatus: 'available',
        submissionId,
        learningVoidId: voidId,
        aggregate: { learningVoidId: voidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: primarySourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash-d12',
        },
      })
      calibrationAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        studyPlanRevisionId: planRevisionId,
        kind: 'calibration',
        attemptedAt: calAcceptedAt,
        acceptedAt: calAcceptedAt,
        idempotencyKey: 'cal-d12-attempt-1',
        submissionId,
        assessmentOpportunityId: oppId,
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: STANDARD_RUBRIC.version,
        rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        sourceSnapshotIdsJson: JSON.stringify([primarySourceId]),
        blueprintRecordRevision: 1,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'provisionally_known',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'provisionally_known',
      })
      await ctx.db.patch(oppId, { authoritativeAttemptId: calibrationAttemptId })
      const calScoreJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'cal-score-job-d12-1',
        createdAt: calAcceptedAt,
        updatedAt: calAcceptedAt,
      })
      const calExecId = await ctx.db.insert('learnScoringExecutions', {
        ...calBase,
        ...calCapability,
        evidenceStatus: 'available',
        assessmentOpportunityId: oppId,
        submissionId,
        jobId: calScoreJobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: 'cal-lease-d12-1',
        dispatchedAt: calAcceptedAt,
        responseDigest: payloadDigest,
        assessmentPins: calAssessmentPins,
        scoringBinding: calScoringBinding,
        frozenConfiguration: { digest: 'a'.repeat(64), snapshot: '{}' },
        requestDigest: 'b'.repeat(64),
        requestBytes: 128,
        transportSettingsDigest: 'c'.repeat(64),
        observedIdentity: { status: 'deterministic', engineVersion: 'v1' },
        outcome: 'validated',
        usage: null,
        authoritativeAttemptId: calibrationAttemptId,
        integrityResult: 'passed',
      })
      await ctx.db.patch(calibrationAttemptId, { scoringExecutionId: calExecId })
      const calScopeKey = await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, primaryObjectiveId)
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        scopeKey: calScopeKey,
        state: 'provisionally_known',
        recordRevision: 1,
        lastAttemptId: calibrationAttemptId,
        updatedAt: calAcceptedAt,
      })
      for (const extraOrder of [1, 2]) {
        const extraObjId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: extraOrder,
          title: `Calibrated Sibling ${extraOrder}`,
          capability: `Explain calibrated sibling ${extraOrder}`,
          depth: 'working',
          estimatedMinutes: 30,
          assessmentContract: STANDARD_RUBRIC,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: OWNER.tokenIdentifier,
          objectiveId: extraObjId,
          sourceSnapshotId: primarySourceId,
          coverage: 'strong',
        })
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          objectiveId: extraObjId,
          blueprintRevisionId,
          studyPlanRevisionId: planRevisionId,
          kind: 'calibration',
          idempotencyKey: `cal-sibling-d12-${extraOrder}`,
          serverScorePercent: 90,
          usedHint: false,
          usedReveal: false,
          attemptedAt: calAcceptedAt,
          acceptedAt: calAcceptedAt,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'provisionally_known',
          masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
          result: 'provisionally_known',
        })
      }
    }

    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 3_600_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workloadTreatment,
      effectiveDurationMinutes,
      originalEstimatedMinutes: originalMinutes,
      ...(calibrationAttemptId ? { workloadProofAttemptId: calibrationAttemptId } : {}),
      ...(workloadExpiresAt !== undefined ? { workloadExpiresAt } : {}),
    })

    const binding = buildSessionGenerationQueueBinding({
      studySessionId: sessionId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId,
      sessionRevision: 1,
      sourceSnapshotIds: [primarySourceId],
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workloadTreatment,
      effectiveDurationMinutes,
      originalEstimatedMinutes: originalMinutes,
      workloadProofAttemptId: calibrationAttemptId ?? null,
      workloadProofDigest: calibrationAttemptId ? sha256LearnDigest({ calAttempt: calibrationAttemptId }) : null,
      workloadExpiresAt: workloadExpiresAt ?? null,
      basisAttemptId: null,
    })

    const jobId = await ctx.db.insert('learnJobs', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      studySessionId: sessionId,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: `d12-gen-job-${sessionId}`,
      requestFingerprint: binding.queueInputDigest,
      inputDigest: binding.queueInputDigest,
      commandIntentDigest: binding.commandIntentDigest,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 1,
      attempts: 0,
      dispatchSupportingSourceSnapshotIds: [primarySourceId],
      providerEnabled: true,
      providerModel: 'openrouter/anthropic/claude-d12-gen',
      providerPolicyVersion: 'learn-v2.session-content-provider.v1',
      createdAt: now,
      updatedAt: now,
    })

    return {
      folderId,
      voidId,
      blueprintRevisionId,
      primaryObjectiveId,
      primarySourceId,
      primaryExcerptId,
      planId,
      planRevisionId,
      sessionId,
      jobId,
      calibrationAttemptId,
    }
  })

  return { t, owner, graph }
}

async function snapshotTableCounts(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => ({
    studySessions: (await ctx.db.query('studySessions').take(200)).length,
    learningThreads: (await ctx.db.query('learningThreads').take(200)).length,
    learningThreadActivities: (await ctx.db.query('learningThreadActivities').take(200)).length,
    learnActivityCommandReceipts: (await ctx.db.query('learnActivityCommandReceipts').take(200)).length,
    learnReadinessSnapshots: (await ctx.db.query('learnReadinessSnapshots').take(200)).length,
    learnPlanCommandReceipts: (await ctx.db.query('learnPlanCommandReceipts').take(200)).length,
    learnAssessmentExposures: (await ctx.db.query('learnAssessmentExposures').take(200)).length,
  }))
}

const originalLearnV2Flag = process.env.LEARN_V2_ENABLED

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  process.env.LEARN_V2_ENABLED = 'true'
  setFlags({ hasEpochs: false, approvedEpochs: [], phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false, scoring: false, delivery: false })
  flags.generateCompletionMock.mockReset()
  flags.retrieveFolderEvidenceMock.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalLearnV2Flag === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = originalLearnV2Flag
})

describe('Phase D12: Shared Today/Canvas projections & server exits', () => {
  test('AC #3 & #6: real source defaults stay off, master phaseDAdmission gates phaseDCanvasAdmission, and baseline/corrupt accounts fail closed', async () => {
    // 1. Real unmocked M1 Closed-Beta defaults in code are enabled with the frozen initial epoch.
    expect(flags.actualHasEpochs).toBe(true)
    expect(flags.actualEpochCount).toBe(1)
    expect(flags.actualPhaseDAdmission).toBe(true)
    expect(flags.actualPhaseDCanvasAdmission).toBe(true)

    // 2. Master phaseDAdmission=false MUST keep Canvas disabled even if phaseDCanvasAdmission=true!
    const { t, owner, ids } = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    setFlags({ hasEpochs: true, phaseDAdmission: false, phaseDCanvasAdmission: true })

    expect(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })).toBeNull()
    expect(await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })
    expect(await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'canvas',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })
    const attachBlockedMaster = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-master-off-attach',
    })
    expect(attachBlockedMaster).toMatchObject({ kind: 'not_admitted', reasonCode: 'unavailable' })

    // 3. Today-only (phaseDAdmission=true, phaseDCanvasAdmission=false) opens Today while keeping Canvas fail-closed!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: false })
    const todayCandidate = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    expect(todayCandidate?.teachingPhaseD).toMatchObject({
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      purpose: 'continuing_lesson',
      formativeStage: { currentStage: 'retrieval' },
    })

    const beforeCanvasDenied = await snapshotTableCounts(t)
    const attachCanvasOff = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-canvas-off-attach',
    })
    expect(attachCanvasOff).toMatchObject({ kind: 'not_admitted', reasonCode: 'unavailable' })
    expect(await snapshotTableCounts(t)).toEqual(beforeCanvasDenied)

    // 4. Attach while Canvas is enabled, pause thread, then turn Canvas off -> getCanvas, getThread, getThreadActivityEvidence, resumeThread all fail closed!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true })
    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-enable-attach-1',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected attached')

    const left = await owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attached.threadId,
      expectedRevision: 2,
      idempotencyKey: 'd12-pause-before-off',
    })
    expect(left.kind).toBe('ok')

    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: false })
    expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toBeNull()
    expect(await owner.query(api.learnAdaptive.getThread, { threadId: attached.threadId })).toBeNull()
    const evidenceOff = await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: attached.threadId,
      activityId: attached.activityId,
    })
    expect(evidenceOff).toMatchObject({ kind: 'factual', eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
    const resumeOff = await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'd12-resume-when-canvas-off',
    })
    expect(resumeOff).toMatchObject({ kind: 'blocked', code: 'phase_d_teaching_disabled' })

    // 5. Explicit baseline learner NEVER receives Phase D even when both flags are ON!
    const { epoch } = buildFixtureEpoch('d12-approved-epoch-v1')
    setFlags({ hasEpochs: true, approvedEpochs: [epoch], phaseDAdmission: true, phaseDCanvasAdmission: true })
    await t.run(ctx => ctx.db.patch(ids.userId, {
      learnTeachingMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'baseline',
        epochId: epoch.epochId,
        digest: epoch.digest,
        boundAt: BASE_NOW - 10_000,
      },
    }))
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })).toBeNull()
    expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toBeNull()
    expect(await owner.query(api.learnAdaptive.getThread, { threadId: attached.threadId })).toBeNull()
    expect(await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: attached.threadId,
      activityId: attached.activityId,
    })).toMatchObject({ eligibility: 'blocked', claims: [] })
    expect(await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'd12-resume-baseline-blocked',
    })).toMatchObject({ kind: 'blocked', code: 'phase_d_teaching_disabled' })

    // 6. Corrupt membership fails closed everywhere.
    await t.run(ctx => ctx.db.patch(ids.userId, {
      learnTeachingMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment',
        epochId: '',
        digest: 'not-a-valid-sha256-digest',
        boundAt: BASE_NOW - 10_000,
      },
    }))
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })).toBeNull()
    expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toBeNull()
    expect(await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: attached.threadId,
      activityId: attached.activityId,
    })).toBeNull()
    expect(await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'd12-resume-corrupt-blocked',
    })).toMatchObject({ kind: 'blocked', code: 'unavailable' })

    // 7. Unapproved treatment epoch fails closed everywhere.
    await t.run(ctx => ctx.db.patch(ids.userId, {
      learnTeachingMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment',
        epochId: 'unapproved-epoch-v99',
        digest: `sha256:${'f'.repeat(64)}`,
        boundAt: BASE_NOW - 10_000,
      },
    }))
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })).toBeNull()
    expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toBeNull()
  })

  test('AC #1 & #2: Today and Canvas share exact stage, canonical response, revision, grant, Mermaid rich segments, per-surface public claims, and zero pre-commit leak', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const { t, owner, ids } = await seedSharedPhaseDGraph({
      sessionStatus: 'ready',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 45,
      originalEstimatedMinutes: 45,
    })

    // Attach ready Phase D v2 session on Canvas
    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-parity-attach',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected attached')

    // Stored learningThreadActivities row MUST NOT hold unreleased explanation, guide, or application text!
    const storedActivity = await t.run(async (ctx) => {
      const thread = (await ctx.db.get(attached.threadId))!
      return (await ctx.db.get(thread.currentActivityId!))!
    })
    const storedJson = JSON.stringify(storedActivity)
    for (const canary of [
      CANARY_RETRIEVAL_GUIDE,
      CANARY_PREDICTION_GUIDE,
      CANARY_EXPLANATION_PROSE,
      CANARY_WORKED_T2,
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_TEACH_BACK_GUIDE,
    ]) {
      expect(storedJson).not.toContain(canary)
    }

    // Compare Today and Canvas at ready (pre-start) stage
    const [todayCandidateReady, todayContentReady, canvasReady, evidenceReady] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
      owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: attached.threadId,
        activityId: attached.activityId,
      }),
    ])

    expect(todayCandidateReady?.teachingPhaseD?.formativeStage.currentStage).toBe('retrieval')
    expect(todayContentReady && 'formativeStage' in todayContentReady ? todayContentReady.formativeStage?.currentStage : undefined).toBe('retrieval')
    expect(canvasReady?.phaseDTeaching?.formativeStage.currentStage).toBe('retrieval')
    expect(canvasReady?.phaseDTeaching?.purpose).toBe(todayContentReady && 'purpose' in todayContentReady ? todayContentReady.purpose : undefined)
    expect(canvasReady?.phaseDTeaching?.workload).toEqual(todayContentReady && 'workload' in todayContentReady ? todayContentReady.workload : undefined)
    expect(canvasReady?.phaseDTeaching?.retrievalState).toEqual({
      status: 'selected',
      targetObjectiveId: ids.objectiveAId,
    })
    expect(canvasReady?.phaseDTeaching?.surfaces.map(s => s.role)).toEqual(['retrieval_prompt'])
    expect(canvasReady?.activity.primitive).toBeNull()
    expect(canvasReady?.responsePrompt).toBeNull()

    // Zero pre-commit leak across Canvas, fallback, and Evidence!
    const preCommitCanvasJson = JSON.stringify({ canvasReady, evidenceReady })
    for (const canary of [
      CANARY_RETRIEVAL_GUIDE,
      CANARY_PREDICTION_GUIDE,
      CANARY_EXPLANATION_PROSE,
      CANARY_WORKED_T2,
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_TEACH_BACK_GUIDE,
    ]) {
      expect(preCommitCanvasJson).not.toContain(canary)
    }
    expect(evidenceReady?.eligibility).toBe('eligible')
    expect(evidenceReady?.claims).toHaveLength(1)
    expect(evidenceReady?.claims[0]).toMatchObject({
      order: 0,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'retrieval',
      targetObjectiveId: ids.objectiveAId,
      surfaceRoles: ['retrieval_prompt'],
    })

    // Start session via real Today public startStudySession mutation & mark Canvas activity started
    const startedToday = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-parity-start-0001',
    })
    expect(startedToday).toMatchObject({ status: 'in_progress' })
    await t.run(async (ctx) => {
      for (const slotId of Object.values(ids.slotIds)) {
        const slot = (await ctx.db.get(slotId))!
        if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
          await ctx.db.patch(slotId, {
            contextPins: { ...slot.contextPins, sessionRevision: 2 },
          })
        }
      }
      await ctx.db.patch(storedActivity._id, { status: 'started' })
    })

    // Direct legacy submitCanvasResponse MUST fail closed on a Phase D v2 session!
    await expect(owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      threadId: attached.threadId,
      activityId: attached.activityId,
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedRevision: 2,
      response: 'Attempt to bypass canonical ledger',
      confidence: 4,
      idempotencyKey: 'd12-legacy-submit-bypass',
    })).rejects.toThrow('canonical V2 response ledger')
    expect((await t.run(ctx => ctx.db.get(storedActivity._id)))?.submittedResponse).toBeUndefined()

    // Now advance through retrieval and prediction via canonical V2 response + feedback endpoints!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true })

    const retrievalSubmit = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-submit-retrieval-1',
      response: {
        target: { responseSlotId: ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse equals net force times duration and shifts linear momentum.' },
      },
    })
    expect(retrievalSubmit.kind).toBe('accepted')
    if (retrievalSubmit.kind !== 'accepted') throw new Error('Expected accepted retrieval')

    const retrievalGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-grant-retrieval-1',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })
    expect(retrievalGrant.status).toBe('granted')
    if (retrievalGrant.status !== 'granted') throw new Error('Expected granted retrieval guide')

    // Verify Today & Canvas recover the EXACT same retrieval response, grant, and stage (`prediction`)!
    const [todayStageAfterRet, canvasAfterRet] = await Promise.all([
      owner.query(api.learnV2Responses.getFormativeStageState, {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: ids.sessionId,
        flow: 'today',
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
    ])
    expect(todayStageAfterRet.status).toBe('available')
    if (todayStageAfterRet.status !== 'available') throw new Error('Expected available Today stage')
    expect(canvasAfterRet?.phaseDTeaching?.formativeStage.compactStageState).toEqual(todayStageAfterRet.compactStageState)
    expect(canvasAfterRet?.phaseDTeaching?.surfaces.map(s => s.role)).toEqual(todayStageAfterRet.surfaces.map(s => s.role))
    expect(canvasAfterRet?.phaseDTeaching?.withheldSurfaces).toEqual(todayStageAfterRet.withheldSurfaces)

    const retSlotOnCanvas = canvasAfterRet?.phaseDTeaching?.formativeSlots.find(s => s.stage === 'retrieval')
    expect(retSlotOnCanvas).toMatchObject({
      responseSlotId: ids.slotIds.retrieval,
      slotRevision: 2,
      status: 'accepted',
      submissionId: retrievalSubmit.submissionId,
      bodyAvailability: 'available',
      submittedText: 'Impulse equals net force times duration and shifts linear momentum.',
      guideGrant: {
        deliveryExposureId: retrievalGrant.receipt.deliveryExposureId,
        guideRevision: retrievalGrant.receipt.guideRevision,
        guideDigest: retrievalGrant.receipt.guideDigest,
      },
    })

    // includeSavedResponse: false MUST redact submittedText while preserving slot/grant metadata!
    const canvasRedacted = await t.run(async (ctx) => {
      const [ownerDoc, session, plan, learningVoid, blueprint, objective, content] = await Promise.all([
        ctx.db.get(ids.userId),
        ctx.db.get(ids.sessionId),
        ctx.db.get(ids.studyPlanRevisionId),
        ctx.db.get(ids.voidId),
        ctx.db.get(ids.blueprintRevisionId),
        ctx.db.get(ids.targetObjectiveId),
        ctx.db.get(ids.contentId),
      ])
      return await loadPhaseDCanvasProjectionForOwner(ctx, OWNER.tokenIdentifier, {
        owner: ownerDoc!,
        session: session!,
        plan: plan!,
        learningVoid: learningVoid!,
        blueprint: blueprint!,
        objective: objective!,
        content: content!,
        includeSavedResponse: false,
      })
    })
    const redactedRetSlot = canvasRedacted?.formativeSlots.find(s => s.stage === 'retrieval')
    expect(redactedRetSlot?.submittedText).toBeUndefined()
    expect(redactedRetSlot?.submissionId).toBe(retrievalSubmit.submissionId)
    expect(redactedRetSlot?.guideGrant?.deliveryExposureId).toBe(retrievalGrant.receipt.deliveryExposureId)

    // Submit prediction & grant prediction guide -> releases explanation (with Mermaid!), worked_example (T2), and practice_prompt (without finalStepSummary)!
    const predSubmit = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-submit-prediction-1',
      response: {
        target: { responseSlotId: ids.slotIds.prediction },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Total momentum stays constant because internal impulses cancel.' },
      },
    })
    expect(predSubmit.kind).toBe('accepted')
    const predGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-grant-prediction-1',
      responseSlotId: ids.slotIds.prediction,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(predGrant.status).toBe('granted')

    const [todayAfterPred, canvasAfterPred, evidenceAfterPred] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
      owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: attached.threadId,
        activityId: attached.activityId,
      }),
    ])

    const todayExp = todayAfterPred && 'surfaces' in todayAfterPred
      ? todayAfterPred.surfaces?.find(s => s.role === 'explanation_body')
      : undefined
    const canvasExp = canvasAfterPred?.phaseDTeaching?.surfaces.find(s => s.role === 'explanation_body')
    expect(todayExp).toBeDefined()
    expect(canvasExp?.body).toEqual(todayExp?.body)
    expect(canvasExp?.plainText).toBe(todayExp?.plainText)
    // Verify Mermaid diagram segment & accessible description preserved verbatim on Canvas!
    const mermaidSegment = canvasExp?.body.segments.find(seg => seg.kind === 'mermaid')
    expect(mermaidSegment).toEqual({
      kind: 'mermaid',
      source: 'flowchart LR\n  A[Impulse] --> B[Momentum]',
      description: CANARY_MERMAID_DESC,
      claimOrders: [4],
    })
    expect(canvasExp?.plainText).toContain(CANARY_MERMAID_DESC)

    // Verify worked example provenance preserved & practice_prompt omits finalStepSummary!
    const canvasWorked = canvasAfterPred?.phaseDTeaching?.surfaces.find(s => s.role === 'worked_example_body')
    expect(canvasWorked?.provenanceTier).toBe('T0_accepted_evidence')
    expect(canvasWorked?.provenanceLabel).toBe('source_checked')
    const canvasPractice = canvasAfterPred?.phaseDTeaching?.surfaces.find(s => s.role === 'practice_prompt')
    expect(canvasPractice?.fadedPracticePrompt).toEqual({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
    })

    // Still zero leak of practice_guide, omitted finalStepSummary, independent_application_prompt, or teach_back_guide!
    const afterPredJson = JSON.stringify({ canvasAfterPred, evidenceAfterPred })
    for (const withheldCanary of [
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_TEACH_BACK_GUIDE,
    ]) {
      expect(afterPredJson).not.toContain(withheldCanary)
    }
    expect(canvasAfterPred?.responsePrompt).toBeNull()

    // Per-surface public claims in Canvas Evidence match released surfaces only (orders 0,1,2,3,4,5,6; NEVER 7,8,9,10)!
    expect(evidenceAfterPred?.eligibility).toBe('eligible')
    expect(evidenceAfterPred?.claims.map(c => c.order)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(evidenceAfterPred?.claims.find(c => c.order === 4)).toMatchObject({
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      surfaceRoles: ['explanation_body'],
    })
    expect(evidenceAfterPred?.claims.find(c => c.order === 5)).toMatchObject({
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      surfaceRoles: ['worked_example_body'],
    })

    // Pause on Canvas -> hides everything cleanly; resume -> recovers exact parity with Today!
    const paused = await owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attached.threadId,
      expectedRevision: 2,
      idempotencyKey: 'd12-pause-mid-session',
    })
    expect(paused.kind).toBe('ok')
    const canvasPaused = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
    const evidencePaused = await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: attached.threadId,
      activityId: attached.activityId,
    })
    expect(canvasPaused?.status).toBe('paused')
    expect(canvasPaused?.activity.primitive).toBeNull()
    expect(canvasPaused?.activity.fallback.body).toBe('')
    expect(canvasPaused?.phaseDTeaching).toBeUndefined()
    expect(canvasPaused?.teachingProjection).toBeUndefined()
    expect(evidencePaused?.claims).toEqual([])

    const resumed = await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'd12-resume-mid-session',
    })
    expect(resumed.kind).toBe('ok')
    const [todayCandidateResumed, canvasResumed] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
    ])
    expect(canvasResumed?.phaseDTeaching?.formativeStage.compactStageState).toEqual(canvasAfterPred?.phaseDTeaching?.formativeStage.compactStageState)
    expect(canvasResumed?.phaseDTeaching?.surfaces).toEqual(canvasAfterPred?.phaseDTeaching?.surfaces)
    expect(canvasResumed?.phaseDTeaching?.formativeSlots).toEqual(canvasAfterPred?.phaseDTeaching?.formativeSlots)

    // P2-7: Verify D14 frozen `teachingProjection` schemas validate on BOTH Today and Canvas with Mermaid & zero leaks!
    const parsedCanvasReady = learnCanvasTeachingProjectionSchema.parse(canvasReady?.teachingProjection)
    expect(parsedCanvasReady).toMatchObject({
      version: LEARN_V2_TEACHING_API_VERSION,
      player: 'canvas',
      status: 'available',
      threadId: attached.threadId,
      activityId: attached.activityId,
      rendererVersion: 'learn-adaptive.renderer.rich.v1',
    })
    const parsedTodayReady = learnTodayTeachingProjectionSchema.parse(todayCandidateReady?.teachingProjection)
    expect(parsedTodayReady).toMatchObject({
      version: LEARN_V2_TEACHING_API_VERSION,
      player: 'today',
      status: 'available',
      studySessionId: ids.sessionId,
    })
    expect(parsedCanvasReady.status === 'available' ? parsedCanvasReady.stageState : null)
      .toEqual(parsedTodayReady.status === 'available' ? parsedTodayReady.stageState : null)

    const parsedCanvasResumed = learnCanvasTeachingProjectionSchema.parse(canvasResumed?.teachingProjection)
    const parsedTodayResumed = learnTodayTeachingProjectionSchema.parse(todayCandidateResumed?.teachingProjection)
    expect(parsedCanvasResumed.status).toBe('available')
    expect(parsedTodayResumed.status).toBe('available')
    if (parsedCanvasResumed.status === 'available' && parsedTodayResumed.status === 'available') {
      expect(parsedCanvasResumed.stageState).toEqual(parsedTodayResumed.stageState)
      expect(parsedCanvasResumed.surfaces).toEqual(parsedTodayResumed.surfaces)
      expect(parsedCanvasResumed.withheldSurfaces).toEqual(parsedTodayResumed.withheldSurfaces)
      expect(parsedCanvasResumed.claims).toEqual(parsedTodayResumed.claims)
      const projExp = parsedCanvasResumed.surfaces.find(s => s.role === 'explanation_body')
      expect(projExp?.body.segments.some(seg => seg.kind === 'mermaid' && seg.description === CANARY_MERMAID_DESC)).toBe(true)
    }
  })

  test('Exit 1: accepted error-targeted remediation changes failed teaching (rejects paraphrase wrapper) and projects identically on Today & Canvas', async () => {
    const { epoch } = buildFixtureEpoch('d12-exit1-epoch-v1')
    setFlags({ hasEpochs: true, approvedEpochs: [epoch], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })
    const { t, owner, graph } = await seedGenerationGraph({ originalMinutes: 30 })

    // 1. Publish initial predecessor teaching (v2)
    flags.generateCompletionMock.mockImplementation(async (params) => {
      if (flags.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-exit1-init', 'openrouter/anthropic/claude-d12-gen', JSON.stringify(makeGeneratedV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          variantTag: 'pred',
          caseAliases: { worked: 'case_pred_a', practice: 'case_pred_p', application: 'case_pred_b' },
        })))
      }
      return makeCompletionResponse('ver-exit1-init', 'openrouter/anthropic/claude-d12-ver', buildPassingVerifierContent(params))
    })

    const initGen = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    if (initGen.status !== 'ready') {
      const failedJob = await t.run(ctx => ctx.db.get(graph.jobId))
      throw new Error(`Expected ready initGen, got ${initGen.status} (${failedJob?.terminalReason ?? 'unknown'})`)
    }
    expect(initGen).toMatchObject({ status: 'ready' })

    const seedRemediation = async (label: string) => {
      return await t.run(async (ctx) => {
        const now = BASE_NOW + 60_000
        const priorContent = (await ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
          .unique())!
        const basisAttemptId = await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          objectiveId: graph.primaryObjectiveId,
          blueprintRevisionId: graph.blueprintRevisionId,
          studySessionId: graph.sessionId,
          studyPlanRevisionId: graph.planRevisionId,
          sessionContentId: priorContent._id,
          contentRevision: priorContent.revision,
          kind: 'independent_application',
          idempotencyKey: `exit1-rem-basis-${label}`,
          serverScorePercent: 40,
          usedHint: false,
          usedReveal: false,
          scorerVersion: 'learn-v2.scorer.v1',
          rubricVersion: STANDARD_RUBRIC.version,
          rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
          misconceptionTagsJson: JSON.stringify(['confused_concepts']),
          misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
          criterionResultsJson: JSON.stringify([
            { key: 'accuracy', awarded: false },
            { key: 'application', awarded: true },
          ]),
          attemptedAt: now - 10_000,
          masteryStateAfter: 'needs_review',
          priorInstructionPin: {
            version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
            studySessionId: graph.sessionId,
            sessionContentId: priorContent._id,
            contentRevision: priorContent.revision,
            blueprintRevisionId: graph.blueprintRevisionId,
            objectiveId: graph.primaryObjectiveId,
            applicationCaseRef: 'case_pred_b',
            pinnedAt: priorContent.publishedAt ?? now - 20_000,
          },
        })
        await ctx.db.patch(basisAttemptId, {
          remedialCause: {
            version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
            kind: 'unassisted_application_failure',
            attemptId: basisAttemptId,
            scorePercent: 40,
            assisted: false,
            failedCriterionKeys: ['accuracy'],
            misconceptionTags: ['confused_concepts'],
            recordedAt: now - 10_000,
          },
        })
        const remSessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: graph.planRevisionId,
          primaryObjectiveId: graph.primaryObjectiveId,
          status: 'planned',
          revision: 1,
          scheduledStartAt: now - 30_000,
          scheduledEndAt: now + 3_600_000,
          timezone: 'UTC',
          placementKind: 'learning',
          teachingPurpose: 'remediation',
          followUpReason: 'scored_remediation',
          basisAttemptId,
          workloadTreatment: 'standard',
          effectiveDurationMinutes: 30,
          originalEstimatedMinutes: 30,
        })
        const binding = buildSessionGenerationQueueBinding({
          studySessionId: remSessionId,
          blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId,
          primaryObjectiveId: graph.primaryObjectiveId,
          sessionRevision: 1,
          sourceSnapshotIds: [graph.primarySourceId],
          purpose: 'remediation',
          followUpReason: 'scored_remediation',
          workloadTreatment: 'standard',
          effectiveDurationMinutes: 30,
          originalEstimatedMinutes: 30,
          basisAttemptId,
        })
        const remJobId = await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: graph.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId,
          studySessionId: remSessionId,
          type: 'session_content_generation',
          status: 'queued',
          revision: 1,
          idempotencyKey: `exit1-rem-job-${label}`,
          requestFingerprint: binding.queueInputDigest,
          inputDigest: binding.queueInputDigest,
          commandIntentDigest: binding.commandIntentDigest,
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1,
          attempts: 0,
          dispatchSupportingSourceSnapshotIds: [graph.primarySourceId],
          providerEnabled: true,
          providerModel: 'openrouter/anthropic/claude-d12-gen',
          providerPolicyVersion: 'learn-v2.session-content-provider.v1',
          createdAt: now,
          updatedAt: now,
        })
        return { remSessionId, remJobId }
      })
    }

    // 2. Paraphrase / encouragement wrapper around unchanged failed teaching -> REJECTED before verifier!
    flags.generateCompletionMock.mockReset()
    const wrapperRem = await seedRemediation('wrapper-reject')
    flags.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: {
          goal: { primaryObjective: { alias: string } }
          remediationDirective: {
            basisAlias: string
            repairStrategy: LearnV2RemediationRepairStrategy
            priorInstructionRef: { failedCaseAlias: string | null } | null
          }
        }
        primarySources: Array<{ alias: string }>
      }
      return makeCompletionResponse('gen-exit1-wrapper', 'openrouter/anthropic/claude-d12-gen', JSON.stringify(makeGeneratedV2Candidate({
        purpose: 'remediation',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        variantTag: 'wrap',
        caseAliases: { worked: 'case_wrap_a', practice: 'case_wrap_p', application: 'case_wrap_b' },
        overrideExplanation: 'Great effort! Let us review this again: In an isolated collision (pred), internal impulse pairs cancel so total momentum remains invariant.',
        remediationManifest: {
          basisAttemptId: payload.brief.remediationDirective.basisAlias,
          repairStrategy: payload.brief.remediationDirective.repairStrategy,
          failedCaseAlias: payload.brief.remediationDirective.priorInstructionRef?.failedCaseAlias ?? 'case_pred_b',
          changedSurfaceRoles: ['explanation_body', 'worked_example_body'],
          changedClaimOrders: [0],
          changeSummary: 'Encouragement wrapper repeating predecessor explanation.',
        },
      })))
    })
    const wrapperResult = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: wrapperRem.remJobId,
      expectedRevision: 1,
    })
    expect(wrapperResult.status).toBe('generation_failed')
    expect(flags.generateCompletionMock).toHaveBeenCalledTimes(1)
    const wrapperJob = await t.run(ctx => ctx.db.get(wrapperRem.remJobId))
    expect(wrapperJob?.terminalReason).toBe('remediation_change_unverified')

    // 3. Genuine error-targeted remediation changes failed teaching -> published & projected identically on Today & Canvas!
    flags.generateCompletionMock.mockReset()
    const goodRem = await seedRemediation('targeted-pass')
    const targetedExplanation = 'Contrast boundary check: draw the dashed system enclosure around BOTH colliding objects first, verify zero external friction or wall impulse, and only then equate m1*v1 + m2*v2 before and after impact.'
    flags.generateCompletionMock.mockImplementation(async (params) => {
      if (flags.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: {
            goal: { primaryObjective: { alias: string } }
            remediationDirective: {
              basisAlias: string
              repairStrategy: LearnV2RemediationRepairStrategy
              priorInstructionRef: { failedCaseAlias: string | null } | null
            }
          }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-exit1-good', 'openrouter/anthropic/claude-d12-gen', JSON.stringify(makeGeneratedV2Candidate({
          purpose: 'remediation',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          variantTag: 'repaired',
          caseAliases: { worked: 'case_rep_a', practice: 'case_rep_p', application: 'case_rep_b' },
          overrideExplanation: targetedExplanation,
          overrideWorked: 'Worked Repair Case A2: Two steel spheres (1.5 kg at 4 m/s and 1.0 kg at rest) collide on a frictionless air track with zero net external force, preserving 6.0 kg m/s total momentum for 2.4 m/s coupled velocity.',
          overridePracticePrompt: 'Faded Repair Practice P2: A 12 kg rail cart moving east at 2.5 m/s locks onto a stationary 8 kg hopper on greased tracks. Part A records initial momentum 30 kg m/s; Part B sums combined mass 20 kg. Solve Part C for the coupled eastward velocity.',
          overrideFinalStepSummary: 'Divide 30 kg m/s initial eastward momentum by 20 kg combined mass to get 1.5 m/s.',
          overrideApplication: 'Fresh Application B2: A 900 kg lunar rover moving at 2.4 m/s couples with a stationary 300 kg cargo trailer on frictionless maglev tracks. Determine the coupled speed and explain why external force absence is necessary.',
          remediationManifest: {
            basisAttemptId: payload.brief.remediationDirective.basisAlias,
            repairStrategy: payload.brief.remediationDirective.repairStrategy,
            failedCaseAlias: payload.brief.remediationDirective.priorInstructionRef?.failedCaseAlias ?? 'case_pred_b',
            changedSurfaceRoles: ['explanation_body', 'worked_example_body', 'practice_prompt', 'independent_application_prompt'],
            changedClaimOrders: [0],
            changeSummary: 'Replaced abstract summary with explicit boundary-enclosure contrast and brand-new collision scenarios targeting failed accuracy criterion.',
          },
        })))
      }
      return makeCompletionResponse('ver-exit1-good', 'openrouter/anthropic/claude-d12-ver', buildPassingVerifierContent(params))
    })

    const goodResult = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: goodRem.remJobId,
      expectedRevision: 1,
    })
    expect(goodResult).toMatchObject({ status: 'ready' })

    setFlags({ hasEpochs: true, approvedEpochs: [epoch], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const remSession = (await t.run(ctx => ctx.db.get(goodRem.remSessionId)))!
    const remAttach = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: goodRem.remSessionId,
      expectedSessionRevision: remSession.revision,
      idempotencyKey: 'exit1-rem-canvas-attach',
    })
    expect(remAttach.kind).toBe('attached')
    if (remAttach.kind !== 'attached') throw new Error('Expected attached remediation session')

    const [todayRem, canvasRem] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: graph.voidId,
        studySessionId: goodRem.remSessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: remAttach.threadId }),
    ])
    expect(todayRem?.teachingPhaseD?.purpose).toBe('remediation')
    expect(canvasRem?.phaseDTeaching?.purpose).toBe('remediation')
    expect(canvasRem?.phaseDTeaching?.scheduleMetadata.followUpReason).toBe('scored_remediation')
    expect(canvasRem?.phaseDTeaching?.contentRevision).toBe(todayRem?.teachingPhaseD?.contentRevision)
  })

  test('Exit 2: qualifying calibration shortens workload & generated treatment (15m compact), and failed/assisted compact work restores remaining teaching', async () => {
    const { epoch } = buildFixtureEpoch('d12-exit2-epoch-v1')
    setFlags({ hasEpochs: true, approvedEpochs: [epoch], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })
    const { t, owner, graph } = await seedGenerationGraph({ withCompactCalibration: true, originalMinutes: 60 })

    // 1. Verify calibration workload derivation selects 15m compact treatment
    const compactEntry = await t.run(async (ctx) => {
      const learningVoid = (await ctx.db.get(graph.voidId))!
      const blueprint = (await ctx.db.get(graph.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        preferredSessionMinutes: 60,
        timezone: 'UTC',
        asOfUtcMs: BASE_NOW,
      })
      const entry = derived.byObjectiveId.get(String(graph.primaryObjectiveId))
      return entry
        ? {
            treatment: entry.workload.treatment,
            effectiveMinutes: entry.workload.effectiveMinutes,
            originalEstimatedMinutes: entry.workload.originalEstimatedMinutes,
            reasonCodes: entry.workload.reasonCodes,
          }
        : null
    })
    expect(compactEntry).toMatchObject({
      treatment: 'calibration_compact',
      effectiveMinutes: 15,
      originalEstimatedMinutes: 60,
      reasonCodes: ['calibration_compact_qualified'],
    })

    // 2. Verify 15m compact treatment reaches generation request & published v2 session
    let generatorObservedWorkload: { treatment: string, effectiveScheduledMinutes: number } | null = null
    flags.generateCompletionMock.mockImplementation(async (params) => {
      if (flags.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: {
            goal: { primaryObjective: { alias: string } }
            workload: { treatment: string, effectiveScheduledMinutes: number }
          }
          primarySources: Array<{ alias: string }>
        }
        generatorObservedWorkload = payload.brief.workload
        return makeCompletionResponse('gen-exit2-compact', 'openrouter/anthropic/claude-d12-gen', JSON.stringify(makeGeneratedV2Candidate({
          purpose: 'first_lesson',
          workload: 'calibration_compact',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          variantTag: 'compact15',
        })))
      }
      return makeCompletionResponse('ver-exit2-compact', 'openrouter/anthropic/claude-d12-ver', buildPassingVerifierContent(params))
    })

    const genRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(genRes).toMatchObject({ status: 'ready' })
    expect(generatorObservedWorkload).toMatchObject({
      treatment: 'calibration_compact',
      effectiveScheduledMinutes: 15,
    })

    // 3. Verify BOTH Today and Canvas project 15m compact workload & Canvas thread availableTime === '15'!
    setFlags({ hasEpochs: true, approvedEpochs: [epoch], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const compactSession = (await t.run(ctx => ctx.db.get(graph.sessionId)))!
    const compactAttach = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: compactSession.revision,
      idempotencyKey: 'exit2-compact-canvas-attach',
    })
    expect(compactAttach.kind).toBe('attached')
    if (compactAttach.kind !== 'attached') throw new Error('Expected compact Canvas attachment')

    const [todayCompact, canvasCompact, threadDoc] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: graph.voidId,
        studySessionId: graph.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: compactAttach.threadId }),
      t.run(ctx => ctx.db.get(compactAttach.threadId)),
    ])
    expect(todayCompact?.objective.estimatedMinutes).toBe(15)
    expect(todayCompact?.teachingPhaseD?.workload).toEqual({
      treatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      originalEstimatedMinutes: 60,
    })
    expect(canvasCompact?.phaseDTeaching?.workload).toEqual({
      treatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      originalEstimatedMinutes: 60,
    })
    expect(threadDoc?.availableTime).toBe('15')

    // 4. Record a failed/assisted attempt on that 15m compact session -> remaining teaching restores to max(15, 60 - 15) = 45m!
    await t.run(async (ctx) => {
      const compactContent = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      await ctx.db.patch(graph.sessionId, {
        status: 'completed',
        startedSessionContentId: compactContent._id,
        startedSessionContentRevision: compactContent.revision,
      })
      const assistedAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.primaryObjectiveId,
        studySessionId: graph.sessionId,
        studyPlanRevisionId: graph.planRevisionId,
        sessionContentId: compactContent._id,
        contentRevision: compactContent.revision,
        kind: 'independent_application',
        idempotencyKey: 'exit2-compact-assisted-attempt',
        serverScorePercent: 65,
        usedHint: true,
        usedReveal: false,
        rubricVersion: STANDARD_RUBRIC.version,
        rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
        attemptedAt: BASE_NOW + 30_000,
        acceptedAt: BASE_NOW + 30_000,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'guided',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'guided',
      })
      await ctx.db.patch(
        (await ctx.db.query('masteryRecords')
          .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', graph.blueprintRevisionId).eq('objectiveId', graph.primaryObjectiveId))
          .unique())!._id,
        {
          state: 'guided',
          schedulingPriority: 'remediation',
          lastAttemptId: assistedAttemptId,
          remediationAttemptId: assistedAttemptId,
          updatedAt: BASE_NOW + 30_000,
        },
      )
    })

    const restoredEntry = await t.run(async (ctx) => {
      const learningVoid = (await ctx.db.get(graph.voidId))!
      const blueprint = (await ctx.db.get(graph.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        preferredSessionMinutes: 60,
        timezone: 'UTC',
        asOfUtcMs: BASE_NOW + 60_000,
      })
      const entry = derived.byObjectiveId.get(String(graph.primaryObjectiveId))
      return entry
        ? {
            treatment: entry.workload.treatment,
            effectiveMinutes: entry.workload.effectiveMinutes,
            originalEstimatedMinutes: entry.workload.originalEstimatedMinutes,
            priority: entry.workload.priority,
            reasonCodes: entry.workload.reasonCodes,
            hasRevokingOutcome: entry.hasRevokingOutcome,
            completedLearningMinutesInBlueprint: entry.completedLearningMinutesInBlueprint,
          }
        : null
    })
    expect(restoredEntry).toMatchObject({
      treatment: 'standard',
      effectiveMinutes: 45,
      originalEstimatedMinutes: 60,
      priority: 'prerequisite_remediation',
      reasonCodes: ['calibration_credit_revoked_restored'],
      hasRevokingOutcome: true,
      completedLearningMinutesInBlueprint: 15,
    })
  })

  test('Exit 3: every session start (Today, deep links, Canvas attach & resume) enforces live transitive prerequisites with zero side effects on denial', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    // A (unseen) -> B (independent) -> C (target): transitive root A is NOT mastered!
    const { t, owner, ids } = await seedSharedPhaseDGraph({
      sessionStatus: 'ready',
      withTransitiveChain: true,
      objectiveAMastery: 'unseen',
      objectiveBMastery: 'independent',
    })

    // Seed a paused Canvas thread pointing at ready session C so we also verify resumeThread blocks with zero writes
    const pausedThreadId = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert('learningThreads', {
        userId: OWNER.tokenIdentifier,
        originalNeed: 'Analyze multi-stage recoil',
        outcome: 'Analyze multi-stage recoil',
        outcomeProvenance: 'explicit',
        intent: 'understand',
        availableTime: '45',
        authorityKind: 'v2_mission',
        learningVoidId: ids.voidId,
        sourceScope: { kind: 'folder', sourceId: String(ids.folderId) },
        evidenceState: 'ready',
        lifecycle: 'paused',
        lifecycleBeforePause: 'ready',
        revision: 2,
        createdAt: BASE_NOW - 10_000,
        updatedAt: BASE_NOW - 10_000,
      })
      const actId = await ctx.db.insert('learningThreadActivities', {
        userId: OWNER.tokenIdentifier,
        threadId,
        activityId: `ready-session:${String(ids.sessionId)}`,
        boundaryOrdinal: 1,
        planRevision: 1,
        activityClass: 'factual',
        status: 'eligible',
        planVersion: 'learn-adaptive.activity-plan.v1',
        replayVersion: 'learn-adaptive.activity-replay.v1',
        contractVersion: 'learn-adaptive.activity-contract.v1',
        rendererVersion: 'learn-adaptive.renderer.v1',
        validationVersion: 'learn-adaptive.primitive-validation.v1',
        sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
        fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
        intent: 'understand',
        objectiveId: ids.targetObjectiveId,
        purpose: 'Study supported explanation.',
        reasonCode: 'ready_v2_session',
        primitivePlan: [{
          contractVersion: 'learn-adaptive.activity-contract.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          type: 'cited_explanation',
          action: 'continue',
          props: { heading: 'Analyze multi-stage recoil', explanation: 'Summary', sourceRefs: [String(ids.srcSnapshotB)] },
          testId: 'learn-primitive-cited-explanation',
        }],
        requiredAction: { kind: 'continue', label: 'Continue' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
        fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Recoil', body: '', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
        accessibilityMetadata: { heading: 'Recoil', instructions: 'Continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        sessionContentId: ids.contentId,
        evidenceReferences: [],
        generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: sha256LearnDigest('c'), generatorVersion: 'learn-v2.session-content-generator.v2' },
        decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '45', sourceState: 'ready', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: sha256LearnDigest('act-c'),
        createdAt: BASE_NOW - 10_000,
        updatedAt: BASE_NOW - 10_000,
      })
      await ctx.db.patch(threadId, { currentActivityId: actId })
      return threadId
    })

    const beforeCounts = await snapshotTableCounts(t)

    // 1. Today deep link
    const deepLink = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    expect(deepLink?.content).toBeNull()
    expect(deepLink?.readiness).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
    })
    if (deepLink?.readiness?.code === 'prerequisites_not_ready') {
      expect(deepLink.readiness.blockingPrerequisites.map(p => p.objectiveId)).toContain(ids.objectiveAId)
    }

    // 2. Today startStudySession
    const todayStart = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'exit3-today-start-denied',
    })
    expect(todayStart).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
    })

    // 3. Canvas attachReadySession
    const canvasAttach = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'exit3-canvas-attach-denied',
    })
    expect(canvasAttach).toMatchObject({
      kind: 'blocked',
      status: 'blocked',
      code: 'prerequisites_not_ready',
    })

    // 4. Canvas resumeThread on ready paused thread
    const canvasResume = await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: pausedThreadId,
      expectedRevision: 2,
      idempotencyKey: 'exit3-canvas-resume-denied',
    })
    expect(canvasResume).toMatchObject({
      kind: 'blocked',
      code: 'prerequisites_not_ready',
    })

    // Assert ZERO DB side effects across all tables and unchanged revisions!
    expect(await snapshotTableCounts(t)).toEqual(beforeCounts)
    const afterState = await t.run(async ctx => ({
      session: await ctx.db.get(ids.sessionId),
      thread: await ctx.db.get(pausedThreadId),
    }))
    expect(afterState.session?.status).toBe('ready')
    expect(afterState.session?.revision).toBe(1)
    expect(afterState.thread?.lifecycle).toBe('paused')
    expect(afterState.thread?.revision).toBe(2)
  })

  test('Exit 4: pinned continuation survives prerequisite regression, protected work defers replacement, idempotency replays cleanly, and source deletion revokes immediately', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    // Start session C while BOTH A and B are independent
    const { t, owner, ids } = await seedSharedPhaseDGraph({
      sessionStatus: 'ready',
      withTransitiveChain: true,
      objectiveAMastery: 'independent',
      objectiveBMastery: 'independent',
    })

    // Attach Canvas thread while ready, then start via Today startStudySession (persisting readiness snapshot & pinning content)
    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'exit4-canvas-attach-0001',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected attached')

    // Idempotency replay returns exact same threadId + activityId with zero duplicate rows!
    const countsAfterAttach = await snapshotTableCounts(t)
    const attachedReplay = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'exit4-canvas-attach-0001',
    })
    expect(attachedReplay).toMatchObject({
      kind: 'attached',
      threadId: attached.threadId,
      activityId: attached.activityId,
      replayed: true,
    })
    expect(await snapshotTableCounts(t)).toEqual(countsAfterAttach)

    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'exit4-today-start-0001',
    })
    expect(started).toMatchObject({ status: 'in_progress' })

    // Align activity status & slot sessionRevision for started continuation
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(attached.threadId))!
      await ctx.db.patch(thread.currentActivityId!, { status: 'started' })
      for (const slotId of Object.values(ids.slotIds)) {
        const slot = (await ctx.db.get(slotId))!
        if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
          await ctx.db.patch(slotId, { contextPins: { ...slot.contextPins, sessionRevision: 2 } })
        }
      }
    })

    // 4A. Regress prerequisite A from independent -> needs_review!
    await t.run(async (ctx) => {
      const recA = (await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintRevisionId).eq('objectiveId', ids.objectiveAId))
        .unique())!
      await ctx.db.patch(recA._id, { state: 'needs_review', updatedAt: BASE_NOW + 10_000 })
    })

    // Pinned continuation MUST survive prerequisite regression on BOTH Today and Canvas (including pause/resume)!
    const [todayCont, canvasCont] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
    ])
    expect(todayCont?.content).toEqual({ revision: 1 })
    expect(todayCont?.teachingPhaseD?.formativeStage.currentStage).toBe('retrieval')
    expect(canvasCont?.status).toBe('started')
    expect(canvasCont?.phaseDTeaching?.formativeStage.currentStage).toBe('retrieval')

    const left = await owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attached.threadId,
      expectedRevision: 2,
      idempotencyKey: 'exit4-pause-after-regression',
    })
    expect(left.kind).toBe('ok')
    const resumed = await owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'exit4-resume-after-regression',
    })
    expect(resumed.kind).toBe('ok')

    // 4B. Protected pending scoring + earned delayed check obligation cleanly defer replacement!
    const replacementDecision = await t.run(async (ctx) => {
      const oppCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'exit4-pending-case-1',
        scenarioFingerprint: 'e'.repeat(64),
        solutionFingerprint: 'f'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.studyPlanId,
          studyPlanRevisionId: ids.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: ids.sessionId,
          sessionRevision: 2,
          sessionContentId: ids.contentId,
          contentRevision: 1,
          contentInputDigest: sha256LearnDigest(`content-input-${ids.sessionId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'exit4-pending-scoring-opp',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: oppCaseId,
          promptDigest: sha256LearnDigest('exit4-app-prompt'),
          rubricVersion: STANDARD_RUBRIC.version,
          rubricDigest: sha256LearnDigest(STANDARD_RUBRIC),
          supportManifestDigest: sha256LearnDigest('exit4-support'),
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'exit4-scorer',
          configurationVersion: 'config.v1',
          configurationDigest: 'a'.repeat(64),
          requestedModel: 'openrouter/anthropic/claude-d12-scorer',
          routingMode: 'legacy_auto',
          endpoint: null,
          scorerVersion: 'learn-v2.mastery-scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'verdict.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: 'threshold.v1',
          thresholdPercent: 80,
          transitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        },
        phase: 'scoring_pending',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_NOW,
        openAt: BASE_NOW,
        closeAt: BASE_NOW + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        workKind: 'opened_assessment',
        blueprintRevisionId: ids.blueprintRevisionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        studySessionId: ids.sessionId,
        assessmentOpportunityId: oppId,
        now: BASE_NOW,
      })
      await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        obligationKind: 'retained_check',
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.targetObjectiveId,
        studyPlanId: ids.studyPlanId,
        studySessionId: ids.sessionId,
        assessmentOpportunityId: oppId,
        horizonDays: 7,
        openAt: BASE_NOW + 7 * 86_400_000,
        now: BASE_NOW,
      })
      return await evaluateRevisionReplacementGuard(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: ids.blueprintRevisionId,
        now: BASE_NOW,
      })
    })
    expect(replacementDecision.status).toBe('blocked')
    if (replacementDecision.status === 'blocked') {
      expect(replacementDecision.code).toBe('revision_replacement_deferred')
      expect(replacementDecision.blockingReferences.some(ref => ref.kind === 'protected_work' && ref.workKind === 'opened_assessment')).toBe(true)
      expect(replacementDecision.blockingReferences.some(ref => ref.kind === 'earned_obligation' && ref.obligationKind === 'retained_check')).toBe(true)
    }

    // 4C. One-result/idempotency for formative feedback delivery grants
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true })
    const retSub = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'exit4-ret-submit-0001',
      response: {
        target: { responseSlotId: ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse changes momentum.' },
      },
    })
    expect(retSub.kind).toBe('accepted')
    const grantFirst = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'exit4-grant-key-1',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })
    const grantReplay = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'exit4-grant-key-1',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })
    expect(grantFirst.status).toBe('granted')
    expect(grantReplay.status).toBe('granted')
    if (grantFirst.status === 'granted' && grantReplay.status === 'granted') {
      expect(grantReplay.replayed).toBe(true)
      expect(grantReplay.receipt.deliveryExposureId).toBe(grantFirst.receipt.deliveryExposureId)
    }

    // 4D. Immediate source deletion revocation across Today, Canvas, and Evidence!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    await t.run(ctx => ctx.db.delete(ids.docBId))

    const [todayAfterDel, contentAfterDel, stageAfterDel, canvasAfterDel, evidenceAfterDel] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Responses.getFormativeStageState, {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: ids.sessionId,
        flow: 'canvas',
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
      owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: attached.threadId,
        activityId: attached.activityId,
      }),
    ])
    expect(todayAfterDel?.content).toBeNull()
    expect(todayAfterDel?.teachingPhaseD).toBeUndefined()
    expect(contentAfterDel).toBeNull()
    // prediction_prompt (backed by deleted docBId) MUST be withheld immediately on formative stage state!
    expect(stageAfterDel.status === 'unavailable' || (
      stageAfterDel.status === 'available'
      && !stageAfterDel.surfaces.some(s => s.role === 'prediction_prompt')
      && stageAfterDel.withheldSurfaces.some(w => w.role === 'prediction_prompt')
    )).toBe(true)
    expect(canvasAfterDel?.status).toBe('blocked')
    expect(canvasAfterDel?.activity.primitive).toBeNull()
    expect(canvasAfterDel?.activity.fallback.body).toBe('')
    expect(canvasAfterDel?.phaseDTeaching).toBeUndefined()
    expect(evidenceAfterDel).toMatchObject({ eligibility: 'blocked', claims: [] })
  })

  test('Exit 4 (flag-off parity): baseline Today, Canvas, Evidence, and personal export stay intact when Phase D is off', async () => {
    setFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    const { owner, ids } = await seedLegacyV1Graph()

    const candidate = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    expect(candidate).toMatchObject({
      status: 'ready',
      content: { revision: 1 },
      objective: { estimatedMinutes: 25 },
    })
    expect(candidate?.teachingPhaseD).toBeUndefined()

    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'exit4-legacy-attach',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected legacy Canvas attach')

    const [canvas, evidence] = await Promise.all([
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
      owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: attached.threadId,
        activityId: attached.activityId,
      }),
    ])
    expect(canvas?.status).toBe('ready')
    expect(canvas?.phaseDTeaching).toBeUndefined()
    expect(canvas?.responsePrompt).toBe('Legacy baseline independent prompt.')
    expect(evidence?.eligibility).toBe('eligible')
    expect(evidence?.claims).toHaveLength(1)

    const authorizationId = await authorizeExport(owner)
    const exported = await owner.query(api.dataExport.getUserDataPage, {
      authorizationId,
      collection: 'learningVoids',
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(exported.page.some((item: { _id: string }) => item._id === ids.voidId)).toBe(true)
  })

  test('AC #4 & #5: Phase C measurement denominators stay untouched and live-data comparison handoff separates flows, rejects payloads/pooling, and stays unverified_ready_to_run', () => {
    const makeManifest = (reportRunId: string, syntheticEvidence = false): PhaseDSealedPublishedReport => ({
      version: LEARN_V2_MEASUREMENT_REPORT_VERSION,
      status: 'sealed',
      reportRunId: reportRunId as Id<'learnMeasurementReportRuns'>,
      query: {
        version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
        cohortVersion: 'cohort.d12.v1',
        epoch: 'epoch.d12.v1',
        protocolVersion: 'protocol.d12.v1',
        enrollmentStartAt: Date.UTC(2026, 9, 1),
        enrollmentEndAt: Date.UTC(2026, 9, 15),
        cutoff: Date.UTC(2026, 10, 1),
      },
      provenance: {
        kind: 'aggregate_snapshot',
        sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
        adapterVersion: 'adapter.v1',
        codeVersion: LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
        publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
        rosterDigest: `sha256:${'a'.repeat(64)}`,
        inputDigest: `sha256:${'b'.repeat(64)}`,
        cutoff: Date.UTC(2026, 10, 1),
        extractionStartedAt: Date.UTC(2026, 10, 1, 1),
        extractionEndedAt: Date.UTC(2026, 10, 1, 2),
        sourceCoverage: 'complete',
        episodeCount: null,
        inputBytes: null,
        bootstrapSeed: `sha256:${'c'.repeat(64)}`,
        bootstrapReplicates: 10000,
      },
      ...(syntheticEvidence ? { syntheticEvidence: true } : {}),
    })

    // Build genuine published Phase C cells for v2_today (unsuppressed >= 10 learners AND suppressed < 10 learners)
    const baseCell = partialMeasurementReportCell()
    baseCell.counts.considered = 20
    baseCell.counts.maturedEpisodes = 14
    baseCell.counts.operationallyEligible = 12
    baseCell.counts.acceptedColdSubmissions = 14
    baseCell.counts.validColdScores = 13
    baseCell.counts.acceptedSubmissions = 11
    baseCell.counts.validDelayedScores = 10
    baseCell.counts.comparablePairs = 10
    baseCell.counts.dispositions.valid_scored = 10
    baseCell.counts.dispositions.missing_delayed = 2
    baseCell.counts.dispositions.abandoned = 1
    baseCell.counts.dispositions.assisted_contaminated = 1
    baseCell.counts.distinctLearners = {
      maturedEpisodes: 14,
      operationallyEligible: 12,
      acceptedSubmissions: 11,
      validDelayedScores: 10,
      validColdScores: 13,
      comparablePairs: 10,
      maturedClaims: 0,
      checkedClaims: 0,
      failedClaims: 0,
    }
    baseCell.replacements.originalPopulation = 14
    baseCell.instrumentation.knownUnflagged = 12
    baseCell.instrumentation.unknownUnflagged = 1
    baseCell.sensitivity.excludingFlagged.population = 13
    baseCell.allocations.assignedOrders.ABC = 14
    baseCell.allocations.observedOrders.ABC = 11
    baseCell.allocations.assignedColdForms.A = 14
    baseCell.allocations.observedColdForms.A = 14
    baseCell.allocations.assignedDelayedForms.B = 14
    baseCell.allocations.observedDelayedForms.B = 11
    baseCell.sourceAccounting.population = 20
    baseCell.sourceAccounting.missingT0 = { covered: 20, affected: 1, unknown: 0 }
    baseCell.sourceAccounting.unknownExposure = { covered: 20, affected: 0, unknown: 0 }
    baseCell.sourceAccounting.exhaustedInventory = { covered: 20, affected: 0, unknown: 0 }
    baseCell.sourceAccounting.purgedEvidence = { covered: 20, affected: 0, unknown: 0 }
    baseCell.sourceAccounting.replacement = { covered: 20, affected: 1, unknown: 0 }
    baseCell.sourceAccounting.treatmentChange = { covered: 20, affected: 0, unknown: 0 }
    baseCell.sourceAccounting.outsideHelpUncertainty = { covered: 20, affected: 0, unknown: 0 }
    baseCell.attritionByStartingBand.from40To80 = { population: 14, accepted: 11, validScored: 10, paired: 10 }
    baseCell.stratum.flow = 'v2_today'

    const fullDisclosure = { cell: true, attrition: true, replacements: true, sensitivity: true, allocations: true }
    const suppressedDisclosure = { cell: false, attrition: false, replacements: false, sensitivity: false, allocations: false }
    const publishedTodayCell = publishLearnReportCell(baseCell, fullDisclosure)
    const suppressedTodayCell = publishLearnReportCell(partialMeasurementReportCell(), suppressedDisclosure)

    const { epoch } = buildFixtureEpoch('d12-comparison-epoch-v1')
    const handoffToday = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-baseline-1'),
        cells: [publishedTodayCell, suppressedTodayCell],
      },
      treatment: {
        armPin: {
          arm: 'treatment',
          epochId: epoch.epochId,
          epochDigest: epoch.digest,
          contractVersion: LEARN_TEACHING_CONTRACTS[0],
        },
        manifest: makeManifest('run-today-treatment-1'),
        cells: [publishedTodayCell],
      },
    })

    expect(handoffToday.version).toBe(LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION)
    expect(handoffToday.payloadFree).toBe(true)
    expect(handoffToday.flowPoolingAllowed).toBe(false)
    expect(handoffToday.flow).toBe('v2_today')
    // Denominators preserved untouched for unsuppressed & suppressed cells
    expect(handoffToday.baseline?.metrics[0]?.denominators).toEqual({
      suppressed: false,
      eligiblePopulation: 14,
      operationallyEligible: 12,
      observedOutcomes: 10,
      missingCount: 2,
      excludedCount: 2,
      pendingCount: 0,
      dispositions: publishedTodayCell.counts!.dispositions,
    })
    expect(handoffToday.baseline?.metrics[1]?.denominators).toEqual({
      suppressed: true,
      eligiblePopulation: null,
      operationallyEligible: null,
      observedOutcomes: null,
      missingCount: null,
      excludedCount: null,
      pendingCount: null,
      dispositions: null,
    })
    // Live evidence gates are NEVER passed; zero invented sample floors; zero live enrollment; zero paid providers!
    expect(handoffToday.liveEvidenceGates).toEqual({
      realBaselineCapture: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      semanticCorrectness: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      delayedLearningBenefit: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      realCaseEquivalence: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
    })
    expect(handoffToday.protocolGovernance).toEqual({
      baselineOperationalProtocol: {
        ownerProtocolReference: '#362',
        ownerDecisionReference: '#362#issuecomment-7386018386',
        protocolDetailReference: '#362#issuecomment-6652407646',
        approvedOn: '2026-12-03',
        flow: 'v2_today',
        status: 'approved_operational_protocol_pending_runtime_freeze',
        runtimeProtocolFrozenInCode: false,
        approvedOperationalFloors: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
      },
      treatmentComparisonProtocol: {
        ownerDecisionReference: '#644',
        status: 'unapproved_pending_owner_signoff',
        treatmentMeasurementEnrollmentDefault: 'refuse',
        minimumSampleFloors: null,
        comparativeEfficacyCriteriaApproved: false,
      },
      productionActivation: {
        activationGateReference: '#642',
        activationGateMet: false,
        measurementCapabilitiesAllOffInCode: true,
        phaseDDefaultOffInCode: true,
        liveEnrollmentAuthorized: false,
        paidProvidersInvoked: false,
      },
    })
    expect(handoffToday.serverExitVerificationScope).toBe('synthetic_fixtures_only')
    expect(handoffToday.reportInputsReady).toBe(true)
    expect(handoffToday.readyToRunComparison).toBe(false)
    expect(handoffToday.reportBlockingReasons).toEqual([])
    expect(handoffToday.governanceBlockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoffToday.blockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoffToday.blockingReasons).not.toContain('owner_protocol_floors_unapproved')

    // Synthetic Phase C reports NEVER qualify as live comparison readiness!
    const syntheticHandoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-syn-1', true),
        cells: [publishedTodayCell],
      },
      treatment: null,
    })
    expect(syntheticHandoff.reportInputsReady).toBe(false)
    expect(syntheticHandoff.readyToRunComparison).toBe(false)
    expect(syntheticHandoff.reportBlockingReasons).toEqual([
      'missing_sealed_treatment_report',
      'synthetic_report_not_live_evidence',
    ])
    expect(syntheticHandoff.blockingReasons).toContain('synthetic_report_not_live_evidence')
    expect(syntheticHandoff.blockingReasons).toContain('missing_sealed_treatment_report')

    // Rejects pooling a v2_canvas cell into a v2_today handoff!
    const canvasCell = publishLearnReportCell({
      ...baseCell,
      stratum: { ...baseCell.stratum, flow: 'v2_canvas', checkSurface: 'canvas' },
    }, fullDisclosure)
    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-pool-attempt'),
        cells: [canvasCell],
      },
      treatment: null,
    })).toThrow('forbids flow pooling')

    // Separate v2_canvas handoff works cleanly with v2_canvas cells and records owner deferral
    const handoffCanvas = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-canvas-baseline-1'),
        cells: [canvasCell],
      },
      treatment: null,
    })
    expect(handoffCanvas.flow).toBe('v2_canvas')
    expect(handoffCanvas.baseline?.metrics[0]?.checkSurface).toBe('canvas')
    expect(handoffCanvas.protocolGovernance.baselineOperationalProtocol).toEqual({
      ownerProtocolReference: '#362',
      ownerDecisionReference: '#362#issuecomment-7386018386',
      protocolDetailReference: null,
      approvedOn: null,
      flow: 'v2_canvas',
      status: 'deferred_by_owner',
      runtimeProtocolFrozenInCode: false,
      approvedOperationalFloors: null,
    })
    expect(handoffCanvas.governanceBlockingReasons).toEqual([
      'canvas_flow_deferred_by_owner',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoffCanvas.readyToRunComparison).toBe(false)

    // Rejects any extra payload / learner prose keys via strict Zod schema!
    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: null,
      learnerProse: 'FORBIDDEN_PAYLOAD',
    } as never)).toThrow()

    // P2-6: Empty cells, incomplete sourceCoverage, and unpinned/mismatched codeVersion MUST block readiness!
    const emptyCellsHandoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-empty-base'),
        cells: [],
      },
      treatment: {
        armPin: {
          arm: 'treatment',
          epochId: epoch.epochId,
          epochDigest: epoch.digest,
          contractVersion: LEARN_TEACHING_CONTRACTS[0],
        },
        manifest: makeManifest('run-empty-treat'),
        cells: [],
      },
    })
    expect(emptyCellsHandoff.reportInputsReady).toBe(false)
    expect(emptyCellsHandoff.readyToRunComparison).toBe(false)
    expect(emptyCellsHandoff.reportBlockingReasons).toEqual([
      'empty_baseline_report_cells',
      'empty_treatment_report_cells',
    ])
    expect(emptyCellsHandoff.blockingReasons).toContain('empty_baseline_report_cells')
    expect(emptyCellsHandoff.blockingReasons).toContain('empty_treatment_report_cells')

    const partialCoverageManifest = makeManifest('run-partial-cov')
    partialCoverageManifest.provenance.sourceCoverage = 'unknown'
    const partialCovHandoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: partialCoverageManifest,
        cells: [publishedTodayCell],
      },
      treatment: {
        armPin: {
          arm: 'treatment',
          epochId: epoch.epochId,
          epochDigest: epoch.digest,
          contractVersion: LEARN_TEACHING_CONTRACTS[0],
        },
        manifest: makeManifest('run-full-cov'),
        cells: [publishedTodayCell],
      },
    })
    expect(partialCovHandoff.reportInputsReady).toBe(false)
    expect(partialCovHandoff.readyToRunComparison).toBe(false)
    expect(partialCovHandoff.reportBlockingReasons).toEqual(['incomplete_baseline_source_coverage'])
    expect(partialCovHandoff.blockingReasons).toContain('incomplete_baseline_source_coverage')

    const staleCodeManifest = makeManifest('run-stale-code')
    staleCodeManifest.provenance.codeVersion = 'learn-v2.measurement-report-code.legacy'
    const mismatchedCodeHandoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: staleCodeManifest,
        cells: [publishedTodayCell],
      },
      treatment: {
        armPin: {
          arm: 'treatment',
          epochId: epoch.epochId,
          epochDigest: epoch.digest,
          contractVersion: LEARN_TEACHING_CONTRACTS[0],
        },
        manifest: makeManifest('run-current-code'),
        cells: [publishedTodayCell],
      },
    })
    expect(mismatchedCodeHandoff.reportInputsReady).toBe(false)
    expect(mismatchedCodeHandoff.readyToRunComparison).toBe(false)
    expect(mismatchedCodeHandoff.reportBlockingReasons).toEqual([
      'baseline_code_version_unpinned',
      'code_version_mismatch',
    ])
    expect(mismatchedCodeHandoff.blockingReasons).toContain('baseline_code_version_unpinned')
    expect(mismatchedCodeHandoff.blockingReasons).toContain('code_version_mismatch')
  })

  test('Review regressions (P1-1, P1-2, P1-3, P1-4, P2-5, P2-7): Evidence authority/admission, Assessment Canvas fail-closed, completed/planned Today parity, strict epoch ref bindings, and listHub/listThreadHistory corrupt guard', async () => {
    const { epoch: epochA } = buildFixtureEpoch('d12-reg-epoch-a')
    const { epoch: epochB } = buildFixtureEpoch('d12-reg-epoch-b')
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })

    // 1. P1-4: Strict teachingExecutionRef binding checks in shouldFailClosedOnPhaseDRecord
    const treatmentRefA = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: epochA.epochId,
      digest: epochA.digest,
    }
    const treatmentRefB = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: epochB.epochId,
      digest: epochB.digest,
    }
    const baseTreatmentOwner = {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      learnTeachingMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment' as const,
        epochId: epochA.epochId,
        digest: epochA.digest,
        boundAt: BASE_NOW,
      },
    } as never
    const unboundOwner = {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
    } as never
    const phaseDSessionBase = { teachingPurpose: 'first_lesson' as const }
    const phaseDContentBase = { contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION }

    // Treatment owner MUST fail closed when session or content omits teachingExecutionRef or mismatches!
    expect(shouldFailClosedOnPhaseDRecord(baseTreatmentOwner, 'canvas', phaseDSessionBase, { ...phaseDContentBase, teachingExecutionRef: treatmentRefA })).toBe(true)
    expect(shouldFailClosedOnPhaseDRecord(baseTreatmentOwner, 'canvas', { ...phaseDSessionBase, teachingExecutionRef: treatmentRefA }, phaseDContentBase)).toBe(true)
    expect(shouldFailClosedOnPhaseDRecord(baseTreatmentOwner, 'canvas', { ...phaseDSessionBase, teachingExecutionRef: treatmentRefA }, { ...phaseDContentBase, teachingExecutionRef: treatmentRefB })).toBe(true)
    expect(shouldFailClosedOnPhaseDRecord(baseTreatmentOwner, 'canvas', { ...phaseDSessionBase, teachingExecutionRef: treatmentRefA }, { ...phaseDContentBase, teachingExecutionRef: treatmentRefA })).toBe(false)
    // Unbound dev owner MUST fail closed on stamped Phase D session or content!
    expect(shouldFailClosedOnPhaseDRecord(unboundOwner, 'canvas', { ...phaseDSessionBase, teachingExecutionRef: treatmentRefA }, phaseDContentBase)).toBe(true)
    expect(shouldFailClosedOnPhaseDRecord(unboundOwner, 'canvas', phaseDSessionBase, { ...phaseDContentBase, teachingExecutionRef: treatmentRefA })).toBe(true)
    expect(shouldFailClosedOnPhaseDRecord(unboundOwner, 'canvas', phaseDSessionBase, phaseDContentBase)).toBe(false)

    // 2. P1-1: readActivityEvidence enforces prerequisite admission (ready) & plan/continuation authority (in_progress)!
    const regEv = await seedSharedPhaseDGraph({
      sessionStatus: 'ready',
      withTransitiveChain: true,
      objectiveAMastery: 'independent',
      objectiveBMastery: 'independent',
    })
    const regAttached = await regEv.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: regEv.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-reg-p1-1-attach-0001',
    })
    expect(regAttached.kind).toBe('attached')
    if (regAttached.kind !== 'attached') throw new Error('Expected attached P1-1 session')

    // Confirm evidence is eligible while prerequisites hold
    const evBeforeRegress = await regEv.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: regAttached.threadId,
      activityId: regAttached.activityId,
    })
    expect(evBeforeRegress?.eligibility).toBe('eligible')
    expect(evBeforeRegress?.claims.length).toBeGreaterThan(0)

    // Regress transitive prerequisite A on READY session -> Evidence MUST block with zero claims!
    await regEv.t.run(async (ctx) => {
      const recA = (await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', regEv.ids.blueprintRevisionId).eq('objectiveId', regEv.ids.objectiveAId))
        .unique())!
      await ctx.db.patch(recA._id, { state: 'needs_review', updatedAt: BASE_NOW + 5_000 })
    })
    const evReadyBlocked = await regEv.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: regAttached.threadId,
      activityId: regAttached.activityId,
    })
    expect(evReadyBlocked).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })

    // Restore A, start session (`in_progress`), then invalidate continuation via superseded plan -> Evidence MUST block!
    await regEv.t.run(async (ctx) => {
      const recA = (await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', regEv.ids.blueprintRevisionId).eq('objectiveId', regEv.ids.objectiveAId))
        .unique())!
      await ctx.db.patch(recA._id, { state: 'independent', updatedAt: BASE_NOW + 6_000 })
    })
    const startedP11 = await regEv.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: regEv.ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-reg-p1-1-start-0001',
    })
    expect(startedP11).toMatchObject({ status: 'in_progress' })
    await regEv.t.run(async (ctx) => {
      const newPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: regEv.ids.studyPlanId,
        learningVoidId: regEv.ids.voidId,
        blueprintRevisionId: regEv.ids.blueprintRevisionId,
        blueprintRecordRevision: 1,
        revision: 2,
        recordRevision: 2,
        status: 'accepted',
        timezone: 'UTC',
        createdAt: BASE_NOW + 7_000,
        updatedAt: BASE_NOW + 7_000,
      })
      await ctx.db.patch(regEv.ids.studyPlanId, { activeRevisionId: newPlanRevId })
    })
    const evInProgressBlocked = await regEv.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: regAttached.threadId,
      activityId: regAttached.activityId,
    })
    expect(evInProgressBlocked).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })

    // 3. P1-3: Today getSessionCandidate matches Canvas on `completed` (live formative stage) and omits Phase D on `planned`!
    const p13 = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    const p13Attach = await p13.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: p13.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-reg-p1-3-attach-0001',
    })
    expect(p13Attach.kind).toBe('attached')
    if (p13Attach.kind !== 'attached') throw new Error('Expected P1-3 attach')
    const p13Start = await p13.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: p13.ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-reg-p1-3-start-0001',
    })
    expect(p13Start).toMatchObject({ status: 'in_progress' })
    await p13.t.run(async (ctx) => {
      for (const slotId of Object.values(p13.ids.slotIds)) {
        const slot = (await ctx.db.get(slotId))!
        if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
          await ctx.db.patch(slotId, { contextPins: { ...slot.contextPins, sessionRevision: 2 } })
        }
      }
    })
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true })
    const p13RetSub = await p13.owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-reg-p1-3-ret-sub-0001',
      response: {
        target: { responseSlotId: p13.ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse changes momentum over force duration.' },
      },
    })
    expect(p13RetSub.kind).toBe('accepted')
    const p13RetGrant = await p13.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-reg-p1-3-ret-grant-0001',
      responseSlotId: p13.ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(p13RetGrant.status).toBe('granted')
    // Transition session to `completed` with pinned startedSessionContentId & scored masteryAttempt
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    await p13.t.run(async (ctx) => {
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: p13.ids.blueprintRevisionId,
        objectiveId: p13.ids.targetObjectiveId,
        studySessionId: p13.ids.sessionId,
        studyPlanRevisionId: p13.ids.studyPlanRevisionId,
        sessionContentId: p13.ids.contentId,
        contentRevision: 1,
        kind: 'independent_application',
        idempotencyKey: 'd12-reg-p1-3-completed-attempt',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        rubricVersion: STANDARD_RUBRIC.version,
        rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
        attemptedAt: BASE_NOW + 10_000,
        acceptedAt: BASE_NOW + 10_000,
        masteryStateAfter: 'independent',
      })
      const act = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', OWNER.tokenIdentifier).eq('activityId', p13Attach.activityId))
        .unique())!
      await ctx.db.patch(act._id, { status: 'feedback', masteryAttemptId: attemptId })
      await ctx.db.patch(p13.ids.sessionId, { status: 'completed' })
    })
    const [todayCompleted, canvasCompleted] = await Promise.all([
      p13.owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: p13.ids.voidId,
        studySessionId: p13.ids.sessionId,
      }),
      p13.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: p13Attach.threadId }),
    ])
    // Completed Today & Canvas MUST both report live `prediction` stage (NOT unstarted `retrieval` / `session_not_started`)!
    expect(todayCompleted?.teachingPhaseD?.formativeStage.currentStage).toBe('prediction')
    expect(todayCompleted?.teachingPhaseD?.formativeStage.applicationBlockingReasons).not.toContain('session_not_started')
    expect(canvasCompleted?.phaseDTeaching?.formativeStage.currentStage).toBe('prediction')
    expect(todayCompleted?.teachingPhaseD?.releasedSurfaceRoles).toEqual(canvasCompleted?.phaseDTeaching?.surfaces.map(s => s.role))
    expect(todayCompleted?.teachingPhaseD?.withheldSurfaceRoles).toEqual(canvasCompleted?.phaseDTeaching?.withheldSurfaces.map(s => s.role))
    expect(learnTodayTeachingProjectionSchema.safeParse(todayCompleted?.teachingProjection).success).toBe(true)
    expect(learnCanvasTeachingProjectionSchema.safeParse(canvasCompleted?.teachingProjection).success).toBe(true)

    // Completed Phase D session with mismatched startedSessionContentId MUST fail closed!
    await p13.t.run(async (ctx) => {
      const staleContentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: p13.ids.sessionId,
        studyPlanRevisionId: p13.ids.studyPlanRevisionId,
        blueprintRevisionId: p13.ids.blueprintRevisionId,
        objectiveId: p13.ids.targetObjectiveId,
        revision: 2,
        status: 'published',
        contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        inputDigest: sha256LearnDigest('stale-completed-content'),
        generatorVersion: 'learn-v2.session-content-generator.v2',
        createdAt: BASE_NOW + 12_000,
        publishedAt: BASE_NOW + 12_000,
      })
      await ctx.db.patch(p13.ids.sessionId, { startedSessionContentId: staleContentId })
    })
    const todayCompletedMismatch = await p13.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: p13.ids.voidId,
      studySessionId: p13.ids.sessionId,
    })
    expect(todayCompletedMismatch?.content).toBeNull()
    expect(todayCompletedMismatch?.teachingPhaseD).toBeUndefined()
    expect(todayCompletedMismatch?.teachingProjection).toBeUndefined()

    // Planned Phase D session MUST omit `teachingPhaseD` and `teachingProjection` on Today!
    await p13.t.run(async ctx => ctx.db.patch(p13.ids.sessionId, {
      status: 'planned',
      startedSessionContentId: undefined,
      startedSessionContentRevision: undefined,
    }))
    const todayPlanned = await p13.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: p13.ids.voidId,
      studySessionId: p13.ids.sessionId,
    })
    expect(todayPlanned?.teachingPhaseD).toBeUndefined()
    expect(todayPlanned?.teachingProjection).toBeUndefined()

    // 4. P1-2: loadAssessmentCanvas MUST NOT leak phaseDTeaching/teachingProjection when blocked or !allowed, and fails closed if projection returns null!
    const p12 = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    const p12Attach = await p12.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: p12.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-reg-p1-2-attach-0001',
    })
    expect(p12Attach.kind).toBe('attached')
    if (p12Attach.kind !== 'attached') throw new Error('Expected P1-2 attach')
    await p12.t.run(async (ctx) => {
      const oppCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'p12-opp-case-1',
        scenarioFingerprint: '1'.repeat(64),
        solutionFingerprint: '2'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const act = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', OWNER.tokenIdentifier).eq('activityId', p12Attach.activityId))
        .unique())!
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: p12.ids.voidId,
        blueprintRevisionId: p12.ids.blueprintRevisionId,
        objectiveId: p12.ids.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: p12.ids.studyPlanId,
          studyPlanRevisionId: p12.ids.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: p12.ids.sessionId,
          sessionRevision: 1,
          sessionContentId: p12.ids.contentId,
          contentRevision: 1,
          contentInputDigest: sha256LearnDigest(`content-input-${p12.ids.sessionId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
          canvas: {
            threadId: p12Attach.threadId,
            threadRevision: 2,
            activityId: act._id,
            activityRevision: act.planRevision,
            planVersion: act.planVersion,
            replayVersion: act.replayVersion,
            rendererVersion: act.rendererVersion,
            evaluationVersion: act.evaluationContract.version,
            pilotConfigurationVersion: 'learn-adaptive.pilot.v1',
          },
        },
        evidenceStatus: 'available',
        delayedCheckId: 'p12-assessment-opp-1',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: oppCaseId,
          promptDigest: sha256LearnDigest('p12-app-prompt'),
          rubricVersion: STANDARD_RUBRIC.version,
          rubricDigest: sha256LearnDigest(STANDARD_RUBRIC),
          supportManifestDigest: sha256LearnDigest('p12-support'),
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'p12-scorer',
          configurationVersion: 'config.v1',
          configurationDigest: 'a'.repeat(64),
          requestedModel: 'openrouter/anthropic/claude-d12-scorer',
          routingMode: 'legacy_auto',
          endpoint: null,
          scorerVersion: 'learn-v2.mastery-scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'verdict.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: 'threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1' as const,
        },
        phase: 'ready',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_NOW,
        openAt: BASE_NOW,
        closeAt: BASE_NOW + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      await ctx.db.patch(p12.ids.sessionId, { assessmentOpportunityId: oppId })
      await ctx.db.patch(p12.ids.contentId, { assessmentOpportunityId: oppId })
      return oppId
    })
    // Responses capability OFF -> !allowed -> status === 'blocked', zero phaseDTeaching / teachingProjection leak!
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const blockedAssessmentCanvas = await p12.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: p12Attach.threadId })
    expect(blockedAssessmentCanvas?.status).toBe('blocked')
    expect(blockedAssessmentCanvas?.phaseDTeaching).toBeUndefined()
    expect(blockedAssessmentCanvas?.teachingProjection).toBeUndefined()

    // Allowed === true, opportunity test_open, but Phase D projection fails (backing source doc deleted) -> MUST force status: 'blocked' and omit phaseDTeaching/teachingProjection!
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })
    await p12.t.run(async (ctx) => {
      const opp = (await ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_contextPins_studySessionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('contextPins.studySessionId', p12.ids.sessionId))
        .first())!
      await ctx.db.patch(opp._id, { phase: 'test_open', todayAdmission: 'open' })
      await ctx.db.delete(p12.ids.docBId)
    })
    const failedProjAssessmentCanvas = await p12.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: p12Attach.threadId })
    expect(failedProjAssessmentCanvas?.status).toBe('blocked')
    expect(failedProjAssessmentCanvas?.phaseDTeaching).toBeUndefined()
    expect(failedProjAssessmentCanvas?.teachingProjection).toBeUndefined()

    // 5. P2-5: listThreadHistory & listHub fail closed on corrupt learnTeachingMembership!
    const p25 = await seedSharedPhaseDGraph({
      sessionStatus: 'ready',
      userMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment',
        epochId: '',
        digest: 'not-a-valid-sha256-digest',
        boundAt: BASE_NOW - 10_000,
      },
    })
    await p25.t.run(async (ctx) => {
      await ctx.db.insert('learningThreads', {
        userId: OWNER.tokenIdentifier,
        originalNeed: 'Existing thread suppressed on corrupt membership',
        outcome: 'Existing thread suppressed on corrupt membership',
        outcomeProvenance: 'explicit',
        intent: 'understand',
        availableTime: '25',
        authorityKind: 'v2_mission',
        learningVoidId: p25.ids.voidId,
        sourceScope: { kind: 'folder', sourceId: String(p25.ids.folderId) },
        evidenceState: 'ready',
        lifecycle: 'ready',
        revision: 1,
        createdAt: BASE_NOW - 5_000,
        updatedAt: BASE_NOW - 5_000,
      })
    })
    setFlags({ hasEpochs: true, approvedEpochs: [epochA, epochB], phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const [hubCorrupt, historyCorrupt] = await Promise.all([
      p25.owner.query(api.learnV2Journey.listHub, {}),
      p25.owner.query(api.learnAdaptive.listThreadHistory, { cursor: null }),
    ])
    expect(hubCorrupt).toEqual({ items: [] })
    expect(historyCorrupt).toEqual({ page: [], continueCursor: '', isDone: true })
  })

  test('Stage A Round 2 P1-1: T1_fetched_attributed surfaces and claims emit verified t1Attribution on Today and Canvas and fail closed when missing or tampered', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })

    const fullT1Attr = {
      fetchedSourceId: 'fetched_t1_openstax_momentum_v1',
      fetchedRevision: 2,
      canonicalLocator: 'https://openstax.org/books/university-physics-volume-1/pages/9-3-conservation-of-linear-momentum',
      contentDigest: sha256LearnDigest('openstax-9-3-linear-momentum-v2'),
      attributionLabel: 'OpenStax University Physics Vol. 1, Sec. 9.3 (fetched, not user-accepted)',
    }
    const expectedPublicT1 = {
      canonicalLocator: fullT1Attr.canonicalLocator,
      attributionLabel: fullT1Attr.attributionLabel,
    }
    const t1Digest = sha256LearnDigest(fullT1Attr)

    // Seed a teaching_only_t1_t2 session (assessmentEligibility: 'ineligible_no_t0', zero T0 supports, no application)
    // with one T1_fetched_attributed surface (explanation_body, claim 4) and one T2_illustrative_synthesis surface (worked_example_body, claim 5).
    const t1Only = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    let t1ClaimId!: Id<'sessionContentClaims'>
    let t1ExplBlockId!: Id<'sessionContentBlocks'>
    let originalExplManifest = ''
    await t1Only.t.run(async (ctx) => {
      for (const slotId of Object.values(t1Only.ids.slotIds)) {
        await ctx.db.delete(slotId)
      }
      await ctx.db.patch(t1Only.ids.contentId, {
        teachingAvailability: 'teaching_only_t1_t2',
        assessmentEligibility: 'ineligible_no_t0',
        retrievalApplicability: 'not_applicable_no_prior_teaching',
      })
      const content = (await ctx.db.get(t1Only.ids.contentId))!
      if (content.briefSnapshotId) {
        await ctx.db.patch(content.briefSnapshotId, {
          retrievalStatus: 'not_applicable_no_prior_teaching',
          retrievalMarker: 'no_prior_target',
          retrievalObjectiveId: undefined,
        })
      }
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', t1Only.ids.contentId))
        .take(16)
      for (const block of blocks) {
        if (block.surfaceRole === 'explanation_body') {
          t1ExplBlockId = block._id
          originalExplManifest = JSON.stringify({
            ranges: [{ startCodeUnit: 0, endCodeUnit: (block.content ?? '').length, kind: 'assertion', claimOrders: [4] }],
            t1Attribution: fullT1Attr,
          })
          await ctx.db.patch(block._id, {
            provenanceTier: 'T1_fetched_attributed',
            bindingManifestJson: originalExplManifest,
          })
        }
        else if (block.surfaceRole === 'worked_example_body') {
          await ctx.db.patch(block._id, {
            provenanceTier: 'T2_illustrative_synthesis',
            bindingManifestJson: JSON.stringify({
              ranges: [{ startCodeUnit: 0, endCodeUnit: (block.content ?? '').length, kind: 'assertion', claimOrders: [5] }],
            }),
          })
        }
        else {
          await ctx.db.delete(block._id)
        }
      }
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', t1Only.ids.contentId))
        .take(32)
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentClaimId', claim._id))
          .take(8)
        for (const sup of supports) await ctx.db.delete(sup._id)
        if (claim.order === 4) {
          t1ClaimId = claim._id
          await ctx.db.patch(claim._id, {
            provenanceTier: 'T1_fetched_attributed',
            t1AttributionDigest: t1Digest,
          })
        }
        else if (claim.order === 5) {
          await ctx.db.patch(claim._id, {
            provenanceTier: 'T2_illustrative_synthesis',
            t1AttributionDigest: undefined,
          })
        }
        else {
          await ctx.db.delete(claim._id)
        }
      }
    })

    // 1. Verify BOTH `ready` and `in_progress` through PUBLIC Today (`getSessionCandidate`)
    // AND PUBLIC Canvas (`attachReadySession` + `getCanvas`), proving P2-4 full public parity
    // on teaching_only_t1_t2 sessions (zero T0 supports, no independent_application_prompt,
    // assessment submission disabled) plus P1-1 fail-closed attribution verification!
    const readyAttach = await t1Only.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: t1Only.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-stage-b-t1-only-attach',
    })
    expect(readyAttach.kind).toBe('attached')
    if (readyAttach.kind !== 'attached') throw new Error('Expected public Canvas attach for teaching_only_t1_t2 session')
    const attachedT1Activity = await t1Only.t.run(async (ctx) => {
      const thread = (await ctx.db.get(readyAttach.threadId))!
      return (await ctx.db.get(thread.currentActivityId!))!
    })
    expect(attachedT1Activity.evidenceReferences).toEqual([])
    expect(attachedT1Activity.evaluationContract).toEqual({
      version: 'learn-adaptive.evaluation.v1',
      kind: 'acknowledgement',
      responseFormat: 'none',
      passingScorePercent: null,
    })

    for (const status of ['ready', 'in_progress'] as const) {
      if (status === 'in_progress') {
        await t1Only.t.run(async (ctx) => {
          await ctx.db.patch(t1Only.ids.sessionId, {
            status: 'in_progress',
            startedSessionContentId: t1Only.ids.contentId,
            startedSessionContentRevision: 1,
          })
          await ctx.db.patch(attachedT1Activity._id, { status: 'started' })
        })
      }
      const [todayCand, canvasView] = await Promise.all([
        t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: t1Only.ids.voidId,
          studySessionId: t1Only.ids.sessionId,
        }),
        t1Only.owner.query(api.learnAdaptiveCanvas.getCanvas, {
          threadId: readyAttach.threadId,
        }),
      ])
      expect(todayCand?.teachingProjection).toBeDefined()
      expect(canvasView?.status).toBe(status === 'ready' ? 'ready' : 'started')
      expect(canvasView?.responsePrompt).toBeNull()
      expect(canvasView?.teachingProjection).toBeDefined()
      const parsedToday = learnTodayTeachingProjectionSchema.parse(todayCand!.teachingProjection)
      const parsedCanvas = learnCanvasTeachingProjectionSchema.parse(canvasView!.teachingProjection)
      if (parsedToday.status !== 'available' || parsedCanvas.status !== 'available') {
        throw new Error(`Expected available teaching_only_t1_t2 projection in ${status}`)
      }
      for (const proj of [parsedToday, parsedCanvas]) {
        expect(proj.teachingAvailability).toBe('teaching_only_t1_t2')
        expect(proj.assessmentEligibility).toBe('ineligible_no_t0')
        expect(proj.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })
        const explSurface = proj.surfaces.find(s => s.role === 'explanation_body')
        const workedSurface = proj.surfaces.find(s => s.role === 'worked_example_body')
        expect(explSurface?.provenanceTier).toBe('T1_fetched_attributed')
        expect(explSurface?.t1Attribution).toEqual(expectedPublicT1)
        expect(Object.keys(explSurface!.t1Attribution!).sort()).toEqual(['attributionLabel', 'canonicalLocator'])
        expect(workedSurface?.provenanceTier).toBe('T2_illustrative_synthesis')
        expect(workedSurface?.t1Attribution).toBeNull()
        const t1Claim = proj.claims.find(c => c.order === 4)
        const t2Claim = proj.claims.find(c => c.order === 5)
        expect(t1Claim?.provenanceTier).toBe('T1_fetched_attributed')
        expect(t1Claim?.sourceCount).toBe(0)
        expect(t1Claim?.t1Attribution).toEqual(expectedPublicT1)
        expect(t2Claim?.provenanceTier).toBe('T2_illustrative_synthesis')
        expect(t2Claim?.sourceCount).toBe(0)
        expect(t2Claim?.t1Attribution).toBeNull()
      }

      // Tampered claim.t1AttributionDigest -> fails closed on BOTH public Today & Canvas!
      await t1Only.t.run(async (ctx) => {
        await ctx.db.patch(t1ClaimId, { t1AttributionDigest: sha256LearnDigest('tampered-t1-digest') })
      })
      const [tamperedToday, tamperedCanvas] = await Promise.all([
        t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: t1Only.ids.voidId,
          studySessionId: t1Only.ids.sessionId,
        }),
        t1Only.owner.query(api.learnAdaptiveCanvas.getCanvas, {
          threadId: readyAttach.threadId,
        }),
      ])
      expect(tamperedToday?.content).toBeNull()
      expect(tamperedToday?.teachingProjection).toBeUndefined()
      expect(tamperedCanvas?.status).toBe('blocked')
      expect(tamperedCanvas?.teachingProjection).toBeUndefined()

      // Missing bindingManifestJson.t1Attribution -> fails closed on BOTH public Today & Canvas!
      await t1Only.t.run(async (ctx) => {
        await ctx.db.patch(t1ClaimId, { t1AttributionDigest: t1Digest })
        await ctx.db.patch(t1ExplBlockId, { bindingManifestJson: JSON.stringify({ ranges: [] }) })
      })
      const [missingToday, missingCanvas] = await Promise.all([
        t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: t1Only.ids.voidId,
          studySessionId: t1Only.ids.sessionId,
        }),
        t1Only.owner.query(api.learnAdaptiveCanvas.getCanvas, {
          threadId: readyAttach.threadId,
        }),
      ])
      expect(missingToday?.content).toBeNull()
      expect(missingToday?.teachingProjection).toBeUndefined()
      expect(missingCanvas?.status).toBe('blocked')
      expect(missingCanvas?.teachingProjection).toBeUndefined()

      // Unsafe canonicalLocator URL (even with matching digest) -> fails closed!
      const unsafeT1 = { ...fullT1Attr, canonicalLocator: 'javascript:alert(1)' }
      await t1Only.t.run(async (ctx) => {
        await ctx.db.patch(t1ExplBlockId, { bindingManifestJson: JSON.stringify({ ranges: [], t1Attribution: unsafeT1 }) })
        await ctx.db.patch(t1ClaimId, { t1AttributionDigest: sha256LearnDigest(unsafeT1) })
      })
      const [unsafeToday, unsafeCanvas] = await Promise.all([
        t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: t1Only.ids.voidId,
          studySessionId: t1Only.ids.sessionId,
        }),
        t1Only.owner.query(api.learnAdaptiveCanvas.getCanvas, {
          threadId: readyAttach.threadId,
        }),
      ])
      expect(unsafeToday?.content).toBeNull()
      expect(unsafeToday?.teachingProjection).toBeUndefined()
      expect(unsafeCanvas?.status).toBe('blocked')
      expect(unsafeCanvas?.teachingProjection).toBeUndefined()

      // Restore valid T1 attribution before next status iteration.
      await t1Only.t.run(async (ctx) => {
        await ctx.db.patch(t1ExplBlockId, { bindingManifestJson: originalExplManifest })
        await ctx.db.patch(t1ClaimId, { t1AttributionDigest: t1Digest })
      })
    }

    // 2. End-to-end public Today `getSessionCandidate` query on completed teaching_only_t1_t2 session:
    // valid attribution succeeds; tampered digest fails closed (`content: null`, `teachingProjection: undefined`).
    await t1Only.t.run(async (ctx) => {
      await ctx.db.patch(t1Only.ids.sessionId, {
        status: 'completed',
        startedSessionContentId: t1Only.ids.contentId,
        startedSessionContentRevision: 1,
      })
    })
    const completedToday = await t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: t1Only.ids.voidId,
      studySessionId: t1Only.ids.sessionId,
    })
    expect(completedToday?.teachingProjection).toBeDefined()
    const parsedCompletedToday = learnTodayTeachingProjectionSchema.parse(completedToday!.teachingProjection)
    if (parsedCompletedToday.status !== 'available') throw new Error('Expected available Today T1 completed projection')
    expect(parsedCompletedToday.surfaces.find(s => s.role === 'explanation_body')?.t1Attribution).toEqual(expectedPublicT1)
    expect(parsedCompletedToday.claims.find(c => c.order === 4)?.t1Attribution).toEqual(expectedPublicT1)

    await t1Only.t.run(async (ctx) => {
      await ctx.db.patch(t1ClaimId, { t1AttributionDigest: undefined })
    })
    const completedTampered = await t1Only.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: t1Only.ids.voidId,
      studySessionId: t1Only.ids.sessionId,
    })
    expect(completedTampered?.content).toBeNull()
    expect(completedTampered?.teachingProjection).toBeUndefined()
    expect(completedTampered?.teachingPhaseD).toBeUndefined()
  })

  test('Stage A Round 2 P1-2 & P2-1: sessions without teach_back emit stages.teach_back not_applicable (even unsealed or activeTestOpen) and projectThread stays fail-closed on Phase D records when default-off', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })

    // Seed a Phase D session with NO teach_back_prompt, NO teach_back_guide, and NO teach_back slot,
    // keeping verificationReceipt cryptographically aligned with the 9 remaining blocks & claims.
    const noTb = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    await noTb.t.run(async (ctx) => {
      await ctx.db.delete(noTb.ids.slotIds.teach_back)
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', noTb.ids.contentId))
        .take(16)
      for (const block of blocks) {
        if (block.surfaceRole === 'teach_back_prompt' || block.surfaceRole === 'teach_back_guide') {
          await ctx.db.delete(block._id)
        }
      }
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', noTb.ids.contentId))
        .take(32)
      for (const claim of claims) {
        if (claim.order === 9 || claim.order === 10) {
          const supports = await ctx.db.query('learnClaimSupports')
            .withIndex('by_userId_and_sessionContentClaimId', q =>
              q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentClaimId', claim._id))
            .take(8)
          for (const sup of supports) await ctx.db.delete(sup._id)
          await ctx.db.delete(claim._id)
        }
      }
      const content = (await ctx.db.get(noTb.ids.contentId))!
      const receipt = content.verificationReceipt!
      const receiptBase = {
        version: receipt.version,
        verifierVersion: receipt.verifierVersion,
        verifierModel: receipt.verifierModel,
        verifierRequestDigest: receipt.verifierRequestDigest,
        verifierResponseId: receipt.verifierResponseId,
        verifiedAt: receipt.verifiedAt,
        entailmentPairCount: 9,
        surfaceVerdictCount: 9,
        retrievalTargetVerified: receipt.retrievalTargetVerified,
        remediationChangeVerified: receipt.remediationChangeVerified,
      }
      await ctx.db.patch(noTb.ids.contentId, {
        verificationReceipt: {
          ...receiptBase,
          receiptDigest: sha256LearnDigest({
            ...receiptBase,
            surfaceManifestDigest: content.surfaceManifestDigest,
          }),
        },
      })
    })

    // 1. Ready state (applicationSealed === false): Today & Canvas both emit teach_back: not_applicable!
    const readyToday = await noTb.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: noTb.ids.voidId,
      studySessionId: noTb.ids.sessionId,
    })
    expect(readyToday?.teachingProjection).toBeDefined()
    const parsedReadyToday = learnTodayTeachingProjectionSchema.parse(readyToday!.teachingProjection)
    if (parsedReadyToday.status !== 'available') throw new Error('Expected available Today ready projection without teach_back')
    expect(parsedReadyToday.stageState.applicationSealed).toBe(false)
    expect(parsedReadyToday.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })

    const attach = await noTb.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: noTb.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-round2-notb-attach',
    })
    expect(attach.kind).toBe('attached')
    if (attach.kind !== 'attached') throw new Error('Expected Canvas attach without teach_back')
    const readyCanvas = await noTb.owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: attach.threadId,
    })
    expect(readyCanvas?.status).toBe('ready')
    expect(readyCanvas?.teachingProjection).toBeDefined()
    const parsedReadyCanvas = learnCanvasTeachingProjectionSchema.parse(readyCanvas!.teachingProjection)
    if (parsedReadyCanvas.status !== 'available') throw new Error('Expected available Canvas ready projection without teach_back')
    expect(parsedReadyCanvas.stageState.applicationSealed).toBe(false)
    expect(parsedReadyCanvas.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })

    // 2. Started / in_progress state (applicationSealed === false): Today & Canvas still emit teach_back: not_applicable!
    await noTb.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: noTb.ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-round2-notb-start',
    })
    await noTb.t.run(async (ctx) => {
      const act = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', OWNER.tokenIdentifier).eq('activityId', attach.activityId))
        .unique())!
      await ctx.db.patch(act._id, { status: 'started' })
    })
    const [inProgToday, inProgCanvas] = await Promise.all([
      noTb.owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: noTb.ids.voidId,
        studySessionId: noTb.ids.sessionId,
      }),
      noTb.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attach.threadId }),
    ])
    const parsedInProgToday = learnTodayTeachingProjectionSchema.parse(inProgToday!.teachingProjection)
    const parsedInProgCanvas = learnCanvasTeachingProjectionSchema.parse(inProgCanvas!.teachingProjection)
    if (parsedInProgToday.status !== 'available' || parsedInProgCanvas.status !== 'available') {
      throw new Error('Expected available in_progress projections without teach_back')
    }
    expect(parsedInProgToday.stageState.applicationSealed).toBe(false)
    expect(parsedInProgToday.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })
    expect(parsedInProgCanvas.stageState.applicationSealed).toBe(false)
    expect(parsedInProgCanvas.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })

    // 3. Even when activeTestOpen === true, absent teach_back stays not_applicable (never withheld_test_open or awaiting_application_seal)!
    const activeTestProjection = await noTb.t.run(async (ctx) => {
      const [ownerDoc, session, plan, learningVoid, blueprint, objective, content] = await Promise.all([
        ctx.db.get(noTb.ids.userId),
        ctx.db.get(noTb.ids.sessionId),
        ctx.db.get(noTb.ids.studyPlanRevisionId),
        ctx.db.get(noTb.ids.voidId),
        ctx.db.get(noTb.ids.blueprintRevisionId),
        ctx.db.get(noTb.ids.targetObjectiveId),
        ctx.db.get(noTb.ids.contentId),
      ])
      const loaded = await loadPhaseDSessionProjectionForOwner(ctx, OWNER.tokenIdentifier, {
        flow: 'canvas',
        owner: ownerDoc!,
        session: session!,
        plan: plan!,
        learningVoid: learningVoid!,
        blueprint: blueprint!,
        objective: objective!,
        content: content!,
      })
      if (!loaded) return null
      const syntheticTestOpen = {
        ...loaded,
        surfaces: [],
        withheldSurfaces: loaded.withheldSurfaces.filter(
          w => w.role !== 'teach_back_prompt' && w.role !== 'teach_back_guide',
        ),
        claims: [],
        formativeStage: {
          ...loaded.formativeStage,
          activeTestOpen: true,
        },
      }
      return {
        today: buildTodayTeachingProjection(syntheticTestOpen, { studySessionId: session!._id, sessionStatus: session!.status }),
        canvas: buildCanvasTeachingProjection(syntheticTestOpen, { threadId: attach.threadId, activityId: attach.activityId, sessionStatus: session!.status }),
      }
    })
    expect(activeTestProjection?.today?.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })
    expect(activeTestProjection?.today?.stageState.stages.practice.status).toBe('withheld_test_open')
    expect(activeTestProjection?.canvas?.stageState.stages.teach_back).toEqual({ status: 'not_applicable' })
    expect(activeTestProjection?.canvas?.stageState.stages.practice.status).toBe('withheld_test_open')

    // 4. P2-1 check: when Phase D runtime is default-off, getThread STILL fails closed on a prospective Phase D factual thread!
    setFlags({ hasEpochs: false, approvedEpochs: [], phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    const threadWhenOff = await noTb.owner.query(api.learnAdaptive.getThread, { threadId: attach.threadId })
    expect(threadWhenOff).toBeNull()
  })

  test('Stage B P0-1: teachingProjection passes Zod on Today & Canvas both right after acceptResponse (before deliverFormativeFeedback) and while an unassisted ordinary independent_application is open with teach_back_prompt', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const { t, owner, ids } = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })

    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-stage-b-p0-1-attach',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected Canvas attach for Stage B P0-1')

    await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-stage-b-p0-1-start',
    })
    await t.run(async (ctx) => {
      for (const slotId of Object.values(ids.slotIds)) {
        const slot = (await ctx.db.get(slotId))!
        if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
          await ctx.db.patch(slotId, {
            contextPins: { ...slot.contextPins, sessionRevision: 2 },
          })
        }
      }
      const thread = (await ctx.db.get(attached.threadId))!
      await ctx.db.patch(thread.currentActivityId!, { status: 'started' })
    })

    // 1. Immediately after acceptResponse on retrieval and BEFORE deliverFormativeFeedback (exact D14 submit window!):
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true })
    const retSubmit = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-ret-submit',
      response: {
        target: { responseSlotId: ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse equals net force times time duration.' },
      },
    })
    expect(retSubmit.kind).toBe('accepted')
    if (retSubmit.kind !== 'accepted') throw new Error('Expected accepted retrieval submission')

    const [todayPreGrant, canvasPreGrant] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
    ])
    expect(todayPreGrant?.content).not.toBeNull()
    expect(todayPreGrant?.teachingProjection).toBeDefined()
    expect(canvasPreGrant?.status).toBe('started')
    expect(canvasPreGrant?.teachingProjection).toBeDefined()

    const parsedTodayPreGrant = learnTodayTeachingProjectionSchema.parse(todayPreGrant!.teachingProjection)
    const parsedCanvasPreGrant = learnCanvasTeachingProjectionSchema.parse(canvasPreGrant!.teachingProjection)
    if (parsedTodayPreGrant.status !== 'available' || parsedCanvasPreGrant.status !== 'available') {
      throw new Error('Expected available pre-grant projections')
    }
    for (const proj of [parsedTodayPreGrant, parsedCanvasPreGrant]) {
      expect(proj.stageState.stages.retrieval.status).toBe('response_accepted_guide_released')
      expect(proj.stageState.stages.retrieval.submissionId).toBe(retSubmit.submissionId)
      expect(proj.stageState.stages.retrieval.guideDeliveryExposureId).toBeUndefined()
      expect(proj.surfaces.some(s => s.role === 'prediction_prompt')).toBe(true)
      expect(proj.surfaces.some(s => s.role === 'retrieval_guide')).toBe(false)
      expect(proj.withheldSurfaces.some(w => w.role === 'retrieval_guide')).toBe(true)
    }

    // Complete retrieval grant + prediction + practice so teach_back_prompt becomes eligible.
    const retGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-ret-grant',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(retGrant.status).toBe('granted')

    const predSubmit = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-pred-submit',
      response: {
        target: { responseSlotId: ids.slotIds.prediction },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Total momentum remains constant with zero external impulse.' },
      },
    })
    expect(predSubmit.kind).toBe('accepted')
    const predGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-pred-grant',
      responseSlotId: ids.slotIds.prediction,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(predGrant.status).toBe('granted')

    const pracSubmit = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-prac-submit',
      response: {
        target: { responseSlotId: ids.slotIds.practice },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Divide total momentum by total mass to get final coupled speed.' },
      },
    })
    expect(pracSubmit.kind).toBe('accepted')
    const pracGrant = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd12-stage-b-p0-1-prac-grant',
      responseSlotId: ids.slotIds.practice,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(pracGrant.status).toBe('granted')

    // 2. Open an unassisted ordinary independent_application B (NO assistance exposure -> pre-application
    // surfaces & guides withheld as test_open while teach_back_prompt stays released!).
    await t.run(async (ctx) => {
      const oppCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'stage-b-p0-1-open-app-case',
        scenarioFingerprint: '3'.repeat(64),
        solutionFingerprint: '4'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.studyPlanId,
          studyPlanRevisionId: ids.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: ids.sessionId,
          sessionRevision: 2,
          sessionContentId: ids.contentId,
          contentRevision: 1,
          contentInputDigest: sha256LearnDigest(`content-input-${ids.sessionId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'stage-b-p0-1-open-ordinary-app',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: oppCaseId,
          promptDigest: sha256LearnDigest('stage-b-p0-1-app-prompt'),
          rubricVersion: STANDARD_RUBRIC.version,
          rubricDigest: sha256LearnDigest(STANDARD_RUBRIC),
          supportManifestDigest: sha256LearnDigest('stage-b-p0-1-support'),
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'stage-b-p0-1-scorer',
          configurationVersion: 'config.v1',
          configurationDigest: 'b'.repeat(64),
          requestedModel: 'openrouter/anthropic/claude-d12-scorer',
          routingMode: 'legacy_auto',
          endpoint: null,
          scorerVersion: 'learn-v2.mastery-scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'verdict.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: 'threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1' as const,
        },
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_NOW,
        openAt: BASE_NOW,
        closeAt: BASE_NOW + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
    })

    // Query BOTH public Today (`getSessionCandidate`) and public Canvas (`getCanvas`)
    // while the unassisted ordinary application is open (withholding all 8 pre-application
    // surfaces & guides while keeping `teach_back_prompt` released).
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const [todayOpenApp, canvasOpenApp] = await Promise.all([
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
    ])
    expect(todayOpenApp?.content).not.toBeNull()
    expect(todayOpenApp?.teachingProjection).toBeDefined()
    expect(canvasOpenApp?.status).toBe('started')
    expect(canvasOpenApp?.teachingProjection).toBeDefined()

    const parsedTodayOpenApp = learnTodayTeachingProjectionSchema.parse(todayOpenApp!.teachingProjection)
    const parsedCanvasOpenApp = learnCanvasTeachingProjectionSchema.parse(canvasOpenApp!.teachingProjection)
    if (parsedTodayOpenApp.status !== 'available' || parsedCanvasOpenApp.status !== 'available') {
      throw new Error('Expected available open-application projections')
    }
    for (const proj of [parsedTodayOpenApp, parsedCanvasOpenApp]) {
      expect(proj.stageState.activeTestOpen).toBe(false)
      expect(proj.stageState.stages.retrieval.status).toBe('response_accepted_guide_released')
      expect(proj.stageState.stages.prediction.status).toBe('response_accepted_guide_released')
      expect(proj.stageState.stages.practice.status).toBe('response_accepted_guide_released')
      expect(proj.surfaces.map(s => s.role)).toEqual(['teach_back_prompt'])
      expect(proj.withheldSurfaces.some(w => w.role === 'explanation_body' && w.reasonCode === 'test_open')).toBe(true)
      expect(proj.withheldSurfaces.some(w => w.role === 'practice_guide' && w.reasonCode === 'test_open')).toBe(true)
    }

    // 3. retrieval_evidence_unavailable maps to blocked_unknown_target (never not_applicable).
    const unavailableRetrievalProj = await t.run(async (ctx) => {
      const [ownerDoc, session, plan, learningVoid, blueprint, objective, content] = await Promise.all([
        ctx.db.get(ids.userId),
        ctx.db.get(ids.sessionId),
        ctx.db.get(ids.studyPlanRevisionId),
        ctx.db.get(ids.voidId),
        ctx.db.get(ids.blueprintRevisionId),
        ctx.db.get(ids.targetObjectiveId),
        ctx.db.get(ids.contentId),
      ])
      const loaded = await loadPhaseDSessionProjectionForOwner(ctx, OWNER.tokenIdentifier, {
        flow: 'today',
        owner: ownerDoc!,
        session: session!,
        plan: plan!,
        learningVoid: learningVoid!,
        blueprint: blueprint!,
        objective: objective!,
        content: content!,
      })
      if (!loaded) return null
      return buildTodayTeachingProjection({
        ...loaded,
        surfaces: [],
        withheldSurfaces: [],
        claims: [],
        retrievalState: { status: 'retrieval_evidence_unavailable' },
        formativeStage: {
          ...loaded.formativeStage,
          retrievalApplicability: 'retrieval_evidence_unavailable',
          compactStageState: null,
        },
      }, { studySessionId: session!._id, sessionStatus: 'ready' })
    })
    expect(unavailableRetrievalProj?.stageState.stages.retrieval).toEqual({ status: 'blocked_unknown_target' })
  })

  test('Stage B P1-2 & P1-3: unstamped Phase D records with legacy generatorVersion fail closed when default-off across getThread/Evidence/resumeThread, and prepareCanvasSession plus internal submission helpers fail closed on Phase D records', async () => {
    // 1. P1-2: Prospective Phase D record whose generatorVersion was NOT 'learn-v2.session-content-generator.v2'
    // (e.g. 'learn-v2.session-content.v1') and has no teachingExecutionRef -> MUST STILL fail closed when default-off!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const unstamped = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    await unstamped.t.run(async (ctx) => {
      await ctx.db.patch(unstamped.ids.contentId, { generatorVersion: 'learn-v2.session-content.v1' })
      await ctx.db.patch(unstamped.ids.voidId, { hasProgressionRecords: undefined, replacementGuardRevision: undefined })
    })
    const unstampedAttach = await unstamped.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: unstamped.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-stage-b-p1-2-attach',
    })
    expect(unstampedAttach.kind).toBe('attached')
    if (unstampedAttach.kind !== 'attached') throw new Error('Expected attach for P1-2 test')

    const paused = await unstamped.owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: unstampedAttach.threadId,
      expectedRevision: 2,
      idempotencyKey: 'd12-stage-b-p1-2-pause',
    })
    expect(paused.kind).toBe('ok')
    if (paused.kind !== 'ok') throw new Error('Expected thread pause')

    // Turn Phase D completely default-off: ALL THREE paths (getThread, getThreadActivityEvidence, resumeThread) MUST fail closed!
    setFlags({ hasEpochs: false, approvedEpochs: [], phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    const [offThread, offEvidence, offResume] = await Promise.all([
      unstamped.owner.query(api.learnAdaptive.getThread, { threadId: unstampedAttach.threadId }),
      unstamped.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: unstampedAttach.threadId,
        activityId: unstampedAttach.activityId,
      }),
      unstamped.owner.mutation(api.learnAdaptive.resumeThread, {
        threadId: unstampedAttach.threadId,
        expectedRevision: paused.revision,
        idempotencyKey: 'd12-stage-b-p1-2-resume-off',
      }),
    ])
    expect(offThread).toBeNull()
    expect(offEvidence).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
    expect(offResume).toMatchObject({ kind: 'blocked', code: 'phase_d_teaching_disabled' })
    const threadStillPaused = await unstamped.t.run(ctx => ctx.db.get(unstampedAttach.threadId))
    expect(threadStillPaused?.lifecycle).toBe('paused')

    // Also verify getThread fails closed when ONLY session.teachingPurpose is set (even if contentVersion is undefined)!
    const purposeOnly = await seedLegacyV1Graph()
    await purposeOnly.t.run(async (ctx) => {
      await ctx.db.patch(purposeOnly.ids.sessionId, { teachingPurpose: 'first_lesson' })
    })
    const purposeAttach = await purposeOnly.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: purposeOnly.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-stage-b-p1-2-purpose-attach',
    })
    // attachReadySession itself refuses prospective Phase D session when default-off!
    expect(purposeAttach).toMatchObject({ kind: 'not_admitted', reasonCode: 'unavailable' })

    // 2. P1-3: prepareCanvasSession early-return on existing session.assessmentOpportunityId MUST enforce
    // shouldFailClosedOnPhaseDRecord, AND internal getCanvasSubmissionAuthority / recordCanvasSubmissionOutcome
    // MUST reject prospective Phase D records when Phase D is disabled!
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
    const p13 = await seedSharedPhaseDGraph({ sessionStatus: 'ready' })
    const p13Attach = await p13.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: p13.ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd12-stage-b-p1-3-attach',
    })
    expect(p13Attach.kind).toBe('attached')
    if (p13Attach.kind !== 'attached') throw new Error('Expected attach for P1-3 test')

    await p13.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: p13.ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd12-stage-b-p1-3-start',
    })
    await p13.t.run(async (ctx) => {
      for (const slotId of Object.values(p13.ids.slotIds)) {
        const slot = (await ctx.db.get(slotId))!
        if (slot.scopeKind === 'v2' && slot.contextPins.kind === 'session') {
          await ctx.db.patch(slotId, {
            contextPins: { ...slot.contextPins, sessionRevision: 2 },
          })
        }
      }
      const thread = (await ctx.db.get(p13Attach.threadId))!
      await ctx.db.patch(thread.currentActivityId!, { status: 'started' })
    })

    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true })
    const p13SeedResp = await p13.owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd12-stage-b-p1-3-seed-resp',
      response: {
        target: { responseSlotId: p13.ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Momentum is conserved in isolated collisions.' },
      },
    })
    expect(p13SeedResp.kind).toBe('accepted')
    if (p13SeedResp.kind !== 'accepted') throw new Error('Expected seed response for P1-3')
    const seedSubmissionId = p13SeedResp.submissionId

    const submissionId = await p13.t.run(async (ctx) => {
      const oppCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'stage-b-p1-3-case',
        scenarioFingerprint: '5'.repeat(64),
        solutionFingerprint: '6'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const thread = (await ctx.db.get(p13Attach.threadId))!
      const act = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', OWNER.tokenIdentifier).eq('activityId', p13Attach.activityId))
        .unique())!
      await ctx.db.patch(p13.ids.blueprintRevisionId, { acceptedAt: BASE_NOW - 90_000 })
      await ctx.db.patch(p13.ids.studyPlanRevisionId, { acceptedAt: BASE_NOW - 85_000 })
      const blueprint = (await ctx.db.get(p13.ids.blueprintRevisionId))!
      const obj = (await ctx.db.get(p13.ids.targetObjectiveId))!
      const planRev = (await ctx.db.get(p13.ids.studyPlanRevisionId))!
      const sess = (await ctx.db.get(p13.ids.sessionId))!
      const cont = (await ctx.db.get(p13.ids.contentId))!
      const assessmentContractDigest = await privacyDigest(obj.assessmentContract)
      const promptDigest = sha256LearnDigest('stage-b-p1-3-prompt')
      const contextPins = {
        kind: 'session' as const,
        studyPlanId: p13.ids.studyPlanId,
        studyPlanRevisionId: p13.ids.studyPlanRevisionId,
        planRevision: planRev.revision,
        planRecordRevision: planRev.recordRevision!,
        studySessionId: p13.ids.sessionId,
        sessionRevision: sess.revision,
        sessionContentId: p13.ids.contentId,
        contentRevision: cont.revision,
        contentInputDigest: cont.inputDigest!,
        generatorVersion: cont.generatorVersion!,
        canvas: {
          threadId: p13Attach.threadId,
          threadRevision: thread.revision,
          activityId: act._id,
          activityRevision: act.planRevision,
          planVersion: act.planVersion,
          replayVersion: act.replayVersion,
          rendererVersion: act.rendererVersion,
          evaluationVersion: act.evaluationContract.version,
          pilotConfigurationVersion: ADAPTIVE_V2_PILOT_MANIFEST.version,
        },
      }
      const assessmentPins = {
        kind: 'session_application' as const,
        caseId: oppCaseId,
        promptDigest,
        rubricVersion: STANDARD_RUBRIC.version,
        rubricDigest: sha256LearnDigest(STANDARD_RUBRIC),
        supportManifestDigest: sha256LearnDigest('stage-b-p1-3-support'),
      }
      const scoringBinding = {
        kind: 'model' as const,
        configurationId: 'stage-b-p1-3-scorer',
        configurationVersion: 'config.v1',
        configurationDigest: sha256LearnDigest('stage-b-p1-3-scorer'),
        requestedModel: 'openrouter/anthropic/claude-d12-scorer',
        routingMode: 'legacy_auto' as const,
        endpoint: null,
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        promptVersion: 'prompt.v1',
        responseSchemaVersion: 'verdict.v1',
        parserVersion: 'parser.v1',
        guardVersion: 'guard.v1',
        thresholdVersion: 'threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: p13.ids.voidId,
        blueprintRevisionId: p13.ids.blueprintRevisionId,
        objectiveId: p13.ids.targetObjectiveId,
        blueprintRecordRevision: blueprint.recordRevision,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest,
        depth: 'working',
        contextPins,
        evidenceStatus: 'available',
        delayedCheckId: 'stage-b-p1-3-opp',
        purpose: { kind: 'independent_application' },
        assessmentPins,
        scoringBinding,
        phase: 'scoring_pending',
        todayAdmission: 'open',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_NOW,
        openAt: BASE_NOW,
        closeAt: BASE_NOW + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const deliveryGrantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseId: oppCaseId,
        learningVoidId: p13.ids.voidId,
        blueprintRevisionId: p13.ids.blueprintRevisionId,
        objectiveId: p13.ids.targetObjectiveId,
        studySessionId: p13.ids.sessionId,
        threadId: p13Attach.threadId,
        activityId: act._id,
        assessmentOpportunityId: oppId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: sha256LearnDigest(`grant-${oppId}`),
        serverTime: BASE_NOW,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.assessment-delivery.canvas.v1',
      })
      const seedResp = (await ctx.db.get(seedSubmissionId))!
      const oppSubmissionId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        evidenceStatus: 'available',
        acceptedAt: BASE_NOW,
        payloadDigest: seedResp.payloadDigest,
        assistanceSnapshot: seedResp.assistanceSnapshot,
        validitySnapshot: seedResp.validitySnapshot,
        bodyAvailability: seedResp.bodyAvailability,
        currentEligibility: seedResp.currentEligibility,
        responseContractVersion: seedResp.responseContractVersion,
        disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
        receiptId: seedResp.receiptId,
        scopeKind: 'v2',
        learningVoidId: p13.ids.voidId,
        blueprintRevisionId: p13.ids.blueprintRevisionId,
        objectiveId: p13.ids.targetObjectiveId,
        blueprintRecordRevision: blueprint.recordRevision,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest,
        depth: 'working',
        contextPins,
        assessmentOpportunityId: oppId,
        assessmentPins,
        scoringBinding,
        deliveryGrantId,
        baselineEpoch: 'stage-b-p1-3',
        flow: 'v2_canvas',
      })
      await ctx.db.patch(oppId, { deliveryGrantId, submissionId: oppSubmissionId })
      await ctx.db.patch(p13.ids.sessionId, { assessmentOpportunityId: oppId })
      await ctx.db.patch(p13.ids.contentId, { assessmentOpportunityId: oppId })
      return oppSubmissionId
    })

    const savedManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(BASE_NOW - 86_400_000).toISOString(),
        endsAt: new Date(BASE_NOW + 86_400_000).toISOString(),
        cohort: {
          ...savedManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])],
        },
        modelPolicies: [{
          model: 'openrouter/anthropic/claude-d12-scorer',
          inputUsdPerMillionTokens: 0.1,
          outputUsdPerMillionTokens: 0.1,
        }],
        productControls: {
          ...savedManifest.productControls,
          maxDispatchesPerHour: 4,
          maxDispatchesPerDay: 8,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...savedManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier]),
        },
      })

      // Phase D disabled while measurement responses/delivery/enrollment + frozen protocol + pilot manifest are ON:
      // prepareCanvasSession MUST reach the session.assessmentOpportunityId branch and fail closed with
      // reasonCode: 'unavailable' (NOT early-return prepared and NOT write a receipt),
      // and BOTH internal submission helpers MUST throw!
      const testProtocol: LearnMeasurementProtocol = {
        version: 'learn-v2.measurement-protocol.v1',
        epoch: 'epoch.stage-b.p1-3.v1',
        baselineSha: 'a'.repeat(40),
        cohortVersion: 'cohort.v1',
        schedulingPolicyVersion: 'sched.v1',
        enrollmentStartAt: BASE_NOW - 86_400_000,
        enrollmentEndAt: BASE_NOW + 86_400_000,
        flows: ['v2_canvas'],
        anchorKind: 'enrollment',
        coldWindowMs: 86_400_000,
        disambiguation: 'earlier',
        replacementReasons: ['novel_item_unavailable'],
        windows: [{ horizonDays: 7, dueMinute: 600, openDayOffset: 0, openMinute: 480, closeDayOffset: 2, closeMinute: 1200 }],
        scoringBinding: {
          kind: 'model',
          configurationId: 'stage-b-p1-3-scorer',
          configurationVersion: 'config.v1',
          configurationDigest: sha256LearnDigest('stage-b-p1-3-scorer'),
          requestedModel: 'openrouter/anthropic/claude-d12-scorer',
          routingMode: 'legacy_auto',
          endpoint: null,
          scorerVersion: 'learn-v2.mastery-scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'verdict.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: 'threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
      }
      setFlags({
        hasEpochs: false,
        approvedEpochs: [],
        phaseDAdmission: false,
        phaseDCanvasAdmission: false,
        responses: true,
        delivery: true,
        enrollment: true,
        protocol: testProtocol,
      })
      const prepBlocked = await p13.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
        studySessionId: p13.ids.sessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'd12-stage-b-p1-3-prepare-off',
      })
      expect(prepBlocked).toMatchObject({ kind: 'not_admitted', reasonCode: 'unavailable' })
      const prepReceiptsOff = await p13.t.run(async (ctx) => {
        const rows = await ctx.db.query('learnActivityCommandReceipts').take(20)
        return rows.filter(row => row.commandName === 'prepareCanvasSession')
      })
      expect(prepReceiptsOff).toHaveLength(0)

      await expect(p13.owner.query(internal.learnAdaptiveCanvas.getCanvasSubmissionAuthority, {
        threadId: p13Attach.threadId,
        activityId: p13Attach.activityId,
        submissionId,
      })).rejects.toThrow('Canvas submission is unavailable')

      await expect(p13.owner.mutation(internal.learnAdaptiveCanvas.recordCanvasSubmissionOutcome, {
        threadId: p13Attach.threadId,
        activityId: p13Attach.activityId,
        submissionId,
      })).rejects.toThrow('Canvas submission is unavailable')

      // Positive control: with Phase D + Canvas enabled on the exact same records,
      // prepareCanvasSession, getCanvasSubmissionAuthority, and recordCanvasSubmissionOutcome ALL pass
      // (proving the denials above were specifically enforced by the Phase D fail-closed guards!).
      setFlags({
        hasEpochs: true,
        approvedEpochs: [],
        phaseDAdmission: true,
        phaseDCanvasAdmission: true,
        responses: true,
        delivery: true,
        enrollment: true,
        protocol: testProtocol,
      })
      const prepAllowed = await p13.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
        studySessionId: p13.ids.sessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'd12-stage-b-p1-3-prepare-on',
      })
      expect(prepAllowed).toEqual({ kind: 'prepared', assessmentOpportunityId: expect.any(String), sessionContentId: p13.ids.contentId })

      const authAllowed = await p13.owner.query(internal.learnAdaptiveCanvas.getCanvasSubmissionAuthority, {
        threadId: p13Attach.threadId,
        activityId: p13Attach.activityId,
        submissionId,
      })
      expect(authAllowed).toEqual({ phase: 'scoring_pending', replayed: false })

      const outcomeAllowed = await p13.owner.mutation(internal.learnAdaptiveCanvas.recordCanvasSubmissionOutcome, {
        threadId: p13Attach.threadId,
        activityId: p13Attach.activityId,
        submissionId,
      })
      expect(outcomeAllowed).toBeNull()
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, savedManifest)
    }
  })

  test('Bug 4 & Bug 5 backend wiring: getSessionContent emits schema-valid teachingProjection with zero leaks when Phase D is active (and none when off), getToday emits sessionStatus only when active, and startStudySession + open + assistance + final bundle work end-to-end with zero manual pin patches', async () => {
    setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })
    const scorerDef = {
      configurationId: 'd12.bug45.scorer.v1',
      configurationVersion: 'd12.bug45.scorer.v1',
      kind: 'legacy_baseline' as const,
      requestedModel: 'openai/gpt-4o-mini',
      endpoint: null,
      identity: {
        mappingVersion: 'd12.identity.v1',
        canonicalModel: 'openai/gpt-4o-mini',
        family: 'gpt-4o',
        snapshotAssurance: 'documented_snapshot' as const,
        verifiedReturnedModels: ['openai/gpt-4o-mini'],
      },
    }
    const sealedScorer = await sealLearnScorerConfiguration(scorerDef)
    const scorerRegistry = await createLearnScorerRegistry({
      epoch: 'd12.bug45.epoch.v1',
      configurations: [{ definition: scorerDef, expectedDigest: sealedScorer.binding.configurationDigest }],
      legacyAllowlist: [scorerDef.configurationId],
      prospectiveConfigurationId: null,
    })
    const scorerSpy = vi.spyOn(measurementScorerInventory, 'getLearnMeasurementScorer').mockResolvedValue({
      registry: scorerRegistry,
      saved: sealedScorer,
    })
    try {
      const { t, owner, ids } = await seedSharedPhaseDGraph({
        sessionStatus: 'ready',
        objectiveAMastery: 'independent',
      })

    // Confirm seedSharedPhaseDGraph already has a learnAssessmentCatalogs row (proving Phase D v2 startStudySession does NOT trip legacy bindSessionApplication), and register the verified instructional Case B row for openIndependentApplication!
    await t.run(async (ctx) => {
      const catalogs = await ctx.db.query('learnAssessmentCatalogs').collect()
      expect(catalogs.length).toBe(1)
      await ctx.db.patch(ids.contentId, { providerModel: 'openai/gpt-4o-mini' })
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', ids.contentId))
        .take(16)
      const appBlock = blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
      const caseAlias = appBlock.caseAlias ?? 'case_app_bug45'
      if (!appBlock.caseAlias) {
        await ctx.db.patch(appBlock._id, { caseAlias })
      }
      const fpB = await normalizedInstructionalCaseFingerprints(appBlock.content!, appBlock.content!)
      const caseBId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: caseAlias,
        scenarioFingerprint: fpB.scenarioFingerprint,
        solutionFingerprint: fpB.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const existingCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const corpusDigest = await computeMeasurementCorpusDigest(
        catalogs[0]!,
        existingCases.map(row => row._id === caseBId ? { ...row, usageClass: 'instructional' as const } : row),
      )
      const harnessArtifactDigest = await measurementDigest({
        policy: MEASUREMENT_NOVELTY_VERSION,
        corpus: corpusDigest,
      })
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        subject: { kind: 'case', caseId: caseBId },
        subjectRevision: 1,
        subjectDigest: await measurementDigest(fpB),
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'instructional_holdout_checked',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest,
        comparedCatalogRevision: catalogs[0]!.catalogRevision,
        corpusDigest,
        coverageWatermark: catalogs[0]!.historyCoverageWatermark ?? 'wm:d12:v1',
        evidenceStatus: 'available',
        createdAt: BASE_NOW,
      })
      await ctx.db.patch(caseBId, { identityValidationId: validationId, usageClass: 'instructional' })
    })

    // 1. Active Phase D: getSessionContent emits schema-valid LearnTodayTeachingProjection matching getSessionCandidate with ZERO pre-commit leaks!
    const [todayContentReady, todayCandidateReady, todayOverviewReady] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
      owner.query(api.learnV2Today.getToday, {}),
    ])
    expect(todayContentReady && 'teachingProjection' in todayContentReady ? todayContentReady.teachingProjection : null).toBeTruthy()
    const parsedContentProj = learnTodayTeachingProjectionSchema.parse(
      todayContentReady && 'teachingProjection' in todayContentReady ? todayContentReady.teachingProjection : null,
    )
    const parsedCandidateProj = learnTodayTeachingProjectionSchema.parse(todayCandidateReady?.teachingProjection)
    expect(parsedContentProj).toEqual(parsedCandidateProj)
    expect(parsedContentProj.status).toBe('available')
    if (parsedContentProj.status !== 'available') throw new Error('Expected available')
    expect(parsedContentProj.surfaces.map(s => s.role)).toEqual(['retrieval_prompt'])
    const serialized = JSON.stringify(parsedContentProj)
    for (const canary of [
      CANARY_RETRIEVAL_GUIDE,
      CANARY_PREDICTION_GUIDE,
      CANARY_EXPLANATION_PROSE,
      CANARY_WORKED_T2,
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_TEACH_BACK_GUIDE,
    ]) {
      expect(serialized).not.toContain(canary)
    }
    expect(todayOverviewReady.status).toBe('ready')
    expect(todayOverviewReady.status === 'ready' && 'sessionStatus' in todayOverviewReady ? todayOverviewReady.sessionStatus : undefined).toBe('ready')

    // 2. startStudySession advances session revision (1 -> 2) AND open learnResponseSlots pins (1 -> 2) without manual patching or legacy bindSessionApplication failure!
    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'bug45-start-session-0001',
    })
    expect(started).toMatchObject({ status: 'in_progress' })

    const todayOverviewStarted = await owner.query(api.learnV2Today.getToday, {})
    expect(todayOverviewStarted.status === 'ready' && 'sessionStatus' in todayOverviewStarted ? todayOverviewStarted.sessionStatus : undefined).toBe('in_progress')

    // Complete all pre-application formative stages with ZERO manual DB patching (each slot uses expectedRevision = 1)!
    for (const [stage, slotId, text] of [
      ['retrieval', ids.slotIds.retrieval, 'Inertia preserves velocity when net external force is zero.'],
      ['prediction', ids.slotIds.prediction, 'Total momentum stays constant because internal impulses cancel.'],
      ['practice', ids.slotIds.practice, 'Divide combined momentum by combined mass to get final velocity.'],
    ] as const) {
      const accepted = await owner.mutation(api.learnV2Responses.acceptResponse, {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `bug45-${stage}-accept-0001`,
        response: {
          target: { responseSlotId: slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text },
        },
      })
      expect(accepted).toMatchObject({ kind: 'accepted', revision: 2 })
      const granted = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: `bug45-${stage}-grant-00001`,
        responseSlotId: slotId,
        expectedSlotRevision: 2,
        flow: 'today',
      })
      expect(granted.status).toBe('granted')
    }

    // getSessionContent reactively reflects released formative guides while STILL withholding independent_application_prompt,
    // AND omits saved learner response bodies (includeSavedResponse: false, matching getSessionCandidate)!
    const [todayContentAtThreshold, todayCandidateAtThreshold] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
    ])
    const parsedAtThreshold = learnTodayTeachingProjectionSchema.parse(
      todayContentAtThreshold && 'teachingProjection' in todayContentAtThreshold ? todayContentAtThreshold.teachingProjection : null,
    )
    const parsedCandidateAtThreshold = learnTodayTeachingProjectionSchema.parse(todayCandidateAtThreshold?.teachingProjection)
    expect(parsedAtThreshold).toEqual(parsedCandidateAtThreshold)
    expect(parsedAtThreshold.status).toBe('available')
    if (parsedAtThreshold.status !== 'available') throw new Error('Expected available')
    expect(parsedAtThreshold.surfaces.map(s => s.role)).toContain('practice_guide')
    expect(parsedAtThreshold.surfaces.map(s => s.role)).not.toContain('independent_application_prompt')
    const serializedThresholdContent = JSON.stringify(todayContentAtThreshold)
    expect(serializedThresholdContent).not.toContain('Inertia preserves velocity when net external force is zero.')
    expect(serializedThresholdContent).not.toContain('Total momentum stays constant because internal impulses cancel.')
    expect(serializedThresholdContent).not.toContain('Divide combined momentum by combined mass to get final velocity.')

    // Pre-open getIndependentApplicationPrompt strictly withholds prompt!
    expect(await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'withheld' })

    // Open with canonical `case:${contentId}:1` (Bug 1a), fetch prompt via getIndependentApplicationPrompt (Bug 1b), request help via deliverOpportunityAssistance (Bug 3b), seal atomic final bundle (teachBack + application), and grant teach_back_guide — ALL with ZERO manual DB patching!
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'bug45-open-canonical-001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      teachingEpisodeId: `episode:${ids.sessionId}:1`,
      candidateCaseRef: `case:${ids.contentId}:1`,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const grantedPrompt = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    })
    expect(grantedPrompt.status).toBe('available')
    if (grantedPrompt.status !== 'available') throw new Error('Expected available prompt')
    expect(grantedPrompt.prompt).toContain(CANARY_APPLICATION_PROMPT)
    expect(grantedPrompt.assistanceState).toBe('unassisted')

    // While unassisted case is open, getSessionContent withholds worked_example_body with reasonCode: test_open
    const duringOpen = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const parsedDuringOpen = learnTodayTeachingProjectionSchema.parse(
      duringOpen && 'teachingProjection' in duringOpen ? duringOpen.teachingProjection : null,
    )
    expect(parsedDuringOpen.status === 'available'
      && parsedDuringOpen.withheldSurfaces.some(s => s.role === 'worked_example_body' && s.reasonCode === 'test_open')).toBe(true)

    // Request help via deliverOpportunityAssistance (sessionRevision 3 -> 4, oppRevision 1 -> 2, teach_back slot pin 3 -> 4)
    const helped = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'bug45-help-worked-00001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 3,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'worked_example',
      flow: 'today',
    })
    expect(helped.status).toBe('delivered')

    // After assistance, getSessionContent re-releases worked_example_body AND getIndependentApplicationPrompt reports assistanceState: 'assisted' (Stage B P2-5)!
    const [afterHelp, promptAfterHelp] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
        studySessionId: ids.sessionId,
        assessmentOpportunityId: opened.assessmentOpportunityId,
        flow: 'today',
      }),
    ])
    const parsedAfterHelp = learnTodayTeachingProjectionSchema.parse(
      afterHelp && 'teachingProjection' in afterHelp ? afterHelp.teachingProjection : null,
    )
    expect(parsedAfterHelp.status === 'available'
      && parsedAfterHelp.surfaces.some(s => s.role === 'worked_example_body')).toBe(true)
    expect(promptAfterHelp).toMatchObject({ status: 'available', assistanceState: 'assisted' })

    // Atomic final bundle (teachBack slot revision 1 + application opportunity revision 2) seals cleanly!
    const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'bug45-final-bundle-0001',
        teachBack: {
          target: { responseSlotId: ids.slotIds.teach_back },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Total momentum is conserved across collisions with zero net external force.' },
        },
        application: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: 2,
          payload: { kind: 'text', text: 'Combined velocity is total momentum divided by total mass.' },
          confidence: 4,
        },
      },
    })
    expect(sealed).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })

    const tbGranted = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'bug45-tb-grant-00000001',
      responseSlotId: ids.slotIds.teach_back,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(tbGranted.status).toBe('granted')

    // Stage B P0-1: Completed Phase D v2 session still projects post-seal teach_back_guide via getSessionContent matching getSessionCandidate!
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.sessionId, { status: 'completed' })
    })
    const [completedContent, completedCandidate] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }),
    ])
    const parsedCompletedContent = learnTodayTeachingProjectionSchema.parse(
      completedContent && 'teachingProjection' in completedContent ? completedContent.teachingProjection : null,
    )
    const parsedCompletedCandidate = learnTodayTeachingProjectionSchema.parse(completedCandidate?.teachingProjection)
    expect(parsedCompletedContent).toEqual(parsedCompletedCandidate)
    expect(parsedCompletedContent.status === 'available'
      && parsedCompletedContent.stageState.applicationSealed === true
      && parsedCompletedContent.surfaces.some(s => s.role === 'teach_back_guide')).toBe(true)

    // Stage B P0-1 (post-seal revocation): archiving the void on a completed Phase D session immediately returns null!
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.voidId, { status: 'archived' })
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.voidId, { status: 'active' })
    })

    // Stage B P0-1 (legacy v1 completed parity): a completed non-v2 session returns null even when Phase D runtime is active!
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.contentId, { contentVersion: undefined })
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.contentId, { contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION })
    })

    // Stage B P1-2: When Phase D projection validation fails (baseline_locked, mismatched teachingExecutionRef, or tampered T1 attribution),
    // getSessionContent MUST fail closed (return null) instead of silently omitting teachingProjection!
    const snapshotBeforeFailClosed = await t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      const content = await ctx.db.get(ids.contentId)
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', ids.contentId))
        .take(16)
      const explBlock = blocks.find(b => b.surfaceRole === 'explanation_body')!
      return {
        userId: user!._id,
        membership: user!.learnTeachingMembership,
        contentRef: content!.teachingExecutionRef,
        explBlockId: explBlock._id,
        explTier: explBlock.provenanceTier,
        explBindingJson: explBlock.bindingManifestJson,
      }
    })
    // (a) baseline_locked account -> null
    await t.run(async (ctx) => {
      await ctx.db.patch(snapshotBeforeFailClosed.userId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'baseline',
          epochId: snapshotBeforeFailClosed.membership?.epochId ?? 'd12.baseline.epoch.v1',
          digest: snapshotBeforeFailClosed.membership?.digest ?? 'sha256:baseline_digest_0001',
          boundAt: BASE_NOW - 10_000,
        },
      })
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(snapshotBeforeFailClosed.userId, { learnTeachingMembership: snapshotBeforeFailClosed.membership })
    })
    // (b) mismatched teachingExecutionRef between session and content -> null
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.contentId, {
        teachingExecutionRef: {
          version: 'learn-v2.teaching-execution.v1',
          kind: 'treatment',
          epochId: 'd12.mismatch.epoch',
          digest: 'sha256:mismatch_ref_0001',
        },
      })
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.contentId, { teachingExecutionRef: snapshotBeforeFailClosed.contentRef })
    })
    // (c) tampered T1 attribution on a released surface block -> null
    await t.run(async (ctx) => {
      await ctx.db.patch(snapshotBeforeFailClosed.explBlockId, {
        provenanceTier: 'T1_fetched_attributed',
        bindingManifestJson: '{"tampered":true}',
      })
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(snapshotBeforeFailClosed.explBlockId, {
        provenanceTier: snapshotBeforeFailClosed.explTier,
        bindingManifestJson: snapshotBeforeFailClosed.explBindingJson,
      })
    })

    // 3. Default-off parity: when Phase D controls are off, completed session returns null (0 extra reads),
    //    and in_progress getSessionContent omits teachingProjection while getToday omits sessionStatus!
    setFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.sessionId, { status: 'in_progress' })
    })
    const [offContent, offToday] = await Promise.all([
      owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }),
      owner.query(api.learnV2Today.getToday, {}),
    ])
    expect(offContent && 'teachingProjection' in offContent ? offContent.teachingProjection : undefined).toBeUndefined()
    expect(offToday.status === 'ready' && 'sessionStatus' in offToday ? offToday.sessionStatus : undefined).toBeUndefined()
    }
    finally {
      scorerSpy.mockRestore()
    }
  })

  test('Full Canvas Phase D lifecycle through getCanvas: openIndependentApplication, deliverOpportunityAssistance, acceptMasterySubmission, scoreMasterySubmission (pass & fail), teach_back_guide, post-seal revocations, and default-off zero-extra-read parity', async () => {
    const savedManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const scorerDef = {
      configurationId: 'd15.canvas.lifecycle.scorer.v1',
      configurationVersion: 'd15.canvas.lifecycle.scorer.v1',
      kind: 'legacy_baseline' as const,
      requestedModel: 'openai/gpt-4o-mini',
      endpoint: null,
      identity: {
        mappingVersion: 'd15.canvas.identity.v1',
        canonicalModel: 'openai/gpt-4o-mini',
        family: 'gpt-4o',
        snapshotAssurance: 'documented_snapshot' as const,
        verifiedReturnedModels: ['openai/gpt-4o-mini'],
      },
    }
    const sealedScorer = await sealLearnScorerConfiguration(scorerDef)
    const scorerRegistry = await createLearnScorerRegistry({
      epoch: 'd15.canvas.epoch.v1',
      configurations: [{ definition: scorerDef, expectedDigest: sealedScorer.binding.configurationDigest }],
      legacyAllowlist: [scorerDef.configurationId],
      prospectiveConfigurationId: null,
    })
    const scorerSpy = vi.spyOn(measurementScorerInventory, 'getLearnMeasurementScorer').mockResolvedValue({
      registry: scorerRegistry,
      saved: sealedScorer,
    })
    const runCanvasPhaseDLifecycle = async (options: {
      awarded: boolean
      tag: string
      useAssistance: boolean
      richMultiLinePrompt?: boolean
    }) => {
      setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: false })
      const seeded = await seedSharedPhaseDGraph({
        sessionStatus: 'ready',
        objectiveAMastery: 'independent',
      })
      const { t, owner, ids } = seeded

      await t.run(async (ctx) => {
        await ctx.db.patch(ids.contentId, { providerModel: 'openai/gpt-4o-mini' })
        const blocks = await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', ids.contentId))
          .take(16)
        const appBlock = blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
        let appContent = appBlock.content!
        if (options.richMultiLinePrompt) {
          const richAppBody = makeMarkdownBody(
            [
              `Independent application (${CANARY_APPLICATION_PROMPT}): analyze two coupled lab carts moving along a frictionless horizontal track with no net external horizontal impulse.`,
              '',
              'Paragraph two explains the complete boundary conditions, initial velocities, mass ratios, and conservation invariants across multiple lines so the prompt exceeds one thousand characters and includes structured markdown formatting.',
              '',
              '```ts',
              'function combineMomentum<T extends number>(m1: T, v1: T, m2: T, v2: T): number {',
              '  return (m1 * v1 + m2 * v2) / (m1 + m2)',
              '}',
              '```',
              '',
              `Extended scenario details: ${'Explain every step of isolating the closed system, verifying zero net external impulse over the contact interval, summing initial vector momenta, and dividing by combined mass to determine post-collision velocity. '.repeat(4)}`,
            ].join('\n'),
            [8],
          )
          appContent = canonicalLearnRichContentText(richAppBody)
          expect(appContent.length).toBeGreaterThan(1000)
          expect(appContent).toContain('\n\n')
          expect(appContent).toContain('<T extends number>')
          const appDigest = sha256LearnDigest(appContent)
          const updatedCaseAlias = issueServerLearnV2CaseAlias('independent_application_prompt', appDigest)!
          await ctx.db.patch(appBlock._id, {
            content: appContent,
            richBodyJson: JSON.stringify(richAppBody),
            canonicalTextDigest: appDigest,
            caseAlias: updatedCaseAlias,
          })
          appBlock.caseAlias = updatedCaseAlias
        }
        const caseAlias = appBlock.caseAlias ?? issueServerLearnV2CaseAlias('independent_application_prompt', sha256LearnDigest(appContent))!
        if (!appBlock.caseAlias) {
          await ctx.db.patch(appBlock._id, { caseAlias })
        }
        const catalogs = await ctx.db.query('learnAssessmentCatalogs').collect()
        const fpB = await normalizedInstructionalCaseFingerprints(appContent, appContent)
        const caseBId = await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: BASE_NOW,
          caseKey: caseAlias,
          scenarioFingerprint: fpB.scenarioFingerprint,
          solutionFingerprint: fpB.solutionFingerprint,
          identityPolicyVersion: 'learn-v2.case-identity.v1',
          usageClass: 'unknown',
        })
        const existingCases = await ctx.db.query('learnAssessmentCases')
          .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
          .take(64)
        const corpusDigest = await computeMeasurementCorpusDigest(
          catalogs[0]!,
          existingCases.map(row => row._id === caseBId ? { ...row, usageClass: 'instructional' as const } : row),
        )
        const harnessArtifactDigest = await measurementDigest({
          policy: MEASUREMENT_NOVELTY_VERSION,
          corpus: corpusDigest,
        })
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId,
          objectiveId: ids.targetObjectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
          depth: 'working',
          subject: { kind: 'case', caseId: caseBId },
          subjectRevision: 1,
          subjectDigest: await measurementDigest(fpB),
          check: 'same_case_novelty',
          decision: 'pass',
          reasonCode: 'instructional_holdout_checked',
          validatorVersion: measurementItemAdapters.version,
          validatorModel: null,
          promptVersion: MEASUREMENT_PUBLICATION_VERSION,
          harnessArtifactDigest,
          comparedCatalogRevision: catalogs[0]!.catalogRevision,
          corpusDigest,
          coverageWatermark: catalogs[0]!.historyCoverageWatermark ?? 'wm:d15:v1',
          evidenceStatus: 'available',
          createdAt: BASE_NOW,
        })
        await ctx.db.patch(caseBId, { identityValidationId: validationId, usageClass: 'instructional' })
      })

      // 1. Attach Canvas on ready session -> getCanvas returns ready with schema-valid teachingProjection and zero leaks.
      const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: ids.sessionId,
        expectedSessionRevision: 1,
        idempotencyKey: `d15-canvas-attach-${options.tag}-0001`,
      })
      expect(attached.kind).toBe('attached')
      if (attached.kind !== 'attached') throw new Error('Expected Canvas attach')

      const canvasReady = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
      expect(canvasReady?.status).toBe('ready')
      expect(canvasReady?.responsePrompt).toBeNull()
      const parsedReady = learnCanvasTeachingProjectionSchema.parse(canvasReady?.teachingProjection)
      expect(parsedReady.status).toBe('available')
      expect(JSON.stringify(canvasReady)).not.toContain(CANARY_APPLICATION_PROMPT)

      // 2. Start session + complete pre-application formative stages on Canvas.
      setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true, delivery: true, scoring: true })
      const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: ids.sessionId,
        expectedSessionRevision: 1,
        expectedContentRevision: 1,
        idempotencyKey: `d15-canvas-start-${options.tag}-0001`,
      })
      expect(started).toMatchObject({ status: 'in_progress' })

      for (const [stage, slotId, text] of [
        ['retrieval', ids.slotIds.retrieval, 'Impulse transfers momentum across a contact interval.'],
        ['prediction', ids.slotIds.prediction, 'Total momentum stays constant without external net force.'],
        ['practice', ids.slotIds.practice, 'Divide total momentum by total mass to solve coupled speed.'],
      ] as const) {
        const accepted = await owner.mutation(api.learnV2Responses.acceptResponse, {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          idempotencyKey: `d15-canvas-${options.tag}-${stage}-accept-0001`,
          response: {
            target: { responseSlotId: slotId },
            expectedRevision: 1,
            payload: { kind: 'text', text },
          },
        })
        expect(accepted).toMatchObject({ kind: 'accepted', revision: 2 })
        const granted = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
          version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
          idempotencyKey: `d15-canvas-${options.tag}-${stage}-grant-0001`,
          responseSlotId: slotId,
          expectedSlotRevision: 2,
          flow: 'canvas',
        })
        expect(granted.status).toBe('granted')
      }

      // 3. Open independent application on Canvas -> getCanvas returns non-null with teachingProjection,
      //    test_open withholding intact, and independent_application_prompt NEVER leaked in getCanvas!
      const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
        version: LEARN_V2_OPEN_APPLICATION_VERSION,
        idempotencyKey: `d15-canvas-open-${options.tag}-0001`,
        studySessionId: ids.sessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        teachingEpisodeId: `episode:${ids.sessionId}:1`,
        candidateCaseRef: `case:${ids.contentId}:1`,
        flow: 'canvas',
      })
      expect(opened.status).toBe('opened')
      if (opened.status !== 'opened') throw new Error('Expected opened Canvas application')

      const [canvasOpened, grantedPrompt] = await Promise.all([
        owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }),
        owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
          studySessionId: ids.sessionId,
          assessmentOpportunityId: opened.assessmentOpportunityId,
          flow: 'canvas',
        }),
      ])
      expect(canvasOpened).not.toBeNull()
      expect(canvasOpened?.status).toBe('started')
      expect(canvasOpened?.responsePrompt).toBeNull()
      expect(canvasOpened?.activity.primitive).toBeNull()
      expect(canvasOpened?.savedResponse).toBeNull()
      expect(canvasOpened?.assessment?.assessmentOpportunityId).toBe(opened.assessmentOpportunityId)
      expect(canvasOpened?.assessment?.phase).toBe('test_open')
      expect(canvasOpened?.assessment?.assessmentPurpose).toBeUndefined()
      const parsedOpened = learnCanvasTeachingProjectionSchema.parse(canvasOpened?.teachingProjection)
      expect(parsedOpened.status).toBe('available')
      if (parsedOpened.status !== 'available') throw new Error('Expected available opened Canvas projection')
      expect(parsedOpened.surfaces.map(s => s.role)).toEqual(['teach_back_prompt'])
      expect(parsedOpened.withheldSurfaces.some(w => w.role === 'worked_example_body' && w.reasonCode === 'test_open')).toBe(true)
      expect(parsedOpened.withheldSurfaces.some(w => w.role === 'explanation_body' && w.reasonCode === 'test_open')).toBe(true)
      expect(parsedOpened.withheldSurfaces.some(w => w.role === 'practice_guide' && w.reasonCode === 'test_open')).toBe(true)
      expect(parsedOpened.withheldSurfaces.some(w => w.role === 'independent_application_prompt')).toBe(true)
      const openedSerialized = JSON.stringify(canvasOpened)
      for (const canary of [
        CANARY_APPLICATION_PROMPT,
        CANARY_WORKED_T2,
        CANARY_EXPLANATION_PROSE,
        CANARY_PRACTICE_GUIDE,
        CANARY_TEACH_BACK_GUIDE,
      ]) {
        expect(openedSerialized).not.toContain(canary)
      }
      expect(grantedPrompt).toMatchObject({ status: 'available', assistanceState: 'unassisted' })
      if (grantedPrompt.status === 'available') {
        expect(grantedPrompt.prompt).toContain(CANARY_APPLICATION_PROMPT)
      }

      // 4. Optional assistance -> deliverOpportunityAssistance re-releases worked_example_body through getCanvas while still NOT leaking independent_application_prompt!
      let expectedAppRevision = 1
      if (options.useAssistance) {
        const helped = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          idempotencyKey: `d15-canvas-help-${options.tag}-0001`,
          studySessionId: ids.sessionId,
          expectedSessionRevision: 3,
          assessmentOpportunityId: opened.assessmentOpportunityId,
          supportKind: 'worked_example',
          flow: 'canvas',
        })
        expect(helped.status).toBe('delivered')
        expectedAppRevision = 2

        const canvasAssisted = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
        expect(canvasAssisted).not.toBeNull()
        expect(canvasAssisted?.status).toBe('started')
        expect(canvasAssisted?.session.revision).toBe(4)
        expect(canvasAssisted?.responsePrompt).toBeNull()
        expect(canvasAssisted?.activity.primitive).toBeNull()
        const parsedAssisted = learnCanvasTeachingProjectionSchema.parse(canvasAssisted?.teachingProjection)
        expect(parsedAssisted.status).toBe('available')
        if (parsedAssisted.status !== 'available') throw new Error('Expected available assisted Canvas projection')
        expect(parsedAssisted.surfaces.some(s => s.role === 'worked_example_body')).toBe(true)
        expect(JSON.stringify(parsedAssisted)).toContain(CANARY_WORKED_T2)
        expect(JSON.stringify(canvasAssisted)).not.toContain(CANARY_APPLICATION_PROMPT)
        expect(JSON.stringify(canvasAssisted)).not.toContain(CANARY_TEACH_BACK_GUIDE)
      }

      // 5. Seal atomic final bundle (teachBack + application) -> getCanvas reflects submitted_sealed!
      const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          idempotencyKey: `d15-canvas-seal-${options.tag}-0001`,
          teachBack: {
            target: { responseSlotId: ids.slotIds.teach_back },
            expectedRevision: 1,
            payload: { kind: 'text', text: 'Zero net external impulse keeps total momentum invariant.' },
          },
          application: {
            target: { assessmentOpportunityId: opened.assessmentOpportunityId },
            expectedRevision: expectedAppRevision,
            payload: { kind: 'text', text: 'Divide combined initial momentum by combined mass to compute final velocity.' },
            confidence: 4,
          },
        },
      })
      expect(sealed).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })
      if (sealed.kind !== 'accepted') throw new Error('Expected accepted Canvas final bundle')

      const canvasSubmitted = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
      expect(canvasSubmitted).not.toBeNull()
      expect(canvasSubmitted?.status).toBe('submitted')
      expect(canvasSubmitted?.assessment?.phase).toBe('submitted_sealed')
      expect(canvasSubmitted?.responsePrompt).toBeNull()
      expect(canvasSubmitted?.activity.primitive).toBeNull()
      const parsedSubmitted = learnCanvasTeachingProjectionSchema.parse(canvasSubmitted?.teachingProjection)
      expect(parsedSubmitted.status).toBe('available')
      if (parsedSubmitted.status !== 'available') throw new Error('Expected available submitted Canvas projection')
      expect(parsedSubmitted.stageState.applicationSealed).toBe(true)
      expect(parsedSubmitted.stageState.applicationSubmissionId).toBe(sealed.submissionId)
      expect(JSON.stringify(canvasSubmitted)).not.toContain(CANARY_APPLICATION_PROMPT)

      // 5b. Verify retryable_failure sealed phase and premature-completed rejection before scoring.
      if (options.tag === 'pass') {
        const preScoreState = await t.run(async (ctx) => {
          const [sessionRow, oppRow] = await Promise.all([
            ctx.db.get(ids.sessionId),
            ctx.db.get(opened.assessmentOpportunityId),
          ])
          return { sessionRow, oppRow }
        })
        const acceptedSessionRev = preScoreState.sessionRow!.revision

        // P1-1: Valid sealed retryable_failure returns status 'submitted' with post-seal teachingProjection intact.
        await t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, { phase: 'retryable_failure' }))
        const canvasRetryable = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
        expect(canvasRetryable).not.toBeNull()
        expect(canvasRetryable?.status).toBe('submitted')
        expect(canvasRetryable?.assessment?.phase).toBe('retryable_failure')
        expect(canvasRetryable?.responsePrompt).toBeNull()
        expect(canvasRetryable?.activity.primitive).toBeNull()
        const parsedRetryable = learnCanvasTeachingProjectionSchema.parse(canvasRetryable?.teachingProjection)
        expect(parsedRetryable.status).toBe('available')
        if (parsedRetryable.status !== 'available') throw new Error('Expected available retryable_failure Canvas projection')
        expect(parsedRetryable.stageState.applicationSealed).toBe(true)
        expect(parsedRetryable.stageState.applicationSubmissionId).toBe(sealed.submissionId)
        expect(JSON.stringify(canvasRetryable)).not.toContain(CANARY_APPLICATION_PROMPT)

        // P1-2: Premature completed session in non-scored sealed phases MUST fail closed.
        await t.run(ctx => ctx.db.patch(ids.sessionId, { status: 'completed', revision: acceptedSessionRev + 1 }))
        const prematureRetryable = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
        expect(prematureRetryable?.status).toBe('blocked')
        expect(prematureRetryable?.phaseDTeaching).toBeUndefined()
        expect(prematureRetryable?.teachingProjection).toBeUndefined()

        await t.run(ctx => ctx.db.patch(opened.assessmentOpportunityId, { phase: 'submitted_sealed' }))
        const prematureSealed = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
        expect(prematureSealed?.status).toBe('blocked')
        expect(prematureSealed?.phaseDTeaching).toBeUndefined()
        expect(prematureSealed?.teachingProjection).toBeUndefined()

        await t.run(ctx => ctx.db.patch(ids.sessionId, { status: 'completed', revision: acceptedSessionRev }))
        const prematureSealedSameRev = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
        expect(prematureSealedSameRev?.status).toBe('blocked')
        expect(prematureSealedSameRev?.phaseDTeaching).toBeUndefined()
        expect(prematureSealedSameRev?.teachingProjection).toBeUndefined()

        // Restore valid submitted_sealed in_progress state before scoring.
        await t.run(async (ctx) => {
          await ctx.db.patch(ids.sessionId, { status: 'in_progress', revision: acceptedSessionRev })
          await ctx.db.patch(opened.assessmentOpportunityId, { phase: preScoreState.oppRow!.phase })
        })
      }

      // 6. Score sealed submission via real scoreMasterySubmission action -> transitions opportunity to scored_pass/scored_fail and session to completed (session.revision + 1)!
      flags.generateCompletionMock.mockResolvedValueOnce({
        id: `gen-d15-canvas-${options.tag}`,
        model: 'openai/gpt-4o-mini',
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              criterionResults: [
                { key: 'accuracy', awarded: options.awarded },
                { key: 'application', awarded: options.awarded },
              ],
              misconceptionTags: [],
            }),
          },
          finish_reason: 'stop',
        }],
        scoringProvenance: {
          requestedModel: 'openai/gpt-4o-mini',
          selectedModel: 'openai/gpt-4o-mini',
          servingProvider: 'openai',
          upstreamRequestId: `req-d15-canvas-${options.tag}`,
          endpoint: null,
          revision: null,
          fingerprint: `fp-d15-canvas-${options.tag}`,
          finishReason: 'stop',
          refused: false,
          errored: false,
          metadataValid: true,
          attemptCount: 1,
          attempts: [{ model: 'openai/gpt-4o-mini', provider: 'openai', status: 200 }],
          pipelineTypes: [],
          strategy: 'direct',
        },
      } as unknown as GenerateResponse)

      const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: LEARN_V2_PUBLIC_API_VERSION,
        submissionId: sealed.submissionId,
        idempotencyKey: `d15-canvas-score-${options.tag}-0001`,
      })
      expect(scored.status).toBe('scored')
      if (scored.status !== 'scored') throw new Error(`Expected scored result, got ${JSON.stringify(scored)}`)

      // Verify real DB state: session is completed with revision incremented past opportunity acceptance pin!
      const completedState = await t.run(async (ctx) => {
        const [sessionRow, oppRow, contentRow] = await Promise.all([
          ctx.db.get(ids.sessionId),
          ctx.db.get(opened.assessmentOpportunityId),
          ctx.db.get(ids.contentId),
        ])
        return { sessionRow, oppRow, contentRow }
      })
      expect(completedState.sessionRow?.status).toBe('completed')
      expect(completedState.sessionRow?.canvasColdCheckId).toBeUndefined()
      expect(completedState.contentRow?.assessmentOpportunityId).toBeUndefined()
      expect(completedState.oppRow?.phase).toBe(options.awarded ? 'scored_pass' : 'scored_fail')
      expect(completedState.oppRow?.contextPins.kind === 'session'
        && completedState.sessionRow?.revision === completedState.oppRow.contextPins.sessionRevision + 1).toBe(true)

      // 7. Deliver post-seal teach_back feedback on Canvas -> getCanvas on completed session returns non-null with post-seal teachingProjection & teach_back_guide!
      const tbGranted = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: `d15-canvas-tb-grant-${options.tag}-0001`,
        responseSlotId: ids.slotIds.teach_back,
        expectedSlotRevision: 2,
        flow: 'canvas',
      })
      expect(tbGranted.status).toBe('granted')

      const canvasCompleted = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
      expect(canvasCompleted).not.toBeNull()
      expect(canvasCompleted?.status).toBe('feedback')
      expect(canvasCompleted?.assessment?.phase).toBe(options.awarded ? 'scored_pass' : 'scored_fail')
      expect(canvasCompleted?.responsePrompt).toBeNull()
      expect(canvasCompleted?.activity.primitive).toBeNull()
      expect(canvasCompleted?.phaseDTeaching).toBeDefined()
      const parsedCompleted = learnCanvasTeachingProjectionSchema.parse(canvasCompleted?.teachingProjection)
      expect(parsedCompleted.status).toBe('available')
      if (parsedCompleted.status !== 'available') throw new Error('Expected available completed Canvas projection')
      expect(parsedCompleted.stageState.applicationSealed).toBe(true)
      expect(parsedCompleted.stageState.applicationSubmissionId).toBe(sealed.submissionId)
      expect(parsedCompleted.surfaces.some(s => s.role === 'teach_back_guide')).toBe(true)
      expect(JSON.stringify(parsedCompleted)).toContain(CANARY_TEACH_BACK_GUIDE)
      expect(JSON.stringify(canvasCompleted)).not.toContain(CANARY_APPLICATION_PROMPT)

      const teachBackSlot = await t.run(ctx => ctx.db.get(ids.slotIds.teach_back))
      return {
        t,
        owner,
        ids,
        threadId: attached.threadId,
        opportunityId: opened.assessmentOpportunityId,
        submissionId: sealed.submissionId,
        attemptId: completedState.oppRow!.authoritativeAttemptId!,
        teachBackSubmissionId: teachBackSlot!.submissionId!,
      }
    }

    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      vi.stubEnv('OPENROUTER_API_KEY', 'synthetic-unused')
      vi.stubEnv('CF_ACCOUNT_ID', 'synthetic-unused')
      vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'synthetic-unused')
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(BASE_NOW - 86_400_000).toISOString(),
        endsAt: new Date(BASE_NOW + 86_400_000).toISOString(),
        cohort: {
          ...savedManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])],
        },
        modelPolicies: [{
          model: 'openai/gpt-4o-mini',
          inputUsdPerMillionTokens: 0.1,
          outputUsdPerMillionTokens: 0.1,
        }],
        productControls: {
          ...savedManifest.productControls,
          maxDispatchesPerHour: 8,
          maxDispatchesPerDay: 16,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...savedManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier]),
        },
      })

      // A. Full scored_pass lifecycle (with assistance)
      const passRun = await runCanvasPhaseDLifecycle({ awarded: true, tag: 'pass', useAssistance: true })

      // B. Full scored_fail lifecycle (unassisted) with multi-line (>1,000-char, \n\n, code-fenced <T>) rich Phase D application prompt (Stage B P1-1)
      const failRun = await runCanvasPhaseDLifecycle({ awarded: false, tag: 'fail', useAssistance: false, richMultiLinePrompt: true })

      // C. Post-seal revocations on the completed Canvas Phase D session MUST ALL fail closed!
      // C1. Archived void -> blocked, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.voidId, { status: 'archived' }))
      const archivedCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(archivedCanvas?.status).toBe('blocked')
      expect(archivedCanvas?.phaseDTeaching).toBeUndefined()
      expect(archivedCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.voidId, { status: 'active' }))

      // C2. Failed void -> blocked, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.voidId, { status: 'failed' }))
      const failedVoidCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(failedVoidCanvas?.status).toBe('blocked')
      expect(failedVoidCanvas?.phaseDTeaching).toBeUndefined()
      expect(failedVoidCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.voidId, { status: 'active' }))

      // C3. Revoked backing source (effectiveStatus unavailable) -> blocked, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'unavailable' }))
      const revokedSourceCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(revokedSourceCanvas?.status).toBe('blocked')
      expect(revokedSourceCanvas?.phaseDTeaching).toBeUndefined()
      expect(revokedSourceCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'user_accepted' }))

      // C4. Deleted folder (on failRun) -> blocked, no phaseDTeaching, no teachingProjection
      await failRun.t.run(ctx => ctx.db.delete(failRun.ids.folderId))
      const deletedFolderCanvas = await failRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: failRun.threadId })
      expect(deletedFolderCanvas?.status).toBe('blocked')
      expect(deletedFolderCanvas?.phaseDTeaching).toBeUndefined()
      expect(deletedFolderCanvas?.teachingProjection).toBeUndefined()

      // C5. Mismatched startedSessionContentRevision -> blocked, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.sessionId, { startedSessionContentRevision: 99 }))
      const mismatchRevCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(mismatchRevCanvas?.status).toBe('blocked')
      expect(mismatchRevCanvas?.phaseDTeaching).toBeUndefined()
      expect(mismatchRevCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.sessionId, { startedSessionContentRevision: 1 }))

      // C6. Paused thread -> paused, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.threadId, { lifecycle: 'paused' }))
      const pausedCompletedCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(pausedCompletedCanvas?.status).toBe('paused')
      expect(pausedCompletedCanvas?.phaseDTeaching).toBeUndefined()
      expect(pausedCompletedCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.threadId, { lifecycle: 'ready' }))

      // C7. Invalidated opportunity -> blocked, no phaseDTeaching, no teachingProjection
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { evidenceStatus: 'evidence_unavailable' }))
      const invalidatedOppCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(invalidatedOppCanvas?.status).toBe('blocked')
      expect(invalidatedOppCanvas?.phaseDTeaching).toBeUndefined()
      expect(invalidatedOppCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { evidenceStatus: 'available' }))

      // C8. Baseline learner account hitting prospective Phase D Canvas session -> returns null!
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.userId, {
          learnTeachingMembership: {
            version: LEARN_TEACHING_MEMBERSHIP_VERSION,
            arm: 'baseline',
            epochId: 'd15.baseline.epoch.v1',
            digest: sha256LearnDigest('d15-baseline'),
            boundAt: BASE_NOW - 10_000,
          },
        })
      })
      expect(await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })).toBeNull()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.userId, { learnTeachingMembership: undefined }))

      // C9. P1-2: authoritativeAttemptId MUST be rejected in test_open and non-scored sealed phases.
      const passSnapshot = await passRun.t.run(async (ctx) => {
        const [sessionRow, oppRow, subRow, attemptRow] = await Promise.all([
          ctx.db.get(passRun.ids.sessionId),
          ctx.db.get(passRun.opportunityId),
          ctx.db.get(passRun.submissionId),
          ctx.db.get(passRun.attemptId),
        ])
        return { sessionRow: sessionRow!, oppRow: oppRow!, subRow: subRow!, attemptRow: attemptRow! }
      })
      if (passSnapshot.subRow.scopeKind !== 'v2' || !('assessmentOpportunityId' in passSnapshot.subRow) || passSnapshot.subRow.contextPins.kind !== 'session') {
        throw new Error('Expected v2 session submission on passRun')
      }
      const passSubPins = passSnapshot.subRow.contextPins
      const passSubBlueprintRecordRevision = passSnapshot.subRow.blueprintRecordRevision
      const passAcceptedSessionRevision = passSubPins.sessionRevision
      // Control check: test_open without authoritativeAttemptId returns 'started', then with authoritativeAttemptId fails closed.
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, {
          status: 'in_progress',
          revision: passAcceptedSessionRevision,
          formativeStageState: {
            ...passSnapshot.sessionRow.formativeStageState!,
            sealed: false,
          },
        })
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'test_open',
          submissionId: undefined,
          authoritativeAttemptId: undefined,
        })
      })
      const testOpenControl = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(testOpenControl?.status).toBe('started')
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { authoritativeAttemptId: passRun.attemptId }))
      const testOpenWithAttempt = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(testOpenWithAttempt?.status).toBe('blocked')
      expect(testOpenWithAttempt?.phaseDTeaching).toBeUndefined()
      expect(testOpenWithAttempt?.teachingProjection).toBeUndefined()

      // Non-scored sealed phases (submitted_sealed & retryable_failure) with authoritativeAttemptId MUST fail closed.
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, {
          status: 'in_progress',
          revision: passAcceptedSessionRevision,
          formativeStageState: passSnapshot.sessionRow.formativeStageState,
        })
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'submitted_sealed',
          submissionId: passRun.submissionId,
          authoritativeAttemptId: undefined,
        })
      })
      const sealedControl = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(sealedControl?.status).toBe('submitted')
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { authoritativeAttemptId: passRun.attemptId }))
      const sealedWithAttempt = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(sealedWithAttempt?.status).toBe('blocked')
      expect(sealedWithAttempt?.phaseDTeaching).toBeUndefined()
      expect(sealedWithAttempt?.teachingProjection).toBeUndefined()

      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { phase: 'retryable_failure' }))
      const retryableWithAttempt = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(retryableWithAttempt?.status).toBe('blocked')
      expect(retryableWithAttempt?.phaseDTeaching).toBeUndefined()
      expect(retryableWithAttempt?.teachingProjection).toBeUndefined()

      // Restore valid scored_pass completed state.
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, {
          status: 'completed',
          revision: passSnapshot.sessionRow.revision,
          formativeStageState: passSnapshot.sessionRow.formativeStageState,
        })
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'scored_pass',
          submissionId: passRun.submissionId,
          authoritativeAttemptId: passRun.attemptId,
        })
      })

      // C10. P1-2: Tampered score polarity & attempt timestamps MUST fail closed.
      await passRun.t.run(ctx => ctx.db.patch(passRun.attemptId, { serverScorePercent: 40 }))
      const tamperedPassScore = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(tamperedPassScore?.status).toBe('blocked')
      expect(tamperedPassScore?.phaseDTeaching).toBeUndefined()
      expect(tamperedPassScore?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.attemptId, { serverScorePercent: passSnapshot.attemptRow.serverScorePercent }))

      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { phase: 'scored_fail' }))
      const tamperedFailPhase = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(tamperedFailPhase?.status).toBe('blocked')
      expect(tamperedFailPhase?.phaseDTeaching).toBeUndefined()
      expect(tamperedFailPhase?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { phase: 'scored_pass' }))

      await passRun.t.run(ctx => ctx.db.patch(passRun.attemptId, { scoreCommittedAt: passSnapshot.subRow.acceptedAt - 1 }))
      const tamperedCommitTime = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(tamperedCommitTime?.status).toBe('blocked')
      expect(tamperedCommitTime?.phaseDTeaching).toBeUndefined()
      expect(tamperedCommitTime?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.attemptId, { scoreCommittedAt: passSnapshot.attemptRow.scoreCommittedAt }))

      // C11. P1-2: Mismatched submission flow, submission contextPins, and planRevision MUST fail closed.
      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, { flow: 'today' }))
      const wrongFlowCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(wrongFlowCanvas?.status).toBe('blocked')
      expect(wrongFlowCanvas?.phaseDTeaching).toBeUndefined()
      expect(wrongFlowCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, { flow: 'canvas' }))

      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, {
        contextPins: { ...passSubPins, planRecordRevision: 999 },
      }))
      const mismatchedSubPinsCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(mismatchedSubPinsCanvas?.status).toBe('blocked')
      expect(mismatchedSubPinsCanvas?.phaseDTeaching).toBeUndefined()
      expect(mismatchedSubPinsCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, { contextPins: passSubPins }))

      if (passSnapshot.oppRow.contextPins.kind === 'session') {
        const oppPins = passSnapshot.oppRow.contextPins
        await passRun.t.run(async (ctx) => {
          await ctx.db.patch(passRun.opportunityId, { contextPins: { ...oppPins, planRevision: 999 } })
          await ctx.db.patch(passRun.submissionId, { contextPins: { ...passSubPins, planRevision: 999 } })
        })
        const wrongPlanRevCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(wrongPlanRevCanvas?.status).toBe('blocked')
        expect(wrongPlanRevCanvas?.phaseDTeaching).toBeUndefined()
        expect(wrongPlanRevCanvas?.teachingProjection).toBeUndefined()
        await passRun.t.run(async (ctx) => {
          await ctx.db.patch(passRun.opportunityId, { contextPins: oppPins })
          await ctx.db.patch(passRun.submissionId, { contextPins: passSubPins })
        })
      }

      // C12. P1-3: Completed assessment session tampered with teachingAvailability='teaching_only_t1_t2'
      //      MUST NEVER bypass T0 evidence verification (both with revoked and live T0 evidence),
      //      and revoked T0 evidence while paused MUST still fail closed as blocked.
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.contentId, { teachingAvailability: 'teaching_only_t1_t2' })
        await ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'unavailable' })
      })
      const tamperedTeachingOnlyRevoked = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(tamperedTeachingOnlyRevoked?.status).toBe('blocked')
      expect(tamperedTeachingOnlyRevoked?.phaseDTeaching).toBeUndefined()
      expect(tamperedTeachingOnlyRevoked?.teachingProjection).toBeUndefined()

      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'user_accepted' }))
      const tamperedTeachingOnlyLive = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(tamperedTeachingOnlyLive?.status).toBe('blocked')
      expect(tamperedTeachingOnlyLive?.phaseDTeaching).toBeUndefined()
      expect(tamperedTeachingOnlyLive?.teachingProjection).toBeUndefined()

      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.contentId, { teachingAvailability: 't0_backed' })
        await ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'unavailable' })
        await ctx.db.patch(passRun.threadId, { lifecycle: 'paused' })
      })
      const pausedRevokedT0 = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(pausedRevokedT0?.status).toBe('blocked')
      expect(pausedRevokedT0?.phaseDTeaching).toBeUndefined()
      expect(pausedRevokedT0?.teachingProjection).toBeUndefined()
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.srcSnapshotB, { effectiveStatus: 'user_accepted' })
        await ctx.db.patch(passRun.threadId, { lifecycle: 'ready' })
      })

      // C13. P3-5: Corrupted sealed submission fails closed as blocked (does NOT throw in getLearnResponseStateForOwner),
      //      and paused Phase D session skips getLearnResponseStateForOwner cleanly.
      await passRun.t.run(ctx => ctx.db.patch(passRun.opportunityId, { submissionId: passRun.teachBackSubmissionId }))
      const corruptedSubCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(corruptedSubCanvas?.status).toBe('blocked')
      expect(corruptedSubCanvas?.phaseDTeaching).toBeUndefined()
      expect(corruptedSubCanvas?.teachingProjection).toBeUndefined()

      await passRun.t.run(ctx => ctx.db.patch(passRun.threadId, { lifecycle: 'paused' }))
      const pausedCorruptedSubCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(pausedCorruptedSubCanvas?.status).toBe('paused')
      expect(pausedCorruptedSubCanvas?.phaseDTeaching).toBeUndefined()
      expect(pausedCorruptedSubCanvas?.teachingProjection).toBeUndefined()

      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.threadId, { lifecycle: 'ready' })
        await ctx.db.patch(passRun.opportunityId, { submissionId: passRun.submissionId })
      })

      // C14. Stage B P1-1: Corrupted richBodyJson on independent_application_prompt MUST fail closed.
      const passAppBlock = await passRun.t.run(async (ctx) => {
        const blocks = await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', passRun.ids.contentId))
          .take(16)
        return blocks.find(b => b.surfaceRole === 'independent_application_prompt')!
      })
      await passRun.t.run(ctx => ctx.db.patch(passAppBlock._id, { richBodyJson: '{invalid-json' }))
      const corruptRichPromptCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(corruptRichPromptCanvas?.status).toBe('blocked')
      expect(corruptRichPromptCanvas?.phaseDTeaching).toBeUndefined()
      expect(corruptRichPromptCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passAppBlock._id, { richBodyJson: passAppBlock.richBodyJson }))

      // C15. Stage B P1-2: Unverified opportunity.contextPins.planRecordRevision MUST fail closed.
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.studyPlanRevisionId, { recordRevision: 2 }))
      const stalePlanRecordRevCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(stalePlanRecordRevCanvas?.status).toBe('blocked')
      expect(stalePlanRecordRevCanvas?.phaseDTeaching).toBeUndefined()
      expect(stalePlanRecordRevCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.ids.studyPlanRevisionId, { recordRevision: 1 }))

      if (passSnapshot.oppRow.contextPins.kind === 'session') {
        const oppPins = passSnapshot.oppRow.contextPins
        await passRun.t.run(async (ctx) => {
          await ctx.db.patch(passRun.opportunityId, { contextPins: { ...oppPins, planRecordRevision: 99 } })
          await ctx.db.patch(passRun.submissionId, { contextPins: { ...passSubPins, planRecordRevision: 99 } })
        })
        const tamperedPlanRecordRevCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(tamperedPlanRecordRevCanvas?.status).toBe('blocked')
        expect(tamperedPlanRecordRevCanvas?.phaseDTeaching).toBeUndefined()
        expect(tamperedPlanRecordRevCanvas?.teachingProjection).toBeUndefined()
        await passRun.t.run(async (ctx) => {
          await ctx.db.patch(passRun.opportunityId, { contextPins: oppPins })
          await ctx.db.patch(passRun.submissionId, { contextPins: passSubPins })
        })
      }

      // C16. Stage B P2-3: Mismatched supportManifestDigest, rubricVersion, and invalid/reserved/pilot-mismatched caseId MUST fail closed.
      if (passSnapshot.oppRow.assessmentPins.kind === 'session_application') {
        const oppAssessmentPins = passSnapshot.oppRow.assessmentPins
        await passRun.t.run(async (ctx) => {
          const badManifestPins = { ...oppAssessmentPins, supportManifestDigest: `sha256:${'0'.repeat(64)}` }
          await ctx.db.patch(passRun.opportunityId, { assessmentPins: badManifestPins })
          await ctx.db.patch(passRun.submissionId, { assessmentPins: badManifestPins })
        })
        const badManifestCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(badManifestCanvas?.status).toBe('blocked')
        expect(badManifestCanvas?.phaseDTeaching).toBeUndefined()
        expect(badManifestCanvas?.teachingProjection).toBeUndefined()

        await passRun.t.run(async (ctx) => {
          const badRubricVersionPins = { ...oppAssessmentPins, rubricVersion: 'learn-v2.assessment.tampered.v9' }
          await ctx.db.patch(passRun.opportunityId, { assessmentPins: badRubricVersionPins })
          await ctx.db.patch(passRun.submissionId, { assessmentPins: badRubricVersionPins })
        })
        const badRubricVersionCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(badRubricVersionCanvas?.status).toBe('blocked')
        expect(badRubricVersionCanvas?.phaseDTeaching).toBeUndefined()
        expect(badRubricVersionCanvas?.teachingProjection).toBeUndefined()

        await passRun.t.run(async (ctx) => {
          await ctx.db.patch(passRun.opportunityId, { assessmentPins: oppAssessmentPins })
          await ctx.db.patch(passRun.submissionId, { assessmentPins: oppAssessmentPins })
        })

        const origCase = await passRun.t.run(ctx => ctx.db.get(oppAssessmentPins.caseId))
        await passRun.t.run(ctx => ctx.db.patch(oppAssessmentPins.caseId, { usageClass: 'measurement_reserved', reservedAt: BASE_NOW }))
        const reservedCaseCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(reservedCaseCanvas?.status).toBe('blocked')
        expect(reservedCaseCanvas?.phaseDTeaching).toBeUndefined()
        expect(reservedCaseCanvas?.teachingProjection).toBeUndefined()

        await passRun.t.run(ctx => ctx.db.patch(oppAssessmentPins.caseId, { usageClass: 'instructional', reservedAt: undefined, pilotSpaceId: passRun.ids.voidId }))
        const pilotMismatchCaseCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        expect(pilotMismatchCaseCanvas?.status).toBe('blocked')
        expect(pilotMismatchCaseCanvas?.phaseDTeaching).toBeUndefined()
        expect(pilotMismatchCaseCanvas?.teachingProjection).toBeUndefined()

        await passRun.t.run(ctx => ctx.db.patch(oppAssessmentPins.caseId, {
          usageClass: origCase!.usageClass,
          reservedAt: origCase!.reservedAt,
          pilotSpaceId: origCase!.pilotSpaceId,
        }))
      }

      // C17. Stage B P2-4 & P2-5: test_open with sealed stageState OR a co-existing sealed opportunity fails closed,
      //      and loadReadyCanvas without includeStartReason on an ungranted opportunity MUST NOT mutate outer non-strict privacy scope to strict-throw.
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, { status: 'in_progress', revision: passAcceptedSessionRevision })
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'test_open',
          submissionId: undefined,
          authoritativeAttemptId: undefined,
        })
      })
      const testOpenWithSealedStage = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(testOpenWithSealedStage?.status).toBe('blocked')
      expect(testOpenWithSealedStage?.phaseDTeaching).toBeUndefined()
      expect(testOpenWithSealedStage?.teachingProjection).toBeUndefined()

      const extraSealedOppId = await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, {
          formativeStageState: {
            ...passSnapshot.sessionRow.formativeStageState!,
            sealed: false,
          },
        })
        const { _id: _omitId, _creationTime: _omitCreated, ...oppBase } = passSnapshot.oppRow
        return await ctx.db.insert('learnAssessmentOpportunities', {
          ...oppBase,
          delayedCheckId: `${oppBase.delayedCheckId}:dup-sealed`,
          phase: 'submitted_sealed',
          submissionId: passRun.submissionId,
          authoritativeAttemptId: undefined,
        })
      })
      const testOpenWithCoexistingSealedOpp = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(testOpenWithCoexistingSealedOpp?.status).toBe('blocked')
      expect(testOpenWithCoexistingSealedOpp?.phaseDTeaching).toBeUndefined()
      expect(testOpenWithCoexistingSealedOpp?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.delete(extraSealedOppId))

      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'ready',
          deliveryGrantId: undefined,
          submissionId: undefined,
          authoritativeAttemptId: undefined,
        })
        const scoped = createResponsePrivacyReadContext(ctx, OWNER.tokenIdentifier).ctx
        expect(propagatesResponseReadBudget(scoped)).toBe(false)
        await loadReadyCanvas(scoped, OWNER.tokenIdentifier, passRun.threadId, { includeSavedResponse: false })
        expect(propagatesResponseReadBudget(scoped)).toBe(false)
      })
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.sessionId, {
          status: 'completed',
          revision: passSnapshot.sessionRow.revision,
          formativeStageState: passSnapshot.sessionRow.formativeStageState,
        })
        await ctx.db.patch(passRun.opportunityId, {
          phase: 'scored_pass',
          deliveryGrantId: passSnapshot.oppRow.deliveryGrantId,
          submissionId: passRun.submissionId,
          authoritativeAttemptId: passRun.attemptId,
        })
      })

      // C18. Stage B P3-6: Scored-phase execution/job parity, future scoreCommittedAt, and submission.blueprintRecordRevision parity MUST fail closed.
      const passExecAndJob = await passRun.t.run(async (ctx) => {
        const [executionRow, jobRow] = await Promise.all([
          ctx.db.get(passSnapshot.attemptRow.scoringExecutionId!),
          ctx.db.get(passSnapshot.oppRow.scoringJobId!),
        ])
        return { executionRow: executionRow!, jobRow: jobRow! }
      })
      await passRun.t.run(ctx => ctx.db.patch(passExecAndJob.jobRow._id, { status: 'running' }))
      const nonSucceededJobCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(nonSucceededJobCanvas?.status).toBe('blocked')
      expect(nonSucceededJobCanvas?.phaseDTeaching).toBeUndefined()
      expect(nonSucceededJobCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passExecAndJob.jobRow._id, { status: passExecAndJob.jobRow.status }))

      await passRun.t.run(ctx => ctx.db.patch(passExecAndJob.executionRow._id, { responseDigest: `sha256:${'f'.repeat(64)}` }))
      const mismatchedExecDigestCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(mismatchedExecDigestCanvas?.status).toBe('blocked')
      expect(mismatchedExecDigestCanvas?.phaseDTeaching).toBeUndefined()
      expect(mismatchedExecDigestCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passExecAndJob.executionRow._id, { responseDigest: passExecAndJob.executionRow.responseDigest }))

      const futureCommitAt = Date.now() + 60_000
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.attemptId, { scoreCommittedAt: futureCommitAt })
        await ctx.db.patch(passExecAndJob.executionRow._id, { committedAt: futureCommitAt })
      })
      const futureCommitCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(futureCommitCanvas?.status).toBe('blocked')
      expect(futureCommitCanvas?.phaseDTeaching).toBeUndefined()
      expect(futureCommitCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.attemptId, { scoreCommittedAt: passSnapshot.attemptRow.scoreCommittedAt })
        await ctx.db.patch(passExecAndJob.executionRow._id, { committedAt: passExecAndJob.executionRow.committedAt })
      })

      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, { blueprintRecordRevision: 999 }))
      const wrongSubBpRevCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(wrongSubBpRevCanvas?.status).toBe('blocked')
      expect(wrongSubBpRevCanvas?.phaseDTeaching).toBeUndefined()
      expect(wrongSubBpRevCanvas?.teachingProjection).toBeUndefined()
      await passRun.t.run(ctx => ctx.db.patch(passRun.submissionId, { blueprintRecordRevision: passSubBlueprintRecordRevision }))

      // Sanity: restoring valid state brings back post-seal teachingProjection with teach_back_guide.
      const restoredCanvas = await passRun.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
      expect(restoredCanvas?.status).toBe('feedback')
      expect(restoredCanvas?.teachingProjection?.status === 'available'
        && restoredCanvas.teachingProjection.surfaces.some(s => s.role === 'teach_back_guide')).toBe(true)

      // D. Default-off parity: when Phase D Canvas is off (or all Phase D controls are off),
      //    opened/completed prospective Phase D Canvas sessions fail closed (return null at assessmentContentBound)
      //    with ZERO extra DB reads (measured via getTransactionMetrics).
      const measureGetCanvas = async () => await passRun.owner.query(async (ctx) => {
        const value = await ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, { threadId: passRun.threadId })
        const metrics = await ctx.meta.getTransactionMetrics()
        return {
          value,
          documentsRead: metrics.documentsRead.used,
          databaseQueries: metrics.databaseQueries.used,
          bytesRead: metrics.bytesRead.used,
        }
      })

      setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: false, responses: true })
      const canvasOffPhaseD = await measureGetCanvas()
      expect(canvasOffPhaseD.value).toBeNull()

      setFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: true })
      const allOffPhaseD = await measureGetCanvas()
      expect(allOffPhaseD.value).toBeNull()
      expect(allOffPhaseD.documentsRead).toBe(canvasOffPhaseD.documentsRead)
      expect(allOffPhaseD.databaseQueries).toBe(canvasOffPhaseD.databaseQueries)

      // Non-cold-check legacy session (not prospective Phase D, no content.assessmentOpportunityId) still fails closed
      // with identical zero-extra-DB-read transaction metrics whether Phase D is off or on!
      await passRun.t.run(async (ctx) => {
        await ctx.db.patch(passRun.ids.contentId, { contentVersion: undefined })
        await ctx.db.patch(passRun.ids.sessionId, { teachingPurpose: undefined, formativeStageState: undefined })
      })
      setFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: true })
      const offLegacy = await measureGetCanvas()
      expect(offLegacy.value).toBeNull()
      setFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })
      const onLegacy = await measureGetCanvas()
      expect(onLegacy.value).toBeNull()
      expect(offLegacy.documentsRead).toBe(onLegacy.documentsRead)
      expect(offLegacy.databaseQueries).toBe(onLegacy.databaseQueries)
      expect(offLegacy.bytesRead).toBe(onLegacy.bytesRead)
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, savedManifest)
      scorerSpy.mockRestore()
    }
  })
})
