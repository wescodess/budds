/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_MODEL_ROUTING_VERSION,
  LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY,
  LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY,
  isLearnOpenWeightRoutingEnabled,
  isOpenWeightR5ScorerCertified,
} from '../shared/learn-model-routing'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../shared/learn-phase-e-capabilities'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
} from '../shared/learn-v2-formative'
import { LEARN_V2_OPEN_APPLICATION_VERSION } from '../shared/learn-v2-assistance'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../shared/learn-rich-content'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import { parseLearnV2PlanResult } from '../app/utils/learn-v2-plan-result'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_TEACHING_EXECUTION_REF_VERSION } from './lib/learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH,
  M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
  M1_CLOSED_BETA_TEACHING_EPOCH_ID,
} from './lib/learnV2TeachingEpochRegistry'
import {
  M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID,
  M1_CLOSED_BETA_BASELINE_SCORER_DIGEST,
  M1_CLOSED_BETA_SCORER_EPOCH,
  getLearnMeasurementScorer,
} from './lib/learnV2MeasurementScorerInventory'
import { buildSessionGenerationQueueBinding } from './lib/learnV2CalibrationWorkload'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

// Deliberately ZERO module mocks: all tests exercise the actual shipped M1
// capability flags, frozen M1 teaching epoch, and closed M1 scorer inventory.
const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const BASE_NOW = Date.UTC(2026, 11, 14, 15, 0, 0)
const CONTRACT = 'learn-v2.teaching.v1' as const

const ORDINARY_LEARNER = {
  tokenIdentifier: 'https://auth.example.com|m1-ordinary-learner',
  name: 'M1 Ordinary Learner',
  email: 'm1-ordinary@example.com',
}

const M1_COHORT_LEARNER = {
  tokenIdentifier: 'https://auth.example.com|m1-cohort-learner',
  name: 'M1 Cohort Learner',
  email: 'm1-cohort@example.com',
}

const V1_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer strictly from the accepted source evidence.',
  passingScorePercent: 80 as const,
  criteria: [{ key: 'core', description: 'Accurately states the supported conclusion.', weightPercent: 100 }],
}

const V2_CONTRACT: LearnV2AssessmentContractV2 = {
  version: LEARN_V2_ASSESSMENT_V2_VERSION,
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Derive post-impact speed and identify the isolated force criterion.',
  passingScorePercent: 80,
  criteria: [
    { key: 'system-boundary', description: 'Identifies zero net external force across the system boundary.', weightPercent: 20 },
    { key: 'equation-setup', description: 'Applies conservation of linear momentum accurately.', weightPercent: 30 },
    { key: 'numeric-result', description: 'Computes the exact coupled velocity.', weightPercent: 50 },
  ],
  essentialCriterionKeys: ['system-boundary', 'equation-setup'],
}

function stubGatewayEnv(overrides: Record<string, string> = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-m1-openrouter-key')
  vi.stubEnv('CF_ACCOUNT_ID', 'test-m1-cf-account')
  vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-m1-cf-gateway')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'openai/gpt-4o-mini')
  vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'true')
  vi.stubEnv(LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY, 'false')
  for (const [key, value] of Object.entries(overrides)) {
    vi.stubEnv(key, value)
  }
}

function jsonHttpResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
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

function buildTreatmentCandidates(primaryObjectiveAlias: string, primarySourceAlias: string, tag: string) {
  const finalStepSummary = `Divide total momentum 18 kg m/s by 6 kg combined mass to get 3 m/s (${tag}).`
  const teachingCandidate = {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    purpose: 'first_lesson' as const,
    workload: 'standard' as const,
    primaryObjectiveId: primaryObjectiveAlias,
    retrievalState: { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const },
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: null,
    surfaces: [
      buildSurface({
        role: 'prediction_prompt',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: null,
        claimOrders: [0],
        body: makeMarkdownBody(`Before seeing the rule, predict how total momentum behaves when two isolated carts couple (${tag}).`, [0]),
      }),
      buildSurface({
        role: 'prediction_guide',
        targetObjectiveAlias: primaryObjectiveAlias,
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
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: null,
        claimOrders: [0],
        body: makeMarkdownBody(`In an isolated collision (${tag}), internal impulse pairs cancel so total linear momentum stays conserved.`, [0]),
      }),
      buildSurface({
        role: 'worked_example_body',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: `case_worked_${tag}`,
        claimOrders: [0],
        body: makeMarkdownBody(`Worked Case A (${tag}): A 2 kg trolley at 5 m/s locks with a resting 3 kg trolley; 10 kg m/s divided by 5 kg yields 2 m/s.`, [0]),
      }),
      buildSurface({
        role: 'practice_prompt',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: `case_practice_${tag}`,
        claimOrders: [0],
        body: makeMarkdownBody(`Faded Practice (${tag}): A 4 kg sled at 4.5 m/s links with a resting 2 kg sled. Step 1 gives 18 kg m/s; Step 2 gives 6 kg. Complete Step 3 for the coupled speed.`, [0]),
        fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
      }),
      buildSurface({
        role: 'practice_guide',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: `case_practice_${tag}`,
        claimOrders: [1],
        body: makeMarkdownBody(`Practice Comparison Guide (${tag}): Confirm Step 3. ${finalStepSummary}`, [1]),
        comparisonGuide: {
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          essentialPoints: [finalStepSummary],
        },
        fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
      }),
      buildSurface({
        role: 'teach_back_prompt',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: null,
        claimOrders: [0],
        body: makeMarkdownBody(`Teach-back (${tag}): Explain when linear momentum is no longer conserved across a system boundary.`, [0]),
      }),
      buildSurface({
        role: 'teach_back_guide',
        targetObjectiveAlias: primaryObjectiveAlias,
        caseAlias: null,
        claimOrders: [1],
        body: makeMarkdownBody(`Teach-back reference (${tag}): Momentum changes only when an unbalanced external net force transfers impulse across the boundary.`, [1]),
        comparisonGuide: {
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          essentialPoints: [`Unbalanced external net force breaks isolated momentum conservation (${tag}).`],
        },
      }),
    ],
    claims: [
      {
        order: 0,
        claim: `Total linear momentum stays conserved in an isolated system when net external force is zero (${tag}).`,
        provenanceTier: 'T0_accepted_evidence' as const,
        evidenceGroup: 'primary' as const,
        targetObjectiveId: primaryObjectiveAlias,
        supportSourceSnapshotIds: [primarySourceAlias],
        t1Attribution: null,
      },
      {
        order: 1,
        claim: `Guide verification step: sum initial momenta before dividing by combined mass (${tag}).`,
        provenanceTier: 'T0_accepted_evidence' as const,
        evidenceGroup: 'primary' as const,
        targetObjectiveId: primaryObjectiveAlias,
        supportSourceSnapshotIds: [primarySourceAlias],
        t1Attribution: null,
      },
    ],
    remediationManifest: null,
  }

  const heldOutCandidate = {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    purpose: 'first_lesson' as const,
    primaryObjectiveId: primaryObjectiveAlias,
    surface: buildSurface({
      role: 'independent_application_prompt',
      targetObjectiveAlias: primaryObjectiveAlias,
      caseAlias: `case_app_${tag}`,
      claimOrders: [0],
      body: makeMarkdownBody(`Independent Application (${tag}): A 500 kg orbital docking pod drifting at 1.6 m/s latches onto a 300 kg satellite initially at rest. Compute the coupled drift speed and state the boundary condition justifying conservation.`, [0]),
    }),
    claims: [{
      order: 0,
      claim: `Held-out application grounding: total linear momentum is conserved when net external force is zero (${tag}).`,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId: primaryObjectiveAlias,
      supportSourceSnapshotIds: [primarySourceAlias],
      t1Attribution: null,
    }],
  }

  return { teachingCandidate, heldOutCandidate }
}

