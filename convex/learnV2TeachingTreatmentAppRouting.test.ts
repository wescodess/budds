/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { QueryCtx } from './_generated/server'
import schema from './schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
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
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'
import { getLearnV2PublicStatus } from './lib/learnV2Access'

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
const BASE_NOW = Date.UTC(2026, 11, 7, 14, 0, 0)
const TREATMENT = { tokenIdentifier: 'https://auth.example.com|app-routing-treatment', name: 'Treatment Learner', email: 'treatment@example.com' }
const ORDINARY = { tokenIdentifier: 'https://auth.example.com|app-routing-ordinary', name: 'Ordinary Learner', email: 'ordinary@example.com' }
const UNAPPROVED = { tokenIdentifier: 'https://auth.example.com|app-routing-unapproved', name: 'Unapproved Learner', email: 'unapproved@example.com' }
const BASELINE = { tokenIdentifier: 'https://auth.example.com|app-routing-baseline', name: 'Baseline Learner', email: 'baseline@example.com' }
const ALLOWED_STATUS = { kind: 'allowed', capabilities: { entry: true, read: true, write: true, jobAdmission: true } } as const

const policies: LearnTeachingEpochSnapshotInput['policies'] = {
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

function makeEpoch(epochId: string, arm: 'baseline' | 'treatment'): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm,
    supportedContracts: arm === 'treatment' ? [CONTRACT] : [],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({ ...snapshot, digest: computeLearnTeachingEpochDigest(snapshot) })
}

const treatmentEpoch = makeEpoch('app.routing.treat.v1', 'treatment')
const unapprovedEpoch = makeEpoch('app.routing.unapproved.v1', 'treatment')
const baselineEpoch = makeEpoch('app.routing.base.v1', 'baseline')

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

async function setupUser(t: TestConvex<typeof schema>, identity: typeof TREATMENT, membership?: LearnTeachingEpoch) {
  const client = t.withIdentity(identity)
  await client.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  await client.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  if (membership) {
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique())!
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

/** Counts every `ctx.db` read issued while resolving the public status. */
async function countedStatus(t: TestConvex<typeof schema>, identity: typeof TREATMENT) {
  return await t.withIdentity(identity).run(async (ctx) => {
    let reads = 0
    const counted = (target: object) => new Proxy(target, {
      get(inner, property) {
        const value: unknown = Reflect.get(inner, property)
        if (typeof value !== 'function') return value
        if (property === 'get' || property === 'query' || property === 'normalizeId') {
          return (...args: unknown[]) => {
            if (property !== 'normalizeId') reads += 1
            return (value as (...values: unknown[]) => unknown).apply(inner, args)
          }
        }
        return (value as (...values: unknown[]) => unknown).bind(inner)
      },
    })
    const scoped = new Proxy(ctx, { get: (inner, key) => key === 'db' ? counted(inner.db) : Reflect.get(inner, key) }) as unknown as QueryCtx
    const status = await getLearnV2PublicStatus(scoped)
    return { status, reads }
  })
}

beforeEach(() => {
  resetRegistry()
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  resetRegistry()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('#817 treatment routing signal on learnV2Access.status', () => {
  test('default controls stay closed and every account receives the exact unchanged allowed status', async () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission).toBe(false)
    const t = convexTest(schema, modules)
    const ordinary = await setupUser(t, ORDINARY)
    const treatment = await setupUser(t, TREATMENT, treatmentEpoch)
    expect(await ordinary.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)
    expect(await treatment.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)
  })

  test('only approved treatment members see the signal while admission is open, with zero extra reads', async () => {
    const t = convexTest(schema, modules)
    const ordinary = await setupUser(t, ORDINARY)
    const treatment = await setupUser(t, TREATMENT, treatmentEpoch)
    const unapproved = await setupUser(t, UNAPPROVED, unapprovedEpoch)
    const baseline = await setupUser(t, BASELINE, baselineEpoch)

    const offOrdinary = await countedStatus(t, ORDINARY)
    const offTreatment = await countedStatus(t, TREATMENT)
    expect(offTreatment.reads).toBe(offOrdinary.reads)

    // Epoch approved but admission closed: still byte-identical.
    useMockRegistry([treatmentEpoch, baselineEpoch])
    expect(await treatment.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)

    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    expect(await ordinary.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)
    expect(await unapproved.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)
    expect(await baseline.query(api.learnV2Access.status, {})).toStrictEqual(ALLOWED_STATUS)
    expect(await treatment.query(api.learnV2Access.status, {})).toStrictEqual({
      ...ALLOWED_STATUS,
      teachingExecution: { arm: 'treatment', contract: CONTRACT },
    })

    const onOrdinary = await countedStatus(t, ORDINARY)
    const onTreatment = await countedStatus(t, TREATMENT)
    expect(onOrdinary.reads).toBe(offOrdinary.reads)
    expect(onTreatment.reads).toBe(offOrdinary.reads)
    expect(onTreatment.status).toStrictEqual({ ...ALLOWED_STATUS, teachingExecution: { arm: 'treatment', contract: CONTRACT } })

    // Revoking the entitlement wipes access entirely (no stale signal).
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: TREATMENT.tokenIdentifier, enabled: false })
    expect(await treatment.query(api.learnV2Access.status, {})).toMatchObject({ kind: 'denied' })
  })
})

