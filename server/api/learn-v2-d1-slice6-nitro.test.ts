/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from '../../convex/lib/learnV2TeachingEpochContract'
import { buildLearnTeachingEpochRegistry } from '../../convex/lib/learnV2TeachingEpochRegistry'
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from '../../convex/lib/learnV2TeachingExecution'
import { LEARN_HELP_ADMISSION_VERSION } from '../../convex/lib/learnV2HelpContract'
import {
  assessmentDeliveryFixture,
  deliveryIdentity,
  publishDeliveryTeaching,
  syntheticDeliveryProtocol,
} from '../../tests/fixtures/learn-v2-assessment-delivery'
import {
  instructionalReservationSemanticAdapter,
  prepareAndRegisterInstructionalArtifactsForOwner,
} from '../../convex/lib/learnV2ArtifactLineage'
import { createFileChatHelpGuard, createHelpAdmissionGuard } from '../utils/learn-v2-help-admission'
import { createPilotInputGuard, definePilotRoute } from '../utils/pilot-space-route'
import { LEARN_TEACHING_UNAVAILABLE } from '../../shared/learn-v2-teaching-route-error'

const modules = import.meta.glob('../../convex/**/*.ts')

const registryControl = vi.hoisted(() => ({
  approvedEpochs: [] as LearnTeachingEpoch[],
  lookup: vi.fn<(epochId: string, digest: string) => LearnTeachingEpoch | null>(),
  controls: undefined as undefined | { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean, phaseEAdmission?: boolean },
  protocol: null as ReturnType<typeof syntheticDeliveryProtocol> | null,
}))

const measurementCapControl = vi.hoisted(() => ({
  delivery: false,
  responses: false,
  enrollment: false,
  scoring: false,
  dueWork: false,
  todayAdmission: false,
  todayCanvasChecks: false,
  reports: false,
}))

vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    APPROVED_LEARN_TEACHING_EPOCHS: registryControl.approvedEpochs,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) =>
      registryControl.lookup.getMockImplementation()
        ? registryControl.lookup(epochId, digest)
        : actual.getFrozenLearnTeachingEpoch(epochId, digest),
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return registryControl.controls?.phaseDAdmission ?? false
      },
      get phaseDCanvasAdmission() {
        return registryControl.controls?.phaseDCanvasAdmission ?? false
      },
      get phaseEAdmission() {
        return registryControl.controls?.phaseEAdmission ?? false
      },
    },
  }
})

vi.mock('../../convex/lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochFlag')>()
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return registryControl.approvedEpochs.length > 0
    },
  }
})

vi.mock('../../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in measurementCapControl) {
          return measurementCapControl[prop as keyof typeof measurementCapControl]
        }
        return Reflect.get(target, prop)
      },
    }),
  }
})

vi.mock('../../convex/lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../convex/lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => registryControl.protocol,
  }
})

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.parse('2027-03-07T15:00:00Z')

const basePolicies: LearnTeachingEpochSnapshotInput['policies'] = {
  prerequisite: 'prerequisite.nitro.v1',
  calibration: 'calibration.nitro.v1',
  learnerBrief: 'learner-brief.nitro.v1',
  practiceExposure: 'practice-exposure.nitro.v1',
  candidateCoverage: 'candidate-coverage.nitro.v1',
  generator: 'generator.nitro.v1',
  verifier: 'verifier.nitro.v1',
  content: 'content.nitro.v1',
  sourceLineage: 'source-lineage.nitro.v1',
  help: 'help.nitro.v1',
  scheduling: 'scheduling.nitro.v1',
  reflow: 'reflow.nitro.v1',
  replacement: 'replacement.nitro.v1',
  transition: 'transition.nitro.v1',
  scorer: 'scorer.nitro.v1',
  renderer: 'renderer.nitro.v1',
}

function makeEpoch(epochId: string, arm: 'baseline' | 'treatment'): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm,
    supportedContracts: arm === 'treatment' ? [CONTRACT] : [],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: basePolicies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpoch = makeEpoch('epoch-d1-slice6-nitro.v1', 'treatment')
const baselineEpoch = makeEpoch('epoch-d1-slice6-nitro-base.v1', 'baseline')

function refFor(epoch: LearnTeachingEpoch): StoredLearnTeachingExecutionRef {
  return {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
}

function enableEpochs(epochs: readonly LearnTeachingEpoch[]) {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length, ...epochs)
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
  registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
}

