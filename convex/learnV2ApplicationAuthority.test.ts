/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import { LEARN_V2_MASTERY_TRANSITION_VERSION, addCalendarDays, localDateAt } from '../shared/learn-v2-mastery'
import {
  LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
} from '../shared/learn-v2-mastery-v2'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, LEARN_V2_VALIDITY_POLICY_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import {
  masteryScopeKey,
  readScopedCalibrationRevocationState,
  readScopedMasteryProofStatus,
  readScopedMasteryReadinessRecord,
} from './lib/learnV2MasteryScope'
import {
  bumpVoidReplacementGuardRevision,
  readRevisionReplacementBlockers,
} from './lib/learnV2RevisionReplacement'
import {
  registerCalibrationScoringProtectedWork,
  settleCalibrationScoringProtectedWork,
} from './learnV2Mastery'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import { getLearnMeasurementScorer } from './lib/learnV2MeasurementScorerInventory'
import { prepareSavedLearnModelScoring } from './lib/learnV2MeasurementScoring'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { baselineMasteryScoringArtifacts } from '../server/utils/learn-v2-mastery-scorer'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  scoring: false,
  delivery: false,
  scorer: null as { registry: Awaited<ReturnType<typeof createLearnScorerRegistry>>, saved: Awaited<ReturnType<typeof sealLearnScorerConfiguration>> | null } | null,
}))

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => {
    if (!flags.scorer) {
      const def = {
        configurationId: 'd4.test.scorer.v1',
        configurationVersion: 'd4.test.scorer.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'openai/gpt-4o-mini',
        endpoint: null,
        identity: {
          mappingVersion: 'd4.identity.v1',
          canonicalModel: 'openai/gpt-4o-mini',
          family: 'gpt-4o',
          snapshotAssurance: 'documented_snapshot' as const,
          verifiedReturnedModels: ['openai/gpt-4o-mini'],
        },
      }
      const sealed = await sealLearnScorerConfiguration(def)
      const registry = await createLearnScorerRegistry({
        epoch: 'd4.test.epoch.v1',
        configurations: [{ definition: def, expectedDigest: sealed.binding.configurationDigest }],
        legacyAllowlist: [def.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved: sealed }
    }
    return flags.scorer
  },
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return flags.hasEpochs
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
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
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() {
        return flags.responses
      },
      get scoring() {
        return flags.scoring
      },
      get delivery() {
        return flags.delivery
      },
    },
  }
})

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|d4-owner', name: 'D4 Owner' }
const NOW = 1_800_000_000_000
const TIMEZONE = 'America/Toronto'

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer directly from the accepted source evidence.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'core_reasoning', description: 'Core reasoning matches evidence.', weightPercent: 60 },
    { key: 'boundary_check', description: 'Handles boundary condition.', weightPercent: 20 },
    { key: 'edge_precision', description: 'Precise edge justification.', weightPercent: 20 },
  ],
}
const RUBRIC_JSON = JSON.stringify(ASSESSMENT_CONTRACT)
const WORKED_EXAMPLE_A = 'Worked example A: A store packs 4 boxes with 6 apples each, giving 24 apples total.'
const FADED_PRACTICE_P = 'Faded practice P: A gardener plants 5 rows with 3 tulips each. Complete step 2.'
const DISTINCT_CASE_B = 'Independent application B: A lab prepares 7 trays with 9 vials each. Compute total vials and justify.'
const PARAPHRASE_CASE_A = 'A store packs 4 boxes with 6 apples each giving 24 apples total.'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function canonicalDigest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function enablePhaseD(canvas = true) {
  flags.hasEpochs = true
  flags.phaseDAdmission = true
  flags.phaseDCanvasAdmission = canvas
  flags.responses = true
  flags.scoring = true
  flags.delivery = true
}

function disablePhaseD() {
  flags.hasEpochs = false
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
  flags.responses = false
  flags.scoring = false
  flags.delivery = false
}