describe('#817 registered treatment mission journey across lifecycle, hub and mission projections', () => {
  test('treatment account completes mission setup through versioned wrappers while ordinary endpoints stay closed', async () => {
    useMockRegistry([treatmentEpoch])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    const t = convexTest(schema, modules)
    const treatment = await setupUser(t, TREATMENT, treatmentEpoch)
    const ordinary = await setupUser(t, ORDINARY)
    const folderId = await treatment.mutation(api.folders.createFolder, { name: 'Treatment Physics' })
    const ordinaryFolderId = await ordinary.mutation(api.folders.createFolder, { name: 'Ordinary Physics' })

    const created = await treatment.mutation(api.learnV2Teaching.createLearningVoid, { contract: CONTRACT, folderId, title: 'Momentum', idempotencyKey: 'route-void' })
    if (created.status !== 'ok') throw new Error('expected treatment void')
    const learningVoidId = created.learningVoid._id

    const titleArgs = { contract: CONTRACT, learningVoidId, title: 'Momentum basics', expectedRevision: 1, idempotencyKey: 'route-title' }
    const titled = await treatment.mutation(api.learnV2Teaching.updateLearningVoidDraft, titleArgs)
    expect(titled).toEqual({ status: 'ok', contract: CONTRACT, learningVoid: { _id: learningVoidId, status: 'draft', revision: 2, activeBlueprintRevisionId: null } })
    expect(await treatment.mutation(api.learnV2Teaching.updateLearningVoidDraft, titleArgs)).toEqual(titled)

    const blueprint = await treatment.mutation(api.learnV2Teaching.createBlueprintDraft, { contract: CONTRACT, learningVoidId, expectedVoidRevision: 2, idempotencyKey: 'route-blueprint' })
    if (blueprint.status !== 'ok') throw new Error('expected treatment blueprint')
    const blueprintRevisionId = blueprint.blueprintRevision._id
    const intent = await treatment.mutation(api.learnV2Teaching.configureBlueprintIntent, {
      contract: CONTRACT, blueprintRevisionId, expectedBlueprintRecordRevision: 1, desiredOutcome: 'Explain momentum conservation',
      mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only', targetLocalDate: null, sessionMinutes: 25, idempotencyKey: 'route-intent',
    })
    expect(intent).toMatchObject({ status: 'ok', outcome: { recordRevision: 2 } })

    const sourcing = await treatment.mutation(api.learnV2Teaching.transitionLearningVoid, { contract: CONTRACT, learningVoidId, status: 'sourcing', expectedRevision: 3, idempotencyKey: 'route-sourcing' })
    expect(sourcing).toMatchObject({ status: 'ok', learningVoid: { status: 'sourcing', revision: 4 } })
    const sourceReview = await treatment.mutation(api.learnV2Teaching.transitionLearningVoid, { contract: CONTRACT, learningVoidId, status: 'source_review', expectedRevision: 4, idempotencyKey: 'route-source-review' })
    expect(sourceReview).toMatchObject({ status: 'ok', learningVoid: { status: 'source_review', revision: 5 } })
    const blueprintReview = await treatment.mutation(api.learnV2Teaching.transitionBlueprintRevision, { contract: CONTRACT, blueprintRevisionId, status: 'source_review', expectedRecordRevision: 2, idempotencyKey: 'route-bp-review' })
    expect(blueprintReview).toMatchObject({ status: 'ok', blueprintRevision: { status: 'source_review', recordRevision: 3 } })

    // Source review endpoints carry no legacy refusal and work on stamped rows.
    await treatment.mutation(api.learnV2FolderManifests.freezeManifest, {
      learningVoidId, blueprintRevisionId, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 3, folderIds: [], documentIds: [], idempotencyKey: 'route-freeze',
    })
    expect(await treatment.query(api.learnV2Sources.listSourceReview, { blueprintRevisionId, paginationOpts: { cursor: null, numItems: 64 } })).toMatchObject({ page: [] })

    const stamp = await t.run(async ctx => ({
      learningVoid: (await ctx.db.get(learningVoidId))!,
      receipts: await ctx.db.query('learnLifecycleReceipts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', TREATMENT.tokenIdentifier)).take(16),
    }))
    expect(stamp.learningVoid).toMatchObject({ title: 'Momentum basics', status: 'source_review', teachingExecutionRef: { epochId: treatmentEpoch.epochId, digest: treatmentEpoch.digest } })
    for (const receipt of stamp.receipts) expect(receipt.teachingExecutionRef).toMatchObject({ epochId: treatmentEpoch.epochId })

    const hub = await treatment.query(api.learnV2Teaching.listHub, { contract: CONTRACT })
    expect(hub).toMatchObject({ status: 'available', contract: CONTRACT, hub: { items: [{ _id: learningVoidId, status: 'source_review', nextAction: 'source_review' }] } })
    const mission = await treatment.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId })
    expect(mission).toMatchObject({ status: 'available', mission: { learningVoid: { _id: learningVoidId, status: 'source_review' }, currentBlueprint: { _id: blueprintRevisionId, sourcePolicy: 'web_only' }, nextAction: 'source_review' } })

    // Ordinary endpoints still refuse or exclude the stamped treatment rows.
    expect(await treatment.query(api.learnV2Journey.listHub, {})).toEqual({ items: [] })
    expect(await treatment.query(api.learnV2Journey.getMission, { learningVoidId })).toBeNull()
    await expect(treatment.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId, status: 'archived', expectedRevision: 5, idempotencyKey: 'route-legacy-archive' }))
      .rejects.toThrow('Learning Void is unavailable')
    await expect(treatment.mutation(api.learnV2Lifecycle.transitionBlueprintRevision, { blueprintRevisionId, status: 'draft', expectedRecordRevision: 3, idempotencyKey: 'route-legacy-bp' }))
      .rejects.toThrow('Blueprint revision is unavailable')

    // The ordinary account keeps the exact ordinary path, and versioned wrappers refuse its unstamped rows.
    const ordinaryVoid = await ordinary.mutation(api.learnV2Lifecycle.createLearningVoid, { folderId: ordinaryFolderId, title: 'Ordinary', idempotencyKey: 'ordinary-void' })
    expect(await ordinary.mutation(api.learnV2Lifecycle.updateLearningVoidDraft, { learningVoidId: ordinaryVoid._id, title: 'Ordinary plan', expectedRevision: 1, idempotencyKey: 'ordinary-title' }))
      .toEqual({ _id: ordinaryVoid._id, status: 'draft', revision: 2, activeBlueprintRevisionId: null })
    expect(await ordinary.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: ordinaryVoid._id, status: 'sourcing', expectedRevision: 2, idempotencyKey: 'ordinary-sourcing' }))
      .toMatchObject({ status: 'sourcing', revision: 3 })
    expect((await ordinary.query(api.learnV2Journey.listHub, {})).items.map(item => item._id)).toEqual([ordinaryVoid._id])
    expect(await ordinary.mutation(api.learnV2Teaching.transitionLearningVoid, { contract: CONTRACT, learningVoidId: ordinaryVoid._id, status: 'source_review', expectedRevision: 3, idempotencyKey: 'ordinary-forged' }))
      .toEqual({ status: 'unavailable' })
    expect(await ordinary.query(api.learnV2Teaching.listHub, { contract: CONTRACT })).toEqual({ status: 'unavailable' })
    expect(await ordinary.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: ordinaryVoid._id })).toEqual({ status: 'unavailable' })
    // Cross-user: the ordinary account can never address the treatment learner's rows.
    expect(await ordinary.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId })).toEqual({ status: 'unavailable' })
    await expect(ordinary.mutation(api.learnV2Teaching.updateLearningVoidDraft, { contract: CONTRACT, learningVoidId, title: 'Hijack', expectedRevision: 5, idempotencyKey: 'cross-user' }))
      .rejects.toThrow('Learning Void not found')

    // A forged contract literal is rejected by the argument validator.
    await expect(treatment.query(api.learnV2Teaching.listHub, { contract: 'learn-v2.teaching.v999' as never })).rejects.toThrow()

    // An unapproved epoch stamp fails closed even for its own owner.
    useMockRegistry([unapprovedEpoch])
    expect(await treatment.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId })).toEqual({ status: 'unavailable' })
    expect(await treatment.mutation(api.learnV2Teaching.transitionLearningVoid, { contract: CONTRACT, learningVoidId, status: 'archived', expectedRevision: 5, idempotencyKey: 'route-unapproved' }))
      .toEqual({ status: 'unavailable' })

    // Cross-epoch stamp disagreement fails closed even when both epochs are approved.
    const secondTreatmentEpoch = makeEpoch('app.routing.treat.v2', 'treatment')
    useMockRegistry([treatmentEpoch, secondTreatmentEpoch])
    const mismatchedPlanSession = await t.run(async (ctx) => {
      const stampA = stamp.learningVoid.teachingExecutionRef!
      const stampB = { ...stampA, epochId: secondTreatmentEpoch.epochId, digest: secondTreatmentEpoch.digest }
      await ctx.db.patch(blueprintRevisionId, { status: 'accepted' })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const studyPlanId = await ctx.db.insert('studyPlans', { userId: TREATMENT.tokenIdentifier, learningVoidId, revision: 1, createdAt: BASE_NOW, teachingExecutionRef: stampA })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: TREATMENT.tokenIdentifier, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 3, revision: 1, recordRevision: 1, status: 'accepted', timezone: 'UTC', createdAt: BASE_NOW, teachingExecutionRef: stampA })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
      const milestoneId = await ctx.db.insert('learnMilestones', { userId: TREATMENT.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Milestone' })
      const primaryObjectiveId = await ctx.db.insert('learnObjectives', { userId: TREATMENT.tokenIdentifier, blueprintRevisionId, milestoneId, order: 0, title: 'Objective', capability: 'Capability' })
      const mismatchedSessionId = await ctx.db.insert('studySessions', { userId: TREATMENT.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId, status: 'ready', revision: 1, scheduledStartAt: BASE_NOW, scheduledEndAt: BASE_NOW + 600_000, timezone: 'UTC', teachingExecutionRef: stampB })
      const matchingSessionId = await ctx.db.insert('studySessions', { userId: TREATMENT.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId, status: 'ready', revision: 1, scheduledStartAt: BASE_NOW, scheduledEndAt: BASE_NOW + 600_000, timezone: 'UTC', teachingExecutionRef: stampA })
      return { mismatchedSessionId, matchingSessionId }
    })
    expect(await treatment.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId, studySessionId: mismatchedPlanSession.mismatchedSessionId })).toEqual({ status: 'unavailable' })
    expect(await treatment.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId, studySessionId: mismatchedPlanSession.matchingSessionId }))
      .toMatchObject({ status: 'available', contract: CONTRACT, candidate: { studySessionId: mismatchedPlanSession.matchingSessionId, status: 'ready' } })
    expect(await treatment.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId: mismatchedPlanSession.matchingSessionId })).toBeNull()

    // Rolling the registry back to empty closes every wrapper without writes.
    const studySessionId = mismatchedPlanSession.matchingSessionId
    resetRegistry()
    const before = await t.run(ctx => ctx.db.get(learningVoidId))
    const results = [
      await treatment.mutation(api.learnV2Teaching.transitionLearningVoid, { contract: CONTRACT, learningVoidId, status: 'archived', expectedRevision: 5, idempotencyKey: 'route-off' }),
      await treatment.mutation(api.learnV2Teaching.updateLearningVoidDraft, { contract: CONTRACT, learningVoidId, title: 'Off', expectedRevision: 5, idempotencyKey: 'route-off-title' }),
      await treatment.mutation(api.learnV2Teaching.transitionBlueprintRevision, { contract: CONTRACT, blueprintRevisionId, status: 'draft', expectedRecordRevision: 3, idempotencyKey: 'route-off-bp' }),
      await treatment.query(api.learnV2Teaching.listHub, { contract: CONTRACT }),
      await treatment.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId }),
      await treatment.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId, studySessionId }),
      await treatment.mutation(api.learnV2Teaching.recordMeaningfulActivityStarted, { contract: CONTRACT, studySessionId, expectedContentRevision: 1 }),
    ]
    for (const result of results) expect(result).toEqual({ status: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(learningVoidId))).toEqual(before)
  }, 60_000)
})