function disableEpochs() {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.lookup.mockReset()
  registryControl.controls = undefined
}

function setMeasurementCaps(caps: Partial<typeof measurementCapControl>) {
  Object.assign(measurementCapControl, {
    delivery: false,
    responses: false,
    enrollment: false,
    scoring: false,
    dueWork: false,
    todayAdmission: false,
    reports: false,
    ...caps,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubGlobal('getRequestHeader', () => undefined)
  vi.stubGlobal('defineEventHandler', <T,>(fn: T) => fn)
  vi.stubGlobal('createError', (opts: { statusCode: number, message?: string, data?: unknown }) =>
    Object.assign(new Error(opts.message ?? 'error'), opts))
  disableEpochs()
  setMeasurementCaps({})
  registryControl.protocol = syntheticDeliveryProtocol()
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})

afterEach(() => {
  disableEpochs()
  setMeasurementCaps({})
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('D1 Slice 6: Nitro route help-admission guard parity and treatment isolation', () => {
  test('makes zero Convex calls while capabilities are off and denies open D-stamped checks + direct stamped voids when active', async () => {
    // 1. Capabilities OFF -> Nitro `createHelpAdmissionGuard` with empty references makes ZERO Convex calls.
    const t = convexTest(schema, modules)
    const treatUser = { tokenIdentifier: 'https://nitro-s6.example|treat', name: 'Treat' }
    const baseUser = { tokenIdentifier: 'https://nitro-s6.example|base', name: 'Base' }
    const { treatFolderId, baseFolderId } = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: treatUser.tokenIdentifier,
        name: treatUser.name,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
      await ctx.db.insert('users', {
        tokenIdentifier: baseUser.tokenIdentifier,
        name: baseUser.name,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'baseline',
          epochId: baselineEpoch.epochId,
          digest: baselineEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
      const treatFolderId = await ctx.db.insert('folders', {
        userId: treatUser.tokenIdentifier, name: 'Treat Folder', documentCount: 0,
      })
      const baseFolderId = await ctx.db.insert('folders', {
        userId: baseUser.tokenIdentifier, name: 'Base Folder', documentCount: 0,
      })
      return { treatFolderId, baseFolderId }
    })
    const treatOwner = t.withIdentity(treatUser)
    const baseOwner = t.withIdentity(baseUser)
    const spyClient = {
      query: vi.fn((ref: Parameters<typeof treatOwner.query>[0], args: Record<string, unknown>) => treatOwner.query(ref, args as never)),
      mutation: vi.fn((ref: Parameters<typeof treatOwner.mutation>[0], args: Record<string, unknown>) => treatOwner.mutation(ref, args as never)),
    }
    const offGuard = createHelpAdmissionGuard({} as never, { kind: 'chat', scope: null }, spyClient as never)
    await offGuard()
    expect(spyClient.query).not.toHaveBeenCalled()
    expect(spyClient.mutation).not.toHaveBeenCalled()

    // 2. Active D1 + responses enabled -> direct stamped learning_void denied with 403 `unavailable` across chat/search!
    enableEpochs([treatmentEpoch, baselineEpoch])
    setMeasurementCaps({ responses: true })
    const createdVoid = await treatOwner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: treatFolderId,
      title: 'Nitro Stamped Void',
      idempotencyKey: 'nitro_s6_stamped_void_01',
    })
    expect(createdVoid.status).toBe('ok')
    if (createdVoid.status !== 'ok') throw new Error('Expected stamped void')

    const stampedVoidGuard = createHelpAdmissionGuard({} as never, {
      kind: 'search',
      scope: { references: [{ kind: 'learning_void', id: createdVoid.learningVoid._id }] },
    }, spyClient as never)
    await expect(stampedVoidGuard()).rejects.toMatchObject({
      statusCode: 403,
      data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
    })

    // 3. Baseline folder chat passes cleanly; file chat guard fails closed on empty input.
    const baseClient = {
      query: (ref: Parameters<typeof baseOwner.query>[0], args: Record<string, unknown>) => baseOwner.query(ref, args as never),
      mutation: (ref: Parameters<typeof baseOwner.mutation>[0], args: Record<string, unknown>) => baseOwner.mutation(ref, args as never),
    } as never
    const baseGuard = createHelpAdmissionGuard({} as never, {
      kind: 'chat',
      scope: { references: [{ kind: 'folder', id: baseFolderId }] },
    }, baseClient)
    await expect(baseGuard()).resolves.toBeUndefined()
    const fileChatGuard = createFileChatHelpGuard({} as never, baseClient, { fileIds: [], unboundHistory: false })
    await expect(fileChatGuard({ folderId: baseFolderId, delivery: false })).rejects.toThrow('Teaching input is unavailable')

    // 4. Open D-stamped test-only check denies Nitro chat/search/RAG/audio/quiz guards with 403 `test_open`!
    disableEpochs()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    const f = await assessmentDeliveryFixture({ transactionLimits: true })
    const contentId = await publishDeliveryTeaching(f)
    const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId))
      .take(16))
    await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
      artifacts: blocks.filter(b => ['faded_example', 'explanation', 'worked_example'].includes(b.kind)).map(block => ({
        artifact: { kind: 'session_block', id: block._id },
        key: 'whole',
        origins: [],
        sources: [{
          kind: 'excerpt',
          sourceSnapshotId: f.graph.sourceSnapshotId,
          sourceExcerptId: f.graph.sourceExcerptId,
          revision: 1,
          recordRevision: 1,
          contentHash: f.graph.support.sourceContentHash,
        }],
      })),
    }))
    const start = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'nitro_s6_open_check_01',
      entryPoint: 'today',
    })
    expect(start).toMatchObject({ status: 'assessment' })
    const stamp = refFor(treatmentEpoch)
    const folderId = await f.t.run(async (ctx) => {
      const opp = (await ctx.db.query('learnAssessmentOpportunities').collect())
        .find(row => row.purpose.kind === 'measurement_cold' && row.learningVoidId === f.graph.learningVoidId)!
      await ctx.db.patch(opp._id, { teachingExecutionRef: stamp })
      await ctx.db.patch(f.graph.learningVoidId, { teachingExecutionRef: stamp })
      return (await ctx.db.get(f.graph.learningVoidId))!.folderId!
    })
    enableEpochs([treatmentEpoch])
    const openClient = {
      query: (ref: Parameters<typeof f.owner.query>[0], args: Record<string, unknown>) => f.owner.query(ref, args as never),
      mutation: (ref: Parameters<typeof f.owner.mutation>[0], args: Record<string, unknown>) => f.owner.mutation(ref, args as never),
    } as never
    for (const kind of ['chat', 'search', 'audio'] as const) {
      const guard = createHelpAdmissionGuard({} as never, {
        kind,
        scope: { references: [{ kind: 'folder', id: folderId }] },
      }, openClient)
      await expect(guard()).rejects.toMatchObject({
        statusCode: 403,
        data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'test_open' },
      })
    }
    const unscopedOpenGuard = createHelpAdmissionGuard({} as never, { kind: 'chat', scope: null }, openClient)
    await expect(unscopedOpenGuard()).rejects.toMatchObject({
      statusCode: 403,
      data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'disclosure_unknown' },
    })
  })

  test('denies D-stamped learning_void, source_snapshot, split v2_mission thread, and route targets with 403 when responses=false and D1 is active', async () => {
    const t = convexTest(schema, modules)
    const treatUser = { tokenIdentifier: 'https://nitro-s6-r1.example|treat', name: 'Treat' }
    const baseUser = { tokenIdentifier: 'https://nitro-s6-r1.example|base', name: 'Base' }
    const stamp = refFor(treatmentEpoch)
    const seeded = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: treatUser.tokenIdentifier,
        name: treatUser.name,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
      await ctx.db.insert('users', {
        tokenIdentifier: baseUser.tokenIdentifier,
        name: baseUser.name,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'baseline',
          epochId: baselineEpoch.epochId,
          digest: baselineEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
      const treatFolderId = await ctx.db.insert('folders', {
        userId: treatUser.tokenIdentifier, name: 'Treat Folder', documentCount: 0,
      })
      const baseFolderId = await ctx.db.insert('folders', {
        userId: baseUser.tokenIdentifier, name: 'Base Folder', documentCount: 0,
      })
      const stampedVoidId = await ctx.db.insert('learningVoids', {
        userId: treatUser.tokenIdentifier,
        folderId: treatFolderId,
        title: 'Stamped Void (responses=false)',
        status: 'active',
        revision: 1,
        teachingExecutionRef: stamp,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: treatUser.tokenIdentifier,
        learningVoidId: stampedVoidId,
        origin: 'folder_document',
        externalKey: 'nitro-r1-doc-1',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: treatUser.tokenIdentifier,
        sourceIdentityId,
        learningVoidId: stampedVoidId,
        folderId: treatFolderId,
        sourceRevision: 'rev-1',
        contentHash: 'a'.repeat(64),
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      // Unstamped v2_mission thread whose parent learningVoid is D-stamped (split-stamped).
      const splitThreadId = await ctx.db.insert('learningThreads', {
        userId: treatUser.tokenIdentifier,
        authorityKind: 'v2_mission',
        learningVoidId: stampedVoidId,
        originalNeed: 'Split v2_mission thread',
        outcome: 'Split v2_mission thread',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'active',
        revision: 1,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const baseVoidId = await ctx.db.insert('learningVoids', {
        userId: baseUser.tokenIdentifier,
        folderId: baseFolderId,
        title: 'Baseline Unstamped Void',
        status: 'active',
        revision: 1,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return { treatFolderId, baseFolderId, stampedVoidId, snapshotId, splitThreadId, baseVoidId }
    })

    const treatOwner = t.withIdentity(treatUser)
    const baseOwner = t.withIdentity(baseUser)
    const treatClient = {
      query: (ref: Parameters<typeof treatOwner.query>[0], args: Record<string, unknown>) => treatOwner.query(ref, args as never),
      mutation: (ref: Parameters<typeof treatOwner.mutation>[0], args: Record<string, unknown>) => treatOwner.mutation(ref, args as never),
    } as never
    const baseClient = {
      query: (ref: Parameters<typeof baseOwner.query>[0], args: Record<string, unknown>) => baseOwner.query(ref, args as never),
      mutation: (ref: Parameters<typeof baseOwner.mutation>[0], args: Record<string, unknown>) => baseOwner.mutation(ref, args as never),
    } as never

    // With D1 epochs OFF and responses=false, assertRouteTarget stays inert (returns null).
    disableEpochs()
    setMeasurementCaps({ responses: false })
    await expect(treatOwner.query(api.learnV2PilotSpaces.assertRouteTarget, {
      references: [{ kind: 'learning_void', id: seeded.stampedVoidId }],
    })).resolves.toBeNull()

    // With D1 epochs ACTIVE and responses=false, every legacy Nitro route guard fails closed with 403.
    enableEpochs([treatmentEpoch, baselineEpoch])
    setMeasurementCaps({ responses: false })

    // 1. POST /api/chat/general pattern (`scope: null`, `pilotTarget: { kind: 'learning_void', id }`)
    const generalChatGuard = createHelpAdmissionGuard({} as never, {
      kind: 'chat',
      scope: null,
      pilotTarget: { kind: 'learning_void', id: seeded.stampedVoidId },
    }, treatClient)
    await expect(generalChatGuard()).rejects.toMatchObject({
      statusCode: 403,
      data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
    })

    // 2. source_snapshot belonging to stamped learning_void
    const snapshotGuard = createHelpAdmissionGuard({} as never, {
      kind: 'source',
      scope: { references: [{ kind: 'source_snapshot', id: seeded.snapshotId }] },
    }, treatClient)
    await expect(snapshotGuard()).rejects.toMatchObject({
      statusCode: 403,
      data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
    })

    // 3. Split-stamped v2_mission thread (thread unstamped, parent learningVoid stamped)
    const splitThreadGuard = createHelpAdmissionGuard({} as never, {
      kind: 'chat',
      scope: { references: [{ kind: 'thread', id: seeded.splitThreadId }] },
    }, treatClient)
    await expect(splitThreadGuard()).rejects.toMatchObject({
      statusCode: 403,
      data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
    })

    // 4. definePilotRoute + createPilotInputGuard targeting stamped learningVoids via args.targets
    const handler = definePilotRoute(async () => {
      const checkInput = createPilotInputGuard(treatClient, { learningVoids: seeded.stampedVoidId })
      await checkInput()
      return { ok: true }
    }) as unknown as (event: unknown) => Promise<unknown>
    await expect(handler({})).rejects.toMatchObject({
      statusCode: 403,
      data: { code: LEARN_TEACHING_UNAVAILABLE },
    })

    // 5. Baseline unstamped learning_void and folder continue to pass cleanly with responses=false.
    const baseVoidGuard = createHelpAdmissionGuard({} as never, {
      kind: 'chat',
      scope: null,
      pilotTarget: { kind: 'learning_void', id: seeded.baseVoidId },
    }, baseClient)
    await expect(baseVoidGuard()).resolves.toBeUndefined()
  })
})
