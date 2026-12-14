/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { ActionCtx } from './_generated/server'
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
import { patchLearnSession, promoteLearnSession } from './lib/learnV2SessionStates'
import { runTreatmentSessionContentGeneration } from './lib/learnV2TeachingSessionContentAction'
import {
  LEARN_RICH_CONTENT_VERSION,
  type LearnRichContentBody,
} from '../shared/learn-rich-content'
import {
  LEARN_V2_MASTERY_LOOP_BLOCKS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../shared/learn-v2-session-content'
import type { LearnTeachingSurfaceRole } from '../shared/learn-v2-formative'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import { resolveLearnModelRoute, snapshotLearnModelRouteForDispatch } from '../server/utils/learn-model-router'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  approvedEpochs: [] as unknown[],
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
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

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.UTC(2026, 11, 7, 14, 0, 0) // Monday 2026-12-07 14:00:00Z
const LEARNER = {
  tokenIdentifier: 'https://auth.example.com|d1-slice4-learner',
  name: 'Slice Four Learner',
  email: 'slice4-learner@example.com',
}
const BASELINE_LEARNER = {
  tokenIdentifier: 'https://auth.example.com|d1-slice4-baseline',
  name: 'Slice Four Baseline',
  email: 'slice4-baseline@example.com',
}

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
  generatorPolicy?: string
}): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.arm === 'treatment' ? [CONTRACT] : [],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: overrides.generatorPolicy
      ? { ...basePolicies, generator: overrides.generatorPolicy }
      : basePolicies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({
  epochId: 'd1.slice4.treat.a.v1',
  arm: 'treatment',
  generatorPolicy: 'generator.v1',
})
const treatmentEpochB = makeEpoch({
  epochId: 'd1.slice4.treat.b.v1',
  arm: 'treatment',
  generatorPolicy: 'generator.v2',
})
const baselineEpoch = makeEpoch({
  epochId: 'd1.slice4.base.v1',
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

function useMockRegistry(epochs: readonly LearnTeachingEpoch[]) {
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length, ...epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
}

function resetRegistry() {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.lookup.mockReset()
  registryControl.controls = undefined
}

async function setupUser(
  t: TestConvex<typeof schema>,
  identity: typeof LEARNER,
  membership?: LearnTeachingEpoch,
) {
  const client = t.withIdentity(identity)
  await client.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: identity.tokenIdentifier,
    enabled: true,
  })
  await client.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  if (membership) {
    await t.run(async (ctx) => {
      const user = (await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
        .unique())!
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: membership.arm,
          epochId: membership.epochId,
          digest: membership.digest,
          boundAt: BASE_NOW,
        },
      })
    })
  }
  return client
}

function validBlueprintCandidate(sourceSnapshotId: Id<'learnSourceSnapshots'>) {
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    generatorVersion: 'slice4-generator.v1',
    milestones: [
      { key: 'foundations', order: 0, title: 'Foundations' },
      { key: 'practice', order: 1, title: 'Practice' },
      { key: 'transfer', order: 2, title: 'Transfer' },
    ],
    objectives: Array.from({ length: 6 }, (_, index) => ({
      key: `objective-${index + 1}`,
      milestoneKey: index < 2 ? 'foundations' : index < 4 ? 'practice' : 'transfer',
      order: index,
      title: `Objective ${index + 1}`,
      capability: `Apply capability ${index + 1}`,
      estimatedMinutes: 25,
      coverage: 'strong' as const,
      sourceSnapshotIds: [sourceSnapshotId],
      gapSourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
      prerequisiteObjectiveKeys: index === 0 ? [] : [`objective-${index}`],
      assessmentContract: {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: `Apply capability ${index + 1} accurately.`,
        passingScorePercent: 80 as const,
        criteria: [
          { key: 'accuracy', description: 'Grounded in evidence.', weightPercent: 60 },
          { key: 'application', description: 'Applies reasoning.', weightPercent: 40 },
        ],
      },
    })),
  }
}

function validMapEditCandidate(sourceSnapshotId: Id<'learnSourceSnapshots'>) {
  const base = validBlueprintCandidate(sourceSnapshotId)
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    generatorVersion: 'slice4-generator.v1',
    milestones: base.milestones,
    objectives: base.objectives.map(obj => ({
      key: obj.key,
      milestoneKey: obj.milestoneKey,
      order: obj.order,
      title: `${obj.title} Edited`,
      capability: obj.capability,
      estimatedMinutes: obj.estimatedMinutes,
      coverage: obj.coverage,
      sourceSnapshotIds: obj.sourceSnapshotIds,
      prerequisiteObjectiveKeys: obj.prerequisiteObjectiveKeys,
    })),
  }
}

function validSessionContentCandidate(sourceSnapshotId: Id<'learnSourceSnapshots'>, assessmentRubric: unknown) {
  return {
    version: 'learn-v2.session-content.v1' as const,
    generatorVersion: 'learn-v2.session-content.v1',
    assessmentRubric,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
      order,
      kind,
      content: `${kind}: Energy is conserved in closed systems.`,
      claimOrders: [0],
    })),
    claims: [
      { order: 0, claim: 'Energy is conserved in closed systems.', supportSourceSnapshotIds: [String(sourceSnapshotId)] },
    ],
  }
}

function validVerifierDecisions(sourceSnapshotId: Id<'learnSourceSnapshots'>, sourceExcerptId: Id<'learnSourceExcerpts'>) {
  return JSON.stringify({
    version: 'learn-v2.entailment.v2',
    decisions: [
      {
        claimOrder: 0,
        sourceSnapshotId: String(sourceSnapshotId),
        sourceExcerptId: String(sourceExcerptId),
        decision: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.96,
      },
    ],
  })
}

function defaultSchedulingInput() {
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: 'UTC',
    startLocalDate: '2026-12-07',
    targetLocalDate: '2026-12-28',
    sessionMinutes: 25,
    minRestMinutes: 10,
    availability: [
      { weekday: 1, start: '15:00', end: '18:00' },
      { weekday: 2, start: '15:00', end: '18:00' },
      { weekday: 3, start: '15:00', end: '18:00' },
      { weekday: 4, start: '15:00', end: '18:00' },
      { weekday: 5, start: '15:00', end: '18:00' },
    ],
    blackoutDates: [],
    reviewIntervalsDays: [1, 3],
  }
}

beforeEach(() => {
  resetRegistry()
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', btoa('0123456789abcdef0123456789abcdef'))
  vi.stubEnv('SITE_URL', 'https://budds.test')
})

afterEach(() => {
  resetRegistry()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('D1 Slice 4: schema classification and M1 closed-beta controls', () => {
  test('adds optional teachingExecutionRef to the exact 7 Slice 4 tables and reflects M1 closed-beta controls', () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })

    const slice4Tables = Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)
      .filter(([, meta]) => meta.slice === 4)
      .map(([table]) => table)
      .sort()
    expect(slice4Tables).toEqual([
      'learnJobs',
      'learnPlanCommandReceipts',
      'learnSessionStates',
      'sessionContent',
      'studyPlanRevisions',
      'studyPlans',
      'studySessions',
    ])

    for (const [table, meta] of Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      const def = schema.tables[table as keyof typeof schema.tables]
      expect(def, table).toBeDefined()
      const json = (def.validator as unknown as {
        json: {
          type: string
          value: Record<string, { optional: boolean }> | Array<{ value: Record<string, { optional: boolean }> }>
        }
      }).json
      const hasOptionalField = json.type === 'object'
        ? Boolean((json.value as Record<string, { optional: boolean }>)[meta.field]?.optional)
        : Array.isArray(json.value) && json.value.every(branch => Boolean(branch.value[meta.field]?.optional))

      expect(meta.slice <= 6, `${table}.${meta.field} slice must be <= 6`).toBe(true)
      expect(hasOptionalField, `${table}.${meta.field} (slice ${meta.slice}) must be optional`).toBe(true)
    }
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(APPROVED_LEARN_TEACHING_EPOCHS.length > 0)
  })
})

