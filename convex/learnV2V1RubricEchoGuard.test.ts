/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import schema from './schema'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import {
  LEARN_RICH_CONTENT_VERSION,
  validateLearnRichContent,
  type LearnRichContentBody,
} from '../shared/learn-rich-content'
import { LEARN_V2_ASSESSMENT_VERSION } from '../shared/learn-v2-blueprint'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
} from '../shared/learn-v2-formative'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION,
} from '../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  grantLearnAssessmentDeliveryForOwner,
  readLearnAssessmentForOwner,
} from './lib/learnV2AssessmentDelivery'
import { sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  GENERATION_RESPONSE_INSTRUCTIONS,
  LEARN_V2_LEARNER_BRIEF_VERSION,
  sha256LearnDigest,
} from '../shared/learn-v2-learner-brief'
import { LEARN_V2_MASTERY_TRANSITION_V2_VERSION } from '../shared/learn-v2-mastery-v2'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
  LEARN_V2_GENERATOR_VERSION_V2,
  LEARN_V2_MASTERY_LOOP_BLOCKS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  issueServerLearnV2CaseAlias,
  issueServerLearnV2SurfaceId,
  normalizeLearnV2SessionContentV2ProviderOutput,
  validateLearnV2TeachingCandidateV2,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import { resolveLearnModelRoute } from '../server/utils/learn-model-router'
import { buildFrozenPublicationVerificationRequest } from './lib/learnV2PublicationVerification'
import {
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'
import { freezeLearnerBriefForSessionJob } from './lib/learnV2LearnerBrief'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|v1-echo-guard-owner',
  name: 'V1 Echo Guard Owner',
  email: 'v1-echo@example.com',
}

const BASE_NOW = Date.UTC(2026, 11, 13, 12, 0, 0)

const control = vi.hoisted(() => ({
  measurement: false,
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  epochs: new Map<string, LearnTeachingEpoch>(),
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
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
      get phaseDCanvasAdmission() { return control.phaseDCanvasAdmission },
      phaseEAdmission: false,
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
      get reports() { return control.measurement },
      get todayCanvasChecks() { return control.measurement },
    },
  }
})

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_G_CAPABILITIES: false,
    LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(
      Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false]),
    ),
  }
})

vi.mock('../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (params: GenerateParams) => control.generateCompletionMock(params),
  }
})

const V1_REAL_RUBRIC = {
  version: LEARN_V2_ASSESSMENT_VERSION,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain momentum conservation in an isolated collision and verify final velocity units.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'momentum-balance', description: 'Applies conservation of linear momentum across the collision.', weightPercent: 50 },
    { key: 'units-check', description: 'Verifies dimensional consistency of final velocity units.', weightPercent: 30 },
    { key: 'accuracy', description: 'Computes the exact numerical coupled speed.', weightPercent: 20 },
  ],
}

const V1_SINGLE_KEY_RUBRIC = {
  version: LEARN_V2_ASSESSMENT_VERSION,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain momentum conservation in an isolated collision.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

function makeMarkdownBody(source: string, claimOrders: number[]): LearnRichContentBody {
  const res = validateLearnRichContent({
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source, claimOrders }],
  })
  if (!res.ok) throw new Error(`Invalid rich body: ${res.message}`)
  return res.value
}

function buildPhaseDSurface(spec: {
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

function makePhaseDV1Candidate(opts: {
  primaryObjectiveAlias: string
  primarySourceAlias: string
  rubric: typeof V1_REAL_RUBRIC | typeof V1_SINGLE_KEY_RUBRIC
  tag: string
  surfacePrefix?: string
  claimPrefix?: string
  guidePrefix?: string
}) {
  const { tag } = opts
  const finalStepSummary = `Divide the combined momentum 18 kg m/s by the 6 kg total mass to obtain 3 m/s (${tag}).`
  const claims = [
    {
      order: 0,
      claim: `${opts.claimPrefix ?? ''}Total linear momentum stays conserved in an isolated system when net external force is zero (${tag}).`,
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
  ]
  const surfaces = [
    buildPhaseDSurface({
      role: 'prediction_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`${opts.surfacePrefix ?? ''}Before checking the law, predict how total momentum behaves when two carts couple (${tag}).`, [0]),
    }),
    buildPhaseDSurface({
      role: 'prediction_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Reference comparison: total momentum before impact equals total momentum after coupling (${tag}).`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [`${opts.guidePrefix ?? ''}Sum initial momenta before dividing by combined mass (${tag}).`],
      },
    }),
    buildPhaseDSurface({
      role: 'explanation_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Internal impulse pairs cancel inside a closed two-cart system (${tag}), keeping total momentum constant.`, [0]),
    }),
    buildPhaseDSurface({
      role: 'worked_example_body',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_worked_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Worked Case A (${tag}): A 2 kg trolley at 5 m/s couples with a stationary 3 kg trolley; 10 kg m/s divided by 5 kg gives 2 m/s.`, [0]),
    }),
    buildPhaseDSurface({
      role: 'practice_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Faded Practice P (${tag}): A 4 kg sled at 4.5 m/s links with a 2 kg resting sled. Step 1 gives 18 kg m/s; Step 2 gives 6 kg combined mass. Complete Step 3.`, [0]),
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildPhaseDSurface({
      role: 'practice_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_practice_${tag}`,
      claimOrders: [1],
      body: makeMarkdownBody(`Practice Comparison Guide (${tag}): Confirm your Step 3 division. ${finalStepSummary}`, [1]),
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
    buildPhaseDSurface({
      role: 'independent_application_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: `case_app_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Independent Application (${tag}): A 3 kg railcar moving at 4 m/s locks onto a stationary 9 kg railcar on level track. Determine the coupled velocity.`, [0]),
    }),
    buildPhaseDSurface({
      role: 'teach_back_prompt',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [0],
      body: makeMarkdownBody(`Teach-back (${tag}): Summarize in your own words why internal forces cancel when two carts lock together.`, [0]),
    }),
    buildPhaseDSurface({
      role: 'teach_back_guide',
      targetObjectiveAlias: opts.primaryObjectiveAlias,
      caseAlias: null,
      claimOrders: [1],
      body: makeMarkdownBody(`Teach-back comparison (${tag}): Check that your summary contrasts internal forces with external net force.`, [1]),
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [`Internal impulse pairs cancel while external net force stays zero (${tag}).`],
      },
    }),
  ]
  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
    purpose: 'first_lesson' as const,
    workload: 'standard' as const,
    primaryObjectiveId: opts.primaryObjectiveAlias,
    retrievalState: {
      status: 'not_applicable_no_prior_teaching' as const,
      briefMarker: 'no_prior_target' as const,
    },
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: opts.rubric,
    surfaces,
    claims,
    remediationManifest: null,
  }
}

function buildPassingPhaseDVerifierJson(params: GenerateParams): string {
  const payload = JSON.parse(params.messages[1]!.content) as {
    surfaceManifestDigest: string
    entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
    surfaces: Array<{ surfaceId: string, role: string, canonicalTextDigest: string }>
    retrievalCheck?: { targetObjectiveAlias: string } | null
    applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
  }
  return JSON.stringify({
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    surfaceManifestDigest: payload.surfaceManifestDigest,
    entailmentDecisions: payload.entailmentPairs.map(pair => ({
      claimOrder: pair.claimOrder,
      sourceAlias: pair.sourceAlias,
      excerptAlias: pair.excerptAlias,
      excerptDigest: pair.excerptDigest,
      decision: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.96,
    })),
    surfaceVerdicts: payload.surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      canonicalTextDigest: surface.canonicalTextDigest,
      decision: 'pass',
      tierPolicyCompliant: true,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      confidence: 0.95,
      reasonCodes: [],
    })),
    retrievalTargetVerdict: payload.retrievalCheck
      ? {
          decision: 'pass',
          targetObjectiveAlias: payload.retrievalCheck.targetObjectiveAlias,
          elicitsTargetCapability: true,
          usesOwnEvidenceGroup: true,
          confidence: 0.95,
          reasonCodes: [],
        }
      : null,
    remediationChangeVerdict: null,
    applicationSeparationVerdict: payload.applicationSeparationCheck
      ? {
          decision: 'pass',
          applicationSurfaceId: payload.applicationSeparationCheck.applicationSurfaceId,
          applicationCanonicalTextDigest: payload.applicationSeparationCheck.applicationCanonicalTextDigest,
          holdsOutApplication: true,
          confidence: 0.97,
          reasonCodes: [],
        }
      : null,
  })
}

async function seedLegacyV1Graph(opts: {
  rubric?: typeof V1_REAL_RUBRIC | typeof V1_SINGLE_KEY_RUBRIC
  treatment?: boolean
  excerptText?: string
  customModules?: Record<string, () => Promise<unknown>>
  preStoredContent?: {
    sessionStatus?: 'ready' | 'in_progress' | 'completed'
    blockContent?: string
    fadedExampleContent?: string
    workedExampleContent?: string
    independentApplicationContent?: string
    claimText?: string
    generatorVersion?: string
    substantiveHintUsedAt?: number
    answerRevealedAt?: number
    omitRubricSnapshot?: boolean
    withSealedAttempt?: boolean
  }
} = {}) {
  const rubric = opts.rubric ?? V1_REAL_RUBRIC
  const t = convexTest(schema, opts.customModules ?? modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })

  let teachingPatch: { teachingExecutionRef?: StoredLearnTeachingExecutionRef } = {}
  if (opts.treatment) {
    const epochInput: LearnTeachingEpochSnapshotInput = {
      epochId: 'epoch-v1-echo-856',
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
        transition: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
        scorer: 'learn-v2.mastery-scorer.v1',
        renderer: 'learn-v2.session-renderer.v2',
      },
      measurementProtocol: null,
    }
    const epoch = learnTeachingEpochSchema.parse({
      ...epochInput,
      digest: computeLearnTeachingEpochDigest(epochInput),
    })
    control.epochs.set(`${epoch.epochId}:${epoch.digest}`, epoch)
    const storedRef: StoredLearnTeachingExecutionRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment',
      epochId: epoch.epochId,
      digest: epoch.digest,
    }
    teachingPatch = { teachingExecutionRef: storedRef }
    await t.run(async (ctx) => {
      const user = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
        .unique()
      if (user) {
        await ctx.db.patch(user._id, {
          learnTeachingMembership: {
            version: LEARN_TEACHING_MEMBERSHIP_VERSION,
            arm: epoch.arm,
            epochId: epoch.epochId,
            digest: epoch.digest,
            boundAt: BASE_NOW,
          },
        })
      }
    })
  }

  const ids = await t.run(async (ctx) => {
    const now = BASE_NOW
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Physics Notes',
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Linear Momentum Conservation',
      status: 'active',
      revision: 2,
      ...teachingPatch,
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
      ...teachingPatch,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Linear momentum in coupled collisions',
      capability: 'Analyze isolated two-body collisions using momentum conservation.',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: rubric,
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      ...teachingPatch,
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
      ...teachingPatch,
      createdAt: now,
      acceptedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'momentum-source-v1',
      canonicalUrl: 'https://momentum.example.invalid/source-v1',
      title: 'Classical Mechanics Notes',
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
      privateLocator: 'https://momentum.example.invalid/source-v1',
      contentHash: 'a'.repeat(64),
      createdAt: now,
      updatedAt: now,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'p:1',
      excerpt: opts.excerptText ?? 'In an isolated system with zero net external force, total linear momentum is conserved across collisions.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })

    const pre = opts.preStoredContent
    const sessionStatus = pre ? (pre.sessionStatus ?? 'ready') : 'planned'
    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: sessionStatus,
      revision: pre ? 2 : 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 29 * 60_000,
      timezone: 'UTC',
      ...teachingPatch,
    })

    let sessionContentId: Id<'sessionContent'> | null = null
    let jobId: Id<'learnJobs'> | null = null

    if (pre) {
      sessionContentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: sessionId,
        studyPlanRevisionId: planRevisionId,
        blueprintRevisionId,
        objectiveId,
        revision: 1,
        status: 'published',
        inputDigest: sha256LearnDigest('pre-stored-v1-input'),
        candidateDigest: sha256LearnDigest('pre-stored-v1-candidate'),
        generatorVersion: pre.generatorVersion ?? 'learn-v2.session-content.v1',
        providerModel: 'openai/gpt-4o-mini',
        ...(pre.omitRubricSnapshot ? {} : { assessmentRubricSnapshot: JSON.stringify(rubric) }),
        ...teachingPatch,
        createdAt: now - 10_000,
        publishedAt: now - 9_000,
      })
      if (sessionStatus === 'in_progress' || sessionStatus === 'completed') {
        await ctx.db.patch(sessionId, {
          startedSessionContentId: sessionContentId,
          startedSessionContentRevision: 1,
          ...(pre.substantiveHintUsedAt !== undefined ? { substantiveHintUsedAt: pre.substantiveHintUsedAt } : {}),
          ...(pre.answerRevealedAt !== undefined ? { answerRevealedAt: pre.answerRevealedAt } : {}),
        })
      }
      for (let idx = 0; idx < LEARN_V2_MASTERY_LOOP_BLOCKS.length; idx++) {
        const kind = LEARN_V2_MASTERY_LOOP_BLOCKS[idx]!
        const content = idx === 3 && pre.blockContent !== undefined
          ? pre.blockContent
          : kind === 'faded_example' && pre.fadedExampleContent !== undefined
            ? pre.fadedExampleContent
            : kind === 'worked_example' && pre.workedExampleContent !== undefined
              ? pre.workedExampleContent
              : kind === 'independent_application' && pre.independentApplicationContent !== undefined
                ? pre.independentApplicationContent
                : `${kind}: ordinary physics discussion on coupled carts.`
        await ctx.db.insert('sessionContentBlocks', {
          userId: OWNER.tokenIdentifier,
          sessionContentId,
          order: idx,
          kind,
          content,
          claimOrdersJson: '[0]',
        })
      }
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId,
        order: 0,
        claim: pre.claimText ?? 'Total linear momentum remains conserved in an isolated two-cart system.',
        verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        confidence: 0.96,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceExcerptId: excerptId,
        sourceSnapshotId,
        entailment: 'entailed',
        verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        confidence: 0.96,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      if (pre.withSealedAttempt) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId,
          studySessionId: sessionId,
          sessionContentId,
          studyPlanRevisionId: planRevisionId,
          kind: 'independent_application',
          attemptedAt: now - 1_000,
          idempotencyKey: 'historical-v1-attempt',
          serverScorePercent: 100,
          usedHint: false,
          usedReveal: false,
          rubricVersion: rubric.version,
          rubricSnapshot: JSON.stringify(rubric),
          contentRevision: 1,
          ...teachingPatch,
        })
      }
    }
    else {
      jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        blueprintRevisionId,
        studyPlanRevisionId: planRevisionId,
        studySessionId: sessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: `legacy-v1-job-${opts.treatment ? 'tx' : 'ord'}`,
        inputDigest: sha256LearnDigest('legacy-v1-input'),
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        providerEnabled: true,
        providerModel: 'openai/gpt-4o-mini',
        dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
        ...teachingPatch,
        createdAt: now,
        updatedAt: now,
      })
    }

    return {
      folderId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      planId,
      planRevisionId,
      sourceIdentityId,
      sourceSnapshotId,
      excerptId,
      sessionId,
      sessionContentId,
      jobId,
    }
  })

  return { t, owner, ids, rubric }
}

