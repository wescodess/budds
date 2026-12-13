/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import {
  LEARN_RICH_CONTENT_VERSION,
  validateLearnRichContent,
  type LearnRichContentBody,
} from '../shared/learn-rich-content'
import { LEARN_V2_ASSESSMENT_VERSION } from '../shared/learn-v2-blueprint'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
} from '../shared/learn-v2-formative'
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
    retrievalTargetVerdict: null,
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
  preStoredContent?: {
    sessionStatus?: 'ready' | 'in_progress' | 'completed'
    blockContent?: string
    claimText?: string
    omitRubricSnapshot?: boolean
    withSealedAttempt?: boolean
  }
} = {}) {
  const rubric = opts.rubric ?? V1_REAL_RUBRIC
  const t = convexTest(schema, modules)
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
        generatorVersion: 'learn-v2.session-content.v1',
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
        })
      }
      for (let idx = 0; idx < LEARN_V2_MASTERY_LOOP_BLOCKS.length; idx++) {
        const kind = LEARN_V2_MASTERY_LOOP_BLOCKS[idx]!
        const content = idx === 3 && pre.blockContent !== undefined
          ? pre.blockContent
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
    { label: 'backticked single-word v1 key', rubric: V1_SINGLE_KEY_RUBRIC, target: 'claim' as const, echo: 'Check `accuracy` here: ' },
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
      { label: 'echoed rubric key with missing snapshot (fallback to objective)', blockContent: 'Verify `units check` carefully.', omitRubricSnapshot: true },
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

  test('paired control/variant: direct commitPhaseDV2SessionContentAtomically bypass publishes clean control and fails closed on rubric echo, with all capability flag defaults strictly false', async () => {
    const actualManifest = await vi.importActual<typeof import('../shared/learn-v2-measurement-storage-manifest')>(
      '../shared/learn-v2-measurement-storage-manifest',
    )
    const actualRegistry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>(
      './lib/learnV2TeachingEpochRegistry',
    )
    for (const [flag, value] of Object.entries(actualManifest.LEARN_MEASUREMENT_CAPABILITIES)) {
      expect(value, `LEARN_MEASUREMENT_CAPABILITIES.${flag}`).toBe(false)
    }
    for (const [flag, value] of Object.entries(actualRegistry.LEARN_TEACHING_ADMISSION_CONTROLS)) {
      expect(value, `LEARN_TEACHING_ADMISSION_CONTROLS.${flag}`).toBe(false)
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
})
