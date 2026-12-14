/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../shared/learn-rich-content'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import {
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnV2FormativeStage,
} from '../shared/learn-v2-formative'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import {
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  canonicalLearnV2SurfaceText,
  issueServerLearnV2CaseAlias,
  issueServerLearnV2SurfaceId,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import { equalGroupsTeachingSolution } from './lib/learnV2EqualGroupsPack'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './lib/learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { baselineMasteryScoringArtifacts } from '../server/utils/learn-v2-mastery-scorer'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  scoring: false,
  delivery: false,
  phaseG: false,
  scorer: null as {
    registry: Awaited<ReturnType<typeof createLearnScorerRegistry>>
    saved: Awaited<ReturnType<typeof sealLearnScorerConfiguration>>
  } | null,
}))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return flags.phaseG
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return {
        ...actual.LEARN_PHASE_G_CAPABILITIES,
        sharedReservationLedger: flags.phaseG,
        discoveryWaterfall: flags.phaseG,
        sharedPublicSourceCache: flags.phaseG,
      }
    },
  }
})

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
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (prop === 'responses') return flags.responses
        if (prop === 'scoring') return flags.scoring
        if (prop === 'delivery') return flags.delivery
        return Reflect.get(target, prop)
      },
    }),
  }
})

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => {
    if (!flags.scorer) {
      const def = {
        configurationId: 'd10.test.scorer.v1',
        configurationVersion: 'd10.test.scorer.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'openai/gpt-4o-mini',
        endpoint: null,
        identity: {
          mappingVersion: 'd10.identity.v1',
          canonicalModel: 'openai/gpt-4o-mini',
          family: 'gpt-4o',
          snapshotAssurance: 'documented_snapshot' as const,
          verifiedReturnedModels: ['openai/gpt-4o-mini'],
        },
      }
      const saved = await sealLearnScorerConfiguration(def)
      const registry = await createLearnScorerRegistry({
        epoch: 'd10.test.epoch.v1',
        configurations: [{ definition: def, expectedDigest: saved.binding.configurationDigest }],
        legacyAllowlist: [def.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved }
    }
    return flags.scorer
  },
}))

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const OWNER = { tokenIdentifier: 'https://owner.example|d10-learner', subject: 'd10-learner' }
const FOREIGN = { tokenIdentifier: 'https://foreign.example|d10-learner', subject: 'd10-learner' }
const NOW = Date.UTC(2026, 11, 7, 15, 0, 0)

const CANARY_RUBRIC_CRITERION = 'CANARY_PRIVATE_RUBRIC_CRITERION_9911'
const CANARY_RETRIEVAL_GUIDE = 'CANARY_RETRIEVAL_GUIDE_PROSE_7721'
const CANARY_PREDICTION_GUIDE = 'CANARY_PREDICTION_GUIDE_PROSE_7722'
const CANARY_PRACTICE_FINAL_STEP = 'CANARY_PRACTICE_OMITTED_FINAL_STEP_7723'
const CANARY_PRACTICE_GUIDE = 'CANARY_PRACTICE_GUIDE_PROSE_7724'
const CANARY_TEACH_BACK_GUIDE = 'CANARY_TEACH_BACK_GUIDE_PROSE_7725'
const CANARY_APPLICATION_PROMPT = 'CANARY_APPLICATION_B_PROMPT_7726'
const CANARY_RETRIEVAL_CLAIM = 'CANARY_RETRIEVAL_CLAIM_7727'
const CANARY_PRACTICE_GUIDE_CLAIM = 'CANARY_PRACTICE_GUIDE_CLAIM_7728'

function setPhaseDFlags(opts: {
  hasEpochs?: boolean
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
  responses?: boolean
  scoring?: boolean
  delivery?: boolean
}) {
  flags.hasEpochs = opts.hasEpochs ?? true
  flags.phaseDAdmission = opts.phaseDAdmission ?? true
  flags.phaseDCanvasAdmission = opts.phaseDCanvasAdmission ?? false
  flags.responses = opts.responses ?? true
  flags.scoring = opts.scoring ?? true
  flags.delivery = opts.delivery ?? true
}

function makeRichBody(source: string, claimOrders: number[]): LearnRichContentBody {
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

type FixtureOptions = {
  retrievalApplicability?: 'selected' | 'not_applicable_no_prior_teaching' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable'
  canvas?: boolean
  directCanvasApplication?: boolean
  leakFinalStepInPracticePrompt?: boolean
  missingFadedStepInPracticePrompt?: boolean
  skipTeachBackSlot?: boolean
}

type SeededFixture = {
  t: TestConvex<typeof schema>
  owner: ReturnType<TestConvex<typeof schema>['withIdentity']>
  foreign: ReturnType<TestConvex<typeof schema>['withIdentity']>
  folderId: Id<'folders'>
  voidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  priorObjectiveId: Id<'learnObjectives'>
  primaryObjectiveId: Id<'learnObjectives'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  sessionContentId: Id<'sessionContent'>
  primarySourceSnapshotId: Id<'learnSourceSnapshots'>
  primarySourceIdentityId: Id<'learnSourceIdentities'>
  primarySourceExcerptId: Id<'learnSourceExcerpts'>
  retrievalSourceSnapshotId: Id<'learnSourceSnapshots'>
  retrievalSourceIdentityId: Id<'learnSourceIdentities'>
  retrievalSourceExcerptId: Id<'learnSourceExcerpts'>
  slots: Partial<Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>>
  caseAliasA: string
  caseAliasP: string
  caseAliasB: string
  caseIdB: Id<'learnAssessmentCases'>
  caseIdP: Id<'learnAssessmentCases'>
  threadId?: Id<'learningThreads'>
  activityId?: Id<'learningThreadActivities'>
}

const ORIGINAL_PILOT_MANIFEST = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)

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

