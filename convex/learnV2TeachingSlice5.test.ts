/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { getFunctionName, makeFunctionReference, type FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  buildLearnTeachingEpochRegistry,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './lib/learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { deleteLearnPlanPin, readLearnPlanPinReleaseTarget, readLearnSessionPlanPin, releaseLearnPlanPin } from './lib/learnV2PlanPins'
import { patchLearnSession } from './lib/learnV2SessionStates'
import { applyTodayDeliveryInterruption, readTodayAdmission } from './lib/learnV2TodayAdmission'
import { runTreatmentMasteryAttempt } from './lib/learnV2TeachingSlice5Actions'
import { OPEN_WEIGHT_R5_SCORER_EPOCH, OPEN_WEIGHT_R5_SCORER_VERSION } from '../shared/learn-model-routing'
import { sealOpenWeightR5ScorerConfiguration } from '../server/utils/learn-open-weight-scorer'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  approvedEpochs: [] as unknown[],
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
  measurementCaps: {
    delivery: false,
    responses: false,
    enrollment: false,
    scoring: false,
    dueWork: false,
    todayAdmission: false,
    todayCanvasChecks: false,
    reports: false,
  },
  scorer: null as unknown,
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return registryControl.approvedEpochs.length > 0
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    APPROVED_LEARN_TEACHING_EPOCHS: registryControl.approvedEpochs,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) =>
      registryControl.lookup.getMockImplementation()
        ? registryControl.lookup(epochId, digest)
        : actual.getFrozenLearnTeachingEpoch(epochId, digest),
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDCanvasAdmission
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
        if (typeof prop === 'string' && prop in registryControl.measurementCaps) {
          return registryControl.measurementCaps[prop as keyof typeof registryControl.measurementCaps]
        }
        return Reflect.get(target, prop)
      },
    }),
  }
})

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => registryControl.scorer,
}))

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.UTC(2026, 11, 7, 14, 0, 0) // Monday 2026-12-07 14:00:00Z
const LEARNER = {
  tokenIdentifier: 'https://auth.example.com|d1-slice5-learner',
  name: 'Slice Five Learner',
  email: 'slice5-learner@example.com',
}
const BASELINE_LEARNER = {
  tokenIdentifier: 'https://auth.example.com|d1-slice5-baseline',
  name: 'Slice Five Baseline',
  email: 'slice5-baseline@example.com',
}

const SLICE5_TABLES = [
  'masteryAttempts',
  'learnPlanWorkPins',
  'learnAssessmentOpportunities',
  'learnResponseSlots',
  'learnResponses',
  'learnResponseCommandReceipts',
  'learnAssessmentExposures',
  'learnScoringExecutions',
  'learnMeasurementDueWork',
] as const

const basePolicies: LearnTeachingEpochSnapshotInput['policies'] = {
  prerequisite: 'prerequisite.fixture.v1',
  calibration: 'calibration.fixture.v1',
  learnerBrief: 'learner-brief.fixture.v1',
  practiceExposure: 'practice-exposure.fixture.v1',
  candidateCoverage: 'candidate-coverage.fixture.v1',
  generator: 'generator.v1',
  verifier: 'verifier.v1',
  content: 'content.v1',
  sourceLineage: 'source-lineage.v1',
  help: 'help.v1',
  scheduling: 'scheduling.v1',
  reflow: 'reflow.v1',
  replacement: 'replacement.v1',
  transition: 'transition.v1',
  scorer: 'scorer.v1',
  renderer: 'renderer.v1',
}

function makeEpoch(overrides: {
  epochId: string
  arm: 'baseline' | 'treatment'
  scorerPolicy?: string
  supportedContracts?: LearnTeachingEpoch['supportedContracts']
}): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.supportedContracts ?? (overrides.arm === 'treatment' ? [CONTRACT] : []),
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: overrides.scorerPolicy
      ? { ...basePolicies, scorer: overrides.scorerPolicy }
      : basePolicies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({
  epochId: 'd1.slice5.treat.a.v1',
  arm: 'treatment',
  scorerPolicy: 'scorer.v1',
})
const treatmentEpochB = makeEpoch({
  epochId: 'd1.slice5.treat.b.v1',
  arm: 'treatment',
  scorerPolicy: 'scorer.v2',
})
const baselineEpoch = makeEpoch({
  epochId: 'd1.slice5.base.v1',
  arm: 'baseline',
})

function refFor(epoch: LearnTeachingEpoch): StoredLearnTeachingExecutionRef {
  return {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
}

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer strictly from the source evidence.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'core', description: 'Core accuracy.', weightPercent: 80 },
    { key: 'detail', description: 'Complete supporting detail.', weightPercent: 20 },
  ],
}
const RUBRIC_SNAPSHOT = JSON.stringify(ASSESSMENT_CONTRACT)

function enableEpochs(
  epochs: readonly LearnTeachingEpoch[],
  controls: { phaseDAdmission: boolean, phaseDCanvasAdmission: boolean } = {
    phaseDAdmission: true,
    phaseDCanvasAdmission: true,
  },
) {
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length, ...epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
  registryControl.controls = { ...controls }
}

function disableEpochs() {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.lookup.mockReset()
  registryControl.controls = undefined
}

function setMeasurementCaps(caps: Partial<typeof registryControl.measurementCaps>) {
  Object.assign(registryControl.measurementCaps, caps)
}

function resetMeasurementCaps() {
  registryControl.measurementCaps = {
    delivery: false,
    responses: false,
    enrollment: false,
    scoring: false,
    dueWork: false,
    todayAdmission: false,
    todayCanvasChecks: false,
    reports: false,
  }
  registryControl.scorer = null
}

async function initScorerRegistry() {
  const definition = {
    configurationId: 'slice5.synthetic.v1',
    configurationVersion: 'slice5.synthetic.v1',
    kind: 'legacy_baseline' as const,
    requestedModel: 'google/gemini-2.5-flash',
    endpoint: null,
    identity: {
      mappingVersion: 'synthetic.identity.v1',
      canonicalModel: 'google/gemini-2.5-flash',
      family: 'gemini',
      snapshotAssurance: 'unknown' as const,
      verifiedReturnedModels: [],
    },
  }
  const saved = await sealLearnScorerConfiguration(definition)
  const registry = await createLearnScorerRegistry({
    epoch: 'slice5.epoch.v1',
    configurations: [{ definition, expectedDigest: saved.binding.configurationDigest }],
    legacyAllowlist: [definition.configurationId],
    prospectiveConfigurationId: null,
  })
  registryControl.scorer = { registry, saved }
  return saved
}

function stubScorerFetch(awardCore = true, awardDetail = true) {
  const fetchSpy = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
    id: 'resp-slice5-scorer',
    model: 'google/gemini-2.5-flash',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: JSON.stringify({
          criterionResults: [
            { key: 'core', awarded: awardCore },
            { key: 'detail', awarded: awardDetail },
          ],
          misconceptionTags: awardCore ? [] : ['missing_core_concept'],
        }),
      },
    }],
    openrouter_metadata: {
      requested: 'google/gemini-2.5-flash',
      strategy: 'direct',
      attempt: 1,
      endpoints: {
        available: [{ provider: 'Synthetic Provider', model: 'google/gemini-2.5-flash', selected: true }],
      },
      pipeline: [],
    },
    usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubEnv('OPENROUTER_API_KEY', 'test-slice5-openrouter-key')
  vi.stubEnv('CF_ACCOUNT_ID', 'test-slice5-account')
  vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
  vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'google/gemini-2.5-flash')
  vi.stubEnv('LEARN_V2_MASTERY_SCORER_MODEL', 'google/gemini-2.5-flash')
  return fetchSpy
}

async function seedEntitledUser(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  epoch?: LearnTeachingEpoch,
) {
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: identity.tokenIdentifier,
    enabled: true,
  })
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (!user) throw new Error('Expected user row')
    await ctx.db.patch(user._id, {
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: BASE_NOW },
      ...(epoch ? {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: epoch.arm,
          epochId: epoch.epochId,
          digest: epoch.digest,
          boundAt: BASE_NOW,
        },
      } : {}),
    })
  })
  return owner
}

async function seedMasteryGraph(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: {
    epoch?: LearnTeachingEpoch
    voidEpoch?: LearnTeachingEpoch
    blueprintEpoch?: LearnTeachingEpoch
    sessionEpoch?: LearnTeachingEpoch
    voidStatus?: 'draft' | 'calibration' | 'active'
    sessionStatus?: 'ready' | 'in_progress' | 'completed'
    deletedFolder?: boolean
    pilotFolder?: boolean
    withExtraCalibrationObjectives?: boolean
  } = {},
) {
  const owner = await seedEntitledUser(t, identity, options.epoch)
  const stamped = options.epoch ? refFor(options.epoch) : undefined
  const voidRef = 'voidEpoch' in options ? (options.voidEpoch ? refFor(options.voidEpoch) : undefined) : stamped
  const bpRef = 'blueprintEpoch' in options ? (options.blueprintEpoch ? refFor(options.blueprintEpoch) : undefined) : stamped
  const sessRef = 'sessionEpoch' in options ? (options.sessionEpoch ? refFor(options.sessionEpoch) : undefined) : stamped
  const ids = await t.run(async (ctx) => {
    const now = BASE_NOW
    const folderId = await ctx.db.insert('folders', {
      userId: identity.tokenIdentifier,
      name: 'Slice 5 Physics',
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: identity.tokenIdentifier,
      folderId,
      title: 'Slice 5 Physics Void',
      status: options.voidStatus ?? 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      ...(voidRef ? { teachingExecutionRef: voidRef } : {}),
    })
    if (options.deletedFolder) {
      await ctx.db.delete(folderId)
    }
    if (options.pilotFolder) {
      await ctx.db.patch(folderId, { pilotSpaceId: voidId })
    }
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: identity.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: identity.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 3,
      status: 'accepted',
      acceptedAt: now,
      createdAt: now,
      updatedAt: now,
      ...(bpRef ? { teachingExecutionRef: bpRef } : {}),
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: identity.tokenIdentifier,
      blueprintRevisionId,
      order: 1,
      title: 'Kinematics Core',
      depth: 'working',
      assessmentContract: ASSESSMENT_CONTRACT,
    })
    const extraObjectives: Id<'learnObjectives'>[] = []
    if (options.withExtraCalibrationObjectives) {
      extraObjectives.push(
        await ctx.db.insert('learnObjectives', {
          userId: identity.tokenIdentifier,
          blueprintRevisionId,
          order: 2,
          title: 'Dynamics Core',
          assessmentContract: ASSESSMENT_CONTRACT,
        }),
        await ctx.db.insert('learnObjectives', {
          userId: identity.tokenIdentifier,
          blueprintRevisionId,
          order: 3,
          title: 'Energy Core',
          assessmentContract: ASSESSMENT_CONTRACT,
        }),
      )
    }
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: identity.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
      ...(bpRef ? { teachingExecutionRef: bpRef } : {}),
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: identity.tokenIdentifier,
      studyPlanId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 5,
      status: 'accepted',
      acceptedAt: now,
      blueprintRevisionId,
      blueprintRecordRevision: 3,
      timezone: 'America/Toronto',
      createdAt: now,
      ...(bpRef ? { teachingExecutionRef: bpRef } : {}),
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: identity.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: options.sessionStatus ?? 'in_progress',
      revision: 7,
      scheduledStartAt: now,
      timezone: 'America/Toronto',
      placementKind: 'learning',
      ...(sessRef ? { teachingExecutionRef: sessRef } : {}),
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: identity.tokenIdentifier,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 11,
      status: 'published',
      assessmentRubricSnapshot: RUBRIC_SNAPSHOT,
      providerModel: 'google/gemini-2.5-flash',
      inputDigest: `sha256:${'a'.repeat(64)}`,
      generatorVersion: 'learn-v2.session-content.v1',
      createdAt: now,
      publishedAt: now,
      ...(sessRef ? { teachingExecutionRef: sessRef } : {}),
    })
    await ctx.db.patch(studySessionId, {
      startedSessionContentId: sessionContentId,
      startedSessionContentRevision: 11,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: identity.tokenIdentifier,
      sessionContentId,
      order: 1,
      kind: 'worked_example',
      content: 'Worked example explanation.',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: identity.tokenIdentifier,
      sessionContentId,
      order: 2,
      kind: 'faded_example',
      content: 'Substantive hint block.',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: identity.tokenIdentifier,
      sessionContentId,
      order: 3,
      kind: 'independent_application',
      content: 'Apply the kinematic law to an unfamiliar projectile.',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: identity.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: 'slice5-source-01',
      canonicalUrl: 'https://slice5.example/source-01',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: identity.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      revision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      privateLocator: 'https://slice5.example/source-01',
      contentHash: 'sha256:slice5-source-01-hash',
      createdAt: now,
    })
    await ctx.db.patch(sessionContentId, {
      publicSourceSnapshotIds: [sourceSnapshotId],
      publicSourceAuditStatus: 'web_tracked',
    })
    for (const objId of [objectiveId, ...extraObjectives]) {
      await ctx.db.insert('learnObjectiveSources', {
        userId: identity.tokenIdentifier,
        objectiveId: objId,
        sourceSnapshotId,
        coverage: 'strong',
      })
    }
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: identity.tokenIdentifier,
      sourceSnapshotId,
      locator: 'paragraph:1',
      excerpt: 'Constant acceleration implies velocity changes linearly with time.',
      rightsStatus: 'permitted',
    })
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: identity.tokenIdentifier,
      sessionContentId,
      order: 1,
      claim: 'Velocity changes linearly under constant acceleration.',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
    })
    const supportId = await ctx.db.insert('learnClaimSupports', {
      userId: identity.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceExcerptId,
      sourceSnapshotId,
      entailment: 'entailed',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })
    return {
      folderId,
      voidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      extraObjectives,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      sourceIdentityId,
      sourceSnapshotId,
      sourceExcerptId,
      claimId,
      supportId,
    }
  })
  return { owner, ids }
}

async function seedSlice5MeasurementSurface(
  t: TestConvex<typeof schema>,
  userId: string,
  ids: Awaited<ReturnType<typeof seedMasteryGraph>>['ids'],
  options: {
    ref?: StoredLearnTeachingExecutionRef
    slotRef?: StoredLearnTeachingExecutionRef
    pinRef?: StoredLearnTeachingExecutionRef
    dueWorkRef?: StoredLearnTeachingExecutionRef
    withWorkPin?: boolean
    suffix?: string
  } = {},
) {
  return await t.run(async (ctx) => {
    const now = BASE_NOW
    const tag = options.suffix ?? 's5-01'
    const pinRef = 'pinRef' in options ? options.pinRef : options.ref
    const slotRef = 'slotRef' in options ? options.slotRef : options.ref
    const dueWorkRef = 'dueWorkRef' in options ? options.dueWorkRef : options.ref
    const shaA = `sha256:${'a'.repeat(64)}`
    const shaB = `sha256:${'b'.repeat(64)}`
    const prompt = 'Apply the kinematic law to an unfamiliar projectile.'
    const promptDigest = await privacyDigest(prompt)
    const rubricDigest = await privacyDigest(ASSESSMENT_CONTRACT)
    const assessmentContractDigest = await privacyDigest(ASSESSMENT_CONTRACT)
    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', ids.claimId))
      .take(9)
    const supportManifestDigest = await privacyDigest(supports)
    const savedScorer = await initScorerRegistry()
    const binding = savedScorer.binding
    const caseId = await ctx.db.insert('learnAssessmentCases', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: now,
      caseKey: `case:${tag}`,
      scenarioFingerprint: shaA,
      solutionFingerprint: shaB,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      usageClass: 'unknown',
    })
    const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: now,
      scopeKind: 'v2',
      learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      blueprintRecordRevision: 3,
      assessmentContractVersion: ASSESSMENT_CONTRACT.version,
      assessmentContractDigest,
      depth: 'working',
      evidenceStatus: 'available',
      delayedCheckId: `chk:${tag}`,
      purpose: { kind: 'independent_application' },
      contextPins: {
        kind: 'session',
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: ids.studySessionId,
        sessionRevision: 7,
        sessionContentId: ids.sessionContentId,
        contentRevision: 11,
        contentInputDigest: shaA,
        generatorVersion: 'learn-v2.session-content.v1',
      },
      assessmentPins: {
        kind: 'session_application',
        caseId,
        promptDigest,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        rubricDigest,
        supportManifestDigest,
      },
      scoringBinding: binding,
      deliveryPins: {
        version: 'learn-v2.response-delivery-pins.v1',
        confidenceRequested: true,
      },
      phase: 'ready',
      revision: 1,
      eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
      operationalEligibility: 'eligible',
      openAt: now - 60_000,
      closeAt: now + 3_600_000,
      checkSequence: 1,
      originalSlot: true,
      ...(options.ref ? { teachingExecutionRef: options.ref } : {}),
    })
    await ctx.db.patch(ids.studySessionId, { assessmentOpportunityId: opportunityId })
    const deliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: now,
      caseId,
      learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      studySessionId: ids.studySessionId,
      purpose: 'practice',
      status: 'granted',
      projectionDigest: promptDigest,
      deliveryReceiptHash: shaB,
      serverTime: now,
      policyVersion: 'learn-v2.exposure.v1',
      provenanceVersion: 'learn-v2.exposure-provenance.v1',
      ...(slotRef ? { teachingExecutionRef: slotRef } : {}),
    })
    const slotId = await ctx.db.insert('learnResponseSlots', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: now,
      scopeKind: 'v2',
      learningVoidId: ids.voidId,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      blueprintRecordRevision: 3,
      assessmentContractVersion: ASSESSMENT_CONTRACT.version,
      assessmentContractDigest,
      depth: 'working',
      evidenceStatus: 'available',
      contextPins: {
        kind: 'session',
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: ids.studySessionId,
        sessionRevision: 7,
        sessionContentId: ids.sessionContentId,
        contentRevision: 11,
        contentInputDigest: shaA,
        generatorVersion: 'learn-v2.session-content.v1',
      },
      slotKey: `slot:${tag}`,
      blockId: 'block-3',
      promptDigest,
      promptRevision: 1,
      responseFormatVersion: 'learn-v2.response-format.v1',
      deliveryExposureId,
      stage: 'retrieval',
      status: 'open',
      revision: 1,
      confidenceRequested: true,
      ...(slotRef ? { teachingExecutionRef: slotRef } : {}),
    })
    let pinId: Id<'learnPlanWorkPins'> | undefined
    let dueWorkId: Id<'learnMeasurementDueWork'> | undefined
    if (options.withWorkPin) {
      pinId = await ctx.db.insert('learnPlanWorkPins', {
        userId,
        learningVoidId: ids.voidId,
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        assessmentOpportunityId: opportunityId,
        releaseDeadline: now - 5_000,
        ...(pinRef ? { teachingExecutionRef: pinRef } : {}),
      })
      await ctx.db.patch(opportunityId, { workPlanPinId: pinId })
      dueWorkId = await ctx.db.insert('learnMeasurementDueWork', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
        learningVoidId: ids.voidId,
        key: `plan-pin-release:${String(pinId)}`,
        kind: 'plan_pin_release',
        state: 'pending',
        duringRollback: true,
        assessmentOpportunityId: opportunityId,
        workPlanPinId: pinId,
        dueAt: now - 5_000,
        nextAttemptAt: now - 5_000,
        attempts: 0,
        generation: 1,
        ...(dueWorkRef ? { teachingExecutionRef: dueWorkRef } : {}),
      })
    }
    return { caseId, opportunityId, deliveryExposureId, slotId, pinId, dueWorkId }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  disableEpochs()
  resetMeasurementCaps()
})