afterEach(() => {
  disablePhaseD()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

type SeedOptions = {
  prospective?: boolean
  historyCompleteness?: 'prospective_complete' | 'unknown'
  noveltyDecision?: 'pass' | 'reject' | 'missing'
  formativeCommitted?: boolean
  withPrerequisite?: 'none' | 'missing' | 'independent_unassisted' | 'calibration_only'
  initialMasteryState?: 'unseen' | 'learning' | 'guided' | 'independent' | 'retained' | 'provisionally_known'
  initialFirstIndependentLocalDate?: string
  initialReadinessQualified?: boolean
  workloadTreatment?: 'standard' | 'calibration_compact'
  planFeasibility?: 'feasible' | 'infeasible'
  includeCanvasActivity?: boolean
  applicationPrompt?: string
  caseKeyB?: string
  caseKeyA?: string
}

async function seedPhaseDFixture(options: SeedOptions = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.useFakeTimers()
  vi.setSystemTime(NOW)

  const prospective = options.prospective ?? true
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
  if (options.includeCanvasActivity) {
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  }

  const caseKeyA = options.caseKeyA ?? 'case:worked-example-a'
  const caseKeyB = options.caseKeyB ?? 'case:independent-app-b'
  const applicationPrompt = options.applicationPrompt ?? DISTINCT_CASE_B

  const ids = await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'D4 Folder', documentCount: 0 })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'D4 Void',
      status: 'active',
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 2,
      status: 'accepted',
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    if (prospective) {
      await bumpVoidReplacementGuardRevision(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: voidId,
        eventKind: 'initialized',
        trackingMode: 'indexed_v1',
        now: NOW,
      })
    }

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 1,
      title: 'Equal Groups Mastery',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: ASSESSMENT_CONTRACT,
    })

    let prereqObjectiveId: Id<'learnObjectives'> | null = null
    if (options.withPrerequisite && options.withPrerequisite !== 'none') {
      prereqObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        order: 0,
        title: 'Counting Prerequisite',
        depth: 'working',
        estimatedMinutes: 20,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        prerequisiteObjectiveId: prereqObjectiveId,
      })
      if (options.withPrerequisite === 'independent_unassisted') {
        const prereqAttemptId = await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: prereqObjectiveId,
          kind: 'independent_application',
          attemptedAt: NOW - 86_400_000,
          idempotencyKey: 'prereq-proof-attempt',
          requestFingerprint: await canonicalDigest('prereq'),
          serverScorePercent: 90,
          usedHint: false,
          usedReveal: false,
          masteryStateBefore: 'learning',
          masteryStateAfter: 'independent',
          masteryRecordRevision: 1,
          result: 'independent',
        })
        await ctx.db.insert('masteryRecords', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: prereqObjectiveId,
          scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, prereqObjectiveId),
          state: 'independent',
          recordRevision: 1,
          readinessAttemptId: prereqAttemptId,
          lastAttemptId: prereqAttemptId,
          firstIndependentPassAt: NOW - 86_400_000,
          firstIndependentLocalDate: localDateAt(NOW - 86_400_000, TIMEZONE),
          firstIndependentTimezone: TIMEZONE,
          updatedAt: NOW - 86_400_000,
        })
      }
      else if (options.withPrerequisite === 'calibration_only') {
        const calAttemptId = await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: prereqObjectiveId,
          kind: 'calibration',
          attemptedAt: NOW - 86_400_000,
          idempotencyKey: 'prereq-cal-attempt',
          requestFingerprint: await canonicalDigest('prereq-cal'),
          serverScorePercent: 95,
          usedHint: false,
          usedReveal: false,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'provisionally_known',
          masteryRecordRevision: 1,
          result: 'provisionally_known',
        })
        await ctx.db.insert('masteryRecords', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: prereqObjectiveId,
          scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, prereqObjectiveId),
          state: 'provisionally_known',
          recordRevision: 1,
          lastAttemptId: calAttemptId,
          updatedAt: NOW - 86_400_000,
        })
      }
    }

    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 2,
      revision: 1,
      recordRevision: 3,
      status: 'accepted',
      feasibility: options.planFeasibility ?? 'feasible',
      timezone: TIMEZONE,
      createdAt: NOW,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 4,
      scheduledStartAt: NOW,
      scheduledEndAt: NOW + 1_800_000,
      timezone: TIMEZONE,
      placementKind: 'learning',
      assistanceRevision: 0,
      ...(options.workloadTreatment ? {
        workloadTreatment: options.workloadTreatment,
        originalEstimatedMinutes: 30,
        effectiveDurationMinutes: options.workloadTreatment === 'calibration_compact' ? 15 : 30,
      } : {}),
      ...(prospective ? {
        formativeStageState: {
          stage: 'practice' as const,
          retrieval: options.formativeCommitted === false ? 'open' as const : 'released' as const,
          prediction: 'na' as const,
          practice: options.formativeCommitted === false ? 'open' as const : 'released' as const,
          teachBack: 'seal_wait' as const,
          sealed: false,
        },
        teachingPurpose: 'first_lesson' as const,
      } : {}),
    })

    const contentInputDigest = await canonicalDigest({ sessionId, rev: 1 })
    const generatorVersion = 'learn-v2.session-content.v2'
    const contentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId: planRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 5,
      status: 'published',
      inputDigest: contentInputDigest,
      generatorVersion,
      assessmentRubricSnapshot: RUBRIC_JSON,
      providerModel: 'openai/gpt-4o-mini',
      ...(prospective ? {
        contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        teachingAvailability: 't0_backed' as const,
        assessmentEligibility: 'eligible_t0' as const,
        hasLearnerBriefDependencies: true,
      } : {}),
      createdAt: NOW,
      publishedAt: NOW,
    })
    await ctx.db.patch(sessionId, { startedSessionContentId: contentId, startedSessionContentRevision: 5 })

    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 1,
      kind: 'worked_example',
      content: WORKED_EXAMPLE_A,
      ...(prospective ? { caseAlias: caseKeyA, caseRole: 'worked_example_a' as const, surfaceRole: 'worked_example_body' as const } : {}),
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 2,
      kind: 'faded_example',
      content: FADED_PRACTICE_P,
      ...(prospective ? { caseAlias: 'case:faded-p', caseRole: 'faded_practice_p' as const, surfaceRole: 'practice_prompt' as const } : {}),
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 3,
      kind: 'independent_application',
      content: applicationPrompt,
      ...(prospective ? { caseAlias: caseKeyB, caseRole: 'independent_application_b' as const, surfaceRole: 'independent_application_prompt' as const } : {}),
    })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'd4-source',
    })
    const sourceId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: NOW,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId: sourceId,
      coverage: 'strong',
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: sourceId,
      locator: 'paragraph:1',
      excerpt: 'Equal groups multiplication counts total items by multiplying group count by items per group.',
      rightsStatus: 'permitted',
    })
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 1,
      claim: 'Total items in equal groups equals number of groups times group size.',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
    })
    const supportId = await ctx.db.insert('learnClaimSupports', {
      userId: OWNER.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceExcerptId: excerptId,
      sourceSnapshotId: sourceId,
      entailment: 'entailed',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })

    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      instrumentationEpoch: 'd4-test-epoch.v1',
      historyCompleteness: options.historyCompleteness ?? 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: options.historyCompleteness === 'unknown' ? '' : 'watermark:d4:v1',
      createdAt: NOW,
    })

    const contractDigest = await canonicalDigest(ASSESSMENT_CONTRACT)
    const fpA = await normalizedInstructionalCaseFingerprints(WORKED_EXAMPLE_A, WORKED_EXAMPLE_A)
    const caseAId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: caseKeyA,
      usageClass: 'unknown',
      scenarioFingerprint: fpA.scenarioFingerprint,
      solutionFingerprint: fpA.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: NOW,
    })

    const fpB = await normalizedInstructionalCaseFingerprints(applicationPrompt, applicationPrompt)
    const caseBId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: caseKeyB,
      usageClass: 'unknown',
      scenarioFingerprint: fpB.scenarioFingerprint,
      solutionFingerprint: fpB.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: NOW,
    })

    if (options.noveltyDecision !== 'missing') {
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        subject: { kind: 'case', caseId: caseBId },
        subjectRevision: 1,
        subjectDigest: fpB.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: options.noveltyDecision ?? 'pass',
        reasonCode: options.noveltyDecision === 'reject' ? 'paraphrase_collision' : 'novel_verified',
        validatorVersion: 'novelty-verifier.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpB.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpA.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(caseBId, { identityValidationId: validationId, usageClass: 'instructional' })
    }

    let initialProofAttemptId: Id<'masteryAttempts'> | null = null
    if (options.initialMasteryState && options.initialMasteryState !== 'unseen') {
      const firstDate = options.initialFirstIndependentLocalDate ?? localDateAt(NOW - 10 * 86_400_000, TIMEZONE)
      const isQualifying = options.initialReadinessQualified ?? (options.initialMasteryState === 'independent' || options.initialMasteryState === 'retained')
      initialProofAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        kind: options.initialMasteryState === 'provisionally_known' ? 'calibration' : 'independent_application',
        attemptedAt: NOW - 10 * 86_400_000,
        idempotencyKey: 'initial-proof-attempt',
        requestFingerprint: await canonicalDigest('initial-proof'),
        serverScorePercent: isQualifying || options.initialMasteryState === 'provisionally_known' ? 92 : 60,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'learning',
        masteryStateAfter: options.initialMasteryState,
        masteryRecordRevision: 1,
        result: options.initialMasteryState,
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, blueprintRevisionId, objectiveId),
        state: options.initialMasteryState,
        recordRevision: 1,
        ...(isQualifying ? {
          readinessAttemptId: initialProofAttemptId,
          firstIndependentPassAt: NOW - 10 * 86_400_000,
          firstIndependentLocalDate: firstDate,
          firstIndependentTimezone: TIMEZONE,
        } : {}),
        ...(options.initialMasteryState === 'provisionally_known' ? { schedulingPriority: 'deprioritized' as const } : {}),
        lastAttemptId: initialProofAttemptId,
        lastAttemptAt: NOW - 10 * 86_400_000,
        updatedAt: NOW - 10 * 86_400_000,
      })
    }

    let canvasThreadId: Id<'learningThreads'> | null = null
    let canvasActivityId: Id<'learningThreadActivities'> | null = null
    if (options.includeCanvasActivity) {
      canvasThreadId = await ctx.db.insert('learningThreads', {
        userId: OWNER.tokenIdentifier,
        originalNeed: 'Master equal groups',
        intent: 'master',
        availableTime: '15',
        authorityKind: 'v2_mission',
        learningVoidId: voidId,
        sourceScope: { kind: 'folder', sourceId: String(folderId) },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      canvasActivityId = await ctx.db.insert('learningThreadActivities', {
        userId: OWNER.tokenIdentifier,
        threadId: canvasThreadId,
        activityId: 'canvas-act-d4',
        boundaryOrdinal: 1,
        planRevision: 1,
        activityClass: 'factual',
        status: 'started',
        planVersion: 'learn-adaptive.activity-plan.v1',
        replayVersion: 'learn-adaptive.activity-replay.v1',
        contractVersion: 'learn-adaptive.activity-contract.v1',
        rendererVersion: 'learn-adaptive.renderer.v1',
        validationVersion: 'learn-adaptive.primitive-validation.v1',
        sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
        fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
        intent: 'master',
        objectiveId,
        purpose: 'Apply equal groups.',
        reasonCode: 'd4_canvas_application',
        primitivePlan: [],
        requiredAction: { kind: 'submit_response', label: 'Submit' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
        fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Continue.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
        accessibilityMetadata: { heading: 'Apply', instructions: 'Answer.', focusTargetTestId: 'target', liveRegionMode: 'polite' },
        learningVoidId: voidId,
        blueprintRevisionId,
        sessionContentId: contentId,
        evidenceReferences: [{
          claimId,
          supportId,
          sourceSnapshotId: sourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceEffectiveStatus: 'user_accepted',
          verifierVersion: 'test.verifier.v1',
          integrityState: 'accepted',
        }],
        generationInputs: { sessionContentRevision: 5, sessionContentInputDigest: contentInputDigest, generatorVersion },
        decisionInputs: {
          intentRevision: 1,
          routerVersion: 'v1',
          availableTime: '15',
          sourceState: 'ready',
          sourceInputs: [{ sourceSnapshotId: String(sourceId), effectiveStatus: 'user_accepted', recordRevision: 1 }],
          priorActivityId: null,
          priorAttemptId: null,
          priorOutcome: null,
          assistance: 'none',
          confidence: 4,
        },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: contentInputDigest,
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.patch(canvasThreadId, { currentActivityId: canvasActivityId })
    }

    return {
      folderId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      prereqObjectiveId,
      planId,
      planRevisionId,
      sessionId,
      contentId,
      sourceId,
      excerptId,
      claimId,
      supportId,
      catalogId,
      caseAId,
      caseBId,
      caseKeyA,
      caseKeyB,
      initialProofAttemptId,
      canvasThreadId,
      canvasActivityId,
    }
  })

  return { t, owner, ids }
}

async function sealAndScoreOpportunity(
  t: TestConvex<typeof schema>,
  owner: ReturnType<TestConvex<typeof schema>['withIdentity']>,
  opportunityId: Id<'learnAssessmentOpportunities'>,
  options: {
    expectedRevision: number
    responseText?: string
    scorePercent: number
    misconceptionTags?: string[]
    idempotencyKey?: string
  },
) {
  const receipt = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
    submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: options.idempotencyKey ?? `submit_${String(opportunityId)}_rev${options.expectedRevision}`,
      response: {
        target: { assessmentOpportunityId: opportunityId },
        expectedRevision: options.expectedRevision,
        payload: { kind: 'text', text: options.responseText ?? '7 trays x 9 vials = 63 vials total.' },
        confidence: 4,
      },
    },
  })
  expect(receipt.kind).toBe('accepted')
  if (receipt.kind !== 'accepted') throw new Error(`Expected accepted, got ${receipt.kind}`)

  const submissionId = receipt.submissionId
  const reservation = await owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
    tokenIdentifier: OWNER.tokenIdentifier,
    submissionId,
  })
  expect(reservation.kind).toBe('acquired')
  if (reservation.kind !== 'acquired') throw new Error(`Expected acquired, got ${reservation.kind}`)

  const input = await owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
    tokenIdentifier: OWNER.tokenIdentifier,
    submissionId,
  })
  const leaseIdentityHash = await privacyDigest(reservation.leaseToken)
  const criterionResults = options.scorePercent >= 100
    ? [
        { key: 'core_reasoning', awarded: true },
        { key: 'boundary_check', awarded: true },
        { key: 'edge_precision', awarded: true },
      ]
    : options.scorePercent >= 80
      ? [
          { key: 'core_reasoning', awarded: true },
          { key: 'boundary_check', awarded: true },
          { key: 'edge_precision', awarded: false },
        ]
      : [
          { key: 'core_reasoning', awarded: false },
          { key: 'boundary_check', awarded: true },
          { key: 'edge_precision', awarded: false },
        ]

  const binding = input.response.scoringBinding
  if (binding.kind !== 'model') throw new Error('Expected model scoring binding')
  const { registry } = await getLearnMeasurementScorer(binding)
  const verifiedAlias = registry.identityPolicy.verifiedModelAliases[0]?.returnedModel ?? binding.requestedModel
  vi.stubEnv('OPENROUTER_API_KEY', 'd4-test-key')
  vi.stubEnv('CF_ACCOUNT_ID', 'd4-test-account')
  vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'd4-test-gateway')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    id: `resp-${String(submissionId)}`,
    model: verifiedAlias,
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: JSON.stringify({
          criterionResults,
          misconceptionTags: options.misconceptionTags ?? [],
        }),
      },
    }],
    usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
    openrouter_metadata: {
      requested: binding.requestedModel,
      strategy: 'direct',
      attempt: 1,
      endpoints: { available: [{ provider: 'OpenRouter Test', model: verifiedAlias, selected: true }] },
      pipeline: [],
    },
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))

  const { service, prepared } = await prepareSavedLearnModelScoring(input, {
    dispatchedAt: Date.now(),
    dispatchOrdinal: (input.job.attempts ?? 0) + 1,
    leaseIdentityHash,
  })

  const executionId = await owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
    tokenIdentifier: OWNER.tokenIdentifier,
    submissionId,
    receiptJson: JSON.stringify(prepared.receipt),
  })

  const dispatchedResult = await service.dispatch(prepared)
  const recorded = await owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
    tokenIdentifier: OWNER.tokenIdentifier,
    executionId,
    resultJson: JSON.stringify(dispatchedResult),
  })
  expect(recorded).toBe(true)

  const attemptId = await owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
    tokenIdentifier: OWNER.tokenIdentifier,
    submissionId,
    executionId,
  })
  return { submissionId, executionId, attemptId, leaseToken: reservation.leaseToken }
}

