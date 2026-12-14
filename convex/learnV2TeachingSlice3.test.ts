/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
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
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedOrdinaryCanvas as seedBaseOrdinaryCanvas } from '../tests/fixtures/learn-v2-ordinary-canvas'

async function seedOrdinaryCanvas(...args: Parameters<typeof seedBaseOrdinaryCanvas>) {
  const seeded = await seedBaseOrdinaryCanvas(...args)
  const ctx = args[0]
  const content = await ctx.db.get(seeded.sessionContentId)
  if (content) {
    const snapshots = await ctx.db.query('learnSourceSnapshots')
      .withIndex('by_userId_and_learningVoidId_and_status', q =>
        q.eq('userId', content.userId).eq('learningVoidId', seeded.learningVoidId))
      .collect()
    const webIds: Id<'learnSourceSnapshots'>[] = []
    for (const snap of snapshots) {
      const identity = await ctx.db.get(snap.sourceIdentityId)
      if (identity && identity.origin !== 'folder_document') {
        const url = identity.canonicalUrl ?? `https://ordinary-canvas.example/${encodeURIComponent(identity.externalKey)}`
        if (!identity.canonicalUrl) await ctx.db.patch(identity._id, { canonicalUrl: url })
        await ctx.db.patch(snap._id, {
          privateLocator: snap.privateLocator ?? url,
          contentHash: snap.contentHash ?? `sha256:ordinary-canvas-${String(snap._id)}`,
        })
        webIds.push(snap._id)
      }
    }
    await ctx.db.patch(content._id, webIds.length > 0
      ? { publicSourceSnapshotIds: webIds, publicSourceAuditStatus: 'web_tracked' }
      : { publicSourceAuditStatus: 'folder_only' })
  }
  return seeded
}

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  approvedEpochs: [] as unknown[],
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
  omitObservedOwner: false,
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

vi.mock('./lib/learnV2TeachingRootAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingRootAccess')>()
  return {
    ...actual,
    readScopedLearnV2Access: async (ctx: Parameters<typeof actual.readScopedLearnV2Access>[0], tokenIdentifier: string) => {
      const result = await actual.readScopedLearnV2Access(ctx, tokenIdentifier)
      if (registryControl.omitObservedOwner && result.allowed) return { allowed: true }
      return result
    },
    requireLearnV2RootAccess: async (ctx: Parameters<typeof actual.requireLearnV2RootAccess>[0]) => {
      const result = await actual.requireLearnV2RootAccess(ctx)
      if (registryControl.omitObservedOwner) return { userId: result.userId }
      return result
    },
    readScopedAdaptiveExperienceAccess: async (ctx: Parameters<typeof actual.readScopedAdaptiveExperienceAccess>[0], tokenIdentifier: string) => {
      const result = await actual.readScopedAdaptiveExperienceAccess(ctx, tokenIdentifier)
      if (registryControl.omitObservedOwner && result.allowed) return { allowed: true }
      return result
    },
    requireAdaptiveRootAccess: async (ctx: Parameters<typeof actual.requireAdaptiveRootAccess>[0]) => {
      const result = await actual.requireAdaptiveRootAccess(ctx)
      if (registryControl.omitObservedOwner) return { userId: result.userId }
      return result
    },
  }
})

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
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

function makeEpoch(overrides: Partial<LearnTeachingEpochSnapshotInput> & { epochId: string, arm: 'baseline' | 'treatment' }): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.supportedContracts ?? (overrides.arm === 'treatment' ? [CONTRACT] : []),
    convexAdapterVersion: overrides.convexAdapterVersion ?? LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: overrides.policies ?? basePolicies,
    measurementProtocol: overrides.measurementProtocol ?? null,
    ...(overrides.ownerPolicy ? { ownerPolicy: overrides.ownerPolicy } : {}),
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({ epochId: 'slice3.treatment.a.v1', arm: 'treatment' })
const treatmentEpochB = makeEpoch({
  epochId: 'slice3.treatment.b.v1',
  arm: 'treatment',
  policies: { ...basePolicies, generator: 'generator.v2' },
})
const mismatchAdapterEpoch = makeEpoch({
  epochId: 'slice3.treatment.old-adapter.v1',
  arm: 'treatment',
  convexAdapterVersion: 'learn-v2.teaching-adapter.v0',
})
const baselineEpochA = makeEpoch({ epochId: 'slice3.baseline.a.v1', arm: 'baseline' })

const LEARNER = {
  tokenIdentifier: 'https://slice3.example|learner-a',
  subject: 'learner-a',
  issuer: 'https://slice3.example',
  name: 'Slice Three Learner',
  email: 'slice3@example.com',
}

function useMockRegistry(epochs: readonly LearnTeachingEpoch[]) {
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length, ...epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
}

function executionRefFor(epoch: LearnTeachingEpoch): StoredLearnTeachingExecutionRef {
  return {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
}

async function setupLearner(
  t: TestConvex<typeof schema>,
  identity = LEARNER,
  membership?: LearnTeachingEpoch,
) {
  const user = t.withIdentity(identity)
  await user.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: identity.tokenIdentifier,
    enabled: true,
  })
  await user.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  if (membership) {
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
        .unique())!
      await ctx.db.patch(row._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: membership.arm,
          epochId: membership.epochId,
          digest: membership.digest,
          boundAt: 1_800_000_000_000,
        },
      })
    })
  }
  return user
}

async function seedLegacyCourse(t: TestConvex<typeof schema>, userId: string, folderId: Id<'folders'>) {
  return await t.run(async (ctx) => {
    const now = Date.now()
    return await ctx.db.insert('courses', {
      userId,
      folderId,
      title: 'Legacy Mechanics',
      sourceType: 'folder',
      sourceConfidence: { docCount: 0, webPercent: 0 },
      pace: 'steady',
      outlineSections: [{ title: 'Intro', description: 'Basics', knowledgeType: 'factual', order: 1 }],
      completedSectionCount: 0,
      totalSectionCount: 1,
      webSearchEnabled: false,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    })
  })
}