afterEach(() => {
  disableEpochs()
  resetMeasurementCaps()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('D1 Slice 5: M1 closed-beta controls, schema classification, and closed-off invariants', () => {
  test('exposes M1 closed-beta admission controls and classifies all 9 Slice 5 tables with export withheld', () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })

    const validatorHasField = (val: unknown, field: string): boolean => {
      if (!val || typeof val !== 'object') return false
      const vObj = val as { kind?: string, fields?: Record<string, unknown>, members?: unknown[] }
      if (vObj.kind === 'object' && vObj.fields) return Object.hasOwn(vObj.fields, field)
      if (vObj.kind === 'union' && Array.isArray(vObj.members)) return vObj.members.every(m => validatorHasField(m, field))
      return false
    }

    for (const table of SLICE5_TABLES) {
      expect(LEARN_TEACHING_FIELD_CLASSIFICATION[table]).toMatchObject({
        slice: 5,
        export: 'withheld',
      })
      expect(validatorHasField(schema.tables[table].validator, 'teachingExecutionRef'), table).toBe(true)
    }
    // All 3 Slice 6 post-seal tables now complete the 26/26 D1 schema inventory.
    expect(validatorHasField(schema.tables.learnPostSealTeachingSources.validator, 'teachingExecutionRef')).toBe(true)
    expect(validatorHasField(schema.tables.learnPostSealPracticeBindings.validator, 'teachingExecutionRef')).toBe(true)
    expect(validatorHasField(schema.tables.learnPostSealHelpReceipts.validator, 'teachingExecutionRef')).toBe(true)
  })

  test('Owner Decision #30: enrollMeasurementProspect refuses by default with 0 writes even when controls and capabilities are enabled', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const { threadId, activityId } = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert('learningThreads', {
        userId: LEARNER.tokenIdentifier,
        originalNeed: 'Check measurement refusal',
        intent: 'master',
        availableTime: '15',
        authorityKind: 'v2_mission',
        learningVoidId: ids.voidId,
        sourceScope: { kind: 'folder', sourceId: String(ids.folderId) },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const activityId = await ctx.db.insert('learningThreadActivities', {
        userId: LEARNER.tokenIdentifier,
        threadId,
        activityId: 'act-s5-enroll-01',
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
        intent: 'master',
        objectiveId: ids.objectiveId,
        purpose: 'Check enrollment refusal.',
        reasonCode: 'assessment_check',
        primitivePlan: [],
        requiredAction: { kind: 'submit_response', label: 'Submit' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
        fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Try later.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
        accessibilityMetadata: { heading: 'Practice', instructions: 'Answer.', focusTargetTestId: 'adaptive-scored', liveRegionMode: 'polite' },
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        sessionContentId: ids.sessionContentId,
        evidenceReferences: [],
        generationInputs: { sessionContentRevision: 11, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 1, routerVersion: 'v1', availableTime: '15', sourceState: 'ready', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: 3 },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: `sha256:${'a'.repeat(64)}`,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      return { threadId, activityId }
    })

    const sessionRes = await owner.mutation(api.learnV2Teaching.enrollMeasurementProspect, {
      contract: CONTRACT,
      target: { kind: 'session', studySessionId: ids.studySessionId },
    })
    expect(sessionRes).toEqual({ status: 'unavailable' })

    const canvasRes = await owner.mutation(api.learnV2Teaching.enrollMeasurementProspect, {
      contract: CONTRACT,
      target: { kind: 'canvas', threadId, activityId },
    })
    expect(canvasRes).toEqual({ status: 'unavailable' })

    // Verify 0 assignments or opportunities were created.
    const counts = await t.run(async ctx => ({
      assignments: (await ctx.db.query('learnMeasurementAssignments').collect()).length,
      opportunities: (await ctx.db.query('learnAssessmentOpportunities').collect()).length,
    }))
    expect(counts).toEqual({ assignments: 0, opportunities: 0 })

    // Legacy enrollProspect also refuses on D-stamped sessions without mutating anything.
    const legacyEnrollProspect = makeFunctionReference<'mutation'>('learnV2Measurement:enrollProspect')
    await expect(owner.mutation(legacyEnrollProspect, {
      studySessionId: ids.studySessionId,
      entryPoint: 'today',
    })).rejects.toThrow(/Learn measurement scope unavailable/)
  })
})

describe('D1 Slice 5: treatment mastery assistance, scoring, follow-up, and recovery lifecycle', () => {
  test('records assistance, scores mastery attempt, stamps follow-up session + job scheduling executeTreatmentSessionContentGeneration, and replays without rebinding', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const fetchSpy = stubScorerFetch(true, false) // 80% pass -> guided -> schedules follow-up
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })

    // 1. Treatment assistance use succeeds and advances session revision.
    const assist = await owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })
    expect(assist.status).toBe('ok')
    if (assist.status !== 'ok' || !('status' in assist.result)) throw new Error('Expected ok assistance response')
    expect(assist.result.status).toBe('recorded')
    expect(assist.result.revision).toBe(8)

    // Verify session kept treatmentEpochA ref and advanced revision to 8.
    const updatedSession = await t.run(ctx => ctx.db.get(ids.studySessionId))
    expect(updatedSession?.revision).toBe(8)
    expect(updatedSession?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))

    // 2. Legacy recordAssistanceUse refuses D-stamped session BEFORE revision conflict error!
    await expect(owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 999, // intentionally wrong revision
      kind: 'answer_reveal',
    })).rejects.toThrow(/Study session not found/)

    // 3. Submit mastery attempt through versioned treatment action.
    const scored = await owner.action(api.learnV2Teaching.submitMasteryAttempt, {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 8,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Velocity increases linearly with constant acceleration.',
      confidence: 4,
      idempotencyKey: 's5-treat-mastery-01',
    })
    expect(scored.status).toBe('ok')
    if (scored.status !== 'ok' || scored.attempt.status !== 'completed') {
      throw new Error(`Expected ok completed mastery score, got ${JSON.stringify(scored)}`)
    }
    const scoredAttemptId = scored.attempt.attemptId
    expect(scored.attempt.replayed).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Verify masteryAttempt, scoring job, follow-up studySession, follow-up learnJob, and scheduled function!
    const afterScore = await t.run(async (ctx) => {
      const attempt = await ctx.db.get(scoredAttemptId)
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', LEARNER.tokenIdentifier).eq('studyPlanRevisionId', ids.studyPlanRevisionId))
        .collect()
      const followUpSession = sessions.find(s => s._id !== ids.studySessionId)
      const jobs = await ctx.db.query('learnJobs')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()
      const contentJob = jobs.find(j => j.type === 'session_content_generation')
      const scoringJob = jobs.find(j => j.type === 'mastery_scoring')
      const scheduled = await ctx.db.system.query('_scheduled_functions').collect()
      return { attempt, followUpSession, contentJob, scoringJob, scheduled }
    })

    expect(afterScore.attempt?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(afterScore.scoringJob?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(afterScore.followUpSession?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(afterScore.contentJob?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(afterScore.scheduled.some(fn => fn.name.includes('learnV2Teaching:executeTreatmentSessionContentGeneration'))).toBe(true)

    // 4. Switch account membership to treatmentEpochB AND turn admission controls OFF:
    //    idempotent replay must return the same attempt with zero extra provider calls and zero rebinding.
    await t.run(async (ctx) => {
      const user = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', LEARNER.tokenIdentifier))
        .unique()
      await ctx.db.patch(user!._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochB.epochId,
          digest: treatmentEpochB.digest,
          boundAt: BASE_NOW + 1000,
        },
      })
    })
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: false, phaseDCanvasAdmission: false })

    const replayed = await owner.action(api.learnV2Teaching.submitMasteryAttempt, {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 8,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Velocity increases linearly with constant acceleration.',
      confidence: 4,
      idempotencyKey: 's5-treat-mastery-01',
    })
    expect(replayed.status).toBe('ok')
    if (replayed.status !== 'ok' || replayed.attempt.status !== 'completed') {
      throw new Error(`Expected replay ok, got ${JSON.stringify(replayed)}`)
    }
    expect(replayed.attempt.attemptId).toBe(scoredAttemptId)
    expect(replayed.attempt.replayed).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const attemptAfterReplay = await t.run(ctx => ctx.db.get(scoredAttemptId))
    expect(attemptAfterReplay?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
  })

  test('recoverExpiredMasteryScoringJobs skips D-stamped jobs without starving legacy jobs and hands off treatment recovery', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: false, phaseDCanvasAdmission: false })
    const t = convexTest(schema, modules)
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER)

    const { treatJobIds, legacyJobIds } = await t.run(async (ctx) => {
      const treatJobIds: Id<'learnJobs'>[] = []
      for (let i = 0; i < 20; i += 1) {
        treatJobIds.push(await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: treatIds.voidId,
          blueprintRevisionId: treatIds.blueprintRevisionId,
          studySessionId: treatIds.studySessionId,
          type: 'mastery_scoring',
          status: 'leased',
          revision: 1,
          idempotencyKey: `s5-expired-treat-job-${i}`,
          leaseToken: `treat-lease-${i}`,
          leaseExpiresAt: BASE_NOW - 60_000 + i,
          attempts: 1,
          createdAt: BASE_NOW - 120_000,
          updatedAt: BASE_NOW - 60_000,
          teachingExecutionRef: refFor(treatmentEpochA),
        }))
      }
      const legacyJobIds: Id<'learnJobs'>[] = []
      for (let i = 0; i < 2; i += 1) {
        legacyJobIds.push(await ctx.db.insert('learnJobs', {
          userId: BASELINE_LEARNER.tokenIdentifier,
          learningVoidId: legacyIds.voidId,
          blueprintRevisionId: legacyIds.blueprintRevisionId,
          studySessionId: legacyIds.studySessionId,
          type: 'mastery_scoring',
          status: 'leased',
          revision: 1,
          idempotencyKey: `s5-expired-legacy-job-${i}`,
          leaseToken: `legacy-lease-${i}`,
          leaseExpiresAt: BASE_NOW - 1_000 + i,
          attempts: 1,
          createdAt: BASE_NOW - 120_000,
          updatedAt: BASE_NOW - 1_000,
        }))
      }
      return { treatJobIds, legacyJobIds }
    })

    const cronRes = await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
    expect(cronRes.recovered).toBe(2)

    // Both legacy jobs were recovered (zero starvation despite 20 D-stamped jobs ahead of them).
    const afterCron = await t.run(async (ctx) => {
      const legacy = await Promise.all(legacyJobIds.map(id => ctx.db.get(id)))
      const treatFirst = await ctx.db.get(treatJobIds[0]!)
      const scheduled = await ctx.db.system.query('_scheduled_functions').collect()
      return { legacy, treatFirst, scheduled }
    })
    expect(afterCron.legacy.every(j => j?.status === 'queued')).toBe(true)
    expect(afterCron.treatFirst?.status).toBe('leased')
    expect(afterCron.scheduled.some(fn => fn.name.includes('learnV2Teaching:recoverTreatmentMasteryScoringJob'))).toBe(true)

    // Running recoverTreatmentMasteryScoringJob recovers the D-stamped job cleanly without rebinding!
    const recovered = await t.mutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: treatJobIds[0]!,
    })
    expect(recovered).toEqual({ status: 'recovered' })
    const recoveredJob = await t.run(ctx => ctx.db.get(treatJobIds[0]!))
    expect(recoveredJob?.status).toBe('queued')
    expect(recoveredJob?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
  })
})

describe('D1 Slice 5: treatment calibration lifecycle and legacy isolation', () => {
  test('scores 3 calibration objectives and completes calibration while preserving teachingExecutionRef', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    stubScorerFetch(true, true)
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, {
      epoch: treatmentEpochA,
      voidStatus: 'calibration',
      withExtraCalibrationObjectives: true,
    })

    const allObjectives = [ids.objectiveId, ...ids.extraObjectives]
    for (let i = 0; i < allObjectives.length; i += 1) {
      const attempt = await owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
        contract: CONTRACT,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: allObjectives[i]!,
        expectedBlueprintRecordRevision: 3,
        expectedVoidRevision: 1,
        response: `Calibration answer ${i + 1}`,
        confidence: 4,
        idempotencyKey: `s5-cal-attempt-${i + 1}`,
      })
      expect(attempt.status).toBe('ok')
    }

    // Legacy completeCalibration must reject D-stamped blueprint/attempts BEFORE revision conflict!
    await expect(owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: ids.blueprintRevisionId,
      expectedBlueprintRecordRevision: 999,
      expectedVoidRevision: 999,
      idempotencyKey: 's5-legacy-cal-complete',
    })).rejects.toThrow(/Blueprint revision not found/)

    // Turn controls off: in-flight calibration completion must still succeed without rebinding.
    enableEpochs([treatmentEpochA], { phaseDAdmission: false, phaseDCanvasAdmission: false })
    const completed = await owner.mutation(api.learnV2Teaching.completeCalibration, {
      contract: CONTRACT,
      blueprintRevisionId: ids.blueprintRevisionId,
      expectedBlueprintRecordRevision: 3,
      expectedVoidRevision: 1,
      idempotencyKey: 's5-treat-cal-complete',
    })
    expect(completed.status).toBe('ok')

    const calibrationRows = await t.run(async (ctx) => {
      const attempts = await ctx.db.query('masteryAttempts')
        .withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
          q.eq('userId', LEARNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintRevisionId).eq('kind', 'calibration'))
        .collect()
      const jobs = await ctx.db.query('learnJobs')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()
      const receipts = await ctx.db.query('learnLifecycleReceipts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()
      return { attempts, jobs, receipts }
    })
    expect(calibrationRows.attempts).toHaveLength(3)
    expect(calibrationRows.attempts.every(a => a.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    expect(calibrationRows.jobs.filter(j => j.type === 'calibration_scoring').every(j => j.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    expect(calibrationRows.receipts.length).toBeGreaterThanOrEqual(1)
    expect(calibrationRows.receipts.every(r => r.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
  })
})

describe('D1 Slice 5: delivery, responses, receipts, sealed scoring, pins, due work, and cron non-starvation', () => {
  test('executes treatment delivery, response acceptance/rejection, terminalization, sealed scoring, and due-work recovery across all 9 Slice 5 tables', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    stubScorerFetch(true, true)

    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface1 = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, {
      ref: refFor(treatmentEpochA),
      withWorkPin: true,
    })

    // 1. Grant assessment delivery -> stamps learnAssessmentExposures!
    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface1.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 's5-treat-grant-01',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')
    if (grant.status !== 'ok') throw new Error('Expected ok grant')
    expect(grant.delivery, JSON.stringify(grant.delivery)).toMatchObject({ status: 'granted' })

    const exposures = await t.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
    expect(exposures.length).toBeGreaterThanOrEqual(1)
    expect(exposures.every(e => e.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)

    // 2. Treatment getAssessment and getAssessmentState read the D-stamped opportunity cleanly.
    const assessment = await owner.query(api.learnV2Teaching.getAssessment, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface1.opportunityId,
      flow: 'today',
    })
    expect(assessment.status).toBe('ok')
    const assessmentState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface1.opportunityId,
      flow: 'today',
    })
    expect(assessmentState.status).toBe('ok')

    // 3. Treatment acceptResponse with stale revision writes a D-stamped REJECTED receipt;
    //    then with correct revision writes a D-stamped learnResponses + ACCEPTED receipt!
    const staleReject = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-treat-resp-stale-01',
        response: {
          target: { responseSlotId: surface1.slotId },
          expectedRevision: 99,
          payload: { kind: 'text', text: 'Stale revision attempt' },
          confidence: 3,
        },
      },
    })
    expect(staleReject.status).toBe('ok')
    if (staleReject.status === 'ok') expect(staleReject.receipt.kind).toBe('rejected')

    const accepted = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-treat-resp-ok-01',
        response: {
          target: { responseSlotId: surface1.slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Velocity grows linearly with time under constant acceleration.' },
          confidence: 4,
        },
      },
    })
    expect(accepted.status).toBe('ok')
    if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted response receipt, got ${JSON.stringify(accepted)}`)
    }

    const respState = await owner.query(api.learnV2Teaching.getResponseState, {
      contract: CONTRACT,
      target: { responseSlotId: surface1.slotId },
    })
    expect(respState.status).toBe('ok')

    // Verify learnResponses and learnResponseCommandReceipts (both rejected and accepted!) carry treatmentEpochA ref.
    const slotTables = await t.run(async (ctx) => ({
      responses: await ctx.db.query('learnResponses').collect(),
      receipts: await ctx.db.query('learnResponseCommandReceipts').collect(),
    }))
    expect(slotTables.responses).toHaveLength(1)
    expect(slotTables.responses[0]?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(slotTables.receipts.length).toBeGreaterThanOrEqual(2)
    expect(slotTables.receipts.every(r => r.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)

    // 4. Treatment terminalizeResponse on a second unsubmitted D-stamped slot.
    const surface2 = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, {
      ref: refFor(treatmentEpochA),
      suffix: 's5-02',
    })
    const terminalized = await owner.mutation(api.learnV2Teaching.terminalizeResponse, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      target: { responseSlotId: surface2.slotId },
      expectedRevision: 1,
      reason: 'abandoned',
      idempotencyKey: 's5-treat-term-01',
    })
    expect(terminalized.status).toBe('ok')
    if (terminalized.status === 'ok') expect(terminalized.result.status).toBe('terminal')

    // 5. Treatment acceptMasterySubmission + scoreMasterySubmission on a third D-stamped opportunity -> stamps learnScoringExecutions + masteryAttempts!
    const surface3 = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, {
      ref: refFor(treatmentEpochA),
      suffix: 's5-03',
    })
    const grant3 = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface3.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 's5-treat-grant-03',
      flow: 'today',
    })
    expect(grant3.status).toBe('ok')
    const opp3AfterGrant = await t.run(ctx => ctx.db.get(surface3.opportunityId))
    const sub3 = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-treat-sub-0003',
        response: {
          target: { assessmentOpportunityId: surface3.opportunityId },
          expectedRevision: opp3AfterGrant!.revision,
          payload: { kind: 'text', text: 'Velocity changes linearly under constant acceleration.' },
          confidence: 5,
        },
      },
    })
    expect(sub3.status).toBe('ok')
    if (sub3.status !== 'ok' || sub3.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted mastery submission, got ${JSON.stringify(sub3)}`)
    }

    // Turn admission controls off to confirm rollback continuity on sealed scoring & due-work recovery!
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: false, phaseDCanvasAdmission: false })
    const sealedScore = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: sub3.receipt.submissionId,
      idempotencyKey: 's5-treat-sealed-score-03',
    })
    expect(sealedScore.status).toBe('ok')

    const scoringTables = await t.run(async (ctx) => ({
      executions: await ctx.db.query('learnScoringExecutions').collect(),
      attempts: await ctx.db.query('masteryAttempts').collect(),
      postSeal: await ctx.db.query('learnPostSealTeachingSources').collect(),
    }))
    expect(scoringTables.executions.length).toBeGreaterThanOrEqual(1)
    expect(scoringTables.executions.every(e => e.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    expect(scoringTables.attempts.length).toBeGreaterThanOrEqual(1)
    expect(scoringTables.attempts.every(a => a.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    // Slice 6 stamps the pending post-seal teaching source on sealed mastery commit.
    expect(scoringTables.postSeal).toHaveLength(1)
    expect(scoringTables.postSeal[0]?.content.status).toBe('pending')
    expect(scoringTables.postSeal[0]?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))

    // 6. Treatment due-work recovery finalizes and releases the expired D-stamped plan_pin_release without rebinding.
    await t.run(async (ctx) => {
      await ctx.db.patch(surface1.opportunityId, { closeAt: BASE_NOW - 10_000 })
    })
    const dueRecovery = await t.mutation(internal.learnV2Teaching.recoverTreatmentDueWork, {
      userId: LEARNER.tokenIdentifier,
      workId: surface1.dueWorkId!,
    })
    expect(dueRecovery).toEqual({ status: 'released' })
    const pinAfter = await t.run(ctx => ctx.db.get(surface1.pinId!))
    const workAfter = await t.run(ctx => ctx.db.get(surface1.dueWorkId!))
    expect(pinAfter?.releasedAt).toBe(BASE_NOW)
    expect(pinAfter?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(workAfter).toBeNull()
  })

  test('due-work sweep does not starve legacy rows behind 20 D-stamped due-work rows and hands off treatment due work', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: false, phaseDCanvasAdmission: false })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER)

    const treatWorkIds: Id<'learnMeasurementDueWork'>[] = []
    for (let i = 0; i < 20; i += 1) {
      const s = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, treatIds, {
        ref: refFor(treatmentEpochA),
        withWorkPin: true,
        suffix: `cron-treat-${i}`,
      })
      await t.run(async (ctx) => {
        await ctx.db.patch(s.opportunityId, { phase: 'abandoned', openAt: BASE_NOW - 120_000, closeAt: BASE_NOW - 60_000 })
        await ctx.db.patch(s.dueWorkId!, { dueAt: BASE_NOW - 50_000 + i, nextAttemptAt: BASE_NOW - 50_000 + i })
      })
      treatWorkIds.push(s.dueWorkId!)
    }
    const legacyWorkIds: Id<'learnMeasurementDueWork'>[] = []
    for (let i = 0; i < 2; i += 1) {
      const s = await seedSlice5MeasurementSurface(t, BASELINE_LEARNER.tokenIdentifier, legacyIds, {
        withWorkPin: true,
        suffix: `cron-legacy-${i}`,
      })
      await t.run(async (ctx) => {
        await ctx.db.patch(s.opportunityId, { phase: 'abandoned', openAt: BASE_NOW - 120_000, closeAt: BASE_NOW - 60_000 })
        await ctx.db.patch(s.dueWorkId!, { dueAt: BASE_NOW - 1_000 + i, nextAttemptAt: BASE_NOW - 1_000 + i })
      })
      legacyWorkIds.push(s.dueWorkId!)
    }

    const sweepDelayedCheckEligibility = makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:sweepDelayedCheckEligibility')
    await t.mutation(sweepDelayedCheckEligibility, {})

    // Before continuations run, the legacy sweep must NEVER have mutated a treatment due-work row to inFlight: true.
    const immediatelyAfterFirstPass = await t.run(ctx => ctx.db.get(treatWorkIds[0]!))
    expect(immediatelyAfterFirstPass?.inFlight).toBeUndefined()

    // Finishing scheduled continuations advances queueCursor past all 20 D-stamped rows and dispatches both legacy rows.
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    const afterSweep = await t.run(async (ctx) => {
      const legacy = await Promise.all(legacyWorkIds.map(id => ctx.db.get(id)))
      const treat = await ctx.db.get(treatWorkIds[0]!)
      return { legacy, treat }
    })
    expect(afterSweep.legacy.every(w => w === null)).toBe(true)
    expect(afterSweep.treat).toBeNull()
  })
})