function buildPassingVerifierJson(userContent: string) {
  const payload = JSON.parse(userContent) as {
    surfaceManifestDigest: string
    applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
    entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
    surfaces: Array<{ surfaceId: string, role: string, canonicalTextDigest: string }>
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
      confidence: 0.94,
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
          confidence: 0.95,
          reasonCodes: [],
        }
      : null,
  })
}

async function seedBoundM1TreatmentSession(tag: string) {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(M1_COHORT_LEARNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: M1_COHORT_LEARNER.tokenIdentifier,
    enabled: true,
  })
  const bound = await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
    tokenIdentifier: M1_COHORT_LEARNER.tokenIdentifier,
    arm: 'treatment',
    epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
    digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
  })
  expect(bound).toMatchObject({
    kind: 'bound',
    membership: {
      arm: 'treatment',
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
      digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    },
  })

  const teachingExecutionRef = {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH.epochId,
    digest: INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH.digest,
  } as const

  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      name: `M1 Physics ${tag}`,
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      folderId,
      title: `M1 Classical Mechanics ${tag}`,
      status: 'scheduled',
      revision: 2,
      teachingExecutionRef,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      desiredOutcome: 'Apply conservation of linear momentum to isolated collisions.',
      mode: 'understand',
      desiredDepth: 'working',
      sessionMinutes: 30,
      teachingExecutionRef,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    await ctx.db.insert('learnAssessmentCatalogs', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: `wm-${tag}`,
      instrumentationEpoch: `epoch-${tag}`,
      measurementCapability: { enabled: false },
      createdAt: now - 10_000,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Momentum Conservation',
      capability: 'Apply conservation of linear momentum to isolated collisions',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: V2_CONTRACT,
    })
    const sourceUrl = `https://physics.example.org/m1-${tag}`
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: sourceUrl,
      canonicalUrl: sourceUrl,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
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
    await ctx.db.insert('learnSourceExcerpts', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'ch:3:p:12',
      excerpt: 'In an isolated system with zero net external force, total linear momentum is conserved across collisions; coupled velocity equals summed initial momenta divided by combined mass.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      teachingExecutionRef,
      createdAt: now,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'UTC',
      teachingExecutionRef,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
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
      teachingExecutionRef,
    })
    const queueBinding = buildSessionGenerationQueueBinding({
      studySessionId: sessionId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      sessionRevision: 1,
      sourceSnapshotIds: [sourceSnapshotId],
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
    const jobId = await ctx.db.insert('learnJobs', {
      userId: M1_COHORT_LEARNER.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      studySessionId: sessionId,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: `m1-gen-job-${tag}`,
      requestFingerprint: queueBinding.queueInputDigest,
      inputDigest: queueBinding.queueInputDigest,
      commandIntentDigest: queueBinding.commandIntentDigest,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 1,
      attempts: 0,
      dispatchSupportingSourceSnapshotIds: [sourceSnapshotId],
      providerEnabled: true,
      providerModel: 'mistralai/mistral-small-2603',
      modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
      providerPolicyVersion: 'learn-v2.session-content-provider.v1',
      teachingExecutionRef,
      createdAt: now,
      updatedAt: now,
    })
    return { voidId, blueprintRevisionId, objectiveId, sourceSnapshotId, planRevisionId, sessionId, jobId }
  })

  return { t, owner, ids }
}

function createSimulatedOpenRouterFetch(options: {
  tag: string
  returnedScorerModel?: string
  awardAll?: boolean
}) {
  let callCount = 0
  return vi.fn<typeof fetch>(async (_input, init) => {
    callCount += 1
    const rawBody = typeof init?.body === 'string' ? init.body : ''
    const request = JSON.parse(rawBody) as {
      model: string
      messages: Array<{ role: string, content: string }>
    }
    const userContent = request.messages[1]?.content ?? ''
    const parsed = JSON.parse(userContent) as Record<string, unknown>

    // 1. Calibration scorer request
    if (parsed.contract === 'learn-v2.calibration-score.v1') {
      return jsonHttpResponse({
        id: `cal-resp-${options.tag}-${callCount}`,
        model: request.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              criterionResults: [{ key: 'core', awarded: true, rationale: 'Matches pinned evidence.' }],
            }),
          },
        }],
        usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 },
      })
    }

    // 2. Phase D session generation (teaching call)
    if ('brief' in parsed) {
      const brief = parsed.brief as { goal: { primaryObjective: { alias: string } } }
      const primarySources = parsed.primarySources as Array<{ alias: string }>
      const { teachingCandidate } = buildTreatmentCandidates(
        brief.goal.primaryObjective.alias,
        primarySources[0]!.alias,
        options.tag,
      )
      return jsonHttpResponse({
        id: `gen-teach-${options.tag}-${callCount}`,
        model: request.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(teachingCandidate) },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
      })
    }

    // 3. Phase D held-out application generation
    if (parsed.callKind === 'held_out_application') {
      const primaryObjective = parsed.primaryObjective as { alias: string }
      const primarySources = parsed.primarySources as Array<{ alias: string }>
      const { heldOutCandidate } = buildTreatmentCandidates(
        primaryObjective.alias,
        primarySources[0]!.alias,
        options.tag,
      )
      return jsonHttpResponse({
        id: `gen-app-${options.tag}-${callCount}`,
        model: request.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(heldOutCandidate) },
        }],
        usage: { prompt_tokens: 80, completion_tokens: 120, total_tokens: 200 },
      })
    }

    // 4. Phase D entailment & separation verifier
    if ('entailmentPairs' in parsed) {
      return jsonHttpResponse({
        id: `ver-${options.tag}-${callCount}`,
        model: request.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: buildPassingVerifierJson(userContent) },
        }],
        usage: { prompt_tokens: 110, completion_tokens: 180, total_tokens: 290 },
      })
    }

    // 5. Mastery scoring request (sealed baseline proprietary scorer or ordinary legacy scorer)
    const rubric = parsed.rubric as { criteria: Array<{ key: string }> }
    const returnedModel = options.returnedScorerModel ?? request.model
    const awardAll = options.awardAll ?? true
    return jsonHttpResponse({
      id: `score-${options.tag}-${callCount}`,
      model: returnedModel,
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            criterionResults: rubric.criteria.map(c => ({ key: c.key, awarded: awardAll })),
            misconceptionTags: [],
          }),
        },
      }],
      openrouter_metadata: {
        requested: request.model,
        strategy: 'direct',
        attempt: 1,
        endpoints: {
          available: [{ provider: 'OpenAI', model: returnedModel, selected: true }],
        },
        pipeline: [],
      },
      usage: { prompt_tokens: 90, completion_tokens: 25, total_tokens: 115 },
    })
  })
}