async function seedGenerationReadyBlueprint(
  t: TestConvex<typeof schema>,
  userId: string,
  folderId: Id<'folders'>,
  stamps: { voidRef?: ReturnType<typeof executionRefFor>, blueprintRef?: ReturnType<typeof executionRefFor> } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now()
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Thermodynamics',
      status: 'source_review',
      revision: 2,
      ...(stamps.voidRef ? { teachingExecutionRef: stamps.voidRef } : {}),
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 2,
      status: 'source_review',
      intentVersion: 'learn-v2.blueprint-intent.v1',
      desiredOutcome: 'Master the first law of thermodynamics',
      mode: 'understand',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      sessionMinutes: 25,
      ...(stamps.blueprintRef ? { teachingExecutionRef: stamps.blueprintRef } : {}),
      createdAt: now,
      updatedAt: now,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'thermo-source',
      publicLocator: 'https://physics.example/thermo',
      title: 'First Law Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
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
      createdAt: now,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId,
      locator: 'p:1',
      excerpt: 'Energy is conserved in isolated systems.',
      rightsStatus: 'permitted',
    })
    return { learningVoidId, blueprintId, blueprintRevisionId, sourceSnapshotId }
  })
}

beforeEach(() => {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  registryControl.lookup.mockReset()
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.controls = undefined
  registryControl.omitObservedOwner = false
})

afterEach(() => {
  registryControl.lookup.mockReset()
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.controls = undefined
  registryControl.omitObservedOwner = false
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('D1 Slice 3 schema & M1 closed-beta control invariants', () => {
  test('schema declares teachingExecutionRef on exactly the 6 Slice 3 tables and reflects M1 closed-beta admission controls', () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })

    const tableNames = Object.keys(schema.tables) as Array<keyof typeof schema.tables>
    for (const [table, meta] of Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      const def = schema.tables[table as keyof typeof schema.tables]
      expect(def, table).toBeDefined()
      const json = (def.validator as unknown as { json: {
        type: string
        value: Record<string, { optional: boolean }> | Array<{ value: Record<string, { optional: boolean }> }>
      } }).json
      const hasField = json.type === 'object'
        ? Boolean((json.value as Record<string, { optional: boolean }>)[meta.field]?.optional)
        : Array.isArray(json.value) && json.value.every(branch => Boolean(branch.value[meta.field]?.optional))

      expect(meta.slice >= 2 && meta.slice <= 6, `${table}.${meta.field} slice must be in 2..6`).toBe(true)
      expect(hasField, `${table}.${meta.field} (slice ${meta.slice}) must be optional in schema`).toBe(true)
    }

    const slice3Tables = Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)
      .filter(([, meta]) => meta.slice === 3)
      .map(([table]) => table)
      .sort()
    expect(slice3Tables).toEqual([
      'learnActivityCommandReceipts',
      'learnBlueprintRevisions',
      'learnLifecycleReceipts',
      'learningThreadActivities',
      'learningThreads',
      'learningVoids',
    ])

    // No unclassified table declares teachingExecutionRef.
    for (const table of tableNames) {
      if (table in LEARN_TEACHING_FIELD_CLASSIFICATION) continue
      const json = (schema.tables[table].validator as unknown as { json: unknown }).json
      expect(JSON.stringify(json), `Unclassified table ${table} should not contain teachingExecutionRef`).not.toContain('teachingExecutionRef')
    }
  })
})

