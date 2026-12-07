/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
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
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return phaseDControl.enabled
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      return phaseDControl.enabled ? [{ epochId: 'd11.test.epoch.v1', arm: 'treatment' }] : []
    },
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return phaseDControl.enabled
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
} = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openrouter/anthropic/claude-d11-gen')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openrouter/anthropic/claude-d11-ver')

  const t = convexTest(schema, modules)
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

    const src1IdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'https://physics.example.org/inertia-and-momentum',
    })
    const src1SnapshotId = await ctx.db.insert('learnSourceSnapshots', {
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
    const src1ExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: src1SnapshotId,
      locator: 'ch:3:p:12',
      excerpt: options.withSecondObjectiveAndPriorExposure
        ? 'Newtonian inertia resists any velocity change unless a net external force acts on the body.'
        : 'In an isolated system with zero net external force, total linear momentum is conserved across collisions; final shared speed equals summed initial momenta divided by combined mass.',
      rightsStatus: 'permitted',
    })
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
  phaseDControl.generateCompletionMock.mockReset()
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
})