describe('D4: Application assistance and mastery-proof authority (#453)', () => {
  test('default-off Phase D controls return deterministic unavailable with zero writes, and master gate blocks Canvas', async () => {
    const { t, owner, ids } = await seedPhaseDFixture()
    const fakeOppId = await t.run(async (ctx) => {
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      return await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.planId,
          studyPlanRevisionId: ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: ids.sessionId,
          sessionRevision: 4,
          sessionContentId: ids.contentId,
          contentRevision: 5,
          contentInputDigest: await canonicalDigest({ sessionId: ids.sessionId, rev: 1 }),
          generatorVersion: 'learn-v2.session-content.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'off-gate-opp',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: ids.caseBId,
          promptDigest: await canonicalDigest(DISTINCT_CASE_B),
          rubricVersion: ASSESSMENT_CONTRACT.version,
          rubricDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await canonicalDigest([[ids.supportId, ids.sourceId, 'test.verifier.v1']]),
        },
        scoringBinding: binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        operationalEligibility: 'eligible',
        openAt: NOW,
        closeAt: NOW + 86_400_000,
        checkSequence: 0,
        originalSlot: true,
      })
    })

    // Both flags off (production default):
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'off_open_00000001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      studySessionId: ids.sessionId,
      code: 'phase_d_progression_disabled',
      reasonCodes: ['phase_d_progression_disabled'],
    })

    expect(await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      studySessionId: ids.sessionId,
      reasonCode: 'phase_d_progression_disabled',
    })

    expect(await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'off_help_00000001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: ids.caseKeyA,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      reasonCode: 'phase_d_progression_disabled',
    })

    expect(await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: fakeOppId,
      expectedRevision: 1,
      disposition: 'final_unscored_excluded',
      reasonCode: 'operator_cleanup',
      idempotencyKey: 'off_term_00000001',
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      assessmentOpportunityId: fakeOppId,
      reasonCode: 'phase_d_progression_disabled',
    })

    // Master flag off blocks Canvas even if phaseDCanvasAdmission is true:
    flags.hasEpochs = true
    flags.phaseDAdmission = false
    flags.phaseDCanvasAdmission = true
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'off_canvas_00001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'canvas',
    })).toMatchObject({
      status: 'unavailable',
      code: 'phase_d_progression_disabled',
    })
  })

  test('A -> B clean flow: withholds prompt before grant, teaching A does not assist distinct B, establishes readiness proof, dedupes score, and settles protected work', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({ withPrerequisite: 'independent_unassisted' })

    // 1. Prompt is withheld before openIndependentApplication grant.
    const beforeGrant = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      flow: 'today',
    })
    expect(beforeGrant).toEqual({
      status: 'withheld',
      studySessionId: ids.sessionId,
      reasonCode: 'delivery_grant_required',
    })

    // 2. Studying worked example A during teaching episode does NOT assist distinct application B.
    const teachingA = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'teach_example_a_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: ids.caseKeyA,
      flow: 'today',
    })
    expect(teachingA).toMatchObject({
      status: 'teaching_exposure_only',
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      caseRef: ids.caseKeyA,
      affectsLaterDistinctApplication: false,
    })

    // Session-wide legacy help flags remain untouched!
    const sessionAfterTeaching = await t.run(ctx => ctx.db.get(ids.sessionId))
    expect(sessionAfterTeaching?.substantiveHintUsedAt).toBeUndefined()
    expect(sessionAfterTeaching?.answerRevealedAt).toBeUndefined()

    // 3. Open distinct application B transactionally.
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_b_00001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'teaching:episode:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('Expected opened')
    expect(opened.replayed).toBe(false)
    expect(opened.policyVersion).toBe(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION)
    expect(opened.priorTeachingExposureIds).toHaveLength(1)

    // Replay returns same opportunity and delivery grant with zero duplicate side effects.
    const replayedOpen = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_b_00001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'teaching:episode:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(replayedOpen).toEqual({ ...opened, replayed: true })

    // Protected work blocks revision replacement while open!
    const blockersWhileOpen = await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'plan_reflow',
    }))
    expect(blockersWhileOpen.status).toBe('blocked')
    expect(blockersWhileOpen.blockingReferences.some(ref => ref.kind === 'protected_work' && ref.workKind === 'opened_assessment')).toBe(true)

    // 4. Prompt is exposed ONLY AFTER grant.
    const afterGrant = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    })
    expect(afterGrant).toMatchObject({
      status: 'available',
      assessmentOpportunityId: opened.assessmentOpportunityId,
      deliveryGrantId: opened.deliveryGrantId,
      prompt: DISTINCT_CASE_B,
      caseId: ids.caseBId,
    })

    // 5. Seal and score pass (>= 80%).
    const { submissionId, executionId, attemptId } = await sealAndScoreOpportunity(t, owner, opened.assessmentOpportunityId, {
      expectedRevision: opened.revision,
      scorePercent: 100,
    })

    // Verify frozen submission snapshot is unassisted under v2 opportunity policy.
    const responseRow = await t.run(ctx => ctx.db.get(submissionId))
    expect(responseRow?.assistanceSnapshot.policyVersion).toBe(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION)
    expect(responseRow?.assistanceSnapshot.state).toBe('unassisted')
    expect(responseRow?.assistanceSnapshot.substantiveHintUsedAt).toBeNull()
    expect(responseRow?.assistanceSnapshot.answerRevealedAt).toBeNull()

    // Verify mastery record earned Independent, established readinessAttemptId, anchored firstIndependentLocalDate.
    const proof = await t.run(ctx => readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    expect(proof.satisfied).toBe(true)
    expect(proof.record?.state).toBe('independent')
    expect(proof.record?.readinessAttemptId).toBe(attemptId)
    expect(proof.record?.firstIndependentLocalDate).toBe(localDateAt(NOW, TIMEZONE))
    expect(proof.record?.firstIndependentPassAt).toBe(NOW)

    // Verify masteryAttempt carries v2 transition and no conflicting v1 fields.
    const attemptRow = await t.run(ctx => ctx.db.get(attemptId))
    expect(attemptRow?.masteryTransitionV2).toMatchObject({
      version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
      event: 'independent_pass',
      readinessAttemptAction: 'establish',
    })
    expect(attemptRow?.masteryTransitionVersion).toBeUndefined()
    expect(attemptRow?.assistancePolicyVersion).toBe(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION)
    expect(attemptRow?.priorInstructionPin?.version).toBe(LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION)

    // Verify protected work is settled (plan replacement allowed; blueprint replacement still sees earned retained_check obligation).
    const planBlockersAfterScore = await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'plan_reflow',
    }))
    expect(planBlockersAfterScore.status).toBe('allowed')
    const blueprintBlockersAfterScore = await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'blueprint_replacement',
    }))
    expect(blueprintBlockersAfterScore.status).toBe('blocked')
    expect(blueprintBlockersAfterScore.blockingReferences.some(ref => ref.kind === 'earned_obligation')).toBe(true)

    // Verify durable earned retained_check obligation was created.
    const obligations = await t.run(ctx => ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', ids.voidId))
      .take(10))
    expect(obligations.some(o => o.obligationKind === 'retained_check' && o.basisAttemptId === attemptId)).toBe(true)

    // Verify exactly one scored effect under commit replay.
    const replayCommit = await owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId,
      executionId,
    })
    expect(replayCommit).toBe(attemptId)
    const allAttempts = await t.run(ctx => ctx.db.query('masteryAttempts')
      .withIndex('by_userId_and_objectiveId_and_attemptedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('objectiveId', ids.objectiveId))
      .take(10))
    expect(allAttempts).toHaveLength(1)
  })

  test('denies opening when formative tasks uncommitted, prerequisites unready, same-case/paraphrase exposed, or novelty unknown', async () => {
    enablePhaseD()

    // 1. Uncommitted formative tasks -> teaching_not_closed.
    const uncommitted = await seedPhaseDFixture({ formativeCommitted: false })
    const resFormative = await uncommitted.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_formative_01',
      studySessionId: uncommitted.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: uncommitted.ids.caseKeyB,
      flow: 'today',
    })
    expect(resFormative).toMatchObject({ status: 'blocked', code: 'teaching_not_closed' })

    // 2. Unready prerequisite (calibration_only does NOT satisfy proof!) -> prerequisites_not_ready.
    const badPrereq = await seedPhaseDFixture({ withPrerequisite: 'calibration_only' })
    const resPrereq = await badPrereq.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_prereq_0001',
      studySessionId: badPrereq.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: badPrereq.ids.caseKeyB,
      flow: 'today',
    })
    expect(resPrereq).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // 3. Same-case alias collision against worked example A -> case_exposed.
    const sameCase = await seedPhaseDFixture({ caseKeyB: 'case:worked-example-a', caseKeyA: 'case:worked-example-a' })
    const resSameCase = await sameCase.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_samecase_01',
      studySessionId: sameCase.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: 'case:worked-example-a',
      flow: 'today',
    })
    expect(resSameCase).toMatchObject({ status: 'blocked', code: 'case_exposed' })

    // 4. Paraphrase rejected by novelty validation -> case_paraphrase_exposed.
    const paraphrase = await seedPhaseDFixture({ noveltyDecision: 'reject' })
    const resParaphrase = await paraphrase.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_paraphrase1',
      studySessionId: paraphrase.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: paraphrase.ids.caseKeyB,
      flow: 'today',
    })
    expect(resParaphrase).toMatchObject({ status: 'blocked', code: 'case_paraphrase_exposed' })

    // 5. Prompt matching worked example A text -> case_paraphrase_exposed.
    const promptMatch = await seedPhaseDFixture({ applicationPrompt: PARAPHRASE_CASE_A })
    const resPromptMatch = await promptMatch.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_promptmatch',
      studySessionId: promptMatch.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: promptMatch.ids.caseKeyB,
      flow: 'today',
    })
    expect(resPromptMatch).toMatchObject({ status: 'blocked', code: 'case_paraphrase_exposed' })

    // 6. Unknown novelty (incomplete catalog OR missing validation) -> novelty_uncertain.
    const unknownHistory = await seedPhaseDFixture({ historyCompleteness: 'unknown' })
    const resUnknownHist = await unknownHistory.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_unknown_h01',
      studySessionId: unknownHistory.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: unknownHistory.ids.caseKeyB,
      flow: 'today',
    })
    expect(resUnknownHist).toMatchObject({ status: 'blocked', code: 'novelty_uncertain' })

    const missingValidation = await seedPhaseDFixture({ noveltyDecision: 'missing' })
    const resMissingVal = await missingValidation.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'deny_unknown_v01',
      studySessionId: missingValidation.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: missingValidation.ids.caseKeyB,
      flow: 'today',
    })
    expect(resMissingVal).toMatchObject({ status: 'blocked', code: 'novelty_uncertain' })
  })

  test('redisplaying substantive support during open B marks B assisted, caps mastery at Guided, and serializes help/submit races + two tabs', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({ includeCanvasActivity: true })

    // Two routes (Today vs Canvas) racing openIndependentApplication serialize cleanly:
    const openToday = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'race_open_today1',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(openToday.status).toBe('opened')
    if (openToday.status !== 'opened') throw new Error('Expected opened')

    // Second tab (Canvas) with stale revision is blocked cleanly (zero second opportunity).
    const openCanvasStale = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'race_open_canvas',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'canvas',
    })
    expect(openCanvasStale).toMatchObject({ status: 'blocked', code: 'stale_revision' })

    // Even with updated session revision (5), an open opportunity already exists -> blocked cleanly.
    const openCanvasDup = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'race_open_canva2',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'canvas',
    })
    expect(openCanvasDup).toMatchObject({ status: 'blocked', code: 'stale_revision' })

    // Race 1: Help wins before seal (redisplaying worked example A while B is open!).
    const helpDelivered = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'help_redisplay_a',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openToday.assessmentOpportunityId,
      supportKind: 'redisplayed_teaching',
      caseRef: ids.caseKeyA,
      flow: 'today',
    })
    expect(helpDelivered).toMatchObject({
      status: 'delivered',
      assistanceState: 'assisted',
      assistanceRevision: 1,
      replayed: false,
    })

    // Idempotent replay of assistance returns same delivery receipt.
    const helpReplayed = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'help_redisplay_a',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openToday.assessmentOpportunityId,
      supportKind: 'redisplayed_teaching',
      caseRef: ids.caseKeyA,
      flow: 'today',
    })
    expect(helpReplayed).toMatchObject({ status: 'delivered', replayed: true })

    // Stale submit using pre-help revision (1) is rejected -> must retry with fresh revision (2).
    const staleSubmit = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'stale_submit_rev1',
        response: {
          target: { assessmentOpportunityId: openToday.assessmentOpportunityId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Answer with stale revision' },
          confidence: 4,
        },
      },
    })
    expect(staleSubmit).toMatchObject({ kind: 'rejected', reasonCode: 'stale_revision' })

    // Retry with fresh revision (2) succeeds and freezes as assisted -> capped at Guided!
    const { submissionId, attemptId } = await sealAndScoreOpportunity(t, owner, openToday.assessmentOpportunityId, {
      expectedRevision: 2,
      scorePercent: 100,
    })

    const responseRow = await t.run(ctx => ctx.db.get(submissionId))
    expect(responseRow?.assistanceSnapshot.state).toBe('assisted')
    expect(responseRow?.assistanceSnapshot.substantiveHintUsedAt).not.toBeNull()

    const proof = await t.run(ctx => readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    expect(proof.record?.state).toBe('guided')
    expect(proof.record?.readinessAttemptId).toBeUndefined()
    expect(proof.record?.firstIndependentLocalDate).toBeUndefined()
    expect(proof.satisfied).toBe(false)
    expect(attemptId).toBeDefined()
  })

  test('seal wins before late help, and post-seal teaching does not mutate frozen unassisted submission', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'seal_wins_open01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    // Seal BEFORE help arrives.
    const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'seal_wins_sub_01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Clean unassisted answer.' },
          confidence: 5,
        },
      },
    })
    expect(sealed.kind).toBe('accepted')
    if (sealed.kind !== 'accepted') throw new Error('Expected accepted')

    // Late help after seal is denied with already_sealed and zero penalty.
    const lateHelp = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'late_help_after1',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'answer_reveal',
      flow: 'today',
    })
    expect(lateHelp).toMatchObject({
      status: 'denied',
      kind: 'requested_denied',
      reasonCode: 'already_sealed',
      assistancePenaltyApplied: false,
    })

    // Post-seal teaching exposure at T + 5000 does NOT alter the frozen submission snapshot.
    await t.run(async (ctx) => {
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 5000,
        serverTime: NOW + 5000,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        assessmentOpportunityId: opened.assessmentOpportunityId,
        caseId: ids.caseAId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: await canonicalDigest('post-seal-teaching'),
        deliveryReceiptHash: await canonicalDigest('post-seal-teaching-receipt'),
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.post-seal-teaching.v1',
      })
    })

    const responseRow = await t.run(ctx => ctx.db.get(sealed.submissionId))
    expect(responseRow?.assistanceSnapshot.state).toBe('unassisted')
    const sessionRow = await t.run(ctx => ctx.db.get(ids.sessionId))
    expect(sessionRow?.formativeStageState?.sealed).toBe(true)
    expect(sessionRow?.formativeStageState?.teachBack).toBe('open')
  })

  test('Retained: assisted pass/fail preserves Retained and readinessAttemptId, while valid unassisted failure moves to needs_review, clears proof, and persists typed remedialCause + priorInstructionPin', async () => {
    enablePhaseD()

    // Part A: Assisted failure while Retained preserves Retained + readinessAttemptId!
    const assistedSetup = await seedPhaseDFixture({
      initialMasteryState: 'retained',
      initialFirstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -14),
    })
    const openAssisted = await assistedSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'ret_assist_open1',
      studySessionId: assistedSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:ret-a',
      candidateCaseRef: assistedSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openAssisted.status !== 'opened') throw new Error('Expected opened')
    await assistedSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'ret_assist_help1',
      studySessionId: assistedSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openAssisted.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    await sealAndScoreOpportunity(assistedSetup.t, assistedSetup.owner, openAssisted.assessmentOpportunityId, {
      expectedRevision: 2,
      scorePercent: 20,
      misconceptionTags: ['missing_required_step'],
    })
    const retainedAfterAssistedFail = await assistedSetup.t.run(ctx =>
      readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, assistedSetup.ids.blueprintRevisionId, assistedSetup.ids.objectiveId))
    expect(retainedAfterAssistedFail.record?.state).toBe('retained')
    expect(retainedAfterAssistedFail.record?.readinessAttemptId).toBe(assistedSetup.ids.initialProofAttemptId)
    expect(retainedAfterAssistedFail.satisfied).toBe(true)

    // Part B: Valid UNASSISTED failure while Retained -> needs_review, clears readinessAttemptId, persists remedialCause & priorInstructionPin!
    const unassistedSetup = await seedPhaseDFixture({
      initialMasteryState: 'retained',
      initialFirstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -14),
    })
    const openUnassisted = await unassistedSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'ret_unass_open01',
      studySessionId: unassistedSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:ret-u',
      candidateCaseRef: unassistedSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openUnassisted.status !== 'opened') throw new Error('Expected opened')

    const { attemptId } = await sealAndScoreOpportunity(unassistedSetup.t, unassistedSetup.owner, openUnassisted.assessmentOpportunityId, {
      expectedRevision: openUnassisted.revision,
      scorePercent: 20,
      misconceptionTags: ['unsupported_claim'],
    })

    const proofAfterFail = await unassistedSetup.t.run(ctx =>
      readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, unassistedSetup.ids.blueprintRevisionId, unassistedSetup.ids.objectiveId))
    expect(proofAfterFail.satisfied).toBe(false)
    expect(proofAfterFail.record?.state).toBe('needs_review')
    expect(proofAfterFail.record?.readinessAttemptId).toBeUndefined()
    expect(proofAfterFail.record?.schedulingPriority).toBe('remediation')
    expect(proofAfterFail.record?.remediationAttemptId).toBe(attemptId)
    expect(proofAfterFail.record?.remedialCause).toMatchObject({
      version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
      kind: 'unassisted_application_failure',
      attemptId,
      scorePercent: 20,
      assisted: false,
      failedCriterionKeys: ['core_reasoning', 'edge_precision'],
      misconceptionTags: ['unsupported_claim'],
    })
    expect(proofAfterFail.record?.priorInstructionPin).toMatchObject({
      version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
      studySessionId: unassistedSetup.ids.sessionId,
      sessionContentId: unassistedSetup.ids.contentId,
    })

    const attemptRow = await unassistedSetup.t.run(ctx => ctx.db.get(attemptId))
    expect(attemptRow?.masteryTransitionV2).toMatchObject({
      version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
      event: 'unassisted_application_fail',
      readinessAttemptAction: 'clear',
      revokesReadiness: true,
    })
    expect(attemptRow?.remedialCause?.attemptId).toBe(attemptId)
  })

  test('test-only checks deny help without penalty and cold-only / invalid outcomes award NO mastery', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({
      initialMasteryState: 'independent',
      initialFirstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -10),
    })

    // Seed a cold measurement opportunity (test-only) on this objective.
    const coldOppId = await t.run(async (ctx) => {
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const fpCold = await normalizedInstructionalCaseFingerprints('Cold check prompt.', 'Cold check prompt.')
      const coldCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:cold-check-1',
        usageClass: 'unknown',
        scenarioFingerprint: fpCold.scenarioFingerprint,
        solutionFingerprint: fpCold.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW,
      })
      const valId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: coldCaseId },
        subjectRevision: 1,
        subjectDigest: fpCold.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel',
        validatorVersion: 'novelty.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpCold.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpCold.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(coldCaseId, { identityValidationId: valId, usageClass: 'instructional' })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.planId,
          studyPlanRevisionId: ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: ids.sessionId,
          sessionRevision: 4,
          sessionContentId: ids.contentId,
          contentRevision: 5,
          contentInputDigest: await canonicalDigest({ sessionId: ids.sessionId, rev: 1 }),
          generatorVersion: 'learn-v2.session-content.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'retained-test-only-opp',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId: ids.initialProofAttemptId!,
          clock: {
            protocolVersion: 'learn-v2.delayed-check.v1',
            schedulingPolicyVersion: 'learn-v2.calendar.v1',
            anchorKind: 'first_independent',
            anchorEventId: String(ids.initialProofAttemptId!),
            anchorAt: NOW - 10 * 86_400_000,
            horizonDays: 7,
            timezone: TIMEZONE,
            dueLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -3),
            dueAt: NOW - 3 * 86_400_000,
            openAt: NOW - 3 * 86_400_000,
            closeAt: NOW + 86_400_000,
          },
        },
        assessmentPins: {
          kind: 'session_application',
          caseId: coldCaseId,
          promptDigest: await canonicalDigest(DISTINCT_CASE_B),
          rubricVersion: ASSESSMENT_CONTRACT.version,
          rubricDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await canonicalDigest([[ids.supportId, ids.sourceId, 'test.verifier.v1']]),
        },
        scoringBinding: binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        operationalEligibility: 'eligible',
        openAt: NOW,
        closeAt: NOW + 86_400_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
      })
      return oppId
    })

    // Requesting help on an open test-only check denies without disclosing content and applies zero penalty!
    const denied = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'test_only_help01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      assessmentOpportunityId: coldOppId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(denied).toMatchObject({
      status: 'denied',
      assessmentOpportunityId: coldOppId,
      kind: 'requested_denied',
      reasonCode: 'test_only_check',
      assistancePenaltyApplied: false,
    })

    // Attempting to open independent application while a test-only check is open is prohibited!
    const openBlocked = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_during_test',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(openBlocked).toMatchObject({ status: 'blocked', code: 'test_only_prohibited' })

    // Verify cold-only pure derivation awards NO mastery even on a 100% pass.
    const { derivePhaseDScoredMasteryOutcome } = await import('./learnV2Mastery')
    const coldOutcome = derivePhaseDScoredMasteryOutcome({
      kind: 'measurement_cold',
      scorePercent: 100,
      previousState: 'unseen',
      assistanceSnapshot: {
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        state: 'unassisted',
        assistanceRevision: 0,
        substantiveHintUsedAt: null,
        answerRevealedAt: null,
        priorExposure: 'prospectively_unexposed',
        outsideHelp: 'unknown',
        pasteObserved: false,
        focusLossObserved: false,
        instrumentationVersion: 'learn-v2.instrumentation.v1',
        instrumentationProvenance: 'client_observation.v1',
      },
      validitySnapshot: {
        policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
        status: 'valid',
        measurementEligible: true,
        masteryEligible: true,
        exclusionReasons: [],
      },
      currentEligibility: 'eligible',
      retainedTimeEligible: true,
      attemptLocalDate: localDateAt(NOW, TIMEZONE),
    })
    expect(coldOutcome).toBeNull()

    // Invalid / excluded outcomes award NO mastery!
    const excludedOutcome = derivePhaseDScoredMasteryOutcome({
      kind: 'independent_application',
      scorePercent: 100,
      previousState: 'unseen',
      assistanceSnapshot: {
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        state: 'unassisted',
        assistanceRevision: 0,
        substantiveHintUsedAt: null,
        answerRevealedAt: null,
        priorExposure: 'prospectively_unexposed',
        outsideHelp: 'unknown',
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
        exclusionReasons: ['outside_window'],
      },
      currentEligibility: 'excluded',
      retainedTimeEligible: true,
      attemptLocalDate: localDateAt(NOW, TIMEZONE),
    })
    expect(excludedOutcome).toBeNull()
  })

  test('calibration-credit invalidation and workload capacity routing (feasible vs infeasible leaves pending obligation without ad hoc shell)', async () => {
    enablePhaseD()

    // Part A: Assisted compact pass from provisionally_known revokes calibration credit!
    const calSetup = await seedPhaseDFixture({
      initialMasteryState: 'provisionally_known',
      workloadTreatment: 'calibration_compact',
      planFeasibility: 'infeasible',
    })
    const openedCal = await calSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'cal_compact_op01',
      studySessionId: calSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:cal',
      candidateCaseRef: calSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openedCal.status !== 'opened') throw new Error('Expected opened')
    await calSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'cal_compact_hlp1',
      studySessionId: calSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openedCal.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })

    const sessionsBefore = await calSetup.t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', calSetup.ids.planRevisionId))
      .take(16))

    await sealAndScoreOpportunity(calSetup.t, calSetup.owner, openedCal.assessmentOpportunityId, {
      expectedRevision: 2,
      scorePercent: 100,
    })

    const revState = await calSetup.t.run(ctx =>
      readScopedCalibrationRevocationState(ctx, OWNER.tokenIdentifier, calSetup.ids.blueprintRevisionId, calSetup.ids.objectiveId))
    expect(revState.revoked).toBe(true)
    expect(revState.record?.schedulingPriority).toBe('remediation')
    expect(revState.remedialCause?.kind).toBe('calibration_nonqualifying')

    // Infeasible capacity -> NO ad hoc studySession created; explicit pending-capacity audit event logged!
    const sessionsAfter = await calSetup.t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', calSetup.ids.planRevisionId))
      .take(16))
    expect(sessionsAfter).toHaveLength(sessionsBefore.length)

    const auditEvents = await calSetup.t.run(ctx => ctx.db.query('learnPlanAuditEvents')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', calSetup.ids.voidId))
      .take(16))
    expect(auditEvents.some(e => e.reasonCode === 'calibration_credit_invalidated')).toBe(true)
    expect(auditEvents.some(e => e.reasonCode === 'followup_obligation_pending_capacity')).toBe(true)

    // Part B: Unassisted independent pass under infeasible capacity leaves retained_check as earned_unmaterialized (never lost, no ad hoc shell).
    const infeasibleRetained = await seedPhaseDFixture({ planFeasibility: 'infeasible' })
    const openedRet = await infeasibleRetained.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'infeas_ret_op001',
      studySessionId: infeasibleRetained.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:infeas',
      candidateCaseRef: infeasibleRetained.ids.caseKeyB,
      flow: 'today',
    })
    if (openedRet.status !== 'opened') throw new Error('Expected opened')
    const sessionsBeforeRet = await infeasibleRetained.t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', infeasibleRetained.ids.planRevisionId))
      .take(16))
    const { attemptId: retBasisAttemptId } = await sealAndScoreOpportunity(infeasibleRetained.t, infeasibleRetained.owner, openedRet.assessmentOpportunityId, {
      expectedRevision: openedRet.revision,
      scorePercent: 100,
    })
    const sessionsAfterRet = await infeasibleRetained.t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', infeasibleRetained.ids.planRevisionId))
      .take(16))
    expect(sessionsAfterRet).toHaveLength(sessionsBeforeRet.length)
    const earnedObligations = await infeasibleRetained.t.run(ctx => ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', infeasibleRetained.ids.voidId))
      .take(10))
    expect(earnedObligations).toHaveLength(1)
    expect(earnedObligations[0]).toMatchObject({
      obligationKind: 'retained_check',
      status: 'earned_unmaterialized',
      basisAttemptId: retBasisAttemptId,
    })
  })

  test('unknown dispatch keeps protected work active, authorized terminalization fences late callbacks and releases blockers, and calibration hooks manage blockers', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    // Shared calibration protected-work hook blocks and settles cleanly.
    const calReg = await t.run(ctx => registerCalibrationScoringProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId,
      now: NOW,
    }))
    expect((await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'blueprint_replacement',
    }))).status).toBe('blocked')
    await t.run(ctx => settleCalibrationScoringProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      linkId: calReg.linkId,
      terminalDisposition: 'scored_pass',
      now: NOW + 100,
    }))
    expect((await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'blueprint_replacement',
    }))).status).toBe('allowed')

    // Open and seal an application, dispatch scoring, then suffer unknown dispatch failure.
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'term_fence_op001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:fence',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'term_fence_sub01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: 'Answer submitted before ambiguous dispatch.' },
          confidence: 4,
        },
      },
    })
    if (sealed.kind !== 'accepted') throw new Error('Expected accepted')

    const reservation = await owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealed.submissionId,
    })
    if (reservation.kind !== 'acquired') throw new Error('Expected acquired')
    const input = await owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealed.submissionId,
    })
    const binding = input.response.scoringBinding
    if (binding.kind !== 'model') throw new Error('Expected model binding')

    const { prepared } = await prepareSavedLearnModelScoring(input, {
      dispatchedAt: NOW,
      dispatchOrdinal: (input.job.attempts ?? 0) + 1,
      leaseIdentityHash: await privacyDigest(reservation.leaseToken),
    })
    const executionId = await owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealed.submissionId,
      receiptJson: JSON.stringify(prepared.receipt),
    })

    // Fail while running -> reconciliation_required (unknown dispatch!).
    await owner.mutation(internal.learnV2Mastery.failSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealed.submissionId,
      leaseToken: reservation.leaseToken,
    })
    const oppAfterAmbiguous = await t.run(ctx => ctx.db.get(opened.assessmentOpportunityId))
    expect(oppAfterAmbiguous?.phase).toBe('reconciliation_required')
    // Unknown dispatch MUST keep protected work blocking revision replacement!
    expect((await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'blueprint_replacement',
    }))).status).toBe('blocked')

    // Authorized terminalization fences late callbacks and settles protected work!
    const term = await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: oppAfterAmbiguous!.revision,
      disposition: 'final_unscored_excluded',
      reasonCode: 'reconciliation_abandoned',
      idempotencyKey: 'term_fence_exec1',
      flow: 'today',
    })
    expect(term).toMatchObject({
      status: 'terminalized',
      disposition: 'final_unscored_excluded',
      callbacksFenced: true,
      replayed: false,
    })
    expect(term.status === 'terminalized' && term.settledProtectedLinks >= 1).toBe(true)

    // Revision replacement is now unblocked!
    expect((await t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ids.voidId,
      replacementKind: 'blueprint_replacement',
    }))).status).toBe('allowed')

    // Late scoring callbacks are strictly fenced with zero mastery writes!
    await expect(owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId,
      resultJson: JSON.stringify({
        status: 'completed',
        providerResponseId: 'late-resp',
        returnedScorerModel: binding.requestedModel,
        servingProvider: 'openrouter',
        verdict: {
          scorePercent: 100,
          criterionResults: [
            { key: 'core_reasoning', awarded: true },
            { key: 'boundary_check', awarded: true },
            { key: 'edge_precision', awarded: true },
          ],
          misconceptionTags: [],
        },
      }),
    })).rejects.toThrow('Learn scoring opportunity terminalized')

    await expect(owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealed.submissionId,
      executionId,
    })).rejects.toThrow('Learn scoring opportunity terminalized')

    // Zero mastery attempts committed!
    const readinessAfterFence = await t.run(ctx =>
      readScopedMasteryReadinessRecord(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    expect(readinessAfterFence.record).toBeNull()
  })

  test('legacy/baseline sessions stay frozen from Phase D open and preserve legacy session-wide help + v1 Retained preservation', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({
      prospective: false,
      initialMasteryState: 'retained',
      initialFirstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -14),
    })

    // Legacy session returns legacy_session_frozen on openIndependentApplication.
    const openLegacy = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'legacy_open_0001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:legacy',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(openLegacy).toMatchObject({
      status: 'unavailable',
      code: 'legacy_session_frozen',
    })

    // Legacy recordAssistanceUse still sets session-wide substantiveHintUsedAt!
    const legacyHelp = await owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      kind: 'substantive_hint',
    })
    expect(legacyHelp).toMatchObject({ status: 'recorded' })
    const legacySession = await t.run(ctx => ctx.db.get(ids.sessionId))
    expect(legacySession?.substantiveHintUsedAt).toBeDefined()

    // Legacy opportunity (with v1 policyVersion) preserves v1 Retained on unassisted failure!
    const legacyOppId = await t.run(async (ctx) => {
      await ctx.db.patch(ids.sessionId, { substantiveHintUsedAt: undefined, answerRevealedAt: undefined, revision: 5 })
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: ids.planId,
          studyPlanRevisionId: ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: ids.sessionId,
          sessionRevision: 5,
          sessionContentId: ids.contentId,
          contentRevision: 5,
          contentInputDigest: await canonicalDigest({ sessionId: ids.sessionId, rev: 1 }),
          generatorVersion: 'learn-v2.session-content.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'legacy-v1-retained-opp',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: ids.caseBId,
          promptDigest: await canonicalDigest(DISTINCT_CASE_B),
          rubricVersion: ASSESSMENT_CONTRACT.version,
          rubricDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await canonicalDigest([[ids.supportId, ids.sourceId, 'test.verifier.v1']]),
        },
        scoringBinding: binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.assistance.v1',
        operationalEligibility: 'eligible',
        openAt: NOW,
        closeAt: NOW + 86_400_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        serverTime: NOW,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        assessmentOpportunityId: oppId,
        caseId: ids.caseBId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: await canonicalDigest(DISTINCT_CASE_B),
        deliveryReceiptHash: await canonicalDigest('legacy-v1-grant'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
      })
      await ctx.db.patch(oppId, { deliveryGrantId: grantId })
      return oppId
    })

    const { attemptId } = await sealAndScoreOpportunity(t, owner, legacyOppId, {
      expectedRevision: 1,
      scorePercent: 20,
    })
    const legacyAttempt = await t.run(ctx => ctx.db.get(attemptId))
    expect(legacyAttempt?.masteryTransitionVersion).toBe(LEARN_V2_MASTERY_TRANSITION_VERSION)
    expect(legacyAttempt?.masteryTransitionV2).toBeUndefined()
    const legacyRecord = await t.run(ctx =>
      readScopedMasteryReadinessRecord(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    // Under v1 baseline rules, Retained is preserved on an application failure!
    expect(legacyRecord.record?.state).toBe('retained')
  })

  test('proof pointer full lifecycle (establish -> assisted Retained pass preserve -> unassisted fail clear -> recovery re-establish preserving firstIndependentLocalDate) and feasible remediation placement', async () => {
    enablePhaseD()
    const originalFirstDate = addCalendarDays(localDateAt(NOW, TIMEZONE), -20)

    // 1. Assisted PASS while Retained preserves Retained + readinessAttemptId + firstIndependentLocalDate.
    const assistedPassSetup = await seedPhaseDFixture({
      initialMasteryState: 'retained',
      initialFirstIndependentLocalDate: originalFirstDate,
    })
    const openAP = await assistedPassSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'ret_apass_open01',
      studySessionId: assistedPassSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:ret-ap',
      candidateCaseRef: assistedPassSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openAP.status !== 'opened') throw new Error('Expected opened')
    await assistedPassSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'ret_apass_help01',
      studySessionId: assistedPassSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openAP.assessmentOpportunityId,
      supportKind: 'answer_reveal',
      flow: 'today',
    })
    await sealAndScoreOpportunity(assistedPassSetup.t, assistedPassSetup.owner, openAP.assessmentOpportunityId, {
      expectedRevision: 2,
      scorePercent: 100,
    })
    const afterAssistedPass = await assistedPassSetup.t.run(ctx =>
      readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, assistedPassSetup.ids.blueprintRevisionId, assistedPassSetup.ids.objectiveId))
    expect(afterAssistedPass.satisfied).toBe(true)
    expect(afterAssistedPass.record?.state).toBe('retained')
    expect(afterAssistedPass.record?.readinessAttemptId).toBe(assistedPassSetup.ids.initialProofAttemptId)
    expect(afterAssistedPass.record?.firstIndependentLocalDate).toBe(originalFirstDate)

    // 2. Feasible remediation placement on unassisted failure creates pinned remediation studySession,
    // then unassisted recovery pass re-establishes readinessAttemptId while preserving originalFirstDate!
    const recoverySetup = await seedPhaseDFixture({
      initialMasteryState: 'retained',
      initialFirstIndependentLocalDate: originalFirstDate,
      planFeasibility: 'feasible',
    })
    const openFail = await recoverySetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'recov_fail_op001',
      studySessionId: recoverySetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:recov-1',
      candidateCaseRef: recoverySetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openFail.status !== 'opened') throw new Error('Expected opened')
    const { attemptId: failAttemptId } = await sealAndScoreOpportunity(recoverySetup.t, recoverySetup.owner, openFail.assessmentOpportunityId, {
      expectedRevision: openFail.revision,
      scorePercent: 20,
      misconceptionTags: ['missing_required_step'],
    })
    const placedSessions = await recoverySetup.t.run(ctx => ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', recoverySetup.ids.planRevisionId))
      .take(16))
    const remediationSession = placedSessions.find(row => row.basisAttemptId === failAttemptId)
    expect(remediationSession).toMatchObject({
      teachingPurpose: 'remediation',
      followUpReason: 'scored_remediation',
      workloadTreatment: 'standard',
      basisAttemptId: failAttemptId,
    })

    // Prepare a fresh distinct case C on the remediation session and pass unassisted!
    const caseCKey = 'case:recovery-app-c'
    const caseCPrompt = 'Recovery application C: A warehouse stacks 8 crates with 5 cartons each. Compute total cartons.'
    await recoverySetup.t.run(async (ctx) => {
      const remContentInputDigest = await canonicalDigest({ sessionId: remediationSession!._id, rev: 1 })
      const remContentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: remediationSession!._id,
        studyPlanRevisionId: recoverySetup.ids.planRevisionId,
        blueprintRevisionId: recoverySetup.ids.blueprintRevisionId,
        objectiveId: recoverySetup.ids.objectiveId,
        revision: 1,
        status: 'published',
        inputDigest: remContentInputDigest,
        generatorVersion: 'learn-v2.session-content.v2',
        assessmentRubricSnapshot: RUBRIC_JSON,
        providerModel: 'openai/gpt-4o-mini',
        contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        teachingAvailability: 't0_backed',
        assessmentEligibility: 'eligible_t0',
        createdAt: NOW + 10_000,
        publishedAt: NOW + 10_000,
      })
      await ctx.db.patch(remediationSession!._id, {
        status: 'in_progress',
        revision: 2,
        startedSessionContentId: remContentId,
        startedSessionContentRevision: 1,
        assistanceRevision: 0,
        formativeStageState: {
          stage: 'practice',
          sealed: false,
          retrieval: 'released',
          prediction: 'na',
          practice: 'released',
          teachBack: 'seal_wait',
        },
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: remContentId,
        order: 1,
        kind: 'independent_application',
        content: caseCPrompt,
        caseAlias: caseCKey,
        caseRole: 'independent_application_b',
        surfaceRole: 'independent_application_prompt',
      })
      const remClaimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: remContentId,
        order: 1,
        claim: 'Equal groups count multiplies crate count by cartons per crate.',
        verifierVersion: 'test.verifier.v1',
        confidence: 0.95,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier,
        sessionContentClaimId: remClaimId,
        sourceExcerptId: recoverySetup.ids.excerptId,
        sourceSnapshotId: recoverySetup.ids.sourceId,
        entailment: 'entailed',
        verifierVersion: 'test.verifier.v1',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      const fpC = await normalizedInstructionalCaseFingerprints(caseCPrompt, caseCPrompt)
      const caseCId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: caseCKey,
        usageClass: 'unknown',
        scenarioFingerprint: fpC.scenarioFingerprint,
        solutionFingerprint: fpC.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW + 10_000,
      })
      const valC = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: recoverySetup.ids.voidId,
        blueprintRevisionId: recoverySetup.ids.blueprintRevisionId,
        objectiveId: recoverySetup.ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: caseCId },
        subjectRevision: 1,
        subjectDigest: fpC.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel_verified',
        validatorVersion: 'novelty-verifier.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpC.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpC.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW + 10_000,
      })
      await ctx.db.patch(caseCId, { identityValidationId: valC, usageClass: 'instructional' })
    })

    vi.setSystemTime(NOW + 20_000)
    const openRecovery = await recoverySetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'recov_pass_op001',
      studySessionId: remediationSession!._id,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep:recov-2',
      candidateCaseRef: caseCKey,
      flow: 'today',
    })
    expect(openRecovery.status).toBe('opened')
    if (openRecovery.status !== 'opened') throw new Error('Expected opened')
    const { attemptId: recoveryAttemptId } = await sealAndScoreOpportunity(recoverySetup.t, recoverySetup.owner, openRecovery.assessmentOpportunityId, {
      expectedRevision: openRecovery.revision,
      scorePercent: 100,
    })

    const proofAfterRecovery = await recoverySetup.t.run(ctx =>
      readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, recoverySetup.ids.blueprintRevisionId, recoverySetup.ids.objectiveId))
    expect(proofAfterRecovery.satisfied).toBe(true)
    expect(proofAfterRecovery.record?.state).toBe('independent')
    expect(proofAfterRecovery.record?.readinessAttemptId).toBe(recoveryAttemptId)
    expect(proofAfterRecovery.record?.remedialCause).toBeUndefined()
    expect(proofAfterRecovery.record?.remediationAttemptId).toBeUndefined()
    // Original first-independent anchor is preserved across fail -> recovery!
    expect(proofAfterRecovery.record?.firstIndependentLocalDate).toBe(originalFirstDate)
  })

  test('Canvas flow binds adaptive thread/activity on open and records linked assistance activity events', async () => {
    enablePhaseD(true)
    const { t, owner, ids } = await seedPhaseDFixture({ includeCanvasActivity: true })

    const openedCanvas = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'canvas_open_0001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:canvas-1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'canvas',
    })
    expect(openedCanvas.status).toBe('opened')
    if (openedCanvas.status !== 'opened') throw new Error('Expected opened')

    const opp = await t.run(ctx => ctx.db.get(openedCanvas.assessmentOpportunityId))
    expect(opp?.contextPins.kind === 'session' && opp.contextPins.canvas?.threadId).toBe(ids.canvasThreadId)
    expect(opp?.contextPins.kind === 'session' && opp.contextPins.canvas?.activityId).toBe(ids.canvasActivityId)

    const deliveredCanvas = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'canvas_help_0001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openedCanvas.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'canvas',
    })
    expect(deliveredCanvas).toMatchObject({ status: 'delivered', assistanceState: 'assisted', replayed: false })

    const events = await t.run(ctx => ctx.db.query('learnActivityEvents')
      .withIndex('by_userId_and_threadId_and_occurredAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('threadId', ids.canvasThreadId!))
      .take(10))
    expect(events.some(e => e.eventType === 'assistance' && e.reasonCode === 'progressive_hint')).toBe(true)
  })
})