async function publishAndPrepareBoundM1Application(tag: string, returnedScorerModel = 'openai/gpt-4o-mini-2024-07-18') {
  stubGatewayEnv()
  const fetchSpy = createSimulatedOpenRouterFetch({ tag, returnedScorerModel })
  vi.stubGlobal('fetch', fetchSpy)

  const { t, owner, ids } = await seedBoundM1TreatmentSession(tag)
  const generated = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
    tokenIdentifier: M1_COHORT_LEARNER.tokenIdentifier,
    jobId: ids.jobId,
    expectedRevision: 1,
  })
  const jobAfterGen = await t.run(ctx => ctx.db.get(ids.jobId))
  expect(generated, JSON.stringify({ generated, terminalReason: jobAfterGen?.terminalReason, checkpoint: jobAfterGen?.checkpoint })).toMatchObject({ status: 'ready' })

  const published = (await t.run(ctx => ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', M1_COHORT_LEARNER.tokenIdentifier).eq('studySessionId', ids.sessionId))
    .unique()))!
  expect(published.providerModel).toBe('mistralai/mistral-small-2603')
  expect(published.modelRoutingVersion).toBe(LEARN_MODEL_ROUTING_VERSION)

  const started = await owner.mutation(api.learnV2Teaching.startStudySession, {
    contract: CONTRACT,
    studySessionId: ids.sessionId,
    expectedSessionRevision: 2,
    expectedContentRevision: published.revision,
    idempotencyKey: `m1-start-${tag}`,
  })
  expect(started).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })

  const stageState = await owner.query(api.learnV2Teaching.getFormativeStageState, {
    contract: CONTRACT,
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: ids.sessionId,
    flow: 'today',
  })
  expect(stageState.status).toBe('ok')
  if (stageState.status !== 'ok' || stageState.result.status !== 'available') {
    throw new Error(`Expected available formative stage state: ${JSON.stringify(stageState)}`)
  }

  for (const stage of ['prediction', 'practice'] as const) {
    const slotId = stageState.result.formativeSlots.find(slot => slot.stage === stage)?.responseSlotId
    if (!slotId) throw new Error(`Missing formative slot for ${stage}`)
    const accepted = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: `m1-formative-accept-${tag}-${stage}`,
        response: {
          target: { responseSlotId: slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: `Formative learner work for ${stage} (${tag}).` },
        },
      },
    })
    expect(accepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted', revision: 2 } })
    const granted = await owner.mutation(api.learnV2Teaching.deliverFormativeFeedback, {
      contract: CONTRACT,
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: `m1-formative-grant-${tag}-${stage}`,
      responseSlotId: slotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(granted).toMatchObject({ status: 'ok', result: { status: 'granted' } })
  }

  vi.advanceTimersByTime(1_000)
  const session = (await t.run(ctx => ctx.db.get(ids.sessionId)))!
  const openRequest = {
    contract: CONTRACT,
    version: LEARN_V2_OPEN_APPLICATION_VERSION,
    idempotencyKey: `m1-open-app-${tag}`,
    studySessionId: ids.sessionId,
    expectedSessionRevision: session.revision,
    expectedContentRevision: published.revision,
    teachingEpisodeId: `episode-${tag}`,
    candidateCaseRef: `case:${published._id}:${published.revision}`,
    flow: 'today' as const,
  }
  return { t, owner, ids, published, openRequest, fetchSpy }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('M1 Closed-Beta Cutover Regressions (shipped enabled flags, unmocked)', () => {
  test('P1 #1: ordinary acceptBlueprintMap -> submitCalibrationAttempt -> completeCalibration succeeds under shipped enabled LEARN_MEASUREMENT_CAPABILITIES', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES).toEqual({
      enrollment: true,
      delivery: true,
      responses: true,
      scoring: true,
      reports: true,
      todayCanvasChecks: true,
    })

    stubGatewayEnv()
    const fetchSpy = createSimulatedOpenRouterFetch({ tag: 'ord-cal' })
    vi.stubGlobal('fetch', fetchSpy)

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(ORDINARY_LEARNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      enabled: true,
    })

    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Orbital Mechanics' })
    const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Orbital Mechanics',
      idempotencyKey: 'm1-ord-void',
    })
    const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: learningVoid!._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'm1-ord-bp',
    })

    const objectives = await t.run(async (ctx) => {
      await ctx.db.patch(learningVoid!._id, { status: 'map_review' })
      await ctx.db.patch(blueprint!._id, { status: 'map_review' })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        learningVoidId: learningVoid!._id,
        origin: 'user_url',
        externalKey: 'https://orbital.example.org/transfers',
        canonicalUrl: 'https://orbital.example.org/transfers',
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        sourceIdentityId,
        learningVoidId: learningVoid!._id,
        blueprintRevisionId: blueprint!._id,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        privateLocator: 'https://orbital.example.org/transfers',
        contentHash: 'b'.repeat(64),
        createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        sourceSnapshotId,
        locator: 'section:1',
        excerpt: 'A Hohmann transfer orbit applies two tangential delta-v burns between coplanar circular orbits.',
        rightsStatus: 'permitted',
      })
      const milestones: Id<'learnMilestones'>[] = []
      for (let m = 0; m < 3; m++) {
        milestones.push(await ctx.db.insert('learnMilestones', {
          userId: ORDINARY_LEARNER.tokenIdentifier,
          blueprintRevisionId: blueprint!._id,
          order: m,
          title: `Transfer Milestone ${m + 1}`,
        }))
      }
      const created: Id<'learnObjectives'>[] = []
      for (let i = 0; i < 6; i++) {
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: ORDINARY_LEARNER.tokenIdentifier,
          blueprintRevisionId: blueprint!._id,
          milestoneId: milestones[Math.floor(i / 2)]!,
          order: i,
          title: `Transfer Objective ${i + 1}`,
          capability: `Explain transfer burn ${i + 1}`,
          estimatedMinutes: 20,
          coverage: 'strong',
          assessmentContract: V1_CONTRACT,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: ORDINARY_LEARNER.tokenIdentifier,
          objectiveId,
          sourceSnapshotId,
          coverage: 'strong',
        })
        created.push(objectiveId)
      }
      return created
    })

    const accepted = await owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: blueprint!._id,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'm1-ord-accept-map',
    })
    expect(accepted).toMatchObject({ status: 'accepted' })
    const calibrationVoid = (await t.run(ctx => ctx.db.get(learningVoid!._id)))!
    expect(calibrationVoid).toMatchObject({ status: 'calibration' })

    // Ordinary acceptBlueprintMap creates zero measurement calibration opportunities.
    expect(await t.run(ctx => ctx.db.query('learnAssessmentOpportunities').collect())).toHaveLength(0)

    for (let i = 0; i < 3; i++) {
      const attempt = await owner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: blueprint!._id,
        objectiveId: objectives[i]!,
        expectedBlueprintRecordRevision: accepted.recordRevision,
        expectedVoidRevision: calibrationVoid.revision,
        response: `Cold calibration response ${i + 1} using two tangential burns.`,
        confidence: 4,
        idempotencyKey: `m1-ord-cal-${i + 1}`,
      })
      expect(attempt).toMatchObject({
        result: 'provisionally_known',
        replayed: false,
      })
    }
    expect(fetchSpy).toHaveBeenCalledTimes(3)

    // Idempotent replay succeeds without issuing a duplicate provider dispatch.
    const replayed = await owner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
      blueprintRevisionId: blueprint!._id,
      objectiveId: objectives[0]!,
      expectedBlueprintRecordRevision: accepted.recordRevision,
      expectedVoidRevision: calibrationVoid.revision,
      response: 'Cold calibration response 1 using two tangential burns.',
      confidence: 4,
      idempotencyKey: 'm1-ord-cal-1',
    })
    expect(replayed).toMatchObject({ status: 'completed', replayed: true })
    expect(fetchSpy).toHaveBeenCalledTimes(3)

    const completed = await owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: blueprint!._id,
      expectedBlueprintRecordRevision: accepted.recordRevision,
      expectedVoidRevision: calibrationVoid.revision,
      idempotencyKey: 'm1-ord-complete-cal',
    })
    expect(completed).toMatchObject({ status: 'plan_review' })
    expect(await t.run(ctx => ctx.db.query('masteryAttempts').collect())).toHaveLength(3)

    // Calibrated v2 plan preview survives Journey summary projection so the learner UI renders feasible status cleanly
    // while stripping internal proof digests and workload pins.
    const planVoid = (await t.run(ctx => ctx.db.get(learningVoid!._id)))!
    const previewCreated = await owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: learningVoid!._id,
      blueprintRevisionId: blueprint!._id,
      expectedVoidRevision: planVoid.revision,
      expectedBlueprintRecordRevision: accepted.recordRevision,
      idempotencyKey: 'm1-ord-plan-preview',
      schedulingInput: {
        version: 'learn-v2.schedule-input.v1',
        timezone: 'America/Toronto',
        startLocalDate: '2026-12-15',
        targetLocalDate: null,
        sessionMinutes: 45,
        minRestMinutes: 15,
        availability: [
          { weekday: 1, start: '09:00', end: '17:00' },
          { weekday: 2, start: '09:00', end: '17:00' },
          { weekday: 3, start: '09:00', end: '17:00' },
          { weekday: 4, start: '09:00', end: '17:00' },
          { weekday: 5, start: '09:00', end: '17:00' },
        ],
        blackoutDates: [],
        reviewIntervalsDays: [1, 7],
      },
    })
    expect(previewCreated).toMatchObject({
      status: 'draft',
      feasibility: 'feasible',
      schedulerVersion: 'learn-v2.scheduler.v2',
    })
    const mission = await owner.query(api.learnV2Journey.getMission, { learningVoidId: learningVoid!._id })
    expect(mission?.plan.preview?.schedulerVersion).toBe('learn-v2.scheduler.v2')
    expect(mission?.plan.preview?.feasibility).toBe('feasible')
    expect(mission?.plan.preview?.inputSnapshot).toBeDefined()
    expect(mission?.plan.preview?.resultSnapshot).toBeDefined()
    expect(parseLearnV2PlanResult(mission?.plan.preview?.resultSnapshot)).toMatchObject({ status: 'feasible' })
    const serializedPreview = JSON.stringify(mission?.plan.preview)
    expect(serializedPreview).not.toContain('proofDigest')
    expect(serializedPreview).not.toContain('supportingAttemptId')
    expect(serializedPreview).not.toContain('workloadPins')

    // End-to-end E2E fixture proof: acceptPlanPreview -> executeSessionContentGeneration (using ONLY
    // deterministicLearnV2Completion with zero network fetch!) -> ready session -> startSession -> submitMasteryAttempt.
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('BUDDS_E2E_MODE', 'true')
    vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', 'x'.repeat(32))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'budds-e2e-fixture.v1')
    vi.stubEnv('LEARN_V2_MASTERY_SCORING_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_MASTERY_SCORING_MODEL', 'budds-e2e-fixture.v1')
    const noNetworkFetch = vi.fn((url: unknown, init: unknown) => { throw new Error(`Unexpected real network call in deterministic E2E mode: ${String(url)} body=${String((init as { body?: unknown } | undefined)?.body).slice(0, 400)}`) })
    vi.stubGlobal('fetch', noNetworkFetch)

    const acceptedPlan = await owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: previewCreated._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: planVoid.revision,
      expectedPlanRecordRevision: previewCreated.recordRevision!,
      idempotencyKey: 'm1-ord-accept-plan',
    })
    expect(acceptedPlan).toMatchObject({ status: 'accepted' })

    const genJob = await t.run(async ctx =>
      (await ctx.db.query('learnJobs').collect()).find(row => row.type === 'session_content_generation'))
    expect(genJob).toBeDefined()
    const generated = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      jobId: genJob!._id,
      expectedRevision: genJob!.revision,
    })
    expect(generated.status).toBe('ready')
    expect(noNetworkFetch).not.toHaveBeenCalled()

    const studySessionRow = await t.run(async ctx => await ctx.db.get(genJob!.studySessionId!))
    vi.setSystemTime(studySessionRow!.scheduledStartAt)
    const candidate = await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: learningVoid!._id,
      studySessionId: genJob!.studySessionId!,
    })
    expect(candidate?.status).toBe('ready')
    expect(candidate?.content).toBeTruthy()
    const started = await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: genJob!.studySessionId!,
      expectedSessionRevision: candidate!.sessionRevision,
      expectedContentRevision: candidate!.content!.revision,
      idempotencyKey: 'm1-ord-start-session',
    })
    expect(started).toMatchObject({ status: 'in_progress' })
    const contentAfterStart = await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: genJob!.studySessionId!,
    })
    expect(contentAfterStart, `contentAfterStart=${JSON.stringify(contentAfterStart).slice(0, 800)}`).toBeTruthy()
    expect(JSON.stringify(contentAfterStart)).not.toContain('"version":"learn.teaching-api.v1"')
    expect(Array.isArray((contentAfterStart as { blocks?: unknown[] } | null)?.blocks)).toBe(true)
    expect(((contentAfterStart as { blocks?: unknown[] } | null)?.blocks ?? []).length).toBeGreaterThan(0)

    const startedSessionRow = await t.run(async ctx => await ctx.db.get(genJob!.studySessionId!))
    const acceptedPlanRow = await t.run(async ctx => await ctx.db.get(previewCreated._id as Id<'studyPlanRevisions'>))
    const acceptedBlueprintRow = await t.run(async ctx => await ctx.db.get(acceptedPlanRow!.blueprintRevisionId!))
    // Unbound ordinary learner (no learnAssessmentCatalogs) stays on working v1 session content
    // instead of entering Phase D v2 and deadlocking at retrieval_target_unknown / novelty_uncertain.
    expect((contentAfterStart as { contentVersion?: string } | null)?.contentVersion).not.toBe(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION)
    const masteryResult = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: genJob!.studySessionId!,
      expectedSessionRevision: startedSessionRow!.revision,
      expectedContentRevision: candidate!.content!.revision,
      expectedPlanRecordRevision: acceptedPlanRow!.recordRevision!,
      expectedBlueprintRecordRevision: acceptedBlueprintRow!.recordRevision!,
      response: 'For a new pair of circular orbits, I would apply departure and arrival velocity changes.',
      confidence: 4,
      idempotencyKey: 'm1-ord-mastery-submit',
    })
    expect(masteryResult).toMatchObject({ status: 'completed', scorePercent: 100 })
    expect(noNetworkFetch).not.toHaveBeenCalled()
  }, 30_000)

  test('P1 #1 paired control: ordinary Today mastery succeeds while measurement-backed calibration & session opportunities stay sealed fail-closed', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.scoring).toBe(true)
    stubGatewayEnv()
    const fetchSpy = createSimulatedOpenRouterFetch({ tag: 'ord-mastery' })
    vi.stubGlobal('fetch', fetchSpy)

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(ORDINARY_LEARNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      enabled: true,
    })

    const seeded = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: ORDINARY_LEARNER.tokenIdentifier, name: 'Ordinary Mastery', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', { userId: ORDINARY_LEARNER.tokenIdentifier, folderId, title: 'Ordinary Void', status: 'active', revision: 1, createdAt: BASE_NOW, updatedAt: BASE_NOW })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ORDINARY_LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: BASE_NOW })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: ORDINARY_LEARNER.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 2, status: 'accepted', acceptedAt: BASE_NOW, createdAt: BASE_NOW, updatedAt: BASE_NOW })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', { userId: ORDINARY_LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Ordinary Objective', depth: 'working', assessmentContract: V1_CONTRACT })
      const planId = await ctx.db.insert('studyPlans', { userId: ORDINARY_LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: BASE_NOW })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ORDINARY_LEARNER.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 2, status: 'accepted', acceptedAt: BASE_NOW, blueprintRevisionId, blueprintRecordRevision: 2, timezone: 'UTC', createdAt: BASE_NOW, updatedAt: BASE_NOW })
      await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
      const sessionId = await ctx.db.insert('studySessions', { userId: ORDINARY_LEARNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: 'in_progress', revision: 3, scheduledStartAt: BASE_NOW, timezone: 'UTC', placementKind: 'learning' })
      const contentId = await ctx.db.insert('sessionContent', { userId: ORDINARY_LEARNER.tokenIdentifier, studySessionId: sessionId, studyPlanRevisionId: planRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published', assessmentRubricSnapshot: JSON.stringify(V1_CONTRACT), providerModel: 'openai/gpt-4o-mini', createdAt: BASE_NOW, publishedAt: BASE_NOW })
      await ctx.db.patch(sessionId, { startedSessionContentId: contentId, startedSessionContentRevision: 1 })
      await ctx.db.insert('sessionContentBlocks', { userId: ORDINARY_LEARNER.tokenIdentifier, sessionContentId: contentId, order: 1, kind: 'independent_application', content: 'Apply orbital transfer reasoning.' })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ORDINARY_LEARNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'https://ordinary.example.org/src', canonicalUrl: 'https://ordinary.example.org/src' })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ORDINARY_LEARNER.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://ordinary.example.org/src', contentHash: 'c'.repeat(64), createdAt: BASE_NOW })
      await ctx.db.patch(contentId, { publicSourceAuditStatus: 'web_tracked', publicSourceSnapshotIds: [sourceSnapshotId] })
      await ctx.db.insert('learnObjectiveSources', { userId: ORDINARY_LEARNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong' })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ORDINARY_LEARNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Supported evidence for orbital transfer.', rightsStatus: 'permitted' })
      const claimId = await ctx.db.insert('sessionContentClaims', { userId: ORDINARY_LEARNER.tokenIdentifier, sessionContentId: contentId, order: 0, claim: 'Tangential burns change orbital energy.', verifierVersion: 'v1', confidence: 0.95 })
      await ctx.db.insert('learnClaimSupports', { userId: ORDINARY_LEARNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId: excerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: 'v1', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
      return { voidId, blueprintRevisionId, objectiveId, planId, planRevisionId, sessionId, contentId, sourceSnapshotId }
    })

    // Ordinary non-measurement session mastery completes cleanly under shipped scoring=true.
    const masteryResult = await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: seeded.sessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 2,
      expectedBlueprintRecordRevision: 2,
      response: 'Apply two tangential delta-v burns.',
      confidence: 4,
      idempotencyKey: 'm1-ord-mastery-1',
    })
    expect(masteryResult).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })

    // Paired fail-closed control: once a measurement-backed calibration opportunity exists,
    // legacy calibration reservation & direct commits are rejected and submitCalibrationAttempt
    // stays strictly on the sealed submission path (never falling back to legacy scoring).
    const { saved } = await getLearnMeasurementScorer()
    if (!saved) throw new Error('Expected closed M1 baseline scorer')
    const contractDigest = await privacyDigest(V1_CONTRACT)
    const promptDigest = await privacyDigest('Sealed calibration prompt')
    const supportDigest = await privacyDigest([seeded.sourceSnapshotId])

    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.voidId, { status: 'calibration', revision: 2 })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'sealed-cal-control-case-1',
        scenarioFingerprint: promptDigest,
        solutionFingerprint: promptDigest,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: seeded.voidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: V1_CONTRACT.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: { kind: 'calibration', origin: 'today' },
        evidenceStatus: 'available',
        delayedCheckId: 'sealed-cal-control-1',
        purpose: { kind: 'calibration' },
        assessmentPins: {
          kind: 'calibration',
          caseId,
          promptDigest,
          assessmentContractVersion: V1_CONTRACT.version,
          assessmentContractDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: saved.binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.calibration.v1',
        operationalEligibility: 'eligible',
        openAt: BASE_NOW - 1_000,
        closeAt: BASE_NOW + 60_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: 'learn-v2.response-delivery-pins.v1', confidenceRequested: true },
      })
    })

    await expect(t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'Attempt to bypass sealed calibration.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'bypass-cal-reserve',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    const dummyJobId = await t.run(ctx => ctx.db.insert('learnJobs', {
      userId: ORDINARY_LEARNER.tokenIdentifier,
      learningVoidId: seeded.voidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      type: 'calibration_scoring',
      status: 'running',
      revision: 1,
      idempotencyKey: 'bypass-cal-job',
      requestFingerprint: `sha256:${'f'.repeat(64)}`,
      attempts: 1,
      leaseToken: 'fake-lease',
      leaseExpiresAt: BASE_NOW + 60_000,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW,
    }))
    await expect(t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      idempotencyKey: 'bypass-cal-record',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 4,
      rubricVersion: V1_CONTRACT.version,
      scoringJobId: dummyJobId,
      scoringLeaseToken: 'fake-lease',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    // submitCalibrationAttempt routes strictly through acceptCalibrationSubmission (never falling back to legacy scoring).
    // Without delivery, the sealed path fails closed with invalid/not_delivered and zero provider dispatches or attempts.
    const sealedFetchSpy = vi.fn(() => { throw new Error('Unexpected provider dispatch') })
    vi.stubGlobal('fetch', sealedFetchSpy)
    const sealedCalResult = await owner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'Sealed calibration response stays sealed.',
      confidence: 4,
      idempotencyKey: 'sealed-cal-control-key',
    })
    expect(sealedCalResult).toMatchObject({ status: 'invalid', reasonCode: 'not_delivered' })
    expect(sealedFetchSpy).not.toHaveBeenCalled()
    const calAttempts = await t.run(async ctx =>
      (await ctx.db.query('masteryAttempts').collect()).filter(row => row.kind === 'calibration'))
    expect(calAttempts).toHaveLength(0)

    // Bound session opportunity also blocks legacy beginMasteryScoring / recordMasteryAttempt fail-closed.
    await t.run(async (ctx) => {
      const { _id: _omitId, _creationTime: _omitTime, ...oppFields } = (await ctx.db.query('learnAssessmentOpportunities').first())!
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppFields,
        delayedCheckId: 'sealed-session-control-1',
        purpose: { kind: 'independent_application' },
        contextPins: {
          kind: 'session',
          studyPlanId: seeded.planId,
          studyPlanRevisionId: seeded.planRevisionId,
          planRevision: 1,
          planRecordRevision: 2,
          studySessionId: seeded.sessionId,
          sessionRevision: 3,
          sessionContentId: seeded.contentId,
          contentRevision: 1,
          contentInputDigest: `sha256:${'d'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
        },
      })
    })
    await expect(t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      studySessionId: seeded.sessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 2,
      expectedBlueprintRecordRevision: 2,
      response: 'Attempt to bypass bound session opportunity.',
      confidence: 4,
      idempotencyKey: 'bypass-session-begin',
    })).rejects.toThrow('Saved submission and verified execution receipt required')
  }, 30_000)

  test('P1 #2: bound M1 treatment openIndependentApplication -> acceptMasterySubmission -> scoreMasterySubmission succeeds with sealed proprietary fallback (isOpenWeightR5ScorerCertified=false)', async () => {
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(true)
    expect(INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH.epochId).toBe('learn-v2.m1-closed-beta.epoch.1')

    const { t, owner, openRequest } = await publishAndPrepareBoundM1Application('m1-happy', 'openai/gpt-4o-mini-2024-07-18')
    expect(isLearnOpenWeightRoutingEnabled()).toBe(true)
    expect(isOpenWeightR5ScorerCertified()).toBe(false)

    // 1. Open independent application under the frozen M1 epoch with R5 certification OFF.
    const opened = await owner.mutation(api.learnV2Teaching.openIndependentApplication, openRequest)
    expect(opened.status, JSON.stringify(opened)).toBe('ok')
    if (opened.status !== 'ok' || opened.result.status !== 'opened') {
      throw new Error(`Expected opened independent application: ${JSON.stringify(opened)}`)
    }
    const openedApp = opened.result

    const opp = (await t.run(ctx => ctx.db.get(openedApp.assessmentOpportunityId)))!
    expect(opp.scoringBinding).toMatchObject({
      kind: 'model',
      configurationId: M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID,
      configurationDigest: M1_CLOSED_BETA_BASELINE_SCORER_DIGEST,
      requestedModel: 'openai/gpt-4o-mini',
      scorerVersion: 'learn-v2.mastery-scorer.v1',
    })

    // 2. Accept sealed submission.
    const accepted = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm1-happy-submit-1',
        response: {
          target: { assessmentOpportunityId: openedApp.assessmentOpportunityId },
          expectedRevision: openedApp.revision,
          payload: {
            kind: 'text',
            text: 'No net external force acts across the isolated pod-satellite system. Dividing initial momentum 800 kg m/s by 800 kg total mass yields 1.0 m/s.',
          },
          confidence: 4,
        },
      },
    })
    expect(accepted.status, JSON.stringify(accepted)).toBe('ok')
    if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted mastery submission: ${JSON.stringify(accepted)}`)
    }
    const acceptedSubmissionId = accepted.receipt.submissionId

    // 3. Score sealed submission using the verified proprietary baseline fallback scorer.
    const scored = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: acceptedSubmissionId,
      idempotencyKey: 'm1-happy-score-1',
    })
    expect(scored.status, JSON.stringify(scored)).toBe('ok')
    if (scored.status !== 'ok' || scored.scoring.status !== 'scored') {
      throw new Error(`Expected scored mastery submission: ${JSON.stringify(scored)}`)
    }
    const scoredResult = scored.scoring.result
    expect(scoredResult).toMatchObject({
      scorePercent: 100,
      thresholdPercent: 80,
      feedbackCodes: ['pass'],
    })

    const execution = (await t.run(ctx => ctx.db.query('learnScoringExecutions').first()))!
    expect(execution).toMatchObject({
      outcome: 'validated',
      integrityResult: 'verified',
      allEssentialCriteriaMet: true,
      observedIdentity: {
        status: 'verified',
        requestedScorerModel: 'openai/gpt-4o-mini',
        returnedScorerModel: 'openai/gpt-4o-mini-2024-07-18',
      },
    })
    const attempt = (await t.run(ctx => ctx.db.get(scoredResult.attemptId)))!
    expect(attempt).toMatchObject({
      serverScorePercent: 100,
      requestedScorerModel: 'openai/gpt-4o-mini',
      returnedScorerModel: 'openai/gpt-4o-mini-2024-07-18',
      allEssentialCriteriaMet: true,
      masteryStateAfter: 'independent',
    })
  }, 30_000)

  test('P1 #2 paired controls: uncertified open-weight, arbitrary unreviewed models, prospective resolution, and mismatched returned models all fail closed', async () => {
    // Control A: Inventory stays closed for prospective resolution and arbitrary/tampered bindings.
    const { registry, saved } = await getLearnMeasurementScorer()
    expect(registry.epoch).toBe(M1_CLOSED_BETA_SCORER_EPOCH)
    expect(saved?.binding.configurationId).toBe(M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID)
    expect(() => registry.resolveNew({ kind: 'prospective' })).toThrow('Prospective scorer is unavailable')
    const unmatched = await getLearnMeasurementScorer({
      ...saved!.binding,
      configurationId: 'unreviewed.scorer.v1',
      requestedModel: 'openai/gpt-4.1-unreviewed',
    })
    expect(unmatched.saved).toBeNull()

    // Control B: Uncertified R5 with unset or open-weight LEARN_V2_MASTERY_MODEL stays blocked (never promotes open-weight scorer).
    const { t, owner, published, openRequest } = await publishAndPrepareBoundM1Application('m1-ctrl-block')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', '')
    const blockedEmpty = await owner.mutation(api.learnV2Teaching.openIndependentApplication, openRequest)
    expect(blockedEmpty).toMatchObject({
      status: 'ok',
      result: { status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['baseline_scorer_unavailable'] },
    })

    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'qwen/qwen3-32b')
    const blockedOpenWeight = await owner.mutation(api.learnV2Teaching.openIndependentApplication, {
      ...openRequest,
      idempotencyKey: 'm1-open-app-ctrl-openweight',
    })
    expect(blockedOpenWeight).toMatchObject({
      status: 'ok',
      result: { status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['baseline_scorer_unavailable'] },
    })

    // Control C: Arbitrary unreviewed model outside the closed M1 baseline inventory throws fail-closed.
    vi.stubEnv(LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY, 'false')
    await t.run(ctx => ctx.db.patch(published._id, { providerModel: 'openai/gpt-4.1-unreviewed', modelRoutingVersion: undefined }))
    await expect(owner.mutation(api.learnV2Teaching.openIndependentApplication, {
      ...openRequest,
      idempotencyKey: 'm1-open-app-ctrl-unreviewed',
    })).rejects.toThrow('Published scorer is outside the closed baseline inventory')

    // Control D: Mismatched returned model (downgrade) during scoring fails closed with zero committed masteryAttempts.
    const mismatch = await publishAndPrepareBoundM1Application('m1-ctrl-mismatch', 'openai/gpt-3.5-turbo')
    const opened = await mismatch.owner.mutation(api.learnV2Teaching.openIndependentApplication, mismatch.openRequest)
    if (opened.status !== 'ok' || opened.result.status !== 'opened') {
      throw new Error(`Expected opened application for mismatch control: ${JSON.stringify(opened)}`)
    }
    const accepted = await mismatch.owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm1-mismatch-submit-1',
        response: {
          target: { assessmentOpportunityId: opened.result.assessmentOpportunityId },
          expectedRevision: opened.result.revision,
          payload: { kind: 'text', text: 'Zero net external force; coupled velocity is 1.0 m/s.' },
          confidence: 4,
        },
      },
    })
    if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted submission for mismatch control: ${JSON.stringify(accepted)}`)
    }
    const scored = await mismatch.owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: accepted.receipt.submissionId,
      idempotencyKey: 'm1-mismatch-score-1',
    })
    expect(scored).toMatchObject({
      status: 'ok',
      scoring: {
        status: 'reconciliation_required',
        reasonCodes: ['identity_mismatch'],
      },
    })
    expect(await mismatch.t.run(ctx => ctx.db.query('masteryAttempts').collect())).toHaveLength(0)
  }, 30_000)

  test('Stage B P2: ordinary calibration rejects persisted learn-v2.assessment.v2 objectives and any same-objective learnAssessmentOpportunities row across reserve, dispatch, input, and commit', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.scoring).toBe(true)
    stubGatewayEnv()
    const fetchSpy = vi.fn(() => { throw new Error('Unexpected provider dispatch on sealed calibration boundary') })
    vi.stubGlobal('fetch', fetchSpy)

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(ORDINARY_LEARNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      enabled: true,
    })

    const folderId = await owner.mutation(api.folders.createFolder, { name: 'V2 Calibration Boundary' })
    const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'V2 Calibration Boundary',
      idempotencyKey: 'v2-cal-boundary-void',
    })
    const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: learningVoid!._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'v2-cal-boundary-bp',
    })
    const seeded = await t.run(async (ctx) => {
      const voidId = learningVoid!._id
      const blueprintRevisionId = blueprint!._id
      await ctx.db.patch(voidId, { status: 'calibration', revision: 2, activeBlueprintRevisionId: blueprintRevisionId })
      await ctx.db.patch(blueprintRevisionId, { status: 'accepted', recordRevision: 2, desiredOutcome: 'Prove sealed calibration boundary', desiredDepth: 'working', sourcePolicy: 'web_only', acceptedAt: BASE_NOW })
      const milestoneId = await ctx.db.insert('learnMilestones', { userId: ORDINARY_LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Boundary Milestone' })
      const v2ObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        blueprintRevisionId,
        milestoneId,
        order: 0,
        title: 'Persisted V2 Objective',
        capability: 'Apply momentum conservation',
        depth: 'working',
        coverage: 'strong',
        assessmentContract: V2_CONTRACT,
      })
      const v1ObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        blueprintRevisionId,
        milestoneId,
        order: 1,
        title: 'V1 Objective With Session Opportunity',
        capability: 'Apply transfer orbit reasoning',
        depth: 'working',
        coverage: 'strong',
        assessmentContract: V1_CONTRACT,
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ORDINARY_LEARNER.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'https://boundary.example.org/src', canonicalUrl: 'https://boundary.example.org/src' })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ORDINARY_LEARNER.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://boundary.example.org/src', contentHash: 'e'.repeat(64), createdAt: BASE_NOW })
      await ctx.db.insert('learnSourceExcerpts', { userId: ORDINARY_LEARNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Verified source excerpt for boundary test.', rightsStatus: 'permitted' })
      await ctx.db.insert('learnObjectiveSources', { userId: ORDINARY_LEARNER.tokenIdentifier, objectiveId: v2ObjectiveId, sourceSnapshotId, coverage: 'strong' })
      await ctx.db.insert('learnObjectiveSources', { userId: ORDINARY_LEARNER.tokenIdentifier, objectiveId: v1ObjectiveId, sourceSnapshotId, coverage: 'strong' })
      return { voidId, blueprintRevisionId, v2ObjectiveId, v1ObjectiveId, sourceSnapshotId }
    })

    // Case 1: Persisted learn-v2.assessment.v2 objective without any learnAssessmentOpportunities row
    // is refused fail-closed at reservation, public submitCalibrationAttempt, and commit.
    await expect(t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v2ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'V2 objective must never score on legacy calibration path.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'v2-obj-cal-reserve',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    await expect(owner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v2ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'V2 objective must never score on legacy calibration path.',
      confidence: 4,
      idempotencyKey: 'v2-obj-cal-submit',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    // Case 2: Mid-dispatch mutation to learn-v2.assessment.v2 fails closed before provider dispatch
    // (at markCalibrationScoringDispatched, getCalibrationScoringInput, and recordCalibrationAttempt).
    const reserved = await t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'Valid before mid-dispatch mutation.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'mid-dispatch-v2-check',
    })
    if (reserved.kind !== 'acquired') throw new Error(`Expected acquired reservation: ${JSON.stringify(reserved)}`)
    await t.run(ctx => ctx.db.patch(seeded.v1ObjectiveId, { assessmentContract: V2_CONTRACT }))

    await expect(t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      expectedRevision: reserved.revision,
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    // Force job to running to verify getCalibrationScoringInput & recordCalibrationAttempt also reject V2 independently.
    await t.run(ctx => ctx.db.patch(reserved.jobId, { status: 'running' }))
    await expect(t.query(internal.learnV2MapCalibration.getCalibrationScoringInput, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      response: 'Valid before mid-dispatch mutation.',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    await expect(t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      idempotencyKey: 'mid-dispatch-v2-commit',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 4,
      rubricVersion: V1_CONTRACT.version,
      scoringJobId: reserved.jobId,
      scoringLeaseToken: reserved.leaseToken,
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    // Restore V1 contract on objective and attach a NON-calibration learnAssessmentOpportunities row
    // (independent_application) for the same objective — must refuse BEFORE provider dispatch.
    const { saved } = await getLearnMeasurementScorer()
    if (!saved) throw new Error('Expected closed M1 baseline scorer')
    const contractDigest = await privacyDigest(V1_CONTRACT)
    const promptDigest = await privacyDigest('Non-calibration session prompt')
    const supportDigest = await privacyDigest([seeded.sourceSnapshotId])
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.v1ObjectiveId, { assessmentContract: V1_CONTRACT })
      const planId = await ctx.db.insert('studyPlans', { userId: ORDINARY_LEARNER.tokenIdentifier, learningVoidId: seeded.voidId, revision: 1, createdAt: BASE_NOW })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ORDINARY_LEARNER.tokenIdentifier, studyPlanId: planId, learningVoidId: seeded.voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId: seeded.blueprintRevisionId, blueprintRecordRevision: 2, timezone: 'UTC', feasibility: 'feasible', createdAt: BASE_NOW })
      const sessionId = await ctx.db.insert('studySessions', { userId: ORDINARY_LEARNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: seeded.v1ObjectiveId, status: 'ready', revision: 1, scheduledStartAt: BASE_NOW, scheduledEndAt: BASE_NOW + 1_800_000 })
      const contentId = await ctx.db.insert('sessionContent', { userId: ORDINARY_LEARNER.tokenIdentifier, studySessionId: sessionId, studyPlanRevisionId: planRevisionId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.v1ObjectiveId, revision: 1, status: 'published', assessmentRubricSnapshot: JSON.stringify(V1_CONTRACT), createdAt: BASE_NOW, publishedAt: BASE_NOW })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        caseKey: 'non-cal-opp-case-1',
        scenarioFingerprint: promptDigest,
        solutionFingerprint: promptDigest,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        userId: ORDINARY_LEARNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: seeded.voidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.v1ObjectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: V1_CONTRACT.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: planId,
          studyPlanRevisionId: planRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: sessionId,
          sessionRevision: 1,
          sessionContentId: contentId,
          contentRevision: 1,
          contentInputDigest: `sha256:${'d'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'non-cal-opp-check-1',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: V1_CONTRACT.version,
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: saved.binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.application.v1',
        operationalEligibility: 'eligible',
        openAt: BASE_NOW - 1_000,
        closeAt: BASE_NOW + 60_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: 'learn-v2.response-delivery-pins.v1', confidenceRequested: true },
      })
    })

    await expect(t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'Must refuse before provider dispatch when same objective has any opportunity.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'non-cal-opp-reserve',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    await expect(t.query(internal.learnV2MapCalibration.getCalibrationScoringInput, {
      tokenIdentifier: ORDINARY_LEARNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      response: 'Must refuse before provider dispatch when same objective has any opportunity.',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    await expect(owner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.v1ObjectiveId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 2,
      response: 'Must refuse before provider dispatch when same objective has any opportunity.',
      confidence: 4,
      idempotencyKey: 'non-cal-opp-submit',
    })).rejects.toThrow('Saved submission and verified execution receipt required')

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await t.run(ctx => ctx.db.query('masteryAttempts').collect())).toHaveLength(0)
  }, 30_000)
})