describe('D1 Slice 5: fail-closed cross-parent checks, legacy isolation, export withholding, retention, and account deletion', () => {
  test('fails closed on cross-parent epoch mismatch, split-stamp, deleted folder, pilot folder, and baseline user', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)

    // 1. Cross-parent epoch mismatch (void=A, session=B) -> unavailable
    const mismatch = await seedMasteryGraph(t, LEARNER, {
      epoch: treatmentEpochA,
      voidEpoch: treatmentEpochA,
      blueprintEpoch: treatmentEpochA,
      sessionEpoch: treatmentEpochB,
    })
    expect(await mismatch.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: mismatch.ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })).toEqual({ status: 'unavailable' })

    // 2. Split-stamp (void=A, session=unstamped) -> unavailable
    const split = await seedMasteryGraph(t, LEARNER, {
      epoch: treatmentEpochA,
      voidEpoch: treatmentEpochA,
      blueprintEpoch: treatmentEpochA,
      sessionEpoch: undefined,
    })
    expect(await split.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: split.ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })).toEqual({ status: 'unavailable' })

    // 3. Deleted folder -> unavailable
    const deleted = await seedMasteryGraph(t, LEARNER, {
      epoch: treatmentEpochA,
      deletedFolder: true,
    })
    expect(await deleted.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: deleted.ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })).toEqual({ status: 'unavailable' })

    // 4. Pilot-scoped folder -> unavailable
    const pilot = await seedMasteryGraph(t, LEARNER, {
      epoch: treatmentEpochA,
      pilotFolder: true,
    })
    expect(await pilot.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: pilot.ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })).toEqual({ status: 'unavailable' })

    // 5. Baseline user / unstamped session -> unavailable
    const baseline = await seedMasteryGraph(t, BASELINE_LEARNER, { epoch: baselineEpoch })
    expect(await baseline.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: baseline.ids.studySessionId,
      expectedSessionRevision: 7,
      kind: 'substantive_hint',
    })).toEqual({ status: 'unavailable' })

    // 6. Cross-parent mismatch between opportunity (epoch A) and responseSlot (epoch B) -> unavailable
    const valid = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const badSurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, valid.ids, {
      ref: refFor(treatmentEpochA),
      slotRef: refFor(treatmentEpochB),
    })
    expect(await valid.owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-cross-parent-slot-mismatch',
        response: {
          target: { responseSlotId: badSurface.slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Should fail closed' },
          confidence: 3,
        },
      },
    })).toEqual({ status: 'unavailable' })
  })

  test('legacy endpoints reject D-stamped rows before revision/idempotency conflicts across responses, assessments, mastery, today, and journey', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, {
      ref: refFor(treatmentEpochA),
    })

    // Legacy assessment grant & reads reject D-stamped opportunity before revision conflict.
    await expect(owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 999,
      idempotencyKey: 's5-legacy-grant-01',
    })).rejects.toThrow(/Assessment is unavailable/)
    await expect(owner.query(api.learnV2Assessments.getAssessment, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
    })).rejects.toThrow(/Assessment is unavailable/)

    // Legacy response accept, read, and terminalize reject D-stamped slot before revision conflict.
    await expect(owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 's5-legacy-resp-01',
      response: {
        target: { responseSlotId: surface.slotId },
        expectedRevision: 999,
        payload: { kind: 'text', text: 'Legacy attempt on treatment slot' },
        confidence: 3,
      },
    })).rejects.toThrow(/Learn access denied|unavailable/)

    await expect(owner.query(api.learnV2Responses.getResponseState, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      target: { responseSlotId: surface.slotId },
    })).rejects.toThrow(/Learn access denied|unavailable/)

    await expect(owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      target: { responseSlotId: surface.slotId },
      expectedRevision: 999,
      reason: 'abandoned',
      idempotencyKey: 's5-legacy-term-01',
    })).rejects.toThrow(/Learn access denied|unavailable/)

    // Legacy Today excludes D-stamped rows; legacy Journey denies while an open D-stamped check exists and returns null once closed.
    const today = await owner.query(api.learnV2Today.getToday, {})
    expect(today.status).not.toBe('error')
    await expect(owner.query(api.learnV2Journey.getMission, { learningVoidId: ids.voidId })).rejects.toThrow()
    await t.run(async ctx => await ctx.db.patch(surface.opportunityId, { phase: 'cancelled' }))
    const mission = await owner.query(api.learnV2Journey.getMission, { learningVoidId: ids.voidId })
    expect(mission).toBeNull()
  })

  test('withholds teachingExecutionRef from personal export across all 9 Slice 5 tables and purges them cleanly in retention & account deletion', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    stubScorerFetch(true, true)
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, {
      ref: refFor(treatmentEpochA),
      withWorkPin: true,
    })

    // Populate every single one of the 9 Slice 5 tables with D-stamped rows!
    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 's5-export-grant-01',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')
    const opp = await t.run(ctx => ctx.db.get(surface.opportunityId))
    const sub = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-export-sub-01',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId },
          expectedRevision: opp!.revision,
          payload: { kind: 'text', text: 'Export test response.' },
          confidence: 4,
        },
      },
    })
    expect(sub.status).toBe('ok')
    if (sub.status !== 'ok' || sub.receipt.kind !== 'accepted') throw new Error('Expected accepted submission')
    const score = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: sub.receipt.submissionId,
      idempotencyKey: 's5-export-score-01',
    })
    expect(score, JSON.stringify(score)).toMatchObject({ status: 'ok', scoring: { status: 'scored' } })

    // Also insert an expired D-stamped rejected receipt to verify retention purges it cleanly!
    const expiredReceiptId = await t.run(async ctx => await ctx.db.insert('learnResponseCommandReceipts', {
      userId: LEARNER.tokenIdentifier,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: BASE_NOW - 60 * 86_400_000,
      learningVoidId: ids.voidId,
      idempotencyKeyHash: `sha256:${'e'.repeat(64)}`,
      requestDigest: `sha256:${'f'.repeat(64)}`,
      commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: surface.opportunityId },
      result: { kind: 'rejected', reasonCode: 'revision_conflict' },
      expiresAt: BASE_NOW - 1_000,
      teachingExecutionRef: refFor(treatmentEpochA),
    }))

    // Verify all 9 Slice 5 tables have at least 1 D-stamped row for LEARNER before export!
    const preCounts = await t.run(async (ctx) => {
      const counts: Record<string, number> = {}
      for (const table of SLICE5_TABLES) {
        const rows = await ctx.db.query(table).collect()
        counts[table] = rows.filter(r => r.userId === LEARNER.tokenIdentifier && r.teachingExecutionRef?.epochId === treatmentEpochA.epochId).length
      }
      return counts
    })
    for (const table of SLICE5_TABLES) {
      expect(preCounts[table], `Expected D-stamped row in ${table}`).toBeGreaterThanOrEqual(1)
    }

    // 1. Personal data export must NEVER leak teachingExecutionRef, version, epochId, or digest across any Slice 5 collection.
    const authId = await authorizeExport(owner)
    const slice5ExportCollections = [
      'masteryAttempts',
      'learnAssessmentOpportunities',
      'learnResponseSlots',
      'learnResponses',
      'learnResponseCommandReceipts',
      'learnAssessmentExposures',
      'learnScoringExecutions',
      'learnMeasurementDueWork',
    ] as const
    const exportedPages: string[] = []
    for (const collection of slice5ExportCollections) {
      const page = await owner.query(api.dataExport.getUserDataPage, {
        authorizationId: authId,
        collection,
        paginationOpts: { cursor: null, numItems: 16 },
      })
      if (collection === 'learnMeasurementDueWork') {
        expect(page.page).toEqual([])
      } else {
        expect(page.page.length, `${collection} should export >= 1 row`).toBeGreaterThanOrEqual(1)
      }
      exportedPages.push(JSON.stringify(page))
    }
    const serialized = exportedPages.join('\n')
    for (const withheld of ['teachingExecutionRef', LEARN_TEACHING_EXECUTION_REF_VERSION, treatmentEpochA.epochId, treatmentEpochA.digest]) {
      expect(serialized, `Export must withhold ${withheld}`).not.toContain(withheld)
    }

    // 2. Retention purges expired D-stamped rejected response receipts.
    await t.mutation(internal.learnV2Retention.purgeExpiredResponseRejections, {})
    expect(await t.run(ctx => ctx.db.get(expiredReceiptId))).toBeNull()

    // 3. Account deletion cascade cleanly purges all 9 D-stamped Slice 5 tables!
    await t.mutation(internal.accountDeletion.deleteAccountCascade, {
      userId: LEARNER.tokenIdentifier,
    })
    let deletionDone = false
    for (let step = 0; step < 250; step += 1) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, {
        userId: LEARNER.tokenIdentifier,
      })
      if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') {
        deletionDone = true
        break
      }
      await t.mutation(internal.accountDeletion.runDeletionBatch, {
        userId: LEARNER.tokenIdentifier,
      })
    }
    expect(deletionDone).toBe(true)
    const remaining = await t.run(async (ctx) => {
      const counts: Record<string, number> = {}
      for (const table of SLICE5_TABLES) {
        const rows = await ctx.db.query(table).collect()
        counts[table] = rows.filter(r => r.userId === LEARNER.tokenIdentifier).length
      }
      return counts
    })
    for (const table of SLICE5_TABLES) {
      expect(remaining[table], `Expected 0 remaining rows in ${table} after account deletion`).toBe(0)
    }
  })
})