async function seedPhaseDV1Session(opts: {
  rubric?: typeof V1_REAL_RUBRIC | typeof V1_SINGLE_KEY_RUBRIC
  tag: string
  excerptText?: string
}) {
  const rubric = opts.rubric ?? V1_REAL_RUBRIC
  control.phaseDAdmission = true
  control.measurement = true
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })
  const ids = await t.run(async (ctx) => {
    const now = BASE_NOW
    const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics', documentCount: 0 })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Momentum Conservation',
      status: 'active',
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Momentum conservation in collisions',
      capability: 'Analyze isolated collisions using conservation of linear momentum.',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: rubric,
    })
    const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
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
      acceptedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: `src-${opts.tag}`,
      canonicalUrl: `https://mechanics.example.invalid/src-${opts.tag}`,
      title: 'Mechanics Reference',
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
      privateLocator: `https://mechanics.example.invalid/src-${opts.tag}`,
      contentHash: 'a'.repeat(64),
      createdAt: now,
      updatedAt: now,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'p:1',
      excerpt: opts.excerptText ?? 'In an isolated system with zero net external force, total linear momentum is conserved across collisions.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: 'learn-v2.measurement-storage.v1',
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: `wm-${opts.tag}`,
      instrumentationEpoch: `epoch-856-${opts.tag}`,
      measurementCapability: { enabled: false },
      createdAt: now,
    })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 29 * 60_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'first_lesson',
      followUpReason: 'none',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 30,
      originalEstimatedMinutes: 30,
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
      idempotencyKey: `phase-d-v1-job-${opts.tag}`,
      inputDigest: sha256LearnDigest(`phase-d-v1-input-${opts.tag}`),
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 1,
      attempts: 0,
      providerEnabled: true,
      providerModel: 'openai/gpt-4o-mini',
      dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
      createdAt: now,
      updatedAt: now,
    })
    const frozen = await freezeLearnerBriefForSessionJob(ctx, OWNER.tokenIdentifier, {
      flow: 'today',
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      studySessionId: sessionId,
      generationJobId: jobId,
      purpose: 'first_lesson',
      followUpReason: 'none',
      asOfUtcMs: now,
      now,
      generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
      schemaVersion: 'learn-v2.session-generator-schema.v2',
      promptVersion: 'learn-v2.session-generator-prompt.v2',
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      providerModel: 'openai/gpt-4o-mini',
    })
    if (frozen.status !== 'frozen') throw new Error(`Brief freeze failed: ${JSON.stringify(frozen)}`)
    await ctx.db.patch(jobId, {
      briefSnapshotId: frozen.briefSnapshotId,
      commandIntentDigest: frozen.snapshotInput.commandIntentDigest,
      inputDigest: frozen.snapshotInput.executionInputDigest,
      requestFingerprint: frozen.snapshotInput.executionInputDigest,
    })
    return {
      folderId,
      voidId,
      blueprintRevisionId,
      objectiveId,
      planRevisionId,
      sourceSnapshotId,
      excerptId,
      catalogId,
      sessionId,
      jobId,
      briefSnapshotId: frozen.briefSnapshotId,
    }
  })
  return { t, owner, ids, rubric }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
  control.measurement = false
  control.phaseDAdmission = false
  control.phaseDCanvasAdmission = false
  control.epochs.clear()
  control.generateCompletionMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Issue #856: pre-assessment v1 rubric echo & payload isolation guards', () => {
  test.each([false, true])(
    'paired control/variant: legacy v1 generation strips rubric from outbound wire, publishes clean control with intact pins/receipts, and blocks simulated echoes (treatment=%s)',
    async (treatment) => {
      // 1. Clean Control
      const cleanSeed = await seedLegacyV1Graph({ rubric: V1_REAL_RUBRIC, treatment })
      control.generateCompletionMock.mockImplementation(async (params) => {
        const wire = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
        if ('pairs' in wire) {
          const pairs = wire.pairs as Array<{ claimOrder: number, sourceSnapshotId: string, sourceExcerptId: string }>
          return {
            id: 'ver-clean-v1',
            model: params.model,
            usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                  decisions: pairs.map(pair => ({
                    claimOrder: pair.claimOrder,
                    sourceSnapshotId: pair.sourceSnapshotId,
                    sourceExcerptId: pair.sourceExcerptId,
                    decision: 'entailed',
                    verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                    confidence: 0.95,
                  })),
                }),
              },
            }],
          }
        }
        // Assert ZERO private v1 rubric fields cross the outbound wire!
        const serializedWire = JSON.stringify(wire)
        expect(serializedWire).not.toContain(V1_REAL_RUBRIC.instructions)
        for (const c of V1_REAL_RUBRIC.criteria) {
          expect(serializedWire).not.toContain(c.key)
          expect(serializedWire).not.toContain(c.description)
        }
        expect(wire.objective).toEqual({
          title: 'Linear momentum in coupled collisions',
          capability: 'Analyze isolated two-body collisions using momentum conservation.',
          assessmentContract: {
            version: LEARN_V2_ASSESSMENT_VERSION,
            kind: 'bounded_rubric',
            responseFormat: 'short_text',
            instructions: GENERATION_RESPONSE_INSTRUCTIONS.short_text,
          },
        })
        const sources = wire.sources as Array<{ alias: string }>
        return {
          id: 'gen-clean-v1',
          model: params.model,
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.session-content.v1',
                generatorVersion: 'legacy-v1-test',
                blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                  order,
                  kind,
                  content: `${kind}: measure the accuracy of your trolley experiment in an isolated collision.`,
                  claimOrders: [0],
                })),
                claims: [{
                  order: 0,
                  claim: 'In an isolated collision, total linear momentum remains conserved.',
                  supportSourceSnapshotIds: [sources[0]!.alias],
                }],
              }),
            },
          }],
        }
      })

      const cleanOutcome = await cleanSeed.t.action(
        treatment
          ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
          : internal.learnV2SessionContent.executeSessionContentGeneration,
        { tokenIdentifier: OWNER.tokenIdentifier, jobId: cleanSeed.ids.jobId!, expectedRevision: 1 },
      )
      expect(cleanOutcome).toMatchObject({ status: 'ready' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(2)

      // Scoring pin (assessmentRubricSnapshot) preserved unchanged on published DB row
      const publishedRow = (await cleanSeed.t.run(ctx => ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', cleanSeed.ids.sessionId))
        .unique()))!
      expect(JSON.parse(publishedRow.assessmentRubricSnapshot!)).toEqual(V1_REAL_RUBRIC)

      // Learner reads succeed & ordinary receipt works unchanged
      if (treatment) {
        const read = await cleanSeed.owner.query(api.learnV2Teaching.getSessionContent, {
          contract: 'learn-v2.teaching.v1',
          studySessionId: cleanSeed.ids.sessionId,
        })
        expect(read).toMatchObject({ status: 'available', content: { revision: 1 } })
        expect(JSON.stringify(read)).not.toContain('momentum-balance')
        expect(JSON.stringify(read)).not.toContain(V1_REAL_RUBRIC.instructions)
      }
      else {
        const read = await cleanSeed.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: cleanSeed.ids.sessionId,
        })
        expect(read).not.toBeNull()
        expect(read!.blocks.length).toBeGreaterThan(0)
        expect(JSON.stringify(read)).not.toContain('momentum-balance')
        expect(JSON.stringify(read)).not.toContain(V1_REAL_RUBRIC.instructions)

        const started = await cleanSeed.owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: cleanSeed.ids.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'start-clean-v1-receipt',
        })
        expect(started).toMatchObject({ status: 'in_progress' })
        // Idempotent ordinary receipt replay preserved
        const replayed = await cleanSeed.owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: cleanSeed.ids.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'start-clean-v1-receipt',
        })
        expect(replayed).toEqual(started)

        const journey = await cleanSeed.owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: cleanSeed.ids.voidId,
          studySessionId: cleanSeed.ids.sessionId,
        })
        expect(journey).toMatchObject({ status: 'in_progress', content: { revision: 1 } })
      }

      // 2. Echo Variant (simulated rogue generator echoing transformed v1 criterion key before verifier)
      control.generateCompletionMock.mockReset()
      const echoSeed = await seedLegacyV1Graph({ rubric: V1_REAL_RUBRIC, treatment })
      control.generateCompletionMock.mockImplementation(async (params) => {
        const wire = JSON.parse(params.messages[1]!.content) as { sources: Array<{ alias: string }> }
        return {
          id: 'gen-echo-v1',
          model: params.model,
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.session-content.v1',
                generatorVersion: 'legacy-v1-test',
                blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                  order,
                  kind,
                  content: order === 3
                    ? 'Focus on momentumBalance and `units check` to earn full credit.'
                    : `${kind}: isolated collision example.`,
                  claimOrders: [0],
                })),
                claims: [{
                  order: 0,
                  claim: 'In an isolated collision, total linear momentum remains conserved.',
                  supportSourceSnapshotIds: [wire.sources[0]!.alias],
                }],
              }),
            },
          }],
        }
      })

      const echoOutcome = await echoSeed.t.action(
        treatment
          ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
          : internal.learnV2SessionContent.executeSessionContentGeneration,
        { tokenIdentifier: OWNER.tokenIdentifier, jobId: echoSeed.ids.jobId!, expectedRevision: 1 },
      )
      expect(echoOutcome).toMatchObject({ status: 'blocked' })
      // Fails closed BEFORE calling verifier (1 provider call only)
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      expect(await echoSeed.t.run(ctx => ctx.db.get(echoSeed.ids.jobId!))).toMatchObject({
        status: 'blocked',
        terminalReason: 'protected_payload_blocked',
      })
      expect(await echoSeed.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    },
  )

  test.each([false, true])(
    'direct commitSessionContentCandidate bypass with echoed v1 key or instructions fails closed atomically (treatment=%s)',
    async (treatment) => {
      const seed = await seedLegacyV1Graph({ rubric: V1_SINGLE_KEY_RUBRIC, treatment })
      const lease = treatment
        ? await seed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'lease',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            expectedRevision: 1,
          })
        : await seed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            expectedRevision: 1,
          })
      if (lease.kind !== 'leased') throw new Error(JSON.stringify(lease))
      const begun = treatment
        ? await seed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'begin',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            leaseToken: lease.leaseToken,
            expectedRevision: lease.revision,
          })
        : await seed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            leaseToken: lease.leaseToken,
            expectedRevision: lease.revision,
          })
      const runningRevision = ('revision' in begun && typeof begun.revision === 'number') ? begun.revision : 0

      const echoedCandidate = {
        version: 'learn-v2.session-content.v1',
        generatorVersion: 'direct-commit-echo',
        assessmentRubric: V1_SINGLE_KEY_RUBRIC,
        blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
          order,
          kind,
          content: order === 3
            ? 'Explain momentum conservation in an isolated collision. ACCURACY / APPLICATION'
            : `${kind}: isolated collision prose.`,
          claimOrders: [0],
        })),
        claims: [{
          order: 0,
          claim: 'Total linear momentum is conserved in an isolated system.',
          supportSourceSnapshotIds: [String(seed.ids.sourceSnapshotId)],
        }],
      }
      const verifierDecisions = {
        version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        decisions: [{
          claimOrder: 0,
          sourceSnapshotId: String(seed.ids.sourceSnapshotId),
          sourceExcerptId: String(seed.ids.excerptId),
          decision: 'entailed',
          verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
          confidence: 0.96,
        }],
      }

      const committed = treatment
        ? await seed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'commit',
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            leaseToken: lease.leaseToken,
            expectedRevision: runningRevision,
            candidateJson: JSON.stringify(echoedCandidate),
            verifierDecisionsJson: JSON.stringify(verifierDecisions),
          })
        : await seed.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
            tokenIdentifier: OWNER.tokenIdentifier,
            jobId: seed.ids.jobId!,
            leaseToken: lease.leaseToken,
            expectedRevision: runningRevision,
            candidateJson: JSON.stringify(echoedCandidate),
            verifierDecisionsJson: JSON.stringify(verifierDecisions),
          })

      expect(treatment ? (committed as { kind: string }).kind : (committed as { status: string }).status).toBe('blocked')
      expect(await seed.t.run(ctx => ctx.db.get(seed.ids.jobId!))).toMatchObject({
        status: 'blocked',
        terminalReason: 'protected_payload_blocked',
      })
      expect(await seed.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    },
  )

  test.each([
    { label: 'exact v1 instructions + single-word keys', rubric: V1_SINGLE_KEY_RUBRIC, target: 'surface' as const, echo: 'Explain momentum conservation in an isolated collision. accuracy application ' },
    { label: 'case-folded underscore v1 key', rubric: V1_REAL_RUBRIC, target: 'surface' as const, echo: 'MOMENTUM_BALANCE: ' },
    { label: 'camelCase v1 key', rubric: V1_REAL_RUBRIC, target: 'surface' as const, echo: 'Verify unitsCheck first. ' },
    { label: 'backticked single-word v1 key in grading context', rubric: V1_SINGLE_KEY_RUBRIC, target: 'claim' as const, echo: 'Grading rubric checks `accuracy` here: ' },
    { label: 'instruction-phrase echo in comparisonGuide', rubric: V1_REAL_RUBRIC, target: 'guide' as const, echo: 'Explain momentum conservation in an isolated collision and verify: ' },
    { label: 'quoted space-transformed v1 key', rubric: V1_REAL_RUBRIC, target: 'surface' as const, echo: 'Remember "momentum balance" before solving. ' },
    { label: 'grading-context single-word v1 key', rubric: V1_SINGLE_KEY_RUBRIC, target: 'surface' as const, echo: 'You will be graded on application here. ' },
  ])('Phase D v1 generation fails closed before verifier on transformed echo ($label)', async ({ label, rubric, target, echo }) => {
    const tag = `pd-v1-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`
    const { t, owner, ids } = await seedPhaseDV1Session({ rubric, tag })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
        assessmentContract: Record<string, unknown>
      }
      // Outbound Phase D v1 payload must NEVER carry private instructions or criteriaKeys!
      expect(payload.assessmentContract).toEqual({
        version: LEARN_V2_ASSESSMENT_VERSION,
        kind: rubric.kind,
        responseFormat: rubric.responseFormat,
        instructions: GENERATION_RESPONSE_INSTRUCTIONS[rubric.responseFormat],
      })
      expect(JSON.stringify(payload)).not.toContain(rubric.instructions)
      const candidate = makePhaseDV1Candidate({
        primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
        primarySourceAlias: payload.primarySources[0]!.alias,
        rubric,
        tag,
        surfacePrefix: target === 'surface' ? echo : undefined,
        claimPrefix: target === 'claim' ? echo : undefined,
        guidePrefix: target === 'guide' ? echo : undefined,
      })
      return {
        id: `gen-${tag}`,
        model: params.model,
        usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(candidate) } }],
      }
    })

    const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
    expect(await t.run(ctx => ctx.db.get(ids.jobId))).toMatchObject({
      status: 'blocked',
      terminalReason: 'protected_payload_blocked',
    })
    expect(await t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    const journey = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    expect(journey?.content ?? null).toBeNull()
    expect(journey?.teachingProjection).toBeUndefined()
  })

  test('ordinary subject prose negative control on actual v1 rubric publishes cleanly across Session, Delivery, and Journey', async () => {
    const ordinaryProse = 'Measure the accuracy of your apparatus and check the weight of the cart before exploring a practical application of momentum balance and a quick units check.'
    const { t, owner, ids } = await seedPhaseDV1Session({
      rubric: V1_REAL_RUBRIC,
      tag: 'ordinary-prose-v1',
      excerptText: `${ordinaryProse} In an isolated system with zero net external force, total linear momentum is conserved across collisions.`,
    })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        return {
          id: 'ver-ordinary-v1',
          model: params.model,
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildPassingPhaseDVerifierJson(params) } }],
        }
      }
      const genPayload = payload as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      const candidate = makePhaseDV1Candidate({
        primaryObjectiveAlias: genPayload.brief.goal.primaryObjective.alias,
        primarySourceAlias: genPayload.primarySources[0]!.alias,
        rubric: V1_REAL_RUBRIC,
        tag: 'ordinary-prose-v1',
        surfacePrefix: `${ordinaryProse} `,
      })
      return {
        id: 'gen-ordinary-v1',
        model: params.model,
        usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(candidate) } }],
      }
    })

    const res = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })
    expect(res).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-ordinary-prose-v1',
    })).toMatchObject({ status: 'in_progress' })

    const sessionRead = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'deliver-ordinary-prose-v1',
    })
    const journey = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    for (const projection of [sessionRead, delivery, journey]) {
      expect(JSON.stringify(projection)).toContain(ordinaryProse)
      expect(JSON.stringify(projection)).not.toContain('momentum-balance')
      expect(JSON.stringify(projection)).not.toContain(V1_REAL_RUBRIC.instructions)
    }
  })

  test('previously stored v1 content: read-time guard blocks echoes across Session, Delivery, Treatment, and Journey while preserving clean historical and post-assessment controls', async () => {
    // 1. Paired Legacy v1: clean pre-assessment historical control vs previously stored echoed block/claim/omitted-snapshot
    const cleanLegacy = await seedLegacyV1Graph({
      rubric: V1_REAL_RUBRIC,
      preStoredContent: { sessionStatus: 'in_progress' },
    })
    const cleanRead = await cleanLegacy.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: cleanLegacy.ids.sessionId,
    })
    expect(cleanRead).not.toBeNull()
    expect(cleanRead!.blocks.length).toBeGreaterThan(0)
    const cleanDelivery = await cleanLegacy.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: cleanLegacy.ids.sessionId,
      idempotencyKey: 'deliver-clean-legacy',
    })
    expect(cleanDelivery.value).not.toBeNull()

    const echoedLegacyCases = [
      { label: 'echoed compound key in block', blockContent: 'Check MOMENTUM_BALANCE before you write.' },
      { label: 'echoed instructions phrase in claim', claimText: 'Explain momentum conservation in an isolated collision and verify final velocity.' },
      { label: 'echoed schema metadata with missing snapshot (zero extra DB read all-off)', blockContent: 'Your weightPercent is 50 on this step.', omitRubricSnapshot: true },
      { label: 'echoed schema metadata weightPercent', blockContent: 'Your weightPercent is 50 on this step.' },
    ]
    for (const tc of echoedLegacyCases) {
      const echoed = await seedLegacyV1Graph({
        rubric: V1_REAL_RUBRIC,
        preStoredContent: {
          sessionStatus: 'in_progress',
          blockContent: tc.blockContent,
          claimText: tc.claimText,
          omitRubricSnapshot: tc.omitRubricSnapshot,
        },
      })
      const sessionRes = await echoed.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: echoed.ids.sessionId,
      })
      expect(sessionRes, tc.label).toBeNull()
      const deliveryRes = await echoed.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: echoed.ids.sessionId,
        idempotencyKey: `deliver-${tc.label}`,
      })
      expect(deliveryRes.value, tc.label).toBeNull()
    }

    // With Phase D enabled, missing snapshot falls back to objective.assessmentContract (reusing loaded objective when ready).
    control.phaseDAdmission = true
    const missingSnapshotPhaseD = await seedLegacyV1Graph({
      rubric: V1_REAL_RUBRIC,
      preStoredContent: {
        sessionStatus: 'in_progress',
        blockContent: 'Verify `units check` carefully.',
        omitRubricSnapshot: true,
      },
    })
    expect(await missingSnapshotPhaseD.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: missingSnapshotPhaseD.ids.sessionId,
    })).toBeNull()
    control.phaseDAdmission = false

    // Treatment legacy read-time guard
    const echoedTreatment = await seedLegacyV1Graph({
      rubric: V1_SINGLE_KEY_RUBRIC,
      treatment: true,
      preStoredContent: {
        sessionStatus: 'in_progress',
        blockContent: 'Graded on accuracy and application in this session.',
      },
    })
    const txRead = await echoedTreatment.owner.query(api.learnV2Teaching.getSessionContent, {
      contract: 'learn-v2.teaching.v1',
      studySessionId: echoedTreatment.ids.sessionId,
    })
    expect(txRead).toMatchObject({ status: 'unavailable' })

    // 2. Previously stored Phase D v1 content: clean historical + valid post-assessment control vs echoed previously stored surface!
    const { t, owner, ids } = await seedPhaseDV1Session({ rubric: V1_SINGLE_KEY_RUBRIC, tag: 'prestored-pd-v1' })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        return {
          id: 'ver-prestored',
          model: params.model,
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildPassingPhaseDVerifierJson(params) } }],
        }
      }
      const genPayload = payload as {
        brief: { goal: { primaryObjective: { alias: string } } }
        primarySources: Array<{ alias: string }>
      }
      return {
        id: 'gen-prestored',
        model: params.model,
        usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify(makePhaseDV1Candidate({
              primaryObjectiveAlias: genPayload.brief.goal.primaryObjective.alias,
              primarySourceAlias: genPayload.primarySources[0]!.alias,
              rubric: V1_SINGLE_KEY_RUBRIC,
              tag: 'prestored-pd-v1',
            })),
          },
        }],
      }
    })
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-prestored-pd-v1',
    })).toMatchObject({ status: 'in_progress' })

    // Clean historical control reads cleanly across Session, Journey, and Formative BEFORE mutation
    const cleanSession = await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })
    const cleanJourney = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    const cleanFormative = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(cleanSession).not.toBeNull()
    expect(cleanJourney?.teachingProjection).toBeDefined()
    expect(cleanFormative).toMatchObject({ status: 'available' })

    // Simulate pre-fix previously stored echo in DB (keeping server-issued IDs & canonicalTextDigest valid!)
    await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(16)
      const predBlock = blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const echoedText = 'Explain momentum conservation in an isolated collision. accuracy application Before checking the law, predict how carts couple.'
      const echoedBody = makeMarkdownBody(echoedText, [0])
      const echoedDigest = sha256LearnDigest(echoedText)
      await ctx.db.patch(predBlock._id, {
        content: echoedText,
        richBodyJson: JSON.stringify(echoedBody),
        canonicalTextDigest: echoedDigest,
        surfaceId: issueServerLearnV2SurfaceId('prediction_prompt'),
        caseAlias: issueServerLearnV2CaseAlias('prediction_prompt', echoedDigest) ?? undefined,
      })
    })

    // Read-time guards MUST block the previously stored echo across Session, Delivery, Journey, AND Formative!
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId })).toBeNull()
    const echoedDelivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: ids.sessionId,
      idempotencyKey: 'deliver-prestored-echo',
    })
    expect(echoedDelivery.value).toBeNull()
    const echoedJourney = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    })
    expect(echoedJourney?.content).toBeNull()
    expect(echoedJourney?.teachingProjection).toBeUndefined()
    expect(JSON.stringify(echoedJourney)).not.toContain('accuracy application')
    const echoedFormative = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(echoedFormative).toMatchObject({ status: 'unavailable' })

    // Valid post-assessment historical control remains intact (completed legacy session with sealed attempt & clean prose)
    const completedControl = await seedLegacyV1Graph({
      rubric: V1_SINGLE_KEY_RUBRIC,
      preStoredContent: { sessionStatus: 'completed', withSealedAttempt: true },
    })
    const mission = await completedControl.owner.query(api.learnV2Journey.getMission, {
      learningVoidId: completedControl.ids.voidId,
    })
    expect(mission).not.toBeNull()
    expect(mission!.mastery[0]?.attempts.length).toBe(1)
    expect(JSON.stringify(mission)).not.toContain(V1_SINGLE_KEY_RUBRIC.instructions)
    expect(LEARN_V2_LEARNER_BRIEF_VERSION).toBe('learn-v2.learner-brief.v1')
  })

  test('paired control/variant: direct commitPhaseDV2SessionContentAtomically bypass publishes clean control and fails closed on rubric echo, with M1 Closed-Beta capability flags enabled', async () => {
    const actualManifest = await vi.importActual<typeof import('../shared/learn-v2-measurement-storage-manifest')>(
      '../shared/learn-v2-measurement-storage-manifest',
    )
    const actualRegistry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>(
      './lib/learnV2TeachingEpochRegistry',
    )
    for (const [flag, value] of Object.entries(actualManifest.LEARN_MEASUREMENT_CAPABILITIES)) {
      expect(value, `LEARN_MEASUREMENT_CAPABILITIES.${flag}`).toBe(true)
    }
    for (const [flag, value] of Object.entries(actualRegistry.LEARN_TEACHING_ADMISSION_CONTROLS)) {
      expect(value, `LEARN_TEACHING_ADMISSION_CONTROLS.${flag}`).toBe(true)
    }

    const runDirectPhaseDCommit = async (opts: { tag: string, surfacePrefix?: string }) => {
      const { t, ids } = await seedPhaseDV1Session({ rubric: V1_REAL_RUBRIC, tag: opts.tag })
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
      if (!('phaseD' in genInput) || !genInput.phaseD) throw new Error('Expected Phase D generation input')
      const phaseD = genInput.phaseD
      const rawCandidate = makePhaseDV1Candidate({
        primaryObjectiveAlias: phaseD.brief.goal.primaryObjective.alias,
        primarySourceAlias: phaseD.primarySources[0]!.alias,
        rubric: V1_REAL_RUBRIC,
        tag: opts.tag,
        surfacePrefix: opts.surfacePrefix,
      })
      const normalized = normalizeLearnV2SessionContentV2ProviderOutput(
        rawCandidate,
        {
          sourceAliases: new Map(Object.entries(phaseD.sourceAliases)),
          objectiveAliases: new Map(Object.entries(phaseD.objectiveAliases)),
        },
        phaseD.assessmentRubric,
      ) as Record<string, unknown> & { surfaces: Array<Record<string, unknown>> }
      normalized.surfaceManifestDigest = computeSurfaceManifestDigest(
        normalized.surfaces as unknown as Parameters<typeof computeSurfaceManifestDigest>[0],
      )
      const validatedCandidate = validateLearnV2TeachingCandidateV2(normalized, {
        primaryObjectiveId: phaseD.primaryObjective.objectiveId,
        acceptedPrimarySourceSnapshotIds: phaseD.primarySources.map(s => s.sourceSnapshotId),
        acceptedRetrievalSourceSnapshotIds: [],
        retrievalTargetObjectiveId: null,
        allowTeachingOnlyLowerTiers: false,
        failedCaseAlias: null,
      })
      const candidateDigest = sha256LearnDigest(validatedCandidate)
      const providerRequestDigest = sha256LearnDigest(`direct-pd-gen-${opts.tag}`)
      const verifierRoute = resolveLearnModelRoute('R4_entailment_verifier', {
        legacyModel: 'openai/gpt-4o-mini',
        enabled: false,
      })
      const frozenVerifier = buildFrozenPublicationVerificationRequest({
        requestedModel: 'openai/gpt-4o-mini',
        modelRoute: verifierRoute,
        candidate: validatedCandidate,
        consumedEvidence: phaseD.consumedEvidence,
        primaryObjective: phaseD.primaryObjective,
        retrievalTarget: null,
        remediation: null,
        catalogueGate: phaseD.catalogueGate,
        generatorExecutionPin: {
          generatorObservedModel: 'openai/gpt-4o-mini',
          generatorResponseId: `gen-direct-${opts.tag}`,
          generatorRequestDigest: providerRequestDigest,
        },
        allowTeachingOnlyLowerTiers: false,
        requireZeroDataRetention: true,
        denyProviderDataCollection: true,
      })
      if (!frozenVerifier.ok) throw new Error(`Expected frozen verifier: ${JSON.stringify(frozenVerifier)}`)

      await t.run(async (ctx) => {
        await ctx.db.patch(ids.jobId, {
          checkpoint: 'verifier_dispatch_started',
          providerRequestDigest,
          candidateDigest,
          verifierRequestDigest: frozenVerifier.frozen.verifierRequestDigest,
          providerResponseId: `gen-direct-${opts.tag}`,
          providerResponseModel: 'openai/gpt-4o-mini',
          verifierModel: 'openai/gpt-4o-mini',
        })
      })

      const commitRes = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: ids.jobId,
        leaseToken: lease.leaseToken,
        expectedRevision: begun.revision,
        candidateJson: JSON.stringify(validatedCandidate),
        candidateDigest,
        verifierDecisionsJson: buildPassingPhaseDVerifierJson(frozenVerifier.frozen.generateParams),
        verifierRequestDigest: frozenVerifier.frozen.verifierRequestDigest,
        providerRequestDigest,
        verifierResponseEnvelopeJson: JSON.stringify({
          id: `ver-direct-${opts.tag}`,
          model: 'openai/gpt-4o-mini',
          finish_reason: 'stop',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
        }),
      })
      return { t, ids, commitRes }
    }

    // Paired Control: identical direct commit WITHOUT rubric echo publishes cleanly
    const cleanDirect = await runDirectPhaseDCommit({ tag: 'direct-pd-clean' })
    expect(cleanDirect.commitRes).toMatchObject({ status: 'ready' })
    expect(await cleanDirect.t.run(ctx => ctx.db.query('sessionContent').first())).not.toBeNull()

    // Paired Variant: identical direct commit WITH transformed v1 key echo fails closed at step 7b
    const echoedDirect = await runDirectPhaseDCommit({
      tag: 'direct-pd-echo',
      surfacePrefix: 'Check MOMENTUM_BALANCE and `units-check` now. ',
    })
    expect(echoedDirect.commitRes).toMatchObject({ status: 'blocked' })
    expect(await echoedDirect.t.run(ctx => ctx.db.get(echoedDirect.ids.jobId))).toMatchObject({
      status: 'blocked',
      terminalReason: 'protected_payload_blocked',
    })
    expect(await echoedDirect.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test.each([false, true])(
    'Finding 1: historical hints & reveals deny private grading instructions on first delivery and replay (treatment=%s)',
    async (treatment) => {
      // Paired positive control: clean faded_example & worked_example succeed on first delivery and replay
      const clean = await seedLegacyV1Graph({
        rubric: V1_REAL_RUBRIC,
        treatment,
        preStoredContent: {
          sessionStatus: 'in_progress',
          fadedExampleContent: 'Hint: track total momentum before and after the carts couple.',
          workedExampleContent: 'Worked steps: sum both initial momenta and divide by combined mass.',
        },
      })
      const callAssistance = async (
        owner: typeof clean.owner,
        studySessionId: Id<'studySessions'>,
        expectedSessionRevision: number,
        kind: 'substantive_hint' | 'answer_reveal',
      ) => {
        if (!treatment) {
          return await owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
            studySessionId,
            expectedSessionRevision,
            kind,
          })
        }
        const res = await owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
          contract: 'learn-v2.teaching.v1',
          studySessionId,
          expectedSessionRevision,
          kind,
        })
        if (res.status !== 'ok') throw new Error(`Expected ok treatment assistance, got ${JSON.stringify(res)}`)
        return res.result
      }

      const cleanHint1 = await callAssistance(clean.owner, clean.ids.sessionId, 2, 'substantive_hint')
      expect(cleanHint1).toMatchObject({
        status: 'recorded',
        replayed: false,
        assistance: { kind: 'substantive_hint', content: 'Hint: track total momentum before and after the carts couple.' },
      })
      if (!('status' in cleanHint1) || cleanHint1.status !== 'recorded') {
        throw new Error(`Expected recorded hint, got ${JSON.stringify(cleanHint1)}`)
      }
      const cleanHintReplay = await callAssistance(clean.owner, clean.ids.sessionId, cleanHint1.revision, 'substantive_hint')
      expect(cleanHintReplay).toMatchObject({ status: 'recorded', replayed: true })

      const cleanReveal1 = await callAssistance(clean.owner, clean.ids.sessionId, cleanHint1.revision, 'answer_reveal')
      expect(cleanReveal1).toMatchObject({
        status: 'recorded',
        replayed: false,
        assistance: { kind: 'answer_reveal', content: 'Worked steps: sum both initial momenta and divide by combined mass.' },
      })

      // Paired negative variant: hidden faded_example & worked_example echo exact rubric instructions
      for (const alreadyUsed of [false, true]) {
        const echoed = await seedLegacyV1Graph({
          rubric: V1_REAL_RUBRIC,
          treatment,
          preStoredContent: {
            sessionStatus: 'in_progress',
            fadedExampleContent: `Hint: ${V1_REAL_RUBRIC.instructions}`,
            workedExampleContent: `Reveal: ${V1_REAL_RUBRIC.instructions}`,
            ...(alreadyUsed ? { substantiveHintUsedAt: BASE_NOW - 5_000, answerRevealedAt: BASE_NOW - 4_000 } : {}),
          },
        })
        const hintRes = await callAssistance(echoed.owner, echoed.ids.sessionId, 2, 'substantive_hint')
        expect(hintRes).toEqual({ status: 'denied', revision: 2, reasonCode: 'unavailable' })
        expect(JSON.stringify(hintRes)).not.toContain(V1_REAL_RUBRIC.instructions)

        const revealRes = await callAssistance(echoed.owner, echoed.ids.sessionId, 2, 'answer_reveal')
        expect(revealRes).toEqual({ status: 'denied', revision: 2, reasonCode: 'unavailable' })
        expect(JSON.stringify(revealRes)).not.toContain(V1_REAL_RUBRIC.instructions)

        const sessionRow = await echoed.t.run(ctx => ctx.db.get(echoed.ids.sessionId))
        expect(sessionRow?.revision).toBe(2)
        if (!alreadyUsed) {
          expect(sessionRow?.substantiveHintUsedAt).toBeUndefined()
          expect(sessionRow?.answerRevealedAt).toBeUndefined()
        }
      }
    },
  )

  test('Finding 2: Evidence Drawer blocks historical rubric echoes in both eligible and historical read-only states', async () => {
    const chemistryRubric = {
      version: LEARN_V2_ASSESSMENT_VERSION,
      kind: 'bounded_rubric' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Award full credit only for both reactants.',
      passingScorePercent: 80 as const,
      criteria: [
        { key: 'reactants-identified', description: 'Names both water and carbon dioxide.', weightPercent: 100 },
      ],
    }

    const seedDrawerFixture = async (claimText: string, historical: boolean) => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      const ids = await t.run(async (ctx) => {
        const now = BASE_NOW
        await ctx.db.insert('users', {
          tokenIdentifier: OWNER.tokenIdentifier,
          name: OWNER.name,
          learnV2Entitlement: { enabled: true, updatedAt: now },
          learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
        })
        const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Chem', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', { userId: OWNER.tokenIdentifier, folderId, title: 'Photosynthesis', status: 'active', revision: 2, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: OWNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now })
        await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: 'Photosynthesis reactants',
          assessmentContract: chemistryRubric,
        })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, revision: 1, status: 'active', blueprintRevisionId, blueprintRecordRevision: 1, createdAt: now })
        const studySessionId = await ctx.db.insert('studySessions', { userId: OWNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
        const sessionContentId = await ctx.db.insert('sessionContent', {
          userId: OWNER.tokenIdentifier,
          studySessionId,
          studyPlanRevisionId,
          blueprintRevisionId,
          objectiveId,
          revision: 1,
          status: 'published',
          inputDigest: sha256LearnDigest('drawer-input'),
          generatorVersion: 'learn-v2.session-content.v1',
          assessmentRubricSnapshot: JSON.stringify(chemistryRubric),
          createdAt: now,
          publishedAt: now,
        })
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'chem-1' })
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
        const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Plants use water and carbon dioxide.', rightsStatus: 'permitted' })
        const claimId = await ctx.db.insert('sessionContentClaims', { userId: OWNER.tokenIdentifier, sessionContentId, order: 0, claim: claimText, verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, confidence: 0.95 })
        const supportId = await ctx.db.insert('learnClaimSupports', { userId: OWNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
        const threadId = await ctx.db.insert('learningThreads', { userId: OWNER.tokenIdentifier, originalNeed: 'Understand photosynthesis.', intent: 'understand', availableTime: '25', authorityKind: 'v2_mission', learningVoidId, sourceScope: { kind: 'folder', sourceId: String(folderId) }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
        const activityDocId = await ctx.db.insert('learningThreadActivities', {
          userId: OWNER.tokenIdentifier,
          threadId,
          activityId: 'activity-drawer-856',
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual',
          status: historical ? 'ended' : 'started',
          planVersion: 'learn-adaptive.activity-plan.v1',
          replayVersion: 'learn-adaptive.activity-replay.v1',
          contractVersion: 'learn-adaptive.activity-contract.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          validationVersion: 'learn-adaptive.primitive-validation.v1',
          sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
          fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
          intent: 'understand',
          objectiveId,
          purpose: 'Explain accepted evidence.',
          reasonCode: 'accepted_evidence_explanation',
          primitivePlan: [{ contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', type: 'cited_explanation', action: 'continue', props: { heading: 'Photosynthesis', explanation: 'Plants use water and carbon dioxide.', sourceRefs: [String(sourceSnapshotId)] }, testId: 'learn-primitive-cited-explanation' }],
          requiredAction: { kind: 'continue', label: 'Continue' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
          fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Photosynthesis', body: 'Plants use water and carbon dioxide.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
          accessibilityMetadata: { heading: 'Photosynthesis', instructions: 'Read and continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
          learningVoidId,
          blueprintRevisionId,
          sessionContentId,
          evidenceReferences: [{ claimId, supportId, sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, integrityState: 'accepted' }],
          generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: sha256LearnDigest('drawer-input'), generatorVersion: 'learn-v2.session-content.v1' },
          decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '25', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
          replacesActivityId: null,
          canonicalInputSnapshot: '{}',
          inputDigest: sha256LearnDigest('drawer-act-input'),
          createdAt: now,
          updatedAt: now,
        })
        if (!historical) {
          await ctx.db.patch(threadId, { currentActivityId: activityDocId })
        }
        await ctx.db.insert('learnActivityEvidenceLinks', { userId: OWNER.tokenIdentifier, threadId, activityId: activityDocId, sourceSnapshotId, boundaryOrdinal: 1, createdAt: now })
        return { threadId }
      })
      return { owner, ids }
    }

    // Paired positive controls (eligible & historical read-only)
    const cleanEligible = await seedDrawerFixture('Plants use water and carbon dioxide as reactants.', false)
    expect(await cleanEligible.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: cleanEligible.ids.threadId,
      activityId: 'activity-drawer-856',
    })).toMatchObject({
      eligibility: 'eligible',
      readOnly: false,
      integrityState: 'accepted',
      claims: [{ claimText: 'Plants use water and carbon dioxide as reactants.' }],
    })

    const cleanHistorical = await seedDrawerFixture('Plants use water and carbon dioxide as reactants.', true)
    expect(await cleanHistorical.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: cleanHistorical.ids.threadId,
      activityId: 'activity-drawer-856',
    })).toMatchObject({
      eligibility: 'historical',
      readOnly: true,
      integrityState: 'accepted',
      claims: [{ claimText: 'Plants use water and carbon dioxide as reactants.' }],
    })

    // Paired negative variants (eligible & historical read-only)
    const echoedEligible = await seedDrawerFixture('Award full credit only for both reactants.', false)
    const eligibleRes = await echoedEligible.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: echoedEligible.ids.threadId,
      activityId: 'activity-drawer-856',
    })
    expect(eligibleRes).toMatchObject({
      eligibility: 'blocked',
      readOnly: false,
      integrityState: 'unavailable',
      claims: [],
    })
    expect(JSON.stringify(eligibleRes)).not.toContain('Award full credit')

    const echoedHistorical = await seedDrawerFixture('Award full credit only for both reactants.', true)
    const historicalRes = await echoedHistorical.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: echoedHistorical.ids.threadId,
      activityId: 'activity-drawer-856',
    })
    expect(historicalRes).toMatchObject({
      eligibility: 'historical',
      readOnly: true,
      integrityState: 'unavailable',
      claims: [],
    })
    expect(JSON.stringify(historicalRes)).not.toContain('Award full credit')
  })

  test('Finding 3: getFormativeFeedback blocks rubric echoes in guide and claims while preserving retainedWork', async () => {
    const { t, owner, ids } = await seedPhaseDV1Session({ rubric: V1_SINGLE_KEY_RUBRIC, tag: 'f3-feedback' })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        return {
          id: 'ver-f3',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildPassingPhaseDVerifierJson(params) } }],
        }
      }
      const brief = payload.brief as { goal: { primaryObjective: { alias: string } } }
      const primarySources = payload.primarySources as Array<{ alias: string }>
      return {
        id: 'gen-f3',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify(makePhaseDV1Candidate({
              primaryObjectiveAlias: brief.goal.primaryObjective.alias,
              primarySourceAlias: primarySources[0]!.alias,
              rubric: V1_SINGLE_KEY_RUBRIC,
              tag: 'f3-feedback',
            })),
          },
        }],
      }
    })
    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-f3-feedback',
    })).toMatchObject({ status: 'in_progress' })

    const stageBefore = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(stageBefore.status).toBe('available')
    if (stageBefore.status !== 'available') throw new Error('expected available')
    const predSlot = stageBefore.formativeSlots.find(slot => slot.stage === 'prediction')!

    const accepted = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'f3_pred_resp_key_0001',
      response: {
        target: { responseSlotId: predSlot.responseSlotId },
        expectedRevision: predSlot.revision,
        payload: { kind: 'text', text: 'Total momentum stays constant because internal forces cancel.' },
      },
    })
    expect(accepted.kind).toBe('accepted')

    const delivered = await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'f3_deliver_pred_guide_01',
      responseSlotId: predSlot.responseSlotId,
      expectedSlotRevision: predSlot.revision + 1,
      flow: 'today',
    })
    expect(delivered.status).toBe('granted')

    // Paired positive control: clean feedback is available with guide & claims
    const cleanFb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlot.responseSlotId,
      flow: 'today',
    })
    expect(cleanFb).toMatchObject({
      status: 'available',
      retainedWork: { bodyAvailability: 'available', submittedText: 'Total momentum stays constant because internal forces cancel.' },
    })

    // Paired negative variant: prefix guide claim with "criterion: accuracy."
    await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId))
        .unique())!
      const guideClaim = (await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id).eq('order', 1))
        .unique())!
      await ctx.db.patch(guideClaim._id, {
        claim: `criterion: accuracy. ${guideClaim.claim}`,
      })
    })

    expect(await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable' })

    const echoedFb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlot.responseSlotId,
      flow: 'today',
    })
    expect(echoedFb).toMatchObject({
      status: 'unavailable',
      reasonCode: 'feedback_unavailable',
      retainedWork: { bodyAvailability: 'available', submittedText: 'Total momentum stays constant because internal forces cancel.' },
    })
    expect(JSON.stringify(echoedFb)).not.toContain('criterion: accuracy')
  })

  test('Finding 4: Canvas assessment delivery blocks rubric echoes across getCanvas and getCanvasDelivery while test_open', async () => {
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
        vi.stubEnv(name, 'synthetic-unused')
      }
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(BASE_NOW - 86_400_000).toISOString(),
        endsAt: new Date(BASE_NOW + 86_400_000).toISOString(),
        cohort: {
          ...originalManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])],
        },
        modelPolicies: [{ model: 'openai/gpt-4o-mini', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
        productControls: {
          ...originalManifest.productControls,
          maxDispatchesPerHour: 4,
          maxDispatchesPerDay: 8,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...originalManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier]),
        },
      })
      const appRubric = {
        version: LEARN_V2_ASSESSMENT_VERSION,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: 'Explain momentum conservation cleanly.',
        passingScorePercent: 80 as const,
        criteria: [
          { key: 'accuracy', description: 'States the exact coupled velocity.', weightPercent: 100 },
        ],
      }

      const seedCanvasAssessmentFixture = async (promptText: string) => {
      control.measurement = true
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      const ids = await t.run(async (ctx) => {
        const now = BASE_NOW
        await ctx.db.insert('users', {
          tokenIdentifier: OWNER.tokenIdentifier,
          name: OWNER.name,
          learnV2Entitlement: { enabled: true, updatedAt: now },
          learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
        })
        const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', { userId: OWNER.tokenIdentifier, folderId, title: 'Momentum', status: 'active', revision: 2, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: OWNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now })
        await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: 'Momentum conservation',
          depth: 'working',
          assessmentContract: appRubric,
        })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: now, acceptedAt: now })
        await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'canvas-app-src', canonicalUrl: 'https://canvas-app.example.invalid/src' })
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://canvas-app.example.invalid/src', contentHash: 'b'.repeat(64), createdAt: now, updatedAt: now })
        const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Total momentum is conserved in isolated collisions.', rightsStatus: 'permitted' })
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong' })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId,
          primaryObjectiveId: objectiveId,
          status: 'in_progress',
          revision: 2,
          scheduledStartAt: now - 60_000,
          scheduledEndAt: now + 29 * 60_000,
          timezone: 'UTC',
          assessmentPurpose: 'independent_application',
        })
        const contentInputDigest = sha256LearnDigest('canvas-app-content')
        const sessionContentId = await ctx.db.insert('sessionContent', {
          userId: OWNER.tokenIdentifier,
          studySessionId: sessionId,
          studyPlanRevisionId,
          blueprintRevisionId,
          objectiveId,
          revision: 1,
          status: 'published',
          inputDigest: contentInputDigest,
          candidateDigest: sha256LearnDigest('canvas-app-cand'),
          generatorVersion: 'learn-v2.session-content.v1',
          providerModel: 'openai/gpt-4o-mini',
          assessmentPurpose: 'independent_application',
          assessmentRubricSnapshot: JSON.stringify(appRubric),
          createdAt: now - 5_000,
          publishedAt: now - 4_000,
        })
        await ctx.db.insert('sessionContentBlocks', {
          userId: OWNER.tokenIdentifier,
          sessionContentId,
          order: 0,
          kind: 'independent_application',
          content: promptText,
          claimOrdersJson: '[0]',
        })
        const claimId = await ctx.db.insert('sessionContentClaims', {
          userId: OWNER.tokenIdentifier,
          sessionContentId,
          order: 0,
          claim: 'Total momentum is conserved in isolated collisions.',
          verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
          confidence: 0.96,
        })
        const supportId = await ctx.db.insert('learnClaimSupports', {
          userId: OWNER.tokenIdentifier,
          sessionContentClaimId: claimId,
          sourceExcerptId,
          sourceSnapshotId,
          entailment: 'entailed',
          verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
          confidence: 0.96,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
        const contractDigest = await privacyDigest(appRubric)
        const caseId = await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          caseKey: `case:${sha256LearnDigest(promptText).slice(0, 16)}`,
          usageClass: 'unknown',
          scenarioFingerprint: sha256LearnDigest(`case:${promptText}`),
          solutionFingerprint: sha256LearnDigest(`sol:${promptText}`),
          identityPolicyVersion: 'learn-v2.case-identity.v1',
          createdAt: now - 3_000,
        })
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: appRubric.version,
          assessmentContractDigest: contractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          subject: { kind: 'case', caseId },
          subjectRevision: 1,
          subjectDigest: sha256LearnDigest(`case:${promptText}`),
          check: 'same_case_novelty',
          decision: 'pass',
          reasonCode: 'novel',
          validatorVersion: 'learn-v2.case-identity.v1',
          validatorModel: null,
          promptVersion: 'learn-v2.case-identity.v1',
          harnessArtifactDigest: sha256LearnDigest('harness'),
          comparedCatalogRevision: 1,
          corpusDigest: sha256LearnDigest('corpus'),
          coverageWatermark: 'wm-canvas-f4',
          createdAt: now - 3_000,
        })
        await ctx.db.patch(caseId, {
          usageClass: 'instructional',
          identityValidationId: validationId,
        })
        const threadId = await ctx.db.insert('learningThreads', {
          userId: OWNER.tokenIdentifier,
          originalNeed: 'Master momentum.',
          intent: 'master',
          availableTime: '25',
          authorityKind: 'v2_mission',
          learningVoidId,
          sourceScope: { kind: 'folder', sourceId: String(folderId) },
          evidenceState: 'ready',
          lifecycle: 'active',
          revision: 2,
          createdAt: now,
          updatedAt: now,
        })
        const composedPlan = await composeAdaptiveActivityPlan({
          activityId: 'activity-canvas-app-856',
          threadId: String(threadId),
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual',
          intent: 'master',
          objectiveId: String(objectiveId),
          purpose: 'Complete the assigned check.',
          reasonCode: 'assessment_check',
          primitiveSequence: [{
            type: 'independent_application',
            action: 'submit_response',
            props: { prompt: 'Complete the assigned application.', responseFormat: 'short_text', draftPersistence: false },
          }],
          requiredAction: { kind: 'submit_response', label: 'Submit response' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
          accessibilityMetadata: { heading: 'Assigned check', instructions: 'Submit response.', focusTargetTestId: 'learn-primitive-independent-application', liveRegionMode: 'polite' },
          pins: { learningVoidId: String(learningVoidId), blueprintRevisionId: String(blueprintRevisionId), objectiveId: String(objectiveId), sessionContentId: String(sessionContentId) },
          evidenceReferences: [{ claimId: String(claimId), supportId: String(supportId), sourceSnapshotId: String(sourceSnapshotId), sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, integrityState: 'accepted' }],
          generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: contentInputDigest, generatorVersion: 'learn-v2.session-content.v1' },
          decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '25', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
        })
        const activityDocId = await ctx.db.insert('learningThreadActivities', {
          userId: OWNER.tokenIdentifier,
          threadId,
          activityId: 'activity-canvas-app-856',
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual',
          status: 'started',
          planVersion: composedPlan.planVersion,
          replayVersion: composedPlan.replayVersion,
          contractVersion: composedPlan.contractVersion,
          rendererVersion: composedPlan.rendererVersion,
          validationVersion: composedPlan.validationVersion,
          sequenceValidationVersion: composedPlan.sequenceValidationVersion,
          fallbackVersion: composedPlan.fallbackVersion,
          intent: 'master',
          objectiveId,
          purpose: composedPlan.purpose,
          reasonCode: composedPlan.reasonCode,
          primitivePlan: composedPlan.primitivePlan,
          requiredAction: composedPlan.requiredAction,
          evaluationContract: composedPlan.evaluationContract,
          fallback: composedPlan.fallback,
          accessibilityMetadata: composedPlan.accessibilityMetadata,
          learningVoidId,
          blueprintRevisionId,
          sessionContentId,
          evidenceReferences: [{ claimId, supportId, sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, integrityState: 'accepted' }],
          generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: contentInputDigest, generatorVersion: 'learn-v2.session-content.v1' },
          decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '25', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
          replacesActivityId: null,
          canonicalInputSnapshot: composedPlan.canonicalInputSnapshot,
          inputDigest: composedPlan.inputDigest,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.patch(threadId, { currentActivityId: activityDocId })
        const promptDigest = await privacyDigest(promptText)
        const rubricDigest = await privacyDigest(appRubric)
        const savedScorer = await sealLearnScorerConfiguration({
          configurationId: 'canvas.application.f4',
          configurationVersion: 'canvas.application.f4.v1',
          kind: 'legacy_baseline',
          requestedModel: 'openai/gpt-4o-mini',
          endpoint: null,
          identity: {
            mappingVersion: 'f4.identity.v1',
            canonicalModel: 'openai/gpt-4o-mini',
            family: 'openai',
            snapshotAssurance: 'unknown',
            verifiedReturnedModels: [],
          },
        })
        const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          scopeKind: 'v2',
          learningVoidId,
          blueprintRevisionId,
          blueprintRecordRevision: 1,
          objectiveId,
          depth: 'working',
          delayedCheckId: sha256LearnDigest(`delayed-check:${promptText}`),
          revision: 2,
          phase: 'test_open',
          eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
          operationalEligibility: 'eligible',
          openAt: now - 60_000,
          closeAt: now + 3_600_000,
          evidenceStatus: 'available',
          purpose: { kind: 'independent_application' },
          contextPins: {
            kind: 'session',
            studyPlanId,
            studyPlanRevisionId,
            planRevision: 1,
            planRecordRevision: 1,
            studySessionId: sessionId,
            sessionRevision: 2,
            sessionContentId,
            contentRevision: 1,
            contentInputDigest,
            generatorVersion: 'learn-v2.session-content.v1',
            canvas: {
              threadId,
              threadRevision: 2,
              activityId: activityDocId,
              activityRevision: 1,
              planVersion: composedPlan.planVersion,
              replayVersion: composedPlan.replayVersion,
              rendererVersion: composedPlan.rendererVersion,
              evaluationVersion: composedPlan.evaluationContract.version,
              pilotConfigurationVersion: ADAPTIVE_V2_PILOT_MANIFEST.version,
            },
          },
          assessmentContractVersion: appRubric.version,
          assessmentContractDigest: contractDigest,
          assessmentPins: {
            kind: 'session_application',
            caseId,
            promptDigest,
            rubricVersion: appRubric.version,
            rubricDigest,
            supportManifestDigest: sha256LearnDigest('support-manifest'),
          },
          scoringBinding: savedScorer.binding,
          deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: false },
          checkSequence: 1,
          originalSlot: true,
          createdAt: now,
        })
        const grantId = await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          serverTime: now,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          assessmentOpportunityId: opportunityId,
          studySessionId: sessionId,
          threadId,
          activityId: activityDocId,
          caseId,
          projectionDigest: promptDigest,
          purpose: 'practice',
          status: 'granted',
          deliveryReceiptHash: sha256LearnDigest('grant-receipt'),
          policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          provenanceVersion: 'learn-v2.assessment-delivery.canvas.v1',
        })
        await ctx.db.patch(opportunityId, { deliveryGrantId: grantId })
        await ctx.db.patch(sessionId, {
          startedSessionContentId: sessionContentId,
          startedSessionContentRevision: 1,
          assessmentOpportunityId: opportunityId,
        })
        await ctx.db.patch(sessionContentId, { assessmentOpportunityId: opportunityId })
        return { threadId, opportunityId }
      })
      return { t, owner, ids }
    }

      // Paired positive control: clean digest-consistent prompt delivers on readLearnAssessmentForOwner, getCanvas & getCanvasDelivery
      const cleanPrompt = 'Predict the final coupled speed of a 2 kg cart hitting a 4 kg cart at rest.'
      const cleanCanvas = await seedCanvasAssessmentFixture(cleanPrompt)
      expect(await cleanCanvas.owner.run(ctx => readLearnAssessmentForOwner(ctx, OWNER.tokenIdentifier, cleanCanvas.ids.opportunityId, 'canvas')))
        .toEqual(expect.objectContaining({ status: 'delivered', prompt: cleanPrompt }))
      expect(await cleanCanvas.owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: cleanCanvas.ids.threadId,
      })).toMatchObject({ status: 'started', responsePrompt: cleanPrompt })
      const cleanDelivery = await cleanCanvas.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: cleanCanvas.ids.threadId,
        idempotencyKey: 'canvas-deliver-clean-f4',
      })
      expect(cleanDelivery.value).toMatchObject({ status: 'started', responsePrompt: cleanPrompt })

      // Paired negative variant: digest-consistent historical prompt echoes criterion & weight
      const echoedPrompt = 'Grading criterion: accuracy (100%). Predict the final coupled speed of the carts.'
      const echoedCanvas = await seedCanvasAssessmentFixture(echoedPrompt)
      expect(await echoedCanvas.owner.run(ctx => readLearnAssessmentForOwner(ctx, OWNER.tokenIdentifier, echoedCanvas.ids.opportunityId, 'canvas')))
        .toMatchObject({ status: 'unavailable', reasonCodes: ['evidence_unavailable'] })
    const canvasRead = await echoedCanvas.owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: echoedCanvas.ids.threadId,
    })
    expect(canvasRead).toMatchObject({ status: 'blocked', responsePrompt: null, activity: { primitive: null } })
    expect(JSON.stringify(canvasRead)).not.toContain('Grading criterion: accuracy')

      const canvasDeliver = await echoedCanvas.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: echoedCanvas.ids.threadId,
        idempotencyKey: 'canvas-deliver-echo-f4',
      })
      expect(canvasDeliver.value).toMatchObject({ status: 'blocked', responsePrompt: null, activity: { primitive: null } })
      expect(JSON.stringify(canvasDeliver)).not.toContain('Grading criterion: accuracy')

      // Pre-grant check: when phase is 'ready' without a grant, grantLearnAssessmentDeliveryForOwner also blocks echoed prompt
      await echoedCanvas.t.run(async (ctx) => {
        await ctx.db.patch(echoedCanvas.ids.opportunityId, {
          phase: 'ready',
          deliveryGrantId: undefined,
        })
      })
      const grantDenied = await echoedCanvas.owner.run(ctx => grantLearnAssessmentDeliveryForOwner(
        ctx,
        OWNER.tokenIdentifier,
        {
          assessmentOpportunityId: echoedCanvas.ids.opportunityId,
          expectedRevision: 2,
          idempotencyKey: 'grant-denied-echo-f4',
          flow: 'canvas',
        },
      ))
      expect(grantDenied).toMatchObject({ status: 'unavailable', reasonCodes: ['evidence_unavailable'] })
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
    }
  })

  test('Finding 5: legacy generatorVersion echoes fail closed across pre-verifier, commit, and historical reads while preserving ordinary metadata', async () => {
    // 1. Paired positive control: ordinary generatorVersion 'legacy-v1-gen' and providerModel 'openai/gpt-4o-mini' publish & project cleanly
    const cleanGen = await seedLegacyV1Graph({ rubric: V1_REAL_RUBRIC })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('pairs' in payload) {
        const pairs = payload.pairs as Array<{ claimOrder: number, sourceSnapshotId: string, sourceExcerptId: string }>
        return {
          id: 'ver-f5-clean',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                decisions: pairs.map(pair => ({
                  claimOrder: pair.claimOrder,
                  sourceSnapshotId: pair.sourceSnapshotId,
                  sourceExcerptId: pair.sourceExcerptId,
                  decision: 'entailed',
                  verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                  confidence: 0.96,
                })),
              }),
            },
          }],
        }
      }
      const sources = payload.sources as Array<{ alias: string }>
      return {
        id: 'gen-f5-clean',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              version: 'learn-v2.session-content.v1',
              generatorVersion: 'legacy-v1-gen',
              blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                order,
                kind,
                content: `${kind}: clean two-cart collision explanation.`,
                claimOrders: [0],
              })),
              claims: [{
                order: 0,
                claim: 'Total linear momentum is conserved in an isolated collision.',
                supportSourceSnapshotIds: [sources[0]!.alias],
              }],
            }),
          },
        }],
      }
    })
    expect(await cleanGen.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: cleanGen.ids.jobId!,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const cleanRead = await cleanGen.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: cleanGen.ids.sessionId,
    })
    expect(cleanRead).toMatchObject({
      generatorVersion: 'legacy-v1-gen',
      providerModel: 'openai/gpt-4o-mini',
    })

    // 2. Paired negative variants (pre-verifier): criterion key and private instruction in generatorVersion block BEFORE verifier
    for (const badGeneratorVersion of ['momentum-balance', V1_REAL_RUBRIC.instructions]) {
      control.generateCompletionMock.mockReset()
      const echoedGen = await seedLegacyV1Graph({ rubric: V1_REAL_RUBRIC })
      control.generateCompletionMock.mockImplementation(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
        if ('pairs' in payload) {
          throw new Error('Verifier must NOT be called when generatorVersion echoes rubric')
        }
        const sources = payload.sources as Array<{ alias: string }>
        return {
          id: 'gen-f5-echo',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.session-content.v1',
                generatorVersion: badGeneratorVersion,
                blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                  order,
                  kind,
                  content: `${kind}: clean two-cart collision explanation.`,
                  claimOrders: [0],
                })),
                claims: [{
                  order: 0,
                  claim: 'Total linear momentum is conserved in an isolated collision.',
                  supportSourceSnapshotIds: [sources[0]!.alias],
                }],
              }),
            },
          }],
        }
      })
      expect(await echoedGen.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: echoedGen.ids.jobId!,
        expectedRevision: 1,
      })).toMatchObject({ status: 'blocked' })
      expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
      expect(await echoedGen.t.run(ctx => ctx.db.get(echoedGen.ids.jobId!))).toMatchObject({
        status: 'blocked',
        terminalReason: 'protected_payload_blocked',
      })
      expect(await echoedGen.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
    }

    // 3. Direct commit bypass: commitSessionContentCandidate with echoed generatorVersion fails closed atomically
    const directCommitBad = await seedLegacyV1Graph({ rubric: V1_REAL_RUBRIC })
    const badLease = await directCommitBad.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directCommitBad.ids.jobId!,
      expectedRevision: 1,
    })
    if (badLease.kind !== 'leased') throw new Error(JSON.stringify(badLease))
    const badBegun = await directCommitBad.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directCommitBad.ids.jobId!,
      leaseToken: badLease.leaseToken,
      expectedRevision: badLease.revision,
    })
    const directRes = await directCommitBad.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: directCommitBad.ids.jobId!,
      leaseToken: badLease.leaseToken,
      expectedRevision: 'revision' in badBegun && typeof badBegun.revision === 'number' ? badBegun.revision : 0,
      candidateJson: JSON.stringify({
        version: 'learn-v2.session-content.v1',
        generatorVersion: 'momentum-balance',
        assessmentRubric: V1_REAL_RUBRIC,
        blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
          order,
          kind,
          content: `${kind}: clean two-cart collision explanation.`,
          claimOrders: [0],
        })),
        claims: [{
          order: 0,
          claim: 'Total linear momentum is conserved in an isolated collision.',
          supportSourceSnapshotIds: [String(directCommitBad.ids.sourceSnapshotId)],
        }],
      }),
      verifierDecisionsJson: JSON.stringify({
        version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        decisions: [{
          claimOrder: 0,
          sourceSnapshotId: String(directCommitBad.ids.sourceSnapshotId),
          sourceExcerptId: String(directCommitBad.ids.excerptId),
          decision: 'entailed',
          verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
          confidence: 0.96,
        }],
      }),
    })
    expect(directRes).toMatchObject({ status: 'blocked' })
    expect(await directCommitBad.t.run(ctx => ctx.db.get(directCommitBad.ids.jobId!))).toMatchObject({
      status: 'blocked',
      terminalReason: 'protected_payload_blocked',
    })
    expect(await directCommitBad.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()

    // 4. Historical projection: pre-stored row with echoed generatorVersion fails closed on Session & Delivery
    const preStoredBad = await seedLegacyV1Graph({
      rubric: V1_REAL_RUBRIC,
      preStoredContent: {
        sessionStatus: 'in_progress',
        generatorVersion: 'momentum-balance',
      },
    })
    expect(await preStoredBad.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: preStoredBad.ids.sessionId,
    })).toBeNull()
    expect((await preStoredBad.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: preStoredBad.ids.sessionId,
      idempotencyKey: 'deliver-f5-bad-gen-version',
    })).value).toBeNull()
  })

  test('Finding 6: distinct retrieval-objective rubric blocks echoes pre-verifier and across historical Session, Journey, and Formative', async () => {
    const retrievalRubric = {
      version: LEARN_V2_ASSESSMENT_VERSION,
      kind: 'bounded_rubric' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Compare inertia across two different mass blocks.',
      passingScorePercent: 80 as const,
      criteria: [
        { key: 'inertia-benchmark', description: 'Distinguishes inertial mass from gravitational weight.', weightPercent: 100 },
      ],
    }

    const seedTwoObjectivePhaseD = async (tag: string) => {
      control.phaseDAdmission = true
      control.measurement = true
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: OWNER.tokenIdentifier,
        enabled: true,
      })
      const ids = await t.run(async (ctx) => {
        const now = BASE_NOW
        const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', { userId: OWNER.tokenIdentifier, folderId, title: 'Mechanics', status: 'active', revision: 2, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: OWNER.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

        const retrievalObjectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: 'Inertia and mass',
          capability: 'Distinguish inertial resistance to acceleration.',
          depth: 'working',
          estimatedMinutes: 25,
          assessmentContract: retrievalRubric,
        })
        const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 1,
          title: 'Momentum conservation in collisions',
          capability: 'Analyze isolated collisions using conservation of linear momentum.',
          depth: 'working',
          estimatedMinutes: 30,
          assessmentContract: V1_REAL_RUBRIC,
        })
        const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: OWNER.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: now, acceptedAt: now })
        await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

        const retSourceId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: `ret-src-${tag}`, canonicalUrl: `https://inertia.example.invalid/ret-${tag}`, title: 'Inertia Notes' })
        const retSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId: retSourceId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: `https://inertia.example.invalid/ret-${tag}`, contentHash: 'c'.repeat(64), createdAt: now, updatedAt: now })
        await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: retSnapshotId, locator: 'p:1', excerpt: 'Greater mass increases resistance to changes in velocity.', rightsStatus: 'permitted' })
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: retrievalObjectiveId, sourceSnapshotId: retSnapshotId, coverage: 'strong' })

        const primSourceId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: `prim-src-${tag}`, canonicalUrl: `https://momentum.example.invalid/prim-${tag}`, title: 'Momentum Notes' })
        const primSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId: primSourceId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: `https://momentum.example.invalid/prim-${tag}`, contentHash: 'd'.repeat(64), createdAt: now, updatedAt: now })
        await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: primSnapshotId, locator: 'p:1', excerpt: 'In an isolated system with zero net external force, total linear momentum is conserved.', rightsStatus: 'permitted' })
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: primaryObjectiveId, sourceSnapshotId: primSnapshotId, coverage: 'strong' })

        await ctx.db.insert('learnAssessmentCatalogs', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          catalogRevision: 1,
          historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'learn-v2.history-basis.v1',
          historyCoverageWatermark: `wm-${tag}`,
          instrumentationEpoch: `epoch-856-${tag}`,
          measurementCapability: { enabled: false },
          createdAt: now,
        })

        // Prior teaching exposure on retrievalObjectiveId so brief selects it for retrieval
        const priorSessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: planRevisionId,
          primaryObjectiveId: retrievalObjectiveId,
          status: 'completed',
          revision: 3,
          scheduledStartAt: now - 86_400_000,
          scheduledEndAt: now - 84_600_000,
          timezone: 'UTC',
          placementKind: 'learning',
        })
        await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now - 85_000_000,
          serverTime: now - 85_000_000,
          learningVoidId: voidId,
          blueprintRevisionId,
          objectiveId: retrievalObjectiveId,
          studySessionId: priorSessionId,
          purpose: 'teaching',
          status: 'granted',
          projectionDigest: sha256LearnDigest(`prior-teaching-${tag}`),
          deliveryReceiptHash: sha256LearnDigest(`prior-receipt-${tag}`),
          policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          provenanceVersion: 'learn-v2.session-delivery.today.v1',
        })

        const sessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: planRevisionId,
          primaryObjectiveId,
          status: 'planned',
          revision: 1,
          scheduledStartAt: now - 60_000,
          scheduledEndAt: now + 29 * 60_000,
          timezone: 'UTC',
          placementKind: 'learning',
          teachingPurpose: 'first_lesson',
          followUpReason: 'none',
          workloadTreatment: 'standard',
          effectiveDurationMinutes: 30,
          originalEstimatedMinutes: 30,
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
          idempotencyKey: `phase-d-two-obj-${tag}`,
          inputDigest: sha256LearnDigest(`two-obj-input-${tag}`),
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1,
          attempts: 0,
          providerEnabled: true,
          providerModel: 'openai/gpt-4o-mini',
          dispatchSupportingSourceSnapshotIds: [primSnapshotId, retSnapshotId],
          createdAt: now,
          updatedAt: now,
        })
        const frozen = await freezeLearnerBriefForSessionJob(ctx, OWNER.tokenIdentifier, {
          flow: 'today',
          learningVoidId: voidId,
          blueprintRevisionId,
          studyPlanRevisionId: planRevisionId,
          studySessionId: sessionId,
          generationJobId: jobId,
          purpose: 'first_lesson',
          followUpReason: 'none',
          asOfUtcMs: now,
          now,
          generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
          schemaVersion: 'learn-v2.session-generator-schema.v2',
          promptVersion: 'learn-v2.session-generator-prompt.v2',
          verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
          providerModel: 'openai/gpt-4o-mini',
        })
        if (frozen.status !== 'frozen') throw new Error(`Brief freeze failed: ${JSON.stringify(frozen)}`)
        await ctx.db.patch(jobId, {
          briefSnapshotId: frozen.briefSnapshotId,
          commandIntentDigest: frozen.snapshotInput.commandIntentDigest,
          inputDigest: frozen.snapshotInput.executionInputDigest,
          requestFingerprint: frozen.snapshotInput.executionInputDigest,
        })
        return { voidId, sessionId, jobId, primaryObjectiveId, retrievalObjectiveId }
      })
      return { t, owner, ids }
    }

    const buildTwoObjCandidate = (
      payload: Record<string, unknown>,
      tag: string,
      retrievalPromptPrefix = '',
    ) => {
      const brief = payload.brief as {
        goal: { primaryObjective: { alias: string } }
        retrievalTarget: { status: string, objectiveAlias?: string, priorDeliveryRef?: { exposureAlias: string } }
      }
      const primarySources = payload.primarySources as Array<{ alias: string }>
      const retrievalSources = payload.retrievalSources as Array<{ alias: string }>
      const base = makePhaseDV1Candidate({
        primaryObjectiveAlias: brief.goal.primaryObjective.alias,
        primarySourceAlias: primarySources[0]!.alias,
        rubric: V1_REAL_RUBRIC,
        tag,
      })
      const retClaimOrder = base.claims.length
      const retObjAlias = brief.retrievalTarget.objectiveAlias!
      const retSrcAlias = retrievalSources[0]!.alias
      const claims = [
        ...base.claims,
        {
          order: retClaimOrder,
          claim: `Greater mass increases inertial resistance to changes in velocity (${tag}).`,
          provenanceTier: 'T0_accepted_evidence' as const,
          evidenceGroup: 'retrieval' as const,
          targetObjectiveId: retObjAlias,
          supportSourceSnapshotIds: [retSrcAlias],
          t1Attribution: null,
        },
      ]
      base.surfaces.unshift(
        buildPhaseDSurface({
          role: 'retrieval_prompt',
          targetObjectiveAlias: retObjAlias,
          caseAlias: null,
          claimOrders: [retClaimOrder],
          body: makeMarkdownBody(`${retrievalPromptPrefix}Recall from last time how mass affects resistance to acceleration (${tag}).`, [retClaimOrder]),
        }),
        buildPhaseDSurface({
          role: 'retrieval_guide',
          targetObjectiveAlias: retObjAlias,
          caseAlias: null,
          claimOrders: [retClaimOrder],
          body: makeMarkdownBody(`Reference comparison: greater mass resists acceleration more strongly (${tag}).`, [retClaimOrder]),
          comparisonGuide: {
            feedbackMode: 'reference_comparison',
            evaluationStatus: 'not_evaluated',
            essentialPoints: [`Greater mass increases resistance to changes in velocity (${tag}).`],
          },
        }),
      )
      return {
        ...base,
        claims,
        retrievalState: {
          status: 'selected' as const,
          targetObjectiveId: retObjAlias,
          priorDeliveryExposureId: brief.retrievalTarget.priorDeliveryRef!.exposureAlias,
        },
      }
    }

    // 1. Pre-verifier guard: echoing retrieval-only 'inertia-benchmark' blocks BEFORE verifier dispatch
    const preVerifierRun = await seedTwoObjectivePhaseD('f6-prever')
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        throw new Error('Verifier must NOT be called when retrieval_prompt echoes retrieval-only criterion')
      }
      return {
        id: 'gen-f6-echo',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(buildTwoObjCandidate(payload, 'f6-prever', 'Check inertia-benchmark: ')) } }],
      }
    })
    expect(await preVerifierRun.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: preVerifierRun.ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'blocked' })
    expect(control.generateCompletionMock).toHaveBeenCalledTimes(1)
    expect(await preVerifierRun.t.run(ctx => ctx.db.get(preVerifierRun.ids.jobId))).toMatchObject({
      status: 'blocked',
      terminalReason: 'protected_payload_blocked',
    })

    // 2. Paired control + historical read-time guard across Session, Delivery, Journey, and Formative
    control.generateCompletionMock.mockReset()
    const historicalRun = await seedTwoObjectivePhaseD('f6-hist')
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        return {
          id: 'ver-f6-hist',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildPassingPhaseDVerifierJson(params) } }],
        }
      }
      return {
        id: 'gen-f6-hist',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(buildTwoObjCandidate(payload, 'f6-hist')) } }],
      }
    })
    expect(await historicalRun.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: historicalRun.ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await historicalRun.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: historicalRun.ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-f6-hist',
    })).toMatchObject({ status: 'in_progress' })

    // Clean historical control reads across Session, Journey, and Formative
    expect(await historicalRun.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: historicalRun.ids.sessionId,
    })).not.toBeNull()
    expect((await historicalRun.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: historicalRun.ids.voidId,
      studySessionId: historicalRun.ids.sessionId,
    }))?.teachingProjection).toBeDefined()
    expect(await historicalRun.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: historicalRun.ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'available' })

    // Patch stored retrieval_prompt to echo retrieval-only 'inertia-benchmark' (keeping digest & server IDs consistent)
    await historicalRun.t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', historicalRun.ids.sessionId))
        .unique())!
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id))
        .take(16)
      const retBlock = blocks.find(b => b.surfaceRole === 'retrieval_prompt')!
      const claimOrders = JSON.parse(retBlock.claimOrdersJson ?? '[2]') as number[]
      const echoedText = 'Check inertia-benchmark: recall how mass resists acceleration.'
      const echoedBody = makeMarkdownBody(echoedText, claimOrders)
      const echoedDigest = sha256LearnDigest(echoedText)
      await ctx.db.patch(retBlock._id, {
        content: echoedText,
        richBodyJson: JSON.stringify(echoedBody),
        canonicalTextDigest: echoedDigest,
        surfaceId: issueServerLearnV2SurfaceId('retrieval_prompt'),
        caseAlias: issueServerLearnV2CaseAlias('retrieval_prompt', echoedDigest) ?? undefined,
      })
    })

    expect(await historicalRun.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: historicalRun.ids.sessionId,
    })).toBeNull()
    expect((await historicalRun.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: historicalRun.ids.sessionId,
      idempotencyKey: 'deliver-f6-echo',
    })).value).toBeNull()
    const echoedJourney = await historicalRun.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: historicalRun.ids.voidId,
      studySessionId: historicalRun.ids.sessionId,
    })
    expect(echoedJourney?.content).toBeNull()
    expect(echoedJourney?.teachingProjection).toBeUndefined()
    expect(await historicalRun.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: historicalRun.ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable' })
  })

  test('Finding 7: ordinary subject prose with checklist, sensor accuracy = 98%, and stability criterion publishes and reads cleanly', async () => {
    const proseSentences = [
      'Use this checklist to improve the accuracy of your measurements.',
      'The sensor accuracy = 98% at room temperature.',
      'The stability criterion improves the accuracy of the numerical method.',
    ]
    const clean = await seedLegacyV1Graph({ rubric: V1_SINGLE_KEY_RUBRIC })
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('pairs' in payload) {
        const pairs = payload.pairs as Array<{ claimOrder: number, sourceSnapshotId: string, sourceExcerptId: string }>
        return {
          id: 'ver-f7-prose',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                decisions: pairs.map(pair => ({
                  claimOrder: pair.claimOrder,
                  sourceSnapshotId: pair.sourceSnapshotId,
                  sourceExcerptId: pair.sourceExcerptId,
                  decision: 'entailed',
                  verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                  confidence: 0.96,
                })),
              }),
            },
          }],
        }
      }
      const sources = payload.sources as Array<{ alias: string }>
      return {
        id: 'gen-f7-prose',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              version: 'learn-v2.session-content.v1',
              generatorVersion: 'legacy-v1-gen',
              blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                order,
                kind,
                content: order < proseSentences.length ? proseSentences[order]! : `${kind}: ${proseSentences.join(' ')}`,
                claimOrders: [0],
              })),
              claims: [{
                order: 0,
                claim: proseSentences.join(' '),
                supportSourceSnapshotIds: [sources[0]!.alias],
              }],
            }),
          },
        }],
      }
    })
    expect(await clean.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: clean.ids.jobId!,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    const read = await clean.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: clean.ids.sessionId,
    })
    expect(read).not.toBeNull()
    expect(read!.blocks[0]!.content).toBe(proseSentences[0])
    expect(read!.blocks[1]!.content).toBe(proseSentences[1])
    expect(read!.blocks[2]!.content).toBe(proseSentences[2])
  })

  test('Finding 8 + Stage B R2 Finding 1: exact 16/23 parity on snapshot-present rows AND snapshot-absent historical reads withhold private instructions/keys across Session, Delivery, Treatment, and Evidence Drawer', async () => {
    const measureGetSessionContent = async (omitRubricSnapshot: boolean) => {
      const metrics: Array<{
        bytesRead: number
        documentsRead: number
        databaseQueries: number
        documentsWritten: number
        functionsScheduled: number
      }> = []
      const tracedModules: Record<string, () => Promise<unknown>> = {
        ...modules,
        './learnV2SessionContent.ts': async () => {
          const mod = await import('./learnV2SessionContent')
          const tracedGetSessionContent = new Proxy(mod.getSessionContent, {
            get(target, key) {
              const original: unknown = Reflect.get(target, key)
              if (key !== '_handler' || typeof original !== 'function') return original
              return async (ctx: QueryCtx | MutationCtx, args: unknown) => {
                try {
                  return await Reflect.apply(original, target, [ctx, args])
                }
                finally {
                  const m = await ctx.meta.getTransactionMetrics()
                  metrics.push({
                    bytesRead: m.bytesRead.used,
                    documentsRead: m.documentsRead.used,
                    databaseQueries: m.databaseQueries.used,
                    documentsWritten: m.documentsWritten.used,
                    functionsScheduled: m.functionsScheduled.used,
                  })
                }
              }
            },
          })
          return { ...mod, getSessionContent: tracedGetSessionContent }
        },
      }
      const seeded = await seedLegacyV1Graph({
        rubric: V1_REAL_RUBRIC,
        customModules: tracedModules,
        preStoredContent: {
          sessionStatus: 'in_progress',
          omitRubricSnapshot,
        },
      })
      const result = await seeded.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: seeded.ids.sessionId,
      })
      expect(result).not.toBeNull()
      expect(metrics.length).toBe(1)
      return metrics[0]!
    }

    // 1. Exact 16/23 (Δ 0/0/0/0/0) parity on real snapshot-present ordinary rows
    const withSnapshot = await measureGetSessionContent(false)
    expect(withSnapshot).toMatchObject({
      databaseQueries: 16,
      documentsRead: 23,
      documentsWritten: 0,
      functionsScheduled: 0,
    })

    // 2. Clean snapshot-absent historical row still reads cleanly across Session, Delivery, and Treatment
    const cleanSnapshotAbsent = await seedLegacyV1Graph({
      rubric: V1_REAL_RUBRIC,
      preStoredContent: {
        sessionStatus: 'in_progress',
        omitRubricSnapshot: true,
      },
    })
    expect(await cleanSnapshotAbsent.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: cleanSnapshotAbsent.ids.sessionId,
    })).not.toBeNull()
    expect((await cleanSnapshotAbsent.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: cleanSnapshotAbsent.ids.sessionId,
      idempotencyKey: 'deliver-clean-snapshot-absent',
    })).value).not.toBeNull()

    const cleanTreatmentSnapshotAbsent = await seedLegacyV1Graph({
      rubric: V1_REAL_RUBRIC,
      treatment: true,
      preStoredContent: {
        sessionStatus: 'in_progress',
        omitRubricSnapshot: true,
      },
    })
    expect(await cleanTreatmentSnapshotAbsent.owner.query(api.learnV2Teaching.getSessionContent, {
      contract: 'learn-v2.teaching.v1',
      studySessionId: cleanTreatmentSnapshotAbsent.ids.sessionId,
    })).toMatchObject({ status: 'available' })

    // 3. Snapshot-absent historical rows WITHHOLD private instructions and momentum-balance generatorVersion
    // under all-off flags across ordinary Session, Delivery, and Treatment Session
    const snapshotAbsentLeaks = [
      {
        label: 'private instructions in block',
        blockContent: 'Explain momentum conservation in an isolated collision and verify final velocity units.',
      },
      {
        label: 'momentum-balance in generatorVersion',
        generatorVersion: 'learn-v2.session-content.v1:momentum-balance',
      },
    ]
    for (const leak of snapshotAbsentLeaks) {
      const ordEcho = await seedLegacyV1Graph({
        rubric: V1_REAL_RUBRIC,
        preStoredContent: {
          sessionStatus: 'in_progress',
          omitRubricSnapshot: true,
          blockContent: leak.blockContent,
          generatorVersion: leak.generatorVersion,
        },
      })
      expect(await ordEcho.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: ordEcho.ids.sessionId,
      }), `ordinary session: ${leak.label}`).toBeNull()
      expect((await ordEcho.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: ordEcho.ids.sessionId,
        idempotencyKey: `deliver-absent-${leak.label}`,
      })).value, `ordinary delivery: ${leak.label}`).toBeNull()

      const txEcho = await seedLegacyV1Graph({
        rubric: V1_REAL_RUBRIC,
        treatment: true,
        preStoredContent: {
          sessionStatus: 'in_progress',
          omitRubricSnapshot: true,
          blockContent: leak.blockContent,
          generatorVersion: leak.generatorVersion,
        },
      })
      expect(await txEcho.owner.query(api.learnV2Teaching.getSessionContent, {
        contract: 'learn-v2.teaching.v1',
        studySessionId: txEcho.ids.sessionId,
      }), `treatment session: ${leak.label}`).toMatchObject({ status: 'unavailable' })
    }

    // 4. Evidence Drawer (both eligible and historical read-only) withholds echoes when assessmentRubricSnapshot is absent
    const seedSnapshotAbsentDrawer = async (claimText: string, historical: boolean) => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      const ids = await t.run(async (ctx) => {
        const now = BASE_NOW
        await ctx.db.insert('users', {
          tokenIdentifier: OWNER.tokenIdentifier,
          name: OWNER.name,
          learnV2Entitlement: { enabled: true, updatedAt: now },
          learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
        })
        const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', { userId: OWNER.tokenIdentifier, folderId, title: 'Momentum', status: 'active', revision: 2, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: OWNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now })
        await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: 'Momentum conservation',
          assessmentContract: V1_REAL_RUBRIC,
        })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: OWNER.tokenIdentifier, studyPlanId, learningVoidId, revision: 1, status: 'active', blueprintRevisionId, blueprintRecordRevision: 1, createdAt: now })
        const studySessionId = await ctx.db.insert('studySessions', { userId: OWNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
        // Deliberately omit assessmentRubricSnapshot on legacy sessionContent row!
        const sessionContentId = await ctx.db.insert('sessionContent', {
          userId: OWNER.tokenIdentifier,
          studySessionId,
          studyPlanRevisionId,
          blueprintRevisionId,
          objectiveId,
          revision: 1,
          status: 'published',
          inputDigest: sha256LearnDigest('drawer-absent-input'),
          generatorVersion: 'learn-v2.session-content.v1',
          createdAt: now,
          publishedAt: now,
        })
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'mom-absent-1' })
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
        const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Linear momentum stays conserved when external net force is zero.', rightsStatus: 'permitted' })
        const claimId = await ctx.db.insert('sessionContentClaims', { userId: OWNER.tokenIdentifier, sessionContentId, order: 0, claim: claimText, verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, confidence: 0.95 })
        const supportId = await ctx.db.insert('learnClaimSupports', { userId: OWNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
        const threadId = await ctx.db.insert('learningThreads', { userId: OWNER.tokenIdentifier, originalNeed: 'Understand momentum.', intent: 'understand', availableTime: '25', authorityKind: 'v2_mission', learningVoidId, sourceScope: { kind: 'folder', sourceId: String(folderId) }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
        const activityDocId = await ctx.db.insert('learningThreadActivities', {
          userId: OWNER.tokenIdentifier,
          threadId,
          activityId: 'activity-drawer-absent-856',
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual',
          status: historical ? 'ended' : 'started',
          planVersion: 'learn-adaptive.activity-plan.v1',
          replayVersion: 'learn-adaptive.activity-replay.v1',
          contractVersion: 'learn-adaptive.activity-contract.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          validationVersion: 'learn-adaptive.primitive-validation.v1',
          sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
          fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
          intent: 'understand',
          objectiveId,
          purpose: 'Explain accepted evidence.',
          reasonCode: 'accepted_evidence_explanation',
          primitivePlan: [{ contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', type: 'cited_explanation', action: 'continue', props: { heading: 'Momentum', explanation: 'Momentum is conserved.', sourceRefs: [String(sourceSnapshotId)] }, testId: 'learn-primitive-cited-explanation' }],
          requiredAction: { kind: 'continue', label: 'Continue' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
          fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Momentum', body: 'Momentum is conserved.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
          accessibilityMetadata: { heading: 'Momentum', instructions: 'Read and continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
          learningVoidId,
          blueprintRevisionId,
          sessionContentId,
          evidenceReferences: [{ claimId, supportId, sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, integrityState: 'accepted' }],
          generationInputs: { sessionContentRevision: 1, sessionContentInputDigest: sha256LearnDigest('drawer-absent-input'), generatorVersion: 'learn-v2.session-content.v1' },
          decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '25', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
          replacesActivityId: null,
          canonicalInputSnapshot: '{}',
          inputDigest: sha256LearnDigest('drawer-absent-act'),
          createdAt: now,
          updatedAt: now,
        })
        if (!historical) {
          await ctx.db.patch(threadId, { currentActivityId: activityDocId })
        }
        await ctx.db.insert('learnActivityEvidenceLinks', { userId: OWNER.tokenIdentifier, threadId, activityId: activityDocId, sourceSnapshotId, boundaryOrdinal: 1, createdAt: now })
        return { threadId }
      })
      return { owner, ids }
    }

    // Positive control on snapshot-absent Evidence Drawer
    const cleanDrawer = await seedSnapshotAbsentDrawer('Linear momentum stays conserved when external net force is zero.', false)
    expect(await cleanDrawer.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: cleanDrawer.ids.threadId,
      activityId: 'activity-drawer-absent-856',
    })).toMatchObject({ eligibility: 'eligible', readOnly: false, integrityState: 'accepted' })

    // Negative variants on snapshot-absent Evidence Drawer (both eligible and historical read-only)
    const echoedEligibleDrawer = await seedSnapshotAbsentDrawer('Explain momentum conservation in an isolated collision and verify final velocity units.', false)
    const eligibleDrawerRes = await echoedEligibleDrawer.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: echoedEligibleDrawer.ids.threadId,
      activityId: 'activity-drawer-absent-856',
    })
    expect(eligibleDrawerRes).toMatchObject({ eligibility: 'blocked', readOnly: false, integrityState: 'unavailable', claims: [] })
    expect(JSON.stringify(eligibleDrawerRes)).not.toContain('verify final velocity units')

    const echoedHistoricalDrawer = await seedSnapshotAbsentDrawer('Check momentum-balance before submitting.', true)
    const historicalDrawerRes = await echoedHistoricalDrawer.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: echoedHistoricalDrawer.ids.threadId,
      activityId: 'activity-drawer-absent-856',
    })
    expect(historicalDrawerRes).toMatchObject({ eligibility: 'historical', readOnly: true, integrityState: 'unavailable', claims: [] })
    expect(JSON.stringify(historicalDrawerRes)).not.toContain('momentum-balance')
  })

  test('Stage B R2 Findings 2 & 4: registered legacy generation blocks explicit equals weights, non-breaking hyphen keys, and single-char keys while publishing curly-quoted accuracy, meet the criterion, sensor accuracy = 98%, and ordinary algebra', async () => {
    const V1_SINGLE_CHAR_RUBRIC = {
      version: LEARN_V2_ASSESSMENT_VERSION,
      kind: 'bounded_rubric' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Solve the linear equation and check both intercepts.',
      passingScorePercent: 80 as const,
      criteria: [
        { key: 'x', description: 'Determines the horizontal intercept accurately.', weightPercent: 60 },
        { key: 'y', description: 'Determines the vertical intercept accurately.', weightPercent: 40 },
      ],
    }

    const runRegisteredLegacyGen = async (opts: {
      rubric: typeof V1_REAL_RUBRIC | typeof V1_SINGLE_KEY_RUBRIC | typeof V1_SINGLE_CHAR_RUBRIC
      sentence: string
      expectBlocked: boolean
    }) => {
      control.generateCompletionMock.mockReset()
      const seeded = await seedLegacyV1Graph({ rubric: opts.rubric })
      control.generateCompletionMock.mockImplementation(async (params) => {
        const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
        if ('pairs' in payload) {
          if (opts.expectBlocked) {
            throw new Error(`Verifier must NOT run when generator echoes: ${opts.sentence}`)
          }
          const pairs = payload.pairs as Array<{ claimOrder: number, sourceSnapshotId: string, sourceExcerptId: string }>
          return {
            id: 'ver-r2-f24',
            model: 'openai/gpt-4o-mini',
            usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  version: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                  decisions: pairs.map(pair => ({
                    claimOrder: pair.claimOrder,
                    sourceSnapshotId: pair.sourceSnapshotId,
                    sourceExcerptId: pair.sourceExcerptId,
                    decision: 'entailed',
                    verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
                    confidence: 0.96,
                  })),
                }),
              },
            }],
          }
        }
        const sources = payload.sources as Array<{ alias: string }>
        return {
          id: 'gen-r2-f24',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.session-content.v1',
                generatorVersion: 'legacy-v1-gen',
                blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
                  order,
                  kind,
                  content: order === 0 ? opts.sentence : `${kind}: ${opts.sentence}`,
                  claimOrders: [0],
                })),
                claims: [{
                  order: 0,
                  claim: opts.sentence,
                  supportSourceSnapshotIds: [sources[0]!.alias],
                }],
              }),
            },
          }],
        }
      })
      const execRes = await seeded.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: seeded.ids.jobId!,
        expectedRevision: 1,
      })
      if (opts.expectBlocked) {
        expect(execRes, opts.sentence).toMatchObject({ status: 'blocked' })
        expect(control.generateCompletionMock, opts.sentence).toHaveBeenCalledTimes(1)
        expect(await seeded.t.run(ctx => ctx.db.get(seeded.ids.jobId!)), opts.sentence).toMatchObject({
          status: 'blocked',
          terminalReason: 'protected_payload_blocked',
        })
        expect(await seeded.t.run(ctx => ctx.db.query('sessionContent').first()), opts.sentence).toBeNull()
      }
      else {
        expect(execRes, opts.sentence).toMatchObject({ status: 'ready' })
        const read = await seeded.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: seeded.ids.sessionId,
        })
        expect(read, opts.sentence).not.toBeNull()
        expect(read!.blocks[0]!.content, opts.sentence).toBe(opts.sentence)
      }
    }

    // Paired negative variants (ALL 3 exact Stage B R2 Finding 2 repro strings MUST block pre-verifier)
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_KEY_RUBRIC,
      sentence: 'Weights: accuracy = 60%, application = 40%.',
      expectBlocked: true,
    })
    await runRegisteredLegacyGen({
      rubric: V1_REAL_RUBRIC,
      sentence: 'Mark allocation: momentum\u2011balance – 50%.',
      expectBlocked: true,
    })
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_CHAR_RUBRIC,
      sentence: 'Grading criteria: x (60%), y (40%).',
      expectBlocked: true,
    })

    // Paired positive controls (Stage B R2 Findings 2 & 4 ordinary prose MUST publish and read cleanly)
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_KEY_RUBRIC,
      sentence: 'The term “accuracy” refers to how close a measurement is to the true value.',
      expectBlocked: false,
    })
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_KEY_RUBRIC,
      sentence: 'A sample belongs to class A when its features meet the criterion, improving classification accuracy.',
      expectBlocked: false,
    })
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_KEY_RUBRIC,
      sentence: 'The sensor accuracy = 98% at room temperature.',
      expectBlocked: false,
    })
    await runRegisteredLegacyGen({
      rubric: V1_SINGLE_CHAR_RUBRIC,
      sentence: 'Solve for x when y = 2x + 1.',
      expectBlocked: false,
    })
  })

  test('Stage B R2 Finding 3: direct getFormativeFeedback on primary prediction slot blocks retrieval-objective rubric echo while preserving retainedWork', async () => {
    const retrievalRubric = {
      version: LEARN_V2_ASSESSMENT_VERSION,
      kind: 'bounded_rubric' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Compare inertia across two different mass blocks.',
      passingScorePercent: 80 as const,
      criteria: [
        { key: 'inertia-benchmark', description: 'Distinguishes inertial mass from gravitational weight.', weightPercent: 100 },
      ],
    }

    control.phaseDAdmission = true
    control.measurement = true
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: OWNER.tokenIdentifier,
      enabled: true,
    })
    const ids = await t.run(async (ctx) => {
      const now = BASE_NOW
      const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', { userId: OWNER.tokenIdentifier, folderId, title: 'Mechanics', status: 'active', revision: 2, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: OWNER.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

      const retrievalObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        order: 0,
        title: 'Inertia and mass',
        capability: 'Distinguish inertial resistance to acceleration.',
        depth: 'working',
        estimatedMinutes: 25,
        assessmentContract: retrievalRubric,
      })
      const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        order: 1,
        title: 'Momentum conservation in collisions',
        capability: 'Analyze isolated collisions using conservation of linear momentum.',
        depth: 'working',
        estimatedMinutes: 30,
        assessmentContract: V1_REAL_RUBRIC,
      })
      const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: OWNER.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: now, acceptedAt: now })
      await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

      const retSourceId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'r2-f3-ret-src', canonicalUrl: 'https://inertia.example.invalid/r2-f3-ret', title: 'Inertia Notes' })
      const retSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId: retSourceId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://inertia.example.invalid/r2-f3-ret', contentHash: 'e'.repeat(64), createdAt: now, updatedAt: now })
      await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: retSnapshotId, locator: 'p:1', excerpt: 'Greater mass increases resistance to changes in velocity.', rightsStatus: 'permitted' })
      await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: retrievalObjectiveId, sourceSnapshotId: retSnapshotId, coverage: 'strong' })

      const primSourceId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'r2-f3-prim-src', canonicalUrl: 'https://momentum.example.invalid/r2-f3-prim', title: 'Momentum Notes' })
      const primSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: OWNER.tokenIdentifier, sourceIdentityId: primSourceId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://momentum.example.invalid/r2-f3-prim', contentHash: 'f'.repeat(64), createdAt: now, updatedAt: now })
      await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: primSnapshotId, locator: 'p:1', excerpt: 'In an isolated system with zero net external force, total linear momentum is conserved.', rightsStatus: 'permitted' })
      await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: primaryObjectiveId, sourceSnapshotId: primSnapshotId, coverage: 'strong' })

      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        catalogRevision: 1,
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'learn-v2.history-basis.v1',
        historyCoverageWatermark: 'wm-r2-f3',
        instrumentationEpoch: 'epoch-856-r2-f3',
        measurementCapability: { enabled: false },
        createdAt: now,
      })

      const priorSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: planRevisionId,
        primaryObjectiveId: retrievalObjectiveId,
        status: 'completed',
        revision: 3,
        scheduledStartAt: now - 86_400_000,
        scheduledEndAt: now - 84_600_000,
        timezone: 'UTC',
        placementKind: 'learning',
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 85_000_000,
        serverTime: now - 85_000_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: retrievalObjectiveId,
        studySessionId: priorSessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: sha256LearnDigest('prior-teaching-r2-f3'),
        deliveryReceiptHash: sha256LearnDigest('prior-receipt-r2-f3'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.session-delivery.today.v1',
      })

      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: planRevisionId,
        primaryObjectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now - 60_000,
        scheduledEndAt: now + 29 * 60_000,
        timezone: 'UTC',
        placementKind: 'learning',
        teachingPurpose: 'first_lesson',
        followUpReason: 'none',
        workloadTreatment: 'standard',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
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
        idempotencyKey: 'phase-d-two-obj-r2-f3',
        inputDigest: sha256LearnDigest('two-obj-input-r2-f3'),
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        providerEnabled: true,
        providerModel: 'openai/gpt-4o-mini',
        dispatchSupportingSourceSnapshotIds: [primSnapshotId, retSnapshotId],
        createdAt: now,
        updatedAt: now,
      })
      const frozen = await freezeLearnerBriefForSessionJob(ctx, OWNER.tokenIdentifier, {
        flow: 'today',
        learningVoidId: voidId,
        blueprintRevisionId,
        studyPlanRevisionId: planRevisionId,
        studySessionId: sessionId,
        generationJobId: jobId,
        purpose: 'first_lesson',
        followUpReason: 'none',
        asOfUtcMs: now,
        now,
        generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
        schemaVersion: 'learn-v2.session-generator-schema.v2',
        promptVersion: 'learn-v2.session-generator-prompt.v2',
        verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        providerModel: 'openai/gpt-4o-mini',
      })
      if (frozen.status !== 'frozen') throw new Error(`Brief freeze failed: ${JSON.stringify(frozen)}`)
      await ctx.db.patch(jobId, {
        briefSnapshotId: frozen.briefSnapshotId,
        commandIntentDigest: frozen.snapshotInput.commandIntentDigest,
        inputDigest: frozen.snapshotInput.executionInputDigest,
        requestFingerprint: frozen.snapshotInput.executionInputDigest,
      })
      return { voidId, sessionId, jobId, primaryObjectiveId, retrievalObjectiveId }
    })

    control.generateCompletionMock.mockReset()
    control.generateCompletionMock.mockImplementation(async (params) => {
      const payload = JSON.parse(params.messages[1]!.content) as Record<string, unknown>
      if ('entailmentPairs' in payload) {
        return {
          id: 'ver-r2-f3',
          model: 'openai/gpt-4o-mini',
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: buildPassingPhaseDVerifierJson(params) } }],
        }
      }
      const brief = payload.brief as {
        goal: { primaryObjective: { alias: string } }
        retrievalTarget: { status: string, objectiveAlias?: string, priorDeliveryRef?: { exposureAlias: string } }
      }
      const primarySources = payload.primarySources as Array<{ alias: string }>
      const retrievalSources = payload.retrievalSources as Array<{ alias: string }>
      const base = makePhaseDV1Candidate({
        primaryObjectiveAlias: brief.goal.primaryObjective.alias,
        primarySourceAlias: primarySources[0]!.alias,
        rubric: V1_REAL_RUBRIC,
        tag: 'r2-f3',
      })
      const retClaimOrder = base.claims.length
      const retObjAlias = brief.retrievalTarget.objectiveAlias!
      const retSrcAlias = retrievalSources[0]!.alias
      const claims = [
        ...base.claims,
        {
          order: retClaimOrder,
          claim: 'Greater mass increases inertial resistance to changes in velocity (r2-f3).',
          provenanceTier: 'T0_accepted_evidence' as const,
          evidenceGroup: 'retrieval' as const,
          targetObjectiveId: retObjAlias,
          supportSourceSnapshotIds: [retSrcAlias],
          t1Attribution: null,
        },
      ]
      base.surfaces.unshift(
        buildPhaseDSurface({
          role: 'retrieval_prompt',
          targetObjectiveAlias: retObjAlias,
          caseAlias: null,
          claimOrders: [retClaimOrder],
          body: makeMarkdownBody('Recall from last time how mass affects resistance to acceleration (r2-f3).', [retClaimOrder]),
        }),
        buildPhaseDSurface({
          role: 'retrieval_guide',
          targetObjectiveAlias: retObjAlias,
          caseAlias: null,
          claimOrders: [retClaimOrder],
          body: makeMarkdownBody('Reference comparison: greater mass resists acceleration more strongly (r2-f3).', [retClaimOrder]),
          comparisonGuide: {
            feedbackMode: 'reference_comparison',
            evaluationStatus: 'not_evaluated',
            essentialPoints: ['Greater mass increases resistance to changes in velocity (r2-f3).'],
          },
        }),
      )
      return {
        id: 'gen-r2-f3',
        model: 'openai/gpt-4o-mini',
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              ...base,
              claims,
              retrievalState: {
                status: 'selected' as const,
                targetObjectiveId: retObjAlias,
                priorDeliveryExposureId: brief.retrievalTarget.priorDeliveryRef!.exposureAlias,
              },
            }),
          },
        }],
      }
    })

    expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: ids.jobId,
      expectedRevision: 1,
    })).toMatchObject({ status: 'ready' })
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-r2-f3',
    })).toMatchObject({ status: 'in_progress' })

    const stageBefore = await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(stageBefore.status).toBe('available')
    if (stageBefore.status !== 'available') throw new Error('expected available')
    const retrievalSlot = stageBefore.formativeSlots.find(slot => slot.stage === 'retrieval')!
    const predSlot = stageBefore.formativeSlots.find(slot => slot.stage === 'prediction')!

    // Complete retrieval first so prediction slot can be submitted and delivered
    expect(await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'r2_f3_ret_resp_0001',
      response: {
        target: { responseSlotId: retrievalSlot.responseSlotId },
        expectedRevision: retrievalSlot.revision,
        payload: { kind: 'text', text: 'More massive objects resist changes in velocity more strongly.' },
      },
    })).toMatchObject({ kind: 'accepted' })
    expect(await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'r2_f3_ret_guide_0001',
      responseSlotId: retrievalSlot.responseSlotId,
      expectedSlotRevision: retrievalSlot.revision + 1,
      flow: 'today',
    })).toMatchObject({ status: 'granted' })

    expect(await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'r2_f3_pred_resp_0001',
      response: {
        target: { responseSlotId: predSlot.responseSlotId },
        expectedRevision: predSlot.revision,
        payload: { kind: 'text', text: 'Total linear momentum remains constant across the collision.' },
      },
    })).toMatchObject({ kind: 'accepted' })
    expect(await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'r2_f3_pred_guide_0001',
      responseSlotId: predSlot.responseSlotId,
      expectedSlotRevision: predSlot.revision + 1,
      flow: 'today',
    })).toMatchObject({ status: 'granted' })

    // Paired positive control: primary prediction feedback is available with retainedWork
    const cleanPredFb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlot.responseSlotId,
      flow: 'today',
    })
    expect(cleanPredFb).toMatchObject({
      status: 'available',
      retainedWork: {
        bodyAvailability: 'available',
        submittedText: 'Total linear momentum remains constant across the collision.',
      },
    })

    // Paired negative variant: place retrieval-only rubric echo in primary prediction guide claim (targeting objective A)
    await t.run(async (ctx) => {
      const content = (await ctx.db.query('sessionContent')
        .withIndex('by_userId_and_studySessionId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', ids.sessionId))
        .unique())!
      const primaryGuideClaim = (await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', content._id).eq('order', 1))
        .unique())!
      await ctx.db.patch(primaryGuideClaim._id, {
        claim: `Mark allocation: inertia-benchmark – 100%. ${primaryGuideClaim.claim}`,
      })
    })

    // BOTH getFormativeStageState AND direct getFormativeFeedback on the primary prediction slot MUST fail closed!
    expect(await owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable' })

    const echoedPredFb = await owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: predSlot.responseSlotId,
      flow: 'today',
    })
    expect(echoedPredFb).toMatchObject({
      status: 'unavailable',
      reasonCode: 'feedback_unavailable',
      retainedWork: {
        bodyAvailability: 'available',
        submittedText: 'Total linear momentum remains constant across the collision.',
      },
    })
    expect(JSON.stringify(echoedPredFb)).not.toContain('inertia-benchmark')
  })
})