describe('D1 Slice 3 root admission, root observation, and fork parent agreement', () => {
  test('refuses treatment members at all 4 root admission points while controls are off with zero reservations, rows, or jobs', async () => {
    useMockRegistry([treatmentEpochA])
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }

    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Root Off Folder' })
    const courseId = await seedLegacyCourse(t, LEARNER.tokenIdentifier, folderId)
    const seeded = await seedGenerationReadyBlueprint(t, LEARNER.tokenIdentifier, folderId, {
      voidRef: executionRefFor(treatmentEpochA),
      blueprintRef: executionRefFor(treatmentEpochA),
    })
    const canvasSeed = await t.run(ctx => seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier))

    // Root 1: Void create (legacy & versioned)
    await expect(owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'Blocked Treatment Void', idempotencyKey: 'off_void_legacy',
    })).rejects.toThrow('Learning Void is unavailable')
    expect(await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'Blocked Treatment Void', idempotencyKey: 'off_void_versioned',
    })).toEqual({ status: 'unavailable' })

    // Root 2: Upgrade legacy course (legacy & versioned)
    await expect(owner.mutation(api.learnV2Upgrade.upgradeLegacyCourse, {
      legacyCourseId: courseId, idempotencyKey: 'off_upgrade_legacy',
    })).rejects.toThrow('Legacy course upgrade is unavailable')
    expect(await owner.mutation(api.learnV2Teaching.upgradeLegacyCourse, {
      contract: CONTRACT, legacyCourseId: courseId, idempotencyKey: 'off_upgrade_versioned',
    })).toEqual({ status: 'unavailable' })

    // Root 3: Blueprint create / fork / start generation (legacy & versioned)
    await expect(owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: seeded.learningVoidId, expectedVoidRevision: 2, idempotencyKey: 'off_bp_legacy',
    })).rejects.toThrow('Blueprint revision is unavailable')
    expect(await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: seeded.learningVoidId, expectedVoidRevision: 2, idempotencyKey: 'off_bp_versioned',
    })).toEqual({ status: 'unavailable' })
    await expect(owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: seeded.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 'off_fork_legacy',
    })).rejects.toThrow('Blueprint revision is unavailable')
    expect(await owner.mutation(api.learnV2Teaching.forkBlueprintDraft, {
      contract: CONTRACT, blueprintRevisionId: seeded.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 'off_fork_versioned',
    })).toEqual({ status: 'unavailable' })
    await expect(owner.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, idempotencyKey: 'off_gen_legacy',
    })).rejects.toThrow('Blueprint generation is unavailable')

    // Root 4: Canvas thread create & ready-session attach (legacy & versioned)
    expect(await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Learn thermodynamics', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'off_thread_legacy',
    })).toEqual({ kind: 'invalid', code: 'unavailable', retryable: false })
    expect(await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT, need: 'Learn thermodynamics', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'off_thread_versioned',
    })).toEqual({ status: 'unavailable' })
    expect(await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: canvasSeed.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'off_attach_legacy',
    })).toEqual({ kind: 'not_admitted', reasonCode: 'unavailable', observations: 'no_observations' })
    expect(await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT, studySessionId: canvasSeed.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'off_attach_versioned',
    })).toEqual({ status: 'unavailable' })

    const counts = await t.run(async ctx => ({
      voids: (await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      revisions: (await ctx.db.query('learnBlueprintRevisions').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      lifecycleReceipts: (await ctx.db.query('learnLifecycleReceipts').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      jobs: (await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      threads: (await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      activities: (await ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      commandReceipts: (await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
    }))
    // Only the 2 pre-seeded voids (seeded + canvasSeed) and 2 pre-seeded revisions exist; zero new work created.
    expect(counts).toEqual({
      voids: 2,
      revisions: 2,
      lifecycleReceipts: 0,
      jobs: 0,
      threads: 0,
      activities: 0,
      commandReceipts: 0,
    })
  }, 120_000)

  test('fails closed at all 4 root admission points whenever the users row is unobserved, even for an unbound baseline account', async () => {
    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Unobserved Folder' })
    const courseId = await seedLegacyCourse(t, LEARNER.tokenIdentifier, folderId)
    const seeded = await seedGenerationReadyBlueprint(t, LEARNER.tokenIdentifier, folderId)
    const canvasSeed = await t.run(ctx => seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier))
    const emptyVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'Baseline Observed Void', idempotencyKey: 'observed_baseline_void',
    })

    // Simulate a scoped access read returning allowed without an observed users row.
    registryControl.omitObservedOwner = true

    await expect(owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'Unobserved Void', idempotencyKey: 'unobserved_void',
    })).rejects.toThrow('Learning Void is unavailable')
    await expect(owner.mutation(api.learnV2Upgrade.upgradeLegacyCourse, {
      legacyCourseId: courseId, idempotencyKey: 'unobserved_upgrade',
    })).rejects.toThrow('Legacy course upgrade is unavailable')
    await expect(owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: emptyVoid._id, expectedVoidRevision: 1, idempotencyKey: 'unobserved_bp',
    })).rejects.toThrow('Blueprint revision is unavailable')
    await expect(owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: seeded.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 'unobserved_fork',
    })).rejects.toThrow('Blueprint revision is unavailable')
    await expect(owner.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, idempotencyKey: 'unobserved_gen',
    })).rejects.toThrow('Blueprint generation is unavailable')
    expect(await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Unobserved thread', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'unobserved_thread',
    })).toEqual({ kind: 'invalid', code: 'unavailable', retryable: false })
    expect(await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: canvasSeed.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'unobserved_attach',
    })).toEqual({ kind: 'not_admitted', reasonCode: 'unavailable', observations: 'no_observations' })

    const counts = await t.run(async ctx => ({
      voids: (await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      revisions: (await ctx.db.query('learnBlueprintRevisions').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      jobs: (await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      threads: (await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
      commandReceipts: (await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()).length,
    }))
    expect(counts).toEqual({ voids: 3, revisions: 2, jobs: 0, threads: 0, commandReceipts: 0 })
  }, 120_000)

  test('enforces fork_blueprint parent agreement between source Blueprint revision and its Learning Void', async () => {
    useMockRegistry([treatmentEpochA, treatmentEpochB])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }

    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Fork Agreement Folder' })

    const mismatchCases = [
      { label: 'source stamped / void unstamped', voidRef: undefined, blueprintRef: executionRefFor(treatmentEpochA) },
      { label: 'source unstamped / void stamped', voidRef: executionRefFor(treatmentEpochA), blueprintRef: undefined },
      { label: 'source epoch A / void epoch B', voidRef: executionRefFor(treatmentEpochB), blueprintRef: executionRefFor(treatmentEpochA) },
    ] as const

    for (const [index, mismatch] of mismatchCases.entries()) {
      const seeded = await seedGenerationReadyBlueprint(t, LEARNER.tokenIdentifier, folderId, {
        voidRef: mismatch.voidRef,
        blueprintRef: mismatch.blueprintRef,
      })
      await expect(owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: seeded.blueprintRevisionId,
        expectedRecordRevision: 2,
        expectedVoidRevision: 2,
        idempotencyKey: `fork_mismatch_legacy_${index}`,
      }), mismatch.label).rejects.toThrow('Blueprint revision is unavailable')

      expect(await owner.mutation(api.learnV2Teaching.forkBlueprintDraft, {
        contract: CONTRACT,
        blueprintRevisionId: seeded.blueprintRevisionId,
        expectedRecordRevision: 2,
        expectedVoidRevision: 2,
        idempotencyKey: `fork_mismatch_versioned_${index}`,
      }), mismatch.label).toEqual({ status: 'unavailable' })

      const revisions = await t.run(ctx => ctx.db.query('learnBlueprintRevisions')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', LEARNER.tokenIdentifier).eq('learningVoidId', seeded.learningVoidId))
        .collect())
      expect(revisions, mismatch.label).toHaveLength(1)
    }

    // When both source revision and Void agree on treatmentEpochA, versioned fork admits and stamps.
    const agreed = await seedGenerationReadyBlueprint(t, LEARNER.tokenIdentifier, folderId, {
      voidRef: executionRefFor(treatmentEpochA),
      blueprintRef: executionRefFor(treatmentEpochA),
    })
    const forked = await owner.mutation(api.learnV2Teaching.forkBlueprintDraft, {
      contract: CONTRACT,
      blueprintRevisionId: agreed.blueprintRevisionId,
      expectedRecordRevision: 2,
      expectedVoidRevision: 2,
      idempotencyKey: 'fork_agreed_versioned',
    })
    expect(forked).toMatchObject({
      status: 'ok',
      contract: CONTRACT,
      blueprintRevision: { status: 'draft', revision: 2, recordRevision: 1 },
    })
    if (forked.status !== 'ok') throw new Error('Expected forked blueprint')
    const storedRevision = await t.run(ctx => ctx.db.get(forked.blueprintRevision._id))
    expect(storedRevision?.teachingExecutionRef).toEqual(executionRefFor(treatmentEpochA))
  }, 120_000)
})