describe('D1 Slice 4: end-to-end treatment propagation, rollback continuation, and no rebinding', () => {
  test('propagates teachingExecutionRef across blueprint, map, plan, sessions, content, follow-ups, reflow, retry, recovery, and calendar handoffs without root re-observation', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    const stampA = refFor(treatmentEpochA)

    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 4 Physics' })

    // 1. Admit treatment root Void and Blueprint draft via Slice 3 endpoints.
    const voidRes = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId,
      title: 'Thermodynamics S4',
      idempotencyKey: 's4_void_01',
    })
    expect(voidRes.status).toBe('ok')
    if (voidRes.status !== 'ok') throw new Error('Expected treatment void')
    const learningVoidId = voidRes.learningVoid._id

    const bpRes = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT,
      learningVoidId,
      expectedVoidRevision: 1,
      idempotencyKey: 's4_bp_01',
    })
    expect(bpRes.status).toBe('ok')
    if (bpRes.status !== 'ok') throw new Error('Expected treatment blueprint')
    const blueprintRevisionId = bpRes.blueprintRevision._id

    // 2. Configure Blueprint intent + replay (while admission is open).
    const intentArgs = {
      contract: CONTRACT,
      blueprintRevisionId,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Master the first law of thermodynamics',
      mode: 'understand' as const,
      desiredDepth: 'working' as const,
      sourcePolicy: 'web_only' as const,
      targetLocalDate: '2026-12-28',
      sessionMinutes: 25 as const,
      idempotencyKey: 's4_intent_01',
    }
    const intentRes = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, intentArgs)
    expect(intentRes).toMatchObject({ status: 'ok', contract: CONTRACT, outcome: { blueprintRevisionId, recordRevision: 2, replayed: false } })
    const intentReplay = await owner.mutation(api.learnV2Teaching.configureBlueprintIntent, intentArgs)
    expect(intentReplay).toMatchObject({ status: 'ok', contract: CONTRACT, outcome: { blueprintRevisionId, recordRevision: 2, replayed: true } })

    // Seed accepted source snapshot + excerpt and move Void/Blueprint to source_review.
    const { sourceSnapshotId, sourceExcerptId } = await t.run(async (ctx) => {
      await ctx.db.patch(learningVoidId, { status: 'source_review', revision: 3, updatedAt: BASE_NOW })
      await ctx.db.patch(blueprintRevisionId, { status: 'source_review', recordRevision: 3, updatedAt: BASE_NOW })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 's4-thermo-src',
        canonicalUrl: 'https://physics.example/thermo',
        publicLocator: 'https://physics.example/thermo',
        title: 'First Law Notes',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: LEARNER.tokenIdentifier,
        sourceIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        publicLocator: 'https://physics.example/thermo',
        privateLocator: 'https://physics.example/thermo',
        contentHash: sha256LearnDigest('s4-thermo-src'),
        createdAt: BASE_NOW,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: LEARNER.tokenIdentifier,
        sourceSnapshotId: snapshotId,
        locator: 'p:1',
        excerpt: 'Energy is conserved in closed systems.',
        rightsStatus: 'permitted',
      })
      return { sourceSnapshotId: snapshotId, sourceExcerptId: excerptId }
    })

    // 3. Start Blueprint generation while admission is open -> stamps learnJobs with Epoch A.
    const startBpArgs = {
      contract: CONTRACT,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 3,
      idempotencyKey: 's4_bp_gen_01',
    }
    const bpJobRes = await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, startBpArgs)
    expect(bpJobRes.status).toBe('ok')
    if (bpJobRes.status !== 'ok') throw new Error('Expected blueprint job')
    const bpJobId = bpJobRes.job._id

    // Simulate rollback AND rebind account membership to Epoch B:
    // New root/child-root admissions close, while replay and all downstream child work
    // MUST continue under pinned Epoch A without root re-observation or rebinding!
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', LEARNER.tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochB.epochId,
          digest: treatmentEpochB.digest,
          boundAt: BASE_NOW,
        },
      })
    })

    // New root admission AND new startBlueprintGeneration are closed under rollback,
    // while replay of the already-created Epoch A job still succeeds!
    expect(await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId,
      title: 'Blocked New Void',
      idempotencyKey: 's4_void_blocked',
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, {
      ...startBpArgs,
      idempotencyKey: 's4_bp_gen_blocked_under_rollback',
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnV2Teaching.startBlueprintGeneration, startBpArgs)).toEqual(bpJobRes)
    expect(await t.run(ctx => ctx.db.get(bpJobId))).toMatchObject({ teachingExecutionRef: stampA })
    expect(await owner.query(api.learnV2Teaching.getBlueprintGenerationJob, { contract: CONTRACT, jobId: bpJobId }))
      .toMatchObject({ status: 'available', job: { _id: bpJobId, status: 'queued' } })

    // 4. Internal Blueprint worker lifecycle: lease -> expire recovery -> lease -> begin -> input -> dispatch -> commit.
    const leased1 = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      expectedRevision: 1,
    })
    expect(leased1.kind).toBe('leased')
    if (leased1.kind !== 'leased') throw new Error('Expected leased blueprint job')

    // Expire lease and recover via cron mutation: must keep Epoch A stamp without rebinding!
    await t.run(ctx => ctx.db.patch(bpJobId, { leaseExpiresAt: BASE_NOW - 1_000 }))
    const recoveredBp = await t.mutation(internal.learnV2Blueprints.recoverExpiredBlueprintJobs, {})
    expect(recoveredBp.processed).toBe(1)
    const recoveredJob = (await t.run(ctx => ctx.db.get(bpJobId)))!
    expect(recoveredJob.status).toBe('queued')
    expect(recoveredJob.teachingExecutionRef).toEqual(stampA)

    const leased2 = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      expectedRevision: recoveredJob.revision,
    })
    if (leased2.kind !== 'leased') throw new Error('Expected second blueprint lease')
    const begunBp = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      leaseToken: leased2.leaseToken,
      expectedRevision: leased2.revision,
    })
    expect(begunBp.status).toBe('running')
    const bpInput = await t.query(internal.learnV2Blueprints.getBlueprintGenerationInput, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      leaseToken: leased2.leaseToken,
      expectedRevision: begunBp.revision,
    })
    expect(bpInput.intent.desiredOutcome).toBe('Master the first law of thermodynamics')
    expect(bpInput.sources).toHaveLength(1)
    await t.mutation(internal.learnV2Blueprints.markBlueprintProviderDispatchStarted, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      leaseToken: leased2.leaseToken,
      expectedRevision: begunBp.revision,
      supportingSourceSnapshotIds: [sourceSnapshotId],
    })
    const committedBp = await t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: bpJobId,
      leaseToken: leased2.leaseToken,
      expectedJobRevision: begunBp.revision,
      candidate: validBlueprintCandidate(sourceSnapshotId),
    })
    expect(committedBp).toMatchObject({ status: 'map_review', blueprintRevisionId })

    // 5. Read Blueprint map, edit draft map, and accept Blueprint map.
    const mapRes = await owner.query(api.learnV2Teaching.getBlueprintMap, {
      contract: CONTRACT,
      blueprintRevisionId,
    })
    expect(mapRes.status).toBe('available')
    if (mapRes.status !== 'available') throw new Error('Expected blueprint map')
    expect(mapRes.map.objectives).toHaveLength(6)

    const voidAfterCommit = (await t.run(ctx => ctx.db.get(learningVoidId)))!
    const bpAfterCommit = (await t.run(ctx => ctx.db.get(blueprintRevisionId)))!
    const editedMap = await owner.mutation(api.learnV2Teaching.replaceDraftMap, {
      contract: CONTRACT,
      blueprintRevisionId,
      expectedRecordRevision: bpAfterCommit.recordRevision,
      expectedVoidRevision: voidAfterCommit.revision,
      idempotencyKey: 's4_map_edit_01',
      candidate: validMapEditCandidate(sourceSnapshotId),
    })
    expect(editedMap).toMatchObject({ status: 'ok', blueprintRevision: { _id: blueprintRevisionId, status: 'map_review' } })
    if (editedMap.status !== 'ok') throw new Error('Expected edited map')

    const acceptedMap = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT,
      blueprintRevisionId,
      expectedRecordRevision: editedMap.blueprintRevision.recordRevision,
      expectedVoidRevision: voidAfterCommit.revision + 1,
      idempotencyKey: 's4_map_accept_01',
    })
    expect(acceptedMap).toMatchObject({ status: 'ok', blueprintRevision: { _id: blueprintRevisionId, status: 'accepted' } })
    if (acceptedMap.status !== 'ok') throw new Error('Expected accepted map')

    // Move void from calibration to plan_review for Slice 4 plan tests.
    await t.run(ctx => ctx.db.patch(learningVoidId, { status: 'plan_review' }))
    const voidForPlan = (await t.run(ctx => ctx.db.get(learningVoidId)))!

    // 6. Plan preview -> getPlanPreview -> editPlanPreview -> acceptPlanPreview.
    const previewRes = await owner.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: CONTRACT,
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: voidForPlan.revision,
      expectedBlueprintRecordRevision: acceptedMap.blueprintRevision.recordRevision,
      idempotencyKey: 's4_plan_preview_01',
      schedulingInput: defaultSchedulingInput(),
    })
    expect(previewRes).toMatchObject({ status: 'ok', receipt: { status: 'draft', feasibility: 'feasible' } })
    if (previewRes.status !== 'ok' || !previewRes.receipt._id) throw new Error('Expected plan preview')
    const draftPlanRev1 = previewRes.receipt._id as Id<'studyPlanRevisions'>

    const planRead = await owner.query(api.learnV2Teaching.getPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: draftPlanRev1,
    })
    expect(planRead).toMatchObject({ status: 'available', plan: { _id: draftPlanRev1, status: 'draft' } })

    const editedPlanRes = await owner.mutation(api.learnV2Teaching.editPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: draftPlanRev1,
      expectedPlanRecordRevision: 1,
      expectedVoidRevision: voidForPlan.revision,
      expectedBlueprintRecordRevision: acceptedMap.blueprintRevision.recordRevision,
      changeReason: 'availability_changed',
      idempotencyKey: 's4_plan_edit_01',
      schedulingInput: defaultSchedulingInput(),
    })
    expect(editedPlanRes).toMatchObject({ status: 'ok', receipt: { status: 'draft', revision: 2 } })
    if (editedPlanRes.status !== 'ok' || !editedPlanRes.receipt._id) throw new Error('Expected edited plan preview')
    const draftPlanRev2 = editedPlanRes.receipt._id as Id<'studyPlanRevisions'>

    const acceptedPlanRes = await owner.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: draftPlanRev2,
      expectedVoidRevision: voidForPlan.revision,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 's4_plan_accept_01',
    })
    expect(acceptedPlanRes).toMatchObject({ status: 'ok', receipt: { status: 'accepted', voidStatus: 'scheduled' } })
    // Verify idempotency replay preserves exact receipt.
    expect(await owner.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: draftPlanRev2,
      expectedVoidRevision: voidForPlan.revision,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 's4_plan_accept_01',
    })).toEqual(acceptedPlanRes)

    // Verify ALL created studyPlans, studyPlanRevisions, studySessions, learnJobs, and learnPlanCommandReceipts carry stampA!
    const afterAccept = await t.run(async (ctx) => {
      const plans = await ctx.db.query('studyPlans').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      const planRevs = await ctx.db.query('studyPlanRevisions').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      const sessions = await ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      const jobs = await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      const receipts = await ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      return { plans, planRevs, sessions, jobs, receipts }
    })
    expect(afterAccept.plans).toHaveLength(1)
    expect(afterAccept.plans[0]!.teachingExecutionRef).toEqual(stampA)
    for (const r of afterAccept.planRevs) expect(r.teachingExecutionRef).toEqual(stampA)
    expect(afterAccept.sessions.length).toBeGreaterThanOrEqual(2)
    for (const s of afterAccept.sessions) expect(s.teachingExecutionRef).toEqual(stampA)
    expect(afterAccept.receipts.length).toBe(3)
    for (const r of afterAccept.receipts) expect(r.teachingExecutionRef).toEqual(stampA)

    const contentJobs = afterAccept.jobs
      .filter(job => job.type === 'session_content_generation')
      .sort((a, b) => (a.followUpJobId ? -1 : b.followUpJobId ? 1 : 0))
    expect(contentJobs).toHaveLength(2)
    const [firstContentJob, secondContentJob] = contentJobs as [typeof contentJobs[0], typeof contentJobs[0]]
    expect(firstContentJob.teachingExecutionRef).toEqual(stampA)
    expect(secondContentJob.teachingExecutionRef).toEqual(stampA)
    expect(firstContentJob.followUpJobId).toBe(secondContentJob._id)
    expect(secondContentJob.fallbackScheduledId).toBeDefined()

    // 7. Legacy session content worker refuses D-stamped job; treatment worker runs lease -> begin -> input -> commit (stamps sessionContent + chains follow-up job 2!).
    await expect(t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      expectedRevision: 1,
    })).rejects.toThrow('Session-content job not found')

    const leasedContent = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'lease',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      expectedRevision: 1,
    })
    expect(leasedContent.kind).toBe('leased')
    if (leasedContent.kind !== 'leased') throw new Error('Expected leased session content job')

    const begunContent = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'begin',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      leaseToken: leasedContent.leaseToken,
      expectedRevision: leasedContent.revision,
    })
    expect(begunContent.kind).toBe('running')
    if (begunContent.kind !== 'running') throw new Error('Expected running session content job')

    const contentInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      leaseToken: leasedContent.leaseToken,
      expectedRevision: begunContent.revision,
    })
    expect(contentInput?.kind).toBe('provider')
    if (!contentInput || contentInput.kind !== 'provider') throw new Error('Expected provider input')
    expect(contentInput.objective.title).toContain('Objective')
    expect(contentInput.sources).toHaveLength(1)

    // Legacy session content worker callbacks must also refuse a running D-stamped job with zero writes.
    const candidatePayload = JSON.stringify(validSessionContentCandidate(sourceSnapshotId, contentInput.objective.assessmentRubric))
    const verifierPayload = validVerifierDecisions(sourceSnapshotId, sourceExcerptId)
    await expect(t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      leaseToken: leasedContent.leaseToken,
      expectedRevision: begunContent.revision,
    })).rejects.toThrow('Session-content lease unavailable')
    await expect(t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      leaseToken: leasedContent.leaseToken,
      expectedRevision: begunContent.revision,
      candidateJson: candidatePayload,
      verifierDecisionsJson: verifierPayload,
    })).rejects.toThrow('Session-content lease unavailable')
    expect((await t.run(ctx => ctx.db.get(firstContentJob._id)))?.status).toBe('running')

    const commitContent = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'commit',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: firstContentJob._id,
      leaseToken: leasedContent.leaseToken,
      expectedRevision: begunContent.revision,
      candidateJson: candidatePayload,
      verifierDecisionsJson: verifierPayload,
    })
    expect(commitContent).toMatchObject({ kind: 'ready' })
    if (commitContent.kind !== 'ready') throw new Error('Expected published session content')

    const contentDoc = (await t.run(ctx => ctx.db.get(commitContent.sessionContentId)))!
    expect(contentDoc.teachingExecutionRef).toEqual(stampA)

    // Verify follow-up job 2 was dispatched (fallbackScheduledId cleared by dispatchFollowUpSessionContentJob).
    const job2AfterChain = (await t.run(ctx => ctx.db.get(secondContentJob._id)))!
    expect(job2AfterChain.fallbackScheduledId).toBeUndefined()
    expect(job2AfterChain.teachingExecutionRef).toEqual(stampA)

    // 8. Read session content & start study session via learnV2Teaching!
    const session1Id = firstContentJob.studySessionId!
    const readContent = await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: session1Id,
    })
    expect(readContent).toMatchObject({ status: 'available', content: { _id: commitContent.sessionContentId, status: 'published' } })

    // #817 app routing: the versioned Today, session-candidate, hub and mission
    // projections expose every pin the shipped frontend needs to start and submit
    // work, while the ordinary projections keep excluding the stamped rows.
    const session1Pins = await t.run(async (ctx) => {
      const session = (await ctx.db.get(session1Id))!
      const plan = (await ctx.db.get(session.studyPlanRevisionId))!
      const blueprint = (await ctx.db.get(plan.blueprintRevisionId!))!
      return { planRecordRevision: plan.recordRevision ?? 1, blueprintRecordRevision: blueprint.recordRevision }
    })
    const treatmentToday = await owner.query(api.learnV2Teaching.getToday, { contract: CONTRACT })
    expect(treatmentToday).toMatchObject({
      status: 'available',
      today: {
        kind: 'ready',
        sessionId: session1Id,
        sessionRevision: 2,
        contentRevision: 1,
        planRecordRevision: session1Pins.planRecordRevision,
        blueprintRecordRevision: session1Pins.blueprintRecordRevision,
      },
    })
    const treatmentCandidate = await owner.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId, studySessionId: session1Id })
    expect(treatmentCandidate).toMatchObject({
      status: 'available',
      candidate: { studySessionId: session1Id, sessionRevision: 2, content: { revision: 1 }, plan: { recordRevision: session1Pins.planRecordRevision }, blueprint: { recordRevision: session1Pins.blueprintRecordRevision } },
    })
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId: session1Id })).toBeNull()
    expect(await owner.query(api.learnV2Teaching.listHub, { contract: CONTRACT })).toMatchObject({ status: 'available', hub: { items: [{ _id: learningVoidId }] } })
    expect(await owner.query(api.learnV2Journey.listHub, {})).toEqual({ items: [] })
    const treatmentMission = await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId })
    expect(treatmentMission).toMatchObject({ status: 'available', mission: { learningVoid: { _id: learningVoidId }, currentBlueprint: { _id: blueprintRevisionId } } })
    if (treatmentMission.status !== 'available') throw new Error('Expected treatment mission')
    expect(treatmentMission.mission.plan.sessions.map(session => session._id)).toContain(session1Id)
    expect(await owner.query(api.learnV2Journey.getMission, { learningVoidId })).toBeNull()

    const startedSession = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: session1Id,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 's4_start_session_01',
    })
    expect(startedSession).toMatchObject({
      status: 'ok',
      result: { status: 'in_progress', sessionContentId: commitContent.sessionContentId, sessionContentRevision: 1 },
    })
    // Idempotency replay on startStudySession.
    expect(await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: session1Id,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 's4_start_session_01',
    })).toEqual(startedSession)

    // Verify learnSessionStates compact projection preserves stampA across promote + patch AND forbids rebinding!
    const compactStateCheck = await t.run(async (ctx) => {
      const sessionRow = (await ctx.db.get(session1Id))!
      await promoteLearnSession(ctx, sessionRow)
      await patchLearnSession(ctx, session1Id, { auditReasonCode: 'compact_check' })
      const state = await ctx.db.query('learnSessionStates')
        .withIndex('by_sessionId', q => q.eq('sessionId', session1Id))
        .unique()
      const rebindError = await patchLearnSession(
        ctx,
        session1Id,
        { teachingExecutionRef: refFor(treatmentEpochB) } as unknown as Parameters<typeof patchLearnSession>[2],
      ).then(() => null, (err: unknown) => (err as Error).message)
      return { state, rebindError }
    })
    expect(compactStateCheck.state?.teachingExecutionRef).toEqual(stampA)
    expect(compactStateCheck.rebindError).toContain('Cannot rebind teachingExecutionRef')

    // 9. Calendar projection handoff, external reconciliation sync, proposal list & reject!
    const session2Id = secondContentJob.studySessionId!
    await owner.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google',
      accessToken: btoa('s4-access-token'),
      refreshToken: btoa('s4-refresh-token'),
      expiresAt: BASE_NOW + 3_600_000,
      timezone: 'UTC',
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.events.owned',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
      learnV2ConsentVersion: 1,
    })

    const fetchMock = vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target.includes('/freeBusy')) {
        return new Response(JSON.stringify({ calendars: { primary: { busy: [] } } }), { status: 200 })
      }
      if (target.includes('/events')) {
        return new Response(JSON.stringify({ etag: '"s4-etag-1"', updated: new Date(BASE_NOW).toISOString() }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const projected = await owner.action(api.learnV2Teaching.projectSession, {
      contract: CONTRACT,
      studySessionId: session2Id,
    })
    expect(projected).toMatchObject({ status: 'ok', projection: { kind: 'projected', studySessionId: session2Id } })

    // Treatment projections appear in learnV2Teaching.listCalendarProjections and NOT in legacy learnV2Calendar.listProjections!
    const treatProjections = await owner.query(api.learnV2Teaching.listCalendarProjections, { contract: CONTRACT })
    expect(treatProjections).toMatchObject({ status: 'available', projections: [{ studySessionId: session2Id, status: 'projected' }] })
    expect(await owner.query(api.learnV2Calendar.listProjections, {})).toEqual([])

    // Record external move -> legacy reconciliation hands off stamped row via scheduler without legacy mutation.
    const { connectionId, externalEventId } = await t.run(async (ctx) => {
      const proj = (await ctx.db.query('calendarProjections')
        .withIndex('by_userId_and_studySessionId', q => q.eq('userId', LEARNER.tokenIdentifier).eq('studySessionId', session2Id))
        .unique())!
      return { connectionId: proj.calendarConnectionId!, externalEventId: proj.externalEventId! }
    })
    const externalChangeArgs = {
      calendarConnectionId: connectionId,
      externalEventId,
      kind: 'moved' as const,
      providerUpdatedAt: BASE_NOW + 60_000,
      proposedStartAt: BASE_NOW + 4 * 3_600_000,
      proposedEndAt: BASE_NOW + 4 * 3_600_000 + 25 * 60_000,
    }
    expect(await t.mutation(internal.learnV2CalendarReconciliation.recordExternalChange, externalChangeArgs)).toBeNull()
    const scheduledHandoff = await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query('_scheduled_functions').collect()
      return jobs.filter(job => job.name.includes('recordTreatmentExternalChange'))
    })
    expect(scheduledHandoff.length).toBeGreaterThanOrEqual(1)
    const proposalId = await t.mutation(internal.learnV2Teaching.recordTreatmentExternalChange, externalChangeArgs)
    expect(proposalId).not.toBeNull()

    // Visible in learnV2Teaching.listCalendarProposals, hidden from legacy learnV2CalendarReconciliation.listProposals!
    const treatProposals = await owner.query(api.learnV2Teaching.listCalendarProposals, { contract: CONTRACT })
    expect(treatProposals).toMatchObject({ status: 'available', proposals: [{ _id: proposalId, kind: 'moved' }] })
    expect(await owner.query(api.learnV2CalendarReconciliation.listProposals, {})).toEqual([])

    const rejected = await owner.mutation(api.learnV2Teaching.rejectCalendarProposal, {
      contract: CONTRACT,
      proposalId: proposalId!,
    })
    expect(rejected).toEqual({ status: 'ok', contract: CONTRACT, result: { resolved: 'rejected' } })

    // 10. Retry failed session content generation without rebinding to Epoch B.
    const leased2Content = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'lease',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: secondContentJob._id,
      expectedRevision: 1,
    })
    if (leased2Content.kind !== 'leased') throw new Error('Expected job 2 lease')
    // Legacy recoverExpiredSessionContentJobs hands off stamped job via scheduler without mutating it directly!
    await t.run(ctx => ctx.db.patch(secondContentJob._id, { leaseExpiresAt: BASE_NOW - 1_000 }))
    const legacyRecover = await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(legacyRecover.recovered).toBe(0)
    expect((await t.run(ctx => ctx.db.get(secondContentJob._id)))?.status).toBe('leased')
    // Treatment recovery recovers job 2 and preserves Epoch A stamp.
    const recoveredContent = await t.mutation(internal.learnV2Teaching.recoverTreatmentSessionContentJob, {
      userId: LEARNER.tokenIdentifier,
      jobId: secondContentJob._id,
    })
    expect(recoveredContent).toEqual({ status: 'recovered' })
    const job2AfterRecovery = (await t.run(ctx => ctx.db.get(secondContentJob._id)))!
    expect(job2AfterRecovery.status).toBe('queued')
    expect(job2AfterRecovery.teachingExecutionRef).toEqual(stampA)

    // Lease & terminalize job 2 to generation_failed so retrySessionContentGeneration can retry it.
    const leased2Again = await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'lease',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: secondContentJob._id,
      expectedRevision: job2AfterRecovery.revision,
    })
    if (leased2Again.kind !== 'leased') throw new Error('Expected second job 2 lease')
    await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
      action: 'terminalize',
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: secondContentJob._id,
      leaseToken: leased2Again.leaseToken,
      expectedRevision: leased2Again.revision,
      reason: 'provider_unavailable',
      sessionStatus: 'generation_failed',
    })
    const session2AfterFail = (await t.run(ctx => ctx.db.get(session2Id)))!
    const retryRes = await owner.mutation(api.learnV2Teaching.retrySessionContentGeneration, {
      contract: CONTRACT,
      studySessionId: session2Id,
      expectedSessionRevision: session2AfterFail.revision,
      idempotencyKey: 's4_retry_session_01',
    })
    expect(retryRes).toMatchObject({ status: 'ok', result: { status: 'pending' } })
    if (retryRes.status !== 'ok') throw new Error('Expected retry job')
    expect((await t.run(ctx => ctx.db.get(retryRes.result.jobId)))?.teachingExecutionRef).toEqual(stampA)

    // 11. Mark expired session missed + reflow future incomplete (must preserve Epoch A across all successor rows, never rebinding!).
    const session2ForMiss = (await t.run(ctx => ctx.db.get(session2Id)))!
    // Advance clock past session 2 end so markStudySessionMissed succeeds.
    vi.setSystemTime((session2ForMiss.scheduledEndAt ?? session2ForMiss.scheduledStartAt) + 60_000)
    const missedRes = await owner.mutation(api.learnV2Teaching.markStudySessionMissed, {
      contract: CONTRACT,
      studySessionId: session2Id,
      expectedSessionRevision: session2ForMiss.revision,
      idempotencyKey: 's4_miss_single_01',
    })
    expect(missedRes).toMatchObject({ status: 'ok', receipt: { _id: session2Id, status: 'missed' } })

    const bulkMissedRes = await owner.mutation(api.learnV2Teaching.markExpiredSessionsMissed, {
      contract: CONTRACT,
      learningVoidId,
      idempotencyKey: 's4_miss_bulk_01',
    })
    expect(bulkMissedRes).toMatchObject({ status: 'ok', receipt: { missedSessionIds: expect.any(Array) } })

    const reflowRes = await owner.mutation(api.learnV2Teaching.reflowFutureIncomplete, {
      contract: CONTRACT,
      studyPlanRevisionId: draftPlanRev2,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 's4_reflow_01',
    })
    expect(reflowRes).toMatchObject({ status: 'ok', receipt: { successorPlanRevisionId: expect.any(String), recordRevision: 1 } })
    if (reflowRes.status !== 'ok' || !reflowRes.receipt.successorPlanRevisionId) throw new Error('Expected reflow successor')
    const successorPlanRevId = reflowRes.receipt.successorPlanRevisionId

    const afterReflow = await t.run(async (ctx) => {
      const successorRev = (await ctx.db.get(successorPlanRevId))!
      const successorSessions = (await ctx.db.query('studySessions')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()).filter(s => s.studyPlanRevisionId === successorPlanRevId)
      const successorJobs = await ctx.db.query('learnJobs')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()
      const receipts = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier))
        .collect()
      return { successorRev, successorSessions, successorJobs, receipts }
    })
    expect(afterReflow.successorRev.teachingExecutionRef).toEqual(stampA)
    expect(afterReflow.successorSessions.length).toBeGreaterThan(0)
    for (const s of afterReflow.successorSessions) expect(s.teachingExecutionRef).toEqual(stampA)
    for (const j of afterReflow.successorJobs) expect(j.teachingExecutionRef).toEqual(stampA)
    for (const r of afterReflow.receipts) expect(r.teachingExecutionRef).toEqual(stampA)
  }, 60_000)
})

