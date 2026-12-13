/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import type { retrieveLearnV2TargetedFolderEvidence } from '../server/utils/learn-v2-folder-evidence'
import {
  beginSessionContentGenerationInTx,
  commitTreatmentSessionContentCandidateInTx,
  leaseSessionContentGenerationInTx,
  markSessionContentDispatchStartedInTx,
  markSessionContentVerifierDispatchStartedInTx,
  projectPhaseDV2SessionContentForOwner,
  retrySessionContentGenerationInTx,
} from './learnV2SessionContent'
import type {
  InternalTeachingContinuationGuard,
  VersionedTeachingTxGuard,
} from './lib/learnV2TeachingSlice4Guards'
import {
  LEARN_RICH_CONTENT_VERSION,
  type LearnRichContentBody,
} from '../shared/learn-rich-content'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import type { LearnTeachingSurfaceRole } from '../shared/learn-v2-formative'
import {
  sha256LearnDigest,
  type LearnV2FollowUpReason,
  type LearnV2RemediationRepairStrategy,
  type LearnV2TeachingPurpose,
} from '../shared/learn-v2-learner-brief'
import { LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION, LEARN_V2_REMEDIAL_CAUSE_VERSION } from '../shared/learn-v2-mastery-v2'
import { LEARN_V2_CALIBRATION_CREDIT_TTL_MS } from '../shared/learn-v2-scheduling'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
} from '../shared/learn-v2-formative'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION } from '../shared/learn-v2-assistance'
import { LEARN_V2_MASTERY_TRANSITION_VERSION } from '../shared/learn-v2-mastery'
import { buildSessionGenerationQueueBinding } from './lib/learnV2CalibrationWorkload'
import { isLearnV2ContentEvidenceReady } from './lib/learnV2ContentEvidenceReady'
import { measurementItemAdapters } from './lib/learnV2MeasurementItems'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { resolveLearnModelRoute, snapshotLearnModelRouteForDispatch } from '../server/utils/learn-model-router'
import { instrumentOrdinaryTransactions } from '../tests/support/ordinary-parity-case'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_PHASE_E_POLICY_VERSIONS,
} from '../shared/learn-phase-e-capabilities'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import {
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION, type StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|phase-d11-owner',
  name: 'Phase D11 Owner',
  email: 'phase-d11@example.com',
}

const BASE_NOW = Date.UTC(2026, 11, 7, 15, 0, 0)

const phaseDControl = vi.hoisted(() => ({
  enabled: true,
  canvasEnabled: false,
  responses: true,
  treatmentEpoch: null as LearnTeachingEpoch | null,
  phaseDAdmissionOverride: undefined as boolean | undefined,
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
  retrieveFolderEvidenceMock: vi.fn<typeof retrieveLearnV2TargetedFolderEvidence>(),
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return phaseDControl.enabled || phaseDControl.treatmentEpoch !== null
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      if (phaseDControl.treatmentEpoch) return [phaseDControl.treatmentEpoch]
      return phaseDControl.enabled ? [{ epochId: 'd11.test.epoch.v1', arm: 'treatment' }] : []
    },
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      if (
        phaseDControl.treatmentEpoch
        && phaseDControl.treatmentEpoch.epochId === epochId
        && phaseDControl.treatmentEpoch.digest === digest
      ) {
        return phaseDControl.treatmentEpoch
      }
      return actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return phaseDControl.phaseDAdmissionOverride ?? phaseDControl.enabled
      },
      get phaseDCanvasAdmission() {
        return phaseDControl.canvasEnabled
      },
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() {
        return phaseDControl.responses
      },
    },
  }
})

vi.mock('../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (params: GenerateParams) => phaseDControl.generateCompletionMock(params),
  }
})

vi.mock('../server/utils/learn-v2-folder-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/learn-v2-folder-evidence')>()
  return {
    ...actual,
    retrieveLearnV2TargetedFolderEvidence: (
      args: Parameters<typeof retrieveLearnV2TargetedFolderEvidence>[0],
    ) => phaseDControl.retrieveFolderEvidenceMock(args),
  }
})

const STANDARD_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Compute momentum transfer and explain conservation across the collision boundary.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

type SurfaceBuildSpec = {
  role: LearnTeachingSurfaceRole
  targetObjectiveAlias: string
  caseAlias: string | null
  claimOrders: number[]
  body: LearnRichContentBody
  comparisonGuide?: LearnV2ComparisonGuideMetadata | null
  fadedPractice?: LearnV2FadedPracticeMetadata | null
}

function buildSurface(spec: SurfaceBuildSpec) {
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

function makeMarkdownBody(markdown: string, claimOrders: number[]): LearnRichContentBody {
  return {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source: markdown, claimOrders }],
  }
}