async function createFormativeFixture(options: FixtureOptions = {}): Promise<SeededFixture> {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  if (options.canvas) {
    await approveSyntheticCanvasPilot()
  }

  const retrievalApplicability = options.retrievalApplicability ?? 'selected'
  const t = convexTest(schema, modules)
  for (const identity of [OWNER, FOREIGN]) {
    await t.withIdentity(identity).mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
    await t.withIdentity(identity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  }

  const owner = t.withIdentity(OWNER)
  const foreign = t.withIdentity(FOREIGN)
  const userId = OWNER.tokenIdentifier

  const contract = {
    version: 'learn-v2.assessment.v1' as const,
    kind: 'bounded_rubric' as const,
    responseFormat: 'short_text' as const,
    instructions: 'Apply the conservation principle to the novel collision.',
    passingScorePercent: 80 as const,
    criteria: [{ key: 'momentum_rule', description: CANARY_RUBRIC_CRITERION, weightPercent: 100 }],
  }
  const contractDigest = await privacyDigest(contract)
  const applicationPromptText = `${CANARY_APPLICATION_PROMPT}: Two carts of masses 3 kg and 5 kg collide inelastically on a frictionless track. Find the final velocity.`
  const fadedPromptText = 'Case P: A 2 kg puck moving at 6 m/s hits a stationary 4 kg puck.\nStep 1: Compute initial momentum p = 2 * 6 = 12 kg*m/s.\nStep 2: Sum the combined mass M = 2 + 4 = 6 kg.\nStep 3 (missing): Supply the final step and its reason.'
  const fadedPracticeMeta: LearnV2FadedPracticeMetadata = {
    totalSteps: 3,
    suppliedStepCount: options.missingFadedStepInPracticePrompt ? 3 : 2,
    omittedStepIndexes: options.missingFadedStepInPracticePrompt ? [] : [2],
    finalStepSummary: CANARY_PRACTICE_FINAL_STEP,
  }
  const practicePromptBodyText = options.leakFinalStepInPracticePrompt
    ? `${fadedPromptText} Answer hint: ${CANARY_PRACTICE_FINAL_STEP}`
    : fadedPromptText
  const workedExampleText = 'Worked Example A: A 1 kg glider at 4 m/s joins a 1 kg glider at rest, yielding 2 m/s.'
  const workedBody = makeRichBody(workedExampleText, [1])
  const workedDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(workedBody, null))
  const practicePromptBody = makeRichBody(practicePromptBodyText, [1])
  const practicePromptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(practicePromptBody, null))
  const appBody = makeRichBody(applicationPromptText, [1])
  const appDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(appBody, null))
  const caseAliasA = issueServerLearnV2CaseAlias('worked_example_body', workedDigest)!
  const caseAliasP = issueServerLearnV2CaseAlias('practice_prompt', practicePromptDigest, practicePromptDigest)!
  const caseAliasB = issueServerLearnV2CaseAlias('independent_application_prompt', appDigest)!

  const result = await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: 'Physics D10',
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Momentum Conservation Void',
      status: 'active',
      revision: 1,
      createdAt: NOW - 90_000,
      updatedAt: NOW - 90_000,
    })

    const primarySourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'primary-source-d10',
      canonicalUrl: 'https://d10.example.invalid/primary',
    })
    const primarySourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId: voidId,
      sourceIdentityId: primarySourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      conflictStatus: 'clear',
      rightsStatus: 'permitted',
      privateLocator: 'https://d10.example.invalid/primary',
      contentHash: `sha256:${'1'.repeat(64)}`,
      sourceRevision: 'rev-primary-1',
      createdAt: NOW - 85_000,
    })
    const primarySourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: primarySourceSnapshotId,
      locator: 'paragraph:1',
      excerpt: 'In an isolated system with zero net external force, total linear momentum before and after collision is equal.',
      rightsStatus: 'permitted',
    })

    const retrievalSourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'retrieval-source-d10',
      canonicalUrl: 'https://d10.example.invalid/retrieval',
    })
    const retrievalSourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId: voidId,
      sourceIdentityId: retrievalSourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      conflictStatus: 'clear',
      rightsStatus: 'permitted',
      privateLocator: 'https://d10.example.invalid/retrieval',
      contentHash: `sha256:${'3'.repeat(64)}`,
      sourceRevision: 'rev-retrieval-1',
      createdAt: NOW - 85_000,
    })
    const retrievalSourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: retrievalSourceSnapshotId,
      locator: 'paragraph:1',
      excerpt: 'Impulse equals net force multiplied by contact duration and produces an equal change in momentum.',
      rightsStatus: 'permitted',
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW - 80_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      learningVoidId: voidId,
      blueprintId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt: NOW - 80_000,
      updatedAt: NOW - 80_000,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const priorObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Impulse-Momentum Theorem',
      depth: 'working',
      estimatedMinutes: 20,
      assessmentContract: contract,
    })
    const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 1,
      title: 'Conservation of Linear Momentum',
      depth: 'working',
      estimatedMinutes: 25,
      assessmentContract: contract,
    })

    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId: priorObjectiveId,
      sourceSnapshotId: retrievalSourceSnapshotId,
      coverage: 'strong',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId: primaryObjectiveId,
      sourceSnapshotId: primarySourceSnapshotId,
      coverage: 'strong',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW - 70_000,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      learningVoidId: voidId,
      studyPlanId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      feasibility: 'feasible',
      timezone: 'UTC',
      createdAt: NOW - 70_000,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const initialFormativeState = options.directCanvasApplication
      ? {
          stage: 'independent_application' as const,
          sealed: false,
          retrieval: 'na' as const,
          prediction: 'na' as const,
          practice: 'na' as const,
          teachBack: 'na' as const,
        }
      : {
          stage: retrievalApplicability === 'selected' ? 'retrieval' as const : 'prediction' as const,
          sealed: false,
          retrieval: retrievalApplicability === 'selected'
            ? 'open' as const
            : retrievalApplicability === 'not_applicable_no_prior_teaching'
              ? 'na' as const
              : 'blocked' as const,
          prediction: 'open' as const,
          practice: 'open' as const,
          teachBack: 'open' as const,
        }

    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: NOW - 60_000,
      scheduledEndAt: NOW + 3_600_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'continuing_lesson',
      formativeStageState: initialFormativeState,
      assistanceRevision: 0,
    })

    const contentInputDigest = `sha256:${'5'.repeat(64)}`
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      revision: 1,
      status: 'published',
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: 'learn-v2.prose-coverage.v1',
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      teachingAvailability: 't0_backed',
      assessmentEligibility: 'eligible_t0',
      retrievalApplicability,
      inputDigest: contentInputDigest,
      generatorVersion: 'learn-v2.session-generator.v2',
      providerModel: 'openai/gpt-4o-mini',
      assessmentRubricSnapshot: JSON.stringify(contract),
      createdAt: NOW - 50_000,
      publishedAt: NOW - 50_000,
    })
    await ctx.db.patch(studySessionId, {
      startedSessionContentId: sessionContentId,
      startedSessionContentRevision: 1,
    })

    // Seed assessment catalog + validated distinct instructional cases A, P, B.
    const watermark = `wm-d10-${NOW}`
    await ctx.db.insert('learnAssessmentCatalogs', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 60_000,
      catalogRevision: 1,
      instrumentationEpoch: 'd10-epoch.v1',
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'history.v1',
      historyCoverageWatermark: watermark,
    })

    const fingerprintsP = await normalizedInstructionalCaseFingerprints(
      fadedPromptText,
      equalGroupsTeachingSolution('learn-v2.session-generator.v2', fadedPromptText),
    )
    const fingerprintsB = await normalizedInstructionalCaseFingerprints(
      applicationPromptText,
      equalGroupsTeachingSolution('learn-v2.session-generator.v2', applicationPromptText),
    )

    const caseIdP = await ctx.db.insert('learnAssessmentCases', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 55_000,
      caseKey: caseAliasP,
      scenarioFingerprint: fingerprintsP.scenarioFingerprint,
      solutionFingerprint: fingerprintsP.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      usageClass: 'unknown',
    })
    const caseIdB = await ctx.db.insert('learnAssessmentCases', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 55_000,
      caseKey: caseAliasB,
      scenarioFingerprint: fingerprintsB.scenarioFingerprint,
      solutionFingerprint: fingerprintsB.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      usageClass: 'unknown',
    })
    const catalogRow = (await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    const existingCases = await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', userId).eq('pilotSpaceId', undefined))
      .take(64)
    const corpusDigest = await computeMeasurementCorpusDigest(
      catalogRow,
      existingCases.map(row =>
        row._id === caseIdP || row._id === caseIdB ? { ...row, usageClass: 'instructional' as const } : row,
      ),
    )
    const harnessArtifactDigest = await measurementDigest({
      policy: MEASUREMENT_NOVELTY_VERSION,
      corpus: corpusDigest,
    })
    const validationIdP = await ctx.db.insert('learnMeasurementValidations', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 55_000,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: contract.version,
      assessmentContractDigest: contractDigest,
      depth: 'working',
      evidenceStatus: 'available',
      subject: { kind: 'case', caseId: caseIdP },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fingerprintsP),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest,
      comparedCatalogRevision: catalogRow.catalogRevision,
      corpusDigest,
      coverageWatermark: watermark,
    })
    await ctx.db.patch(caseIdP, { usageClass: 'instructional', identityValidationId: validationIdP })

    const validationIdB = await ctx.db.insert('learnMeasurementValidations', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 55_000,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: contract.version,
      assessmentContractDigest: contractDigest,
      depth: 'working',
      evidenceStatus: 'available',
      subject: { kind: 'case', caseId: caseIdB },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fingerprintsB),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest,
      comparedCatalogRevision: catalogRow.catalogRevision,
      corpusDigest,
      coverageWatermark: watermark,
    })
    await ctx.db.patch(caseIdB, { usageClass: 'instructional', identityValidationId: validationIdB })

    // Prior teaching exposure for priorObjectiveId (earlier than session creation).
    const priorExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 86_400_000,
      serverTime: NOW - 86_400_000,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: priorObjectiveId,
      purpose: 'teaching',
      status: 'granted',
      projectionDigest: `sha256:${'c'.repeat(64)}`,
      deliveryReceiptHash: `sha256:${'d'.repeat(64)}`,
      policyVersion: 'learn-v2.assessment-disclosure.v1',
      provenanceVersion: 'learn-v2.prior-teaching.v1',
    })

    if (retrievalApplicability === 'selected') {
      await ctx.db.insert('studySessionRetrievalObjectives', {
        userId,
        studySessionId,
        objectiveId: priorObjectiveId,
        order: 0,
        selectionMode: 'prior_exposure',
        priorDeliveryExposureId: priorExposureId,
        blueprintRevisionId,
      })
    }

    // Claims:
    // 0: retrieval claim (evidenceGroup: 'retrieval', targetObjectiveId: priorObjectiveId, backed by retrievalSourceSnapshotId)
    // 1: primary general claim (evidenceGroup: 'primary', targetObjectiveId: primaryObjectiveId, backed by primarySourceSnapshotId)
    // 2: practice_guide-only claim (canary to verify hidden-guide claim isolation!)
    const claim0Id = await ctx.db.insert('sessionContentClaims', {
      userId,
      sessionContentId,
      order: 0,
      claim: `${CANARY_RETRIEVAL_CLAIM}: Net impulse equals change in momentum.`,
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.96,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'retrieval',
      targetObjectiveId: priorObjectiveId,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId,
      sessionContentClaimId: claim0Id,
      sourceExcerptId: retrievalSourceExcerptId,
      sourceSnapshotId: retrievalSourceSnapshotId,
      entailment: 'entailed',
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.96,
    })

    const claim1Id = await ctx.db.insert('sessionContentClaims', {
      userId,
      sessionContentId,
      order: 1,
      claim: 'Total linear momentum is conserved in an isolated collision.',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.97,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: primaryObjectiveId,
    })
    const claim1SupportId = await ctx.db.insert('learnClaimSupports', {
      userId,
      sessionContentClaimId: claim1Id,
      sourceExcerptId: primarySourceExcerptId,
      sourceSnapshotId: primarySourceSnapshotId,
      entailment: 'entailed',
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.97,
    })

    const claim2Id = await ctx.db.insert('sessionContentClaims', {
      userId,
      sessionContentId,
      order: 2,
      claim: `${CANARY_PRACTICE_GUIDE_CLAIM}: Dividing total momentum by combined mass gives final velocity.`,
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: primaryObjectiveId,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId,
      sessionContentClaimId: claim2Id,
      sourceExcerptId: primarySourceExcerptId,
      sourceSnapshotId: primarySourceSnapshotId,
      entailment: 'entailed',
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
    })

    // Optional live Canvas thread & activity attached to sessionContent.
    let threadId: Id<'learningThreads'> | undefined
    let activityId: Id<'learningThreadActivities'> | undefined
    if (options.canvas) {
      threadId = await ctx.db.insert('learningThreads', {
        userId,
        learningVoidId: voidId,
        authorityKind: 'v2_mission',
        originalNeed: 'Master linear momentum collisions',
        outcome: 'Apply momentum conservation accurately',
        outcomeProvenance: 'explicit',
        intent: 'master',
        availableTime: '25',
        sourceScope: { kind: 'folder', sourceId: String(folderId) },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: NOW - 45_000,
        updatedAt: NOW - 45_000,
      })
      activityId = await ctx.db.insert('learningThreadActivities', {
        userId,
        threadId,
        activityId: 'act-d10-1',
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
        objectiveId: primaryObjectiveId,
        purpose: 'Apply momentum conservation.',
        reasonCode: 'd10_canvas_session',
        primitivePlan: [],
        requiredAction: { kind: 'submit_response', label: 'Submit' },
        evaluationContract: {
          version: 'learn-adaptive.evaluation.v1',
          kind: 'server_scored',
          responseFormat: 'short_text',
          passingScorePercent: 80,
        },
        fallback: {
          version: 'learn-adaptive.text-card-fallback.v1',
          kind: 'text_card',
          title: 'Saved',
          body: 'Continue.',
          primaryAction: { type: 'continue_safe', label: 'Continue' },
          testId: 'learn-activity-fallback',
        },
        accessibilityMetadata: {
          heading: 'Apply',
          instructions: 'Answer.',
          focusTargetTestId: 'target',
          liveRegionMode: 'polite',
        },
        learningVoidId: voidId,
        blueprintRevisionId,
        sessionContentId,
        evidenceReferences: [{
          claimId: claim1Id,
          supportId: claim1SupportId,
          sourceSnapshotId: primarySourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceEffectiveStatus: 'user_accepted',
          verifierVersion: 'learn-v2.entailment.v2',
          integrityState: 'accepted',
        }],
        generationInputs: {
          sessionContentRevision: 1,
          sessionContentInputDigest: contentInputDigest,
          generatorVersion: 'learn-v2.session-generator.v2',
        },
        decisionInputs: {
          intentRevision: 1,
          routerVersion: 'v1',
          availableTime: '25',
          sourceState: 'ready',
          sourceInputs: [{ sourceSnapshotId: String(primarySourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }],
          priorActivityId: null,
          priorAttemptId: null,
          priorOutcome: null,
          assistance: 'none',
          confidence: 4,
        },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: contentInputDigest,
        createdAt: NOW - 45_000,
        updatedAt: NOW - 45_000,
      })
      await ctx.db.patch(threadId, { currentActivityId: activityId })
    }

    const canvasContextPins = threadId && activityId
      ? {
          threadId,
          threadRevision: 1,
          activityId,
          activityRevision: 1,
          planVersion: 'learn-adaptive.activity-plan.v1',
          replayVersion: 'learn-adaptive.activity-replay.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          evaluationVersion: 'learn-adaptive.evaluation.v1',
          pilotConfigurationVersion: ADAPTIVE_V2_PILOT_MANIFEST.version,
        }
      : undefined

    const baseContextPins = {
      kind: 'session' as const,
      studyPlanId,
      studyPlanRevisionId,
      planRevision: 1,
      planRecordRevision: 1,
      studySessionId,
      sessionRevision: 1,
      sessionContentId,
      contentRevision: 1,
      contentInputDigest,
      generatorVersion: 'learn-v2.session-generator.v2',
      ...(canvasContextPins ? { canvas: canvasContextPins } : {}),
    }

    const slots: Partial<Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>> = {}
    let blockOrder = 0

    const insertSurfaceAndSlot = async (spec: {
      stage: LearnV2FormativeStage
      blockKind: string
      promptRole: 'retrieval_prompt' | 'prediction_prompt' | 'practice_prompt' | 'teach_back_prompt'
      guideRole: 'retrieval_guide' | 'prediction_guide' | 'practice_guide' | 'teach_back_guide'
      targetObjectiveId: Id<'learnObjectives'>
      targetRole: 'prior_objective' | 'primary_objective'
      promptText: string
      promptClaims: number[]
      guideText: string
      guidePoints: string[]
      guideClaims: number[]
      caseRole?: 'none' | 'faded_practice_p'
      caseAlias?: string
      fadedPractice?: LearnV2FadedPracticeMetadata
      createSlot?: boolean
    }) => {
      const promptBody = makeRichBody(spec.promptText, spec.promptClaims)
      const promptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(promptBody, null))
      const promptSurfaceId = issueServerLearnV2SurfaceId(spec.promptRole)
      const guideBody = makeRichBody(spec.guideText, spec.guideClaims)
      const guideComparison = makeGuideMeta(spec.guidePoints)
      const guideDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(guideBody, guideComparison))
      const guideSurfaceId = issueServerLearnV2SurfaceId(spec.guideRole)

      const promptReleaseBoundary = spec.stage === 'retrieval'
        ? 'immediate' as const
        : spec.stage === 'prediction'
          ? 'after_retrieval_response' as const
          : spec.stage === 'practice'
            ? 'after_prediction_response' as const
            : 'after_practice_response' as const
      const guideReleaseBoundary = spec.stage === 'retrieval'
        ? 'after_retrieval_response' as const
        : spec.stage === 'prediction'
          ? 'after_prediction_response' as const
          : spec.stage === 'practice'
            ? 'after_practice_response' as const
            : 'after_application_sealed_and_teach_back_response' as const

      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId,
        order: blockOrder++,
        kind: spec.blockKind,
        content: spec.promptText,
        claimOrdersJson: JSON.stringify(spec.promptClaims),
        surfaceId: promptSurfaceId,
        surfaceRole: spec.promptRole,
        surfacePath: `surfaces.${spec.promptRole}`,
        targetObjectiveId: spec.targetObjectiveId,
        caseRole: spec.caseRole ?? 'none',
        ...(spec.caseAlias ? { caseAlias: spec.caseAlias } : {}),
        releaseBoundary: promptReleaseBoundary,
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: JSON.stringify(promptBody),
        canonicalTextDigest: promptDigest,
        ...(spec.fadedPractice ? { fadedPracticeJson: JSON.stringify(spec.fadedPractice) } : {}),
      })

      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId,
        order: blockOrder++,
        kind: spec.blockKind,
        content: spec.guideText,
        claimOrdersJson: JSON.stringify(spec.guideClaims),
        surfaceId: guideSurfaceId,
        surfaceRole: spec.guideRole,
        surfacePath: `surfaces.${spec.guideRole}`,
        targetObjectiveId: spec.targetObjectiveId,
        caseRole: spec.caseRole ?? 'none',
        ...(spec.caseAlias ? { caseAlias: spec.caseAlias } : {}),
        releaseBoundary: guideReleaseBoundary,
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: JSON.stringify(guideBody),
        canonicalTextDigest: guideDigest,
        bindingManifestJson: JSON.stringify({ comparisonGuide: guideComparison }),
        ...(spec.fadedPractice ? { fadedPracticeJson: JSON.stringify(spec.fadedPractice) } : {}),
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
      })

      if (spec.createSlot !== false) {
        const promptDeliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
          userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: NOW - 40_000,
          serverTime: NOW - 40_000,
          learningVoidId: voidId,
          blueprintRevisionId,
          objectiveId: spec.targetObjectiveId,
          studySessionId,
          ...(threadId && activityId ? { threadId, activityId } : {}),
          purpose: spec.stage === 'practice' ? 'practice' : 'teaching',
          status: 'granted',
          projectionDigest: promptDigest,
          deliveryReceiptHash: await privacyDigest(['slot-prompt-delivery', studySessionId, spec.stage, promptDigest]),
          policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          provenanceVersion: 'learn-v2.slot-prompt-delivery.v1',
        })

        const slotId = await ctx.db.insert('learnResponseSlots', {
          userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: NOW - 35_000,
          evidenceStatus: 'available',
          scopeKind: 'v2',
          learningVoidId: voidId,
          blueprintRevisionId,
          objectiveId: spec.targetObjectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: contract.version,
          assessmentContractDigest: contractDigest,
          depth: 'working',
          contextPins: baseContextPins,
          stage: spec.stage,
          slotKey: `slot:${spec.stage}:v1`,
          blockId: promptSurfaceId,
          promptDigest,
          promptRevision: 1,
          responseFormatVersion: 'learn-v2.short-text.v1',
          deliveryExposureId: promptDeliveryExposureId,
          revision: 1,
          status: 'open',
          confidenceRequested: false,
          targetObjectiveId: spec.targetObjectiveId,
          targetRole: spec.targetRole,
          promptSurfaceRole: spec.promptRole,
          guideSurfaceRole: spec.guideRole,
          guideDigest,
          guideRevision: 1,
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        })
        slots[spec.stage] = slotId
      }
    }

    if (!options.directCanvasApplication) {
      if (retrievalApplicability === 'selected') {
        await insertSurfaceAndSlot({
          stage: 'retrieval',
          blockKind: 'retrieval',
          promptRole: 'retrieval_prompt',
          guideRole: 'retrieval_guide',
          targetObjectiveId: priorObjectiveId,
          targetRole: 'prior_objective',
          promptText: 'From memory, explain how impulse relates to change in momentum.',
          promptClaims: [0],
          guideText: `${CANARY_RETRIEVAL_GUIDE}: Impulse equals net force times time interval, which equals the object change in momentum.`,
          guidePoints: ['Connect net force multiplied by duration to momentum change.'],
          guideClaims: [0],
        })
      }

      await insertSurfaceAndSlot({
        stage: 'prediction',
        blockKind: 'cold_attempt',
        promptRole: 'prediction_prompt',
        guideRole: 'prediction_guide',
        targetObjectiveId: primaryObjectiveId,
        targetRole: 'primary_objective',
        promptText: 'Predict what happens to total system momentum when two carts stick together on a frictionless track.',
        promptClaims: [1],
        guideText: `${CANARY_PREDICTION_GUIDE}: Total linear momentum stays equal before and after an isolated collision.`,
        guidePoints: ['Total momentum is unchanged when net external force is zero.'],
        guideClaims: [1],
      })

      const explanationBody = makeRichBody('Explanation: In an isolated system, internal forces cancel in pairs so total momentum is conserved.', [1])
      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId,
        order: blockOrder++,
        kind: 'explanation',
        content: 'Explanation: In an isolated system, internal forces cancel in pairs so total momentum is conserved.',
        claimOrdersJson: JSON.stringify([1]),
        surfaceId: issueServerLearnV2SurfaceId('explanation_body'),
        surfaceRole: 'explanation_body',
        surfacePath: 'surfaces.explanation_body',
        targetObjectiveId: primaryObjectiveId,
        caseRole: 'none',
        releaseBoundary: 'after_prediction_response',
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: JSON.stringify(explanationBody),
        canonicalTextDigest: sha256LearnDigest(canonicalLearnV2SurfaceText(explanationBody, null)),
      })

      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId,
        order: blockOrder++,
        kind: 'worked_example',
        content: workedExampleText,
        claimOrdersJson: JSON.stringify([1]),
        surfaceId: issueServerLearnV2SurfaceId('worked_example_body'),
        surfaceRole: 'worked_example_body',
        surfacePath: 'surfaces.worked_example_body',
        targetObjectiveId: primaryObjectiveId,
        caseRole: 'worked_example_a',
        caseAlias: caseAliasA,
        releaseBoundary: 'after_prediction_response',
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: JSON.stringify(workedBody),
        canonicalTextDigest: workedDigest,
      })

      await insertSurfaceAndSlot({
        stage: 'practice',
        blockKind: 'faded_example',
        promptRole: 'practice_prompt',
        guideRole: 'practice_guide',
        targetObjectiveId: primaryObjectiveId,
        targetRole: 'primary_objective',
        promptText: practicePromptBodyText,
        promptClaims: [1],
        guideText: `${CANARY_PRACTICE_GUIDE}: Divide 12 kg*m/s by 6 kg to get 2 m/s because momentum is conserved.`,
        guidePoints: ['Divide total initial momentum by the combined mass.', 'State that momentum conservation justifies equating initial and final momentum.'],
        guideClaims: [2],
        caseRole: 'faded_practice_p',
        caseAlias: caseAliasP,
        fadedPractice: fadedPracticeMeta,
      })

      await insertSurfaceAndSlot({
        stage: 'teach_back',
        blockKind: 'confidence_teach_back',
        promptRole: 'teach_back_prompt',
        guideRole: 'teach_back_guide',
        targetObjectiveId: primaryObjectiveId,
        targetRole: 'primary_objective',
        promptText: 'In your own words, explain why total momentum is conserved during an isolated collision.',
        promptClaims: [1],
        guideText: `${CANARY_TEACH_BACK_GUIDE}: Using teaching cases A and P, internal collision forces are equal and opposite so total system momentum stays constant.`,
        guidePoints: ['State the zero net external force condition.', 'Connect conservation to solving for unknown post-collision velocity.'],
        guideClaims: [1],
        createSlot: !options.skipTeachBackSlot,
      })
    }

    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: blockOrder++,
      kind: 'independent_application',
      content: applicationPromptText,
      claimOrdersJson: JSON.stringify([1]),
      surfaceId: issueServerLearnV2SurfaceId('independent_application_prompt'),
      surfaceRole: 'independent_application_prompt',
      surfacePath: 'surfaces.independent_application_prompt',
      targetObjectiveId: primaryObjectiveId,
      caseRole: 'independent_application_b',
      caseAlias: caseAliasB,
      releaseBoundary: 'after_practice_response',
      provenanceTier: 'T0_accepted_evidence',
      richBodyJson: JSON.stringify(appBody),
      canonicalTextDigest: appDigest,
    })

    return {
      folderId,
      voidId,
      blueprintRevisionId,
      priorObjectiveId,
      primaryObjectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      primarySourceSnapshotId,
      primarySourceIdentityId,
      primarySourceExcerptId,
      retrievalSourceSnapshotId,
      retrievalSourceIdentityId,
      retrievalSourceExcerptId,
      slots,
      threadId,
      activityId,
      caseIdB,
      caseIdP,
    }
  })

  return {
    t,
    owner,
    foreign,
    caseAliasA,
    caseAliasP,
    caseAliasB,
    ...result,
  }
}

