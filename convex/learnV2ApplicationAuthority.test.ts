/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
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
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import { readLearnV2ContentEvidenceSources } from './lib/learnV2ContentEvidenceReady'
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
  defaultFollowUpWorkloadCapacityHook,
  registerCalibrationScoringProtectedWork,
  registerSessionAdmittedProtectedWork,
  routeScoredFollowUpObligation,
  sealPhaseDSubmissionAuthority,
  settleCalibrationScoringProtectedWork,
  transitionTreatmentSealedMasteryScoringInTx,
} from './learnV2Mastery'
import {
  isProspectivePhaseDOpportunity,
  settleOpportunityProtectedWorkAndObligations,
} from './lib/learnV2ApplicationAuthority'
import { createInternalTeachingContinuationGuard } from './lib/learnV2TeachingSlice5Guards'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
  readMeasurementCorpusDigestForCatalog,
} from './lib/learnV2MeasurementItems'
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
  frozenProtocol: null as null | {
    epoch: string
    baselineSha: string
    cohortVersion: string
    enrollmentStartAt: number
    enrollmentEndAt: number
  },
  scorer: null as { registry: Awaited<ReturnType<typeof createLearnScorerRegistry>>, saved: Awaited<ReturnType<typeof sealLearnScorerConfiguration>> | null } | null,
}))

vi.mock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => flags.frozenProtocol,
  }
})

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async (binding?: { kind?: string, scorerVersion?: string }) => {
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
    if (binding?.kind === 'model' && binding.scorerVersion === 'learn-v2.calibration-scorer.v1' && flags.scorer.saved) {
      const calSaved = {
        ...flags.scorer.saved,
        binding: {
          ...flags.scorer.saved.binding,
          scorerVersion: 'learn-v2.calibration-scorer.v1',
        },
      }
      return {
        registry: {
          ...flags.scorer.registry,
          verifySaved: async () => calSaved,
        },
        saved: calSaved,
      }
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

const ORIGINAL_PILOT_MANIFEST = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const DEFAULT_PLAN_INPUT_SNAPSHOT = JSON.stringify({
  timezone: TIMEZONE,
  targetLocalDate: null,
  minRestMinutes: 15,
  availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
    weekday,
    start: '08:00',
    end: '22:00',
  })),
  blackoutDates: [],
})

async function approveSyntheticCanvasPilot(model = 'openai/gpt-4o-mini') {
  const learnerHash = await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])
  const ownerHash = await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier])
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
    pilotApproved: true,
    startsAt: new Date(NOW - 86_400_000).toISOString(),
    endsAt: new Date(NOW + 30 * 86_400_000).toISOString(),
    cohort: { ...ORIGINAL_PILOT_MANIFEST.cohort, subjectHashes: [learnerHash] },
    modelPolicies: [{ model, inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...ORIGINAL_PILOT_MANIFEST.productControls, maxDispatchesPerHour: 10, maxDispatchesPerDay: 24, maxConcurrent: 4, maxReservedMicroUsdPerDay: 500_000 },
    rollback: { ...ORIGINAL_PILOT_MANIFEST.rollback, enabled: false, ownerSubjectHash: ownerHash },
  })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
}

function disablePhaseD() {
  flags.hasEpochs = false
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
  flags.responses = false
  flags.scoring = false
  flags.delivery = false
  flags.frozenProtocol = null
}