function makeStandardV2Candidate(opts: {
  purpose: LearnV2TeachingPurpose
  workload: 'standard' | 'calibration_compact'
  primaryObjectiveAlias: string
  primarySourceAlias: string
  retrieval?: {
    objectiveAlias: string
    sourceAlias: string
    exposureAlias: string
  } | null
  retrievalStatus?: 'selected' | 'not_applicable_no_prior_teaching' | 'retrieval_target_unknown'
  remediationManifest?: {
    basisAttemptId: string
    repairStrategy: LearnV2RemediationRepairStrategy
    failedCaseAlias: string
    changedSurfaceRoles: LearnTeachingSurfaceRole[]
    changedClaimOrders: number[]
    changeSummary: string
  } | null
  includeMermaid?: boolean
  variantTag?: string
  caseAliases?: { worked: string, practice: string, application: string }
  overrideExplanation?: string
  overrideWorked?: string
  overridePracticePrompt?: string
  overrideFinalStepSummary?: string
  overrideApplication?: string
}) {
  const tag = opts.variantTag ?? 'alpha'
  const aliases = opts.caseAliases ?? {
    worked: `case_worked_${tag}`,
    practice: `case_practice_${tag}`,
    application: `case_app_${tag}`,
  }
  const hasRetrieval = Boolean(opts.retrieval)
  const claims = [
    {
      order: 0,
      claim: `Total linear momentum stays conserved in an isolated system when net external force is zero (${tag}).`,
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
    ...(hasRetrieval
      ? [{
          order: 2,
          claim: `Newtonian inertia resists velocity changes unless a net external force acts (${tag}).`,
          provenanceTier: 'T0_accepted_evidence' as const,
          evidenceGroup: 'retrieval' as const,
          targetObjectiveId: opts.retrieval!.objectiveAlias,
          supportSourceSnapshotIds: [opts.retrieval!.sourceAlias],
          t1Attribution: null,
        }]
      : []),
  ]

  const finalStepSummary = opts.overrideFinalStepSummary ?? `Divide the combined momentum 18 kg m/s by the 6 kg total mass to obtain 3 m/s (${tag}).`
  const explanationBody: LearnRichContentBody = opts.includeMermaid
    ? {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'markdown',
            source: opts.overrideExplanation ?? `In an isolated collision (${tag}), internal impulse pairs cancel so total momentum remains invariant.`,
            claimOrders: [0],
          },
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  A[Initial Momentum] --> B[Collision Boundary]\n  B --> C[Final Momentum]',
            description: 'Flowchart showing initial momentum crossing the collision boundary unchanged into final momentum.',
            claimOrders: [0],
          },
        ],
      }
    : makeMarkdownBody(
        opts.overrideExplanation ?? `In an isolated collision (${tag}), internal impulse pairs cancel so total momentum remains invariant.`,
        [0],
      )

  const surfaces = [
    ...(hasRetrieval
      ? [
          buildSurface({
            role: 'retrieval_prompt',
            targetObjectiveAlias: opts.retrieval!.objectiveAlias,
            caseAlias: null,
            claimOrders: [2],
            body: makeMarkdownBody(`Recall from prior study why an unforced glider keeps constant velocity (${tag}).`, [2]),
          }),
          buildSurface({
            role: 'retrieval_guide',
            targetObjectiveAlias: opts.retrieval!.objectiveAlias,
            caseAlias: null,
            claimOrders: [2],
            body: makeMarkdownBody(`Reference check: inertia keeps velocity constant when net external force equals zero (${tag}).`, [2]),
            comparisonGuide: {
              feedbackMode: 'reference_comparison',
              evaluationStatus: 'not_evaluated',
              essentialPoints: [`Zero net external force preserves constant velocity via inertia (${tag}).`],
            },
          }),
        ]
      : []),
    buildSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Before checking the rule, predict how total momentum changes when two carts lock together (${tag}).`, [0]),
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
      body: explanationBody,
    }),
    buildSurface({
      role: 'worked_example_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.worked,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.overrideWorked ?? `Worked Case A (${tag}): A 2 kg freight trolley rolling at 5 m/s couples with a stationary 3 kg barge trolley on frictionless rails; initial momentum is 10 kg m/s so final velocity is 2 m/s.`,
        [0],
      ),
    }),
    buildSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: aliases.practice,
      claimOrders: [0],
      body: makeMarkdownBody(
        opts.overridePracticePrompt ?? `Faded Practice P (${tag}): A 4 kg harbor sled sliding at 4.5 m/s links with a 2 kg resting sled on ice. Step 1 gives 18 kg m/s initial momentum; Step 2 gives 6 kg combined mass. Complete Step 3 to determine the shared velocity.`,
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
      body: makeMarkdownBody(
        `Practice Comparison Guide (${tag}): Confirm your Step 3 calculation. ${finalStepSummary}`,
        [1],
      ),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [finalStepSummary],
      },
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
        opts.overrideApplication ?? `Independent Application B (${tag}): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.`,
        [0],
      ),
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

  const retrievalState = hasRetrieval
    ? {
        status: 'selected' as const,
        targetObjectiveId: opts.retrieval!.objectiveAlias,
        priorDeliveryExposureId: opts.retrieval!.exposureAlias,
      }
    : opts.retrievalStatus === 'not_applicable_no_prior_teaching'
      ? { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const }
      : { status: 'retrieval_target_unknown' as const }

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-content-generator.v2',
    purpose: opts.purpose,
    workload: opts.workload,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    retrievalState,
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: STANDARD_RUBRIC,
    surfaces,
    claims,
    remediationManifest: opts.remediationManifest ?? null,
    // Omit surfaceManifestDigest so server-side canonicalizer computes it after syntax validation!
  }
}

function buildPassingVerifierContentFromRequest(
  verifierParams: GenerateParams,
  overrides?: {
    surfaceDecision?: 'pass' | 'reject' | 'unknown'
    entailmentDecision?: 'entailed' | 'not_entailed'
    retrievalDecision?: 'pass' | 'reject' | 'unknown'
    remediationDecision?: 'pass' | 'reject' | 'unknown'
  },
): string {
  const userPayload = JSON.parse(verifierParams.messages[1]!.content) as {
    surfaceManifestDigest: string
    entailmentPairs: Array<{
      claimOrder: number
      sourceAlias: string
      excerptAlias: string
      excerptDigest: string
    }>
    surfaces: Array<{
      surfaceId: string
      role: string
      canonicalTextDigest: string
      provenanceTier: string
    }>
    retrievalCheck: { targetObjectiveAlias: string } | null
    remediationCheck: {
      basisAlias: string
      predecessorContentDigest: string
    } | null
    applicationSeparationCheck: {
      applicationSurfaceId: string
      applicationCanonicalTextDigest: string
    } | null
  }
  const surfDec = overrides?.surfaceDecision ?? 'pass'
  const entDec = overrides?.entailmentDecision ?? 'entailed'
  const retDec = overrides?.retrievalDecision ?? 'pass'
  const remDec = overrides?.remediationDecision ?? 'pass'

  return JSON.stringify({
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    surfaceManifestDigest: userPayload.surfaceManifestDigest,
    entailmentDecisions: userPayload.entailmentPairs.map(pair => ({
      claimOrder: pair.claimOrder,
      sourceAlias: pair.sourceAlias,
      excerptAlias: pair.excerptAlias,
      excerptDigest: pair.excerptDigest,
      decision: entDec,
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: entDec === 'entailed' ? 0.94 : 0.2,
    })),
    surfaceVerdicts: userPayload.surfaces.map((surface, index) => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      canonicalTextDigest: surface.canonicalTextDigest,
      decision: index === 0 ? surfDec : 'pass',
      tierPolicyCompliant: true,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      confidence: index === 0 && surfDec !== 'pass' ? 0.4 : 0.95,
      reasonCodes: index === 0 && surfDec !== 'pass' ? ['coverage_incomplete'] : [],
    })),
    retrievalTargetVerdict: userPayload.retrievalCheck
      ? {
          decision: retDec,
          targetObjectiveAlias: userPayload.retrievalCheck.targetObjectiveAlias,
          elicitsTargetCapability: retDec === 'pass',
          usesOwnEvidenceGroup: retDec === 'pass',
          confidence: retDec === 'pass' ? 0.93 : 0.3,
          reasonCodes: retDec === 'pass' ? [] : ['retrieval_mismatch'],
        }
      : null,
    remediationChangeVerdict: userPayload.remediationCheck
      ? {
          decision: remDec,
          basisAlias: userPayload.remediationCheck.basisAlias,
          predecessorContentDigest: userPayload.remediationCheck.predecessorContentDigest,
          changedReasoningVerified: remDec === 'pass',
          freshCasesVerified: remDec === 'pass',
          confidence: remDec === 'pass' ? 0.92 : 0.3,
          reasonCodes: remDec === 'pass' ? [] : ['trivial_rephrase'],
        }
      : null,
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

function makeCompletionResponse(id: string, model: string, content: string): GenerateResponse {
  return {
    id,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
  }
}

async function seedPhaseDGraph(options: {
  withSecondObjectiveAndPriorExposure?: boolean
  withCompactCalibration?: boolean
  compactExpired?: boolean
  teachingPurpose?: LearnV2TeachingPurpose
  assessmentPurpose?: 'measurement_cold' | 'measurement_delayed' | 'retained_transfer'
  withReservedCaseText?: string
  withCatalog?: boolean
  withFolderDocumentPrimarySource?: boolean
  cost?: { ranges: number, rows: number, writes: number }
} = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')

  const t = options.cost
    ? convexTest({ schema, modules: instrumentOrdinaryTransactions(modules, options.cost), transactionLimits: true })
    : convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })

  const graph = await t.run(async (ctx) => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Physics Notes',
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Classical Mechanics',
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
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      desiredOutcome: 'Master momentum conservation for collision analysis',
      mode: 'understand',
      desiredDepth: 'working',
      sessionMinutes: 30,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    let catalogId: Id<'learnAssessmentCatalogs'> | undefined
    if (options.withCatalog !== false) {
      catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        catalogRevision: 1,
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'learn-v2.history-basis.v1',
        historyCoverageWatermark: 'wm-initial-1',
        instrumentationEpoch: 'epoch-2026-d11',
        measurementCapability: { enabled: false },
        createdAt: now - 10_000,
      })
    }

    const objective1Id = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Newtonian Inertia',
      capability: 'Explain why an unforced body maintains constant velocity',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: STANDARD_RUBRIC,
    })
    const objective2Id = options.withSecondObjectiveAndPriorExposure
      ? await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 1,
          title: 'Momentum Conservation',
          capability: 'Apply conservation of linear momentum to isolated collisions',
          depth: 'working',
          estimatedMinutes: 30,
          assessmentContract: STANDARD_RUBRIC,
        })
      : null

    const primaryObjectiveId = objective2Id ?? objective1Id

    let src1IdentityId: Id<'learnSourceIdentities'>
    let src1SnapshotId: Id<'learnSourceSnapshots'>
    let src1ExcerptId: Id<'learnSourceExcerpts'>
    if (options.withFolderDocumentPrimarySource && !options.withSecondObjectiveAndPriorExposure) {
      const folderContentHash = 'f'.repeat(64)
      const folderSourceRevision = `sha256:${folderContentHash}`
      const folderR2Key = 'users/phase-d11/physics-momentum-notes.pdf'
      const folderDocId = await ctx.db.insert('documents', {
        userId: OWNER.tokenIdentifier,
        folderId,
        filename: 'physics-momentum-notes.pdf',
        status: 'success',
        fileSize: 4096,
        r2Key: folderR2Key,
        sourceType: 'file',
        mimeType: 'application/pdf',
        contentHash: folderContentHash,
        sourceRevision: folderSourceRevision,
      })
      src1IdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        origin: 'folder_document',
        folderDocumentId: folderDocId,
        externalKey: `folder-doc:${folderDocId}`,
      })
      src1SnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: src1IdentityId,
        learningVoidId: voidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'unknown',
        conflictStatus: 'clear',
        contentHash: folderContentHash,
        sourceRevision: folderSourceRevision,
        objectKey: folderR2Key,
        createdAt: now,
      })
      src1ExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: src1SnapshotId,
        locator: 'folder:page:4',
        rightsStatus: 'unknown',
      })
    }
    else {
      src1IdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        origin: 'user_url',
        externalKey: 'https://physics.example.org/inertia-and-momentum',
      })
      src1SnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: src1IdentityId,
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
      src1ExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: src1SnapshotId,
        locator: 'ch:3:p:12',
        excerpt: options.withSecondObjectiveAndPriorExposure
          ? 'Newtonian inertia resists any velocity change unless a net external force acts on the body.'
          : 'In an isolated system with zero net external force, total linear momentum is conserved across collisions; final shared speed equals summed initial momenta divided by combined mass.',
        rightsStatus: 'permitted',
      })
    }
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId: objective1Id,
      sourceSnapshotId: src1SnapshotId,
      coverage: 'strong',
    })

    let src2SnapshotId: Id<'learnSourceSnapshots'> | undefined
    let src2ExcerptId: Id<'learnSourceExcerpts'> | undefined
    if (objective2Id) {
      const src2IdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        origin: 'user_url',
        externalKey: 'https://physics.example.org/momentum-collisions',
      })
      src2SnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: src2IdentityId,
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
      src2ExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: src2SnapshotId,
        locator: 'ch:4:p:22',
        excerpt: 'Total linear momentum is conserved in isolated collisions when external net force vanishes; divide combined momentum by total mass to obtain final speed.',
        rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: objective2Id,
        sourceSnapshotId: src2SnapshotId,
        coverage: 'strong',
      })
    }

    const primarySourceId = src2SnapshotId ?? src1SnapshotId
    const primaryExcerptId = src2ExcerptId ?? src1ExcerptId

    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'UTC',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

    let priorExposureId: Id<'learnAssessmentExposures'> | undefined
    if (objective2Id) {
      const priorSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: planRevisionId,
        primaryObjectiveId: objective1Id,
        status: 'completed',
        revision: 3,
        scheduledStartAt: now - 86_400_000,
        scheduledEndAt: now - 84_600_000,
        timezone: 'UTC',
      })
      priorExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now - 85_000_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: objective1Id,
        studySessionId: priorSessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest({ prior: 'exposure-obj-1' }),
        deliveryReceiptHash: sha256LearnDigest({ prior: 'exposure-obj-1' }),
        serverTime: now - 85_000_000,
        policyVersion: 'learn-v2.instructional-flow.v2_today.v1',
        provenanceVersion: 'learn-v2.instructional-flow.v2_today.v1',
      })
    }

    let calibrationAttemptId: Id<'masteryAttempts'> | undefined
    let workloadExpiresAt: number | undefined
    if (options.withCompactCalibration) {
      const acceptedAt = options.compactExpired
        ? now - LEARN_V2_CALIBRATION_CREDIT_TTL_MS - 60_000
        : now - 60_000
      workloadExpiresAt = acceptedAt + LEARN_V2_CALIBRATION_CREDIT_TTL_MS
      const calBase = {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1' as const,
        createdAt: acceptedAt - 2_000,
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
        configurationId: 'd11-cal-scorer',
        configurationVersion: 'config.v1',
        configurationDigest: 'a'.repeat(64),
        requestedModel: 'openrouter/anthropic/claude-d11-scorer',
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
        caseKey: 'cal-case-d11-1',
        scenarioFingerprint: 'c'.repeat(64),
        solutionFingerprint: 'd'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const calAssessmentPins = {
        kind: 'calibration' as const,
        caseId: calCaseId,
        promptDigest: sha256LearnDigest('cal-prompt-1'),
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        supportManifestDigest: 'support-hash-d11',
      }
      const calOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...calBase,
        scopeKind: 'v2',
        ...calCapability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: 'cal-check-d11-1',
        purpose: { kind: 'calibration' },
        assessmentPins: calAssessmentPins,
        scoringBinding: calScoringBinding,
        phase: 'scored_pass',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: acceptedAt - 10_000,
        openAt: acceptedAt - 10_000,
        closeAt: acceptedAt + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const calExposureId = await ctx.db.insert('learnAssessmentExposures', {
        ...calBase,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        assessmentOpportunityId: calOppId,
        purpose: 'calibration',
        status: 'granted',
        projectionDigest: sha256LearnDigest('cal-proj-1'),
        deliveryReceiptHash: sha256LearnDigest('cal-delivery-1'),
        serverTime: acceptedAt - 2_000,
        policyVersion: 'learn-v2.calibration.v1',
        provenanceVersion: 'learn-v2.calibration.v1',
      })
      const calReceiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...calBase,
        learningVoidId: voidId,
        idempotencyKeyHash: sha256LearnDigest('cal-sub-1'),
        requestDigest: sha256LearnDigest('cal-sub-1'),
        commandVersion: 'learn-v2.responses.v1',
        result: { kind: 'rejected', reasonCode: 'placeholder' },
        expiresAt: acceptedAt + 86_400_000,
      })
      const calPayload = { kind: 'text' as const, text: 'Momentum is conserved when net external force is zero.' }
      const calPayloadDigest = await privacyDigest(calPayload)
      const calSubId = await ctx.db.insert('learnResponses', {
        ...calBase,
        scopeKind: 'v2',
        ...calCapability,
        contextPins: { kind: 'calibration' },
        payloadDigest: calPayloadDigest,
        confidence: 5,
        bodyAvailability: 'available',
        acceptedAt,
        evidenceStatus: 'available',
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
          instrumentationVersion: 'learn-v2.inst.v1',
          instrumentationProvenance: 'server',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1',
          status: 'valid',
          measurementEligible: true,
          masteryEligible: true,
          exclusionReasons: [],
        },
        currentEligibility: 'eligible',
        responseContractVersion: 'learn-v2.responses.v1',
        disclosurePolicyVersion: 'learn-v2.disclosure.v1',
        receiptId: calReceiptId,
        assessmentOpportunityId: calOppId,
        assessmentPins: calAssessmentPins,
        scoringBinding: calScoringBinding,
        deliveryGrantId: calExposureId,
        baselineEpoch: 'd11-fixture-epoch',
        flow: 'v2_today',
      })
      await ctx.db.patch(calReceiptId, {
        result: { kind: 'accepted', submissionId: calSubId, acceptedAt },
        expiresAt: undefined,
      })
      await ctx.db.patch(calOppId, { submissionId: calSubId, deliveryGrantId: calExposureId })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...calBase,
        evidenceStatus: 'available',
        submissionId: calSubId,
        learningVoidId: voidId,
        aggregate: { learningVoidId: voidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: primarySourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash-d11',
        },
      })
      calibrationAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        objectiveId: primaryObjectiveId,
        blueprintRevisionId,
        studyPlanRevisionId: planRevisionId,
        kind: 'calibration',
        idempotencyKey: 'cal-attempt-1',
        submissionId: calSubId,
        assessmentOpportunityId: calOppId,
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: STANDARD_RUBRIC.version,
        rubricSnapshot: JSON.stringify(STANDARD_RUBRIC),
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        sourceSnapshotIdsJson: JSON.stringify([primarySourceId]),
        blueprintRecordRevision: 1,
        attemptedAt: acceptedAt,
        acceptedAt,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'provisionally_known',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'provisionally_known',
      })
      await ctx.db.patch(calOppId, { authoritativeAttemptId: calibrationAttemptId })
      const calScoreJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'cal-score-job-d11-1',
        createdAt: acceptedAt,
        updatedAt: acceptedAt,
      })
      const calExecId = await ctx.db.insert('learnScoringExecutions', {
        ...calBase,
        ...calCapability,
        evidenceStatus: 'available',
        assessmentOpportunityId: calOppId,
        submissionId: calSubId,
        jobId: calScoreJobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: 'cal-lease-d11-1',
        dispatchedAt: acceptedAt,
        responseDigest: calPayloadDigest,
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
        objectiveId: primaryObjectiveId,
        blueprintRevisionId,
        scopeKey: calScopeKey,
        state: 'provisionally_known',
        recordRevision: 1,
        lastAttemptId: calibrationAttemptId,
        updatedAt: acceptedAt,
      })
      // Seed 2 additional calibrated blueprint objectives so completedCalibrationItemCount >= LEARN_V2_CALIBRATION_MIN_ITEMS (3).
      for (const extraOrder of [1, 2]) {
        const extraObjId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: extraOrder,
          title: `Calibrated Sibling Objective ${extraOrder}`,
          capability: `Explain calibrated sibling principle ${extraOrder}`,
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
          idempotencyKey: `cal-attempt-sibling-${extraOrder}`,
          serverScorePercent: 90,
          usedHint: false,
          usedReveal: false,
          attemptedAt: acceptedAt,
          acceptedAt,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'provisionally_known',
          masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
          result: 'provisionally_known',
        })
      }
    }

    if (options.withReservedCaseText) {
      const fp = await normalizedInstructionalCaseFingerprints(options.withReservedCaseText, 'reserved-solution')
      const reservedCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        caseKey: 'reserved_measurement_case_1',
        usageClass: 'unknown',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        reservedAt: now - 5_000,
        scenarioFingerprint: fp.scenarioFingerprint,
        solutionFingerprint: fp.solutionFingerprint,
        createdAt: now - 5_000,
      })
      const caseValId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now - 5_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        evidenceStatus: 'available',
        subject: { kind: 'case', caseId: reservedCaseId },
        subjectRevision: 1,
        subjectDigest: fp.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel',
        validatorVersion: 'learn-v2.case-validator.v1',
        validatorModel: null,
        promptVersion: 'learn-v2.case-prompt.v1',
        harnessArtifactDigest: sha256LearnDigest('harness-1'),
        comparedCatalogRevision: 1,
        corpusDigest: sha256LearnDigest('corpus-1'),
        coverageWatermark: 'wm-initial-1',
      })
      await ctx.db.patch(reservedCaseId, {
        usageClass: 'measurement_reserved',
        identityValidationId: caseValId,
      })
    }

    const teachingPurpose: LearnV2TeachingPurpose = options.teachingPurpose ?? 'first_lesson'
    const followUpReason: LearnV2FollowUpReason = teachingPurpose === 'continuing_lesson'
      ? 'continuation'
      : teachingPurpose === 'review'
        ? 'scheduled_review'
        : teachingPurpose === 'remediation'
          ? 'scored_remediation'
          : 'initial_sequence'
    const workloadTreatment = options.withCompactCalibration ? 'calibration_compact' as const : 'standard' as const
    const effectiveDurationMinutes = options.withCompactCalibration ? 15 : 30

    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: now + 60_000,
      scheduledEndAt: now + 60_000 + effectiveDurationMinutes * 60_000,
      timezone: 'UTC',
      placementKind: 'learning',
      ...(options.assessmentPurpose
        ? { assessmentPurpose: options.assessmentPurpose }
        : {
            teachingPurpose,
            followUpReason,
            workloadTreatment,
            effectiveDurationMinutes,
            originalEstimatedMinutes: 30,
            ...(calibrationAttemptId ? { workloadProofAttemptId: calibrationAttemptId } : {}),
            ...(workloadExpiresAt !== undefined ? { workloadExpiresAt } : {}),
          }),
    })

    const binding = options.assessmentPurpose
      ? null
      : buildSessionGenerationQueueBinding({
          studySessionId: sessionId,
          blueprintRevisionId,
          studyPlanRevisionId: planRevisionId,
          primaryObjectiveId,
          sessionRevision: 1,
          sourceSnapshotIds: [primarySourceId],
          purpose: teachingPurpose,
          followUpReason,
          workloadTreatment,
          effectiveDurationMinutes,
          originalEstimatedMinutes: 30,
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
      idempotencyKey: `d11-job-${sessionId}`,
      requestFingerprint: binding ? binding.queueInputDigest : sha256LearnDigest('assessment-job'),
      inputDigest: binding ? binding.queueInputDigest : sha256LearnDigest('assessment-job'),
      ...(binding ? { commandIntentDigest: binding.commandIntentDigest } : {}),
      ...(options.assessmentPurpose ? { assessmentPurpose: options.assessmentPurpose } : {}),
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 1,
      attempts: 0,
      dispatchSupportingSourceSnapshotIds: [primarySourceId],
      providerEnabled: true,
      providerModel: 'openrouter/anthropic/claude-d11-gen',
      providerPolicyVersion: 'learn-v2.session-content-provider.v1',
      createdAt: now,
      updatedAt: now,
    })

    return {
      folderId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      catalogId,
      objective1Id,
      objective2Id,
      primaryObjectiveId,
      src1SnapshotId,
      src1ExcerptId,
      src2SnapshotId,
      src2ExcerptId,
      primarySourceId,
      primaryExcerptId,
      planId,
      planRevisionId,
      sessionId,
      jobId,
      priorExposureId,
      calibrationAttemptId,
      queueCommandIntentDigest: binding?.commandIntentDigest,
      queueInputDigest: binding?.queueInputDigest,
    }
  })

  return { t, owner, graph }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  phaseDControl.enabled = true
  phaseDControl.canvasEnabled = false
  phaseDControl.responses = true
  phaseDControl.treatmentEpoch = null
  phaseDControl.phaseDAdmissionOverride = undefined
  phaseDControl.generateCompletionMock.mockReset()
  phaseDControl.retrieveFolderEvidenceMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('Phase D11: frozen, verified, stage-safe teaching publication', () => {
  test('1. freezes D8 Brief, dispatches generator + independent D9 verifier with zero raw IDs, publishes atomically, and enforces stage/grant-safe v2 projection', async () => {
    const { t, owner, graph } = await seedPhaseDGraph()
    const capturedCalls: GenerateParams[] = []

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      capturedCalls.push(params)
      if (capturedCalls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: {
            goal: { primaryObjective: { alias: string } }
            purpose: string
            workload: { treatment: string, effectiveScheduledMinutes: number }
          }
          primarySources: Array<{ alias: string, excerpt: string }>
        }
        expect(payload.brief.purpose).toBe('first_lesson')
        expect(payload.brief.workload.treatment).toBe('standard')
        expect(payload.primarySources).toHaveLength(1)
        expect(payload.primarySources[0]!.excerpt).toContain('total linear momentum is conserved')
        // Verify zero raw internal DB IDs leaked into generator wire prompt!
        expect(params.messages[1]!.content).not.toContain(OWNER.tokenIdentifier)
        expect(params.messages[1]!.content).not.toContain(String(graph.primaryObjectiveId))
        expect(params.messages[1]!.content).not.toContain(String(graph.primarySourceId))
        expect(params.allowProviderFallbacks).toBe(false)
        expect(params.maxAttempts).toBe(1)
        expect(params.requireZeroDataRetention).toBe(true)
        expect(params.denyProviderDataCollection).toBe(true)
        expect(params.temperature).toBe(0)

        const rawCandidate = makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          includeMermaid: true,
        })
        return makeCompletionResponse('gen-resp-d11-001', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(rawCandidate))
      }

      expect(params.allowProviderFallbacks).toBe(false)
      expect(params.maxAttempts).toBe(1)
      expect(params.requireZeroDataRetention).toBe(true)
      expect(params.denyProviderDataCollection).toBe(true)
      const verJson = buildPassingVerifierContentFromRequest(params)
      return makeCompletionResponse('ver-resp-d11-001', 'openrouter/anthropic/claude-d11-ver', verJson)
    })

    const result = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(result).toMatchObject({ status: 'ready' })
    expect(capturedCalls).toHaveLength(2)

    const persisted = await t.run(async (ctx) => {
      const job = (await ctx.db.get(graph.jobId))!
      const session = (await ctx.db.get(graph.sessionId))!
      const brief = (await ctx.db.get(job.briefSnapshotId!))!
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(20)
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(40)
      const evidenceReady = await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, graph.voidId)
      return { job, session, brief, content, blocks, claims, evidenceReady }
    })

    // Complete frozen execution and provider-request identity distinct from queue intent!
    expect(persisted.job.status).toBe('succeeded')
    expect(persisted.job.commandIntentDigest).toBe(graph.queueCommandIntentDigest)
    expect(persisted.job.inputDigest).toBe(persisted.brief.executionInputDigest)
    expect(persisted.job.inputDigest).not.toBe(persisted.job.commandIntentDigest)
    expect(persisted.job.providerRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(persisted.job.providerRequestDigest).not.toBe(persisted.job.inputDigest)
    expect(persisted.job.providerRequestBytes).toBeGreaterThan(100)
    expect(persisted.job.providerMaxRequestBytes).toBe(48_000)
    expect(persisted.job.providerMaxResponseBytes).toBe(64_000)
    expect(persisted.job.providerTimeoutMs).toBe(90_000)
    expect(persisted.job.providerResponseId).toBe('gen-resp-d11-001')
    expect(persisted.job.verifierRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(persisted.job.verifierResponseId).toBe('ver-resp-d11-001')
    expect(persisted.job.verifierModel).toBe('openrouter/anthropic/claude-d11-ver')
    expect(persisted.job.candidateDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(persisted.job.reconciliationState).toBe('not_required')

    expect(persisted.brief.status).toBe('consumed')
    expect(persisted.brief.sessionContentId).toBe(persisted.content._id)
    expect(persisted.content.contentVersion).toBe(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION)
    expect(persisted.content.proseCoverageVersion).toBe(LEARN_V2_PROSE_COVERAGE_VERSION)
    expect(persisted.content.richContentVersion).toBe(LEARN_RICH_CONTENT_VERSION)
    expect(persisted.content.teachingAvailability).toBe('t0_backed')
    expect(persisted.content.assessmentEligibility).toBe('eligible_t0')
    expect(persisted.content.verificationReceipt?.surfaceVerdictCount).toBe(persisted.blocks.length)
    expect(persisted.evidenceReady).toBe(true)

    // ZERO obsolete block kinds in v2!
    const kinds = persisted.blocks.map(b => b.kind)
    expect(kinds).not.toContain('objective')
    expect(kinds).not.toContain('misconception_feedback')
    expect(kinds).not.toContain('next_review')

    // Stage/grant-safe projection BEFORE startStudySession: only prediction_prompt is released; guides & guide claims withheld!
    const beforeStart = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(beforeStart).not.toBeNull()
    expect(beforeStart && 'surfaces' in beforeStart && beforeStart.surfaces !== undefined).toBe(true)
    if (!beforeStart || !('surfaces' in beforeStart) || !beforeStart.surfaces) throw new Error('Expected v2 projection')
    expect(beforeStart.surfaces.map(s => s.role)).toEqual(['prediction_prompt'])
    expect(beforeStart.withheldSurfaces?.map(s => s.role)).toContain('prediction_guide')
    expect(beforeStart.withheldSurfaces?.map(s => s.role)).toContain('practice_guide')
    expect(beforeStart.withheldSurfaces?.map(s => s.role)).toContain('independent_application_prompt')
    // Claim 1 is exclusive to guides -> MUST NOT leak before guides are granted!
    expect(beforeStart.claims.map(c => c.order)).toEqual([0])
    expect(beforeStart.objectiveMetadata?.title).toBe('Newtonian Inertia')
    expect(beforeStart.scheduleMetadata?.studySessionId).toBe(graph.sessionId)

    // Start the session cleanly (validates post-publish Brief watermark against D5 admission!).
    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: persisted.session.revision,
      expectedContentRevision: persisted.content.revision,
      idempotencyKey: 'd11-start-01',
    })
    expect(started).toMatchObject({
      status: 'in_progress',
      sessionContentId: persisted.content._id,
      sessionContentRevision: 1,
    })

    // Accept prediction response & grant prediction_guide via real D10 public endpoints -> explanation (with Mermaid description), worked A, and practice_prompt (with finalStepSummary stripped!) unlock!
    const predSlotId = await t.run(async (ctx) => {
      const predBlock = persisted.blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const predGuideBlock = persisted.blocks.find(b => b.surfaceRole === 'prediction_guide')!
      const deliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: Date.now() - 1_000,
        learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.primaryObjectiveId,
        studySessionId: graph.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: predBlock.canonicalTextDigest!,
        deliveryReceiptHash: sha256LearnDigest({ predDeliver: '1' }),
        serverTime: Date.now() - 1_000,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.slot-prompt-delivery.v1',
      })
      return await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: Date.now(),
        scopeKind: 'v2',
        learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: graph.planId,
          studyPlanRevisionId: graph.planRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: graph.sessionId,
          sessionRevision: persisted.session.revision + 1,
          sessionContentId: persisted.content._id,
          contentRevision: 1,
          contentInputDigest: persisted.content.inputDigest!,
          generatorVersion: persisted.content.generatorVersion!,
        },
        stage: 'prediction',
        slotKey: 'formative:prediction:1',
        blockId: predBlock.surfaceId!,
        targetObjectiveId: graph.primaryObjectiveId,
        targetRole: 'primary_objective',
        formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        promptDigest: predBlock.canonicalTextDigest!,
        promptRevision: 1,
        guideDigest: predGuideBlock.canonicalTextDigest!,
        guideRevision: 1,
        deliveryExposureId,
        revision: 1,
        status: 'open',
        confidenceRequested: false,
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        promptSurfaceRole: 'prediction_prompt',
        guideSurfaceRole: 'prediction_guide',
        responseFormatVersion: 'learn-v2.short-text.v1',
        evidenceStatus: 'available',
      })
    })
    const acceptRes = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'd11-pred-accept-0001',
      response: {
        target: { responseSlotId: predSlotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Total momentum stays constant because internal forces cancel.' },
      },
    })
    expect(acceptRes, JSON.stringify(acceptRes)).toMatchObject({ kind: 'accepted' })
    const grantRes = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'd11-pred-grant-0001',
      responseSlotId: predSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(grantRes.status).toBe('granted')

    const afterPredictionGrant = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(afterPredictionGrant && 'surfaces' in afterPredictionGrant && afterPredictionGrant.surfaces !== undefined).toBe(true)
    if (!afterPredictionGrant || !('surfaces' in afterPredictionGrant) || !afterPredictionGrant.surfaces) throw new Error('Expected v2 projection')
    const releasedRoles = afterPredictionGrant.surfaces.map(s => s.role)
    expect(releasedRoles).toContain('prediction_guide')
    expect(releasedRoles).toContain('explanation_body')
    expect(releasedRoles).toContain('worked_example_body')
    expect(releasedRoles).toContain('practice_prompt')
    // practice_guide and independent_application_prompt remain WITHHELD!
    expect(releasedRoles).not.toContain('practice_guide')
    expect(releasedRoles).not.toContain('independent_application_prompt')

    // Mermaid description + plainText preserved on explanation_body!
    const explanation = afterPredictionGrant.surfaces.find(s => s.role === 'explanation_body')!
    const mermaidSeg = explanation.body.segments.find(seg => seg.kind === 'mermaid')
    expect(mermaidSeg && mermaidSeg.kind === 'mermaid' ? mermaidSeg.description : '').toContain('Flowchart showing initial momentum')
    expect(explanation.plainText).toContain('Flowchart showing initial momentum')

    // practice_prompt strictly strips finalStepSummary before practice acceptance!
    const practicePrompt = afterPredictionGrant.surfaces.find(s => s.role === 'practice_prompt')!
    expect(practicePrompt.fadedPracticePrompt).toEqual({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
    })
    expect(JSON.stringify(practicePrompt)).not.toContain('Divide the combined momentum 18 kg m/s')
    const practiceBlock = afterPredictionGrant.blocks.find(b => 'surfaceRole' in b && b.surfaceRole === 'practice_prompt')
    expect(practiceBlock && 'fadedPracticeJson' in practiceBlock ? practiceBlock.fadedPracticeJson ?? '' : '').not.toContain('finalStepSummary')
  })

  test('2. rejects obsolete kinds, invalid Mermaid, and faded practice leaking finalStepSummary BEFORE verifier dispatch', async () => {
    const cases: Array<{
      name: string
      mutateCandidate: (cand: ReturnType<typeof makeStandardV2Candidate>) => unknown
    }> = [
      {
        name: 'obsolete objective surface role',
        mutateCandidate: cand => ({
          ...cand,
          surfaces: [
            ...cand.surfaces,
            { ...cand.surfaces[0], surfaceId: 'surf_obsolete', role: 'objective' },
          ],
        }),
      },
      {
        name: 'mermaid missing required description',
        mutateCandidate: (cand) => {
          const surfaces = cand.surfaces.map(s =>
            s.role === 'explanation_body'
              ? {
                  ...s,
                  body: {
                    version: LEARN_RICH_CONTENT_VERSION,
                    segments: [{
                      kind: 'mermaid',
                      source: 'flowchart LR\n  A --> B',
                      description: '',
                      claimOrders: [0],
                    }],
                  },
                  canonicalText: undefined,
                  canonicalTextDigest: undefined,
                }
              : s,
          )
          return { ...cand, surfaces }
        },
      },
      {
        name: 'practice_prompt leaks omitted finalStepSummary',
        mutateCandidate: (cand) => {
          const surfaces = cand.surfaces.map(s =>
            s.role === 'practice_prompt'
              ? {
                  ...s,
                  body: makeMarkdownBody(
                    'Faded Practice P: Divide the combined momentum 18 kg m/s by the 6 kg total mass to obtain 3 m/s (alpha).',
                    [0],
                  ),
                  canonicalText: undefined,
                  canonicalTextDigest: undefined,
                }
              : s,
          )
          return { ...cand, surfaces }
        },
      },
    ]

    for (const tc of cases) {
      phaseDControl.generateCompletionMock.mockReset()
      const { t, graph } = await seedPhaseDGraph()
      phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        const base = makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
        })
        return makeCompletionResponse('gen-invalid-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(tc.mutateCandidate(base)))
      })

      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        expectedRevision: 1,
      })
      expect(res.status, tc.name).toBe('generation_failed')
      // Verifier was NEVER called because canonicalization/syntax validation rejected first!
      expect(phaseDControl.generateCompletionMock, tc.name).toHaveBeenCalledTimes(1)

      const state = await t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
          .take(5)
        const session = (await ctx.db.get(graph.sessionId))!
        return { contents, session }
      })
      expect(state.contents, tc.name).toHaveLength(0)
      expect(state.session.status, tc.name).toBe('generation_failed')
    }
  })

  test('3. propagates compact 15m calibrated workload into actual generation request and blocks expired compact credit', async () => {
    // Part A: valid compact 15m session reaches generation payload and publishes compact lesson
    const { t, graph } = await seedPhaseDGraph({ withCompactCalibration: true, compactExpired: false })
    let observedWorkload: { treatment: string, effectiveScheduledMinutes: number } | null = null

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: {
            goal: { primaryObjective: { alias: string } }
            workload: { treatment: string, effectiveScheduledMinutes: number }
          }
          primarySources: Array<{ alias: string }>
        }
        observedWorkload = payload.brief.workload
        const cand = makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'calibration_compact',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'compact',
        })
        return makeCompletionResponse('gen-compact-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(cand))
      }
      return makeCompletionResponse('ver-compact-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'ready' })
    expect(observedWorkload).toMatchObject({
      treatment: 'calibration_compact',
      effectiveScheduledMinutes: 15,
    })

    const sessionAfter = await t.run(ctx => ctx.db.get(graph.sessionId))
    expect(sessionAfter?.workloadTreatment).toBe('calibration_compact')
    expect(sessionAfter?.effectiveDurationMinutes).toBe(15)

    // Part B: expired compact credit denies dispatch BEFORE any provider call!
    phaseDControl.generateCompletionMock.mockReset()
    const expired = await seedPhaseDGraph({ withCompactCalibration: true, compactExpired: true })
    const expiredRes = await expired.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expired.graph.jobId,
      expectedRevision: 1,
    })
    expect(expiredRes.status).toBe('blocked')
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(0)
    const expiredJob = await expired.t.run(ctx => ctx.db.get(expired.graph.jobId))
    expect(expiredJob?.status).toBe('blocked')
    expect(expiredJob?.terminalReason).toBe('calibration_credit_expired')
  })

  test('4. selects disjoint retrieval target + evidence group and keeps assessment-only sessions off Brief/teaching generation', async () => {
    // Part A: disjoint primary (obj2 -> src2) vs retrieval (obj1 -> src1)
    const { t, graph } = await seedPhaseDGraph({
      withSecondObjectiveAndPriorExposure: true,
      teachingPurpose: 'continuing_lesson',
    })

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: {
            goal: { primaryObjective: { alias: string } }
            retrievalTarget: { status: string, objectiveAlias?: string, priorDeliveryRef?: { exposureAlias: string } }
          }
          primarySources: Array<{ alias: string }>
          retrievalSources: Array<{ alias: string }>
        }
        expect(payload.brief.retrievalTarget.status).toBe('selected')
        expect(payload.primarySources).toHaveLength(1)
        expect(payload.retrievalSources).toHaveLength(1)
        expect(payload.primarySources[0]!.alias).not.toBe(payload.retrievalSources[0]!.alias)

        const cand = makeStandardV2Candidate({
          purpose: 'continuing_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrieval: {
            objectiveAlias: payload.brief.retrievalTarget.objectiveAlias!,
            sourceAlias: payload.retrievalSources[0]!.alias,
            exposureAlias: payload.brief.retrievalTarget.priorDeliveryRef!.exposureAlias,
          },
          variantTag: 'disjoint',
        })
        return makeCompletionResponse('gen-ret-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(cand))
      }
      return makeCompletionResponse('ver-ret-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const retRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(retRes).toMatchObject({ status: 'ready' })

    const retState = await t.run(async (ctx) => {
      const links = await ctx.db.query('studySessionRetrievalObjectives')
        .withIndex('by_userId_and_studySessionId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .take(5)
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      return { links, content }
    })
    expect(retState.links).toHaveLength(1)
    expect(retState.links[0]!.objectiveId).toBe(graph.objective1Id)
    expect(retState.content.retrievalApplicability).toBe('selected')
    expect(retState.content.verificationReceipt?.retrievalTargetVerified).toBe(true)

    // Part B: assessment-only session (measurement_cold) stays on Phase C validated-item path, NEVER freezes a Brief, and NEVER calls teaching generator!
    phaseDControl.generateCompletionMock.mockReset()
    const cold = await seedPhaseDGraph({ assessmentPurpose: 'measurement_cold' })
    await expect(cold.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: cold.graph.jobId,
      expectedRevision: 1,
    })).rejects.toThrow('assessment_opportunity_unavailable')
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(0)
    const coldBriefs = await cold.t.run(ctx =>
      ctx.db.query('learnLearnerBriefSnapshots')
        .withIndex('by_userId_and_studySessionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', cold.graph.sessionId))
        .take(5),
    )
    expect(coldBriefs).toHaveLength(0)
  })

  test('5. accepts valid error-targeted remediation and rejects encouragement-wrapper / failed-case reuse atomically', async () => {
    // First publish an initial v2 lesson to serve as predecessor teaching.
    const { t, graph } = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-init-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'pred',
          caseAliases: { worked: 'case_pred_a', practice: 'case_pred_p', application: 'case_pred_b' },
        })))
      }
      return makeCompletionResponse('ver-init-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const initRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(initRes).toMatchObject({ status: 'ready' })

    const seedRemediationSession = async (label: string) => {
      return await t.run(async (ctx) => {
        const now = Date.now()
        const priorContent = (await ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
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
          idempotencyKey: `rem-basis-${label}`,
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
          scheduledStartAt: now + 120_000,
          scheduledEndAt: now + 1_920_000,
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
          idempotencyKey: `d11-rem-${label}`,
          requestFingerprint: binding.queueInputDigest,
          inputDigest: binding.queueInputDigest,
          commandIntentDigest: binding.commandIntentDigest,
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1,
          attempts: 0,
          dispatchSupportingSourceSnapshotIds: [graph.primarySourceId],
          providerEnabled: true,
          providerModel: 'openrouter/anthropic/claude-d11-gen',
          providerPolicyVersion: 'learn-v2.session-content-provider.v1',
          createdAt: now,
          updatedAt: now,
        })
        return { remSessionId, remJobId, basisAttemptId }
      })
    }

    // Subcase A: Encouragement wrapper around unchanged predecessor explanation -> REJECTED before verifier!
    phaseDControl.generateCompletionMock.mockReset()
    const badRem = await seedRemediationSession('bad-wrapper')
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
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
      const failedCaseAlias = payload.brief.remediationDirective.priorInstructionRef?.failedCaseAlias ?? 'case_pred_b'
      const wrapperCandidate = makeStandardV2Candidate({
        purpose: 'remediation',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        variantTag: 'rembad',
        caseAliases: { worked: 'case_rembad_a', practice: 'case_rembad_p', application: 'case_rembad_b' },
        // Trivially adds encouragement wrapper to the exact predecessor explanation!
        overrideExplanation: 'Great effort! Let us review this again: In an isolated collision (pred), internal impulse pairs cancel so total momentum remains invariant.',
        remediationManifest: {
          basisAttemptId: payload.brief.remediationDirective.basisAlias,
          repairStrategy: payload.brief.remediationDirective.repairStrategy,
          failedCaseAlias,
          changedSurfaceRoles: ['explanation_body', 'worked_example_body'],
          changedClaimOrders: [0],
          changeSummary: 'Encouragement rephrase of explanation.',
        },
      })
      return makeCompletionResponse('gen-rem-bad', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(wrapperCandidate))
    })
    const badRemRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: badRem.remJobId,
      expectedRevision: 1,
    })
    const badRemCheck = await t.run(async (ctx) => ({
      job: await ctx.db.get(badRem.remJobId),
      contents: await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', badRem.remSessionId))
        .take(5),
    }))
    expect(badRemRes.status, `terminalReason=${badRemCheck.job?.terminalReason}`).toBe('generation_failed')
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(1)
    expect(badRemCheck.job?.terminalReason).toBe('remediation_change_unverified')
    expect(badRemCheck.contents).toHaveLength(0)

    // Subcase B: Substantively changed causal-repair remediation with fresh cases -> atomically published!
    phaseDControl.generateCompletionMock.mockReset()
    const goodRem = await seedRemediationSession('good-repair')
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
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
        const failedCaseAlias = payload.brief.remediationDirective.priorInstructionRef?.failedCaseAlias ?? 'case_pred_b'
        const repairedCandidate = makeStandardV2Candidate({
          purpose: 'remediation',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'repaired',
          caseAliases: { worked: 'case_rep_a2', practice: 'case_rep_p2', application: 'case_rep_b2' },
          overrideExplanation: 'Contrast internal contact impulses against external friction: reversing cause and effect occurs when external impulses are ignored while checking whether momentum stays conserved.',
          overrideWorked: 'Worked Repair Case A2: Two billiard spheres (1.2 kg at 3 m/s and 0.8 kg at rest) bounce on a leveled slate table with zero net horizontal external force, preserving 3.6 kg m/s total momentum.',
          overridePracticePrompt: 'Faded Repair Practice P2: A 12 kg rail cart moving east at 2.5 m/s locks onto a stationary 8 kg hopper on greased tracks. Part A records initial system momentum as 30 kg m/s; Part B sums the coupled mass to 20 kg. Solve Part C for the coupled eastward velocity.',
          overrideFinalStepSummary: 'Divide 30 kg m/s initial eastward momentum by 20 kg combined mass to get 1.5 m/s.',
          overrideApplication: 'Fresh Application B2: A 900 kg lunar rover moving at 2.4 m/s couples with a stationary 300 kg cargo trailer on frictionless maglev tracks. Determine the coupled speed and explain why external force absence is necessary.',
          remediationManifest: {
            basisAttemptId: payload.brief.remediationDirective.basisAlias,
            repairStrategy: payload.brief.remediationDirective.repairStrategy,
            failedCaseAlias,
            changedSurfaceRoles: ['explanation_body', 'worked_example_body', 'practice_prompt', 'independent_application_prompt'],
            changedClaimOrders: [0],
            changeSummary: 'Contrasts internal impulses vs external friction using brand-new billiard, curling, and lunar rover cases.',
          },
        })
        return makeCompletionResponse('gen-rem-good', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(repairedCandidate))
      }
      return makeCompletionResponse('ver-rem-good', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const goodRemRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: goodRem.remJobId,
      expectedRevision: 1,
    })
    const goodRemCheck = await t.run(ctx => ctx.db.get(goodRem.remJobId))
    expect(goodRemRes, `calls=${phaseDControl.generateCompletionMock.mock.calls.length} reason=${goodRemCheck?.terminalReason}`).toMatchObject({ status: 'ready' })
    const remContent = await t.run(ctx =>
      ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', goodRem.remSessionId))
        .unique(),
    )
    expect(remContent?.verificationReceipt?.remediationChangeVerified).toBe(true)

    // Subcase C: Reusing the failed predecessor case alias on independent_application_prompt -> REJECTED before verifier!
    phaseDControl.generateCompletionMock.mockReset()
    const reuseRem = await seedRemediationSession('reuse-failed-case')
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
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
      const failedCaseAlias = payload.brief.remediationDirective.priorInstructionRef?.failedCaseAlias ?? 'case_pred_b'
      const reusedCandidate = makeStandardV2Candidate({
        purpose: 'remediation',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        variantTag: 'reused',
        caseAliases: { worked: 'case_reuse_a', practice: 'case_reuse_p', application: failedCaseAlias },
        overrideExplanation: 'Distinct diagnostic explanation contrasting internal versus external net forces.',
        overrideWorked: 'Distinct worked case: a 7 kg buoy drifting at 4 m/s docks with a 1 kg sensor pod.',
        overridePracticePrompt: 'Distinct faded practice: a 5 kg puck sliding at 8 m/s couples with a 5 kg puck; initial momentum is 40 kg m/s and total mass is 10 kg. Find the coupled speed.',
        overrideFinalStepSummary: 'Divide 40 kg m/s by 10 kg to obtain 4 m/s.',
        remediationManifest: {
          basisAttemptId: payload.brief.remediationDirective.basisAlias,
          repairStrategy: payload.brief.remediationDirective.repairStrategy,
          failedCaseAlias,
          changedSurfaceRoles: ['explanation_body', 'worked_example_body'],
          changedClaimOrders: [0],
          changeSummary: 'Attempts to reuse the failed application case alias.',
        },
      })
      return makeCompletionResponse('gen-rem-reuse', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(reusedCandidate))
    })
    const reuseRemRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: reuseRem.remJobId,
      expectedRevision: 1,
    })
    expect(reuseRemRes.status).toBe('generation_failed')
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(1)
    const reuseRemCheck = await t.run(async (ctx) => ({
      job: await ctx.db.get(reuseRem.remJobId),
      contents: await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', reuseRem.remSessionId))
        .take(5),
    }))
    expect(reuseRemCheck.job?.terminalReason).toBe('remediation_change_unverified')
    expect(reuseRemCheck.contents).toHaveLength(0)
  })

  test('6. leaves ZERO partial rows on unknown coverage verdict, failed entailment, generator self-verdict, or reserved holdout collision', async () => {
    const scenarios = [
      { name: 'unknown surface verdict', verifierOverrides: { surfaceDecision: 'unknown' as const }, sameId: false },
      { name: 'not_entailed verdict', verifierOverrides: { entailmentDecision: 'not_entailed' as const }, sameId: false },
      { name: 'generator self-verdict', verifierOverrides: {}, sameId: true },
    ]

    for (const scenario of scenarios) {
      phaseDControl.generateCompletionMock.mockReset()
      const { t, graph } = await seedPhaseDGraph()
      phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
        if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
          const payload = JSON.parse(params.messages[1]!.content) as {
            brief: { goal: { primaryObjective: { alias: string } } }
            primarySources: Array<{ alias: string }>
          }
          const cand = makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
          })
          return makeCompletionResponse('gen-atomic-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(cand))
        }
        return makeCompletionResponse(
          scenario.sameId ? 'gen-atomic-1' : 'ver-atomic-1',
          'openrouter/anthropic/claude-d11-ver',
          buildPassingVerifierContentFromRequest(params, scenario.verifierOverrides),
        )
      })

      const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        expectedRevision: 1,
      })
      expect(res.status, scenario.name).not.toBe('ready')

      const leftovers = await t.run(async (ctx) => ({
        contents: await ctx.db.query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
          .take(5),
        blocks: await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier))
          .take(5),
        claims: await ctx.db.query('sessionContentClaims')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier))
          .take(5),
        supports: await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', OWNER.tokenIdentifier))
          .take(5),
        session: await ctx.db.get(graph.sessionId),
      }))
      expect(leftovers.contents, scenario.name).toHaveLength(0)
      expect(leftovers.blocks, scenario.name).toHaveLength(0)
      expect(leftovers.claims, scenario.name).toHaveLength(0)
      expect(leftovers.supports, scenario.name).toHaveLength(0)
      expect(leftovers.session?.status, scenario.name).not.toBe('ready')
    }

    // Subcase D: Reserved measurement case collision blocked by symmetric holdout gate!
    phaseDControl.generateCompletionMock.mockReset()
    const reservedAppText = 'Independent Application B (collision): An orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition that justifies momentum conservation.'
    const compareSpy = vi.spyOn(measurementItemAdapters, 'compare').mockResolvedValue({
      decision: 'pass',
      coverage: 'complete',
    })
    const holdout = await seedPhaseDGraph({ withReservedCaseText: reservedAppText })
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      const cand = makeStandardV2Candidate({
        purpose: 'first_lesson',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        variantTag: 'collision',
      })
      return makeCompletionResponse('gen-holdout-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(cand))
    })
    const holdoutRes = await holdout.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: holdout.graph.jobId,
      expectedRevision: 1,
    })
    compareSpy.mockRestore()
    expect(holdoutRes.status).not.toBe('ready')
    const holdoutContents = await holdout.t.run(ctx =>
      ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', holdout.graph.sessionId))
        .take(5),
    )
    expect(holdoutContents).toHaveLength(0)
  })

  test('7. denies stale dispatch/commit races, fences late callbacks, rechecks immediate deletion, and hardens content evidence readiness', async () => {
    // Subcase A: Source excerpt purged between begin and dispatch -> dispatch denied (0 provider calls) + Brief invalidated!
    const stale = await seedPhaseDGraph()
    const lease = await stale.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: stale.graph.jobId,
      expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error('Expected lease')
    const begun = await stale.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: stale.graph.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: lease.revision,
    })
    expect(begun.status).toBe('running')

    // Purge source excerpt BEFORE dispatch!
    await stale.t.run(ctx => ctx.db.patch(stale.graph.primaryExcerptId, { evidencePurgedAt: Date.now() }))
    const staleMark = await stale.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: stale.graph.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      providerRequestDigest: sha256LearnDigest('wire-req-1'),
      briefPayloadDigest: sha256LearnDigest('brief-payload-1'),
      providerRequestBytes: 1024,
    })
    expect(staleMark).toEqual({ status: 'stale', reason: 'stale_brief_input' })

    const afterPurgeDispatch = await stale.t.run(async (ctx) => {
      const job = (await ctx.db.get(stale.graph.jobId))!
      const brief = (await ctx.db.get(job.briefSnapshotId!))!
      return { job, brief }
    })
    expect(afterPurgeDispatch.job.status).toBe('blocked')
    expect(afterPurgeDispatch.job.terminalReason).toBe('stale_brief_input')
    expect(afterPurgeDispatch.brief.status).toBe('invalidated')

    // Subcase B: Concurrent catalog revision bump before commit denies publication + late callback fencing!
    const race = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-race-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
        })))
      }
      // Simulate concurrent catalogue publication right during verifier call!
      await race.t.run(ctx => ctx.db.patch(race.graph.catalogId!, { catalogRevision: 2, historyCoverageWatermark: 'wm-concurrent-2' }))
      return makeCompletionResponse('ver-race-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const raceRes = await race.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: race.graph.jobId,
      expectedRevision: 1,
    })
    expect(raceRes.status).toBe('blocked')
    const raceState = await race.t.run(async (ctx) => ({
      job: await ctx.db.get(race.graph.jobId),
      contents: await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', race.graph.sessionId))
        .take(5),
    }))
    expect(raceState.job?.terminalReason).toBe('stale_brief_input')
    expect(raceState.contents).toHaveLength(0)

    // Subcase C: Late callback with mismatched providerRequestDigest is fenced cleanly (zero writes)!
    const fence = await seedPhaseDGraph()
    const fenceLease = await fence.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: fence.graph.jobId,
      expectedRevision: 1,
    })
    if (fenceLease.kind !== 'leased') throw new Error('Expected lease')
    const fenceBegun = await fence.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: fence.graph.jobId,
      leaseToken: fenceLease.leaseToken,
      expectedRevision: fenceLease.revision,
    })
    const wireDigest = sha256LearnDigest('expected-wire-digest')
    await fence.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: fence.graph.jobId,
      leaseToken: fenceLease.leaseToken,
      expectedRevision: fenceBegun.revision,
      providerRequestDigest: wireDigest,
      briefPayloadDigest: sha256LearnDigest('expected-brief-payload'),
      providerRequestBytes: 2048,
    })
    await expect(fence.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: fence.graph.jobId,
      leaseToken: fenceLease.leaseToken,
      expectedRevision: fenceBegun.revision,
      providerResponseId: 'late-resp-1',
      providerResponseModel: 'openrouter/anthropic/claude-d11-gen',
      providerRequestDigest: sha256LearnDigest('wrong-late-digest'),
    })).rejects.toThrow('Session-content lease unavailable')

    // Subcase D & E: Immediate deletion recheck + learnV2ContentEvidenceReady rejects teaching_only_t1_t2 & tampered receipt!
    phaseDControl.generateCompletionMock.mockReset()
    const del = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-del-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
        })))
      }
      return makeCompletionResponse('ver-del-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const delPub = await del.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: del.graph.jobId,
      expectedRevision: 1,
    })
    expect(delPub).toMatchObject({ status: 'ready' })

    const checks = await del.t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', del.graph.sessionId))
        .unique())!
      const t0Ready = await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, del.graph.voidId)
      // Teaching-only T1/T2 must NEVER pass T0 evidence readiness!
      const t1OnlyReady = await isLearnV2ContentEvidenceReady(
        ctx,
        OWNER.tokenIdentifier,
        { ...content, teachingAvailability: 'teaching_only_t1_t2', assessmentEligibility: 'ineligible_no_t0' },
        del.graph.voidId,
      )
      // Tampered verificationReceipt digest must NEVER pass!
      const tamperedReceiptReady = await isLearnV2ContentEvidenceReady(
        ctx,
        OWNER.tokenIdentifier,
        {
          ...content,
          verificationReceipt: {
            ...content.verificationReceipt!,
            receiptDigest: sha256LearnDigest('tampered'),
          },
        },
        del.graph.voidId,
      )
      // Deleting the owning folder immediately denies readiness & getSessionContent!
      await ctx.db.delete(del.graph.folderId)
      const afterFolderDeleteReady = await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, del.graph.voidId)
      return { t0Ready, t1OnlyReady, tamperedReceiptReady, afterFolderDeleteReady }
    })
    expect(checks.t0Ready).toBe(true)
    expect(checks.t1OnlyReady).toBe(false)
    expect(checks.tamperedReceiptReady).toBe(false)
    expect(checks.afterFolderDeleteReady).toBe(false)
    expect(await del.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: del.graph.sessionId })).toBeNull()
  })

  test('8. preserves reconciliation_required on unknown outcomes, forbids shortcut retries, enforces shared 2-lease budget, and reuses exact frozen input on pre-dispatch retry', async () => {
    // Subcase A: Unknown post-dispatch generator failure -> reconciliation_required, new key cannot bypass or shortcut!
    const unk = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockRejectedValueOnce(
      Object.assign(new Error('Upstream timeout after send'), { aiGatewayFailureKind: 'outcome_unknown', statusCode: 504 }),
    )
    const unkRes = await unk.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: unk.graph.jobId,
      expectedRevision: 1,
    })
    expect(unkRes.status).toBe('blocked')

    const unkState = await unk.t.run(async (ctx) => ({
      job: (await ctx.db.get(unk.graph.jobId))!,
      session: (await ctx.db.get(unk.graph.sessionId))!,
    }))
    expect(unkState.job.status).toBe('blocked')
    expect(unkState.job.terminalReason).toBe('reconciliation_required')
    expect(unkState.job.reconciliationState).toBe('required')
    expect(unkState.job.providerRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)

    // Retry with a brand-new idempotencyKey MUST be rejected (provider_outcome_reviewed_no_candidate without reconciliation record forbidden)!
    await expect(unk.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: unk.graph.sessionId,
      expectedSessionRevision: unkState.session.revision,
      idempotencyKey: 'd11-shortcut-attempt-new-key',
    })).rejects.toThrow('shortcut_forbidden')
    // Confirm prior job was NOT mutated to provider_outcome_reviewed_no_candidate!
    expect((await unk.t.run(ctx => ctx.db.get(unk.graph.jobId)))?.terminalReason).toBe('reconciliation_required')

    // Subcase B: Authorized reconciliation record allows ONE linked replacement (fencing prior job first) and respects shared 2-lease bound!
    await unk.t.run(ctx => ctx.db.patch(unk.graph.jobId, {
      reconciliationState: 'reconciled_no_candidate',
      reconciliationRecordDigest: sha256LearnDigest('auth-reconcile-record-1'),
    }))
    const replaced = await unk.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: unk.graph.sessionId,
      expectedSessionRevision: unkState.session.revision,
      idempotencyKey: 'd11-authorized-replacement-1',
    })
    expect(replaced.status).toBe('pending')
    const afterReplace = await unk.t.run(async (ctx) => ({
      oldJob: (await ctx.db.get(unk.graph.jobId))!,
      newJob: (await ctx.db.get(replaced.jobId))!,
    }))
    expect(afterReplace.oldJob.status).toBe('failed')
    expect(afterReplace.oldJob.terminalReason).toBe('provider_outcome_reviewed_no_candidate')
    expect(afterReplace.oldJob.revision).toBe(unkState.job.revision + 1)
    expect(afterReplace.newJob.attempts).toBe(1) // Shared dispatch accounting carried forward!
    expect(afterReplace.newJob.briefSnapshotId).toBe(unkState.job.briefSnapshotId)

    // Exhaust the 2nd lease with definite failure -> new idempotency key CANNOT reset budget!
    phaseDControl.generateCompletionMock.mockRejectedValueOnce(
      Object.assign(new Error('Pre-dispatch config error'), { aiGatewayFailureKind: 'not_dispatched', statusCode: 503 }),
    )
    const secondFail = await unk.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: replaced.jobId,
      expectedRevision: 1,
    })
    expect(secondFail.status).toBe('generation_failed')
    const sessionAfterExhaust = (await unk.t.run(ctx => ctx.db.get(unk.graph.sessionId)))!
    await expect(unk.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: unk.graph.sessionId,
      expectedSessionRevision: sessionAfterExhaust.revision,
      idempotencyKey: 'd11-budget-reset-attempt-key-3',
    })).rejects.toThrow('key_cannot_reset_budget')

    // Subcase C: Expired running verifier lease recovered by recoverExpiredSessionContentJobs -> reconciliation_required!
    const expVer = await seedPhaseDGraph()
    const l1 = await expVer.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expVer.graph.jobId,
      expectedRevision: 1,
    })
    if (l1.kind !== 'leased') throw new Error('Expected lease')
    const b1 = await expVer.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expVer.graph.jobId,
      leaseToken: l1.leaseToken,
      expectedRevision: l1.revision,
    })
    const dWire = sha256LearnDigest('exp-ver-wire')
    await expVer.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expVer.graph.jobId,
      leaseToken: l1.leaseToken,
      expectedRevision: b1.revision,
      providerRequestDigest: dWire,
      briefPayloadDigest: sha256LearnDigest('exp-ver-brief'),
      providerRequestBytes: 1000,
    })
    const expVerJobBeforeResp = (await expVer.t.run(ctx => ctx.db.get(expVer.graph.jobId)))!
    await expVer.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expVer.graph.jobId,
      leaseToken: l1.leaseToken,
      expectedRevision: b1.revision,
      providerResponseId: 'gen-exp-ver-01',
      providerResponseModel: expVerJobBeforeResp.providerModel ?? 'openrouter/anthropic/claude-d11',
      providerRequestDigest: dWire,
    })
    await expVer.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expVer.graph.jobId,
      leaseToken: l1.leaseToken,
      expectedRevision: b1.revision,
      providerRequestDigest: dWire,
      candidateDigest: sha256LearnDigest('exp-ver-cand'),
      verifierRequestDigest: sha256LearnDigest('exp-ver-req'),
      verifierModel: 'openrouter/anthropic/claude-d11-ver',
    })
    vi.setSystemTime(Date.now() + 6 * 60_000)
    const recovered = await expVer.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(recovered.blocked).toBe(1)
    const recoveredJob = (await expVer.t.run(ctx => ctx.db.get(expVer.graph.jobId)))!
    expect(recoveredJob.status).toBe('blocked')
    expect(recoveredJob.terminalReason).toBe('reconciliation_required')
    expect(recoveredJob.reconciliationState).toBe('required')
    expect(recoveredJob.verifierRequestDigest).toBe(sha256LearnDigest('exp-ver-req'))
    expect(recoveredJob.candidateDigest).toBe(sha256LearnDigest('exp-ver-cand'))

    // Subcase D: Definite pre-dispatch failure reuses EXACT same frozen Brief on retry and succeeds on attempt 2!
    phaseDControl.generateCompletionMock.mockReset()
    const pre = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockRejectedValueOnce(
      Object.assign(new Error('Gateway unavailable before send'), { aiGatewayFailureKind: 'not_dispatched', statusCode: 503 }),
    )
    const fail1 = await pre.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: pre.graph.jobId,
      expectedRevision: 1,
    })
    expect(fail1.status).toBe('generation_failed')
    const beforePreRetry = await pre.t.run(async (ctx) => {
      const job = (await ctx.db.get(pre.graph.jobId))!
      const brief = (await ctx.db.get(job.briefSnapshotId!))!
      const session = (await ctx.db.get(pre.graph.sessionId))!
      return { job, brief, session }
    })
    expect(beforePreRetry.job.reconciliationState).toBe('not_required')

    const retryPre = await pre.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: pre.graph.sessionId,
      expectedSessionRevision: beforePreRetry.session.revision,
      idempotencyKey: 'd11-pre-dispatch-retry-1',
    })
    expect(retryPre.status).toBe('pending')

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 2) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-pre-retry-2', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
        })))
      }
      return makeCompletionResponse('ver-pre-retry-2', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const retryRun = await pre.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retryPre.jobId,
      expectedRevision: 1,
    })
    expect(retryRun).toMatchObject({ status: 'ready' })
    const afterPreRetry = await pre.t.run(async (ctx) => {
      const retryJob = (await ctx.db.get(retryPre.jobId))!
      const brief = (await ctx.db.get(retryJob.briefSnapshotId!))!
      return { retryJob, brief }
    })
    // Reused the EXACT SAME frozen Brief snapshot ID & briefDigest!
    expect(afterPreRetry.retryJob.briefSnapshotId).toBe(beforePreRetry.brief._id)
    expect(afterPreRetry.brief.briefDigest).toBe(beforePreRetry.brief.briefDigest)
    expect(afterPreRetry.brief.status).toBe('consumed')
    expect(afterPreRetry.retryJob.attempts).toBe(2)
  })

  test('9. preserves 100% legacy v1 generation and zero Brief writes when Phase D flags are default-off', async () => {
    phaseDControl.enabled = false
    phaseDControl.canvasEnabled = false
    phaseDControl.responses = false

    const { t, graph } = await seedPhaseDGraph({ withCatalog: false })
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          sources: Array<{ alias: string }>
          requiredBlockKinds: string[]
        }
        expect(payload.requiredBlockKinds).toContain('objective')
        expect(payload.requiredBlockKinds).toContain('misconception_feedback')
        expect(payload.requiredBlockKinds).toContain('next_review')
        return makeCompletionResponse('gen-v1-off', 'openrouter/anthropic/claude-d11-gen', JSON.stringify({
          version: 'learn-v2.session-content.v1',
          generatorVersion: 'legacy-v1-test',
          assessmentRubric: STANDARD_RUBRIC,
          blocks: payload.requiredBlockKinds.map((kind, order) => ({
            order,
            kind,
            content: `Legacy ${kind} content`,
            claimOrders: [0],
          })),
          claims: [{
            order: 0,
            claim: 'Total linear momentum stays conserved in an isolated system.',
            supportSourceSnapshotIds: [payload.sources[0]!.alias],
          }],
        }))
      }
      const user = JSON.parse(params.messages[1]!.content) as {
        pairs: Array<{ claimOrder: number, sourceSnapshotId: string, sourceExcerptId: string }>
      }
      return makeCompletionResponse('ver-v1-off', 'openrouter/anthropic/claude-d11-ver', JSON.stringify({
        version: 'learn-v2.entailment.v2',
        decisions: user.pairs.map(p => ({
          claimOrder: p.claimOrder,
          sourceSnapshotId: p.sourceSnapshotId,
          sourceExcerptId: p.sourceExcerptId,
          decision: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.91,
        })),
      }))
    })

    const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'ready' })

    const offState = await t.run(async (ctx) => ({
      briefs: await ctx.db.query('learnLearnerBriefSnapshots')
        .withIndex('by_userId_and_studySessionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .take(5),
      content: await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique(),
    }))
    expect(offState.briefs).toHaveLength(0)
    expect(offState.content?.contentVersion).toBeUndefined()
  })

  test('10. P0-1: treatment *InTx dispatch requires frozen digests on Brief-backed jobs and commit never falls through to v1 or consumes Brief unverified', async () => {
    const { t, graph } = await seedPhaseDGraph()
    const treatmentStamp = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'd11.test.epoch.v1',
      digest: sha256LearnDigest({ epochId: 'd11.test.epoch.v1' }),
    }
    const treatmentGuard: InternalTeachingContinuationGuard = {
      resolveInternal: () => ({ allowed: true, patch: { teachingExecutionRef: treatmentStamp } }),
      hasPilotScope: () => false,
    }

    await t.run(async (ctx) => {
      await ctx.db.patch(graph.voidId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.blueprintRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.planRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.sessionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.jobId, { teachingExecutionRef: treatmentStamp })
    })

    const leased = await t.run(ctx => leaseSessionContentGenerationInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    }, treatmentGuard))
    expect(leased.kind).toBe('leased')
    if (leased.kind !== 'leased') throw new Error('Expected treatment lease')

    const begun = await t.run(ctx => beginSessionContentGenerationInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: leased.leaseToken,
      expectedRevision: leased.revision,
    }, treatmentGuard))
    expect(begun.status).toBe('running')

    const afterBegin = await t.run(async (ctx) => {
      const job = (await ctx.db.get(graph.jobId))!
      const brief = job.briefSnapshotId ? await ctx.db.get(job.briefSnapshotId) : null
      return { job, brief }
    })
    expect(afterBegin.job.briefSnapshotId).toBeDefined()
    expect(afterBegin.brief?.status).toBe('frozen')

    // 1. markSessionContentDispatchStartedInTx MUST reject omitted Phase D digests when briefSnapshotId is set.
    await expect(t.run(ctx => markSessionContentDispatchStartedInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: leased.leaseToken,
      expectedRevision: begun.revision,
    }, treatmentGuard))).rejects.toThrow('Frozen providerRequestDigest is required before dispatch')

    // 2. commitTreatmentSessionContentCandidateInTx MUST NEVER fall through to v1 publication or consume the frozen Brief!
    const v1CandidateJson = JSON.stringify({
      version: 'learn-v2.session-content.v1',
      generatorVersion: 'legacy-v1-bypass-attempt',
      assessmentRubric: STANDARD_RUBRIC,
      blocks: [
        { order: 0, kind: 'objective', content: 'Momentum objective', claimOrders: [0] },
        { order: 1, kind: 'retrieval', content: 'Recall inertia', claimOrders: [0] },
        { order: 2, kind: 'cold_attempt', content: 'Predict outcome', claimOrders: [0] },
        { order: 3, kind: 'explanation', content: 'Momentum is conserved.', claimOrders: [0] },
        { order: 4, kind: 'worked_example', content: 'Worked example', claimOrders: [0] },
        { order: 5, kind: 'faded_example', content: 'Faded example', claimOrders: [0] },
        { order: 6, kind: 'independent_application', content: 'Apply momentum', claimOrders: [0] },
        { order: 7, kind: 'misconception_feedback', content: 'Common error', claimOrders: [0] },
        { order: 8, kind: 'confidence_teach_back', content: 'Teach back', claimOrders: [0] },
        { order: 9, kind: 'next_review', content: 'Next review', claimOrders: [0] },
      ],
      claims: [{
        order: 0,
        claim: 'Total linear momentum stays conserved in an isolated system.',
        supportSourceSnapshotIds: [String(graph.primarySourceId)],
      }],
    })
    const v1VerifierJson = JSON.stringify({
      version: 'learn-v2.entailment.v2',
      decisions: [{
        claimOrder: 0,
        sourceSnapshotId: String(graph.primarySourceId),
        sourceExcerptId: String(graph.primaryExcerptId),
        decision: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.94,
      }],
    })

    await expect(t.run(ctx => commitTreatmentSessionContentCandidateInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: leased.leaseToken,
      expectedRevision: begun.revision,
      candidateJson: v1CandidateJson,
      verifierDecisionsJson: v1VerifierJson,
    }, treatmentGuard))).rejects.toThrow('Session-content lease unavailable')

    const afterBypassAttempt = await t.run(async (ctx) => {
      const contents = await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .take(5)
      const session = (await ctx.db.get(graph.sessionId))!
      const brief = (await ctx.db.get(afterBegin.job.briefSnapshotId!))!
      return { contents, session, brief }
    })
    expect(afterBypassAttempt.contents).toHaveLength(0)
    expect(afterBypassAttempt.session.status).toBe('planned')
    expect(afterBypassAttempt.brief.status).toBe('frozen')
    expect(afterBypassAttempt.brief.sessionContentId).toBeUndefined()
  })

  test('11. P1-1: executes Phase D folder_document source end-to-end with exact D9 excerptDigest and rights promotion', async () => {
    const { t, owner, graph } = await seedPhaseDGraph({ withFolderDocumentPrimarySource: true })
    const fetchedFolderText = 'From live folder PDF: in an isolated collision with zero net external force, total linear momentum is conserved and final velocity equals total initial momentum divided by combined mass.'

    phaseDControl.retrieveFolderEvidenceMock.mockImplementation(async (args) => {
      expect(args.primary.sources).toHaveLength(1)
      const alias = args.primary.sources[0]!.alias
      return {
        ok: true,
        primaryExcerpts: new Map([[alias, fetchedFolderText]]),
        retrievalExcerpts: new Map(),
        totalCharsUsed: fetchedFolderText.length,
        queries: { primary: 'momentum conservation', retrieval: null },
      }
    })

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string, excerpt: string }>
        }
        expect(payload.primarySources).toHaveLength(1)
        expect(payload.primarySources[0]!.excerpt).toBe(fetchedFolderText)
        const cand = makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'folderdoc',
        })
        return makeCompletionResponse('gen-folder-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(cand))
      }
      return makeCompletionResponse('ver-folder-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'ready' })
    expect(phaseDControl.retrieveFolderEvidenceMock).toHaveBeenCalledTimes(1)
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(2)

    const persisted = await t.run(async (ctx) => {
      const job = (await ctx.db.get(graph.jobId))!
      const brief = (await ctx.db.get(job.briefSnapshotId!))!
      const content = await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique()
      const evidenceReady = content
        ? await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, graph.voidId)
        : false
      return { job, brief, content, evidenceReady }
    })
    expect(persisted.job.status).toBe('succeeded')
    expect(persisted.brief.status).toBe('consumed')
    expect(persisted.content?.contentVersion).toBe(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION)
    expect(persisted.content?.verificationReceipt).toBeDefined()
    expect(persisted.evidenceReady).toBe(true)

    const projected = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(projected?.status).toBe('published')
  })

  test('12. P1-2: invalidateStaleBriefOnTerminalFailure records invalidatedAt + invalidationReason on failed Brief without invalidating unrelated sessions sharing sourceSnapshotPins[0]', async () => {
    const { t, graph } = await seedPhaseDGraph()

    // Create a sibling session B and consumed session C sharing the EXACT SAME primarySourceId (sourceSnapshotPins[0]).
    const sibling = await t.run(async (ctx) => {
      const now = Date.now()
      const sessionBId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: graph.planRevisionId,
        primaryObjectiveId: graph.primaryObjectiveId,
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
      const bindingB = buildSessionGenerationQueueBinding({
        studySessionId: sessionBId,
        blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.planRevisionId,
        primaryObjectiveId: graph.primaryObjectiveId,
        sessionRevision: 1,
        sourceSnapshotIds: [graph.primarySourceId],
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
        workloadProofAttemptId: null,
        workloadProofDigest: null,
        workloadExpiresAt: null,
        basisAttemptId: null,
      })
      const jobBId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.planRevisionId,
        studySessionId: sessionBId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: `d11-job-sibling-${sessionBId}`,
        requestFingerprint: bindingB.queueInputDigest,
        inputDigest: bindingB.queueInputDigest,
        commandIntentDigest: bindingB.commandIntentDigest,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        dispatchSupportingSourceSnapshotIds: [graph.primarySourceId],
        providerEnabled: true,
        providerModel: 'openrouter/anthropic/claude-d11-gen',
        providerPolicyVersion: 'learn-v2.session-content-provider.v1',
        createdAt: now,
        updatedAt: now,
      })
      return { sessionBId, jobBId }
    })

    // Freeze briefs for both session A (graph.jobId) and session B (sibling.jobBId).
    const leaseA = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    if (leaseA.kind !== 'leased') throw new Error('Expected lease A')
    const beginA = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: leaseA.leaseToken,
      expectedRevision: leaseA.revision,
    })

    const leaseB = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sibling.jobBId,
      expectedRevision: 1,
    })
    if (leaseB.kind !== 'leased') throw new Error('Expected lease B')
    await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sibling.jobBId,
      leaseToken: leaseB.leaseToken,
      expectedRevision: leaseB.revision,
    })

    // Terminalize session A with source_unavailable (e.g. transient fetch error).
    await t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: leaseA.leaseToken,
      expectedRevision: beginA.revision,
      reason: 'source_unavailable',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
    })

    const afterTerm = await t.run(async (ctx) => {
      const jobA = (await ctx.db.get(graph.jobId))!
      const jobB = (await ctx.db.get(sibling.jobBId))!
      const briefA = (await ctx.db.get(jobA.briefSnapshotId!))!
      const briefB = (await ctx.db.get(jobB.briefSnapshotId!))!
      const depsA = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefA._id))
        .take(32)
      const depsB = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefB._id))
        .take(32)
      return { jobA, jobB, briefA, briefB, depsA, depsB }
    })

    // Failed Brief A + its own deps ARE invalidated with invalidatedAt and invalidationReason.
    expect(afterTerm.briefA.status).toBe('invalidated')
    expect(afterTerm.briefA.invalidatedAt).toBeDefined()
    expect(afterTerm.briefA.invalidationReason).toBe('source_dependency_purged')
    expect(afterTerm.depsA.length).toBeGreaterThan(0)
    expect(afterTerm.depsA.every(dep => dep.invalidatedAt !== undefined && dep.invalidationReason === 'source_dependency_purged')).toBe(true)

    // Unrelated sibling Brief B, its dependencies, and its job remain completely untouched!
    expect(afterTerm.briefB.status).toBe('frozen')
    expect(afterTerm.briefB.invalidatedAt).toBeUndefined()
    expect(afterTerm.briefB.invalidationReason).toBeUndefined()
    expect(afterTerm.jobB.status).toBe('running')
    expect(afterTerm.depsB.length).toBeGreaterThan(0)
    expect(afterTerm.depsB.every(dep => dep.invalidatedAt === undefined)).toBe(true)
  })

  test('13. P1-3: hasActiveOpenTestOnlyCheckForSession ignores cancelled/submitted/pilot checks and fails closed on >16 open check overflow', async () => {
    const { t, owner, graph } = await seedPhaseDGraph()

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-p13-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'p13',
        })))
      }
      return makeCompletionResponse('ver-p13-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const pub = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(pub).toMatchObject({ status: 'ready' })

    const makeOppDoc = async (
      ctx: Parameters<Parameters<typeof t.run>[0]>[0],
      opts: {
        voidId: Id<'learningVoids'>
        key: string
        pilotScoped?: true
        pilotLearnerCancelledAt?: number
        withSubmission?: boolean
      },
    ) => {
      const now = Date.now()
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        caseKey: `p13-case-${opts.key}`,
        scenarioFingerprint: sha256LearnDigest(`scen-${opts.key}`).slice(7),
        solutionFingerprint: sha256LearnDigest(`sol-${opts.key}`).slice(7),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
        createdAt: now,
      })
      const scoringBinding = {
        kind: 'model' as const,
        configurationId: 'p13-scorer',
        configurationVersion: 'config.v1',
        configurationDigest: 'a'.repeat(64),
        requestedModel: 'openrouter/anthropic/claude-d11-scorer',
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
      const assessmentPins = {
        kind: 'calibration' as const,
        caseId,
        promptDigest: sha256LearnDigest(`prompt-${opts.key}`),
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        supportManifestDigest: `support-${opts.key}`,
      }
      let submissionId: Id<'learnResponses'> | undefined
      if (opts.withSubmission) {
        const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          learningVoidId: opts.voidId,
          idempotencyKeyHash: sha256LearnDigest(`rcpt-${opts.key}`),
          requestDigest: sha256LearnDigest(`rcpt-${opts.key}`),
          commandVersion: 'learn-v2.responses.v1',
          result: { kind: 'rejected', reasonCode: 'placeholder' },
          expiresAt: now + 86_400_000,
          createdAt: now,
        })
        const oppPlaceholder = await ctx.db.insert('learnAssessmentOpportunities', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          scopeKind: 'v2',
          learningVoidId: opts.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.primaryObjectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
          depth: 'working',
          contextPins: { kind: 'calibration' },
          evidenceStatus: 'available',
          delayedCheckId: `dc-sub-${opts.key}`,
          purpose: { kind: 'calibration' as const },
          assessmentPins,
          scoringBinding,
          phase: 'test_open',
          revision: 1,
          eligibilityPolicyVersion: 'eligibility.v1',
          operationalEligibility: 'eligible',
          dueAt: now - 10_000,
          openAt: now - 10_000,
          closeAt: now + 60_000,
          checkSequence: 0,
          originalSlot: true,
        })
        const exposureId = await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          learningVoidId: opts.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.primaryObjectiveId,
          assessmentOpportunityId: oppPlaceholder,
          purpose: 'calibration',
          status: 'granted',
          projectionDigest: sha256LearnDigest(`proj-${opts.key}`),
          deliveryReceiptHash: sha256LearnDigest(`del-${opts.key}`),
          serverTime: now,
          policyVersion: 'learn-v2.calibration.v1',
          provenanceVersion: 'learn-v2.calibration.v1',
        })
        submissionId = await ctx.db.insert('learnResponses', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          scopeKind: 'v2',
          learningVoidId: opts.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.primaryObjectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
          depth: 'working',
          contextPins: { kind: 'calibration' },
          payloadDigest: sha256LearnDigest(`payload-${opts.key}`),
          confidence: 4,
          bodyAvailability: 'available',
          acceptedAt: now,
          evidenceStatus: 'available',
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
            instrumentationVersion: 'learn-v2.inst.v1',
            instrumentationProvenance: 'server',
          },
          validitySnapshot: {
            policyVersion: 'learn-v2.validity.v1',
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          currentEligibility: 'eligible',
          responseContractVersion: 'learn-v2.responses.v1',
          disclosurePolicyVersion: 'learn-v2.disclosure.v1',
          receiptId,
          assessmentOpportunityId: oppPlaceholder,
          assessmentPins,
          scoringBinding,
          deliveryGrantId: exposureId,
          baselineEpoch: 'p13-epoch',
          flow: 'v2_today',
        })
        await ctx.db.patch(oppPlaceholder, { submissionId })
        return oppPlaceholder
      }
      return await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        ...(opts.pilotScoped ? { pilotScoped: true as const } : {}),
        ...(opts.pilotLearnerCancelledAt !== undefined ? { pilotLearnerCancelledAt: opts.pilotLearnerCancelledAt } : {}),
        scopeKind: 'v2',
        learningVoidId: opts.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: `dc-${opts.key}`,
        purpose: { kind: 'calibration' as const },
        assessmentPins,
        scoringBinding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: now - 10_000,
        openAt: now - 10_000,
        closeAt: now + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
    }

    // Subcase A: cancelled, submitted, and pilotScoped test_open rows MUST NOT trigger activeTestOpen!
    await t.run(async (ctx) => {
      await makeOppDoc(ctx, { voidId: graph.voidId, key: 'cancelled', pilotLearnerCancelledAt: Date.now() })
      await makeOppDoc(ctx, { voidId: graph.voidId, key: 'pilot', pilotScoped: true })
      await makeOppDoc(ctx, { voidId: graph.voidId, key: 'submitted', withSubmission: true })
    })
    // Bypass outer help-admission middleware & D5 watermark check so getSessionContent directly exercises projectPhaseDV2SessionContentForOwner -> hasActiveOpenTestOnlyCheckForSession!
    phaseDControl.enabled = false
    phaseDControl.responses = false
    const projClean = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(projClean?.status).toBe('published')
    if (!projClean || projClean.status !== 'published' || !('formativeStage' in projClean)) {
      throw new Error('Expected published v2 projection')
    }
    expect(projClean.formativeStage?.activeTestOpen).toBe(false)

    // Subcase B: overflow (>16 non-pilot uncancelled open rows even on an unrelated void) MUST fail closed -> activeTestOpen: true!
    const otherVoidId = await t.run(async (ctx) => {
      const now = Date.now()
      const otherVoid = await ctx.db.insert('learningVoids', {
        userId: OWNER.tokenIdentifier,
        folderId: graph.folderId,
        title: 'Other Void',
        status: 'scheduled',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      for (let i = 0; i < 17; i++) {
        await makeOppDoc(ctx, { voidId: otherVoid, key: `overflow-${i}` })
      }
      return otherVoid
    })
    expect(otherVoidId).toBeDefined()
    const projOverflow = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(projOverflow?.status).toBe('published')
    if (!projOverflow || projOverflow.status !== 'published' || !('formativeStage' in projOverflow)) {
      throw new Error('Expected published v2 projection under overflow')
    }
    expect(projOverflow.formativeStage?.activeTestOpen).toBe(true)
    expect(projOverflow.withheldSurfaces?.some(s => s.reasonCode === 'test_open')).toBe(true)
    phaseDControl.enabled = true
    phaseDControl.responses = true
  })

  test('14. P1-4 & P3-3: enforces evidence readiness when teachingAvailability is undefined, rejects >8 claim supports, and fails closed on in-place block.content tampering', async () => {
    const { t, owner, graph } = await seedPhaseDGraph()

    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-p14-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'p14',
        })))
      }
      return makeCompletionResponse('ver-p14-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const pub = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(pub).toMatchObject({ status: 'ready' })

    const published = await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(16)
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(16)
      const session = (await ctx.db.get(graph.sessionId))!
      return { content, blocks, claims, session }
    })

    // Part A (P3-3): In-place block.content tampering fails isLearnV2ContentEvidenceReady, getSessionContent, and startStudySession!
    const targetBlock = published.blocks[0]!
    const originalBlockContent = targetBlock.content!
    await t.run(ctx => ctx.db.patch(targetBlock._id, {
      content: `${originalBlockContent} [TAMPERED IN PLACE]`,
    }))

    expect(await t.run(async (ctx) => {
      const content = (await ctx.db.get(published.content._id))!
      return await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, graph.voidId)
    })).toBe(false)
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })).toMatchObject({
      status: 'blocked',
      code: 'admission_authority_invalid',
      authorityReasonCodes: ['own_evidence_unavailable'],
      blocks: [],
      claims: [],
      supports: [],
    })
    // Also verify projectPhaseDV2SessionContentForOwner directly returns null when D5 admission is bypassed.
    phaseDControl.enabled = false
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })).toBeNull()
    phaseDControl.enabled = true
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: published.session.revision,
      expectedContentRevision: published.content.revision,
      idempotencyKey: 'p33-tampered-start',
    })).rejects.toThrow('Published session content evidence is unavailable')

    // Restore block.content to verify clean baseline again.
    await t.run(ctx => ctx.db.patch(targetBlock._id, { content: originalBlockContent }))
    expect(await t.run(async (ctx) => {
      const content = (await ctx.db.get(published.content._id))!
      return await isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, content, graph.voidId)
    })).toBe(true)

    // Part B (P1-4): Unset teachingAvailability + verification pins (legacy-shaped v2 row) with >8 claim supports fails closed!
    await t.run(async (ctx) => {
      await ctx.db.patch(published.content._id, {
        teachingAvailability: undefined,
        verificationReceipt: undefined,
        surfaceManifestDigest: undefined,
        verifierRequestDigest: undefined,
      })
      const targetClaim = published.claims[0]!
      for (let i = 0; i < 8; i++) {
        await ctx.db.insert('learnClaimSupports', {
          userId: OWNER.tokenIdentifier,
          sessionContentClaimId: targetClaim._id,
          sourceExcerptId: graph.primaryExcerptId,
          sourceSnapshotId: graph.primarySourceId,
          entailment: 'entailed',
          verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
          confidence: 0.91,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
      }
    })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })).toMatchObject({
      status: 'blocked',
      code: 'admission_authority_invalid',
      authorityReasonCodes: ['own_evidence_unavailable'],
      blocks: [],
      claims: [],
      supports: [],
    })
    phaseDControl.enabled = false
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })).toBeNull()
    phaseDControl.enabled = true
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: published.session.revision,
      expectedContentRevision: published.content.revision,
      idempotencyKey: 'p14-undef-avail-overflow-supports',
    })).rejects.toThrow('Published session content evidence is unavailable')
  })

  test('15. P2-1, P2-2, P3-1, P3-2: pre-dispatch blocked retry, real case docs in compare, calibration_credit_expired preservation, and lease expiry reconciliation_required', async () => {
    // Subcase A (P2-1): Pre-dispatch blocked Phase D job retries cleanly without triggering shortcut_forbidden!
    const preBlocked = await seedPhaseDGraph()
    const lPre = await preBlocked.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preBlocked.graph.jobId,
      expectedRevision: 1,
    })
    if (lPre.kind !== 'leased') throw new Error('Expected pre-dispatch lease')
    const bPre = await preBlocked.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preBlocked.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: lPre.revision,
    })
    // Terminalize pre-dispatch (no providerRequestDigest) with status 'blocked' (e.g. generation_input_too_large -> Brief remains frozen!).
    await preBlocked.t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preBlocked.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
      reason: 'generation_input_too_large',
      sessionStatus: 'blocked',
      reconciliationState: 'not_required',
    })
    const preBlockedState = await preBlocked.t.run(async (ctx) => ({
      job: (await ctx.db.get(preBlocked.graph.jobId))!,
      session: (await ctx.db.get(preBlocked.graph.sessionId))!,
    }))
    expect(preBlockedState.job.status).toBe('blocked')
    expect(preBlockedState.job.providerRequestDigest).toBeUndefined()
    const retryPreBlocked = await preBlocked.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: preBlocked.graph.sessionId,
      expectedSessionRevision: preBlockedState.session.revision,
      idempotencyKey: 'p21-pre-dispatch-blocked-retry',
    })
    expect(retryPreBlocked.status).toBe('pending')

    // Subcase B (P2-2): measurementItemAdapters.compare receives real Doc<'learnAssessmentCases'> records from action & commit!
    const holdout = await seedPhaseDGraph({
      withReservedCaseText: 'Reserved spring pendulum harmonic oscillation benchmark.',
    })
    const observedCorpora: Array<Array<Record<string, unknown>>> = []
    const compareSpy = vi.spyOn(measurementItemAdapters, 'compare').mockImplementation(async (args) => {
      observedCorpora.push(args.corpus as unknown as Array<Record<string, unknown>>)
      return { decision: 'pass', coverage: 'complete', reasonCode: 'disjoint' }
    })
    phaseDControl.generateCompletionMock.mockReset()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-p22-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'p22',
        })))
      }
      return makeCompletionResponse('ver-p22-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    await holdout.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: holdout.graph.jobId,
      expectedRevision: 1,
    })
    // Both action-side AND commit-side compare calls received identical real Doc<'learnAssessmentCases'> rows (not summary casts)!
    expect(observedCorpora.length).toBeGreaterThanOrEqual(2)
    expect(observedCorpora[0]).toEqual(observedCorpora[1])
    for (const corpus of observedCorpora) {
      expect(corpus).toHaveLength(1)
      expect(typeof corpus[0]!._id).toBe('string')
      expect(typeof corpus[0]!._creationTime).toBe('number')
      expect(corpus[0]!.userId).toBe(OWNER.tokenIdentifier)
      expect(corpus[0]!.caseKey).toBe('reserved_measurement_case_1')
      expect(corpus[0]!.usageClass).toBe('measurement_reserved')
    }
    compareSpy.mockRestore()

    // Subcase C (P3-1): Expired calibration credit after Brief freeze preserves calibration_credit_expired in getSessionContentGenerationInput!
    const compact = await seedPhaseDGraph({ withCompactCalibration: true, compactExpired: false })
    const lComp = await compact.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: compact.graph.jobId,
      expectedRevision: 1,
    })
    if (lComp.kind !== 'leased') throw new Error('Expected compact lease')
    const bComp = await compact.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: compact.graph.jobId,
      leaseToken: lComp.leaseToken,
      expectedRevision: lComp.revision,
    })
    // Advance clock past calibration credit TTL while lease is still kept valid!
    const futureNow = BASE_NOW + LEARN_V2_CALIBRATION_CREDIT_TTL_MS + 120_000
    vi.setSystemTime(futureNow)
    await compact.t.run(ctx => ctx.db.patch(compact.graph.jobId, { leaseExpiresAt: futureNow + 60_000 }))
    await expect(compact.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: compact.graph.jobId,
      leaseToken: lComp.leaseToken,
      expectedRevision: bComp.revision,
    })).rejects.toThrow('calibration_credit_expired')

    // Subcase D (P3-2): leaseSessionContentGeneration on an expired running Phase D job blocks with reconciliation_required & moves session to blocked!
    vi.setSystemTime(BASE_NOW)
    const expLease = await seedPhaseDGraph()
    const lExp = await expLease.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expLease.graph.jobId,
      expectedRevision: 1,
    })
    if (lExp.kind !== 'leased') throw new Error('Expected lease')
    const bExp = await expLease.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expLease.graph.jobId,
      leaseToken: lExp.leaseToken,
      expectedRevision: lExp.revision,
    })
    vi.setSystemTime(BASE_NOW + 6 * 60_000)
    const leaseExpiredResult = await expLease.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: expLease.graph.jobId,
      expectedRevision: bExp.revision,
    })
    expect(leaseExpiredResult).toEqual({ kind: 'blocked' })
    const afterExpLease = await expLease.t.run(async (ctx) => ({
      job: (await ctx.db.get(expLease.graph.jobId))!,
      session: (await ctx.db.get(expLease.graph.sessionId))!,
    }))
    expect(afterExpLease.job.status).toBe('blocked')
    expect(afterExpLease.job.terminalReason).toBe('reconciliation_required')
    expect(afterExpLease.job.reconciliationState).toBe('required')
    expect(afterExpLease.session.status).toBe('blocked')
    expect(afterExpLease.session.auditReasonCode).toBe('reconciliation_required')
  })

  test('16. Round 2 (P1-1, P1-2, P2-3): matches Void pilotScoped on open check queries, withholds on open retained_transfer checks, and enforces verifier digest guard in *InTx', async () => {
    // Part A (P1-2 + P1-1): Ready v2 session open-check detection for retained_transfer AND pilotScoped partitioning.
    const { t, owner, graph } = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-r2-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'r2',
        })))
      }
      return makeCompletionResponse('ver-r2-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const pub = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(pub).toMatchObject({ status: 'ready' })

    const insertRetainedTransferOpenCheck = async (
      ctx: Parameters<Parameters<typeof t.run>[0]>[0],
      opts: { voidId: Id<'learningVoids'>, key: string, pilotScoped?: true },
    ) => {
      const now = Date.now()
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        ...(opts.pilotScoped ? { pilotScoped: true as const } : {}),
        objectiveId: graph.primaryObjectiveId,
        blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.planRevisionId,
        kind: 'independent_application',
        idempotencyKey: `r2-basis-attempt-${opts.key}`,
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        attemptedAt: now - 7 * 86_400_000,
        acceptedAt: now - 7 * 86_400_000,
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'independent',
      })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        caseKey: `r2-ret-case-${opts.key}`,
        scenarioFingerprint: sha256LearnDigest(`r2-scen-${opts.key}`).slice(7),
        solutionFingerprint: sha256LearnDigest(`r2-sol-${opts.key}`).slice(7),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
        createdAt: now,
      })
      return await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        ...(opts.pilotScoped ? { pilotScoped: true as const } : {}),
        scopeKind: 'v2',
        learningVoidId: opts.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
        depth: 'working',
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: `dc-r2-${opts.key}`,
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId,
          clock: {
            protocolVersion: 'protocol.v1',
            schedulingPolicyVersion: 'sched.v1',
            anchorKind: 'independent_application',
            anchorEventId: `anchor-${opts.key}`,
            anchorAt: now - 7 * 86_400_000,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: '2026-12-07',
            dueAt: now - 10_000,
            openAt: now - 10_000,
            closeAt: now + 60_000,
          },
        },
        assessmentPins: {
          kind: 'calibration',
          caseId,
          promptDigest: sha256LearnDigest(`r2-prompt-${opts.key}`),
          assessmentContractVersion: STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(STANDARD_RUBRIC),
          supportManifestDigest: `r2-support-${opts.key}`,
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'r2-scorer',
          configurationVersion: 'config.v1',
          configurationDigest: 'a'.repeat(64),
          requestedModel: 'openrouter/anthropic/claude-d11-scorer',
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
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: now - 10_000,
        openAt: now - 10_000,
        closeAt: now + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
    }

    // P1-2: Open retained_transfer check on an ordinary ready v2 session MUST set activeTestOpen: true and withhold with test_open!
    const ordinaryRetainedOppId = await t.run(ctx => insertRetainedTransferOpenCheck(ctx, {
      voidId: graph.voidId,
      key: 'ordinary-retained',
    }))
    phaseDControl.enabled = false
    phaseDControl.responses = false
    const ordinaryWithRetained = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(ordinaryWithRetained?.status).toBe('published')
    if (!ordinaryWithRetained || ordinaryWithRetained.status !== 'published' || !('formativeStage' in ordinaryWithRetained)) {
      throw new Error('Expected published v2 projection with open retained_transfer')
    }
    expect(ordinaryWithRetained.formativeStage?.activeTestOpen).toBe(true)
    expect(ordinaryWithRetained.withheldSurfaces?.some(s => s.reasonCode === 'test_open')).toBe(true)

    // P1-1: Switch the Void to pilotScoped: true AND add 16 more ordinary test_open rows (17 total ordinary open checks!).
    // Ordinary overflow MUST NOT spuriously fail-close the pilot Void!
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.voidId, { pilotScoped: true })
      for (let i = 0; i < 16; i++) {
        await insertRetainedTransferOpenCheck(ctx, {
          voidId: graph.voidId,
          key: `ordinary-extra-${i}`,
        })
      }
    })
    expect(ordinaryRetainedOppId).toBeDefined()
    const runPilotProjection = () => t.run(async (ctx) => {
      const session = (await ctx.db.get(graph.sessionId))!
      const plan = (await ctx.db.get(graph.planRevisionId))!
      const learningVoid = (await ctx.db.get(graph.voidId))!
      const blueprint = (await ctx.db.get(graph.blueprintRevisionId))!
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      return await projectPhaseDV2SessionContentForOwner(ctx, OWNER.tokenIdentifier, {
        session,
        plan,
        learningVoid,
        blueprint,
        content,
      })
    })

    const pilotUnaffectedByOrdinary = await runPilotProjection()
    expect(pilotUnaffectedByOrdinary).not.toBeNull()
    expect(pilotUnaffectedByOrdinary?.formativeStage.activeTestOpen).toBe(false)

    // Now insert an open pilotScoped: true retained_transfer check on that pilot Void -> MUST fail closed with activeTestOpen: true!
    await t.run(ctx => insertRetainedTransferOpenCheck(ctx, {
      voidId: graph.voidId,
      key: 'pilot-retained',
      pilotScoped: true,
    }))
    const pilotBlockedByOwnCheck = await runPilotProjection()
    expect(pilotBlockedByOwnCheck).not.toBeNull()
    expect(pilotBlockedByOwnCheck?.formativeStage.activeTestOpen).toBe(true)
    expect(pilotBlockedByOwnCheck?.withheldSurfaces.some(s => s.reasonCode === 'test_open')).toBe(true)
    phaseDControl.enabled = true
    phaseDControl.responses = true

    // Part B (P2-3): markSessionContentVerifierDispatchStartedInTx enforces frozen digests when job.briefSnapshotId is set (even if job.providerRequestDigest is unset).
    const txSeed = await seedPhaseDGraph()
    const treatmentStamp = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'd11.test.epoch.v1',
      digest: sha256LearnDigest({ epochId: 'd11.test.epoch.v1' }),
    }
    const treatmentGuard: InternalTeachingContinuationGuard = {
      resolveInternal: () => ({ allowed: true, patch: { teachingExecutionRef: treatmentStamp } }),
      hasPilotScope: () => false,
    }
    await txSeed.t.run(async (ctx) => {
      await ctx.db.patch(txSeed.graph.voidId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(txSeed.graph.blueprintRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(txSeed.graph.planRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(txSeed.graph.sessionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(txSeed.graph.jobId, { teachingExecutionRef: treatmentStamp })
    })
    const leasedTx = await txSeed.t.run(ctx => leaseSessionContentGenerationInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: txSeed.graph.jobId,
      expectedRevision: 1,
    }, treatmentGuard))
    if (leasedTx.kind !== 'leased') throw new Error('Expected treatment lease')
    const begunTx = await txSeed.t.run(ctx => beginSessionContentGenerationInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: txSeed.graph.jobId,
      leaseToken: leasedTx.leaseToken,
      expectedRevision: leasedTx.revision,
    }, treatmentGuard))

    // 1. Calling verifier dispatch BEFORE providerRequestDigest is pinned on job MUST reject!
    await expect(txSeed.t.run(ctx => markSessionContentVerifierDispatchStartedInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: txSeed.graph.jobId,
      leaseToken: leasedTx.leaseToken,
      expectedRevision: begunTx.revision,
      candidateDigest: sha256LearnDigest('cand-r2'),
      verifierRequestDigest: sha256LearnDigest('ver-req-r2'),
    }, treatmentGuard))).rejects.toThrow('Frozen candidate and verifier request digests are required')

    const jobAfterRejected = (await txSeed.t.run(ctx => ctx.db.get(txSeed.graph.jobId)))!
    expect(jobAfterRejected.checkpoint).toBe('preparing_input')
    expect(jobAfterRejected.verifierRequestDigest).toBeUndefined()

    // 2. Even after providerRequestDigest is pinned, omitting candidateDigest or verifierRequestDigest MUST reject!
    const pinnedReqDigest = sha256LearnDigest('wire-r2')
    await txSeed.t.run(ctx => markSessionContentDispatchStartedInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: txSeed.graph.jobId,
      leaseToken: leasedTx.leaseToken,
      expectedRevision: begunTx.revision,
      providerRequestDigest: pinnedReqDigest,
      briefPayloadDigest: sha256LearnDigest('brief-payload-r2'),
      providerRequestBytes: 512,
    }, treatmentGuard))
    await expect(txSeed.t.run(ctx => markSessionContentVerifierDispatchStartedInTx(ctx, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: txSeed.graph.jobId,
      leaseToken: leasedTx.leaseToken,
      expectedRevision: begunTx.revision,
      providerRequestDigest: pinnedReqDigest,
    }, treatmentGuard))).rejects.toThrow('Frozen candidate and verifier request digests are required')
  })

  test('17. Stage B P1-1: retrySessionContentGenerationInTx stays on Phase D for pre-Brief-freeze jobs and recoverExpiredSessionContentJobs never over-tags pilot/assessment jobs', async () => {
    // Subcase A: Pre-Brief-freeze blocked treatment Phase D job (commandIntentDigest set, briefSnapshotId unset, attempts: 1).
    const { t, graph } = await seedPhaseDGraph()
    const treatmentStamp = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'd11.test.epoch.v1',
      digest: sha256LearnDigest({ epochId: 'd11.test.epoch.v1' }),
    }
    const versionedGuard: VersionedTeachingTxGuard = {
      resolveContinue: () => ({ allowed: true, patch: { teachingExecutionRef: treatmentStamp } }),
      hasPilotScope: () => false,
    }
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.voidId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.blueprintRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.planId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.planRevisionId, { teachingExecutionRef: treatmentStamp })
      await ctx.db.patch(graph.sessionId, {
        status: 'blocked',
        revision: 2,
        auditReasonCode: 'source_unavailable',
        teachingExecutionRef: treatmentStamp,
      })
      await ctx.db.patch(graph.jobId, {
        status: 'blocked',
        attempts: 1,
        terminalReason: 'source_unavailable',
        teachingExecutionRef: treatmentStamp,
      })
    })
    // Disable phaseDAdmission to verify commandIntentDigest alone keeps retrySessionContentGenerationInTx on Phase D!
    phaseDControl.enabled = false
    const retryRes = await t.run(ctx => retrySessionContentGenerationInTx(ctx, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'sb-p11-pre-brief-retry-1',
    }, OWNER.tokenIdentifier, versionedGuard))
    expect(retryRes).not.toBeNull()
    if (!retryRes) throw new Error('Expected treatment Phase D retry')
    const afterRetry = await t.run(async (ctx) => ({
      priorJob: (await ctx.db.get(graph.jobId))!,
      newJob: (await ctx.db.get(retryRes.jobId))!,
    }))
    // Preserved shared 2-lease attempt counter (1, NOT reset to 0!), preserved commandIntentDigest, did NOT overwrite prior terminalReason with legacy shortcut!
    expect(afterRetry.newJob.attempts).toBe(1)
    expect(afterRetry.newJob.commandIntentDigest).toBeDefined()
    expect(afterRetry.newJob.reconciliationState).toBe('not_required')
    expect(afterRetry.priorJob.terminalReason).toBe('source_unavailable')

    // Exhaust 2-lease budget on retry job -> second retry MUST reject with key_cannot_reset_budget (never reset attempts to 0)!
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.sessionId, { status: 'blocked', revision: 4 })
      await ctx.db.patch(retryRes.jobId, { status: 'blocked', attempts: 2, terminalReason: 'source_unavailable' })
    })
    await expect(t.run(ctx => retrySessionContentGenerationInTx(ctx, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: 4,
      idempotencyKey: 'sb-p11-pre-brief-retry-exhausted',
    }, OWNER.tokenIdentifier, versionedGuard))).rejects.toThrow('key_cannot_reset_budget')
    phaseDControl.enabled = true

    // Subcase B: recoverExpiredSessionContentJobs with Phase D active MUST NOT tag pilot or test-only assessment jobs with reconciliation_required!
    const pilotSeed = await seedPhaseDGraph()
    const assessSeed = await seedPhaseDGraph({ assessmentPurpose: 'measurement_cold' })
    const expiredAt = BASE_NOW - 60_000
    await pilotSeed.t.run(async (ctx) => {
      await ctx.db.patch(pilotSeed.graph.sessionId, { pilotScoped: true })
      await ctx.db.patch(pilotSeed.graph.jobId, {
        pilotScoped: true,
        status: 'running',
        checkpoint: 'provider_dispatch_started',
        leaseToken: 'pilot-lease',
        leaseExpiresAt: expiredAt,
        commandIntentDigest: undefined,
      })
    })
    const pilotRec = await pilotSeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(pilotRec.blocked).toBe(1)
    const pilotJobAfter = (await pilotSeed.t.run(ctx => ctx.db.get(pilotSeed.graph.jobId)))!
    expect(pilotJobAfter.status).toBe('blocked')
    expect(pilotJobAfter.terminalReason).toBe('provider_outcome_unknown')
    expect(pilotJobAfter.reconciliationState).toBeUndefined()

    await assessSeed.t.run(async (ctx) => {
      await ctx.db.patch(assessSeed.graph.jobId, {
        status: 'running',
        checkpoint: 'provider_dispatch_started',
        leaseToken: 'assess-lease',
        leaseExpiresAt: expiredAt,
      })
    })
    const assessRec = await assessSeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(assessRec.blocked).toBe(1)
    const assessJobAfter = (await assessSeed.t.run(ctx => ctx.db.get(assessSeed.graph.jobId)))!
    expect(assessJobAfter.status).toBe('blocked')
    expect(assessJobAfter.terminalReason).toBe('provider_outcome_unknown')
    expect(assessJobAfter.reconciliationState).toBeUndefined()
  })

  test('18. Stage B P1-2 & P2-6: stale inputs() race invalidates Brief & blocks planned session, and extended stale reasons invalidate Brief cleanly', async () => {
    // Subcase A (P1-2): Concurrent Void revision bump causes inputs() to throw input_revision_conflict inside commitSessionContentCandidate -> block() invalidates Brief & blocks planned session!
    const { t, graph } = await seedPhaseDGraph()
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error('Expected lease')
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: lease.revision,
    })
    const briefId = (await t.run(ctx => ctx.db.get(graph.jobId)))!.briefSnapshotId!

    // Concurrent Void revision bump invalidates inputs() BEFORE commitPhaseDV2SessionContentAtomically!
    await t.run(ctx => ctx.db.patch(graph.voidId, { revision: 99 }))

    const commitRes = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      candidateJson: '{}',
      verifierDecisionsJson: '{}',
    })
    expect(commitRes).toEqual({ status: 'blocked' })

    const afterRace = await t.run(async (ctx) => ({
      job: (await ctx.db.get(graph.jobId))!,
      session: (await ctx.db.get(graph.sessionId))!,
      brief: (await ctx.db.get(briefId))!,
      deps: await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefId))
        .take(32),
    }))
    expect(afterRace.job.status).toBe('blocked')
    expect(afterRace.job.terminalReason).toBe('input_revision_conflict')
    expect(afterRace.session.status).toBe('blocked')
    expect(afterRace.session.auditReasonCode).toBe('input_revision_conflict')
    expect(afterRace.brief.status).toBe('invalidated')
    expect(afterRace.brief.invalidatedAt).toBeDefined()
    expect(afterRace.brief.invalidationReason).toBe('authority_changed')
    expect(afterRace.deps.every(d => d.invalidatedAt !== undefined)).toBe(true)

    // Subcase B (P2-6): retrieval_evidence_unavailable -> source_dependency_purged; rubric_revision_conflict & remediation_context_unavailable -> authority_changed!
    for (const tc of [
      { reason: 'retrieval_evidence_unavailable', expectedInval: 'source_dependency_purged' },
      { reason: 'rubric_revision_conflict', expectedInval: 'authority_changed' },
      { reason: 'remediation_context_unavailable', expectedInval: 'authority_changed' },
    ] as const) {
      const s = await seedPhaseDGraph()
      const l = await s.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: s.graph.jobId,
        expectedRevision: 1,
      })
      if (l.kind !== 'leased') throw new Error('Expected lease')
      const b = await s.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: s.graph.jobId,
        leaseToken: l.leaseToken,
        expectedRevision: l.revision,
      })
      const snapId = (await s.t.run(ctx => ctx.db.get(s.graph.jobId)))!.briefSnapshotId!
      await s.t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: s.graph.jobId,
        leaseToken: l.leaseToken,
        expectedRevision: b.revision,
        reason: tc.reason,
        sessionStatus: 'blocked',
        reconciliationState: 'not_required',
      })
      const snap = (await s.t.run(ctx => ctx.db.get(snapId)))!
      expect(snap.status, tc.reason).toBe('invalidated')
      expect(snap.invalidationReason, tc.reason).toBe(tc.expectedInval)
    }
  })

  test('19. Stage B P1-3: ready v2 projection strips raw Markdown/Mermaid DSL in plainText and blocks[].content and enforces D10 duplicate-role, claimOrdersUnion, and allowedTiers guards', async () => {
    // Subcase A: Mermaid + Markdown explanation on a ready session strips raw syntax/DSL cleanly!
    const { t, owner, graph } = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-sb13-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          includeMermaid: true,
          overrideExplanation: '### Core Law\nIn an **isolated** collision, internal impulses cancel so total momentum remains invariant.',
          variantTag: 'sb13',
        })))
      }
      return makeCompletionResponse('ver-sb13-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })

    const pub = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    expect(pub).toMatchObject({ status: 'ready' })

    // Mark session ready with no prediction_prompt? Wait: on ready session, explanation_body is withheld until prediction is answered if prediction_prompt exists.
    // Let's also check prediction_prompt (which IS immediately released on a ready session without retrieval!) AND test an explanation_body release when no prediction_prompt is present.
    const readyProj = await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', graph.sessionId))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(16)
      // Remove prediction_prompt & unset verificationReceipt so explanation_body is immediately released at ready stage for Mermaid plainText check!
      const predBlock = blocks.find(b => b.surfaceRole === 'prediction_prompt')
      if (predBlock) await ctx.db.delete(predBlock._id)
      await ctx.db.patch(content._id, {
        verificationReceipt: undefined,
        surfaceManifestDigest: undefined,
        verifierRequestDigest: undefined,
      })
      return { contentId: content._id }
    })
    expect(readyProj.contentId).toBeDefined()

    phaseDControl.enabled = false
    phaseDControl.responses = false
    const proj = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(proj?.status).toBe('published')
    if (!proj || proj.status !== 'published' || !('surfaces' in proj)) {
      throw new Error('Expected published v2 projection')
    }
    const explSurface = proj.surfaces?.find(s => s.role === 'explanation_body')
    expect(explSurface).toBeDefined()
    expect(explSurface!.plainText).not.toContain('flowchart LR')
    expect(explSurface!.plainText).not.toContain('-->')
    expect(explSurface!.plainText).not.toContain('**')
    expect(explSurface!.plainText).not.toContain('### ')
    expect(explSurface!.plainText).toContain('Flowchart showing initial momentum crossing the collision boundary unchanged into final momentum.')
    const explBlock = proj.blocks.find(b => b.kind === 'explanation')
    expect(explBlock).toBeDefined()
    expect(explBlock!.content).toBe(explSurface!.plainText)
    expect(explBlock!.content).not.toContain('flowchart LR')
    expect(explBlock!.content).not.toContain('**')

    // Subcase B: D10 fail-closed guards on ready sessions:
    // 1. Mismatched claimOrders vs richBody.segments claimOrdersUnion -> explanation_body withheld!
    await t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', readyProj.contentId))
        .take(16)
      const expl = blocks.find(b => b.surfaceRole === 'explanation_body')!
      await ctx.db.patch(expl._id, { claimOrdersJson: JSON.stringify([0, 1]) })
    })
    const projBadClaimUnion = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    if (!projBadClaimUnion || projBadClaimUnion.status !== 'published' || !('surfaces' in projBadClaimUnion)) {
      throw new Error('Expected published projection for claimOrdersUnion check')
    }
    expect(projBadClaimUnion.surfaces?.some(s => s.role === 'explanation_body')).toBe(false)
    expect(projBadClaimUnion.withheldSurfaces?.some(w => w.role === 'explanation_body' && w.reasonCode === 'unavailable')).toBe(true)

    // 2. Duplicate surfaceRole blocks -> both withheld (neither leaked in surfaces or blocks)!
    await t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', readyProj.contentId))
        .take(16)
      const expl = blocks.find(b => b.surfaceRole === 'explanation_body')!
      await ctx.db.patch(expl._id, { claimOrdersJson: JSON.stringify([0]) })
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: readyProj.contentId,
        order: 99,
        kind: expl.kind,
        content: expl.content,
        claimOrdersJson: expl.claimOrdersJson,
        surfaceId: 'surface_explanation_dup',
        surfaceRole: 'explanation_body',
        surfacePath: expl.surfacePath,
        targetObjectiveId: expl.targetObjectiveId,
        caseRole: 'none',
        releaseBoundary: expl.releaseBoundary,
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: expl.richBodyJson,
        canonicalTextDigest: expl.canonicalTextDigest,
      })
    })
    const projDup = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    if (!projDup || projDup.status !== 'published' || !('surfaces' in projDup)) {
      throw new Error('Expected published projection for duplicate role check')
    }
    expect(projDup.surfaces?.some(s => s.role === 'explanation_body')).toBe(false)
    expect(projDup.blocks.some(b => b.kind === 'explanation')).toBe(false)
    expect(projDup.withheldSurfaces?.filter(w => w.role === 'explanation_body')).toHaveLength(1)

    // 3. Disallowed provenanceTier (T2 on retrieval_prompt where only T0 is allowed) -> withheld!
    await t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', readyProj.contentId))
        .take(16)
      const dup = blocks.find(b => b.surfaceId === 'surface_explanation_dup')
      if (dup) await ctx.db.delete(dup._id)
      await ctx.db.patch(readyProj.contentId, {
        teachingAvailability: 'teaching_only_t1_t2',
        retrievalApplicability: 'selected',
      })
      const retBody = makeMarkdownBody('Recall inertia principle.', [0])
      const retCanon = canonicalLearnV2SurfaceText(retBody, null)
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: readyProj.contentId,
        order: 100,
        kind: 'retrieval',
        content: retCanon,
        claimOrdersJson: JSON.stringify([0]),
        surfaceId: 'surface_retrieval_t2_illegal',
        surfaceRole: 'retrieval_prompt',
        surfacePath: 'surfaces.retrieval_prompt',
        targetObjectiveId: graph.primaryObjectiveId,
        caseRole: 'none',
        releaseBoundary: 'immediate',
        provenanceTier: 'T2_illustrative_synthesis',
        richBodyJson: JSON.stringify(retBody),
        canonicalTextDigest: sha256LearnDigest(retCanon),
      })
    })
    const projBadTier = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    if (!projBadTier || projBadTier.status !== 'published' || !('surfaces' in projBadTier)) {
      throw new Error('Expected published projection for allowedTiers check')
    }
    expect(projBadTier.surfaces?.some(s => s.role === 'retrieval_prompt')).toBe(false)
    expect(projBadTier.withheldSurfaces?.some(w => w.role === 'retrieval_prompt' && w.reasonCode === 'retrieval_evidence_unavailable')).toBe(true)
    phaseDControl.enabled = true
    phaseDControl.responses = true
  })

  test('20. Stage B P1-4 & P2-5: blocks prohibited folder_document excerpts & deleted backing docs in v2 evidence readiness, and handles empty verifier choices, compare() throw, and intermediate lease fences cleanly', async () => {
    // Subcase A (P1-4): Published Phase D folder_document v2 session fails closed on prohibited excerpt AND on deleted backing document!
    const folderSeed = await seedPhaseDGraph({ withFolderDocumentPrimarySource: true })
    const fetchedText = 'Verified PDF notes: linear momentum is conserved in isolated collisions when net external force is zero.'
    phaseDControl.retrieveFolderEvidenceMock.mockImplementation(async (args) => ({
      ok: true,
      primaryExcerpts: new Map([[args.primary.sources[0]!.alias, fetchedText]]),
      retrievalExcerpts: new Map(),
      totalCharsUsed: fetchedText.length,
      queries: { primary: 'momentum', retrieval: null },
    }))
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-sb14-1', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'sb14',
        })))
      }
      return makeCompletionResponse('ver-sb14-1', 'openrouter/anthropic/claude-d11-ver', buildPassingVerifierContentFromRequest(params))
    })
    const folderPub = await folderSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: folderSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(folderPub).toMatchObject({ status: 'ready' })

    const folderRows = await folderSeed.t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', folderSeed.graph.sessionId))
        .unique())!
      const snap = (await ctx.db.get(folderSeed.graph.primarySourceId))!
      const identity = (await ctx.db.get(snap.sourceIdentityId))!
      const session = (await ctx.db.get(folderSeed.graph.sessionId))!
      return { content, folderDocId: identity.folderDocumentId!, session }
    })

    // 1. Prohibited folder_document excerpt -> isLearnV2ContentEvidenceReady(bound=false) returns false & startStudySession rejects!
    await folderSeed.t.run(ctx => ctx.db.patch(folderSeed.graph.primaryExcerptId, { rightsStatus: 'prohibited' }))
    expect(await folderSeed.t.run(ctx => isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, folderRows.content, folderSeed.graph.voidId))).toBe(false)
    await expect(folderSeed.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: folderSeed.graph.sessionId,
      expectedSessionRevision: folderRows.session.revision,
      expectedContentRevision: folderRows.content.revision,
      idempotencyKey: 'sb-p14-prohibited-folder-excerpt',
    })).rejects.toThrow('Published session content evidence is unavailable')

    // 2. Restore rightsStatus to 'unknown', then delete the backing documents row -> isLearnV2ContentEvidenceReady(bound=false) returns false & startStudySession rejects!
    await folderSeed.t.run(async (ctx) => {
      await ctx.db.patch(folderSeed.graph.primaryExcerptId, { rightsStatus: 'unknown' })
      await ctx.db.delete(folderRows.folderDocId)
    })
    expect(await folderSeed.t.run(ctx => isLearnV2ContentEvidenceReady(ctx, OWNER.tokenIdentifier, folderRows.content, folderSeed.graph.voidId))).toBe(false)
    await expect(folderSeed.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: folderSeed.graph.sessionId,
      expectedSessionRevision: folderRows.session.revision,
      expectedContentRevision: folderRows.content.revision,
      idempotencyKey: 'sb-p14-deleted-backing-doc',
    })).rejects.toThrow('Published session content evidence is unavailable')

    // Subcase B1 (P2-5): Empty verifier choices[] terminalizes cleanly with reconciliation_required (NO uncaught TypeError)!
    phaseDControl.generateCompletionMock.mockReset()
    const emptyVer = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementation(async (params) => {
      if (phaseDControl.generateCompletionMock.mock.calls.length === 1) {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse('gen-sb25-empty', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'sb25empty',
        })))
      }
      return {
        id: 'ver-sb25-empty',
        model: 'openrouter/anthropic/claude-d11-ver',
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
      }
    })
    const emptyVerRes = await emptyVer.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: emptyVer.graph.jobId,
      expectedRevision: 1,
    })
    expect(emptyVerRes).toEqual({ status: 'blocked' })
    const emptyVerJob = (await emptyVer.t.run(ctx => ctx.db.get(emptyVer.graph.jobId)))!
    expect(emptyVerJob.status).toBe('blocked')
    expect(emptyVerJob.terminalReason).toBe('reconciliation_required')
    expect(emptyVerJob.reconciliationState).toBe('required')
    expect(emptyVerJob.providerRequestDigest).toBeDefined()
    expect(emptyVerJob.candidateDigest).toBeDefined()
    expect(emptyVerJob.verifierRequestDigest).toBeDefined()

    // Subcase B2 (P2-5): measurementItemAdapters.compare throwing fails closed cleanly (job blocked, not left running)!
    phaseDControl.generateCompletionMock.mockReset()
    const cmpFail = await seedPhaseDGraph({
      withReservedCaseText: 'Reserved spring oscillator holdout problem.',
    })
    const cmpThrowSpy = vi.spyOn(measurementItemAdapters, 'compare').mockRejectedValueOnce(new Error('compare adapter unavailable'))
    phaseDControl.generateCompletionMock.mockImplementationOnce(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      return makeCompletionResponse('gen-sb25-cmp', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
        purpose: 'first_lesson',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        variantTag: 'sb25cmp',
      })))
    })
    const cmpRes = await cmpFail.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: cmpFail.graph.jobId,
      expectedRevision: 1,
    })
    cmpThrowSpy.mockRestore()
    expect(cmpRes).toEqual({ status: 'blocked' })
    const cmpJob = (await cmpFail.t.run(ctx => ctx.db.get(cmpFail.graph.jobId)))!
    expect(cmpJob.status).toBe('blocked')
    expect(cmpJob.terminalReason).toBe('candidate_invalid')

    // Subcase B3 (P2-5): Intermediate callback fence (lease expired before recordSessionContentProviderResponse) returns { status: 'blocked' } cleanly without throwing!
    phaseDControl.generateCompletionMock.mockReset()
    const fenceMid = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock.mockImplementationOnce(async (params) => {
      // Expire the job lease while provider call is in-flight!
      await fenceMid.t.run(ctx => ctx.db.patch(fenceMid.graph.jobId, { leaseExpiresAt: BASE_NOW - 1_000 }))
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      return makeCompletionResponse('gen-sb25-fence', 'openrouter/anthropic/claude-d11-gen', JSON.stringify(makeStandardV2Candidate({
        purpose: 'first_lesson',
        workload: 'standard',
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        variantTag: 'sb25fence',
      })))
    })
    const fenceMidRes = await fenceMid.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: fenceMid.graph.jobId,
      expectedRevision: 1,
    })
    expect(fenceMidRes).toEqual({ status: 'blocked' })
  })

  test('Phase D wires R2_session_content and R4_entailment_verifier into frozen requests and preserves digests without legacy env vars when LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true (#820)', async () => {
    phaseDControl.generateCompletionMock.mockReset()
    const seeded = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    await seeded.t.run(ctx => ctx.db.patch(seeded.graph.jobId, { providerModel: undefined }))

    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-phase-d-open-weight',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'openweight820',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-phase-d-open-weight',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const res = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: seeded.graph.jobId,
      expectedRevision: 1,
    })

    expect(res).toMatchObject({ status: 'ready' })
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(2)

    const genParams = phaseDControl.generateCompletionMock.mock.calls[0]![0]!
    expect(genParams.model).toBe('mistralai/mistral-small-2603')
    expect(genParams.max_tokens).toBe(4096)
    expect(genParams.providerOrder).toEqual(['Mistral'])
    expect(genParams.reasoning).toEqual({ enabled: false })
    expect(genParams.requireZeroDataRetention).toBe(true)
    expect(genParams.denyProviderDataCollection).toBe(true)
    expect(genParams.collectLogPayload).toBe(false)

    const verParams = phaseDControl.generateCompletionMock.mock.calls[1]![0]!
    expect(verParams.model).toBe('mistralai/mistral-small-2603')
    expect(verParams.max_tokens).toBe(16384)
    expect(verParams.providerOrder).toEqual(['Mistral'])
    expect(verParams.reasoning).toEqual({ enabled: false })
    expect(verParams.requireZeroDataRetention).toBe(true)
    expect(verParams.denyProviderDataCollection).toBe(true)
    expect(verParams.collectLogPayload).toBe(false)

    const completedJob = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
    expect(completedJob.status).toBe('succeeded')
    expect(completedJob.providerModel).toBe('mistralai/mistral-small-2603')
    expect(completedJob.verifierModel).toBe('mistralai/mistral-small-2603')
    expect(completedJob.providerRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(completedJob.verifierRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  test('Phase D retry after emergency LEARN_MODEL_SLOT_R2_SESSION_CONTENT rollback updates providerModel and executionInputDigest without stale_brief_input loop (#820)', async () => {
    phaseDControl.generateCompletionMock.mockReset()
    const seeded = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    await seeded.t.run(ctx => ctx.db.patch(seeded.graph.jobId, { providerModel: 'mistralai/mistral-small-2603' }))

    // Attempt 1 fails pre-dispatch on default open-weight model -> generation_failed (retry_same_frozen_input)
    phaseDControl.generateCompletionMock.mockRejectedValueOnce(
      Object.assign(new Error('Mistral pre-dispatch outage'), { statusCode: 503, aiGatewayFailureKind: 'not_dispatched' }),
    )
    const firstAttempt = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: seeded.graph.jobId,
      expectedRevision: 1,
    })
    expect(firstAttempt).toEqual({ status: 'generation_failed' })

    // Operator activates emergency rollback on R2 to non-reasoning allowlisted model and learner retries
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'openai/gpt-4o-mini')
    const retried = await seeded.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: seeded.graph.sessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'retry-after-r2-rollback-820',
    })
    expect(retried).toMatchObject({ status: 'pending' })
    if (retried.status !== 'pending') throw new Error('expected pending retry job')

    const retryJob = (await seeded.t.run(ctx => ctx.db.get(retried.jobId)))!
    expect(retryJob.providerModel).toBe('openai/gpt-4o-mini')

    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-phase-d-rollback-retry',
          'openai/gpt-4o-mini',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'rollback820',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-phase-d-rollback-retry',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const secondAttempt = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retried.jobId,
      expectedRevision: 1,
    })
    expect(secondAttempt).toMatchObject({ status: 'ready' })
    const genParams = phaseDControl.generateCompletionMock.mock.calls[1]![0]!
    expect(genParams.model).toBe('openai/gpt-4o-mini')
    expect(genParams.reasoning).toBeUndefined()
    expect(genParams.providerOrder).toBeUndefined()
  })

  test('off-mode legacy Phase D verifier fallback to job.providerModel preserves #642 parity even when legacy model matches an open-weight ID', async () => {
    phaseDControl.generateCompletionMock.mockReset()
    const seeded = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'mistralai/mistral-small-2603')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    await seeded.t.run(ctx => ctx.db.patch(seeded.graph.jobId, { providerModel: 'mistralai/mistral-small-2603' }))

    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-legacy-fallback',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'legacyfb',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-legacy-fallback',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const res = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: seeded.graph.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'ready' })
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(2)

    // #828 (Learn Standard #20): Learner-facing getSessionContent and getSessionContentDelivery
    // on a ready Phase D lesson BEFORE starting MUST NOT expose assessmentRubricSnapshot or server-only metadata.
    const storedContent = await seeded.t.run(ctx => ctx.db.query('sessionContent').first())
    expect(storedContent?.assessmentRubricSnapshot).toBeTruthy()
    const readyQuery = await seeded.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: seeded.graph.sessionId,
    })
    const readyDelivery = await seeded.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: seeded.graph.sessionId,
      idempotencyKey: 'phase-d-ready-disclosure-828',
    })
    expect(readyQuery).not.toBeNull()
    expect(readyDelivery.value).not.toBeNull()
    for (const payload of [readyQuery, readyDelivery.value]) {
      expect(payload).not.toHaveProperty('assessmentRubricSnapshot')
      expect(payload).not.toHaveProperty('providerRequestId')
      expect(payload).not.toHaveProperty('modelRoutingVersion')
      expect(payload).not.toHaveProperty('briefSnapshotId')
      expect(payload).not.toHaveProperty('surfaceManifestDigest')
      expect(payload).not.toHaveProperty('verifierRequestDigest')
      expect(payload).not.toHaveProperty('verificationReceipt')
      expect(payload).not.toHaveProperty('hasLearnerBriefDependencies')
      expect(payload).not.toHaveProperty('teachingExecutionRef')
      expect(JSON.stringify(payload)).not.toContain('assessmentRubricSnapshot')
      expect(JSON.stringify(payload)).not.toContain('passingScorePercent')
    }
  })

  test('Phase D pins R2/R4 dispatch route snapshot so mid-flight slot env mutations commit cleanly while new dispatches use live overrides (#829)', async () => {
    phaseDControl.generateCompletionMock.mockReset()
    const seeded = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    await seeded.t.run(ctx => ctx.db.patch(seeded.graph.jobId, { providerModel: undefined }))

    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        // Mutate R2 slot override mid-flight while R2 call is executing!
        vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-midflight-pin-829',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'midflightpin829',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => {
        // Mutate R4 slot override AND flip routing flag mid-flight while R4 call is executing!
        vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', 'openai/gpt-4o-mini')
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return makeCompletionResponse(
          'ver-midflight-pin-829',
          'mistralai/mistral-small-2603',
          buildPassingVerifierContentFromRequest(verifierParams),
        )
      })

    const res = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: seeded.graph.jobId,
      expectedRevision: 1,
    })

    expect(res).toMatchObject({ status: 'ready' })
    const completedJob = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
    expect(completedJob.status).toBe('succeeded')
    expect(completedJob.reconciliationState).toBe('not_required')
    expect(completedJob.terminalReason).toBeUndefined()
    expect(completedJob.dispatchRouteSnapshot?.r2).toMatchObject({
      mode: 'open_weight_default',
      slot: 'R2_session_content',
      model: 'mistralai/mistral-small-2603',
      providerOrder: ['Mistral'],
      reasoningEnabled: false,
      maxOutputTokens: 4096,
    })
    expect(completedJob.dispatchRouteSnapshot?.r4).toMatchObject({
      mode: 'open_weight_default',
      slot: 'R4_entailment_verifier',
      model: 'mistralai/mistral-small-2603',
      providerOrder: ['Mistral'],
      reasoningEnabled: false,
      maxOutputTokens: 16384,
      requireZeroDataRetention: true,
    })

    // Newly authorized dispatch picks up the live env overrides cleanly
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', 'qwen/qwen3-32b')
    phaseDControl.generateCompletionMock.mockReset()
    const freshSeed = await seedPhaseDGraph()
    await freshSeed.t.run(ctx => ctx.db.patch(freshSeed.graph.jobId, { providerModel: undefined }))

    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-new-dispatch-829',
          'deepseek/deepseek-v3.2',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'newdispatch829',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-new-dispatch-829',
        'qwen/qwen3-32b',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const freshRes = await freshSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: freshSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(freshRes).toMatchObject({ status: 'ready' })
    expect(phaseDControl.generateCompletionMock.mock.calls[0]![0]!.model).toBe('deepseek/deepseek-v3.2')
    expect(phaseDControl.generateCompletionMock.mock.calls[1]![0]!.model).toBe('qwen/qwen3-32b')
  })

  test('Phase D validates observed R4 verifier model identity: accepts approved alias preserving requested verifierModel and fails closed on substitution (#829)', async () => {
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')

    // 1. Approved dated snapshot alias commits cleanly and preserves requested verifierModel separately from verifierObservedModel
    const aliasSeed = await seedPhaseDGraph()
    await aliasSeed.t.run(ctx => ctx.db.patch(aliasSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-alias-829',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'veralias829',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-alias-829',
        'mistralai/mistral-small-2603-20260317',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const aliasRes = await aliasSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: aliasSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(aliasRes).toMatchObject({ status: 'ready' })
    const aliasJob = (await aliasSeed.t.run(ctx => ctx.db.get(aliasSeed.graph.jobId)))!
    expect(aliasJob.status).toBe('succeeded')
    expect(aliasJob.verifierModel).toBe('mistralai/mistral-small-2603')
    expect(aliasJob.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')

    // 2. Unexpected model substitution fails closed and blocks publication without overwriting requested verifierModel
    phaseDControl.generateCompletionMock.mockReset()
    const substSeed = await seedPhaseDGraph()
    await substSeed.t.run(ctx => ctx.db.patch(substSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-subst-829',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'versubst829',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-subst-829',
        'openai/gpt-4o-mini',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const substRes = await substSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: substSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(substRes).toEqual({ status: 'generation_failed' })
    const substJob = (await substSeed.t.run(ctx => ctx.db.get(substSeed.graph.jobId)))!
    expect(substJob.status).toBe('failed')
    expect(substJob.terminalReason).toBe('prose_coverage_unverified')
    expect(substJob.verifierModel).toBe('mistralai/mistral-small-2603')
    expect(substJob.verifierObservedModel).toBeUndefined()
    const substPublished = await substSeed.t.run(ctx => ctx.db.query('sessionContent').collect())
    expect(substPublished).toHaveLength(0)
  })

  test('Stage A R1 regressions: routing-off Phase D write parity, pre-dispatch/retry slot rotation, pre-send rollback settlement, pre-upgrade commit/reconcile, mid-flight R2->R4 rollback fail-closed, entitlement revocation, and routed R4-only provenance (#836)', async () => {
    // 1. Finding 4: Routing-off Phase D preserves exact pinned dev write shape with a dated verifier response
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')
    const offSeed = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-off-parity-836',
          'openrouter/anthropic/claude-d11-gen-2026-03-17',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'offparity836',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-off-parity-836',
        'openrouter/anthropic/claude-d11-ver-2026-03-17',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))

    const offRes = await offSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: offSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(offRes).toMatchObject({ status: 'ready' })
    const offJob = (await offSeed.t.run(ctx => ctx.db.get(offSeed.graph.jobId)))!
    expect(offJob.dispatchRouteSnapshot).toBeUndefined()
    expect(offJob.verifierObservedModel).toBeUndefined()
    expect(offJob.verifierModel).toBe('openrouter/anthropic/claude-d11-ver-2026-03-17')
    expect(offJob.modelRoutingVersion).toBeUndefined()
    const offContent = (await offSeed.t.run(ctx => ctx.db.query('sessionContent').first()))!
    expect(offContent.modelRoutingVersion).toBeUndefined()

    // 2. Finding 1: Revoking owner entitlement during Phase D R2 fails closed before R4 dispatch with ZERO R4 call
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const revokeSeed = await seedPhaseDGraph()
    await revokeSeed.t.run(ctx => ctx.db.patch(revokeSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock.mockImplementationOnce(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      // Revoke owner Learn entitlement while R2 is in flight!
      await revokeSeed.t.run(async (ctx) => {
        const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
        if (user) {
          await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
        }
      })
      return makeCompletionResponse(
        'gen-revoke-836',
        'mistralai/mistral-small-2603',
        JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'revoke836',
        })),
      )
    })
    const revokeRes = await revokeSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: revokeSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(revokeRes).toEqual({ status: 'blocked' })
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(1)
    const revokeJob = (await revokeSeed.t.run(ctx => ctx.db.get(revokeSeed.graph.jobId)))!
    const revokeSession = (await revokeSeed.t.run(ctx => ctx.db.get(revokeSeed.graph.sessionId)))!
    expect(revokeJob.status).toBe('blocked')
    expect(revokeJob.terminalReason).toBe('access_revoked')
    expect(revokeSession.status).toBe('blocked')
    expect(revokeSession.auditReasonCode).toBe('access_revoked')
    expect(await revokeSeed.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

    // 3. Finding 2: Rolling back routing between routed R2 and R4 fails closed with ZERO R4 call even when legacy verifier env var is configured
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openai/gpt-4o')
    const rbMidSeed = await seedPhaseDGraph()
    await rbMidSeed.t.run(ctx => ctx.db.patch(rbMidSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock.mockImplementationOnce(async (params) => {
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      return makeCompletionResponse(
        'gen-rb-mid-836',
        'mistralai/mistral-small-2603',
        JSON.stringify(makeStandardV2Candidate({
          purpose: 'first_lesson',
          workload: 'standard',
          primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
          primarySourceAlias: payload.primarySources[0]!.alias,
          retrievalStatus: 'not_applicable_no_prior_teaching',
          variantTag: 'rbmid836',
        })),
      )
    })
    const rbMidRes = await rbMidSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: rbMidSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(rbMidRes).toEqual({ status: 'blocked' })
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(1)
    const rbMidJob = (await rbMidSeed.t.run(ctx => ctx.db.get(rbMidSeed.graph.jobId)))!
    expect(rbMidJob.status).toBe('blocked')
    expect(rbMidJob.terminalReason).toBe('provider_unavailable')
    expect(await rbMidSeed.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

    // 4. Finding 5A: Expiring preparing_input lease before dispatch + rotating R2 sends fresh live model (never superseded model)
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const rotLeaseSeed = await seedPhaseDGraph()
    await rotLeaseSeed.t.run(ctx => ctx.db.patch(rotLeaseSeed.graph.jobId, { providerModel: undefined }))
    const l1 = await rotLeaseSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: rotLeaseSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (l1.kind !== 'leased') throw new Error('Expected lease')
    await rotLeaseSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: rotLeaseSeed.graph.jobId,
      leaseToken: l1.leaseToken,
      expectedRevision: l1.revision,
    })
    const afterBeginJob = (await rotLeaseSeed.t.run(ctx => ctx.db.get(rotLeaseSeed.graph.jobId)))!
    // dispatchRouteSnapshot MUST NOT be frozen before the dispatch boundary!
    expect(afterBeginJob.dispatchRouteSnapshot).toBeUndefined()
    // Expire preparing_input lease and rotate R2 before first send
    await rotLeaseSeed.t.run(ctx => ctx.db.patch(rotLeaseSeed.graph.jobId, { leaseExpiresAt: Date.now() - 10_000 }))
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
    const recLease = await rotLeaseSeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(recLease.recovered).toBe(1)
    const requeuedJob = (await rotLeaseSeed.t.run(ctx => ctx.db.get(rotLeaseSeed.graph.jobId)))!
    expect(requeuedJob.status).toBe('queued')
    let sentR2Model = ''
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        sentR2Model = params.model
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-rot-lease-836',
          'deepseek/deepseek-v3.2',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'rotlease836',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-rot-lease-836',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))
    const rotLeaseRes = await rotLeaseSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: rotLeaseSeed.graph.jobId,
      expectedRevision: requeuedJob.revision,
    })
    expect(rotLeaseRes).toMatchObject({ status: 'ready' })
    expect(sentR2Model).toBe('deepseek/deepseek-v3.2')
    const rotLeaseFinal = (await rotLeaseSeed.t.run(ctx => ctx.db.get(rotLeaseSeed.graph.jobId)))!
    expect(rotLeaseFinal.dispatchRouteSnapshot?.r2?.model).toBe('deepseek/deepseek-v3.2')

    // 5. Finding 5B: Rotating R2 right before mark_dispatch AND R4 right before mark_verifier_dispatch triggers route_changed and sends fresh live models
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const preMarkSeed = await seedPhaseDGraph()
    await preMarkSeed.t.run(ctx => ctx.db.patch(preMarkSeed.graph.jobId, { providerModel: undefined }))
    const lPre = await preMarkSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lPre.kind !== 'leased') throw new Error('Expected lease')
    const bPre = await preMarkSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: lPre.revision,
    })
    const inputPre = await preMarkSeed.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
    })
    expect('phaseD' in inputPre && inputPre.phaseD).toBeTruthy()
    // Rotate R2 RIGHT BEFORE mark_dispatch!
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
    const staleMarkRes = await preMarkSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
      providerRequestDigest: sha256LearnDigest('old-wire'),
      briefPayloadDigest: sha256LearnDigest('old-brief'),
      providerRequestBytes: 512,
      providerModel: 'mistralai/mistral-small-2603',
      dispatchRouteSnapshotR2: ('phaseD' in inputPre ? inputPre.phaseD?.r2RouteSnapshot : undefined),
      dispatchProtocolVersion: 2,
    })
    expect(staleMarkRes).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: { mode: 'open_weight_default', model: 'deepseek/deepseek-v3.2' },
    })
    const jobAfterRouteChange = (await preMarkSeed.t.run(ctx => ctx.db.get(preMarkSeed.graph.jobId)))!
    expect(jobAfterRouteChange.checkpoint).toBe('preparing_input')
    expect(jobAfterRouteChange.dispatchRouteSnapshot).toBeUndefined()
    // Now rotate R4 right before mark_verifier_dispatch!
    const freshWireDigest = sha256LearnDigest('fresh-r2-wire')
    const okMarkR2 = await preMarkSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
      providerRequestDigest: freshWireDigest,
      briefPayloadDigest: sha256LearnDigest('fresh-brief'),
      providerRequestBytes: 512,
      providerModel: 'deepseek/deepseek-v3.2',
      dispatchRouteSnapshotR2: staleMarkRes.status === 'route_changed' ? staleMarkRes.r2RouteSnapshot : undefined,
      dispatchProtocolVersion: 2,
    })
    expect(okMarkR2).toEqual({ status: 'ok' })
    await preMarkSeed.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
      providerResponseId: 'gen-pre-mark-836',
      providerResponseModel: 'deepseek/deepseek-v3.2',
      providerRequestDigest: freshWireDigest,
    })
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', 'qwen/qwen3-32b')
    const staleMarkR4 = await preMarkSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preMarkSeed.graph.jobId,
      leaseToken: lPre.leaseToken,
      expectedRevision: bPre.revision,
      providerRequestDigest: freshWireDigest,
      candidateDigest: sha256LearnDigest('cand-836'),
      verifierRequestDigest: sha256LearnDigest('old-r4-wire'),
      verifierModel: 'mistralai/mistral-small-2603',
      verifierRouted: true,
      dispatchProtocolVersion: 2,
    })
    expect(staleMarkR4).toMatchObject({
      status: 'route_changed',
      r4RouteSnapshot: { mode: 'open_weight_default', model: 'qwen/qwen3-32b' },
    })

    // 6. Finding 5C: Second R2 slot rotation after retrySessionContentGeneration does NOT break retry with stale_brief_input
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const retrySeed = await seedPhaseDGraph()
    await retrySeed.t.run(ctx => ctx.db.patch(retrySeed.graph.jobId, { providerModel: undefined }))
    // First attempt fails pre-dispatch (e.g. provider unavailable before dispatch)
    const lRetry1 = await retrySeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retrySeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lRetry1.kind !== 'leased') throw new Error('Expected lease')
    const bRetry1 = await retrySeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retrySeed.graph.jobId,
      leaseToken: lRetry1.leaseToken,
      expectedRevision: lRetry1.revision,
    })
    await retrySeed.t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retrySeed.graph.jobId,
      leaseToken: lRetry1.leaseToken,
      expectedRevision: bRetry1.revision,
      reason: 'provider_unavailable',
      sessionStatus: 'generation_failed',
      reconciliationState: 'not_required',
    })
    // First rotation before learner clicks retry
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
    const failedSession = (await retrySeed.t.run(ctx => ctx.db.get(retrySeed.graph.sessionId)))!
    const retried = await retrySeed.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: retrySeed.graph.sessionId,
      expectedSessionRevision: failedSession.revision,
      idempotencyKey: 'retry-second-rotation-836',
    })
    // SECOND R2 rotation BEFORE the retry worker runs!
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'qwen/qwen3-32b')
    let retrySentModel = ''
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        retrySentModel = params.model
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-retry-rot2-836',
          'qwen/qwen3-32b',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'retryrot2',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => makeCompletionResponse(
        'ver-retry-rot2-836',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))
    const retryExecRes = await retrySeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: retried.jobId,
      expectedRevision: 1,
    })
    expect(retryExecRes).toMatchObject({ status: 'ready' })
    expect(retrySentModel).toBe('qwen/qwen3-32b')

    // 7. Finding 6: Disabling routing after preparing_input lease expires settles BOTH job AND planned session (never strands session in 'planned'!),
    //    and pre-send rollback on attempt 1 settles both job & session so the learner retry path succeeds!
    phaseDControl.generateCompletionMock.mockReset()
    const preSendRbSeed = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    await preSendRbSeed.t.run(ctx => ctx.db.patch(preSendRbSeed.graph.jobId, { providerModel: undefined }))
    const lRb = await preSendRbSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preSendRbSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lRb.kind !== 'leased') throw new Error('Expected lease')
    await preSendRbSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preSendRbSeed.graph.jobId,
      leaseToken: lRb.leaseToken,
      expectedRevision: lRb.revision,
    })
    await preSendRbSeed.t.run(ctx => ctx.db.patch(preSendRbSeed.graph.jobId, { leaseExpiresAt: Date.now() - 10_000 }))
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    await preSendRbSeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    const rbRequeuedJob = (await preSendRbSeed.t.run(ctx => ctx.db.get(preSendRbSeed.graph.jobId)))!
    const preSendRbRes = await preSendRbSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preSendRbSeed.graph.jobId,
      expectedRevision: rbRequeuedJob.revision,
    })
    expect(preSendRbRes).toEqual({ status: 'generation_failed' })
    expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()
    const preSendRbJob = (await preSendRbSeed.t.run(ctx => ctx.db.get(preSendRbSeed.graph.jobId)))!
    const preSendRbSession = (await preSendRbSeed.t.run(ctx => ctx.db.get(preSendRbSeed.graph.sessionId)))!
    expect(preSendRbJob.status).toBe('failed')
    expect(preSendRbJob.terminalReason).toBe('provider_unavailable')
    expect(preSendRbSession.status).toBe('generation_failed')

    // Subcase 7B: Pre-send rollback on attempt 1 settles BOTH job and session so learner retrySessionContentGeneration succeeds!
    const attempt1RbSeed = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    await attempt1RbSeed.t.run(ctx => ctx.db.patch(attempt1RbSeed.graph.jobId, {
      providerModel: 'mistralai/mistral-small-2603',
      modelRoutingVersion: 'learn-model-routing.v1',
    }))
    const attempt1RbRes = await attempt1RbSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: attempt1RbSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(attempt1RbRes).toEqual({ status: 'generation_failed' })
    expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()
    const attempt1RbSession = (await attempt1RbSeed.t.run(ctx => ctx.db.get(attempt1RbSeed.graph.sessionId)))!
    expect(attempt1RbSession.status).toBe('generation_failed')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const retryAfterRb = await attempt1RbSeed.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: attempt1RbSeed.graph.sessionId,
      expectedSessionRevision: attempt1RbSession.revision,
      idempotencyKey: 'retry-after-presend-rb-836',
    })
    expect(retryAfterRb.status).toBe('pending')

    // Subcase 7C: Direct markSessionContentDispatchStarted refusal after rollback throws distinct rollback error (not lease loss)
    const directPreMarkRb = await seedPhaseDGraph()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
    await directPreMarkRb.t.run(ctx => ctx.db.patch(directPreMarkRb.graph.jobId, { providerModel: undefined }))
    const lDirectRb = await directPreMarkRb.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directPreMarkRb.graph.jobId,
      expectedRevision: 1,
    })
    if (lDirectRb.kind !== 'leased') throw new Error('Expected lease')
    const bDirectRb = await directPreMarkRb.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directPreMarkRb.graph.jobId,
      leaseToken: lDirectRb.leaseToken,
      expectedRevision: lDirectRb.revision,
    })
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    await expect(directPreMarkRb.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directPreMarkRb.graph.jobId,
      leaseToken: lDirectRb.leaseToken,
      expectedRevision: bDirectRb.revision,
      providerRequestDigest: sha256LearnDigest('rb-wire'),
      briefPayloadDigest: sha256LearnDigest('rb-brief'),
      providerRequestBytes: 512,
      providerModel: 'mistralai/mistral-small-2603',
    })).rejects.toThrow(/Session-content provider routing rolled back/)

    // 8. Finding 7: Pre-upgrade in-flight job without dispatchRouteSnapshot commits cleanly after slot rotation,
    //    and unreconstructable historical R4 route routes to reconciliationState='required' (never silent stale_brief_input / not_required)
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const preUpgradeSeed = await seedPhaseDGraph()
    await preUpgradeSeed.t.run(ctx => ctx.db.patch(preUpgradeSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-preupgrade-836',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'preupgrade836',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => {
        // Simulate pre-upgrade in-flight job (strip dispatchRouteSnapshot!) + mutate R2/R4 slot overrides + flip routing off!
        await preUpgradeSeed.t.run(ctx => ctx.db.patch(preUpgradeSeed.graph.jobId, { dispatchRouteSnapshot: undefined }))
        vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
        vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', 'qwen/qwen3-32b')
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return makeCompletionResponse(
          'ver-preupgrade-836',
          'mistralai/mistral-small-2603',
          buildPassingVerifierContentFromRequest(verifierParams),
        )
      })
    const preUpgradeRes = await preUpgradeSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpgradeSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(preUpgradeRes).toMatchObject({ status: 'ready' })
    const preUpgradeJob = (await preUpgradeSeed.t.run(ctx => ctx.db.get(preUpgradeSeed.graph.jobId)))!
    expect(preUpgradeJob.status).toBe('succeeded')
    expect(preUpgradeJob.reconciliationState).toBe('not_required')

    // Subcase 7B: Unreconstructable historical R4 route without dispatchRouteSnapshot routes to reconciliationState='required'
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const unrecSeed = await seedPhaseDGraph()
    await unrecSeed.t.run(ctx => ctx.db.patch(unrecSeed.graph.jobId, { providerModel: undefined }))
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-unrec-836',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'unrec836',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => {
        await unrecSeed.t.run(ctx => ctx.db.patch(unrecSeed.graph.jobId, {
          dispatchRouteSnapshot: undefined,
          verifierModel: 'unallowlisted/unknown-historical-model',
        }))
        return makeCompletionResponse(
          'ver-unrec-836',
          'mistralai/mistral-small-2603',
          buildPassingVerifierContentFromRequest(verifierParams),
        )
      })
    const unrecRes = await unrecSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: unrecSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(unrecRes).toEqual({ status: 'blocked' })
    const unrecJob = (await unrecSeed.t.run(ctx => ctx.db.get(unrecSeed.graph.jobId)))!
    expect(unrecJob.status).toBe('blocked')
    expect(unrecJob.terminalReason).toBe('reconciliation_required')
    expect(unrecJob.reconciliationState).toBe('required')

    // 9. Finding 10: Routed R4-only execution (legacy R2 -> routing enabled before R4 -> rolled back during R4)
    //    stamps modelRoutingVersion on learnJobs AND carries it onto published sessionContent without claiming R2 was routed!
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const r4OnlySeed = await seedPhaseDGraph()
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        // Enable routing AFTER R2 dispatched legacy and BEFORE R4 dispatches!
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-r4only-836',
          'openrouter/anthropic/claude-d11-gen',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'r4only836',
          })),
        )
      })
      .mockImplementationOnce(async (verifierParams) => {
        // Roll back routing while routed R4 is in flight!
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return makeCompletionResponse(
          'ver-r4only-836',
          'mistralai/mistral-small-2603-20260317',
          buildPassingVerifierContentFromRequest(verifierParams),
        )
      })
    const r4OnlyRes = await r4OnlySeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: r4OnlySeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(r4OnlyRes).toMatchObject({ status: 'ready' })
    const r4OnlyJob = (await r4OnlySeed.t.run(ctx => ctx.db.get(r4OnlySeed.graph.jobId)))!
    expect(r4OnlyJob.dispatchRouteSnapshot?.r2).toBeUndefined()
    expect(r4OnlyJob.dispatchRouteSnapshot?.r4).toMatchObject({
      mode: 'open_weight_default',
      model: 'mistralai/mistral-small-2603',
    })
    expect(r4OnlyJob.modelRoutingVersion).toBe('learn-model-routing.v1')
    expect(r4OnlyJob.verifierModel).toBe('mistralai/mistral-small-2603')
    expect(r4OnlyJob.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')
    const r4OnlyContent = (await r4OnlySeed.t.run(ctx => ctx.db.query('sessionContent').first()))!
    expect(r4OnlyContent.modelRoutingVersion).toBe('learn-model-routing.v1')
  })

  test('Stage A R2 regressions: pre-upgrade Phase D refusal, same-name routed snapshot requirement, routing-off recovery & read/write parity, post-begin brief rebinding, and snapshotless routed-R2 + legacy-R4 reconstruction (#836)', async () => {
    phaseDControl.enabled = true
    phaseDControl.responses = false

    // 1. Finding 1: Pre-upgrade Phase D caller (omitting dispatchProtocolVersion) receives { status: 'stale' }
    //    on route_changed and entitlement revocation (while still settling revoked work) so old workers stop with 0 sends!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const preUpSeed = await seedPhaseDGraph()
    await preUpSeed.t.run(ctx => ctx.db.patch(preUpSeed.graph.jobId, { providerModel: undefined }))
    const lPreUp = await preUpSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lPreUp.kind !== 'leased') throw new Error('Expected lease')
    const bPreUp = await preUpSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpSeed.graph.jobId,
      leaseToken: lPreUp.leaseToken,
      expectedRevision: lPreUp.revision,
    })
    // Rotate R2 right before mark_dispatch from a pre-upgrade caller (no dispatchProtocolVersion)
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
    const preUpRouteMark = await preUpSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpSeed.graph.jobId,
      leaseToken: lPreUp.leaseToken,
      expectedRevision: bPreUp.revision,
      providerRequestDigest: sha256LearnDigest('preup-r2-wire'),
      briefPayloadDigest: sha256LearnDigest('preup-r2-brief'),
      providerRequestBytes: 512,
      providerModel: 'mistralai/mistral-small-2603',
    })
    expect(preUpRouteMark).toEqual({ status: 'stale', reason: 'stale_brief_input' })
    const preUpJobAfterRoute = (await preUpSeed.t.run(ctx => ctx.db.get(preUpSeed.graph.jobId)))!
    expect(preUpJobAfterRoute.checkpoint).toBe('preparing_input')
    expect(preUpJobAfterRoute.dispatchRouteSnapshot).toBeUndefined()

    // Revoke entitlement before mark_dispatch from pre-upgrade Phase D caller: settles revoked work AND returns 'stale'
    await preUpSeed.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    const preUpRevokeR2 = await preUpSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpSeed.graph.jobId,
      leaseToken: lPreUp.leaseToken,
      expectedRevision: bPreUp.revision,
      providerRequestDigest: sha256LearnDigest('preup-r2-wire-2'),
      briefPayloadDigest: sha256LearnDigest('preup-r2-brief-2'),
      providerRequestBytes: 512,
      providerModel: 'deepseek/deepseek-v3.2',
    })
    expect(preUpRevokeR2).toEqual({ status: 'stale', reason: 'stale_brief_input' })
    expect((await preUpSeed.t.run(ctx => ctx.db.get(preUpSeed.graph.jobId)))!).toMatchObject({
      status: 'blocked',
      terminalReason: 'access_revoked',
    })
    expect((await preUpSeed.t.run(ctx => ctx.db.get(preUpSeed.graph.sessionId)))!).toMatchObject({
      status: 'blocked',
      auditReasonCode: 'access_revoked',
    })

    // Pre-upgrade Phase D caller on mark_verifier_dispatch: route_changed -> 'stale', revoked -> settles + 'stale'
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const preUpR4Seed = await seedPhaseDGraph()
    await preUpR4Seed.t.run(ctx => ctx.db.patch(preUpR4Seed.graph.jobId, { providerModel: undefined }))
    const lPreUpR4 = await preUpR4Seed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      expectedRevision: 1,
    })
    if (lPreUpR4.kind !== 'leased') throw new Error('Expected lease')
    const bPreUpR4 = await preUpR4Seed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      leaseToken: lPreUpR4.leaseToken,
      expectedRevision: lPreUpR4.revision,
    })
    const liveR2Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true }))
    const r2WirePreUp = sha256LearnDigest('preup-r4-r2wire')
    expect(await preUpR4Seed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      leaseToken: lPreUpR4.leaseToken,
      expectedRevision: bPreUpR4.revision,
      providerRequestDigest: r2WirePreUp,
      briefPayloadDigest: sha256LearnDigest('preup-r4-brief'),
      providerRequestBytes: 512,
      providerModel: liveR2Snap.model,
      dispatchRouteSnapshotR2: liveR2Snap,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })
    await preUpR4Seed.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      leaseToken: lPreUpR4.leaseToken,
      expectedRevision: bPreUpR4.revision,
      providerResponseId: 'gen-preup-r4-01',
      providerResponseModel: liveR2Snap.model,
      providerRequestDigest: r2WirePreUp,
    })
    const preUpR4MissingSnap = await preUpR4Seed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      leaseToken: lPreUpR4.leaseToken,
      expectedRevision: bPreUpR4.revision,
      providerRequestDigest: r2WirePreUp,
      candidateDigest: sha256LearnDigest('preup-cand'),
      verifierRequestDigest: sha256LearnDigest('preup-r4-wire'),
      verifierModel: 'mistralai/mistral-small-2603',
    })
    expect(preUpR4MissingSnap).toEqual({ status: 'stale', reason: 'stale_brief_input' })
    await preUpR4Seed.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    const preUpR4Revoked = await preUpR4Seed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preUpR4Seed.graph.jobId,
      leaseToken: lPreUpR4.leaseToken,
      expectedRevision: bPreUpR4.revision,
      providerRequestDigest: r2WirePreUp,
      candidateDigest: sha256LearnDigest('preup-cand'),
      verifierRequestDigest: sha256LearnDigest('preup-r4-wire'),
      verifierModel: 'mistralai/mistral-small-2603',
    })
    expect(preUpR4Revoked).toEqual({ status: 'stale', reason: 'stale_brief_input' })
    expect((await preUpR4Seed.t.run(ctx => ctx.db.get(preUpR4Seed.graph.jobId)))!).toMatchObject({
      status: 'blocked',
      terminalReason: 'access_revoked',
    })

    // 2. Finding 2: Routing enabled at R2 or R4 mark requires a matching open_weight_default snapshot
    //    EVEN WHEN legacy model name equals the routed default (mistralai/mistral-small-2603)!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const sameNameSeed = await seedPhaseDGraph()
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'mistralai/mistral-small-2603')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'mistralai/mistral-small-2603')
    await sameNameSeed.t.run(ctx => ctx.db.patch(sameNameSeed.graph.jobId, { providerModel: 'mistralai/mistral-small-2603' }))
    const lSame = await sameNameSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lSame.kind !== 'leased') throw new Error('Expected lease')
    const bSame = await sameNameSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: lSame.revision,
    })
    // Routing turns ON right before R2 mark! Worker submits matching model name WITHOUT open_weight_default snapshot
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const sameNameR2Missing = await sameNameSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerRequestDigest: sha256LearnDigest('same-name-r2-wire'),
      briefPayloadDigest: sha256LearnDigest('same-name-r2-brief'),
      providerRequestBytes: 512,
      providerModel: 'mistralai/mistral-small-2603',
      dispatchProtocolVersion: 2,
    })
    expect(sameNameR2Missing).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: {
        mode: 'open_weight_default',
        model: 'mistralai/mistral-small-2603',
        denyProviderDataCollection: true,
        collectLogPayload: false,
      },
    })
    // Also reject legacy_passthrough snapshot with matching model name!
    const legacyR2Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', {
      legacyModel: 'mistralai/mistral-small-2603',
      enabled: false,
    }))
    const sameNameR2Legacy = await sameNameSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerRequestDigest: sha256LearnDigest('same-name-r2-wire-2'),
      briefPayloadDigest: sha256LearnDigest('same-name-r2-brief'),
      providerRequestBytes: 512,
      providerModel: 'mistralai/mistral-small-2603',
      dispatchRouteSnapshotR2: legacyR2Snap,
      dispatchProtocolVersion: 2,
    })
    expect(sameNameR2Legacy).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
    })
    // Authorize R2 with full routed snapshot, then test R4 mark with same model name & missing/legacy snapshot
    const r2SameWire = sha256LearnDigest('same-name-r2-wire-routed')
    expect(await sameNameSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerRequestDigest: r2SameWire,
      briefPayloadDigest: sha256LearnDigest('same-name-r2-brief'),
      providerRequestBytes: 512,
      providerModel: liveR2Snap.model,
      dispatchRouteSnapshotR2: liveR2Snap,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })
    await sameNameSeed.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerResponseId: 'gen-same-name-r2-01',
      providerResponseModel: liveR2Snap.model,
      providerRequestDigest: r2SameWire,
    })
    const sameNameR4Missing = await sameNameSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerRequestDigest: r2SameWire,
      candidateDigest: sha256LearnDigest('same-name-cand'),
      verifierRequestDigest: sha256LearnDigest('same-name-r4-wire'),
      verifierModel: 'mistralai/mistral-small-2603',
      dispatchProtocolVersion: 2,
    })
    expect(sameNameR4Missing).toMatchObject({
      status: 'route_changed',
      r4RouteSnapshot: {
        mode: 'open_weight_default',
        model: 'mistralai/mistral-small-2603',
        denyProviderDataCollection: true,
        requireZeroDataRetention: true,
        collectLogPayload: false,
      },
    })
    const legacyR4Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'mistralai/mistral-small-2603',
      enabled: false,
    }))
    const sameNameR4Legacy = await sameNameSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: sameNameSeed.graph.jobId,
      leaseToken: lSame.leaseToken,
      expectedRevision: bSame.revision,
      providerRequestDigest: r2SameWire,
      candidateDigest: sha256LearnDigest('same-name-cand'),
      verifierRequestDigest: sha256LearnDigest('same-name-r4-wire'),
      verifierModel: 'mistralai/mistral-small-2603',
      dispatchRouteSnapshotR4: legacyR4Snap,
      dispatchProtocolVersion: 2,
    })
    expect(sameNameR4Legacy).toMatchObject({
      status: 'route_changed',
      r4RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
    })

    // 3. Finding 4A: Routing-off exhausted retry recovery on a frozen-brief Phase D job leaves session 'planned'
    //    and preserves exact base parity cost (2 ranges / 2 reads / 1 write), while routed exhausted retry settles session!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    const offRecoveryCost = { ranges: 0, rows: 0, writes: 0 }
    const offRecoverySeed = await seedPhaseDGraph({ cost: offRecoveryCost })
    for (let attempt = 1; attempt <= 2; attempt++) {
      const currentJob = (await offRecoverySeed.t.run(ctx => ctx.db.get(offRecoverySeed.graph.jobId)))!
      const leased = await offRecoverySeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: offRecoverySeed.graph.jobId,
        expectedRevision: currentJob.revision,
      })
      if (leased.kind !== 'leased') throw new Error(`Expected lease on attempt ${attempt}`)
      await offRecoverySeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: offRecoverySeed.graph.jobId,
        leaseToken: leased.leaseToken,
        expectedRevision: leased.revision,
      })
      await offRecoverySeed.t.run(ctx => ctx.db.patch(offRecoverySeed.graph.jobId, { leaseExpiresAt: Date.now() - 10_000 }))
      if (attempt === 1) {
        await offRecoverySeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
      }
    }
    // Measure exhausted-attempt recovery with default-off epochs (exact #642 parity: 2 ranges / 2 reads / 1 write!)
    phaseDControl.enabled = false
    const offExhaustedMeasured = await offRecoverySeed.t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
      const metrics = await ctx.meta.getTransactionMetrics()
      return {
        result,
        ranges: metrics.databaseQueries.used,
        rows: metrics.documentsRead.used,
        writes: metrics.documentsWritten.used,
      }
    })
    phaseDControl.enabled = true
    expect(offExhaustedMeasured).toEqual({
      result: { recovered: 0, blocked: 1 },
      ranges: 2,
      rows: 2,
      writes: 1,
    })
    const offExhaustedJob = (await offRecoverySeed.t.run(ctx => ctx.db.get(offRecoverySeed.graph.jobId)))!
    const offExhaustedSession = (await offRecoverySeed.t.run(ctx => ctx.db.get(offRecoverySeed.graph.sessionId)))!
    expect(offExhaustedJob.status).toBe('failed')
    expect(offExhaustedJob.terminalReason).toBe('attempt_limit_exhausted')
    expect(offExhaustedSession.status).toBe('planned')

    // Routed exhausted retry STILL settles session to generation_failed!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const routedRecoverySeed = await seedPhaseDGraph()
    await routedRecoverySeed.t.run(ctx => ctx.db.patch(routedRecoverySeed.graph.jobId, { providerModel: undefined }))
    for (let attempt = 1; attempt <= 2; attempt++) {
      const currentJob = (await routedRecoverySeed.t.run(ctx => ctx.db.get(routedRecoverySeed.graph.jobId)))!
      const leased = await routedRecoverySeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: routedRecoverySeed.graph.jobId,
        expectedRevision: currentJob.revision,
      })
      if (leased.kind !== 'leased') throw new Error(`Expected lease on attempt ${attempt}`)
      await routedRecoverySeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: routedRecoverySeed.graph.jobId,
        leaseToken: leased.leaseToken,
        expectedRevision: leased.revision,
      })
      await routedRecoverySeed.t.run(ctx => ctx.db.patch(routedRecoverySeed.graph.jobId, { leaseExpiresAt: Date.now() - 10_000 }))
      await routedRecoverySeed.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    }
    const routedExhaustedSession = (await routedRecoverySeed.t.run(ctx => ctx.db.get(routedRecoverySeed.graph.sessionId)))!
    expect(routedExhaustedSession.status).toBe('generation_failed')
    expect(routedExhaustedSession.auditReasonCode).toBe('attempt_limit_exhausted')

    // 4. Finding 4B (#836) + F2 (#844):
    //    - Legacy non-Phase-D ordinary begin/mark_dispatch/mark_verifier_dispatch with routing off perform ZERO extra hasLearnV2Access reads (exact #642 parity).
    //    - Unrouted Phase D jobs (with briefSnapshotId) enforce live cohort entitlement & deletion-tombstone checks at every external dispatch
    //      independently of LEARN_OPEN_WEIGHT_ROUTING_ENABLED, while preserving routing-off begin parity.
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    phaseDControl.enabled = false
    const legacyOffSeed = await seedPhaseDGraph({ cost: { ranges: 0, rows: 0, writes: 0 } })
    const lLegacyOff = await legacyOffSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacyOffSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lLegacyOff.kind !== 'leased') throw new Error('Expected legacy lease')
    await legacyOffSeed.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    const bLegacyOff = await legacyOffSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacyOffSeed.graph.jobId,
      leaseToken: lLegacyOff.leaseToken,
      expectedRevision: lLegacyOff.revision,
    })
    expect(bLegacyOff.status).toBe('running')
    expect(await legacyOffSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacyOffSeed.graph.jobId,
      leaseToken: lLegacyOff.leaseToken,
      expectedRevision: bLegacyOff.revision,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })
    expect(await legacyOffSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacyOffSeed.graph.jobId,
      leaseToken: lLegacyOff.leaseToken,
      expectedRevision: bLegacyOff.revision,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })

    phaseDControl.enabled = true
    const offPubSeed = await seedPhaseDGraph({ cost: { ranges: 0, rows: 0, writes: 0 } })
    const lOffPub = await offPubSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: offPubSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lOffPub.kind !== 'leased') throw new Error('Expected lease')
    const bOffPub = await offPubSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: offPubSeed.graph.jobId,
      leaseToken: lOffPub.leaseToken,
      expectedRevision: lOffPub.revision,
    })
    expect(bOffPub.status).toBe('running')
    // Revoking entitlement after begin MUST block unrouted Phase D mark_dispatch cleanly!
    await offPubSeed.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    const offR2Wire = sha256LearnDigest('off-pub-r2-wire')
    expect(await offPubSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: offPubSeed.graph.jobId,
      leaseToken: lOffPub.leaseToken,
      expectedRevision: bOffPub.revision,
      providerRequestDigest: offR2Wire,
      briefPayloadDigest: sha256LearnDigest('off-pub-brief'),
      providerRequestBytes: 512,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'blocked', reason: 'access_revoked' })

    // 5. Finding 5: Routing turns ON after Phase D begin (brief frozen for legacy openai/gpt-4o) ->
    //    mark_dispatch ALWAYS verifies unsent brief executionInputDigest against live R2 model even when submitted snapshot matches live R2,
    //    rebinds before first R2 send, and publishes 'ready' (NOT stale_brief_input)!
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const postBeginSeed = await seedPhaseDGraph()
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o')
    await postBeginSeed.t.run(ctx => ctx.db.patch(postBeginSeed.graph.jobId, { providerModel: 'openai/gpt-4o' }))
    const lPostBegin = await postBeginSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: postBeginSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lPostBegin.kind !== 'leased') throw new Error('Expected lease')
    const bPostBegin = await postBeginSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: postBeginSeed.graph.jobId,
      leaseToken: lPostBegin.leaseToken,
      expectedRevision: lPostBegin.revision,
    })
    const briefBeforeRouteOn = (await postBeginSeed.t.run(async (ctx) => {
      const job = (await ctx.db.get(postBeginSeed.graph.jobId))!
      return await ctx.db.get(job.briefSnapshotId!)
    }))!
    const preRouteExecutionDigest = briefBeforeRouteOn.executionInputDigest
    // Turn routing ON AFTER begin froze the brief for openai/gpt-4o!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const liveR2ForPostBegin = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true }))
    // Submit the EXACT live routed snapshot (routeMismatched === false!) — mark_dispatch must STILL rebind the brief first!
    const rebindMarkRes = await postBeginSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: postBeginSeed.graph.jobId,
      leaseToken: lPostBegin.leaseToken,
      expectedRevision: bPostBegin.revision,
      providerRequestDigest: sha256LearnDigest('post-begin-stale-digest-wire'),
      briefPayloadDigest: sha256LearnDigest('post-begin-brief-payload'),
      providerRequestBytes: 512,
      providerModel: liveR2ForPostBegin.model,
      dispatchRouteSnapshotR2: liveR2ForPostBegin,
      dispatchProtocolVersion: 2,
    })
    expect(rebindMarkRes).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
    })
    expect(rebindMarkRes.status === 'route_changed' ? rebindMarkRes.executionInputDigest : undefined).toBeTruthy()
    expect(rebindMarkRes.status === 'route_changed' ? rebindMarkRes.executionInputDigest : undefined).not.toBe(preRouteExecutionDigest)
    const jobAfterRebind = (await postBeginSeed.t.run(ctx => ctx.db.get(postBeginSeed.graph.jobId)))!
    expect(jobAfterRebind.checkpoint).toBe('preparing_input')
    expect(jobAfterRebind.dispatchRouteSnapshot).toBeUndefined()
    // Now run full pipeline with the rebound brief via executePhaseDSessionContentPipeline and confirm commit publishes 'ready'!
    const inputAfterRebind = await postBeginSeed.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: postBeginSeed.graph.jobId,
      leaseToken: lPostBegin.leaseToken,
      expectedRevision: bPostBegin.revision,
    })
    if (!('phaseD' in inputAfterRebind) || !inputAfterRebind.phaseD) throw new Error('Expected Phase D input')
    const { executePhaseDSessionContentPipeline } = await import('./learnV2SessionContent')
    phaseDControl.generateCompletionMock
      .mockImplementationOnce(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return makeCompletionResponse(
          'gen-post-begin-rebind-836',
          'mistralai/mistral-small-2603',
          JSON.stringify(makeStandardV2Candidate({
            purpose: 'first_lesson',
            workload: 'standard',
            primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
            primarySourceAlias: payload.primarySources[0]!.alias,
            retrievalStatus: 'not_applicable_no_prior_teaching',
            variantTag: 'postbegin836',
          })),
        )
      })
      .mockImplementationOnce(async verifierParams => makeCompletionResponse(
        'ver-post-begin-rebind-836',
        'mistralai/mistral-small-2603',
        buildPassingVerifierContentFromRequest(verifierParams),
      ))
    const postBeginOutcome = await executePhaseDSessionContentPipeline({
      tokenIdentifier: OWNER.tokenIdentifier,
      phaseD: inputAfterRebind.phaseD,
      sessionContentRoute: resolveLearnModelRoute('R2_session_content', { legacyModel: 'openai/gpt-4o', enabled: true }),
      bridge: {
        markDispatch: async dispatchArgs => await postBeginSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: postBeginSeed.graph.jobId,
          leaseToken: lPostBegin.leaseToken,
          expectedRevision: bPostBegin.revision,
          ...dispatchArgs,
        }),
        recordResponse: async (responseArgs) => {
          await postBeginSeed.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: postBeginSeed.graph.jobId,
            leaseToken: lPostBegin.leaseToken,
            expectedRevision: bPostBegin.revision,
            ...responseArgs,
          })
          return { status: 'ok' as const }
        },
        markVerifierDispatch: async verifierArgs => await postBeginSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: postBeginSeed.graph.jobId,
          leaseToken: lPostBegin.leaseToken,
          expectedRevision: bPostBegin.revision,
          ...verifierArgs,
        }),
        commit: async commitArgs => await postBeginSeed.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: postBeginSeed.graph.jobId,
          leaseToken: lPostBegin.leaseToken,
          expectedRevision: bPostBegin.revision,
          ...commitArgs,
        }),
        terminalize: async (termArgs) => {
          await postBeginSeed.t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: postBeginSeed.graph.jobId,
            leaseToken: lPostBegin.leaseToken,
            expectedRevision: bPostBegin.revision,
            ...termArgs,
          })
        },
      },
    })
    expect(postBeginOutcome).toMatchObject({ status: 'ready' })
    expect(phaseDControl.generateCompletionMock).toHaveBeenCalledTimes(2)

    // 6. Finding 6: Snapshotless historical routed-R2 + rolled-back legacy-R4 Phase D job
    //    evaluates R4 modes independently of R2 modelRoutingVersion and publishes 'ready' on exact digest match!
    phaseDControl.generateCompletionMock.mockReset()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const histMixedSeed = await seedPhaseDGraph()
    await histMixedSeed.t.run(ctx => ctx.db.patch(histMixedSeed.graph.jobId, { providerModel: undefined }))
    const lMixed = await histMixedSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (lMixed.kind !== 'leased') throw new Error('Expected lease')
    const bMixed = await histMixedSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      leaseToken: lMixed.leaseToken,
      expectedRevision: lMixed.revision,
    })
    const inputMixed = await histMixedSeed.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      leaseToken: lMixed.leaseToken,
      expectedRevision: bMixed.revision,
    })
    if (!('phaseD' in inputMixed) || !inputMixed.phaseD) throw new Error('Expected Phase D input')
    const { buildFrozenPublicationVerificationRequest } = await import('./lib/learnV2PublicationVerification')
    const { buildFrozenGenerationRequest } = await import('./lib/learnV2GenerationPayload')
    const { buildLearnGenerationProviderPayload } = await import('../shared/learn-v2-learner-brief')
    const {
      computeSurfaceManifestDigest,
      normalizeLearnV2SessionContentV2ProviderOutput,
      validateLearnV2TeachingCandidateV2,
    } = await import('../shared/learn-v2-session-content')
    const payloadDec = buildLearnGenerationProviderPayload({
      brief: inputMixed.phaseD.brief,
      primarySources: inputMixed.phaseD.primarySources.map(s => ({ alias: s.alias, excerpt: s.excerpt!, excerptDigest: s.excerptDigest })),
      retrievalSources: [],
      assessmentContract: inputMixed.phaseD.assessmentContract,
    })
    if (!payloadDec.allowed) throw new Error('Expected allowed payload')
    const r2MixedRoute = resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true })
    const r2MixedSnap = snapshotLearnModelRouteForDispatch(r2MixedRoute)
    const frozenMixedR2 = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: r2MixedRoute.model,
      modelRoute: r2MixedRoute,
      payload: payloadDec.payload,
      forbiddenRawIds: inputMixed.phaseD.forbiddenRawIds,
      commandIntentDigest: inputMixed.phaseD.commandIntentDigest,
      executionInputDigest: inputMixed.phaseD.executionInputDigest,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenMixedR2.ok) throw new Error('Expected frozen R2')
    expect(await histMixedSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      leaseToken: lMixed.leaseToken,
      expectedRevision: bMixed.revision,
      providerRequestDigest: frozenMixedR2.frozen.providerRequestDigest,
      briefPayloadDigest: inputMixed.phaseD.briefPayloadDigest ?? payloadDec.providerRequestDigest,
      providerRequestBytes: frozenMixedR2.frozen.wireRequestBytes,
      providerModel: r2MixedRoute.model,
      dispatchRouteSnapshotR2: r2MixedSnap,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })
    await histMixedSeed.t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      leaseToken: lMixed.leaseToken,
      expectedRevision: bMixed.revision,
      providerResponseId: 'gen-mixed-hist-836',
      providerResponseModel: 'mistralai/mistral-small-2603',
      providerRequestDigest: frozenMixedR2.frozen.providerRequestDigest,
    })
    const rawMixedCand = makeStandardV2Candidate({
      purpose: 'first_lesson',
      workload: 'standard',
      primaryObjectiveAlias: inputMixed.phaseD.brief.goal.primaryObjective.alias,
      primarySourceAlias: inputMixed.phaseD.primarySources[0]!.alias,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      variantTag: 'histmixed836',
    })
    const normalizedMixed = normalizeLearnV2SessionContentV2ProviderOutput(
      rawMixedCand,
      {
        sourceAliases: new Map(Object.entries(inputMixed.phaseD.sourceAliases)),
        objectiveAliases: new Map(Object.entries(inputMixed.phaseD.objectiveAliases)),
      },
      inputMixed.phaseD.assessmentRubric,
    ) as Record<string, unknown> & { surfaces: Array<Record<string, unknown>> }
    normalizedMixed.surfaceManifestDigest = computeSurfaceManifestDigest(
      normalizedMixed.surfaces as unknown as Parameters<typeof computeSurfaceManifestDigest>[0],
    )
    const validatedCandidate = validateLearnV2TeachingCandidateV2(normalizedMixed, {
      primaryObjectiveId: inputMixed.phaseD.primaryObjective.objectiveId,
      acceptedPrimarySourceSnapshotIds: inputMixed.phaseD.primarySources.map(s => s.sourceSnapshotId),
      acceptedRetrievalSourceSnapshotIds: [],
      retrievalTargetObjectiveId: null,
      allowTeachingOnlyLowerTiers: false,
      failedCaseAlias: null,
    })
    const validatedMixed = {
      candidate: validatedCandidate,
      candidateDigest: sha256LearnDigest(validatedCandidate),
    }
    // Simulate pre-upgrade job where routing rolled back before R4 and R4 ran legacy_passthrough without dispatchRouteSnapshot!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    const legacyR4Model = 'openrouter/anthropic/claude-d11-ver'
    const legacyR4Route = resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: legacyR4Model, enabled: false })
    const frozenLegacyR4 = buildFrozenPublicationVerificationRequest({
      requestedModel: legacyR4Model,
      modelRoute: legacyR4Route,
      candidate: validatedMixed.candidate,
      consumedEvidence: inputMixed.phaseD.consumedEvidence,
      primaryObjective: inputMixed.phaseD.primaryObjective,
      retrievalTarget: null,
      remediation: null,
      catalogueGate: inputMixed.phaseD.catalogueGate,
      generatorExecutionPin: {
        generatorObservedModel: 'mistralai/mistral-small-2603',
        generatorResponseId: 'gen-mixed-hist-836',
        generatorRequestDigest: frozenMixedR2.frozen.providerRequestDigest,
      },
      allowTeachingOnlyLowerTiers: false,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
    })
    if (!frozenLegacyR4.ok) throw new Error('Expected frozen legacy R4')
    await histMixedSeed.t.run(ctx => ctx.db.patch(histMixedSeed.graph.jobId, {
      dispatchRouteSnapshot: undefined,
      modelRoutingVersion: 'learn-model-routing.v1',
      checkpoint: 'verifier_dispatch_started',
      candidateDigest: validatedMixed.candidateDigest,
      verifierRequestDigest: frozenLegacyR4.frozen.verifierRequestDigest,
      verifierModel: legacyR4Model,
    }))
    const mixedCommitRes = await histMixedSeed.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: histMixedSeed.graph.jobId,
      leaseToken: lMixed.leaseToken,
      expectedRevision: bMixed.revision,
      candidateJson: JSON.stringify(validatedMixed.candidate),
      verifierDecisionsJson: buildPassingVerifierContentFromRequest(frozenLegacyR4.frozen.generateParams),
      providerRequestDigest: frozenMixedR2.frozen.providerRequestDigest,
      candidateDigest: validatedMixed.candidateDigest,
      verifierRequestDigest: frozenLegacyR4.frozen.verifierRequestDigest,
      verifierResponseEnvelopeJson: JSON.stringify({
        id: 'ver-mixed-hist-836',
        model: 'openrouter/anthropic/claude-d11-ver-2026-03-17',
        finish_reason: 'stop',
        usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
      }),
    })
    expect(mixedCommitRes).toMatchObject({ status: 'ready' })
    const mixedJob = (await histMixedSeed.t.run(ctx => ctx.db.get(histMixedSeed.graph.jobId)))!
    expect(mixedJob.status).toBe('succeeded')
    expect(mixedJob.reconciliationState).toBe('not_required')
    const mixedContent = (await histMixedSeed.t.run(ctx => ctx.db.query('sessionContent').first()))!
    expect(mixedContent.modelRoutingVersion).toBe('learn-model-routing.v1')
  })

  test('retried Phase D begin with routing off preserves exact dev transaction read/range parity without reassembling brief (#829)', async () => {
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    phaseDControl.enabled = true
    phaseDControl.responses = false
    const retryCost = { ranges: 0, rows: 0, writes: 0 }
    const { t, graph } = await seedPhaseDGraph({ cost: retryCost })

    const lease1 = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: 1,
    })
    if (lease1.kind !== 'leased') throw new Error('Expected first lease')
    const begin1 = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: lease1.leaseToken,
      expectedRevision: lease1.revision,
    })
    expect(begin1.status).toBe('running')
    const jobAfterBegin1 = (await t.run(ctx => ctx.db.get(graph.jobId)))!
    expect(jobAfterBegin1.briefSnapshotId).toBeTruthy()
    const snapAfterBegin1 = (await t.run(ctx => ctx.db.get(jobAfterBegin1.briefSnapshotId!)))!

    await t.run(ctx => ctx.db.patch(graph.jobId, { leaseExpiresAt: Date.now() - 10_000 }))
    const recovered = await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(recovered).toEqual({ recovered: 1, blocked: 0 })

    const jobAfterRecover = (await t.run(ctx => ctx.db.get(graph.jobId)))!
    const lease2 = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      expectedRevision: jobAfterRecover.revision,
    })
    if (lease2.kind !== 'leased') throw new Error('Expected second lease')

    retryCost.ranges = 0
    retryCost.rows = 0
    retryCost.writes = 0
    const begin2 = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: lease2.leaseToken,
      expectedRevision: lease2.revision,
    })

    expect(begin2.status).toBe('running')
    expect(retryCost).toEqual({
      ranges: 70,
      rows: 52,
      writes: 1,
    })

    const jobAfterBegin2 = (await t.run(ctx => ctx.db.get(graph.jobId)))!
    expect(jobAfterBegin2.briefSnapshotId).toBe(jobAfterBegin1.briefSnapshotId)
    expect(jobAfterBegin2.inputDigest).toBe(snapAfterBegin1.executionInputDigest)
    expect(jobAfterBegin2.modelRoutingVersion).toBeUndefined()
  })

  function buildStageBApprovedTreatmentEpoch(epochId: string): {
    epoch: LearnTeachingEpoch
    ref: StoredLearnTeachingExecutionRef
  } {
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
        transition: 'learn-v2.mastery-transition.v1',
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
    return {
      epoch,
      ref: {
        version: LEARN_TEACHING_EXECUTION_REF_VERSION,
        kind: 'treatment',
        epochId: epoch.epochId,
        digest: epoch.digest,
      },
    }
  }

  const STAGE_B_CONTRACT_V2: LearnV2AssessmentContractV2 = {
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

  async function seedStageBJobToStage(options: {
    treatment: boolean
    routed: boolean
    v2Contract: boolean
    withBrief: boolean
    stage:
      | 'preparing_input'
      | 'provider_dispatch_started'
      | 'provider_response_received'
      | 'held_out_dispatch_started'
      | 'held_out_response_received'
      | 'verifier_dispatch_started'
    tag: string
  }) {
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', options.routed ? 'true' : 'false')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    const approvedTreatment = options.treatment ? buildStageBApprovedTreatmentEpoch(`stage-b-epoch-${options.tag}`) : null
    phaseDControl.treatmentEpoch = approvedTreatment?.epoch ?? null
    phaseDControl.enabled = options.withBrief
    phaseDControl.phaseDAdmissionOverride = options.withBrief

    const { t, graph } = await seedPhaseDGraph()
    await t.run(async (ctx) => {
      if (options.v2Contract) {
        await ctx.db.patch(graph.primaryObjectiveId, { assessmentContract: STAGE_B_CONTRACT_V2 })
      }
      if (!options.withBrief) {
        await ctx.db.patch(graph.jobId, {
          commandIntentDigest: undefined,
          providerModel: undefined,
        })
      }
      if (approvedTreatment) {
        const ref = approvedTreatment.ref
        const planRev = await ctx.db.get(graph.planRevisionId)
        await ctx.db.patch(graph.voidId, { teachingExecutionRef: ref })
        await ctx.db.patch(graph.blueprintRevisionId, { teachingExecutionRef: ref })
        if (planRev) await ctx.db.patch(planRev.studyPlanId, { teachingExecutionRef: ref })
        await ctx.db.patch(graph.planRevisionId, { teachingExecutionRef: ref })
        await ctx.db.patch(graph.sessionId, { teachingExecutionRef: ref })
        await ctx.db.patch(graph.jobId, { teachingExecutionRef: ref })
      }
      if (options.withBrief && options.routed) {
        await ctx.db.patch(graph.jobId, { providerModel: undefined })
      }
    })

    const r2Snap = options.routed
      ? snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true }))
      : undefined
    const r4Snap = options.routed
      ? snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: '', enabled: true }))
      : undefined
    const r2Model = r2Snap?.model ?? 'openrouter/anthropic/claude-d11-gen'
    const r4Model = r4Snap?.model ?? 'openrouter/anthropic/claude-d11-ver'

    let leaseToken: string
    let runningRevision: number
    if (options.treatment) {
      const leased = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        expectedRevision: 1,
      })
      if (leased.kind !== 'leased') throw new Error(`Expected leased, got ${JSON.stringify(leased)}`)
      leaseToken = leased.leaseToken
      const begun = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: leased.revision,
      })
      if (begun.kind !== 'running') throw new Error(`Expected running, got ${JSON.stringify(begun)}`)
      runningRevision = begun.revision
    }
    else {
      const leased = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        expectedRevision: 1,
      })
      if (leased.kind !== 'leased') throw new Error(`Expected leased, got ${JSON.stringify(leased)}`)
      leaseToken = leased.leaseToken
      const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: leased.revision,
      })
      if (begun.status !== 'running') throw new Error(`Expected running, got ${JSON.stringify(begun)}`)
      runningRevision = begun.revision
    }

    const providerRequestDigest = sha256LearnDigest(`sb-c1-wire-${options.tag}`)
    let briefPayloadDigest = sha256LearnDigest(`sb-c1-brief-${options.tag}`)
    if (options.withBrief) {
      if (options.treatment) {
        const genInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: graph.jobId,
          leaseToken,
          expectedRevision: runningRevision,
        })
        const parsedPhaseD = genInput && genInput.kind === 'provider' && genInput.phaseDJson
          ? JSON.parse(genInput.phaseDJson) as { briefPayloadDigest?: string }
          : null
        if (!parsedPhaseD?.briefPayloadDigest) {
          throw new Error(`Expected treatment Phase D briefPayloadDigest, got ${JSON.stringify(genInput)}`)
        }
        briefPayloadDigest = parsedPhaseD.briefPayloadDigest
      }
      else {
        const genInput = await t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: OWNER.tokenIdentifier,
          jobId: graph.jobId,
          leaseToken,
          expectedRevision: runningRevision,
        })
        const ordinaryPhaseD = genInput && 'phaseD' in genInput ? genInput.phaseD : undefined
        if (!ordinaryPhaseD?.briefPayloadDigest) {
          throw new Error(`Expected ordinary Phase D briefPayloadDigest, got ${JSON.stringify(genInput)}`)
        }
        briefPayloadDigest = ordinaryPhaseD.briefPayloadDigest
      }
    }
    const heldOutApplicationRequestDigest = sha256LearnDigest(`sb-c2-wire-${options.tag}`)
    const candidateDigest = sha256LearnDigest(`sb-cand-${options.tag}`)
    const verifierRequestDigest = sha256LearnDigest(`sb-ver-wire-${options.tag}`)

    const markCall1 = async () => {
      const common = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        ...(options.withBrief
          ? {
              providerRequestDigest,
              briefPayloadDigest,
              providerRequestBytes: 512,
            }
          : {}),
        ...(r2Snap
          ? {
              providerModel: r2Snap.model,
              dispatchRouteSnapshotR2: r2Snap,
            }
          : {}),
        dispatchProtocolVersion: 2 as const,
      }
      if (options.treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_dispatch',
          ...common,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, common)
    }

    const recordCall1 = async (responseId = `sb-c1-resp-${options.tag}`, responseModel = r2Model) => {
      const common = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerResponseId: responseId,
        providerResponseModel: responseModel,
        ...(options.withBrief ? { providerRequestDigest } : {}),
      }
      if (options.treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'record_response',
          ...common,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, common)
    }

    const markCall2 = async () => {
      const common = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerRequestDigest,
        heldOutApplicationRequestDigest,
        ...(r2Snap ? { dispatchRouteSnapshotR2: r2Snap } : {}),
      }
      if (options.treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_held_out_dispatch',
          ...common,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        dispatchStage: 'held_out_application',
        ...common,
      })
    }

    const recordCall2 = async () => {
      const common = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        providerResponseId: `sb-c2-resp-${options.tag}`,
        providerResponseModel: r2Model,
        providerRequestDigest,
        heldOutApplicationRequestDigest,
      }
      if (options.treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'record_held_out_response',
          ...common,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.recordSessionContentProviderResponse, {
        dispatchStage: 'held_out_application',
        ...common,
      })
    }

    const markVerifier = async (overrides?: { heldOutApplicationRequestDigest?: string | undefined; omitHeldOutDigest?: boolean }) => {
      const includeHeldOut = overrides?.omitHeldOutDigest
        ? false
        : (overrides && 'heldOutApplicationRequestDigest' in overrides
            ? overrides.heldOutApplicationRequestDigest !== undefined
            : (options.withBrief && options.v2Contract))
      const effectiveHeldOut = overrides && 'heldOutApplicationRequestDigest' in overrides
        ? overrides.heldOutApplicationRequestDigest
        : heldOutApplicationRequestDigest
      const common = {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        ...(options.withBrief
          ? {
              providerRequestDigest,
              candidateDigest,
              verifierRequestDigest,
              verifierModel: r4Model,
            }
          : {}),
        ...(includeHeldOut && effectiveHeldOut !== undefined
          ? { heldOutApplicationRequestDigest: effectiveHeldOut }
          : {}),
        ...(r4Snap
          ? {
              verifierModel: r4Snap.model,
              verifierRouted: true,
              dispatchRouteSnapshotR4: r4Snap,
            }
          : {}),
        dispatchProtocolVersion: 2 as const,
      }
      if (options.treatment) {
        return await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'mark_verifier_dispatch',
          ...common,
        })
      }
      return await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, common)
    }

    const expireAndRecover = async () => {
      await t.run(ctx => ctx.db.patch(graph.jobId, { leaseExpiresAt: Date.now() - 1_000 }))
      if (options.treatment) {
        await t.mutation(internal.learnV2Teaching.recoverTreatmentSessionContentJob, {
          userId: OWNER.tokenIdentifier,
          jobId: graph.jobId,
        })
      }
      else {
        await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
      }
    }

    const stageOrder = [
      'preparing_input',
      'provider_dispatch_started',
      'provider_response_received',
      'held_out_dispatch_started',
      'held_out_response_received',
      'verifier_dispatch_started',
    ] as const
    const targetIdx = stageOrder.indexOf(options.stage)
    if (targetIdx >= 1) {
      const r = await markCall1()
      expect(r).toEqual(options.treatment ? { kind: 'ok' } : { status: 'ok' })
    }
    if (targetIdx >= 2) {
      await recordCall1()
    }
    if (targetIdx >= 3) {
      const r = await markCall2()
      expect(r).toEqual(options.treatment ? { kind: 'ok' } : { status: 'ok' })
    }
    if (targetIdx >= 4) {
      await recordCall2()
    }
    if (targetIdx >= 5) {
      const r = await markVerifier()
      expect(r).toEqual(options.treatment ? { kind: 'ok' } : { status: 'ok' })
    }

    return {
      t,
      graph,
      leaseToken,
      runningRevision,
      r2Model,
      r4Model,
      r2Snap,
      r4Snap,
      providerRequestDigest,
      heldOutApplicationRequestDigest,
      candidateDigest,
      verifierRequestDigest,
      markCall1,
      recordCall1,
      markCall2,
      recordCall2,
      markVerifier,
      expireAndRecover,
    }
  }

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #869 Stage B F1: in-flight Call 1 / Call 2 / Verifier replay after source withdrawal or entitlement revocation denies dispatch while preserving reconciliation identity (treatment=$treatment)', async ({ treatment }) => {
    const laneTag = treatment ? 'treat' : 'ord'

    // Variant 1A/1B across Call 1, Call 2, and Verifier in-flight checkpoints:
    for (const checkpoint of ['provider_dispatch_started', 'held_out_dispatch_started', 'verifier_dispatch_started'] as const) {
      for (const trigger of ['source_withdrawal', 'access_revoked'] as const) {
        const seeded = await seedStageBJobToStage({
          treatment,
          routed: true,
          v2Contract: true,
          withBrief: true,
          stage: checkpoint,
          tag: `f1-${laneTag}-${checkpoint}-${trigger}`,
        })
        const beforeJob = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
        const expectedDigest = checkpoint === 'provider_dispatch_started'
          ? seeded.providerRequestDigest
          : checkpoint === 'held_out_dispatch_started'
            ? seeded.heldOutApplicationRequestDigest
            : seeded.verifierRequestDigest

        if (trigger === 'source_withdrawal') {
          await seeded.t.run(async (ctx) => {
            await ctx.db.patch(seeded.graph.primarySourceId, {
              rightsStatus: 'prohibited',
              recordRevision: 2,
              evidencePurgedAt: Date.now(),
            })
            await ctx.db.patch(seeded.graph.primaryExcerptId, {
              rightsStatus: 'prohibited',
              evidencePurgedAt: Date.now(),
            })
          })
        }
        else {
          await seeded.t.run(async (ctx) => {
            const user = await ctx.db
              .query('users')
              .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
              .unique()
            if (user) {
              await ctx.db.patch(user._id, {
                learnV2Entitlement: { enabled: false, updatedAt: Date.now() },
              })
            }
          })
        }

        const replayResult = checkpoint === 'provider_dispatch_started'
          ? await seeded.markCall1()
          : checkpoint === 'held_out_dispatch_started'
            ? await seeded.markCall2()
            : await seeded.markVerifier()

        if (trigger === 'source_withdrawal') {
          expect(replayResult).toEqual(treatment
            ? { kind: 'stale', reason: 'stale_brief_input' }
            : { status: 'stale', reason: 'stale_brief_input' })
        }
        else {
          expect(replayResult).toEqual(treatment
            ? { kind: 'blocked', reason: 'access_revoked' }
            : { status: 'blocked', reason: 'access_revoked' })
        }

        // Job lease, checkpoint, and request digest MUST remain preserved (never settled blocked/not_required!)
        const afterReplayJob = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
        expect(afterReplayJob).toEqual(beforeJob)
        expect(afterReplayJob.status).toBe('running')
        expect(afterReplayJob.checkpoint).toBe(checkpoint)
        expect(afterReplayJob.leaseToken).toBe(seeded.leaseToken)
        expect(afterReplayJob.terminalReason).toBeUndefined()

        const afterReplaySession = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.sessionId)))!
        expect(afterReplaySession.status).toBe('planned')

        if (trigger === 'source_withdrawal' && beforeJob.briefSnapshotId) {
          const briefSnap = (await seeded.t.run(ctx => ctx.db.get(beforeJob.briefSnapshotId!)))!
          expect(briefSnap.status).toBe('invalidated')
        }

        // Expiry recovery MUST reconcile the exact original in-flight request digest!
        await seeded.expireAndRecover()
        const recovered = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
        expect(recovered.status).toBe('blocked')
        expect(recovered.terminalReason).toBe('reconciliation_required')
        expect(recovered.reconciliationState).toBe('required')
        expect(recovered.reconciliationRequestDigest).toBe(expectedDigest)
      }
    }

    // Paired Control: fresh pre-dispatch refusal (before Call 2 dispatch) STILL settles blocked + not_required!
    for (const trigger of ['source_withdrawal', 'access_revoked'] as const) {
      const controlSeed = await seedStageBJobToStage({
        treatment,
        routed: true,
        v2Contract: true,
        withBrief: true,
        stage: 'provider_response_received',
        tag: `f1-ctrl-${laneTag}-${trigger}`,
      })
      if (trigger === 'source_withdrawal') {
        await controlSeed.t.run(async (ctx) => {
          await ctx.db.patch(controlSeed.graph.primarySourceId, {
            rightsStatus: 'prohibited',
            recordRevision: 2,
            evidencePurgedAt: Date.now(),
          })
          await ctx.db.patch(controlSeed.graph.primaryExcerptId, {
            rightsStatus: 'prohibited',
            evidencePurgedAt: Date.now(),
          })
        })
      }
      else {
        await controlSeed.t.run(async (ctx) => {
          const user = await ctx.db
            .query('users')
            .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
            .unique()
          if (user) {
            await ctx.db.patch(user._id, {
              learnV2Entitlement: { enabled: false, updatedAt: Date.now() },
            })
          }
        })
      }

      const freshRefusal = await controlSeed.markCall2()
      expect(freshRefusal).toEqual(trigger === 'source_withdrawal'
        ? (treatment ? { kind: 'stale', reason: 'stale_brief_input' } : { status: 'stale', reason: 'stale_brief_input' })
        : (treatment ? { kind: 'blocked', reason: 'access_revoked' } : { status: 'blocked', reason: 'access_revoked' }))

      const settled = (await controlSeed.t.run(ctx => ctx.db.get(controlSeed.graph.jobId)))!
      expect(settled.status).toBe('blocked')
      expect(settled.terminalReason).toBe(trigger === 'source_withdrawal' ? 'stale_brief_input' : 'access_revoked')
      expect(settled.reconciliationState).toBe('not_required')
      expect(settled.checkpoint).toBeUndefined()
      expect(settled.leaseToken).toBeUndefined()
    }
  })

  test('Issue #869 Stage B F2: routed jobs without frozen briefs reject premature verifier advancement and prevent Call 1 receipt checkpoint regression while preserving ordinary all-off legacy parity', async () => {
    // Variant: Routed jobs WITHOUT frozen briefs (both ordinary and treatment lanes)
    for (const treatment of [false, true]) {
      const seeded = await seedStageBJobToStage({
        treatment,
        routed: true,
        v2Contract: false,
        withBrief: false,
        stage: 'provider_dispatch_started',
        tag: `f2-routed-${treatment ? 'treat' : 'ord'}`,
      })
      const jobAtC1 = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(jobAtC1.briefSnapshotId).toBeUndefined()
      expect(jobAtC1.dispatchRouteSnapshot?.r2?.mode).toBe('open_weight_default')
      expect(jobAtC1.checkpoint).toBe('provider_dispatch_started')

      // 1. Premature verifier marker at provider_dispatch_started without Call 1 receipt MUST reject with zero writes!
      await expect(seeded.markVerifier()).rejects.toThrow('Session-content lease unavailable')
      const afterPrematureVer = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(afterPrematureVer).toEqual(jobAtC1)
      expect(afterPrematureVer.checkpoint).toBe('provider_dispatch_started')
      expect(afterPrematureVer.dispatchRouteSnapshot?.r4).toBeUndefined()

      // 2. Legitimate Call 1 receipt followed by verifier dispatch succeeds cleanly.
      await seeded.recordCall1(`f2-c1-resp-${treatment ? 't' : 'o'}`, seeded.r2Model)
      expect(await seeded.markVerifier()).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
      const atVerifier = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(atVerifier.checkpoint).toBe('verifier_dispatch_started')
      expect(atVerifier.providerResponseId).toBe(`f2-c1-resp-${treatment ? 't' : 'o'}`)

      // 3. Repeating original Call 1 receipt after verifier dispatch performs ZERO writes and does NOT rewind checkpoint!
      vi.setSystemTime(Date.now() + 5_000)
      await seeded.recordCall1(`f2-c1-resp-${treatment ? 't' : 'o'}`, seeded.r2Model)
      const afterRepeatC1 = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(afterRepeatC1).toEqual(atVerifier)
      expect(afterRepeatC1.checkpoint).toBe('verifier_dispatch_started')
      expect(afterRepeatC1.updatedAt).toBe(atVerifier.updatedAt)

      // 4. Conflicting late Call 1 receipt MUST reject and preserve verifier checkpoint + original receipt!
      await expect(seeded.recordCall1(`f2-c1-conflict-${treatment ? 't' : 'o'}`, seeded.r2Model))
        .rejects.toThrow('Session-content lease unavailable')
      const afterConflictC1 = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(afterConflictC1).toEqual(atVerifier)
    }

    // Paired Control: Ordinary all-off legacy job (routing OFF, Phase D OFF, no brief, no route snapshot)
    // preserves exact legacy marker & receipt behavior.
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    phaseDControl.treatmentEpoch = null
    phaseDControl.enabled = false
    phaseDControl.phaseDAdmissionOverride = false
    const legacySeed = await seedPhaseDGraph({ cost: { ranges: 0, rows: 0, writes: 0 } })
    await legacySeed.t.run(ctx => ctx.db.patch(legacySeed.graph.jobId, { commandIntentDigest: undefined }))
    const legacyLease = await legacySeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacySeed.graph.jobId,
      expectedRevision: 1,
    })
    if (legacyLease.kind !== 'leased') throw new Error('Expected legacy lease')
    const legacyBegin = await legacySeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacySeed.graph.jobId,
      leaseToken: legacyLease.leaseToken,
      expectedRevision: legacyLease.revision,
    })
    expect(await legacySeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacySeed.graph.jobId,
      leaseToken: legacyLease.leaseToken,
      expectedRevision: legacyBegin.revision,
    })).toEqual({ status: 'ok' })
    expect(await legacySeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacySeed.graph.jobId,
      leaseToken: legacyLease.leaseToken,
      expectedRevision: legacyBegin.revision,
    })).toEqual({ status: 'ok' })
    const legacyAfterVer = (await legacySeed.t.run(ctx => ctx.db.get(legacySeed.graph.jobId)))!
    expect(legacyAfterVer.checkpoint).toBe('verifier_dispatch_started')
  })

  test.each([
    { treatment: false, routed: false },
    { treatment: false, routed: true },
    { treatment: true, routed: false },
    { treatment: true, routed: true },
  ])('Issue #869 Stage B F3: replaying a pre-existing premature v2 verifier marker without Call 2 receipt rejects cleanly without wiping reconciliation identity (treatment=$treatment, routed=$routed)', async ({ treatment, routed }) => {
    const tag = `f3-${treatment ? 't' : 'o'}-${routed ? 'r' : 'u'}`

    // Variant: Persisted pre-upgrade premature v2 verifier marker (missing Call 2 / held_out_response_received)
    const premature = await seedStageBJobToStage({
      treatment,
      routed,
      v2Contract: true,
      withBrief: true,
      stage: 'provider_response_received',
      tag: `${tag}-premature`,
    })
    // Simulate a persisted base v2 job that had already recorded a premature verifier marker without Call 2
    await premature.t.run(async (ctx) => {
      const current = (await ctx.db.get(premature.graph.jobId))!
      await ctx.db.patch(premature.graph.jobId, {
        checkpoint: 'verifier_dispatch_started',
        candidateDigest: premature.candidateDigest,
        verifierRequestDigest: premature.verifierRequestDigest,
        verifierModel: premature.r4Model,
        ...(premature.r4Snap
          ? {
              modelRoutingVersion: 'learn-model-routing.v1',
              dispatchRouteSnapshot: { ...(current.dispatchRouteSnapshot ?? {}), r4: premature.r4Snap },
            }
          : {}),
      })
    })
    const beforeReplay = (await premature.t.run(ctx => ctx.db.get(premature.graph.jobId)))!
    expect(beforeReplay.heldOutApplicationRequestDigest).toBeUndefined()
    expect(beforeReplay.heldOutApplicationResponseId).toBeUndefined()

    // Replaying the identical premature verifier marker MUST reject with ZERO writes!
    await expect(premature.markVerifier({ omitHeldOutDigest: true }))
      .rejects.toThrow('Session-content lease unavailable')
    const afterRejectedReplay = (await premature.t.run(ctx => ctx.db.get(premature.graph.jobId)))!
    expect(afterRejectedReplay).toEqual(beforeReplay)
    expect(afterRejectedReplay.status).toBe('running')
    expect(afterRejectedReplay.checkpoint).toBe('verifier_dispatch_started')
    expect(afterRejectedReplay.verifierRequestDigest).toBe(premature.verifierRequestDigest)
    expect(afterRejectedReplay.terminalReason).toBeUndefined()

    // Expiry recovery MUST still reconcile the original verifierRequestDigest!
    await premature.expireAndRecover()
    const recoveredPremature = (await premature.t.run(ctx => ctx.db.get(premature.graph.jobId)))!
    expect(recoveredPremature.status).toBe('blocked')
    expect(recoveredPremature.terminalReason).toBe('reconciliation_required')
    expect(recoveredPremature.reconciliationState).toBe('required')
    expect(recoveredPremature.reconciliationRequestDigest).toBe(premature.verifierRequestDigest)

    // Paired Control: Valid v2 history WITH Call 2 dispatch + Call 2 receipt accepts exact verifier replay with zero writes!
    const valid = await seedStageBJobToStage({
      treatment,
      routed,
      v2Contract: true,
      withBrief: true,
      stage: 'verifier_dispatch_started',
      tag: `${tag}-valid`,
    })
    const beforeValidReplay = (await valid.t.run(ctx => ctx.db.get(valid.graph.jobId)))!
    expect(beforeValidReplay.heldOutApplicationRequestDigest).toBe(valid.heldOutApplicationRequestDigest)
    expect(beforeValidReplay.heldOutApplicationResponseId).toBeTruthy()
    vi.setSystemTime(Date.now() + 5_000)
    expect(await valid.markVerifier()).toEqual(treatment ? { kind: 'ok' } : { status: 'ok' })
    const afterValidReplay = (await valid.t.run(ctx => ctx.db.get(valid.graph.jobId)))!
    expect(afterValidReplay).toEqual(beforeValidReplay)
    expect(afterValidReplay.updatedAt).toBe(beforeValidReplay.updatedAt)
  })

  test.each([
    { treatment: false },
    { treatment: true },
  ])('Issue #876: expired post-dispatch worker re-entry reconciles before entitlement refusal across Call 1, Call 2, and Verifier (treatment=$treatment)', async ({ treatment }) => {
    const laneTag = treatment ? 'treat' : 'ord'
    const revokeEntitlement = async (t: Awaited<ReturnType<typeof seedPhaseDGraph>>['t']) => {
      await t.run(async (ctx) => {
        const user = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
          .unique()
        if (user) {
          await ctx.db.patch(user._id, {
            learnV2Entitlement: { enabled: false, updatedAt: Date.now() },
          })
        }
      })
    }
    const invokeRegisteredWorker = async (
      t: Awaited<ReturnType<typeof seedPhaseDGraph>>['t'],
      jobId: Id<'learnJobs'>,
      expectedRevision: number,
    ) => {
      return treatment
        ? await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId,
            expectedRevision,
          })
        : await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId,
            expectedRevision,
          })
    }

    // Variant: Expired tracked post-dispatch job + revoked entitlement + registered worker re-entry
    // across Call 1, Call 2, and Verifier checkpoints settles reconciliationState='required'
    // with exact original request digest and denies further dispatch.
    for (const checkpoint of ['provider_dispatch_started', 'held_out_dispatch_started', 'verifier_dispatch_started'] as const) {
      phaseDControl.generateCompletionMock.mockClear()
      const seeded = await seedStageBJobToStage({
        treatment,
        routed: true,
        v2Contract: true,
        withBrief: true,
        stage: checkpoint,
        tag: `876-revoked-${laneTag}-${checkpoint}`,
      })
      const expectedDigest = checkpoint === 'provider_dispatch_started'
        ? seeded.providerRequestDigest
        : checkpoint === 'held_out_dispatch_started'
          ? seeded.heldOutApplicationRequestDigest
          : seeded.verifierRequestDigest

      await revokeEntitlement(seeded.t)
      vi.setSystemTime(Date.now() + 6 * 60_000)

      // Paired Control (queued-revision replay): replaying original queued revision (1) MUST reject with zero writes.
      const beforeQueuedReplay = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      await expect(invokeRegisteredWorker(seeded.t, seeded.graph.jobId, 1))
        .rejects.toThrow('Session-content job not found')
      const afterQueuedReplay = (await seeded.t.run(ctx => ctx.db.get(seeded.graph.jobId)))!
      expect(afterQueuedReplay).toEqual(beforeQueuedReplay)
      expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()

      // Variant: registered worker re-entry with current running revision reconciles before entitlement refusal.
      const reentryResult = await invokeRegisteredWorker(seeded.t, seeded.graph.jobId, seeded.runningRevision)
      expect(reentryResult).toEqual({ status: 'blocked' })
      expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()

      const afterReentry = await seeded.t.run(async ctx => ({
        job: (await ctx.db.get(seeded.graph.jobId))!,
        session: (await ctx.db.get(seeded.graph.sessionId))!,
      }))
      expect(afterReentry.job.status).toBe('blocked')
      expect(afterReentry.job.terminalReason).toBe('reconciliation_required')
      expect(afterReentry.job.reconciliationState).toBe('required')
      expect(afterReentry.job.reconciliationRequestDigest).toBe(expectedDigest)
      expect(afterReentry.job.checkpoint).toBeUndefined()
      expect(afterReentry.job.leaseToken).toBeUndefined()
      expect(afterReentry.session.status).toBe('blocked')
      expect(afterReentry.session.auditReasonCode).toBe('reconciliation_required')
    }

    // Paired Control (positive): intact entitlement + expired post-dispatch job + registered worker re-entry
    // settles reconciliationState='required' with exact original request digest and denies further dispatch.
    for (const checkpoint of ['provider_dispatch_started', 'held_out_dispatch_started', 'verifier_dispatch_started'] as const) {
      phaseDControl.generateCompletionMock.mockClear()
      const intact = await seedStageBJobToStage({
        treatment,
        routed: true,
        v2Contract: true,
        withBrief: true,
        stage: checkpoint,
        tag: `876-intact-${laneTag}-${checkpoint}`,
      })
      const expectedDigest = checkpoint === 'provider_dispatch_started'
        ? intact.providerRequestDigest
        : checkpoint === 'held_out_dispatch_started'
          ? intact.heldOutApplicationRequestDigest
          : intact.verifierRequestDigest

      vi.setSystemTime(Date.now() + 6 * 60_000)
      const intactResult = await invokeRegisteredWorker(intact.t, intact.graph.jobId, intact.runningRevision)
      expect(intactResult).toEqual({ status: 'blocked' })
      expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()

      const afterIntact = await intact.t.run(async ctx => ({
        job: (await ctx.db.get(intact.graph.jobId))!,
        session: (await ctx.db.get(intact.graph.sessionId))!,
      }))
      expect(afterIntact.job.status).toBe('blocked')
      expect(afterIntact.job.terminalReason).toBe('reconciliation_required')
      expect(afterIntact.job.reconciliationState).toBe('required')
      expect(afterIntact.job.reconciliationRequestDigest).toBe(expectedDigest)
      expect(afterIntact.session.status).toBe('blocked')
      expect(afterIntact.session.auditReasonCode).toBe('reconciliation_required')
    }

    // Paired Control (negative): pre-dispatch entitlement revocation (both fresh queued and expired preparing_input)
    // settles blocked / access_revoked / not_required with no reconciliation digest.
    phaseDControl.generateCompletionMock.mockClear()
    const preDispatchPreparing = await seedStageBJobToStage({
      treatment,
      routed: true,
      v2Contract: true,
      withBrief: true,
      stage: 'preparing_input',
      tag: `876-predispatch-prep-${laneTag}`,
    })
    await revokeEntitlement(preDispatchPreparing.t)
    vi.setSystemTime(Date.now() + 6 * 60_000)
    const prepRevokedRes = await invokeRegisteredWorker(
      preDispatchPreparing.t,
      preDispatchPreparing.graph.jobId,
      preDispatchPreparing.runningRevision,
    )
    expect(prepRevokedRes).toEqual({ status: 'blocked' })
    expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()
    const afterPrepRevoked = (await preDispatchPreparing.t.run(ctx => ctx.db.get(preDispatchPreparing.graph.jobId)))!
    expect(afterPrepRevoked.status).toBe('blocked')
    expect(afterPrepRevoked.terminalReason).toBe('access_revoked')
    expect(afterPrepRevoked.reconciliationState).toBe('not_required')
    expect(afterPrepRevoked.reconciliationRequestDigest).toBeUndefined()

    // Fresh queued pre-dispatch entitlement revocation:
    phaseDControl.generateCompletionMock.mockClear()
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const approvedTreatment = treatment ? buildStageBApprovedTreatmentEpoch(`876-queued-${laneTag}`) : null
    phaseDControl.treatmentEpoch = approvedTreatment?.epoch ?? null
    phaseDControl.enabled = true
    phaseDControl.phaseDAdmissionOverride = true
    const queuedSeed = await seedPhaseDGraph()
    await queuedSeed.t.run(async (ctx) => {
      await ctx.db.patch(queuedSeed.graph.jobId, { reconciliationState: 'not_required' })
      if (approvedTreatment) {
        const ref = approvedTreatment.ref
        const planRev = await ctx.db.get(queuedSeed.graph.planRevisionId)
        await ctx.db.patch(queuedSeed.graph.voidId, { teachingExecutionRef: ref })
        await ctx.db.patch(queuedSeed.graph.blueprintRevisionId, { teachingExecutionRef: ref })
        if (planRev) await ctx.db.patch(planRev.studyPlanId, { teachingExecutionRef: ref })
        await ctx.db.patch(queuedSeed.graph.planRevisionId, { teachingExecutionRef: ref })
        await ctx.db.patch(queuedSeed.graph.sessionId, { teachingExecutionRef: ref })
        await ctx.db.patch(queuedSeed.graph.jobId, { teachingExecutionRef: ref })
      }
    })
    await revokeEntitlement(queuedSeed.t)
    const queuedRevokedRes = await invokeRegisteredWorker(queuedSeed.t, queuedSeed.graph.jobId, 1)
    expect(queuedRevokedRes).toEqual({ status: 'blocked' })
    expect(phaseDControl.generateCompletionMock).not.toHaveBeenCalled()
    const afterQueuedRevoked = (await queuedSeed.t.run(ctx => ctx.db.get(queuedSeed.graph.jobId)))!
    expect(afterQueuedRevoked.status).toBe('blocked')
    expect(afterQueuedRevoked.terminalReason).toBe('access_revoked')
    expect(afterQueuedRevoked.reconciliationState).toBe('not_required')
    expect(afterQueuedRevoked.reconciliationRequestDigest).toBeUndefined()
  })
})