describe('D1 Slice 5: Stage A review regressions (P1 #1–#7, P2 #8–#10, P3 #11)', () => {
  test('P1 #1: learnV2Teaching.acceptResponse rejects assessmentOpportunityId so mastery opportunities must seal through acceptMasterySubmission', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA) })

    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'p1-1-grant-delivery-0001',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')

    const oppBefore = await t.run(ctx => ctx.db.get(surface.opportunityId))
    await expect(owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'p1-1-bad-target-0001',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId } as unknown as { responseSlotId: Id<'learnResponseSlots'> },
          expectedRevision: oppBefore!.revision,
          payload: { kind: 'text', text: 'Should be rejected on acceptResponse.' },
        },
      },
    })).rejects.toThrow()

    const oppAfter = await t.run(ctx => ctx.db.get(surface.opportunityId))
    expect(oppAfter?.submissionId).toBeUndefined()
    expect(oppAfter?.phase).toBe('test_open')
  })

  test('P1 #2: open D-stamped test-only check denies overlapping teaching reads and gates learnV2Teaching.recordAssistanceUse with rollback-safe D-stamped denial exposure', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA) })

    // Create a second D-stamped session and an open D-stamped test-only (retained_transfer) check on the same Void.
    const { testCheckId } = await t.run(async (ctx) => {
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: LEARNER.tokenIdentifier,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        studySessionId: ids.studySessionId,
        sessionContentId: ids.sessionContentId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        kind: 'independent_application',
        attemptedAt: BASE_NOW - 10 * 86_400_000,
        attemptLocalDate: '2026-11-27',
        attemptTimezone: 'UTC',
        idempotencyKey: 'p1-2-basis-attempt',
        requestFingerprint: `sha256:${'1'.repeat(64)}`,
        serverScorePercent: 90,
        response: 'Basis response',
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: 'learn-v2.assessment.v1',
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
        masteryTransitionVersion: 'learn-v2.mastery-transition.v1',
        masteryRecordRevision: 1,
        result: 'independent',
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const existingOpp = (await ctx.db.get(surface.opportunityId))!
      await ctx.db.patch(surface.opportunityId, { phase: 'cancelled' })
      const secondSessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        primaryObjectiveId: ids.objectiveId,
        status: 'in_progress',
        revision: 1,
        scheduledStartAt: BASE_NOW - 30 * 60_000,
        scheduledEndAt: BASE_NOW + 30 * 60_000,
        timezone: 'UTC',
        placementKind: 'retained_review',
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const existingContent = (await ctx.db.get(ids.sessionContentId))!
      const secondContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier,
        studySessionId: secondSessionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        revision: 1,
        status: 'published',
        inputDigest: existingContent.inputDigest,
        generatorVersion: existingContent.generatorVersion,
        providerModel: existingContent.providerModel,
        assessmentRubricSnapshot: existingContent.assessmentRubricSnapshot,
        createdAt: BASE_NOW,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      await ctx.db.patch(secondSessionId, {
        startedSessionContentId: secondContentId,
        startedSessionContentRevision: 1,
      })
      const secondClaimId = await ctx.db.insert('sessionContentClaims', {
        userId: LEARNER.tokenIdentifier,
        sessionContentId: secondContentId,
        order: 1,
        claim: 'Velocity changes linearly under constant acceleration.',
        verifierVersion: 'test.verifier.v1',
        confidence: 0.95,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: LEARNER.tokenIdentifier,
        sessionContentClaimId: secondClaimId,
        sourceExcerptId: ids.sourceExcerptId,
        sourceSnapshotId: ids.sourceSnapshotId,
        entailment: 'entailed',
        verifierVersion: 'test.verifier.v1',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      const checkId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: existingOpp.storageVersion,
        createdAt: BASE_NOW,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: existingOpp.blueprintRecordRevision,
        assessmentContractVersion: existingOpp.assessmentContractVersion,
        assessmentContractDigest: existingOpp.assessmentContractDigest,
        depth: existingOpp.depth,
        evidenceStatus: 'available',
        contextPins: {
          ...existingOpp.contextPins,
          kind: 'session',
          studyPlanId: ids.studyPlanId,
          studyPlanRevisionId: ids.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 5,
          studySessionId: secondSessionId,
          sessionRevision: 1,
          sessionContentId: secondContentId,
          contentRevision: 1,
          contentInputDigest: existingContent.inputDigest!,
          generatorVersion: existingContent.generatorVersion!,
        },
        delayedCheckId: 'p1-2-retained-check',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId,
          clock: {
            protocolVersion: 'learn-v2.delayed-check.v1',
            schedulingPolicyVersion: 'learn-v2.delayed-check.v1',
            anchorKind: 'first_independent_pass',
            anchorEventId: String(basisAttemptId),
            anchorAt: BASE_NOW - 10 * 86_400_000,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: '2026-12-07',
            dueAt: BASE_NOW,
            openAt: BASE_NOW - 60_000,
            closeAt: BASE_NOW + 60 * 60_000,
          },
        },
        assessmentPins: existingOpp.assessmentPins,
        scoringBinding: existingOpp.scoringBinding,
        phase: 'test_open',
        revision: 2,
        eligibilityPolicyVersion: existingOpp.eligibilityPolicyVersion,
        operationalEligibility: 'eligible',
        openAt: BASE_NOW - 60_000,
        closeAt: BASE_NOW + 60 * 60_000,
        checkSequence: 2,
        originalSlot: true,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      return { testCheckId: checkId }
    })

    // 1. Overlapping legacy teaching read (getMissionDelivery) is denied while the D-stamped test-only check is open!
    const missionDelivery = await owner.mutation(api.learnV2Journey.getMissionDelivery, {
      learningVoidId: ids.voidId,
      idempotencyKey: 'p1-2-mission-delivery-01',
    })
    expect(missionDelivery.admission).toMatchObject({ status: 'denied', reasonCode: 'test_open' })
    expect(missionDelivery.value).toBeNull()

    // 2. learnV2Teaching.recordAssistanceUse on the sibling teaching session is denied by help admission and rolls back any session mutation.
    const sessionBefore = await t.run(ctx => ctx.db.get(ids.studySessionId))
    const assist = await owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: sessionBefore!.revision,
      kind: 'substantive_hint',
    })
    expect(assist.status).toBe('ok')
    if (assist.status !== 'ok') throw new Error('Expected ok envelope with denied admission')
    expect('admission' in assist.result).toBe(true)
    if (!('admission' in assist.result)) throw new Error('Expected TeachingMutationDenied')
    expect(assist.result.admission.reasonCode).toBe('test_open')
    expect(assist.result.value).toBeNull()

    const sessionAfter = await t.run(ctx => ctx.db.get(ids.studySessionId))
    expect(sessionAfter?.revision).toBe(sessionBefore?.revision)
    expect(sessionAfter?.substantiveHintUsedAt).toBeUndefined()

    // 3. Denial exposures recorded against the D-stamped open check carry the check's teachingExecutionRef.
    const denialExposures = await t.run(async ctx => (await ctx.db.query('learnAssessmentExposures').collect())
      .filter(row => row.assessmentOpportunityId === testCheckId && row.purpose === 'assistance_requested_denied'))
    expect(denialExposures.length).toBeGreaterThanOrEqual(1)
    for (const exposure of denialExposures) {
      expect(exposure.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    }
  })

  test('P1 #3: legacy due-work sweep never mutates treatment plan_pin_release rows, paginates past 70+ unrecoverable treatment rows & stuck pins, and skips D-stamped today_retry', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })

    // Create 70 unrecoverable treatment plan_pin_release rows (split-stamped so recovery skips them)
    // and 70 stuck inFlight=true treatment plan_pin_release rows ahead of legacy rows.
    const unapprovedRef: StoredLearnTeachingExecutionRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment',
      epochId: 'd1.revoked.epoch.v1',
      digest: `sha256:${'9'.repeat(64)}`,
    }
    const { firstTreatmentWorkId, legacyPinId, legacyPinWorkId, legacyStuckWorkId, dTodayRetryId } = await t.run(async (ctx) => {
      let firstId: Id<'learnMeasurementDueWork'> | null = null
      for (let i = 0; i < 70; i += 1) {
        const id = await ctx.db.insert('learnMeasurementDueWork', {
          storageVersion: 'learn-v2.measurement-storage.v1',
          userId: LEARNER.tokenIdentifier,
          learningVoidId: treatIds.voidId,
          key: `p1-3-unrec-due-${i}`,
          kind: 'plan_pin_release',
          state: 'maintenance',
          duringRollback: true,
          dueAt: BASE_NOW - 120_000 - (100 - i),
          nextAttemptAt: BASE_NOW - 120_000 - (100 - i),
          createdAt: BASE_NOW - 120_000,
          updatedAt: BASE_NOW - 120_000,
          generation: 0,
          attempts: 0,
          teachingExecutionRef: unapprovedRef,
        })
        if (!firstId) firstId = id
      }
      for (let i = 0; i < 70; i += 1) {
        await ctx.db.insert('learnMeasurementDueWork', {
          storageVersion: 'learn-v2.measurement-storage.v1',
          userId: LEARNER.tokenIdentifier,
          learningVoidId: treatIds.voidId,
          key: `p1-3-stuck-pin-${i}`,
          kind: 'plan_pin_release',
          state: 'maintenance',
          duringRollback: true,
          inFlight: true,
          dueAt: BASE_NOW - 1_000_000 - (100 - i),
          nextAttemptAt: BASE_NOW - 1_000_000 - (100 - i),
          createdAt: BASE_NOW - 1_000_000,
          updatedAt: BASE_NOW - 1_000_000,
          generation: 1,
          attempts: 1,
          teachingExecutionRef: unapprovedRef,
        })
      }
      const lPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        studyPlanId: legacyIds.studyPlanId,
        studyPlanRevisionId: legacyIds.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: legacyIds.studySessionId,
        fixed: false,
        releaseDeadline: BASE_NOW - 5_000,
      })
      const lPinWorkId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        key: `plan-pin-release:${lPinId}`,
        kind: 'plan_pin_release',
        state: 'maintenance',
        workPlanPinId: lPinId,
        duringRollback: true,
        dueAt: BASE_NOW - 5_000,
        nextAttemptAt: BASE_NOW - 5_000,
        createdAt: BASE_NOW - 10_000,
        updatedAt: BASE_NOW - 10_000,
        generation: 0,
        attempts: 0,
      })
      const lStuckPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        studyPlanId: legacyIds.studyPlanId,
        studyPlanRevisionId: legacyIds.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        fixed: false,
        releaseDeadline: BASE_NOW - 500_000,
      })
      const lStuckWorkId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        key: `plan-pin-release:${lStuckPinId}`,
        kind: 'plan_pin_release',
        state: 'maintenance',
        workPlanPinId: lStuckPinId,
        duringRollback: true,
        inFlight: true,
        dueAt: BASE_NOW - 500_000,
        nextAttemptAt: BASE_NOW - 500_000,
        createdAt: BASE_NOW - 600_000,
        updatedAt: BASE_NOW - 600_000,
        generation: 1,
        attempts: 1,
      })
      const retryId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        key: 'p1-3-d-today-retry',
        kind: 'today_retry',
        state: 'maintenance',
        dueAt: BASE_NOW + 60_000,
        nextAttemptAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW - 5_000,
        updatedAt: BASE_NOW - 5_000,
        generation: 0,
        attempts: 0,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      return {
        firstTreatmentWorkId: firstId!,
        legacyPinId: lPinId,
        legacyPinWorkId: lPinWorkId,
        legacyStuckWorkId: lStuckWorkId,
        dTodayRetryId: retryId,
      }
    })

    const sweepDelayedCheckEligibility = makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:sweepDelayedCheckEligibility')
    await t.mutation(sweepDelayedCheckEligibility, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    // 1. Legacy sweep never patched unrecoverable treatment plan_pin_release rows to inFlight: true.
    const firstTreatmentRow = await t.run(ctx => ctx.db.get(firstTreatmentWorkId))
    expect(firstTreatmentRow?.inFlight).toBeUndefined()

    // 2. Legacy plan_pin_release row behind 70 unrecoverable treatment rows WAS dispatched & released!
    const releasedLegacyPin = await t.run(ctx => ctx.db.get(legacyPinId))
    expect(releasedLegacyPin?.releasedAt).toBeDefined()
    expect(await t.run(ctx => ctx.db.get(legacyPinWorkId))).toBeNull()

    // 3. Legacy stuck inFlight=true plan_pin_release row behind 70 stuck treatment rows WAS reclaimed & released!
    expect(await t.run(ctx => ctx.db.get(legacyStuckWorkId))).toBeNull()

    // 4. D-stamped today_retry row was NOT patched by legacy sweepDelayedCheckEligibility.
    const dRetryAfter = await t.run(ctx => ctx.db.get(dTodayRetryId))
    expect(dRetryAfter?.nextAttemptAt).toBe(BASE_NOW + 60_000)
  })

  test('P1 #4: recoverExpiredMasteryScoringJobs paginates past 135+ unrecoverable treatment jobs without starving legacy recovery and recovers treatment sealed & calibration scoring jobs', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, treatIds, { ref: refFor(treatmentEpochA) })

    const unapprovedRef: StoredLearnTeachingExecutionRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment',
      epochId: 'd1.unapproved.scoring.v1',
      digest: `sha256:${'8'.repeat(64)}`,
    }

    const { legacyJobId1, legacyJobId2, sealedLeasedJobId, calibrationRunningJobId } = await t.run(async (ctx) => {
      // 135 unrecoverable expired treatment mastery_scoring leased jobs ahead of 2 legacy jobs.
      for (let i = 0; i < 135; i += 1) {
        await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: treatIds.voidId,
          blueprintRevisionId: treatIds.blueprintRevisionId,
          studyPlanRevisionId: treatIds.studyPlanRevisionId,
          studySessionId: treatIds.studySessionId,
          type: 'mastery_scoring',
          status: 'leased',
          revision: 1,
          idempotencyKey: `p1-4-unrec-${i}`,
          requestFingerprint: `sha256:${'a'.repeat(64)}`,
          attempts: 0,
          leaseToken: `unrec-lease-${i}`,
          leaseExpiresAt: BASE_NOW - 500_000 + i,
          createdAt: BASE_NOW - 600_000,
          updatedAt: BASE_NOW - 600_000,
          teachingExecutionRef: unapprovedRef,
        })
      }
      const l1 = await ctx.db.insert('learnJobs', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        blueprintRevisionId: legacyIds.blueprintRevisionId,
        studyPlanRevisionId: legacyIds.studyPlanRevisionId,
        studySessionId: legacyIds.studySessionId,
        type: 'mastery_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'p1-4-legacy-1',
        requestFingerprint: `sha256:${'b'.repeat(64)}`,
        attempts: 0,
        leaseToken: 'legacy-lease-1',
        leaseExpiresAt: BASE_NOW - 10_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      const l2 = await ctx.db.insert('learnJobs', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        blueprintRevisionId: legacyIds.blueprintRevisionId,
        studyPlanRevisionId: legacyIds.studyPlanRevisionId,
        studySessionId: legacyIds.studySessionId,
        type: 'mastery_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'p1-4-legacy-2',
        requestFingerprint: `sha256:${'c'.repeat(64)}`,
        attempts: 0,
        leaseToken: 'legacy-lease-2',
        leaseExpiresAt: BASE_NOW - 5_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      const sealedJob = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        blueprintRevisionId: treatIds.blueprintRevisionId,
        assessmentOpportunityId: surface.opportunityId,
        type: 'sealed_response_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'p1-4-sealed-leased',
        requestFingerprint: `sha256:${'d'.repeat(64)}`,
        attempts: 0,
        leaseToken: 'sealed-lease-1',
        leaseExpiresAt: BASE_NOW - 10_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const calJob = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        blueprintRevisionId: treatIds.blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'p1-4-cal-running',
        requestFingerprint: `sha256:${'e'.repeat(64)}`,
        attempts: 1,
        leaseToken: 'cal-lease-1',
        leaseExpiresAt: BASE_NOW - 10_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      return { legacyJobId1: l1, legacyJobId2: l2, sealedLeasedJobId: sealedJob, calibrationRunningJobId: calJob }
    })

    await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    // Both legacy jobs behind 135 unrecoverable treatment jobs were recovered!
    expect((await t.run(ctx => ctx.db.get(legacyJobId1)))?.status).toBe('queued')
    expect((await t.run(ctx => ctx.db.get(legacyJobId2)))?.status).toBe('queued')

    // Treatment sealed_response_scoring (leased -> queued) and calibration_scoring (running -> blocked) were also recovered!
    expect((await t.run(ctx => ctx.db.get(sealedLeasedJobId)))?.status).toBe('queued')
    expect((await t.run(ctx => ctx.db.get(calibrationRunningJobId)))?.status).toBe('blocked')
  })

  test('P1 #5: expired D-stamped rejection receipt is not deleted by legacy or another treatment epoch reusing the idempotencyKey', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids: legacyIds } = await seedMasteryGraph(t, LEARNER, {})
    const legacySurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, legacyIds, { suffix: 'p1-5-leg' })

    const sharedKey = 'p1-5-shared-expired-key'
    const keyHash = await privacyDigest(sharedKey)
    const expiredReceiptId = await t.run(async ctx => await ctx.db.insert('learnResponseCommandReceipts', {
      userId: LEARNER.tokenIdentifier,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: BASE_NOW - 60 * 86_400_000,
      learningVoidId: legacyIds.voidId,
      idempotencyKeyHash: keyHash,
      requestDigest: `sha256:${'f'.repeat(64)}`,
      commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: legacySurface.slotId },
      result: { kind: 'rejected', reasonCode: 'revision_conflict' },
      expiresAt: BASE_NOW - 10_000,
      teachingExecutionRef: refFor(treatmentEpochA),
    }))

    // Legacy acceptResponse reusing the same idempotencyKey must fail closed AND must NOT delete the D-stamped expired receipt.
    const legacyAccept = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: sharedKey,
      response: {
        target: { responseSlotId: legacySurface.slotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Attempt to clobber expired D receipt.' },
      },
    })
    expect(legacyAccept).toMatchObject({ kind: 'rejected', reasonCode: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(expiredReceiptId))).not.toBeNull()

    // Legacy terminalizeResponse reusing the same idempotencyKey must also fail closed AND keep the D-stamped receipt intact.
    const legacyTerm = await owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      target: { responseSlotId: legacySurface.slotId },
      expectedRevision: 1,
      idempotencyKey: sharedKey,
      reason: 'cancelled',
    })
    expect(legacyTerm).toMatchObject({ status: 'unavailable', reasonCodes: ['unavailable'] })
    expect(await t.run(ctx => ctx.db.get(expiredReceiptId))).not.toBeNull()

    // Treatment epoch B reusing the same idempotencyKey against an epoch B slot must return unavailable AND keep epoch A's receipt intact.
    const { ids: epochBIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochB })
    const epochBSurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, epochBIds, { ref: refFor(treatmentEpochB), suffix: 'p1-5-epb' })
    const epochBAccept = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: sharedKey,
        response: {
          target: { responseSlotId: epochBSurface.slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Epoch B attempt.' },
        },
      },
    })
    expect(epochBAccept).toEqual({ status: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(expiredReceiptId))).not.toBeNull()
  })

  test('P1 #6 & P3 #11: scoreMasterySubmission enforces contract against epoch supportedContracts, releases lease on intermediate unavailable, and validates full parent chain when scoring is disabled', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    stubScorerFetch(true, true)
    const t = convexTest(schema, modules)

    // Seed a valid D-stamped sealed submission under treatmentEpochA.
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 'p1-6-a' })
    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'p1-6-grant-delivery-0001',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')
    const opp = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    const sub = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'p1-6-accept-sub-0001',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId },
          expectedRevision: opp.revision,
          payload: { kind: 'text', text: 'Sealed submission for scoring contract & lease tests.' },
          confidence: 4,
        },
      },
    })
    if (sub.status !== 'ok' || sub.receipt.kind !== 'accepted') throw new Error('Expected accepted submission')
    const submissionId = sub.receipt.submissionId

    // 1. If the epoch does not list CONTRACT in supportedContracts, scoreMasterySubmission returns unavailable without leasing.
    const noContractEpoch = { ...treatmentEpochA, supportedContracts: [] as const } as unknown as LearnTeachingEpoch
    registryControl.lookup.mockImplementation((epochId, digest) =>
      epochId === treatmentEpochA.epochId && digest === treatmentEpochA.digest ? noContractEpoch : undefined)
    const unsupportedRes = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'p1-6-unsupported-0001',
    })
    expect(unsupportedRes).toEqual({ status: 'unavailable' })
    const oppAfterUnsupported = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    const jobAfterUnsupported = oppAfterUnsupported.scoringJobId ? await t.run(ctx => ctx.db.get(oppAfterUnsupported.scoringJobId!)) : null
    expect(jobAfterUnsupported?.status).toBe('queued')

    // Restore treatmentEpochA in registry.
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })

    // 2. If an intermediate step after lease acquisition returns unavailable (scoring disabled after begin), the lease is released back to queued.
    const savedScorer = registryControl.scorer as Record<string, unknown>
    let flippedOnce = false
    registryControl.scorer = new Proxy(savedScorer, {
      get(target, prop, receiver) {
        if (!flippedOnce) {
          flippedOnce = true
          registryControl.measurementCaps.scoring = false
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    const midFailRes = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'p1-6-mid-unavail-0001',
    })
    expect(midFailRes).toEqual({ status: 'unavailable' })
    const jobAfterMidFail = oppAfterUnsupported.scoringJobId ? await t.run(ctx => ctx.db.get(oppAfterUnsupported.scoringJobId!)) : null
    expect(jobAfterMidFail?.status).toBe('queued')
    expect(jobAfterMidFail?.leaseToken).toBeUndefined()

    // 3. When scoring is disabled (scoring=false), getTreatmentMasterySubmissionScoringState validates the FULL parent chain (P3 #11).
    registryControl.scorer = savedScorer
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: false, dueWork: true, todayAdmission: true })
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.voidId, { teachingExecutionRef: refFor(treatmentEpochB) })
    })
    const splitScoringState = await t.query(internal.learnV2Teaching.getTreatmentMasterySubmissionScoringState, {
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      submissionId,
    })
    expect(splitScoringState).toEqual({ kind: 'unavailable' })
  })

  test('P1 #7: split-stamped deliveryGrantId, submissionId, canvasColdCheckId, and basisAttemptId fail closed on both treatment and legacy assessment delivery/state', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)

    // 1. Treatment opportunity with split-stamped deliveryGrantId (epoch B grant on epoch A opportunity) fails closed.
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 'p1-7-a' })
    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'p1-7-grant-delivery-0001',
      flow: 'today',
    })
    if (grant.status !== 'ok' || grant.delivery.status !== 'granted') throw new Error('Expected granted')
    const grantId = grant.delivery.deliveryGrantId
    await t.run(async ctx => await ctx.db.patch(grantId, { teachingExecutionRef: refFor(treatmentEpochB) }))

    expect(await owner.query(api.learnV2Teaching.getAssessment, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      flow: 'today',
    })).toEqual({ status: 'unavailable' })
    expect(await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      flow: 'today',
    })).toEqual({ status: 'unavailable' })

    // 2. Legacy opportunity with D-stamped deliveryGrantId fails closed on legacy getAssessment & getAssessmentState.
    const { owner: legOwner, ids: legIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const legSurface = await seedSlice5MeasurementSurface(t, BASELINE_LEARNER.tokenIdentifier, legIds, { suffix: 'p1-7-leg' })
    const legGrant = await legOwner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: legSurface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'p1-7-leg-grant-delivery-01',
    })
    if (legGrant.status !== 'granted') throw new Error('Expected legacy granted')
    await t.run(async ctx => await ctx.db.patch(legGrant.deliveryGrantId, { teachingExecutionRef: refFor(treatmentEpochA) }))

    const legDelivery = await legOwner.query(api.learnV2Assessments.getAssessment, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: legSurface.opportunityId,
    })
    expect(legDelivery).toMatchObject({ status: 'unavailable', reasonCodes: ['pins_mismatch'] })
    const legState = await legOwner.query(api.learnV2Assessments.getAssessmentState, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: legSurface.opportunityId,
    })
    expect(legState).toMatchObject({ status: 'unavailable', reasonCodes: ['pins_mismatch'] })

    // 3. Split-stamped retained_transfer basisAttemptId fails closed on legacy getAssessment.
    await t.run(async (ctx) => {
      const opp = (await ctx.db.get(legSurface.opportunityId))!
      const caseId = opp.assessmentPins.kind === 'measurement' ? opp.assessmentPins.itemPins.caseId : opp.assessmentPins.caseId
      const exposures = await ctx.db.query('learnAssessmentExposures').collect()
      for (const exp of exposures) {
        if (exp.userId === BASELINE_LEARNER.tokenIdentifier && (exp._id === legGrant.deliveryGrantId || exp.caseId === caseId)) {
          await ctx.db.delete(exp._id)
        }
      }
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 86_400_000,
        evidenceStatus: 'available',
        learningVoidId: legIds.voidId,
        blueprintRevisionId: legIds.blueprintRevisionId,
        objectiveId: legIds.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: opp.assessmentContractDigest,
        depth: 'working',
        subject: { kind: 'case', caseId },
        subjectRevision: 1,
        subjectDigest: `sha256:${'5'.repeat(64)}`,
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'fixture',
        validatorVersion: 'test.verifier.v1',
        validatorModel: null,
        promptVersion: 'fixture.v1',
        harnessArtifactDigest: `sha256:${'6'.repeat(64)}`,
        comparedCatalogRevision: 1,
        corpusDigest: `sha256:${'7'.repeat(64)}`,
        coverageWatermark: 'learn-v2.watermark.v1',
      })
      await ctx.db.patch(caseId, { identityValidationId: validationId })
      const dBasisId = await ctx.db.insert('masteryAttempts', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        blueprintRevisionId: legIds.blueprintRevisionId,
        objectiveId: legIds.objectiveId,
        studySessionId: legIds.studySessionId,
        sessionContentId: legIds.sessionContentId,
        studyPlanRevisionId: legIds.studyPlanRevisionId,
        kind: 'independent_application',
        attemptedAt: BASE_NOW - 10 * 86_400_000,
        attemptLocalDate: '2026-11-27',
        attemptTimezone: 'UTC',
        idempotencyKey: 'p1-7-d-basis',
        requestFingerprint: `sha256:${'5'.repeat(64)}`,
        serverScorePercent: 95,
        response: 'Basis',
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: 'learn-v2.assessment.v1',
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
        masteryTransitionVersion: 'learn-v2.mastery-transition.v1',
        masteryRecordRevision: 1,
        result: 'independent',
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        catalogRevision: 1,
        createdAt: BASE_NOW - 86_400_000,
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'learn-v2.history-basis.v1',
        historyCoverageWatermark: 'learn-v2.watermark.v1',
        instrumentationEpoch: 'learn-v2.instrumentation.v1',
        measurementCapability: { enabled: true },
      })
      await ctx.db.patch(legSurface.opportunityId, {
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId: dBasisId,
          clock: {
            protocolVersion: 'learn-v2.delayed-check.v1',
            schedulingPolicyVersion: 'learn-v2.delayed-check.v1',
            anchorKind: 'first_independent_pass',
            anchorEventId: String(dBasisId),
            anchorAt: BASE_NOW - 10 * 86_400_000,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: '2026-12-07',
            dueAt: BASE_NOW,
            openAt: BASE_NOW - 60_000,
            closeAt: BASE_NOW + 60 * 60_000,
          },
        },
        deliveryGrantId: undefined,
        phase: 'ready',
      })
    })
    const basisDelivery = await legOwner.query(api.learnV2Assessments.getAssessment, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: legSurface.opportunityId,
    })
    expect(basisDelivery).toMatchObject({ status: 'unavailable', reasonCodes: ['pins_mismatch'] })
  })

  test('P2 #8: enforces job-to-target bindings on calibration/mastery input queries, calibration status on reserve, and cohort checks on calibration attempts & reflowed plan roots', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA, voidStatus: 'calibration', withExtraCalibrationObjectives: true })
    const otherObjectiveId = ids.extraObjectives[0]!
    const voidRow = (await t.run(ctx => ctx.db.get(ids.voidId)))!

    // 1. Calibration reserve rejects non-calibration (draft) blueprint status.
    await t.run(async ctx => await ctx.db.patch(ids.blueprintRevisionId, { status: 'draft' }))
    await expect(t.mutation(internal.learnV2Teaching.transitionTreatmentCalibrationScoring, {
      action: 'reserve',
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      expectedBlueprintRecordRevision: 3,
      expectedVoidRevision: voidRow.revision,
      response: 'Velocity is displacement over time.',
      confidence: 3,
      idempotencyKey: 'p2-8-draft-calibration-01',
    })).rejects.toThrow(/Blueprint is not in calibration/)
    await t.run(async ctx => await ctx.db.patch(ids.blueprintRevisionId, { status: 'accepted' }))

    // 2. getTreatmentCalibrationScoringInput rejects mismatched objectiveId for a running calibration job.
    const reserved = await t.mutation(internal.learnV2Teaching.transitionTreatmentCalibrationScoring, {
      action: 'reserve',
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: ids.objectiveId,
      expectedBlueprintRecordRevision: 3,
      expectedVoidRevision: voidRow.revision,
      response: 'Velocity is displacement over time.',
      confidence: 3,
      idempotencyKey: 'p2-8-cal-binding-0001',
    })
    if (reserved.kind !== 'acquired') throw new Error('Expected acquired calibration job')
    const dispatched = await t.mutation(internal.learnV2Teaching.transitionTreatmentCalibrationScoring, {
      action: 'mark_dispatched',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      expectedRevision: reserved.revision,
    })
    expect(dispatched.kind).toBe('ok')
    const wrongCalObj = await t.query(internal.learnV2Teaching.getTreatmentCalibrationScoringInput, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      blueprintRevisionId: ids.blueprintRevisionId,
      objectiveId: otherObjectiveId,
      response: 'Velocity is displacement over time.',
    })
    expect(wrongCalObj).toEqual({ kind: 'unavailable' })

    // 3. getTreatmentMasteryScoringInput rejects mismatched idempotencyKey for a leased mastery scoring job.
    const { ids: activeIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const begin = await t.mutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, {
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      studySessionId: activeIds.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Constant acceleration implies linear velocity.',
      confidence: 4,
      idempotencyKey: 'p2-8-mastery-key-1',
    })
    if (begin.kind !== 'acquired') throw new Error('Expected acquired mastery scoring job')
    const wrongMasteryKey = await t.query(internal.learnV2Teaching.getTreatmentMasteryScoringInput, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: begin.jobId,
      leaseToken: begin.leaseToken,
      studySessionId: activeIds.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Constant acceleration implies linear velocity.',
      confidence: 4,
      idempotencyKey: 'p2-8-mastery-key-WRONG',
    })
    expect(wrongMasteryKey).toEqual({ kind: 'unavailable' })
  })

  test('P2 #9: split-stamped rows never trigger legacy Today refusal/interruption side effects and applyTodayDeliveryInterruption ignores D-stamped rows', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, {})
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { suffix: 'p2-9-split' })

    // Make the opportunity look like an open legacy Today admission, but stamp its parent studySession with treatmentEpochA (split-stamped!).
    await t.run(async (ctx) => {
      await ctx.db.patch(surface.opportunityId, { todayAdmission: 'open', phase: 'test_open' })
      await ctx.db.patch(ids.studySessionId, { teachingExecutionRef: refFor(treatmentEpochA) })
    })

    // Legacy acceptMasterySubmission & terminalizeResponse must throw LearnAccessError without touching todaySystemRefusal or enqueuing today_authority work.
    await expect(owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'p2-9-accept-response-0001',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Split-stamped Today attempt.' },
        },
      },
    })).rejects.toThrow(/Learn access denied/)

    await expect(owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      target: { assessmentOpportunityId: surface.opportunityId },
      expectedRevision: 1,
      idempotencyKey: 'p2-9-terminalize-resp-01',
      reason: 'cancelled',
    })).rejects.toThrow(/Learn access denied/)

    const oppAfter = await t.run(ctx => ctx.db.get(surface.opportunityId))
    expect(oppAfter?.todaySystemRefusal).toBeUndefined()
    const dueWorkRows = await t.run(async ctx => (await ctx.db.query('learnMeasurementDueWork').collect())
      .filter(row => row.assessmentOpportunityId === surface.opportunityId && row.kind === 'today_authority'))
    expect(dueWorkRows).toEqual([])

    // applyTodayDeliveryInterruption must neither patch a D-stamped opportunity nor delete a D-stamped due-work row.
    const { dOppId, dWorkId } = await t.run(async (ctx) => {
      await ctx.db.patch(surface.opportunityId, { teachingExecutionRef: refFor(treatmentEpochA) })
      const wId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        key: 'p2-9-today-interrupt',
        kind: 'today_authority',
        state: 'maintenance',
        todayDeliveryInterrupted: true,
        assessmentOpportunityId: surface.opportunityId,
        dueAt: BASE_NOW,
        nextAttemptAt: BASE_NOW,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
        generation: 0,
        attempts: 0,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const work = (await ctx.db.get(wId))!
      await applyTodayDeliveryInterruption(ctx, work)
      return { dOppId: surface.opportunityId, dWorkId: wId }
    })
    expect((await t.run(ctx => ctx.db.get(dOppId)))?.todayDeliveryInterruptedAt).toBeUndefined()
    expect(await t.run(ctx => ctx.db.get(dWorkId))).not.toBeNull()
  })

  test('P2 #10: plan pin helpers enforce teachingExecutionRef parity, recoverTreatmentDueWork checks parent refs, and startStudySession fails closed without mutating session on split-stamped opportunity', async () => {
    enableEpochs([treatmentEpochA, treatmentEpochB], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })

    // 1. Plan pin helpers refuse split-stamped pins & due-work rows.
    const { splitPinId, splitWorkId } = await t.run(async (ctx) => {
      const pinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: ids.studySessionId,
        fixed: false,
        releaseDeadline: BASE_NOW - 1_000,
        teachingExecutionRef: refFor(treatmentEpochB),
      })
      await ctx.db.patch(ids.studySessionId, { workPlanPinId: pinId })
      const workId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        key: `plan-pin-release:${pinId}`,
        kind: 'plan_pin_release',
        state: 'maintenance',
        workPlanPinId: pinId,
        duringRollback: true,
        dueAt: BASE_NOW - 1_000,
        nextAttemptAt: BASE_NOW - 1_000,
        createdAt: BASE_NOW - 2_000,
        updatedAt: BASE_NOW - 2_000,
        generation: 0,
        attempts: 0,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const session = (await ctx.db.get(ids.studySessionId))!
      const plan = (await ctx.db.get(ids.studyPlanRevisionId))!
      const work = (await ctx.db.get(workId))!

      expect(await readLearnSessionPlanPin(ctx, session, plan)).toBeNull()
      expect(await readLearnPlanPinReleaseTarget(ctx, work)).toBeNull()
      await releaseLearnPlanPin(ctx, pinId, LEARNER.tokenIdentifier, { studySessionId: ids.studySessionId, teachingExecutionRef: session.teachingExecutionRef })
      expect((await ctx.db.get(pinId))?.releasedAt).toBeUndefined()
      await ctx.db.patch(ids.studySessionId, { workPlanPinId: undefined })
      return { splitPinId: pinId, splitWorkId: workId }
    })
    const rec = await t.mutation(internal.learnV2Teaching.recoverTreatmentDueWork, {
      userId: LEARNER.tokenIdentifier,
      workId: splitWorkId,
    })
    expect(rec).toEqual({ status: 'skipped' })
    expect((await t.run(ctx => ctx.db.get(splitPinId)))?.releasedAt).toBeUndefined()

    // 2. startStudySession on a planned D-stamped session with a split-stamped existing opportunity returns unavailable WITHOUT mutating session!
    const { ids: plannedIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const plannedSurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, plannedIds, { ref: refFor(treatmentEpochB), suffix: 'p2-10-sp' })
    await t.run(async (ctx) => {
      await ctx.db.patch(plannedIds.studySessionId, {
        status: 'ready',
        revision: 2,
        startedSessionContentId: undefined,
        startedSessionContentRevision: undefined,
        assessmentOpportunityId: undefined,
        assessmentPurpose: undefined,
      })
    })
    expect(plannedSurface.opportunityId).toBeDefined()
    const startRes = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: plannedIds.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 11,
      idempotencyKey: 'p2-10-start-session-0001',
    })
    expect(startRes).toEqual({ status: 'unavailable' })
    const plannedAfter = await t.run(ctx => ctx.db.get(plannedIds.studySessionId))
    expect(plannedAfter?.status).toBe('ready')
    expect(plannedAfter?.revision).toBe(2)
  })
})

