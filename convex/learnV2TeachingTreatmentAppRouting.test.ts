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
import { LEARN_TEACHING_EXECUTION_REF_VERSION } from './lib/learnV2TeachingEpochContract'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../shared/learn-v2-responses'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  D15_CANARIES,
  D15_OWNER,
  D15_STANDARD_RUBRIC,
  seedD15PhaseDGraph,
} from '../tests/component/learn-v2/fixtures/phase-d-serialized-convex-harness'
import { disclosureDigest } from './lib/learnV2AssessmentDisclosure'
import { computeLearnV2SupportManifestDigest } from './lib/learnV2ContentEvidenceReady'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  approvedEpochs: [] as unknown[],
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean, phaseEAdmission?: boolean } | undefined,
  measurement: {
    responses: false,
    scoring: false,
    delivery: false,
    enrollment: false,
  },
  phaseEEnabled: false,
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return registryControl.approvedEpochs.length > 0
  },
}))

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy({ ...actual.LEARN_MEASUREMENT_CAPABILITIES }, {
      get(target, prop, receiver) {
        if (prop === 'responses') return registryControl.measurement.responses
        if (prop === 'scoring') return registryControl.measurement.scoring
        if (prop === 'delivery') return registryControl.measurement.delivery
        if (prop === 'enrollment') return registryControl.measurement.enrollment
        return Reflect.get(target, prop, receiver)
      },
    }),
  }
})

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return registryControl.phaseEEnabled
    },
    LEARN_PHASE_E_CAPABILITIES: new Proxy({ ...actual.LEARN_PHASE_E_CAPABILITIES }, {
      get(target, prop, receiver) {
        if (registryControl.phaseEEnabled && typeof Reflect.get(target, prop, receiver) === 'boolean') return true
        return Reflect.get(target, prop, receiver)
      },
    }),
  }
})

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
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDAdmission ?? false
      },
      get phaseDCanvasAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDCanvasAdmission ?? false
      },
      get phaseEAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseEAdmission ?? false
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

function makeEpoch(epochId: string, arm: 'baseline' | 'treatment', withPhaseE = false): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm,
    supportedContracts: arm === 'treatment' ? [CONTRACT] : [],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies,
    ...(withPhaseE
      ? {
          phaseEPolicies: {
            conceptMapping: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
            reviewClock: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
            assessment: LEARN_V2_ASSESSMENT_V2_VERSION,
            masteryLadderThreshold: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
            masteryLadderTransition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
            learnerModel: LEARN_V2_LEARNER_MODEL_VERSION,
            knowledgeEstimate: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
            supportEstimate: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
            explicitPreferences: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
            learnerBriefModelContext: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
          },
        }
      : {}),
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({ ...snapshot, digest: computeLearnTeachingEpochDigest(snapshot) })
}

const treatmentEpoch = makeEpoch('app.routing.treat.v1', 'treatment')
const phaseETreatmentEpoch = makeEpoch('app.routing.treat.phasee.v1', 'treatment', true)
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
  registryControl.measurement.responses = false
  registryControl.measurement.scoring = false
  registryControl.measurement.delivery = false
  registryControl.measurement.enrollment = false
  registryControl.phaseEEnabled = false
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