describe('D1 Slice 4: legacy guards, pre-conflict ordering, parent mismatch, and cross-arm isolation', () => {
  test('legacy Slice 4 endpoints refuse D-stamped targets BEFORE idempotency fingerprint or revision conflict errors, while baseline works cleanly', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB, baselineEpoch])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    const stampA = refFor(treatmentEpochA)
    const stampB = refFor(treatmentEpochB)

    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const baseline = await setupUser(t, BASELINE_LEARNER, baselineEpoch)

    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Legacy Guard Folder' })
    const baseFolderId = await baseline.mutation(api.folders.createFolder, { name: 'Baseline Folder' })

    // Verify baseline learner operates cleanly on legacy endpoints on the SAME D-capable backend.
    const baseVoid = await baseline.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: baseFolderId,
      title: 'Baseline Void',
      idempotencyKey: 's4_base_void_01',
    })
    const baseBp = await baseline.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: baseVoid._id,
      expectedVoidRevision: 1,
      idempotencyKey: 's4_base_bp_01',
    })
    const baseIntent = await baseline.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: baseBp._id,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Baseline outcome',
      mode: 'understand',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      targetLocalDate: null,
      sessionMinutes: 25,
      idempotencyKey: 's4_base_intent_01',
    })
    expect(baseIntent.blueprintRevisionId).toBe(baseBp._id)

    // Seed a complete D-stamped graph for LEARNER to hammer EVERY legacy Slice 4 endpoint.
    const seeded = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Guarded Void', status: 'plan_review', revision: 5,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Guarded Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 5,
        revision: 1, recordRevision: 5, status: 'accepted', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 5, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_560_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId,
        revision: 1, status: 'published', teachingExecutionRef: stampA, createdAt: BASE_NOW, publishedAt: BASE_NOW,
      })
      const bpJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, type: 'blueprint_generation',
        status: 'queued', revision: 1, idempotencyKey: 's4_stamped_bp_job_key', requestFingerprint: 'orig-fp',
        attempts: 0, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.insert('learnLifecycleReceipts', {
        userId: LEARNER.tokenIdentifier, learningVoidId, idempotencyKey: 's4_stamped_lifecycle_key',
        command: 'configureBlueprintIntent', requestFingerprint: 'orig-lifecycle-fp', revision: 5,
        status: 'map_review', blueprintRevisionId, blueprintRevisionOrdinal: 1, blueprintRecordRevision: 5,
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnPlanCommandReceipts', {
        userId: LEARNER.tokenIdentifier, learningVoidId, idempotencyKey: 's4_stamped_plan_key',
        command: 'createPlanPreview', requestFingerprint: 'orig-plan-fp', response: '{}',
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const connectionId = await ctx.db.insert('calendarConnections', {
        userId: LEARNER.tokenIdentifier, provider: 'google', accessToken: btoa('a'), refreshToken: btoa('r'),
        expiresAt: BASE_NOW + 3_600_000, timezone: 'UTC', status: 'connected', connectedAt: BASE_NOW,
        grantedScopes: ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
        learnV2ConsentVersion: 1,
      })
      const projectionId = await ctx.db.insert('calendarProjections', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connectionId, studySessionId, studyPlanRevisionId,
        pinnedPlanRevision: 1, pinnedSessionRevision: 5, provider: 'google', externalEventId: 'b00000000000000000009',
        status: 'projected', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      // Intentionally stale expectedSessionRevision (1 vs 5) to verify teachingExecutionRef is checked BEFORE stale error!
      const proposalId = await ctx.db.insert('calendarReconciliationProposals', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connectionId, projectionId, kind: 'moved', status: 'open',
        expectedPlanRecordRevision: 1, expectedSessionRevision: 1, expiresAt: BASE_NOW + 3_600_000,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      return { learningVoidId, blueprintRevisionId, studyPlanId, studyPlanRevisionId, studySessionId, sessionContentId, bpJobId, connectionId, projectionId, proposalId }
    })

    // Pre-conflict ordering checks (mismatched idempotency payload + stale revisions must NOT leak conflict errors!):
    await expect(owner.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedBlueprintRecordRevision: 99,
      desiredOutcome: 'Different payload',
      mode: 'apply',
      desiredDepth: 'deep',
      sourcePolicy: 'web_only',
      targetLocalDate: null,
      sessionMinutes: 25,
      idempotencyKey: 's4_stamped_lifecycle_key',
    })).rejects.toThrow('Blueprint revision is unavailable')

    await expect(owner.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedVoidRevision: 99,
      expectedBlueprintRecordRevision: 99,
      idempotencyKey: 's4_stamped_bp_job_key',
    })).rejects.toThrow('Blueprint generation is unavailable')

    await expect(owner.mutation(api.learnV2MapCalibration.replaceDraftMap, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedRecordRevision: 99,
      expectedVoidRevision: 99,
      idempotencyKey: 's4_stamped_lifecycle_key',
      candidate: { version: 'learn-v2.blueprint-candidate.v1', generatorVersion: 'fixture.v1', milestones: [], objectives: [] },
    })).rejects.toThrow('Blueprint revision not found')

    await expect(owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedRecordRevision: 99,
      expectedVoidRevision: 99,
      idempotencyKey: 's4_stamped_lifecycle_key',
    })).rejects.toThrow('Blueprint revision not found')

    await expect(owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedBlueprintRecordRevision: 99,
      expectedVoidRevision: 99,
      idempotencyKey: 's4_stamped_lifecycle_key',
    })).rejects.toThrow('Blueprint revision not found')

    expect(await owner.query(api.learnV2Blueprints.getBlueprintGenerationJob, { jobId: seeded.bpJobId })).toBeNull()
    expect(await owner.query(api.learnV2Blueprints.getBlueprintMap, { blueprintRevisionId: seeded.blueprintRevisionId })).toBeNull()
    expect(await owner.query(api.learnV2Plans.getPlanPreview, { studyPlanRevisionId: seeded.studyPlanRevisionId })).toBeNull()
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: seeded.studySessionId })).toBeNull()

    // Legacy plan endpoints check teachingExecutionRef BEFORE mismatched idempotency fingerprint AND stale revision!
    await expect(owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      expectedVoidRevision: 99,
      expectedBlueprintRecordRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
      schedulingInput: defaultSchedulingInput(),
    })).rejects.toThrow('Learning Void not found')

    await expect(owner.mutation(api.learnV2Plans.editPlanPreview, {
      studyPlanRevisionId: seeded.studyPlanRevisionId,
      expectedPlanRecordRevision: 99,
      expectedVoidRevision: 99,
      expectedBlueprintRecordRevision: 99,
      changeReason: 'availability_changed',
      idempotencyKey: 's4_stamped_plan_key',
      schedulingInput: defaultSchedulingInput(),
    })).rejects.toThrow('Study-plan preview not found')

    await expect(owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: seeded.studyPlanRevisionId,
      expectedVoidRevision: 99,
      expectedPlanRecordRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
    })).rejects.toThrow('Study-plan preview not found')

    await expect(owner.mutation(api.learnV2Plans.markStudySessionMissed, {
      studySessionId: seeded.studySessionId,
      expectedSessionRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
    })).rejects.toThrow('Study Session not found')

    await expect(owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 's4_stamped_plan_key',
    })).rejects.toThrow('Learning Void not found')

    await expect(owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: seeded.studyPlanRevisionId,
      expectedPlanRecordRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
    })).rejects.toThrow('Study-plan revision not found')

    // Legacy session content endpoints check teachingExecutionRef BEFORE fingerprint/revision errors!
    await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: seeded.studySessionId,
      expectedSessionRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
    })).rejects.toThrow('Study session is not retryable')

    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: seeded.studySessionId,
      expectedSessionRevision: 99,
      expectedContentRevision: 99,
      idempotencyKey: 's4_stamped_plan_key',
    })).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })

    await expect(owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
      studySessionId: seeded.studySessionId,
      expectedContentRevision: 99,
    })).rejects.toThrow('Study session is not in progress')

    // Legacy calendar endpoints refuse D-stamped session/proposal BEFORE stale-revision errors!
    await expect(owner.action(api.learnV2Calendar.projectSession, {
      studySessionId: seeded.studySessionId,
    })).rejects.toThrow('Study session not found')

    await expect(owner.mutation(api.learnV2CalendarReconciliation.rejectProposal, {
      proposalId: seeded.proposalId,
    })).rejects.toThrow('Calendar reconciliation proposal not found')

    // Split-stamp / parent disagreement fail-closed: patch studyPlanRevisionId to Epoch B while Void is Epoch A.
    await t.run(ctx => ctx.db.patch(seeded.studyPlanRevisionId, { teachingExecutionRef: stampB }))
    expect(await owner.query(api.learnV2Teaching.getPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: seeded.studyPlanRevisionId,
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnV2Teaching.reflowFutureIncomplete, {
      contract: CONTRACT,
      studyPlanRevisionId: seeded.studyPlanRevisionId,
      expectedPlanRecordRevision: 5,
      idempotencyKey: 's4_split_reflow_01',
    })).toEqual({ status: 'unavailable' })
    expect(await owner.action(api.learnV2Teaching.projectSession, {
      contract: CONTRACT,
      studySessionId: seeded.studySessionId,
    })).toEqual({ status: 'unavailable' })
    expect(await t.mutation(internal.learnV2CalendarReconciliation.recordExternalChange, {
      calendarConnectionId: seeded.connectionId,
      externalEventId: 'b00000000000000000009',
      kind: 'moved',
      providerUpdatedAt: BASE_NOW + 60_000,
      proposedStartAt: BASE_NOW + 3_600_000,
      proposedEndAt: BASE_NOW + 5_400_000,
    })).toBeNull()

    // Background workers MUST NOT corrupt/mutate unsupported or mismatched D-stamped rows!
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.bpJobId, {
        status: 'leased',
        leaseToken: 'expired-split-lease',
        leaseExpiresAt: BASE_NOW - 5_000,
        teachingExecutionRef: stampB, // disagrees with Void/Blueprint Epoch A!
      })
      await ctx.db.patch(seeded.proposalId, { expiresAt: BASE_NOW - 1_000 })
    })
    const bpRecover = await t.mutation(internal.learnV2Blueprints.recoverExpiredBlueprintJobs, {})
    expect(bpRecover).toEqual({ processed: 0 })
    expect((await t.run(ctx => ctx.db.get(seeded.bpJobId)))?.status).toBe('leased')

    // expireProposals skips split-stamped proposal without mutating it!
    const expiredProposals = await t.mutation(internal.learnV2CalendarReconciliation.expireProposals, {})
    expect(expiredProposals).toBe(0)
    expect((await t.run(ctx => ctx.db.get(seeded.proposalId)))?.status).toBe('open')

    // Cross-arm follow-up chaining refusal: unstamped baseline job pointing to D-stamped follow-up job MUST NOT dispatch it!
    const crossArmIds = await t.run(async (ctx) => {
      const followUpId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        studyPlanRevisionId: seeded.studyPlanRevisionId,
        studySessionId: seeded.studySessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 's4_cross_arm_followup',
        attempts: 0,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const baseJobId = await ctx.db.insert('learnJobs', {
        userId: BASELINE_LEARNER.tokenIdentifier,
        learningVoidId: baseVoid._id,
        blueprintRevisionId: baseBp._id,
        type: 'session_content_generation',
        status: 'running',
        revision: 2,
        leaseToken: 's4-cross-arm-lease',
        idempotencyKey: 's4_cross_arm_primary',
        attempts: 1,
        followUpJobId: followUpId,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return { baseJobId, followUpId }
    })
    // Terminalizing the baseline job must NOT touch or schedule the foreign/D-stamped follow-up job.
    await t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: BASELINE_LEARNER.tokenIdentifier,
      jobId: crossArmIds.baseJobId,
      leaseToken: 's4-cross-arm-lease',
      expectedRevision: 2,
      reason: 'provider_unavailable',
      sessionStatus: 'generation_failed',
    })
    const followUpAfter = (await t.run(ctx => ctx.db.get(crossArmIds.followUpId)))!
    expect(followUpAfter.status).toBe('queued')
    expect(followUpAfter.teachingExecutionRef).toEqual(stampA)
  })
})

describe('D1 Slice 4: export withholding, void retention, and account deletion', () => {
  test('personal export withholds teachingExecutionRef across all 7 Slice 4 tables (including learnSessionStates), and retention + account deletion clean them up', async () => {
    const stampA = refFor(treatmentEpochA)
    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Export Retention Folder' })

    const seeded = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Export Void', status: 'active', revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Export Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 1,
        revision: 1, recordRevision: 1, status: 'accepted', teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 2, scheduledStartAt: BASE_NOW, hasCompactState: true, teachingExecutionRef: stampA,
      })
      const sessionStateId = await ctx.db.insert('learnSessionStates', {
        userId: LEARNER.tokenIdentifier, sessionId: studySessionId, sessionCreatedAt: BASE_NOW, fixed: false,
        studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2,
        scheduledStartAt: BASE_NOW, teachingExecutionRef: stampA,
      })
      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId,
        revision: 1, status: 'published', teachingExecutionRef: stampA, createdAt: BASE_NOW, publishedAt: BASE_NOW,
      })
      const planReceiptId = await ctx.db.insert('learnPlanCommandReceipts', {
        userId: LEARNER.tokenIdentifier, learningVoidId, idempotencyKey: 's4_export_receipt',
        command: 'createPlanPreview', requestFingerprint: 'fp', response: '{}',
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId,
        type: 'session_content_generation', status: 'succeeded', revision: 2, idempotencyKey: 's4_export_job',
        attempts: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      return { learningVoidId, studyPlanId, studyPlanRevisionId, studySessionId, sessionStateId, sessionContentId, planReceiptId, jobId }
    })

    // 1. Export withholding across all Slice 4 collections (including learnSessionStates merged via studySessions).
    const authId = await authorizeExport(owner)
    const slice4Collections = ['studyPlans', 'studyPlanRevisions', 'studySessions', 'sessionContent', 'learnPlanCommandReceipts', 'learnJobs'] as const
    const exportedPages: string[] = []
    for (const collection of slice4Collections) {
      const page = await owner.query(api.dataExport.getUserDataPage, {
        authorizationId: authId,
        collection,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page.length, `${collection} should export 1 row`).toBe(1)
      exportedPages.push(JSON.stringify(page))
    }
    const joined = exportedPages.join('\n')
    for (const withheld of ['teachingExecutionRef', LEARN_TEACHING_EXECUTION_REF_VERSION, treatmentEpochA.epochId, treatmentEpochA.digest]) {
      expect(joined, `Export must withhold ${withheld}`).not.toContain(withheld)
    }

    // 2. Retention deletion (deleteFolderFoundation) cleanly deletes all 7 D-stamped Slice 4 rows in bounded batches.
    let hasMore = true
    for (let step = 0; step < 40 && hasMore; step++) {
      const res = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
        userId: LEARNER.tokenIdentifier,
        folderId,
      })
      hasMore = res.hasMore
    }
    expect(hasMore).toBe(false)
    const afterRetention = await t.run(async ctx => ({
      studyPlan: await ctx.db.get(seeded.studyPlanId),
      studyPlanRev: await ctx.db.get(seeded.studyPlanRevisionId),
      studySession: await ctx.db.get(seeded.studySessionId),
      sessionState: await ctx.db.get(seeded.sessionStateId),
      sessionContent: await ctx.db.get(seeded.sessionContentId),
      planReceipt: await ctx.db.get(seeded.planReceiptId),
      job: await ctx.db.get(seeded.jobId),
    }))
    expect(afterRetention).toEqual({
      studyPlan: null,
      studyPlanRev: null,
      studySession: null,
      sessionState: null,
      sessionContent: null,
      planReceipt: null,
      job: null,
    })

    // 3. Account deletion cleanly deletes all 7 D-stamped Slice 4 tables in bounded batches.
    const accountSeeded = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Delete Account Void', status: 'active', revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Delete Account Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 1,
        revision: 1, recordRevision: 1, status: 'accepted', teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 2, scheduledStartAt: BASE_NOW, hasCompactState: true, teachingExecutionRef: stampA,
      })
      const sessionStateId = await ctx.db.insert('learnSessionStates', {
        userId: LEARNER.tokenIdentifier, sessionId: studySessionId, sessionCreatedAt: BASE_NOW, fixed: false,
        studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2,
        scheduledStartAt: BASE_NOW, teachingExecutionRef: stampA,
      })
      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId,
        revision: 1, status: 'published', teachingExecutionRef: stampA, createdAt: BASE_NOW, publishedAt: BASE_NOW,
      })
      const planReceiptId = await ctx.db.insert('learnPlanCommandReceipts', {
        userId: LEARNER.tokenIdentifier, learningVoidId, idempotencyKey: 's4_acct_del_receipt',
        command: 'createPlanPreview', requestFingerprint: 'fp-del', response: '{}',
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId,
        type: 'session_content_generation', status: 'succeeded', revision: 2, idempotencyKey: 's4_acct_del_job',
        attempts: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      return { studyPlanId, studyPlanRevisionId, studySessionId, sessionStateId, sessionContentId, planReceiptId, jobId }
    })

    await t.mutation(internal.accountDeletion.deleteAccountCascade, {
      userId: LEARNER.tokenIdentifier,
    })
    let deletionDone = false
    for (let step = 0; step < 250; step++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId: LEARNER.tokenIdentifier })
      if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') {
        deletionDone = true
        break
      }
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: LEARNER.tokenIdentifier })
    }
    expect(deletionDone).toBe(true)

    const afterAccountDeletion = await t.run(async ctx => ({
      studyPlan: await ctx.db.get(accountSeeded.studyPlanId),
      studyPlanRev: await ctx.db.get(accountSeeded.studyPlanRevisionId),
      studySession: await ctx.db.get(accountSeeded.studySessionId),
      sessionState: await ctx.db.get(accountSeeded.sessionStateId),
      sessionContent: await ctx.db.get(accountSeeded.sessionContentId),
      planReceipt: await ctx.db.get(accountSeeded.planReceiptId),
      job: await ctx.db.get(accountSeeded.jobId),
    }))
    expect(afterAccountDeletion).toEqual({
      studyPlan: null,
      studyPlanRev: null,
      studySession: null,
      sessionState: null,
      sessionContent: null,
      planReceipt: null,
      job: null,
    })
  })
})