describe('D1 Slice 5: Stage A Round 2 deep-review regressions (P1 #1–#3, P2 #4–#6, P3 #7)', () => {
  test('R2 P1 #1: commit returning unavailable preserves validated receipt lease so subsequent retry commits cleanly (plus fail defense-in-depth)', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    stubScorerFetch(true, true)
    const t = convexTest(schema, modules)

    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 'r2-p1-1' })
    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'r2-p1-1-grant-delivery-01',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')
    const opp = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    const sub = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'r2-p1-1-accept-sub-01',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId },
          expectedRevision: opp.revision,
          payload: { kind: 'text', text: 'Sealed submission verifying commit-unavailable recovery.' },
          confidence: 4,
        },
      },
    })
    if (sub.status !== 'ok' || sub.receipt.kind !== 'accepted') throw new Error('Expected accepted submission')
    const submissionId = sub.receipt.submissionId

    // Intercept scoring capability so begin/getInput/register/record_receipt see scoring=true,
    // and flip scoring=false right before commit runs (once a validated execution exists).
    const baseCaps = { ...registryControl.measurementCaps }
    let scoringReadsAfterDispatch = 0
    let dispatched = false
    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      dispatched = true
      return await origFetch(input, init)
    }))
    Object.defineProperty(registryControl.measurementCaps, 'scoring', {
      configurable: true,
      get() {
        if (dispatched) {
          scoringReadsAfterDispatch += 1
          // record_receipt checks LEARN_MEASUREMENT_CAPABILITIES.scoring once (plus internal saveLearnModelScoringResult),
          // then commit checks LEARN_MEASUREMENT_CAPABILITIES.scoring before reading DB.
          if (scoringReadsAfterDispatch >= 2) return false
        }
        return baseCaps.scoring
      },
      set(val: boolean) {
        baseCaps.scoring = val
      },
    })

    const firstAttempt = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'r2-p1-1-score-0001',
    })
    expect(firstAttempt).toEqual({ status: 'unavailable' })

    // Restore plain scoring property.
    Object.defineProperty(registryControl.measurementCaps, 'scoring', {
      configurable: true,
      writable: true,
      enumerable: true,
      value: true,
    })

    // Confirm validated execution exists and job stayed running with its leaseToken intact (NOT blocked!).
    const midState = await t.run(async (ctx) => {
      const o = (await ctx.db.get(surface.opportunityId))!
      const job = o.scoringJobId ? await ctx.db.get(o.scoringJobId) : null
      const execs = await ctx.db.query('learnScoringExecutions')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', LEARNER.tokenIdentifier).eq('submissionId', submissionId))
        .collect()
      return { opportunity: o, job, execs }
    })
    expect(midState.execs.some(e => e.outcome === 'validated' && !e.authoritativeAttemptId)).toBe(true)
    expect(midState.job?.status).toBe('running')
    expect(midState.job?.leaseToken).toBeTruthy()
    expect(midState.opportunity.phase).not.toBe('reconciliation_required')

    // Defense-in-depth: direct transitionTreatmentSealedMasteryScoring(action: 'fail') refuses to clear leaseToken when a validated receipt exists.
    await t.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
      action: 'fail',
      tokenIdentifier: LEARNER.tokenIdentifier,
      submissionId,
      leaseToken: midState.job!.leaseToken!,
    })
    const afterDirectFail = await t.run(async (ctx) => {
      const o = (await ctx.db.get(surface.opportunityId))!
      const job = o.scoringJobId ? await ctx.db.get(o.scoringJobId) : null
      return { opportunity: o, job }
    })
    expect(afterDirectFail.job?.status).toBe('running')
    expect(afterDirectFail.job?.leaseToken).toBe(midState.job!.leaseToken)
    expect(afterDirectFail.opportunity.phase).not.toBe('reconciliation_required')

    // Retry now commits cleanly without throwing "Learn verified receipt required"!
    const retry = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'r2-p1-1-score-retry-0001',
    })
    expect(retry.status).toBe('ok')
    if (retry.status === 'ok') {
      expect(retry.scoring.status).toBe('scored')
    }
    const finalOpp = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    expect(finalOpp.authoritativeAttemptId).toBeDefined()
  })

  test('R2 P1 #2: recoverTreatmentMasteryScoringJob preserves validated sealed receipts, validates adaptiveThread/Activity refs before mutation, and preserves terminal opportunity phases', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const refA = refFor(treatmentEpochA)

    // 1. Sealed scoring job with an uncommitted validated execution receipt must be skipped (lease intact).
    const sealedSurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refA, suffix: 'r2-p1-2-sealed' })
    const sealedGrant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: sealedSurface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'r2-p1-2-grant-delivery-01',
      flow: 'today',
    })
    expect(sealedGrant.status).toBe('ok')
    const oppBeforeSub = (await t.run(ctx => ctx.db.get(sealedSurface.opportunityId)))!
    const sealedSub = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'r2-p1-2-accept-sub-01',
        response: {
          target: { assessmentOpportunityId: sealedSurface.opportunityId },
          expectedRevision: oppBeforeSub.revision,
          payload: { kind: 'text', text: 'Sealed response.' },
          confidence: 4,
        },
      },
    })
    if (sealedSub.status !== 'ok' || sealedSub.receipt.kind !== 'accepted') throw new Error('Expected accepted submission')
    const sealedSubmissionId = sealedSub.receipt.submissionId
    const { receiptJobId } = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(sealedSurface.opportunityId))!
      const resp = (await ctx.db.get(sealedSubmissionId))!
      const jobId = opp.scoringJobId!
      await ctx.db.patch(jobId, {
        status: 'running',
        attempts: 1,
        leaseToken: 'keep-me-for-commit',
        leaseExpiresAt: BASE_NOW - 10_000,
      })
      await ctx.db.insert('learnScoringExecutions', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 30_000,
        evidenceStatus: 'available',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: opp.assessmentContractVersion,
        assessmentContractDigest: opp.assessmentContractDigest,
        depth: 'working',
        assessmentOpportunityId: sealedSurface.opportunityId,
        submissionId: resp._id,
        jobId,
        dispatchOrdinal: 1,
        dispatchedAt: BASE_NOW - 30_000,
        leaseIdentityHash: await privacyDigest('keep-me-for-commit'),
        responseDigest: resp.payloadDigest,
        assessmentPins: opp.assessmentPins,
        scoringBinding: opp.scoringBinding,
        frozenConfiguration: { digest: `sha256:${'f'.repeat(64)}`, snapshot: '{}' },
        requestDigest: `sha256:${'e'.repeat(64)}`,
        requestBytes: 128,
        transportSettingsDigest: `sha256:${'d'.repeat(64)}`,
        observedIdentity: { status: 'deterministic', engineVersion: 'learn-v2.deterministic-scorer.v1' },
        outcome: 'validated',
        usage: null,
        integrityResult: 'valid',
        teachingExecutionRef: refA,
      })
      return { receiptJobId: jobId }
    })
    const receiptRecovery = await t.mutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: receiptJobId,
    })
    expect(receiptRecovery).toEqual({ status: 'skipped' })
    const receiptJobAfter = (await t.run(ctx => ctx.db.get(receiptJobId)))!
    expect(receiptJobAfter.status).toBe('running')
    expect(receiptJobAfter.leaseToken).toBe('keep-me-for-commit')

    // 2. Unchecked legacy adaptiveThreadId / adaptiveActivityId must NOT be mutated by recover, begin, or transition(fail/ambiguous).
    const { badAdaptiveJobId, legacyThreadId, legacyActivityId } = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert('learningThreads', {
        userId: LEARNER.tokenIdentifier,
        originalNeed: 'Adaptive scoring test',
        intent: 'master',
        availableTime: '15',
        authorityKind: 'v2_mission',
        learningVoidId: ids.voidId,
        sourceScope: { kind: 'folder', sourceId: String(ids.folderId) },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const actId = await ctx.db.insert('learningThreadActivities', {
        userId: LEARNER.tokenIdentifier,
        threadId,
        activityId: 'r2-p1-2-legacy-act',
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
        intent: 'master',
        objectiveId: ids.objectiveId,
        purpose: 'Adaptive scoring check.',
        reasonCode: 'assessment_check',
        primitivePlan: [],
        requiredAction: { kind: 'submit_response', label: 'Submit' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
        fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Try later.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
        accessibilityMetadata: { heading: 'Practice', instructions: 'Answer.', focusTargetTestId: 'adaptive-scored', liveRegionMode: 'polite' },
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        sessionContentId: ids.sessionContentId,
        evidenceReferences: [],
        generationInputs: { sessionContentRevision: 11, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 1, routerVersion: 'v1', availableTime: '15', sourceState: 'ready', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: 3 },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: `sha256:${'a'.repeat(64)}`,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(threadId, { currentActivityId: actId })
      const runningId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        studySessionId: ids.studySessionId,
        adaptiveThreadId: threadId,
        adaptiveActivityId: actId,
        type: 'mastery_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'r2-p1-2-bad-adaptive-run',
        requestFingerprint: `sha256:${'2'.repeat(64)}`,
        attempts: 1,
        leaseToken: 'bad-adaptive-lease',
        leaseExpiresAt: BASE_NOW - 10_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      return { badAdaptiveJobId: runningId, legacyThreadId: threadId, legacyActivityId: actId }
    })
    expect(await t.mutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: badAdaptiveJobId,
    })).toEqual({ status: 'skipped' })
    expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentMasteryScoringJob, {
      action: 'fail',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: badAdaptiveJobId,
      leaseToken: 'bad-adaptive-lease',
      outcome: 'ambiguous',
    })).toEqual({ kind: 'unavailable' })

    // Create a genuine mastery_scoring job via beginTreatmentMasteryScoring, then attach unchecked legacy adaptive refs and set blocked/expired-running!
    setMeasurementCaps({ delivery: false, responses: false, enrollment: false, scoring: false, dueWork: false, todayAdmission: false })
    const { ids: adaptiveIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const requestPayload = {
      studySessionId: adaptiveIds.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Adaptive check response.',
      confidence: 4,
      idempotencyKey: 'r2-p1-2-bad-adaptive-blk',
    }
    const createdJob = await t.mutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, {
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      ...requestPayload,
    })
    if (createdJob.kind !== 'acquired') throw new Error('Expected acquired job')
    await t.run(ctx => ctx.db.patch(createdJob.jobId, {
      status: 'blocked',
      adaptiveThreadId: legacyThreadId,
      adaptiveActivityId: legacyActivityId,
    }))
    expect(await t.mutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, {
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      ...requestPayload,
    })).toEqual({ kind: 'unavailable' })

    // Also verify expired running job on beginTreatmentMasteryScoring rejects unchecked adaptive refs before blockAmbiguousMasteryJob!
    await t.run(ctx => ctx.db.patch(createdJob.jobId, {
      status: 'running',
      leaseExpiresAt: BASE_NOW - 10_000,
    }))
    expect(await t.mutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, {
      contract: CONTRACT,
      tokenIdentifier: LEARNER.tokenIdentifier,
      ...requestPayload,
    })).toEqual({ kind: 'unavailable' })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })

    const actAfter = (await t.run(ctx => ctx.db.get(legacyActivityId)))!
    expect(actAfter.status).toBe('eligible')
    const eventsAfter = await t.run(async ctx => (await ctx.db.query('learnActivityEvents').collect())
      .filter(e => e.activityId === legacyActivityId))
    expect(eventsAfter).toEqual([])

    // 3. Terminal opportunity phases ('cancelled' / 'abandoned') must NOT be reopened by recovery.
    const termSurface1 = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refA, suffix: 'r2-p1-2-term1' })
    const termSurface2 = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refA, suffix: 'r2-p1-2-term2' })
    const { cancelledJobId, abandonedJobId } = await t.run(async (ctx) => {
      await ctx.db.patch(termSurface1.opportunityId, { phase: 'cancelled' })
      await ctx.db.patch(termSurface2.opportunityId, { phase: 'abandoned' })
      const j1 = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        studySessionId: ids.studySessionId,
        assessmentOpportunityId: termSurface1.opportunityId,
        type: 'sealed_response_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'r2-p1-2-term-run',
        attempts: 1,
        leaseToken: 'term-run-lease',
        leaseExpiresAt: BASE_NOW - 10_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      const j2 = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        studySessionId: ids.studySessionId,
        assessmentOpportunityId: termSurface2.opportunityId,
        type: 'sealed_response_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'r2-p1-2-term-leased',
        attempts: 0,
        leaseToken: 'term-leased-lease',
        leaseExpiresAt: BASE_NOW - 10_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      return { cancelledJobId: j1, abandonedJobId: j2 }
    })
    expect(await t.mutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: cancelledJobId,
    })).toEqual({ status: 'blocked' })
    expect(await t.mutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: abandonedJobId,
    })).toEqual({ status: 'recovered' })
    expect((await t.run(ctx => ctx.db.get(termSurface1.opportunityId)))?.phase).toBe('cancelled')
    expect((await t.run(ctx => ctx.db.get(termSurface2.opportunityId)))?.phase).toBe('abandoned')
  })

  test('R2 P1 #3: legacy delivery/grant paths never write pilot/Today interruptions on split-stamped chains and reject Today delivery with D-stamped session or content', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const refA = refFor(treatmentEpochA)

    // 1. Split-stamped pilot opportunity in learnV2Assessments.grantAssessmentDelivery must NOT patch pilotDeliveryInterruptedAt.
    const { owner: pilotOwner, ids: pilotIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const pilotSurface = await seedSlice5MeasurementSurface(t, BASELINE_LEARNER.tokenIdentifier, pilotIds, { suffix: 'r2-p1-3-pilot' })
    await t.run(async (ctx) => {
      await ctx.db.patch(pilotIds.folderId, { pilotSpaceId: pilotIds.voidId })
      await ctx.db.patch(pilotIds.voidId, { pilotScoped: true })
      await ctx.db.patch(pilotSurface.opportunityId, {
        pilotScoped: true,
        pilotDeliveryWitness: { effectiveAt: BASE_NOW - 1_000, openAt: BASE_NOW - 60_000, closeAt: BASE_NOW + 60_000, surface: 'today' },
      })
      await ctx.db.patch(pilotIds.studySessionId, { teachingExecutionRef: refA })
    })
    await expect(pilotOwner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: pilotSurface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 'r2-p1-3-pilot-grant-001',
    })).rejects.toThrow(/Learn access denied/)
    const pilotOppAfter = (await t.run(ctx => ctx.db.get(pilotSurface.opportunityId)))!
    expect(pilotOppAfter.pilotDeliveryInterruptedAt).toBeUndefined()

    // 2. Split-stamped Today-admitted opportunity (unstamped opportunity, D-stamped studySession / sessionContent):
    //    - grantAssessmentDelivery, getAssessmentDelivery, getAssessmentStateDelivery fail closed with ZERO Today interruptions
    //    - readTodayAdmission (checkBinding) rejects D-stamped session and D-stamped content.
    const { owner: todayOwner, ids: todayIds } = await seedMasteryGraph(t, LEARNER, {})
    const todaySurface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, todayIds, { suffix: 'r2-p1-3-today' })
    const { todayOppId } = await t.run(async (ctx) => {
      const opp = (await ctx.db.get(todaySurface.opportunityId))!
      const clock = {
        protocolVersion: 'learn-v2.measurement-protocol.v1',
        schedulingPolicyVersion: 'learn-v2.scheduling.v1',
        anchorKind: 'first_independent_pass',
        anchorEventId: 'anchor-r2-p1-3',
        anchorAt: BASE_NOW - 7 * 86_400_000,
        horizonDays: 7 as const,
        timezone: 'America/Toronto',
        dueLocalDate: '2026-10-01',
        dueAt: BASE_NOW - 1_000,
        openAt: BASE_NOW - 60_000,
        closeAt: BASE_NOW + 3_600_000,
      }
      const famId = await ctx.db.insert('learnMeasurementFamilies', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 86_400_000,
        learningVoidId: todayIds.voidId,
        blueprintRevisionId: todayIds.blueprintRevisionId,
        objectiveId: todayIds.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: opp.assessmentContractVersion,
        assessmentContractDigest: opp.assessmentContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyKey: 'fam-r2-p1-3',
        revision: 1,
        recordRevision: 1,
        equivalenceVersion: 'v1',
        equivalenceDescriptor: {
          operation: 'apply',
          contentCoverage: 'full',
          transferDemand: 'near',
          responseModality: 'text',
          scoreScale: 'percent_0_100',
          criteriaDigest: `sha256:${'a'.repeat(64)}`,
          thresholdVersion: 'v1',
          rationale: 'equivalent',
          difficultyPrior: 'medium',
        },
        coreFormCount: 2,
        totalFormCount: 2,
        validationId: await ctx.db.insert('learnMeasurementValidations', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: BASE_NOW - 86_400_000,
          evidenceStatus: 'available',
          learningVoidId: todayIds.voidId,
          blueprintRevisionId: todayIds.blueprintRevisionId,
          objectiveId: todayIds.objectiveId,
          blueprintRecordRevision: 3,
          assessmentContractVersion: opp.assessmentContractVersion,
          assessmentContractDigest: opp.assessmentContractDigest,
          depth: 'working',
          subject: { kind: 'case', caseId: todaySurface.caseId },
          subjectRevision: 1,
          subjectDigest: `sha256:${'b'.repeat(64)}`,
          check: 'publication',
          decision: 'pass',
          reasonCode: 'ok',
          validatorVersion: 'v1',
          validatorModel: null,
          promptVersion: 'v1',
          harnessArtifactDigest: `sha256:${'c'.repeat(64)}`,
          comparedCatalogRevision: 1,
          corpusDigest: `sha256:${'d'.repeat(64)}`,
          coverageWatermark: 'w1',
        }),
        validationArtifactDigest: `sha256:${'e'.repeat(64)}`,
        status: 'empirically_supported',
        reasonCode: 'ok',
      })
      const genJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: todayIds.voidId,
        type: 'measurement_item_generation',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'r2-p1-3-gen-job',
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 86_400_000,
        learningVoidId: todayIds.voidId,
        blueprintRevisionId: todayIds.blueprintRevisionId,
        objectiveId: todayIds.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: opp.assessmentContractVersion,
        assessmentContractDigest: opp.assessmentContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        familyId: famId,
        familyRevision: 1,
        itemKey: 'item-r2-p1-3',
        revision: 1,
        caseId: todaySurface.caseId,
        formLabel: 'A',
        reserve: false,
        prompt: 'Solve the transfer problem.',
        promptDigest: `sha256:${'1'.repeat(64)}`,
        responseSpec: { kind: 'bounded_rubric', version: 'v1', maxCodeUnits: 12000 },
        scoringSpecId: await ctx.db.insert('learnMeasurementScoringSpecs', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: BASE_NOW - 86_400_000,
          learningVoidId: todayIds.voidId,
          blueprintRevisionId: todayIds.blueprintRevisionId,
          objectiveId: todayIds.objectiveId,
          blueprintRecordRevision: 3,
          assessmentContractVersion: opp.assessmentContractVersion,
          assessmentContractDigest: opp.assessmentContractDigest,
          depth: 'working',
          evidenceStatus: 'available',
          itemId: '0000000000000000000000000learnMeasurementItems' as Id<'learnMeasurementItems'>,
          revision: 1,
          digest: `sha256:${'2'.repeat(64)}`,
          scoringBinding: opp.scoringBinding,
          payload: { kind: 'bounded_rubric', keyInsufficientReason: 'rubric', criteria: [{ key: 'accuracy', description: 'accurate', weightPercent: 100 }] },
          referenceSolution: 'Reference solution.',
        }),
        scoringSpecRevision: 1,
        scoringSpecDigest: `sha256:${'2'.repeat(64)}`,
        generatorVersion: 'v1',
        generationJobId: genJobId,
        inputDigest: `sha256:${'3'.repeat(64)}`,
        catalogRevision: 1,
        supportManifestDigest: `sha256:${'4'.repeat(64)}`,
        publicationValidationId: (await ctx.db.query('learnMeasurementValidations').first())!._id,
        status: 'published',
      })
      const itemDoc = (await ctx.db.get(itemId))!
      const itemPins = {
        itemId,
        itemRevision: 1,
        promptDigest: itemDoc.promptDigest,
        caseId: todaySurface.caseId,
        familyId: famId,
        familyRevision: 1,
        formLabel: 'A',
        equivalenceVersion: 'v1',
        noveltyPolicyVersion: 'v1',
        scoringSpecId: itemDoc.scoringSpecId!,
        scoringSpecRevision: 1,
        scoringSpecDigest: itemDoc.scoringSpecDigest,
        supportManifestDigest: itemDoc.supportManifestDigest,
        publicationValidationId: itemDoc.publicationValidationId!,
      }
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 86_400_000,
        learningVoidId: todayIds.voidId,
        blueprintRevisionId: todayIds.blueprintRevisionId,
        objectiveId: todayIds.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: opp.assessmentContractVersion,
        assessmentContractDigest: opp.assessmentContractDigest,
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: 'assign-r2-p1-3',
        epoch: 'e1',
        baselineSha: '0'.repeat(40),
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: 'v1',
        instrumentationEpoch: 'v1',
        exclusionReasons: [],
        status: 'admitted',
        protocolStatus: 'frozen',
        responseKind: 'bounded_rubric',
        familyId: famId,
        familyRevision: 1,
        allocation: { kind: 'two_case', horizonDays: 7, cold: itemPins, delayed: itemPins },
        randomizationSeed: 'seed-1',
        allocationVersion: 'v1',
        sequenceIndex: 0,
        protocolVersion: 'learn-v2.measurement-protocol.v1',
        schedulingPolicyVersion: 'learn-v2.scheduling.v1',
        enrollmentAt: BASE_NOW - 86_400_000,
        enrollmentTimezone: 'America/Toronto',
        anchorKind: 'first_independent_pass',
        anchorEventId: 'anchor-r2-p1-3',
        anchorAt: BASE_NOW - 7 * 86_400_000,
        windowPolicyDigest: `sha256:${'5'.repeat(64)}`,
        scoringBinding: opp.scoringBinding,
      })
      await ctx.db.patch(todayIds.studySessionId, {
        status: 'ready',
        revision: 7,
        assessmentOpportunityId: todaySurface.opportunityId,
      })
      await ctx.db.patch(todayIds.sessionContentId, {
        assessmentOpportunityId: todaySurface.opportunityId,
      })
      await ctx.db.patch(todaySurface.opportunityId, {
        assignmentId,
        horizonDays: 7,
        purpose: { kind: 'measurement_delayed', assignmentId, horizonDays: 7, clock },
        assessmentPins: { kind: 'measurement', itemPins },
        todayAdmission: 'open',
        phase: 'ready',
        openAt: clock.openAt,
        closeAt: clock.closeAt,
      })
      const authorityId = await ctx.db.insert('learnMeasurementTodayAuthorities', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 10_000,
        learningVoidId: todayIds.voidId,
        opportunityId: todaySurface.opportunityId,
        revision: 1,
        dependencyKeys: [],
        studyPlanId: todayIds.studyPlanId,
        activePlanRevisionId: todayIds.studyPlanRevisionId,
        planDistance: 0,
      })
      await ctx.db.insert('learnMeasurementTodayLedgers', {
        userId: LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 10_000,
        revision: 1,
        entries: [{
          opportunityId: todaySurface.opportunityId,
          assignmentId,
          authorityId,
          authorityRevision: 1,
          revision: 1,
          learningVoidId: todayIds.voidId,
          objectiveId: todayIds.objectiveId,
          studySessionId: todayIds.studySessionId,
          sessionContentId: todayIds.sessionContentId,
          sessionRevision: 7,
          surface: 'today',
          bindingDigest: await privacyDigest({
            opportunityId: todaySurface.opportunityId,
            assignmentId,
            learningVoidId: todayIds.voidId,
            blueprintRevisionId: todayIds.blueprintRevisionId,
            objectiveId: todayIds.objectiveId,
            blueprintRecordRevision: 3,
            assessmentContractVersion: opp.assessmentContractVersion,
            assessmentContractDigest: opp.assessmentContractDigest,
            depth: 'working',
            delayedCheckId: opp.delayedCheckId,
            purpose: { kind: 'measurement_delayed', assignmentId, horizonDays: 7, clock },
            assessmentPins: { kind: 'measurement', itemPins },
            scoringBinding: opp.scoringBinding,
            contextPins: opp.contextPins,
            openAt: clock.openAt,
            closeAt: clock.closeAt,
            checkSequence: opp.checkSequence,
            originalSlot: opp.originalSlot,
          }),
          openAt: clock.openAt,
          closeAt: clock.closeAt,
          admittedAt: BASE_NOW - 10_000,
          minimumPlayableMs: 60_000,
          protocolDigest: `sha256:${'5'.repeat(64)}`,
          playableUntil: clock.closeAt,
          presentedAt: BASE_NOW - 5_000,
          presentationAfterRevision: 1,
        }],
      })
      // Stamp ONLY studySession with treatmentEpochA (split-stamped chain!).
      await ctx.db.patch(todayIds.studySessionId, { teachingExecutionRef: refA })
      return { todayOppId: todaySurface.opportunityId }
    })

    // All three Today endpoints fail closed without enqueuing Today interruptions!
    await expect(todayOwner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: todayOppId,
      expectedRevision: 1,
      idempotencyKey: 'r2-p1-3-today-grant-001',
    })).rejects.toThrow(/Assessment is unavailable/)
    await expect(todayOwner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: todayOppId,
      idempotencyKey: 'r2-p1-3-today-delivery-001',
    })).rejects.toThrow(/Assessment is unavailable/)
    await expect(todayOwner.mutation(api.learnV2Assessments.getAssessmentStateDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: todayOppId,
      idempotencyKey: 'r2-p1-3-today-state-001',
    })).rejects.toThrow(/Assessment is unavailable/)

    // Verify ZERO today_authority interruptions and ZERO todayWindowEvents were written.
    const todaySideEffects = await t.run(async (ctx) => {
      const work = (await ctx.db.query('learnMeasurementDueWork').collect())
        .filter(w => w.assessmentOpportunityId === todayOppId && w.kind === 'today_authority')
      const events = (await ctx.db.query('learnMeasurementTodayWindowEvents').collect())
        .filter(e => e.opportunityId === todayOppId)
      return { work, events }
    })
    expect(todaySideEffects.work).toEqual([])
    expect(todaySideEffects.events).toEqual([])

    // Verify checkBinding directly rejects D-stamped session AND D-stamped content!
    const sessionCheck = await t.run(async (ctx) => {
      const row = (await ctx.db.get(todayOppId))!
      return await readTodayAdmission(ctx, LEARNER.tokenIdentifier, row)
    })
    expect(sessionCheck.entry).toBeNull()

    await t.run(async (ctx) => {
      await ctx.db.patch(todayIds.studySessionId, { teachingExecutionRef: undefined })
      await ctx.db.patch(todayIds.sessionContentId, { teachingExecutionRef: refA })
    })
    const contentCheck = await t.run(async (ctx) => {
      const row = (await ctx.db.get(todayOppId))!
      return await readTodayAdmission(ctx, LEARNER.tokenIdentifier, row)
    })
    expect(contentCheck.entry).toBeNull()
  })

  test('R2 P2 #4: recoverExpiredMasteryScoringJobs isolates per-bucket budgets and sweeps both ends so unrecoverable rows never starve other buckets or treatment recovery', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const refA = refFor(treatmentEpochA)
    const retiredRef = refFor(treatmentEpochB) // Not approved -> recoverTreatmentMasteryScoringJob returns skipped

    // Seed 560 unrecoverable treatment jobs in bucket 0 (> 17*32 = 544 single-direction cap),
    // 1 expired legacy running job in bucket 1,
    // 560 expired legacy sealed_response_scoring/leased jobs in bucket 2 PLUS 1 newest + 1 oldest treatment job in bucket 2,
    // and 1 expired treatment calibration_scoring/leased job in bucket 4!
    const { legacyBucket1Id, treatNewestBucket2Id, treatOldestBucket2Id, treatCalBucket4Id } = await t.run(async (ctx) => {
      for (let i = 0; i < 560; i++) {
        await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: treatIds.voidId,
          type: 'mastery_scoring',
          status: 'leased',
          revision: 1,
          idempotencyKey: `r2-p2-4-b0-unrec-${i}`,
          leaseToken: `b0-${i}`,
          leaseExpiresAt: BASE_NOW - 10_000 - i,
          teachingExecutionRef: retiredRef,
          createdAt: BASE_NOW - 60_000,
          updatedAt: BASE_NOW - 60_000,
        })
      }
      const b1Id = await ctx.db.insert('learnJobs', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        blueprintRevisionId: legacyIds.blueprintRevisionId,
        studyPlanRevisionId: legacyIds.studyPlanRevisionId,
        studySessionId: legacyIds.studySessionId,
        type: 'mastery_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'r2-p2-4-b1-legacy-run',
        leaseToken: 'b1-run',
        leaseExpiresAt: BASE_NOW - 5_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      for (let i = 0; i < 560; i++) {
        await ctx.db.insert('learnJobs', {
          userId: BASELINE_LEARNER.tokenIdentifier,
          learningVoidId: legacyIds.voidId,
          type: 'sealed_response_scoring',
          status: 'leased',
          revision: 1,
          idempotencyKey: `r2-p2-4-b2-leg-${i}`,
          leaseToken: `b2-leg-${i}`,
          leaseExpiresAt: BASE_NOW - 50_000 - i,
          createdAt: BASE_NOW - 60_000,
          updatedAt: BASE_NOW - 60_000,
        })
      }
      const b2Newest = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        blueprintRevisionId: treatIds.blueprintRevisionId,
        studyPlanRevisionId: treatIds.studyPlanRevisionId,
        studySessionId: treatIds.studySessionId,
        type: 'sealed_response_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'r2-p2-4-b2-treat-newest',
        leaseToken: 'b2-treat-newest',
        leaseExpiresAt: BASE_NOW - 1_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      const b2Oldest = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        blueprintRevisionId: treatIds.blueprintRevisionId,
        studyPlanRevisionId: treatIds.studyPlanRevisionId,
        studySessionId: treatIds.studySessionId,
        type: 'sealed_response_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'r2-p2-4-b2-treat-oldest',
        leaseToken: 'b2-treat-oldest',
        leaseExpiresAt: BASE_NOW - 9_000_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      const b4Cal = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        blueprintRevisionId: treatIds.blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'r2-p2-4-b4-treat-cal',
        leaseToken: 'b4-cal',
        leaseExpiresAt: BASE_NOW - 5_000,
        teachingExecutionRef: refA,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
      })
      return {
        legacyBucket1Id: b1Id,
        treatNewestBucket2Id: b2Newest,
        treatOldestBucket2Id: b2Oldest,
        treatCalBucket4Id: b4Cal,
      }
    })

    await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    expect((await t.run(ctx => ctx.db.get(legacyBucket1Id)))?.status).toBe('blocked')
    expect((await t.run(ctx => ctx.db.get(treatNewestBucket2Id)))?.status).toBe('queued')
    expect((await t.run(ctx => ctx.db.get(treatOldestBucket2Id)))?.status).toBe('queued')
    expect((await t.run(ctx => ctx.db.get(treatCalBucket4Id)))?.status).toBe('queued')
  })

  test('R2 P2 #5: ownedPin symmetrically blocks D-stamped owners from releasing or deleting unstamped legacy plan pins even when callers omit teachingExecutionRef', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const t = convexTest(schema, modules)
    const { ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 'r2-p2-5' })

    await t.run(async (ctx) => {
      // Unstamped (legacy) plan work pin referenced by D-stamped studySession.
      const legacySessionPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: ids.studySessionId,
        fixed: false,
        releaseDeadline: BASE_NOW + 60_000,
      })
      await ctx.db.patch(ids.studySessionId, { workPlanPinId: legacySessionPinId })
      const session = (await ctx.db.get(ids.studySessionId))!
      // patchLearnSession calls releaseLearnPlanPin without teachingExecutionRef when transitioning to completed.
      await patchLearnSession(ctx, session, { status: 'completed' })
      expect((await ctx.db.get(legacySessionPinId))?.releasedAt).toBeUndefined()

      // Unstamped (legacy) pin referenced by D-stamped assessmentOpportunity.
      const legacyOppPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: ids.voidId,
        studyPlanId: ids.studyPlanId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        assessmentOpportunityId: surface.opportunityId,
        fixed: true,
        releaseDeadline: BASE_NOW + 60_000,
      })
      await releaseLearnPlanPin(ctx, legacyOppPinId, LEARNER.tokenIdentifier, { assessmentOpportunityId: surface.opportunityId })
      expect((await ctx.db.get(legacyOppPinId))?.releasedAt).toBeUndefined()
      await deleteLearnPlanPin(ctx, legacyOppPinId, LEARNER.tokenIdentifier, { assessmentOpportunityId: surface.opportunityId })
      expect(await ctx.db.get(legacyOppPinId)).not.toBeNull()
    })
  })

  test('R2 P2 #6: stale continueDelayedCheckSweep does not reclaim plan pins before checking lease, and pin-reclaim pages do not bleed into idlePasses', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    const t = convexTest(schema, modules)
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    const refA = refFor(treatmentEpochA)

    const { legacyStuckWorkId, treatStuckWorkId } = await t.run(async (ctx) => {
      await ctx.db.insert('learnMeasurementDueWorkCursors', {
        key: 'delayed_checks',
        through: null,
        leaseId: 'current-active-lease',
        leaseExpiresAt: BASE_NOW + 60_000,
        updatedAt: BASE_NOW,
      })
      const lWork = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        key: 'r2-p2-6-stale-leg-pin',
        kind: 'plan_pin_release',
        state: 'maintenance',
        inFlight: true,
        dueAt: BASE_NOW - 5_000,
        nextAttemptAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
        generation: 1,
        attempts: 1,
      })
      const tWork = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        key: 'r2-p2-6-treat-pin',
        kind: 'plan_pin_release',
        state: 'maintenance',
        inFlight: true,
        dueAt: BASE_NOW - 5_000,
        nextAttemptAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW - 60_000,
        updatedAt: BASE_NOW - 60_000,
        generation: 1,
        attempts: 1,
        teachingExecutionRef: refA,
      })
      return { legacyStuckWorkId: lWork, treatStuckWorkId: tWork }
    })

    const continueDelayedCheckSweep = makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:continueDelayedCheckSweep')
    // 1. Stale leaseId with pinReclaimStart=true must return 'stale' without mutating or scheduling anything.
    const staleRes = await t.mutation(continueDelayedCheckSweep, {
      leaseId: 'superseded-stale-lease',
      target: BASE_NOW,
      authorityOnly: true,
      pinReclaimStart: true,
    })
    expect(staleRes).toEqual({ status: 'stale', visited: 0, scheduledLearners: 0, continued: false })
    const legWorkAfterStale = (await t.run(ctx => ctx.db.get(legacyStuckWorkId)))!
    expect(legWorkAfterStale.generation).toBe(1)
    expect(legWorkAfterStale.scheduledFunctionId).toBeUndefined()
    const scheduledAfterStale = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(scheduledAfterStale).toEqual([])

    // 2. Live pin-reclaim page with reclaimed=0 (only treatment pin present) preserves idlePasses=7 without incrementing to 8.
    await t.run(ctx => ctx.db.delete(legacyStuckWorkId))
    const liveRes = await t.mutation(continueDelayedCheckSweep, {
      leaseId: 'current-active-lease',
      target: BASE_NOW,
      idlePasses: 7,
      authorityOnly: true,
      pinReclaimStart: true,
    })
    expect(liveRes).toEqual({ status: 'busy', visited: 0, scheduledLearners: 0, continued: true })
    const scheduledAfterLive = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    const continuation = scheduledAfterLive.find(fn => fn.name.includes('continueDelayedCheckSweep'))
    expect(continuation).toBeDefined()
    expect((continuation!.args[0] as { idlePasses?: number }).idlePasses).toBe(7)
    expect(await t.run(ctx => ctx.db.get(treatStuckWorkId))).not.toBeNull()
  })

  test('R2 P3 #7: rollbackOnly sweepDelayedCheckEligibility skips due D-stamped today_retry rows and promotes legacy today_retry rows behind them', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: false, responses: false, enrollment: false, scoring: false, dueWork: false, reports: true, todayAdmission: false })
    const t = convexTest(schema, modules)
    const { ids: legacyIds } = await seedMasteryGraph(t, BASELINE_LEARNER, {})
    const { ids: treatIds } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })

    const { dRetryId, legacyRetryId } = await t.run(async (ctx) => {
      const dId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: LEARNER.tokenIdentifier,
        learningVoidId: treatIds.voidId,
        key: 'r2-p3-7-d-today-retry',
        kind: 'today_retry',
        state: 'maintenance',
        dueAt: BASE_NOW - 5_000,
        nextAttemptAt: BASE_NOW - 5_000,
        createdAt: BASE_NOW - 10_000,
        updatedAt: BASE_NOW - 10_000,
        generation: 0,
        attempts: 0,
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const lId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: legacyIds.voidId,
        key: 'r2-p3-7-leg-today-retry',
        kind: 'today_retry',
        state: 'maintenance',
        dueAt: BASE_NOW - 1_000,
        nextAttemptAt: BASE_NOW - 1_000,
        createdAt: BASE_NOW - 10_000,
        updatedAt: BASE_NOW - 10_000,
        generation: 0,
        attempts: 0,
      })
      return { dRetryId: dId, legacyRetryId: lId }
    })

    const sweepDelayedCheckEligibility = makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:sweepDelayedCheckEligibility')
    await t.mutation(sweepDelayedCheckEligibility, {})

    // D-stamped today_retry must NOT be promoted to duringRollback: true; legacy today_retry behind it IS promoted!
    const dRetryAfter = (await t.run(ctx => ctx.db.get(dRetryId)))!
    const legRetryAfter = (await t.run(ctx => ctx.db.get(legacyRetryId)))!
    expect(dRetryAfter.duringRollback).toBeUndefined()
    expect(legRetryAfter.duringRollback).toBe(true)
  })
})