describe('#817 Fix Cycle 1 — full M1 activation registered end-to-end contracts (Findings 1–4)', () => {
  function enableFullM1Activation(epoch: LearnTeachingEpoch = treatmentEpoch) {
    useMockRegistry([epoch])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true, phaseEAdmission: true }
    registryControl.measurement.responses = true
    registryControl.measurement.scoring = true
    registryControl.measurement.delivery = true
    registryControl.measurement.enrollment = true
    registryControl.phaseEEnabled = true
  }

  async function seedStampedTreatmentPhaseDGraph(t: TestConvex<typeof schema>, epoch: LearnTeachingEpoch = treatmentEpoch) {
    const now = Date.now()
    const seeded = await seedD15PhaseDGraph(t, { now })
    const stamp = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment',
      epochId: epoch.epochId,
      digest: epoch.digest,
    } as const
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.userId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: epoch.epochId,
          digest: epoch.digest,
          boundAt: now - 120_000,
        },
      })
      await ctx.db.patch(seeded.voidId, { teachingExecutionRef: stamp })
      await ctx.db.patch(seeded.blueprintRevisionId, { teachingExecutionRef: stamp, acceptedAt: now - 90_000 })
      await ctx.db.patch(seeded.studyPlanId, { teachingExecutionRef: stamp })
      await ctx.db.patch(seeded.studyPlanRevisionId, { teachingExecutionRef: stamp, acceptedAt: now - 70_000 })
      await ctx.db.patch(seeded.sessionId, { teachingExecutionRef: stamp })
      await ctx.db.patch(seeded.contentId, { teachingExecutionRef: stamp })
      for (const slotId of Object.values(seeded.slotIds)) {
        await ctx.db.patch(slotId, { teachingExecutionRef: stamp })
      }
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', D15_OWNER.tokenIdentifier).eq('studyPlanRevisionId', seeded.studyPlanRevisionId))
        .collect()
      for (const row of sessions) {
        if (!row.teachingExecutionRef) await ctx.db.patch(row._id, { teachingExecutionRef: stamp })
      }
      const briefs = await ctx.db.query('learnLearnerBriefSnapshots').collect()
      for (const brief of briefs) {
        await ctx.db.patch(brief._id, { teachingEpochPin: stamp })
      }
      const exposures = await ctx.db.query('learnAssessmentExposures').collect()
      for (const exposure of exposures) {
        await ctx.db.patch(exposure._id, { teachingExecutionRef: stamp })
      }
    })
    return { seeded, stamp, now, owner: t.withIdentity(D15_OWNER) }
  }

  async function insertStampedDelayedOpportunity(
    t: TestConvex<typeof schema>,
    args: {
      seeded: Awaited<ReturnType<typeof seedD15PhaseDGraph>>
      stamp: { version: typeof LEARN_TEACHING_EXECUTION_REF_VERSION, kind: 'treatment', epochId: string, digest: string }
      now: number
      delayedCheckId: string
      phase: 'ready' | 'test_open'
      openAt: number
      closeAt: number
      studySessionId?: typeof args['seeded']['sessionId']
      sessionContentId?: typeof args['seeded']['contentId']
      contentInputDigest?: string
      promptText?: string
      promptDigest?: string
      supportManifestDigest?: string
      validatedNovel?: boolean
    },
  ) {
    const contractDigest = sha256LearnDigest(D15_STANDARD_RUBRIC)
    return await t.run(async (ctx) => {
      const fp = args.promptText
        ? await normalizedInstructionalCaseFingerprints(args.promptText, args.promptText)
        : {
            scenarioFingerprint: sha256LearnDigest(`scenario:${args.delayedCheckId}`),
            solutionFingerprint: sha256LearnDigest(`solution:${args.delayedCheckId}`),
          }
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: args.now - 10_000,
        caseKey: `case:${args.delayedCheckId}`,
        scenarioFingerprint: fp.scenarioFingerprint,
        solutionFingerprint: fp.solutionFingerprint,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      if (args.validatedNovel) {
        const catalog = (await ctx.db.query('learnAssessmentCatalogs').first())!
        await ctx.db.patch(catalog._id, { measurementCapability: { enabled: true } })
        const existingCases = await ctx.db.query('learnAssessmentCases')
          .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', D15_OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
          .take(64)
        const corpusDigest = await computeMeasurementCorpusDigest(
          catalog,
          existingCases.map(row => (row._id === caseId ? { ...row, usageClass: 'instructional' as const } : row)),
        )
        const harnessArtifactDigest = await measurementDigest({
          policy: MEASUREMENT_NOVELTY_VERSION,
          corpus: corpusDigest,
        })
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          userId: D15_OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          learningVoidId: args.seeded.voidId,
          blueprintRevisionId: args.seeded.blueprintRevisionId,
          objectiveId: args.seeded.targetObjectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: D15_STANDARD_RUBRIC.version,
          assessmentContractDigest: contractDigest,
          depth: 'working',
          subject: { kind: 'case', caseId },
          subjectRevision: 1,
          subjectDigest: await measurementDigest(fp),
          check: 'same_case_novelty',
          decision: 'pass',
          reasonCode: 'instructional_holdout_checked',
          validatorVersion: measurementItemAdapters.version,
          validatorModel: null,
          promptVersion: MEASUREMENT_PUBLICATION_VERSION,
          harnessArtifactDigest,
          comparedCatalogRevision: catalog.catalogRevision,
          corpusDigest,
          coverageWatermark: catalog.historyCoverageWatermark,
          evidenceStatus: 'available',
          createdAt: args.now - 9_000,
        })
        await ctx.db.patch(caseId, { identityValidationId: validationId, usageClass: 'instructional' })
      }
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: D15_OWNER.tokenIdentifier,
        blueprintRevisionId: args.seeded.blueprintRevisionId,
        objectiveId: args.seeded.targetObjectiveId,
        studySessionId: args.seeded.sessionId,
        kind: 'independent_application',
        attemptedAt: args.now - 8 * 86_400_000,
        idempotencyKey: `basis-attempt-${args.delayedCheckId}`,
        serverScorePercent: 90,
        response: 'Prior passed momentum response.',
        confidence: 4,
        rubricVersion: D15_STANDARD_RUBRIC.version,
        scorerVersion: 'learn-v2.scorer.v1',
        teachingExecutionRef: args.stamp,
      })
      const dueLocalDate = new Date(args.openAt).toISOString().slice(0, 10)
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: args.now - 10_000,
        scopeKind: 'v2',
        learningVoidId: args.seeded.voidId,
        blueprintRevisionId: args.seeded.blueprintRevisionId,
        objectiveId: args.seeded.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: D15_STANDARD_RUBRIC.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: args.seeded.studyPlanId,
          studyPlanRevisionId: args.seeded.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: args.studySessionId ?? args.seeded.sessionId,
          sessionRevision: 1,
          sessionContentId: args.sessionContentId ?? args.seeded.contentId,
          contentRevision: 1,
          contentInputDigest: args.contentInputDigest ?? sha256LearnDigest(`content:${args.delayedCheckId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
        },
        evidenceStatus: 'available',
        delayedCheckId: args.delayedCheckId,
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId,
          clock: {
            protocolVersion: 'learn-v2.phase-e-mastery-ladder.v1',
            schedulingPolicyVersion: 'learn-v2.phase-e-delayed-schedule.v1',
            anchorKind: 'mastery_attempt',
            anchorEventId: String(basisAttemptId),
            anchorAt: args.now - 8 * 86_400_000,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate,
            dueAt: args.openAt,
            openAt: args.openAt,
            closeAt: args.closeAt,
          },
        },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest: args.promptDigest ?? sha256LearnDigest(`prompt:${args.delayedCheckId}`),
          rubricVersion: D15_STANDARD_RUBRIC.version,
          rubricDigest: contractDigest,
          supportManifestDigest: args.supportManifestDigest ?? sha256LearnDigest(`support:${args.delayedCheckId}`),
        },
        scoringBinding: {
          kind: 'deterministic',
          engineVersion: 'learn-v2.deterministic-scorer.v1',
          thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        eligibilityPolicyVersion: 'learn-v2.phase-e-delayed-check.v1',
        checkSequence: 0,
        originalSlot: true,
        dueAt: args.openAt,
        openAt: args.openAt,
        closeAt: args.closeAt,
        phase: args.phase,
        revision: 1,
        operationalEligibility: 'eligible',
        deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
        teachingExecutionRef: args.stamp,
      })
      return { oppId, basisAttemptId }
    })
  }

  test('Finding 1: learnV2Teaching.getMission succeeds under responses:true, enforces #20 open-check fail-closed, redacts during future checks, and fails closed on blueprint-only pilot markers', async () => {
    enableFullM1Activation()
    const t = convexTest(schema, modules)
    const { seeded, stamp, now, owner } = await seedStampedTreatmentPhaseDGraph(t)

    // 1. With 0 assessment opportunities under responses:true, getMission MUST succeed (never unconditional unavailable).
    const initial = await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: seeded.voidId })
    expect(initial).toMatchObject({
      status: 'available',
      contract: CONTRACT,
      mission: {
        learningVoid: { _id: seeded.voidId },
        currentBlueprint: { _id: seeded.blueprintRevisionId },
      },
    })
    if (initial.status !== 'available') throw new Error('expected available mission')
    expect(initial.mission.sources.items.some(item => Boolean(item.excerpt?.text))).toBe(true)

    // 2. Insert a FUTURE delayed check (openAt > now): mission remains available with teaching excerpts redacted.
    const { oppId: futureOppId } = await insertStampedDelayedOpportunity(t, {
      seeded,
      stamp,
      now,
      delayedCheckId: 'dc_future_01',
      phase: 'ready',
      openAt: now + 86_400_000,
      closeAt: now + 172_800_000,
    })
    const duringFuture = await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: seeded.voidId })
    expect(duringFuture).toMatchObject({ status: 'available', contract: CONTRACT })
    if (duringFuture.status !== 'available') throw new Error('expected available redacted mission')
    expect(duringFuture.mission.sources.items.every(item => item.excerpt === null)).toBe(true)

    // 3. Open the test-only delayed check (openAt <= now < closeAt, phase: test_open): getMission MUST fail closed (#20)!
    await t.run(async (ctx) => {
      await ctx.db.patch(futureOppId, { openAt: now - 60_000, closeAt: now + 3_600_000, phase: 'test_open' })
    })
    expect(await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: seeded.voidId }))
      .toEqual({ status: 'unavailable' })

    // 4. Close the check -> mission recovers cleanly.
    await t.run(async (ctx) => {
      await ctx.db.patch(futureOppId, { phase: 'cancelled' })
    })
    expect(await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: seeded.voidId }))
      .toMatchObject({ status: 'available' })

    // 5. Mixed-lineage / blueprint-only pilot marker fails closed consistently across getMission, listHub, and getSessionCandidate!
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.blueprintRevisionId, { pilotScoped: true })
    })
    expect(await owner.query(api.learnV2Teaching.getMission, { contract: CONTRACT, learningVoidId: seeded.voidId }))
      .toEqual({ status: 'unavailable' })
    expect(await owner.query(api.learnV2Teaching.listHub, { contract: CONTRACT }))
      .toEqual({ status: 'available', contract: CONTRACT, hub: { items: [] } })
    expect(await owner.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId: seeded.voidId, studySessionId: seeded.sessionId }))
      .toEqual({ status: 'unavailable' })
  }, 60_000)

  test('Finding 2: getToday, getSessionCandidate, and getSessionContent carry validated teachingProjection across ready, in_progress, and completed with zero rubric leakage', async () => {
    enableFullM1Activation()
    const t = convexTest(schema, modules)
    const { seeded, owner } = await seedStampedTreatmentPhaseDGraph(t)

    // 1. Ready state: getToday + getSessionCandidate both carry validated teachingProjection without rubric canary.
    const todayReady = await owner.query(api.learnV2Teaching.getToday, { contract: CONTRACT })
    expect(todayReady).toMatchObject({
      status: 'available',
      contract: CONTRACT,
      today: {
        kind: 'ready',
        learningVoidId: seeded.voidId,
        sessionId: seeded.sessionId,
        sessionStatus: 'ready',
        teachingProjection: {
          status: 'available',
          player: 'today',
          studySessionId: seeded.sessionId,
        },
      },
    })
    expect(JSON.stringify(todayReady)).not.toContain(D15_CANARIES.rubricCriterionCanary)

    const candReady = await owner.query(api.learnV2Teaching.getSessionCandidate, {
      contract: CONTRACT,
      learningVoidId: seeded.voidId,
      studySessionId: seeded.sessionId,
    })
    expect(candReady).toMatchObject({
      status: 'available',
      candidate: {
        studySessionId: seeded.sessionId,
        teachingProjection: { status: 'available', player: 'today' },
      },
    })

    // 2. Start treatment session -> in_progress getToday, getSessionCandidate (session-URL reopen), and getSessionContent ALL carry teachingProjection!
    const started = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: seeded.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'fc1_start_phase_d_01',
    })
    expect(started).toMatchObject({ status: 'ok', result: { status: 'in_progress', sessionContentRevision: 1 } })

    const contentInProgress = await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: seeded.sessionId,
    })
    expect(contentInProgress).toMatchObject({
      status: 'available',
      content: {
        studySessionId: seeded.sessionId,
        teachingProjection: {
          status: 'available',
          player: 'today',
          studySessionId: seeded.sessionId,
        },
      },
    })
    expect(JSON.stringify(contentInProgress)).not.toContain(D15_CANARIES.rubricCriterionCanary)

    const candInProgress = await owner.query(api.learnV2Teaching.getSessionCandidate, {
      contract: CONTRACT,
      learningVoidId: seeded.voidId,
      studySessionId: seeded.sessionId,
    })
    expect(candInProgress).toMatchObject({
      status: 'available',
      candidate: {
        status: 'in_progress',
        teachingProjection: { status: 'available', player: 'today', studySessionId: seeded.sessionId },
      },
    })

    const todayInProgress = await owner.query(api.learnV2Teaching.getToday, { contract: CONTRACT })
    expect(todayInProgress).toMatchObject({
      status: 'available',
      today: {
        kind: 'ready',
        sessionStatus: 'in_progress',
        teachingProjection: { status: 'available', player: 'today' },
      },
    })

    // 3. Complete formative retrieval step via versioned endpoints -> refreshed teachingProjection advances cleanly!
    const retrievalSlot = await t.run(async ctx => await ctx.db.get(seeded.slotIds.retrieval))
    const acceptRetrieval = await owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: 'learn-v2.responses.v1',
        idempotencyKey: 'fc1_retrieval_resp_01',
        response: {
          target: { responseSlotId: seeded.slotIds.retrieval },
          expectedRevision: retrievalSlot!.revision,
          payload: { kind: 'text', text: 'Impulse equals net force multiplied by duration.' },
        },
      },
    })
    expect(acceptRetrieval).toEqual({
      status: 'ok',
      contract: CONTRACT,
      receipt: expect.objectContaining({ kind: 'accepted' }),
    })
    const deliverGuide = await owner.mutation(api.learnV2Teaching.deliverFormativeFeedback, {
      contract: CONTRACT,
      version: 'learn-v2.formative-feedback.v1',
      responseSlotId: seeded.slotIds.retrieval,
      expectedSlotRevision: retrievalSlot!.revision + 1,
      idempotencyKey: 'fc1_retrieval_fb_01',
      flow: 'today',
    })
    expect(deliverGuide).toMatchObject({ status: 'ok', result: { status: 'granted' } })
    const refreshed = await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: seeded.sessionId,
    })
    expect(refreshed).toMatchObject({
      status: 'available',
      content: {
        teachingProjection: {
          status: 'available',
          stageState: { stages: { retrieval: { status: 'response_accepted_guide_released' } } },
        },
      },
    })

    // 4. Completed Phase D session remains readable via getSessionContent + getSessionCandidate on post-seal refresh!
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.sessionId, { status: 'completed', revision: 4 })
    })
    expect(await owner.query(api.learnV2Teaching.getSessionContent, { contract: CONTRACT, studySessionId: seeded.sessionId }))
      .toMatchObject({ status: 'available', content: { teachingProjection: { status: 'available' } } })
    expect(await owner.query(api.learnV2Teaching.getSessionCandidate, { contract: CONTRACT, learningVoidId: seeded.voidId, studySessionId: seeded.sessionId }))
      .toMatchObject({ status: 'available', candidate: { status: 'completed', teachingProjection: { status: 'available' } } })
  }, 60_000)

  test('Finding 3: getToday suppresses non-startable delayed checks when responses/delivery are disabled and surfaces startable delayed checks with assessmentPurpose when enabled', async () => {
    enableFullM1Activation(phaseETreatmentEpoch)
    const t = convexTest(schema, modules)
    const { seeded, stamp, now, owner } = await seedStampedTreatmentPhaseDGraph(t, phaseETreatmentEpoch)

    // Complete the instructional session and seed a due stamped retained_transfer delayed check.
    const delayedPromptText = 'A 1400 kg tug at 6 m/s couples with a 600 kg barge. Find final speed.'
    const delayedPromptDigest = await disclosureDigest(delayedPromptText)
    const delayed = await t.run(async (ctx) => {
      await ctx.db.patch(seeded.sessionId, { status: 'completed', revision: 3 })
      const delayedSessionId = await ctx.db.insert('studySessions', {
        userId: D15_OWNER.tokenIdentifier,
        studyPlanRevisionId: seeded.studyPlanRevisionId,
        primaryObjectiveId: seeded.targetObjectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now - 60_000,
        scheduledEndAt: now + 3_600_000,
        timezone: 'UTC',
        placementKind: 'retained_review',
        assessmentPurpose: 'retained_transfer',
        teachingExecutionRef: stamp,
      })
      const delayedContentId = await ctx.db.insert('sessionContent', {
        userId: D15_OWNER.tokenIdentifier,
        studySessionId: delayedSessionId,
        studyPlanRevisionId: seeded.studyPlanRevisionId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.targetObjectiveId,
        revision: 1,
        status: 'published',
        assessmentPurpose: 'retained_transfer',
        inputDigest: sha256LearnDigest('fc1-delayed-content'),
        generatorVersion: 'learn-v2.session-content-generator.v2',
        assessmentRubricSnapshot: JSON.stringify(D15_STANDARD_RUBRIC),
        createdAt: now - 10_000,
        publishedAt: now - 10_000,
        teachingExecutionRef: stamp,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentId: delayedContentId,
        order: 0,
        claim: 'Total linear momentum is conserved across an isolated tug-barge coupling.',
        provenanceTier: 'T0_accepted_evidence',
        evidenceGroup: 'primary',
        targetObjectiveId: seeded.targetObjectiveId,
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      const excerpt = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', D15_OWNER.tokenIdentifier).eq('sourceSnapshotId', seeded.srcSnapshotB))
        .first()
      const supportId = await ctx.db.insert('learnClaimSupports', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceSnapshotId: seeded.srcSnapshotB,
        sourceExcerptId: excerpt!._id,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentId: delayedContentId,
        order: 0,
        kind: 'independent_application',
        content: delayedPromptText,
        claimOrdersJson: '[0]',
      })
      const [contentDoc, claimDoc, supportDoc] = await Promise.all([
        ctx.db.get(delayedContentId),
        ctx.db.get(claimId),
        ctx.db.get(supportId),
      ])
      const supportManifestDigest = await computeLearnV2SupportManifestDigest(
        contentDoc!,
        [claimDoc!],
        [{ support: supportDoc!, excerpt: excerpt! }],
      )
      return { delayedSessionId, delayedContentId, supportManifestDigest }
    })
    const { oppId, basisAttemptId } = await insertStampedDelayedOpportunity(t, {
      seeded,
      stamp,
      now,
      delayedCheckId: 'dc_fc1_suppress_01',
      phase: 'ready',
      openAt: now - 60_000,
      closeAt: now + 3_600_000,
      studySessionId: delayed.delayedSessionId,
      sessionContentId: delayed.delayedContentId,
      contentInputDigest: sha256LearnDigest('fc1-delayed-content'),
      promptText: delayedPromptText,
      promptDigest: delayedPromptDigest,
      supportManifestDigest: delayed.supportManifestDigest,
      validatedNovel: true,
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(delayed.delayedSessionId, { assessmentOpportunityId: oppId, basisAttemptId })
      await ctx.db.patch(delayed.delayedContentId, { assessmentOpportunityId: oppId })
      const priorExposures = await ctx.db.query('learnAssessmentExposures').collect()
      for (const exposure of priorExposures) {
        await ctx.db.patch(exposure._id, { createdAt: now - 8 * 86_400_000, serverTime: now - 8 * 86_400_000 })
      }
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: D15_OWNER.tokenIdentifier,
        scopeKey: await masteryScopeKey(D15_OWNER.tokenIdentifier, seeded.blueprintRevisionId, seeded.targetObjectiveId),
        learningVoidId: seeded.voidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.targetObjectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'independent',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 1,
        independentBasis: [],
        independentAttainedAtUtcMs: now - 8 * 86_400_000,
        retainedBasis: [],
        lastVerifiedResultAtUtcMs: now - 8 * 86_400_000,
        lastTeachingOrHelpAtUtcMs: now - 8 * 86_400_000,
        teachingEpochPin: stamp,
        createdAt: now - 8 * 86_400_000,
        updatedAt: now - 8 * 86_400_000,
      })
    })

    // With responses disabled (delivery unavailable), getToday MUST NOT advertise the unstartable delayed check!
    registryControl.measurement.responses = false
    registryControl.measurement.delivery = false
    expect(await owner.query(api.learnV2Teaching.getToday, { contract: CONTRACT }))
      .toEqual({ status: 'available', contract: CONTRACT, today: { kind: 'empty', nextScheduledAt: null } })
    expect(await owner.query(api.learnV2Teaching.getSessionCandidate, {
      contract: CONTRACT,
      learningVoidId: seeded.voidId,
      studySessionId: delayed.delayedSessionId,
    })).toEqual({ status: 'unavailable' })

    // Re-enabling responses + delivery restores discovery on BOTH getToday and getSessionCandidate with assessmentPurpose + assessmentOpportunityId while withholding lesson getSessionContent!
    registryControl.measurement.responses = true
    registryControl.measurement.delivery = true
    const todayDelayed = await owner.query(api.learnV2Teaching.getToday, { contract: CONTRACT })
    const delayedState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: oppId,
      flow: 'today',
    })
    expect(delayedState).toEqual({
      status: 'ok',
      contract: CONTRACT,
      assessmentState: expect.objectContaining({ status: 'available' }),
    })
    expect(todayDelayed).toMatchObject({
      status: 'available',
      contract: CONTRACT,
      today: {
        kind: 'ready',
        learningVoidId: seeded.voidId,
        sessionId: delayed.delayedSessionId,
        assessmentPurpose: 'retained_transfer',
        assessmentOpportunityId: oppId,
      },
    })
    expect(await owner.query(api.learnV2Teaching.getSessionCandidate, {
      contract: CONTRACT,
      learningVoidId: seeded.voidId,
      studySessionId: delayed.delayedSessionId,
    })).toMatchObject({
      status: 'available',
      candidate: {
        studySessionId: delayed.delayedSessionId,
        assessmentPurpose: 'retained_transfer',
        assessmentOpportunityId: oppId,
      },
    })
    expect(await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: delayed.delayedSessionId,
    })).toEqual({ status: 'unavailable' })

    // Starting the delayed check + granting delivery + fetching prompt via versioned assessment endpoints succeeds with zero rubric leak!
    const startedDelayed = await owner.mutation(api.learnV2Teaching.startStudySession, {
      contract: CONTRACT,
      studySessionId: delayed.delayedSessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'fc1_start_delayed_check_0001',
    })
    expect(startedDelayed).toMatchObject({ status: 'ok', result: { status: 'in_progress' } })

    const postStartState = await owner.query(api.learnV2Teaching.getAssessmentState, {
      contract: CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: oppId,
      flow: 'today',
    })
    expect(postStartState).toMatchObject({ status: 'ok', assessmentState: { status: 'available', phase: 'test_open', capabilities: { canSubmit: true } } })
    if (postStartState.status !== 'ok' || postStartState.assessmentState.status !== 'available') throw new Error('expected deliverable delayed state')

    const deliveredPrompt = await owner.query(api.learnV2Teaching.getAssessment, {
      contract: CONTRACT,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: oppId,
      flow: 'today',
    })
    expect(deliveredPrompt).toMatchObject({
      status: 'ok',
      assessment: { status: 'delivered', prompt: delayedPromptText },
    })
    expect(JSON.stringify(deliveredPrompt)).not.toContain(D15_CANARIES.rubricCriterionCanary)

    // Submitting through versioned acceptMasterySubmission seals the delayed check cleanly!
    const acceptedDelayed = await owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: 'learn-v2.responses.v1',
        idempotencyKey: 'fc1_submit_delayed_check_0001',
        response: {
          target: { assessmentOpportunityId: oppId },
          expectedRevision: postStartState.assessmentState.revision,
          payload: { kind: 'text', text: 'Total momentum is conserved so final speed is (1400*6)/(1400+600) = 4.2 m/s.' },
          confidence: 4,
        },
      },
    })
    expect(acceptedDelayed).toEqual({
      status: 'ok',
      contract: CONTRACT,
      receipt: expect.objectContaining({ kind: 'accepted' }),
    })

    // Lesson content remains strictly withheld even after opening & sealing!
    expect(await owner.query(api.learnV2Teaching.getSessionContent, {
      contract: CONTRACT,
      studySessionId: delayed.delayedSessionId,
    })).toEqual({ status: 'unavailable' })
  }, 60_000)

  test('Finding 4: treatment /app/learn draft creation + clarifications + activated Canvas attachReadySession/getThread/getCanvas work under responses:true while enforcing #20 isolation', async () => {
    enableFullM1Activation()
    const t = convexTest(schema, modules)
    const { seeded, stamp, now, owner } = await seedStampedTreatmentPhaseDGraph(t)

    // 1. Default /app/learn draft creation + clarification + setIntent through versioned endpoints under responses:true!
    const createdDraft = await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'Understand conservation of momentum',
      intent: 'understand',
      availableTime: '25',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'fc1_draft_create_0001',
    })
    expect(createdDraft).toMatchObject({ status: 'ok', contract: CONTRACT, result: { kind: 'created' } })
    if (createdDraft.status !== 'ok' || createdDraft.result.kind !== 'created') throw new Error('expected created treatment draft')
    const draftThreadId = createdDraft.result.thread.id

    // Legacy createThreadDraft refuses treatment accounts.
    expect(await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Legacy blocked',
      intent: 'understand',
      availableTime: '25',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'fc1_legacy_draft_blocked_0001',
    })).toMatchObject({ kind: 'invalid', code: 'unavailable' })

    const prepared = await owner.mutation(api.learnV2Teaching.prepareInitialDecision, {
      contract: CONTRACT,
      threadId: draftThreadId,
      expectedRevision: 1,
      idempotencyKey: 'fc1_prepare_decision_0001',
    })
    expect(prepared).toMatchObject({ status: 'ok', decision: { kind: 'ok', revision: 2 } })
    if (prepared.status !== 'ok' || prepared.decision.kind !== 'ok') throw new Error('expected prepared decision')

    const fetchedDecision = await owner.query(api.learnV2Teaching.getInitialDecision, {
      contract: CONTRACT,
      threadId: draftThreadId,
    })
    expect(fetchedDecision).toMatchObject({ status: 'available', decision: { revision: 2, originalNeed: 'Understand conservation of momentum' } })
    expect(await owner.query(api.learnAdaptiveClarifications.getInitialDecision, { threadId: draftThreadId })).toBeNull()

    let nextRev = 2
    if (prepared.decision.value.status === 'pending') {
      const resolved = await owner.mutation(api.learnV2Teaching.resolveClarification, {
        contract: CONTRACT,
        threadId: draftThreadId,
        expectedRevision: nextRev,
        idempotencyKey: 'fc1_resolve_clarification_0001',
        resolution: { kind: 'answer', answer: 'Solve two-cart collision velocities' },
      })
      expect(resolved).toMatchObject({ status: 'ok', decision: { kind: 'ok', revision: 3, value: { status: 'answered' } } })
      nextRev = 3
    }

    const updatedIntent = await owner.mutation(api.learnV2Teaching.setIntent, {
      contract: CONTRACT,
      threadId: draftThreadId,
      intent: 'refresh',
      expectedRevision: nextRev,
      idempotencyKey: 'fc1_set_intent_update_0001',
    })
    expect(updatedIntent).toMatchObject({ status: 'ok', result: { kind: 'ok', value: { intent: 'refresh' } } })

    // 2. Activated "Continue in your Void" Canvas handoff under responses:true!
    const attached = await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT,
      studySessionId: seeded.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'fc1_attach_canvas_session_0001',
    })
    expect(attached).toMatchObject({ status: 'ok', contract: CONTRACT, attachment: { kind: 'attached' } })
    if (attached.status !== 'ok') throw new Error('expected attached canvas thread')
    const canvasThreadId = attached.attachment.threadId

    // Legacy getThread refuses stamped treatment thread; versioned getThread + getCanvas hydrate cleanly with validated teachingProjection!
    expect(await owner.query(api.learnAdaptive.getThread, { threadId: canvasThreadId })).toBeNull()
    const treatmentThread = await owner.query(api.learnV2Teaching.getThread, { contract: CONTRACT, threadId: canvasThreadId })
    expect(treatmentThread).toMatchObject({
      status: 'available',
      thread: {
        thread: { id: canvasThreadId, authorityKind: 'v2_mission', learningVoidId: seeded.voidId, evidenceState: 'ready' },
      },
    })
    const treatmentCanvas = await owner.query(api.learnV2Teaching.getCanvas, { contract: CONTRACT, threadId: canvasThreadId })
    expect(treatmentCanvas).toMatchObject({
      status: 'available',
      canvas: {
        status: 'ready',
        thread: { id: canvasThreadId },
        session: { studySessionId: seeded.sessionId },
        teachingProjection: {
          status: 'available',
          player: 'canvas',
          threadId: canvasThreadId,
        },
      },
    })
    expect(treatmentCanvas.status === 'available' && 'phaseDTeaching' in treatmentCanvas.canvas).toBe(false)
    expect(JSON.stringify(treatmentCanvas)).not.toContain(D15_CANARIES.rubricCriterionCanary)

    // 3. #20 fail-closed: opening a test-only check on the Void blocks versioned getCanvas immediately!
    await insertStampedDelayedOpportunity(t, {
      seeded,
      stamp,
      now,
      delayedCheckId: 'dc_canvas_block_01',
      phase: 'test_open',
      openAt: now - 60_000,
      closeAt: now + 3_600_000,
    })
    expect(await owner.query(api.learnV2Teaching.getCanvas, { contract: CONTRACT, threadId: canvasThreadId }))
      .toEqual({ status: 'unavailable' })
  }, 60_000)
})