describe('D1 Slice 4: Round 1 deep-review hardening regressions (P0-1..P1-5, P2-1..P2-3)', () => {
  test('P0-1: legacy learnV2Mastery and acceptCalibrationSubmission refuse D-stamped rows before conflict checks', async () => {
    useMockRegistry([treatmentEpochA])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    const stampA = refFor(treatmentEpochA)
    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Mastery Guard Folder' })

    const seeded = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Stamped Mastery Void', status: 'active', revision: 4,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 4, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Stamped Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 4,
        revision: 1, recordRevision: 4, status: 'accepted', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'in_progress', revision: 3, scheduledStartAt: BASE_NOW, scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: 'UTC', startedSessionContentRevision: 1, teachingExecutionRef: stampA,
      })
      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId,
        revision: 1, status: 'published', teachingExecutionRef: stampA, createdAt: BASE_NOW, publishedAt: BASE_NOW,
      })
      await ctx.db.patch(studySessionId, { startedSessionContentId: sessionContentId })
      const scoringJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId,
        type: 'mastery_scoring', status: 'leased', revision: 1, idempotencyKey: 's4_stamped_scoring_key',
        requestFingerprint: 'orig-scoring-fp', leaseToken: 'lease-tok-1', leaseExpiresAt: BASE_NOW + 60_000,
        providerMaxRequestBytes: 16_384, attempts: 0, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const expiredScoringJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId,
        type: 'mastery_scoring', status: 'leased', revision: 1, idempotencyKey: 's4_stamped_scoring_expired',
        requestFingerprint: 'orig-expired-fp', leaseToken: 'lease-tok-exp', leaseExpiresAt: BASE_NOW - 10_000,
        attempts: 0, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      return { learningVoidId, blueprintRevisionId, objectiveId, studySessionId, scoringJobId, expiredScoringJobId }
    })

    // acceptCalibrationSubmission refuses D-stamped blueprint/void BEFORE revision conflict error (stale 99 vs 4)!
    await expect(owner.mutation(internal.learnV2MapCalibration.acceptCalibrationSubmission, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      expectedBlueprintRecordRevision: 99,
      expectedVoidRevision: 99,
      response: 'Thermodynamics answer',
      confidence: 3,
      idempotencyKey: 's4_cal_refuse_01',
    })).rejects.toThrow('Blueprint revision not found')

    // Legacy learnV2Mastery scoring mutations refuse D-stamped jobs/sessions with zero writes!
    await expect(t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      studySessionId: seeded.studySessionId,
      expectedSessionRevision: 99,
      expectedContentRevision: 99,
      expectedPlanRecordRevision: 99,
      expectedBlueprintRecordRevision: 99,
      response: 'Different payload to test pre-fingerprint ordering',
      confidence: 3,
      idempotencyKey: 's4_stamped_scoring_key',
    })).rejects.toThrow('Study session not found')

    await expect(t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      studySessionId: seeded.studySessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 4,
      expectedBlueprintRecordRevision: 4,
      response: 'Fresh key against stamped session',
      confidence: 3,
      idempotencyKey: 's4_stamped_scoring_fresh',
    })).rejects.toThrow('Study session not found')

    await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: seeded.scoringJobId,
      leaseToken: 'lease-tok-1',
    })).rejects.toThrow('Mastery scoring lease unavailable')

    await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: seeded.scoringJobId,
      leaseToken: 'lease-tok-1',
      stage: 'provider_dispatch',
    })).rejects.toThrow('Mastery scoring lease unavailable')

    await expect(t.mutation(internal.learnV2Mastery.recordMasteryScoringPayload, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: seeded.scoringJobId,
      leaseToken: 'lease-tok-1',
      requestDigest: `sha256:${'a'.repeat(64)}`,
      requestBytes: 128,
    })).rejects.toThrow('Mastery scoring lease unavailable')

    await t.mutation(internal.learnV2Mastery.finishMasteryScoringFailure, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: seeded.scoringJobId,
      leaseToken: 'lease-tok-1',
      outcome: 'not_dispatched',
    })
    expect((await t.run(ctx => ctx.db.get(seeded.scoringJobId)))?.status).toBe('leased')

    const recovered = await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
    expect(recovered).toEqual({ recovered: 0, blocked: 0 })
    expect((await t.run(ctx => ctx.db.get(seeded.expiredScoringJobId)))?.status).toBe('leased')
  })

  test('P0-2: retention purge routes matching D-stamped follow-ups to treatment worker, blocks mismatches, and recoverExpiredSessionContentJobs checks session stamp', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB])
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
    const stampA = refFor(treatmentEpochA)
    const stampB = refFor(treatmentEpochB)
    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Retention Followup Folder' })

    const ids = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Retention Void', status: 'scheduled', revision: 2,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 2, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Ret Objective',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 1, recordRevision: 2, status: 'accepted', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: LEARNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'ret-src',
        canonicalUrl: 'https://example.test/ret', publicLocator: 'https://example.test/ret', title: 'Ret Source',
      })
      const purgedSourceId = await ctx.db.insert('learnSourceSnapshots', {
        userId: LEARNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://example.test/ret', contentHash: sha256LearnDigest('ret-src-1'), createdAt: BASE_NOW,
      })
      const keptSourceId = await ctx.db.insert('learnSourceSnapshots', {
        userId: LEARNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId,
        revision: 2, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://example.test/ret', contentHash: sha256LearnDigest('ret-src-2'), createdAt: BASE_NOW,
      })
      const s1 = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_560_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const s2 = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 3_600_000, scheduledEndAt: BASE_NOW + 5_100_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const s3 = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 7_200_000, scheduledEndAt: BASE_NOW + 8_700_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const matchingFollowUpId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId: s2,
        type: 'session_content_generation', status: 'queued', revision: 1, idempotencyKey: 'ret_match_followup',
        dispatchSupportingSourceSnapshotIds: [keptSourceId], attempts: 0, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const primaryMatchId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId: s1,
        type: 'session_content_generation', status: 'queued', revision: 1, expectedSessionRevision: 1, idempotencyKey: 'ret_match_primary',
        dispatchSupportingSourceSnapshotIds: [purgedSourceId], followUpJobId: matchingFollowUpId, attempts: 0, teachingExecutionRef: stampA,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const mismatchedFollowUpId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId: s3,
        type: 'session_content_generation', status: 'queued', revision: 1, idempotencyKey: 'ret_mismatch_followup',
        dispatchSupportingSourceSnapshotIds: [keptSourceId], attempts: 0, teachingExecutionRef: stampB, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const primaryMismatchId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId: s1,
        type: 'session_content_generation', status: 'queued', revision: 1, expectedSessionRevision: 1, idempotencyKey: 'ret_mismatch_primary',
        dispatchSupportingSourceSnapshotIds: [purgedSourceId], followUpJobId: mismatchedFollowUpId, attempts: 0, teachingExecutionRef: stampA,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      // Unstamped job pointing to a D-stamped session in leased state -> recoverExpiredSessionContentJobs must NOT requeue to legacy!
      const splitSessionLeasedJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId: s2,
        type: 'session_content_generation', status: 'leased', revision: 2, leaseToken: 'split-lease', leaseExpiresAt: BASE_NOW - 1_000,
        idempotencyKey: 'ret_split_leased', attempts: 1, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      return { purgedSourceId, primaryMatchId, matchingFollowUpId, primaryMismatchId, mismatchedFollowUpId, splitSessionLeasedJobId }
    })

    await t.mutation(internal.learnV2Retention.purgeLegacySourceCopies, {
      userId: LEARNER.tokenIdentifier,
      sourceSnapshotId: ids.purgedSourceId,
      phase: 'jobs',
    })

    const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    const treatmentExec = scheduled.filter(fn => fn.name.includes('executeTreatmentSessionContentGeneration'))
    const legacyExec = scheduled.filter(fn => fn.name.includes('learnV2SessionContent:executeSessionContentGeneration'))
    expect(treatmentExec).toHaveLength(1)
    expect(legacyExec).toHaveLength(0)

    // Split-stamped leased job (unstamped job, D-stamped session) must NOT be mutated/requeued to legacy worker.
    const rec = await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    expect(rec).toEqual({ recovered: 0, blocked: 0 })
    expect((await t.run(ctx => ctx.db.get(ids.splitSessionLeasedJobId)))?.status).toBe('leased')
  })

  test('P1-1, P1-3, P1-4, P1-5, P2-1..P2-3: split-stamped blueprints, calendar guards, carried session content, Canvas start transition, and unavailable non-treatment responses', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB, baselineEpoch])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    const stampA = refFor(treatmentEpochA)
    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)
    const baseline = await setupUser(t, BASELINE_LEARNER, baselineEpoch)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Hardening Folder' })
    const baseFolderId = await baseline.mutation(api.folders.createFolder, { name: 'Base Hardening Folder' })

    // P1-3: baseline account gets status:'unavailable' from listCalendarProjections & listCalendarProposals (never status:'available')!
    expect(await baseline.query(api.learnV2Teaching.listCalendarProjections, { contract: CONTRACT })).toEqual({ status: 'unavailable' })
    expect(await baseline.query(api.learnV2Teaching.listCalendarProposals, { contract: CONTRACT })).toEqual({ status: 'unavailable' })

    // Seed baseline void/blueprint + treatment graph for P1-1, P1-3, P1-4, P1-5, P2-1, P2-2 checks.
    const baseVoid = await baseline.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: baseFolderId, title: 'Baseline Unstamped Void', idempotencyKey: 'r1_base_void',
    })
    const baseBp = await baseline.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: baseVoid._id, expectedVoidRevision: 1, idempotencyKey: 'r1_base_bp',
    })

    // P2-1: versioned handlers return { status: 'unavailable' } (not raw throws!) on non-treatment/missing/deleted-folder targets.
    expect(await baseline.mutation(api.learnV2Teaching.configureBlueprintIntent, {
      contract: CONTRACT, blueprintRevisionId: baseBp._id, expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Test', mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only',
      targetLocalDate: null, sessionMinutes: 25, idempotencyKey: 'r1_non_treat_intent',
    })).toEqual({ status: 'unavailable' })
    expect(await baseline.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT, blueprintRevisionId: baseBp._id, expectedRecordRevision: 1,
      expectedVoidRevision: 1, idempotencyKey: 'r1_non_treat_accept_map',
    })).toEqual({ status: 'unavailable' })
    expect(await baseline.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: CONTRACT, learningVoidId: baseVoid._id, blueprintRevisionId: baseBp._id,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r1_non_treat_plan',
      schedulingInput: defaultSchedulingInput(),
    })).toEqual({ status: 'unavailable' })

    const fixtures = await t.run(async (ctx) => {
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'Split & Reflow Void', status: 'scheduled', revision: 2,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 2, status: 'accepted',
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Hardening Obj',
        capability: 'Apply energy conservation',
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: 'Explain energy conservation.',
          passingScorePercent: 80,
          criteria: [
            { key: 'accuracy', description: 'Accurate statement', weightPercent: 60 },
            { key: 'application', description: 'Applies rule', weightPercent: 40 },
          ],
        },
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: LEARNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'r1-src-key',
        canonicalUrl: 'https://physics.example/r1', publicLocator: 'https://physics.example/r1', title: 'R1 Notes',
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: LEARNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', publicLocator: 'https://physics.example/r1',
        privateLocator: 'https://physics.example/r1', contentHash: sha256LearnDigest('r1-src-key'),
        createdAt: BASE_NOW,
      })
      const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: LEARNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1',
        excerpt: 'Energy is conserved in closed systems.', rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: LEARNER.tokenIdentifier, objectiveId, sourceSnapshotId, coverage: 'strong',
      })
      // P1-1: Unstamped learnJobs pointing to D-stamped learningVoid + blueprint!
      const splitBpJobId = await ctx.db.insert('learnJobs', {
        userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, type: 'blueprint_generation',
        status: 'leased', revision: 2, leaseToken: 'split-bp-lease', leaseExpiresAt: BASE_NOW - 5_000,
        idempotencyKey: 'r1_split_bp_job', attempts: 0, publicSourceAuditStatus: 'not_web', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const oldPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 1, recordRevision: 2, status: 'superseded', timezone: 'UTC', teachingExecutionRef: stampA,
        acceptedAt: BASE_NOW, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const activePlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 2,
        revision: 2, recordRevision: 1, status: 'accepted', parentRevisionId: oldPlanRevId, timezone: 'UTC', teachingExecutionRef: stampA,
        acceptedAt: BASE_NOW, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(studyPlanId, {
        activeRevisionId: activePlanRevId,
        reflowAuthority: {
          headRevisionId: activePlanRevId,
          blueprintRevisionId,
          blueprintRecordRevision: 2,
          ancestors: [{ id: oldPlanRevId, revision: 1, acceptedRecordRevision: 2 }],
        },
      })
      // P1-4: carried session on superseded oldPlanRevId with a live learnPlanWorkPins row!
      const carriedSessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId: oldPlanRevId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 2, scheduledStartAt: BASE_NOW, scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: 'UTC', carriedPlanRevisionId: activePlanRevId, teachingExecutionRef: stampA,
      })
      const workPlanPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: LEARNER.tokenIdentifier, learningVoidId, studyPlanId,
        studyPlanRevisionId: oldPlanRevId, planRevision: 1, planRecordRevision: 1,
        studySessionId: carriedSessionId, teachingExecutionRef: stampA,
      })
      await ctx.db.patch(carriedSessionId, { workPlanPinId })
      const carriedContentId = await ctx.db.insert('sessionContent', {
        userId: LEARNER.tokenIdentifier, studySessionId: carriedSessionId, studyPlanRevisionId: oldPlanRevId,
        blueprintRevisionId, objectiveId, revision: 1, status: 'published', inputDigest: 'sha256:r1-input',
        generatorVersion: 'learn-v2.session-content.v1', teachingExecutionRef: stampA,
        publicSourceSnapshotIds: [sourceSnapshotId], publicSourceAuditStatus: 'web_tracked',
        createdAt: BASE_NOW, publishedAt: BASE_NOW,
      })
      for (const [order, kind] of LEARN_V2_MASTERY_LOOP_BLOCKS.entries()) {
        await ctx.db.insert('sessionContentBlocks', {
          userId: LEARNER.tokenIdentifier, sessionContentId: carriedContentId, order, kind,
          content: `${kind}: Energy is conserved in closed systems.`, claimOrdersJson: '[0]',
        })
      }
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: LEARNER.tokenIdentifier, sessionContentId: carriedContentId, order: 0,
        claim: 'Energy is conserved in closed systems.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.96,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: LEARNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId,
        entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.96,
        conflictStatus: 'clear', evidenceStatus: 'evidence_available',
      })

      // P1-3: EXPIRED open proposal on a D-stamped session -> legacy rejectProposal must throw 'not found', NOT 'expired'!
      const connId = await ctx.db.insert('calendarConnections', {
        userId: LEARNER.tokenIdentifier, provider: 'google', accessToken: btoa('a'), refreshToken: btoa('r'),
        expiresAt: BASE_NOW + 3_600_000, timezone: 'UTC', status: 'connected', connectedAt: BASE_NOW,
        grantedScopes: ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
        learnV2ConsentVersion: 1,
      })
      const projId = await ctx.db.insert('calendarProjections', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, studySessionId: carriedSessionId,
        studyPlanRevisionId: activePlanRevId, pinnedPlanRevision: 2, pinnedSessionRevision: 2, provider: 'google',
        externalEventId: 'b00000000000000000019', status: 'projected', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const expiredPropId = await ctx.db.insert('calendarReconciliationProposals', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, projectionId: projId, kind: 'moved', status: 'open',
        expectedPlanRecordRevision: 1, expectedSessionRevision: 2, expiresAt: BASE_NOW - 1_000,
        createdAt: BASE_NOW - 10_000, updatedAt: BASE_NOW - 10_000,
      })

      // P1-5: D-stamped planned session to verify attachReadySession refuses BEFORE status/revision throws!
      const plannedStampedSessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId: activePlanRevId, primaryObjectiveId: objectiveId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })

      // P2-3: 18 split-stamped expired blueprint jobs ahead of 1 valid ordinary expired blueprint job
      // to verify bounded cron scan does not starve ordinary recovery!
      for (let i = 0; i < 18; i++) {
        await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier, learningVoidId, blueprintRevisionId, type: 'blueprint_generation',
          status: 'leased', revision: 2, leaseToken: `stuck-split-${i}`, leaseExpiresAt: BASE_NOW - 20_000 + i,
          idempotencyKey: `r1_stuck_split_${i}`, attempts: 0, publicSourceAuditStatus: 'not_web', createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
      }
      const ordinaryExpiredBpJobId = await ctx.db.insert('learnJobs', {
        userId: BASELINE_LEARNER.tokenIdentifier, learningVoidId: baseVoid._id, blueprintRevisionId: baseBp._id,
        type: 'blueprint_generation', status: 'leased', revision: 2, leaseToken: 'ord-bp-lease',
        leaseExpiresAt: BASE_NOW - 1_000, idempotencyKey: 'r1_ord_bp_job', attempts: 0, publicSourceAuditStatus: 'not_web',
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })

      return { learningVoidId, blueprintRevisionId, splitBpJobId, oldPlanRevId, activePlanRevId, carriedSessionId, carriedContentId, expiredPropId, plannedStampedSessionId, ordinaryExpiredBpJobId }
    })

    // P1-1 & P2-3: split-stamped blueprint jobs are skipped without mutation AND ordinary job behind them IS recovered!
    expect(await t.mutation(internal.learnV2Blueprints.recoverExpiredBlueprintJobs, {})).toEqual({ processed: 1 })
    expect((await t.run(ctx => ctx.db.get(fixtures.splitBpJobId)))?.status).toBe('leased')
    expect((await t.run(ctx => ctx.db.get(fixtures.ordinaryExpiredBpJobId)))?.status).toBe('queued')
    expect(await owner.query(api.learnV2Blueprints.getBlueprintGenerationJob, { jobId: fixtures.splitBpJobId })).toBeNull()

    // P1-3: expired D-stamped proposal throws 'Calendar reconciliation proposal not found' BEFORE 'expired'!
    await expect(owner.mutation(api.learnV2CalendarReconciliation.rejectProposal, {
      proposalId: fixtures.expiredPropId,
    })).rejects.toThrow('Calendar reconciliation proposal not found')

    // P1-5: legacy attachReadySession returns not_admitted/unavailable BEFORE status/revision conflict on planned D-stamped session
    // even when caller is a baseline/dev account (testing session.teachingExecutionRef pre-conflict guard directly)!
    const baseStampedSessionId = await t.run(async (ctx) => {
      const spId = await ctx.db.insert('studyPlans', {
        userId: BASELINE_LEARNER.tokenIdentifier, learningVoidId: baseVoid._id, revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const sprId = await ctx.db.insert('studyPlanRevisions', {
        userId: BASELINE_LEARNER.tokenIdentifier, studyPlanId: spId, learningVoidId: baseVoid._id,
        blueprintRevisionId: baseBp._id, blueprintRecordRevision: 1, revision: 1, recordRevision: 1,
        status: 'draft', timezone: 'UTC', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const objId = await ctx.db.insert('learnObjectives', {
        userId: BASELINE_LEARNER.tokenIdentifier, blueprintRevisionId: baseBp._id, order: 0, title: 'Base Split Obj',
      })
      const sessId = await ctx.db.insert('studySessions', {
        userId: BASELINE_LEARNER.tokenIdentifier, studyPlanRevisionId: sprId, primaryObjectiveId: objId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      return { spId, sprId, sessId }
    })
    expect(await baseline.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: baseStampedSessionId.sessId,
      expectedSessionRevision: 99,
      idempotencyKey: 'r1_canvas_pre_conflict_01',
    })).toMatchObject({ kind: 'not_admitted', reasonCode: 'unavailable' })
    // P1-5: legacy getPlanPreview hides unstamped revision whose studyPlan root is D-stamped when epochs exist!
    expect(await baseline.query(api.learnV2Plans.getPlanPreview, {
      studyPlanRevisionId: baseStampedSessionId.sprId,
    })).toBeNull()

    // P1-4: carried session content is readable via learnV2Teaching.getSessionContent,
    // attaching Canvas via learnV2Teaching.attachReadySession creates an eligible activity,
    // and startStudySession transitions it to 'started' + emits thread_command_committed & activity_started!
    const carriedRead = await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: fixtures.carriedSessionId,
    })
    expect(carriedRead).toMatchObject({ status: 'available', content: { _id: fixtures.carriedContentId } })

    const attached = await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT,
      studySessionId: fixtures.carriedSessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'r1_attach_carried_01',
    })
    expect(attached).toMatchObject({ status: 'ok', attachment: { kind: 'attached' } })
    if (attached.status !== 'ok') throw new Error('Expected treatment Canvas attachment')
    const attachedThread = (await t.run(ctx => ctx.db.get(attached.attachment.threadId)))!
    const activityDocId = attachedThread.currentActivityId!
    expect((await t.run(ctx => ctx.db.get(activityDocId)))?.status).toBe('eligible')

    const startedCarried = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: fixtures.carriedSessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'r1_start_carried_01',
    })
    expect(startedCarried).toMatchObject({ status: 'ok', result: { status: 'in_progress', sessionContentId: fixtures.carriedContentId } })
    expect((await t.run(ctx => ctx.db.get(activityDocId)))?.status).toBe('started')
    const eventsAfterStart = await t.run(ctx => ctx.db.query('learnActivityEvents')
      .withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', LEARNER.tokenIdentifier).eq('threadId', attached.attachment.threadId))
      .collect())
    expect(eventsAfterStart.some(ev => ev.activityId === activityDocId && ev.eventType === 'thread_command_committed')).toBe(true)
    expect(eventsAfterStart.some(ev => ev.activityId === activityDocId && ev.eventType === 'activity_started')).toBe(true)

    // P2-2: reflowFutureIncomplete rejects archived treatment learningVoid!
    await t.run(ctx => ctx.db.patch(fixtures.learningVoidId, { status: 'archived' }))
    await expect(owner.mutation(api.learnV2Teaching.reflowFutureIncomplete, {
      contract: CONTRACT,
      studyPlanRevisionId: fixtures.activePlanRevId,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'r1_archived_reflow_01',
    })).rejects.toThrow('Learning Void is archived')
  })

  test('Stage A Round 2 regressions: calendar proposal/projection lineage, Session-content job unavailable, and deleted-folder attach', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    const stampA = refFor(treatmentEpochA)
    const stampB = refFor(treatmentEpochB)
    const t = convexTest(schema, modules)
    const owner = await setupUser(t, LEARNER, treatmentEpochA)

    const seeded = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: LEARNER.tokenIdentifier, name: 'R2 Folder', documentCount: 0 })
      const connId = await ctx.db.insert('calendarConnections', {
        userId: LEARNER.tokenIdentifier, provider: 'google', accessToken: btoa('a'), refreshToken: btoa('r'),
        expiresAt: BASE_NOW + 3_600_000, timezone: 'UTC', status: 'connected', connectedAt: BASE_NOW,
        grantedScopes: ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
        learnV2ConsentVersion: 1,
      })

      // 1. Valid same-epoch treatment graph (also used for mismatched projection plan rev & deleted-folder attach).
      const validVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'R2 Valid Void', status: 'scheduled',
        revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const validBpRootId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId: validVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const validBpId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId: validBpRootId, learningVoidId: validVoidId,
        revision: 1, recordRevision: 1, status: 'accepted', teachingExecutionRef: stampA,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(validVoidId, { activeBlueprintRevisionId: validBpId })
      const validObjId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId: validBpId, order: 0, title: 'R2 Obj',
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: 'Explain from evidence.',
          passingScorePercent: 80,
          criteria: [{ key: 'accuracy', description: 'Accurate statement', weightPercent: 100 }],
        },
      })
      const validSpId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId: validVoidId, revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const validPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId: validSpId, learningVoidId: validVoidId,
        blueprintRevisionId: validBpId, blueprintRecordRevision: 1, revision: 1, recordRevision: 1,
        status: 'accepted', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const otherPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId: validSpId, learningVoidId: validVoidId,
        blueprintRevisionId: validBpId, blueprintRecordRevision: 1, revision: 2, recordRevision: 1,
        status: 'draft', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(validSpId, { activeRevisionId: validPlanRevId })
      const validSessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId: validPlanRevId, primaryObjectiveId: validObjId,
        status: 'ready', revision: 2, scheduledStartAt: BASE_NOW - 1_000, scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const validProjId = await ctx.db.insert('calendarProjections', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, studySessionId: validSessionId,
        studyPlanRevisionId: validPlanRevId, pinnedPlanRevision: 1, pinnedSessionRevision: 2, provider: 'google',
        externalEventId: 'b00000000000000000031', status: 'projected', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const validPropId = await ctx.db.insert('calendarReconciliationProposals', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, projectionId: validProjId, kind: 'moved',
        status: 'open', expectedPlanRecordRevision: 1, expectedSessionRevision: 2, expiresAt: BASE_NOW + 3_600_000,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      // P1 + P2-2: projection whose studyPlanRevisionId does not match session.studyPlanRevisionId.
      const mismatchedPlanProjId = await ctx.db.insert('calendarProjections', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, studySessionId: validSessionId,
        studyPlanRevisionId: otherPlanRevId, pinnedPlanRevision: 2, pinnedSessionRevision: 2, provider: 'google',
        externalEventId: 'b00000000000000000032', status: 'projected', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const mismatchedPlanPropId = await ctx.db.insert('calendarReconciliationProposals', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, projectionId: mismatchedPlanProjId, kind: 'moved',
        status: 'open', expectedPlanRecordRevision: 1, expectedSessionRevision: 2, expiresAt: BASE_NOW + 3_600_000,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })

      // 2. P1 + P2-2: split-stamped blueprint (Epoch B on blueprintRevision while void/plan/session carry Epoch A).
      const splitVoidId = await ctx.db.insert('learningVoids', {
        userId: LEARNER.tokenIdentifier, folderId, title: 'R2 Split BP Void', status: 'scheduled',
        revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const splitBpRootId = await ctx.db.insert('learnBlueprints', {
        userId: LEARNER.tokenIdentifier, learningVoidId: splitVoidId, revision: 1, createdAt: BASE_NOW,
      })
      const splitBpId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: LEARNER.tokenIdentifier, blueprintId: splitBpRootId, learningVoidId: splitVoidId,
        revision: 1, recordRevision: 1, status: 'accepted', teachingExecutionRef: stampB,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(splitVoidId, { activeBlueprintRevisionId: splitBpId })
      const splitObjId = await ctx.db.insert('learnObjectives', {
        userId: LEARNER.tokenIdentifier, blueprintRevisionId: splitBpId, order: 0, title: 'R2 Split Obj',
      })
      const splitSpId = await ctx.db.insert('studyPlans', {
        userId: LEARNER.tokenIdentifier, learningVoidId: splitVoidId, revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW,
      })
      const splitPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: LEARNER.tokenIdentifier, studyPlanId: splitSpId, learningVoidId: splitVoidId,
        blueprintRevisionId: splitBpId, blueprintRecordRevision: 1, revision: 1, recordRevision: 1,
        status: 'accepted', timezone: 'UTC', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(splitSpId, { activeRevisionId: splitPlanRevId })
      const splitSessionId = await ctx.db.insert('studySessions', {
        userId: LEARNER.tokenIdentifier, studyPlanRevisionId: splitPlanRevId, primaryObjectiveId: splitObjId,
        status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_860_000,
        timezone: 'UTC', teachingExecutionRef: stampA,
      })
      const splitProjId = await ctx.db.insert('calendarProjections', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, studySessionId: splitSessionId,
        studyPlanRevisionId: splitPlanRevId, pinnedPlanRevision: 1, pinnedSessionRevision: 1, provider: 'google',
        externalEventId: 'b00000000000000000033', status: 'projected', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const splitPropId = await ctx.db.insert('calendarReconciliationProposals', {
        userId: LEARNER.tokenIdentifier, calendarConnectionId: connId, projectionId: splitProjId, kind: 'moved',
        status: 'open', expectedPlanRecordRevision: 1, expectedSessionRevision: 1, expiresAt: BASE_NOW + 3_600_000,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })

      return { folderId, validSessionId, validProjId, validPropId, mismatchedPlanProjId, mismatchedPlanPropId, splitProjId, splitPropId }
    })

    // P1 & P2-2: Only the valid same-epoch, matching-plan-revision projection & proposal are visible; split-stamped
    // blueprint and mismatched studyPlanRevisionId rows are filtered out and refused by rejectCalendarProposal.
    const projectionsRes = await owner.query(api.learnV2Teaching.listCalendarProjections, { contract: CONTRACT })
    expect(projectionsRes.status).toBe('available')
    if (projectionsRes.status !== 'available') throw new Error('Expected available projections')
    expect(projectionsRes.projections.map(p => p._id)).toEqual([seeded.validProjId])

    const proposalsRes = await owner.query(api.learnV2Teaching.listCalendarProposals, { contract: CONTRACT })
    expect(proposalsRes.status).toBe('available')
    if (proposalsRes.status !== 'available') throw new Error('Expected available proposals')
    expect(proposalsRes.proposals.map(p => p._id)).toEqual([seeded.validPropId])

    expect(await owner.mutation(api.learnV2Teaching.rejectCalendarProposal, {
      contract: CONTRACT,
      proposalId: seeded.splitPropId,
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnV2Teaching.rejectCalendarProposal, {
      contract: CONTRACT,
      proposalId: seeded.mismatchedPlanPropId,
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnV2Teaching.rejectCalendarProposal, {
      contract: CONTRACT,
      proposalId: seeded.validPropId,
    })).toEqual({ status: 'ok', contract: CONTRACT, result: { resolved: 'rejected' } })

    // P2-1: runTreatmentSessionContentGeneration returns unavailable without terminalizing on "Session-content job unavailable".
    const actionsCalled: string[] = []
    const fakeActionCtx = {
      runMutation: vi.fn(async (_fn: unknown, args: { action: string }) => {
        actionsCalled.push(args.action)
        if (args.action === 'lease') return { kind: 'leased', leaseToken: 'r2-lease', revision: 2 }
        if (args.action === 'begin') return { kind: 'running', revision: 3 }
        return { kind: 'ok' }
      }),
      runQuery: vi.fn(async () => {
        throw new Error('Session-content job unavailable')
      }),
    } as unknown as ActionCtx
    const actionRes = await runTreatmentSessionContentGeneration(fakeActionCtx, {
      tokenIdentifier: LEARNER.tokenIdentifier,
      jobId: '10001learnJobs' as Id<'learnJobs'>,
      expectedRevision: 1,
    })
    expect(actionRes).toEqual({ status: 'unavailable' })
    expect(actionsCalled).toEqual(['lease', 'begin'])

    // P2-3: Deleting the owning folder causes learnV2Teaching.attachReadySession to return { status: 'unavailable' } instead of throwing.
    await t.run(ctx => ctx.db.delete(seeded.folderId))
    expect(await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT,
      studySessionId: seeded.validSessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'r2_attach_deleted_folder_01',
    })).toEqual({ status: 'unavailable' })
  })

  test('routes treatment session content generation via R2/R4 open-weight slots without legacy LEARN_V2_SESSION_CONTENT_MODEL when LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true (#820)', async () => {
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    const assessmentRubric = {
      version: 'learn-v2.assessment.v1' as const,
      kind: 'machine_checkable' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Explain the principle clearly.',
      passingScorePercent: 80 as const,
      criteria: [{ key: 'accuracy', description: 'States the exact principle.', weightPercent: 100 }],
    }
    const candidatePayload = {
      version: 'learn-v2.session-content.v1',
      generatorVersion: 'treatment-open-weight-test',
      assessmentRubric,
      blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
        order,
        kind,
        content: `${kind} grounded text`,
        claimOrders: [0],
      })),
      claims: [{ order: 0, claim: 'Grounded statement.', supportSourceSnapshotIds: ['source-001'] }],
    }
    const verifierPayload = {
      version: 'learn-v2.entailment.v2',
      decisions: [{
        claimOrder: 0,
        sourceSnapshotId: 'snap-treatment-1',
        sourceExcerptId: 'excerpt-treatment-1',
        decision: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      }],
    }

    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'treatment-r2-gen',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 300, completion_tokens: 600, total_tokens: 900, cost: 0.0003 },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'treatment-r4-ver',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(verifierPayload) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300, cost: 0.0001 },
      }), { status: 200 }))

    const mutationCalls: Array<Record<string, unknown>> = []
    const fakeActionCtx = {
      runMutation: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
        mutationCalls.push(args)
        if (args.action === 'lease') return { kind: 'leased', leaseToken: 'ow-lease', revision: 2 }
        if (args.action === 'begin') return { kind: 'running', revision: 3 }
        if (args.action === 'commit') return { kind: 'ready', sessionContentId: 'sc-1' }
        return { kind: 'ok' }
      }),
      runQuery: vi.fn(async () => ({
        kind: 'provider',
        providerEnabled: true,
        model: null,
        objective: {
          title: 'Conservation of Momentum',
          capability: 'Apply conservation of linear momentum',
          assessmentRubric,
        },
        sources: [{
          alias: 'source-001',
          sourceSnapshotId: 'snap-treatment-1' as Id<'learnSourceSnapshots'>,
          sourceExcerptId: 'excerpt-treatment-1' as Id<'learnSourceExcerpts'>,
          excerpt: 'Momentum is conserved in isolated collisions.',
        }],
      })),
    } as unknown as ActionCtx

    try {
      const result = await runTreatmentSessionContentGeneration(fakeActionCtx, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: '10002learnJobs' as Id<'learnJobs'>,
        expectedRevision: 1,
      })
      expect(result).toEqual({ status: 'ready' })
      expect(fetchMock).toHaveBeenCalledTimes(2)

      const genInit = fetchMock.mock.calls[0]?.[1]
      const genHeaders = genInit?.headers as Record<string, string>
      const genBody = JSON.parse(String(genInit?.body)) as {
        model: string
        max_tokens: number
        reasoning?: { enabled: boolean }
        provider?: { data_collection?: string, order?: string[], allow_fallbacks?: boolean }
      }
      expect(genHeaders['cf-aig-collect-log-payload']).toBe('false')
      expect(genBody.model).toBe('mistralai/mistral-small-2603')
      expect(genBody.max_tokens).toBe(4096)
      expect(genBody.reasoning).toEqual({ enabled: false })
      expect(genBody.provider).toMatchObject({ data_collection: 'deny', order: ['Mistral'], allow_fallbacks: false })

      const verInit = fetchMock.mock.calls[1]?.[1]
      const verHeaders = verInit?.headers as Record<string, string>
      const verBody = JSON.parse(String(verInit?.body)) as {
        model: string
        max_tokens: number
        reasoning?: { enabled: boolean }
        provider?: { data_collection?: string, zdr?: boolean, order?: string[], allow_fallbacks?: boolean }
      }
      expect(verHeaders['cf-aig-collect-log-payload']).toBe('false')
      expect(verBody.model).toBe('mistralai/mistral-small-2603')
      expect(verBody.max_tokens).toBe(16384)
      expect(verBody.reasoning).toEqual({ enabled: false })
      expect(verBody.provider).toMatchObject({ data_collection: 'deny', zdr: true, order: ['Mistral'], allow_fallbacks: false })

      const markDispatchCall = mutationCalls.find(call => call.action === 'mark_dispatch')
      expect(markDispatchCall?.providerModel).toBe('mistralai/mistral-small-2603')
      const markVerifierCall = mutationCalls.find(call => call.action === 'mark_verifier_dispatch')
      expect(markVerifierCall?.verifierModel).toBe('mistralai/mistral-small-2603')

      // Verify real Convex mutation transitionTreatmentSessionContentJob persists providerModel & verifierModel to learnJobs
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      const stampA = refFor(treatmentEpochA)
      const t = convexTest(schema, modules)
      await setupUser(t, LEARNER, treatmentEpochA)
      const persistedJobId = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: LEARNER.tokenIdentifier, name: 'Treatment OW Folder', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: LEARNER.tokenIdentifier, folderId, title: 'Treatment OW Void', status: 'scheduled',
          revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        const bpRootId = await ctx.db.insert('learnBlueprints', { userId: LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: BASE_NOW })
        const bpId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: LEARNER.tokenIdentifier, blueprintId: bpRootId, learningVoidId: voidId, revision: 1, recordRevision: 1,
          status: 'accepted', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        const objId = await ctx.db.insert('learnObjectives', {
          userId: LEARNER.tokenIdentifier,
          blueprintRevisionId: bpId,
          order: 0,
          title: 'Obj',
          capability: 'Apply conservation of linear momentum',
          assessmentContract: assessmentRubric,
        })
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: voidId,
          origin: 'user_url',
          externalKey: 'treatment-ow-src',
          canonicalUrl: 'https://example.edu/momentum',
          publicLocator: 'https://example.edu/momentum',
          title: 'Momentum Notes',
        })
        const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: voidId,
          blueprintRevisionId: bpId,
          sourceIdentityId: identityId,
          revision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          conflictStatus: 'clear',
          rightsStatus: 'permitted',
          privateLocator: 'https://example.edu/momentum',
          contentHash: sha256LearnDigest('treatment-ow-src'),
          createdAt: BASE_NOW,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: LEARNER.tokenIdentifier,
          objectiveId: objId,
          sourceSnapshotId: snapshotId,
          coverage: 'strong',
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: LEARNER.tokenIdentifier,
          sourceSnapshotId: snapshotId,
          locator: 'page:1',
          rightsStatus: 'permitted',
          excerpt: 'Momentum is conserved in isolated collisions.',
        })
        const spId = await ctx.db.insert('studyPlans', { userId: LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW })
        const planRevId = await ctx.db.insert('studyPlanRevisions', {
          userId: LEARNER.tokenIdentifier, studyPlanId: spId, learningVoidId: voidId, blueprintRevisionId: bpId,
          blueprintRecordRevision: 1, revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
          teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        await ctx.db.patch(spId, { activeRevisionId: planRevId })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpId })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: LEARNER.tokenIdentifier, studyPlanRevisionId: planRevId, primaryObjectiveId: objId,
          status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_860_000,
          timezone: 'UTC', teachingExecutionRef: stampA,
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId: bpId,
          studyPlanRevisionId: planRevId, studySessionId: sessionId, type: 'session_content_generation',
          status: 'running', revision: 2, leaseToken: 'real-tx-lease', leaseExpiresAt: Date.now() + 60_000,
          idempotencyKey: 'real-tx-ow-job', inputDigest: 'sha256:real-tx', expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1, attempts: 1,
          dispatchSupportingSourceSnapshotIds: [snapshotId],
          providerEnabled: true, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        return { jobId, voidId, bpId, planRevId, sessionId, snapshotId }
      })
      const unmarkedInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: persistedJobId.jobId,
        leaseToken: 'real-tx-lease',
        expectedRevision: 2,
      })
      expect(unmarkedInput).toMatchObject({ kind: 'provider', providerEnabled: true, model: null })
      expect(unmarkedInput && 'modelRoutingVersion' in unmarkedInput ? unmarkedInput.modelRoutingVersion : undefined).toBeUndefined()

      const liveR2Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true }))
      const liveR4Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: '', enabled: true }))
      expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: persistedJobId.jobId,
        leaseToken: 'real-tx-lease',
        expectedRevision: 2,
        providerModel: liveR2Snap.model,
        dispatchRouteSnapshotR2: liveR2Snap,
        dispatchProtocolVersion: 2,
      })).toEqual({ kind: 'ok' })
      expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'record_response',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: persistedJobId.jobId,
        leaseToken: 'real-tx-lease',
        expectedRevision: 2,
        providerResponseId: 'gen-treat-routed-c1-1',
        providerResponseModel: liveR2Snap.model,
      })).toEqual({ kind: 'ok' })
      expect(await t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_verifier_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: persistedJobId.jobId,
        leaseToken: 'real-tx-lease',
        expectedRevision: 2,
        verifierModel: liveR4Snap.model,
        verifierRouted: true,
        dispatchRouteSnapshotR4: liveR4Snap,
        dispatchProtocolVersion: 2,
      })).toEqual({ kind: 'ok' })
      const persistedJob = await t.run(ctx => ctx.db.get(persistedJobId.jobId))
      expect(persistedJob?.providerModel).toBe('mistralai/mistral-small-2603')
      expect(persistedJob?.modelRoutingVersion).toBe('learn-model-routing.v1')
      expect(persistedJob?.verifierModel).toBe('mistralai/mistral-small-2603')

      const routedInput = await t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: persistedJobId.jobId,
        leaseToken: 'real-tx-lease',
        expectedRevision: 2,
      })
      expect(routedInput).toMatchObject({
        kind: 'provider',
        providerEnabled: true,
        model: 'mistralai/mistral-small-2603',
        modelRoutingVersion: 'learn-model-routing.v1',
      })

      // Rolled-back routed treatment job fails closed via registered action with zero provider calls
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
      const rolledBackJobId = await t.run(async (ctx) => {
        await ctx.db.patch(persistedJobId.jobId, { status: 'failed', terminalReason: 'superseded', updatedAt: Date.now() })
        return await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: persistedJobId.voidId,
          blueprintRevisionId: persistedJobId.bpId,
          studyPlanRevisionId: persistedJobId.planRevId,
          studySessionId: persistedJobId.sessionId,
          type: 'session_content_generation',
          status: 'queued',
          revision: 1,
          idempotencyKey: 'real-tx-ow-rollback-job',
          inputDigest: 'sha256:real-tx-rollback',
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1,
          attempts: 0,
          dispatchSupportingSourceSnapshotIds: [persistedJobId.snapshotId],
          providerEnabled: true,
          providerModel: 'mistralai/mistral-small-2603',
          modelRoutingVersion: 'learn-model-routing.v1',
          teachingExecutionRef: stampA,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
        })
      })
      fetchMock.mockClear()
      const rollbackResult = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: rolledBackJobId,
        expectedRevision: 1,
      })
      expect(rollbackResult).toEqual({ status: 'generation_failed' })
      expect(fetchMock).not.toHaveBeenCalled()
      const failedRollbackJob = await t.run(ctx => ctx.db.get(rolledBackJobId))
      expect(failedRollbackJob?.terminalReason).toBe('provider_unavailable')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('carries Phase D context, frozen providerRequestDigest, byte limits, route snapshot, and R4 model identity checks end-to-end through treatment entrypoint and preserves off-mode parity (#829)', async () => {
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    const assessmentRubric = {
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

    const buildPhaseDV2Surface = (spec: {
      role: LearnTeachingSurfaceRole
      targetObjectiveAlias: string
      caseAlias: string | null
      claimOrders: number[]
      body: LearnRichContentBody
      comparisonGuide?: LearnV2ComparisonGuideMetadata | null
      fadedPractice?: LearnV2FadedPracticeMetadata | null
    }) => {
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
        claimOrders: spec.claimOrders,
        body: spec.body,
        canonicalText,
        canonicalTextDigest: sha256LearnDigest(canonicalText),
        ranges: [{
          startCodeUnit: 0,
          endCodeUnit: canonicalText.length,
          kind: 'assertion' as const,
          claimOrders: spec.claimOrders,
        }],
        comparisonGuide,
        fadedPractice,
        t1Attribution: null,
      }
    }

    const makeBody = (source: string, claimOrders: number[]): LearnRichContentBody => ({
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown', source, claimOrders }],
    })

    const buildTreatmentV2Candidate = (primaryObjectiveAlias: string, primarySourceAlias: string, tag: string) => {
      const finalStepSummary = `Divide combined momentum 18 kg m/s by 6 kg total mass to obtain 3 m/s (${tag}).`
      return {
        version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
        proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
        generatorVersion: 'learn-v2.session-content-generator.v2',
        purpose: 'first_lesson' as const,
        workload: 'standard' as const,
        primaryObjectiveId: primaryObjectiveAlias,
        retrievalState: { status: 'not_applicable_no_prior_teaching' as const, briefMarker: 'no_prior_target' as const },
        teachingAvailability: 't0_backed' as const,
        assessmentEligibility: 'eligible_t0' as const,
        assessmentRubric,
        surfaces: [
          buildPhaseDV2Surface({
            role: 'prediction_prompt',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: null,
            claimOrders: [0],
            body: makeBody(`Predict how total momentum behaves when two carts lock together (${tag}).`, [0]),
          }),
          buildPhaseDV2Surface({
            role: 'prediction_guide',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: null,
            claimOrders: [1],
            body: makeBody(`Reference comparison: total momentum before impact equals total momentum after coupling (${tag}).`, [1]),
            comparisonGuide: {
              feedbackMode: 'reference_comparison',
              evaluationStatus: 'not_evaluated',
              essentialPoints: [`Sum initial momenta before dividing by combined mass (${tag}).`],
            },
          }),
          buildPhaseDV2Surface({
            role: 'explanation_body',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: null,
            claimOrders: [0],
            body: makeBody(`In an isolated collision (${tag}), internal impulses cancel so total momentum remains invariant.`, [0]),
          }),
          buildPhaseDV2Surface({
            role: 'worked_example_body',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: 'case_worked_a',
            claimOrders: [0],
            body: makeBody(`Worked Case A (${tag}): A 2 kg trolley at 5 m/s couples with a stationary 3 kg trolley for 2 m/s final velocity.`, [0]),
          }),
          buildPhaseDV2Surface({
            role: 'practice_prompt',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: 'case_practice_p',
            claimOrders: [0],
            body: makeBody(`Faded Practice P (${tag}): A 4 kg sled at 4.5 m/s links with a 2 kg resting sled; Step 1 gives 18 kg m/s, Step 2 gives 6 kg. Complete Step 3.`, [0]),
            fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
          }),
          buildPhaseDV2Surface({
            role: 'practice_guide',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: 'case_practice_p',
            claimOrders: [1],
            body: makeBody(`Practice Guide (${tag}): Confirm Step 3. ${finalStepSummary}`, [1]),
            comparisonGuide: {
              feedbackMode: 'reference_comparison',
              evaluationStatus: 'not_evaluated',
              essentialPoints: [finalStepSummary],
            },
            fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
          }),
          buildPhaseDV2Surface({
            role: 'independent_application_prompt',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: 'case_app_b',
            claimOrders: [0],
            body: makeBody(`Independent Application B (${tag}): A 500 kg pod drifting at 1.6 m/s latches onto a 300 kg satellite at rest. Compute coupled speed and boundary condition.`, [0]),
          }),
          buildPhaseDV2Surface({
            role: 'teach_back_prompt',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: null,
            claimOrders: [0],
            body: makeBody(`Teach-back (${tag}): Summarize when momentum conservation fails across a system boundary.`, [0]),
          }),
          buildPhaseDV2Surface({
            role: 'teach_back_guide',
            targetObjectiveAlias: primaryObjectiveAlias,
            caseAlias: null,
            claimOrders: [1],
            body: makeBody(`Teach-back reference (${tag}): Momentum changes only when an unbalanced external net force acts.`, [1]),
            comparisonGuide: {
              feedbackMode: 'reference_comparison',
              evaluationStatus: 'not_evaluated',
              essentialPoints: [`External unbalanced net force breaks system momentum conservation (${tag}).`],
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
            claim: `Sum initial momenta before dividing by combined mass (${tag}).`,
            provenanceTier: 'T0_accepted_evidence' as const,
            evidenceGroup: 'primary' as const,
            targetObjectiveId: primaryObjectiveAlias,
            supportSourceSnapshotIds: [primarySourceAlias],
            t1Attribution: null,
          },
        ],
        remediationManifest: null,
      }
    }

    const buildPassingV2VerifierJson = (rawBody: string) => {
      const wire = JSON.parse(rawBody) as { messages: Array<{ role: string, content: string }> }
      const userPayload = JSON.parse(wire.messages[1]!.content) as {
        surfaceManifestDigest: string
        entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
        surfaces: Array<{ surfaceId: string, role: string, canonicalTextDigest: string }>
        applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
      }
      return JSON.stringify({
        version: LEARN_V2_PROSE_COVERAGE_VERSION,
        surfaceManifestDigest: userPayload.surfaceManifestDigest,
        entailmentDecisions: userPayload.entailmentPairs.map(pair => ({
          claimOrder: pair.claimOrder,
          sourceAlias: pair.sourceAlias,
          excerptAlias: pair.excerptAlias,
          excerptDigest: pair.excerptDigest,
          decision: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.96,
        })),
        surfaceVerdicts: userPayload.surfaces.map(surface => ({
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

    const seedQueuedPhaseDTreatmentJob = async (suffix: string) => {
      const stampA = refFor(treatmentEpochA)
      const t = convexTest(schema, modules)
      await setupUser(t, LEARNER, treatmentEpochA)
      const ids = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: LEARNER.tokenIdentifier, name: `PhaseD Treat Folder ${suffix}`, documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: LEARNER.tokenIdentifier, folderId, title: `PhaseD Treat Void ${suffix}`, status: 'scheduled',
          revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        const bpRootId = await ctx.db.insert('learnBlueprints', { userId: LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: BASE_NOW })
        const bpId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: LEARNER.tokenIdentifier, blueprintId: bpRootId, learningVoidId: voidId, revision: 1, recordRevision: 1,
          status: 'accepted', teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        const milestoneId = await ctx.db.insert('learnMilestones', {
          userId: LEARNER.tokenIdentifier,
          blueprintRevisionId: bpId,
          order: 0,
          title: 'Momentum Milestone',
        })
        const objId = await ctx.db.insert('learnObjectives', {
          userId: LEARNER.tokenIdentifier,
          blueprintRevisionId: bpId,
          milestoneId,
          order: 0,
          title: 'Conservation of Linear Momentum',
          capability: 'Compute post-collision velocities in isolated collisions using total momentum conservation.',
          estimatedMinutes: 30,
          depth: 'working',
          coverage: 'strong',
          assessmentContract: assessmentRubric,
        })
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: voidId,
          origin: 'user_url',
          externalKey: `phase-d-treat-src-${suffix}`,
          canonicalUrl: `https://example.edu/momentum-${suffix}`,
          publicLocator: `https://example.edu/momentum-${suffix}`,
          title: 'Momentum Notes',
        })
        const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: LEARNER.tokenIdentifier,
          learningVoidId: voidId,
          blueprintRevisionId: bpId,
          sourceIdentityId: identityId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          conflictStatus: 'clear',
          rightsStatus: 'permitted',
          privateLocator: `https://example.edu/momentum-${suffix}`,
          contentHash: sha256LearnDigest(`phase-d-treat-src-${suffix}`),
          createdAt: BASE_NOW,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: LEARNER.tokenIdentifier,
          objectiveId: objId,
          sourceSnapshotId: snapshotId,
          coverage: 'strong',
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: LEARNER.tokenIdentifier,
          sourceSnapshotId: snapshotId,
          locator: 'page:1',
          rightsStatus: 'permitted',
          excerpt: 'Total linear momentum remains conserved in an isolated system when net external force is zero. Sum initial momenta before dividing by combined mass.',
        })
        const spId = await ctx.db.insert('studyPlans', { userId: LEARNER.tokenIdentifier, learningVoidId: voidId, revision: 1, teachingExecutionRef: stampA, createdAt: BASE_NOW })
        const planRevId = await ctx.db.insert('studyPlanRevisions', {
          userId: LEARNER.tokenIdentifier, studyPlanId: spId, learningVoidId: voidId, blueprintRevisionId: bpId,
          blueprintRecordRevision: 1, revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC',
          teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        await ctx.db.patch(spId, { activeRevisionId: planRevId })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpId })
        await ctx.db.insert('learnAssessmentCatalogs', {
          userId: LEARNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          catalogRevision: 1,
          historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'learn-v2.history-basis.v1',
          historyCoverageWatermark: `wm-treat-${suffix}`,
          instrumentationEpoch: 'epoch-2026-treat-829',
          measurementCapability: { enabled: false },
          createdAt: BASE_NOW - 10_000,
        })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: LEARNER.tokenIdentifier, studyPlanRevisionId: planRevId, primaryObjectiveId: objId,
          status: 'planned', revision: 1, scheduledStartAt: BASE_NOW + 60_000, scheduledEndAt: BASE_NOW + 1_860_000,
          timezone: 'UTC', teachingExecutionRef: stampA,
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: LEARNER.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId: bpId,
          studyPlanRevisionId: planRevId, studySessionId: sessionId, type: 'session_content_generation',
          status: 'queued', revision: 1, idempotencyKey: `phase-d-treat-job-${suffix}`,
          inputDigest: `sha256:queued-${suffix}`, expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1, attempts: 0,
          dispatchSupportingSourceSnapshotIds: [snapshotId],
          providerEnabled: true, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
        })
        return { jobId, sessionId, snapshotId }
      })
      return { t, ids, stampA }
    }

    useMockRegistry([treatmentEpochA])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }

    const fetchMock = vi.spyOn(globalThis, 'fetch')
    try {
      // 1. End-to-end queued -> published Phase D treatment execution with mid-flight R2/R4 env mutation + R4 dated alias
      const happy = await seedQueuedPhaseDTreatmentJob('happy-829')
      fetchMock
        .mockImplementationOnce(async (_url, init) => {
          vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
          const wire = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
          const payload = JSON.parse(wire.messages[1]!.content) as {
            brief: { goal: { primaryObjective: { alias: string } } }
            primarySources: Array<{ alias: string }>
          }
          return new Response(JSON.stringify({
            id: 'treat-phased-gen-829',
            model: 'mistralai/mistral-small-2603',
            choices: [{
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify(buildTreatmentV2Candidate(
                  payload.brief.goal.primaryObjective.alias,
                  payload.primarySources[0]!.alias,
                  'treat829',
                )),
              },
              finish_reason: 'stop',
            }],
            usage: { prompt_tokens: 400, completion_tokens: 800, total_tokens: 1200, cost: 0.0005 },
          }), { status: 200 })
        })
        .mockImplementationOnce(async (_url, init) => {
          vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', 'openai/gpt-4o-mini')
          return new Response(JSON.stringify({
            id: 'treat-phased-ver-829',
            model: 'mistralai/mistral-small-2603-20260317',
            choices: [{
              index: 0,
              message: { role: 'assistant', content: buildPassingV2VerifierJson(String(init?.body)) },
              finish_reason: 'stop',
            }],
            usage: { prompt_tokens: 250, completion_tokens: 150, total_tokens: 400, cost: 0.0002 },
          }), { status: 200 })
        })

      const happyRes = await happy.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: happy.ids.jobId,
        expectedRevision: 1,
      })
      const happyJob = (await happy.t.run(ctx => ctx.db.get(happy.ids.jobId)))!
      expect({ res: happyRes, terminalReason: happyJob.terminalReason }).toEqual({ res: { status: 'ready' }, terminalReason: undefined })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(happyJob.status).toBe('succeeded')
      expect(happyJob.providerRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(happyJob.verifierRequestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(happyJob.providerRequestBytes).toBeGreaterThan(0)
      expect(happyJob.providerMaxRequestBytes).toBeGreaterThan(0)
      expect(happyJob.providerMaxResponseBytes).toBeGreaterThan(0)
      expect(happyJob.providerTimeoutMs).toBeGreaterThan(0)
      expect(happyJob.dispatchRouteSnapshot?.r2).toMatchObject({
        mode: 'open_weight_default',
        slot: 'R2_session_content',
        model: 'mistralai/mistral-small-2603',
      })
      expect(happyJob.dispatchRouteSnapshot?.r4).toMatchObject({
        mode: 'open_weight_default',
        slot: 'R4_entailment_verifier',
        model: 'mistralai/mistral-small-2603',
      })
      expect(happyJob.verifierModel).toBe('mistralai/mistral-small-2603')
      expect(happyJob.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')

      const happyContent = await happy.t.run(ctx => ctx.db.query('sessionContent').collect())
      expect(happyContent).toHaveLength(1)
      expect(happyContent[0]?.contentVersion).toBe(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION)
      expect(happyContent[0]?.teachingExecutionRef).toEqual(happy.stampA)
      expect(happyContent[0]?.modelRoutingVersion).toBe('learn-model-routing.v1')

      // 2. Unexpected R4 verifier model substitution in Phase D treatment path fails closed
      vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
      vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
      fetchMock.mockReset()
      const subst = await seedQueuedPhaseDTreatmentJob('subst-829')
      fetchMock
        .mockImplementationOnce(async (_url, init) => {
          const wire = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
          const payload = JSON.parse(wire.messages[1]!.content) as {
            brief: { goal: { primaryObjective: { alias: string } } }
            primarySources: Array<{ alias: string }>
          }
          return new Response(JSON.stringify({
            id: 'treat-phased-subst-gen-829',
            model: 'mistralai/mistral-small-2603',
            choices: [{
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify(buildTreatmentV2Candidate(
                  payload.brief.goal.primaryObjective.alias,
                  payload.primarySources[0]!.alias,
                  'treatsubst829',
                )),
              },
              finish_reason: 'stop',
            }],
          }), { status: 200 })
        })
        .mockImplementationOnce(async (_url, init) => new Response(JSON.stringify({
          id: 'treat-phased-subst-ver-829',
          model: 'openai/gpt-4o-mini',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: buildPassingV2VerifierJson(String(init?.body)) },
            finish_reason: 'stop',
          }],
        }), { status: 200 }))

      const substRes = await subst.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: subst.ids.jobId,
        expectedRevision: 1,
      })
      expect(substRes).toEqual({ status: 'generation_failed' })
      const substJob = (await subst.t.run(ctx => ctx.db.get(subst.ids.jobId)))!
      expect(substJob.status).toBe('failed')
      expect(substJob.terminalReason).toBe('prose_coverage_unverified')
      expect(substJob.verifierModel).toBe('mistralai/mistral-small-2603')
      expect(substJob.verifierObservedModel).toBeUndefined()
      expect(await subst.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // 2b. Routed v1 treatment R4 verifier unexpected model substitution also fails closed
      registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
      fetchMock.mockReset()
      const v1Subst = await seedQueuedPhaseDTreatmentJob('v1-subst-829')
      const v1CandidatePayload = {
        version: 'learn-v2.session-content.v1',
        generatorVersion: 'treatment-v1-subst-test',
        assessmentRubric,
        blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
          order,
          kind,
          content: `${kind} grounded text`,
          claimOrders: [0],
        })),
        claims: [{ order: 0, claim: 'Total linear momentum remains conserved.', supportSourceSnapshotIds: ['source-001'] }],
      }
      const v1ExcerptId = (await v1Subst.t.run(ctx => ctx.db.query('learnSourceExcerpts').first()))!._id
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({
          id: 'treat-v1-subst-gen-829',
          model: 'mistralai/mistral-small-2603',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(v1CandidatePayload) }, finish_reason: 'stop' }],
        }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          id: 'treat-v1-subst-ver-829',
          model: 'openai/gpt-4o-mini',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.entailment.v2',
                decisions: [{
                  claimOrder: 0,
                  sourceSnapshotId: String(v1Subst.ids.snapshotId),
                  sourceExcerptId: String(v1ExcerptId),
                  decision: 'entailed',
                  verifierVersion: 'learn-v2.entailment.v2',
                  confidence: 0.96,
                }],
              }),
            },
            finish_reason: 'stop',
          }],
        }), { status: 200 }))

      const v1SubstRes = await v1Subst.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: v1Subst.ids.jobId,
        expectedRevision: 1,
      })
      expect(v1SubstRes).toEqual({ status: 'generation_failed' })
      const v1SubstJob = (await v1Subst.t.run(ctx => ctx.db.get(v1Subst.ids.jobId)))!
      expect(v1SubstJob.status).toBe('failed')
      expect(v1SubstJob.terminalReason).toBe('entailment_verification_failed')
      expect(v1SubstJob.verifierModel).toBe('mistralai/mistral-small-2603')
      expect(v1SubstJob.verifierObservedModel).toBeUndefined()
      expect(await v1Subst.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // 3. Off-mode parity when APPROVED_LEARN_TEACHING_EPOCHS is empty: returns unavailable/null with zero writes or provider calls
      resetRegistry()
      fetchMock.mockReset()
      const offSeed = await seedQueuedPhaseDTreatmentJob('off-829')
      expect(await offSeed.t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: offSeed.ids.jobId,
        leaseToken: 'unused-lease',
        expectedRevision: 1,
      })).toBeNull()
      expect(await offSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: offSeed.ids.jobId,
        expectedRevision: 1,
      })).toEqual({ kind: 'unavailable' })
      expect(await offSeed.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: offSeed.ids.jobId,
        expectedRevision: 1,
      })).toEqual({ status: 'unavailable' })
      expect(fetchMock).not.toHaveBeenCalled()
      const untouchedJob = (await offSeed.t.run(ctx => ctx.db.get(offSeed.ids.jobId)))!
      expect(untouchedJob.status).toBe('queued')
      expect(untouchedJob.revision).toBe(1)

      // 4. Finding 1: Revoking owner Learn entitlement while treatment Phase D R2 is in flight
      //    blocks before R4 dispatch (ZERO R4 call) and settles job + session cleanly;
      //    revoking while R4 is in flight blocks at commit with ZERO published sessionContent!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
      vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')
      const revokeBeforeR4 = await seedQueuedPhaseDTreatmentJob('revoke-r4-836')
      fetchMock.mockReset()
      fetchMock.mockImplementationOnce(async (_url, init) => {
        // Revoke owner Learn entitlement while R2 is in flight
        await revokeBeforeR4.t.run(async (ctx) => {
          const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', LEARNER.tokenIdentifier)).unique()
          if (user) {
            await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
          }
        })
        const wire = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
        const payload = JSON.parse(wire.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return new Response(JSON.stringify({
          id: 'treat-revoke-r2-836',
          model: 'mistralai/mistral-small-2603',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify(buildTreatmentV2Candidate(
                payload.brief.goal.primaryObjective.alias,
                payload.primarySources[0]!.alias,
                'revoker2',
              )),
            },
            finish_reason: 'stop',
          }],
        }), { status: 200 })
      })
      const revokeBeforeR4Res = await revokeBeforeR4.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: revokeBeforeR4.ids.jobId,
        expectedRevision: 1,
      })
      expect(revokeBeforeR4Res).toEqual({ status: 'blocked' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const revokeBeforeR4Job = (await revokeBeforeR4.t.run(ctx => ctx.db.get(revokeBeforeR4.ids.jobId)))!
      const revokeBeforeR4Session = (await revokeBeforeR4.t.run(ctx => ctx.db.get(revokeBeforeR4.ids.sessionId)))!
      expect(revokeBeforeR4Job.status).toBe('blocked')
      expect(revokeBeforeR4Job.terminalReason).toBe('access_revoked')
      expect(revokeBeforeR4Session.status).toBe('blocked')
      expect(revokeBeforeR4Session.auditReasonCode).toBe('access_revoked')
      expect(await revokeBeforeR4.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // Subcase 4B: Revoking owner entitlement while R4 is in flight blocks at commit with ZERO published content
      const revokeBeforeCommit = await seedQueuedPhaseDTreatmentJob('revoke-commit-836')
      fetchMock.mockReset()
      fetchMock
        .mockImplementationOnce(async (_url, init) => {
          const wire = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
          const payload = JSON.parse(wire.messages[1]!.content) as {
            brief: { goal: { primaryObjective: { alias: string } } }
            primarySources: Array<{ alias: string }>
          }
          return new Response(JSON.stringify({
            id: 'treat-revoke-commit-r2-836',
            model: 'mistralai/mistral-small-2603',
            choices: [{
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify(buildTreatmentV2Candidate(
                  payload.brief.goal.primaryObjective.alias,
                  payload.primarySources[0]!.alias,
                  'revokecommit',
                )),
              },
              finish_reason: 'stop',
            }],
          }), { status: 200 })
        })
        .mockImplementationOnce(async (_url, init) => {
          // Revoke owner Learn entitlement while R4 is in flight!
          await revokeBeforeCommit.t.run(async (ctx) => {
            const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', LEARNER.tokenIdentifier)).unique()
            if (user) {
              await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
            }
          })
          return new Response(JSON.stringify({
            id: 'treat-revoke-commit-r4-836',
            model: 'mistralai/mistral-small-2603',
            choices: [{
              index: 0,
              message: {
                role: 'assistant',
                content: buildPassingV2VerifierJson(String(init?.body)),
              },
              finish_reason: 'stop',
            }],
          }), { status: 200 })
        })
      const revokeBeforeCommitRes = await revokeBeforeCommit.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: revokeBeforeCommit.ids.jobId,
        expectedRevision: 1,
      })
      expect(revokeBeforeCommitRes).toEqual({ status: 'blocked' })
      const revokeCommitJob = (await revokeBeforeCommit.t.run(ctx => ctx.db.get(revokeBeforeCommit.ids.jobId)))!
      const revokeCommitSession = (await revokeBeforeCommit.t.run(ctx => ctx.db.get(revokeBeforeCommit.ids.sessionId)))!
      expect(revokeCommitJob.status).toBe('blocked')
      expect(revokeCommitJob.terminalReason).toBe('access_revoked')
      expect(revokeCommitSession.status).toBe('blocked')
      expect(revokeCommitSession.auditReasonCode).toBe('access_revoked')
      expect(await revokeBeforeCommit.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // 5. Finding 3: Rolling back APPROVED_LEARN_TEACHING_EPOCHS to empty during R2 makes record_response/mark_verifier_dispatch
      //    return "unavailable" — treatment action MUST propagate "unavailable" with ZERO R4 call!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      const unavailMid = await seedQueuedPhaseDTreatmentJob('unavail-mid-836')
      fetchMock.mockReset()
      fetchMock.mockImplementationOnce(async (_url, init) => {
        // Roll back APPROVED_LEARN_TEACHING_EPOCHS to empty while R2 is in flight!
        resetRegistry()
        const wire = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
        const payload = JSON.parse(wire.messages[1]!.content) as {
          brief: { goal: { primaryObjective: { alias: string } } }
          primarySources: Array<{ alias: string }>
        }
        return new Response(JSON.stringify({
          id: 'treat-unavail-mid-836',
          model: 'mistralai/mistral-small-2603',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify(buildTreatmentV2Candidate(
                payload.brief.goal.primaryObjective.alias,
                payload.primarySources[0]!.alias,
                'unavailmid',
              )),
            },
            finish_reason: 'stop',
          }],
        }), { status: 200 })
      })
      const unavailMidRes = await unavailMid.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: unavailMid.ids.jobId,
        expectedRevision: 1,
      })
      expect(unavailMidRes).toEqual({ status: 'unavailable' })
      // Strictly 1 call (R2 only) — ZERO R4 call when transition returned "unavailable"!
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // 5B. Finding 3 (mocked mark_dispatch returning "unavailable"): ZERO R2 call!
      const { runTreatmentSessionContentGeneration } = await import('./lib/learnV2TeachingSessionContentAction')
      fetchMock.mockReset()
      let mockPhaseDJson = ''
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      const snapForMock = await seedQueuedPhaseDTreatmentJob('unavail-mark-dispatch-836')
      const leasedForMock = await snapForMock.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: snapForMock.ids.jobId,
        expectedRevision: 1,
      })
      if (leasedForMock.kind !== 'leased') throw new Error('Expected lease')
      const begunForMock = await snapForMock.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: snapForMock.ids.jobId,
        leaseToken: leasedForMock.leaseToken,
        expectedRevision: leasedForMock.revision,
      })
      if (begunForMock.kind !== 'running') throw new Error('Expected running')
      const realInputForMock = await snapForMock.t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: snapForMock.ids.jobId,
        leaseToken: leasedForMock.leaseToken,
        expectedRevision: begunForMock.revision,
      })
      if (!realInputForMock || realInputForMock.kind !== 'provider' || !realInputForMock.phaseDJson) {
        throw new Error('Expected Phase D provider input')
      }
      mockPhaseDJson = realInputForMock.phaseDJson
      const fakeCtx = {
        runMutation: vi.fn(async (_ref: unknown, payload: { action: string }) => {
          if (payload.action === 'lease') return { kind: 'leased', leaseToken: 'lt-unavail', revision: 2 }
          if (payload.action === 'begin') return { kind: 'running', revision: 3 }
          if (payload.action === 'mark_dispatch') return { kind: 'unavailable' }
          return { kind: 'unavailable' }
        }),
        runQuery: vi.fn(async () => ({
          kind: 'provider',
          providerEnabled: true,
          model: 'mistralai/mistral-small-2603',
          modelRoutingVersion: 'learn-model-routing.v1',
          phaseDJson: mockPhaseDJson,
          objective: realInputForMock.objective,
          sources: realInputForMock.sources,
        })),
      } as unknown as Parameters<typeof runTreatmentSessionContentGeneration>[0]
      const unavailMarkDispatchRes = await runTreatmentSessionContentGeneration(fakeCtx, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: snapForMock.ids.jobId,
        expectedRevision: 1,
      })
      expect(unavailMarkDispatchRes).toEqual({ status: 'unavailable' })
      expect(fetchMock).not.toHaveBeenCalled()

      // 6. Finding 8: Closing phaseDAdmission AFTER begin MUST NOT strip phaseDJson from an already-admitted job with briefSnapshotId!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      const closedAdmSeed = await seedQueuedPhaseDTreatmentJob('closed-adm-836')
      const leasedAdm = await closedAdmSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: closedAdmSeed.ids.jobId,
        expectedRevision: 1,
      })
      if (leasedAdm.kind !== 'leased') throw new Error('Expected lease')
      const begunAdm = await closedAdmSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: closedAdmSeed.ids.jobId,
        leaseToken: leasedAdm.leaseToken,
        expectedRevision: leasedAdm.revision,
      })
      if (begunAdm.kind !== 'running') throw new Error('Expected running')
      // Close phaseDAdmission AFTER begin froze job.briefSnapshotId!
      registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
      const inputAfterClose = await closedAdmSeed.t.query(internal.learnV2Teaching.getTreatmentSessionContentInput, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: closedAdmSeed.ids.jobId,
        leaseToken: leasedAdm.leaseToken,
        expectedRevision: begunAdm.revision,
      })
      expect(inputAfterClose).not.toBeNull()
      expect(inputAfterClose && inputAfterClose.kind === 'provider' ? Boolean(inputAfterClose.phaseDJson) : false).toBe(true)

      // 7. Finding 2 (Treatment v1): Rolling back routing between routed R2 and R4 fails closed with ZERO R4 call
      //    even when LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL is configured!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openai/gpt-4o')
      const v1Rb = await seedQueuedPhaseDTreatmentJob('v1-rb-836')
      fetchMock.mockReset()
      fetchMock.mockImplementationOnce(async () => {
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return new Response(JSON.stringify({
          id: 'treat-v1-rb-r2-836',
          model: 'mistralai/mistral-small-2603',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify({
                version: 'learn-v2.session-content.v1',
                generatorVersion: 'treat-v1-rb',
                assessmentRubric,
                blocks: [
                  { order: 0, kind: 'retrieval', content: 'Recall conservation of linear momentum.', claimOrders: [0] },
                  { order: 1, kind: 'objective', content: 'Apply momentum conservation.', claimOrders: [0] },
                  { order: 2, kind: 'cold_attempt', content: 'Predict the final velocity.', claimOrders: [0] },
                  { order: 3, kind: 'explanation', content: 'Total linear momentum remains conserved.', claimOrders: [0] },
                  { order: 4, kind: 'worked_example', content: 'Worked example with two carts.', claimOrders: [0] },
                  { order: 5, kind: 'faded_example', content: 'Complete the missing division step.', claimOrders: [0] },
                  { order: 6, kind: 'independent_application', content: 'Solve for a 4 kg and 2 kg collision.', claimOrders: [0] },
                  { order: 7, kind: 'confidence_teach_back', content: 'Explain why zero net force matters.', claimOrders: [0] },
                  { order: 8, kind: 'misconception_feedback', content: 'Do not average velocities directly.', claimOrders: [0] },
                  { order: 9, kind: 'next_review', content: 'Review impulse-momentum theorem next.', claimOrders: [0] },
                ],
                claims: [{
                  order: 0,
                  claim: 'Total linear momentum remains conserved in an isolated system.',
                  supportSourceSnapshotIds: ['source-001'],
                }],
              }),
            },
            finish_reason: 'stop',
          }],
        }), { status: 200 })
      })
      const v1RbRes = await v1Rb.t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: v1Rb.ids.jobId,
        expectedRevision: 1,
      })
      expect(v1RbRes).toEqual({ status: 'blocked' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const v1RbJob = (await v1Rb.t.run(ctx => ctx.db.get(v1Rb.ids.jobId)))!
      expect(v1RbJob.status).toBe('blocked')
      expect(v1RbJob.terminalReason).toBe('provider_unavailable')
      expect(await v1Rb.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // 8. Stage A R2 regressions (treatment): pre-upgrade v1/Phase D refusal, routing-on same-name snapshot requirement,
      //    historical R4-only treatment v1 job after rollback & entitlement revocation, and post-begin Phase D brief rebinding!
      vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
      vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')

      // 8A. Finding 1 & 2 on treatment v1: pre-upgrade caller throws; protocol v2 gets route_changed even with matching model name!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      const treatMarkSeed = await seedQueuedPhaseDTreatmentJob('r2-treat-mark-836')
      const lTreatMark = await treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        expectedRevision: 1,
      })
      if (lTreatMark.kind !== 'leased') throw new Error('Expected lease')
      const bTreatMark = await treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        leaseToken: lTreatMark.leaseToken,
        expectedRevision: lTreatMark.revision,
      })
      if (bTreatMark.kind !== 'running') throw new Error('Expected running')
      await expect(treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        leaseToken: lTreatMark.leaseToken,
        expectedRevision: bTreatMark.revision,
        providerModel: 'mistralai/mistral-small-2603',
      })).rejects.toThrow(/Session-content provider routing changed/)
      expect(await treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        leaseToken: lTreatMark.leaseToken,
        expectedRevision: bTreatMark.revision,
        providerModel: 'mistralai/mistral-small-2603',
        dispatchProtocolVersion: 2,
      })).toMatchObject({
        kind: 'route_changed',
        r2RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
      })
      await expect(treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_verifier_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        leaseToken: lTreatMark.leaseToken,
        expectedRevision: bTreatMark.revision,
        verifierModel: 'mistralai/mistral-small-2603',
      })).rejects.toThrow(/Session-content verifier routing changed/)
      expect(await treatMarkSeed.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_verifier_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatMarkSeed.ids.jobId,
        leaseToken: lTreatMark.leaseToken,
        expectedRevision: bTreatMark.revision,
        verifierModel: 'mistralai/mistral-small-2603',
        dispatchProtocolVersion: 2,
      })).toMatchObject({
        kind: 'route_changed',
        r4RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
      })

      // 8B. Finding 3 on treatment v1: Historical R4-only v1 job (no dispatchRouteSnapshot, no modelRoutingVersion,
      //     verifierModel='mistralai/mistral-small-2603') after rollback rejects substitution, omitted observed model, and revoked entitlement!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      const seedHistoricalTreatV1 = async (tag: string) => {
        const seeded = await seedQueuedPhaseDTreatmentJob(tag)
        const leased = await seeded.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'lease',
          tokenIdentifier: LEARNER.tokenIdentifier,
          jobId: seeded.ids.jobId,
          expectedRevision: 1,
        })
        if (leased.kind !== 'leased') throw new Error('Expected lease')
        const begun = await seeded.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
          action: 'begin',
          tokenIdentifier: LEARNER.tokenIdentifier,
          jobId: seeded.ids.jobId,
          leaseToken: leased.leaseToken,
          expectedRevision: leased.revision,
        })
        if (begun.kind !== 'running') throw new Error('Expected running')
        await seeded.t.run(ctx => ctx.db.patch(seeded.ids.jobId, {
          providerModel: 'openai/gpt-4o',
          providerResponseId: `treat-hist-r2-${tag}`,
          providerResponseModel: 'openai/gpt-4o',
          verifierModel: 'mistralai/mistral-small-2603',
          modelRoutingVersion: undefined,
          dispatchRouteSnapshot: undefined,
          checkpoint: 'verifier_dispatch_started',
        }))
        const v1Candidate = {
          version: 'learn-v2.session-content.v1',
          generatorVersion: `treat-hist-${tag}`,
          assessmentRubric,
          blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
            order,
            kind,
            content: `${kind} content for ${tag}`,
            claimOrders: [0],
          })),
          claims: [{
            order: 0,
            claim: 'Total linear momentum remains conserved in an isolated system.',
            supportSourceSnapshotIds: [String(seeded.ids.snapshotId)],
          }],
        }
        const excerptDoc = (await seeded.t.run(ctx => ctx.db.query('learnSourceExcerpts').first()))!
        const v1Decisions = {
          version: 'learn-v2.entailment.v2',
          decisions: [{
            claimOrder: 0,
            sourceSnapshotId: String(seeded.ids.snapshotId),
            sourceExcerptId: String(excerptDoc._id),
            decision: 'entailed',
            verifierVersion: 'learn-v2.entailment.v2',
            confidence: 0.94,
          }],
        }
        return {
          ...seeded,
          leaseToken: leased.leaseToken,
          expectedRevision: begun.revision,
          candidateJson: JSON.stringify(v1Candidate),
          verifierDecisionsJson: JSON.stringify(v1Decisions),
        }
      }

      const histTreatSubst = await seedHistoricalTreatV1('hist-treat-subst-836')
      expect(await histTreatSubst.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'commit',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: histTreatSubst.ids.jobId,
        leaseToken: histTreatSubst.leaseToken,
        expectedRevision: histTreatSubst.expectedRevision,
        candidateJson: histTreatSubst.candidateJson,
        verifierDecisionsJson: histTreatSubst.verifierDecisionsJson,
        verifierObservedModel: 'openai/gpt-4o-mini',
      })).toEqual({ kind: 'generation_failed' })
      expect(await histTreatSubst.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      const histTreatOmitted = await seedHistoricalTreatV1('hist-treat-omit-836')
      expect(await histTreatOmitted.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'commit',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: histTreatOmitted.ids.jobId,
        leaseToken: histTreatOmitted.leaseToken,
        expectedRevision: histTreatOmitted.expectedRevision,
        candidateJson: histTreatOmitted.candidateJson,
        verifierDecisionsJson: histTreatOmitted.verifierDecisionsJson,
      })).toEqual({ kind: 'generation_failed' })
      expect(await histTreatOmitted.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      const histTreatRevoked = await seedHistoricalTreatV1('hist-treat-rev-836')
      await histTreatRevoked.t.run(async (ctx) => {
        const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', LEARNER.tokenIdentifier)).unique()
        if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
      })
      expect(await histTreatRevoked.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'commit',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: histTreatRevoked.ids.jobId,
        leaseToken: histTreatRevoked.leaseToken,
        expectedRevision: histTreatRevoked.expectedRevision,
        candidateJson: histTreatRevoked.candidateJson,
        verifierDecisionsJson: histTreatRevoked.verifierDecisionsJson,
        verifierObservedModel: 'mistralai/mistral-small-2603-20260317',
      })).toEqual({ kind: 'blocked' })
      expect(await histTreatRevoked.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      const histTreatOk = await seedHistoricalTreatV1('hist-treat-ok-836')
      expect(await histTreatOk.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'commit',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: histTreatOk.ids.jobId,
        leaseToken: histTreatOk.leaseToken,
        expectedRevision: histTreatOk.expectedRevision,
        candidateJson: histTreatOk.candidateJson,
        verifierDecisionsJson: histTreatOk.verifierDecisionsJson,
        verifierObservedModel: 'mistralai/mistral-small-2603-20260317',
      })).toMatchObject({ kind: 'ready' })
      expect((await histTreatOk.t.run(ctx => ctx.db.query('sessionContent').first()))?.modelRoutingVersion).toBe('learn-model-routing.v1')

      // 8C. Finding 5 on treatment Phase D: routing turns ON after begin froze brief for legacy openai/gpt-4o ->
      //     mark_dispatch rebinds brief even when submitted snapshot matches live R2, BEFORE first R2 send!
      useMockRegistry([treatmentEpochA])
      registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o')
      const treatPostBegin = await seedQueuedPhaseDTreatmentJob('treat-post-begin-rebind-836')
      await treatPostBegin.t.run(ctx => ctx.db.patch(treatPostBegin.ids.jobId, { providerModel: 'openai/gpt-4o' }))
      const lTreatPb = await treatPostBegin.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'lease',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatPostBegin.ids.jobId,
        expectedRevision: 1,
      })
      if (lTreatPb.kind !== 'leased') throw new Error('Expected lease')
      const bTreatPb = await treatPostBegin.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'begin',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatPostBegin.ids.jobId,
        leaseToken: lTreatPb.leaseToken,
        expectedRevision: lTreatPb.revision,
      })
      if (bTreatPb.kind !== 'running') throw new Error('Expected running')
      const treatBriefPre = (await treatPostBegin.t.run(async (ctx) => {
        const job = (await ctx.db.get(treatPostBegin.ids.jobId))!
        return await ctx.db.get(job.briefSnapshotId!)
      }))!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      const liveR2TreatSnap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true }))
      const treatRebindRes = await treatPostBegin.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatPostBegin.ids.jobId,
        leaseToken: lTreatPb.leaseToken,
        expectedRevision: bTreatPb.revision,
        providerRequestDigest: sha256LearnDigest('treat-post-begin-wire'),
        briefPayloadDigest: sha256LearnDigest('treat-post-begin-brief'),
        providerRequestBytes: 512,
        providerModel: liveR2TreatSnap.model,
        dispatchRouteSnapshotR2: liveR2TreatSnap,
        dispatchProtocolVersion: 2,
      })
      expect(treatRebindRes).toMatchObject({
        kind: 'route_changed',
        r2RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
      })
      expect(treatRebindRes.kind === 'route_changed' && 'executionInputDigest' in treatRebindRes ? treatRebindRes.executionInputDigest : undefined).not.toBe(treatBriefPre.executionInputDigest)
      // Pre-upgrade Phase D caller on treatment mark_dispatch after route/brief mismatch returns 'stale'!
      vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', 'deepseek/deepseek-v3.2')
      expect(await treatPostBegin.t.mutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
        action: 'mark_dispatch',
        tokenIdentifier: LEARNER.tokenIdentifier,
        jobId: treatPostBegin.ids.jobId,
        leaseToken: lTreatPb.leaseToken,
        expectedRevision: bTreatPb.revision,
        providerRequestDigest: sha256LearnDigest('treat-post-begin-wire-2'),
        briefPayloadDigest: sha256LearnDigest('treat-post-begin-brief-2'),
        providerRequestBytes: 512,
        providerModel: liveR2TreatSnap.model,
        dispatchRouteSnapshotR2: liveR2TreatSnap,
      })).toEqual({ kind: 'stale', reason: 'stale_brief_input' })
    }
    finally {
      fetchMock.mockRestore()
    }
  })
})