describe('D1 Slice 3 treatment stamping, versioned reads, rollback, and legacy surface isolation', () => {
  test('stamps all 6 Slice 3 tables when admitted, respects Canvas control gate, continues through rollback, and isolates legacy endpoints', async () => {
    useMockRegistry([treatmentEpochA, mismatchAdapterEpoch, baselineEpochA])
    // First enable only phaseDAdmission (Canvas admission remains OFF).
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }

    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Treatment Folder' })
    const courseId = await seedLegacyCourse(t, LEARNER.tokenIdentifier, folderId)

    // Non-Canvas roots admit when phaseDAdmission is on.
    const createdVoid = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'Treatment Void', idempotencyKey: 'treat_void_1',
    })
    expect(createdVoid).toMatchObject({ status: 'ok', contract: CONTRACT, learningVoid: { status: 'draft', revision: 1 } })
    if (createdVoid.status !== 'ok') throw new Error('Expected treatment void')

    const upgradedVoid = await owner.mutation(api.learnV2Teaching.upgradeLegacyCourse, {
      contract: CONTRACT, legacyCourseId: courseId, idempotencyKey: 'treat_upgrade_1',
    })
    expect(upgradedVoid).toMatchObject({ status: 'ok', contract: CONTRACT, learningVoid: { status: 'draft', revision: 1 } })
    if (upgradedVoid.status !== 'ok') throw new Error('Expected upgraded treatment void')

    const createdBp = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: createdVoid.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'treat_bp_1',
    })
    expect(createdBp).toMatchObject({ status: 'ok', contract: CONTRACT, blueprintRevision: { status: 'draft', revision: 1, recordRevision: 1 } })
    if (createdBp.status !== 'ok') throw new Error('Expected treatment blueprint')

    // Canvas roots STILL refuse while phaseDCanvasAdmission is false!
    expect(await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT, need: 'Explain gravity', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'treat_canvas_off',
    })).toEqual({ status: 'unavailable' })

    // Enable Canvas admission as well.
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }

    const createdThread = await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT, need: 'Explain gravity', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'treat_thread_key_1',
    })
    expect(createdThread).toMatchObject({ status: 'ok', contract: CONTRACT, result: { kind: 'created', status: 'draft_created' } })
    if (createdThread.status !== 'ok' || createdThread.result.kind !== 'created') throw new Error('Expected treatment thread')
    const standaloneThreadId = createdThread.result.thread.id

    // Seed an ordinary baseline Void/Session AND a treatment-stamped Void/Blueprint/Session for Canvas attach & Today/Journey checks.
    const baselineCanvas = await t.run(ctx => seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier))
    const treatmentCanvas = await t.run(async (ctx) => {
      const seeded = await seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier)
      const ref = executionRefFor(treatmentEpochA)
      await ctx.db.patch(seeded.learningVoidId, { teachingExecutionRef: ref })
      const voidRow = (await ctx.db.get(seeded.learningVoidId))!
      await ctx.db.patch(voidRow.activeBlueprintRevisionId!, { teachingExecutionRef: ref })
      const session = (await ctx.db.get(seeded.studySessionId))!
      const planRev = (await ctx.db.get(session.studyPlanRevisionId))!
      await ctx.db.patch(planRev.studyPlanId, { teachingExecutionRef: ref })
      await ctx.db.patch(planRev._id, { teachingExecutionRef: ref })
      await ctx.db.patch(seeded.studySessionId, { teachingExecutionRef: ref })
      await ctx.db.patch(seeded.sessionContentId, { teachingExecutionRef: ref })
      return { ...seeded, blueprintRevisionId: voidRow.activeBlueprintRevisionId! }
    })

    // Cross-arm refusal: treatment Canvas attach refuses unstamped baseline Void/Blueprint!
    expect(await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT, studySessionId: baselineCanvas.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'treat_attach_cross_arm',
    })).toEqual({ status: 'unavailable' })

    // Same-epoch treatment Canvas attach admits and stamps learningThreads, learningThreadActivities, and learnActivityCommandReceipts!
    const attachedCanvas = await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT, studySessionId: treatmentCanvas.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'treat_attach_key_1',
    })
    expect(attachedCanvas).toMatchObject({ status: 'ok', contract: CONTRACT, attachment: { kind: 'attached', replayed: false } })
    if (attachedCanvas.status !== 'ok') throw new Error('Expected treatment canvas attachment')
    const attachedThreadId = attachedCanvas.attachment.threadId

    // Verify all 6 Slice 3 tables hold the canonical teachingExecutionRef stamp.
    const expectedRef = executionRefFor(treatmentEpochA)
    await t.run(async (ctx) => {
      expect((await ctx.db.get(createdVoid.learningVoid._id))?.teachingExecutionRef).toEqual(expectedRef)
      expect((await ctx.db.get(upgradedVoid.learningVoid._id))?.teachingExecutionRef).toEqual(expectedRef)
      expect((await ctx.db.get(createdBp.blueprintRevision._id))?.teachingExecutionRef).toEqual(expectedRef)
      const lifecycleReceipts = await ctx.db.query('learnLifecycleReceipts')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      expect(lifecycleReceipts.length).toBeGreaterThanOrEqual(2)
      for (const r of lifecycleReceipts) expect(r.teachingExecutionRef).toEqual(expectedRef)

      const standaloneThread = (await ctx.db.get(standaloneThreadId))!
      const attachedThread = (await ctx.db.get(attachedThreadId))!
      const attachedActivity = (await ctx.db.get(attachedThread.currentActivityId!))!
      expect(standaloneThread.teachingExecutionRef).toEqual(expectedRef)
      expect(attachedThread.teachingExecutionRef).toEqual(expectedRef)
      expect(attachedActivity.teachingExecutionRef).toEqual(expectedRef)
      const commandReceipts = await ctx.db.query('learnActivityCommandReceipts')
        .withIndex('by_userId', q => q.eq('userId', LEARNER.tokenIdentifier)).collect()
      expect(commandReceipts).toHaveLength(2)
      for (const r of commandReceipts) expect(r.teachingExecutionRef).toEqual(expectedRef)
    })

    // Rollback: turn controls OFF. Existing treatment reads & replays MUST continue working; new admissions MUST fail closed!
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }

    expect(await owner.query(api.learnV2Teaching.getLearningVoid, {
      contract: CONTRACT, learningVoidId: createdVoid.learningVoid._id,
    })).toMatchObject({ status: 'available', contract: CONTRACT, learningVoid: { _id: createdVoid.learningVoid._id, title: 'Treatment Void' } })
    expect(await owner.query(api.learnV2Teaching.getBlueprintRevision, {
      contract: CONTRACT, blueprintRevisionId: createdBp.blueprintRevision._id,
    })).toMatchObject({ status: 'available', contract: CONTRACT, blueprintRevision: { _id: createdBp.blueprintRevision._id } })
    expect(await owner.query(api.learnV2Teaching.getThreadDraft, {
      contract: CONTRACT, threadId: standaloneThreadId,
    })).toMatchObject({ status: 'available', contract: CONTRACT, thread: { id: standaloneThreadId } })

    // Replays continue during rollback.
    expect(await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'Treatment Void', idempotencyKey: 'treat_void_1',
    })).toMatchObject({ status: 'ok', learningVoid: { _id: createdVoid.learningVoid._id } })
    expect(await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT, need: 'Explain gravity', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 'treat_thread_key_1',
    })).toMatchObject({ status: 'ok', result: { kind: 'created', replayed: true } })
    expect(await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT, studySessionId: treatmentCanvas.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'treat_attach_key_1',
    })).toMatchObject({ status: 'ok', attachment: { kind: 'attached', threadId: attachedThreadId, replayed: true } })

    // Versioned endpoints reject unstamped baseline rows even with a valid contract literal.
    expect(await owner.query(api.learnV2Teaching.getLearningVoid, {
      contract: CONTRACT, learningVoidId: baselineCanvas.learningVoidId,
    })).toEqual({ status: 'unavailable' })

    // Versioned endpoints reject a mismatched adapter version in the epoch snapshot.
    const mismatchVoidId = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: LEARNER.tokenIdentifier,
      folderId,
      title: 'Old Adapter Void',
      status: 'draft',
      revision: 1,
      teachingExecutionRef: executionRefFor(mismatchAdapterEpoch),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }))
    expect(await owner.query(api.learnV2Teaching.getLearningVoid, {
      contract: CONTRACT, learningVoidId: mismatchVoidId,
    })).toEqual({ status: 'unavailable' })

    // Invalid contract literal is rejected by closed Convex argument validation.
    await expect(owner.query(api.learnV2Teaching.getLearningVoid, {
      contract: 'learn-v2.teaching.v999' as never,
      learningVoidId: createdVoid.learningVoid._id,
    })).rejects.toThrow()

    // Closed legacy registrations NEVER return or mutate D-stamped targets, while baseline targets stay accessible!
    expect(await owner.query(api.learnV2Lifecycle.getLearningVoid, { learningVoidId: createdVoid.learningVoid._id })).toBeNull()
    expect(await owner.query(api.learnV2Lifecycle.getLearningVoid, { learningVoidId: baselineCanvas.learningVoidId })).toMatchObject({ _id: baselineCanvas.learningVoidId })
    expect(await owner.query(api.learnV2Lifecycle.getBlueprintRevision, { blueprintRevisionId: createdBp.blueprintRevision._id })).toBeNull()
    const listedVoids = await owner.query(api.learnV2Lifecycle.listLearningVoids, { paginationOpts: { cursor: null, numItems: 8 } })
    expect(listedVoids.page.map(v => v._id)).toEqual([baselineCanvas.learningVoidId])

    await expect(owner.mutation(api.learnV2Lifecycle.updateLearningVoidDraft, {
      learningVoidId: createdVoid.learningVoid._id, title: 'Mutate Stamped', expectedRevision: 2, idempotencyKey: 'leg_update_stamped',
    })).rejects.toThrow('Learning Void is unavailable')
    await expect(owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, {
      learningVoidId: createdVoid.learningVoid._id, status: 'archived', expectedRevision: 2, idempotencyKey: 'leg_trans_stamped',
    })).rejects.toThrow('Learning Void is unavailable')
    expect(await owner.query(api.learnV2Blueprints.getBlueprintMap, { blueprintRevisionId: treatmentCanvas.blueprintRevisionId })).toBeNull()

    // Today selects ONLY the unstamped baseline session (skips the D-stamped treatment session).
    const today = await owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({ status: 'ready', sessionId: baselineCanvas.studySessionId })

    // Journey hides D-stamped Voids/Blueprints in listHub, getMission, getMissionDelivery, getCurrentMission, and getSessionCandidate.
    const hub = await owner.query(api.learnV2Journey.listHub, {})
    expect(hub.items.map(item => item._id)).toEqual([baselineCanvas.learningVoidId])
    expect(await owner.query(api.learnV2Journey.getMission, { learningVoidId: treatmentCanvas.learningVoidId })).toBeNull()
    expect(await owner.mutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: treatmentCanvas.learningVoidId, idempotencyKey: 'leg_mission_delivery_1' })).toMatchObject({ value: null })
    const currentMission = await owner.query(api.learnV2Journey.getCurrentMission, {})
    expect(currentMission?.learningVoid._id).toBe(baselineCanvas.learningVoidId)
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: treatmentCanvas.learningVoidId, studySessionId: treatmentCanvas.studySessionId,
    })).toBeNull()

    // SessionContent start/read/delivery refuse/withhold D-stamped sessions cleanly.
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: treatmentCanvas.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'leg_start_stamped',
    })).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: treatmentCanvas.studySessionId })).toBeNull()
    expect(await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: treatmentCanvas.studySessionId, idempotencyKey: 'leg_session_delivery_1' })).toMatchObject({ value: null })

    // Legacy Adaptive / Canvas surfaces refuse/withhold D-stamped threads & activities.
    expect(await owner.query(api.learnAdaptiveDrafts.getThreadDraft, { threadId: standaloneThreadId })).toBeNull()
    expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attachedThreadId })).toBeNull()
    expect(await owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: attachedThreadId, idempotencyKey: 'leg_canvas_delivery_1' })).toMatchObject({ value: null })
    expect(await owner.query(api.learnAdaptive.getThread, { threadId: attachedThreadId })).toBeNull()
    expect(await owner.query(api.learnAdaptive.getMemory, { threadId: attachedThreadId })).toBeNull()
    expect(await owner.query(api.learnAdaptive.listResumeCandidates, {})).toEqual([])
    expect((await owner.query(api.learnAdaptive.listThreadHistory, { cursor: null })).page).toEqual([])
    expect(await owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attachedThreadId, expectedRevision: 2, idempotencyKey: 'leg_leave_stamped',
    })).toMatchObject({ kind: 'blocked', code: 'unavailable' })
    expect(await owner.query(api.learnAdaptiveClarifications.getInitialDecision, { threadId: standaloneThreadId })).toBeNull()
    expect(await owner.query(api.learnAdaptiveRecovery.getDiagnosticCanvas, { threadId: standaloneThreadId })).toBeNull()
    await expect(owner.mutation(api.learnAdaptiveCanvas.reportRenderFailure, {
      threadId: attachedThreadId, activityId: attachedCanvas.attachment.activityId, expectedPlanRevision: 1, reasonCode: 'renderer_unavailable',
    })).rejects.toThrow('Current Canvas render authority is unavailable')
    expect(await owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
      activityId: attachedCanvas.attachment.activityId,
    })).toEqual({ ok: false, reason: 'activity_not_found' })

    // Personal export withholds teachingExecutionRef across all 6 Slice 3 tables.
    const authorizationId = await authorizeExport(owner)
    const slice3ExportCollections = [
      'learningVoids',
      'learnBlueprintRevisions',
      'learnLifecycleReceipts',
      'learningThreads',
      'learningThreadActivities',
      'learnActivityCommandReceipts',
    ] as const
    for (const collection of slice3ExportCollections) {
      const page = await owner.query(api.dataExport.getUserDataPage, {
        collection,
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      })
      expect(page.page.length, `${collection} should export owner rows`).toBeGreaterThan(0)
      const serialized = JSON.stringify(page.page)
      for (const secret of ['teachingExecutionRef', LEARN_TEACHING_EXECUTION_REF_VERSION, treatmentEpochA.epochId, treatmentEpochA.digest]) {
        expect(serialized, `${collection} export must withhold ${secret}`).not.toContain(secret)
      }
    }

    // Owner data-deletion lifecycle right remains available on a D-stamped thread.
    const deletion = await owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: standaloneThreadId })
    expect(deletion.status).toBe('queued')
  }, 120_000)

  test('rejects baseline learner forging a versioned contract on baseline rows', async () => {
    useMockRegistry([baselineEpochA, treatmentEpochA])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }

    const t = convexTest(schema, modules)
    const baselineOwner = await setupLearner(t, LEARNER, baselineEpochA)
    const folderId = await baselineOwner.mutation(api.folders.createFolder, { name: 'Baseline Folder' })
    const baselineVoid = await baselineOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'Baseline Void', idempotencyKey: 'base_void_1',
    })

    // Baseline learner cannot admit or read through versioned D-capable registrations.
    expect(await baselineOwner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'Forged Treatment Void', idempotencyKey: 'forged_void',
    })).toEqual({ status: 'unavailable' })
    expect(await baselineOwner.query(api.learnV2Teaching.getLearningVoid, {
      contract: CONTRACT, learningVoidId: baselineVoid._id,
    })).toEqual({ status: 'unavailable' })

    // Ordinary legacy path works normally for the observed baseline learner.
    expect(await baselineOwner.query(api.learnV2Lifecycle.getLearningVoid, {
      learningVoidId: baselineVoid._id,
    })).toMatchObject({ _id: baselineVoid._id, title: 'Baseline Void' })
  }, 120_000)

  test('guards Adaptive Evidence, Experiment, retrySessionContentGeneration, Canvas submissions, and non-factual replay against D-stamped targets', async () => {
    useMockRegistry([treatmentEpochA])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }

    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER, treatmentEpochA)
    const stamp = executionRefFor(treatmentEpochA)

    // Seed a D-stamped Canvas thread + activity and a D-stamped standalone non-factual activity.
    const canvasSeed = await t.run(ctx => seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier))
    await t.run(async (ctx) => {
      const lv = (await ctx.db.get(canvasSeed.learningVoidId))!
      await ctx.db.patch(canvasSeed.learningVoidId, { teachingExecutionRef: stamp })
      if (lv.activeBlueprintRevisionId) await ctx.db.patch(lv.activeBlueprintRevisionId, { teachingExecutionRef: stamp })
      const session = (await ctx.db.get(canvasSeed.studySessionId))!
      const planRev = (await ctx.db.get(session.studyPlanRevisionId))!
      await ctx.db.patch(planRev.studyPlanId, { teachingExecutionRef: stamp })
      await ctx.db.patch(planRev._id, { teachingExecutionRef: stamp })
      await ctx.db.patch(canvasSeed.studySessionId, { teachingExecutionRef: stamp })
      await ctx.db.patch(canvasSeed.sessionContentId, { teachingExecutionRef: stamp })
    })
    const attached = await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT,
      studySessionId: canvasSeed.studySessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'reg_attach_canvas_01',
    })
    expect(attached.status).toBe('ok')
    if (attached.status !== 'ok') throw new Error('Expected ok attachment')

    // P1-3: Legacy Adaptive Evidence & Adaptive Experiment refuse D-stamped thread/activity.
    expect(await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: attached.attachment.threadId,
      activityId: attached.attachment.activityId,
    })).toBeNull()
    expect(await owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, {
      activityId: attached.attachment.activityId,
    })).toBeNull()
    await expect(owner.mutation(api.learnAdaptiveExperiment.assignForThread, {
      threadId: attached.attachment.threadId,
    })).rejects.toThrow('Adaptive experiment thread access denied')
    await expect(owner.query(api.learnAdaptiveExperiment.getMyStatus, {
      threadId: attached.attachment.threadId,
    })).rejects.toThrow('Adaptive experiment thread access denied')
    await expect(owner.query(api.learnAdaptiveExperiment.getGuardrailStatus, {
      threadId: attached.attachment.threadId,
    })).rejects.toThrow('Adaptive experiment thread access denied')

    // P1-4: retrySessionContentGeneration refuses D-stamped void/blueprint.
    await t.run(async (ctx) => {
      await ctx.db.patch(canvasSeed.studySessionId, { status: 'generation_failed' })
    })
    await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: canvasSeed.studySessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'reg_retry_content_01',
    })).rejects.toThrow('Study session is not retryable')
    await t.run(async (ctx) => {
      await ctx.db.patch(canvasSeed.studySessionId, { status: 'ready' })
    })

    // P2-3: Unstamped thread with a D-stamped non-factual activity is withheld by getThread, getMemory, and replayActivityPlan.
    const ordinarySeed = await t.run(ctx => seedOrdinaryCanvas(ctx, LEARNER.tokenIdentifier))
    const ordinaryDraft = await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'Reflect on solving linear equations step by step',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'reg_nonfactual_draft_01',
    })
    expect(ordinaryDraft.status).toBe('ok')
    if (ordinaryDraft.status !== 'ok' || ordinaryDraft.result.kind !== 'created') throw new Error('Expected standalone draft')
    const standaloneId = ordinaryDraft.result.thread.id
    // Temporarily unstamp the thread so we can advance it through legacy standalone diagnostic, then stamp only the activity.
    await t.run(ctx => ctx.db.patch(standaloneId, { teachingExecutionRef: undefined }))
    const preparedDecision = await owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
      threadId: standaloneId, expectedRevision: 1, idempotencyKey: 'reg_prepare_dec_01',
    })
    expect(preparedDecision.kind).toBe('ok')
    if (preparedDecision.kind !== 'ok') throw new Error('Expected prepared decision')
    let rev = preparedDecision.revision
    if (preparedDecision.value.status === 'pending') {
      const skipped = await owner.mutation(api.learnAdaptiveClarifications.resolveClarification, {
        threadId: standaloneId, expectedRevision: rev, idempotencyKey: 'reg_skip_clar_01', resolution: { kind: 'skip' },
      })
      if (skipped.kind !== 'ok') throw new Error('Expected skipped clarification')
      rev = skipped.revision
    }
    const diag = await owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
      threadId: standaloneId, expectedRevision: rev, idempotencyKey: 'reg_continue_diag_01',
    })
    expect(diag.kind).toBe('ok')
    if (diag.kind !== 'ok') throw new Error('Expected diagnostic')
    const diagActivityDocId = await t.run(async (ctx) => {
      const row = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', LEARNER.tokenIdentifier).eq('activityId', diag.value.activityId)).unique())!
      await ctx.db.patch(row._id, { teachingExecutionRef: stamp })
      return row._id
    })
    expect(await owner.query(api.learnAdaptive.getThread, { threadId: standaloneId })).toBeNull()
    expect(await owner.query(api.learnAdaptive.getMemory, { threadId: standaloneId })).toBeNull()
    expect(await owner.query(internal.learnAdaptiveActivities.replayActivityPlan, { activityId: diag.value.activityId })).toEqual({ ok: false, reason: 'activity_not_found' })

    // Move stamp from activity onto parent thread only — non-factual replayActivityPlan still withholds.
    await t.run(async (ctx) => {
      await ctx.db.patch(diagActivityDocId, { teachingExecutionRef: undefined })
      await ctx.db.patch(standaloneId, { teachingExecutionRef: stamp })
    })
    expect(await owner.query(internal.learnAdaptiveActivities.replayActivityPlan, { activityId: diag.value.activityId })).toEqual({ ok: false, reason: 'activity_not_found' })

    // P2-1: Versioned attachReadySession fails closed on test-only measurement session.
    await t.run(async (ctx) => {
      const lv = (await ctx.db.get(ordinarySeed.learningVoidId))!
      await ctx.db.patch(ordinarySeed.learningVoidId, { teachingExecutionRef: stamp })
      if (lv.activeBlueprintRevisionId) await ctx.db.patch(lv.activeBlueprintRevisionId, { teachingExecutionRef: stamp })
      const session = (await ctx.db.get(ordinarySeed.studySessionId))!
      const planRev = (await ctx.db.get(session.studyPlanRevisionId))!
      await ctx.db.patch(planRev.studyPlanId, { teachingExecutionRef: stamp })
      await ctx.db.patch(planRev._id, { teachingExecutionRef: stamp })
      await ctx.db.patch(ordinarySeed.studySessionId, { teachingExecutionRef: stamp, assessmentPurpose: 'measurement_cold' })
      await ctx.db.patch(ordinarySeed.sessionContentId, { teachingExecutionRef: stamp })
    })
    expect(await owner.mutation(api.learnV2Teaching.attachReadySession, {
      contract: CONTRACT,
      studySessionId: ordinarySeed.studySessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'reg_attach_test_only_01',
    })).toEqual({ status: 'unavailable' })

    // P1-5: Legacy submitCanvasResponse refuses D-stamped thread/void cleanly without modifying state.
    const canvasSubmit = await owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      threadId: attached.attachment.threadId,
      activityId: attached.attachment.activityId,
      studySessionId: canvasSeed.studySessionId,
      expectedSessionRevision: 2,
      expectedRevision: 2,
      response: 'Gravity pulls masses together.',
      confidence: 4,
      idempotencyKey: 'reg_legacy_submit_d_01',
    })
    expect(canvasSubmit).toMatchObject({ kind: 'rejected', reasonCode: 'unavailable' })
  }, 120_000)

  test('checks teachingExecutionRef before idempotency fingerprint mismatch and pilot-guards versioned blueprint replay', async () => {
    useMockRegistry([treatmentEpochA])
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }

    const t = convexTest(schema, modules)
    const owner = await setupLearner(t, LEARNER, treatmentEpochA)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Idempotency Probe Folder' })
    const courseId = await seedLegacyCourse(t, LEARNER.tokenIdentifier, folderId)

    // Create D-stamped void, blueprint, upgrade, thread draft, and attached canvas receipts.
    const createdVoid = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'D Void', idempotencyKey: 'probe_void_key_01',
    })
    expect(createdVoid.status).toBe('ok')
    if (createdVoid.status !== 'ok') throw new Error('Expected ok void')

    const createdBp = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: createdVoid.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'probe_bp_key_001',
    })
    expect(createdBp.status).toBe('ok')
    if (createdBp.status !== 'ok') throw new Error('Expected ok bp')

    const upgraded = await owner.mutation(api.learnV2Teaching.upgradeLegacyCourse, {
      contract: CONTRACT, legacyCourseId: courseId, idempotencyKey: 'probe_upgrade_01',
    })
    expect(upgraded.status).toBe('ok')

    const createdThread = await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT, need: 'Learn vectors', intent: 'understand', availableTime: '15',
      sourceScope: { kind: 'none' }, idempotencyKey: 'probe_thread_key_001',
    })
    expect(createdThread.status).toBe('ok')

    // P2-2: Legacy callers reusing D-stamped keys with DIFFERENT payloads get unavailable (never duplicate_key / fingerprint mismatch).
    await expect(owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'Different Title Probe', idempotencyKey: 'probe_void_key_01',
    })).rejects.toThrow('Learning Void is unavailable')
    await expect(owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: createdVoid.learningVoid._id, expectedVoidRevision: 99, idempotencyKey: 'probe_bp_key_001',
    })).rejects.toThrow('Blueprint revision is unavailable')
    await expect(owner.mutation(api.learnV2Upgrade.upgradeLegacyCourse, {
      legacyCourseId: courseId, idempotencyKey: 'probe_upgrade_01',
    })).rejects.toThrow('Legacy course upgrade is unavailable')
    expect(await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Different need probe', intent: 'master', availableTime: '25',
      sourceScope: { kind: 'none' }, idempotencyKey: 'probe_thread_key_001',
    })).toEqual({ kind: 'invalid', code: 'unavailable', retryable: false })

    // P2-2: Legacy executeAdaptiveThreadCommand reusing a D-stamped receipt key with a mismatched payload returns unavailable (never conflict/duplicate_key).
    if (createdThread.status === 'ok' && createdThread.result.kind === 'created') {
      expect(await owner.mutation(api.learnAdaptive.setIntent, {
        threadId: createdThread.result.thread.id, intent: 'master', expectedRevision: 99, idempotencyKey: 'probe_thread_key_001',
      })).toMatchObject({ kind: 'blocked', code: 'unavailable' })
    }

    // P2-2: Versioned createBlueprintDraft replay refuses once the void's folder becomes pilot-scoped.
    await t.run(async (ctx) => {
      await ctx.db.patch(folderId, { pilotSpaceId: createdVoid.learningVoid._id })
    })
    expect(await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: createdVoid.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'probe_bp_key_001',
    })).toEqual({ status: 'unavailable' })
  }, 120_000)
})