async function commitStage(
  f: SeededFixture,
  stage: LearnV2FormativeStage,
  text: string,
  key: string,
  opts?: { expectedRevision?: number, confidence?: number },
) {
  const slotId = f.slots[stage]!
  return await f.owner.mutation(api.learnV2Responses.acceptResponse, {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: key,
    response: {
      target: { responseSlotId: slotId },
      expectedRevision: opts?.expectedRevision ?? 1,
      payload: { kind: 'text', text },
      ...(opts?.confidence === undefined ? {} : { confidence: opts.confidence }),
    },
  })
}

async function commitAllPreApplicationStages(f: SeededFixture) {
  if (f.slots.retrieval) {
    const r = await commitStage(f, 'retrieval', 'Impulse equals force times time, which changes momentum.', 'key_retrieval_commit_0001')
    expect(r.kind).toBe('accepted')
  }
  if (f.slots.prediction) {
    const p = await commitStage(f, 'prediction', 'Total momentum stays constant because no external force acts.', 'key_prediction_commit_0001')
    expect(p.kind).toBe('accepted')
  }
  if (f.slots.practice) {
    const pr = await commitStage(f, 'practice', 'Divide 12 kg*m/s by 6 kg to get 2 m/s.', 'key_practice_commit_0001')
    expect(pr.kind).toBe('accepted')
  }
}