afterEach(() => {
  disablePhaseD()
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, ORIGINAL_PILOT_MANIFEST)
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
  objectiveEstimatedMinutes?: number
  planFeasibility?: 'feasible' | 'infeasible'
  omitInputSnapshot?: boolean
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
      estimatedMinutes: options.objectiveEstimatedMinutes ?? 30,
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
      ...(options.omitInputSnapshot ? {} : { inputSnapshot: DEFAULT_PLAN_INPUT_SNAPSHOT }),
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
        originalEstimatedMinutes: options.objectiveEstimatedMinutes ?? 30,
        effectiveDurationMinutes: options.workloadTreatment === 'calibration_compact' ? 15 : (options.objectiveEstimatedMinutes ?? 30),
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
      canonicalUrl: 'https://d4-source.example.invalid/source',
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
      privateLocator: 'https://d4-source.example.invalid/source',
      contentHash: 'a'.repeat(64),
      createdAt: NOW,
    })
    await ctx.db.patch(contentId, { publicSourceAuditStatus: 'web_tracked', publicSourceSnapshotIds: [sourceId] })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId: sourceId,
      coverage: 'strong',
    })
    if (prereqObjectiveId) {
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: prereqObjectiveId,
        sourceSnapshotId: sourceId,
        coverage: 'strong',
      })
    }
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

    if (prospective && options.formativeCommitted !== false) {
      const practiceExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
        serverTime: NOW - 5_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        studySessionId: sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: await canonicalDigest(FADED_PRACTICE_P),
        deliveryReceiptHash: await canonicalDigest(['practice-slot-delivery', sessionId]),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.formative-practice.v1',
      })
      const practiceSlotId = await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: planId,
          studyPlanRevisionId: planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: sessionId,
          sessionRevision: 4,
          sessionContentId: contentId,
          contentRevision: 5,
          contentInputDigest,
          generatorVersion,
        },
        stage: 'practice',
        slotKey: `practice:${sessionId}:1`,
        blockId: 'block:practice:1',
        promptDigest: await canonicalDigest(FADED_PRACTICE_P),
        promptRevision: 1,
        responseFormatVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        deliveryExposureId: practiceExposureId,
        revision: 2,
        status: 'accepted',
      })
      const practiceReceiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 4_000,
        learningVoidId: voidId,
        idempotencyKeyHash: await canonicalDigest(['practice-receipt', sessionId]),
        requestDigest: await canonicalDigest(['practice-submission', sessionId]),
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: practiceSlotId },
        result: { kind: 'rejected', reasonCode: 'unavailable' },
        expiresAt: NOW + 86_400_000,
      })
      const practiceSubmissionId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 4_000,
        evidenceStatus: 'available',
        acceptedAt: NOW - 4_000,
        payloadDigest: await canonicalDigest('5 * 3 = 15 tulips'),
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
        receiptId: practiceReceiptId,
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: planId,
          studyPlanRevisionId: planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: sessionId,
          sessionRevision: 4,
          sessionContentId: contentId,
          contentRevision: 5,
          contentInputDigest,
          generatorVersion,
        },
        responseSlotId: practiceSlotId,
      })
      await ctx.db.patch(practiceSlotId, { submissionId: practiceSubmissionId })
    }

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

    const catalog = (await ctx.db.get(catalogId))!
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

    const existingCases = await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
      .take(64)
    const finalCorpusCases = existingCases.map(row =>
      row._id === caseAId || (row._id === caseBId && options.noveltyDecision !== 'missing')
        ? { ...row, usageClass: 'instructional' as const }
        : row,
    )
    const corpusDigest = await computeMeasurementCorpusDigest(catalog, finalCorpusCases)
    const harnessArtifactDigest = await measurementDigest({
      policy: MEASUREMENT_NOVELTY_VERSION,
      corpus: corpusDigest,
    })

    const validationAId = await ctx.db.insert('learnMeasurementValidations', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId,
      blueprintRecordRevision: 2,
      assessmentContractVersion: ASSESSMENT_CONTRACT.version,
      assessmentContractDigest: contractDigest,
      depth: 'working',
      subject: { kind: 'case', caseId: caseAId },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fpA),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest,
      comparedCatalogRevision: 1,
      corpusDigest,
      coverageWatermark: 'watermark:d4:v1',
      evidenceStatus: 'available',
      createdAt: NOW,
    })
    await ctx.db.patch(caseAId, { identityValidationId: validationAId, usageClass: 'instructional' })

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
        subjectDigest: await measurementDigest(fpB),
        check: 'same_case_novelty',
        decision: options.noveltyDecision ?? 'pass',
        reasonCode: options.noveltyDecision === 'reject' ? 'paraphrase_collision' : 'instructional_holdout_checked',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest,
        comparedCatalogRevision: 1,
        corpusDigest,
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
      sourceIdentityId,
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
    if (teachingA.status !== 'teaching_exposure_only') throw new Error('Expected teaching_exposure_only')
    expect(opened.priorTeachingExposureIds).toHaveLength(2)
    expect(opened.priorTeachingExposureIds).toContain(teachingA.teachingExposureId)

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
    const { t, owner, ids } = await seedPhaseDFixture()

    // Two tabs racing openIndependentApplication on the same session serialize cleanly:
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

    // Second tab with stale revision is blocked cleanly (zero second opportunity).
    const openSecondTabStale = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'race_open_today2',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(openSecondTabStale).toMatchObject({ status: 'blocked', code: 'stale_revision' })

    // Even with updated session revision (5), an open opportunity already exists -> blocked cleanly.
    const openSecondTabDup = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'race_open_today3',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 5,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(openSecondTabDup).toMatchObject({ status: 'blocked', code: 'stale_revision' })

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
        publicSourceAuditStatus: 'web_tracked',
        publicSourceSnapshotIds: [recoverySetup.ids.sourceId],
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
      const recovCatalog = (await ctx.db.get(recoverySetup.ids.catalogId))!
      const recovCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const recovCorpusDigest = await computeMeasurementCorpusDigest(
        recovCatalog,
        recovCases.map(row => row._id === caseCId ? { ...row, usageClass: 'instructional' as const } : row),
      )
      const recovHarness = await measurementDigest({
        policy: MEASUREMENT_NOVELTY_VERSION,
        corpus: recovCorpusDigest,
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
        subjectDigest: await measurementDigest(fpC),
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'instructional_holdout_checked',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest: recovHarness,
        comparedCatalogRevision: recovCatalog.catalogRevision,
        corpusDigest: recovCorpusDigest,
        coverageWatermark: recovCatalog.historyCoverageWatermark,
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
    await approveSyntheticCanvasPilot()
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
    expect(opp?.contextPins.kind === 'session' && opp.contextPins.canvas?.pilotConfigurationVersion).toBe(ADAPTIVE_V2_PILOT_MANIFEST.version)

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

  test('Regression P0 #1: terminalization settles adaptive provider guardrail reservation and fences beginSealedMasteryScoring + failSealedMasteryScoring', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_1_open_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:reg1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'reg_p0_1_sub__01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: '7 trays * 9 vials = 63 vials.' },
          confidence: 4,
        },
      },
    })
    expect(accepted.kind).toBe('accepted')
    if (accepted.kind !== 'accepted') throw new Error('Expected accepted')

    const begin = await owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    expect(begin.kind).toBe('acquired')
    if (begin.kind !== 'acquired') throw new Error('Expected acquired')

    // Simulate an outstanding adaptive provider guardrail reservation on the leased job.
    const guardrailId = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const job = (await ctx.db.get(opp.scoringJobId!))!
      await ctx.db.patch(job._id, {
        status: 'running',
        providerProductPolicyVersion: 'adaptive-v2-product-budget.utc-hour-day.v1',
        providerReservationStatus: 'outstanding',
      })
      return await ctx.db.insert('learnAdaptiveProviderBudgets', {
        scope: 'guardrail',
        periodStart: 0,
        policyVersion: 'adaptive-v2-product-budget.utc-hour-day.v1',
        rollbackVersion: 'adaptive-v2-provider-rollback.v1',
        dispatches: 1,
        reservedMicroUsd: 1000,
        outstanding: 1,
        eligibleStarts: 200,
        ambiguousOutcomes: 0,
        budgetDenials: 0,
        rollbackLatched: false,
        updatedAt: NOW,
      })
    })

    const oppBeforeTerm = await t.run(ctx => ctx.db.get(opened.assessmentOpportunityId))
    const term = await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: oppBeforeTerm!.revision,
      disposition: 'invalid',
      reasonCode: 'operator_cancel_dispatched',
      idempotencyKey: 'reg_p0_1_term_01',
      flow: 'today',
    })
    expect(term).toMatchObject({ status: 'terminalized', phase: 'invalid', callbacksFenced: true, replayed: false })

    // Reservation was settled as ambiguous and job cancelled.
    const [guardrailAfter, jobAfter, oppAfter] = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      return [
        await ctx.db.get(guardrailId),
        await ctx.db.get(opp.scoringJobId!),
        opp,
      ] as const
    })
    expect(guardrailAfter?.ambiguousOutcomes).toBe(1)
    expect(jobAfter?.providerReservationStatus).toBe('ambiguous')
    expect(jobAfter?.status).toBe('cancelled')
    expect(oppAfter.phase).toBe('invalid')

    // Late beginSealedMasteryScoring is fenced before reserveSavedLearnScoring and cannot resurrect job/phase.
    const lateBegin = await owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    expect(lateBegin).toEqual({ kind: 'blocked' })

    // Late failSealedMasteryScoring with the pre-terminalization leaseToken cleanly no-ops without overwriting phase/job.
    await expect(owner.mutation(internal.learnV2Mastery.failSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
      leaseToken: begin.leaseToken,
    })).resolves.toBeNull()

    const [jobFinal, oppFinal] = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      return [await ctx.db.get(opp.scoringJobId!), opp] as const
    })
    expect(jobFinal?.status).toBe('cancelled')
    expect(oppFinal.phase).toBe('invalid')
  })

  test('Regression P0 #2: Phase D first-Independent commit succeeds when frozen measurement protocol epoch is active', async () => {
    enablePhaseD()
    flags.frozenProtocol = {
      epoch: 'd4.test.epoch.v1',
      baselineSha: 'deadbeef00000000000000000000000000000000',
      cohortVersion: 'v1',
      enrollmentStartAt: NOW - 86_400_000,
      enrollmentEndAt: NOW + 86_400_000,
    }
    const { t, owner, ids } = await seedPhaseDFixture()

    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_2_open_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:reg2',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const { attemptId } = await sealAndScoreOpportunity(t, owner, opened.assessmentOpportunityId, {
      expectedRevision: opened.revision,
      scorePercent: 95,
    })

    const proof = await t.run(ctx => readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    expect(proof.satisfied).toBe(true)
    expect(proof.record?.state).toBe('independent')
    expect(proof.record?.readinessAttemptId).toBe(attemptId)

    const scoreFacts = await t.run(ctx => ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_kind_and_sequence', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('fact.kind', 'score'))
      .take(10))
    expect(scoreFacts.some(row => row.fact.kind === 'score' && row.fact.attemptId === attemptId)).toBe(true)
  })

  test('Regression P0 #3: rejects measurement_reserved case, fingerprint mismatch, stale validation watermark/catalog, and sibling-fingerprint exposure before seal', async () => {
    enablePhaseD()

    // 3a: measurement_reserved case cannot be used for instructional independent application.
    const reservedSetup = await seedPhaseDFixture()
    await reservedSetup.t.run(ctx => ctx.db.patch(reservedSetup.ids.caseBId, { usageClass: 'measurement_reserved', reservedAt: NOW }))
    expect(await reservedSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_3a_res_01',
      studySessionId: reservedSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:3a',
      candidateCaseRef: reservedSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', code: 'novel_case_unavailable' })

    // 3b: candidateCaseRef whose fingerprint does not match the session's independent_application block is rejected.
    const mismatchSetup = await seedPhaseDFixture()
    await mismatchSetup.t.run(ctx => ctx.db.patch(mismatchSetup.ids.caseBId, { scenarioFingerprint: 'fp:tampered-different-prompt' }))
    expect(await mismatchSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_3b_mis_01',
      studySessionId: mismatchSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:3b',
      candidateCaseRef: mismatchSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', code: 'novel_case_unavailable' })

    // 3c: stale comparedCatalogRevision / coverageWatermark against current catalog fails closed.
    const staleValSetup = await seedPhaseDFixture()
    await staleValSetup.t.run(ctx => ctx.db.patch(staleValSetup.ids.catalogId, {
      catalogRevision: 2,
      historyCoverageWatermark: 'watermark:d4:v2',
    }))
    expect(await staleValSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_3c_stl_01',
      studySessionId: staleValSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:3c',
      candidateCaseRef: staleValSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'novelty_uncertain' })

    // 3d: sibling case sharing scenarioFingerprint exposed between open and seal excludes sealed submission (paraphrase_exposed).
    const siblingSetup = await seedPhaseDFixture()
    const opened = await siblingSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_3d_opn_01',
      studySessionId: siblingSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:3d',
      candidateCaseRef: siblingSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    await siblingSetup.t.run(async (ctx) => {
      const caseB = (await ctx.db.get(siblingSetup.ids.caseBId))!
      const siblingCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:sibling-paraphrase-b',
        usageClass: 'unknown',
        scenarioFingerprint: caseB.scenarioFingerprint,
        solutionFingerprint: 'fp:other-solution',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW + 500,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 600,
        serverTime: NOW + 600,
        learningVoidId: siblingSetup.ids.voidId,
        blueprintRevisionId: siblingSetup.ids.blueprintRevisionId,
        objectiveId: siblingSetup.ids.objectiveId,
        studySessionId: siblingSetup.ids.sessionId,
        caseId: siblingCaseId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: await canonicalDigest('sibling-proj'),
        deliveryReceiptHash: await canonicalDigest('sibling-receipt'),
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.sibling-leak.v1',
      })
    })

    vi.setSystemTime(NOW + 1_000)
    const sealed = await siblingSetup.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'reg_p0_3d_sub_01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: '7 * 9 = 63 vials' },
          confidence: 5,
        },
      },
    })
    expect(sealed.kind).toBe('accepted')
    if (sealed.kind !== 'accepted') throw new Error('Expected accepted')

    const responseRow = await siblingSetup.t.run(ctx => ctx.db.get(sealed.submissionId))
    expect(responseRow?.validitySnapshot.status).toBe('excluded')
    expect(responseRow?.validitySnapshot.masteryEligible).toBe(false)
    expect(responseRow?.validitySnapshot.exclusionReasons).toContain('case_novelty_paraphrase_exposed')
  })

  test('Regression P0 #4 & P2 #14: Canvas kill-switch cannot be bypassed by spoofing flow today, enforces live Canvas pilot manifest, and public endpoints reject D1-stamped rows', async () => {
    enablePhaseD(false) // Today ON, Canvas OFF!
    const { owner, ids } = await seedPhaseDFixture({ includeCanvasActivity: true })

    // 4a: Spoofing flow: 'today' on a Canvas-bound session returns phase_d_progression_disabled across all 4 endpoints!
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_4a_opn_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:4a',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', code: 'phase_d_progression_disabled' })

    expect(await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_progression_disabled' })

    expect(await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p0_4a_hlp_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: ids.caseKeyA,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_progression_disabled' })

    // Open a real Canvas opportunity while Canvas is enabled, then flip Canvas OFF and try terminalize with flow: 'today'.
    enablePhaseD(true)
    await approveSyntheticCanvasPilot()
    const openedCanvas = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_4a_cnv_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:4a',
      candidateCaseRef: ids.caseKeyB,
      flow: 'canvas',
    })
    expect(openedCanvas.status).toBe('opened')
    if (openedCanvas.status !== 'opened') throw new Error('Expected opened')

    // While Canvas is ON, passing flow: 'today' for a Canvas session fails closed!
    expect(await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: openedCanvas.assessmentOpportunityId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })

    // Flip Canvas OFF -> terminalize with spoofed flow: 'today' returns phase_d_progression_disabled!
    flags.phaseDCanvasAdmission = false
    expect(await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: openedCanvas.assessmentOpportunityId,
      expectedRevision: openedCanvas.revision,
      disposition: 'abandoned',
      reasonCode: 'spoof_attempt',
      idempotencyKey: 'reg_p0_4a_trm_01',
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_progression_disabled' })

    // 4b: Missing LEARN_ADAPTIVE_V2_PILOT_MANIFEST blocks Canvas open; Today-only session rejects flow: 'canvas'.
    enablePhaseD(true)
    const noManifestSetup = await seedPhaseDFixture({ includeCanvasActivity: true })
    delete process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
    expect(await noManifestSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_4b_man_01',
      studySessionId: noManifestSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:4b',
      candidateCaseRef: noManifestSetup.ids.caseKeyB,
      flow: 'canvas',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['pilot_manifest_missing'] })

    const todayOnlySetup = await seedPhaseDFixture({ includeCanvasActivity: false })
    await approveSyntheticCanvasPilot()
    expect(await todayOnlySetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_4b_noc_01',
      studySessionId: todayOnlySetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:4b2',
      candidateCaseRef: todayOnlySetup.ids.caseKeyB,
      flow: 'canvas',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['canvas_activity_unavailable'] })

    // 4c: Public Phase D endpoints fail closed on D1-stamped teachingExecutionRef rows.
    const stampedSetup = await seedPhaseDFixture()
    await stampedSetup.t.run(ctx => ctx.db.patch(stampedSetup.ids.sessionId, {
      teachingExecutionRef: {
        version: 'learn-v2.teaching-execution.v1',
        kind: 'treatment',
        epochId: 'd1-epoch-1',
        digest: 'sha256:d1-test-digest',
      },
    }))
    expect(await stampedSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_4c_d1s_01',
      studySessionId: stampedSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:4c',
      candidateCaseRef: stampedSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable' })
    expect(await stampedSetup.owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: stampedSetup.ids.sessionId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
  })

  test('Regression P0 #5: supportManifestDigest matches readLearnV2ContentEvidenceSources, multi-application blocks fail closed, and pilot-scoped writes tag new rows', async () => {
    enablePhaseD()

    // 5a: supportManifestDigest matches readLearnV2ContentEvidenceSources bit-for-bit.
    const { t, owner, ids } = await seedPhaseDFixture()
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_5a_opn_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:5a',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const evidenceCheck = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const content = (await ctx.db.get(ids.contentId))!
      if (opp.assessmentPins.kind !== 'session_application') throw new Error('Expected session_application pins')
      const res = await readLearnV2ContentEvidenceSources(
        ctx,
        OWNER.tokenIdentifier,
        content,
        ids.voidId,
        opp.assessmentPins.supportManifestDigest,
      )
      return { ready: res !== null && res.has(ids.sourceId) }
    })
    expect(evidenceCheck.ready).toBe(true)

    // 5b: Multiple independent_application / transfer_challenge blocks fail closed.
    const multiBlockSetup = await seedPhaseDFixture()
    await multiBlockSetup.t.run(ctx => ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: multiBlockSetup.ids.contentId,
      order: 9,
      kind: 'transfer_challenge',
      content: 'Second application prompt violating single-block invariant.',
    }))
    expect(await multiBlockSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_5b_dup_01',
      studySessionId: multiBlockSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:5b',
      candidateCaseRef: multiBlockSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', code: 'novel_case_unavailable', reasonCodes: ['candidate_application_block_missing'] })

    // 5c: Pilot-scoped writes propagate pilot membership tags across open, assistance, and terminalization.
    const pilotSetup = await seedPhaseDFixture()
    await pilotSetup.t.run(async (ctx) => {
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId: OWNER.tokenIdentifier,
        folderId: pilotSetup.ids.folderId,
        learningVoidId: pilotSetup.ids.voidId,
      })
      const user = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
        .unique()
      if (user) {
        await ctx.db.patch(user._id, { hasPilotAuthority: true, pilotLearningVoidId: pilotSetup.ids.voidId })
      }
      await ctx.db.patch(pilotSetup.ids.folderId, { pilotSpaceId: pilotSetup.ids.voidId })
      await ctx.db.patch(pilotSetup.ids.voidId, { pilotScoped: true })
      await ctx.db.patch(pilotSetup.ids.planId, { pilotScoped: true })
      await ctx.db.patch(pilotSetup.ids.planRevisionId, { pilotScoped: true })
      await ctx.db.patch(pilotSetup.ids.sessionId, { pilotScoped: true })
      await ctx.db.patch(pilotSetup.ids.contentId, { pilotSpaceId: pilotSetup.ids.voidId })
      await ctx.db.patch(pilotSetup.ids.caseBId, { pilotSpaceId: pilotSetup.ids.voidId })
      const pilotCatalog = (await ctx.db.get(pilotSetup.ids.catalogId))!
      const pilotCorpus = await readMeasurementCorpusDigestForCatalog(ctx, OWNER.tokenIdentifier, pilotCatalog, pilotSetup.ids.voidId)
      if (pilotCorpus.status !== 'ok') throw new Error('Expected ok pilot corpus digest')
      const pilotCaseB = (await ctx.db.get(pilotSetup.ids.caseBId))!
      await ctx.db.patch(pilotCaseB.identityValidationId!, {
        corpusDigest: pilotCorpus.digest,
        harnessArtifactDigest: await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: pilotCorpus.digest }),
      })
    })

    const pilotOpen = await pilotSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p0_5c_opn_01',
      studySessionId: pilotSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:5c',
      candidateCaseRef: pilotSetup.ids.caseKeyB,
      flow: 'today',
    })
    expect(pilotOpen.status).toBe('opened')
    if (pilotOpen.status !== 'opened') throw new Error('Expected opened')
    const pilotOpp = await pilotSetup.t.run(ctx => ctx.db.get(pilotOpen.assessmentOpportunityId))
    expect(pilotOpp?.pilotScoped).toBe(true)

    const pilotHelp = await pilotSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p0_5c_hlp_01',
      studySessionId: pilotSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: pilotOpen.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(pilotHelp).toMatchObject({ status: 'delivered', assistanceState: 'assisted' })

    const pilotOppAfterHelp = await pilotSetup.t.run(ctx => ctx.db.get(pilotOpen.assessmentOpportunityId))
    const pilotTerm = await pilotSetup.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: pilotOpen.assessmentOpportunityId,
      expectedRevision: pilotOppAfterHelp!.revision,
      disposition: 'abandoned',
      reasonCode: 'pilot_abandoned',
      idempotencyKey: 'reg_p0_5c_trm_01',
      flow: 'today',
    })
    expect(pilotTerm).toMatchObject({ status: 'terminalized', phase: 'abandoned', callbacksFenced: true })
  })

  test('Regression P1 #6: transitive prerequisite chain A -> B -> C enforces root readiness, live T0 proof evidence, and fails closed on cycles', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({ withPrerequisite: 'independent_unassisted' })

    // Add root ancestor A -> B (prereqObjectiveId) -> C (objectiveId), with A in needs_review.
    const { rootObjId, rootSourceId, rootAttemptId } = await t.run(async (ctx) => {
      const rootSourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        origin: 'user_url',
        externalKey: 'manual:root-prereq',
        canonicalUrl: 'https://d4-source.example.invalid/root-prereq',
      })
      const rSourceId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: rootSourceIdentityId,
        learningVoidId: ids.voidId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        privateLocator: 'https://d4-source.example.invalid/root-prereq',
        contentHash: 'b'.repeat(64),
        createdAt: NOW,
      })
      const rObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        order: 0,
        title: 'Count objects accurately',
        capability: 'Count discrete objects accurately.',
        depth: 'working',
        estimatedMinutes: 10,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId: rObjId,
        sourceSnapshotId: rSourceId,
        coverage: 'strong',
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.prereqObjectiveId!,
        prerequisiteObjectiveId: rObjId,
      })
      const rAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: rObjId,
        kind: 'independent_application',
        attemptedAt: NOW - 30_000,
        idempotencyKey: 'root-prereq-attempt',
        requestFingerprint: await canonicalDigest('root-prereq'),
        serverScorePercent: 55,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'needs_review',
        masteryRecordRevision: 2,
        result: 'needs_review',
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: rObjId,
        scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, ids.blueprintRevisionId, rObjId),
        state: 'needs_review',
        recordRevision: 2,
        lastAttemptId: rAttemptId,
        lastAttemptAt: NOW - 30_000,
        updatedAt: NOW - 30_000,
      })
      return { rootObjId: rObjId, rootSourceId: rSourceId, rootAttemptId: rAttemptId }
    })

    // 6a: B is independent, but transitive ancestor A regressed -> C is blocked!
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_6a_trn_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:6a',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // 6b: Satisfy A, then purge A's T0 source snapshot -> C is still blocked!
    await t.run(async (ctx) => {
      const rec = await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintRevisionId).eq('objectiveId', rootObjId))
        .unique()
      await ctx.db.patch(rootAttemptId, { serverScorePercent: 95, masteryStateAfter: 'independent', result: 'independent' })
      await ctx.db.patch(rec!._id, { state: 'independent', readinessAttemptId: rootAttemptId })
      await ctx.db.patch(rootSourceId, { evidencePurgedAt: NOW })
    })
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_6b_prg_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:6b',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // 6c: Restore A's source, then introduce a self-edge on C -> fails closed with prerequisites_not_ready.
    await t.run(async (ctx) => {
      await ctx.db.patch(rootSourceId, { evidencePurgedAt: undefined })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        prerequisiteObjectiveId: ids.objectiveId,
      })
    })
    expect(await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_6c_cyc_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:6c',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })
  })

  test('Regression P1 #7 & P2 #15: cross-session opportunity denied, teaching revision checked, recordAssistanceUse replay returns replayed true, help replay preserves original assistanceRevision, and denial audit is idempotent', async () => {
    enablePhaseD()
    const setupA = await seedPhaseDFixture()
    const setupB = await seedPhaseDFixture()

    const openedB = await setupB.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_7_opnb_01',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:7b',
      candidateCaseRef: setupB.ids.caseKeyB,
      flow: 'today',
    })
    if (openedB.status !== 'opened') throw new Error('Expected opened')

    // 7a: Cross-session assessmentOpportunityId is rejected cleanly on another session in the same DB.
    const otherSessionId = await setupB.t.run(async (ctx) => {
      const s = (await ctx.db.get(setupB.ids.sessionId))!
      const { _id, _creationTime, ...rest } = s
      const sid = await ctx.db.insert('studySessions', { ...rest, assessmentOpportunityId: undefined, revision: 4 })
      const c = (await ctx.db.get(setupB.ids.contentId))!
      const { _id: _cid, _creationTime: _ct, ...crest } = c
      const newCid = await ctx.db.insert('sessionContent', { ...crest, studySessionId: sid })
      await ctx.db.patch(sid, { startedSessionContentId: newCid, startedSessionContentRevision: crest.revision })
      return sid
    })
    await expect(setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7a_xsn_01',
      studySessionId: otherSessionId,
      expectedSessionRevision: 4,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })).rejects.toThrow('Assessment opportunity not found')

    // 7b: Teaching-phase stale expectedSessionRevision throws, and recordAssistanceUse replay returns replayed: true!
    await expect(setupA.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7b_stl_01',
      studySessionId: setupA.ids.sessionId,
      expectedSessionRevision: 99,
      supportKind: 'worked_example',
      caseRef: setupA.ids.caseKeyA,
      flow: 'today',
    })).rejects.toThrow('Study session revision conflict')

    const teachFirst = await setupA.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: setupA.ids.sessionId,
      expectedSessionRevision: 4,
      kind: 'substantive_hint',
    })
    expect(teachFirst).toMatchObject({ replayed: false })
    const teachReplay = await setupA.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: setupA.ids.sessionId,
      expectedSessionRevision: 4,
      kind: 'substantive_hint',
    })
    expect(teachReplay).toMatchObject({ replayed: true })

    // 7c: Opportunity assistance replay preserves original assistanceRevision (1) even after a second help event bumps it to 2!
    const help1 = await setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7c_hlp_01',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(help1).toMatchObject({ status: 'delivered', assistanceRevision: 1, replayed: false })

    const help2 = await setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7c_hlp_02',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 6,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'answer_reveal',
      flow: 'today',
    })
    expect(help2).toMatchObject({ status: 'delivered', assistanceRevision: 2, replayed: false })

    const help1Replay = await setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7c_hlp_01',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 7,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(help1Replay).toMatchObject({ status: 'delivered', assistanceRevision: 1, replayed: true })

    // 7d: Idempotent requested_denied audit row on already_sealed without mutating sealed snapshot.
    const oppNow = await setupB.t.run(ctx => ctx.db.get(openedB.assessmentOpportunityId))
    const sealedB = await setupB.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'reg_p1_7d_sub_01',
        response: {
          target: { assessmentOpportunityId: openedB.assessmentOpportunityId },
          expectedRevision: oppNow!.revision,
          payload: { kind: 'text', text: 'Answer' },
          confidence: 3,
        },
      },
    })
    expect(sealedB.kind).toBe('accepted')

    const denied1 = await setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7d_den_01',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 7,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(denied1).toMatchObject({ status: 'denied', reasonCode: 'already_sealed', assistancePenaltyApplied: false })

    const denied2 = await setupB.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p1_7d_den_01',
      studySessionId: setupB.ids.sessionId,
      expectedSessionRevision: 7,
      assessmentOpportunityId: openedB.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    expect(denied2).toMatchObject({ status: 'denied', reasonCode: 'already_sealed', assistancePenaltyApplied: false })

    const deniedExposures = await setupB.t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('assessmentOpportunityId', openedB.assessmentOpportunityId))
      .take(20))
    expect(deniedExposures.filter(e => e.status === 'requested_denied')).toHaveLength(1)
  })

  test('Regression P1 #8: outsideHelp reported marks assisted, replay never re-seals, same-tx response report fact matches v2 snapshot, and valid measurement_delayed preserves retained_promotion_ineligible', async () => {
    enablePhaseD()
    flags.frozenProtocol = {
      epoch: 'd4.test.epoch.v1',
      baselineSha: 'deadbeef00000000000000000000000000000000',
      cohortVersion: 'v1',
      enrollmentStartAt: NOW - 86_400_000,
      enrollmentEndAt: NOW + 86_400_000,
    }
    const { t, owner, ids } = await seedPhaseDFixture()

    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_8_open_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:8',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const subPayload = {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'reg_p1_8_sub__01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text' as const, text: '63 vials cleanly submitted.' },
          confidence: 4,
        },
      },
    }
    const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, subPayload)
    expect(sealed.kind).toBe('accepted')
    if (sealed.kind !== 'accepted') throw new Error('Expected accepted')

    const responseRow = await t.run(ctx => ctx.db.get(sealed.submissionId))
    expect(responseRow?.assistanceSnapshot.state).toBe('unassisted')
    expect(responseRow?.assistanceSnapshot.policyVersion).toBe(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION)

    // Same-transaction learnMeasurementReportFacts response fact carries updated v2 policyVersion + state!
    const responseFacts = await t.run(ctx => ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_kind_and_sequence', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('fact.kind', 'response'))
      .take(10))
    const matchedFact = responseFacts.find(row => row.fact.kind === 'response' && row.fact.submissionId === sealed.submissionId)
    expect(matchedFact?.fact.kind === 'response' && matchedFact.fact.assistanceSnapshot.state).toBe('unassisted')
    expect(matchedFact?.fact.kind === 'response' && matchedFact.fact.assistanceSnapshot.policyVersion).toBe(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION)

    // Replay of acceptMasterySubmission does NOT re-seal or mutate snapshots even if a late exposure appears afterward!
    await t.run(async (ctx) => ctx.db.insert('learnAssessmentExposures', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW + 50,
      serverTime: NOW + 50,
      learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      caseId: ids.caseBId,
      purpose: 'teaching',
      status: 'granted',
      projectionDigest: await canonicalDigest('late-hint-projection'),
      deliveryReceiptHash: await canonicalDigest('late-hint-receipt'),
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      provenanceVersion: 'learn-v2.opportunity-assistance.progressive_hint.r1.v1',
    }))
    const replayed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, subPayload)
    expect(replayed).toMatchObject({ kind: 'accepted', submissionId: sealed.submissionId })
    const afterReplay = await t.run(ctx => ctx.db.get(sealed.submissionId))
    expect(afterReplay?.assistanceSnapshot.state).toBe('unassisted')

    // Self-reported outsideHelp === 'reported' marks sealed response assisted and updates same-tx response report fact!
    await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const resp = (await ctx.db.get(sealed.submissionId))!
      const session = (await ctx.db.get(ids.sessionId))!
      const patchedResp = {
        ...resp,
        assistanceSnapshot: { ...resp.assistanceSnapshot, outsideHelp: 'reported' as const },
      }
      await ctx.db.patch(sealed.submissionId, {
        assistanceSnapshot: patchedResp.assistanceSnapshot,
      })
      const sealedReported = await sealPhaseDSubmissionAuthority(ctx, OWNER.tokenIdentifier, {
        opportunity: opp,
        response: patchedResp,
        session,
        now: NOW,
      })
      expect(sealedReported.assistanceSnapshot.state).toBe('assisted')
      expect(sealedReported.assistanceSnapshot.outsideHelp).toBe('reported')
      const factsAfter = await ctx.db.query('learnMeasurementReportFacts')
        .withIndex('by_userId_and_fact_kind_and_sequence', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('fact.kind', 'response'))
        .take(10)
      const factAfter = factsAfter.find(row => row.fact.kind === 'response' && row.fact.submissionId === sealed.submissionId)
      expect(factAfter?.fact.kind === 'response' && factAfter.fact.assistanceSnapshot.state).toBe('assisted')
    })

    // Verify valid-but-non-mastery measurement_delayed preserves retained_promotion_ineligible.
    await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      const resp = (await ctx.db.get(sealed.submissionId))!
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 86_400_000,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: 'assign:delayed-nonmastery',
        epoch: 'd4.test.epoch.v1',
        baselineSha: 'deadbeef',
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: 'learn-v2.history-basis.v1',
        instrumentationEpoch: 'd4-test-epoch.v1',
        exclusionReasons: [],
        status: 'considered',
        protocolStatus: 'protocol_not_frozen',
        reasonCode: 'test_nonmastery',
      })
      const fpDel = await normalizedInstructionalCaseFingerprints('Delayed fresh non-mastery case.', 'Delayed fresh non-mastery case.')
      const delayedCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:delayed-fresh-nonmastery',
        usageClass: 'unknown',
        scenarioFingerprint: fpDel.scenarioFingerprint,
        solutionFingerprint: fpDel.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW,
      })
      const delCatalog = (await ctx.db.get(ids.catalogId))!
      const delCases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
        .take(64)
      const delCorpusDigest = await computeMeasurementCorpusDigest(
        delCatalog,
        delCases.map(row => row._id === delayedCaseId ? { ...row, usageClass: 'instructional' as const } : row),
      )
      const delayedValId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: delayedCaseId },
        subjectRevision: 1,
        subjectDigest: await measurementDigest(fpDel),
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'instructional_holdout_checked',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest: await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: delCorpusDigest }),
        comparedCatalogRevision: delCatalog.catalogRevision,
        corpusDigest: delCorpusDigest,
        coverageWatermark: delCatalog.historyCoverageWatermark,
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(delayedCaseId, { identityValidationId: delayedValId, usageClass: 'instructional' })
      const { _id: _oid, _creationTime: _oct, ...oppFields } = opp
      const delayedOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppFields,
        assessmentPins: opp.assessmentPins.kind === 'session_application'
          ? { ...opp.assessmentPins, caseId: delayedCaseId }
          : opp.assessmentPins,
        purpose: {
          kind: 'measurement_delayed',
          assignmentId,
          horizonDays: 7,
          clock: {
            protocolVersion: 'learn-v2.delayed-check.v1',
            schedulingPolicyVersion: 'learn-v2.calendar.v1',
            anchorKind: 'first_independent',
            anchorEventId: 'anchor:1',
            anchorAt: NOW - 86_400_000,
            horizonDays: 7,
            timezone: TIMEZONE,
            dueLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), 6),
            dueAt: NOW + 6 * 86_400_000,
            openAt: NOW - 1000,
            closeAt: NOW + 86_400_000,
          },
        },
        delayedCheckId: 'delayed-nonmastery-test',
        submissionId: undefined,
        scoringJobId: undefined,
      })
      if (resp.scopeKind !== 'v2' || !('assessmentOpportunityId' in resp)) throw new Error('Expected v2 assessment response')
      const { _id: _rid, _creationTime: _rct, ...respFields } = resp
      const delayedRespId = await ctx.db.insert('learnResponses', {
        ...respFields,
        assessmentOpportunityId: delayedOppId,
        assistanceSnapshot: {
          ...resp.assistanceSnapshot,
          outsideHelp: 'not_reported',
          state: 'unassisted',
          substantiveHintUsedAt: null,
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'valid',
          measurementEligible: true,
          masteryEligible: false,
          exclusionReasons: ['retained_promotion_ineligible'],
        },
      })
      await ctx.db.patch(delayedOppId, { submissionId: delayedRespId })
      const delayedOppDoc = (await ctx.db.get(delayedOppId))!
      const delayedRespDoc = (await ctx.db.get(delayedRespId))!
      const sealedDelayed = await sealPhaseDSubmissionAuthority(ctx, OWNER.tokenIdentifier, {
        opportunity: delayedOppDoc,
        response: delayedRespDoc,
        session: null,
        now: NOW,
      })
      expect(sealedDelayed.validitySnapshot.status).toBe('valid')
      expect(sealedDelayed.validitySnapshot.measurementEligible).toBe(true)
      expect(sealedDelayed.validitySnapshot.masteryEligible).toBe(false)
      expect(sealedDelayed.validitySnapshot.exclusionReasons).toContain('retained_promotion_ineligible')
    })
  })

  test('Regression P1 #9: re-terminalization rejected, admitted_session link stays active while session in_progress, and scoring_attempt_limit settles protected work', async () => {
    enablePhaseD()

    // 9a: admitted_session link stays active on opportunity terminalization while session is in_progress, and re-terminalization is rejected.
    const setup9a = await seedPhaseDFixture()
    const admittedLink = await setup9a.t.run(ctx => registerSessionAdmittedProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup9a.ids.voidId,
      blueprintRevisionId: setup9a.ids.blueprintRevisionId,
      studyPlanId: setup9a.ids.planId,
      studyPlanRevisionId: setup9a.ids.planRevisionId,
      studySessionId: setup9a.ids.sessionId,
      now: NOW,
    }))
    const opened9a = await setup9a.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_9a_opn_01',
      studySessionId: setup9a.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:9a',
      candidateCaseRef: setup9a.ids.caseKeyB,
      flow: 'today',
    })
    if (opened9a.status !== 'opened') throw new Error('Expected opened')

    const term1 = await setup9a.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened9a.assessmentOpportunityId,
      expectedRevision: opened9a.revision,
      disposition: 'abandoned',
      reasonCode: 'learner_left',
      idempotencyKey: 'reg_p1_9a_trm_01',
      flow: 'today',
    })
    expect(term1).toMatchObject({ status: 'terminalized', phase: 'abandoned' })

    // admitted_session link must STILL be active because session is still in_progress!
    const admittedAfter = await setup9a.t.run(ctx => ctx.db.get(admittedLink.linkId))
    expect(admittedAfter?.status).toBe('active')

    // Second terminalization with a new idempotencyKey is rejected!
    const term2 = await setup9a.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened9a.assessmentOpportunityId,
      expectedRevision: term1.status === 'terminalized' ? term1.revision : 99,
      disposition: 'cancelled',
      reasonCode: 'duplicate_term',
      idempotencyKey: 'reg_p1_9a_trm_02',
      flow: 'today',
    })
    expect(term2).toMatchObject({ status: 'rejected', reasonCode: 'opportunity_unavailable' })

    // 9b: scoring_attempt_limit in beginSealedMasteryScoring settles protected work!
    const setup9b = await seedPhaseDFixture()
    const opened9b = await setup9b.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_9b_opn_01',
      studySessionId: setup9b.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:9b',
      candidateCaseRef: setup9b.ids.caseKeyB,
      flow: 'today',
    })
    if (opened9b.status !== 'opened') throw new Error('Expected opened')

    const accepted9b = await setup9b.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'reg_p1_9b_sub_01',
        response: {
          target: { assessmentOpportunityId: opened9b.assessmentOpportunityId },
          expectedRevision: opened9b.revision,
          payload: { kind: 'text', text: 'Exhausted retries answer' },
          confidence: 3,
        },
      },
    })
    if (accepted9b.kind !== 'accepted') throw new Error('Expected accepted')

    // Exhaust retry attempts on the scoring job so reserveSavedLearnScoring hits scoring_attempt_limit.
    await setup9b.t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened9b.assessmentOpportunityId))!
      await ctx.db.patch(opp.scoringJobId!, { attempts: 3, status: 'queued' })
    })
    const beginLimit = await setup9b.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted9b.submissionId,
    })
    expect(beginLimit.kind).toBe('blocked')

    const blockersAfterLimit = await setup9b.t.run(ctx => readRevisionReplacementBlockers(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup9b.ids.voidId,
      replacementKind: 'plan_reflow',
    }))
    expect(blockersAfterLimit.status).toBe('allowed')
  })

  test('Regression P1 #10: 75m calibration restoration schedules full 75m across feasible chunks (60+15), infeasible records requiredMinutes 75 with zero sessions, missing inputSnapshot fails closed, custom capacityHook works, and calibration pass sets deprioritized', async () => {
    enablePhaseD()

    // 10a: Feasible 75m restoration (90m original - 15m compact = 75m restoreMinutes) -> TWO sessions summing to 75m (NOT clamped to 60m!).
    const feasible75 = await seedPhaseDFixture({
      initialMasteryState: 'provisionally_known',
      objectiveEstimatedMinutes: 90,
      workloadTreatment: 'calibration_compact',
    })
    const opened75 = await feasible75.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_10a_opn_1',
      studySessionId: feasible75.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:10a',
      candidateCaseRef: feasible75.ids.caseKeyB,
      flow: 'today',
    })
    if (opened75.status !== 'opened') throw new Error('Expected opened')
    const { attemptId: attemptId75 } = await sealAndScoreOpportunity(feasible75.t, feasible75.owner, opened75.assessmentOpportunityId, {
      expectedRevision: opened75.revision,
      scorePercent: 50,
    })

    const { restoredSessions, part1Job, part2Job } = await feasible75.t.run(async (ctx) => {
      const all = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', feasible75.ids.planRevisionId))
        .take(20)
      const [j1, j2] = await Promise.all([
        ctx.db.query('learnJobs')
          .withIndex('by_userId_and_idempotencyKey', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', `mastery-followup:${attemptId75}:part-1`))
          .unique(),
        ctx.db.query('learnJobs')
          .withIndex('by_userId_and_idempotencyKey', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', `mastery-followup:${attemptId75}:part-2`))
          .unique(),
      ])
      return {
        restoredSessions: all.filter(s => s._id !== feasible75.ids.sessionId),
        part1Job: j1,
        part2Job: j2,
      }
    })
    expect(restoredSessions).toHaveLength(2)
    expect(restoredSessions.map(s => s.effectiveDurationMinutes ?? Math.round(((s.scheduledEndAt ?? s.scheduledStartAt) - s.scheduledStartAt) / 60_000)).sort((a, b) => b - a)).toEqual([60, 15])
    expect(part1Job).not.toBeNull()
    expect(part2Job).not.toBeNull()
    expect(part1Job?._id).not.toBe(part2Job?._id)
    expect(part1Job?.studySessionId).not.toBe(part2Job?.studySessionId)
    expect(new Set([part1Job?.studySessionId, part2Job?.studySessionId])).toEqual(new Set(restoredSessions.map(s => s._id)))

    // 10b: Infeasible 75m restoration (single 65m availability window before targetDate: 60m fits, 15m does NOT!) -> zero sessions inserted, pending obligation audit records requiredMinutes: 75!
    const infeasible75 = await seedPhaseDFixture({
      initialMasteryState: 'provisionally_known',
      objectiveEstimatedMinutes: 90,
      workloadTreatment: 'calibration_compact',
    })
    await infeasible75.t.run(ctx => ctx.db.patch(infeasible75.ids.planRevisionId, {
      inputSnapshot: JSON.stringify({
        timezone: TIMEZONE,
        targetLocalDate: localDateAt(NOW, TIMEZONE),
        minRestMinutes: 15,
        availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
          weekday,
          start: '09:00',
          end: '10:05',
        })),
        blackoutDates: [],
      }),
    }))
    const openedInf75 = await infeasible75.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_10b_opn_1',
      studySessionId: infeasible75.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:10b',
      candidateCaseRef: infeasible75.ids.caseKeyB,
      flow: 'today',
    })
    if (openedInf75.status !== 'opened') throw new Error('Expected opened')
    await sealAndScoreOpportunity(infeasible75.t, infeasible75.owner, openedInf75.assessmentOpportunityId, {
      expectedRevision: openedInf75.revision,
      scorePercent: 45,
    })

    const [infSessions, infAudits] = await infeasible75.t.run(async (ctx) => {
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', infeasible75.ids.planRevisionId))
        .take(20)
      const audits = await ctx.db.query('learnPlanAuditEvents')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', infeasible75.ids.voidId))
        .take(20)
      return [sessions.filter(s => s._id !== infeasible75.ids.sessionId), audits] as const
    })
    expect(infSessions).toHaveLength(0)
    const pendingEvent = infAudits.find(e => e.reasonCode === 'followup_obligation_pending_capacity')
    expect(pendingEvent).toBeDefined()
    expect(JSON.parse(pendingEvent!.details).requiredMinutes).toBe(75)

    // 10c: Missing inputSnapshot fails closed, and custom injectable capacityHook overrides default scheduling.
    const hookSetup = await seedPhaseDFixture()
    const missingSnapResult = await hookSetup.t.run(async (ctx) => {
      await ctx.db.patch(hookSetup.ids.planRevisionId, { inputSnapshot: undefined })
      const plan = (await ctx.db.get(hookSetup.ids.planRevisionId))!
      const objective = (await ctx.db.get(hookSetup.ids.objectiveId))!
      const blueprint = (await ctx.db.get(hookSetup.ids.blueprintRevisionId))!
      const voidRow = (await ctx.db.get(hookSetup.ids.voidId))!
      return await defaultFollowUpWorkloadCapacityHook(ctx, {
        userId: OWNER.tokenIdentifier,
        kind: 'review',
        followUpReason: 'remediation',
        plan,
        objective,
        blueprint,
        voidRow,
        earliestStartAt: NOW + 3_600_000,
        earliestLocalDate: localDateAt(NOW + 3_600_000, TIMEZONE),
        durationMinutes: 25,
        timezone: TIMEZONE,
        now: NOW,
      })
    })
    expect(missingSnapResult).toEqual({ feasible: false, reasonCodes: ['plan_scheduling_snapshot_unavailable'] })

    const customRouted = await hookSetup.t.run(async (ctx) => {
      const plan = (await ctx.db.get(hookSetup.ids.planRevisionId))!
      const objective = (await ctx.db.get(hookSetup.ids.objectiveId))!
      const blueprint = (await ctx.db.get(hookSetup.ids.blueprintRevisionId))!
      const voidRow = (await ctx.db.get(hookSetup.ids.voidId))!
      const fakeAttempt = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: hookSetup.ids.blueprintRevisionId,
        objectiveId: hookSetup.ids.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW,
        idempotencyKey: 'custom-hook-attempt',
        requestFingerprint: await canonicalDigest('custom-hook'),
        serverScorePercent: 50,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'learning',
        masteryStateAfter: 'needs_review',
        masteryRecordRevision: 1,
        result: 'needs_review',
      })
      return await routeScoredFollowUpObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        plan,
        objective,
        blueprint,
        voidRow,
        attemptId: fakeAttempt,
        outcome: { state: 'needs_review', remediation: true, setFirstIndependent: false },
        calibrationRevocation: { invalidated: false, reasonCode: 'none', restoreMinutes: 0, originalEstimatedMinutes: 25, completedCompactMinutes: 0 },
        now: NOW,
        timezone: TIMEZONE,
        capacityHook: async () => ({
          feasible: true,
          startUtcMs: NOW + 7_200_000,
          endUtcMs: NOW + 7_200_000 + 25 * 60_000,
          durationMinutes: 25,
          reasonCodes: ['custom_d7_slot'],
        }),
      })
    })
    expect(customRouted).toMatchObject({ status: 'placed', scheduledStartAt: NOW + 7_200_000 })

    // 10d: Calibration pass sets schedulingPriority: 'deprioritized'.
    const calSetup = await seedPhaseDFixture()
    const calOppId = await calSetup.t.run(async (ctx) => {
      await ctx.db.patch(calSetup.ids.voidId, { status: 'calibration' })
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const fpCal = await normalizedInstructionalCaseFingerprints('Calibration prompt for deprioritized check.', 'Calibration prompt for deprioritized check.')
      const calCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:cal-deprioritize-1',
        usageClass: 'unknown',
        scenarioFingerprint: fpCal.scenarioFingerprint,
        solutionFingerprint: fpCal.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW,
      })
      const calValId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: calSetup.ids.voidId,
        blueprintRevisionId: calSetup.ids.blueprintRevisionId,
        objectiveId: calSetup.ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: calCaseId },
        subjectRevision: 1,
        subjectDigest: fpCal.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel',
        validatorVersion: 'novelty.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpCal.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpCal.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(calCaseId, { identityValidationId: calValId, usageClass: 'instructional' })
      const calOppIdInner = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: calSetup.ids.voidId,
        blueprintRevisionId: calSetup.ids.blueprintRevisionId,
        objectiveId: calSetup.ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: { kind: 'calibration', origin: 'today' },
        evidenceStatus: 'available',
        delayedCheckId: 'cal-deprioritize-opp-1',
        purpose: { kind: 'calibration' },
        assessmentPins: {
          kind: 'calibration',
          caseId: calCaseId,
          promptDigest: await canonicalDigest('Calibration prompt'),
          assessmentContractVersion: ASSESSMENT_CONTRACT.version,
          assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await canonicalDigest([calSetup.ids.supportId]),
        },
        scoringBinding: {
          ...binding,
          scorerVersion: 'learn-v2.calibration-scorer.v1',
        },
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
      const calGrantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        serverTime: NOW,
        learningVoidId: calSetup.ids.voidId,
        blueprintRevisionId: calSetup.ids.blueprintRevisionId,
        objectiveId: calSetup.ids.objectiveId,
        assessmentOpportunityId: calOppIdInner,
        caseId: calCaseId,
        purpose: 'calibration',
        status: 'granted',
        projectionDigest: await canonicalDigest('Calibration prompt'),
        deliveryReceiptHash: await canonicalDigest('cal-grant-receipt-1'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.calibration-delivery.v1',
      })
      await ctx.db.patch(calOppIdInner, { deliveryGrantId: calGrantId })
      return calOppIdInner
    })
    await sealAndScoreOpportunity(calSetup.t, calSetup.owner, calOppId, {
      expectedRevision: 1,
      scorePercent: 95,
    })
    const calProof = await calSetup.t.run(ctx => readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, calSetup.ids.blueprintRevisionId, calSetup.ids.objectiveId))
    expect(calProof.record?.state).toBe('provisionally_known')
    expect(calProof.record?.schedulingPriority).toBe('deprioritized')
  })

  test('Regression P1 #12 & P2 #13: high historical Void counts do not lock out open, O(1) uncertain exposure blocks, retrieval na cannot bypass retrieval_target_unknown, and open replay returns live revision and re-validates scope', async () => {
    enablePhaseD()

    // 12a: >32 historical completed Void opportunities + >64 historical Void exposures do NOT lock out openIndependentApplication!
    const highHistory = await seedPhaseDFixture()
    await highHistory.t.run(async (ctx) => {
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const fpHist = await normalizedInstructionalCaseFingerprints('Historical finished case.', 'Historical finished case.')
      const histCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:hist-completed-1',
        usageClass: 'unknown',
        scenarioFingerprint: fpHist.scenarioFingerprint,
        solutionFingerprint: fpHist.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW - 100_000,
      })
      const contractDigest = await canonicalDigest(ASSESSMENT_CONTRACT)
      for (let i = 0; i < 35; i++) {
        await ctx.db.insert('learnAssessmentOpportunities', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: NOW - 100_000 + i,
          scopeKind: 'v2',
          learningVoidId: highHistory.ids.voidId,
          blueprintRevisionId: highHistory.ids.blueprintRevisionId,
          objectiveId: highHistory.ids.objectiveId,
          blueprintRecordRevision: 2,
          assessmentContractVersion: ASSESSMENT_CONTRACT.version,
          assessmentContractDigest: contractDigest,
          depth: 'working',
          contextPins: { kind: 'calibration', origin: 'today' },
          evidenceStatus: 'available',
          delayedCheckId: `hist-cal-opp-${i}`,
          purpose: { kind: 'calibration' },
          assessmentPins: {
            kind: 'calibration',
            caseId: histCaseId,
            promptDigest: fpHist.scenarioFingerprint,
            assessmentContractVersion: ASSESSMENT_CONTRACT.version,
            assessmentContractDigest: contractDigest,
            supportManifestDigest: fpHist.solutionFingerprint,
          },
          scoringBinding: binding,
          phase: 'scored_pass',
          revision: 2,
          eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          operationalEligibility: 'eligible',
          openAt: NOW - 100_000,
          closeAt: NOW - 50_000,
          checkSequence: i,
          originalSlot: true,
        })
      }
      for (let i = 0; i < 70; i++) {
        await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: NOW - 90_000 + i,
          serverTime: NOW - 90_000 + i,
          learningVoidId: highHistory.ids.voidId,
          blueprintRevisionId: highHistory.ids.blueprintRevisionId,
          objectiveId: highHistory.ids.objectiveId,
          caseId: histCaseId,
          purpose: 'teaching',
          status: 'granted',
          projectionDigest: await canonicalDigest(`hist-proj:${i}`),
          deliveryReceiptHash: await canonicalDigest(`hist-receipt:${i}`),
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          provenanceVersion: `hist:${i}`,
        })
      }
      const hiCatalog = (await ctx.db.get(highHistory.ids.catalogId))!
      const hiCorpus = await readMeasurementCorpusDigestForCatalog(ctx, OWNER.tokenIdentifier, hiCatalog, undefined)
      if (hiCorpus.status !== 'ok') throw new Error('Expected ok corpus digest')
      const hiCaseB = (await ctx.db.get(highHistory.ids.caseBId))!
      await ctx.db.patch(hiCaseB.identityValidationId!, {
        corpusDigest: hiCorpus.digest,
        harnessArtifactDigest: await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: hiCorpus.digest }),
      })
    })

    const openedHigh = await highHistory.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_12a_hi_01',
      studySessionId: highHistory.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:12a',
      candidateCaseRef: highHistory.ids.caseKeyB,
      flow: 'today',
    })
    expect(openedHigh.status).toBe('opened')
    if (openedHigh.status !== 'opened') throw new Error('Expected opened')

    // 13: Deliver help (bumps opportunity revision 1 -> 2), then replay open -> returns LIVE revision 2!
    await highHistory.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'reg_p2_13_hlp_01',
      studySessionId: highHistory.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openedHigh.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    const replayedLive = await highHistory.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_12a_hi_01',
      studySessionId: highHistory.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:12a',
      candidateCaseRef: highHistory.ids.caseKeyB,
      flow: 'today',
    })
    expect(replayedLive).toMatchObject({ status: 'opened', replayed: true, revision: 2 })

    // Archiving the Void causes replay of openIndependentApplication to fail closed (not return stale cached receipt)!
    await highHistory.t.run(ctx => ctx.db.patch(highHistory.ids.voidId, { status: 'archived' }))
    expect(await highHistory.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_12a_hi_01',
      studySessionId: highHistory.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:12a',
      candidateCaseRef: highHistory.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable' })

    // 12b: O(1) uncertain exposure detection blocks even with >64 historical delivered exposures.
    const uncertainSetup = await seedPhaseDFixture()
    await uncertainSetup.t.run(async (ctx) => ctx.db.insert('learnAssessmentExposures', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 10_000,
      serverTime: NOW - 10_000,
      learningVoidId: uncertainSetup.ids.voidId,
      blueprintRevisionId: uncertainSetup.ids.blueprintRevisionId,
      objectiveId: uncertainSetup.ids.objectiveId,
      caseId: uncertainSetup.ids.caseAId,
      purpose: 'teaching',
      status: 'possible',
      projectionDigest: await canonicalDigest('uncertain-proj'),
      deliveryReceiptHash: await canonicalDigest('uncertain-receipt'),
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      provenanceVersion: 'uncertain:1',
    }))
    expect(await uncertainSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_12b_un_01',
      studySessionId: uncertainSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:12b',
      candidateCaseRef: uncertainSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'novelty_uncertain' })

    // 12c: stageState.retrieval === 'na' cannot bypass content.retrievalApplicability === retrieval_target_unknown!
    const retrievalBypass = await seedPhaseDFixture()
    await retrievalBypass.t.run(async (ctx) => {
      await ctx.db.patch(retrievalBypass.ids.sessionId, {
        formativeStageState: {
          stage: 'practice',
          sealed: false,
          retrieval: 'na',
          prediction: 'na',
          practice: 'released',
          teachBack: 'seal_wait',
        },
      })
      await ctx.db.patch(retrievalBypass.ids.contentId, {
        retrievalApplicability: 'retrieval_target_unknown',
      })
    })
    expect(await retrievalBypass.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'reg_p1_12c_rt_01',
      studySessionId: retrievalBypass.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:12c',
      candidateCaseRef: retrievalBypass.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'teaching_not_closed' })
  })

  test('Round 2 P1 #1: mixed Void (hasProgressionRecords: true) preserves legacy v1 assisted session and never awards unassisted v2 mastery', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture({ prospective: false })

    // Simulate a mixed Void: the Void already has Phase D progression records from newer sessions,
    // while this session + opportunity are legacy v1 with session-wide substantiveHintUsedAt set.
    const legacyOppId = await t.run(async (ctx) => {
      await ctx.db.patch(ids.voidId, { hasProgressionRecords: true })
      await ctx.db.patch(ids.sessionId, {
        substantiveHintUsedAt: NOW - 2_000,
        assistanceRevision: 1,
      })
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const contentDoc = (await ctx.db.get(ids.contentId))!
      const support = (await ctx.db.get(ids.supportId))!
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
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
          contentInputDigest: contentDoc.inputDigest!,
          generatorVersion: contentDoc.generatorVersion!,
        },
        evidenceStatus: 'available',
        delayedCheckId: 'mixed-void-legacy-opp-1',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId: ids.caseBId,
          promptDigest: await canonicalDigest(DISTINCT_CASE_B),
          rubricVersion: ASSESSMENT_CONTRACT.version,
          rubricDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await privacyDigest([support]),
        },
        scoringBinding: binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
        operationalEligibility: 'eligible',
        openAt: NOW - 5_000,
        closeAt: NOW + 86_400_000,
        checkSequence: 0,
        originalSlot: true,
        deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
        serverTime: NOW - 5_000,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.sessionId,
        assessmentOpportunityId: oppId,
        caseId: ids.caseBId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: await canonicalDigest(DISTINCT_CASE_B),
        deliveryReceiptHash: await canonicalDigest('mixed-void-legacy-grant'),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.legacy-delivery.v1',
      })
      await ctx.db.patch(oppId, { deliveryGrantId: grantId })
      await ctx.db.patch(ids.sessionId, { assessmentOpportunityId: oppId })
      return oppId
    })

    // Submit and score at 100%: legacy v1 session-wide hint MUST keep response assisted and cap mastery at guided!
    const { submissionId } = await sealAndScoreOpportunity(t, owner, legacyOppId, {
      expectedRevision: 1,
      scorePercent: 100,
    })

    const [responseRow, oppRow, sessionRow, voidRow] = await t.run(async ctx => [
      await ctx.db.get(submissionId),
      await ctx.db.get(legacyOppId),
      await ctx.db.get(ids.sessionId),
      await ctx.db.get(ids.voidId),
    ] as const)

    expect(responseRow?.assistanceSnapshot.policyVersion).toBe(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION)
    expect(responseRow?.assistanceSnapshot.state).toBe('assisted')
    expect(isProspectivePhaseDOpportunity(oppRow!, responseRow!, sessionRow!, voidRow!)).toBe(false)
    // Void-level check (session == null) still respects learningVoid.hasProgressionRecords === true.
    expect(isProspectivePhaseDOpportunity(oppRow!, responseRow!, null, voidRow!)).toBe(true)

    const proof = await t.run(ctx => readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, ids.blueprintRevisionId, ids.objectiveId))
    expect(proof.record?.state).toBe('guided')
    expect(proof.satisfied).toBe(false)
  })

  test('Round 2 P1 #3: ended and rollback Canvas threads never downgrade to today and deny assistance cleanly with zero activity events', async () => {
    enablePhaseD(true)
    await approveSyntheticCanvasPilot()

    // 3a: Open on live Canvas thread, then end the thread -> flow: 'today' rejected, flow: 'canvas' denied cleanly with zero activity events.
    const endedOpen = await seedPhaseDFixture({ includeCanvasActivity: true })
    const opened = await endedOpen.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p1_3a_open_0001',
      studySessionId: endedOpen.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-3a',
      candidateCaseRef: endedOpen.ids.caseKeyB,
      flow: 'canvas',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('Expected opened')

    await endedOpen.t.run(ctx => ctx.db.patch(endedOpen.ids.canvasThreadId!, { lifecycle: 'ended' }))

    // Prompt read fails closed under BOTH flow: 'today' and flow: 'canvas'.
    expect(await endedOpen.owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: endedOpen.ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })
    expect(await endedOpen.owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: endedOpen.ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'canvas',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'session_unavailable' })

    // Assistance under spoofed flow: 'today' is rejected (never downgraded); under flow: 'canvas' denies cleanly with zero activity events.
    await expect(endedOpen.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'r2_p1_3a_hlp_t001',
      studySessionId: endedOpen.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })).rejects.toThrow('Assessment flow mismatch')

    const deniedCanvas = await endedOpen.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'r2_p1_3a_hlp_c001',
      studySessionId: endedOpen.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'canvas',
    })
    expect(deniedCanvas).toMatchObject({
      status: 'denied',
      kind: 'requested_denied',
      reasonCode: 'evidence_unavailable',
      assistancePenaltyApplied: false,
    })

    const endedEvents = await endedOpen.t.run(ctx => ctx.db.query('learnActivityEvents')
      .withIndex('by_userId_and_threadId_and_occurredAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('threadId', endedOpen.ids.canvasThreadId!))
      .take(10))
    expect(endedEvents).toHaveLength(0)

    // Terminalization on the ended Canvas thread rejects flow: 'today' (never downgrades), while allowing flow: 'canvas' cleanup.
    expect(await endedOpen.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: opened.revision,
      disposition: 'abandoned',
      reasonCode: 'spoof_today_ended',
      idempotencyKey: 'r2_p1_3a_trm_t001',
      flow: 'today',
    })).toMatchObject({ status: 'rejected', reasonCode: 'opportunity_unavailable' })

    expect(await endedOpen.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: opened.revision,
      disposition: 'abandoned',
      reasonCode: 'canvas_thread_ended',
      idempotencyKey: 'r2_p1_3a_trm_c001',
      flow: 'canvas',
    })).toMatchObject({ status: 'terminalized', phase: 'abandoned', callbacksFenced: true })

    // 3b: Rollback Canvas thread before open rejects open AND teaching assistance under BOTH flow: 'today' and flow: 'canvas'.
    const rollbackSetup = await seedPhaseDFixture({ includeCanvasActivity: true })
    await rollbackSetup.t.run(ctx => ctx.db.patch(rollbackSetup.ids.canvasThreadId!, { lifecycle: 'rollback' }))

    expect(await rollbackSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p1_3b_opn_t001',
      studySessionId: rollbackSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-3b',
      candidateCaseRef: rollbackSetup.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['flow_surface_mismatch'] })

    expect(await rollbackSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p1_3b_opn_c001',
      studySessionId: rollbackSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-3b',
      candidateCaseRef: rollbackSetup.ids.caseKeyB,
      flow: 'canvas',
    })).toMatchObject({ status: 'blocked', code: 'evidence_unavailable', reasonCodes: ['canvas_activity_unavailable'] })

    await expect(rollbackSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'r2_p1_3b_hlp_t001',
      studySessionId: rollbackSetup.ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: rollbackSetup.ids.caseKeyA,
      flow: 'today',
    })).rejects.toThrow('Assessment flow mismatch')

    await expect(rollbackSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'r2_p1_3b_hlp_c001',
      studySessionId: rollbackSetup.ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: rollbackSetup.ids.caseKeyA,
      flow: 'canvas',
    })).rejects.toThrow('Canvas activity is unavailable')
  })

  test('Round 2 P1 #4: scoring callback fencing pre-checks enforce bidirectional cohort isolation without leaking reasonCode or short-circuiting', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p1_4_open_0001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-4',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'r2_p1_4_sub__0001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: '7 * 9 = 63 vials' },
          confidence: 4,
        },
      },
    })
    if (accepted.kind !== 'accepted') throw new Error('Expected accepted')

    const begin = await owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    if (begin.kind !== 'acquired') throw new Error('Expected acquired')

    const input = await owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })
    const { prepared } = await prepareSavedLearnModelScoring(input, {
      dispatchedAt: NOW,
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(begin.leaseToken),
    })
    const executionId = await owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
      receiptJson: JSON.stringify(prepared.receipt),
    })

    // Terminalize this legacy (unstamped) opportunity with phase: 'invalid', reasonCode: 'fenced_invalid'.
    const oppBeforeTerm = await t.run(ctx => ctx.db.get(opened.assessmentOpportunityId))
    const term = await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opened.assessmentOpportunityId,
      expectedRevision: oppBeforeTerm!.revision,
      disposition: 'invalid',
      reasonCode: 'secret_legacy_reason',
      idempotencyKey: 'r2_p1_4_term_0001',
      flow: 'today',
    })
    expect(term).toMatchObject({ status: 'terminalized', phase: 'invalid' })

    // 4a: Terminalized legacy (unstamped) rows in treatment scoring MUST return { kind: 'unavailable' } (no reasonCode leak, no short-circuit).
    const txResults = await t.run(async (ctx) => {
      const guard = createInternalTeachingContinuationGuard()
      const resBegin = await transitionTreatmentSealedMasteryScoringInTx(ctx, {
        action: 'begin',
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: accepted.submissionId,
      }, guard)
      const resReceipt = await transitionTreatmentSealedMasteryScoringInTx(ctx, {
        action: 'record_receipt',
        tokenIdentifier: OWNER.tokenIdentifier,
        executionId,
        resultJson: '{}',
      }, guard)
      const resFail = await transitionTreatmentSealedMasteryScoringInTx(ctx, {
        action: 'fail',
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: accepted.submissionId,
        leaseToken: begin.leaseToken,
      }, guard)
      return { resBegin, resReceipt, resFail }
    })
    expect(txResults.resBegin).toEqual({ kind: 'unavailable' })
    expect(txResults.resReceipt).toEqual({ kind: 'unavailable' })
    expect(txResults.resFail).toEqual({ kind: 'unavailable' })

    // 4b: Terminalized treatment-stamped rows in legacy scoring MUST hit standard cohort refusal ('Learn scoring submission unavailable').
    const treatmentRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'd1-epoch-1',
      digest: 'sha256:r2-p1-4-treatment-digest',
    }
    await t.run(async (ctx) => {
      const opp = (await ctx.db.get(opened.assessmentOpportunityId))!
      await ctx.db.patch(accepted.submissionId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(opp._id, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(opp.scoringJobId!, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(executionId, { teachingExecutionRef: treatmentRef })
    })

    await expect(owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
    })).rejects.toThrow('Learn scoring submission unavailable')

    await expect(owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId,
      resultJson: '{}',
    })).rejects.toThrow('Learn scoring receipt unavailable')

    await expect(owner.mutation(internal.learnV2Mastery.failSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: accepted.submissionId,
      leaseToken: begin.leaseToken,
    })).rejects.toThrow('Learn scoring submission unavailable')
  })

  test('Round 2 P2 #5 & #6: excluded assisted compact outcome emits NO calibration_credit_invalidated audit, and direct settleOpportunityProtectedWorkAndObligations respects pilot membership', async () => {
    enablePhaseD()

    // P2 #5: Excluded assisted compact submission on a provisionally_known objective must NOT emit calibration_credit_invalidated!
    const compactSetup = await seedPhaseDFixture({
      initialMasteryState: 'provisionally_known',
      objectiveEstimatedMinutes: 60,
      workloadTreatment: 'calibration_compact',
    })
    const openedCompact = await compactSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p2_5_open_0001',
      studySessionId: compactSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-5',
      candidateCaseRef: compactSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openedCompact.status !== 'opened') throw new Error('Expected opened')

    // Deliver assistance (assisted) AND leak sibling fingerprint before seal (excluded -> phaseDOutcome === null).
    await compactSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'r2_p2_5_hlp_0001',
      studySessionId: compactSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: openedCompact.assessmentOpportunityId,
      supportKind: 'progressive_hint',
      flow: 'today',
    })
    await compactSetup.t.run(async (ctx) => {
      const caseB = (await ctx.db.get(compactSetup.ids.caseBId))!
      const siblingCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:r2-p2-5-sibling',
        usageClass: 'unknown',
        scenarioFingerprint: caseB.scenarioFingerprint,
        solutionFingerprint: 'fp:r2-p2-5-other',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW + 100,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 200,
        serverTime: NOW + 200,
        learningVoidId: compactSetup.ids.voidId,
        blueprintRevisionId: compactSetup.ids.blueprintRevisionId,
        objectiveId: compactSetup.ids.objectiveId,
        studySessionId: compactSetup.ids.sessionId,
        caseId: siblingCaseId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: await canonicalDigest('r2-p2-5-proj'),
        deliveryReceiptHash: await canonicalDigest('r2-p2-5-receipt'),
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.r2-p2-5-leak.v1',
      })
    })

    vi.setSystemTime(NOW + 1_000)
    const oppCompact = await compactSetup.t.run(ctx => ctx.db.get(openedCompact.assessmentOpportunityId))
    await sealAndScoreOpportunity(compactSetup.t, compactSetup.owner, openedCompact.assessmentOpportunityId, {
      expectedRevision: oppCompact!.revision,
      scorePercent: 50,
    })

    const [compactAudits, compactProof] = await compactSetup.t.run(async ctx => [
      await ctx.db.query('learnPlanAuditEvents')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', compactSetup.ids.voidId))
        .take(20),
      await readScopedMasteryProofStatus(ctx, OWNER.tokenIdentifier, compactSetup.ids.blueprintRevisionId, compactSetup.ids.objectiveId),
    ] as const)
    expect(compactAudits.some(e => e.reasonCode === 'calibration_credit_invalidated')).toBe(false)
    expect(compactProof.record?.state).toBe('provisionally_known')

    // P2 #6: Direct call to settleOpportunityProtectedWorkAndObligations on a pilot-scoped opportunity wraps pilot membership cleanly.
    const pilotSettle = await seedPhaseDFixture()
    await pilotSettle.t.run(async (ctx) => {
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId: OWNER.tokenIdentifier,
        folderId: pilotSettle.ids.folderId,
        learningVoidId: pilotSettle.ids.voidId,
      })
      const user = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
        .unique()
      if (user) {
        await ctx.db.patch(user._id, { hasPilotAuthority: true, pilotLearningVoidId: pilotSettle.ids.voidId })
      }
      await ctx.db.patch(pilotSettle.ids.folderId, { pilotSpaceId: pilotSettle.ids.voidId })
      await ctx.db.patch(pilotSettle.ids.voidId, { pilotScoped: true })
      await ctx.db.patch(pilotSettle.ids.planId, { pilotScoped: true })
      await ctx.db.patch(pilotSettle.ids.planRevisionId, { pilotScoped: true })
      await ctx.db.patch(pilotSettle.ids.sessionId, { pilotScoped: true })
      await ctx.db.patch(pilotSettle.ids.contentId, { pilotSpaceId: pilotSettle.ids.voidId })
      await ctx.db.patch(pilotSettle.ids.caseBId, { pilotSpaceId: pilotSettle.ids.voidId })
      const settleCatalog = (await ctx.db.get(pilotSettle.ids.catalogId))!
      const settleCorpus = await readMeasurementCorpusDigestForCatalog(ctx, OWNER.tokenIdentifier, settleCatalog, pilotSettle.ids.voidId)
      if (settleCorpus.status !== 'ok') throw new Error('Expected ok pilot corpus digest')
      const settleCaseB = (await ctx.db.get(pilotSettle.ids.caseBId))!
      await ctx.db.patch(settleCaseB.identityValidationId!, {
        corpusDigest: settleCorpus.digest,
        harnessArtifactDigest: await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: settleCorpus.digest }),
      })
    })
    const pilotOpen = await pilotSettle.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'r2_p2_6_open_0001',
      studySessionId: pilotSettle.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:r2-6',
      candidateCaseRef: pilotSettle.ids.caseKeyB,
      flow: 'today',
    })
    if (pilotOpen.status !== 'opened') throw new Error('Expected opened')

    const settledDirect = await pilotSettle.t.run(async (ctx) => {
      const opp = (await ctx.db.get(pilotOpen.assessmentOpportunityId))!
      return await settleOpportunityProtectedWorkAndObligations(ctx, {
        userId: OWNER.tokenIdentifier,
        opportunity: opp,
        terminalDisposition: 'invalid',
        now: NOW + 500,
      })
    })
    expect(settledDirect.settledProtectedLinks).toBeGreaterThanOrEqual(1)
  })

  test('Stage B P1 #1: deliverOpportunityAssistance trims caseRef before lookup and rejects cross-pilot and measurement_reserved cases', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    // Whitespace-padded valid instructional caseRef resolves and links caseAId.
    const padded = await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'sb_p1_1_padded_001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: `  ${ids.caseKeyA}  `,
      flow: 'today',
    })
    expect(padded.status).toBe('teaching_exposure_only')
    if (padded.status !== 'teaching_exposure_only') throw new Error('Expected teaching_exposure_only')
    expect(padded.caseRef).toBe(ids.caseKeyA)
    const paddedExposure = await t.run(ctx => ctx.db.get(padded.teachingExposureId))
    expect(paddedExposure?.caseId).toBe(ids.caseAId)

    // Seed a measurement_reserved case and a cross-pilot instructional case.
    const { reservedKey, crossPilotKey } = await t.run(async (ctx) => {
      const otherFolderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Other Pilot Folder', documentCount: 0 })
      const otherPilotVoidId = await ctx.db.insert('learningVoids', {
        userId: OWNER.tokenIdentifier,
        pilotScoped: true,
        folderId: otherFolderId,
        title: 'Other Pilot Void',
        status: 'active',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const fpRes = await normalizedInstructionalCaseFingerprints('Reserved measurement case.', 'Reserved measurement case.')
      const resCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:sb-reserved-case',
        usageClass: 'unknown',
        scenarioFingerprint: fpRes.scenarioFingerprint,
        solutionFingerprint: fpRes.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW,
      })
      const resValId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: resCaseId },
        subjectRevision: 1,
        subjectDigest: fpRes.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel',
        validatorVersion: 'novelty.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpRes.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpRes.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(resCaseId, { identityValidationId: resValId, usageClass: 'measurement_reserved', reservedAt: NOW })
      const fpCross = await normalizedInstructionalCaseFingerprints('Cross-pilot teaching case.', 'Cross-pilot teaching case.')
      const crossCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        pilotSpaceId: otherPilotVoidId,
        caseKey: 'case:sb-cross-pilot-case',
        usageClass: 'unknown',
        scenarioFingerprint: fpCross.scenarioFingerprint,
        solutionFingerprint: fpCross.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW,
      })
      const crossValId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: otherPilotVoidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        subject: { kind: 'case', caseId: crossCaseId },
        subjectRevision: 1,
        subjectDigest: fpCross.scenarioFingerprint,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'novel',
        validatorVersion: 'novelty.v1',
        validatorModel: null,
        promptVersion: 'novelty-prompt.v1',
        harnessArtifactDigest: fpCross.solutionFingerprint,
        comparedCatalogRevision: 1,
        corpusDigest: fpCross.scenarioFingerprint,
        coverageWatermark: 'watermark:d4:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(crossCaseId, { identityValidationId: crossValId, usageClass: 'instructional' })
      return { reservedKey: 'case:sb-reserved-case', crossPilotKey: 'case:sb-cross-pilot-case' }
    })

    await expect(owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'sb_p1_1_res____001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: reservedKey,
      flow: 'today',
    })).rejects.toThrow('Teaching case reference is unavailable')

    await expect(owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'sb_p1_1_cross__001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      supportKind: 'worked_example',
      caseRef: crossPilotKey,
      flow: 'today',
    })).rejects.toThrow('Teaching case reference is unavailable')
  })

  test('Stage B P1 #2: sibling-case fingerprint collision scans are strictly partitioned by pilotSpaceId at both open and seal', async () => {
    enablePhaseD()
    const { t, owner, ids } = await seedPhaseDFixture()

    // Insert an exposed sibling case sharing caseB's exact fingerprints in a DIFFERENT pilot space.
    await t.run(async (ctx) => {
      const otherFolderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Other Pilot Iso', documentCount: 0 })
      const otherPilotVoidId = await ctx.db.insert('learningVoids', {
        userId: OWNER.tokenIdentifier,
        pilotScoped: true,
        folderId: otherFolderId,
        title: 'Other Pilot Iso Void',
        status: 'active',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const caseB = (await ctx.db.get(ids.caseBId))!
      const pilotSiblingId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        pilotSpaceId: otherPilotVoidId,
        caseKey: 'case:pilot-sibling-b',
        usageClass: 'unknown',
        scenarioFingerprint: caseB.scenarioFingerprint,
        solutionFingerprint: caseB.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW - 5_000,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 4_000,
        serverTime: NOW - 4_000,
        learningVoidId: otherPilotVoidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        caseId: pilotSiblingId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: await canonicalDigest('pilot-sib-proj'),
        deliveryReceiptHash: await canonicalDigest('pilot-sib-receipt'),
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.pilot-iso.v1',
      })
    })

    // Ordinary open and seal MUST NOT collide with the exposed case in another pilot space!
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p1_2_open___001',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-p1-2',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('Expected opened')

    const sealed = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'sb_p1_2_sub____001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: '7 * 9 = 63 vials cleanly.' },
          confidence: 5,
        },
      },
    })
    expect(sealed.kind).toBe('accepted')
    if (sealed.kind !== 'accepted') throw new Error('Expected accepted')

    const respRow = await t.run(ctx => ctx.db.get(sealed.submissionId))
    expect(respRow?.validitySnapshot.status).toBe('valid')
    expect(respRow?.validitySnapshot.masteryEligible).toBe(true)
  })

  test('Stage B P1 #3: excluded scored commit, sealed terminalization, and scoring_attempt_limit terminalize bound sessions and settle admitted_session protected work', async () => {
    enablePhaseD()

    // 3a: Excluded scored commit (outcome === null) completes bound session and settles admitted_session link.
    const exclSetup = await seedPhaseDFixture()
    const exclLink = await exclSetup.t.run(ctx => registerSessionAdmittedProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: exclSetup.ids.voidId,
      blueprintRevisionId: exclSetup.ids.blueprintRevisionId,
      studyPlanId: exclSetup.ids.planId,
      studyPlanRevisionId: exclSetup.ids.planRevisionId,
      studySessionId: exclSetup.ids.sessionId,
      now: NOW,
    }))
    const openedExcl = await exclSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p1_3a_open__001',
      studySessionId: exclSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-3a',
      candidateCaseRef: exclSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openedExcl.status !== 'opened') throw new Error('Expected opened')

    // Leak same-partition sibling case before seal so validitySnapshot becomes excluded (outcome === null).
    await exclSetup.t.run(async (ctx) => {
      const caseB = (await ctx.db.get(exclSetup.ids.caseBId))!
      const sibId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: 'case:sb-3a-sib',
        usageClass: 'unknown',
        scenarioFingerprint: caseB.scenarioFingerprint,
        solutionFingerprint: 'fp:sb-3a-other',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        createdAt: NOW + 100,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 200,
        serverTime: NOW + 200,
        learningVoidId: exclSetup.ids.voidId,
        blueprintRevisionId: exclSetup.ids.blueprintRevisionId,
        objectiveId: exclSetup.ids.objectiveId,
        studySessionId: exclSetup.ids.sessionId,
        caseId: sibId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: await canonicalDigest('sb-3a-proj'),
        deliveryReceiptHash: await canonicalDigest('sb-3a-receipt'),
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.sb-3a.v1',
      })
    })
    vi.setSystemTime(NOW + 1_000)
    await sealAndScoreOpportunity(exclSetup.t, exclSetup.owner, openedExcl.assessmentOpportunityId, {
      expectedRevision: openedExcl.revision,
      scorePercent: 100,
    })

    const [exclSession, exclLinkAfter, exclBlockers] = await exclSetup.t.run(async ctx => [
      await ctx.db.get(exclSetup.ids.sessionId),
      await ctx.db.get(exclLink.linkId),
      await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: exclSetup.ids.voidId,
        replacementKind: 'plan_reflow',
      }),
    ] as const)
    expect(exclSession?.status).toBe('completed')
    expect(exclLinkAfter?.status).toBe('terminal')
    expect(exclBlockers.status).toBe('allowed')

    // 3b: Sealed-then-terminalized opportunity cancels bound in_progress session and settles admitted_session link.
    const termSetup = await seedPhaseDFixture()
    const termLink = await termSetup.t.run(ctx => registerSessionAdmittedProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: termSetup.ids.voidId,
      blueprintRevisionId: termSetup.ids.blueprintRevisionId,
      studyPlanId: termSetup.ids.planId,
      studyPlanRevisionId: termSetup.ids.planRevisionId,
      studySessionId: termSetup.ids.sessionId,
      now: NOW,
    }))
    const openedTerm = await termSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p1_3b_open__001',
      studySessionId: termSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-3b',
      candidateCaseRef: termSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openedTerm.status !== 'opened') throw new Error('Expected opened')
    const sealedTerm = await termSetup.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'sb_p1_3b_sub___001',
        response: {
          target: { assessmentOpportunityId: openedTerm.assessmentOpportunityId },
          expectedRevision: openedTerm.revision,
          payload: { kind: 'text', text: 'Sealed before terminalization' },
          confidence: 4,
        },
      },
    })
    expect(sealedTerm.kind).toBe('accepted')

    const oppForTerm = await termSetup.t.run(ctx => ctx.db.get(openedTerm.assessmentOpportunityId))
    const termRes = await termSetup.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: openedTerm.assessmentOpportunityId,
      expectedRevision: oppForTerm!.revision,
      disposition: 'invalid',
      reasonCode: 'sealed_terminalize_test',
      idempotencyKey: 'sb_p1_3b_term__001',
      flow: 'today',
    })
    expect(termRes).toMatchObject({ status: 'terminalized', phase: 'invalid' })

    const [termSession, termLinkAfter, termBlockers] = await termSetup.t.run(async ctx => [
      await ctx.db.get(termSetup.ids.sessionId),
      await ctx.db.get(termLink.linkId),
      await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: termSetup.ids.voidId,
        replacementKind: 'plan_reflow',
      }),
    ] as const)
    expect(termSession?.status).toBe('cancelled')
    expect(termLinkAfter?.status).toBe('terminal')
    expect(termBlockers.status).toBe('allowed')

    // 3c: scoring_attempt_limit cancels bound in_progress session and settles admitted_session link.
    const limSetup = await seedPhaseDFixture()
    const limLink = await limSetup.t.run(ctx => registerSessionAdmittedProtectedWork(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: limSetup.ids.voidId,
      blueprintRevisionId: limSetup.ids.blueprintRevisionId,
      studyPlanId: limSetup.ids.planId,
      studyPlanRevisionId: limSetup.ids.planRevisionId,
      studySessionId: limSetup.ids.sessionId,
      now: NOW,
    }))
    const openedLim = await limSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p1_3c_open__001',
      studySessionId: limSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-3c',
      candidateCaseRef: limSetup.ids.caseKeyB,
      flow: 'today',
    })
    if (openedLim.status !== 'opened') throw new Error('Expected opened')
    const sealedLim = await limSetup.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'sb_p1_3c_sub___001',
        response: {
          target: { assessmentOpportunityId: openedLim.assessmentOpportunityId },
          expectedRevision: openedLim.revision,
          payload: { kind: 'text', text: 'Scoring attempt limit response' },
          confidence: 3,
        },
      },
    })
    if (sealedLim.kind !== 'accepted') throw new Error('Expected accepted')
    await limSetup.t.run(async (ctx) => {
      const opp = (await ctx.db.get(openedLim.assessmentOpportunityId))!
      await ctx.db.patch(opp.scoringJobId!, { attempts: 3, status: 'queued' })
    })
    const limRes = await limSetup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: sealedLim.submissionId,
    })
    expect(limRes.kind).toBe('blocked')

    const [limSession, limLinkAfter, limBlockers] = await limSetup.t.run(async ctx => [
      await ctx.db.get(limSetup.ids.sessionId),
      await ctx.db.get(limLink.linkId),
      await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: limSetup.ids.voidId,
        replacementKind: 'plan_reflow',
      }),
    ] as const)
    expect(limSession?.status).toBe('cancelled')
    expect(limLinkAfter?.status).toBe('terminal')
    expect(limBlockers.status).toBe('allowed')
  })

  test('Stage B P1 #4 & P2 #1/#3: staged rollout (today=true, canvas=false) falls back cleanly to legacy Canvas assistance, ended Canvas thread returns denied cleanly, corrupt proof sourceSnapshotIdsJson fails closed, and unmaterialized retained obligations settle', async () => {
    // 4a: Staged rollout (today=true, canvas=false) on Canvas-bound session falls through to legacy v1 assistance!
    enablePhaseD(false)
    const stagedCanvas = await seedPhaseDFixture({ includeCanvasActivity: true })
    const legacyHelp = await stagedCanvas.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: stagedCanvas.ids.sessionId,
      expectedSessionRevision: 4,
      kind: 'substantive_hint',
    })
    expect(legacyHelp).toMatchObject({ status: 'recorded', revision: 5, replayed: false })
    const stagedSession = await stagedCanvas.t.run(ctx => ctx.db.get(stagedCanvas.ids.sessionId))
    expect(stagedSession?.substantiveHintUsedAt).toBeDefined()

    // 4b: Canvas enabled (today=true, canvas=true) on ended Canvas thread returns denied cleanly in both teaching phase and open-opportunity phase!
    enablePhaseD(true)
    await approveSyntheticCanvasPilot()
    const endedTeach = await seedPhaseDFixture({ includeCanvasActivity: true })
    await endedTeach.t.run(ctx => ctx.db.patch(endedTeach.ids.canvasThreadId!, { lifecycle: 'ended' }))
    const deniedTeach = await endedTeach.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: endedTeach.ids.sessionId,
      expectedSessionRevision: 4,
      kind: 'substantive_hint',
    })
    expect(deniedTeach).toEqual({ status: 'denied', revision: 4, reasonCode: 'unavailable' })

    const endedOpen = await seedPhaseDFixture({ includeCanvasActivity: true })
    const openedCanvas = await endedOpen.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p1_4b_open__001',
      studySessionId: endedOpen.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-4b',
      candidateCaseRef: endedOpen.ids.caseKeyB,
      flow: 'canvas',
    })
    if (openedCanvas.status !== 'opened') throw new Error('Expected opened')
    await endedOpen.t.run(ctx => ctx.db.patch(endedOpen.ids.canvasThreadId!, { lifecycle: 'ended' }))
    const deniedOpen = await endedOpen.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: endedOpen.ids.sessionId,
      expectedSessionRevision: 5,
      kind: 'substantive_hint',
    })
    expect(deniedOpen).toEqual({ status: 'denied', revision: 5, reasonCode: 'unavailable' })
    const deniedAudits = await endedOpen.t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('assessmentOpportunityId', openedCanvas.assessmentOpportunityId))
      .take(10))
    expect(deniedAudits.some(e => e.status === 'requested_denied')).toBe(true)

    // P2 #1: Corrupt sourceSnapshotIdsJson on prerequisite proof attempt fails closed even when live learnObjectiveSources exists!
    const corruptProof = await seedPhaseDFixture({ withPrerequisite: 'independent_unassisted' })
    await corruptProof.t.run(async (ctx) => {
      const prereqRec = await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', corruptProof.ids.blueprintRevisionId).eq('objectiveId', corruptProof.ids.prereqObjectiveId!))
        .unique()
      await ctx.db.patch(prereqRec!.readinessAttemptId!, { sourceSnapshotIdsJson: '{corrupt-json' })
    })
    expect(await corruptProof.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'sb_p2_1_corrupt001',
      studySessionId: corruptProof.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:sb-p2-1',
      candidateCaseRef: corruptProof.ids.caseKeyB,
      flow: 'today',
    })).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready' })

    // P2 #3: Unmaterialized retained_check obligation settles cleanly on retained_transfer opportunity settlement!
    const unmatSetup = await seedPhaseDFixture({
      initialMasteryState: 'independent',
      initialFirstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -10),
    })
    const settledUnmat = await unmatSetup.t.run(async (ctx) => {
      const { registerEarnedObligation } = await import('./lib/learnV2RevisionReplacement')
      const { obligationId } = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: unmatSetup.ids.voidId,
        blueprintRevisionId: unmatSetup.ids.blueprintRevisionId,
        objectiveId: unmatSetup.ids.objectiveId,
        studyPlanId: unmatSetup.ids.planId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        basisAttemptId: unmatSetup.ids.initialProofAttemptId!,
        firstIndependentLocalDate: addCalendarDays(localDateAt(NOW, TIMEZONE), -10),
        timezone: TIMEZONE,
        horizonDays: 7,
        openAt: NOW - 3 * 86_400_000,
        closeAt: NOW + 86_400_000,
        now: NOW,
      })
      const { registry } = await getLearnMeasurementScorer()
      const { binding } = registry.resolveNew({
        kind: 'legacy_published',
        publishedContent: {
          providerModel: 'openai/gpt-4o-mini',
          requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
        },
      })
      const retOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: unmatSetup.ids.voidId,
        blueprintRevisionId: unmatSetup.ids.blueprintRevisionId,
        objectiveId: unmatSetup.ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: { kind: 'calibration', origin: 'today' },
        evidenceStatus: 'available',
        delayedCheckId: 'sb-p2-3-unmat-ret',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId: unmatSetup.ids.initialProofAttemptId!,
          clock: {
            protocolVersion: 'learn-v2.delayed-check.v1',
            schedulingPolicyVersion: 'learn-v2.calendar.v1',
            anchorKind: 'first_independent',
            anchorEventId: String(unmatSetup.ids.initialProofAttemptId!),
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
          kind: 'calibration',
          caseId: unmatSetup.ids.caseBId,
          promptDigest: await canonicalDigest(DISTINCT_CASE_B),
          assessmentContractVersion: ASSESSMENT_CONTRACT.version,
          assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
          supportManifestDigest: await canonicalDigest([unmatSetup.ids.supportId]),
        },
        scoringBinding: binding,
        phase: 'scored_pass',
        revision: 2,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        operationalEligibility: 'eligible',
        openAt: NOW - 3 * 86_400_000,
        closeAt: NOW + 86_400_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const retOpp = (await ctx.db.get(retOppId))!
      const result = await settleOpportunityProtectedWorkAndObligations(ctx, {
        userId: OWNER.tokenIdentifier,
        opportunity: retOpp,
        terminalDisposition: 'scored_pass',
        now: NOW + 100,
      })
      const obligationAfter = await ctx.db.get(obligationId)
      return { result, obligationStatus: obligationAfter?.status }
    })
    expect(settledUnmat.result.settledObligations).toBe(1)
    expect(settledUnmat.obligationStatus).toBe('terminal')
  })

  test('Bug 1a & slot pin sync: openIndependentApplication accepts canonical session case ref, still rejects wrong refs and alias collisions, and advances open teach_back slot pins across open + assistance', async () => {
    flags.hasEpochs = true
    flags.phaseDAdmission = true
    flags.phaseDCanvasAdmission = true
    flags.responses = true

    // 1. Canonical ref `case:${contentId}:${contentRevision}` succeeds when application block has a separate caseAlias!
    const okSetup = await seedPhaseDFixture()
    const canonicalRef = `case:${okSetup.ids.contentId}:5`
    const teachBackSlotId = await okSetup.t.run(async (ctx) => {
      const content = (await ctx.db.get(okSetup.ids.contentId))!
      const promptDigest = await canonicalDigest('Teach-back prompt for canonical ref test')
      const deliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 1_000,
        serverTime: NOW - 1_000,
        learningVoidId: okSetup.ids.voidId,
        blueprintRevisionId: okSetup.ids.blueprintRevisionId,
        objectiveId: okSetup.ids.objectiveId,
        studySessionId: okSetup.ids.sessionId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: await canonicalDigest('tb-delivery-canonical-ref'),
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.slot-prompt-delivery.v1',
      })
      return await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: okSetup.ids.voidId,
        blueprintRevisionId: okSetup.ids.blueprintRevisionId,
        objectiveId: okSetup.ids.objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: okSetup.ids.planId,
          studyPlanRevisionId: okSetup.ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: okSetup.ids.sessionId,
          sessionRevision: 4,
          sessionContentId: okSetup.ids.contentId,
          contentRevision: 5,
          contentInputDigest: content.inputDigest!,
          generatorVersion: content.generatorVersion!,
        },
        stage: 'teach_back',
        slotKey: 'formative:teach_back:1',
        blockId: 'surface_teach_back_prompt',
        targetObjectiveId: okSetup.ids.objectiveId,
        targetRole: 'primary_objective',
        promptDigest,
        promptRevision: 1,
        deliveryExposureId,
        revision: 1,
        status: 'open',
        confidenceRequested: false,
        responseFormatVersion: 'learn-v2.short-text.v1',
        evidenceStatus: 'available',
      })
    })

    // Wrong arbitrary ref MUST STILL be rejected with candidate_case_ref_mismatch!
    const badRef = await okSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'bug1a-bad-ref-000001',
      studySessionId: okSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep-bug1a-bad',
      candidateCaseRef: 'totally_wrong_case_ref',
      flow: 'today',
    })
    expect(badRef).toMatchObject({
      status: 'unavailable',
      code: 'novel_case_unavailable',
      reasonCodes: ['candidate_case_ref_mismatch'],
    })

    // Canonical ref opens cleanly (session revision 4 -> 5, teach_back slot pin 4 -> 5, slot revision stays 1)!
    const opened = await okSetup.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'bug1a-canonical-0001',
      studySessionId: okSetup.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep-bug1a-ok',
      candidateCaseRef: canonicalRef,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('Expected opened')
    const tbAfterOpen = await okSetup.t.run(ctx => ctx.db.get(teachBackSlotId))
    expect(tbAfterOpen?.scopeKind === 'v2' && tbAfterOpen.contextPins.kind === 'session' ? tbAfterOpen.contextPins.sessionRevision : null).toBe(5)
    expect(tbAfterOpen?.revision).toBe(1)

    // Assistance advances session revision 5 -> 6, opportunity revision 1 -> 2, AND teach_back slot pin 5 -> 6!
    const helped = await okSetup.owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, {
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      idempotencyKey: 'bug1a-help-00000001',
      studySessionId: okSetup.ids.sessionId,
      expectedSessionRevision: 5,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      supportKind: 'worked_example',
      flow: 'today',
    })
    expect(helped.status).toBe('delivered')
    const tbAfterHelp = await okSetup.t.run(ctx => ctx.db.get(teachBackSlotId))
    expect(tbAfterHelp?.scopeKind === 'v2' && tbAfterHelp.contextPins.kind === 'session' ? tbAfterHelp.contextPins.sessionRevision : null).toBe(6)
    expect(tbAfterHelp?.revision).toBe(1)

    // Opportunity seals cleanly at revision 2 (post-assistance)!
    const sealed = await okSetup.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'bug1a-app-seal-0001',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: 2,
          payload: { kind: 'text', text: '7 trays x 9 vials = 63 vials total.' },
          confidence: 4,
        },
      },
    })
    expect(sealed).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })

    // 2. Canonical ref MUST STILL catch teaching-block caseAlias collision (same_case_exposed)!
    const aliasCollision = await seedPhaseDFixture()
    await aliasCollision.t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', aliasCollision.ids.contentId))
        .take(16)
      const worked = blocks.find(b => b.caseRole === 'worked_example_a')!
      const app = blocks.find(b => b.kind === 'independent_application')!
      await ctx.db.patch(app._id, { caseAlias: worked.caseAlias })
    })
    const blockedCollision = await aliasCollision.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'bug1a-collision-0001',
      studySessionId: aliasCollision.ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep-bug1a-collision',
      candidateCaseRef: `case:${aliasCollision.ids.contentId}:5`,
      flow: 'today',
    })
    expect(blockedCollision).toMatchObject({
      status: 'blocked',
      code: 'case_exposed',
    })
  })
})