describe('Issue #826: treatment R5 dual-family scoring, essential criteria, mid-flight flag flips, and sealed scoring', () => {
  const ESSENTIAL_CONTRACT = {
    version: 'learn-v2.assessment.v1' as const,
    kind: 'machine_checkable' as const,
    responseFormat: 'short_text' as const,
    instructions: 'Answer strictly from the source evidence.',
    passingScorePercent: 80 as const,
    criteria: [
      { key: 'core', description: 'Essential core accuracy.', weightPercent: 10, essential: true },
      { key: 'detail', description: 'Supporting detail.', weightPercent: 90, essential: false },
    ],
  }

  function makeOpenRouterR5Response(id: string, model: string, criterionResults: Array<{ key: string, awarded: boolean }>, misconceptionTags: string[] = []) {
    return new Response(JSON.stringify({
      id,
      model,
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({ criterionResults, misconceptionTags }),
        },
      }],
      openrouter_metadata: {
        requested: model,
        strategy: 'direct',
        attempt: 1,
        endpoints: { available: [{ provider: 'DeepInfra', model, selected: true }] },
        pipeline: [],
      },
      usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144, cost: 0.00012 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  test('treatment submitMasteryAttempt persists R5 provenance without content.providerModel and blocks mastery pass when essential criterion fails despite 90 >= 80', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-slice5-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-slice5-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: ESSENTIAL_CONTRACT })
      await ctx.db.patch(ids.sessionContentId, {
        assessmentRubricSnapshot: JSON.stringify(ESSENTIAL_CONTRACT),
        providerModel: 'google/gemini-2.5-flash',
      })
    })

    const requestedModels: string[] = []
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      requestedModels.push(body.model)
      return makeOpenRouterR5Response(
        `treat-r5-${body.model}`,
        body.model,
        [{ key: 'core', awarded: false }, { key: 'detail', awarded: true }],
        ['missing_required_step'],
      )
    })
    vi.stubGlobal('fetch', fetchSpy)

    const res = await owner.action(api.learnV2Teaching.submitMasteryAttempt, {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Detailed answer missing the essential core concept.',
      confidence: 4,
      idempotencyKey: 's5-r5-essential-block-01',
    })
    expect(res.status).toBe('ok')
    if (res.status !== 'ok' || res.attempt.status !== 'completed') {
      throw new Error(`Expected completed treatment R5 attempt, got ${JSON.stringify(res)}`)
    }
    expect(res.attempt.scorePercent).toBe(90)
    expect(res.attempt.state).toBe('needs_review')
    expect(requestedModels.sort()).toEqual(['deepseek/deepseek-v3.2', 'qwen/qwen3-32b'])
    const attemptId = res.attempt.attemptId

    const [attempt, jobs, rateEvents] = await t.run(async ctx => ([
      await ctx.db.get(attemptId),
      await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect(),
      await ctx.db.query('learnMasteryScoringRateEvents').collect(),
    ]))
    expect(attempt?.scorerVersion).toBe(OPEN_WEIGHT_R5_SCORER_VERSION)
    expect(attempt?.scorerEpoch).toBe(OPEN_WEIGHT_R5_SCORER_EPOCH)
    expect(attempt?.scorerModel).toBe('qwen/qwen3-32b')
    expect(attempt?.scorerModel).not.toBe('google/gemini-2.5-flash')
    expect(attempt?.scorerGuardModel).toBe('deepseek/deepseek-v3.2')
    expect(attempt?.guardResponseId).toBe('treat-r5-deepseek/deepseek-v3.2')
    expect(attempt?.allEssentialCriteriaMet).toBe(false)
    expect(attempt?.masteryStateAfter).toBe('needs_review')

    const scoringJob = jobs.find(j => j.type === 'mastery_scoring')
    expect(scoringJob?.scorerEpoch).toBe(OPEN_WEIGHT_R5_SCORER_EPOCH)
    expect(scoringJob?.scorerVersion).toBe(OPEN_WEIGHT_R5_SCORER_VERSION)
    expect(scoringJob?.providerModel).toBe('qwen/qwen3-32b')
    expect(scoringJob?.providerGuardModel).toBe('deepseek/deepseek-v3.2')
    expect(scoringJob?.guardResponseId).toBe('treat-r5-deepseek/deepseek-v3.2')
    expect(rateEvents).toHaveLength(2)
  })

  test('treatment R5 disagreement routes to clean retryable queued state and completes on retry', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-slice5-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-slice5-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })

    let round = 0
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      round += 1
      if (round <= 2) {
        // Disagreement: primary passes, guard fails.
        const awarded = body.model === 'qwen/qwen3-32b'
        return makeOpenRouterR5Response(`disagree-${round}`, body.model, [{ key: 'core', awarded }, { key: 'detail', awarded }])
      }
      return makeOpenRouterR5Response(`agree-${round}`, body.model, [{ key: 'core', awarded: true }, { key: 'detail', awarded: true }])
    })
    vi.stubGlobal('fetch', fetchSpy)

    const payload = {
      contract: CONTRACT,
      studySessionId: ids.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Velocity increases linearly with constant acceleration.',
      confidence: 4,
      idempotencyKey: 's5-r5-disagree-retry-01',
    }
    const first = await owner.action(api.learnV2Teaching.submitMasteryAttempt, payload)
    expect(first).toMatchObject({
      status: 'ok',
      attempt: {
        status: 'blocked',
        code: 'r5_cascade_tie_break_required',
        retryable: true,
      },
    })
    const jobsAfterDisagree = await t.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect())
    const scoringJob = jobsAfterDisagree.find(j => j.type === 'mastery_scoring')
    expect(scoringJob?.status).toBe('queued')
    expect(scoringJob?.terminalReason).toBe('r5_cascade_tie_break_required')

    const retry = await owner.action(api.learnV2Teaching.submitMasteryAttempt, payload)
    expect(retry).toMatchObject({
      status: 'ok',
      attempt: { status: 'completed', scorePercent: 100, state: 'independent' },
    })
  })

  test('treatment mastery scoring enforces both mid-flight flag-flip edge cases (#826 reqs 7 & 8)', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-slice5-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-slice5-key')

    // Edge case #1: LEARN_OPEN_WEIGHT_ROUTING_ENABLED flips false -> true AFTER mark_dispatched on unmarked legacy content.
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    const t1 = convexTest(schema, modules)
    const { ids: ids1 } = await seedMasteryGraph(t1, LEARNER, { epoch: treatmentEpochA })
    await t1.run(async (ctx) => {
      await ctx.db.patch(ids1.sessionContentId, { providerModel: 'meta-llama/llama-3.1-70b-instruct' })
    })
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchSpy)
    const flip1Ctx = {
      runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) =>
        t1.query(ref, qArgs),
      runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
        const out = await t1.mutation(ref, mArgs)
        if (
          getFunctionName(ref) === getFunctionName(internal.learnV2Teaching.transitionTreatmentMasteryScoringJob)
          && mArgs.action === 'mark_dispatched'
        ) {
          vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
        }
        return out
      },
    } as unknown as Parameters<typeof runTreatmentMasteryAttempt>[0]
    await expect(runTreatmentMasteryAttempt(flip1Ctx, CONTRACT, LEARNER.tokenIdentifier, {
      studySessionId: ids1.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Velocity increases linearly with constant acceleration.',
      confidence: 4,
      idempotencyKey: 's5-midflight-routing-flip-01',
    })).rejects.toThrow(/Mastery scorer is unavailable/)
    expect(fetchSpy).not.toHaveBeenCalled()
    const flip1Jobs = await t1.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect())
    expect(flip1Jobs.find(j => j.type === 'mastery_scoring')?.terminalReason).toBe('provider_not_dispatched')

    // Edge case #2: LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED flips false -> true WHILE baseline openai/gpt-4o-mini call is in flight.
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
    const t2 = convexTest(schema, modules)
    const { owner: owner2, ids: ids2 } = await seedMasteryGraph(t2, LEARNER, { epoch: treatmentEpochA })
    await t2.run(async (ctx) => {
      await ctx.db.patch(ids2.sessionContentId, {
        providerModel: 'mistralai/mistral-small-2603',
        modelRoutingVersion: 'learn-model-routing.v1',
      })
    })
    fetchSpy.mockImplementationOnce(async () => {
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      return makeOpenRouterR5Response('treat-baseline-inflight-flip', 'openai/gpt-4o-mini', [
        { key: 'core', awarded: true },
        { key: 'detail', awarded: true },
      ])
    })
    const flip2Res = await owner2.action(api.learnV2Teaching.submitMasteryAttempt, {
      contract: CONTRACT,
      studySessionId: ids2.studySessionId,
      expectedSessionRevision: 7,
      expectedContentRevision: 11,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Velocity increases linearly with constant acceleration.',
      confidence: 4,
      idempotencyKey: 's5-midflight-cert-flip-01',
    })
    expect(flip2Res.status).toBe('ok')
    if (flip2Res.status !== 'ok' || flip2Res.attempt.status !== 'completed') {
      throw new Error(`Expected completed treatment baseline attempt, got ${JSON.stringify(flip2Res)}`)
    }
    const flip2AttemptId = flip2Res.attempt.attemptId
    const flip2Attempt = await t2.run(ctx => ctx.db.get(flip2AttemptId))
    expect(flip2Attempt?.scorerModel).toBe('openai/gpt-4o-mini')
    expect(flip2Attempt?.scorerModel).not.toBe('mistralai/mistral-small-2603')
    expect(flip2Attempt).not.toHaveProperty('scorerEpoch')
  })

  test('treatment sealed Phase C/D scoreMasterySubmission executes certified R5 dual-family epoch with essential-criterion enforcement and R5 provenance', async () => {
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-slice5-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-slice5-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const sealedR5 = await sealOpenWeightR5ScorerConfiguration()
    expect(sealedR5).not.toBeNull()

    const t = convexTest(schema, modules)
    const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.objectiveId, { assessmentContract: ESSENTIAL_CONTRACT })
      await ctx.db.patch(ids.sessionContentId, { assessmentRubricSnapshot: JSON.stringify(ESSENTIAL_CONTRACT) })
    })
    const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 's5-r5-sealed' })
    const essentialDigest = await privacyDigest(ESSENTIAL_CONTRACT)
    await t.run(async (ctx) => {
      const opp = (await ctx.db.get(surface.opportunityId))!
      await ctx.db.patch(surface.opportunityId, {
        assessmentContractDigest: essentialDigest,
        assessmentPins: opp.assessmentPins.kind === 'session_application'
          ? { ...opp.assessmentPins, rubricDigest: essentialDigest }
          : opp.assessmentPins,
        scoringBinding: sealedR5!.binding,
      })
    })

    const grant = await owner.mutation(api.learnV2Teaching.grantAssessmentDelivery, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: surface.opportunityId,
      expectedRevision: 1,
      idempotencyKey: 's5-r5-sealed-grant-01',
      flow: 'today',
    })
    expect(grant.status).toBe('ok')
    const opp = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    const sub = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 's5-r5-sealed-accept-01',
        response: {
          target: { assessmentOpportunityId: surface.opportunityId },
          expectedRevision: opp.revision,
          payload: { kind: 'text', text: 'Sealed response missing essential core criterion.' },
          confidence: 4,
        },
      },
    })
    if (sub.status !== 'ok' || sub.receipt.kind !== 'accepted') {
      throw new Error(`Expected accepted sealed submission, got ${JSON.stringify(sub)}`)
    }
    const submissionId = sub.receipt.submissionId

    let round = 0
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      round += 1
      if (round <= 2) {
        // First call disagrees -> retryable queued state.
        const awarded = body.model === 'qwen/qwen3-32b'
        return makeOpenRouterR5Response(`treat-sealed-disagree-${round}`, body.model, [{ key: 'core', awarded }, { key: 'detail', awarded: true }])
      }
      // Second call agrees: core=false (essential), detail=true (weight 90) -> 90% numeric score, essential failed!
      return makeOpenRouterR5Response(
        `treat-sealed-${body.model}`,
        body.model,
        [{ key: 'core', awarded: false }, { key: 'detail', awarded: true }],
        ['missing_required_step'],
      )
    })
    vi.stubGlobal('fetch', fetchSpy)

    const first = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: sub.receipt.submissionId,
      idempotencyKey: 's5-r5-sealed-score-01',
    })
    expect(first.status).toBe('ok')
    const oppAfterDisagree = (await t.run(ctx => ctx.db.get(surface.opportunityId)))!
    const jobAfterDisagree = await t.run(ctx => ctx.db.get(oppAfterDisagree.scoringJobId!))
    expect(jobAfterDisagree?.status).toBe('queued')
    expect(jobAfterDisagree?.terminalReason).toBe('r5_cascade_tie_break_required')

    const second = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: sub.receipt.submissionId,
      idempotencyKey: 's5-r5-sealed-score-02',
    })
    expect(second.status).toBe('ok')
    const [attempts, executions] = await t.run(async ctx => ([
      (await ctx.db.query('masteryAttempts').collect()).filter(a => a.userId === LEARNER.tokenIdentifier && a.studySessionId === ids.studySessionId),
      await ctx.db.query('learnScoringExecutions').collect(),
    ]))
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.serverScorePercent).toBe(90)
    expect(attempts[0]?.masteryStateAfter).toBe('needs_review')
    expect(attempts[0]?.scorerVersion).toBe(OPEN_WEIGHT_R5_SCORER_VERSION)
    expect(attempts[0]?.scorerEpoch).toBe(OPEN_WEIGHT_R5_SCORER_EPOCH)
    expect(attempts[0]?.scorerModel).toBe('qwen/qwen3-32b')
    expect(attempts[0]?.scorerGuardModel).toBe('deepseek/deepseek-v3.2')
    expect(attempts[0]?.guardResponseId).toBe('treat-sealed-deepseek/deepseek-v3.2')
    expect(attempts[0]?.allEssentialCriteriaMet).toBe(false)

    const committableExec = executions.find(e => e.submissionId === submissionId && e.outcome === 'validated')
    expect(committableExec?.scorerEpoch).toBe(OPEN_WEIGHT_R5_SCORER_EPOCH)
    expect(committableExec?.scorerPrimaryModel).toBe('qwen/qwen3-32b')
    expect(committableExec?.scorerGuardModel).toBe('deepseek/deepseek-v3.2')
    expect(committableExec?.guardResponseId).toBe('treat-sealed-deepseek/deepseek-v3.2')
    expect(committableExec?.allEssentialCriteriaMet).toBe(false)
  })

  test('treatment sealed Canvas R5 commits cleanly when R5 disables mid-flight and fail preserves validated lease (#838 P2 #2)', async () => {
    const { ADAPTIVE_V2_PILOT_MANIFEST } = await import('../shared/adaptive-v2-pilot-policy')
    const { prepareSavedLearnModelScoring } = await import('./lib/learnV2MeasurementScoring')
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
      setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true, todayAdmission: true })
      vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-slice5-account')
      vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-slice5-gateway')
      vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-slice5-key')
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'adaptive-v2-pilot.v1')

      const learnerHash = await privacyDigest(['adaptive-v2-pilot-cohort.v1', LEARNER.tokenIdentifier])
      const ownerRollbackHash = await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', LEARNER.tokenIdentifier])
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        cohort: { ...ADAPTIVE_V2_PILOT_MANIFEST.cohort, subjectHashes: [learnerHash] },
        modelPolicies: [
          { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
          { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
        ],
        productControls: {
          ...ADAPTIVE_V2_PILOT_MANIFEST.productControls,
          maxConcurrent: 2,
          maxDispatchesPerHour: 10,
          maxDispatchesPerDay: 20,
          maxReservedMicroUsdPerDay: 500_000,
        },
        rollback: { ...ADAPTIVE_V2_PILOT_MANIFEST.rollback, ownerSubjectHash: ownerRollbackHash },
      })

      const sealedR5 = await sealOpenWeightR5ScorerConfiguration()
      expect(sealedR5).not.toBeNull()

      const t = convexTest(schema, modules)
      const { owner, ids } = await seedMasteryGraph(t, LEARNER, { epoch: treatmentEpochA })
      const surface = await seedSlice5MeasurementSurface(t, LEARNER.tokenIdentifier, ids, { ref: refFor(treatmentEpochA), suffix: 's5-r5-canvas-rollback' })

      const { submissionId, opportunityId, jobId } = await t.run(async (ctx) => {
        const now = Date.now()
        const threadId = await ctx.db.insert('learningThreads', {
          userId: LEARNER.tokenIdentifier,
          originalNeed: 'Treatment sealed Canvas R5 rollback',
          intent: 'master',
          availableTime: '15',
          authorityKind: 'v2_mission',
          learningVoidId: ids.voidId,
          sourceScope: { kind: 'folder', sourceId: String(ids.folderId) },
          evidenceState: 'ready',
          lifecycle: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        const activityDocId = await ctx.db.insert('learningThreadActivities', {
          userId: LEARNER.tokenIdentifier,
          threadId,
          activityId: 'act-s5-r5-canvas-rollback-01',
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
          intent: 'master',
          objectiveId: ids.objectiveId,
          purpose: 'Sealed Canvas R5 commit rollback proof.',
          reasonCode: 'assessment_check',
          primitivePlan: [],
          requiredAction: { kind: 'submit_response', label: 'Submit' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
          fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Try later.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
          accessibilityMetadata: { heading: 'Practice', instructions: 'Answer.', focusTargetTestId: 'adaptive-scored', liveRegionMode: 'polite' },
          learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId,
          sessionContentId: ids.sessionContentId,
          evidenceReferences: [],
          generationInputs: { sessionContentRevision: 11, sessionContentInputDigest: null, generatorVersion: null },
          decisionInputs: { intentRevision: 1, routerVersion: 'v1', availableTime: '15', sourceState: 'ready', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: 3 },
          replacesActivityId: null,
          canonicalInputSnapshot: '{}',
          inputDigest: `sha256:${'a'.repeat(64)}`,
          createdAt: now,
          updatedAt: now,
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        await ctx.db.patch(threadId, { currentActivityId: activityDocId })

        const opp = (await ctx.db.get(surface.opportunityId))!
        if (opp.contextPins.kind !== 'session') throw new Error('expected session contextPins')
        const canvasContextPins = {
          ...opp.contextPins,
          canvas: {
            threadId,
            threadRevision: 1,
            activityId: activityDocId,
            activityRevision: 1,
            planVersion: 'learn-adaptive.activity-plan.v1',
            replayVersion: 'learn-adaptive.activity-replay.v1',
            rendererVersion: 'learn-adaptive.renderer.v1',
            evaluationVersion: 'learn-adaptive.evaluation.v1',
            pilotConfigurationVersion: 'adaptive-v2-pilot.v1',
          },
        }
        await ctx.db.patch(surface.opportunityId, {
          contextPins: canvasContextPins,
          scoringBinding: sealedR5!.binding,
          phase: 'submitted_sealed',
          revision: 2,
        })
        const grantId = await ctx.db.insert('learnAssessmentExposures', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          caseId: surface.caseId,
          assessmentOpportunityId: surface.opportunityId,
          learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId,
          objectiveId: ids.objectiveId,
          studySessionId: ids.studySessionId,
          purpose: 'practice',
          status: 'granted',
          projectionDigest: opp.assessmentPins.kind === 'session_application' ? opp.assessmentPins.promptDigest : `sha256:${'a'.repeat(64)}`,
          deliveryReceiptHash: opp.assessmentPins.kind === 'session_application' ? opp.assessmentPins.promptDigest : `sha256:${'a'.repeat(64)}`,
          serverTime: now,
          policyVersion: 'learn-v2.assessment-disclosure.v1',
          provenanceVersion: 'learn-v2.assessment-disclosure.v1',
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        const payload = { kind: 'text' as const, text: 'Treatment validated Canvas R5 response.' }
        const payloadDigest = await privacyDigest(payload)
        const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          learningVoidId: ids.voidId,
          idempotencyKeyHash: `sha256:${'f'.repeat(64)}`,
          requestDigest: payloadDigest,
          commandVersion: 'learn-v2.responses.v1',
          target: { assessmentOpportunityId: surface.opportunityId },
          result: { kind: 'rejected', reasonCode: 'placeholder' },
          expiresAt: now + 60_000,
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        const subId = await ctx.db.insert('learnResponses', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          scopeKind: 'v2',
          learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId,
          objectiveId: ids.objectiveId,
          blueprintRecordRevision: 3,
          assessmentContractVersion: opp.assessmentContractVersion,
          assessmentContractDigest: opp.assessmentContractDigest,
          depth: opp.depth,
          contextPins: canvasContextPins,
          evidenceStatus: 'available',
          assessmentOpportunityId: surface.opportunityId,
          assessmentPins: opp.assessmentPins,
          scoringBinding: sealedR5!.binding,
          deliveryGrantId: grantId,
          acceptedAt: now,
          payloadDigest,
          confidence: 4,
          assistanceSnapshot: {
            policyVersion: 'learn-v2.assistance.v1',
            state: 'unassisted',
            assistanceRevision: 0,
            substantiveHintUsedAt: null,
            answerRevealedAt: null,
            priorExposure: 'prospectively_unexposed',
            outsideHelp: 'not_reported',
            pasteObserved: false,
            focusLossObserved: false,
            instrumentationVersion: 'learn-v2.instrumentation.v1',
            instrumentationProvenance: 'server_default',
          },
          validitySnapshot: {
            policyVersion: 'learn-v2.validity.v1',
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          bodyAvailability: 'available',
          currentEligibility: 'eligible',
          responseContractVersion: 'learn-v2.responses.v1',
          disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
          receiptId,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'canvas',
          measurementContext: { status: 'not_enrolled' },
          masteryAtAcceptance: {
            performanceTimezone: 'America/Toronto',
            opportunityRevision: 2,
            state: 'unseen',
            recordRevision: 0,
            firstIndependentLocalDate: null,
            firstIndependentTimezone: null,
          },
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        await ctx.db.insert('learnResponseBodies', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          learningVoidId: ids.voidId,
          submissionId: subId,
          payload,
          payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
          payloadDigest,
        })
        await ctx.db.insert('learnResponseEvidenceLinks', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          submissionId: subId,
          aggregate: { learningVoidId: ids.voidId },
          learningVoidId: ids.voidId,
          evidenceStatus: 'available',
          dependency: {
            kind: 'snapshot',
            sourceSnapshotId: ids.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            supportManifestDigest: opp.assessmentPins.kind === 'session_application' ? opp.assessmentPins.supportManifestDigest : `sha256:${'b'.repeat(64)}`,
          },
        })
        const jId = await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: ids.voidId,
          blueprintRevisionId: ids.blueprintRevisionId,
          studyPlanRevisionId: ids.studyPlanRevisionId,
          studySessionId: ids.studySessionId,
          assessmentOpportunityId: surface.opportunityId,
          submissionId: subId,
          scoringBinding: sealedR5!.binding,
          type: 'sealed_response_scoring',
          status: 'queued',
          revision: 1,
          idempotencyKey: `s5-r5-canvas-rollback:${subId}`,
          requestFingerprint: payloadDigest,
          attempts: 0,
          createdAt: now,
          updatedAt: now,
          teachingExecutionRef: refFor(treatmentEpochA),
        })
        await ctx.db.patch(surface.opportunityId, { submissionId: subId, scoringJobId: jId, deliveryGrantId: grantId })
        return { submissionId: subId, opportunityId: surface.opportunityId, jobId: jId }
      })

      const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string }
        return makeOpenRouterR5Response(
          `treat-canvas-rollback-${body.model}`,
          body.model,
          [{ key: 'core', awarded: true }, { key: 'detail', awarded: true }],
        )
      })
      vi.stubGlobal('fetch', fetchSpy)

      const begun = await owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
        action: 'begin',
        contract: CONTRACT,
        tokenIdentifier: LEARNER.tokenIdentifier,
        submissionId,
      })
      if (begun.kind !== 'acquired') throw new Error(`Expected acquired, got ${JSON.stringify(begun)}`)

      const rawInput = await owner.query(internal.learnV2Teaching.getTreatmentSealedMasteryScoringInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        submissionId,
      })
      if (rawInput.kind !== 'ready') throw new Error('Expected ready scoring input')
      const input = JSON.parse(rawInput.payloadJson)
      const { service, prepared } = await prepareSavedLearnModelScoring(input, {
        dispatchedAt: Date.now(),
        dispatchOrdinal: 1,
        leaseIdentityHash: await privacyDigest(begun.leaseToken),
      })
      const registered = await owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
        action: 'register',
        tokenIdentifier: LEARNER.tokenIdentifier,
        submissionId,
        receiptJson: JSON.stringify(prepared.receipt),
      })
      if (registered.kind !== 'registered') throw new Error(`Expected registered, got ${JSON.stringify(registered)}`)

      const dispatchResult = await service.dispatch(prepared)
      const recorded = await owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
        action: 'record_receipt',
        tokenIdentifier: LEARNER.tokenIdentifier,
        executionId: registered.executionId,
        resultJson: JSON.stringify(dispatchResult),
      })
      expect(recorded).toEqual({ kind: 'recorded', verified: true })

      // Flip R5 certification OFF right between record_receipt and commit!
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')

      // fail must be a safe no-op that preserves the validated lease and concurrency hold (non-ambiguous).
      await owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
        action: 'fail',
        tokenIdentifier: LEARNER.tokenIdentifier,
        submissionId,
        leaseToken: begun.leaseToken,
      })
      const [jobAfterFail, budgetsAfterFail] = await t.run(async ctx => ([
        await ctx.db.get(jobId),
        await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      ]))
      expect(jobAfterFail?.status).toBe('running')
      expect(jobAfterFail?.leaseToken).toBe(begun.leaseToken)
      expect(budgetsAfterFail.find(b => b.scope === 'guardrail')).toMatchObject({ outstanding: 2, ambiguousOutcomes: 0 })

      // commit succeeds cleanly while R5 flag is OFF and releases concurrency holds!
      const committed = await owner.mutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
        action: 'commit',
        tokenIdentifier: LEARNER.tokenIdentifier,
        submissionId,
        executionId: registered.executionId,
      })
      if (committed.kind !== 'committed') throw new Error(`Expected committed, got ${JSON.stringify(committed)}`)

      const [attempt, jobAfterCommit, oppAfterCommit, budgetsAfterCommit] = await t.run(async ctx => ([
        await ctx.db.get(committed.attemptId),
        await ctx.db.get(jobId),
        await ctx.db.get(opportunityId),
        await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      ]))
      expect(attempt).toMatchObject({
        serverScorePercent: 100,
        masteryStateAfter: 'independent',
        scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
        scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
        scorerModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'treat-canvas-rollback-deepseek/deepseek-v3.2',
        allEssentialCriteriaMet: true,
      })
      expect(jobAfterCommit?.status).toBe('succeeded')
      expect(oppAfterCommit?.phase).toBe('scored_pass')
      expect(budgetsAfterCommit.find(b => b.scope === 'guardrail')).toMatchObject({ outstanding: 0, ambiguousOutcomes: 0 })
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
    }
  })
})