afterEach(() => {
  flags.hasEpochs = false
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
  flags.responses = false
  flags.scoring = false
  flags.delivery = false
  flags.phaseG = false
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, ORIGINAL_PILOT_MANIFEST)
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Phase D10 formative response commit and reference-comparison feedback', () => {
  test('obeys master phaseDAdmission before phaseDCanvasAdmission on rollback', async () => {
    // M1 Closed-Beta ships the initial frozen epoch; mocked controls below verify rollback-off behavior.
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toHaveLength(1)
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
    })

    const f = await createFormativeFixture({ canvas: true })

    // Default-off: all new endpoints return disabled unavailable with zero mutations.
    expect(await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'off_feedback_key_12345678',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 1,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      reasonCode: 'phase_d_teaching_disabled',
    })
    expect(await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      reasonCode: 'phase_d_teaching_disabled',
      retainedWork: null,
    })
    expect(await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })).toEqual({
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      reasonCode: 'phase_d_teaching_disabled',
    })

    // Master kill-switch precedence: phaseDAdmission=false blocks even when phaseDCanvasAdmission=true.
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: false, phaseDCanvasAdmission: true, responses: true })
    expect(await commitStage(f, 'retrieval', 'Impulse changes momentum.', 'key_master_off_12345678')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'disabled',
    })
    expect(await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'canvas',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })

    // Today enabled, Canvas disabled: Canvas flow remains disabled.
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: false, responses: true })
    expect(await commitStage(f, 'retrieval', 'Impulse changes momentum.', 'key_canvas_off_12345678')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'disabled',
    })
    expect(await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'canvas',
    })).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })
  })

  test('covers blank rejection, written non-answer acceptance, no confidence requirement, replay, changed payload, and immutability', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    // Blank input is rejected without committing or advancing stage.
    const blankRes = await commitStage(f, 'retrieval', '   \n\t  ', 'key_blank_retrieval_0001')
    expect(blankRes).toMatchObject({ kind: 'rejected', reasonCode: 'empty_response' })

    // Confidence on formative slot is rejected without committing.
    const confRes = await commitStage(f, 'retrieval', 'I do not remember.', 'key_conf_retrieval_0001', { confidence: 3 })
    expect(confRes).toMatchObject({ kind: 'rejected', reasonCode: 'confidence_not_requested' })

    // Oversized (>12,000 code units) is rejected without committing.
    const oversizedRes = await commitStage(f, 'retrieval', 'a'.repeat(12_001), 'key_big_retrieval_0001')
    expect(oversizedRes).toMatchObject({ kind: 'rejected', reasonCode: 'payload_too_large' })

    // Foreign user with same subject under a different issuer is denied.
    await expect(f.foreign.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'key_foreign_retrieval_001',
      response: {
        target: { responseSlotId: f.slots.retrieval! },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Foreign attempt' },
      },
    })).rejects.toThrow()

    // Stage remains unadvanced after all failures.
    const beforeAccept = await f.t.run(ctx => ctx.db.get(f.studySessionId))
    expect(beforeAccept?.formativeStageState?.retrieval).toBe('open')
    expect(await f.t.run(ctx => ctx.db.query('learnResponses').take(4))).toHaveLength(0)

    // Written non-answer IS allowed as valid formative work (no confidence needed).
    const nonAnswerKey = 'key_non_answer_ret_0001'
    const accepted = await commitStage(f, 'retrieval', 'I cannot recall the impulse relationship right now.', nonAnswerKey)
    expect(accepted).toMatchObject({ kind: 'accepted', phase: 'accepted', revision: 2, bodyAvailability: 'available' })

    // Exact same key + same payload replays the exact same receipt.
    const replayed = await commitStage(f, 'retrieval', 'I cannot recall the impulse relationship right now.', nonAnswerKey)
    expect(replayed).toEqual(accepted)

    // Same key + changed payload conflicts.
    const changedPayload = await commitStage(f, 'retrieval', 'Changed answer text', nonAnswerKey)
    expect(changedPayload).toMatchObject({ kind: 'rejected', reasonCode: 'idempotency_conflict' })

    // Different key cannot overwrite or get another answer chance on the same slot.
    const secondTry = await commitStage(f, 'retrieval', 'Second try answer', 'key_second_try_ret_0002', { expectedRevision: 2 })
    expect(secondTry).toMatchObject({ kind: 'rejected', reasonCode: 'already_accepted' })

    // Exactly one immutable response + body stored; slot has feedbackEligibleAt set.
    const stored = await f.t.run(async ctx => ({
      responses: await ctx.db.query('learnResponses').take(4),
      bodies: await ctx.db.query('learnResponseBodies').take(4),
      slot: await ctx.db.get(f.slots.retrieval!),
    }))
    expect(stored.responses).toHaveLength(1)
    expect(stored.bodies).toHaveLength(1)
    expect(stored.slot?.feedbackEligibleAt).toBe(NOW)
    expect(stored.slot?.feedbackDeliveryExposureId).toBeUndefined()
  })

  test('enforces stage order prerequisites and prevents guide/claim/fallback leakage prior to recorded delivery', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    // Cannot skip ahead to prediction or practice before retrieval is committed.
    expect(await commitStage(f, 'prediction', 'Skipping retrieval.', 'key_skip_pred_0000000001')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'stale_revision',
    })
    expect(await commitStage(f, 'practice', 'Skipping retrieval and prediction.', 'key_skip_prac_0000000001')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'stale_revision',
    })

    // Before acceptance: stage projection exposes ONLY retrieval_prompt, ZERO guides, ZERO canary guide/rubric/app text.
    const stage0 = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(stage0.status).toBe('available')
    if (stage0.status !== 'available') throw new Error('expected available')
    expect(stage0.surfaces.map(s => s.role)).toEqual(['retrieval_prompt'])
    expect(stage0.claims.map(c => c.order)).toEqual([0])
    const serializedStage0 = JSON.stringify(stage0)
    for (const canary of [
      CANARY_RUBRIC_CRITERION,
      CANARY_RETRIEVAL_GUIDE,
      CANARY_PREDICTION_GUIDE,
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_TEACH_BACK_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_PRACTICE_GUIDE_CLAIM,
    ]) {
      expect(serializedStage0).not.toContain(canary)
    }

    // Before acceptance: deliverFormativeFeedback and getFormativeFeedback are denied/withheld.
    expect(await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_early_guide_00000001',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 1,
      flow: 'today',
    })).toMatchObject({ status: 'denied', reasonCode: 'response_required_before_guide' })
    expect(await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })).toMatchObject({ status: 'withheld', reasonCode: 'response_required_before_guide' })

    // Commit retrieval -> query STILL withholds guide until deliverFormativeFeedback records exposure!
    const retAccept = await commitStage(f, 'retrieval', 'Force times time changes momentum.', 'key_ret_valid_0000000001')
    expect(retAccept.kind).toBe('accepted')
    const preGrantRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })
    expect(preGrantRead).toMatchObject({ status: 'withheld', reasonCode: 'stage_not_delivered' })
    expect(JSON.stringify(preGrantRead)).not.toContain(CANARY_RETRIEVAL_GUIDE)

    // Deliver retrieval comparison guide -> writes exposure ledger and returns safe receipt (no guide prose in mutation return).
    const grant1 = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_deliver_ret_guide_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(grant1.status).toBe('granted')
    if (grant1.status !== 'granted') throw new Error('expected granted')
    expect(grant1.replayed).toBe(false)
    expect(grant1.assistedOpportunityId).toBeNull()
    expect(grant1.receipt.feedbackMode).toBe('reference_comparison')
    expect(grant1.receipt.evaluationStatus).toBe('not_evaluated')
    expect(JSON.stringify(grant1)).not.toContain(CANARY_RETRIEVAL_GUIDE)

    // Verify exposure row recorded in learnAssessmentExposures.
    const exposure = await f.t.run(ctx => ctx.db.get(grant1.receipt.deliveryExposureId))
    expect(exposure).toMatchObject({
      purpose: 'feedback',
      status: 'granted',
      objectiveId: f.priorObjectiveId,
      projectionDigest: grant1.receipt.guideDigest,
      policyVersion: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    })

    // Same-key replay and new-key refresh both recover the exact same deliveryExposureId & guide revision!
    const replaySameKey = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_deliver_ret_guide_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(replaySameKey).toMatchObject({
      status: 'granted',
      replayed: true,
      receipt: grant1.receipt,
    })

    const refreshNewKey = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_deliver_ret_refresh2',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(refreshNewKey).toMatchObject({
      status: 'granted',
      replayed: true,
      receipt: grant1.receipt,
    })

    // Reusing the same idempotencyKey on a DIFFERENT slot returns idempotency_conflict.
    expect(await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_deliver_ret_guide_01',
      responseSlotId: f.slots.prediction!,
      expectedSlotRevision: 1,
      flow: 'today',
    })).toMatchObject({ status: 'denied', reasonCode: 'idempotency_conflict' })

    // Now getFormativeFeedback returns ONLY retrieval_guide and its safe claim 0 (no other guides/claims/rubric!).
    const feedback = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })
    expect(feedback.status).toBe('available')
    if (feedback.status !== 'available') throw new Error('expected available')
    expect(feedback.feedbackMode).toBe('reference_comparison')
    expect(feedback.evaluationStatus).toBe('not_evaluated')
    expect(feedback.guide.role).toBe('retrieval_guide')
    expect(feedback.guide.targetObjectiveId).toBe(f.priorObjectiveId)
    expect(feedback.guide.plainText).toContain(CANARY_RETRIEVAL_GUIDE)
    expect(feedback.claims.map(c => c.order)).toEqual([0])
    expect(feedback.retainedWork).toMatchObject({
      bodyAvailability: 'available',
      submittedText: 'Force times time changes momentum.',
    })
    const serializedFeedback = JSON.stringify(feedback)
    for (const canary of [
      CANARY_RUBRIC_CRITERION,
      CANARY_PREDICTION_GUIDE,
      CANARY_PRACTICE_FINAL_STEP,
      CANARY_PRACTICE_GUIDE,
      CANARY_TEACH_BACK_GUIDE,
      CANARY_APPLICATION_PROMPT,
      CANARY_PRACTICE_GUIDE_CLAIM,
    ]) {
      expect(serializedFeedback).not.toContain(canary)
    }
  })

  test('handles absent (first-session) and unknown retrieval honestly without fabricating retrieval tasks', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })

    // 1) First-session: not_applicable_no_prior_teaching
    const firstSession = await createFormativeFixture({ retrievalApplicability: 'not_applicable_no_prior_teaching' })
    expect(firstSession.slots.retrieval).toBeUndefined()
    const fsState = await firstSession.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: firstSession.studySessionId,
      flow: 'today',
    })
    expect(fsState.status).toBe('available')
    if (fsState.status !== 'available') throw new Error('expected available')
    expect(fsState.retrievalApplicability).toBe('not_applicable_no_prior_teaching')
    expect(fsState.compactStageState.retrieval).toBe('na')
    expect(fsState.surfaces.map(s => s.role)).toEqual(['prediction_prompt'])

    // Prediction and practice commit cleanly -> independent application opens cleanly without a retrieval task!
    await commitAllPreApplicationStages(firstSession)
    const opened = await firstSession.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_first_session_01',
      studySessionId: firstSession.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-first-session',
      candidateCaseRef: firstSession.caseAliasB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')

    // 2) Unknown retrieval history: retrieval_target_unknown
    const unknownRet = await createFormativeFixture({ retrievalApplicability: 'retrieval_target_unknown' })
    const unkState = await unknownRet.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: unknownRet.studySessionId,
      flow: 'today',
    })
    expect(unkState.status).toBe('available')
    if (unkState.status !== 'available') throw new Error('expected available')
    expect(unkState.retrievalApplicability).toBe('retrieval_target_unknown')
    expect(unkState.compactStageState.retrieval).toBe('blocked')
    // Prediction can still proceed while retrieval_target_unknown stays explicit.
    expect(await commitStage(unknownRet, 'prediction', 'Momentum stays conserved.', 'key_unk_pred_0000000001')).toMatchObject({
      kind: 'accepted',
    })
    expect(await commitStage(unknownRet, 'practice', 'Divide 12 by 6 = 2 m/s.', 'key_unk_prac_0000000001')).toMatchObject({
      kind: 'accepted',
    })
    // Clean application opening explicitly reports retrieval_target_unknown instead of silently fabricating retrieval.
    const blockedOpen = await unknownRet.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_unknown_ret_001',
      studySessionId: unknownRet.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-unk-ret',
      candidateCaseRef: unknownRet.caseAliasB,
      flow: 'today',
    })
    expect(blockedOpen).toMatchObject({
      status: 'blocked',
      code: 'teaching_not_closed',
      reasonCodes: expect.arrayContaining(['retrieval_target_unknown']),
    })
  })

  test('enforces missing final step on faded practice before acceptance and withholds finalStepSummary until practice_guide grant', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })

    // 1) Missing faded step (suppliedStepCount === totalSteps) is rejected at acceptance.
    const noOmittedStep = await createFormativeFixture({
      retrievalApplicability: 'not_applicable_no_prior_teaching',
      missingFadedStepInPracticePrompt: true,
    })
    expect(await commitStage(noOmittedStep, 'prediction', 'Total momentum conserved.', 'key_nofade_pred_00000001')).toMatchObject({ kind: 'accepted' })
    expect(await commitStage(noOmittedStep, 'practice', 'Final step is 2 m/s.', 'key_nofade_prac_00000001')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'pins_mismatch',
    })

    // 2) Practice prompt that leaks finalStepSummary is rejected at acceptance and withheld in projection.
    const leakedStep = await createFormativeFixture({
      retrievalApplicability: 'not_applicable_no_prior_teaching',
      leakFinalStepInPracticePrompt: true,
    })
    expect(await commitStage(leakedStep, 'prediction', 'Total momentum conserved.', 'key_leak_pred_0000000001')).toMatchObject({ kind: 'accepted' })
    const leakStage = await leakedStep.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: leakedStep.studySessionId,
      flow: 'today',
    })
    expect(JSON.stringify(leakStage)).not.toContain(CANARY_PRACTICE_FINAL_STEP)
    expect(await commitStage(leakedStep, 'practice', '2 m/s', 'key_leak_prac_0000000001')).toMatchObject({
      kind: 'rejected',
      reasonCode: 'pins_mismatch',
    })

    // 3) Valid faded practice: prompt exposes fadedPracticePrompt (no finalStepSummary), guide exposes fadedPracticeGuide after grant!
    const valid = await createFormativeFixture({ retrievalApplicability: 'not_applicable_no_prior_teaching' })
    expect(await commitStage(valid, 'prediction', 'Total momentum conserved.', 'key_valid_pred_000000001')).toMatchObject({ kind: 'accepted' })
    const prePracticeState = await valid.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: valid.studySessionId,
      flow: 'today',
    })
    expect(prePracticeState.status).toBe('available')
    if (prePracticeState.status !== 'available') throw new Error('expected available')
    const practicePromptSurf = prePracticeState.surfaces.find(s => s.role === 'practice_prompt')
    expect(practicePromptSurf?.fadedPracticePrompt).toEqual({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
    })
    expect(practicePromptSurf?.fadedPracticeGuide).toBeNull()
    expect(JSON.stringify(prePracticeState)).not.toContain(CANARY_PRACTICE_FINAL_STEP)
    expect(JSON.stringify(prePracticeState)).not.toContain(CANARY_PRACTICE_GUIDE_CLAIM)

    expect(await commitStage(valid, 'practice', 'Divide 12 by 6 to get 2 m/s.', 'key_valid_prac_000000001')).toMatchObject({ kind: 'accepted' })
    const granted = await valid.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_deliver_practice_001',
      responseSlotId: valid.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(granted.status).toBe('granted')
    if (granted.status !== 'granted') throw new Error('expected granted')
    // Exposure is case-linked to instructional faded practice case P.
    const pracExposure = await valid.t.run(ctx => ctx.db.get(granted.receipt.deliveryExposureId))
    expect(pracExposure?.caseId).toBe(valid.caseIdP)

    const pracFeedback = await valid.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: valid.slots.practice!,
      flow: 'today',
    })
    expect(pracFeedback.status).toBe('available')
    if (pracFeedback.status !== 'available') throw new Error('expected available')
    expect(pracFeedback.guide.fadedPracticeGuide).toEqual({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
      finalStepSummary: CANARY_PRACTICE_FINAL_STEP,
    })
    expect(pracFeedback.claims.map(c => c.order)).toEqual([2])
  })

  test('handles feedback/open/seal races, records D4 assistance during open ordinary B, and denies test-only help', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    // Cannot open independent application B before retrieval/prediction/practice are committed.
    const blockedOpen = await f.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_too_early_00001',
      studySessionId: f.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-race-1',
      candidateCaseRef: f.caseAliasB,
      flow: 'today',
    })
    expect(blockedOpen).toMatchObject({ status: 'blocked', code: 'teaching_not_closed' })

    // Commit retrieval, prediction, practice -> deliver retrieval guide BEFORE opening B (pure teaching, NOT assistance!).
    await commitAllPreApplicationStages(f)
    const preOpenGrant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_ret_guide_pre_open_1',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(preOpenGrant).toMatchObject({ status: 'granted', assistedOpportunityId: null, assistanceDeliveryExposureId: null })

    // Open independent application B cleanly.
    const opened = await f.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_clean_000000001',
      studySessionId: f.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-race-1',
      candidateCaseRef: f.caseAliasB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('expected opened')

    // Silently reading an already-granted guide while clean ordinary B is open is withheld until D4 assistance is recorded!
    const silentRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })
    expect(silentRead).toMatchObject({ status: 'withheld', reasonCode: 'guide_withheld_test_open' })

    // Requesting practice guide delivery WHILE ordinary B is open records assistance through D4 on B!
    const assistedDeliver = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_prac_guide_during_b1',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(assistedDeliver.status).toBe('granted')
    if (assistedDeliver.status !== 'granted') throw new Error('expected granted')
    expect(assistedDeliver.assistedOpportunityId).toBe(opened.assessmentOpportunityId)
    expect(assistedDeliver.assistanceDeliveryExposureId).toBeTruthy()

    // Now reading practice guide succeeds because B is permanently recorded as assisted in D4.
    const assistedRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.practice!,
      flow: 'today',
    })
    expect(assistedRead.status).toBe('available')

    // Now open a test-only delayed check in the same Void: BOTH deliverFormativeFeedback (replay!) and getFormativeFeedback are DENIED!
    const { registry } = await (await import('./lib/learnV2MeasurementScorerInventory')).getLearnMeasurementScorer()
    const { binding } = registry.resolveNew({
      kind: 'legacy_published',
      publishedContent: {
        providerModel: 'openai/gpt-4o-mini',
        requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
      },
    })
    const testOnlyOppId = await f.t.run(async (ctx) => {
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        learningVoidId: f.voidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: 'd10-test-only-assignment',
        epoch: 'd10.epoch.v1',
        baselineSha: '0'.repeat(40),
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'cohort.v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: 'history.v1',
        instrumentationEpoch: 'd10-epoch.v1',
        exclusionReasons: [],
        status: 'considered',
        protocolStatus: 'protocol_not_frozen',
        reasonCode: 'test_only_fixture',
      })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: f.voidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
        depth: 'working',
        contextPins: {
          kind: 'planned_measurement',
          studyPlanId: f.studyPlanId,
          studyPlanRevisionId: f.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
        },
        evidenceStatus: 'available',
        delayedCheckId: 'test-only-check-d10',
        purpose: {
          kind: 'measurement_cold',
          assignmentId,
          protocolVersion: 'protocol.v1',
        },
        assessmentPins: {
          kind: 'calibration',
          caseId: f.caseIdB,
          promptDigest: `sha256:${'e'.repeat(64)}`,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
          supportManifestDigest: `sha256:${'1'.repeat(64)}`,
        },
        scoringBinding: binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        operationalEligibility: 'eligible',
        openAt: NOW - 1000,
        closeAt: NOW + 100_000,
        checkSequence: 0,
        originalSlot: true,
      })
      return oppId
    })

    // Replay of already-granted practice guide during open test-only check is DENIED and records requested_denied!
    const deniedReplay = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_prac_guide_during_tc',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(deniedReplay).toMatchObject({ status: 'denied', reasonCode: 'guide_withheld_test_open' })
    const deniedRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.practice!,
      flow: 'today',
    })
    expect(deniedRead).toMatchObject({ status: 'withheld', reasonCode: 'guide_withheld_test_open' })

    const denialExposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', OWNER.tokenIdentifier).eq('assessmentOpportunityId', testOnlyOppId))
      .take(4))
    expect(denialExposures).toMatchObject([{ purpose: 'assistance_requested_denied', status: 'requested_denied' }])
  })

  test('gates teach_back guide on both teach_back acceptance AND application sealing, including atomic final bundle', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })

    // 1) Standalone teach_back before application sealing -> withheld until application seals!
    const f1 = await createFormativeFixture()
    await commitAllPreApplicationStages(f1)
    const opened1 = await f1.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_tb_seq_00000001',
      studySessionId: f1.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-tb-1',
      candidateCaseRef: f1.caseAliasB,
      flow: 'today',
    })
    if (opened1.status !== 'opened') throw new Error('expected opened')

    // Align teach_back slot's pinned sessionRevision with the opened session revision (2).
    await f1.t.run(async (ctx) => {
      const tbSlot = (await ctx.db.get(f1.slots.teach_back!))!
      if (tbSlot.scopeKind === 'v2' && tbSlot.contextPins.kind === 'session') {
        await ctx.db.patch(tbSlot._id, {
          contextPins: { ...tbSlot.contextPins, sessionRevision: 2 },
        })
      }
    })

    // Commit teach_back while application is still open (unsealed).
    const tbAccept = await commitStage(f1, 'teach_back', 'Internal forces cancel so total momentum stays constant.', 'key_tb_standalone_000001')
    expect(tbAccept.kind).toBe('accepted')
    const sessionAfterTb = await f1.t.run(ctx => ctx.db.get(f1.studySessionId))
    expect(sessionAfterTb?.formativeStageState?.teachBack).toBe('seal_wait')

    // teach_back_guide is DENIED/WITHHELD before application sealing!
    expect(await f1.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_tb_guide_before_seal',
      responseSlotId: f1.slots.teach_back!,
      expectedSlotRevision: 2,
      flow: 'today',
    })).toMatchObject({ status: 'denied', reasonCode: 'application_not_sealed' })
    expect(await f1.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f1.slots.teach_back!,
      flow: 'today',
    })).toMatchObject({ status: 'withheld', reasonCode: 'application_not_sealed' })

    // Seal application B -> unlocks teach_back feedback eligibility atomically!
    const appSealed = await f1.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'key_seal_app_after_tb_01',
        response: {
          target: { assessmentOpportunityId: opened1.assessmentOpportunityId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Final velocity = (3*v1 + 5*v2)/8 by momentum conservation.' },
          confidence: 4,
        },
      },
    })
    expect(appSealed).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })

    const tbGranted = await f1.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_tb_guide_after_seal1',
      responseSlotId: f1.slots.teach_back!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(tbGranted.status).toBe('granted')
    const tbRead = await f1.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f1.slots.teach_back!,
      flow: 'today',
    })
    expect(tbRead.status).toBe('available')
    if (tbRead.status !== 'available') throw new Error('expected available')
    expect(tbRead.guide.plainText).toContain(CANARY_TEACH_BACK_GUIDE)
    expect(JSON.stringify(tbRead)).not.toContain(CANARY_RUBRIC_CRITERION)

    // 2) Atomic final bundle (teach_back + application/confidence in one transaction).
    const f2 = await createFormativeFixture()
    await commitAllPreApplicationStages(f2)
    const opened2 = await f2.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_bundle_00000001',
      studySessionId: f2.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-bundle-1',
      candidateCaseRef: f2.caseAliasB,
      flow: 'today',
    })
    if (opened2.status !== 'opened') throw new Error('expected opened')

    await f2.t.run(async (ctx) => {
      const tbSlot = (await ctx.db.get(f2.slots.teach_back!))!
      if (tbSlot.scopeKind === 'v2' && tbSlot.contextPins.kind === 'session') {
        await ctx.db.patch(tbSlot._id, {
          contextPins: { ...tbSlot.contextPins, sessionRevision: 2 },
        })
      }
    })

    // Failed bundle (blank teachBack) commits NEITHER teachBack NOR application!
    await expect(f2.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'key_bundle_fail_blank_01',
        teachBack: {
          target: { responseSlotId: f2.slots.teach_back! },
          expectedRevision: 1,
          payload: { kind: 'text', text: '   ' },
        },
        application: {
          target: { assessmentOpportunityId: opened2.assessmentOpportunityId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'My application answer.' },
          confidence: 4,
        },
      },
    })).rejects.toThrow('Invalid Learn request')
    const oppStillOpen = await f2.t.run(ctx => ctx.db.get(opened2.assessmentOpportunityId))
    expect(oppStillOpen?.phase).toBe('test_open')
    expect(oppStillOpen?.submissionId).toBeUndefined()
    const tbStillOpen = await f2.t.run(ctx => ctx.db.get(f2.slots.teach_back!))
    expect(tbStillOpen?.status).toBe('open')
    expect(tbStillOpen?.submissionId).toBeUndefined()

    // Valid atomic final bundle commits BOTH and immediately enables teach_back_guide while scoring is still pending!
    const okBundle = await f2.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'key_bundle_ok_0000000001',
        teachBack: {
          target: { responseSlotId: f2.slots.teach_back! },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'In an isolated system, total momentum is conserved across collisions.' },
        },
        application: {
          target: { assessmentOpportunityId: opened2.assessmentOpportunityId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Equate initial and final momentum to solve for final cart velocity.' },
          confidence: 5,
        },
      },
    })
    expect(okBundle).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })

    const bundleTbSlot = await f2.t.run(ctx => ctx.db.get(f2.slots.teach_back!))
    expect(bundleTbSlot?.status).toBe('accepted')
    expect(bundleTbSlot?.feedbackEligibleAt).toBe(NOW)

    const bundleGrant = await f2.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_bundle_tb_deliver_01',
      responseSlotId: f2.slots.teach_back!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(bundleGrant.status).toBe('granted')
    const bundleGuide = await f2.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f2.slots.teach_back!,
      flow: 'today',
    })
    expect(bundleGuide.status).toBe('available')
  })

  test('supports Today + Canvas entry paths, honors direct Canvas applicability, and blocks Canvas wrapper bypass of attached lessons', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, phaseDCanvasAdmission: true, responses: true })

    // 1) Direct Canvas application (no retrieval/prediction/practice prompts declared) opens directly!
    const directCanvas = await createFormativeFixture({
      retrievalApplicability: 'not_applicable_no_prior_teaching',
      canvas: true,
      directCanvasApplication: true,
    })
    const directStage = await directCanvas.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: directCanvas.studySessionId,
      flow: 'canvas',
    })
    expect(directStage).toMatchObject({ status: 'available', applicationReady: true, applicationBlockingReasons: [] })
    const openedDirect = await directCanvas.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_direct_canvas_00001',
      studySessionId: directCanvas.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-canvas-direct',
      candidateCaseRef: directCanvas.caseAliasB,
      flow: 'canvas',
    })
    expect(openedDirect.status).toBe('opened')

    // 2) Canvas wrapper attached to a full teaching lesson CANNOT bypass required formative tasks!
    const attachedCanvas = await createFormativeFixture({ canvas: true })
    const blockedCanvasOpen = await attachedCanvas.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_attached_bypass_001',
      studySessionId: attachedCanvas.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-canvas-attached',
      candidateCaseRef: attachedCanvas.caseAliasB,
      flow: 'canvas',
    })
    expect(blockedCanvasOpen).toMatchObject({ status: 'blocked', code: 'teaching_not_closed' })

    // Commit on Canvas, deliver guide on Canvas, and recover identical guide/receipt when switching to Today!
    await commitAllPreApplicationStages(attachedCanvas)
    const canvasGrant = await attachedCanvas.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_canvas_deliver_prac1',
      responseSlotId: attachedCanvas.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })
    expect(canvasGrant.status).toBe('granted')
    if (canvasGrant.status !== 'granted') throw new Error('expected granted')

    const todaySwitchReplay = await attachedCanvas.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_today_switch_prac_02',
      responseSlotId: attachedCanvas.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(todaySwitchReplay).toMatchObject({
      status: 'granted',
      replayed: true,
      receipt: canvasGrant.receipt,
    })

    const todayGuide = await attachedCanvas.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: attachedCanvas.slots.practice!,
      flow: 'today',
    })
    const canvasGuide = await attachedCanvas.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: attachedCanvas.slots.practice!,
      flow: 'canvas',
    })
    expect(todayGuide).toEqual(canvasGuide)
  })

  test('retains permitted work on source loss, returns feedback unavailable, enforces purge, and preserves flag-off export', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    const retAccepted = await commitStage(f, 'retrieval', 'My retained impulse explanation.', 'key_purge_ret_0000000001')
    expect(retAccepted.kind).toBe('accepted')
    const retGrant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_purge_ret_deliver_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(retGrant.status).toBe('granted')

    // Verify flag-off owner export BEFORE purge includes retained own work & safe metadata without private rubric or guide leak.
    setPhaseDFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    const authBefore = await authorizeExport(f.owner)
    const exportBeforePurgeResponses = await f.owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnResponses',
      paginationOpts: { numItems: 20, cursor: null },
      authorizationId: authBefore,
    })
    const exportBeforePurgeBodies = await f.owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnResponseBodies',
      paginationOpts: { numItems: 20, cursor: null },
      authorizationId: authBefore,
    })
    expect(exportBeforePurgeResponses.page).toHaveLength(1)
    expect(exportBeforePurgeBodies.page).toMatchObject([
      { payload: { kind: 'text', text: 'My retained impulse explanation.' } },
    ])
    expect(JSON.stringify(exportBeforePurgeResponses)).not.toContain(CANARY_RUBRIC_CRITERION)
    expect(JSON.stringify(exportBeforePurgeBodies)).not.toContain(CANARY_RETRIEVAL_GUIDE)

    // Re-enable Phase D and simulate source loss via purgeSourceEvidence on retrievalSourceIdentityId!
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: f.retrievalSourceIdentityId,
    })
    await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())

    // Replay of deliverFormativeFeedback and getFormativeFeedback MUST return unavailable (never stale cached guide!).
    const afterPurgeDeliver = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_purge_ret_deliver_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(afterPurgeDeliver).toMatchObject({
      status: 'unavailable',
      reasonCode: 'retrieval_evidence_unavailable',
    })
    const afterPurgeRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })
    expect(afterPurgeRead).toMatchObject({
      status: 'unavailable',
      reasonCode: 'retrieval_evidence_unavailable',
      retainedWork: { bodyAvailability: 'purged' },
    })
    expect(JSON.stringify(afterPurgeRead)).not.toContain(CANARY_RETRIEVAL_GUIDE)
    expect(JSON.stringify(afterPurgeRead)).not.toContain('My retained impulse explanation.')

    // Flag-off owner export AFTER purge preserves safe metadata and marks bodyAvailability: 'purged' with zero leaked bytes!
    setPhaseDFlags({ hasEpochs: false, phaseDAdmission: false, phaseDCanvasAdmission: false, responses: false })
    const authAfter = await authorizeExport(f.owner)
    const exportAfterPurgeResponses = await f.owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnResponses',
      paginationOpts: { numItems: 20, cursor: null },
      authorizationId: authAfter,
    })
    const exportAfterPurgeBodies = await f.owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnResponseBodies',
      paginationOpts: { numItems: 20, cursor: null },
      authorizationId: authAfter,
    })
    expect(exportAfterPurgeResponses.page).toMatchObject([
      { bodyAvailability: 'purged', bodyUnavailableReason: 'evidence_unavailable' },
    ])
    expect(exportAfterPurgeBodies.page).toEqual([])

    // Separate scenario: guide block content lost while permitted response body stays available!
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f2 = await createFormativeFixture({ retrievalApplicability: 'not_applicable_no_prior_teaching' })
    expect(await commitStage(f2, 'prediction', 'Permitted learner prediction prose.', 'key_guide_loss_pred_0001')).toMatchObject({ kind: 'accepted' })
    expect(await f2.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_guide_loss_deliv_001',
      responseSlotId: f2.slots.prediction!,
      expectedSlotRevision: 2,
      flow: 'today',
    })).toMatchObject({ status: 'granted' })
    // Redact only the guide block's richBodyJson (simulating guide source loss while learner response stays permitted).
    await f2.t.run(async (ctx) => {
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', f2.sessionContentId))
        .take(16)
      const predGuide = blocks.find(b => b.surfaceRole === 'prediction_guide')!
      await ctx.db.patch(predGuide._id, { richBodyJson: undefined })
    })
    const retainedRead = await f2.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f2.slots.prediction!,
      flow: 'today',
    })
    expect(retainedRead).toMatchObject({
      status: 'unavailable',
      reasonCode: 'feedback_unavailable',
      retainedWork: {
        bodyAvailability: 'available',
        submittedText: 'Permitted learner prediction prose.',
      },
    })
    expect(JSON.stringify(retainedRead)).not.toContain(CANARY_PREDICTION_GUIDE)
  })

  test('rejects retrieval silently substituting today primary-only sources or missing prior delivery', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    // Rebind retrieval claim 0 to primarySourceSnapshotId (not authorized for priorObjectiveId in learnObjectiveSources).
    await f.t.run(async (ctx) => {
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', f.sessionContentId))
        .take(8)
      const claim0 = claims.find(c => c.order === 0)!
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentClaimId', claim0._id))
        .take(4)
      for (const sup of supports) {
        await ctx.db.patch(sup._id, {
          sourceSnapshotId: f.primarySourceSnapshotId,
          sourceExcerptId: f.primarySourceExcerptId,
        })
      }
    })

    const substituted = await commitStage(f, 'retrieval', 'Attempting retrieval with substituted primary source.', 'key_sub_ret_source_00001')
    expect(substituted).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
    expect(await f.t.run(ctx => ctx.db.query('learnResponses').take(4))).toEqual([])
  })

  test('produces zero mastery, prerequisite, calibration, retention, scheduling, or provider-dispatch side effects', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    await commitAllPreApplicationStages(f)
    for (const stage of ['retrieval', 'prediction', 'practice'] as const) {
      const granted = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: `key_zero_effect_${stage}_0001`,
        responseSlotId: f.slots[stage]!,
        expectedSlotRevision: 2,
        flow: 'today',
      })
      expect(granted.status).toBe('granted')
    }

    const sideEffects = await f.t.run(async ctx => ({
      masteryRecords: await ctx.db.query('masteryRecords').take(8),
      masteryAttempts: await ctx.db.query('masteryAttempts').take(8),
      learnJobs: await ctx.db.query('learnJobs').take(8),
      readinessSnapshots: await ctx.db.query('learnReadinessSnapshots').take(8),
      earnedObligations: await ctx.db.query('learnEarnedObligations').take(8),
      planRevision: await ctx.db.get(f.studyPlanRevisionId),
      responses: await ctx.db.query('learnResponses').take(8),
    }))

    expect(sideEffects.masteryRecords).toEqual([])
    expect(sideEffects.masteryAttempts).toEqual([])
    expect(sideEffects.learnJobs).toEqual([])
    expect(sideEffects.readinessSnapshots).toEqual([])
    expect(sideEffects.earnedObligations).toEqual([])
    expect(sideEffects.planRevision?.revision).toBe(1)
    expect(sideEffects.planRevision?.recordRevision).toBe(1)
    expect(sideEffects.responses).toHaveLength(3)
    for (const row of sideEffects.responses) {
      expect(row.validitySnapshot).toMatchObject({
        status: 'excluded',
        measurementEligible: false,
        masteryEligible: false,
        exclusionReasons: ['formative'],
      })
    }
  })

  test('Stage A R1 P1-1: same-key replay of deliverFormativeFeedback while ordinary application B is open reuses original D4 supportKind', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()
    await commitAllPreApplicationStages(f)

    const opened = await f.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_p1_1_replay_001',
      studySessionId: f.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-p1-1',
      candidateCaseRef: f.caseAliasB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('expected opened')

    // First grant during open ordinary B records corrective_feedback via D4.
    const first = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p1_1_same_key_during_b',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(first.status).toBe('granted')
    if (first.status !== 'granted') throw new Error('expected granted')
    expect(first.replayed).toBe(false)
    expect(first.assistedOpportunityId).toBe(opened.assessmentOpportunityId)
    expect(first.assistanceDeliveryExposureId).toBeTruthy()

    // Exact same-key replay while B is still open MUST reuse original supportKind and never fail D4 idempotency.
    const sameKeyReplay = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p1_1_same_key_during_b',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(sameKeyReplay.status).toBe('granted')
    if (sameKeyReplay.status !== 'granted') throw new Error('expected granted')
    expect(sameKeyReplay.replayed).toBe(true)
    expect(sameKeyReplay.receipt.deliveryExposureId).toBe(first.receipt.deliveryExposureId)
    expect(sameKeyReplay.assistedOpportunityId).toBe(opened.assessmentOpportunityId)
    expect(sameKeyReplay.assistanceDeliveryExposureId).toBe(first.assistanceDeliveryExposureId)

    // New-key refresh while B is open succeeds with redisplayed_teaching and exact same guide exposure.
    const newKeyRefresh = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p1_1_new_key_during_b2',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(newKeyRefresh.status).toBe('granted')
    if (newKeyRefresh.status !== 'granted') throw new Error('expected granted')
    expect(newKeyRefresh.replayed).toBe(true)
    expect(newKeyRefresh.receipt.deliveryExposureId).toBe(first.receipt.deliveryExposureId)
  })

  test('Stage A R1 P1-2: getFormativeStageState withholds all pre-application teaching and formative surfaces while unassisted ordinary B is open', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()
    await commitAllPreApplicationStages(f)

    // Grant retrieval guide BEFORE opening ordinary B.
    const retGrant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p1_2_ret_before_b_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(retGrant.status).toBe('granted')

    const opened = await f.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_p1_2_withhold_1',
      studySessionId: f.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-p1-2',
      candidateCaseRef: f.caseAliasB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')

    const unassistedState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(unassistedState.status).toBe('available')
    if (unassistedState.status !== 'available') throw new Error('expected available')

    const gatedRoles = [
      'retrieval_prompt',
      'retrieval_guide',
      'prediction_prompt',
      'prediction_guide',
      'explanation_body',
      'worked_example_body',
      'practice_prompt',
      'practice_guide',
    ] as const
    const releasedRoles = unassistedState.surfaces.map(s => s.role)
    for (const role of gatedRoles) {
      expect(releasedRoles).not.toContain(role)
      expect(unassistedState.withheldSurfaces).toContainEqual(
        expect.objectContaining({ role, reasonCode: 'test_open' }),
      )
    }

    // Once D4 assistance is recorded on B, pre-application teaching and granted guides can redisplay.
    const assistedDeliver = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p1_2_assist_during_b',
      responseSlotId: f.slots.practice!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(assistedDeliver.status).toBe('granted')

    const assistedState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(assistedState.status).toBe('available')
    if (assistedState.status !== 'available') throw new Error('expected available')
    expect(assistedState.surfaces.map(s => s.role)).toEqual(
      expect.arrayContaining(['explanation_body', 'worked_example_body', 'retrieval_guide', 'practice_guide']),
    )
  })

  test('Stage A R1 P1-3: enforces auth/cohort before rejection receipt writes and replays blank/oversized rejections without throwing', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    // 1) Foreign cohort slot must reject BEFORE writing any rejection receipt (even with blank text).
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.slots.retrieval!, {
        teachingExecutionRef: {
          version: 'learn-v2.teaching-execution.v1',
          kind: 'treatment',
          epochId: 'other.epoch.v1',
          digest: `sha256:${'a'.repeat(64)}`,
        },
      })
    })
    const foreignCohortBlank = await commitStage(f, 'retrieval', '   ', 'key_p1_3_foreign_cohort1')
    expect(foreignCohortBlank).toMatchObject({ kind: 'rejected', reasonCode: 'unauthorized' })
    expect(await f.t.run(ctx => ctx.db.query('learnResponseCommandReceipts').take(8))).toEqual([])

    // Restore slot cohort.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.slots.retrieval!, { teachingExecutionRef: undefined })
    })

    // 2) Invalid idempotencyKey must not persist a rejection receipt.
    const invalidKeyBlank = await commitStage(f, 'retrieval', '   ', 'bad')
    expect(invalidKeyBlank).toMatchObject({ kind: 'rejected', reasonCode: 'empty_response' })
    expect(await f.t.run(ctx => ctx.db.query('learnResponseCommandReceipts').take(8))).toEqual([])

    // 3) Authorized blank text writes rejection receipt; exact same-key replay succeeds without throwing;
    //    changed payload with same key returns idempotency_conflict.
    const blankFirst = await commitStage(f, 'retrieval', '   ', 'key_p1_3_blank_replay_01')
    expect(blankFirst).toMatchObject({ kind: 'rejected', reasonCode: 'empty_response' })
    const blankReplay = await commitStage(f, 'retrieval', '   ', 'key_p1_3_blank_replay_01')
    expect(blankReplay).toMatchObject({ kind: 'rejected', reasonCode: 'empty_response' })
    const blankConflict = await commitStage(f, 'retrieval', 'Now valid text.', 'key_p1_3_blank_replay_01')
    expect(blankConflict).toMatchObject({ kind: 'rejected', reasonCode: 'idempotency_conflict' })

    // 4) Authorized oversized (>12_000 chars) text replays cleanly without throwing.
    const oversizedText = 'x'.repeat(12_001)
    const oversizedFirst = await commitStage(f, 'retrieval', oversizedText, 'key_p1_3_oversized_rep_1')
    expect(oversizedFirst).toMatchObject({ kind: 'rejected', reasonCode: 'payload_too_large' })
    const oversizedReplay = await commitStage(f, 'retrieval', oversizedText, 'key_p1_3_oversized_rep_1')
    expect(oversizedReplay).toMatchObject({ kind: 'rejected', reasonCode: 'payload_too_large' })
  })

  test('Stage A R1 P2-1: getFormativeStageState enforces slot/response live validity, exposure scope, and non-empty T0 claims', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    expect(await commitStage(f, 'retrieval', 'Momentum = mass times velocity.', 'key_p2_1_ret_commit_0001')).toMatchObject({ kind: 'accepted' })
    const retGrant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p2_1_ret_grant_00001',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(retGrant.status).toBe('granted')
    if (retGrant.status !== 'granted') throw new Error('expected granted')

    // Baseline: retrieval_guide is released.
    const before = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(before.status).toBe('available')
    if (before.status !== 'available') throw new Error('expected available')
    expect(before.surfaces.map(s => s.role)).toContain('retrieval_guide')

    // 1) Invalidated response hides retrieval_guide in getFormativeStageState.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(retGrant.receipt.submissionId, { invalidatedAt: NOW })
    })
    const invalidatedResp = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(invalidatedResp.status).toBe('available')
    if (invalidatedResp.status !== 'available') throw new Error('expected available')
    expect(invalidatedResp.compactStageState.retrieval).toBe('open')
    expect(invalidatedResp.surfaces.map(s => s.role)).not.toContain('retrieval_guide')
    expect(invalidatedResp.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_guide', reasonCode: 'not_delivered' }),
    )

    // Restore response, then break exposure objectiveId scope -> withheld as not_delivered.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(retGrant.receipt.submissionId, { invalidatedAt: undefined })
      await ctx.db.patch(retGrant.receipt.deliveryExposureId, { objectiveId: f.primaryObjectiveId })
    })
    const mismatchedScope = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(mismatchedScope.status).toBe('available')
    if (mismatchedScope.status !== 'available') throw new Error('expected available')
    expect(mismatchedScope.surfaces.map(s => s.role)).not.toContain('retrieval_guide')
    expect(mismatchedScope.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_guide', reasonCode: 'not_delivered' }),
    )

    // Restore exposure scope, then empty claimOrders on retrieval_prompt -> withheld!
    await f.t.run(async (ctx) => {
      await ctx.db.patch(retGrant.receipt.deliveryExposureId, { objectiveId: f.priorObjectiveId })
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', f.sessionContentId))
        .take(16)
      const promptBlock = blocks.find(b => b.surfaceRole === 'retrieval_prompt')!
      await ctx.db.patch(promptBlock._id, { claimOrdersJson: JSON.stringify([]) })
    })
    const emptyClaims = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(emptyClaims.status).toBe('available')
    if (emptyClaims.status !== 'available') throw new Error('expected available')
    expect(emptyClaims.surfaces.map(s => s.role)).not.toContain('retrieval_prompt')
    expect(emptyClaims.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_prompt', reasonCode: 'retrieval_evidence_unavailable' }),
    )
  })

  test('Stage A R1 P2-2: rejects slot-to-content/blueprint pin drift with guide_pins_mismatch and enforces exposure scope on replay', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    expect(await commitStage(f, 'retrieval', 'Momentum = m*v.', 'key_p2_2_ret_commit_0001')).toMatchObject({ kind: 'accepted' })
    const granted = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p2_2_ret_grant_00001',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(granted.status).toBe('granted')
    if (granted.status !== 'granted') throw new Error('expected granted')

    // 1) Mutate contentRevision pin on slot so it drifts from content.revision.
    await f.t.run(async (ctx) => {
      const slot = await ctx.db.get(f.slots.retrieval!)
      if (!slot || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') throw new Error('expected session slot')
      await ctx.db.patch(slot._id, {
        contextPins: { ...slot.contextPins, contentRevision: 99 },
      })
    })
    const driftedDeliver = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p2_2_drift_deliver_1',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(driftedDeliver).toMatchObject({ status: 'denied', reasonCode: 'guide_pins_mismatch' })

    const driftedRead = await f.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: f.slots.retrieval!,
      flow: 'today',
    })
    expect(driftedRead).toMatchObject({ status: 'withheld', reasonCode: 'guide_pins_mismatch' })

    // 2) Restore contentRevision pin, then drift exposure objectiveId -> replay denies with guide_pins_mismatch.
    await f.t.run(async (ctx) => {
      const slot = await ctx.db.get(f.slots.retrieval!)
      if (!slot || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') throw new Error('expected session slot')
      await ctx.db.patch(slot._id, {
        contextPins: { ...slot.contextPins, contentRevision: 1 },
      })
      await ctx.db.patch(granted.receipt.deliveryExposureId, { objectiveId: f.primaryObjectiveId })
    })
    const driftedExposureReplay = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p2_2_exp_drift_rep_1',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(driftedExposureReplay).toMatchObject({ status: 'denied', reasonCode: 'guide_pins_mismatch' })
  })

  test('Stage A R1 P2-3: pilot-cancelled and cross-partition pilotScoped test-only checks do not block ordinary formative work', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    const { registry } = await (await import('./lib/learnV2MeasurementScorerInventory')).getLearnMeasurementScorer()
    const { binding } = registry.resolveNew({
      kind: 'legacy_published',
      publishedContent: {
        providerModel: 'openai/gpt-4o-mini',
        requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
      },
    })

    await f.t.run(async (ctx) => {
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        learningVoidId: f.voidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: 'd10-p2-3-assignment',
        epoch: 'd10.epoch.v1',
        baselineSha: '0'.repeat(40),
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'cohort.v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: 'history.v1',
        instrumentationEpoch: 'd10-epoch.v1',
        exclusionReasons: [],
        status: 'considered',
        protocolStatus: 'protocol_not_frozen',
        reasonCode: 'test_only_fixture',
      })
      const baseOpp = {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        scopeKind: 'v2' as const,
        learningVoidId: f.voidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
        depth: 'working' as const,
        contextPins: {
          kind: 'planned_measurement' as const,
          studyPlanId: f.studyPlanId,
          studyPlanRevisionId: f.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
        },
        evidenceStatus: 'available' as const,
        purpose: {
          kind: 'measurement_cold' as const,
          assignmentId,
          protocolVersion: 'protocol.v1',
        },
        assessmentPins: {
          kind: 'calibration' as const,
          caseId: f.caseIdB,
          promptDigest: `sha256:${'e'.repeat(64)}`,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: `sha256:${'f'.repeat(64)}`,
          supportManifestDigest: `sha256:${'1'.repeat(64)}`,
        },
        scoringBinding: binding,
        phase: 'test_open' as const,
        revision: 1,
        eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        operationalEligibility: 'eligible' as const,
        openAt: NOW - 1000,
        closeAt: NOW + 100_000,
        checkSequence: 0,
        originalSlot: true,
      }
      // 1) Ordinary test-only check cancelled by learner must NOT block.
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...baseOpp,
        delayedCheckId: 'test-only-cancelled-p2-3',
        pilotLearnerCancelledAt: NOW,
      })
      // 2) Active test-only check in pilot partition (`pilotScoped: true`) must NOT block ordinary void.
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...baseOpp,
        delayedCheckId: 'test-only-pilot-partition-p2-3',
        pilotScoped: true,
      })
    })

    expect(await commitStage(f, 'retrieval', 'Cancelled & cross-partition checks do not block.', 'key_p2_3_ret_commit_0001')).toMatchObject({
      kind: 'accepted',
    })
    const grant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_p2_3_ret_grant_00001',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(grant.status).toBe('granted')
    const state = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(state.status).toBe('available')
    if (state.status !== 'available') throw new Error('expected available')
    expect(state.activeTestOpen).toBe(false)
  })

  test('Stage A R1 P3-1: undefined retrievalApplicability fails closed and duplicate prompt blocks do not bypass applicability', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture({ retrievalApplicability: 'not_applicable_no_prior_teaching' })

    // 1) Clear retrievalApplicability to undefined -> must fail closed as retrieval_target_unknown!
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.sessionContentId, { retrievalApplicability: undefined })
    })
    const undefinedState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(undefinedState.status).toBe('available')
    if (undefinedState.status !== 'available') throw new Error('expected available')
    expect(undefinedState.retrievalApplicability).toBe('retrieval_target_unknown')
    expect(undefinedState.compactStageState.retrieval).toBe('blocked')
    expect(undefinedState.applicationReady).toBe(false)
    expect(undefinedState.applicationBlockingReasons).toContain('retrieval_target_unknown')

    // 2) Restore retrievalApplicability to not_applicable_no_prior_teaching, delete prediction slot,
    //    and insert a duplicate prediction_prompt block -> readiness MUST still report prediction uncommitted!
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.sessionContentId, { retrievalApplicability: 'not_applicable_no_prior_teaching' })
      await ctx.db.delete(f.slots.prediction!)
      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', f.sessionContentId))
        .take(16)
      const predBlock = blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const { _id: _omitId, _creationTime: _omitTime, ...rest } = predBlock
      await ctx.db.insert('sessionContentBlocks', {
        ...rest,
        order: 99,
        surfaceId: 'surf-prediction-prompt-dup',
      })
    })
    const dupState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(dupState.status).toBe('available')
    if (dupState.status !== 'available') throw new Error('expected available')
    expect(dupState.applicationReady).toBe(false)
    expect(dupState.applicationBlockingReasons).toContain('formative_stage_uncommitted_prediction')
  })

  test('Stage B P1-1: denied deliverFormativeFeedback with drifted exposure does not contaminate open ordinary B with D4 assistance', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()
    await commitAllPreApplicationStages(f)

    // Grant retrieval guide before opening B, then drift its exposure objectiveId so replay will deny.
    const granted = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_sb_p1_1_initial_grant',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(granted.status).toBe('granted')
    if (granted.status !== 'granted') throw new Error('expected granted')

    const opened = await f.owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'open_app_sb_p1_1_clean_01',
      studySessionId: f.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-sb-p1-1',
      candidateCaseRef: f.caseAliasB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') throw new Error('expected opened')

    const beforeState = await f.t.run(async ctx => ({
      opp: await ctx.db.get(opened.assessmentOpportunityId),
      session: await ctx.db.get(f.studySessionId),
      oppExposures: await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId_and_assessmentOpportunityId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('assessmentOpportunityId', opened.assessmentOpportunityId))
        .take(16),
    }))

    // Drift exposure objectiveId so deliverFormativeFeedback MUST deny with guide_pins_mismatch.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(granted.receipt.deliveryExposureId, { objectiveId: f.primaryObjectiveId })
    })

    const denied = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_sb_p1_1_denied_dur_b',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(denied).toMatchObject({ status: 'denied', reasonCode: 'guide_pins_mismatch' })

    const afterState = await f.t.run(async ctx => ({
      opp: await ctx.db.get(opened.assessmentOpportunityId),
      session: await ctx.db.get(f.studySessionId),
      oppExposures: await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId_and_assessmentOpportunityId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('assessmentOpportunityId', opened.assessmentOpportunityId))
        .take(16),
    }))

    expect(afterState.oppExposures).toHaveLength(beforeState.oppExposures.length)
    expect(afterState.opp?.revision).toBe(beforeState.opp?.revision)
    expect(afterState.session?.revision).toBe(beforeState.session?.revision)
  })

  test('Stage B P1-2: getFormativeStageState withholds on pin drift, reserved case, duplicate surfaceRole, segment mismatch, and empty T0 claims', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    expect(await commitStage(f, 'retrieval', 'Momentum = mass * velocity.', 'key_sb_p1_2_ret_00000001')).toMatchObject({ kind: 'accepted' })
    expect(await commitStage(f, 'prediction', 'Total momentum stays constant.', 'key_sb_p1_2_pred_0000001')).toMatchObject({ kind: 'accepted' })
    const retGrant = await f.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_sb_p1_2_ret_grant_01',
      responseSlotId: f.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(retGrant.status).toBe('granted')

    // 1) Pin drift on retrieval slot withholds retrieval_guide in getFormativeStageState.
    await f.t.run(async (ctx) => {
      const slot = await ctx.db.get(f.slots.retrieval!)
      if (!slot || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') throw new Error('expected session slot')
      await ctx.db.patch(slot._id, { contextPins: { ...slot.contextPins, contentRevision: 99 } })
    })
    const driftState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(driftState.status).toBe('available')
    if (driftState.status !== 'available') throw new Error('expected available')
    expect(driftState.surfaces.map(s => s.role)).not.toContain('retrieval_guide')
    expect(driftState.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_guide', reasonCode: 'unavailable' }),
    )

    // Restore pin drift, then mutate:
    // - worked_example_body to reference measurement_reserved caseAliasB
    // - explanation_body to empty T0 claims (claimOrdersJson: undefined)
    // - practice_prompt to segment/block claim mismatch (claimOrdersJson: '[1, 2]' while body only references [1])
    // - duplicate prediction_prompt block
    await f.t.run(async (ctx) => {
      const slot = await ctx.db.get(f.slots.retrieval!)
      if (!slot || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') throw new Error('expected session slot')
      await ctx.db.patch(slot._id, { contextPins: { ...slot.contextPins, contentRevision: 1 } })

      const blocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', f.sessionContentId))
        .take(24)

      await ctx.db.patch(f.caseIdB, { caseKey: f.caseAliasA, usageClass: 'measurement_reserved', reservedAt: NOW })

      const explBlock = blocks.find(b => b.surfaceRole === 'explanation_body')!
      await ctx.db.patch(explBlock._id, {
        claimOrdersJson: undefined,
        richBodyJson: JSON.stringify(makeRichBody('Explanation without T0 claims.', [])),
      })

      const pracPrompt = blocks.find(b => b.surfaceRole === 'practice_prompt')!
      await ctx.db.patch(pracPrompt._id, { claimOrdersJson: JSON.stringify([1, 2]) })

      const retPrompt = blocks.find(b => b.surfaceRole === 'retrieval_prompt')!
      await ctx.db.patch(retPrompt._id, { provenanceTier: 'T1_fetched_attributed' })

      const predPrompt = blocks.find(b => b.surfaceRole === 'prediction_prompt')!
      const { _id: _omitId, _creationTime: _omitTime, ...predRest } = predPrompt
      await ctx.db.insert('sessionContentBlocks', {
        ...predRest,
        order: 98,
        surfaceId: 'surf_prediction_prompt_dup_sb',
      })
    })

    const hardenedState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(hardenedState.status).toBe('available')
    if (hardenedState.status !== 'available') throw new Error('expected available')
    const emitted = hardenedState.surfaces.map(s => s.role)
    expect(emitted).not.toContain('worked_example_body')
    expect(emitted).not.toContain('explanation_body')
    expect(emitted).not.toContain('practice_prompt')
    expect(emitted).not.toContain('prediction_prompt')
    expect(emitted).not.toContain('retrieval_prompt')
    for (const role of ['worked_example_body', 'explanation_body', 'practice_prompt', 'prediction_prompt'] as const) {
      expect(hardenedState.withheldSurfaces).toContainEqual(
        expect.objectContaining({ role, reasonCode: 'unavailable' }),
      )
    }
    expect(hardenedState.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_prompt', reasonCode: 'retrieval_evidence_unavailable' }),
    )
  })

  test('Stage B P2-1: verifyRetrievalTargetAuthority rejects current-session exposure as prior teaching', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    await f.t.run(async (ctx) => {
      const links = await ctx.db.query('studySessionRetrievalObjectives')
        .withIndex('by_userId_and_studySessionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', f.studySessionId))
        .take(4)
      const priorExpId = links[0]!.priorDeliveryExposureId!
      await ctx.db.patch(priorExpId, { studySessionId: f.studySessionId })
    })

    const rejected = await commitStage(f, 'retrieval', 'Momentum recall from current session.', 'key_sb_p2_1_curr_sess_01')
    expect(rejected).toMatchObject({ kind: 'rejected', reasonCode: 'pins_mismatch' })

    const stageState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(stageState.status).toBe('available')
    if (stageState.status !== 'available') throw new Error('expected available')
    expect(stageState.surfaces.map(s => s.role)).not.toContain('retrieval_prompt')
    expect(stageState.withheldSurfaces).toContainEqual(
      expect.objectContaining({ role: 'retrieval_prompt', reasonCode: 'unavailable' }),
    )
  })

  test('Stage B P2-2: invalidated prior slot/response and partial multi-slot stage block downstream commit and compact released state', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    const retReceipt = await commitStage(f, 'retrieval', 'Momentum = m * v.', 'key_sb_p2_2_ret_00000001')
    expect(retReceipt).toMatchObject({ kind: 'accepted' })
    if (retReceipt.kind !== 'accepted') throw new Error('expected accepted')

    // 1) Invalidate retrieval response -> prediction commit must reject with stale_revision and compact retrieval must be 'open'.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(retReceipt.submissionId, { invalidatedAt: NOW })
    })
    const blockedPred = await commitStage(f, 'prediction', 'Velocity halves.', 'key_sb_p2_2_pred_block_1')
    expect(blockedPred).toMatchObject({ kind: 'rejected', reasonCode: 'stale_revision' })

    const invState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(invState.status).toBe('available')
    if (invState.status !== 'available') throw new Error('expected available')
    expect(invState.compactStageState.retrieval).toBe('open')

    // 2) Restore retrieval response, add a second open retrieval slot -> multi-slot retrieval must NOT report 'released'.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(retReceipt.submissionId, { invalidatedAt: undefined })
      const slot = await ctx.db.get(f.slots.retrieval!)
      if (!slot || slot.scopeKind !== 'v2') throw new Error('expected v2 slot')
      const { _id: _omitId, _creationTime: _omitTime, submissionId: _omitSub, feedbackEligibleAt: _omitElig, ...rest } = slot
      await ctx.db.insert('learnResponseSlots', {
        ...rest,
        slotKey: 'slot:retrieval:v1:second',
        status: 'open',
        revision: 1,
      })
    })
    const multiSlotState = await f.owner.query(api.learnV2Responses.getFormativeStageState, {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: f.studySessionId,
      flow: 'today',
    })
    expect(multiSlotState.status).toBe('available')
    if (multiSlotState.status !== 'available') throw new Error('expected available')
    expect(multiSlotState.compactStageState.retrieval).toBe('open')
    const blockedByMulti = await commitStage(f, 'prediction', 'Velocity halves.', 'key_sb_p2_2_pred_block_2')
    expect(blockedByMulti).toMatchObject({ kind: 'rejected', reasonCode: 'stale_revision' })
  })

  test('Stage B P2-3: expired foreign-cohort rejection receipt fails closed and expired same-cohort rejection receipt is replaced cleanly', async () => {
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    const f = await createFormativeFixture()

    const foreignKey = 'key_sb_p2_3_foreign_exp1'
    const foreignKeyHash = await privacyDigest(foreignKey)
    const foreignRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'other.epoch.v1',
      digest: `sha256:${'b'.repeat(64)}`,
    }
    const foreignReceiptId = await f.t.run(async (ctx) => {
      return await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 10_000_000,
        learningVoidId: f.voidId,
        idempotencyKeyHash: foreignKeyHash,
        requestDigest: `sha256:${'c'.repeat(64)}`,
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: f.slots.retrieval! },
        result: { kind: 'rejected', reasonCode: 'empty_response' },
        expiresAt: NOW - 1_000,
        teachingExecutionRef: foreignRef,
      })
    })

    // Expired foreign-cohort receipt MUST fail closed with unavailable and MUST NOT be deleted or overwritten!
    const foreignCollision = await commitStage(f, 'retrieval', 'Valid recall text.', foreignKey)
    expect(foreignCollision).toMatchObject({ kind: 'rejected', reasonCode: 'unavailable' })
    const foreignAfter = await f.t.run(ctx => ctx.db.get(foreignReceiptId))
    expect(foreignAfter?.teachingExecutionRef).toEqual(foreignRef)

    // Expired same-cohort rejection receipt IS cleanly deleted & replaced on a new rejection with zero duplicates.
    const sameKey = 'key_sb_p2_3_same_exp_001'
    const sameKeyHash = await privacyDigest(sameKey)
    await f.t.run(async (ctx) => {
      await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 10_000_000,
        learningVoidId: f.voidId,
        idempotencyKeyHash: sameKeyHash,
        requestDigest: `sha256:${'d'.repeat(64)}`,
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: f.slots.retrieval! },
        result: { kind: 'rejected', reasonCode: 'empty_response' },
        expiresAt: NOW - 1_000,
      })
    })
    const replaced = await commitStage(f, 'retrieval', '   ', sameKey)
    expect(replaced).toMatchObject({ kind: 'rejected', reasonCode: 'empty_response' })
    const receiptsForKey = await f.t.run(ctx => ctx.db.query('learnResponseCommandReceipts')
      .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKeyHash', sameKeyHash))
      .take(4))
    expect(receiptsForKey).toHaveLength(1)
    const replacedReceipt = receiptsForKey[0]!
    expect('expiresAt' in replacedReceipt ? replacedReceipt.expiresAt : undefined).toBeGreaterThan(NOW)
  })

  test('R1 #5: withdrawing an uncited 3rd web manifest member suppresses formative feedback grant, grant replay, feedback query, and stage-state query while preserving learner retainedWork (active & post-rollback)', async () => {
    const PRIMARY_URL = 'https://physics.example.org/momentum-primary'
    const RETRIEVAL_URL = 'https://physics.example.org/impulse-retrieval'
    const UNCITED_S3_URL = 'https://physics.example.org/uncited-supplement-s3'

    const attachThreeSourceWebManifest = async (f: SeededFixture) => {
      return await f.t.run(async (ctx) => {
        const userId = OWNER.tokenIdentifier
        const [admitPrimary, admitRetrieval, admitS3] = await Promise.all([
          commitVerifiedPublicAccess(ctx, {
            submitted: PRIMARY_URL,
            fetched: PRIMARY_URL,
            hash: '1'.repeat(64),
            rightsProvenance: 'link_license',
            license: 'CC-BY-4.0',
            now: NOW - 85_000,
            mode: 'admit',
          }),
          commitVerifiedPublicAccess(ctx, {
            submitted: RETRIEVAL_URL,
            fetched: RETRIEVAL_URL,
            hash: '3'.repeat(64),
            rightsProvenance: 'link_license',
            license: 'CC-BY-4.0',
            now: NOW - 85_000,
            mode: 'admit',
          }),
          commitVerifiedPublicAccess(ctx, {
            submitted: UNCITED_S3_URL,
            fetched: UNCITED_S3_URL,
            hash: '5'.repeat(64),
            rightsProvenance: 'link_license',
            license: 'CC-BY-4.0',
            now: NOW - 85_000,
            mode: 'admit',
          }),
        ])
        if (admitPrimary.kind !== 'ok' || admitRetrieval.kind !== 'ok' || admitS3.kind !== 'ok') {
          throw new Error('Failed to admit 3-source public web manifest')
        }
        await ctx.db.patch(f.primarySourceIdentityId, {
          canonicalUrl: PRIMARY_URL,
          publicLocator: PRIMARY_URL,
          privateLocator: PRIMARY_URL,
        })
        await ctx.db.patch(f.primarySourceSnapshotId, {
          publicLocator: PRIMARY_URL,
          privateLocator: PRIMARY_URL,
          contentHash: '1'.repeat(64),
          publicRightsKey: admitPrimary.primaryRightsKey,
          publicRightsRevision: admitPrimary.primaryRightsRevision,
          publicAccess: admitPrimary.publicAccess,
          fetchedAt: NOW - 85_000,
        })
        await ctx.db.patch(f.retrievalSourceIdentityId, {
          canonicalUrl: RETRIEVAL_URL,
          publicLocator: RETRIEVAL_URL,
          privateLocator: RETRIEVAL_URL,
        })
        await ctx.db.patch(f.retrievalSourceSnapshotId, {
          publicLocator: RETRIEVAL_URL,
          privateLocator: RETRIEVAL_URL,
          contentHash: '3'.repeat(64),
          publicRightsKey: admitRetrieval.primaryRightsKey,
          publicRightsRevision: admitRetrieval.primaryRightsRevision,
          publicAccess: admitRetrieval.publicAccess,
          fetchedAt: NOW - 85_000,
        })
        const s3IdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId,
          learningVoidId: f.voidId,
          origin: 'user_url',
          externalKey: `url:${UNCITED_S3_URL}`,
          canonicalUrl: UNCITED_S3_URL,
          publicLocator: UNCITED_S3_URL,
          privateLocator: UNCITED_S3_URL,
          title: 'Uncited Supplement S3',
        })
        const s3SnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId,
          learningVoidId: f.voidId,
          blueprintRevisionId: f.blueprintRevisionId,
          sourceIdentityId: s3IdentityId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          conflictStatus: 'clear',
          rightsStatus: 'permitted',
          publicLocator: UNCITED_S3_URL,
          privateLocator: UNCITED_S3_URL,
          contentHash: '5'.repeat(64),
          publicRightsKey: admitS3.primaryRightsKey,
          publicRightsRevision: admitS3.primaryRightsRevision,
          publicAccess: admitS3.publicAccess,
          fetchedAt: NOW - 85_000,
          createdAt: NOW - 85_000,
        })
        const manifest = [f.primarySourceSnapshotId, f.retrievalSourceSnapshotId, s3SnapshotId]
          .sort((a, b) => String(a).localeCompare(String(b)))
        await ctx.db.patch(f.sessionContentId, { publicSourceSnapshotIds: manifest })
        return { s3SnapshotId }
      })
    }

    // Scenario A: First feedback grant is refused after uncited S3 is withdrawn (active AND post-rollback)
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    flags.phaseG = true
    const fFirstGrant = await createFormativeFixture()
    await attachThreeSourceWebManifest(fFirstGrant)
    const committedA = await commitStage(fFirstGrant, 'retrieval', 'My initial impulse recall.', 'key_r1_5_commit_first')
    expect(committedA.kind).toBe('accepted')

    await fFirstGrant.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [UNCITED_S3_URL], reason: 'robots_denied', now: NOW + 1_000 })
    })

    for (const flagState of [true, false] as const) {
      flags.phaseG = flagState
      const deniedGrant = await fFirstGrant.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: `key_r1_5_first_grant_${String(flagState)}`,
        responseSlotId: fFirstGrant.slots.retrieval!,
        expectedSlotRevision: 2,
        flow: 'today',
      })
      expect(deniedGrant).toMatchObject({ status: 'unavailable', reasonCode: 'retrieval_evidence_unavailable' })
      expect(JSON.stringify(deniedGrant)).not.toContain(CANARY_RETRIEVAL_GUIDE)
      expect(JSON.stringify(deniedGrant)).not.toContain(CANARY_RETRIEVAL_CLAIM)
      expect(JSON.stringify(deniedGrant)).not.toContain('guideDigest')
    }

    // Scenario B: Post-grant replay, getFormativeFeedback (preserving retainedWork), and getFormativeStageState
    setPhaseDFlags({ hasEpochs: true, phaseDAdmission: true, responses: true })
    flags.phaseG = true
    const fPostGrant = await createFormativeFixture()
    await attachThreeSourceWebManifest(fPostGrant)
    const learnerText = 'My retained recall: impulse equals force times contact duration.'
    const committedB = await commitStage(fPostGrant, 'retrieval', learnerText, 'key_r1_5_commit_post')
    expect(committedB.kind).toBe('accepted')

    // Positive control before withdrawing S3: first grant succeeds and discloses guide
    const granted = await fPostGrant.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: 'key_r1_5_grant_live_01',
      responseSlotId: fPostGrant.slots.retrieval!,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(granted.status).toBe('granted')
    if (granted.status !== 'granted') throw new Error('Expected live grant before withdrawal')
    expect(granted.receipt.guideDigest).toMatch(/^sha256:/)

    const liveFeedbackBeforeWithdraw = await fPostGrant.owner.query(api.learnV2Responses.getFormativeFeedback, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: fPostGrant.slots.retrieval!,
      flow: 'today',
    })
    expect(liveFeedbackBeforeWithdraw.status).toBe('available')
    expect(JSON.stringify(liveFeedbackBeforeWithdraw)).toContain(CANARY_RETRIEVAL_GUIDE)

    // Withdraw uncited S3 (S1 & S2 remain completely live and cited!)
    await fPostGrant.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [UNCITED_S3_URL], reason: 'noarchive', now: NOW + 2_000 })
    })

    for (const flagState of [true, false] as const) {
      flags.phaseG = flagState

      // 1. Same-key grant replay MUST refuse and withhold guide body / guideDigest / claims
      const replayed = await fPostGrant.owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: 'key_r1_5_grant_live_01',
        responseSlotId: fPostGrant.slots.retrieval!,
        expectedSlotRevision: 2,
        flow: 'today',
      })
      expect(replayed).toMatchObject({ status: 'unavailable', reasonCode: 'retrieval_evidence_unavailable' })
      expect(JSON.stringify(replayed)).not.toContain(CANARY_RETRIEVAL_GUIDE)
      expect(JSON.stringify(replayed)).not.toContain(CANARY_RETRIEVAL_CLAIM)
      expect(JSON.stringify(replayed)).not.toContain('guideDigest')

      // 2. getFormativeFeedback MUST withhold guide & claims while PRESERVING learner's retainedWork!
      const queriedFeedback = await fPostGrant.owner.query(api.learnV2Responses.getFormativeFeedback, {
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        responseSlotId: fPostGrant.slots.retrieval!,
        flow: 'today',
      })
      expect(queriedFeedback).toMatchObject({
        status: 'unavailable',
        reasonCode: 'retrieval_evidence_unavailable',
      })
      if (queriedFeedback.status !== 'unavailable') throw new Error('Expected unavailable formative feedback')
      expect(queriedFeedback.retainedWork).toMatchObject({
        bodyAvailability: 'available',
        submittedText: learnerText,
      })
      expect(JSON.stringify(queriedFeedback)).not.toContain(CANARY_RETRIEVAL_GUIDE)
      expect(JSON.stringify(queriedFeedback)).not.toContain(CANARY_RETRIEVAL_CLAIM)
      expect(JSON.stringify(queriedFeedback)).not.toContain('guideDigest')

      // 3. getFormativeStageState MUST fail closed and withhold all guide/claim text
      const stageState = await fPostGrant.owner.query(api.learnV2Responses.getFormativeStageState, {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: fPostGrant.studySessionId,
        flow: 'today',
      })
      expect(stageState).toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
      expect(JSON.stringify(stageState)).not.toContain(CANARY_RETRIEVAL_GUIDE)
      expect(JSON.stringify(stageState)).not.toContain(CANARY_RETRIEVAL_CLAIM)
    }
  })
})
