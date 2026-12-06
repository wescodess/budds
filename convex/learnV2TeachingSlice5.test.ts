/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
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
}): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.arm === 'treatment' ? [CONTRACT] : [],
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
      createdAt: now,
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

describe('D1 Slice 5: defaults, schema classification, and closed-off invariants', () => {
  test('keeps default-off flags intact and classifies all 9 Slice 5 tables with export withheld', () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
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
    // Slice 6 tables must remain unstamped in Slice 5.
    expect(validatorHasField(schema.tables.learnPostSealTeachingSources.validator, 'teachingExecutionRef')).toBe(false)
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
    if (assist.status !== 'ok') throw new Error('Expected ok assistance response')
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
    // Slice 5 must never write to Slice 6 post-seal teaching sources.
    expect(scoringTables.postSeal).toHaveLength(0)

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

    const afterSweep = await t.run(async (ctx) => {
      const legacy = await Promise.all(legacyWorkIds.map(id => ctx.db.get(id)))
      const treat = await ctx.db.get(treatWorkIds[0]!)
      const scheduled = await ctx.db.system.query('_scheduled_functions').collect()
      return { legacy, treat, scheduled }
    })
    // Both legacy due-work rows were dispatched without starvation!
    expect(afterSweep.legacy.every(w => w?.inFlight === true)).toBe(true)
    expect(afterSweep.scheduled.some(fn => fn.name.includes('learnV2MeasurementDueWork:processDelayedCheckWork'))).toBe(true)
    // D-stamped due-work row was handed off to treatment recovery (never processDelayedCheckWork)!
    expect(afterSweep.treat?.inFlight).toBe(true)
    expect(afterSweep.scheduled.some(fn => fn.name.includes('learnV2Teaching:recoverTreatmentDueWork'))).toBe(true)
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

    // Legacy Today & Journey exclude D-stamped rows.
    const today = await owner.query(api.learnV2Today.getToday, {})
    expect(today.status).not.toBe('error')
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
